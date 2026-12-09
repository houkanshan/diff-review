// When another application embeds the client in its own page, that host owns the daemon
// origin and authentication. Standalone pages never configure this and keep same-origin login.

export type BrowserCredential = { credential: string; expiresAt: number }
export type CredentialProvider = () => Promise<BrowserCredential>

type HostConnection = { apiOrigin: string; providers: Set<CredentialProvider> }

let host: HostConnection | null = null
let current: BrowserCredential | null = null
let pending: Promise<BrowserCredential> | null = null

// Re-mint a little before expiry so an in-flight request does not race the deadline.
const REFRESH_MARGIN_MS = 60_000

export function isEmbeddedHost(): boolean {
  return host !== null
}

export function hostApiOrigin(): string | null {
  return host?.apiOrigin ?? null
}

/**
 * The host supplies an HTTP(S) daemon origin (no path) and a provider for short-lived bearers.
 * This module is loaded once per daemon origin, so every client mounted from it shares one daemon
 * and one credential; any live mount's provider may renew it. Returns the mount's release function.
 */
export function configureHostConnection(apiOrigin: string, provide: CredentialProvider): () => void {
  const url = new URL(apiOrigin)
  if (url.origin !== apiOrigin.replace(/\/$/, '') || !['http:', 'https:'].includes(url.protocol)) {
    throw new Error('Diff Review host API origin must be an HTTP(S) origin')
  }
  if (host !== null && host.apiOrigin !== url.origin) {
    throw new Error('Mounted Diff Review clients must share one daemon origin')
  }
  host ??= { apiOrigin: url.origin, providers: new Set() }
  const connection = host
  // Wrap so two mounts passing the same function still release independently.
  const entry: CredentialProvider = () => provide()
  connection.providers.add(entry)
  return () => {
    connection.providers.delete(entry)
    if (connection.providers.size === 0 && host === connection) {
      host = null
      current = null
      pending = null
    }
  }
}

export async function hostCredential(forceRefresh = false): Promise<BrowserCredential | null> {
  const connection = host
  if (connection === null) return null
  if (!forceRefresh && current !== null && current.expiresAt - REFRESH_MARGIN_MS > Date.now()) return current
  // The newest live mount supplies credentials; older ones may belong to closed host views.
  const provide = [...connection.providers].at(-1)!
  pending ??= provide().then((next) => {
    if (typeof next?.credential !== 'string' || !/^drb1\.\d{13}\.[0-9a-f]{64}$/.test(next.credential)
      || !Number.isFinite(next.expiresAt)) {
      throw new Error('The host returned an invalid Diff Review credential')
    }
    if (host === connection) current = next
    return next
  }).finally(() => {
    if (host === connection) pending = null
  })
  return pending
}

export function forgetHostCredential(rejected: string | undefined): void {
  if (current?.credential === rejected) current = null
}
