import { SECTION_BAR_HEIGHT } from './SectionStickyBar'
import { MAX_SEARCH_MATCHES, type FileDiffMetadata, type HunkExpansionRegion, type SelectionSide, type VirtualizedFileDiff } from '@pierre/diffs'
import {
  SearchHighlighter,
  SearchPanelWidget,
  areCodeViewSearchMatchesEqual,
  collectCodeViewLineMatches,
  groupCodeViewSearchMatchesByItem,
  iterateOverDiff,
  resolveSearchShortcut,
  revealMatchHorizontally,
  type CodeViewItemSearchMatches,
  type CodeViewSearchLine,
  type CodeViewSearchMatch,
} from '@pierre/diffs/search-host'
import type { ReviewLineAnnotation } from './annotationComposer'

type SearchParams = Parameters<typeof collectCodeViewLineMatches>[1]
type DiffStyle = 'unified' | 'split'

export interface NarrativeSearchFile {
  id: string
  fileDiff: FileDiffMetadata
  collapsed: boolean
}

export interface NarrativeSearchHost {
  /** Files in display order. */
  files(): NarrativeSearchFile[]
  options(): { diffStyle?: DiffStyle; collapsedContextThreshold?: number; unsafeCSS?: string; stickyHeader?: boolean }
  /** The file's diff instance, kept while the file is outside the render window so its expanded context is known. */
  instance(id: string): VirtualizedFileDiff<ReviewLineAnnotation> | undefined
  /** The file's wrapper, which stays in the document and keeps its height outside the render window. */
  article(id: string): HTMLElement | undefined
  /** The mounted diff element of a file, whose shadow root holds the rendered lines. */
  node(id: string): HTMLElement | undefined
  scroller(): HTMLElement | null
  /** The element the panel is placed in front of. */
  panelAnchor(): HTMLElement | null
  /** Center a line that the diff already shows. */
  scrollToLine(id: string, line: number, side: SelectionSide): void
}

/** Matches in the lines a file shows, in display order: hidden context is skipped, as in CodeView. */
export function searchNarrativeFile(
  file: Pick<NarrativeSearchFile, 'id' | 'fileDiff'>,
  params: SearchParams,
  options: {
    diffStyle: DiffStyle
    collapsedContextThreshold?: number
    expandedHunks?: Map<number, HunkExpansionRegion>
    limit?: number
  },
): CodeViewSearchMatch[] {
  const { id, fileDiff } = file
  const lines: CodeViewSearchLine[] = []
  const add = (side: SelectionSide, line: { lineIndex: number; lineNumber: number } | undefined): boolean => {
    if (line == null) return false
    const text = (side === 'additions' ? fileDiff.additionLines : fileDiff.deletionLines)[line.lineIndex]
    if (text == null) return false
    lines.push({ text, metadata: { itemId: id, itemType: 'diff', side, lineNumber: line.lineNumber, lineIndex: line.lineIndex } })
    return true
  }
  iterateOverDiff({
    diff: fileDiff,
    diffStyle: options.diffStyle,
    expandedHunks: options.expandedHunks,
    collapsedContextThreshold: options.collapsedContextThreshold ?? 1,
    callback: ({ additionLine, deletionLine }) => {
      if (options.diffStyle === 'unified') {
        // A unified context row shows one line, so count it once.
        if (!add('additions', additionLine)) add('deletions', deletionLine)
        return
      }
      add('deletions', deletionLine)
      add('additions', additionLine)
    },
  })
  return collectCodeViewLineMatches(lines, params, options.limit ?? MAX_SEARCH_MATCHES)
}

/** Pierre's CodeView search panel over the separately mounted files of a narrative review. */
export class NarrativeSearch {
  private panel: SearchPanelWidget<CodeViewSearchMatch> | null = null
  private highlighter: SearchHighlighter | undefined
  private matchesByFile = new Map<string, CodeViewItemSearchMatches>()
  private current: CodeViewSearchMatch | undefined
  private revealHorizontally = false
  private shownLines = new Map<string, string>()
  private paintFrame: number | null = null
  private refreshFrame: number | null = null

  constructor(private readonly host: NarrativeSearchHost) {}

  open(): void {
    if (this.panel != null) {
      this.panel.setMode('find')
      this.panel.focus()
      return
    }
    const containerElement = this.host.panelAnchor()
    if (containerElement == null) return
    this.highlighter ??= SearchHighlighter.create(containerElement.ownerDocument)
    const panel = new SearchPanelWidget<CodeViewSearchMatch>({
      containerElement,
      unsafeCSS: this.host.options().unsafeCSS,
      defaultQuery: '',
      mode: 'find',
      search: (params) => this.search(params),
      isSameMatch: areCodeViewSearchMatchesEqual,
      scrollToMatch: (match) => this.goTo(match),
      onUpdate: ({ matches, preferredMatch }, options) => {
        const previous = this.current
        const next = options?.skipNavigation === true
          ? previous && matches.find((match) => areCodeViewSearchMatchesEqual(match, previous))
          : preferredMatch
        this.matchesByFile = groupCodeViewSearchMatchesByItem(matches)
        this.current = next
        if (next != null && options?.skipNavigation !== true) this.goTo(next)
        this.queuePaint()
        return next
      },
      onClose: () => this.close(),
    })
    this.panel = panel
    panel.mount()
    panel.getHostElement().dataset.searchPanelOverlay = ''
    panel.focus()
  }

