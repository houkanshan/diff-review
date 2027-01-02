import type { FileDiffMetadata } from '@pierre/diffs'
import { annotationPosition } from '../shared/annotationPosition'
import type { DiffSide, SessionAnnotation } from '../shared/types'

type Target = Parameters<typeof annotationPosition>[0] & { filePath: string }

/** The patch lines from the start to the end of a comment's range, as the diff shows them. Lines outside the patch are left out. */
function patchLines(file: FileDiffMetadata, { side, startLine, endSide, endLine }: Target): string {
  const ends: [DiffSide, number][] = [[side, startLine], [endSide ?? side, endLine]]
  const rows: string[] = []
  const found: number[] = []
  const add = (mark: string, text: string | undefined, oldLine: number | null, newLine: number | null) => {
    if (ends.some(([at, line]) => line === (at === 'old' ? oldLine : newLine))) found.push(rows.length)
    rows.push(mark + (text ?? '').replace(/\r?\n$/, ''))
  }
  for (const hunk of file.hunks) {
    let oldLine = hunk.deletionStart
    let newLine = hunk.additionStart
    for (const content of hunk.hunkContent) {
      if (content.type === 'context') {
        for (let index = 0; index < content.lines; index++) {
          add(' ', file.additionLines[content.additionLineIndex + index], oldLine++, newLine++)
        }
        continue
      }
      for (let index = 0; index < content.deletions; index++) {
        add('-', file.deletionLines[content.deletionLineIndex + index], oldLine++, null)
      }
      for (let index = 0; index < content.additions; index++) {
        add('+', file.additionLines[content.additionLineIndex + index], null, newLine++)
      }
    }
  }
  return found.length ? rows.slice(found[0], found.at(-1)! + 1).join('\n') : ''
}

/** What a dictated comment is about, to help recognize names in it: the file, the code, then the comments it joins. */
export function dictationQuote(files: FileDiffMetadata[], target: Target, thread: SessionAnnotation[] = []): string {
  const file = files.find(({ name, prevName }) => name === target.filePath || prevName === target.filePath)
  return [
    `${target.filePath}:${annotationPosition(target)}`,
    file ? patchLines(file, target) : '',
    ...thread.map(({ comment }) => comment?.trim() ?? ''),
  ].filter(Boolean).join('\n\n')
}
