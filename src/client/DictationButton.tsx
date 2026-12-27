import { Popover } from '@base-ui/react/popover'
import { useQuery } from '@tanstack/react-query'
import { Check, Mic, MicOff, RotateCcw, X } from 'lucide-react'
import { useEffect, useRef, useState, type RefObject } from 'react'
import type { DictationStatus } from '../shared/dictation'
import { getDictationStatus } from './api'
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

export function DictationButton({ input, onChange, disabled }: {
  input: RefObject<HTMLTextAreaElement | null>
  onChange(value: string): void
  disabled: boolean
}) {
  const { embedded, dictation } = useHostEnvironment()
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
  const change = useRef(onChange)
  useEffect(() => { change.current = onChange }, [onChange])
  useEffect(() => () => session.current?.close(), [])
  if (!start) return null

  const status = availability.isError ? undefined : availability.data
  const info = !embedded && status?.status === 'ready' && !microphoneAvailable()
    ? { ...status, status: 'microphone' as const } : status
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
    if (state?.phase === 'failed') void availability.refetch()
    session.current?.close()
    session.current = null
    setState(null)
  }
  const begin = () => {
    if (session.current) return
    setState({ phase: 'starting' })
    const insert = (spoken: string) => {
      discard()
      const field = input.current
      if (!field || field.disabled || field.readOnly || !spoken) return
      const { text: value, caret } = insertDictation(field.value, field.selectionStart, spoken)
      change.current(value)
      requestAnimationFrame(() => {
        if (input.current !== field || field.value !== value) return
        if (!window.matchMedia('(max-width: 767px)').matches) field.focus({ preventScroll: true })
        field.setSelectionRange(caret, caret)
      })
    }
    try {
      session.current = start(next => setState(previous =>
        previous?.phase === next.phase && previous.text === next.text && previous.tentative === next.tentative &&
          previous.notice === next.notice && previous.error === next.error && previous.canRetry === next.canRetry
          ? previous : next
      ), insert)
    } catch (error) {
      setState({ phase: 'failed', error: error instanceof Error ? error.message : 'Microphone unavailable.' })
    }
  }
  const recording = state?.phase === 'recording'
  return (
    <Popover.Root open={state != null}>
      <Popover.Trigger type="button" className="review-dictate" aria-label="Dictate"
        title={embedded ? 'Dictate with Monitor' : 'Dictate with Hex on the Diff Review host'}
        disabled={disabled || !!state} onClick={event => { event.preventBaseUIHandler(); begin() }}>
        <Mic size={15} />
      </Popover.Trigger>
      <HostPortal portal={Popover.Portal}>
        <Popover.Positioner side="top" align="end" sideOffset={6} className="review-voice-positioner">
          <Popover.Popup className="review-voice" aria-label="Dictation" finalFocus={false}
            onKeyDown={event => {
              if (event.key === 'Escape') {
                event.preventDefault()
                event.stopPropagation()
                discard()
              }
            }}>
            {state && <>
              <button type="button" aria-label="Discard dictation" onClick={discard}><X size={15} /></button>
              <span role={state.error ? 'alert' : 'status'}>
                {state.error || state.notice || (state.phase === 'finishing' ? 'Transcribing…' :
                  (state.text || state.tentative) ? [state.text, state.tentative].join(' ') :
                    recording ? 'Listening…' : 'Opening microphone…')}
              </span>
              {state.canRetry ? (
                <button type="button" aria-label="Transcribe again" onClick={() => session.current?.retry()}><RotateCcw size={15} /></button>
              ) : state.phase !== 'failed' && (
                <button type="button" aria-label="Insert dictation" disabled={!recording} onClick={() => session.current?.finish()}><Check size={15} /></button>
              )}
            </>}
          </Popover.Popup>
        </Popover.Positioner>
      </HostPortal>
    </Popover.Root>
  )
}
