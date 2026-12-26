import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { ApiHandler } from '../src/server/api.js'
import { computeReviewFingerprint, getRepositoryStack, resolveTarget } from '../src/server/git.js'
import { resolveBranchStack } from '../src/server/stack.js'
import { ReviewStore } from '../src/server/store.js'
import type { ReviewSession } from '../src/shared/types.js'

const directories: string[] = []
beforeEach(() => {
  for (const name of ['DIFF_REVIEW_TOKEN', 'PI_MONITOR_TOKEN', 'DIFF_REVIEW_PUBLIC_ORIGIN', 'DIFF_REVIEW_EMBED_ORIGINS']) vi.stubEnv(name, '')
})
afterEach(() => {
  vi.unstubAllEnvs()
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

// The same scenarios as tests/stack.test.mjs in Pi Session Monitor. c.txt belongs to the child, p.txt
// to the parent. `u` publishes main, because Diff Review compares with origin's default branch.
const SETUP = `set -e
git init -q -b main; git config user.email t@example.com; git config user.name t
c() { echo "$1" >> "$2"; git add .; git commit -qm "$1"; }
amend() { echo amended >> "$1"; git commit -qa --amend --no-edit; }
u() { git update-ref refs/remotes/origin/main main; }
c m0 m.txt; u; git checkout -qb parent; c p1 p.txt; c p2 p.txt; P2=$(git rev-parse HEAD); git checkout -qb child
git config branch.child.base-branch parent; git config branch.child.base-commit $P2; c c1 c.txt; c c2 c.txt
`

const SCENARIOS: Array<[name: string, script: string, stacked: boolean, files: string]> = [
  ['just created', '', true, 'c.txt'],
  ['parent adds a commit', 'git checkout -q parent; c p3 p.txt; git checkout -q child', true, 'c.txt'],
  ['parent amended', 'git checkout -q parent; amend p.txt; git checkout -q child', true, 'c.txt'],
  ['parent amended, then restacked', 'git checkout -q parent; amend p.txt; git checkout -q child; git rebase -q --onto parent $P2', true, 'c.txt'],
  ['restacked without updating the record, parent amended again',
    'git checkout -q parent; amend p.txt; git checkout -q child; git rebase -q --onto parent $P2; git checkout -q parent; amend p.txt; git checkout -q child', true, 'c.txt'],
  ['parent renamed twice, then amended',
    'git branch -m parent p-two; git branch -m p-two p-three; git checkout -q p-three; amend p.txt; git checkout -q child', true, 'c.txt'],
  ['parent merged with a merge commit', 'git checkout -q main; c m1 m.txt; git merge -q --no-edit parent; u; git checkout -q child', true, 'c.txt'],
  ['parent squash-merged and deleted', 'git checkout -q main; git merge -q --squash parent; git commit -qm squash; u; git branch -qD parent; git checkout -q child', true, 'c.txt'],
  ['parent squash-merged, branch kept', 'git checkout -q main; git merge -q --squash parent; git commit -qm squash; u; git checkout -q child', true, 'c.txt'],
  ['rebased onto main', 'git checkout -q main; git merge -q --squash parent; git commit -qm squash; u; git branch -qD parent; git checkout -q child; git rebase -q --onto main $P2', false, 'c.txt'],
  ['rebased onto a main that did not move', 'git rebase -q --onto main $P2', false, 'c.txt'],
  ['parent took this branch, undid it, then advanced',
    'git checkout -q parent; git merge -q --ff-only child; git reset -q --hard $P2; c p3 p.txt; git checkout -q child', true, 'c.txt'],
  ['parent dropped a commit this branch contains', 'git branch -f parent parent~1', true, 'c.txt'],
  ['merged a newer main', 'git checkout -q main; c m1 m.txt; u; git checkout -q child; git merge -q --no-edit main', true, 'c.txt,m.txt'],
]

function repository(script = '') {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'diff-review-stack-')))
  directories.push(root)
  const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' }
  const run = (body: string) => execFileSync('/bin/bash', ['-c', body], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim()
  run(SETUP + script)
  return { root, run, write: (file: string, text: string) => writeFileSync(path.join(root, file), text) }
}

const files = (patch: string) => [...patch.matchAll(/^diff --git a\/(\S+)/gm)].map((match) => match[1]).sort().join(',')

