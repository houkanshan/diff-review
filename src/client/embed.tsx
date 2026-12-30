import { StrictMode, useEffect, useMemo, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Tooltip } from '@base-ui/react/tooltip'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import App from './App'
import { AuthGate } from './AuthGate'
import { configureHostConnection, type CredentialProvider } from './hostCredential'
import { trackClientInUse } from './dictationShortcut'
import { HostEnvironmentContext, type HostEnvironment } from './hostEnvironment'
import type { ChatMessage } from '../shared/types'
import { createRevealChannel, revealTargetFromPath, type RevealChannel, type RevealFile } from './revealChannel'
import { createMemoryRouter } from './router'
import { ToastHost } from './Toasts'
import { showErrorToast } from './toastManager'
// Raw source: the scoping rewrite below matches the authored CSS, not a minified build.
import appStyles from './styles.css?raw'
import streamdownStyles from 'streamdown/styles.css?raw'
import { scopeStylesForHost } from './hostStyles'

export type { BrowserCredential, CredentialProvider } from './hostCredential'

export interface DiffReviewMountOptions {
  /** Daemon origin the browser can reach, e.g. `http://127.0.0.1:47658`. */
  apiOrigin: string
  /** Supplies a short-lived browser credential minted by the host for that daemon. */
  getCredential: CredentialProvider
  /** Client route to open: `/s/<review id>` or `/pull-requests?repo=…&pr=…`. */
  path: string
  /** Receives every in-app navigation as a route path. */
  onPathChange?(path: string): void
  /** Capture on the host, not the potentially remote review daemon. */
  dictation?: HostEnvironment['dictation']
  /** Lets the host route Find to this review only while its code viewer is available. */
  onSearchChange?(openSearch: (() => void) | null): void
  /**
   * Delivers comments to the host's chat; rejects when they were not accepted. After acceptance the
   * host posts `sent` to `/api/sessions/<reviewSessionId>/sent-to-chat`. Omit to hide Send.
   */
  onSendToChat?(message: ChatMessage): Promise<void>
  /** Shows a failed action whose own view is gone or hidden. May be called after `unmount()`. */
  onUnseenError?(title: string, message: string): void
}

export interface DiffReviewHandle {
  /** Opens another route; remounts the client so it starts from that route. */
  navigate(path: string): void
  /** Shows an annotation in place, opening its review first when another one is showing. */
  reveal(reviewSessionId: string, shortId: string): void
  /** Shows and highlights lines of a changed file the same way. */
  revealFile(reviewSessionId: string, file: RevealFile): void
  unmount(): void
}

// Inherited host-page text styles stop at the shadow host; the client's own `:host` rules follow.
const HOST_RESET_CSS = ':host { all: initial; }'
// Containment keeps fixed popups and backdrops inside the host-provided box, like an iframe.
const HOST_CSS = `
:host { display: block; position: relative; width: 100%; height: 100%; overflow: hidden; contain: layout paint; }
.diff-review-host-container { width: 100%; height: 100%; container-type: size; }
.diff-review-host-root { width: 100%; height: 100%; overflow: hidden; color: var(--text); background: var(--bg); }
`

let sharedSheet: CSSStyleSheet | null = null

function hostStyleSheet(): CSSStyleSheet {
  if (sharedSheet) return sharedSheet
  const sheet = new CSSStyleSheet()
  sheet.replaceSync(`${HOST_RESET_CSS}\n${streamdownStyles}\n${scopeStylesForHost(appStyles)}\n${HOST_CSS}`)
  sharedSheet = sheet
  return sheet
}

function HostedClient({
  shadow,
  container,
  path,
  onPathChange,
  onSearchChange,
  dictation,
  onSendToChat,
  onUnseenError = showErrorToast,
  reveal,
}: {
  shadow: ShadowRoot
  container: HTMLElement
  path: string
  onPathChange?(path: string): void
  onSearchChange?: DiffReviewMountOptions['onSearchChange']
  dictation?: DiffReviewMountOptions['dictation']
  onSendToChat?: DiffReviewMountOptions['onSendToChat']
  onUnseenError?: DiffReviewMountOptions['onUnseenError']
  reveal: RevealChannel
}) {
  const [queryClient] = useState(() => new QueryClient({
    defaultOptions: { queries: { staleTime: 60_000, retry: false, refetchOnWindowFocus: false } },
  }))
  const [portalContainer, setPortalContainer] = useState<HTMLElement | undefined>()
  const environment = useMemo<HostEnvironment>(() => ({
    embedded: true,
    router: createMemoryRouter(path, onPathChange),
    root: shadow,
    themeElement: shadow.host as HTMLElement,
    layoutElement: container,
    portalContainer,
    hotkeyTarget: container,
    onSearchChange,
    dictation,
    onSendToChat,
    onUnseenError,
    reveal,
  }), [container, onPathChange, onSearchChange, onSendToChat, onUnseenError, dictation, path, portalContainer, reveal, shadow])
  useEffect(() => () => queryClient.clear(), [queryClient])
  useEffect(() => trackClientInUse(container), [container])
  return (
    <HostEnvironmentContext.Provider value={environment}>
      <QueryClientProvider client={queryClient}>
        <div className="diff-review-host-root">
          {portalContainer && (
            <ToastHost>
              <Tooltip.Provider delay={100}>
                <AuthGate><App /></AuthGate>
              </Tooltip.Provider>
            </ToastHost>
          )}
        </div>
        <div className="diff-review-host-portals" ref={(node) => setPortalContainer(node ?? undefined)} />
      </QueryClientProvider>
    </HostEnvironmentContext.Provider>
  )
}

/**
 * Mounts the Diff Review client into `element` inside an open shadow root, so its global styles,
 * popups and theme stay out of the host page. The host owns authentication and the daemon origin.
 */
export function mountDiffReview(element: HTMLElement, options: DiffReviewMountOptions): DiffReviewHandle {
  const release = configureHostConnection(options.apiOrigin, options.getCredential)
  const shadow = element.shadowRoot ?? element.attachShadow({ mode: 'open' })
  shadow.adoptedStyleSheets = [hostStyleSheet()]
  const container = document.createElement('div')
  container.className = 'diff-review-host-container'
  shadow.replaceChildren(container)
  let root: Root | null = createRoot(container)
  let path = options.path
  let generation = 0
  const initial = new URL(options.path, 'http://diff-review.invalid')
  const reveal = createRevealChannel(revealTargetFromPath(initial.pathname, initial.search))
  const render = () => {
    root?.render(
      <StrictMode>
        <HostedClient key={generation} shadow={shadow} container={container} path={path} onPathChange={options.onPathChange} onSearchChange={options.onSearchChange} dictation={options.dictation} onSendToChat={options.onSendToChat} onUnseenError={options.onUnseenError} reveal={reveal} />
      </StrictMode>,
    )
  }
  render()
  return {
    navigate(next) {
      if (next === path) return
      path = next
      generation += 1
      render()
    },
    reveal(sessionId, shortId) {
      reveal.request({ sessionId, shortId })
    },
    revealFile(sessionId, file) {
      reveal.request({ sessionId, file })
    },
    unmount() {
      if (root === null) return
      root.unmount()
      root = null
      shadow.replaceChildren()
      delete element.dataset.theme
      element.style.removeProperty('color-scheme')
      release()
    },
  }
}
