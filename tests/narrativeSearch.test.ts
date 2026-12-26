import { describe, expect, it } from 'vitest'
import { hydratePartialDiff, parsePatchFiles } from '@pierre/diffs'
import { searchNarrativeFile } from '../src/client/narrativeSearch'

const params = { text: 'needle', replaceText: '', caseSensitive: false, wholeWord: false, regex: false }
const parse = () => parsePatchFiles([
  'diff --git a/a.ts b/a.ts', '--- a/a.ts', '+++ b/a.ts', '@@ -10,3 +10,3 @@',
  ' context needle', '-old needle', '+new Needle needle', ' tail', '',
].join('\n'))[0].files[0]
const found = (matches: ReturnType<typeof searchNarrativeFile>) =>
  matches.map((match) => `${match.side}:${match.lineNumber}:${match.startCharacter}`)

describe('narrative search', () => {
  it('counts a unified context line once and keeps display order', () => {
    expect(found(searchNarrativeFile({ id: 'a.ts', fileDiff: parse() }, params, { diffStyle: 'unified' })))
      .toEqual(['additions:10:8', 'deletions:11:4', 'additions:11:4', 'additions:11:11'])
  })

  it('finds a split context line on both sides, as it is shown', () => {
    expect(found(searchNarrativeFile({ id: 'a.ts', fileDiff: parse() }, params, { diffStyle: 'split' })))
      .toEqual(['deletions:10:8', 'additions:10:8', 'deletions:11:4', 'additions:11:4', 'additions:11:11'])
  })

  it('applies matching options and the match limit', () => {
    const file = { id: 'a.ts', fileDiff: parse() }
    expect(found(searchNarrativeFile(file, { ...params, text: 'Needle', caseSensitive: true }, { diffStyle: 'unified' })))
      .toEqual(['additions:11:4'])
    expect(searchNarrativeFile(file, params, { diffStyle: 'unified', limit: 2 })).toHaveLength(2)
  })

  it('searches hidden context only once the reader expands it', () => {
    const lines = Array.from({ length: 20 }, (_, index) => index === 7 ? 'hidden needle\n' : `line ${index + 1}\n`)
    lines.splice(9, 3, 'context needle\n', 'old needle\n', 'tail\n')
    const next = [...lines]
    next[10] = 'new Needle needle\n'
    const fileDiff = hydratePartialDiff('merge', parse(), {
      oldFile: { name: 'a.ts', contents: lines.join('') }, newFile: { name: 'a.ts', contents: next.join('') },
    })
    const search = (expandedHunks?: Map<number, { fromStart: number; fromEnd: number }>) =>
      found(searchNarrativeFile({ id: 'a.ts', fileDiff }, params, { diffStyle: 'unified', expandedHunks }))
    expect(search()).not.toContain('additions:8:7')
    expect(search(new Map([[0, { fromStart: 0, fromEnd: 3 }]]))).toContain('additions:8:7')
  })
})
