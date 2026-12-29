import { spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
  accessSync,
  readFileSync,
  readdirSync,
  statSync,
  watch,
  type FSWatcher,
} from 'node:fs'
import { mkdir, rm } from 'node:fs/promises'
import path from 'node:path'

import { pagePiChatTurns, PI_INSTALL_HINT, projectPiChatModel, projectPiChatTurns } from '../shared/piChat.js'
import {
  applyPiOverlayEvent,
  createLiveOverlay,
  publicPiOverlay,
  queueSteer,
  unqueueSteer,
  type LivePiOverlay,
} from '../shared/piOverlay.js'
import {
  defaultPiChatModel,
  isAllowedPiChatModel,
  piChatCliArgs,
  piChatModelKey,
} from '../shared/piChatModel.js'
import type {
  PiChatModelChoice,
  PiChatModelOption,
  PiChatOverlay,
  PiChatPage,
  PiReviewRun,
  PiReviewStatus,
  PullRequestDetails,
  ReviewSession,
} from '../shared/types.js'
import { AppError, errorMessage } from './errors.js'
import { getPullRequestDetails } from './github.js'
import { MonitorChats, type MonitorChatView } from './monitorChat.js'
import { MonitorClient, readMonitorConfig, type MonitorConfig } from './monitorClient.js'
import {
  type ChatModelSelection,
  cachedPiChatModels,
  listPiChatModels,
  readChatModelSelection,
  readPiChatModel,
  writeChatModelSelection,
} from './piChatModel.js'
import { ReviewStore } from './store.js'

const RETENTION_MS = 14 * 24 * 60 * 60 * 1000
const UNUSED_REVIEW_RETENTION_MS = 30 * 24 * 60 * 60 * 1000
const CLEANUP_INTERVAL_MS = 6 * 60 * 60 * 1000
const RPC_COMMAND_TIMEOUT_MS = 30_000
/** Idle Pi RPC processes exit after this long; the next message resumes the saved session. */
const RPC_IDLE_TIMEOUT_MS = 15 * 60 * 1000
const PR_CONTEXT_BODY_LIMIT = 4_000
/** Monitor has no grep, find or ls tool and ignores those names; bash covers them. */
const CHAT_TOOLS = ['read', 'bash', 'grep', 'find', 'ls']

export type PullRequestDetailsLoader = (
  repositoryRoot: string,
  pullRequestNumber: number,
) => Promise<PullRequestDetails>

interface RpcHandle {
  chatKey: string
  sessionId: string
  runId: string
  baseOid: string
  headOid: string
  modelKey: string
  child: ChildProcess
  pending: Map<string, { resolve(value: RpcResponse): void; reject(error: unknown): void; timer: NodeJS.Timeout }>
  buffer: string
  stderr: string
  watcher: FSWatcher | null
  dirWatcher: FSWatcher | null
  watchPath: string | null
  overlay: LivePiOverlay | null
  closed: boolean
  idleTimer: NodeJS.Timeout | null
}

interface RpcResponse {
  type: 'response'
  id?: string
  command?: string
  success: boolean
  error?: string
}

export class PiReviewRunner {
  private readonly activeRuns = new Set<string>()
  private cleanupTimer: NodeJS.Timeout | null = null
  private readonly rpcs = new Map<string, RpcHandle>()
  private readonly startingChats = new Set<string>()
  private readonly chatEmitTimers = new Map<string, NodeJS.Timeout>()
  private readonly monitorChats: MonitorChats
  /** Monitor session -> the review its chat was last used from. */
  private readonly monitorReviews = new Map<string, string>()
  /** Monitor session -> the pull request revision its instructions describe. */
  private readonly monitorRevisions = new Map<string, string>()

  constructor(
    private readonly store: ReviewStore,
    private readonly onUpdate: (sessionId: string) => void,
    private readonly onChat: (
      sessionId: string,
      overlay: PiChatOverlay | null,
      transcriptRevision: string,
    ) => void = () => undefined,
    private readonly loadPullRequest: PullRequestDetailsLoader = getPullRequestDetails,
    private readonly rpcIdleTimeoutMs = RPC_IDLE_TIMEOUT_MS,
    private readonly monitorConfig: MonitorConfig = readMonitorConfig(),
  ) {
    this.monitorChats = new MonitorChats(
      new MonitorClient(monitorConfig),
      (monitorSessionId) => this.emitMonitorChat(monitorSessionId),
    )
  }

  initialize(): void {
    // An unhandled rejection would stop the daemon; the next interval retries instead.
    const runCleanup = () => void this.reconcileAndCleanup().catch((error: unknown) => {
      console.error('diff-review cleanup failed:', error)
    })
    runCleanup()
    void listPiChatModels()
    this.cleanupTimer = setInterval(runCleanup, CLEANUP_INTERVAL_MS)
    this.cleanupTimer.unref()
  }

  close(): void {
    if (this.cleanupTimer != null) clearInterval(this.cleanupTimer)
    this.cleanupTimer = null
    for (const timer of this.chatEmitTimers.values()) clearTimeout(timer)
    this.chatEmitTimers.clear()
    this.monitorChats.close()
    for (const handle of [...this.rpcs.values()]) this.stopRpc(handle)
  }

  getStatus(sessionId: string): PiReviewStatus {
    this.store.getSession(sessionId)
    const run = this.store.latestPiReviewRunForChat(sessionId)
    if (run == null) return { state: 'idle' }
    if (run.monitorSessionId != null) {
      return {
        ...run,
        monitorUrl: this.monitorChats.url(run.monitorSessionId),
        ...(this.monitorChats.isBusy(run.monitorSessionId) ? { state: 'running' as const } : {}),
      }
    }
    if (
      (run.state === 'creating' || run.state === 'running') &&
      this.rpcFor(sessionId)?.runId !== run.id &&
      !this.activeRuns.has(run.id) &&
      !isProcessAlive(run.activePid)
    ) {
      return this.store.updatePiReviewRun(run.id, {
        state: 'interrupted',
        activePid: null,
        completedAt: new Date().toISOString(),
        error: 'The Pi process stopped before the run completed.',
        piSessionPath: findPiSessionPath(run),
      })
    }
    return run
  }

