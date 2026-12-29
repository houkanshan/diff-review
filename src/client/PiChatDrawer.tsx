import { HostPortal } from './HostPortal'
import { DictationButton } from './DictationButton'
import { Drawer } from '@base-ui/react/drawer'
import { Menu } from '@base-ui/react/menu'
import { useVirtualizer } from '@tanstack/react-virtual'
import {
  ArrowDown,
  Check as CheckIcon,
  ChevronDown as ChevronIcon,
  ChevronRight,
  Copy as CopyIcon,
  X as CloseIcon,
} from 'lucide-react'
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react'
import { Streamdown } from 'streamdown'

import { formatWorkDuration, PI_CHAT_PAGE_SIZE } from '../shared/piChat'
import {
  defaultPiChatModel,
  findPiChatModel,
  normalizePiChatModelChoice,
  PI_CHAT_THINKING_LEVELS,
  piChatModelLabel,
} from '../shared/piChatModel'
import { reconcilePiOverlay } from '../shared/piOverlay'
import type {
  PiChatModelChoice,
  PiChatModelOption,
  PiChatOverlay,
  PiChatThinkingLevel,
  PiChatTurn,
  PiReviewRun,
  PiReviewStatus,
} from '../shared/types'
import { ClientError, getPiChat, sendPiChat, setPiChatModel } from './api'
import { chatRows, type LiveTurn } from './piChatRows'
import { PanelResizeHandle, storePanelWidth, storedPanelWidth } from './PanelResizeHandle'
import { subscribeServerEvents } from './sessionEvents'
import { writeClipboardText } from './clipboard'
import { formatTimestamp } from './time'

export function PiChatControl({
  sessionId,
  status,
  onOpen,
}: {
  sessionId: string
  status: PiReviewStatus
  onOpen?(): void
}) {
  const [open, setOpen] = useState(false)
  const running =
    status.state === 'creating' ||
    status.state === 'running' ||
    (status.state !== 'idle' && status.activePid != null)

  return (
    <>
      <button
        type="button"
        className="agent-button"
        onClick={() => {
          onOpen?.()
          setOpen(true)
        }}
      >
        <span className={running ? 'pi-pulse' : ''}>π</span>
        Chat
      </button>
      <PiChatDrawer open={open} onOpenChange={setOpen} sessionId={sessionId} status={status} />
    </>
  )
}

const CHAT_WIDTH_MIN = 320
const CHAT_WIDTH_FALLBACK = 420

function chatWidthMax(): number {
  return Math.max(CHAT_WIDTH_MIN, window.innerWidth - 36)
}

function PiChatDrawer({
  open,
  onOpenChange,
  sessionId,
  status,
}: {
  open: boolean
  onOpenChange(open: boolean): void
  sessionId: string
  status: PiReviewStatus
}) {
  const [width, setWidth] = useState(() =>
    storedPanelWidth('chat', CHAT_WIDTH_FALLBACK, CHAT_WIDTH_MIN, chatWidthMax()),
  )

  useEffect(() => {
    const clamp = () => {
      setWidth((current) => {
        const next = Math.min(chatWidthMax(), Math.max(CHAT_WIDTH_MIN, current))
        if (next !== current) storePanelWidth('chat', next)
        return next
      })
    }
    window.addEventListener('resize', clamp)
    return () => window.removeEventListener('resize', clamp)
  }, [])

  return (
    <Drawer.Root
      open={open}
      onOpenChange={onOpenChange}
      swipeDirection="right"
      modal={false}
      disablePointerDismissal
    >
      <HostPortal portal={Drawer.Portal}>
        <Drawer.Viewport className="workspace-drawer-viewport pi-chat-drawer-viewport">
          <Drawer.Popup
            className="workspace-drawer-popup pi-chat-drawer-popup"
            style={{ width }}
          >
            <PanelResizeHandle
              className="panel-resizer pi-chat-resizer"
              label="Resize chat"
              side="right"
              size={width}
              min={CHAT_WIDTH_MIN}
              max={chatWidthMax()}
              onChange={(next) => {
                setWidth(next)
                storePanelWidth('chat', next)
              }}
            />
            <div className="workspace-drawer-header">
              <Drawer.Title className="pi-chat-title">Chat</Drawer.Title>
              <Drawer.Close className="icon-button" aria-label="Close chat">
                <CloseIcon />
              </Drawer.Close>
            </div>
            {status.state !== 'idle' ? <PiChatRunInfo run={status} /> : null}
            {open ? <PiChatConversation key={sessionId} sessionId={sessionId} /> : null}
          </Drawer.Popup>
        </Drawer.Viewport>
      </HostPortal>
    </Drawer.Root>
  )
}

