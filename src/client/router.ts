export type AppRoute =
  | { kind: 'root' }
  | { kind: 'session'; sessionId: string }
  | {
      kind: 'pull-requests'
      repositoryPath: string
      pullRequestNumber: number | null
      revisionId: string | null
    }

/** Where the client keeps its route: the browser location, or memory when another page hosts it. */
export interface AppRouter {
  initialRoute(): AppRoute
  navigate(route: AppRoute, replace: boolean): void
  back(): void
  subscribe(listener: (route: AppRoute) => void): () => void
}

export function routeFromPath(pathname: string, search: string): AppRoute {
  // `/sessions/<id>` is accepted as an alias of the canonical `/s/<id>` path.
  const sessionMatch = /^\/(s|sessions)\/([^/]+)\/?$/.exec(pathname)
  if (sessionMatch != null) {
    try {
      return { kind: 'session', sessionId: decodeURIComponent(sessionMatch[2] ?? '') }
    } catch {
      return { kind: 'root' }
    }
  }
  if (pathname === '/pull-requests') {
    const query = new URLSearchParams(search)
    const repositoryPath = query.get('repo')
    if (repositoryPath != null) {
      const rawNumber = query.get('pr')
      const parsedNumber = rawNumber == null ? null : Number(rawNumber)
      return {
        kind: 'pull-requests',
        repositoryPath,
        pullRequestNumber:
          parsedNumber != null && Number.isInteger(parsedNumber) && parsedNumber > 0
            ? parsedNumber
            : null,
        revisionId: query.get('revision'),
      }
    }
  }
  return { kind: 'root' }
}

export function pathForRoute(route: AppRoute): string {
  if (route.kind === 'session') return `/s/${encodeURIComponent(route.sessionId)}`
  if (route.kind === 'pull-requests') {
    const query = new URLSearchParams({ repo: route.repositoryPath })
    if (route.pullRequestNumber != null) query.set('pr', String(route.pullRequestNumber))
    if (route.revisionId != null) query.set('revision', route.revisionId)
    return `/pull-requests?${query}`
  }
  return '/'
}

export const browserRouter: AppRouter = {
  initialRoute: () => routeFromPath(window.location.pathname, window.location.search),
  navigate(route, replace) {
    window.history[replace ? 'replaceState' : 'pushState'](null, '', pathForRoute(route))
  },
  back: () => window.history.back(),
  subscribe(listener) {
    const onPopState = () => listener(routeFromPath(window.location.pathname, window.location.search))
    window.addEventListener('popstate', onPopState)
    return () => window.removeEventListener('popstate', onPopState)
  },
}

/** A hosted client never touches the page URL; it reports each route path to the host instead. */
export function createMemoryRouter(initialPath: string, onPathChange?: (path: string) => void): AppRouter {
  const parsed = new URL(initialPath, 'http://diff-review.invalid')
  const stack = [routeFromPath(parsed.pathname, parsed.search)]
  const listeners = new Set<(route: AppRoute) => void>()
  return {
    initialRoute: () => stack[stack.length - 1]!,
    navigate(route, replace) {
      if (replace) stack[stack.length - 1] = route
      else stack.push(route)
      onPathChange?.(pathForRoute(route))
    },
    back() {
      if (stack.length < 2) return
      stack.pop()
      const route = stack[stack.length - 1]!
      onPathChange?.(pathForRoute(route))
      for (const listener of listeners) listener(route)
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
}