describe('stacked branches', () => {
  test.each(SCENARIOS)('%s', async (_name, script, stacked, expected) => {
    const { root } = repository(script)
    expect(await resolveBranchStack(root, 'origin/main') != null).toBe(stacked)
    const review = await resolveTarget(root, { kind: 'stack-worktree' })
    expect(files(review.patch)).toBe(expected)
  })

  test('the layer includes uncommitted and untracked files, and the stats describe all three layers', async () => {
    const { root, write } = repository()
    write('c.txt', 'changed\n')
    write('new.txt', 'one\ntwo\n')
    const review = await resolveTarget(root, { kind: 'stack-worktree' })
    expect(files(review.patch)).toBe('c.txt,new.txt')
    expect(review.label).toBe('This branch, on parent')
    expect(review.commits.map((commit) => commit.subject)).toEqual(['c1', 'c2', 'Local changes'])
    const stack = await getRepositoryStack(root, null)
    expect(stack).toMatchObject({
      parent: 'parent',
      below: { additions: 2, deletions: 0 },
      branch: { additions: 3, deletions: 0 },
      both: { additions: 5, deletions: 0 },
    })
    const below = await resolveTarget(root, { kind: 'range', expression: `${stack!.trunk}..${stack!.base}` })
    expect(files(below.patch)).toBe('p.txt')
    expect(files((await resolveTarget(root, { kind: 'branch-worktree' })).patch)).toBe('c.txt,new.txt,p.txt')
  })

  test('refresh follows a restack instead of keeping the old base', async () => {
    const { root, run } = repository('git checkout -q parent; amend p.txt; git checkout -q child')
    const before = await resolveTarget(root, { kind: 'stack-worktree' })
    run('git rebase -q --onto parent $(git config branch.child.base-commit)')
    expect(await computeReviewFingerprint(root, { kind: 'stack-worktree' })).not.toBe(before.fingerprint)
    const after = await resolveTarget(root, { kind: 'stack-worktree' })
    expect(after.oldSnapshot.id).toBe(run('git rev-parse parent'))
    expect(files(after.patch)).toBe('c.txt')
  })

  test('a host-supplied parent applies only without a local record', async () => {
    const { root, run } = repository()
    run('git config --unset branch.child.base-branch; git config --unset branch.child.base-commit')
    expect(await getRepositoryStack(root, null)).toBeNull()
    expect((await getRepositoryStack(root, { parent: 'parent', branch: 'child' }))?.parent).toBe('parent')
    expect(await getRepositoryStack(root, { parent: 'parent', branch: 'another' })).toBeNull()
    run('git config branch.child.base-branch main')
    expect(await getRepositoryStack(root, { parent: 'parent' })).toBeNull()
  })

  test('below excludes main commits that this branch merged itself', async () => {
    const { root } = repository('git checkout -q main; c m1 m.txt; u; git checkout -q child; git merge -q --no-edit main')
    const stack = await getRepositoryStack(root, null)
    expect(stack?.below).toEqual({ additions: 2, deletions: 0 })
    const below = await resolveTarget(root, { kind: 'range', expression: `${stack!.belowBase}..${stack!.base}` })
    expect(files(below.patch)).toBe('p.txt')
  })

  test('a merge on GitHub into a stale local parent counts from origin', async () => {
    const { root } = repository(`git branch grand main; git checkout -q --detach grand; git merge -q --squash parent; git commit -qm squash
      git update-ref refs/remotes/origin/grand HEAD; git checkout -q child; git rebase -q --onto origin/grand $P2
      git config branch.child.base-branch grand; git config --unset branch.child.base-commit`)
    expect(files((await resolveTarget(root, { kind: 'stack-worktree' })).patch)).toBe('c.txt')
  })

  test('reading a stack leaves the repository config unchanged', async () => {
    const { root, run } = repository('git branch -m parent p-two')
    const before = run('git config --local --list')
    await getRepositoryStack(root, null)
    expect(run('git config --local --list')).toBe(before)
  })
})

