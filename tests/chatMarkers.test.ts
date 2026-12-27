import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ApiHandler } from '../src/server/api.js'
import { ReviewStore } from '../src/server/store.js'
import type { AddAnnotationInput, MarkedAnnotation, ReviewSession } from '../src/shared/types.js'
import { formatCommentsForAgent } from '../src/client/annotationMessage.js'
import { createRevealChannel, revealTargetFromPath } from '../src/client/revealChannel.js'
import * as clientApi from '../src/client/api.js'

let directory: string
let databasePath: string
let store: ReviewStore
const PATCH = `diff --git a/file.ts b/file.ts
--- a/file.ts
+++ b/file.ts
@@ -1 +1,3 @@
 one
+two
+three
`
const createReview = () => store.createSession(directory, 'repo', { kind: 'worktree' }, {
  label: 'worktree', gitCommand: 'git diff', patch: PATCH, commits: [],
  oldSnapshot: { kind: 'worktree', id: directory }, newSnapshot: { kind: 'worktree', id: directory },
}, false)
const agentNote: AddAnnotationInput = {
  filePath: 'file.ts', side: 'new', startLine: 2, endLine: 3, comment: 'Why', source: 'agent', shortIdPrefix: 'DRAFT',
}
const replyTo = (replyToId: string, comment: string): AddAnnotationInput => ({
  filePath: 'file.ts', side: 'new', startLine: 2, endLine: 3, comment, source: 'user', replyToId,
})

beforeEach(() => {
  vi.stubEnv('DIFF_REVIEW_TOKEN', '')
  vi.stubEnv('PI_MONITOR_TOKEN', '')
  vi.stubEnv('DIFF_REVIEW_PUBLIC_ORIGIN', '')
  directory = mkdtempSync(path.join(tmpdir(), 'diff-review-markers-'))
  execFileSync('git', ['init', '-q', directory])
  writeFileSync(path.join(directory, 'file.ts'), 'one\ntwo\nthree\n')
  databasePath = path.join(directory, 'review.sqlite')
  store = new ReviewStore(databasePath)
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  rmSync(directory, { recursive: true, force: true })
})

