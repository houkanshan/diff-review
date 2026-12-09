import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { scopeStylesForHost } from '../src/client/hostStyles'

describe('host-scoped client styles', () => {
  it('moves document, theme, breakpoint and viewport rules onto the host box', () => {
    const scoped = scopeStylesForHost(readFileSync('src/client/styles.css', 'utf8'))
    expect(scoped).toContain(":host([data-theme='dark'])")
    expect(scoped).toContain(":host(:not([data-theme='light'])) .markdown-highlighted-code")
    expect(scoped).toContain('.diff-review-host-root.resizing-panels')
    expect(scoped).toContain('@container (max-width: 940px)')
    expect(scoped).toContain('calc(100cqw - 36px)')
    expect(scoped).toContain('min-height: 100cqh')
    expect(scoped).not.toMatch(/:root\b|@media \(max-width|\d[ds]?v[wh]\b/)
  })

  it('rejects document-scoped rules it does not know how to scope', () => {
    expect(() => scopeStylesForHost('html { color: red; }')).toThrow(/document-scoped/)
    expect(() => scopeStylesForHost('.x { height: 50svh; }')).not.toThrow()
  })
})
