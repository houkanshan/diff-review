import { randomUUID } from 'node:crypto'
import path from 'node:path'

import { PI_CHAT_PAGE_SIZE } from '../shared/piChat.js'
import {
  joinLines,
  mergeMonitorMessages,
  projectMonitorTurns,
  type MonitorMessage,
  type MonitorTurn,
} from '../shared/monitorChat.js'
import { filterPiChatModels, parsePiChatThinkingLevel } from '../shared/piChatModel.js'
import type { PiChatModelChoice, PiChatModelOption, PiChatOverlay, PiChatTurn } from '../shared/types.js'
import { AppError } from './errors.js'
import type { MonitorClient } from './monitorClient.js'

/** Turns re-read when a loaded chat changes; earlier ones do not change. */
const REFRESH_TURNS = 3
const REFRESH_DELAY_MS = 40
/** Fallback while a run works, for changes no event announced. */
const BUSY_POLL_MS = 2_000
const MODELS_TTL_MS = 60_000

interface MonitorSession {
  id: string
  model: { provider: string; id: string } | null
  thinkingLevel: string | null
  transcriptRevision: string | null
  state?: { isIdle?: boolean } | null
}

interface MessagesResponse {
  session: MonitorSession
  messages: MonitorMessage[]
  page: { nextBeforeId: string | null }
}

interface LiveText {
  text: string
  thinking: string
  /** Transcript entry that now holds this text. */
  entryId: string | null
  ended: boolean
}

interface Chat {
  id: string
  session: MonitorSession | null
  messages: MonitorMessage[]
  nextBefore: string | null
  live: LiveText | null
  overlay: PiChatOverlay | null
  /** Steers sent from here that the transcript does not show yet, with its newest entry when sent. */
  queued: Array<{ key: string; text: string; after: number }>
  error: string | null
  refreshing: Promise<void> | null
  stale: boolean
  timer: NodeJS.Timeout | null
}

export interface MonitorActivity {
  sessionBusy: boolean
  /** Whether any session in the same directory works, such as a fork made in Monitor. */
  busy: boolean
  lastActivityAt: string | null
}

export interface MonitorChatView {
  turns: PiChatTurn[]
  nextBefore: string | null
  transcriptRevision: string
  overlay: PiChatOverlay | null
  busy: boolean
  error: string | null
  model: PiChatModelChoice | null
}

/**
 * Chats that run as Durable sessions in Pi Session Monitor. Monitor owns the conversation; this
 * keeps a copy of each opened one current from Monitor's events, so messages sent there appear here.
 */
export class MonitorChats {
  private readonly chats = new Map<string, Chat>()
  private readonly instance = randomUUID()
  private seq = 0
  private closed = false
  private models: { at: number; models: PiChatModelOption[] } | null = null

  constructor(
    private readonly client: MonitorClient,
    private readonly onChange: (monitorSessionId: string) => void,
  ) {}

  close(): void {
    this.closed = true
    this.client.close()
    for (const chat of this.chats.values()) if (chat.timer != null) clearTimeout(chat.timer)
    this.chats.clear()
  }

  url(id: string): string {
    return `${this.client.config.publicUrl}/${encodeURIComponent(id)}`
  }

  async create(input: {
    cwd: string
    name: string
    tools: string[]
    instructions: string
    model: PiChatModelChoice
  }): Promise<string> {
    const { session } = await this.client.request<{ session: MonitorSession }>('POST', '/api/sessions/start', {
      backend: 'durable',
      // Monitor never replays an unfinished creation, so each attempt is a new request.
      requestId: `diff-review-${randomUUID()}`,
      cwd: input.cwd,
      name: input.name,
      tools: input.tools,
      instructions: input.instructions,
      provider: input.model.provider,
      modelId: input.model.modelId,
      ...(input.model.thinkingLevel == null ? {} : { thinkingLevel: input.model.thinkingLevel }),
    }).catch((error: unknown) => {
      if (!(error instanceof AppError) || error.status !== 403) throw error
      throw new AppError(
        error.code,
        `${error.message}. Add ${path.dirname(input.cwd)} to Monitor's PI_MONITOR_ALLOWED_ROOTS and restart Monitor.`,
        403,
      )
    })
    // This route arrived together with `tools`; without it Monitor ignored the limit.
    if (await this.activity(session.id) == null) {
      throw new AppError('PI_CHAT_REJECTED', 'This Pi Session Monitor is too old to run review chats. Update it, then send again.', 409)
    }
    return session.id
  }

