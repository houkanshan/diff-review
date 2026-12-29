import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { createEventParser, readMonitorConfig } from '../src/server/monitorClient.js'
import { PiReviewRunner } from '../src/server/pi.js'
import { ReviewStore } from '../src/server/store.js'
import { mergeMonitorMessages, projectMonitorTurns, type MonitorMessage } from '../src/shared/monitorChat.js'
import type { PiChatOverlay, PiReviewRun } from '../src/shared/types.js'

const DAY_MS = 24 * 60 * 60 * 1000

function message(id: number, role: string, text: string, extra: Partial<MonitorMessage> = {}): MonitorMessage {
  return {
    id: String(id), role, text, timestamp: new Date(id * 1000).toISOString(),
    blocks: [{ type: 'text', text }], ...extra,
  }
}

/** The part of Monitor's API the chat uses, over one scripted conversation. */
class FakeMonitor {
  readonly calls: Array<{ method: string; path: string; body: any }> = []
  readonly streams = new Set<ServerResponse>()
  messages: MonitorMessage[] = []
  busy = false
  forkBusy = false
  rejectMessages = false
  /** Holds transcript reads until released. */
  gate: Promise<void> | null = null
  revision = 1
  sessions = new Set<string>()
  lastActivityAt = new Date().toISOString()
  rejectStart: { status: number; error: string } | null = null
  model = { provider: 'openai-codex', id: 'gpt-6.3-astra' }
  thinkingLevel = 'low'
  private readonly server: Server = createServer(async (request, response) => {
    const url = new URL(request.url!, 'http://monitor')
    let raw = ''
    for await (const chunk of request) raw += chunk
    const body = raw ? JSON.parse(raw) : undefined
    const send = (status: number, payload: unknown) => {
      response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(payload))
    }
    if (request.headers.authorization !== 'Bearer secret') return send(401, { error: 'Unauthorized' })
    this.calls.push({ method: request.method!, path: url.pathname, body })
    if (url.pathname === '/api/events') {
      response.writeHead(200, { 'content-type': 'text/event-stream' }).write(': connected\n\n')
      this.streams.add(response)
      response.on('close', () => this.streams.delete(response))
      return
    }
    if (url.pathname === '/api/models') {
      return send(200, { models: ['gpt-6.3-astra', 'gpt-6-sol', 'other'].map((id) => ({
        provider: 'openai-codex', id, name: id, thinkingLevels: ['off', 'low'],
      })) })
    }
    if (url.pathname === '/api/sessions/start') {
      if (this.rejectStart != null) return send(this.rejectStart.status, { error: this.rejectStart.error })
      const id = `durable_store_${this.sessions.size + 1}`
      this.sessions.add(id)
      return send(201, { session: this.session(id) })
    }
    const [, id = '', action] = /^\/api\/sessions\/([^/]+)(?:\/([\w-]+))?$/.exec(url.pathname) ?? []
    if (!this.sessions.has(id)) return send(404, { error: 'Not found' })
    if (action === 'directory-activity') {
      return send(200, { sessionBusy: this.busy, busy: this.busy || this.forkBusy, lastActivityAt: this.lastActivityAt })
    }
    if (action === 'messages' && request.method === 'POST') {
      if (this.rejectMessages) return send(409, { error: 'Not now' })
      if (this.busy) return send(202, { ok: true })
      this.messages.push(message(this.nextId(), 'user', body.message))
      this.busy = true
      this.revision += 1
      return send(202, { ok: true })
    }
    if (action === 'messages') {
      const before = Number(url.searchParams.get('before') ?? Infinity)
      const limit = Number(url.searchParams.get('limit'))
      const all = this.messages.filter((item) => Number(item.id) < before)
      const users = all.filter((item) => item.role === 'user')
      const start = users.length > limit ? all.indexOf(users.at(-limit)!) : 0
      const page = {
        session: this.session(id), messages: all.slice(start),
        page: { nextBeforeId: start > 0 ? all[start]!.id : null },
      }
      await this.gate
      return send(200, page)
    }
    if (action === 'model') {
      this.model = { provider: body.provider, id: body.modelId }
      this.thinkingLevel = body.thinkingLevel
    }
    return send(200, { session: this.session(id) })
  })

  async start(): Promise<string> {
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve))
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`
  }

  async stop(): Promise<void> {
    this.server.closeAllConnections()
    await new Promise((resolve) => this.server.close(resolve))
  }

  nextId(): number {
    return Number(this.messages.at(-1)?.id ?? 0) + 1
  }

  /** Something happened in the conversation: change it, then announce it. */
  change(update: () => void): void {
    update()
    this.revision += 1
    this.emit('snapshot', { kind: 'delta', sessions: [...this.sessions].map((id) => this.session(id)) })
  }

  settle(text: string): void {
    this.change(() => {
      this.messages.push(message(this.nextId(), 'assistant', text))
      this.busy = false
    })
  }

  emit(type: string, data: unknown): void {
    for (const stream of this.streams) stream.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`)
  }

  bodies(method: string, suffix: string): any[] {
    return this.calls.filter((call) => call.method === method && call.path.endsWith(suffix)).map((call) => call.body)
  }

  private session(id: string) {
    return {
      id, model: this.model, thinkingLevel: this.thinkingLevel, transcriptRevision: String(this.revision),
      state: { isIdle: !this.busy },
    }
  }
}

