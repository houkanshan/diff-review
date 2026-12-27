/** A place in the new version of a changed file; without lines, its first change. */
export interface RevealFile {
  /** Relative to the repository root. */
  path: string
  lines: { start: number; end: number } | null
}

/** What someone outside the workspace asked to show in a review: an annotation by short ID, or a file. */
export type RevealTarget = { sessionId: string } & ({ shortId: string } | { file: RevealFile })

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

/** `/s/<review id>?annotation=RETRY-1` opens the review at that annotation; `?file=src/a.ts&lines=1-20` at those lines. */
export function revealTargetFromPath(pathname: string, search: string): RevealTarget | null {
  const sessionId = /^\/(?:s|sessions)\/([^/]+)\/?$/.exec(pathname)?.[1]
  if (sessionId == null) return null
  const query = new URLSearchParams(search)
  const shortId = query.get('annotation')
  if (shortId) return { sessionId, shortId }
  const path = query.get('file')
  if (!path) return null
  const [, start, end = start] = /^([1-9]\d*)(?:-([1-9]\d*))?$/.exec(query.get('lines') ?? '') ?? []
  if (start == null) return { sessionId, file: { path, lines: null } }
  const range = [Number(start), Number(end)].sort((a, b) => a - b)
  return { sessionId, file: { path, lines: { start: range[0]!, end: range[1]! } } }
}

/** The page-wide channel, used by a standalone or iframe client. */
export const pageReveal = createRevealChannel(
  typeof window === 'undefined' ? null : revealTargetFromPath(window.location.pathname, window.location.search),
)