function PiChatConversation({ sessionId }: { sessionId: string }) {
  const [turns, setTurns] = useState<PiChatTurn[]>([])
  const [nextBefore, setNextBefore] = useState<string | null>(null)
  const [overlay, setOverlay] = useState<PiChatOverlay | null>(null)
  const [sending, setSending] = useState(false)
  const [piInstalled, setPiInstalled] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const [model, setModel] = useState<PiChatModelChoice | null>(null)
  const [models, setModels] = useState<PiChatModelOption[]>([])
  const [modelSaving, setModelSaving] = useState(false)
  const [explain, setExplain] = useState(false)
  const [pinned, setPinned] = useState(true)
  const [now, setNow] = useState(() => Date.now())
  const revisionRef = useRef('none')
  const scrollerRef = useRef<HTMLDivElement>(null)
  const prependHeightRef = useRef<number | null>(null)
  const loadingOlderRef = useRef(false)
  const modelEpochRef = useRef(0)

  const loadTail = useCallback(async () => {
    const epoch = modelEpochRef.current
    const page = await getPiChat(sessionId, { limit: PI_CHAT_PAGE_SIZE })
    revisionRef.current = page.transcriptRevision
    setTurns(page.turns)
    setNextBefore(page.nextBefore)
    setOverlay((current) => reconcilePiOverlay(current, page.overlay))
    setPiInstalled(page.piInstalled)
    setError(page.piInstalled ? page.error : null)
    setModels(page.models)
    if (modelEpochRef.current === epoch) setModel(page.model)
  }, [sessionId])

  useEffect(() => {
    void loadTail().catch((caught: unknown) => {
      setError(caught instanceof Error ? caught.message : String(caught))
    })
    return subscribeServerEvents(sessionId, (event) => {
      if (event.type === 'session-updated') {
        if (event.sessionId === '*') void loadTail().catch(() => undefined)
        return
      }
      setOverlay((current) => reconcilePiOverlay(current, event.overlay))
      if (event.overlay?.working) return
      if (event.transcriptRevision !== revisionRef.current) {
        void loadTail().catch(() => undefined)
      }
    })
  }, [loadTail, sessionId])

  useEffect(() => {
    if (!sending && overlay?.working !== true) return
    const poll = window.setInterval(() => {
      void loadTail().catch(() => undefined)
    }, 400)
    const clock = window.setInterval(() => setNow(Date.now()), 1000)
    return () => {
      window.clearInterval(poll)
      window.clearInterval(clock)
    }
  }, [loadTail, overlay?.working, sending])

  const items = useMemo(() => chatRows(turns, overlay), [overlay, turns])

  const virtualizer = useVirtualizer({
    count: items.length,
    getScrollElement: () => scrollerRef.current,
    estimateSize: () => 88,
    overscan: 8,
    getItemKey: (index) => items[index]?.key ?? index,
  })

  useLayoutEffect(() => {
    const scroller = scrollerRef.current
    if (scroller == null || prependHeightRef.current == null) return
    scroller.scrollTop += scroller.scrollHeight - prependHeightRef.current
    prependHeightRef.current = null
  }, [turns])

  useLayoutEffect(() => {
    if (!pinned) return
    virtualizer.scrollToOffset(virtualizer.getTotalSize(), { align: 'end' })
  }, [items, pinned, virtualizer, overlay?.assistantText])

  const loadOlder = async () => {
    if (nextBefore == null || loadingOlderRef.current) return
    loadingOlderRef.current = true
    const scroller = scrollerRef.current
    if (scroller != null) prependHeightRef.current = scroller.scrollHeight
    try {
      const page = await getPiChat(sessionId, { before: nextBefore, limit: PI_CHAT_PAGE_SIZE })
      setTurns((current) => mergeTurns(page.turns, current))
      setNextBefore(page.nextBefore)
    } finally {
      loadingOlderRef.current = false
    }
  }

  const send = async (message = draft) => {
    const draftText = message.trim()
    if (steering ? !draftText : !draftText && !explain) return
    if (sending || modelSaving) return
    setDraft('')
    setError(null)
    setPinned(true)
    setSending(true)
    try {
      const page = steering
        ? await sendPiChat(sessionId, draftText)
        : await sendPiChat(sessionId, draftText, explain, model)
      revisionRef.current = page.transcriptRevision
      setTurns((current) => mergeTurns(current, page.turns))
      setOverlay((current) => reconcilePiOverlay(current, page.overlay))
      setPiInstalled(page.piInstalled)
      setError(page.piInstalled ? page.error : null)
    } catch (caught) {
      setDraft(draftText)
      if (caught instanceof ClientError && caught.code === 'COMMAND_NOT_FOUND') {
        setPiInstalled(false)
        setError(null)
      } else {
        setError(caught instanceof Error ? caught.message : String(caught))
      }
    } finally {
      setSending(false)
    }
  }

  // While Pi works, Send steers the run: the message is delivered after the current tool calls.
  const steering = overlay?.working === true
  const working = sending || modelSaving || steering

  return (
    <>
      <Drawer.Content className="workspace-drawer-body pi-chat-body">
        <div
          ref={scrollerRef}
          className="pi-chat-scroller"
          onScroll={(event) => {
            const scroller = event.currentTarget
            const distance = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight
            setPinned(distance < 32)
            if (scroller.scrollTop < 160) void loadOlder()
          }}
        >
          {!piInstalled && items.length === 0 ? (
            <InstallPiHelp />
          ) : items.length === 0 ? (
            <p className="pi-chat-empty">Ask about this pull request.</p>
          ) : (
            <div
              className="pi-chat-virtual"
              style={{ height: virtualizer.getTotalSize() }}
            >
              {virtualizer.getVirtualItems().map((virtualItem) => {
                const item = items[virtualItem.index]
                if (item == null) return null
                return (
                  <div
                    key={virtualItem.key}
                    data-index={virtualItem.index}
                    ref={virtualizer.measureElement}
                    className="pi-chat-virtual-item"
                    style={{ transform: `translateY(${virtualItem.start}px)` }}
                  >
                    {item.kind === 'turn' ? (
                      <TurnView turn={item.turn} />
                    ) : item.kind === 'live' ? (
                      <LiveTurnView live={item.live} now={now} />
                    ) : (
                      <QueuedTurnView text={item.text} />
                    )}
                  </div>
                )
              })}
            </div>
          )}
        </div>
        {!pinned && items.length > 0 && (
          <button
            type="button"
            className="pi-chat-jump"
            onClick={() => {
              setPinned(true)
              virtualizer.scrollToOffset(virtualizer.getTotalSize(), { align: 'end' })
            }}
          >
            <ArrowDown size={14} />
            Jump to latest
          </button>
        )}
      </Drawer.Content>
      <form
        className="pi-chat-composer"
        onSubmit={(event) => {
          event.preventDefault()
          void send()
        }}
      >
        {error != null && <div className="menu-error">{error}</div>}
        <textarea
          ref={inputRef}
          value={draft}
          disabled={sending || modelSaving || !piInstalled}
          placeholder={
            !piInstalled
              ? 'Install Pi to chat'
              : steering
                ? 'Steer Pi while it works'
                : explain
                  ? 'Additional instructions (optional)'
                  : 'Message Pi'
          }
          rows={3}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (!isSubmitEnter(event)) return
            event.preventDefault()
            event.currentTarget.form?.requestSubmit()
          }}
        />
        <div className="pi-chat-composer-actions">
          <PiChatModelControls
            model={model}
            models={models}
            disabled={working || !piInstalled}
            onChange={async (next) => {
              const previous = model
              modelEpochRef.current += 1
              setModel(next)
              setModelSaving(true)
              try {
                const saved = await setPiChatModel(sessionId, next)
                setModel(saved.model)
              } catch (caught) {
                setModel(previous)
                setError(caught instanceof Error ? caught.message : String(caught))
              } finally {
                setModelSaving(false)
              }
            }}
          />
          <div className="pi-chat-composer-actions-end">
            <DictationButton input={inputRef} disabled={sending || modelSaving || !piInstalled} onChange={setDraft} onSend={send} />
            <button
              type="button"
              className="pi-chat-explain-toggle"
              aria-pressed={explain}
              disabled={working || !piInstalled}
              onClick={() => setExplain((current) => !current)}
            >
              <span className="pi-chat-explain-checkbox" aria-hidden="true">
                {explain ? <CheckIcon /> : null}
              </span>
              Explain
            </button>
            <button
              type="submit"
              disabled={
                sending || modelSaving || !piInstalled
                || ((steering || !explain) && draft.trim() === '')
              }
              title={steering ? 'Delivered after Pi finishes its current tool calls' : undefined}
            >
              {steering ? 'Steer' : 'Send'}
            </button>
          </div>
        </div>
      </form>
    </>
  )
}

