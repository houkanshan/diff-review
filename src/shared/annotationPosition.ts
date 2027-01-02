import type { SessionAnnotation } from './types.js'

/** `new:42`, `new:42-48`, or `old:3->new:5`. */
export function annotationPosition(annotation: Pick<SessionAnnotation, 'side' | 'startLine' | 'endLine'> & { endSide?: SessionAnnotation['endSide'] }): string {
  const start = `${annotation.side}:${annotation.startLine}`
  if (annotation.endSide != null && annotation.endSide !== annotation.side) {
    return `${start}->${annotation.endSide}:${annotation.endLine}`
  }
  return annotation.startLine === annotation.endLine ? start : `${start}-${annotation.endLine}`
}
