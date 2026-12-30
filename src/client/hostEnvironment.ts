import type { DictationStatus } from '../shared/dictation'
import type { StartDictation } from './dictation'
import type { ChatMessage } from '../shared/types'
import { createContext, useContext, useEffect, useState, useSyncExternalStore } from 'react'
import { pageReveal, type RevealChannel } from './revealChannel'
import { showErrorToast } from './toastManager'
import { browserRouter, type AppRouter } from './router'

/**
 * What the client may touch outside its own subtree. A standalone page owns the document; a host
 * page lends a root node (a shadow root) and keeps its title, theme, URL and body to itself.
 */
export interface HostEnvironment {
  embedded: boolean
  router: AppRouter
  /** Node that contains the whole client and its popups; `document` when standalone. */
  root: Document | ShadowRoot
  /** Element that receives the theme attribute; `document.documentElement` when standalone. */
  themeElement: HTMLElement
  /** Width the compact layout breakpoints compare against. */
  layoutElement: HTMLElement | null
  /** Where popups render; `undefined` keeps Base UI's default (`document.body`). */
  portalContainer: HTMLElement | undefined
  /** Element that owns single-key shortcuts; `undefined` listens on the whole document. */
  hotkeyTarget: HTMLElement | undefined
  dictation?: { status(): Promise<DictationStatus>; start: StartDictation }
  onSearchChange?(openSearch: (() => void) | null): void
  /** Delivers comments to the host's chat and records them as sent; rejects when not accepted. */
  onSendToChat?(message: ChatMessage): Promise<void>
  /** Reports a failed action whose own view is gone or hidden; the whole client may already be unmounted. */
  onUnseenError(title: string, message: string): void
  /** Annotations the host asked to show. */
  reveal: RevealChannel
}

export const standaloneEnvironment: HostEnvironment = {
  embedded: false,
  router: browserRouter,
  get root() { return document },
  get themeElement() { return document.documentElement },
  layoutElement: null,
  portalContainer: undefined,
  hotkeyTarget: undefined,
  onUnseenError: showErrorToast,
  reveal: pageReveal,
}

export const HostEnvironmentContext = createContext<HostEnvironment>(standaloneEnvironment)

export function useHostEnvironment(): HostEnvironment {
  return useContext(HostEnvironmentContext)
}

export function usePortalContainer(): HTMLElement | undefined {
  return useContext(HostEnvironmentContext).portalContainer
}

/** Matches `@media (max-width: …)` against the host-provided container when embedded. */
export function useMaxWidth(maxWidth: number): boolean {
  const { layoutElement } = useHostEnvironment()
  const query = `(max-width: ${maxWidth}px)`
  const [matches, setMatches] = useState(() => (
    layoutElement != null
      ? layoutElement.getBoundingClientRect().width <= maxWidth
      : typeof window !== 'undefined' && window.matchMedia(query).matches
  ))
  useEffect(() => {
    if (layoutElement != null) {
      const update = () => setMatches(layoutElement.getBoundingClientRect().width <= maxWidth)
      update()
      const observer = new ResizeObserver(update)
      observer.observe(layoutElement)
      return () => observer.disconnect()
    }
    const media = window.matchMedia(query)
    const update = () => setMatches(media.matches)
    update()
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [layoutElement, maxWidth, query])
  return matches
}

/** Same breakpoint as the Monitor GUI's mobile layout. */
const PHONE_QUERY = '(max-width: 767px)'

function subscribeToPhoneQuery(onChange: () => void): () => void {
  const media = window.matchMedia(PHONE_QUERY)
  media.addEventListener('change', onChange)
  return () => media.removeEventListener('change', onChange)
}

/**
 * Whether the whole page is phone-sized. Deliberately ignores `layoutElement`, unlike `useMaxWidth`:
 * a narrow panel in a desktop host is not a phone. CSS `@media` widths cannot express this, because
 * `scopeStylesForHost` turns them into container queries.
 */
export function usePhonePage(): boolean {
  return useSyncExternalStore(
    subscribeToPhoneQuery,
    () => window.matchMedia(PHONE_QUERY).matches,
    () => false,
  )
}
