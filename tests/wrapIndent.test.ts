import { describe, expect, it } from 'vitest'
import { isProseFile, wrapIndent } from '../src/client/wrapIndent'

describe('wrapIndent', () => {
  it.each([
    ['return value', 2],
    ['    return value\n', 6],
    ['\t\treturn value', 4 + 2],
    [' \treturn value', 2 + 2],
    ['   a\tb', 6],
    ['', 2],
    ['- not a list in code', 2],
  ])('leaves room for the arrow after the indentation of %j', (line, expected) => {
    expect(wrapIndent(line, false)).toBe(expected)
  })

  it.each([
    ['A paragraph', 0],
    ['# Heading', 0],
    ['1. Run the migration', 3],
    ['   - Check the rows', 5],
    ['   - [ ] Confirm the index', 9],
    ['> Keep the build', 2],
    ['> - [x] Quoted task', 8],
    ['*emphasis* is not a list', 0],
    ['2026 was a year', 0],
  ])('aligns with the Markdown text of %j', (line, expected) => {
    expect(wrapIndent(line, true)).toBe(expected)
  })

  it('treats only Markdown files as prose', () => {
    expect(isProseFile('docs/README.md')).toBe(true)
    expect(isProseFile('src/markdown.ts')).toBe(false)
  })
})
