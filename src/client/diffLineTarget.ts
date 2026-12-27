import type { FileDiffMetadata, SelectionSide } from '@pierre/diffs'

/** A line to scroll to in the diff; with an annotation, structural diffs scroll to its card. */
export interface DiffLineTarget {
  fileId: string
  side: 'old' | 'new'
  line: number
  annotationId?: string
}

type Hunks = Pick<FileDiffMetadata, 'hunks'>

/** Whether the patch shows `line`, rather than folding it into the context between hunks. */
export function isLineInHunks(file: Hunks, line: number, side: SelectionSide): boolean {
  return file.hunks.some((hunk) => {
    const start = side === 'deletions' ? hunk.deletionStart : hunk.additionStart
    const count = side === 'deletions' ? hunk.deletionCount : hunk.additionCount
    return line >= start && line < start + count
  })
}

/** Requested lines name the new version; a deleted file, or a request without lines, starts at its first hunk. */
export function lineTargetInFile(
  file: Hunks & Pick<FileDiffMetadata, 'type'>,
  lines: { start: number; end: number } | null,
): { side: 'old' | 'new'; start: number; end: number } {
  const first = file.hunks[0]
  if (file.type === 'deleted') {
    const line = Math.max(1, first?.deletionStart ?? 1)
    return { side: 'old', start: line, end: line }
  }
  if (lines != null) return { side: 'new', ...lines }
  const line = Math.max(1, first?.additionStart ?? 1)
  return { side: 'new', start: line, end: line }
}
