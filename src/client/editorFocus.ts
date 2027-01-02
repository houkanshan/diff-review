import { useEffect, useLayoutEffect, type RefObject } from 'react'

/** Frames to wait for a new editor's place in the diff; Pierre adds its slot on the next render. */
const MAX_LAYOUT_FRAMES = 30
const MARGIN = 8
/** An editor that gets focus this soon after a scroll was scrolled back into the rendered range, not opened. */
const SCROLLING_MS = 150

/**
 * Focuses a comment field as it opens, once it has a box. Pierre's `FileDiff` mounts annotations
 * before it creates their slot. iOS zooms to and scrolls to a focused field, and for one without a
 * box that is the page's top-left corner. In a diff, `useEditorReveal` scrolls instead of the browser.
 */
export function useEditorFocus(
  field: RefObject<HTMLTextAreaElement | null>,
  { enabled = true, caretOffset }: { enabled?: boolean; caretOffset?: number } = {},
): void {
  useLayoutEffect(() => {
    if (!enabled) return
    let frame = 0
    let waited = 0
    const focus = () => {
      const node = field.current
      if (node == null) return
      if (node.getClientRects().length === 0 && waited < MAX_LAYOUT_FRAMES) {
        waited += 1
        frame = window.requestAnimationFrame(focus)
        return
      }
      node.focus({ preventScroll: node.closest('.diff-view') != null })
      if (caretOffset == null) return
      const offset = Math.min(Math.max(caretOffset, 0), node.value.length)
      node.setSelectionRange(offset, offset)
    }
    focus()
    return () => window.cancelAnimationFrame(frame)
  }, [caretOffset, enabled, field])
}

/** How far to scroll so that `editor` ends above `bottom`, without pushing its start above `top`. */
export function editorRevealShift(
  editor: { top: number; bottom: number },
  view: { top: number; bottom: number },
): number {
  const below = editor.bottom + MARGIN - view.bottom
  const above = editor.top - MARGIN - view.top
  if (above < 0) return above
  return Math.max(0, Math.min(below, above))
}

/**
 * Keeps the open comment editor visible in a diff, moving the diff as little as possible. When the
 * on-screen keyboard closes, the diff returns to where it was, unless it has scrolled since.
 */
export function trackEditorReveal(scroller: HTMLElement): () => void {
  const viewport = window.visualViewport
  // The part of the scroller above the keyboard. Monitor's app shrinks the page, Safari only the visual viewport.
  const view = () => {
    const box = scroller.getBoundingClientRect()
    const bottom = viewport == null ? box.bottom : viewport.offsetTop - window.scrollY + viewport.height
    return { top: box.top, bottom: Math.min(box.bottom, bottom) }
  }
  const heightOf = ({ top, bottom }: { top: number; bottom: number }) => bottom - top
  let height = heightOf(view())
  // The height without a keyboard, so that one that only gets shorter is not taken for closing.
  let fullHeight = height
  let width = scroller.clientWidth
  let moved: { from: number; to: number } | null = null
  let frame = 0

  // On the content, because padding on the scroller would also shift CodeView's sticky positioning.
  const setExtraRange = (value: string) => {
    const content = scroller.lastElementChild as HTMLElement | null
    if (content != null) content.style.marginBottom = value
  }
  const reveal = () => {
    const active = (scroller.getRootNode() as Document | ShadowRoot).activeElement
    const editor = active != null && scroller.contains(active)
      ? active.closest('.inline-composer, .note-editor') : null
    if (editor == null) return
    const visible = view()
    // Safari's keyboard covers the end of the diff; let the last lines scroll above it.
    const covered = scroller.getBoundingClientRect().bottom - visible.bottom
    setExtraRange(covered >= 1 ? `${covered}px` : '')
    const shift = editorRevealShift(editor.getBoundingClientRect(), visible)
    if (Math.abs(shift) < 1) return
    const before = scroller.scrollTop
    const from = moved != null && Math.abs(moved.to - before) <= 1 ? moved.from : before
    scroller.scrollTop = before + shift
    moved = { from, to: scroller.scrollTop }
  }
  // iOS sends a tap's mouse events after its pointer events. The pointerup on a line opens an editor,
  // and that late mousedown would move focus out of it again and close the keyboard.
  let focusedByTap = false
  const onPointerDown = () => { focusedByTap = false }
  const onMouseDown = (event: MouseEvent) => { if (focusedByTap) event.preventDefault() }
  let scrolledAt = Number.NEGATIVE_INFINITY
  const onScroll = () => { scrolledAt = performance.now() }
  const onFocus = () => {
    focusedByTap = true
    if (performance.now() - scrolledAt < SCROLLING_MS) return
    // After the current render: a virtualizer that is rendering now still writes its own scroll position.
    window.cancelAnimationFrame(frame)
    frame = window.requestAnimationFrame(reveal)
  }
  const onResize = () => {
    const next = heightOf(view())
    if (Math.abs(next - height) < 1) return
    height = next
    if (scroller.clientWidth !== width) {
      width = scroller.clientWidth
      fullHeight = next
      moved = null
    }
    if (next < fullHeight - 1) {
      reveal()
      // Rows near the end of the diff can still move while the virtualizer measures them.
      window.cancelAnimationFrame(frame)
      frame = window.requestAnimationFrame(reveal)
      return
    }
    fullHeight = next
    if (moved != null && Math.abs(moved.to - scroller.scrollTop) <= 1) scroller.scrollTop = moved.from
    moved = null
    setExtraRange('')
  }
  // Pierre's CodeView lays out for a new scroller height in its own, older ResizeObserver. The viewport's
  // event comes before that, when the editor is not at its new place yet.
  let scrollerHeight = scroller.clientHeight
  const observer = new ResizeObserver(() => {
    scrollerHeight = scroller.clientHeight
    onResize()
  })
  observer.observe(scroller)
  const onViewportResize = () => { if (scroller.clientHeight === scrollerHeight) onResize() }
  viewport?.addEventListener('resize', onViewportResize)
  scroller.addEventListener('scroll', onScroll, { passive: true })
  scroller.addEventListener('focusin', onFocus)
  scroller.addEventListener('pointerdown', onPointerDown, true)
  scroller.addEventListener('mousedown', onMouseDown, true)
  return () => {
    window.cancelAnimationFrame(frame)
    observer.disconnect()
    setExtraRange('')
    viewport?.removeEventListener('resize', onViewportResize)
    scroller.removeEventListener('scroll', onScroll)
    scroller.removeEventListener('focusin', onFocus)
    scroller.removeEventListener('pointerdown', onPointerDown, true)
    scroller.removeEventListener('mousedown', onMouseDown, true)
  }
}

export function useEditorReveal(scroller: HTMLElement | null): void {
  useEffect(() => scroller == null ? undefined : trackEditorReveal(scroller), [scroller])
}
