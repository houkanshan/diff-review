import { transcribeRecording } from './api'

export interface VoiceState {
  phase: 'starting' | 'recording' | 'finishing' | 'failed'
  /** Loudness from 0 to 1, oldest first, about ten a second. Absent when the host does not measure it. */
  levels?: number[]
  text?: string
  tentative?: string
  notice?: string | null
  error?: string | null
  canRetry?: boolean
}

/** Helps a host that tidies the text recognize names. */
export interface DictationContext {
  /** What is being commented on. */
  quote?: string
  /** The field's current text. */
  draft?: string
}

export type StartDictation = (
  update: (state: VoiceState) => void,
  insert: (spoken: string) => void,
  /** Read when the recording ends. */
  context: () => DictationContext,
) => { close(): void; finish(): void; retry(): void }

export function microphoneAvailable() {
  return window.isSecureContext && typeof navigator.mediaDevices?.getUserMedia === 'function' && typeof MediaRecorder !== 'undefined'
}

const LEVELS = 48

/** Reports how loud the microphone is until stopped. Recording never depends on it. */
function measureLevels(stream: MediaStream, onLevels: (levels: number[]) => void) {
  let context: AudioContext
  let analyser: AnalyserNode
  try {
    // Without an output device where supported (Chrome): opening the speakers can interrupt playback.
    context = new AudioContext({ sinkId: { type: 'none' } } as AudioContextOptions)
    analyser = context.createAnalyser()
    analyser.fftSize = 4096 // About 90 ms.
    context.createMediaStreamSource(stream).connect(analyser)
  } catch {
    return () => {}
  }
  void context.resume().catch(() => {})
  const samples = new Float32Array(analyser.fftSize)
  let levels: number[] = []
  const timer = window.setInterval(() => {
    if (context.state !== 'running') return
    analyser.getFloatTimeDomainData(samples)
    let energy = 0
    for (const sample of samples) energy += sample * sample
    // The same scale as Monitor: -60 dBFS to -10 dBFS covers quiet to loud speech.
    const decibels = 10 * Math.log10(energy / samples.length + 1e-10)
    levels = [...levels, Math.max(0, Math.min(1, (decibels + 60) / 50))].slice(-LEVELS)
    onLevels(levels)
  }, 100)
  return () => {
    window.clearInterval(timer)
    if (context.state !== 'closed') void context.close().catch(() => {})
  }
}

/** The standalone page sends audio only to its own authenticated daemon. */
export const recordLocally: StartDictation = (update, insert) => {
  const controller = new AbortController()
  const { signal } = controller
  let recorder: MediaRecorder | undefined
  const chunks: Blob[] = []
  let timer: number | undefined
  let failed = false
  let stopLevels = () => {}
  const release = () => {
    window.clearTimeout(timer)
    stopLevels()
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
      stopLevels = measureLevels(stream, levels => update({ phase: 'recording', levels }))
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