  /** One page of the chat, from whichever backend runs it. */
  async openChat(sessionId: string, before: string | null = null, limit?: number): Promise<PiChatPage> {
    if (!this.usesMonitor(sessionId)) {
      await listPiChatModels()
      return this.getChat(sessionId, before, limit)
    }
    const run = this.store.latestPiReviewRunForChat(sessionId)
    const id = run?.monitorSessionId ?? null
    let error: string | null = null
    const models = await this.monitorChats.listModels().catch((caught: unknown) => {
      error = errorMessage(caught)
      return []
    })
    let view: MonitorChatView | null = null
    if (id != null) {
      this.monitorReviews.set(id, sessionId)
      view = before == null
        ? await this.monitorChats.open(id, limit)
        : await this.monitorChats.older(id, before, limit)
    }
    return {
      turns: view?.turns ?? [],
      nextBefore: view?.nextBefore ?? null,
      transcriptRevision: view?.transcriptRevision ?? 'none',
      overlay: view?.overlay ?? null,
      busy: view?.busy === true || this.startingChats.has(this.chatKey(sessionId)),
      error: view?.error ?? error ?? run?.error ?? null,
      piInstalled: true,
      model: view?.model ?? this.newMonitorChatModel(sessionId, models),
      models,
    }
  }

  async changeChatModel(sessionId: string, choice: PiChatModelChoice | null): Promise<PiChatModelChoice | null> {
    if (!this.usesMonitor(sessionId)) return this.setChatModel(sessionId, choice)
    const model = choice ?? defaultPiChatModel(await this.monitorChats.listModels())
    const id = this.store.latestPiReviewRunForChat(sessionId)?.monitorSessionId
    if (id != null) await this.monitorChats.setModel(id, model)
    return this.setChatModel(sessionId, model)
  }

  /** A chat stays with the backend it started on; one that has not started follows the setting. */
  private usesMonitor(sessionId: string): boolean {
    const run = this.store.latestPiReviewRunForChat(sessionId)
    const started = run != null && (run.backend === 'monitor'
      ? run.monitorSessionId != null
      : run.state !== 'cleaned' && run.state !== 'cleaning')
    return started ? run.backend === 'monitor' : this.monitorConfig.backend === 'monitor'
  }

  private newMonitorChatModel(sessionId: string, models: readonly PiChatModelOption[]): PiChatModelChoice {
    const selection = this.chatModelSelection(sessionId)
    return selection.status === 'set' && selection.model != null ? selection.model : defaultPiChatModel(models)
  }

  getChat(sessionId: string, before: string | null = null, limit?: number): PiChatPage {
    const status = this.getStatus(sessionId)
    const run = status.state === 'idle' ? null : status
    const file = run?.piSessionPath ?? (run == null ? null : findPiSessionPath(run))
    const revision = transcriptRevision(file)
    const turns = projectPiChatTurns(readSessionEntries(file))
    const page = pagePiChatTurns(turns, before, limit)
    const handle = this.rpcFor(sessionId)
    const overlay = handle?.overlay == null ? null : publicPiOverlay(handle.overlay)
    return {
      ...page,
      transcriptRevision: revision,
      overlay,
      busy: this.isBusy(sessionId),
      error: run?.error ?? (isPiInstalled() ? null : PI_INSTALL_HINT),
      piInstalled: isPiInstalled(),
      model: this.chatModel(sessionId),
      models: cachedPiChatModels(),
    }
  }

  setChatModel(sessionId: string, choice: PiChatModelChoice | null): PiChatModelChoice | null {
    const session = this.store.getSession(sessionId)
    return writeChatModelSelection(
      this.store.dataDirectory,
      chatModelKey(session),
      choice ?? defaultPiChatModel(cachedPiChatModels()),
    )
  }

  private chatModel(sessionId: string): PiChatModelChoice {
    const selection = this.chatModelSelection(sessionId)
    return selection.status === 'set' && selection.model != null
      ? selection.model
      : defaultPiChatModel(cachedPiChatModels())
  }

  private chatModelSelection(sessionId: string) {
    const session = this.store.getSession(sessionId)
    const stored = allowedChatModelSelection(
      readChatModelSelection(this.store.dataDirectory, chatModelKey(session)),
    )
    if (stored.status === 'set') return stored
    const run = this.store.latestPiReviewRunForChat(sessionId)
    if (run == null) return stored
    const sidecar = readPiChatModel(run.piSessionDir)
    if (isAllowedPiChatModel(sidecar)) return { status: 'set' as const, model: sidecar }
    const file = run.piSessionPath ?? findPiSessionPath(run)
    const transcript = projectPiChatModel(readSessionEntries(file))
    if (isAllowedPiChatModel(transcript)) return { status: 'set' as const, model: transcript }
    return stored
  }

  async send(
    sessionId: string,
    message: string,
    explain = false,
    model?: PiChatModelChoice | null,
  ): Promise<PiChatPage> {
    const additional = message.trim()
    if (!explain && !additional) throw new AppError('INVALID_INPUT', 'Message is required')
    if (this.usesMonitor(sessionId)) return this.sendToMonitor(sessionId, additional, explain, model)
    if (!isPiInstalled()) {
      throw new AppError('COMMAND_NOT_FOUND', PI_INSTALL_HINT, 503)
    }
    if (this.startingChats.has(this.chatKey(sessionId))) {
      throw new AppError('PI_CHAT_BUSY', 'Pi is still starting', 409)
    }
    const running = this.rpcFor(sessionId)
    if (running?.overlay?.working === true) {
      if (explain) throw new AppError('PI_CHAT_BUSY', 'Explain is unavailable while Pi is working', 409)
      await this.steer(running, additional)
      return this.getChat(sessionId)
    }

    const session = this.store.getSession(sessionId)
    if (
      session.target.kind !== 'pr' ||
      session.revisionBaseOid == null ||
      session.revisionHeadOid == null
    ) {
      throw new AppError('INVALID_REVIEW_TARGET', 'Pi chat requires a pull request revision')
    }

    const chatKey = chatModelKey(session)
    this.startingChats.add(chatKey)
    this.clearIdleTimer(this.rpcs.get(chatKey))
    this.emitChat(sessionId)
    try {
      const run = await this.ensureRun(
        sessionId,
        session.repositoryRoot,
        session.revisionHeadOid,
      )
      if (model !== undefined) this.setChatModel(sessionId, model)
      const existing = this.rpcs.get(chatKey)
      if (existing != null && existing.runId !== run.id) this.stopRpc(existing)
      const afterTurnId = this.getChat(sessionId).turns.at(-1)?.id ?? null
      const handle = await this.ensureRpc(
        run,
        sessionId,
        session.repositoryRoot,
        session.target.number,
        session.revisionBaseOid,
        session.revisionHeadOid,
      )
      const prompt = explain
        ? buildExplainPrompt(
            sessionId,
            session.target.number,
            session.revisionBaseOid,
            session.revisionHeadOid,
            additional,
          )
        : additional
      const overlay = createLiveOverlay({
        overlayId: randomUUID(),
        requestId: randomUUID(),
        afterTurnId,
        baseRevision: transcriptRevision(handle.watchPath ?? findPiSessionPath(run)),
        userText: prompt,
      })
      handle.overlay = overlay
      this.emitChat(sessionId, true)
      await this.applyChatModel(handle, this.chatModel(sessionId))
      const response = await this.sendCommand(handle, {
        id: overlay.requestId,
        type: 'prompt',
        message: prompt,
      })
      if (!response.success) {
        handle.overlay = {
          ...overlay,
          working: false,
        }
        this.store.updatePiReviewRun(run.id, {
          state: 'failed',
          error: response.error ?? 'Pi rejected the prompt',
        })
        this.onUpdate(sessionId)
        this.emitChat(sessionId, true)
        throw new AppError('PI_CHAT_REJECTED', response.error ?? 'Pi rejected the prompt')
      }
    } catch (error) {
      const handle = this.rpcs.get(chatKey)
      if (handle?.overlay?.working) {
        handle.overlay.working = false
        handle.overlay.seq += 1
      }
      throw error
    } finally {
      this.startingChats.delete(chatKey)
      const handle = this.rpcs.get(chatKey)
      if (handle != null && handle.overlay?.working !== true) this.scheduleIdleStop(handle)
      this.emitChat(sessionId, true)
    }
    return this.getChat(sessionId)
  }

