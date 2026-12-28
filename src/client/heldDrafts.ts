import type { CodeViewLineSelection } from '@pierre/diffs'
import type { ComposerDraft } from './annotationComposer'

interface HeldDraft {
  contentKey: string
  selection: CodeViewLineSelection
  /** While `busy`, its submission is running and decides whether the text is still unsaved. */
  draft: ComposerDraft
}

// Kept for the page's lifetime: a host unmounts a review when the reader opens another tab.
const held = new Map<string, HeldDraft[]>()

function remove(sessionId: string, entry: HeldDraft): void {
  held.set(sessionId, (held.get(sessionId) ?? []).filter((item) => item !== entry))
}

/** Keeps an unsaved comment for the next time the same review shows the same patch. */
export function holdDraft(sessionId: string, contentKey: string, selection: CodeViewLineSelection | null, draft: ComposerDraft): void {
  if (selection == null || draft.comment.trim() === '') return
  held.set(sessionId, [...(held.get(sessionId) ?? []), { contentKey, selection, draft }])
}

/** Returns the newest comment held for this patch; ones for other patches stay held. */
export function takeHeldDraft(sessionId: string, contentKey: string): Pick<HeldDraft, 'selection' | 'draft'> | null {
  const found = held.get(sessionId)?.filter((item) => item.contentKey === contentKey && !item.draft.busy).at(-1)
  if (found == null) return null
  remove(sessionId, found)
  return found
}

/** Ends the submission of a comment that may have been held meanwhile: saved, or unsaved with an error. */
export function settleHeldDraft(sessionId: string, selection: CodeViewLineSelection, error: string | null): void {
  // The selection object identifies one opening of the composer.
  const found = held.get(sessionId)?.find((item) => item.selection === selection && item.draft.busy)
  if (found == null) return
  if (error == null) remove(sessionId, found)
  else found.draft = { ...found.draft, busy: false, error }
}