describe('Monitor chats', () => {
  let directory: string
  let repository: string
  let store: ReviewStore
  let monitor: FakeMonitor
  let url: string
  let runner: PiReviewRunner
  let heads: [string, string]
  let overlays: Array<PiChatOverlay | null>

  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
  const createRunner = (backend: 'rpc' | 'monitor' = 'monitor') => new PiReviewRunner(
    store, () => undefined, (_id, overlay) => { overlays.push(overlay) },
    async () => { throw new Error('GitHub is not used here') }, undefined,
    { backend, url, publicUrl: 'https://monitor.example', token: 'secret' },
  )
  const createReview = (head: string) => {
    const revision = { kind: 'commit' as const, id: head }
    const session = store.createSession(repository, 'repo', { kind: 'pr', number: 7 }, {
      label: 'PR', gitCommand: 'git diff', patch: '', commits: [], oldSnapshot: { kind: 'commit', id: heads[0] }, newSnapshot: revision,
    } as Parameters<ReviewStore['createSession']>[3], false)
    expect(session.revisionHeadOid).toBe(head)
    return session
  }
  const run = (id: string) => store.latestPiReviewRunForChat(id) as PiReviewRun

  beforeEach(async () => {
    directory = mkdtempSync(path.join(tmpdir(), 'diff-review-monitor-'))
    repository = path.join(directory, 'repo')
    mkdirSync(repository)
    git(repository, 'init', '-q', '-b', 'main')
    git(repository, 'config', 'user.name', 'Reviewer')
    git(repository, 'config', 'user.email', 'reviewer@example.com')
    heads = ['one', 'two'].map((content) => {
      writeFileSync(path.join(repository, 'file.txt'), `${content}\n`)
      git(repository, 'add', '.')
      git(repository, 'commit', '-qm', content)
      return git(repository, 'rev-parse', 'HEAD')
    }) as [string, string]
    store = new ReviewStore(path.join(directory, 'reviews.db'))
    monitor = new FakeMonitor()
    url = await monitor.start()
    overlays = []
    runner = createRunner()
  })

  afterEach(async () => {
    runner.close()
    await monitor.stop()
    rmSync(directory, { recursive: true, force: true })
  })

  test('starts a limited Durable session and shows its streamed and stored answer', async () => {
    const review = createReview(heads[0])
    const sent = await runner.send(review.id, 'What moved?')
    expect(monitor.bodies('POST', '/start')).toEqual([expect.objectContaining({
      backend: 'durable', cwd: run(review.id).worktreePath, name: 'Review #7',
      tools: ['read', 'bash', 'grep', 'find', 'ls'], provider: 'openai-codex', modelId: 'gpt-6.3-astra', thinkingLevel: 'low',
      instructions: expect.stringContaining('Pull request: #7'),
    })])
    expect(monitor.bodies('POST', '/messages')).toEqual([expect.objectContaining({ message: 'What moved?', mode: 'prompt' })])
    // The live turn belongs to the overlay, so the page leaves it out.
    expect(sent).toMatchObject({ turns: [], busy: true, piInstalled: true, overlay: { userText: 'What moved?', working: true } })
    expect(sent.models.map((model) => model.id)).toEqual(['gpt-6.3-astra', 'gpt-6-sol'])
    expect(runner.getStatus(review.id)).toMatchObject({
      state: 'running', monitorUrl: 'https://monitor.example/durable_store_1', activePid: null,
    })

    await vi.waitFor(() => expect(monitor.streams.size).toBe(1))
    monitor.emit('assistant_stream', {
      sessionId: 'durable_store_1', overlayId: 'durable:1:1', kind: 'replace',
      blocks: [{ blockType: 'thinking', text: 'Hmm' }, { blockType: 'text', text: 'It mo' }],
    })
    await vi.waitFor(() => expect(overlays.at(-1)).toMatchObject({ assistantText: 'It mo', workDetail: 'Hmm', working: true }))
    monitor.settle('It moved.')
    await vi.waitFor(() => expect(overlays.at(-1)).toMatchObject({ assistantText: 'It moved.', working: false }))
    expect(await runner.openChat(review.id)).toMatchObject({
      busy: false, turns: [{ userText: 'What moved?', assistantText: 'It moved.' }],
    })
    expect(runner.getStatus(review.id).state).toBe('completed')
  })

  test('shows messages sent in Monitor, and a new daemon continues the same session', async () => {
    const review = createReview(heads[0])
    await runner.send(review.id, 'First')
    await vi.waitFor(() => expect(monitor.streams.size).toBe(1))
    monitor.settle('One')
    monitor.change(() => {
      monitor.messages.push(message(monitor.nextId(), 'user', 'From Monitor'))
      monitor.busy = true
    })
    await vi.waitFor(() => expect(overlays.at(-1)).toMatchObject({ userText: 'From Monitor', working: true }))
    monitor.settle('Two')
    await vi.waitFor(async () => expect((await runner.openChat(review.id)).turns.map((turn) => turn.assistantText)).toEqual(['One', 'Two']))

    runner.close()
    // The chat stays with Monitor whatever new chats use.
    runner = createRunner('rpc')
    await runner.send(review.id, 'Third')
    expect(monitor.bodies('POST', '/start')).toHaveLength(1)
    expect(monitor.bodies('POST', '/messages').map((body) => body.message)).toEqual(['First', 'Third'])
  })

  test('steers a working session and lists the message until the transcript has it', async () => {
    const review = createReview(heads[0])
    await runner.send(review.id, 'Work')
    await expect(runner.send(review.id, '', true)).rejects.toMatchObject({ code: 'PI_CHAT_BUSY' })
    const steered = await runner.send(review.id, 'Also this')
    expect(monitor.bodies('POST', '/messages').at(-1)).toMatchObject({ message: 'Also this', mode: 'steer' })
    expect(steered.overlay).toMatchObject({ userText: 'Work', queued: ['Also this'] })
    await vi.waitFor(() => expect(monitor.streams.size).toBe(1))
    monitor.change(() => {
      monitor.messages.push(message(monitor.nextId(), 'assistant', 'Working'), message(monitor.nextId() + 1, 'user', 'Also this'))
    })
    await vi.waitFor(() => expect(overlays.at(-1)).toMatchObject({ userText: 'Also this', queued: [], working: true }))
    expect((await runner.openChat(review.id)).turns.map((turn) => turn.userText)).toEqual(['Work'])
  })

  test('keeps each of two identical steers until it is delivered', async () => {
    const review = createReview(heads[0])
    await runner.send(review.id, 'Work')
    await runner.send(review.id, 'continue')
    expect((await runner.send(review.id, 'continue')).overlay?.queued).toEqual(['continue', 'continue'])
    await vi.waitFor(() => expect(monitor.streams.size).toBe(1))
    monitor.change(() => { monitor.messages.push(message(monitor.nextId(), 'user', 'continue')) })
    await vi.waitFor(() => expect(overlays.at(-1)).toMatchObject({ userText: 'continue', queued: ['continue'] }))
    monitor.change(() => { monitor.messages.push(message(monitor.nextId(), 'user', 'continue')) })
    await vi.waitFor(() => expect(overlays.at(-1)?.queued).toEqual([]))
  })

  test('an idle page read before a run started does not drop its streamed text', async () => {
    const review = createReview(heads[0])
    await runner.send(review.id, 'Work')
    await vi.waitFor(() => expect(monitor.streams.size).toBe(1))
    monitor.settle('Done')
    await vi.waitFor(async () => expect((await runner.openChat(review.id)).busy).toBe(false))
    await new Promise((resolve) => setTimeout(resolve, 100))

    let release = () => undefined as void
    monitor.gate = new Promise((resolve) => { release = resolve })
    const reads = monitor.calls.length
    monitor.emit('assistant_stream', { sessionId: 'durable_store_1', kind: 'persisted' })
    await vi.waitFor(() => expect(monitor.calls.length).toBeGreaterThan(reads))
    monitor.messages.push(message(monitor.nextId(), 'user', 'Next'))
    monitor.busy = true
    monitor.revision += 1
    monitor.emit('assistant_stream', {
      sessionId: 'durable_store_1', overlayId: 'durable:1:2', kind: 'replace', blocks: [{ blockType: 'text', text: 'Early' }],
    })
    await new Promise((resolve) => setTimeout(resolve, 20))
    monitor.gate = null
    release()
    await vi.waitFor(() => expect(overlays.at(-1)).toMatchObject({ userText: 'Next', assistantText: 'Early', working: true }))
  })

  test('pages never separate a turn from its answer after a quick reply', async () => {
    const review = createReview(heads[0])
    await runner.send(review.id, 'Work')
    monitor.messages.push(
      message(2, 'assistant', 'Looking'),
      message(3, 'user', 'How long?', { customType: 'quick-reply', quickReply: { text: 'A minute' } }),
      message(4, 'assistant', 'Finished'),
      message(5, 'user', 'Next'),
    )
    monitor.settle('Later')
    const work = [['Work', 'Looking\nFinished'], ['How long?', 'A minute']]
    const shape = (page: { turns: Array<{ userText: string; assistantText: string }> }) => (
      page.turns.map((turn) => [turn.userText, turn.assistantText]))
    await vi.waitFor(async () => expect(shape(await runner.openChat(review.id))).toEqual([...work, ['Next', 'Later']]))
    // Newest page cut at the quick reply, then an older page Monitor cuts there.
    expect(await runner.openChat(review.id, null, 2)).toMatchObject({ nextBefore: null, turns: [{ userText: 'Work' }, {}, {}] })
    const newest = await runner.openChat(review.id, null, 1)
    expect(shape(newest)).toEqual([['Next', 'Later']])
    const older = await runner.openChat(review.id, newest.nextBefore, 1)
    expect([shape(older), older.nextBefore]).toEqual([work, null])
  })

  test('changes the model in the Monitor session', async () => {
    const review = createReview(heads[0])
    await runner.send(review.id, 'Work')
    monitor.settle('Done')
    const choice = { provider: 'openai-codex', modelId: 'gpt-6-sol', thinkingLevel: 'high' as const }
    expect(await runner.changeChatModel(review.id, choice)).toEqual(choice)
    expect(monitor.model.id).toBe('gpt-6-sol')
    expect((await runner.openChat(review.id)).model).toEqual(choice)
  })

  test('moves the worktree and instructions to a new revision without discarding work done there', async () => {
    const first = createReview(heads[0])
    const second = createReview(heads[1])
    await runner.send(first.id, 'Old revision')
    monitor.settle('Done')
    const { worktreePath } = run(first.id)
    await runner.send(second.id, 'New revision')
    expect(run(second.id).id).toBe(run(first.id).id)
    expect(git(worktreePath, 'rev-parse', 'HEAD')).toBe(heads[1])
    expect(monitor.bodies('PUT', '/instructions')).toEqual([{ instructions: expect.stringContaining(`checked out at ${heads[1]}`) }])
    monitor.settle('Done')

    const sent = monitor.bodies('POST', '/messages').length
    writeFileSync(path.join(worktreePath, 'file.txt'), 'edited in Monitor\n')
    await expect(runner.send(first.id, 'Back')).rejects.toMatchObject({ code: 'PI_CHAT_WORKTREE_CHANGED', status: 409 })
    git(worktreePath, 'commit', '-qam', 'committed in Monitor')
    await expect(runner.send(first.id, 'Back')).rejects.toMatchObject({ code: 'PI_CHAT_WORKTREE_CHANGED' })
    expect(git(worktreePath, 'log', '-1', '--format=%s')).toBe('committed in Monitor')
    expect(monitor.bodies('POST', '/messages')).toHaveLength(sent)
  })

  test('does not move a worktree under a fork, or over a file Git ignores', async () => {
    const first = createReview(heads[0])
    writeFileSync(path.join(repository, 'local.txt'), 'tracked\n')
    git(repository, 'add', '.')
    git(repository, 'commit', '-qm', 'track local.txt')
    const second = createReview(git(repository, 'rev-parse', 'HEAD'))
    await runner.send(first.id, 'Work')
    monitor.settle('Done')
    const { worktreePath } = run(first.id)

    monitor.forkBusy = true
    await expect(runner.send(second.id, 'Next')).rejects.toMatchObject({ code: 'PI_CHAT_BUSY' })
    expect(git(worktreePath, 'rev-parse', 'HEAD')).toBe(heads[0])
    monitor.forkBusy = false

    writeFileSync(path.join(repository, '.git/info/exclude'), 'local.txt\n')
    writeFileSync(path.join(worktreePath, 'local.txt'), 'mine\n')
    await expect(runner.send(second.id, 'Next')).rejects.toMatchObject({ code: 'PI_CHAT_WORKTREE_CHANGED' })
    expect(readFileSync(path.join(worktreePath, 'local.txt'), 'utf8')).toBe('mine\n')
  })

  test('cleanup keeps commits made in Monitor', async () => {
    const review = createReview(heads[0])
    await runner.send(review.id, 'Work')
    monitor.settle('Done')
    const { id, worktreePath } = run(review.id)
    writeFileSync(path.join(worktreePath, 'file.txt'), 'mine\n')
    git(worktreePath, 'commit', '-qam', 'mine')
    monitor.lastActivityAt = new Date(0).toISOString()
    store.updatePiReviewRun(id, { cleanupEligibleAt: '1970-01-01T00:00:00.000Z' })
    await runner.reconcileAndCleanup()
    expect(existsSync(worktreePath)).toBe(true)
    expect(run(review.id)).toMatchObject({ state: 'cleanup-blocked', error: expect.stringContaining('its own commits') })
  })

  test('a rejected first message keeps the session for the retry', async () => {
    const review = createReview(heads[0])
    monitor.rejectMessages = true
    await expect(runner.send(review.id, 'Work')).rejects.toThrow('Not now')
    expect(run(review.id)).toMatchObject({ state: 'failed', monitorSessionId: 'durable_store_1' })
    monitor.rejectMessages = false
    await runner.send(review.id, 'Work')
    expect(run(review.id)).toMatchObject({ state: 'completed', error: null })
    expect(monitor.bodies('POST', '/start')).toHaveLength(1)
  })

  test('another Monitor does not replace the chat with a new session', async () => {
    const review = createReview(heads[0])
    await runner.send(review.id, 'Work')
    const { id, worktreePath } = run(review.id)
    monitor.sessions.clear()
    await expect(runner.send(review.id, 'Again')).rejects.toMatchObject({ code: 'PI_MONITOR_NOT_FOUND' })
    store.updatePiReviewRun(id, { cleanupEligibleAt: '1970-01-01T00:00:00.000Z' })
    await runner.reconcileAndCleanup()
    expect(existsSync(worktreePath)).toBe(true)
    store.updatePiReviewRun(id, { state: 'cleaned' })
    await expect(runner.send(review.id, 'Again')).rejects.toMatchObject({ code: 'PI_MONITOR_NOT_FOUND' })
    expect(run(review.id).monitorSessionId).toBe('durable_store_1')
    expect(monitor.bodies('POST', '/start')).toHaveLength(1)
  })

  test('keeps a worktree Monitor still uses, and restores a removed one', async () => {
    const review = createReview(heads[0])
    await runner.send(review.id, 'Work')
    const { id, worktreePath } = run(review.id)
    const expire = () => store.updatePiReviewRun(id, { cleanupEligibleAt: '1970-01-01T00:00:00.000Z' })

    expire()
    await runner.reconcileAndCleanup()
    expect(existsSync(worktreePath)).toBe(true)

    monitor.settle('Done')
    monitor.lastActivityAt = new Date(Date.now() - DAY_MS).toISOString()
    await runner.reconcileAndCleanup()
    expect(existsSync(worktreePath)).toBe(true)
    expect(Date.parse(run(review.id).cleanupEligibleAt)).toBeGreaterThan(Date.now() + 12 * DAY_MS)

    monitor.lastActivityAt = new Date(Date.now() - 15 * DAY_MS).toISOString()
    expire()
    await runner.reconcileAndCleanup()
    expect(existsSync(worktreePath)).toBe(false)
    expect(run(review.id).state).toBe('cleaned')
    // Monitor keeps the conversation when the worktree goes.
    await vi.waitFor(async () => expect((await runner.openChat(review.id)).turns).toHaveLength(1))

    await runner.send(review.id, 'Again')
    expect(existsSync(worktreePath)).toBe(true)
    expect(run(review.id)).toMatchObject({ id, state: 'completed' })
    expect(monitor.bodies('POST', '/start')).toHaveLength(1)
  })

  test('reports an unreachable Monitor, keeps its worktree and never falls back to RPC', async () => {
    const review = createReview(heads[0])
    await runner.send(review.id, 'Work')
    monitor.settle('Done')
    await monitor.stop()
    await expect(runner.send(review.id, 'Lost')).rejects.toMatchObject({ code: 'PI_MONITOR_UNAVAILABLE', status: 503 })
    store.updatePiReviewRun(run(review.id).id, { cleanupEligibleAt: '1970-01-01T00:00:00.000Z' })
    await runner.reconcileAndCleanup()
    expect(existsSync(run(review.id).worktreePath)).toBe(true)
    runner.close()
    runner = createRunner()
    expect(await runner.openChat(review.id)).toMatchObject({ turns: [], error: expect.stringContaining('not reachable') })
    await monitor.start()
  })

  test('a session Monitor refused to start says why and can be retried', async () => {
    const review = createReview(heads[0])
    monitor.rejectStart = { status: 403, error: 'cwd is outside allowed roots' }
    await expect(runner.send(review.id, 'Work')).rejects.toMatchObject({
      status: 403, message: expect.stringContaining('PI_MONITOR_ALLOWED_ROOTS'),
    })
    expect(await runner.openChat(review.id)).toMatchObject({ busy: false, error: expect.stringContaining('allowed roots') })
    monitor.rejectStart = null
    await runner.send(review.id, 'Work')
    expect((await runner.openChat(review.id)).error).toBeNull()
  })
})

