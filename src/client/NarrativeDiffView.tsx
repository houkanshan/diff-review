import { Component, forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, type ReactNode, type RefObject } from 'react'
import { FileDiff, Virtualizer, useVirtualizer, type CodeViewItem, type FileDiffOptions } from '@pierre/diffs/react'
import { DEFAULT_VIRTUAL_FILE_METRICS, VirtualizedFileDiff, type CodeViewLineSelection, type FileDiff as FileDiffInstance, type FileDiffMetadata, type SelectionSide } from '@pierre/diffs'
import type { NarrativeGroup } from './reviewFileGroups'
import type { ReviewLineAnnotation } from './annotationComposer'
import { NarrativeSearch } from './narrativeSearch'
import { SectionStickyBar, sectionBarHeight } from './SectionStickyBar'

export interface NarrativeDiffViewHandle {
  scrollToFile(id: string): void
  scrollToAnnotation(id: string, line: number, side: SelectionSide, align?: 'start' | 'center'): void
  /** The mounted virtualized file, for line geometry; undefined while the file is outside the render window. */
  getFileLayout(id: string): VirtualizedFileDiff<ReviewLineAnnotation> | undefined
  openSearch(): void
}

type Props = {
  groups: NarrativeGroup<FileDiffMetadata>[]
  items: CodeViewItem<ReviewLineAnnotation>[]
  options: FileDiffOptions<ReviewLineAnnotation, undefined>
  selection: CodeViewLineSelection | null
  onSelectionChange(selection: CodeViewLineSelection | null): void
  onSelectionEnd(selection: CodeViewLineSelection): void
  onVisibleFileChange(id: string): void
  onPostRender(node: HTMLElement, id: string): void
  /** Search is about to scroll to a match. */
  onSearchNavigate?(): void
  renderOverview(group: NarrativeGroup<FileDiffMetadata>): ReactNode
  renderSectionBar(group: NarrativeGroup<FileDiffMetadata>): ReactNode
  renderHeaderPrefix(item: CodeViewItem<ReviewLineAnnotation>): ReactNode
  renderHeaderFilenameSuffix(item: CodeViewItem<ReviewLineAnnotation>): ReactNode
  renderHeaderMetadata(item: CodeViewItem<ReviewLineAnnotation>): ReactNode
  renderAnnotation: NonNullable<React.ComponentProps<typeof FileDiff<ReviewLineAnnotation>>['renderAnnotation']>
}

/** Expand only the context gap containing the requested line, on its actual side. */
export function revealNarrativeLine(
  instance: Pick<FileDiffInstance<ReviewLineAnnotation>, 'fileDiff' | 'expandHunk'>,
  line: number,
  side: SelectionSide,
): boolean {
  const diff = instance.fileDiff
  if (diff == null) return false
  for (const [index, hunk] of diff.hunks.entries()) {
    const start = side === 'deletions' ? hunk.deletionStart : hunk.additionStart
    const count = side === 'deletions' ? hunk.deletionCount : hunk.additionCount
    if (line < start) {
      if (line < start - hunk.collapsedBefore) return false
      instance.expandHunk(index, 'down', start - line + 20)
      return true
    }
    if (line < start + count) return false
  }
  const last = diff.hunks.at(-1)
  if (last == null) return false
  const end = side === 'deletions'
    ? last.deletionStart + last.deletionCount
    : last.additionStart + last.additionCount
  instance.expandHunk(diff.hunks.length, 'up', line - end + 21)
  return true
}

