import { useEffect, useRef } from 'react'
import type { FileDiffMetadata, SelectionSide } from '@pierre/diffs'
import {
  captureDiffScrollAnchor,
  fileAtScrollTop,
  readDiffScroll,
  resolveDiffScrollTarget,
  writeDiffScroll,
  type DiffScrollAnchor,
  type DiffScrollLine,
  type DiffScrollLocator,
} from './diffScrollMemory'

const SAVE_DELAY_MS = 200
const MAX_RESTORE_MS = 8000
/** Stop once the anchored line has stayed in place this long. */
const STABLE_MS = 600
/** Scrolls this long after input or navigation count as the reader's; later ones are layout settling. */
const INTENT_WINDOW_MS = 1500
/** A longer pause than this between scroll events ends the momentum of a touch scroll. */
const MOMENTUM_GAP_MS = 250

export interface DiffScrollMemoryOptions {
  /** The scrolling `.diff-view` element; a new element restores the stored position. */
  scroller: HTMLElement | null
  /** What is being viewed: review session (a target at one revision) plus commit selection. */
  viewKey: string
  /** Hash of the patch on screen; a stored position for a different patch only restores within its file. */
  contentKey: string
  locator(scroller: HTMLElement): DiffScrollLocator
}

export interface DiffScrollMemory {
  /** Explicit navigation (file, annotation, scope jumps): stop any restore and remember where it lands. */
  navigated(): void
}

