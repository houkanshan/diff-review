/** An open text field that ⌘D can dictate into. */
export interface DictationTarget {
  /** Orders targets by when the reader last opened or focused them; 0 means never. */
  usedAt(): number
  /** Whether the reader can see and reach the field. */
  reachable(): boolean
  /** Whether focus, given as the key event's path, is in the field or its recording panel. */
  contains(path: readonly EventTarget[]): boolean
  /** Whether the mounted client holding the field is the one being used, not its host page. */
  inUse(path: readonly EventTarget[]): boolean
  recording: boolean
  /** Starts a recording, or finishes the current one. */
  trigger(event: KeyboardEvent): void
  discard(): void
}

const EDITABLE = 'input, textarea, select, [contenteditable]:not([contenteditable="false"])'

/** Focus decides first; without a focused field, an ongoing recording, then the field used last. */
export function dictationTarget<T extends Omit<DictationTarget, 'trigger' | 'discard'>>(
  targets: Iterable<T>, path: readonly EventTarget[], editing: boolean,
): T | undefined {
  const all = [...targets]
  const focused = all.find(target => target.contains(path))
  if (focused || editing) return focused
  const open = all.filter(target => target.inUse(path) && (target.recording || (target.usedAt() > 0 && target.reachable())))
  return open.find(target => target.recording) ?? open.sort((a, b) => b.usedAt() - a.usedAt()).at(0)
}

const targets = new Set<DictationTarget>()

function onKeyDown(event: KeyboardEvent) {
  if (event.isComposing || event.defaultPrevented) return
  const path = event.composedPath()
  if (event.key === 'Escape') {
    const target = [...targets].find(candidate => candidate.recording && candidate.contains(path))
    if (!target) return
    event.preventDefault()
    // Escape must not dismiss the parent drawer with its unsent draft.
    event.stopPropagation()
    target.discard()
    return
  }
  if (!event.metaKey || event.ctrlKey || event.altKey || event.shiftKey
    || (event.key.toLowerCase() !== 'd' && event.code !== 'KeyD')) return
  const origin = path[0]
  const target = dictationTarget(targets, path, origin instanceof Element && origin.closest(EDITABLE) != null)
  if (!target) return
  event.preventDefault()
  if (!event.repeat) target.trigger(event)
}

export function registerDictationTarget(target: DictationTarget): () => void {
  if (targets.size === 0) window.addEventListener('keydown', onKeyDown, true)
  targets.add(target)
  return () => {
    targets.delete(target)
    if (targets.size === 0) window.removeEventListener('keydown', onKeyDown, true)
  }
}

let uses = 0
/** The next value for `DictationTarget.usedAt`. */
export const nextUse = () => ++uses

let clientInUse: HTMLElement | null = null

/**
 * Clicking diff text leaves focus on the host's `<body>`, so remember whether the reader last
 * interacted with this mounted client or with something else on the page.
 */
export function trackClientInUse(container: HTMLElement): () => void {
  const note = (event: Event) => {
    if (event.composedPath().includes(container)) clientInUse = container
    else if (clientInUse === container) clientInUse = null
  }
  window.addEventListener('pointerdown', note, true)
  window.addEventListener('focusin', note, true)
  return () => {
    window.removeEventListener('pointerdown', note, true)
    window.removeEventListener('focusin', note, true)
    if (clientInUse === container) clientInUse = null
  }
}

/** A standalone page has no container and always owns the shortcut. */
export function isClientInUse(container: HTMLElement | undefined, path: readonly EventTarget[]): boolean {
  return container == null || path.includes(container) || clientInUse === container
}
