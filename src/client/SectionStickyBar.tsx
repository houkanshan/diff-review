import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'

import type { NarrativeGroup } from './reviewFileGroups'

/** Matches `--section-bar-height`: file headers stick below the bar. */
export const SECTION_BAR_HEIGHT = 28
/** The bar replaces the overview once their titles line up, so the title does not jump. */
const PIN_AFTER = 3

export type PinnedSection = { index: number; top: number }

/** `tops` are overview tops relative to the scroller, in document order. The next section pushes the bar out. */
export function pinnedSection(tops: readonly number[]): PinnedSection | null {
  let index = -1
  for (const [candidate, top] of tops.entries()) {
    if (top > -PIN_AFTER) break
    index = candidate
  }
  if (index < 0) return null
  const next = tops[index + 1] ?? Number.POSITIVE_INFINITY
  const top = Math.min(0, Math.round(next) - SECTION_BAR_HEIGHT)
  return top <= -SECTION_BAR_HEIGHT ? null : { index, top }
}

/** Height covered above the file headers; zero in views without section overviews. */
export function sectionBarHeight(scroller: Element): number {
  return scroller.classList.contains('has-section-bar') ? SECTION_BAR_HEIGHT : 0
}

/** First text line of a section body, without block-level Markdown markers. */
export function sectionLead(body: string): string {
  for (const line of body.split('\n')) {
    const text = line.trim()
    if (text === '' || /^(?:```|~~~|<!--|[-*_]{3,}$)/.test(text)) continue
    return text.replace(/^(?:(?:#{1,6}|>|[-*+]|\d+[.)])\s+)+/, '').replace(/^\[[ xX]\]\s+/, '')
  }
  return ''
}

/**
 * Must be the first child inside the scroller's content, before the overviews.
 * It takes no space, so showing it never moves the diff.
 */
export function SectionStickyBar<T>({ groups, children }: {
  groups: readonly NarrativeGroup<T>[]
  children(group: NarrativeGroup<T>): ReactNode
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [pinned, setPinned] = useState<PinnedSection | null>(null)

  useLayoutEffect(() => {
    const scroller = ref.current?.closest<HTMLElement>('.diff-view')
    if (scroller == null) return
    const overviews = [...scroller.querySelectorAll<HTMLElement>('.narrative-overview')]
    const sync = () => {
      const origin = scroller.getBoundingClientRect().top
      const next = pinnedSection(overviews.map((node) => node.getBoundingClientRect().top - origin))
      setPinned((current) => current?.index === next?.index && current?.top === next?.top ? current : next)
    }
    let frame = 0
    const schedule = () => {
      if (frame !== 0) return
      frame = window.requestAnimationFrame(() => {
        frame = 0
        sync()
      })
    }
    sync()
    scroller.addEventListener('scroll', schedule, { passive: true })
    // Folding or lazily loading files moves the next section without a scroll event.
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(schedule)
    observer?.observe(scroller)
    for (const article of scroller.querySelectorAll('article[data-file-id]')) observer?.observe(article)
    return () => {
      if (frame !== 0) window.cancelAnimationFrame(frame)
      scroller.removeEventListener('scroll', schedule)
      observer?.disconnect()
    }
  }, [groups])

  const group = pinned == null ? undefined : groups[pinned.index]
  return (
    <div ref={ref} className="section-sticky">
      {pinned != null && group != null && (
        <div className="section-sticky-clip">
          <div className="section-sticky-bar" style={{ transform: `translateY(${pinned.top}px)` }}>
            {children(group)}
          </div>
        </div>
      )}
    </div>
  )
}
