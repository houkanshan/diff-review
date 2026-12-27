import { expect, it } from 'vitest'
import { isLineInHunks, lineTargetInFile } from '../src/client/diffLineTarget'
import { parseReviewPatch } from '../src/client/parseReviewPatch'

const patch = `diff --git a/a.ts b/a.ts
index 1111111..2222222 100644
--- a/a.ts
+++ b/a.ts
@@ -10,3 +10,4 @@
 ten
+eleven
 twelve
 thirteen
diff --git a/gone.ts b/gone.ts
deleted file mode 100644
index 1111111..0000000
--- a/gone.ts
+++ /dev/null
@@ -1,2 +0,0 @@
-one
-two
`

it('targets new-side lines, and the old side only for a deleted file', () => {
  const files = parseReviewPatch(patch, 'test')
  const changed = files.find((file) => file.name === 'a.ts')!
  const deleted = files.find((file) => file.name === 'gone.ts')!
  expect(isLineInHunks(changed, 13, 'additions')).toBe(true)
  expect(isLineInHunks(changed, 13, 'deletions')).toBe(false)
  expect(isLineInHunks(changed, 9, 'additions')).toBe(false)
  expect(lineTargetInFile(changed, { start: 11, end: 12 })).toEqual({ side: 'new', start: 11, end: 12 })
  expect(lineTargetInFile(changed, null)).toEqual({ side: 'new', start: 10, end: 10 })
  expect(lineTargetInFile(deleted, { start: 5, end: 9 })).toEqual({ side: 'old', start: 1, end: 1 })
})
