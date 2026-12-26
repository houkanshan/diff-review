import { createContext, useCallback, useContext, useMemo, useRef, useState, useSyncExternalStore } from 'react'

import type { ReviewSession, SessionAnnotation, SessionGlobalComment } from '../shared/types'
import { formatCommentsForAgent } from './annotationMessage'
import { markSentToChat } from './api'
import { getEmbedChat, subscribeEmbedChat } from './embedBridge'
import { useHostEnvironment } from './hostEnvironment'
import { showCopiedToast } from './Toasts'

/** Delivers a message to the chat beside an embedded review; null when there is no chat. */
export type ChatSender = (message: string) => Promise<void>

export interface ChatSend {
  /** True while a message is being delivered; one at a time. */
  sending: boolean
  send(annotations: SessionAnnotation[], globalComments?: SessionGlobalComment[]): Promise<void>
}

/** Null outside a host with a chat, so send controls are not offered there. */
export const ChatSendContext = createContext<ChatSend | null>(null)

export function useChatSendContext(): ChatSend | null {
  return useContext(ChatSendContext)
}

export function useChatSend(
  session: ReviewSession,
  files: Parameters<typeof formatCommentsForAgent>[4],
  onSent: (session: ReviewSession) => void,
): ChatSend | null {
  const host = useHostEnvironment()
  const embedChat = useSyncExternalStore(subscribeEmbedChat, getEmbedChat)
  const sender = host.embedded ? host.onSendToChat ?? null : embedChat
  const busy = useRef(false)
  const [sending, setSending] = useState(false)
  const latest = useRef({ session, files, onSent })
  latest.current = { session, files, onSent }

  const send = useCallback<ChatSend['send']>(async (annotations, globalComments = []) => {
    if (sender == null || busy.current || annotations.length + globalComments.length === 0) return
    busy.current = true
    setSending(true)
    try {
      const { session, files, onSent } = latest.current
      await sender(await formatCommentsForAgent(
        session.id,
        globalComments.map((comment) => comment.comment),
        annotations,
        session.annotations,
        files,
      ))
      const count = annotations.length + globalComments.length
      showCopiedToast(`Sent ${count} annotation${count === 1 ? '' : 's'} to chat`)
      try {
        onSent(await markSentToChat(session.id, {
          annotations: annotations.map(({ id, comment }) => ({ id, comment: comment! })),
          globalComments: globalComments.map(({ id, comment }) => ({ id, comment })),
        }))
      } catch {
        showCopiedToast('Sent to chat, but could not mark as sent', 6000)
      }
    } catch (error) {
      showCopiedToast(`Not sent: ${error instanceof Error ? error.message : String(error)}`, 6000)
    } finally {
      busy.current = false
      setSending(false)
    }
  }, [sender])

  return useMemo(() => sender == null ? null : { sending, send }, [send, sender, sending])
}