  async setInstructions(id: string, instructions: string): Promise<void> {
    await this.client.request('PUT', `${route(id)}/instructions`, { instructions })
  }

  async setModel(id: string, model: PiChatModelChoice): Promise<void> {
    await this.client.request('POST', `${route(id)}/model`, {
      provider: model.provider,
      modelId: model.modelId,
      ...(model.thinkingLevel == null ? {} : { thinkingLevel: model.thinkingLevel }),
    })
    await this.refresh(id)
  }

  async listModels(): Promise<PiChatModelOption[]> {
    if (this.models != null && Date.now() - this.models.at < MODELS_TTL_MS) return this.models.models
    const { models } = await this.client.request<{
      models: Array<{ provider: string; id: string; name: string; thinkingLevels: string[] }>
    }>('GET', '/api/models')
    this.models = {
      at: Date.now(),
      models: filterPiChatModels(models.map((model) => ({
        provider: model.provider,
        id: model.id,
        name: model.name,
        thinking: model.thinkingLevels.some((level) => level !== 'off'),
      }))),
    }
    return this.models.models
  }

  /** Current use of the session and its worktree, or null when Monitor has no such session. */
  async activity(id: string): Promise<MonitorActivity | null> {
    try {
      return await this.client.request<MonitorActivity>('GET', `${route(id)}/directory-activity`)
    } catch (error) {
      if (error instanceof AppError && error.code === 'PI_MONITOR_NOT_FOUND') return null
      throw error
    }
  }

  async send(id: string, message: string, steer: boolean): Promise<void> {
    const chat = this.track(id)
    const steered = { key: randomUUID(), text: message, after: Number(chat.messages.at(-1)?.id ?? 0) }
    if (steer) {
      chat.queued.push(steered)
      this.publish(chat)
    }
    try {
      await this.client.request('POST', `${route(id)}/messages`, {
        requestId: randomUUID(),
        message,
        mode: steer ? 'steer' : 'prompt',
      })
    } catch (error) {
      chat.queued = chat.queued.filter((item) => item.key !== steered.key)
      this.publish(chat)
      throw error
    }
    // The message is accepted; a failed read must not invite sending it again.
    await this.refresh(id).catch(() => undefined)
  }

  isBusy(id: string): boolean {
    return isBusy(this.chats.get(id)?.session)
  }

  /** The newest turns, read from Monitor on first use and after a failure. */
  async open(id: string, limit?: number): Promise<MonitorChatView> {
    const chat = this.track(id)
    if (chat.session == null || chat.error != null) await this.refresh(id).catch(() => undefined)
    return this.view(chat, limit)
  }

  async older(id: string, before: string, limit = PI_CHAT_PAGE_SIZE): Promise<MonitorChatView> {
    const chat = this.track(id)
    const page = await this.read(id, limit, before)
    return {
      ...this.view(chat),
      turns: projectMonitorTurns(page.messages).map(publicTurn),
      nextBefore: page.page.nextBeforeId,
    }
  }

  revision(id: string): string {
    const session = this.chats.get(id)?.session
    // The turn being worked on is left out of `turns`, so settling changes them too.
    return session == null ? 'none' : `${session.transcriptRevision}:${isBusy(session) ? 'busy' : 'idle'}`
  }

  overlay(id: string): PiChatOverlay | null {
    return this.chats.get(id)?.overlay ?? null
  }

  /** Re-reads the newest turns; calls made during a read share the next one. */
  async refresh(id: string): Promise<void> {
    const chat = this.track(id)
    chat.stale = true
    chat.refreshing ??= this.load(chat).finally(() => { chat.refreshing = null })
    await chat.refreshing
  }

  private track(id: string): Chat {
    const existing = this.chats.get(id)
    if (existing != null) return existing
    const chat: Chat = {
      id,
      session: null,
      messages: [],
      nextBefore: null,
      live: null,
      overlay: null,
      queued: [],
      error: null,
      refreshing: null,
      stale: false,
      timer: null,
    }
    this.chats.set(id, chat)
    this.client.subscribe(
      (type, data) => this.onEvent(type, data),
      // Whatever happened while disconnected was not announced.
      () => { for (const tracked of this.chats.values()) this.scheduleRefresh(tracked, 0) },
    )
    return chat
  }