  private async sendToMonitor(
    sessionId: string,
    message: string,
    explain: boolean,
    model?: PiChatModelChoice | null,
  ): Promise<PiChatPage> {
    const session = this.store.getSession(sessionId)
    const { revisionBaseOid: baseOid, revisionHeadOid: headOid } = session
    if (session.target.kind !== 'pr' || baseOid == null || headOid == null) {
      throw new AppError('INVALID_REVIEW_TARGET', 'Pi chat requires a pull request revision')
    }
    const pullRequestNumber = session.target.number
    const chatKey = this.chatKey(sessionId)
    if (this.startingChats.has(chatKey)) throw new AppError('PI_CHAT_BUSY', 'Pi is still starting', 409)
    this.startingChats.add(chatKey)
    try {
      const previous = this.store.latestPiReviewRunForChat(sessionId)
      let id = previous?.monitorSessionId ?? null
      // Someone may be using this session in Monitor, so ask instead of trusting the last event.
      const activity = id == null ? null : await this.monitorChats.activity(id)
      if (id != null) this.monitorReviews.set(id, sessionId)
      // A 404 can also mean another Monitor or one without its Durable store, so never replace the chat.
      if (id != null && activity == null) {
        throw new AppError(
          'PI_MONITOR_NOT_FOUND',
          `Pi Session Monitor at ${this.monitorConfig.url} does not have this chat's session. Check that PI_MONITOR_URL names the Monitor that started it.`,
          409,
        )
      }
      if (id != null && activity?.sessionBusy) {
        if (explain) throw new AppError('PI_CHAT_BUSY', 'Explain is unavailable while Pi is working', 409)
        await this.monitorChats.send(id, message, true)
        return await this.openChat(sessionId)
      }

      const run = await this.ensureRun(sessionId, session.repositoryRoot, headOid, activity?.busy)
      const revision = `${baseOid}..${headOid}`
      if (id == null) {
        const details = await this.loadPullRequest(session.repositoryRoot, pullRequestNumber).catch(() => null)
        id = await this.monitorChats.create({
          cwd: run.worktreePath,
          name: `Review #${pullRequestNumber}${details == null ? '' : `: ${details.title}`}`.slice(0, 200),
          tools: CHAT_TOOLS,
          instructions: buildPullRequestContext(pullRequestNumber, baseOid, headOid, details),
          model: model ?? this.newMonitorChatModel(sessionId, await this.monitorChats.listModels()),
        })
        this.monitorReviews.set(id, sessionId)
      } else {
        if (this.monitorRevisions.get(id) !== revision) {
          await this.monitorChats.setInstructions(
            id,
            await this.pullRequestContext(session.repositoryRoot, pullRequestNumber, baseOid, headOid),
          )
        }
        const current = (await this.monitorChats.open(id)).model
        if (model != null && piChatModelKey(model) !== piChatModelKey(current)) await this.monitorChats.setModel(id, model)
      }
      this.monitorRevisions.set(id, revision)
      this.store.updatePiReviewRun(run.id, { monitorSessionId: id })
      await this.monitorChats.send(id, explain
        ? buildExplainPrompt(sessionId, pullRequestNumber, baseOid, headOid, message)
        : message, false)
      this.finishMonitorRun(run.id, null)
    } catch (error) {
      const run = this.store.latestPiReviewRunForChat(sessionId)
      // The first message did not get through; report why until the next attempt.
      if (run?.backend === 'monitor' && (run.monitorSessionId == null || this.activeRuns.has(run.id))) {
        this.finishMonitorRun(run.id, errorMessage(error))
      }
      throw error
    } finally {
      this.startingChats.delete(chatKey)
      this.onUpdate(sessionId)
    }
    return this.openChat(sessionId)
  }

  /** Monitor holds the live state, so between sends a run is stored as completed. */
  private finishMonitorRun(runId: string, error: string | null): void {
    this.activeRuns.delete(runId)
    this.store.updatePiReviewRun(runId, {
      state: error == null ? 'completed' : 'failed',
      error,
      completedAt: new Date().toISOString(),
      lastUsedAt: new Date().toISOString(),
      cleanupEligibleAt: retentionDeadline(),
      cleanedAt: null,
    })
  }

  private emitMonitorChat(monitorSessionId: string): void {
    const sessionId = this.monitorReviews.get(monitorSessionId)
    if (sessionId == null) return
    const overlay = this.monitorChats.overlay(monitorSessionId)
    const revision = this.monitorChats.revision(monitorSessionId)
    for (const id of this.store.chatSessionIds(sessionId)) this.onChat(id, overlay, revision)
  }

