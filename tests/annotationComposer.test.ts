import { describe, expect, test } from 'vitest'
import type { CodeViewLineSelection, FileDiffMetadata } from '@pierre/diffs'

import {
  activeAnnotationById,
  areReviewAnnotationsEqual,
  annotationCoversLine,
  annotationsAtDifftasticRow,
  annotationsForFile,
  buildCodeViewItems,
  placeDifftasticAnnotations,
} from '../src/client/annotationComposer.js'
import { fileIdForAnnotation, orderReviewFiles } from '../src/client/reviewFileGroups.js'
import type { DifftasticHunk, SessionAnnotation } from '../src/shared/types.js'

function fileDiff(name: string, prevName?: string): FileDiffMetadata {
  return {
    name,
    prevName,
    type: 'modified',
    hunks: [],
    splitLineCount: 0,
    unifiedLineCount: 0,
    isPartial: true,
    deletionLines: [],
    additionLines: [],
  } as FileDiffMetadata
}

function annotation(filePath: string, id = 'note-1'): SessionAnnotation {
  return {
    id,
    shortId: id,
    sessionId: 'session',
    filePath,
    side: 'new',
    startLine: 4,
    endSide: null,
    endLine: 4,
    comment: 'look here',
    importance: null,
    source: 'user',
    intent: 'annotation',
    replyToId: null,
    archivedAt: null,
    submittedAt: null,
    viewedAt: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  }
}

function selection(id: string, line = 8): CodeViewLineSelection {
  return {
    id,
    range: { start: line, end: line, side: 'additions' },
  }
}

describe('active annotation lookup', () => {
  test('ignores archived annotations for hover highlight', () => {
    const live = annotation('src/a.ts', 'note-1')
    const archived = {
      ...annotation('src/a.ts', 'note-2'),
      archivedAt: '2026-01-02T00:00:00.000Z',
    }

    expect(activeAnnotationById([live, archived], 'note-1')).toBe(live)
    expect(activeAnnotationById([live, archived], 'note-2')).toBeNull()
    expect(activeAnnotationById([live, archived], null)).toBeNull()
  })
})

describe('annotation composer items', () => {
  test('attaches a composer annotation only to the selected file', () => {
    const selected = fileDiff('src/a.ts')
    const other = fileDiff('src/b.ts')

    expect(annotationsForFile([], selected, selection('src/a.ts'))).toEqual([
      {
        side: 'additions',
        lineNumber: 8,
        metadata: { kind: 'composer', selection: selection('src/a.ts') },
      },
    ])
    expect(annotationsForFile([], other, selection('src/a.ts'))).toEqual([])
  })

  test('snaps a folded Pierre line onto the nearest visible hunk line', () => {
    const file = fileDiff('handlers/borrower.go')
    file.isPartial = false
    file.additionLines = Array.from({ length: 2500 }, () => 'x')
    file.deletionLines = Array.from({ length: 2500 }, () => 'x')
    file.hunks = [{
      collapsedBefore: 0,
      additionStart: 2320,
      additionCount: 9,
      additionLines: 8,
      additionLineIndex: 0,
      deletionStart: 2320,
      deletionCount: 1,
      deletionLines: 0,
      deletionLineIndex: 0,
      hunkContent: [],
      splitLineStart: 0,
      splitLineCount: 9,
      unifiedLineStart: 0,
      unifiedLineCount: 9,
    }, {
      collapsedBefore: 70,
      additionStart: 2399,
      additionCount: 4,
      additionLines: 2,
      additionLineIndex: 9,
      deletionStart: 2399,
      deletionCount: 2,
      deletionLines: 0,
      deletionLineIndex: 1,
      hunkContent: [],
      splitLineStart: 9,
      splitLineCount: 4,
      unifiedLineStart: 9,
      unifiedLineCount: 4,
    }] as FileDiffMetadata['hunks']
    const note = annotation('handlers/borrower.go')
    note.startLine = 2323
    note.endLine = 2329
    expect(annotationsForFile([note], file, null)[0]?.lineNumber).toBe(2328)
  })

  test('does not place replies as their own line annotations', () => {
    const file = fileDiff('src/a.ts')
    const parent = annotation('src/a.ts', 'agent')
    const reply = { ...annotation('src/a.ts', 'reply'), replyToId: parent.id }
    expect(annotationsForFile([parent, reply], file, null)).toEqual([
      {
        side: 'additions',
        lineNumber: 4,
        metadata: { kind: 'saved', annotation: parent },
      },
    ])
  })

  test('reuses unchanged file items and only versions the file that opened the composer', () => {
    const files = [fileDiff('src/a.ts'), fileDiff('src/b.ts')]
    const notes = [annotation('src/b.ts')]
    const initial = buildCodeViewItems(files, notes, null, new Set())
    const next = buildCodeViewItems(
      files,
      notes,
      selection('src/a.ts'),
      new Set(),
      initial,
    )

    expect(next[1]).toBe(initial[1])
    expect(next[0]).not.toBe(initial[0])
    expect(next[0]?.version).toBe((initial[0]?.version ?? 0) + 1)
    expect(next[1]?.version).toBe(initial[1]?.version)
    expect(next[0]?.annotations).toHaveLength(1)
    expect(next[0]?.annotations?.[0]?.metadata).toMatchObject({ kind: 'composer' })
  })

  test('keeps item identity when the composer draft is not part of the item payload', () => {
    const files = [fileDiff('src/a.ts')]
    const notes = [annotation('src/a.ts')]
    const selected = selection('src/a.ts')
    const first = buildCodeViewItems(files, notes, selected, new Set())
    const second = buildCodeViewItems(files, notes, selected, new Set(), first)

    expect(second[0]).toBe(first[0])
    expect(areReviewAnnotationsEqual(first[0]?.annotations, second[0]?.annotations ?? [])).toBe(true)
  })

  test('reuses file items when saved annotations are cloned but unchanged', () => {
    const files = [fileDiff('src/a.ts'), fileDiff('src/b.ts')]
    const initial = buildCodeViewItems(files, [annotation('src/b.ts')], null, new Set())
    const next = buildCodeViewItems(
      files,
      [annotation('src/b.ts')],
      null,
      new Set(),
      initial,
    )

    expect(next[0]).toBe(initial[0])
    expect(next[1]).toBe(initial[1])
  })
})