  private async read(id: string, limit: number, before?: string): Promise<MessagesResponse> {
    const query = new URLSearchParams({ group: 'turn', limit: String(limit) })
    if (before != null) query.set('before', before)
    const page = await this.client.request<MessagesResponse>('GET', `${route(id)}/messages?${query}`)
    // Monitor can start a page at a quick reply, whose surrounding turn then lacks its start.
    while (page.messages[0]?.quickReply != null && page.page.nextBeforeId != null) {
      query.set('before', page.page.nextBeforeId)
      const older = await this.client.request<MessagesResponse>('GET', `${route(id)}/messages?${query}`)
      if (older.messages.length === 0) break
      page.messages.unshift(...older.messages)
      page.page = older.page
    }
    return page
  }

  private async load(chat: Chat): Promise<void> {
    while (chat.stale && !this.closed) {
      chat.stale = false
      const live = chat.live
      const liveEnded = live?.ended === true
      try {
        const page = await this.read(chat.id, chat.session == null ? PI_CHAT_PAGE_SIZE : REFRESH_TURNS)
        const merged = mergeMonitorMessages(chat, { messages: page.messages, nextBefore: page.page.nextBeforeId })
        chat.messages = merged.messages
        chat.nextBefore = merged.nextBefore
        chat.session = page.session
        chat.error = null
        // Streamed text goes once this read, which began after it ended, has the stored answer.
        if (chat.live === live && live != null
          && (liveEnded || page.messages.some((message) => message.id === live.entryId))) chat.live = null
      } catch (error) {
        chat.error = error instanceof Error ? error.message : String(error)
        this.publish(chat)
        throw error
      }
      if (isBusy(chat.session)) this.scheduleRefresh(chat, BUSY_POLL_MS)
      else if (chat.live === live) chat.live = null
      // A run began while this was read.
      else chat.stale = true
      this.publish(chat)
    }
  }

  private scheduleRefresh(chat: Chat, delay = REFRESH_DELAY_MS): void {
    if (this.closed) return
    if (chat.timer != null) {
      if (delay >= BUSY_POLL_MS) return
      clearTimeout(chat.timer)
    }
    chat.timer = setTimeout(() => {
      chat.timer = null
      void this.refresh(chat.id).catch(() => undefined)
    }, delay)
    chat.timer.unref()
  }

  private onEvent(type: string, data: unknown): void {
    if (typeof data !== 'object' || data == null) return
    if (type === 'snapshot') {
      const { sessions } = data as { sessions?: MonitorSession[] }
      for (const session of sessions ?? []) {
        const chat = this.chats.get(session.id)
        if (chat?.session == null) continue
        if (session.transcriptRevision !== chat.session.transcriptRevision
          || isBusy(session) !== isBusy(chat.session)) this.scheduleRefresh(chat)
      }
      return
    }
    if (type !== 'assistant_stream') return
    const event = data as {
      sessionId?: string
      overlayId?: string
      kind?: string
      text?: string
      entryId?: string
      blocks?: Array<{ blockType: string; text: string }>
    }
    const chat = this.chats.get(event.sessionId ?? '')
    if (chat == null) return
    // A quick reply streams beside the run; it shows once the transcript has it.
    if (event.overlayId?.startsWith('quick-reply:') && event.kind !== 'persisted') return
    if (event.kind === 'replace') {
      const text = (blockType: string) => (event.blocks ?? [])
        .flatMap((block) => (block.blockType === blockType && block.text ? [block.text] : []))
        .join('\n')
      chat.live = { text: text('text'), thinking: text('thinking'), entryId: null, ended: false }
      if (isBusy(chat.session)) this.publish(chat)
      else this.scheduleRefresh(chat)
      return
    }
    if (event.kind === 'tool-progress') return
    if (chat.live != null && !event.overlayId?.startsWith('quick-reply:')) {
      if (event.kind === 'persisted') chat.live.entryId = event.entryId ?? null
      if (event.kind === 'overlay-reset') chat.live.ended = true
    }
    if (event.kind !== 'end') this.scheduleRefresh(chat)
  }

