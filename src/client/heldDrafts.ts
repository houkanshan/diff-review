import type { CodeViewLineSelection } from '@pierre/diffs'
import type { ComposerDraft } from './annotationComposer'

interface HeldDraft { patch: string; selection: CodeViewLineSelection; draft: ComposerDraft }

// Kept for the page's lifetime: a host unmounts a review when the reader opens another tab.
const held = new Map<string, HeldDraft>()

/** Keeps an unsaved comment for the next time the same review shows the same patch. */
export function holdDraft(sessionId: string, patch: string, selection: CodeViewLineSelection | null, draft: ComposerDraft): void {
  if (selection == null || draft.comment.trim() === '') return
  held.set(sessionId, { patch, selection, draft: { ...draft, busy: false } })
}

export function takeHeldDraft(sessionId: string, patch: string): Omit<HeldDraft, 'patch'> | null {
  const found = held.get(sessionId)
  held.delete(sessionId)
  return found?.patch === patch ? found : null
}
