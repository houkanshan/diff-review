import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { editorRevealShift, trackEditorReveal } from '../src/client/editorFocus'

const box = (top: number, bottom: number) => ({ top, bottom })

/** A diff scroller from y=100 to 800 with an open editor at a fixed place in its content. */
function setup(editorTop: number, editorHeight = 130) {
  const frames: FrameRequestCallback[] = []
  const resized: Array<() => void> = []
  const viewport = Object.assign(new EventTarget(), { offsetTop: 0, height: 800 })
  vi.stubGlobal('window', {
    visualViewport: viewport, scrollY: 0, cancelAnimationFrame: () => {},
    requestAnimationFrame: (callback: FrameRequestCallback) => frames.push(callback),
  })
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) { resized.push(callback) }
    observe() {}
    disconnect() {}
  })
  const state = { bottom: 800 }
  const field = { closest: () => ({
    getBoundingClientRect: () => box(editorTop - scroller.scrollTop, editorTop - scroller.scrollTop + editorHeight),
  }) }
  const scroller = Object.assign(new EventTarget(), {
    scrollTop: 1000,
    getBoundingClientRect: () => box(100, state.bottom),
    getRootNode: () => ({ activeElement: field }),
    contains: () => true,
  })
  Object.defineProperty(scroller, 'clientHeight', { get: () => state.bottom - 100 })
  const stop = trackEditorReveal(scroller as unknown as HTMLElement)
  return {
    scroller, stop,
    focus() { scroller.dispatchEvent(new Event('focusin')); for (const frame of frames.splice(0)) frame(0) },
    /** Monitor's iOS app shrinks the page for the keyboard. */
    resizePage(bottom: number) {
      state.bottom = viewport.height = bottom
      viewport.dispatchEvent(new Event('resize'))
      const early = scroller.scrollTop
      for (const callback of resized) callback()
      return early
    },
    /** Safari leaves the page as it is and shrinks the visual viewport only. */
    resizeViewport(height: number) { viewport.height = height; viewport.dispatchEvent(new Event('resize')) },
  }
}

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

test('moves an editor only as far as needed and keeps its start visible', () => {
  expect(editorRevealShift(box(200, 300), box(100, 400))).toBe(0)
  expect(editorRevealShift(box(350, 480), box(100, 400))).toBe(88)
  expect(editorRevealShift(box(50, 180), box(100, 400))).toBe(-58)
  expect(editorRevealShift(box(200, 900), box(100, 400))).toBe(92)
})

test.each(['resizePage', 'resizeViewport'] as const)('reveals the editor above the keyboard and returns afterwards (%s)', (resize) => {
  const { scroller, focus, ...actions } = setup(1600)
  focus()
  expect(scroller.scrollTop).toBe(1000)
  actions[resize](450)
  expect(scroller.scrollTop).toBe(1600 + 130 + 8 - 450)
  actions[resize](800)
  expect(scroller.scrollTop).toBe(1000)
})

test('waits for the virtualizer to lay out a resized page before measuring', () => {
  const { focus, resizePage } = setup(1600)
  focus()
  expect(resizePage(450)).toBe(1000)
})

test('returns to where the reader was when the editor also opened below the fold', () => {
  const { scroller, focus, resizePage } = setup(1750)
  focus()
  expect(scroller.scrollTop).toBe(1750 + 130 + 8 - 800)
  resizePage(450)
  resizePage(800)
  expect(scroller.scrollTop).toBe(1000)
})

test('keeps the position when the reader scrolled while the keyboard was open', () => {
  const { scroller, focus, resizePage } = setup(1600)
  focus()
  resizePage(450)
  scroller.scrollTop += 120
  const read = scroller.scrollTop
  resizePage(800)
  expect(scroller.scrollTop).toBe(read)
})

test('does not pull the diff to an editor that comes back while the reader scrolls', () => {
  const { scroller, focus } = setup(1750)
  scroller.dispatchEvent(new Event('scroll'))
  focus()
  expect(scroller.scrollTop).toBe(1000)
  vi.advanceTimersByTime(200)
  focus()
  expect(scroller.scrollTop).toBe(1088)
})

test('ignores only the late mouse event of the tap that opened the editor', () => {
  const { scroller, focus } = setup(1200)
  const mouseDown = () => {
    const event = new Event('mousedown', { cancelable: true })
    scroller.dispatchEvent(event)
    return event.defaultPrevented
  }
  scroller.dispatchEvent(new Event('pointerdown'))
  expect(mouseDown()).toBe(false)
  focus()
  expect(mouseDown()).toBe(true)
  scroller.dispatchEvent(new Event('pointerdown'))
  expect(mouseDown()).toBe(false)
})