function PiChatModelControls({
  model,
  models,
  disabled,
  onChange,
}: {
  model: PiChatModelChoice | null
  models: PiChatModelOption[]
  disabled: boolean
  onChange(model: PiChatModelChoice | null): void | Promise<void>
}) {
  const resolved = model ?? defaultPiChatModel(models)
  const option = findPiChatModel(models, resolved.provider, resolved.modelId)
  return (
    <div className="pi-chat-model-controls">
      <PiChatChoiceMenu
        label="Model"
        value={piChatModelLabel(resolved, models)}
        disabled={disabled || models.length === 0}
      >
        <Menu.RadioGroup
          value={`${resolved.provider}/${resolved.modelId}`}
          onValueChange={(value) => {
            if (value == null) return
            const selected = models.find(
              (candidate) => `${candidate.provider}/${candidate.id}` === value,
            )
            if (selected == null) return
            void onChange(normalizePiChatModelChoice(selected, resolved.thinkingLevel))
          }}
        >
          {models.map((candidate) => (
            <Menu.RadioItem
              key={`${candidate.provider}/${candidate.id}`}
              value={`${candidate.provider}/${candidate.id}`}
              closeOnClick
              className="diff-option"
            >
              <Menu.RadioItemIndicator keepMounted className="diff-option-check">
                <CheckIcon />
              </Menu.RadioItemIndicator>
              {candidate.name}
            </Menu.RadioItem>
          ))}
        </Menu.RadioGroup>
      </PiChatChoiceMenu>
      {option?.thinking ? (
        <PiChatChoiceMenu
          label="Thinking"
          value={resolved.thinkingLevel ?? 'medium'}
          disabled={disabled}
        >
          <Menu.RadioGroup
            value={resolved.thinkingLevel ?? 'medium'}
            onValueChange={(value) => {
              if (value == null) return
              void onChange({
                ...resolved,
                thinkingLevel: value as PiChatThinkingLevel,
              })
            }}
          >
            {PI_CHAT_THINKING_LEVELS.map((level) => (
              <Menu.RadioItem key={level} value={level} closeOnClick className="diff-option">
                <Menu.RadioItemIndicator keepMounted className="diff-option-check">
                  <CheckIcon />
                </Menu.RadioItemIndicator>
                {level}
              </Menu.RadioItem>
            ))}
          </Menu.RadioGroup>
        </PiChatChoiceMenu>
      ) : null}
    </div>
  )
}

