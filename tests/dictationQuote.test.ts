import { expect, it } from 'vitest'
import { dictationQuote } from '../src/client/dictationQuote'
import { parseReviewPatch } from '../src/shared/parseReviewPatch'
import type { SessionAnnotation } from '../src/shared/types'

const files = parseReviewPatch(`diff --git a/a.ts b/a.ts
index 1111111..2222222 100644
--- a/a.ts
+++ b/a.ts
@@ -1,2 +1,2 @@
-const first = oldFirst()
+const first = newFirst()
 const second = 2
@@ -10,4 +10,5 @@ function later() {
 before()
-removed()
+addedOne()
+addedTwo()
 after()
 last()
`, 'test')
const at = (side: 'old' | 'new', startLine: number, endLine: number, endSide?: 'old' | 'new') => ({ filePath: 'a.ts', side, startLine, endLine, endSide })

it('quotes the selected lines of either side, in any hunk', () => {
  expect(dictationQuote(files, at('new', 1, 1))).toBe('a.ts:new:1\n\n+const first = newFirst()')
  expect(dictationQuote(files, at('new', 12, 13))).toBe('a.ts:new:12-13\n\n+addedTwo()\n after()')
  expect(dictationQuote(files, at('old', 11, 11))).toBe('a.ts:old:11\n\n-removed()')
  expect(dictationQuote(files, at('old', 11, 12, 'new'))).toBe('a.ts:old:11->new:12\n\n-removed()\n+addedOne()\n+addedTwo()')
  // Selected upwards across sides.
  expect(dictationQuote(files, at('new', 12, 11, 'old'))).toBe('a.ts:new:12->old:11\n\n-removed()\n+addedOne()\n+addedTwo()')
})

it('keeps the location and the thread when the patch does not have the lines', () => {
  const thread = [{ comment: 'Why two?' }, { comment: null }, { comment: ' Because. ' }] as SessionAnnotation[]
  expect(dictationQuote(files, at('new', 500, 500), thread)).toBe('a.ts:new:500\n\nWhy two?\n\nBecause.')
  expect(dictationQuote([], at('new', 1, 1))).toBe('a.ts:new:1')
})
