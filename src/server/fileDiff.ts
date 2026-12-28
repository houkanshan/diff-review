import { realpath, stat } from 'node:fs/promises'
import path from 'node:path'

import { parseReviewPatch } from '../shared/parseReviewPatch.js'
import { canAutoRefreshReview } from '../shared/sessionRefresh.js'
import { type FileDiffRequest, type FileDiffResult, type ReviewSession, type ReviewTarget } from '../shared/types.js'
import { AppError } from './errors.js'
import { resolveRepository } from './git.js'

/** How well a review shows new-side lines of a file. */
const enum Coverage { None, File, Lines }

export function reviewCoverage(patch: string, filePath: string, lines: FileDiffRequest['lines']): Coverage {
  let file
  try {
    file = parseReviewPatch(patch, 'file-diff').find((candidate) => candidate.name === filePath)
  } catch {
    // The page cannot show this patch either.
    return Coverage.None
  }
  if (file == null) return Coverage.None
  if (lines == null || file.type === 'deleted') return Coverage.Lines
  // Beside a pure deletion there are no new lines, only the ones around it.
  return file.hunks.some((hunk) => (
    lines.start <= hunk.additionStart + Math.max(hunk.additionCount - 1, 1) && lines.end >= hunk.additionStart
  )) ? Coverage.Lines : Coverage.File
}

/** The checkout holding `file`, which may be deleted along with its directory, and its path there. */
async function locate(file: string): Promise<{ root: string; filePath: string } | null> {
  const missing = [path.basename(file)]
  let directory = path.dirname(file)
  for (;;) {
    try {
      directory = await realpath(directory)
      break
    } catch {
      const parent = path.dirname(directory)
      if (parent === directory) return null
      missing.unshift(path.basename(directory))
      directory = parent
    }
  }
  const root = await resolveRepository(directory).catch(() => null)
  if (root == null) return null
  return { root, filePath: path.relative(root, path.join(directory, ...missing)).split(path.sep).join('/') }
}

export interface FileDiffReviews {
  find(id: string): ReviewSession | null
  /** The checkout's newest branch review showing all its commits. */
  findBranchReview(root: string): ReviewSession | null
  isStale(session: ReviewSession): Promise<boolean>
  refresh(session: ReviewSession): Promise<ReviewSession>
  open(root: string, target: ReviewTarget): Promise<ReviewSession>
}

interface Candidate { session: ReviewSession; stale: boolean; coverage: Coverage }

/**
 * Chooses the review that shows a file. Without a revision it tries the review the reader already has,
 * then the whole branch including uncommitted changes, which later lookups share.
 */
export async function findFileDiff(reviews: FileDiffReviews, request: FileDiffRequest): Promise<FileDiffResult> {
  const located = await locate(request.file)
  if (located == null) return { source: 'none' }
  const { root, filePath } = located
  const candidate = (session: ReviewSession, stale = false): Candidate => (
    { session, stale, coverage: reviewCoverage(session.patch, filePath, request.lines) }
  )
  /** Follows new changes only where the page itself would, so comments are never left behind. */
  const latest = async (session: ReviewSession): Promise<Candidate> => {
    try {
      if (!(await reviews.isStale(session))) return candidate(session)
      if (canAutoRefreshReview(session, false)) return candidate(await reviews.refresh(session))
    } catch (error) {
      // Its comparison no longer exists, such as a range to a deleted branch; the saved patch still does.
      if (!(error instanceof AppError && error.status < 500)) throw error
    }
    return candidate(session, true)
  }
  /** Null when Git has no such comparison here, such as an unknown revision or no default branch. */
  const open = async (target: ReviewTarget): Promise<Candidate | null> => {
    try {
      return candidate(await reviews.open(root, target))
    } catch (error) {
      if (error instanceof AppError && error.status < 500) return null
      throw error
    }
  }
  const answer = async (source: 'current' | 'linked', { session, stale }: Candidate): Promise<FileDiffResult> => ({
    source,
    sessionId: session.id,
    filePath,
    // Changes to other files do not move this file's lines.
    stale: stale && await stat(request.file).then((info) => info.mtimeMs > Date.parse(session.createdAt), () => true),
  })

  if (request.revision != null) {
    const found = await open({ kind: 'range', expression: request.revision })
    return found != null && found.coverage > Coverage.None ? answer('linked', found) : { source: 'none' }
  }

  const reader = request.currentSessionId == null ? null : reviews.find(request.currentSessionId)
  const current = reader?.repositoryRoot === root ? await latest(reader) : null
  if (current?.coverage === Coverage.Lines) return answer('current', current)

  const known = reviews.findBranchReview(root)
  let branch = known == null ? null : await latest(known)
  // A review kept for its comments may predate this change; it stays saved when a newer one takes over.
  if (branch == null || (branch.stale && branch.coverage < Coverage.Lines)) {
    const fresh = await open({ kind: 'branch-worktree' })
    if (branch == null || (fresh != null && fresh.coverage > branch.coverage)) branch = fresh
  }
  // Lines outside every hunk are still worth showing in the file's diff, first where the reader already is.
  if (branch != null && branch.coverage > (current?.coverage ?? Coverage.None)) return answer('linked', branch)
  return current != null && current.coverage > Coverage.None ? answer('current', current) : { source: 'none' }
}