  private publish(chat: Chat): void {
    if (this.closed) return
    chat.overlay = this.buildOverlay(chat)
    this.onChange(chat.id)
  }

  private buildOverlay(chat: Chat): PiChatOverlay | null {
    const busy = isBusy(chat.session)
    const turns = projectMonitorTurns(chat.messages)
    chat.queued = busy ? withoutDelivered(chat.queued, turns) : []
    if (!busy) {
      // Keep the finished turn on screen until the reader has loaded its stored copy.
      if (chat.overlay == null || !chat.overlay.working) return chat.overlay
      const finished = turns.find((turn) => `${this.instance}:${turn.id}` === chat.overlay?.overlayId)
      return {
        ...chat.overlay,
        ...(finished == null ? {} : { assistantText: finished.assistantText, workDetail: finished.work?.detail ?? '' }),
        working: false,
        queued: [],
        seq: ++this.seq,
      }
    }
    const index = liveTurnIndex(turns)
    const live = turns[index]
    if (live == null) return null
    const streamed = chat.live?.text ?? ''
    return {
      overlayId: `${this.instance}:${live.id}`,
      requestId: live.id,
      afterTurnId: turns[index - 1]?.id ?? null,
      baseRevision: this.revision(chat.id),
      userText: live.userText,
      // The transcript can have the streamed answer before Monitor announces that.
      assistantText: live.assistantText.endsWith(streamed) ? live.assistantText : joinLines(live.assistantText, streamed),
      working: true,
      hasWork: live.work != null || Boolean(chat.live?.thinking),
      workDetail: joinLines(live.work?.detail ?? '', chat.live?.thinking.trim() ?? ''),
      startedAt: live.startedAt ?? new Date().toISOString(),
      seq: ++this.seq,
      steered: turns.slice(index + 1).map(({ userText, assistantText }) => ({ userText, assistantText })),
      queued: chat.queued.map(({ text }) => text),
    }
  }

  private view(chat: Chat, limit = PI_CHAT_PAGE_SIZE): MonitorChatView {
    const busy = isBusy(chat.session)
    const all = projectMonitorTurns(chat.messages)
    const index = busy ? liveTurnIndex(all) : -1
    // The overlay shows the live turn and what follows; a stored partial copy would hide it.
    const settled = index < 0 ? all : all.slice(0, index)
    let start = Math.max(0, settled.length - Math.max(1, Math.floor(limit)))
    // Entries of a turn continue after an aside, so a page cannot begin between them.
    while (start > 0 && settled[start]?.aside) start -= 1
    const model = chat.session?.model
    return {
      turns: settled.slice(start).map(publicTurn),
      nextBefore: start > 0 ? settled[start]!.id : chat.nextBefore,
      transcriptRevision: this.revision(chat.id),
      overlay: chat.overlay,
      busy,
      error: chat.error,
      model: model == null ? null : {
        provider: model.provider,
        modelId: model.id,
        thinkingLevel: parsePiChatThinkingLevel(chat.session?.thinkingLevel),
      },
    }
  }
}

/** Each delivered turn settles one queued steer, so repeating a message keeps both. */
function withoutDelivered(queued: Chat['queued'], turns: readonly MonitorTurn[]): Chat['queued'] {
  let remaining = queued
  for (const turn of turns) {
    const id = Number(turn.id)
    const match = remaining.find(({ text, after }) => id > after && text === turn.userText)
    if (match == null) continue
    remaining = remaining
      .filter((item) => item !== match)
      .map((item) => (item.text === match.text ? { ...item, after: Math.max(item.after, id) } : item))
  }
  return remaining
}

function liveTurnIndex(turns: readonly MonitorTurn[]): number {
  for (let index = turns.length - 1; index >= 0; index -= 1) if (!turns[index]!.aside) return index
  return -1
}

function publicTurn({ id, userText, assistantText, work }: MonitorTurn): PiChatTurn {
  return { id, userText, assistantText, work }
}

function isBusy(session: MonitorSession | null | undefined): boolean {
  return session?.state?.isIdle === false
}

function route(id: string): string {
  return `/api/sessions/${encodeURIComponent(id)}`
}
