import { afterEach, describe, expect, it, vi } from 'vitest'

import { pageReveal } from '../src/client/revealChannel'
import {
  getEmbedChat,
  installEmbedBridge,
  isAllowedEmbedParentOrigin,
  publishEmbedLocation,
  setEmbedOrigins,
  setEmbedSearch,
} from '../src/client/embedBridge'

afterEach(() => { setEmbedOrigins([]); vi.unstubAllGlobals() })

describe('Diff Review embed bridge', () => {
  it('accepts only HTTP loopback parent origins', () => {
    expect(isAllowedEmbedParentOrigin('http://127.0.0.1:4899')).toBe(true)
    expect(isAllowedEmbedParentOrigin('http://localhost:4899')).toBe(true)
    expect(isAllowedEmbedParentOrigin('http://[::1]:4899')).toBe(true)
    expect(isAllowedEmbedParentOrigin('https://127.0.0.1:4899')).toBe(false)
    expect(isAllowedEmbedParentOrigin('http://example.test:4899')).toBe(false)
    expect(isAllowedEmbedParentOrigin('not an origin')).toBe(false)
  })

  it('allows only configured HTTPS parents', () => {
    setEmbedOrigins(['https://monitor.example.test'])
    expect(isAllowedEmbedParentOrigin('https://monitor.example.test')).toBe(true)
    expect(isAllowedEmbedParentOrigin('https://other.example.test')).toBe(false)
    expect(isAllowedEmbedParentOrigin('https://monitor.example.test/path')).toBe(false)
  })

  it('accepts arbitrary HTTP(S) parents only when the server enables public framing', () => {
    setEmbedOrigins([], true)
    expect(isAllowedEmbedParentOrigin('http://ec2-dev:4899')).toBe(true)
    expect(isAllowedEmbedParentOrigin('https://any-monitor.example.test')).toBe(true)
    for (const origin of ['null', 'file://', 'data:text/plain,hello', 'javascript:alert(1)', 'https://user@monitor.test', 'http://monitor.test/path']) {
      expect(isAllowedEmbedParentOrigin(origin)).toBe(false)
    }
    setEmbedOrigins(['https://monitor.example.test'])
    expect(isAllowedEmbedParentOrigin('http://ec2-dev:4899')).toBe(false)
  })

  it('binds unrestricted framing replies to the actual parent and nonce, and honors policy tightening', () => {
    let receive: ((event: MessageEvent) => void) | undefined
    const parent = { postMessage: vi.fn() }
    vi.stubGlobal('window', {
      parent, location: { href: 'http://review.test:47659/s/one' },
      addEventListener: (_type: string, callback: (event: MessageEvent) => void) => { receive = callback },
    })
    installEmbedBridge()
    const handshake = { type: 'pi-monitor:diff-review-connect', nonce: 'early-public' }
    receive?.({ source: {}, origin: 'http://monitor.test:4899', data: handshake } as unknown as MessageEvent)
    setEmbedOrigins([], true)
    expect(parent.postMessage).not.toHaveBeenCalled()
    receive?.({ source: parent, origin: 'null', data: handshake } as unknown as MessageEvent)
    expect(parent.postMessage).not.toHaveBeenCalled()
    setEmbedOrigins([])
    receive?.({ source: parent, origin: 'http://monitor.test:4899', data: handshake } as unknown as MessageEvent)
    expect(parent.postMessage).not.toHaveBeenCalled()
    setEmbedOrigins([], true)
    expect(parent.postMessage).toHaveBeenCalledWith({ type: 'diff-review:location', nonce: 'early-public', href: 'http://review.test:47659/s/one' }, 'http://monitor.test:4899')
    parent.postMessage.mockClear()
    setEmbedOrigins(['https://other-monitor.test'])
    publishEmbedLocation()
    expect(parent.postMessage).not.toHaveBeenCalled()
  })

  it('validates an early HTTPS parent handshake once status supplies the allowlist', () => {
    let receive: ((event: MessageEvent) => void) | undefined
    const parent = { postMessage: vi.fn() }
    vi.stubGlobal('window', {
      parent, location: { href: 'https://review.example.test/s/one' },
      addEventListener: (_type: string, callback: (event: MessageEvent) => void) => { receive = callback },
    })
    installEmbedBridge()
    receive?.({ source: parent, origin: 'https://monitor.example.test', data: { type: 'pi-monitor:diff-review-connect', nonce: 'early' } } as unknown as MessageEvent)
    expect(parent.postMessage).not.toHaveBeenCalled()
    setEmbedOrigins(['https://monitor.example.test'])
    expect(parent.postMessage).toHaveBeenCalledWith({ type: 'diff-review:location', nonce: 'early', href: 'https://review.example.test/s/one' }, 'https://monitor.example.test')
  })

  it('sends to the parent chat and matches each result by nonce and request', async () => {
    let receive: ((event: MessageEvent) => void) | undefined
    const parent = { postMessage: vi.fn() }
    vi.stubGlobal('window', {
      parent, location: { href: 'http://127.0.0.1:47658/s/drs_abc' },
      addEventListener: (_type: string, callback: (event: MessageEvent) => void) => { receive = callback },
    })
    installEmbedBridge()
    const origin = 'http://127.0.0.1:4899'
    const dispatch = (data: unknown, source: unknown = parent) => receive?.({ source, origin, data } as unknown as MessageEvent)
    dispatch({ type: 'pi-monitor:diff-review-connect', nonce: 'n1' })
    expect(getEmbedChat()).toBeNull()
    dispatch({ type: 'pi-monitor:diff-review-connect', nonce: 'n2', chat: true })
    const send = getEmbedChat()!
    const results = ['first', 'second', 'third'].map((message) => send({ message, reviewSessionId: 'drs_abc', sent: { annotations: [], globalComments: [] } })).map((sent) => sent.then(() => 'sent', (error: Error) => error.message))
    const requests = parent.postMessage.mock.calls.map(([data]) => data).filter((data) => data.type === 'diff-review:send-to-chat')
    expect(requests.map((data) => [data.nonce, data.message])).toEqual([['n2', 'first'], ['n2', 'second'], ['n2', 'third']])
    const result = (index: number, extra = {}) => ({ type: 'pi-monitor:diff-review-chat-result', nonce: 'n2', requestId: requests[index].requestId, ...extra })
    dispatch({ ...result(0, { error: 'spoofed' }), nonce: 'n1' })
    dispatch(result(0, { error: 'spoofed' }), {})
    dispatch(result(1, { error: 'Session is read-only' }))
    dispatch(result(0))
    dispatch({ type: 'pi-monitor:diff-review-connect', nonce: 'n3', chat: true })
    expect(await Promise.all(results)).toEqual(['sent', 'Session is read-only', 'The connection to the chat was reset.'])

    dispatch({ type: 'pi-monitor:diff-review-reveal', nonce: 'n2', reviewSessionId: 'drs_abc', shortId: 'DRAFT-4' })
    expect(pageReveal.get()).toBeNull()
    dispatch({ type: 'pi-monitor:diff-review-reveal', nonce: 'n3', reviewSessionId: 'drs_abc', shortId: 'DRAFT-4' })
    expect(pageReveal.get()).toEqual({ sessionId: 'drs_abc', shortId: 'DRAFT-4' })
    pageReveal.done(pageReveal.get()!)
  })

  it('binds replies to the loopback parent source, origin, and nonce', () => {
    let onMessage: ((event: MessageEvent) => void) | null = null
    const parent = { postMessage: vi.fn() }
    const fakeWindow = {
      parent,
      location: { href: 'http://127.0.0.1:47658/s/drs_abc' },
      addEventListener: vi.fn((type: string, listener: (event: MessageEvent) => void) => {
        if (type === 'message') onMessage = listener
      }),
    }
    vi.stubGlobal('window', fakeWindow)
    installEmbedBridge()

    const dispatch = (source: unknown, origin: string, data: unknown) => {
      if (!onMessage) throw new Error('missing message listener')
      onMessage({ source, origin, data } as MessageEvent)
    }
    dispatch({}, 'http://127.0.0.1:4899', {
      type: 'pi-monitor:diff-review-connect',
      nonce: 'wrong-source',
    })
    dispatch(parent, 'https://127.0.0.1:4899', {
      type: 'pi-monitor:diff-review-connect',
      nonce: 'wrong-origin',
    })
    expect(parent.postMessage).not.toHaveBeenCalled()

    dispatch(parent, 'http://127.0.0.1:4899', {
      type: 'pi-monitor:diff-review-connect',
      nonce: 'nonce-1',
    })
    expect(parent.postMessage).toHaveBeenLastCalledWith({
      type: 'diff-review:location',
      nonce: 'nonce-1',
      href: 'http://127.0.0.1:47658/s/drs_abc',
    }, 'http://127.0.0.1:4899')

    const search = vi.fn()
    setEmbedSearch(search)
    const origin = 'http://127.0.0.1:4899'
    expect(parent.postMessage).toHaveBeenLastCalledWith(expect.objectContaining({ canSearch: true }), origin)
    const request = { type: 'pi-monitor:diff-review-search', nonce: 'nonce-1' }
    dispatch({}, origin, request)
    dispatch(parent, 'http://localhost:4899', request)
    dispatch(parent, origin, { ...request, nonce: 'wrong' })
    expect(search).not.toHaveBeenCalled()
    dispatch(parent, origin, request)
    expect(search).toHaveBeenCalledOnce()
    setEmbedSearch(null)
    dispatch(parent, origin, request)
    expect(search).toHaveBeenCalledOnce()

    fakeWindow.location.href = 'http://127.0.0.1:47658/pull-requests?repo=%2Ftmp%2Frepo'
    publishEmbedLocation()
    expect(parent.postMessage).toHaveBeenLastCalledWith({
      type: 'diff-review:location',
      nonce: 'nonce-1',
      href: fakeWindow.location.href,
    }, 'http://127.0.0.1:4899')
  })
})