test('quick replies stand beside the turn that keeps running', () => {
  const turns = projectMonitorTurns([
    message(1, 'user', 'Work'),
    message(2, 'assistant', 'Looking', { blocks: [{ type: 'text', text: 'Looking' }, { type: 'toolCall', name: 'bash' }] }),
    message(3, 'user', 'How long?', { customType: 'quick-reply', quickReply: { text: 'A minute' } }),
    message(4, 'toolResult', 'ok', { toolName: 'bash' }),
    message(5, 'assistant', 'Done'),
    message(6, 'custom_message', 'From another agent', { customType: 'agent-message' }),
    message(7, 'custom_message', 'Report', { customType: 'auto-review-report' }),
    message(8, 'assistant', 'Noted'),
  ])
  expect(turns.map(({ userText, assistantText, aside }) => [userText, assistantText, aside])).toEqual([
    ['Work', 'Looking\nDone', false], ['How long?', 'A minute', true], ['From another agent', 'Noted', false],
  ])
  expect(turns[0]!.work).toEqual({ durationMs: 4000, detail: 'tool bash\ntool bash' })
})

test('a refreshed tail joins loaded messages, or replaces them across a gap', () => {
  const at = (...ids: number[]) => ids.map((id) => message(id, 'user', String(id)))
  const ids = (result: { messages: MonitorMessage[] }) => result.messages.map((item) => Number(item.id))
  const loaded = { messages: at(4, 5, 6), nextBefore: '4' }
  const joined = mergeMonitorMessages(loaded, { messages: at(6, 7), nextBefore: '6' })
  expect([ids(joined), joined.nextBefore]).toEqual([[4, 5, 6, 7], '4'])
  const gap = mergeMonitorMessages(loaded, { messages: at(9, 10), nextBefore: '9' })
  expect([ids(gap), gap.nextBefore]).toEqual([[9, 10], '9'])
  expect(ids(mergeMonitorMessages(loaded, { messages: at(1, 2, 3), nextBefore: null }))).toEqual([1, 2, 3])
})

