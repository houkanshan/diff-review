import { nearestVisibleLine } from './annotationPlacement'

export type StickyRangeGeometry = {
  startBottom: number
  endBottom: number
  viewportTop: number
  viewportBottom: number
  fileTop: number
  fileBottom: number
}

export function stickyRangeIntersectsViewport(geometry: StickyRangeGeometry): boolean {
  return geometry.startBottom < geometry.viewportBottom && geometry.endBottom > geometry.viewportTop
}

export type StickyOverlayMode = 'hidden' | 'dock' | 'indoc'

export function rangeOccupiesDockEdge(
  geometry: StickyRangeGeometry,
  cardHeight: number,
): boolean {
  return geometry.startBottom < geometry.viewportBottom &&
    geometry.endBottom >= geometry.viewportBottom - cardHeight
}

export function stickyOverlayMode(
  geometry: StickyRangeGeometry,
  cardHeight: number,
  inDocTop: number | null,
): StickyOverlayMode {
  if (!fileOccupiesDockEdge(geometry.fileTop, geometry.fileBottom, geometry.viewportBottom)) {
    return 'hidden'
  }
  if (inDocTop != null && inDocTop <= geometry.viewportBottom - cardHeight) return 'indoc'
  if (rangeOccupiesDockEdge(geometry, cardHeight)) return 'dock'
  return 'hidden'
}

const LINE_TYPE_BY_SIDE = {
  old: 'change-deletion',
  new: 'change-addition',
} as const

function lineNumberOf(element: HTMLElement): number {
  return Number(element.dataset.line ?? element.dataset.columnNumber)
}

function pierreLineMatchesSide(element: HTMLElement, side: 'old' | 'new'): boolean {
  const lineType = element.dataset.lineType
  if (lineType === LINE_TYPE_BY_SIDE[side]) return true
  if (lineType !== 'context' && lineType !== 'context-expanded') return false
  if (element.closest('[data-deletions]') != null) return side === 'old'
  if (element.closest('[data-additions]') != null) return side === 'new'
  return true
}

function pierreFileNode(scroller: HTMLElement, filePath: string): HTMLElement | null {
  return [...scroller.querySelectorAll<HTMLElement>('diff-review-diffs')].find((node) => {
    const id = node.querySelector('[data-file-id]')?.getAttribute('data-file-id')
      ?? node.getAttribute('data-file-id')
    return id === filePath
  }) ?? null
}

function pierreFileRoot(scroller: HTMLElement, filePath: string): ShadowRoot | null {
  return pierreFileNode(scroller, filePath)?.shadowRoot ?? null
}

export function fileOccupiesDockEdge(
  fileTop: number,
  fileBottom: number,
  viewportBottom: number,
): boolean {
  return fileTop < viewportBottom && fileBottom >= viewportBottom - 4
}

type Side = 'old' | 'new'

function measureLines(root: ShadowRoot, origin: number) {
  const visible = { old: [] as VisibleLineSample[], new: [] as VisibleLineSample[] }
  type RankedLine = VisibleLineSample & { rank: number }
  const exact = { old: new Map<number, RankedLine>(), new: new Map<number, RankedLine>() }
  for (const element of root.querySelectorAll<HTMLElement>('[data-line-type]')) {
    const line = lineNumberOf(element)
    if (!Number.isFinite(line)) continue
    const type = element.dataset.lineType
    // Prefer changed lines, then context, then expanded context; prefer content over gutter.
    const rank = (type === 'context' ? 2 : type === 'context-expanded' ? 4 : 0)
      + (element.dataset.line == null ? 1 : 0)
    const sample = { line, bottom: element.getBoundingClientRect().bottom - origin, rank }
    for (const side of ['old', 'new'] as const) {
      if (!pierreLineMatchesSide(element, side)) continue
      visible[side].push(sample)
      if (rank < (exact[side].get(line)?.rank ?? Infinity)) exact[side].set(line, sample)
    }
  }
  return { visible, exact }
}

