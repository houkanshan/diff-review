import { atom } from 'jotai'
import { atomFamily } from 'jotai/utils'
import type { CodeViewItem } from '@pierre/diffs/react'
import type {
  CodeViewLineSelection,
  DiffLineAnnotation,
  FileDiffMetadata,
} from '@pierre/diffs'

import { annotationThreads, isAnnotationThreadRoot } from '../shared/annotationThreads'
import type { AnnotationIntent, DifftasticHunk, SessionAnnotation, SessionSection } from '../shared/types'
import { nearestVisibleLine, snapPierreLineNumber } from './annotationPlacement'

export type ReviewLineAnnotation =
  | { kind: 'saved'; annotation: SessionAnnotation }
  | { kind: 'composer'; selection: CodeViewLineSelection }

export interface ComposerDraft {
  comment: string
  intent: AnnotationIntent
  error: string | null
  busy: boolean
}

export const EMPTY_COMPOSER_DRAFT: ComposerDraft = {
  comment: '',
  intent: 'annotation',
  error: null,
  busy: false,
}

export const composerSelectionAtom = atom<CodeViewLineSelection | null>(null)
export const composerDraftAtom = atom<ComposerDraft>(EMPTY_COMPOSER_DRAFT)
export const fileCollapsedAtom = atomFamily((filePath: string) => atom(false))
export const fileViewedAtom = atomFamily((filePath: string) => atom(false))
export const composerSessionIdAtom = atom<string | null>(null)
export const reviewCommentAvailableAtom = atom(false)
export const activeFilePathAtom = atom<string | null>(null)

export type InlineAnnotationUi = {
  editingId: string | null
  busyId: string | null
  draft: string
  draftIntent: AnnotationIntent
}

export const EMPTY_INLINE_ANNOTATION_UI: InlineAnnotationUi = {
  editingId: null,
  busyId: null,
  draft: '',
  draftIntent: 'annotation',
}

export const inlineAnnotationUiAtom = atomFamily((annotationId: string) =>
  atom<InlineAnnotationUi>(EMPTY_INLINE_ANNOTATION_UI),
)

export const stickyOverlayIdsAtom = atom<ReadonlySet<string>>(new Set<string>())

export function visibleAnnotationsForFile(
  annotations: SessionAnnotation[],
  filePath: string,
  prevName?: string | null,
): SessionAnnotation[] {
  return annotations.filter(
    (annotation) =>
      annotation.comment != null &&
      annotation.archivedAt == null &&
      (annotation.filePath === filePath || annotation.filePath === prevName),
  )
}

export function activeAnnotationById(
  annotations: readonly SessionAnnotation[],
  id: string | null,
): SessionAnnotation | null {
  if (id == null) return null
  return annotations.find((annotation) =>
    annotation.id === id && annotation.archivedAt == null,
  ) ?? null
}

export function fileIdForAnnotation(
  annotation: { filePath: string },
  files: readonly { name: string; prevName?: string | null }[],
): string {
  const renamed = files.find((file) => file.prevName === annotation.filePath)
  return renamed?.name ?? annotation.filePath
}

export function isTestFilePath(filePath: string): boolean {
  const path = filePath.replaceAll('\\', '/')
  return /(?:^|\/)(?:tests?|__tests__|e2e|\.e2e-pilot)\//i.test(path) ||
    /(?:^|\/)test_[^/]+\.py$/i.test(path) ||
    /(?:[._]test|\.spec)\.[^/]+$/i.test(path)
}

export interface NarrativeGroup<T> {
  key: string
  label: string
  section: SessionSection | null
  files: T[]
  references: SessionAnnotation[]
}

