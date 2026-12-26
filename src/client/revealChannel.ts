/** An annotation someone outside the workspace asked to show, addressed by review and short ID. */
export interface RevealTarget {
  sessionId: string
  shortId: string
}

/** Holds the latest request until a workspace showing that review handles it. */
export interface RevealChannel {
  get(): RevealTarget | null
  request(target: RevealTarget): void
  /** Clears `target` unless a newer request replaced it. */
  done(target: RevealTarget): void
  subscribe(listener: () => void): () => void
}

export function createRevealChannel(initial: RevealTarget | null = null): RevealChannel {
  let current = initial
  const listeners = new Set<() => void>()
  const set = (next: RevealTarget | null) => {
    current = next
    for (const listener of listeners) listener()
  }
  return {
    get: () => current,
    request: (target) => set({ ...target }),
    done: (target) => { if (current === target) set(null) },
    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  }
}

/** `/s/<review id>?annotation=RETRY-1` opens the review at that annotation. */
export function revealTargetFromPath(pathname: string, search: string): RevealTarget | null {
  const sessionId = /^\/(?:s|sessions)\/([^/]+)\/?$/.exec(pathname)?.[1]
  const shortId = new URLSearchParams(search).get('annotation')
  return sessionId != null && shortId ? { sessionId, shortId } : null
}

/** The page-wide channel, used by a standalone or iframe client. */
export const pageReveal = createRevealChannel(
  typeof window === 'undefined' ? null : revealTargetFromPath(window.location.pathname, window.location.search),
)
