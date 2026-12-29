import { describe, expect, it } from 'vitest'
import { dictationTarget } from '../src/client/dictationShortcut'

const body = new EventTarget()
const target = (name: string, usedAt: number, options: { reachable?: boolean; inUse?: boolean; recording?: boolean } = {}) => {
  const field = new EventTarget()
  return {
    name, field, usedAt: () => usedAt, recording: options.recording ?? false,
    reachable: () => options.reachable ?? true, inUse: () => options.inUse ?? true,
    contains: (path: readonly EventTarget[]) => path.includes(field),
  }
}
const chosen = (targets: ReturnType<typeof target>[], path = [body], editing = false) =>
  dictationTarget(targets, path, editing)?.name

describe('dictation shortcut target', () => {
  it('finds the field used last when nothing is focused', () => {
    expect(chosen([target('annotation', 2), target('chat', 1)])).toBe('annotation')
    expect(chosen([target('annotation', 2), target('chat', 3)])).toBe('chat')
  })

  it('prefers the focused field and never takes over from another one', () => {
    const chat = target('chat', 1)
    expect(chosen([target('annotation', 2), chat], [chat.field, body], true)).toBe('chat')
    expect(chosen([chat], [new EventTarget(), body], true)).toBeUndefined()
  })

  it('finishes the current recording first', () => {
    expect(chosen([target('annotation', 2), target('chat', 1, { recording: true })])).toBe('chat')
  })

  it('skips hidden fields, unused standing fields and clients that are not in use', () => {
    expect(chosen([target('hidden', 3, { reachable: false }), target('standing', 0), target('other', 4, { inUse: false })])).toBeUndefined()
  })
})
