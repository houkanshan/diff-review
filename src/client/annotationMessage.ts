import type { SessionAnnotation } from '../shared/types'
import { annotationPosition } from '../shared/annotationPosition'
import { getFileContents } from './api'

type ReviewFile = { name: string; prevName?: string }

/**
 * One comment as an agent reads it, for Copy and Send to chat. The marker names the thread being
 * discussed: a reply points at the note it answers, any other comment at itself.
 */
async function formatAnnotationForAgent(
  sessionId: string,
  annotation: SessionAnnotation,
  allAnnotations: SessionAnnotation[],
  files: ReviewFile[],
  contents: Map<string, Promise<string | null>>,
): Promise<string> {
  const file = files.find(
    (candidate) =>
      candidate.name === annotation.filePath || candidate.prevName === annotation.filePath,
  )
  const filePath = annotation.side === 'old'
    ? file?.prevName ?? annotation.filePath
    : file?.name ?? annotation.filePath
  const key = `${annotation.side}:${filePath}`
  let contentsRequest = contents.get(key)
  if (contentsRequest == null) {
    contentsRequest = getFileContents(sessionId, filePath, annotation.side)
    contents.set(key, contentsRequest)
  }
  const fileContents = await contentsRequest
  const code = truncateCodeLine(fileContents?.split('\n')[annotation.startLine - 1] ?? '')
  const root = allAnnotations.find((candidate) => candidate.id === annotation.replyToId) ?? annotation
  return [
    `[${root.marker}] \`${annotation.filePath}:${annotationPosition(annotation)}\`${code ? `\n> ${code}` : ''}`,
    annotation.comment!.trim(),
  ].join('\n\n')
}

export async function formatCommentsForAgent(
  sessionId: string,
  globalComments: string[],
  annotations: SessionAnnotation[],
  allAnnotations: SessionAnnotation[],
  files: ReviewFile[],
): Promise<string> {
  const contents = new Map<string, Promise<string | null>>()
  const comments = await Promise.all(annotations.map((annotation) => (
    formatAnnotationForAgent(sessionId, annotation, allAnnotations, files, contents)
  )))
  return [...globalComments.map((comment) => comment.trim()), ...comments].filter(Boolean).join('\n\n')
}

function truncateCodeLine(line: string): string {
  const trimmed = line.trim()
  return trimmed.length > 100 ? `${trimmed.slice(0, 99)}…` : trimmed
}