  /** Whether the Monitor session of an expired run is unused too; if not, its deadline moves. */
  private async monitorRunExpired(run: PiReviewRun): Promise<boolean> {
    if (run.monitorSessionId == null) return true
    let activity
    try {
      activity = await this.monitorChats.activity(run.monitorSessionId)
    } catch {
      return false
    }
    if (activity == null || activity.busy) return false
    const deadline = retentionDeadline(Date.parse(activity.lastActivityAt ?? '') || 0)
    if (Date.parse(deadline) <= Date.now()) return true
    this.store.updatePiReviewRun(run.id, { cleanupEligibleAt: deadline })
    return false
  }

  /** Delivers a message to the running agent after its current tool calls finish. */
  private async steer(handle: RpcHandle, message: string): Promise<void> {
    const overlay = handle.overlay
    if (overlay == null) throw new AppError('PI_CHAT_UNAVAILABLE', 'Pi is not running')
    // Record before sending: Pi can report the queued or delivered message before it responds.
    queueSteer(overlay, message)
    this.emitChat(handle.sessionId, true)
    const response = await this.sendCommand(handle, {
      type: 'prompt',
      message,
      streamingBehavior: 'steer',
    }).catch((error: unknown) => ({ success: false, error: error instanceof Error ? error.message : String(error) }))
    if (response.success) return
    unqueueSteer(overlay, message)
    this.emitChat(handle.sessionId, true)
    throw new AppError('PI_CHAT_REJECTED', response.error ?? 'Pi rejected the message')
  }

  /** Best-effort PR summary for the chat system prompt; GitHub failures must not block chat. */
  private async pullRequestContext(
    repositoryRoot: string,
    pullRequestNumber: number,
    baseOid: string,
    headOid: string,
  ): Promise<string> {
    const details = await this.loadPullRequest(repositoryRoot, pullRequestNumber).catch(() => null)
    return buildPullRequestContext(pullRequestNumber, baseOid, headOid, details)
  }

  async reconcileAndCleanup(): Promise<void> {
    for (const run of this.store.listActivePiReviewRuns()) {
      if (this.rpcFor(run.sessionId)?.runId === run.id || this.activeRuns.has(run.id) || isProcessAlive(run.activePid)) {
        continue
      }
      this.store.updatePiReviewRun(run.id, {
        state: 'interrupted',
        activePid: null,
        completedAt: run.completedAt ?? new Date().toISOString(),
        error: 'The Pi process stopped before the run completed.',
        piSessionPath: findPiSessionPath(run),
      })
      this.onUpdate(run.sessionId)
    }
    for (const run of this.store.listPiReviewRunsEligibleForCleanup(new Date().toISOString())) {
      await this.cleanup(run)
    }
    this.store.deleteUnusedSessions(new Date(Date.now() - UNUSED_REVIEW_RETENTION_MS).toISOString())
  }

  private isBusy(sessionId: string): boolean {
    const chatKey = this.chatKey(sessionId)
    return this.startingChats.has(chatKey) || this.rpcs.get(chatKey)?.overlay?.working === true
  }

  private chatKey(sessionId: string): string {
    return chatModelKey(this.store.getSession(sessionId))
  }

  private rpcFor(sessionId: string): RpcHandle | null {
    return this.rpcs.get(this.chatKey(sessionId)) ?? null
  }

  private async ensureRun(
    sessionId: string,
    repositoryRoot: string,
    headOid: string,
    worktreeBusy = false,
  ): Promise<PiReviewRun> {
    const current = this.getStatus(sessionId)
    if (
      current.state !== 'idle' &&
      // A Monitor session outlives its removed worktree and continues once that is back.
      (current.monitorSessionId != null ||
        (current.state !== 'cleaned' && current.state !== 'cleaning'))
    ) {
      if (current.backend === 'monitor' && current.monitorSessionId == null && this.monitorConfig.backend === 'rpc') {
        this.store.updatePiReviewRun(current.id, { backend: 'rpc', error: null })
      }
      if (!pathExists(current.worktreePath)) {
        await mkdir(path.dirname(current.worktreePath), { recursive: true })
        await runProcess('git', ['worktree', 'add', '--detach', '--force', current.worktreePath, headOid], {
          cwd: repositoryRoot,
        })
        this.store.updatePiReviewRun(current.id, { worktreeHead: headOid })
      } else if (current.backend === 'monitor') {
        await this.moveMonitorWorktree(current, headOid, worktreeBusy)
      } else {
        const handle = this.rpcFor(sessionId)
        if (handle?.runId !== current.id || handle.overlay?.working !== true) {
          await syncWorktreeHead(current.worktreePath, headOid)
        }
      }
      return current
    }

    const piSessionId = `diff-review-${randomUUID()}`
    const worktreePath = path.join(this.store.dataDirectory, 'worktrees', piSessionId)
    const piSessionDir = path.join(this.store.dataDirectory, 'pi-sessions', piSessionId)
    const run = this.store.createPiReviewRun(
      sessionId,
      worktreePath,
      piSessionDir,
      piSessionId,
      retentionDeadline(),
      this.monitorConfig.backend,
    )
    this.activeRuns.add(run.id)
    this.onUpdate(sessionId)
    try {
      await mkdir(path.dirname(run.worktreePath), { recursive: true })
      await mkdir(run.piSessionDir, { recursive: true })
      await runProcess('git', ['worktree', 'add', '--detach', '--force', run.worktreePath, headOid], {
        cwd: repositoryRoot,
      })
      return this.store.updatePiReviewRun(run.id, { state: 'running', worktreeHead: headOid })
    } catch (error) {
      this.activeRuns.delete(run.id)
      this.store.updatePiReviewRun(run.id, {
        state: 'failed',
        error: error instanceof Error ? error.message : String(error),
        completedAt: new Date().toISOString(),
      })
      this.onUpdate(sessionId)
      throw error
    }
  }

  /** People can work in this worktree from Monitor, so unlike `syncWorktreeHead` this discards nothing. */
  private async moveMonitorWorktree(run: PiReviewRun, headOid: string, busy: boolean): Promise<void> {
    const { worktreePath } = run
    const head = await readHead(worktreePath)
    if (head !== headOid && busy) {
      throw new AppError(
        'PI_CHAT_BUSY',
        "Another Monitor session is working in this chat's worktree. Send again when it finishes.",
        409,
      )
    }
    const moved = head === headOid || (head === run.worktreeHead && (await runProcess(
      'git',
      ['checkout', '--no-overwrite-ignore', '--detach', headOid],
      { cwd: worktreePath, allowFailure: true },
    )).exitCode === 0)
    if (!moved) {
      throw new AppError(
        'PI_CHAT_WORKTREE_CHANGED',
        `The chat's worktree has its own changes, so it cannot move to the new revision. Save or discard them in ${worktreePath}, check out ${headOid.slice(0, 12)} there, then send again.`,
        409,
      )
    }
    if (run.worktreeHead !== headOid) this.store.updatePiReviewRun(run.id, { worktreeHead: headOid })
  }

