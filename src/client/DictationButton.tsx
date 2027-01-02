import { Popover } from '@base-ui/react/popover'
import { useQuery } from '@tanstack/react-query'
import { ArrowUp, Check, Mic, MicOff, RotateCcw, X } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import type { DictationStatus } from '../shared/dictation'
import { getDictationStatus } from './api'
import { isClientInUse, nextUse, registerDictationTarget } from './dictationShortcut'
import { insertDictation } from './insertDictation'
import { HostPortal } from './HostPortal'
import { useHostEnvironment } from './hostEnvironment'
import { microphoneAvailable, recordLocally, type StartDictation, type VoiceState } from './dictation'

function setupHelp(info?: DictationStatus) {
  const host = info?.host
  switch (info?.status) {
    case 'unsupported': return 'Monitor dictation requires Hex on a Mac.'
    case 'not-installed':
    case 'outdated':
      return <>{info.status === 'outdated' ? 'Update' : 'Install'} <a href="https://anoma.ly/hex" target="_blank" rel="noreferrer">Hex</a> on {host}, then open it and download a voice model.</>
    case 'no-model': return <>Download a voice model in Hex settings on {host}, or run <code>hex model install</code> there.</>
    case 'preparing': return <>Hex on {host} is preparing its voice model. Dictation will turn on when it is ready.</>
    case 'not-running': return <>Open Hex on {host}, then try again.</>
    case 'microphone': return 'Use HTTPS or localhost and a browser with microphone support.'
    default: return 'Could not check dictation. Check that the server is up to date and try again.'
  }
}

/** Focusing a text field on these devices opens the on-screen keyboard, and only during a tap. */
const touchKeyboard = () => window.matchMedia('(pointer: coarse)').matches

/** The last few seconds of loudness, newest on the right. */
function DictationLevels({ levels }: { levels: number[] }) {
  const track = useRef<HTMLDivElement>(null)
  // Slide each new bar in, so the wave flows instead of jumping ten times a second.
  useLayoutEffect(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    track.current?.animate([{ transform: 'translateX(5px)' }, { transform: 'none' }], 100)
  }, [levels])
  return (
    <div className="review-voice-levels" aria-hidden="true">
      <div ref={track}>
        {levels.map((level, index) => <i key={index} style={{ height: `${Math.max(10, level ** 1.6 * 100)}%` }} />)}
      </div>
    </div>
  )
}