/** A snapshot lives for one overlay sync only: virtual rows can be recycled on the next scroll. */
export function createDockRangeReader(scroller: HTMLElement) {
  const origin = scroller.getBoundingClientRect().top
  const viewportBottom = scroller.clientHeight
  const files = new Map<string, HTMLElement>()
  for (const node of scroller.querySelectorAll<HTMLElement>('diff-review-diffs')) {
    const id = node.querySelector('[data-file-id]')?.getAttribute('data-file-id') ?? node.getAttribute('data-file-id')
    if (id && !files.has(id)) files.set(id, node)
  }
  function measure(filePath: string) {
    const file = files.get(filePath)
    const root = file?.shadowRoot
    if (!file || !root) return null
    const rect = file.getBoundingClientRect()
    const fileTop = rect.top - origin
    const fileBottom = rect.bottom - origin
    if (!fileOccupiesDockEdge(fileTop, fileBottom, viewportBottom)) return null
    const header = root.querySelector<HTMLElement>('[data-diffs-header]')
    const viewportTop = header ? Math.max(0, header.getBoundingClientRect().bottom - origin) : 0
    return { bounds: { fileTop, fileBottom, viewportTop, viewportBottom }, ...measureLines(root, origin) }
  }
  const cache = new Map<string, ReturnType<typeof measure>>()
  return (filePath: string, side: Side, startLine: number, endSide: Side, endLine: number): StickyRangeGeometry | null => {
    if (!cache.has(filePath)) cache.set(filePath, measure(filePath))
    const file = cache.get(filePath)
    if (!file) return null
    const start = file.exact[side].get(startLine)
    const end = file.exact[endSide].get(endLine)
    const { startBottom, endBottom } = start && end
      ? { startBottom: start.bottom, endBottom: end.bottom }
      : resolveUnmountedRangeEdges(startLine, endLine, start?.bottom ?? null, end?.bottom ?? null,
          file.visible[side], file.visible[endSide])
    if (startBottom == null || endBottom == null) return null
    return { ...file.bounds, startBottom, endBottom }
  }
}

export type VisibleLineSample = { line: number; bottom: number }

export function resolveUnmountedRangeEdges(
  startLine: number,
  endLine: number,
  startBottom: number | null,
  endBottom: number | null,
  startVisible: readonly VisibleLineSample[],
  endVisible: readonly VisibleLineSample[] = startVisible,
): { startBottom: number | null; endBottom: number | null } {
  const start = edgePresence(startLine, startVisible)
  const end = edgePresence(endLine, endVisible)
  const startFolded = !start.inside && start.before && start.after
  const endFolded = !end.inside && end.before && end.after
  const nextStart = startBottom ?? (startFolded
    ? sampleBottom(startVisible, nearestVisibleLine(startLine, startVisible.map(lineOf)))
    : startBottom)
  const nextEnd = endBottom ?? (endFolded
    ? sampleBottom(endVisible, nearestVisibleLine(endLine, endVisible.map(lineOf)))
    : endBottom)
  return {
    startBottom: nextStart == null && (start.inside || start.after)
      ? Number.NEGATIVE_INFINITY
      : nextStart,
    endBottom: nextEnd == null && (end.inside || end.before)
      ? Number.POSITIVE_INFINITY
      : nextEnd,
  }
}

function edgePresence(
  line: number,
  visible: readonly VisibleLineSample[],
): { before: boolean; inside: boolean; after: boolean } {
  let before = false
  let inside = false
  let after = false
  for (const sample of visible) {
    if (sample.line < line) before = true
    else if (sample.line > line) after = true
    else inside = true
  }
  return { before, inside, after }
}

/**
 * Bottom offset for a docked card, constrained like `position: sticky`: the
 * card's top never rises above the bottom of the range's first line, so a tall
 * card slides in with its range instead of covering the code above it.
 * `rangeStartBottom` and `viewportBottom` are scroller-relative; the result is
 * the distance from the dock edge (negative means partly below the edge).
 * `stackBottom` is null for the first card. A later card that cannot sit above
 * the stack without crossing its range start returns null (not docked), so
 * stacked cards never overlap.
 */
export function dockedCardBottom(
  rangeStartBottom: number,
  viewportBottom: number,
  stackBottom: number | null,
  cardHeight: number,
): number | null {
  const limit = viewportBottom - rangeStartBottom - cardHeight
  if (stackBottom == null) return Math.min(0, limit)
  return limit >= stackBottom ? stackBottom : null
}

export type DockObstacle = { top: number; bottom: number; left: number; right: number }

/**
 * Highest point a docked card may reach: below the range's first line and
 * below every visible in-doc annotation card that sits inside the range in the
 * same column. Nested or later-starting annotations are read first; the outer
 * card follows them in, like a sticky element pushed by its neighbours.
 */