  private async ensureRpc(
    run: PiReviewRun,
    sessionId: string,
    repositoryRoot: string,
    pullRequestNumber: number,
    baseOid: string,
    headOid: string,
  ): Promise<RpcHandle> {
    const sessionPath = run.piSessionPath ?? findPiSessionPath(run)
    const chatKey = this.chatKey(sessionId)
    const model = spawnPiChatModel(this.chatModelSelection(sessionId), await listPiChatModels())
    const modelKey = model.key
    const existing = this.rpcs.get(chatKey)
    if (
      existing != null
      && existing.runId === run.id
      && existing.baseOid === baseOid
      && existing.headOid === headOid
      && existing.modelKey === modelKey
      && existing.child.exitCode == null
      && !existing.closed
    ) {
      existing.sessionId = sessionId
      return existing
    }
    if (existing != null) this.stopRpc(existing)

    const args = [
      '--mode',
      'rpc',
      '--approve',
      '--tools',
      CHAT_TOOLS.join(','),
      ...model.args,
      '--append-system-prompt',
      await this.pullRequestContext(repositoryRoot, pullRequestNumber, baseOid, headOid),
    ]
    if (sessionPath != null && pathExists(sessionPath)) {
      args.push('--session', sessionPath)
    } else {
      args.push('--session-dir', run.piSessionDir, '--session-id', run.piSessionId)
    }

    const child = spawn('pi', args, {
      cwd: run.worktreePath,
      env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    if (child.pid == null) {
      throw new AppError('COMMAND_FAILED', 'Failed to start Pi')
    }

    const handle: RpcHandle = {
      chatKey,
      sessionId,
      runId: run.id,
      baseOid,
      headOid,
      modelKey,
      child,
      pending: new Map(),
      buffer: '',
      stderr: '',
      watcher: null,
      dirWatcher: null,
      watchPath: sessionPath,
      overlay: null,
      closed: false,
      idleTimer: null,
    }
    this.rpcs.set(chatKey, handle)
    this.activeRuns.add(run.id)
    this.store.updatePiReviewRun(run.id, {
      state: 'running',
      activePid: child.pid,
      error: null,
      lastUsedAt: new Date().toISOString(),
      piSessionPath: sessionPath,
    })
    this.onUpdate(run.sessionId)

    child.stdout?.on('data', (chunk: Buffer) => this.onStdout(handle, chunk))
    child.stderr?.on('data', (chunk: Buffer) => {
      if (handle.stderr.length >= 1024 * 1024) return
      handle.stderr += chunk.toString('utf8')
      process.stderr.write(chunk)
    })
    child.on('error', (error) => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        this.failRpc(handle, new AppError('COMMAND_NOT_FOUND', PI_INSTALL_HINT, 503))
        return
      }
      this.failRpc(handle, error)
    })
    child.on('close', (code) => {
      if (this.rpcs.get(handle.chatKey) !== handle) return
      const failure = code === 0 ? null : handle.stderr.trim() || `pi exited with ${code ?? 1}`
      this.settleRpc(handle, failure)
    })

    this.watchSession(handle, run)
    try {
      handle.dirWatcher = watch(run.piSessionDir, () => {
        this.watchSession(handle, this.store.getPiReviewRun(run.id))
        this.emitChat(handle.sessionId, true)
      })
      handle.dirWatcher.unref()
    } catch {
      handle.dirWatcher = null
    }
    await new Promise((resolve) => setTimeout(resolve, 150))
    if (child.exitCode != null) {
      throw new AppError(
        'COMMAND_FAILED',
        handle.stderr.trim() || 'Pi exited before it was ready',
      )
    }
    return handle
  }

  private onStdout(handle: RpcHandle, chunk: Buffer): void {
    handle.buffer += chunk.toString('utf8')
    for (;;) {
      const index = handle.buffer.indexOf('\n')
      if (index < 0) break
      let line = handle.buffer.slice(0, index)
      handle.buffer = handle.buffer.slice(index + 1)
      if (line.endsWith('\r')) line = line.slice(0, -1)
      if (!line) continue
      this.onRpcLine(handle, line)
    }
  }

  private onRpcLine(handle: RpcHandle, line: string): void {
    let parsed: unknown
    try {
      parsed = JSON.parse(line) as unknown
    } catch {
      return
    }
    if (typeof parsed !== 'object' || parsed == null) return
    const event = parsed as Record<string, unknown>
    if (event.type === 'response') {
      const id = typeof event.id === 'string' ? event.id : ''
      const pending = handle.pending.get(id)
      if (pending != null) {
        clearTimeout(pending.timer)
        handle.pending.delete(id)
        pending.resolve({
          type: 'response',
          id,
          command: typeof event.command === 'string' ? event.command : undefined,
          success: event.success === true,
          error: typeof event.error === 'string' ? event.error : undefined,
        })
      }
      return
    }
    if (event.type === 'extension_ui_request') {
      const method = event.method
      if (
        method === 'select'
        || method === 'confirm'
        || method === 'input'
        || method === 'editor'
      ) {
        handle.child.stdin?.write(`${JSON.stringify({
          type: 'extension_ui_response',
          id: event.id,
          cancelled: true,
        })}\n`)
      }
      return
    }
    if (handle.overlay == null) return
    const changed = applyPiOverlayEvent(handle.overlay, event)
    if (event.type === 'agent_settled') {
      const current = this.store.getPiReviewRun(handle.runId)
      if (current != null) {
        const piSessionPath = findPiSessionPath(current)
        this.store.updatePiReviewRun(handle.runId, {
          lastUsedAt: new Date().toISOString(),
          cleanupEligibleAt: retentionDeadline(),
          piSessionPath,
        })
        this.watchSession(handle, this.store.getPiReviewRun(handle.runId))
      }
      this.scheduleIdleStop(handle)
    }
    if (changed) this.emitChat(handle.sessionId)
  }

