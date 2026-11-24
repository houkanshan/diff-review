import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  MAX_DIFF_SCROLL_ENTRIES,
  captureDiffScrollAnchor,
  fileAtScrollTop,
  readDiffScroll,
  resolveDiffScrollTarget,
  writeDiffScroll,
  type DiffScrollLocator,
} from '../src/client/diffScrollMemory'

afterEach(() => vi.unstubAllGlobals())

function storageWindow() {
  const values = new Map<string, string>()
  vi.stubGlobal('window', {
    localStorage: {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => { values.set(key, value) },
      removeItem: (key: string) => { values.delete(key) },
    },
  })
  return values
}

/** Files of 20px lines (new side numbered from 1) after a 40px header. */
function locator(fileTops: Record<string, number | null>, options: { linesLaidOut?: boolean } = {}): DiffScrollLocator {
  const files = Object.entries(fileTops).map(([id, top]) => ({ id, top }))
  return {
    fileAt: (scrollTop) => fileAtScrollTop(scrollTop, files),
    fileTop: (id) => fileTops[id] ?? null,
    lineAt(_fileId, fileTop, scrollTop) {
      if (options.linesLaidOut === false) return null
      const number = Math.max(1, Math.ceil((scrollTop - fileTop - 40) / 20) + 1)
      return { line: { side: 'new', number }, top: fileTop + 40 + (number - 1) * 20 }
    },
    lineTop(_fileId, fileTop, line) {
      if (options.linesLaidOut === false) return null
      return fileTop + 40 + (line.number - 1) * 20
    },
  }
}

describe('diff scroll anchors', () => {
  it('anchors to the first line at the viewport top in the file there', () => {
    const anchor = captureDiffScrollAnchor('k1', 655, locator({ 'a.ts': 0, 'b.ts': 400, 'c.ts': 1000 }))
    expect(anchor).toEqual({
      contentKey: 'k1',
      fileId: 'b.ts',
      fileOffset: 255,
      line: { side: 'new', number: 12 },
      lineOffset: -5,
      scrollTop: 655,
    })
  })

  it('picks the first file when the viewport is above every file', () => {
    expect(fileAtScrollTop(20, [{ id: 'x', top: undefined }, { id: 'a.ts', top: 80 }])).toEqual({ id: 'a.ts', top: 80 })
    expect(fileAtScrollTop(20, [])).toBeNull()
  })

  it('follows the anchored line when heights above it change', () => {
    const anchor = captureDiffScrollAnchor('k1', 655, locator({ 'a.ts': 0, 'b.ts': 400 }))
    expect(resolveDiffScrollTarget(anchor, 'k1', locator({ 'a.ts': 0, 'b.ts': 900 })))
      .toEqual({ position: 1155, exact: true })
  })

  it('uses the file offset as an inexact estimate until the line is laid out', () => {
    const anchor = captureDiffScrollAnchor('k1', 655, locator({ 'b.ts': 400 }))
    expect(resolveDiffScrollTarget(anchor, 'k1', locator({ 'b.ts': 500 }, { linesLaidOut: false })))
      .toEqual({ position: 755, exact: false })
  })

  it('falls back to the raw position for the same patch when the file is not measured', () => {
    const anchor = captureDiffScrollAnchor('k1', 655, locator({ 'b.ts': 400 }))
    expect(resolveDiffScrollTarget(anchor, 'k1', locator({ 'b.ts': null })))
      .toEqual({ position: 655, exact: true })
  })

  it('restores within the anchored file only when the patch changed', () => {
    const anchor = captureDiffScrollAnchor('k1', 655, locator({ 'b.ts': 400 }))
    expect(resolveDiffScrollTarget(anchor, 'k2', locator({ 'b.ts': 100 }))).toEqual({ position: 355, exact: true })
    expect(resolveDiffScrollTarget(anchor, 'k2', locator({ 'a.ts': 0 }))).toBeNull()
  })

  it('falls back to the file header, not the stale offset, when a changed patch lost the line', () => {
    const anchor = captureDiffScrollAnchor('k1', 655, locator({ 'b.ts': 400 }))
    // b.ts shrank: the old 255px offset would land in c.ts at 600.
    expect(resolveDiffScrollTarget(anchor, 'k2', locator({ 'b.ts': 400, 'c.ts': 600 }, { linesLaidOut: false })))
      .toEqual({ position: 400, exact: false })
  })
})

describe('diff scroll storage', () => {
  const anchorAt = (scrollTop: number) => captureDiffScrollAnchor('k1', scrollTop, locator({ 'a.ts': 0 }))

  it('stores one position per viewed diff', () => {
    storageWindow()
    writeDiffScroll('drs_1:a..b', anchorAt(655))
    writeDiffScroll('drs_2:..', anchorAt(1200))
    expect(readDiffScroll('drs_1:a..b')).toEqual(anchorAt(655))
    expect(readDiffScroll('drs_2:..')).toMatchObject({ scrollTop: 1200 })
    expect(readDiffScroll('drs_1:a..c')).toBeNull()
  })

  it('clears the entry when the reader returns to the top', () => {
    const values = storageWindow()
    writeDiffScroll('drs_1', anchorAt(655))
    writeDiffScroll('drs_1', anchorAt(0))
    expect(readDiffScroll('drs_1')).toBeNull()
    expect(values.has('diff-review-scroll-positions')).toBe(false)
  })

  it('keeps only the most recently written entries', () => {
    storageWindow()
    for (let index = 0; index <= MAX_DIFF_SCROLL_ENTRIES; index += 1) {
      writeDiffScroll(`drs_${index}`, anchorAt(100), 1000 + index)
    }
    expect(readDiffScroll('drs_0')).toBeNull()
    expect(readDiffScroll('drs_1')).not.toBeNull()
    expect(readDiffScroll(`drs_${MAX_DIFF_SCROLL_ENTRIES}`)).not.toBeNull()
  })

  it('ignores corrupt storage', () => {
    const values = storageWindow()
    values.set('diff-review-scroll-positions', '{not json')
    expect(readDiffScroll('drs_1')).toBeNull()
    values.set('diff-review-scroll-positions', JSON.stringify({ drs_1: { contentKey: 'k', fileId: 3 } }))
    expect(readDiffScroll('drs_1')).toBeNull()
    writeDiffScroll('drs_2', anchorAt(100))
    expect(readDiffScroll('drs_2')).not.toBeNull()
  })
})
