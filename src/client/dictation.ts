import { transcribeRecording } from './api'

export interface VoiceState {
  phase: 'starting' | 'recording' | 'finishing' | 'failed'
  text?: string
  tentative?: string
  notice?: string | null
  error?: string | null
  canRetry?: boolean
}

export type StartDictation = (
  update: (state: VoiceState) => void,
  insert: (spoken: string) => void,
) => { close(): void; finish(): void; retry(): void }

export function microphoneAvailable() {
  return window.isSecureContext && typeof navigator.mediaDevices?.getUserMedia === 'function' && typeof MediaRecorder !== 'undefined'
}

/** The standalone page sends audio only to its own authenticated daemon. */
export const recordLocally: StartDictation = (update, insert) => {
  const controller = new AbortController()
  const { signal } = controller
  let recorder: MediaRecorder | undefined
  const chunks: Blob[] = []
  let timer: number | undefined
  let failed = false
  const release = () => {
    window.clearTimeout(timer)
    recorder?.stream.getTracks().forEach(track => track.stop())
  }
  const fail = (error: string, canRetry = false) => {
    if (signal.aborted) return
    failed = true
    release()
    update({ phase: 'failed', error, canRetry })
  }
  const transcribe = async () => {
    if (signal.aborted || !recorder) return
    update({ phase: 'finishing' })
    try {
      const recording = new Blob(chunks, { type: recorder.mimeType })
      const { text } = await transcribeRecording(recording, signal)
      if (!signal.aborted) insert(text)
    } catch (error) {
      fail(error instanceof Error ? error.message : 'Could not transcribe.', true)
    }
  }
  const finish = () => {
    if (recorder?.state !== 'recording') return
    recorder.stop()
    release()
    update({ phase: 'finishing' })
  }
  const start = async () => {
    if (!microphoneAvailable()) {
      return fail('Use HTTPS or localhost and a browser with microphone support.')
    }
    const mimeType = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus'].find(type => MediaRecorder.isTypeSupported(type))
    if (!mimeType) return fail('No supported microphone format in this browser.')
    const stream = await navigator.mediaDevices.getUserMedia({
      // Unprocessed speech. In Chrome, echo cancellation interrupts the browser's own playback at both ends of a
      // recording, and the processing can remove speech while music plays.
      audio: { channelCount: 1, echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    })
    if (signal.aborted) {
      stream.getTracks().forEach(track => track.stop())
      return
    }
    try {
      recorder = new MediaRecorder(stream, { mimeType, audioBitsPerSecond: 64_000 })
      recorder.ondataavailable = event => { if (!signal.aborted && event.data.size) chunks.push(event.data) }
      recorder.onerror = () => fail('Microphone recording failed.')
      recorder.onstop = () => {
        release()
        if (!failed) void transcribe()
      }
      recorder.start()
      timer = window.setTimeout(finish, 10 * 60_000)
      update({ phase: 'recording' })
    } catch (error) {
      stream.getTracks().forEach(track => track.stop())
      throw error
    }
  }
  void start().catch(() => fail('Could not start the microphone. Check browser permissions.'))
  return {
    close() {
      controller.abort()
      if (recorder?.state === 'recording') recorder.stop()
      release()
    },
    finish,
    retry: () => void transcribe(),
  }
}
