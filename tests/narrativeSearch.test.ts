import { afterEach, describe, expect, it, vi } from 'vitest'
import { hydratePartialDiff, parsePatchFiles } from '@pierre/diffs'
import { NarrativeSearch, searchNarrativeFile } from '../src/client/narrativeSearch'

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

describe('narrative search across the virtualized render window', () => {
  afterEach(() => vi.unstubAllGlobals())

  type Panel = { search(params: SearchParams): { matches: { itemId: string }[]; preferredMatch?: { itemId: string } } }
  type SearchParams = typeof params
  const FILE_HEIGHT = 1000
  const names = Array.from({ length: 10 }, (_, index) => `file${index}.ts`)

  /** Ten stacked files with the reader at `scrollTop`; only files near it are mounted. */
  function searchAt(scrollTop: number, instances: Map<string, object> = new Map(), stickyHeader = true) {
    const box = (top: number) => ({ getBoundingClientRect: () => ({ top }) }) as unknown as HTMLElement
    const near = (id: string) => Math.abs(names.indexOf(id) * FILE_HEIGHT - scrollTop) < 2 * FILE_HEIGHT
    const search = new NarrativeSearch({
      files: () => names.map((id) => ({ id, fileDiff: parse(), collapsed: false })),
      options: () => ({ diffStyle: 'unified', stickyHeader }),
      instance: (id) => instances.get(id) as never,
      article: (id) => box(names.indexOf(id) * FILE_HEIGHT - scrollTop),
      node: (id) => near(id) ? box(0) : undefined,
      scroller: () => box(0),
      panelAnchor: () => null,
      scrollToLine: () => {},
    })
    return (search as unknown as Panel).search(params)
  }

  it('starts from the reader’s position when files above and below are not mounted', () => {
    expect(searchAt(0).preferredMatch?.itemId).toBe('file1.ts')
    expect(searchAt(8500).preferredMatch?.itemId).toBe('file9.ts')
    expect(searchAt(99_999).preferredMatch?.itemId).toBe('file0.ts')
  })

  it('treats lines at the top as visible when headers do not stick', () => {
    expect(searchAt(0, new Map(), false).preferredMatch?.itemId).toBe('file0.ts')
  })

  it.each([[true, 1], [false, 0]])('going to a match near the top with sticky headers %s scrolls %i times', (stickyHeader, scrolls) => {
    vi.stubGlobal('requestAnimationFrame', () => 1)
    const scrollToLine = vi.fn()
    const box = { clientHeight: 400, getBoundingClientRect: () => ({ top: 0 }) } as unknown as HTMLElement
    const search = new NarrativeSearch({
      files: () => [], options: () => ({ stickyHeader }),
      instance: () => ({ getLinePosition: () => ({ top: 40, height: 16 }) }) as never,
      article: () => box, node: () => box, scroller: () => box, panelAnchor: () => null, scrollToLine,
    })
    const [match] = searchNarrativeFile({ id: 'a.ts', fileDiff: parse() }, params, { diffStyle: 'unified' })
    ;(search as unknown as { goTo(target: typeof match): void }).goTo(match)
    expect(scrollToLine).toHaveBeenCalledTimes(scrolls)
  })

  it('uses the expanded context of a file outside the render window', () => {
    const asked: string[] = []
    const instance = {
      fileDiff: parse(),
      getLinePosition: () => ({ top: 100, height: 16 }),
      getExpandedHunksForSearch: () => { asked.push('file0.ts'); return new Map([[0, { fromStart: 0, fromEnd: 3 }]]) },
    }
    searchAt(8500, new Map([['file0.ts', instance]]))
    expect(asked).not.toHaveLength(0)
  })
})