describe('automatic target', () => {
  const ordinary = 'git config branch.child.base-branch main; git config --unset branch.child.base-commit'

  test('a stacked branch shows its own layer, clean or not', async () => {
    const { root, write } = repository()
    expect(files((await resolveTarget(root, { kind: 'auto' })).patch)).toBe('c.txt')
    write('new.txt', 'x\n')
    const review = await resolveTarget(root, { kind: 'auto' })
    expect(review.effectiveTarget).toEqual({ kind: 'stack-worktree' })
    expect(files(review.patch)).toBe('c.txt,new.txt')
  })

  test('an ordinary branch shows local changes only, or its commits once it is clean', async () => {
    const { root, run, write } = repository(ordinary)
    const clean = await resolveTarget(root, { kind: 'auto' })
    expect(clean.effectiveTarget).toEqual({ kind: 'range', expression: 'origin/main...HEAD' })
    expect(files(clean.patch)).toBe('c.txt,p.txt')
    write('untracked.txt', 'x\n')
    const untracked = await resolveTarget(root, { kind: 'auto' })
    expect(untracked.effectiveTarget).toEqual({ kind: 'worktree' })
    expect(files(untracked.patch)).toBe('untracked.txt')
    run('rm untracked.txt; echo edit >> c.txt; git add c.txt')
    expect(files((await resolveTarget(root, { kind: 'auto' })).patch)).toBe('c.txt')
  })

  test('nothing ahead and nothing changed stays empty', async () => {
    const { root, run } = repository(ordinary)
    run('git checkout -qb idle main')
    const review = await resolveTarget(root, { kind: 'auto' })
    expect(review.effectiveTarget).toEqual({ kind: 'worktree' })
    expect(review.patch).toBe('')
  })

  test('without an origin default branch it keeps showing local changes', async () => {
    const { root, run } = repository(ordinary)
    run('git update-ref -d refs/remotes/origin/main')
    expect((await resolveTarget(root, { kind: 'auto' })).effectiveTarget).toEqual({ kind: 'worktree' })
  })

  test('reopening after a commit goes stale and refreshes to the commits; an explicit empty target stays', async () => {
    const { root, run, write } = repository(ordinary)
    const data = mkdtempSync(path.join(tmpdir(), 'diff-review-stack-store-'))
    directories.push(data)
    const handler = new ApiHandler(new ReviewStore(path.join(data, 'auto.db')), null)
    const server = createServer(handler.handle)
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    const post = async (route: string, body: unknown = {}) => {
      const response = await fetch(`${base}${route}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      return { status: response.status, body: await response.json() as ReviewSession }
    }
    const stale = async (id: string) => (await (await fetch(`${base}/api/sessions/${id}/freshness`)).json() as { stale: boolean }).stale
    try {
      write('local.txt', 'x\n')
      const opened = (await post('/api/sessions', { repositoryPath: root, target: { kind: 'auto' } })).body
      const picked = (await post('/api/sessions', { repositoryPath: root, target: { kind: 'worktree' } })).body
      expect(files(opened.patch)).toBe('local.txt')
      expect(await stale(opened.id)).toBe(false)

      run('git add .; git commit -qm local')
      expect(await stale(opened.id)).toBe(true)
      const refreshed = (await post(`/api/sessions/${opened.id}/refresh`)).body
      expect(refreshed.target).toEqual({ kind: 'auto' })
      expect(refreshed.effectiveTarget).toEqual({ kind: 'range', expression: 'origin/main...HEAD' })
      expect(files(refreshed.patch)).toBe('c.txt,local.txt,p.txt')
      expect(await stale(refreshed.id)).toBe(false)
      expect((await post(`/api/sessions/${picked.id}/refresh`)).body).toMatchObject({ target: { kind: 'worktree' }, patch: '' })

      // The same commits opened as a range must not replace the automatic review, or vice versa.
      const range = (await post('/api/sessions', { repositoryPath: root, target: { kind: 'range', expression: 'origin/main...HEAD' } })).body
      const again = (await post('/api/sessions', { repositoryPath: root, target: { kind: 'auto' } })).body
      expect(range.target.kind).toBe('range')
      expect(again.target.kind).toBe('auto')

      write('later.txt', 'x\n')
      const oids = refreshed.commits.map((commit) => commit.oid)
      for (const kept of [
        await post(`/api/sessions/${refreshed.id}/selection`, { start: oids[0], end: oids.at(-1) }),
        await post(`/api/sessions/${refreshed.id}/whitespace`, { ignoreWhitespace: false }),
      ]) {
        expect(kept.status).toBe(200)
        expect(files(kept.body.patch)).toBe('c.txt,local.txt,p.txt')
        expect(kept.body.effectiveTarget.kind).toBe('range')
        expect(await stale(refreshed.id)).toBe(true)
      }
      const later = (await post(`/api/sessions/${refreshed.id}/refresh`)).body
      expect(files(later.patch)).toBe('later.txt')
      const staged = await post(`/api/sessions/${later.id}/files/stage`, { filePath: 'later.txt' })
      expect(staged).toMatchObject({ status: 200, body: { unstagedPaths: [] } })
      expect((await post('/api/sessions', { repositoryPath: root, target: { kind: 'future' } })).status).toBe(400)
    } finally {
      handler.close()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })
})
