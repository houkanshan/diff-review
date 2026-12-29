import { AppError } from './errors.js'

const DEFAULT_MONITOR_URL = 'http://127.0.0.1:4899'
const REQUEST_TIMEOUT_MS = 30_000
const RECONNECT_MIN_MS = 1_000
const RECONNECT_MAX_MS = 15_000

export type ChatBackend = 'rpc' | 'monitor'

export interface MonitorConfig {
  /** Backend of new chats; a chat keeps the one it was created with. */
  backend: ChatBackend
  /** Origin this daemon calls. */
  url: string
  /** Origin a browser opens. */
  publicUrl: string
  token: string
}

export function readMonitorConfig(env: NodeJS.ProcessEnv = process.env): MonitorConfig {
  const backend = env.DIFF_REVIEW_CHAT_BACKEND?.trim() || 'rpc'
  if (backend !== 'rpc' && backend !== 'monitor') {
    throw new Error('DIFF_REVIEW_CHAT_BACKEND must be rpc or monitor')
  }
  const url = httpOrigin('PI_MONITOR_URL', env.PI_MONITOR_URL?.trim() || DEFAULT_MONITOR_URL)
  return {
    backend,
    url,
    publicUrl: env.PI_MONITOR_PUBLIC_ORIGIN?.trim()
      ? httpOrigin('PI_MONITOR_PUBLIC_ORIGIN', env.PI_MONITOR_PUBLIC_ORIGIN.trim())
      : url,
    token: env.PI_MONITOR_TOKEN || env.DIFF_REVIEW_TOKEN || '',
  }
}

function httpOrigin(name: string, value: string): string {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new Error(`${name} must be an HTTP(S) origin`)
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password
    || url.pathname !== '/' || url.search || url.hash) {
    throw new Error(`${name} must be an HTTP(S) origin`)
  }
  return url.origin
}

export type MonitorEventListener = (type: string, data: unknown) => void

/** Calls Pi Session Monitor's public API. The token stays in this process. */
export class MonitorClient {
  private events: AbortController | null = null

  constructor(readonly config: MonitorConfig) {}

  async request<T>(method: string, route: string, body?: unknown): Promise<T> {
    let response: Response
    let payload: unknown
    try {
      response = await fetch(`${this.config.url}${route}`, {
        method,
        headers: {
          ...this.authorization(),
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: 'error',
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      })
      payload = await response.json().catch(() => null)
    } catch {
      throw new AppError(
        'PI_MONITOR_UNAVAILABLE',
        `Pi Session Monitor is not reachable at ${this.config.url}. This chat continues once it is running.`,
        503,
      )
    }
    if (response.ok) return payload as T
    if (response.status === 401) {
      throw new AppError('PI_MONITOR_UNAUTHORIZED', 'Pi Session Monitor rejected PI_MONITOR_TOKEN.', 502)
    }
    const detail = (payload as { error?: unknown } | null)?.error
    throw new AppError(
      response.status === 404 ? 'PI_MONITOR_NOT_FOUND' : 'PI_CHAT_REJECTED',
      typeof detail === 'string' ? detail : `Pi Session Monitor answered ${response.status}`,
      response.status >= 500 ? 502 : response.status,
    )
  }

  /** Keeps one event stream open until `close()`. `onOpen` runs after every (re)connection. */
  subscribe(listener: MonitorEventListener, onOpen: () => void): void {
    if (this.events != null) return
    const controller = new AbortController()
    this.events = controller
    void this.stream(controller.signal, listener, onOpen)
  }

  close(): void {
    this.events?.abort()
    this.events = null
  }

  private authorization(): Record<string, string> {
    return this.config.token ? { authorization: `Bearer ${this.config.token}` } : {}
  }

  private async stream(signal: AbortSignal, listener: MonitorEventListener, onOpen: () => void): Promise<void> {
    let delay = RECONNECT_MIN_MS
    while (!signal.aborted) {
      try {
        const response = await fetch(`${this.config.url}/api/events`, {
          headers: { ...this.authorization(), accept: 'text/event-stream' },
          redirect: 'error',
          signal,
        })
        if (response.ok && response.body != null) {
          delay = RECONNECT_MIN_MS
          onOpen()
          const parser = createEventParser(listener)
          for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) parser(chunk)
        } else {
          await response.body?.cancel()
        }
      } catch {
        // Reconnect below; a chat that is read meanwhile reports the failure itself.
      }
      if (signal.aborted) return
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, delay)
        timer.unref()
        signal.addEventListener('abort', () => { clearTimeout(timer); resolve() }, { once: true })
      })
      delay = Math.min(delay * 2, RECONNECT_MAX_MS)
    }
  }
}

/** Incremental parser for the `event:` / `data:` frames Monitor sends. */
export function createEventParser(listener: MonitorEventListener): (chunk: string) => void {
  let buffer = ''
  return (chunk) => {
    buffer += chunk
    for (;;) {
      const end = buffer.indexOf('\n\n')
      if (end < 0) return
      const frame = buffer.slice(0, end)
      buffer = buffer.slice(end + 2)
      let type = 'message'
      const data: string[] = []
      for (const line of frame.split('\n')) {
        if (line.startsWith('event:')) type = line.slice(6).trim()
        else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''))
      }
      if (data.length === 0) continue
      let parsed: unknown
      try {
        parsed = JSON.parse(data.join('\n'))
      } catch {
        continue
      }
      listener(type, parsed)
    }
  }
}
