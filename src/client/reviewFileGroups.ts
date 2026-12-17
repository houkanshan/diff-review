import type { SessionAnnotation, SessionSection } from '../shared/types'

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