/** Remembers the diff scroll position per viewed diff and restores it when that diff mounts or comes back. */
export function useDiffScrollMemory(options: DiffScrollMemoryOptions): DiffScrollMemory {
  const latest = useRef(options)
  latest.current = options
  const restoreFrame = useRef<number | null>(null)
  const lastIntent = useRef(Number.NEGATIVE_INFINITY)
  const cancelRestore = useRef(() => {
    if (restoreFrame.current != null) window.cancelAnimationFrame(restoreFrame.current)
    restoreFrame.current = null
  }).current
  const markIntent = useRef(() => {
    cancelRestore()
    lastIntent.current = performance.now()
  }).current

  const { scroller, viewKey } = options

  // Capture an anchor once per frame while scrolling; write it after scrolling pauses and before the
  // view or scroller changes, under the view that was on screen when it was captured.
  const pending = useRef<{ viewKey: string; anchor: DiffScrollAnchor } | null>(null)
  const saveTimer = useRef<number | null>(null)
  const flushSave = useRef(() => {
    if (saveTimer.current != null) window.clearTimeout(saveTimer.current)
    saveTimer.current = null
    const entry = pending.current
    pending.current = null
    if (entry != null) writeDiffScroll(entry.viewKey, entry.anchor)
  }).current

  useEffect(() => {
    if (scroller == null) return
    let frame: number | null = null
    let scrolledViewKey: string | null = null
    // A held pointer or touch (scrollbar drag, slow touch scroll) stays reader intent until it ends.
    let gestureActive = false
    const startGesture = () => {
      gestureActive = true
      markIntent()
    }
    // A flick on a phone keeps scrolling for several seconds, longer than the intent window.
    let momentumAt: number | null = null
    const endGesture = () => {
      if (!gestureActive) return
      gestureActive = false
      markIntent()
      momentumAt = performance.now()
    }
    const capture = () => {
      frame = null
      const current = latest.current
      // Only the reader's scrolling is recorded. Restores, scroll resets, and files above the viewport
      // loading or resizing also move scrollTop; recording those could store a transient position.
      if (!gestureActive && performance.now() - lastIntent.current > INTENT_WINDOW_MS) return
      if (!scroller.isConnected || scrolledViewKey !== current.viewKey) return
      pending.current = {
        viewKey: current.viewKey,
        anchor: captureDiffScrollAnchor(current.contentKey, scroller.scrollTop, current.locator(scroller)),
      }
      if (saveTimer.current != null) window.clearTimeout(saveTimer.current)
      saveTimer.current = window.setTimeout(flushSave, SAVE_DELAY_MS)
    }
    const onScroll = () => {
      if (momentumAt != null) {
        const now = performance.now()
        const continues = now - momentumAt <= MOMENTUM_GAP_MS
        momentumAt = continues ? now : null
        if (continues) lastIntent.current = now
      }
      scrolledViewKey = latest.current.viewKey
      if (frame == null) frame = window.requestAnimationFrame(capture)
    }
    // Wheel, touch, scrollbar drags, and keyboard scrolling all start with one of these.
    const listenerOptions = { capture: true, passive: true } as const
    const inputs = ['wheel', 'keydown'] as const
    const gestureStarts = ['pointerdown', 'touchstart'] as const
    const gestureEnds = ['pointerup', 'pointercancel', 'touchend', 'touchcancel', 'blur'] as const
    for (const event of inputs) scroller.addEventListener(event, markIntent, listenerOptions)
    for (const event of gestureStarts) scroller.addEventListener(event, startGesture, listenerOptions)
    for (const event of gestureEnds) window.addEventListener(event, endGesture, listenerOptions)
    scroller.addEventListener('scroll', onScroll, { passive: true })
    window.addEventListener('pagehide', flushSave)
    return () => {
      if (frame != null) window.cancelAnimationFrame(frame)
      flushSave()
      for (const event of inputs) scroller.removeEventListener(event, markIntent, listenerOptions)
      for (const event of gestureStarts) scroller.removeEventListener(event, startGesture, listenerOptions)
      for (const event of gestureEnds) window.removeEventListener(event, endGesture, listenerOptions)
      scroller.removeEventListener('scroll', onScroll)
      window.removeEventListener('pagehide', flushSave)
    }
  }, [flushSave, markIntent, scroller])

  // Restore once per mounted scroller and view, only when a position is stored.
  useEffect(() => {
    cancelRestore()
    if (scroller == null) return
    // The previous view's last position must not wait for, or be overwritten by, this view's restore.
    flushSave()
    const anchor = readDiffScroll(viewKey)
    if (anchor == null) return
    const started = performance.now()
    let stableSince: number | null = null
    const step = () => {
      restoreFrame.current = null
      const current = latest.current
      if (!scroller.isConnected || current.viewKey !== viewKey) return
      // Re-resolve every frame: virtualized and lazily loaded files settle their heights over time.
      const target = resolveDiffScrollTarget(anchor, current.contentKey, current.locator(scroller))
      if (target == null) return
      // Assign directly: Pierre's position scrollTo lands tens of pixels away from the requested offset.
      const now = performance.now()
      if (Math.abs(scroller.scrollTop - target.position) >= 2) {
        stableSince = null
        scroller.scrollTop = target.position
      } else if (target.exact) {
        stableSince ??= now
      }
      if ((stableSince != null && now - stableSince >= STABLE_MS) || now - started >= MAX_RESTORE_MS) return
      restoreFrame.current = window.requestAnimationFrame(step)
    }
    // Two frames: let the renderer lay out and run after scroll resets queued for a session change.
    restoreFrame.current = window.requestAnimationFrame(() => {
      restoreFrame.current = window.requestAnimationFrame(step)
    })
    // Reader input cancels the restore through markIntent.
    return cancelRestore
  }, [cancelRestore, flushSave, scroller, viewKey])

  return { navigated: markIntent }
}

/** The Pierre per-file layout API used for line anchors. */
export interface PierreFileLayout {
  fileDiff?: FileDiffMetadata
  getNumericScrollAnchor(localTop: number): { lineNumber: number; side?: SelectionSide; top: number } | undefined
  getLinePosition(lineNumber: number, side?: SelectionSide): { top: number; height: number } | undefined
}