  private async applyChatModel(handle: RpcHandle, choice: PiChatModelChoice): Promise<void> {
    const model = await this.sendCommand(handle, {
      type: 'set_model',
      provider: choice.provider,
      modelId: choice.modelId,
    })
    if (!model.success) {
      throw new AppError('PI_CHAT_REJECTED', model.error ?? 'Pi rejected the model')
    }
    if (choice.thinkingLevel == null) return
    const thinking = await this.sendCommand(handle, {
      type: 'set_thinking_level',
      level: choice.thinkingLevel,
    })
    if (!thinking.success) {
      throw new AppError('PI_CHAT_REJECTED', thinking.error ?? 'Pi rejected the thinking level')
    }
  }

  private sendCommand(handle: RpcHandle, command: Record<string, unknown>): Promise<RpcResponse> {
    const id = typeof command.id === 'string' ? command.id : randomUUID()
    const payload = { ...command, id }
    return new Promise((resolve, reject) => {
      if (handle.child.stdin == null || handle.closed) {
        reject(new AppError('PI_CHAT_UNAVAILABLE', 'Pi is not running'))
        return
      }
      const timer = setTimeout(() => {
        handle.pending.delete(id)
        reject(new AppError('PI_CHAT_TIMEOUT', 'Timed out waiting for Pi'))
      }, RPC_COMMAND_TIMEOUT_MS)
      handle.pending.set(id, { resolve, reject, timer })
      handle.child.stdin.write(`${JSON.stringify(payload)}\n`, (error) => {
        if (error == null) return
        clearTimeout(timer)
        handle.pending.delete(id)
        reject(error)
      })
    })
  }

  private watchSession(handle: RpcHandle, run: PiReviewRun | null | undefined): void {
    const file = run == null ? null : run.piSessionPath ?? findPiSessionPath(run)
    if (file == null || file === handle.watchPath && handle.watcher != null) return
    handle.watcher?.close()
    handle.watcher = null
    handle.watchPath = file
    if (file == null || !pathExists(file)) return
    try {
      const watcher = watch(file, () => {
        if (run != null) {
          this.store.updatePiReviewRun(run.id, { piSessionPath: file })
        }
        this.emitChat(handle.sessionId, true)
      })
      watcher.unref()
      handle.watcher = watcher
    } catch {
      handle.watcher = null
    }
  }

  private emitChat(sessionId: string, immediate = false): void {
    const chatKey = this.chatKey(sessionId)
    const emit = () => {
      this.chatEmitTimers.delete(chatKey)
      const handle = this.rpcs.get(chatKey) ?? null
      const run = handle == null ? this.store.latestPiReviewRunForChat(sessionId) : this.store.getPiReviewRun(handle.runId)
      const file = handle?.watchPath
        ?? run?.piSessionPath
        ?? (run == null ? null : findPiSessionPath(run))
      const overlay = handle?.overlay == null ? null : publicPiOverlay(handle.overlay)
      const revision = transcriptRevision(file)
      for (const id of this.store.chatSessionIds(sessionId)) {
        this.onChat(id, overlay, revision)
      }
    }
    if (immediate) {
      const timer = this.chatEmitTimers.get(chatKey)
      if (timer != null) clearTimeout(timer)
      this.chatEmitTimers.delete(chatKey)
      emit()
      return
    }
    if (this.chatEmitTimers.has(chatKey)) return
    const timer = setTimeout(emit, 16)
    timer.unref()
    this.chatEmitTimers.set(chatKey, timer)
  }

  /** Stops a settled Pi process after the idle timeout so each opened PR does not keep one alive. */
  private scheduleIdleStop(handle: RpcHandle): void {
    this.clearIdleTimer(handle)
    if (handle.closed) return
    const timer = setTimeout(() => {
      handle.idleTimer = null
      if (handle.closed || this.rpcs.get(handle.chatKey) !== handle) return
      if (
        handle.overlay?.working === true
        || handle.pending.size > 0
        || this.startingChats.has(handle.chatKey)
      ) {
        this.scheduleIdleStop(handle)
        return
      }
      this.stopRpc(handle)
      this.emitChat(handle.sessionId, true)
    }, this.rpcIdleTimeoutMs)
    timer.unref()
    handle.idleTimer = timer
  }

  private clearIdleTimer(handle: RpcHandle | null | undefined): void {
    if (handle?.idleTimer == null) return
    clearTimeout(handle.idleTimer)
    handle.idleTimer = null
  }

  private failRpc(handle: RpcHandle, error: unknown): void {
    this.settleRpc(handle, error instanceof Error ? error.message : String(error))
  }

  private settleRpc(handle: RpcHandle, failure: string | null): void {
    if (handle.closed) return
    handle.closed = true
    this.clearIdleTimer(handle)
    handle.watcher?.close()
    handle.watcher = null
    handle.dirWatcher?.close()
    handle.dirWatcher = null
    for (const pending of handle.pending.values()) {
      clearTimeout(pending.timer)
      pending.reject(new AppError('PI_CHAT_UNAVAILABLE', failure ?? 'Pi exited'))
    }
    handle.pending.clear()
    const wasWorking = handle.overlay?.working === true
    if (handle.overlay != null) handle.overlay.working = false
    this.activeRuns.delete(handle.runId)
    const completedAt = new Date().toISOString()
    const run = this.store.getPiReviewRun(handle.runId)
    if (run != null) {
      this.store.updatePiReviewRun(handle.runId, {
        state: failure == null ? (wasWorking ? 'interrupted' : 'completed') : 'failed',
        activePid: null,
        piSessionPath: findPiSessionPath(run),
        error: failure,
        completedAt,
        lastUsedAt: completedAt,
        cleanupEligibleAt: retentionDeadline(),
      })
      this.onUpdate(run.sessionId)
      this.emitChat(run.sessionId, true)
    }
    if (this.rpcs.get(handle.chatKey) === handle) this.rpcs.delete(handle.chatKey)
  }

