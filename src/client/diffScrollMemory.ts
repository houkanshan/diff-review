import { readStoredValue, writeStoredValue } from './browserStorage'

export interface DiffScrollLine {
  side: 'old' | 'new'
  number: number
}

/**
 * Where the reader left a diff: the first line at the top of the viewport
 * (and its file), plus the patch it was measured against. Line anchors survive
 * virtualizer height estimates, lazy loading, and renderer or layout changes
 * better than a raw scrollTop.
 */
export interface DiffScrollAnchor {
  contentKey: string
  fileId: string | null
  /** scrollTop minus the file's top. */
  fileOffset: number
  line: DiffScrollLine | null
  /** scrollTop minus the line's top. */
  lineOffset: number
  scrollTop: number
}

/** Renderer-specific geometry in scroller content coordinates. */
export interface DiffScrollLocator {
  /** The file at the viewport top: the last file starting at or above it, else the first file. */
  fileAt(scrollTop: number): { id: string; top: number } | null
  fileTop(id: string): number | null
  /** The first line at or below the viewport top inside a file. */
  lineAt(fileId: string, fileTop: number, scrollTop: number): { line: DiffScrollLine; top: number } | null
  lineTop(fileId: string, fileTop: number, line: DiffScrollLine): number | null
}

interface StoredEntry extends DiffScrollAnchor {
  at: number
}

const STORAGE_KEY = 'diff-review-scroll-positions'
export const MAX_DIFF_SCROLL_ENTRIES = 100

export function captureDiffScrollAnchor(
  contentKey: string,
  scrollTop: number,
  locator: DiffScrollLocator,
): DiffScrollAnchor {
  const file = locator.fileAt(scrollTop)
  if (file == null) return { contentKey, fileId: null, fileOffset: 0, line: null, lineOffset: 0, scrollTop }
  const line = locator.lineAt(file.id, file.top, scrollTop)
  return {
    contentKey,
    fileId: file.id,
    fileOffset: scrollTop - file.top,
    line: line?.line ?? null,
    lineOffset: line == null ? 0 : scrollTop - line.top,
    scrollTop,
  }
}

/**
 * Where to scroll for a stored anchor. `exact` is false while the anchored line
 * is not laid out yet; scrolling to the estimate brings it into view so a later
 * frame can resolve it. Null leaves the view alone.
 *
 * Same patch: the anchored line, else the file offset, else the raw scrollTop.
 * Changed patch: only within the anchored file, if it is still part of the diff; the old file
 * offset may now point past the file's end, so an unresolved line falls back to the file header.
 */
export function resolveDiffScrollTarget(
  anchor: DiffScrollAnchor,
  contentKey: string,
  locator: Pick<DiffScrollLocator, 'fileTop' | 'lineTop'>,
): { position: number; exact: boolean } | null {
  const sameContent = anchor.contentKey === contentKey
  const fileTop = anchor.fileId == null ? null : locator.fileTop(anchor.fileId)
  if (anchor.fileId == null || fileTop == null) {
    return sameContent ? { position: Math.max(0, anchor.scrollTop), exact: true } : null
  }
  if (anchor.line != null) {
    const lineTop = locator.lineTop(anchor.fileId, fileTop, anchor.line)
    if (lineTop != null) return { position: Math.max(0, lineTop + anchor.lineOffset), exact: true }
  }
  if (!sameContent) return { position: Math.max(0, fileTop), exact: anchor.line == null }
  return { position: Math.max(0, fileTop + anchor.fileOffset), exact: anchor.line == null }
}

function readEntries(): Record<string, StoredEntry> {
  const raw = readStoredValue(STORAGE_KEY)
  if (raw == null) return {}
  try {
    const parsed: unknown = JSON.parse(raw)
    if (parsed == null || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const entries: Record<string, StoredEntry> = {}
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      const entry = parseEntry(value)
      if (entry != null) entries[key] = entry
    }
    return entries
  } catch {
    return {}
  }
}

function parseEntry(value: unknown): StoredEntry | null {
  if (value == null || typeof value !== 'object') return null
  const { contentKey, fileId, fileOffset, line, lineOffset, scrollTop, at } = value as Record<string, unknown>
  if (typeof contentKey !== 'string') return null
  if (fileId !== null && typeof fileId !== 'string') return null
  const numbers = [fileOffset, lineOffset, scrollTop, at]
  if (!numbers.every((number) => typeof number === 'number' && Number.isFinite(number))) return null
  let parsedLine: DiffScrollLine | null = null
  if (line != null) {
    const { side, number } = line as Record<string, unknown>
    if ((side !== 'old' && side !== 'new') || typeof number !== 'number' || !Number.isInteger(number)) return null
    parsedLine = { side, number }
  }
  return {
    contentKey,
    fileId,
    fileOffset: fileOffset as number,
    line: parsedLine,
    lineOffset: lineOffset as number,
    scrollTop: scrollTop as number,
    at: at as number,
  }
}

/** The stored position for one viewed diff. */
export function readDiffScroll(viewKey: string): DiffScrollAnchor | null {
  const entry = readEntries()[viewKey]
  if (entry == null) return null
  const { at: _at, ...anchor } = entry
  return anchor
}

/** Store a position; a position at the very top clears the entry. Keeps the newest entries only. */
export function writeDiffScroll(viewKey: string, anchor: DiffScrollAnchor, now = Date.now()): void {
  const entries = readEntries()
  if (anchor.scrollTop <= 0) {
    if (!(viewKey in entries)) return
    delete entries[viewKey]
  } else {
    entries[viewKey] = {
      ...anchor,
      fileOffset: Math.round(anchor.fileOffset),
      lineOffset: Math.round(anchor.lineOffset),
      scrollTop: Math.round(anchor.scrollTop),
      at: now,
    }
  }
  const kept = Object.entries(entries)
    .sort((left, right) => right[1].at - left[1].at)
    .slice(0, MAX_DIFF_SCROLL_ENTRIES)
  writeStoredValue(STORAGE_KEY, kept.length === 0 ? null : JSON.stringify(Object.fromEntries(kept)))
}

/** Last file starting at or above the viewport top, else the first file. */
export function fileAtScrollTop(
  scrollTop: number,
  files: Iterable<{ id: string; top: number | null | undefined }>,
): { id: string; top: number } | null {
  let first: { id: string; top: number } | null = null
  let current: { id: string; top: number } | null = null
  for (const file of files) {
    if (file.top == null) continue
    const entry = { id: file.id, top: file.top }
    if (first == null || entry.top < first.top) first = entry
    if (entry.top <= scrollTop + 1 && (current == null || entry.top >= current.top)) current = entry
  }
  return current ?? first
}
