import { createServer, request } from 'node:http'
import type { AddressInfo } from 'node:net'
import { describe, expect, it } from 'vitest'
import { ApiAuth } from '../src/server/auth'
import { ApiHandler } from '../src/server/api'
import { ReviewStore } from '../src/server/store'

const token = 'host-embed-test-token-not-a-secret'
const publicOrigin = 'http://review.test:47659'
type Result = { status: number; body: string; headers: Record<string, string | string[] | undefined> }
type Call = (path: string, options?: { local?: boolean; method?: string; headers?: Record<string, string>; body?: string }) => Promise<Result>

async function withEntries(env: NodeJS.ProcessEnv, run: (call: Call, localOrigin: string) => Promise<void>) {
  const handler = new ApiHandler(new ReviewStore(':memory:'), null, new ApiAuth(env))
  const local = createServer(handler.handle)
  const publicEntry = createServer(handler.handlePublic)
  const servers = [local, publicEntry]
  try {
    for (const server of servers) await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
    const localOrigin = `http://127.0.0.1:${(local.address() as AddressInfo).port}`
    const call: Call = (path, options = {}) => new Promise<Result>((resolve, reject) => {
      const server = options.local ? local : publicEntry
      const host = options.local ? new URL(localOrigin).host : new URL(env.DIFF_REVIEW_PUBLIC_ORIGIN ?? publicOrigin).host
      const req = request({ host: '127.0.0.1', port: (server.address() as AddressInfo).port, path, method: options.method ?? 'GET', headers: { Host: host, ...options.headers } }, (response) => {
        let body = ''
        response.setEncoding('utf8')
        response.on('data', (chunk) => { body += chunk })
        response.on('end', () => resolve({ status: response.statusCode!, body, headers: response.headers }))
      })
      req.setTimeout(3000, () => req.destroy(new Error('Test request timed out')))
      req.on('error', reject)
      req.end(options.body)
    })
    await run(call, localOrigin)
  } finally {
    handler.close()
    for (const server of servers) {
      server.closeAllConnections()
      if (server.listening) await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }
}

const mint = (call: Call, audience: string, authorization = `Bearer ${token}`, local = true) => call('/api/auth/browser-credential', {
  local, method: 'POST', headers: { Authorization: authorization, 'Content-Type': 'application/json' }, body: JSON.stringify({ audience }),
})

describe('host-embedded client access', () => {
  it('mints short-lived audience-bound browser credentials only for the daemon token', async () => {
    await withEntries({ DIFF_REVIEW_TOKEN: token, DIFF_REVIEW_PUBLIC_ORIGIN: publicOrigin }, async (call) => {
      const loopback = await mint(call, 'loopback')
      expect(loopback.status).toBe(200)
      const issued = JSON.parse(loopback.body) as { credential: string; expiresAt: number }
      expect(issued.credential).toMatch(/^drb1\.\d{13}\.[0-9a-f]{64}$/)
      expect(issued.credential).not.toContain(token)
      expect(issued.expiresAt).toBeLessThanOrEqual(Date.now() + 12 * 60 * 60 * 1000)
      const bearer = { Authorization: `Bearer ${issued.credential}` }
      expect((await call('/api/sessions', { local: true, headers: bearer })).status).toBe(200)
      // Audience binding: a loopback credential is rejected on the public entry.
      expect((await call('/api/sessions', { headers: bearer })).status).toBe(401)
      // A browser credential cannot mint or extend credentials.
      expect((await mint(call, 'loopback', bearer.Authorization)).status).toBe(403)

      const published = JSON.parse((await mint(call, 'public')).body) as { credential: string }
      expect((await call('/api/sessions', { headers: { Authorization: `Bearer ${published.credential}` } })).status).toBe(200)
      expect((await call('/api/sessions', { local: true, headers: { Authorization: `Bearer ${published.credential}` } })).status).toBe(401)

      expect((await mint(call, 'other')).status).toBe(400)
      expect((await call('/api/auth/browser-credential', { local: true, method: 'POST', body: '{"audience":"loopback"}' })).status).toBe(403)
    })
    await withEntries({ DIFF_REVIEW_TOKEN: token }, async (call) => {
      expect((await mint(call, 'public')).status).toBe(409)
    })
    await withEntries({}, async (call) => {
      expect((await mint(call, 'loopback', '')).status).toBe(403)
    })
  })

  it('lets only framable parents read bearer-authenticated responses cross-origin', async () => {
    await withEntries({ DIFF_REVIEW_TOKEN: token }, async (call) => {
      const monitor = 'http://127.0.0.1:4899'
      const preflight = await call('/api/sessions/abc', {
        local: true, method: 'OPTIONS',
        headers: { Origin: monitor, 'Access-Control-Request-Method': 'PATCH', 'Access-Control-Request-Headers': 'authorization, content-type' },
      })
      expect(preflight.status).toBe(204)
      expect(preflight.headers['access-control-allow-origin']).toBe(monitor)
      expect(preflight.headers['access-control-allow-headers']).toContain('Authorization')
      expect(preflight.headers['access-control-allow-methods']).toContain('PATCH')
      expect(preflight.headers['access-control-allow-credentials']).toBeUndefined()

      const read = await call('/api/sessions', { local: true, headers: { Origin: monitor, Authorization: `Bearer ${token}` } })
      expect(read.status).toBe(200)
      expect(read.headers['access-control-allow-origin']).toBe(monitor)
      expect(read.headers.vary).toContain('Origin')
      // CORS never authorizes: without a bearer the request is still rejected.
      expect((await call('/api/sessions', { local: true, headers: { Origin: monitor } })).status).toBe(401)

      for (const origin of ['https://evil.test', 'null', 'http://127.0.0.1.evil.test:4899']) {
        const denied = await call('/api/sessions', { local: true, method: 'OPTIONS', headers: { Origin: origin, 'Access-Control-Request-Method': 'GET' } })
        expect(denied.headers['access-control-allow-origin']).toBeUndefined()
      }
    })
    // Tokenless daemons keep their same-origin-only browser boundary.
    await withEntries({}, async (call) => {
      const response = await call('/api/sessions', { local: true, headers: { Origin: 'http://127.0.0.1:4899' } })
      expect(response.headers['access-control-allow-origin']).toBeUndefined()
    })
  })

  it('follows the framing policy on the public entry', async () => {
    // Framing does not grant cross-origin API access without an explicit parent.
    await withEntries({ DIFF_REVIEW_TOKEN: token, DIFF_REVIEW_PUBLIC_ORIGIN: publicOrigin }, async (call) => {
      const response = await call('/api/sessions', { headers: { Origin: 'http://monitor.test:4899', Authorization: `Bearer ${token}` } })
      expect(response.headers['access-control-allow-origin']).toBeUndefined()
      expect(response.headers['access-control-allow-credentials']).toBeUndefined()
    })
    await withEntries({ DIFF_REVIEW_TOKEN: token, DIFF_REVIEW_PUBLIC_ORIGIN: publicOrigin, DIFF_REVIEW_EMBED_ORIGINS: 'https://monitor.example.test' }, async (call) => {
      const allowed = await call('/api/sessions', { headers: { Origin: 'https://monitor.example.test', Authorization: `Bearer ${token}` } })
      expect(allowed.headers['access-control-allow-origin']).toBe('https://monitor.example.test')
      const denied = await call('/api/sessions', { headers: { Origin: 'https://other.example.test', Authorization: `Bearer ${token}` } })
      expect(denied.headers['access-control-allow-origin']).toBeUndefined()
    })
  })
})