  private stopRpc(handle: RpcHandle): void {
    if (this.rpcs.get(handle.chatKey) === handle) this.rpcs.delete(handle.chatKey)
    this.clearIdleTimer(handle)
    handle.watcher?.close()
    handle.watcher = null
    handle.dirWatcher?.close()
    handle.dirWatcher = null
    handle.closed = true
    for (const pending of handle.pending.values()) {
      clearTimeout(pending.timer)
      pending.reject(new AppError('PI_CHAT_UNAVAILABLE', 'Pi was stopped'))
    }
    handle.pending.clear()
    if (handle.child.exitCode == null && handle.child.pid != null) {
      handle.child.kill('SIGTERM')
    }
    this.activeRuns.delete(handle.runId)
    const run = this.store.getPiReviewRun(handle.runId)
    if (
      run != null
      && run.state !== 'creating'
      && run.state !== 'running'
      && run.activePid != null
      && run.activePid === handle.child.pid
    ) {
      this.store.updatePiReviewRun(handle.runId, { activePid: null })
      this.onUpdate(run.sessionId)
    } else if (run != null && (run.state === 'creating' || run.state === 'running')) {
      this.store.updatePiReviewRun(handle.runId, {
        state: 'completed',
        activePid: null,
        piSessionPath: findPiSessionPath(run),
        lastUsedAt: new Date().toISOString(),
        cleanupEligibleAt: retentionDeadline(),
      })
      this.onUpdate(run.sessionId)
    }
  }

  private async cleanup(run: PiReviewRun): Promise<void> {
    if (run.backend !== 'monitor') return this.removeRun(run)
    // Keeps a message from reusing the worktree while it is removed.
    const chatKey = this.chatKey(run.sessionId)
    if (this.startingChats.has(chatKey)) return
    this.startingChats.add(chatKey)
    try {
      await this.removeRun(run)
    } finally {
      this.startingChats.delete(chatKey)
    }
  }

  private async removeRun(run: PiReviewRun): Promise<void> {
    if ([...this.rpcs.values()].some((handle) => handle.runId === run.id)) return
    let current = this.store.getPiReviewRun(run.id)
    if (current == null || current.keep) return
    if (current.activePid != null) {
      if (isProcessAlive(current.activePid)) return
      current = this.store.updatePiReviewRun(current.id, { activePid: null })
    }
    if (current.backend === 'monitor' && !await this.monitorRunExpired(current)) return
    const claimed = this.store.claimPiReviewRunForCleanup(current.id)
    if (claimed == null) return
    current = claimed
    try {
      if (pathExists(current.worktreePath)) {
        const session = this.store.getSession(current.sessionId)
        const status = await runProcess(
          'git',
          ['status', '--porcelain', '--untracked-files=all'],
          { cwd: current.worktreePath },
        )
        const ownCommits = current.backend === 'monitor' && current.worktreeHead != null
          && await readHead(current.worktreePath) !== current.worktreeHead
        if (status.stdout.trim() !== '' || ownCommits) {
          this.store.updatePiReviewRun(current.id, {
            state: 'cleanup-blocked',
            error: `Automatic cleanup is blocked because the worktree contains ${ownCommits ? 'its own commits' : 'local or untracked files'}.`,
          })
          this.onUpdate(current.sessionId)
          return
        }
        await runProcess('git', ['worktree', 'remove', current.worktreePath], {
          cwd: session.repositoryRoot,
        })
        await rm(current.worktreePath, { recursive: true, force: true })
      }
      await rm(current.piSessionDir, { recursive: true, force: true })
      this.store.updatePiReviewRun(current.id, {
        state: 'cleaned',
        activePid: null,
        piSessionPath: null,
        error: null,
        cleanedAt: new Date().toISOString(),
      })
    } catch (error) {
      this.store.updatePiReviewRun(current.id, {
        state: 'cleanup-blocked',
        error: error instanceof Error ? error.message : String(error),
      })
    }
    this.onUpdate(current.sessionId)
  }
}

function readSessionEntries(file: string | null): unknown[] {
  if (file == null || !pathExists(file)) return []
  try {
    return readFileSync(file, 'utf8')
      .split('\n')
      .flatMap((line) => {
        if (!line) return []
        try {
          return [JSON.parse(line) as unknown]
        } catch {
          return []
        }
      })
  } catch {
    return []
  }
}

function transcriptRevision(file: string | null): string {
  if (file == null || !pathExists(file)) return 'none'
  try {
    const stats = statSync(file)
    return `${stats.size}:${stats.mtimeMs}`
  } catch {
    return 'none'
  }
}

function chatModelKey(session: ReviewSession): string {
  if (session.target.kind === 'pr') return `pr:${session.repositoryRoot}:${session.target.number}`
  return `session:${session.id}`
}

function allowedChatModelSelection(selection: ChatModelSelection): ChatModelSelection {
  if (selection.status === 'set' && !isAllowedPiChatModel(selection.model))
    return { status: 'unset' }
  return selection
}

function spawnPiChatModel(
  selection: ChatModelSelection,
  models: readonly PiChatModelOption[],
): { args: string[]; key: string } {
  const stored = selection.status === 'set' && isAllowedPiChatModel(selection.model)
    ? selection.model
    : defaultPiChatModel(models)
  return { args: piChatCliArgs(stored), key: piChatModelKey(stored) }
}

export function buildPullRequestContext(
  pullRequestNumber: number,
  baseOid: string,
  headOid: string,
  details: PullRequestDetails | null,
): string {
  const lines = [
    'Diff Review context: the user is reviewing a GitHub pull request in this chat.',
    `Pull request: #${pullRequestNumber}${details == null ? '' : ` — ${details.title}`}`,
  ]
  if (details != null) {
    const state = details.isDraft && details.state === 'OPEN' ? 'OPEN (draft)' : details.state
    lines.push(
      `URL: ${details.url}`,
      `State: ${state}`,
      `Author: ${details.author.login}`,
      `Branches: ${details.headRefName} → ${details.baseRefName}`,
    )
    if (details.labels.length > 0) {
      lines.push(`Labels: ${details.labels.map((label) => label.name).join(', ')}`)
    }
  }
  lines.push(
    `Reviewed revision: git diff ${baseOid} ${headOid} -- (this worktree is checked out at ${headOid})`,
  )
  if (details != null && details.headRefOid !== headOid) {
    lines.push(`Note: the PR head on GitHub is now ${details.headRefOid}; this chat reviews the revision above.`)
  }
  const body = details?.body.trim() ?? ''
  if (body) {
    const truncated = body.length > PR_CONTEXT_BODY_LIMIT
    lines.push(
      '',
      'PR description (author-provided, may be outdated):',
      '<pr-description>',
      truncated ? `${body.slice(0, PR_CONTEXT_BODY_LIMIT)}\n…[truncated]` : body,
      '</pr-description>',
    )
  }
  return lines.join('\n')
}

function buildExplainPrompt(
  sessionId: string,
  pullRequestNumber: number,
  baseOid: string,
  headOid: string,
  additionalInstructions: string,
): string {
  const extra = additionalInstructions.trim()
  const userInstructions = extra
    ? `\n\nAdditional instructions from the user:\n${extra}`
    : ''
  return `${buildReviewPrompt(sessionId, pullRequestNumber, baseOid, headOid)}${userInstructions}`
}

