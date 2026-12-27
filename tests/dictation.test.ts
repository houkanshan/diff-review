import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, it, vi } from 'vitest'
import { insertDictation } from '../src/client/insertDictation'
import { dictationStatus } from '../src/server/dictation'

it('spaces spoken words at both caret boundaries without splitting unspaced scripts', () => {
  expect(insertDictation('Note:', 5, 'hello')).toEqual({ text: 'Note: hello', caret: 11 })
  expect(insertDictation('Приветмир', 6, 'мой')).toEqual({ text: 'Привет мой мир', caret: 11 })
  expect(insertDictation('Run ().', 5, 'now')).toEqual({ text: 'Run (now).', caret: 8 })
  expect(insertDictation('帮我。', 2, '跑测试')).toEqual({ text: '帮我跑测试。', caret: 5 })
})

it('probes the daemon’s Hex executable and selected model without requesting a recording', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'review-hex-test-'))
  try {
    vi.stubEnv('PATH', dir)
    const probe = async () => (await dictationStatus()).status
    expect(await probe()).toBe('not-installed')
    const hex = path.join(dir, 'hex')
    await writeFile(hex, `#!/bin/sh
[ "$*" = "status --json" ] || exit 1
echo "$HEX_FIXTURE"
`)
    await chmod(hex, 0o700)
    for (const [model, status] of [
      [{ installed: false }, 'no-model'],
      [{ installed: false, preparing: 'loading' }, 'preparing'],
      [{ installed: true }, 'ready'],
    ] as const) {
      vi.stubEnv('HEX_FIXTURE', JSON.stringify({ model }))
      expect(await probe()).toBe(status)
    }
  } finally {
    vi.unstubAllEnvs()
    await rm(dir, { recursive: true, force: true })
  }
})