  close(): void {
    const { panel } = this
    this.panel = null
    if (this.paintFrame != null) cancelAnimationFrame(this.paintFrame)
    if (this.refreshFrame != null) cancelAnimationFrame(this.refreshFrame)
    this.paintFrame = null
    this.refreshFrame = null
    this.highlighter?.clear()
    this.matchesByFile = new Map()
    this.current = undefined
    this.revealHorizontally = false
    this.shownLines.clear()
    panel?.cleanup()
  }

  /** Escape and find-again work from the diff too, not only while the panel has focus. */
  handleKeyDown(event: KeyboardEvent): void {
    if (this.panel == null || event.defaultPrevented || event.isComposing || event.keyCode === 229) return
    const shortcut = resolveSearchShortcut(event)
    if (event.key === 'Escape') this.close()
    else if (shortcut === 'next' || shortcut === 'previous') this.panel.navigate(shortcut === 'previous')
    else return
    event.preventDefault()
    event.stopPropagation()
  }

  /** The files, their order, their collapsed state, or the layout changed. */
  refresh(): void {
    if (this.panel == null || this.refreshFrame != null) return
    this.refreshFrame = requestAnimationFrame(() => {
      this.refreshFrame = null
      if (this.panel?.hasQuery()) this.panel.updateMatches({ skipNavigation: true })
    })
  }

  /** A file rendered: repaint its rows, and search again only if it now shows other lines. */
  fileRendered(id: string): void {
    if (this.panel == null) return
    const shown = this.shownLines.get(id)
    if (shown != null && shown !== this.shownLinesKey(id)) this.refresh()
    this.queuePaint()
  }

  private shownLinesKey(id: string): string {
    const instance = this.host.instance(id)
    const hunks = [...instance?.getExpandedHunksForSearch() ?? []]
      .map(([index, region]) => `${index}:${region.fromStart}:${region.fromEnd}`)
    return `${instance?.fileDiff?.isPartial === true}|${hunks.join(',')}`
  }

  private search(params: SearchParams): { matches: CodeViewSearchMatch[]; preferredMatch?: CodeViewSearchMatch } {
    const { diffStyle = 'split', collapsedContextThreshold } = this.host.options()
    const matches: CodeViewSearchMatch[] = []
    this.shownLines.clear()
    for (const file of this.host.files()) {
      const limit = MAX_SEARCH_MATCHES - matches.length
      if (limit <= 0) break
      this.shownLines.set(file.id, this.shownLinesKey(file.id))
      if (file.collapsed) continue
      for (const match of searchNarrativeFile(file, params, {
        diffStyle,
        collapsedContextThreshold,
        expandedHunks: this.host.instance(file.id)?.getExpandedHunksForSearch(),
        limit,
      })) matches.push(match)
    }
    return { matches, preferredMatch: this.firstMatchFromViewport(matches) }
  }

  /** Match top and bottom relative to the scroller's visible area. */
  private matchRect(match: CodeViewSearchMatch): { top: number; bottom: number } | null {
    const scroller = this.host.scroller()
    const article = this.host.article(match.itemId)
    if (scroller == null || article == null) return null
    const fileTop = article.getBoundingClientRect().top - scroller.getBoundingClientRect().top
    // A file that never rendered has no line positions; its own top still orders it against the viewport.
    const position = this.host.instance(match.itemId)?.getLinePosition(match.lineNumber, match.side)
    const top = fileTop + (position?.top ?? 0)
    return { top, bottom: top + (position?.height ?? 0) }
  }

  /** Height covered at the top of the scroller; nothing is pinned there when headers do not stick. */
  private coveredHeight(): number {
    return this.host.options().stickyHeader ? STICKY_HEADER_HEIGHT : 0
  }

  /** The first match at or below the top of the visible area, or the first of all when there is none. */
  private firstMatchFromViewport(matches: CodeViewSearchMatch[]): CodeViewSearchMatch | undefined {
    // Matches are in display order, so their positions never decrease.
    const covered = this.coveredHeight()
    let low = 0
    let high = matches.length
    while (low < high) {
      const middle = (low + high) >> 1
      const rect = this.matchRect(matches[middle])
      if (rect != null && rect.top < covered) low = middle + 1
      else high = middle
    }
    return matches[low] ?? matches[0]
  }

  private goTo(match: CodeViewSearchMatch): void {
    this.current = match
    this.revealHorizontally = true
    this.queuePaint()
    const rect = this.matchRect(match)
    const height = this.host.scroller()?.clientHeight ?? 0
    if (rect != null && this.host.node(match.itemId) != null && rect.top >= this.coveredHeight() && rect.bottom <= height) return
    this.host.scrollToLine(match.itemId, match.lineNumber, match.side ?? 'additions')
  }

  private queuePaint(): void {
    this.paintFrame ??= requestAnimationFrame(() => {
      this.paintFrame = null
      this.paint()
    })
  }

  private paint(): void {
    const { current, highlighter } = this
    if (highlighter == null) return
    highlighter.clear()
    for (const [id, lines] of this.matchesByFile) {
      const root = this.host.node(id)?.shadowRoot
      if (root == null) continue
      highlighter.paint(root, (line, side) => lines.get(`${side}:${line}`)?.map((match) => ({
        startCharacter: match.startCharacter,
        endCharacter: match.endCharacter,
        current: current != null && areCodeViewSearchMatchesEqual(match, current),
      })))
    }
    const range = highlighter.currentMatchRange
    if (this.revealHorizontally && range != null) this.revealHorizontally = !revealMatchHorizontally(range)
  }
}

/** Lines under the section bar and a file's sticky header are covered, so they do not count as visible. */
const STICKY_HEADER_HEIGHT = SECTION_BAR_HEIGHT + 48
