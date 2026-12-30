import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, test, vi } from 'vitest'
import { ApiHandler } from '../src/server/api'
import { ApiAuth } from '../src/server/auth'
import { ReviewStore } from '../src/server/store'

interface Fixture {
  merge(input: object, signal?: AbortSignal): Promise<Response>
  commands(): string[]
  finishReady(): void
  failMerge(): void
}

/** Runs the API against a fake `gh` whose `pr ready` waits for `finishReady`. */
async function withMergeApi(run: (fixture: Fixture) => Promise<void>) {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'diff-review-ready-merge-')))
  const bin = path.join(root, 'bin')
  const file = (name: string) => path.join(root, name)
  mkdirSync(bin)
  execFileSync('git', ['init', '-q'], { cwd: root })
  writeFileSync(file('calls'), '')
  writeFileSync(path.join(bin, 'gh'), `#!/bin/sh
case "$*" in
  "pr ready"*) echo ready >> '${file('calls')}'; while [ ! -e '${file('release')}' ]; do sleep 0.02; done ;;
  *"/merge "*) echo merge >> '${file('calls')}'
    if [ -e '${file('fail')}' ]; then echo 'Required status check is expected' >&2; exit 1; fi
    echo '{"merged":true}' ;;
  *) exit 1 ;;
esac
`)
  chmodSync(path.join(bin, 'gh'), 0o755)
  const originalPath = process.env.PATH
  process.env.PATH = `${bin}${path.delimiter}${originalPath ?? ''}`
  const handler = new ApiHandler(new ReviewStore(':memory:'), null, new ApiAuth({}))
  const server = createServer(handler.handle)
  try {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    await run({
      merge: (input, signal) => fetch(`${origin}/api/pull-requests/42/merge`, {
        method: 'POST', signal, headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ repositoryPath: root, expectedHeadOid: 'abc123', ...input }),
      }),
      commands: () => readFileSync(file('calls'), 'utf8').split('\n').filter(Boolean),
      finishReady: () => writeFileSync(file('release'), ''),
      failMerge: () => writeFileSync(file('fail'), ''),
    })
  } finally {
    if (!existsSync(file('release'))) writeFileSync(file('release'), '')
    handler.close()
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    process.env.PATH = originalPath
    rmSync(root, { recursive: true, force: true })
  }
}

test('merges after marking ready even when the client disconnects in between', async () => {
  await withMergeApi(async ({ merge, commands, finishReady }) => {
    const client = new AbortController()
    const response = merge({ markReady: true }, client.signal).catch((error: Error) => error.name)
    await vi.waitFor(() => expect(commands()).toEqual(['ready']), { timeout: 5000 })
    client.abort()
    expect(await response).toBe('AbortError')
    finishReady()
    await vi.waitFor(() => expect(commands()).toEqual(['ready', 'merge']), { timeout: 5000 })
  })
})

test('merges a pull request that is not a draft without marking it ready', async () => {
  await withMergeApi(async ({ merge, commands }) => {
    expect((await merge({})).status).toBe(204)
    expect(commands()).toEqual(['merge'])
  })
})

test('reports why the merge failed after marking ready', async () => {
  await withMergeApi(async ({ merge, commands, finishReady, failMerge }) => {
    finishReady()
    failMerge()
    const response = await merge({ markReady: true })
    expect(response.status).toBe(400)
    expect((await response.json()).error.message).toContain('Required status check')
    expect(commands()).toEqual(['ready', 'merge'])
  })
})