function buildReviewPrompt(
  sessionId: string,
  pullRequestNumber: number,
  baseOid: string,
  headOid: string,
): string {
  return `Help someone review PR #${pullRequestNumber}. Explain the change in the context of what moved, appeared, or disappeared — purpose, behavior deltas, risks, and tests. A reviewer already has the new code; they need why this hunk is here and how it relates to the rest of the patch. Do not perform a code review or limit annotations to defects.

Explain every distinct change in the diff with inline annotations, not just the main changes or a representative selection.

Group related edits into one annotation when it fully explains all of them. A section overview does not replace inline explanations.

Skip a change only when its intent is immediately clear from the diff itself, as is often the case with documentation and tests.

Before finishing, check the entire diff for unexplained changes.

Example: retry() deleted from a.ts and added in b.ts → one note that this is a move into b.ts, and why that home makes sense.

Explain in plain human language, without jargon. Use the system's established terms for features, concepts, and states consistently; briefly explain unfamiliar terms rather than replacing them. The user has not read the code, so give enough context to understand each explanation. For each explanation, start with one short, plain-language sentence saying what changed. Leave a blank line, then add the details needed to understand why it changed, how it works, or what to watch for. In the first annotation for each function or logical block you annotate, begin the details with a brief explanation of what that function or block does overall, then explain the local change. Do not repeat this context in later annotations within the same function or block.

This detached worktree is the exact PR head ${headOid}. Explain only the immutable change shown by:
  git diff ${baseOid} ${headOid} --

Do not edit repository files, commit, push, or publish anything to GitHub. Write ordered narrative sections and concise inline annotations directly to Diff Review, using session ${sessionId}. Do not create another review session.

Create a section overview before its annotations. Choose a meaningful uppercase prefix (2–12 letters/digits, starting with a letter), such as RETRY. section set updates only supplied fields and preserves annotations and user replies. Finite numeric --order sorts ascending and supports decimals; omitted order appends new sections (max + 10, initially 10) or preserves existing order. Equal orders retain creation order.
  diff-review section list ${sessionId} --json
  diff-review section set ${sessionId} RETRY --order 10 --body "Retries move next to the request lifecycle." --json
  diff-review annotation add ${sessionId} RETRY --file <path> (--new-line <line[-end]> | --old-line <line[-end]>) --body "move(requests): Retries now live in b.ts." --json
  diff-review annotation update ${sessionId} RETRY-1 --body "Revised explanation." --json
  diff-review section set ${sessionId} RETRY --order 9.5 --json

Use --body or --body-file (- reads stdin), not both. Prefix inline note bodies with action(domain):, where action describes the edit and domain names the feature. The server assigns stable short IDs such as RETRY-1; use the returned ID to update a note in place, keeping its anchor and replies. Results also include a marker such as RETRY-1@812, which is unique across reviews. To refer to a note in chat, write its marker in brackets exactly as returned: [RETRY-1@812]. diff-review annotation show RETRY-1@812 prints a note with its code and replies. Reuse section prefixes when revising overviews. Repeating add creates another note; do not blindly retry an uncertain result. IDs are not reading order. Each file appears once under its earliest ordered referencing section; later sections link to their notes on that file. Unreferenced files remain accessible at the end. Importance is no longer accepted or used for ordering or line wash.

Use new-side line numbers for added/current code and old-side line numbers for deleted code. Keep annotations in a reviewable order.`
}

function isPiInstalled(): boolean {
  return findExecutable('pi')
}

function findExecutable(name: string): boolean {
  const suffixes = process.platform === 'win32' ? ['', '.exe', '.cmd', '.bat'] : ['']
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
    if (!dir) continue
    for (const suffix of suffixes) {
      if (pathExists(path.join(dir, `${name}${suffix}`))) return true
    }
  }
  return false
}

function retentionDeadline(from = Date.now()): string {
  return new Date(from + RETENTION_MS).toISOString()
}

function findPiSessionPath(run: Pick<PiReviewRun, 'piSessionDir' | 'piSessionId'>): string | null {
  if (!run.piSessionDir || !run.piSessionId) return null
  try {
    const suffix = `_${run.piSessionId}.jsonl`
    const file = readdirSync(run.piSessionDir).find((candidate) => candidate.endsWith(suffix))
    return file == null ? null : path.join(run.piSessionDir, file)
  } catch {
    return null
  }
}

async function readHead(worktreePath: string): Promise<string> {
  return (await runProcess('git', ['rev-parse', 'HEAD'], { cwd: worktreePath })).stdout.trim()
}

async function syncWorktreeHead(worktreePath: string, headOid: string): Promise<void> {
  const current = await runProcess('git', ['rev-parse', 'HEAD'], { cwd: worktreePath })
  if (current.stdout.trim() === headOid) return
  await runProcess('git', ['reset', '--hard', headOid], { cwd: worktreePath })
}

function pathExists(target: string): boolean {
  try {
    accessSync(target)
    return true
  } catch {
    return false
  }
}

function isProcessAlive(pid: number | null): boolean {
  if (pid == null) return false
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

async function runProcess(
  command: string,
  args: string[],
  options: { cwd: string; allowFailure?: boolean },
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  const result = await new Promise<{ exitCode: number; stdout: string; stderr: string }>((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    const stdout: Buffer[] = []
    const stderr: Buffer[] = []
    let stdoutBytes = 0
    let stderrBytes = 0
    child.stdout?.on('data', (chunk: Buffer) => {
      if (stdoutBytes >= 1024 * 1024) return
      stdoutBytes += chunk.length
      stdout.push(chunk)
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      if (stderrBytes >= 1024 * 1024) return
      stderrBytes += chunk.length
      stderr.push(chunk)
    })
    child.on('error', reject)
    child.on('close', (exitCode) => {
      resolve({
        exitCode: exitCode ?? 1,
        stdout: Buffer.concat(stdout).toString('utf8'),
        stderr: Buffer.concat(stderr).toString('utf8'),
      })
    })
  }).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new AppError('COMMAND_NOT_FOUND', `Required command not found: ${command}`)
    }
    throw error
  })
  if (!options.allowFailure && result.exitCode !== 0) {
    throw new AppError(
      'COMMAND_FAILED',
      result.stderr.trim() || `${command} exited with ${result.exitCode}`,
    )
  }
  return result
}