/** Section order owns files; later references link to the already-rendered note. */
export function groupReviewFiles<T extends { name: string; prevName?: string | null }>(
  files: readonly T[],
  annotations: readonly SessionAnnotation[],
  sections: readonly SessionSection[] = [],
  jevPaths: readonly string[] | null = null,
): NarrativeGroup<T>[] {
  const byName = new Map(files.map((file) => [file.name, file]))
  const claimed = new Set<string>()
  const orderedSections = [...sections].sort((left, right) => {
    const leftOrder = Number.isFinite(left.order) ? left.order : Infinity
    const rightOrder = Number.isFinite(right.order) ? right.order : Infinity
    return (leftOrder === rightOrder ? 0 : leftOrder - rightOrder) ||
      left.createdAt.localeCompare(right.createdAt)
  })
  const notes = annotations.filter((note) =>
    note.source === 'agent' && note.archivedAt == null && note.replyToId == null &&
    note.comment != null,
  ).sort((left, right) => left.createdAt.localeCompare(right.createdAt))
  const groups = orderedSections.map((section): NarrativeGroup<T> => {
    const group: NarrativeGroup<T> = { key: `section:${section.prefix}`, label: section.prefix, section, files: [], references: [] }
    const sectionFiles = new Set<string>()
    for (const note of notes) {
      if (note.sectionPrefix !== section.prefix) continue
      const fileId = fileIdForAnnotation(note, files)
      const file = byName.get(fileId)
      if (file == null) continue
      if (claimed.has(fileId) && !sectionFiles.has(fileId)) {
        group.references.push(note)
      } else if (!claimed.has(fileId)) {
        claimed.add(fileId)
        sectionFiles.add(fileId)
        group.files.push(file)
      }
    }
    return group
  })
  const remaining = files.filter((file) => !claimed.has(file.name))
  const ranked = new Map(remaining.map((file) => [file.name, file]))
  const rest: T[] = []
  for (const path of jevPaths ?? []) {
    const file = ranked.get(path)
    if (file == null) continue
    rest.push(file)
    ranked.delete(path)
  }
  rest.push(...remaining.filter((file) => ranked.has(file.name)))
  const changes: T[] = []
  const tests: T[] = []
  for (const file of rest) {
    if (isTestFilePath(file.name)) tests.push(file)
    else changes.push(file)
  }
  if (changes.length) groups.push({
    key: 'other', label: sections.length ? 'Other changes' : 'Changes',
    section: null, files: changes, references: [],
  })
  if (tests.length) groups.push({
    key: 'tests', label: 'Tests', section: null, files: tests, references: [],
  })
  return groups
}

export function orderReviewFiles<T extends { name: string; prevName?: string | null }>(
  files: readonly T[],
  annotations: readonly SessionAnnotation[],
  jevPaths: readonly string[] | null,
  sections: readonly SessionSection[] = [],
): T[] {
  return groupReviewFiles(files, annotations, sections, jevPaths).flatMap((group) => group.files)
}

export function annotationsForFile(
  annotations: SessionAnnotation[],
  fileDiff: FileDiffMetadata,
  selection: CodeViewLineSelection | null,
): DiffLineAnnotation<ReviewLineAnnotation>[] {
  const visible = visibleAnnotationsForFile(
    annotations,
    fileDiff.name,
    fileDiff.prevName,
  )
  const visibleIds = new Set(visible.map((annotation) => annotation.id))
  const result: DiffLineAnnotation<ReviewLineAnnotation>[] = visible
    .filter((annotation) => isAnnotationThreadRoot(annotation, visibleIds))
    .map((annotation) => {
    const side = annotation.endSide ?? annotation.side
    return {
      side: side === 'new' ? 'additions' : 'deletions',
      lineNumber: snapPierreLineNumber(fileDiff, side, annotation.endLine),
      metadata: { kind: 'saved', annotation },
    }
  })

  if (
    selection != null &&
    (selection.id === fileDiff.name || selection.id === fileDiff.prevName)
  ) {
    const side = selection.range.endSide ?? selection.range.side ?? 'additions'
    const lineNumber = selection.range.endSide == null
      ? Math.max(selection.range.start, selection.range.end)
      : selection.range.end
    result.push({
      side,
      lineNumber: snapPierreLineNumber(
        fileDiff,
        side === 'additions' ? 'new' : 'old',
        lineNumber,
      ),
      metadata: { kind: 'composer', selection },
    })
  }
  return result
}

export function annotationAnchorSide(annotation: SessionAnnotation): 'old' | 'new' {
  return annotation.endSide ?? annotation.side
}

export function annotationCoversLine(
  annotation: SessionAnnotation,
  side: 'old' | 'new',
  lineNumber: number,
): boolean {
  const endSide = annotation.endSide ?? annotation.side
  if (endSide === annotation.side) {
    return side === annotation.side &&
      lineNumber >= annotation.startLine &&
      lineNumber <= annotation.endLine
  }
  return (side === annotation.side && lineNumber === annotation.startLine) ||
    (side === endSide && lineNumber === annotation.endLine)
}

export function placeDifftasticAnnotations(
  annotations: SessionAnnotation[],
  hunks: DifftasticHunk[],
): Map<string, SessionAnnotation[]> {
  const oldSlots: Array<{ key: string; line: number }> = []
  const newSlots: Array<{ key: string; line: number }> = []
  hunks.forEach((hunk, hunkIndex) => {
    hunk.lines.forEach((line, lineIndex) => {
      if (line.oldLine != null) {
        oldSlots.push({ key: difftasticRowKey(hunkIndex, lineIndex, 'old'), line: line.oldLine })
      }
      if (line.newLine != null) {
        newSlots.push({ key: difftasticRowKey(hunkIndex, lineIndex, 'new'), line: line.newLine })
      }
    })
  })

  const byRow = new Map<string, SessionAnnotation[]>()
  for (const { root, replies } of annotationThreads(annotations)) {
    const preferred = annotationAnchorSide(root)
    const sameSide = preferred === 'new' ? newSlots : oldSlots
    const otherSide = preferred === 'new' ? oldSlots : newSlots
    const hit = nearestVisibleSlot(root.endLine, sameSide)
      ?? nearestVisibleSlot(root.endLine, otherSide)
    if (hit == null) continue
    const thread = [root, ...replies]
    const existing = byRow.get(hit.key)
    if (existing == null) byRow.set(hit.key, thread)
    else existing.push(...thread)
  }
  return byRow
}

