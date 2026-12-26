import { createContext, useCallback, useContext, useMemo, useRef, useState, useSyncExternalStore } from 'react'

import type { ChatMessage, ReviewSession, SessionAnnotation, SessionGlobalComment } from '../shared/types'
import { formatCommentsForAgent } from './annotationMessage'
import { getEmbedChat, subscribeEmbedChat } from './embedBridge'
import { useHostEnvironment } from './hostEnvironment'
import { showCopiedToast } from './Toasts'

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

/**
 * Sends the reader's comments to the chat beside an embedded review. The host records them as sent
 * after its chat accepts the message, since this review may be closed by then; the session update
 * event brings that back here.
 */
export function useChatSend(
  session: ReviewSession,
  files: Parameters<typeof formatCommentsForAgent>[4],
): ChatSend | null {
  const host = useHostEnvironment()
  const embedChat = useSyncExternalStore(subscribeEmbedChat, getEmbedChat)
  const deliver: ((message: ChatMessage) => Promise<void>) | null = host.embedded ? host.onSendToChat ?? null : embedChat
  const busy = useRef(false)
  const [sending, setSending] = useState(false)
  const latest = useRef({ session, files })
  latest.current = { session, files }

  const send = useCallback<ChatSend['send']>(async (annotations, globalComments = []) => {
    if (deliver == null || busy.current || annotations.length + globalComments.length === 0) return
    busy.current = true
    setSending(true)
    try {
      const { session, files } = latest.current
      await deliver({
        message: await formatCommentsForAgent(
          session.id,
          globalComments.map((comment) => comment.comment),
          annotations,
          session.annotations,
          files,
        ),
        reviewSessionId: session.id,
        sent: {
          annotations: annotations.map(({ id, comment }) => ({ id, comment: comment! })),
          globalComments: globalComments.map(({ id, comment }) => ({ id, comment })),
        },
      })
      const count = annotations.length + globalComments.length
      showCopiedToast(`Sent ${count} annotation${count === 1 ? '' : 's'} to chat`)
    } catch (error) {
      showCopiedToast(error instanceof Error ? error.message : String(error), 6000)
    } finally {
      busy.current = false
      setSending(false)
    }
  }, [deliver])

  return useMemo(() => deliver == null ? null : { sending, send }, [deliver, send, sending])
}