function PiChatChoiceMenu({
  label,
  value,
  disabled,
  children,
}: {
  label: string
  value: string
  disabled: boolean
  children: ReactNode
}) {
  return (
    <Menu.Root>
      <Menu.Trigger
        type="button"
        className="pi-chat-model-trigger"
        disabled={disabled}
        aria-label={label}
      >
        <span>{value}</span>
        <ChevronIcon />
      </Menu.Trigger>
      <HostPortal portal={Menu.Portal}>
        <Menu.Positioner className="popup-positioner" sideOffset={6} align="start">
          <Menu.Popup className="diff-options-menu pi-chat-model-menu">
            <Menu.Group>
              <Menu.GroupLabel className="menu-kicker">{label}</Menu.GroupLabel>
              {children}
            </Menu.Group>
          </Menu.Popup>
        </Menu.Positioner>
      </HostPortal>
    </Menu.Root>
  )
}

function PiChatRunInfo({ run }: { run: PiReviewRun }) {
  const cleaned = run.state === 'cleaned' || run.state === 'cleaning'
  const resume = tuiResumeCommand(run)
  return (
    <div className="pi-chat-run">
      <p className="pi-chat-run-started">
        Started{' '}
        <time dateTime={run.startedAt} title={formatTimestamp(run.startedAt)}>
          {formatTimestamp(run.startedAt)}
        </time>
      </p>
      <dl>
        <div>
          <dt>Directory</dt>
          <dd>
            {cleaned ? (
              'Removed'
            ) : (
              <CopyableValue value={run.worktreePath} label="Copy directory" />
            )}
          </dd>
        </div>
        {run.monitorUrl != null ? (
          <div>
            <dt>Session</dt>
            <dd>
              <a href={run.monitorUrl} target="_blank" rel="noreferrer">Open in Pi Session Monitor</a>
            </dd>
          </div>
        ) : run.backend === 'rpc' && (
          <div>
            <dt>Resume</dt>
            <dd>
              {resume == null ? (
                cleaned ? 'Removed' : 'Saving…'
              ) : (
                <CopyableValue value={resume} label="Copy resume command" />
              )}
            </dd>
          </div>
        )}
      </dl>
    </div>
  )
}

