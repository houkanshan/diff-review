// Scripts written without spaces between words, and their punctuation.
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\u3000-\u303f\uff00-\uffef]/u

function needsSpace(before: string, after: string) {
  if (!before || !after || /\s/.test(before) || /\s/.test(after)) return false
  if (/[([{"'`/@#-]/.test(before) || /[)\]},.;:!?"'`]/.test(after)) return false
  return !UNSPACED.test(before) && !UNSPACED.test(after)
}

/** Inserts spoken text at the caret, spaced from the words around it. */
export function insertDictation(draft: string, caret: number, spoken: string) {
  const at = Math.max(0, Math.min(caret, draft.length))
  const before = draft.slice(0, at)
  const after = draft.slice(at)
  const text = `${needsSpace(before.slice(-1), spoken.charAt(0)) ? ' ' : ''}${spoken}${needsSpace(spoken.slice(-1), after.charAt(0)) ? ' ' : ''}`
  return { text: before + text + after, caret: at + text.length }
}
