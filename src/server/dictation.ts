import { execFile } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import type { IncomingMessage } from 'node:http'
import { hostname, tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import type { DictationStatus } from '../shared/dictation.js'
import { AppError } from './errors.js'

const MAX_BYTES = 16 * 1024 * 1024
let transcribing = false

/** Probe the same executable and selected model that handle the recording. */
export async function dictationStatus(): Promise<DictationStatus> {
  const host = hostname()
  try {
    const { stdout } = await promisify(execFile)('hex', ['status', '--json'], { timeout: 5000 })
    const { model } = JSON.parse(stdout)
    if (typeof model?.installed !== 'boolean') return { host, status: 'outdated' }
    const status = model.installed ? 'ready' : model.preparing ? 'preparing' : 'no-model'
    return { host, status }
  } catch (error) {
    const code = (error as { code?: string | number }).code
    if (code === 'ENOENT') return { host, status: 'not-installed' }
    if (code === 3) return { host, status: 'not-running' }
    return { host, status: 'unavailable' }
  }
}

/** Standalone reviews have no Monitor connection. Keep one bounded upload in a
 * private directory and let the local Hex CLI use its selected offline model. */
export async function transcribe(request: IncomingMessage): Promise<{ text: string }> {
  const type = request.headers['content-type']?.split(';')[0]?.toLowerCase()
  const extension = type === 'audio/mp4' ? 'm4a' : type === 'audio/ogg' ? 'ogg' : type === 'audio/webm' ? 'webm' : null
  if (!extension) throw new AppError('INVALID_AUDIO', 'Unsupported recording format.', 415)
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request) {
    size += chunk.length
    if (size > MAX_BYTES) throw new AppError('AUDIO_TOO_LARGE', 'Recording exceeds 16 MiB.', 413)
    chunks.push(chunk)
  }
  if (!size) throw new AppError('INVALID_AUDIO', 'Nothing was recorded.')
  if (transcribing) throw new AppError('DICTATION_BUSY', 'Another transcription is running. Retry shortly.', 429)

  transcribing = true
  try {
    const dir = await mkdtemp(path.join(tmpdir(), 'diff-review-voice-'))
    try {
      const file = path.join(dir, 'audio.' + extension)
      await writeFile(file, Buffer.concat(chunks), { mode: 0o600 })
      const { stdout } = await promisify(execFile)('hex', ['transcribe', '--json', file], {
        timeout: 180_000, maxBuffer: 1024 * 1024,
      })
      const result = JSON.parse(stdout)
      if (typeof result.text !== 'string' || !result.text.trim()) {
        throw new AppError('NO_SPEECH', 'No speech was heard.')
      }
      return { text: result.text.trim() }
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  } catch (error) {
    if (error instanceof AppError) throw error
    throw new AppError('DICTATION_FAILED', 'Could not transcribe. Check that Hex and a voice model are installed on the Diff Review host.', 503)
  } finally {
    transcribing = false
  }
}
