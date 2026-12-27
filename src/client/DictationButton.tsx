import { Popover } from '@base-ui/react/popover'
import { Check, Mic, RotateCcw, X } from 'lucide-react'
import { useEffect, useRef, useState, type RefObject } from 'react'
import { HostPortal } from './HostPortal'
import { useHostEnvironment } from './hostEnvironment'
import { recordLocally, type StartDictation, type VoiceState } from './dictation'

function space(left: string, right: string) {
  return /[\p{Script=Latin}\p{N}.,!?)]$/u.test(left) && /^[\p{Script=Latin}\p{N}]/u.test(right) ? ' ' : ''
}

export function DictationButton({ input, onChange, disabled }: {
  input: RefObject<HTMLTextAreaElement | null>
  onChange(value: string): void
  disabled: boolean
}) {
  const { embedded, startDictation } = useHostEnvironment()
  // An embedded review never uploads the user's audio to a remote review daemon.
  const start = embedded ? startDictation : recordLocally
  const session = useRef<ReturnType<StartDictation> | null>(null)
  const [state, setState] = useState<VoiceState | null>(null)
  const change = useRef(onChange)
  useEffect(() => { change.current = onChange }, [onChange])
  useEffect(() => () => session.current?.close(), [])
  if (!start) return null

  const discard = () => {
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
      const before = field.value.slice(0, field.selectionStart)
      const after = field.value.slice(field.selectionStart)
      const prefix = before + space(before, spoken) + spoken + space(spoken, after)
      const value = prefix + after
      change.current(value)
      requestAnimationFrame(() => {
        if (input.current !== field || field.value !== value) return
        if (!window.matchMedia('(max-width: 767px)').matches) field.focus({ preventScroll: true })
        field.setSelectionRange(prefix.length, prefix.length)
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