describe('annotation markers', () => {
  it('distinguishes the same short ID in different reviews', () => {
    const first = store.addAnnotation(createReview().id, agentNote)
    const second = store.addAnnotation(createReview().id, agentNote)
    expect(first.shortId).toBe(second.shortId)
    expect([first.marker, second.marker]).toEqual(['DRAFT-01@1', 'DRAFT-01@2'])
    expect(store.findMarkedAnnotation(first.marker)?.id).toBe(first.id)
    expect(store.findMarkedAnnotation(second.marker)?.id).toBe(second.id)
    for (const marker of ['DRAFT-01', 'DRAFT-01@3', 'DRAFT-1@1', 'draft-01@1', 'DRAFT-01@01', '']) {
      expect(store.findMarkedAnnotation(marker)).toBeUndefined()
    }
  })

  it('numbers reviews from before the column existed in creation order, then keeps counting', () => {
    const ids = [createReview().id, createReview().id, createReview().id]
    const raw = new DatabaseSync(databasePath)
    raw.exec('DROP TRIGGER sessions_assign_number; DROP INDEX sessions_number; ALTER TABLE sessions DROP COLUMN number;')
    raw.exec('ALTER TABLE annotations DROP COLUMN sent_to_chat_at; ALTER TABLE global_comments DROP COLUMN sent_to_chat_at;')
    raw.close()
    store = new ReviewStore(databasePath)
    expect(ids.map((id) => store.getSession(id).number)).toEqual([1, 2, 3])
    expect(createReview().number).toBe(4)

    // An older daemon still running on the database inserts without the column.
    const older = new DatabaseSync(databasePath)
    const columns = (older.prepare('PRAGMA table_info(sessions)').all() as Array<{ name: string }>)
      .map(({ name }) => name).filter((name) => name !== 'number')
    older.exec(`INSERT INTO sessions (${columns.join()}) SELECT ${columns.map((name) => name === 'id' ? "'drs_old'" : name).join()} FROM sessions LIMIT 1`)
    older.close()
    expect(store.getSession('drs_old').number).toBe(5)
    expect(createReview().number).toBe(6)
  })

  it('serves the thread and code for a marker and records what was sent', async () => {
    const session = createReview()
    const root = store.addAnnotation(session.id, agentNote)
    const reply = store.addAnnotation(session.id, replyTo(root.id, 'Explain'))
    const global = store.addGlobalComment(session.id, { comment: 'Overall', source: 'user' })
    const handler = new ApiHandler(store, null)
    const server = createServer(handler.handle)
    try {
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`
      for (const marker of [root.marker, reply.marker]) {
        const found = await (await fetch(`${base}/annotations/${encodeURIComponent(marker)}`)).json() as MarkedAnnotation
        expect(found).toMatchObject({ marker, reviewSessionId: session.id, code: 'two\nthree', annotation: { id: root.id } })
        expect(found.replies.map((item) => item.id)).toEqual([reply.id])
      }
      expect((await fetch(`${base}/annotations/DRAFT-9%401`)).status).toBe(404)

      const send = async (comment: string) => (await (await fetch(`${base}/sessions/${session.id}/sent-to-chat`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ annotations: [{ id: reply.id, comment }], globalComments: [{ id: global.id, comment: 'Overall' }] }),
      })).json()) as ReviewSession
      const sentAt = (review: ReviewSession) => review.annotations.find((item) => item.id === reply.id)!.sentToChatAt
      // The comment was edited while its older text was being sent.
      const stale = await send('Older text')
      expect(sentAt(stale)).toBeNull()
      expect(stale.globalComments[0]!.sentToChatAt).not.toBeNull()
      expect(sentAt(await send('Explain'))).not.toBeNull()
      expect(store.updateAnnotationComment(session.id, reply.id, 'Explain').sentToChatAt).not.toBeNull()
      expect(store.updateAnnotationComment(session.id, reply.id, 'Explain more').sentToChatAt).toBeNull()
      expect(store.updateGlobalComment(session.id, global.id, 'Changed').sentToChatAt).toBeNull()
    } finally {
      handler.close()
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })
})

describe('comment messages', () => {
  it('names the thread root for a reply and the comment itself otherwise', async () => {
    vi.spyOn(clientApi, 'getFileContents').mockResolvedValue('one\n  two\nthree\n')
    const session = createReview()
    const root = store.addAnnotation(session.id, agentNote)
    const reply = store.addAnnotation(session.id, replyTo(root.id, ' Explain '))
    const own = store.addAnnotation(session.id, { filePath: 'file.ts', side: 'new', startLine: 3, endLine: 3, comment: 'Mine', source: 'user' })
    expect(await formatCommentsForAgent(session.id, ['Overall'], [reply, own], [root, reply, own], [{ name: 'file.ts' }])).toBe([
      'Overall',
      '[DRAFT-01@1] `file.ts:new:2-3`\n> two',
      'Explain',
      '[ANNO-02@1] `file.ts:new:3`\n> three',
      'Mine',
    ].join('\n\n'))
  })
})

describe('reveal requests', () => {
  it('reads a deep link and keeps a newer request when an older one finishes', () => {
    expect(revealTargetFromPath('/s/drs_1', '?annotation=DRAFT-4')).toEqual({ sessionId: 'drs_1', shortId: 'DRAFT-4' })
    expect(revealTargetFromPath('/s/drs_1', '')).toBeNull()
    expect(revealTargetFromPath('/pull-requests', '?annotation=DRAFT-4')).toBeNull()
    const file = (search: string) => revealTargetFromPath('/s/drs_1', search)
    expect(file('?file=src%2Fa%20b.ts&lines=20-1')).toEqual({ sessionId: 'drs_1', file: { path: 'src/a b.ts', lines: { start: 1, end: 20 } } })
    expect(file('?file=a.ts&lines=7')).toEqual({ sessionId: 'drs_1', file: { path: 'a.ts', lines: { start: 7, end: 7 } } })
    expect(file('?file=a.ts&lines=x')).toEqual({ sessionId: 'drs_1', file: { path: 'a.ts', lines: null } })
    const channel = createRevealChannel()
    channel.request({ sessionId: 'a', shortId: 'X-1' })
    const older = channel.get()!
    channel.request({ sessionId: 'a', shortId: 'X-1' })
    channel.done(older)
    expect(channel.get()).not.toBeNull()
    channel.done(channel.get()!)
    expect(channel.get()).toBeNull()
  })
})
