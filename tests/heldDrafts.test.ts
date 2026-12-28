import { expect, it } from 'vitest'
import { EMPTY_COMPOSER_DRAFT } from '../src/client/annotationComposer'
import { holdDraft, settleHeldDraft, takeHeldDraft } from '../src/client/heldDrafts'

const selection = () => ({ id: 'a.ts', range: { start: 1, end: 1 } })
const draft = (comment: string, busy = false) => ({ ...EMPTY_COMPOSER_DRAFT, comment, busy })

it('keeps a comment while the same review shows another patch', () => {
  holdDraft('review', 'patch A', selection(), draft('About A'))
  expect(takeHeldDraft('review', 'patch B')).toBeNull()
  holdDraft('review', 'patch B', selection(), draft('About B'))
  expect(takeHeldDraft('other', 'patch A')).toBeNull()
  expect(takeHeldDraft('review', 'patch A')?.draft.comment).toBe('About A')
  expect(takeHeldDraft('review', 'patch A')).toBeNull()
  expect(takeHeldDraft('review', 'patch B')?.draft.comment).toBe('About B')
})

it('ignores an empty or closed composer', () => {
  holdDraft('empty', 'patch', selection(), draft('  '))
  holdDraft('empty', 'patch', null, draft('text'))
  expect(takeHeldDraft('empty', 'patch')).toBeNull()
})

it('lets a running submission decide, without touching a newer comment', () => {
  const submitted = selection()
  holdDraft('submit', 'patch', submitted, draft('Sent', true))
  expect(takeHeldDraft('submit', 'patch')).toBeNull()
  holdDraft('submit', 'patch', selection(), draft('Newer'))
  settleHeldDraft('submit', submitted, null)
  expect(takeHeldDraft('submit', 'patch')?.draft.comment).toBe('Newer')
  expect(takeHeldDraft('submit', 'patch')).toBeNull()

  holdDraft('submit', 'patch', submitted, draft('Refused', true))
  settleHeldDraft('submit', submitted, 'Offline')
  expect(takeHeldDraft('submit', 'patch')?.draft).toMatchObject({ comment: 'Refused', busy: false, error: 'Offline' })
})