export function dockCeiling(
  rangeStartBottom: number,
  viewportBottom: number,
  left: number,
  width: number,
  obstacles: readonly DockObstacle[],
): number {
  let ceiling = rangeStartBottom
  for (const obstacle of obstacles) {
    if (obstacle.top < rangeStartBottom - 1 || obstacle.top >= viewportBottom) continue
    if (obstacle.right <= left || obstacle.left >= left + width) continue
    ceiling = Math.max(ceiling, obstacle.bottom)
  }
  return ceiling
}

export type InDocCard = DockObstacle & { id: string; element: HTMLElement }

export function measureInDocCards(scroller: HTMLElement): InDocCard[] {
  const scrollerRect = scroller.getBoundingClientRect()
  const cards: InDocCard[] = []
  for (const card of scroller.querySelectorAll<HTMLElement>(
    '.inline-annotation[data-annotation-id]:not(.is-spacer)',
  )) {
    const rect = card.getBoundingClientRect()
    if (rect.height < 1 || rect.width < 1) continue
    cards.push({
      id: card.dataset.annotationId ?? '',
      element: card,
      top: rect.top - scrollerRect.top,
      bottom: rect.bottom - scrollerRect.top,
      left: rect.left - scrollerRect.left,
      right: rect.right - scrollerRect.left,
    })
  }
  return cards
}

export type StickyCardBox = {
  left: number
  width: number
  top?: number
  height?: number
}

export function measureStickyCardBox(
  scroller: HTMLElement,
  annotationId: string,
): StickyCardBox | null {
  const card = scroller.querySelector<HTMLElement>(`[data-annotation-id="${annotationId}"]`)
  if (card == null) return null
  const scrollerRect = scroller.getBoundingClientRect()
  const rect = card.getBoundingClientRect()
  if (rect.width < 2) return null
  return {
    left: rect.left - scrollerRect.left,
    width: rect.width,
    top: rect.top - scrollerRect.top,
    height: rect.height,
  }
}

export function overlayCardBox(
  scroller: HTMLElement,
  inDoc: StickyCardBox | null,
  columnLeft: number | null,
): StickyCardBox {
  const left = inDoc?.left ?? columnLeft ?? 52
  const width = inDoc?.width
    ?? Math.min(590, Math.max(200, scroller.clientWidth - left - 8))
  return {
    left,
    width,
    top: inDoc?.top,
    height: inDoc?.height,
  }
}

export type DockCandidate = {
  id: string
  fileId: string
  side: 'old' | 'new'
  startLine: number
  endLine: number
}

function rangeContains(outer: DockCandidate, inner: DockCandidate): boolean {
  return outer.id !== inner.id &&
    outer.startLine <= inner.startLine &&
    outer.endLine >= inner.endLine &&
    (outer.startLine < inner.startLine || outer.endLine > inner.endLine)
}

export function selectDockedAnnotationIds(
  candidates: readonly DockCandidate[],
): string[] {
  const byColumn = new Map<string, DockCandidate[]>()
  for (const item of candidates) {
    const key = `${item.fileId}:${item.side}`
    const list = byColumn.get(key)
    if (list == null) byColumn.set(key, [item])
    else list.push(item)
  }
  const selected: DockCandidate[] = []
  for (const group of byColumn.values()) {
    const visible = group.filter((item) =>
      !group.some((other) => rangeContains(item, other)),
    )
    visible.sort((left, right) => left.endLine - right.endLine || left.startLine - right.startLine)
    selected.push(...visible)
  }
  return selected.map((item) => item.id)
}

export function measurePierreColumnLeft(
  scroller: HTMLElement,
  filePath: string,
  side: 'old' | 'new',
): number | null {
  const root = pierreFileRoot(scroller, filePath)
  if (root == null) return null
  const selectors = side === 'new'
    ? ['[data-additions] [data-content]', '[data-unified] [data-content]', '[data-content]']
    : ['[data-deletions] [data-content]', '[data-unified] [data-content]', '[data-content]']
  let pane: HTMLElement | null = null
  for (const selector of selectors) {
    pane = root.querySelector<HTMLElement>(selector)
    if (pane != null) break
  }
  if (pane == null) return null
  const rect = pane.getBoundingClientRect()
  if (rect.width < 2) return null
  return rect.left - scroller.getBoundingClientRect().left + 6
}

function lineOf(sample: VisibleLineSample): number {
  return sample.line
}

function sampleBottom(
  visible: readonly VisibleLineSample[],
  line: number | null,
): number | null {
  if (line == null) return null
  return visible.find((sample) => sample.line === line)?.bottom ?? null
}