export function DictationButton({ input, onChange, onSend, disabled, standing = false, quote }: {
  input: RefObject<HTMLTextAreaElement | null>
  onChange(value: string): void
  onSend?(value: string): void
  disabled: boolean
  /** The field is always on the page, so ⌘D finds it only after the reader has focused it. */
  standing?: boolean
  /** What the field comments on. */
  quote?(): string
}) {
  const { embedded, dictation, hotkeyTarget } = useHostEnvironment()
  // Never check or record against a remote review daemon in embedded mode.
  const start = embedded ? dictation?.start : recordLocally
  const availability = useQuery({
    queryKey: ['dictation', embedded],
    queryFn: embedded ? dictation?.status : getDictationStatus,
    enabled: !!start,
    staleTime: 30_000,
    retry: false,
    refetchOnWindowFocus: true,
    refetchInterval: query => query.state.data?.status === 'preparing' ? 5000 : false,
  })
  const session = useRef<ReturnType<StartDictation> | null>(null)
  const [state, setState] = useState<VoiceState | null>(null)
  const actions = useRef({ onChange, onSend, quote })
  const panel = useRef<HTMLDivElement>(null)
  const phase = useRef<VoiceState['phase']>('starting')
  const held = useRef<AbortController | null>(null)
  const sendFrom = useRef<string | undefined>(undefined)
  const resume = useRef<{ value: string; caret: number } | true | undefined>(undefined)
  useLayoutEffect(() => {
    actions.current = { onChange, onSend, quote }
    // Typing continues in the field once the text is committed; a frame callback can run before that.
    const next = resume.current
    resume.current = undefined
    const field = input.current
    if (!next || !field || (next !== true && field.value !== next.value)) return
    const active = (field.getRootNode() as Document | ShadowRoot).activeElement
    if (active !== field && (touchKeyboard() || active?.matches('input, textarea, select, [contenteditable]'))) return
    field.focus({ preventScroll: true })
    if (next !== true) field.setSelectionRange(next.caret, next.caret)
  })
  useEffect(() => () => {
    held.current?.abort()
    session.current?.close()
  }, [])

  const status = availability.isError ? undefined : availability.data
  const info = !embedded && status?.status === 'ready' && !microphoneAvailable()
    ? { ...status, status: 'microphone' as const } : status
  const active = state != null
  // Mounting counts as use: the reader opened this field, unless it is always on the page.
  const usedAt = useRef(0)
  useEffect(() => {
    if (!standing) usedAt.current = nextUse()
    const field = input.current
    const focused = () => { usedAt.current = nextUse() }
    field?.addEventListener('focus', focused)
    return () => field?.removeEventListener('focus', focused)
  }, [input, standing])
  // A temporarily disabled field keeps the shortcut, so speech never lands in another one.
  const available = info?.status === 'ready' && !!start
  const ready = available && !disabled
  useEffect(() => {
    if (!available && !active) return
    return registerDictationTarget({
      recording: active,
      usedAt: () => usedAt.current,
      reachable: () => input.current != null && !input.current.closest('[inert], [aria-hidden="true"]')
        && input.current.checkVisibility({ visibilityProperty: true }),
      contains: path => [input.current, panel.current].some(node => node != null && path.includes(node)),
      inUse: path => isClientInUse(hotkeyTarget, path),
      trigger(event) {
        if (active) return finish(true)
        if (!ready) return
        input.current?.scrollIntoView({ block: 'nearest' })
        press(event.timeStamp)
      },
      discard: () => discard(),
    })
  }, [available, ready, active, input, start, hotkeyTarget])
  if (!start) return null
  if (!state && info?.status !== 'ready') {
    const checking = availability.isPending
    return (
      <Popover.Root key="setup" onOpenChange={open => { if (open) void availability.refetch() }}>
        <Popover.Trigger type="button" className="review-dictate" disabled={checking}
          aria-label={checking ? 'Checking dictation' : 'Dictation unavailable'} title="Set up dictation">
          <MicOff size={15} />
        </Popover.Trigger>
        <HostPortal portal={Popover.Portal}>
          <Popover.Positioner side="top" align="end" sideOffset={6} className="review-voice-positioner">
            <Popover.Popup className="review-voice" aria-label="Set up dictation">
              <span>{setupHelp(info)}</span>
            </Popover.Popup>
          </Popover.Positioner>
        </HostPortal>
      </Popover.Root>
    )
  }

  const discard = () => {
    if (phase.current === 'failed') void availability.refetch()
    held.current?.abort()
    held.current = null
    sendFrom.current = undefined
    session.current?.close()
    session.current = null
    resume.current = true
    setState(null)
  }
  const finish = (send: boolean) => {
    if (phase.current !== 'recording') return
    sendFrom.current = send && actions.current.onSend ? input.current?.value : undefined
    session.current?.finish()
  }
  const press = (started: number, pointer?: number) => {
    if (!ready || held.current || session.current) return
    const controller = new AbortController()
    held.current = controller
    const options = { signal: controller.signal, capture: true }
    const release = (event: Event) => {
      controller.abort()
      held.current = null
      if (event.timeStamp - started < 350) return
      if (phase.current === 'starting') discard()
      else finish(true)
    }
    if (pointer == null) {
      window.addEventListener('keyup', e => {
        if (e.key === 'Meta' || e.key.toLowerCase() === 'd' || e.code === 'KeyD') release(e)
      }, options)
    } else {
      window.addEventListener('pointerup', e => { if (e.pointerId === pointer) release(e) }, options)
      window.addEventListener('pointercancel', e => { if (e.pointerId === pointer) discard() }, options)
    }
    window.addEventListener('blur', discard, { signal: controller.signal })
    begin()
  }
  const begin = () => {
    if (!ready || session.current) return
    phase.current = 'starting'
    setState({ phase: 'starting' })
    const insert = (spoken: string) => {
      const field = input.current
      const send = sendFrom.current !== undefined && sendFrom.current === field?.value
      discard()
      if (!field || field.disabled || field.readOnly || !spoken.trim()) return
      const { text: value, caret } = insertDictation(field.value, field.selectionStart, spoken)
      if (send && actions.current.onSend) {
        resume.current = undefined
        actions.current.onSend(value)
        return
      }
      resume.current = { value, caret }
      actions.current.onChange(value)
    }
    try {
      session.current = start(next => {
        phase.current = next.phase
        setState(previous =>
          previous?.phase === next.phase && previous.levels === next.levels && previous.text === next.text && previous.tentative === next.tentative &&
            previous.notice === next.notice && previous.error === next.error && previous.canRetry === next.canRetry
            ? previous : next
        )
      }, insert, () => ({ quote: actions.current.quote?.(), draft: input.current?.value }))
    } catch (error) {
      phase.current = 'failed'
      setState({ phase: 'failed', error: error instanceof Error ? error.message : 'Microphone unavailable.' })
    }
  }
  const recording = state?.phase === 'recording'
  const levels = recording && state.levels?.length ? state.levels : null
  const spoken = state && (state.text || state.tentative) ? [state.text, state.tentative].join(' ') : ''
  return (
    <Popover.Root open={state != null}>
      <Popover.Trigger type="button" className="review-dictate" aria-label="Dictate"
        title={`${embedded ? 'Dictate with Monitor' : 'Dictate with Hex on the Diff Review host'} (⌘D) · Hold to ${onSend ? 'send' : 'insert'}`}
        aria-keyshortcuts="Meta+D" style={{ touchAction: 'none', WebkitTouchCallout: 'none' }}
        onContextMenu={event => event.preventDefault()}
        onPointerDown={event => {
          if (event.button !== 0 || !event.isPrimary || state) return
          event.preventDefault()
          event.currentTarget.setPointerCapture(event.pointerId)
          press(event.timeStamp, event.pointerId)
        }}
        disabled={disabled || !!state} onClick={event => { event.preventBaseUIHandler(); begin() }}>
        <Mic size={15} />
      </Popover.Trigger>
      <HostPortal portal={Popover.Portal}>
        <Popover.Positioner side="top" align="end" sideOffset={6} className="review-voice-positioner">
          <Popover.Popup ref={panel} className="review-voice" aria-label="Dictation" finalFocus={false} initialFocus={panel}
            onKeyDown={event => {
              if (event.key === 'Enter' && event.target === event.currentTarget) {
                event.preventDefault()
                event.stopPropagation()
                finish(true)
              }
            }}>
            {state && <>
              <button type="button" aria-label="Discard dictation" onClick={discard}><X size={15} /></button>
              <span role={state.error ? 'alert' : 'status'}
                className={!levels ? undefined : state.notice || spoken ? 'review-voice-text' : 'sr-only'}>
                {state.error || state.notice || (state.phase === 'finishing' ? 'Transcribing…' :
                  spoken || (recording ? 'Listening…' : 'Opening microphone…'))}
              </span>
              {levels && <DictationLevels levels={levels} />}
              {state.canRetry ? (
                <button type="button" aria-label="Transcribe again" onClick={() => { sendFrom.current = undefined; session.current?.retry() }}><RotateCcw size={15} /></button>
              ) : state.phase !== 'failed' && (
                <>
                  <button type="button" aria-label="Insert dictation" title="Insert without sending" disabled={!recording} onClick={() => {
                    // The transcript arrives after the tap, too late to open the keyboard.
                    if (touchKeyboard()) input.current?.focus({ preventScroll: true })
                    finish(false)
                  }}><Check size={15} /></button>
                  {onSend && <button type="button" aria-label="Send dictation" title="Send" disabled={!recording || disabled} onClick={() => finish(true)}><ArrowUp size={15} /></button>}
                </>
              )}
            </>}
          </Popover.Popup>
        </Popover.Positioner>
      </HostPortal>
    </Popover.Root>
  )
}