export const NarrativeDiffView = forwardRef<NarrativeDiffViewHandle, Props>(function NarrativeDiffView(props, ref) {
  const host = useRef<HTMLDivElement>(null)
  const instances = useRef(new Map<string, VirtualizedFileDiff<ReviewLineAnnotation>>())
  const nodes = useRef(new Map<string, HTMLElement>())
  // Unlike `instances`, these outlive a file's placeholder phase, until its component unmounts.
  const files = useRef(new Map<string, NarrativeFileRecord>())
  const searchRef = useRef<NarrativeSearch | null>(null)
  const navigationFrame = useRef<number | null>(null)
  const latest = useRef(props)
  latest.current = props
  useEffect(() => () => {
    if (navigationFrame.current != null) cancelAnimationFrame(navigationFrame.current)
    searchRef.current?.close()
  }, [])

  useImperativeHandle(ref, () => {
    function navigate(id: string, target?: { line: number; side: SelectionSide; align: 'start' | 'center'; expand?: boolean }) {
      if (navigationFrame.current != null) cancelAnimationFrame(navigationFrame.current)
      let attempts = 0
      let expandedDiff: FileDiffMetadata | undefined
      let waitingForContents = false
      const tick = () => {
        const scroller = host.current?.querySelector<HTMLElement>('.diff-view')
        const node = [...(scroller?.querySelectorAll<HTMLElement>('[data-narrative-file]') ?? [])]
          .find((element) => element.dataset.narrativeFile === id)
        const instance = instances.current.get(id)
        if (scroller != null && node != null) {
          const top = node.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop
          if (target == null) {
            scroller.scrollTop = Math.max(0, top - sectionBarHeight(scroller))
            return
          }
          if (instance != null && !instance.options.collapsed) {
            if (expandedDiff !== instance.fileDiff) {
              expandedDiff = instance.fileDiff
              waitingForContents = target.expand !== false && revealNarrativeLine(instance, target.line, target.side) && instance.fileDiff?.isPartial === true
            } else if (!waitingForContents || instance.fileDiff?.isPartial !== true) {
              // Pierre can hydrate the same metadata object between frames.
              const position = instance.getLinePosition(target.line, target.side)
              if (position != null) {
                scroller.scrollTop = Math.max(0, top + position.top - (target.align === 'center'
                  ? (scroller.clientHeight - position.height) / 2 : sectionBarHeight(scroller) + 48))
                return
              }
            }
          }
          // Bring an offscreen file into the virtualizer's render window first.
          scroller.scrollTop = Math.max(0, top - sectionBarHeight(scroller))
        }
        if (++attempts < 90) navigationFrame.current = requestAnimationFrame(tick)
      }
      navigationFrame.current = requestAnimationFrame(tick)
    }
    const search = searchRef.current ??= new NarrativeSearch({
      files: () => {
        const { groups, items } = latest.current
        const byId = new Map(items.map((item) => [item.id, item]))
        return groups.flatMap((group) => group.files).flatMap((file) => {
          const item = byId.get(file.name)
          return item?.type === 'diff' ? [{ id: item.id, fileDiff: item.fileDiff, collapsed: item.collapsed === true }] : []
        })
      },
      options: () => latest.current.options,
      instance: (id) => files.current.get(id)?.instance,
      article: (id) => files.current.get(id)?.article,
      node: (id) => nodes.current.get(id),
      scroller: () => host.current?.querySelector<HTMLElement>('.diff-view') ?? null,
      panelAnchor: () => host.current?.querySelector<HTMLElement>('.narrative-search-anchor') ?? null,
      scrollToLine: (id, line, side) => {
        latest.current.onSearchNavigate?.()
        // Matches are only found in lines already shown, so there is no context to expand.
        navigate(id, { line, side, align: 'center', expand: false })
      },
    })
    return {
      scrollToFile: (id) => navigate(id),
      scrollToAnnotation: (id, line, side, align = 'center') => navigate(id, { line, side, align }),
      getFileLayout: (id) => instances.current.get(id),
      openSearch: () => search.open(),
    }
  }, [])

  // One flat keyed sibling list: moving a file between sections never remounts it.
  const byId = useMemo(() => new Map(props.items.map((item) => [item.id, item])), [props.items])
  useEffect(() => { searchRef.current?.refresh() }, [props.groups, props.items, props.options])
  const cancelNavigation = () => {
    if (navigationFrame.current != null) cancelAnimationFrame(navigationFrame.current)
    navigationFrame.current = null
  }
  return <div ref={host} className="narrative-diff-host"
    onWheelCapture={cancelNavigation}
    onPointerDownCapture={cancelNavigation}
    onKeyDownCapture={(event) => searchRef.current?.handleKeyDown(event.nativeEvent)}
    onScrollCapture={(event) => {
    if (!(event.target instanceof HTMLElement) || !event.target.classList.contains('diff-view')) return
    const scroller = event.target
    const files = [...scroller.querySelectorAll<HTMLElement>('[data-narrative-file]')]
      .filter((node) => !latest.current.items.find((item) => item.id === node.dataset.narrativeFile)?.collapsed)
    const top = scroller.getBoundingClientRect().top + sectionBarHeight(scroller) + 48
    let visible = files[0]
    for (const file of files) {
      if (file.getBoundingClientRect().top > top) break
      visible = file
    }
    if (visible?.dataset.narrativeFile != null) latest.current.onVisibleFileChange(visible.dataset.narrativeFile)
  }}>
    <div className="narrative-search"><div className="narrative-search-anchor" /></div>
    <Virtualizer className={`diff-view${props.options.stickyHeader ? ' has-sticky-headers has-section-bar' : ''}`}>
      {props.options.stickyHeader && <SectionStickyBar groups={props.groups}>{props.renderSectionBar}</SectionStickyBar>}
      <VirtualizerLayout groups={props.groups} options={props.options} />
      {props.groups.flatMap((group) => [
        <div key={`overview:${group.key}`}>{props.renderOverview(group)}</div>,
        ...group.files.flatMap((file) => {
          const item = byId.get(file.name)
          if (item?.type !== 'diff') return []
          return [<NarrativeFile key={`file:${item.id}`} {...props} item={item} instances={instances.current} nodes={nodes.current} files={files.current} searchRef={searchRef} />]
        }),
      ])}
      <ScrollKeeper host={host} groups={props.groups} items={props.items} />
    </Virtualizer>
  </div>
})