export function annotationsAtDifftasticRow(
  placed: Map<string, SessionAnnotation[]>,
  hunkIndex: number,
  lineIndex: number,
  side: 'old' | 'new',
): SessionAnnotation[] {
  return placed.get(difftasticRowKey(hunkIndex, lineIndex, side)) ?? []
}

function difftasticRowKey(hunkIndex: number, lineIndex: number, side: 'old' | 'new'): string {
  return `${hunkIndex}:${lineIndex}:${side}`
}

function nearestVisibleSlot(
  target: number,
  candidates: Array<{ key: string; line: number }>,
): { key: string; line: number } | null {
  const line = nearestVisibleLine(target, candidates.map((candidate) => candidate.line))
  if (line == null) return null
  return candidates.find((candidate) => candidate.line === line) ?? null
}

export function areCodeViewSelectionsEqual(
  left: CodeViewLineSelection,
  right: CodeViewLineSelection | null,
): boolean {
  return right != null &&
    left.id === right.id &&
    left.range.start === right.range.start &&
    left.range.end === right.range.end &&
    left.range.side === right.range.side &&
    left.range.endSide === right.range.endSide
}

export function areSavedAnnotationsEqual(
  left: SessionAnnotation,
  right: SessionAnnotation,
): boolean {
  return left.id === right.id &&
    left.sessionId === right.sessionId &&
    left.filePath === right.filePath &&
    left.side === right.side &&
    left.startLine === right.startLine &&
    left.endSide === right.endSide &&
    left.endLine === right.endLine &&
    left.comment === right.comment &&
    left.shortId === right.shortId &&
    left.sectionPrefix === right.sectionPrefix &&
    left.source === right.source &&
    left.intent === right.intent &&
    left.replyToId === right.replyToId &&
    left.archivedAt === right.archivedAt &&
    left.submittedAt === right.submittedAt &&
    left.createdAt === right.createdAt &&
    left.updatedAt === right.updatedAt
}

export function areReviewAnnotationsEqual(
  left: DiffLineAnnotation<ReviewLineAnnotation>[] | undefined,
  right: DiffLineAnnotation<ReviewLineAnnotation>[],
): boolean {
  if (left == null || left.length !== right.length) return false
  for (let index = 0; index < left.length; index += 1) {
    const current = left[index]
    const next = right[index]
    if (current == null || next == null) return false
    if (current.side !== next.side || current.lineNumber !== next.lineNumber) return false
    const currentMetadata = current.metadata
    const nextMetadata = next.metadata
    if (currentMetadata == null || nextMetadata == null) return false
    if (currentMetadata.kind !== nextMetadata.kind) return false
    if (currentMetadata.kind === 'saved' && nextMetadata.kind === 'saved') {
      if (!areSavedAnnotationsEqual(currentMetadata.annotation, nextMetadata.annotation)) {
        return false
      }
      continue
    }
    if (currentMetadata.kind === 'composer' && nextMetadata.kind === 'composer') {
      if (!areCodeViewSelectionsEqual(currentMetadata.selection, nextMetadata.selection)) {
        return false
      }
      continue
    }
    return false
  }
  return true
}

export function buildCodeViewItems(
  parsedFiles: FileDiffMetadata[],
  annotations: SessionAnnotation[],
  composerSelection: CodeViewLineSelection | null,
  collapsedFiles: Set<string>,
  previousItems: readonly CodeViewItem<ReviewLineAnnotation>[] = [],
): CodeViewItem<ReviewLineAnnotation>[] {
  const previousById = new Map(previousItems.map((item) => [item.id, item]))
  return parsedFiles.map((fileDiff) => {
    const collapsed = collapsedFiles.has(fileDiff.name)
    const nextAnnotations = annotationsForFile(annotations, fileDiff, composerSelection)
    const previous = previousById.get(fileDiff.name)
    if (
      previous != null &&
      previous.type === 'diff' &&
      previous.fileDiff === fileDiff &&
      previous.collapsed === collapsed &&
      areReviewAnnotationsEqual(previous.annotations, nextAnnotations)
    ) {
      return previous
    }
    return {
      id: fileDiff.name,
      type: 'diff',
      fileDiff,
      collapsed,
      annotations: nextAnnotations,
      version: (previous?.version ?? 0) + 1,
    }
  })
}
