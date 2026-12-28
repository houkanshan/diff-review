import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { ApiHandler } from '../src/server/api.js'
import { ReviewStore } from '../src/server/store.js'
import type { FileDiffRequest, FileDiffResult, ReviewSession } from '../src/shared/types.js'

let directory: string
let root: string
let store: ReviewStore
let handler: ApiHandler
let server: Server
let base: string
const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.org', ...args], { cwd: root, stdio: 'pipe' }).toString().trim()
const text = (changed: Record<number, string> = {}) => Array.from({ length: 60 }, (_, index) => `${changed[index + 1] ?? `line ${index + 1}`}\n`).join('')
const write = (file: string, contents: string) => {
  mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
  writeFileSync(path.join(root, file), contents)
}
const commit = (message: string) => { git('add', '-A'); git('commit', '-qm', message); return git('rev-parse', 'HEAD') }

async function post<T>(route: string, body: unknown): Promise<T> {
  const response = await fetch(`${base}/api/${route}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  if (!response.ok) throw new Error(`${response.status} ${await response.text()}`)
  return await response.json() as T
}
const find = (file: string, request: Partial<FileDiffRequest> = {}) => post<FileDiffResult>('file-diff', {
  file: path.isAbsolute(file) ? file : path.join(root, file), lines: { start: 30, end: 31 }, ...request,
})
const open = (kind: string) => post<ReviewSession>('sessions', { repositoryPath: root, target: { kind } })
const comment = (session: ReviewSession, filePath: string) => store.addAnnotation(session.id, {
  filePath, side: 'new', startLine: 30, endLine: 30, comment: 'Why', source: 'user',
})

/** `main` at origin; one commit changes a.ts, and b.ts is changed but not committed. */
beforeEach(async () => {
  for (const key of ['DIFF_REVIEW_TOKEN', 'PI_MONITOR_TOKEN', 'DIFF_REVIEW_PUBLIC_ORIGIN']) vi.stubEnv(key, '')
  directory = realpathSync(mkdtempSync(path.join(tmpdir(), 'diff-review-file-diff-')))
  root = path.join(directory, 'repo')
  mkdirSync(root)
  git('init', '-qb', 'main')
  for (const file of ['a.ts', 'b.ts', 'same.ts', 'old/deep/gone.ts']) write(file, text())
  commit('Initial')
  git('update-ref', 'refs/remotes/origin/main', 'HEAD')
  git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main')
  write('a.ts', text({ 30: 'committed' }))
  commit('Change a')
  write('b.ts', text({ 30: 'uncommitted' }))
  store = new ReviewStore(':memory:')
  handler = new ApiHandler(store, null)
  server = createServer(handler.handle)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterEach(async () => {
  handler.close()
  server.closeAllConnections()
  await new Promise<void>((resolve) => server.close(() => resolve()))
  vi.unstubAllEnvs()
  rmSync(directory, { recursive: true, force: true })
})

it('prefers the open review, then one branch review that later lookups share, then none', async () => {
  const currentSessionId = (await open('worktree')).id
  expect(await find('b.ts', { currentSessionId })).toEqual({ source: 'current', sessionId: currentSessionId, filePath: 'b.ts', stale: false })
  const linked = await find('a.ts', { currentSessionId })
  expect(linked).toMatchObject({ source: 'linked', filePath: 'a.ts', stale: false })
  expect(await find('b.ts')).toEqual({ ...linked, filePath: 'b.ts' })
  expect(await find('same.ts', { currentSessionId })).toEqual({ source: 'none' })
  // Neither review's hunks show these lines: stay where the reader is.
  expect(await find('b.ts', { currentSessionId, lines: { start: 1, end: 2 } })).toMatchObject({ source: 'current' })
  expect(await find('b.ts', { currentSessionId: 'drs_missing' })).toEqual({ ...linked, filePath: 'b.ts' })
})

it('finds the checkout of an aliased, deleted or outside file', async () => {
  rmSync(path.join(root, 'old'), { recursive: true })
  symlinkSync(root, path.join(directory, 'alias'))
  expect(await find(path.join(directory, 'alias/old/deep/gone.ts'))).toMatchObject({ source: 'linked', filePath: 'old/deep/gone.ts' })
  const other = path.join(directory, 'other tree')
  git('worktree', 'add', '-qb', 'other', other, 'origin/main')
  writeFileSync(path.join(other, 'b.ts'), text({ 30: 'elsewhere' }))
  const found = await find(path.join(other, 'b.ts'), { currentSessionId: (await open('worktree')).id })
  expect(found.source === 'linked' && store.getSession(found.sessionId).repositoryRoot).toBe(other)
  expect(await find(path.join(directory, 'outside.ts'))).toEqual({ source: 'none' })
})

it('refreshes a stale review only while it has no comments', async () => {
  const review = await open('worktree')
  write('b.ts', text({ 30: 'edited again' }))
  const refreshed = await find('b.ts', { currentSessionId: review.id })
  expect(refreshed.source === 'current' && store.getSession(refreshed.sessionId).patch).toContain('edited again')

  comment(review, 'b.ts')
  utimesSync(path.join(root, 'b.ts'), new Date(), new Date(Date.now() + 60_000))
  expect(await find('b.ts', { currentSessionId: review.id })).toMatchObject({ sessionId: review.id, stale: true })
  // Only the linked file itself can have moved its lines.
  utimesSync(path.join(root, 'b.ts'), new Date(0), new Date(0))
  expect(await find('b.ts', { currentSessionId: review.id })).toMatchObject({ sessionId: review.id, stale: false })
})

it('does not let a commented or partly selected branch review hide newer changes', async () => {
  const commented = await open('branch-worktree')
  comment(commented, 'a.ts')
  write('same.ts', text({ 30: 'changed later' }))
  expect(await find('a.ts')).toMatchObject({ sessionId: commented.id })
  const fresh = await find('same.ts')
  expect(fresh).toMatchObject({ source: 'linked', stale: false })
  expect(fresh).not.toMatchObject({ sessionId: commented.id })
  expect(store.getSession(commented.id).annotations).toHaveLength(1)

  const { sessionId } = fresh as { sessionId: string }
  const first = store.getSession(sessionId).commits[0]!.oid
  await post(`sessions/${sessionId}/selection`, { start: first, end: first })
  expect(await find('b.ts')).toMatchObject({ source: 'linked', filePath: 'b.ts' })
})

it('opens a commit or range, and finds nothing for one that does not exist', async () => {
  const oid = git('rev-parse', 'HEAD')
  const single = await find('a.ts', { revision: oid.slice(0, 9) })
  expect(single).toMatchObject({ source: 'linked', filePath: 'a.ts' })
  expect(await find('a.ts', { revision: `${oid}~1..${oid}` })).toEqual(single)
  expect(await find('a.ts', { revision: 'origin/HEAD...main' })).toMatchObject({ source: 'linked' })
  for (const revision of ['main..nowhere', 'a..b..c', '--output=x', 'main..']) {
    expect(await find('a.ts', { revision }), revision).toEqual({ source: 'none' })
  }
  expect(await find('b.ts', { revision: oid })).toEqual({ source: 'none' })
})

it('still finds a diff when the open review compares a deleted branch', async () => {
  git('branch', 'topic')
  const session = await post<ReviewSession>('sessions', { repositoryPath: root, target: { kind: 'range', expression: 'origin/main..topic' } })
  git('branch', '-D', 'topic')
  expect(await find('b.ts', { currentSessionId: session.id })).toMatchObject({ source: 'linked', filePath: 'b.ts' })
  expect(await find('a.ts', { currentSessionId: session.id })).toMatchObject({ source: 'current', sessionId: session.id })
})

it('rejects malformed requests', async () => {
  for (const request of [{ file: 'b.ts' }, { lines: { start: 0, end: 1 } }, { lines: { start: 3, end: 1 } }, { lines: '1-3' }]) {
    await expect(post('file-diff', { file: path.join(root, 'b.ts'), ...request })).rejects.toThrow('400')
  }
})
