import type { ChatMessage } from '../shared/types'
import { pageReveal } from './revealChannel'

const CONNECT_TYPE = 'pi-monitor:diff-review-connect'
const LOCATION_TYPE = 'diff-review:location'
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1'])

type EmbedPeer = {
  source: WindowProxy
  origin: string
  nonce: string
  /** The parent has a chat that accepts messages. */
  chat: boolean
}

let peer: EmbedPeer | null = null
let embedOrigins: string[] = []
let allowAnyEmbedOrigin = false
let pendingPeer: EmbedPeer | null = null

export function setEmbedOrigins(origins: string[], allowAny = false): void {
  embedOrigins = origins
  allowAnyEmbedOrigin = allowAny
  if (peer && !isAllowedEmbedParentOrigin(peer.origin)) setPeer(null)
  if (pendingPeer && isAllowedEmbedParentOrigin(pendingPeer.origin)) {
    setPeer(pendingPeer)
    publishEmbedLocation()
  }
  pendingPeer = null
}

export function isAllowedEmbedParentOrigin(origin: string): boolean {
  try {
    const url = new URL(origin)
    const hostname = url.hostname.replace(/^\[|\]$/g, '').toLowerCase()
    return url.origin === origin && ['http:', 'https:'].includes(url.protocol)
      && (allowAnyEmbedOrigin || (url.protocol === 'http:' && LOOPBACK_HOSTS.has(hostname)) || embedOrigins.includes(origin))
  } catch {
    return false
  }
}

function connectNonce(value: unknown): string | null {
  if (!value || typeof value !== 'object') return null
  const message = value as { type?: unknown; nonce?: unknown }
  if (message.type !== CONNECT_TYPE || typeof message.nonce !== 'string') return null
  return message.nonce.length > 0 && message.nonce.length <= 128 ? message.nonce : null
}

let openSearch: (() => void) | null = null

export function setEmbedSearch(handler: (() => void) | null): void {
  openSearch = handler
  publishEmbedLocation()
}

type PendingSend = { resolve(): void; reject(error: Error): void }

const pendingSends = new Map<string, PendingSend>()
const chatListeners = new Set<() => void>()
let sendSequence = 0

function setPeer(next: EmbedPeer | null): void {
  peer = next
  // A reply can only come from the peer that received the message.
  for (const pending of pendingSends.values()) pending.reject(new Error('The connection to the chat was reset.'))
  pendingSends.clear()
  for (const listener of chatListeners) listener()
}

function sendToChat(message: ChatMessage): Promise<void> {
  const target = peer
  if (!target?.chat) return Promise.reject(new Error('No chat is connected.'))
  const requestId = String(++sendSequence)
  return new Promise((resolve, reject) => {
    pendingSends.set(requestId, { resolve, reject })
    target.source.postMessage({ type: 'diff-review:send-to-chat', nonce: target.nonce, requestId, ...message }, target.origin)
  })
}

export function getEmbedChat(): ((message: ChatMessage) => Promise<void>) | null {
  return peer?.chat ? sendToChat : null
}

export function subscribeEmbedChat(listener: () => void): () => void {
  chatListeners.add(listener)
  return () => { chatListeners.delete(listener) }
}

function receiveFromPeer(data: Record<string, unknown>): void {
  if (data.type === 'pi-monitor:diff-review-search') openSearch?.()
  if (data.type === 'pi-monitor:diff-review-reveal'
    && typeof data.reviewSessionId === 'string' && typeof data.shortId === 'string') {
    pageReveal.request({ sessionId: data.reviewSessionId, shortId: data.shortId })
  }
  if (data.type === 'pi-monitor:diff-review-chat-result' && typeof data.requestId === 'string') {
    const pending = pendingSends.get(data.requestId)
    pendingSends.delete(data.requestId)
    if (typeof data.error === 'string') pending?.reject(new Error(data.error))
    else pending?.resolve()
  }
}

export function publishEmbedLocation(): void {
  if (!peer) return
  peer.source.postMessage({
    type: LOCATION_TYPE,
    nonce: peer.nonce,
    href: window.location.href,
    ...(openSearch && { canSearch: true }),
  }, peer.origin)
}

export function installEmbedBridge(): void {
  window.addEventListener('message', (event) => {
    if (window.parent === window || event.source !== window.parent) return
    const nonce = connectNonce(event.data)
    if (!nonce) {
      if (peer && event.source === peer.source && event.origin === peer.origin && event.data?.nonce === peer.nonce) {
        receiveFromPeer(event.data)
      }
      return
    }
    const candidate = { source: event.source as WindowProxy, origin: event.origin, nonce, chat: event.data.chat === true }
    if (!isAllowedEmbedParentOrigin(event.origin)) {
      pendingPeer = candidate
      return
    }
    setPeer(candidate)
    publishEmbedLocation()
  })
}