function VirtualizerLayout({ groups, options }: Pick<Props, 'groups' | 'options'>) {
  const virtualizer = useVirtualizer()
  useLayoutEffect(() => { virtualizer?.markDOMDirty() }, [virtualizer, groups, options])
  return null
}

/**
 * Keeps the scroll position while files rerender: near the end of a diff, WebKit can drop it by thousands of
 * pixels as soon as an annotation card leaves the DOM. Only a class can read it before the commit changes the DOM.
 * Rendered last, so it restores after every file's layout effect.
 */
class ScrollKeeper extends Component<Pick<Props, 'groups' | 'items'> & { host: RefObject<HTMLDivElement | null> }> {
  scroller() {
    return this.props.host.current?.querySelector<HTMLElement>('.diff-view')
  }
  getSnapshotBeforeUpdate(previous: Pick<Props, 'groups' | 'items'>): number | null {
    if (previous.items === this.props.items && previous.groups === this.props.groups) return null
    return this.scroller()?.scrollTop ?? null
  }
  componentDidUpdate(_props: unknown, _state: unknown, before: number | null) {
    const scroller = this.scroller()
    if (before != null && scroller != null && scroller.scrollTop < before) scroller.scrollTop = before
  }
  render() {
    return null
  }
}

const FILE_METRICS = { ...DEFAULT_VIRTUAL_FILE_METRICS, lineHeight: 16 }

type NarrativeFileRecord = { article: HTMLElement; instance?: VirtualizedFileDiff<ReviewLineAnnotation> }

function NarrativeFile({ item, instances, nodes, files, searchRef, ...props }: Props & {
  item: Extract<CodeViewItem<ReviewLineAnnotation>, { type: 'diff' }>
  instances: Map<string, VirtualizedFileDiff<ReviewLineAnnotation>>
  nodes: Map<string, HTMLElement>
  files: Map<string, NarrativeFileRecord>
  searchRef: RefObject<NarrativeSearch | null>
}) {
  const latest = useRef(props)
  latest.current = props
  const articleRef = useCallback((article: HTMLElement | null) => {
    if (article == null) return
    const record: NarrativeFileRecord = { article }
    files.set(item.id, record)
    return () => { if (files.get(item.id) === record) files.delete(item.id) }
  }, [files, item.id])
  const options = useMemo<FileDiffOptions<ReviewLineAnnotation, undefined>>(() => ({
    ...props.options,
    collapsed: item.collapsed,
    onLineSelectionChange: (range) => {
      if (range == null && latest.current.selection?.id !== item.id) return
      props.onSelectionChange(range == null ? null : { id: item.id, range })
    },
    onLineSelectionEnd: (range) => {
      if (range != null) props.onSelectionEnd({ id: item.id, range })
    },
    onPostRender: (node, instance, phase) => {
      if (phase === 'unmount') {
        if (instances.get(item.id) === instance) {
          instances.delete(item.id)
          nodes.delete(item.id)
        }
        return
      }
      if (instance instanceof VirtualizedFileDiff) {
        instances.set(item.id, instance)
        nodes.set(item.id, node)
        const record = files.get(item.id)
        if (record != null) record.instance = instance
      }
      props.onPostRender(node, item.id)
      searchRef.current?.fileRendered(item.id)
    },
  }), [item.id, item.collapsed, props.options, props.onSelectionChange, props.onSelectionEnd, props.onPostRender, instances, nodes, files, searchRef])
  return <article ref={articleRef} data-file-id={item.id} data-narrative-file={item.id}>
    <FileDiff<ReviewLineAnnotation>
      fileDiff={item.fileDiff}
      options={options}
      metrics={FILE_METRICS}
      lineAnnotations={item.annotations}
      selectedLines={props.selection?.id === item.id ? props.selection.range : null}
      renderHeaderPrefix={() => props.renderHeaderPrefix(item)}
      renderHeaderFilenameSuffix={() => props.renderHeaderFilenameSuffix(item)}
      renderHeaderMetadata={() => props.renderHeaderMetadata(item)}
      renderAnnotation={props.renderAnnotation}
    />
  </article>
}