test('event frames parse across chunk boundaries', () => {
  const seen: unknown[] = []
  const parse = createEventParser((type, data) => seen.push([type, data]))
  parse(': connected\n\nevent: snap')
  parse('shot\ndata: {"a":1}\n')
  parse('\nevent: bad\ndata: {\n\nevent: x\ndata: 2\n\n')
  expect(seen).toEqual([['snapshot', { a: 1 }], ['x', 2]])
})

test('configuration is off by default and rejects invalid values', () => {
  expect(readMonitorConfig({ DIFF_REVIEW_TOKEN: 'shared' })).toEqual({
    backend: 'rpc', url: 'http://127.0.0.1:4899', publicUrl: 'http://127.0.0.1:4899', token: 'shared',
  })
  expect(readMonitorConfig({
    DIFF_REVIEW_CHAT_BACKEND: 'monitor', PI_MONITOR_URL: 'http://127.0.0.1:5000/', PI_MONITOR_PUBLIC_ORIGIN: 'https://mon.example', PI_MONITOR_TOKEN: 't',
  })).toEqual({ backend: 'monitor', url: 'http://127.0.0.1:5000', publicUrl: 'https://mon.example', token: 't' })
  expect(() => readMonitorConfig({ DIFF_REVIEW_CHAT_BACKEND: 'other' })).toThrow('DIFF_REVIEW_CHAT_BACKEND')
  expect(() => readMonitorConfig({ PI_MONITOR_URL: 'http://user:pw@host' })).toThrow('PI_MONITOR_URL')
})