function tuiResumeCommand(run: PiReviewRun): string | null {
  if (run.state === 'cleaned' || run.state === 'cleaning') return null
  if (run.piSessionPath != null) return `pi --session ${run.piSessionPath}`
  if (run.state === 'creating' || run.state === 'running') return null
  return `pi --session-dir ${run.piSessionDir} --session-id ${run.piSessionId}`
}

function CopyableValue({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <span className="pi-chat-run-copy">
      <code title={value}>{value}</code>
      <button
        type="button"
        className="icon-button"
        aria-label={copied ? 'Copied' : label}
        title={copied ? 'Copied' : label}
        onClick={async () => {
          await writeClipboardText(value)
          setCopied(true)
          window.setTimeout(() => setCopied(false), 1600)
        }}
      >
        {copied ? <CheckIcon /> : <CopyIcon />}
      </button>
    </span>
  )
}

function InstallPiHelp() {
  return (
    <div className="pi-chat-install">
      <p>Pi is not installed.</p>
      <p>Install it, then make sure <code>pi</code> is on PATH.</p>
      <pre>npm install -g --ignore-scripts @earendil-works/pi-coding-agent</pre>
      <p>or</p>
      <pre>curl -fsSL https://pi.dev/install.sh | sh</pre>
      <p>
        <a href="https://pi.dev" target="_blank" rel="noreferrer">pi.dev</a>
      </p>
    </div>
  )
}

function TurnView({ turn }: { turn: PiChatTurn }) {
  return (
    <article className="pi-chat-turn">
      <p className="pi-chat-user">{turn.userText}</p>
      {turn.work != null && (
        <WorkFold
          label={workLabel(false, turn.work.durationMs, turn.work.durationMs)}
          detail={turn.work.detail}
        />
      )}
      {turn.assistantText ? <AssistantMarkdown text={turn.assistantText} /> : null}
    </article>
  )
}

function LiveTurnView({ live, now }: { live: LiveTurn; now: number }) {
  const { overlay } = live
  const durationMs = Math.max(0, now - Date.parse(overlay.startedAt))
  return (
    <article className="pi-chat-turn">
      <p className="pi-chat-user">{live.userText}</p>
      {live.showWork && (overlay.working || overlay.hasWork) && (
        <WorkFold
          label={workLabel(overlay.working, overlay.hasWork ? durationMs : null, durationMs)}
          detail={overlay.workDetail}
        />
      )}
      {live.assistantText ? (
        <AssistantMarkdown text={live.assistantText} streaming={live.streaming} />
      ) : null}
    </article>
  )
}

function QueuedTurnView({ text }: { text: string }) {
  return (
    <article className="pi-chat-turn">
      <p className="pi-chat-user pi-chat-user-queued">{text}</p>
      <p className="pi-chat-queued-label">Queued, sent after the current tool calls</p>
    </article>
  )
}

function AssistantMarkdown({ text, streaming = false }: { text: string; streaming?: boolean }) {
  return (
    <div className="pi-chat-assistant markdown-body">
      <Streamdown
        mode={streaming ? 'streaming' : 'static'}
        isAnimating={streaming}
        controls={{ table: false }}
      >
        {text}
      </Streamdown>
    </div>
  )
}

function WorkFold({ label, detail }: { label: string; detail: string }) {
  return (
    <details className="pi-chat-work">
      <summary>
        <span className="pi-chat-work-line" />
        <span>{label}</span>
        <ChevronRight aria-hidden="true" />
        <span className="pi-chat-work-line" />
      </summary>
      {detail ? <pre className="pi-chat-work-detail">{detail}</pre> : null}
    </details>
  )
}

function workLabel(working: boolean, durationMs: number | null, fallbackMs?: number | null): string {
  if (working) return 'Working…'
  const formatted = formatWorkDuration(durationMs ?? fallbackMs ?? null)
  return formatted ? `Worked for ${formatted}` : 'Worked'
}

function mergeTurns(left: PiChatTurn[], right: PiChatTurn[]): PiChatTurn[] {
  const seen = new Set<string>()
  const merged: PiChatTurn[] = []
  for (const turn of [...left, ...right]) {
    if (seen.has(turn.id)) continue
    seen.add(turn.id)
    merged.push(turn)
  }
  return merged
}

function isSubmitEnter(event: KeyboardEvent<HTMLTextAreaElement>): boolean {
  return event.key === 'Enter' &&
    !event.shiftKey &&
    !event.nativeEvent.isComposing &&
    event.keyCode !== 229
}