describe('difftastic annotation placement', () => {
  test('anchors to the matching visible line when it exists', () => {
    const placed = placeDifftasticAnnotations(
      [annotation('src/a.ts', 'note-1')],
      [hunk({ kind: 'insert', oldLine: null, newLine: 4 })],
    )

    expect(idsAt(placed, 0, 0, 'new')).toEqual(['note-1'])
  })

  test('falls back to the nearest same-side visible line', () => {
    const note = annotation('src/a.ts', 'near')
    note.endLine = 12
    const placed = placeDifftasticAnnotations(
      [note],
      [hunk(
        { kind: 'context', oldLine: 8, newLine: 8 },
        { kind: 'insert', oldLine: null, newLine: 10 },
        { kind: 'context', oldLine: 16, newLine: 17 },
      )],
    )

    expect(idsAt(placed, 0, 1, 'new')).toEqual(['near'])
    expect(idsAt(placed, 0, 2, 'new')).toEqual([])
  })

  test('uses the other side only when the preferred side is missing', () => {
    const note = annotation('src/a.ts', 'cross')
    note.side = 'old'
    note.endLine = 9
    const placed = placeDifftasticAnnotations(
      [note],
      [hunk({ kind: 'insert', oldLine: null, newLine: 11 })],
    )

    expect(idsAt(placed, 0, 0, 'new')).toEqual(['cross'])
  })

  test('places an overlapping line on only the first rendered row', () => {
    const note = annotation('src/a.ts', 'once')
    note.endLine = 12
    const placed = placeDifftasticAnnotations(
      [note],
      [
        hunk(
          { kind: 'insert', oldLine: null, newLine: 10 },
          { kind: 'context', oldLine: 12, newLine: 12 },
          { kind: 'context', oldLine: 13, newLine: 13 },
        ),
        hunk(
          { kind: 'context', oldLine: 11, newLine: 11 },
          { kind: 'context', oldLine: 12, newLine: 12 },
          { kind: 'insert', oldLine: null, newLine: 14 },
        ),
      ],
    )

    expect(idsAt(placed, 0, 1, 'new')).toEqual(['once'])
    expect(idsAt(placed, 1, 1, 'new')).toEqual([])
  })

  test('places replies on the same row as the parent', () => {
    const parent = annotation('src/a.ts', 'parent')
    const reply = annotation('src/a.ts', 'reply')
    reply.replyToId = parent.id
    const placed = placeDifftasticAnnotations(
      [parent, reply],
      [hunk({ kind: 'insert', oldLine: null, newLine: 4 })],
    )

    expect(idsAt(placed, 0, 0, 'new')).toEqual(['parent', 'reply'])
  })
})