/** Pierre renderers: file tops from the caller, line geometry from each file's virtualized instance. */
export function pierreScrollLocator(
  files: Iterable<{ id: string; top: number | null | undefined }>,
  instanceFor: (id: string) => PierreFileLayout | undefined,
): DiffScrollLocator {
  const tops = new Map<string, number>()
  for (const file of files) if (file.top != null) tops.set(file.id, file.top)
  return {
    fileAt: (scrollTop) => fileAtScrollTop(scrollTop, [...tops].map(([id, top]) => ({ id, top }))),
    fileTop: (id) => tops.get(id) ?? null,
    lineAt(fileId, fileTop, scrollTop) {
      const anchor = instanceFor(fileId)?.getNumericScrollAnchor(scrollTop - fileTop)
      if (anchor == null) return null
      return {
        line: { side: anchor.side === 'deletions' ? 'old' : 'new', number: anchor.lineNumber },
        top: fileTop + anchor.top,
      }
    },
    lineTop(fileId, fileTop, line) {
      const position = instanceFor(fileId)?.getLinePosition(line.number, line.side === 'old' ? 'deletions' : 'additions')
      return position == null ? null : fileTop + position.top
    },
  }
}

/** Difftastic: plain DOM articles with line rows marked by `data-dft-old` / `data-dft-new`. */
export function difftasticScrollLocator(scroller: HTMLElement): DiffScrollLocator {
  const origin = scroller.getBoundingClientRect().top - scroller.scrollTop
  const articles = new Map<string, HTMLElement>()
  for (const node of scroller.querySelectorAll<HTMLElement>('article[data-file-id]')) {
    if (node.dataset.fileId != null) articles.set(node.dataset.fileId, node)
  }
  const topOf = (node: Element) => node.getBoundingClientRect().top - origin
  return {
    fileAt: (scrollTop) => fileAtScrollTop(scrollTop, [...articles].map(([id, node]) => ({ id, top: topOf(node) }))),
    fileTop: (id) => {
      const node = articles.get(id)
      return node == null ? null : topOf(node)
    },
    lineAt(fileId, _fileTop, scrollTop) {
      const rows = articles.get(fileId)?.querySelectorAll<HTMLElement>('[data-dft-old],[data-dft-new]')
      if (rows == null) return null
      // Rows are in document order, so their tops never decrease: binary search for the first visible one.
      let low = 0
      let high = rows.length
      while (low < high) {
        const middle = (low + high) >>> 1
        if (topOf(rows[middle]!) < scrollTop) low = middle + 1
        else high = middle
      }
      for (let index = low; index < rows.length; index += 1) {
        const line = difftasticRowLine(rows[index]!)
        if (line != null) return { line, top: topOf(rows[index]!) }
      }
      return null
    },
    lineTop(fileId, _fileTop, line) {
      const row = articles.get(fileId)?.querySelector(`[data-dft-${line.side}="${String(line.number)}"]`)
      return row == null ? null : topOf(row)
    },
  }
}

function difftasticRowLine(row: HTMLElement): DiffScrollLine | null {
  const newLine = Number(row.dataset.dftNew)
  if (row.dataset.dftNew != null && Number.isInteger(newLine)) return { side: 'new', number: newLine }
  const oldLine = Number(row.dataset.dftOld)
  if (row.dataset.dftOld != null && Number.isInteger(oldLine)) return { side: 'old', number: oldLine }
  return null
}

/** Narrative Pierre: file tops from DOM articles in normal flow. */
export function domFileTops(scroller: HTMLElement): Array<{ id: string; top: number }> {
  const origin = scroller.getBoundingClientRect().top - scroller.scrollTop
  const tops: Array<{ id: string; top: number }> = []
  for (const node of scroller.querySelectorAll<HTMLElement>('article[data-file-id]')) {
    const id = node.dataset.fileId
    if (id != null) tops.push({ id, top: node.getBoundingClientRect().top - origin })
  }
  return tops
}
