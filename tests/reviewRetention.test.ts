import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import { PiReviewRunner } from '../src/server/pi.js'
import { ReviewStore } from '../src/server/store.js'

const DAY_MS = 24 * 60 * 60 * 1000
let directory: string
let store: ReviewStore

beforeEach(() => {
  directory = mkdtempSync(path.join(tmpdir(), 'diff-review-retention-'))
  store = new ReviewStore(path.join(directory, 'reviews.db'))
})
afterEach(() => rmSync(directory, { recursive: true, force: true }))

function createReview() {
  return store.createSession('/repo', 'repo', { kind: 'unstaged' }, {
    label: 'Changes', gitCommand: 'git diff', patch: '', commits: [],
    oldSnapshot: { kind: 'index', id: 'index' }, newSnapshot: { kind: 'worktree', id: 'worktree' },
  }, false)
}

function age(id: string, days: number) {
  const database = new DatabaseSync(path.join(directory, 'reviews.db'))
  database.prepare('UPDATE sessions SET updated_at = ? WHERE id = ?')
    .run(new Date(Date.now() - days * DAY_MS).toISOString(), id)
  database.close()
}

const exists = (id: string) => {
  try { return store.getSession(id) != null } catch { return false }
}

test('periodic cleanup deletes only old reviews that hold nothing but a diff', async () => {
  const unused = createReview()
  const recent = createReview()
  const annotated = createReview()
  store.addAnnotation(annotated.id, {
    filePath: 'a.ts', side: 'new', startLine: 1, endLine: 1, comment: 'Keep', source: 'user',
  })
  const archived = createReview()
  store.addAnnotation(archived.id, {
    filePath: 'a.ts', side: 'new', startLine: 1, endLine: 1, comment: 'Keep', source: 'user',
  })
  store.archiveAllAnnotations(archived.id)
  const commented = createReview()
  const database = new DatabaseSync(path.join(directory, 'reviews.db'))
  database.prepare("INSERT INTO global_comments (id, session_id, comment, source, created_at, updated_at) VALUES ('g', ?, 'Keep', 'user', '', '')").run(commented.id)
  database.close()
  const sectioned = createReview()
  store.setSection(sectioned.id, 'RETRY', { body: 'Keep' })
  const chatted = createReview()
  store.createPiReviewRun(chatted.id, '/worktree', '/pi', 'pi', '2999-01-01T00:00:00.000Z')
  const newest = createReview()
  for (const review of [unused, annotated, archived, commented, sectioned, chatted, newest]) age(review.id, 31)
  age(recent.id, 29)

  await new PiReviewRunner(store, () => undefined).reconcileAndCleanup()

  expect(exists(unused.id)).toBe(false)
  for (const review of [recent, annotated, archived, commented, sectioned, chatted, newest]) {
    expect(exists(review.id)).toBe(true)
  }
  // Numbers are never reused, so a chat marker cannot start pointing at another review.
  store.addAnnotation(createReview().id, {
    filePath: 'a.ts', side: 'new', startLine: 1, endLine: 1, comment: 'New', source: 'user',
  })
  const numbers = new DatabaseSync(path.join(directory, 'reviews.db'))
  expect(numbers.prepare('SELECT MAX(number) AS number FROM sessions').get()).toEqual({ number: 9 })
  numbers.close()
})

test('marking a file viewed or deleting the last comment keeps an old review', async () => {
  const viewed = createReview()
  const cleared = createReview()
  const { id: annotationId } = store.addAnnotation(cleared.id, {
    filePath: 'a.ts', side: 'new', startLine: 1, endLine: 1, comment: 'Done', source: 'user',
  })
  createReview()
  for (const review of [viewed, cleared]) age(review.id, 31)
  const updatedAt = store.getSession(viewed.id).updatedAt

  store.setFileViewed(viewed.id, 'a.ts', true)
  store.deleteAnnotation(cleared.id, annotationId)
  await new PiReviewRunner(store, () => undefined).reconcileAndCleanup()

  expect(exists(viewed.id)).toBe(true)
  expect(exists(cleared.id)).toBe(true)
  // Clients key cached diffs by updatedAt, so using a review must not change it.
  expect(store.getSession(viewed.id).updatedAt).toBe(updatedAt)
  expect(store.deleteUnusedSessions(new Date(Date.now() + DAY_MS).toISOString())).toBe(2)
})

test('a failed cleanup is logged and the next interval tries again', async () => {
  vi.useFakeTimers()
  const log = vi.spyOn(console, 'error').mockImplementation(() => undefined)
  const remove = vi.spyOn(store, 'deleteUnusedSessions').mockImplementationOnce(() => {
    throw new Error('database is locked')
  })
  const runner = new PiReviewRunner(store, () => undefined)
  try {
    runner.initialize()
    await vi.advanceTimersByTimeAsync(0)
    expect(log).toHaveBeenCalledWith('diff-review cleanup failed:', expect.objectContaining({ message: 'database is locked' }))
    await vi.advanceTimersByTimeAsync(6 * 60 * 60 * 1000)
    expect(remove).toHaveBeenCalledTimes(2)
  } finally {
    runner.close()
    vi.restoreAllMocks()
    vi.useRealTimers()
  }
})