describe('annotationCoversLine', () => {
  test('covers an inclusive same-side range', () => {
    const note = {
      ...annotation('src/a.ts'),
      side: 'new' as const,
      startLine: 4,
      endSide: null,
      endLine: 6,
    }
    expect(annotationCoversLine(note, 'new', 4)).toBe(true)
    expect(annotationCoversLine(note, 'new', 6)).toBe(true)
    expect(annotationCoversLine(note, 'new', 7)).toBe(false)
    expect(annotationCoversLine(note, 'old', 5)).toBe(false)
  })

  test('covers only the endpoints when the range crosses sides', () => {
    const note = {
      ...annotation('src/a.ts'),
      side: 'old' as const,
      startLine: 10,
      endSide: 'new' as const,
      endLine: 12,
    }
    expect(annotationCoversLine(note, 'old', 10)).toBe(true)
    expect(annotationCoversLine(note, 'new', 12)).toBe(true)
    expect(annotationCoversLine(note, 'old', 11)).toBe(false)
    expect(annotationCoversLine(note, 'new', 10)).toBe(false)
  })

  test('maps a rename old path to the current file id', () => {
    expect(fileIdForAnnotation(
      { filePath: 'old.ts' },
      [{ name: 'new.ts', prevName: 'old.ts' }],
    )).toBe('new.ts')
    expect(fileIdForAnnotation(
      { filePath: 'same.ts' },
      [{ name: 'new.ts', prevName: 'old.ts' }],
    )).toBe('same.ts')
  })

  test('ignores legacy importance and leaves ungrouped files in path order', () => {
    const files = [fileDiff('a.ts'), fileDiff('b.ts'), fileDiff('c.ts'), fileDiff('d.ts')]
    const notes = [
      { ...annotation('c.ts', 'agent-1'), source: 'agent' as const, importance: 0.2 },
      { ...annotation('a.ts', 'user-1'), source: 'user' as const, importance: 1 },
      { ...annotation('b.ts', 'agent-2'), source: 'agent' as const, importance: 0.9 },
      { ...annotation('c.ts', 'agent-3'), source: 'agent' as const, importance: 0.4 },
      { ...annotation('missing.ts', 'agent-4'), source: 'agent' as const, importance: 1 },
    ]
    expect(orderReviewFiles(files, notes, null).map((file) => file.name)).toEqual([
      'a.ts',
      'b.ts',
      'c.ts',
      'd.ts',
    ])
  })

  test('preserves legacy renamed notes without moving their file', () => {
    const files = [fileDiff('keep.ts'), fileDiff('new.ts', 'old.ts')]
    const notes = [{ ...annotation('old.ts', 'agent-1'), source: 'agent' as const }]
    expect(orderReviewFiles(files, notes, null).map((file) => file.name)).toEqual([
      'keep.ts',
      'new.ts',
    ])
  })

  test('keeps path order when no agent annotations match', () => {
    const files = [fileDiff('a.ts'), fileDiff('b.ts')]
    expect(orderReviewFiles(files, [annotation('a.ts')], null).map((file) => file.name)).toEqual([
      'a.ts',
      'b.ts',
    ])
  })

  test('orders ungrouped files by jev ranking regardless of legacy importance', () => {
    const files = [fileDiff('a.ts'), fileDiff('b.ts'), fileDiff('c.ts'), fileDiff('d.ts')]
    const notes = [
      { ...annotation('a.ts', 'agent-1'), source: 'agent' as const, importance: 1 },
      { ...annotation('b.ts', 'agent-2'), source: 'agent' as const, importance: null },
      { ...annotation('c.ts', 'agent-3'), source: 'agent' as const, importance: 0 },
    ]
    expect(orderReviewFiles(files, notes, ['d.ts', 'c.ts', 'b.ts', 'a.ts']).map((file) => file.name)).toEqual([
      'd.ts',
      'c.ts',
      'b.ts',
      'a.ts',
    ])
  })

  test('appends unannotated files missing from jev ranking in path order', () => {
    const files = [fileDiff('a.ts'), fileDiff('b.ts'), fileDiff('c.ts')]
    expect(orderReviewFiles(files, [], ['c.ts']).map((file) => file.name)).toEqual([
      'c.ts',
      'a.ts',
      'b.ts',
    ])
  })
})

function hunk(...lines: Array<{
  kind: 'context' | 'delete' | 'insert' | 'change'
  oldLine: number | null
  newLine: number | null
}>): DifftasticHunk {
  return {
    lines: lines.map((line) => ({
      ...line,
      oldText: line.oldLine == null ? null : 'old',
      newText: line.newLine == null ? null : 'new',
      oldSpans: [],
      newSpans: [],
    })),
  }
}

function idsAt(
  placed: Map<string, SessionAnnotation[]>,
  hunkIndex: number,
  lineIndex: number,
  side: 'old' | 'new',
): string[] {
  return annotationsAtDifftasticRow(placed, hunkIndex, lineIndex, side).map((note) => note.id)
}
