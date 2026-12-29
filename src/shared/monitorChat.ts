import type { PiChatTurn } from './types.js'

/** The parts of Monitor's transcript messages this chat shows. IDs are increasing integers in string form. */
export interface MonitorMessage {
  id: string
  role: string
  text: string
  timestamp: string | null
  customType?: string
  toolName?: string
  blocks?: Array<{ type: string; text?: string; name?: string }>
  /** Set on a user message Monitor answered while the run kept working. */
  quickReply?: { text: string }
}

export interface MonitorTurn extends PiChatTurn {
  startedAt: string | null
  /** An exchange beside the run, which continues the turn before it. */
  aside: boolean
}

/** Groups Monitor messages into chat turns, oldest first. */
export function projectMonitorTurns(messages: readonly MonitorMessage[]): MonitorTurn[] {
  const turns: MonitorTurn[] = []
  let current: MonitorTurn | null = null
  for (const message of messages) {
    if (message.quickReply != null) {
      turns.push({ ...newTurn(message), assistantText: message.quickReply.text, aside: true })
      continue
    }
    if (message.role === 'user' || message.customType === 'agent-message') {
      current = newTurn(message)
      turns.push(current)
      continue
    }
    if (current == null || (message.role !== 'assistant' && message.role !== 'toolResult')) continue
    if (message.role === 'assistant') {
      current.assistantText = joinLines(current.assistantText, assistantText(message))
    }
    const detail = workDetail(message)
    if (detail) {
      current.work = {
        durationMs: null,
        detail: joinLines(current.work?.detail ?? '', detail),
      }
    }
    if (current.work != null) {
      current.work.durationMs = elapsedMs(current.startedAt, message.timestamp) ?? current.work.durationMs
    }
  }
  return turns
}

/** Adds a refreshed tail to what is loaded; a tail that does not reach it replaces it. */
export function mergeMonitorMessages(
  loaded: { messages: MonitorMessage[]; nextBefore: string | null },
  tail: { messages: MonitorMessage[]; nextBefore: string | null },
): { messages: MonitorMessage[]; nextBefore: string | null } {
  const first = Number(tail.messages[0]?.id)
  const newest = Number(loaded.messages.at(-1)?.id)
  if (tail.nextBefore == null || !(first <= newest)) return tail
  const older = loaded.messages.filter((message) => Number(message.id) < first)
  // The loaded part started later than this tail does.
  if (older.length === 0) return tail
  return { messages: [...older, ...tail.messages], nextBefore: loaded.nextBefore }
}

export function joinLines(left: string, right: string): string {
  return left && right ? `${left}\n${right}` : left || right
}

function newTurn(message: MonitorMessage): MonitorTurn {
  return {
    id: message.id,
    userText: message.text,
    assistantText: '',
    work: null,
    startedAt: message.timestamp,
    aside: false,
  }
}

function assistantText(message: MonitorMessage): string {
  if (message.blocks == null) return message.text
  return message.blocks
    .flatMap((block) => (block.type === 'text' && block.text ? [block.text] : []))
    .join('\n')
}

function workDetail(message: MonitorMessage): string {
  if (message.role === 'toolResult') return `tool ${message.toolName ?? 'result'}`
  return (message.blocks ?? [])
    .flatMap((block) => {
      if (block.type === 'thinking' && block.text?.trim()) return [block.text.trim()]
      if (block.type === 'toolCall') return [`tool ${block.name ?? 'tool'}`]
      return []
    })
    .join('\n')
}

function elapsedMs(start: string | null, end: string | null): number | null {
  const from = Date.parse(start ?? '')
  const to = Date.parse(end ?? '')
  return Number.isFinite(from) && Number.isFinite(to) && to >= from ? to - from : null
}
