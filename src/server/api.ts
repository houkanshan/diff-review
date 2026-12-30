import { EventEmitter } from 'node:events'
import type { IncomingMessage, ServerResponse } from 'node:http'
import path from 'node:path'
import { ApiAuth } from './auth.js'
import { dictationStatus, transcribe } from './dictation.js'

import type {
  AddAnnotationInput,
  DiffSide,
  UpdateAnnotationInput,
  AddPullRequestCommentInput,
  ApiErrorShape,
  CreateSessionInput,
  FileDiffRequest,
  OpenPullRequestInput,
  SquashMergePullRequestInput,
  SubmitPullRequestReviewInput,
  UpdatePullRequestDraftInput,
  UpdatePullRequestInput,
  UpdatePullRequestLabelInput,
  UpdatePullRequestReviewerInput,
  PullRequestDetails,
  PullRequestListView,
  PullRequestWorkspace,
  JevFileOrder,
  JevFileOrderResponse,
  MarkedAnnotation,
  ReviewSession,
  ReviewTarget,
  SessionAnnotation,
  SessionFreshness,
  SessionUpdatedEvent,
  PiChatEvent,
  PiChatModelChoice,
  PiChatModelSettings,
  SendPiChatInput,
  SentToChatInput,
} from '../shared/types.js'
import {
  JEV_FILE_ORDER_API_KEY_HINT,
  JEV_FILE_ORDER_FAILED_HINT,
  sessionUsesFullCommitRange,
  shownTarget,
  targetSupportsStaging,
} from '../shared/types.js'
import { annotationPosition } from '../shared/annotationPosition.js'
import { parsePiChatModelChoice } from '../shared/piChatModel.js'
import { pullRequestAllowsReviewEvent } from '../shared/pull-request.js'
import {
  reusablePullRequestSession,
  selectOpenPullRequestSession,
} from '../shared/pullRequestRevision.js'
import { editorIdList, parseEditorId, type EditorId } from '../shared/editor.js'
import { AppError, errorMessage } from './errors.js'
import { getDifftasticAvailability, renderDifftasticFile } from './difftastic.js'
import { openFileInEditor } from './editor.js'
import {
  currentFilePathsFromPatch,
  getRepositoryInfo,
  getRepositoryStack,
  readSnapshotFile,
  resolveCommitSpan,
  resolveSelectedSpan,
  resolvePinnedCommitDiff,
  rerenderCommitReview,
  listMergeConflictFiles,
  resolvePullRequestRevision,
  resolveRepository,
  resolveTarget,
  computeReviewFingerprint,
  storedReviewFingerprint,
  stageReviewFile,
  validateAnnotationTarget,
  validateReviewFilePath,
  reviewFileSides,
} from './git.js'
import {
  getGitHubToken,
  getPullRequestDetails,
  getPullRequestRevisionDetails,
  addPullRequestComment,
  invalidatePullRequestDetailsCache,
  invalidatePullRequestListCache,
  listPullRequests,
  listRepositoryLabels,
  listReviewerCandidates,
  setPullRequestReviewer,
  addPullRequestLabel,
  removePullRequestLabel,
  setPullRequestDraft,
  squashMergePullRequest,
  submitPullRequestReview,
  updatePullRequest,
  pendingReviewComments,
  toGitHubReviewComment,
} from './github.js'
import {
  jevFileOrderFingerprint,
  rankFilesForReview,
  reviewCommitMessages,
  typesafeApiKey,
} from './jev.js'
import { PiReviewRunner } from './pi.js'
import { findFileDiff } from './fileDiff.js'
import { ReviewStore } from './store.js'
import { serveStaticClient } from './staticClient.js'

const JSON_BODY_LIMIT = 2 * 1024 * 1024
const AVATAR_BODY_LIMIT = 5 * 1024 * 1024
const GITHUB_ATTACHMENT_BODY_LIMIT = 100 * 1024 * 1024

interface CachedMedia {
  body: Uint8Array
  contentType: string
}

async function getPullRequestDetailsWithConflicts(
  root: string,
  number: number,
  options?: { fresh?: boolean },
): Promise<PullRequestDetails> {
  const details = await getPullRequestDetails(root, number, options)
  const conflictFiles = details.mergeable === 'CONFLICTING'
    ? await listMergeConflictFiles(root, details.baseRefOid, details.headRefOid)
    : []
  return { ...details, conflictFiles }
}

/** Enough to recognize the code; the review itself shows the whole range. */
const MAX_MARKED_CODE_LINES = 12

export class ApiHandler {
  private readonly events = new EventEmitter()
  private readonly avatars = new Map<string, Promise<CachedMedia>>()
  private readonly githubAttachments = new Map<string, Promise<CachedMedia>>()
  private readonly jevFileOrderRequests = new Map<string, Promise<JevFileOrderResponse>>()
  private readonly piReviews: PiReviewRunner

  constructor(
    private readonly store: ReviewStore,
    private readonly clientDirectory: string | null,
    private readonly auth = new ApiAuth(),
  ) {
    this.events.setMaxListeners(100)
    this.piReviews = new PiReviewRunner(
      store,
      (sessionId) => this.emitSessionUpdate(sessionId),
      (sessionId, overlay, transcriptRevision) => {
        this.emitPiChat(sessionId, overlay, transcriptRevision)
      },
    )
    this.piReviews.initialize()
  }

  close(): void {
    this.piReviews.close()
  }

  handlePublic = (request: IncomingMessage, response: ServerResponse): Promise<void> => this.handle(request, response, true)

  handle = async (request: IncomingMessage, response: ServerResponse, publicEntry = false): Promise<void> => {
    try {
      setCommonHeaders(response)
      const url = new URL(request.url ?? '/', 'http://127.0.0.1')
      if (await this.auth.handle(request, response, url.pathname, publicEntry)) return
      if (request.method === 'OPTIONS') {
        response.writeHead(204).end()
        return
      }

      if (url.pathname.startsWith('/api/')) {
        await this.handleApi(request, response, url)
        return
      }
      await this.serveClient(request, response, url.pathname)
    } catch (error) {
      this.sendError(response, error)
    }
  }

  private async handleApi(
    request: IncomingMessage,
    response: ServerResponse,
    url: URL,
  ): Promise<void> {
    const { method = 'GET' } = request
    const sessionMatch = /^\/api\/sessions\/([^/]+)$/.exec(url.pathname)
    const freshnessMatch = /^\/api\/sessions\/([^/]+)\/freshness$/.exec(url.pathname)
    const refreshMatch = /^\/api\/sessions\/([^/]+)\/refresh$/.exec(url.pathname)
    const selectionMatch = /^\/api\/sessions\/([^/]+)\/selection$/.exec(url.pathname)
    const whitespaceMatch = /^\/api\/sessions\/([^/]+)\/whitespace$/.exec(url.pathname)
    const globalCommentsMatch = /^\/api\/sessions\/([^/]+)\/global-comments$/.exec(url.pathname)
    const globalCommentMatch = /^\/api\/sessions\/([^/]+)\/global-comments\/([^/]+)$/.exec(url.pathname)
    const globalCommentArchiveMatch =
      /^\/api\/sessions\/([^/]+)\/global-comments\/([^/]+)\/archive$/.exec(url.pathname)
    const markedAnnotationMatch = /^\/api\/annotations\/([^/]+)$/.exec(url.pathname)
    const sentToChatMatch = /^\/api\/sessions\/([^/]+)\/sent-to-chat$/.exec(url.pathname)
    const annotationsMatch = /^\/api\/sessions\/([^/]+)\/annotations$/.exec(url.pathname)
    const annotationMatch = /^\/api\/sessions\/([^/]+)\/annotations\/([^/]+)$/.exec(
      url.pathname,
    )
    const annotationArchiveMatch =
      /^\/api\/sessions\/([^/]+)\/annotations\/([^/]+)\/archive$/.exec(url.pathname)
    const annotationViewedMatch =
      /^\/api\/sessions\/([^/]+)\/annotations\/([^/]+)\/viewed$/.exec(url.pathname)
    const annotationsArchiveMatch =
      /^\/api\/sessions\/([^/]+)\/annotations\/archive$/.exec(url.pathname)
    const fileStageMatch = /^\/api\/sessions\/([^/]+)\/files\/stage$/.exec(url.pathname)
    const fileViewedMatch = /^\/api\/sessions\/([^/]+)\/files\/viewed$/.exec(url.pathname)
    const fileOrderMatch = /^\/api\/sessions\/([^/]+)\/file-order$/.exec(url.pathname)
    const openEditorMatch = /^\/api\/sessions\/([^/]+)\/open-editor$/.exec(url.pathname)
    const fileMatch = /^\/api\/sessions\/([^/]+)\/file$/.exec(url.pathname)
    const fileDifftasticMatch = /^\/api\/sessions\/([^/]+)\/difftastic$/.exec(url.pathname)
    const piReviewMatch = /^\/api\/sessions\/([^/]+)\/pi-review$/.exec(url.pathname)
    const piChatMatch = /^\/api\/sessions\/([^/]+)\/pi-chat$/.exec(url.pathname)
    const piChatModelMatch = /^\/api\/sessions\/([^/]+)\/pi-chat\/model$/.exec(url.pathname)
    const pullRequestMatch = /^\/api\/pull-requests\/(\d+)$/.exec(url.pathname)
    const pullRequestOpenMatch = /^\/api\/pull-requests\/(\d+)\/open$/.exec(url.pathname)
    const pullRequestRevisionsMatch = /^\/api\/pull-requests\/(\d+)\/revisions$/.exec(
      url.pathname,
    )
    const pullRequestLabelMatch = /^\/api\/pull-requests\/(\d+)\/labels\/([^/]+)$/.exec(
      url.pathname,
    )
    const pullRequestReviewerMatch = /^\/api\/pull-requests\/(\d+)\/reviewers$/.exec(url.pathname)
    const pullRequestCommentMatch = /^\/api\/pull-requests\/(\d+)\/comments$/.exec(url.pathname)
    const pullRequestReviewMatch = /^\/api\/pull-requests\/(\d+)\/reviews$/.exec(url.pathname)
    const pullRequestDraftMatch = /^\/api\/pull-requests\/(\d+)\/draft$/.exec(url.pathname)
    const pullRequestMergeMatch = /^\/api\/pull-requests\/(\d+)\/merge$/.exec(url.pathname)
    const pullRequestUpdateMatch = /^\/api\/pull-requests\/(\d+)\/update$/.exec(url.pathname)

    if (method === 'GET' && url.pathname === '/api/avatar') {
      await this.serveAvatar(response, requiredQuery(url, 'url'))
      return
    }

    if (method === 'GET' && url.pathname === '/api/github-attachment') {
      await this.serveGitHubAttachment(response, requiredQuery(url, 'url'))
      return
    }

    if (method === 'GET' && url.pathname === '/api/health') {
      sendJson(response, 200, { app: 'diff-review', ok: true })
      return
    }
    if (method === 'GET' && url.pathname === '/api/dictation') {
      sendJson(response, 200, await dictationStatus())
      return
    }
    if (method === 'POST' && url.pathname === '/api/dictation') {
      sendJson(response, 200, await transcribe(request))
      return
    }
    if (method === 'GET' && url.pathname === '/api/difftastic') {
      sendJson(response, 200, await getDifftasticAvailability())
      return
    }



    if (method === 'GET' && url.pathname === '/api/repository') {
      const repositoryPath = requiredQuery(url, 'path')
      sendJson(response, 200, await getRepositoryInfo(repositoryPath))
      return
    }

    if (method === 'GET' && url.pathname === '/api/repository/stack') {
      const stack = await getRepositoryStack(requiredQuery(url, 'path'), {
        parent: url.searchParams.get('parent') ?? undefined,
        branch: url.searchParams.get('branch') ?? undefined,
      })
      sendJson(response, 200, { stack })
      return
    }

    if (method === 'GET' && url.pathname === '/api/labels') {
      const root = await resolveRepository(requiredQuery(url, 'repositoryPath'))
      sendJson(response, 200, await listRepositoryLabels(root))
      return
    }

    if (method === 'GET' && url.pathname === '/api/reviewer-candidates') {
      const root = await resolveRepository(requiredQuery(url, 'repositoryPath'))
      sendJson(response, 200, await listReviewerCandidates(root, url.searchParams.get('search') ?? ''))
      return
    }

    if (method === 'GET' && url.pathname === '/api/pull-requests') {
      const root = await resolveRepository(requiredQuery(url, 'repositoryPath'))
      const view = parsePullRequestListView(requiredQuery(url, 'view'))
      const fresh = url.searchParams.get('fresh') === '1'
      const after = url.searchParams.get('after') ?? undefined
      sendJson(response, 200, await listPullRequests(root, view, {
        fresh,
        after: after == null || after === '' ? undefined : after,
      }))
      return
    }

    if (method === 'GET' && pullRequestMatch != null) {
      const number = Number(pullRequestMatch[1])
      const root = await resolveRepository(requiredQuery(url, 'repositoryPath'))
      const fresh = url.searchParams.get('fresh') === '1'
      sendJson(response, 200, await getPullRequestDetailsWithConflicts(root, number, { fresh }))
      return
    }

    if (method === 'POST' && pullRequestOpenMatch != null) {
      const number = Number(pullRequestOpenMatch[1])
      const input = parseOpenPullRequestInput(await readJson(request))
      const root = await resolveRepository(input.repositoryPath)
      const ignoreWhitespace = true
      const details = await getPullRequestDetailsWithConflicts(root, number)
      const existingCurrent = reusablePullRequestSession(
        this.store.findPullRequestHeadRevision(root, number, details.headRefOid),
        details.headRefOid,
      )
      const target: ReviewTarget = { kind: 'pr', number }
      const currentSession = existingCurrent ?? this.createOrReuseSession(
        root,
        target,
        await resolvePullRequestRevision(root, details, ignoreWhitespace),
        ignoreWhitespace,
      )
      const selectedSession = this.resolveOpenPullRequestSession(
        currentSession,
        input.revisionId,
      )
      const workspace: PullRequestWorkspace = {
        details,
        currentSession,
        selectedSession,
        revisions: this.store.listPullRequestRevisions(root, number),
        piStatus: this.piReviews.getStatus(selectedSession.id),
      }
      this.emitSessionUpdate(currentSession.id)
      sendJson(response, 200, workspace)
      return
    }

    if ((method === 'POST' || method === 'DELETE') && pullRequestLabelMatch != null) {
      const number = Number(pullRequestLabelMatch[1])
      const label = decodeURIComponent(pullRequestLabelMatch[2])
      const input = parseUpdatePullRequestLabelInput(await readJson(request))
      const root = await resolveRepository(input.repositoryPath)
      try {
        if (method === 'POST') await addPullRequestLabel(root, number, label)
        else await removePullRequestLabel(root, number, label)
      } finally {
        // A timed-out mutation may still have been applied by GitHub.
        invalidatePullRequestDetailsCache()
        await invalidatePullRequestListCache(root)
      }
      response.writeHead(204).end()
      return
    }

    if ((method === 'POST' || method === 'DELETE') && pullRequestReviewerMatch != null) {
      const number = Number(pullRequestReviewerMatch[1])
      const input = parseUpdatePullRequestReviewerInput(await readJson(request))
      const root = await resolveRepository(input.repositoryPath)
      try {
        await setPullRequestReviewer(root, number, input, method === 'POST')
      } finally {
        // A timed-out mutation may still have been applied by GitHub.
        invalidatePullRequestDetailsCache()
        await invalidatePullRequestListCache(root)
      }
      response.writeHead(204).end()
      return
    }

    if (method === 'POST' && pullRequestCommentMatch != null) {
      const number = Number(pullRequestCommentMatch[1])
      const input = parseAddPullRequestCommentInput(await readJson(request))
      const root = await resolveRepository(input.repositoryPath)
      await addPullRequestComment(root, number, input.body, input.replyToId)
      invalidatePullRequestDetailsCache()
      response.writeHead(204).end()
      return
    }

    if (method === 'POST' && pullRequestReviewMatch != null) {
      const number = Number(pullRequestReviewMatch[1])
      const input = parseSubmitPullRequestReviewInput(await readJson(request))
      const root = await resolveRepository(input.repositoryPath)
      const session = this.store.getSession(input.sessionId)
      if (
        session.repositoryRoot !== root ||
        session.target.kind !== 'pr' ||
        session.target.number !== number ||
        session.revisionHeadOid == null
      ) {
        throw new AppError(
          'INVALID_PULL_REQUEST_REVISION',
          'The review session does not belong to this pull request',
        )
      }
      const currentRevision = await getPullRequestRevisionDetails(root, number)
      if (!pullRequestAllowsReviewEvent(currentRevision.state, input.event)) {
        throw new AppError(
          'PULL_REQUEST_REVIEW_NOT_ALLOWED',
          'Closed and merged pull requests can only be reviewed as a comment.',
        )
      }
      const pendingComments = pendingReviewComments(session.annotations)
      await submitPullRequestReview(
        root,
        number,
        input.event,
        input.body,
        session.revisionHeadOid,
        pendingComments.map(toGitHubReviewComment),
      )
      this.store.markAnnotationsSubmitted(
        session.id,
        pendingComments.map((annotation) => annotation.id),
      )
      invalidatePullRequestDetailsCache()
      this.emitSessionUpdate(session.id)
      response.writeHead(204).end()
      return
    }

    if (method === 'POST' && pullRequestDraftMatch != null) {
      const number = Number(pullRequestDraftMatch[1])
      const input = parseUpdatePullRequestDraftInput(await readJson(request))
      const root = await resolveRepository(input.repositoryPath)
      await setPullRequestDraft(root, number, input.isDraft)
      invalidatePullRequestDetailsCache()
      await invalidatePullRequestListCache(root)
      response.writeHead(204).end()
      return
    }

    if (method === 'POST' && pullRequestUpdateMatch != null) {
      const number = Number(pullRequestUpdateMatch[1])
      const input = parseUpdatePullRequestInput(await readJson(request))
      const root = await resolveRepository(input.repositoryPath)
      await updatePullRequest(root, number, { title: input.title, body: input.body })
      invalidatePullRequestDetailsCache()
      await invalidatePullRequestListCache(root)
      response.writeHead(204).end()
      return
    }

    if (method === 'POST' && pullRequestMergeMatch != null) {
      const number = Number(pullRequestMergeMatch[1])
      const input = parseSquashMergePullRequestInput(await readJson(request))
      const root = await resolveRepository(input.repositoryPath)
      try {
        // Both steps belong to one request: a client that goes away in between cannot stop the merge.
        if (input.markReady) await setPullRequestDraft(root, number, false)
        await squashMergePullRequest(root, number, input.expectedHeadOid)
      } finally {
        // A failed merge may still have marked the pull request ready.
        invalidatePullRequestDetailsCache()
        await invalidatePullRequestListCache(root)
      }
      response.writeHead(204).end()
      return
    }

    if (method === 'GET' && pullRequestRevisionsMatch != null) {
      const root = await resolveRepository(requiredQuery(url, 'repositoryPath'))
      sendJson(
        response,
        200,
        this.store.listPullRequestRevisions(root, Number(pullRequestRevisionsMatch[1])),
      )
      return
    }

    if (method === 'GET' && url.pathname === '/api/sessions') {
      const repositoryPath = url.searchParams.get('repositoryPath')
      const root = repositoryPath == null ? undefined : await resolveRepository(repositoryPath)
      sendJson(response, 200, this.store.listSessions(root))
      return
    }

    if (method === 'POST' && url.pathname === '/api/sessions') {
      const input = parseCreateSessionInput(await readJson(request))
      sendJson(response, 201, await this.openReview(await resolveRepository(input.repositoryPath), input.target, true))
      return
    }

    if (method === 'POST' && url.pathname === '/api/file-diff') {
      sendJson(response, 200, await findFileDiff({
        find: (id) => this.store.findSession(id),
        findBranchReview: (root) => this.store.findBranchReview(root),
        isStale: (session) => this.isStale(session),
        refresh: (session) => this.refreshReview(session),
        open: (root, target) => this.openReview(root, target, true),
      }, parseFileDiffRequest(await readJson(request))))
      return
    }

    if (method === 'GET' && sessionMatch != null) {
      sendJson(response, 200, this.store.getSession(sessionMatch[1] ?? ''))
      return
    }

    if (method === 'GET' && piReviewMatch != null) {
      sendJson(response, 200, this.piReviews.getStatus(piReviewMatch[1] ?? ''))
      return
    }

    if (method === 'PUT' && piChatModelMatch != null) {
      sendJson(response, 200, {
        model: await this.piReviews.changeChatModel(
          piChatModelMatch[1] ?? '',
          parsePiChatModelSettings(await readJson(request)),
        ),
      } satisfies PiChatModelSettings)
      return
    }

    if (method === 'GET' && piChatMatch != null) {
      const before = url.searchParams.get('before')
      const limitValue = url.searchParams.get('limit')
      const limit = limitValue == null ? undefined : Number(limitValue)
      sendJson(
        response,
        200,
        await this.piReviews.openChat(
          piChatMatch[1] ?? '',
          before,
          limit != null && Number.isFinite(limit) ? limit : undefined,
        ),
      )
      return
    }

    if (method === 'POST' && piChatMatch != null) {
      const input = parseSendPiChatInput(await readJson(request))
      sendJson(
        response,
        202,
        await this.piReviews.send(
          piChatMatch[1] ?? '',
          input.message,
          input.explain === true,
          input.model,
        ),
      )
      return
    }

    if (method === 'GET' && freshnessMatch != null) {
      const payload: SessionFreshness = { stale: await this.isStale(this.store.getSession(freshnessMatch[1] ?? '')) }
      sendJson(response, 200, payload)
      return
    }

    if (method === 'POST' && refreshMatch != null) {
      sendJson(response, 200, await this.refreshReview(this.store.getSession(refreshMatch[1] ?? '')))
      return
    }

    if (method === 'POST' && selectionMatch != null) {
      const id = selectionMatch[1] ?? ''
      const session = this.store.getSession(id)
      const input = parseSelectionInput(await readJson(request))
      const startIndex = session.commits.findIndex((commit) => commit.oid === input.start)
      const endIndex = session.commits.findIndex((commit) => commit.oid === input.end)
      if (startIndex < 0 || endIndex < 0 || startIndex > endIndex) {
        throw new AppError(
          'INVALID_COMMIT_SELECTION',
          'Commit selection must be a contiguous oldest-to-newest range from this session',
        )
      }

      const isFullRange = startIndex === 0 && endIndex === session.commits.length - 1
      const resolved = session.target.kind === 'pr'
        ? await resolvePullRequestCommitSelection(
            session,
            input.start,
            input.end,
            startIndex,
            isFullRange,
          )
        : isFullRange
          ? await resolveOpenTarget(session, session.ignoreWhitespace)
          : await resolveSelectedSpan(
              session.repositoryRoot,
              input.start,
              input.end,
              session.ignoreWhitespace,
            )
      if (resolved.fingerprint == null) {
        resolved.fingerprint =
          this.store.getResolvedReview(id).fingerprint
          ?? await computeReviewFingerprint(session.repositoryRoot, session.target)
        // A selected span of commits does not change what the review as a whole compares.
        resolved.effectiveTarget = shownTarget(session)
      }
      const updated = this.store.updateResolvedReview(id, resolved, input.start, input.end)
      this.emitSessionUpdate(id)
      sendJson(response, 200, updated)
      return
    }

    if (method === 'POST' && whitespaceMatch != null) {
      const id = whitespaceMatch[1] ?? ''
      const { ignoreWhitespace } = parseWhitespaceInput(await readJson(request))
      const session = this.store.getSession(id)
      if (session.ignoreWhitespace === ignoreWhitespace) {
        sendJson(response, 200, session)
        return
      }

      const isFullRange =
        session.selectedCommitStart === session.commits.at(0)?.oid &&
        session.selectedCommitEnd === session.commits.at(-1)?.oid
      const resolved = session.target.kind === 'pr'
        ? await rerenderCommitReview(
            session.repositoryRoot,
            this.store.getResolvedReview(id),
            ignoreWhitespace,
          )
        : isFullRange || session.selectedCommitStart == null || session.selectedCommitEnd == null
          ? await resolveOpenTarget(session, ignoreWhitespace)
          : await resolveSelectedSpan(
              session.repositoryRoot,
              session.selectedCommitStart,
              session.selectedCommitEnd,
              ignoreWhitespace,
            )
      if (resolved.fingerprint == null) {
        resolved.fingerprint =
          this.store.getResolvedReview(id).fingerprint
          ?? await computeReviewFingerprint(session.repositoryRoot, session.target)
        // A selected span of commits does not change what the review as a whole compares.
        resolved.effectiveTarget = shownTarget(session)
      }
      const updated = this.store.updateResolvedReview(
        id,
        resolved,
        session.selectedCommitStart,
        session.selectedCommitEnd,
        undefined,
        ignoreWhitespace,
      )
      this.emitSessionUpdate(id)
      sendJson(response, 200, updated)
      return
    }

    if (method === 'POST' && globalCommentsMatch != null) {
      const id = globalCommentsMatch[1] ?? ''
      const input = parseGlobalCommentInput(await readJson(request))
      const comment = this.store.addGlobalComment(id, input)
      this.emitSessionUpdate(id)
      sendJson(response, 201, comment)
      return
    }

    if (method === 'PATCH' && globalCommentMatch != null) {
      const sessionId = globalCommentMatch[1] ?? ''
      const { comment } = parseCommentInput(await readJson(request))
      const updated = this.store.updateGlobalComment(sessionId, globalCommentMatch[2] ?? '', comment)
      this.emitSessionUpdate(sessionId)
      sendJson(response, 200, updated)
      return
    }

    if (method === 'POST' && globalCommentArchiveMatch != null) {
      const sessionId = globalCommentArchiveMatch[1] ?? ''
      const { archived } = parseArchiveInput(await readJson(request))
      const updated = this.store.setGlobalCommentArchived(
        sessionId,
        globalCommentArchiveMatch[2] ?? '',
        archived,
      )
      this.emitSessionUpdate(sessionId)
      sendJson(response, 200, updated)
      return
    }

    const sectionsMatch = /^\/api\/sessions\/([^/]+)\/sections$/.exec(url.pathname)
    const sectionMatch = /^\/api\/sessions\/([^/]+)\/sections\/([^/]+)$/.exec(url.pathname)
    const agentBodyMatch = /^\/api\/sessions\/([^/]+)\/annotations\/([^/]+)\/body$/.exec(url.pathname)
    if (method === 'GET' && sectionsMatch != null) {
      sendJson(response, 200, this.store.listSections(sectionsMatch[1]!))
      return
    }
    if (method === 'PUT' && sectionMatch != null) {
      const input = expectObject(await readJson(request))
      rejectImportance(input)
      const section = this.store.setSection(sectionMatch[1]!, decodeURIComponent(sectionMatch[2]!), {
        ...(Object.hasOwn(input, 'body') ? { body: expectString(input.body, 'body') } : {}),
        ...(Object.hasOwn(input, 'order') ? { order: typeof input.order === 'number' ? input.order : NaN } : {}),
      })
      this.emitSessionUpdate(section.sessionId)
      sendJson(response, 200, section)
      return
    }
    if (method === 'PATCH' && agentBodyMatch != null) {
      const input = expectObject(await readJson(request))
      rejectImportance(input)
      const annotation = this.store.updateAgentAnnotationBody(
        agentBodyMatch[1]!, decodeURIComponent(agentBodyMatch[2]!), expectString(input.body, 'body'),
      )
      this.emitSessionUpdate(annotation.sessionId)
      sendJson(response, 200, annotation)
      return
    }

    if (method === 'GET' && markedAnnotationMatch != null) {
      sendJson(response, 200, await this.markedAnnotation(decodeURIComponent(markedAnnotationMatch[1]!)))
      return
    }

    if (method === 'POST' && sentToChatMatch != null) {
      const sessionId = sentToChatMatch[1]!
      const session = this.store.markSentToChat(sessionId, parseSentToChatInput(await readJson(request)))
      this.emitSessionUpdate(sessionId)
      sendJson(response, 200, session)
      return
    }

    if (method === 'POST' && annotationsMatch != null) {
      const id = annotationsMatch[1] ?? ''
      const input = parseAnnotationInput(await readJson(request))
      const session = this.store.getSession(id)
      if (input.replyToId != null && input.intent === 'review-comment') {
        throw new AppError(
          'INVALID_ANNOTATION_REPLY',
          'Replies to agent annotations cannot be review comments',
        )
      }
      if (input.intent === 'review-comment') {
        assertReviewCommentAllowed(session, input.source, input.endSide)
      }
      const resolved = this.store.getResolvedReview(id)
      await validateAnnotationTarget(
        session.repositoryRoot,
        resolved,
        input.filePath,
        input.side,
        input.startLine,
        input.endSide == null ? input.endLine : input.startLine,
      )
      if (input.endSide != null) {
        await validateAnnotationTarget(
          session.repositoryRoot,
          resolved,
          input.filePath,
          input.endSide,
          input.endLine,
          input.endLine,
        )
      }
      const annotation = this.store.addAnnotation(id, input)
      this.emitSessionUpdate(id)
      sendJson(response, 201, annotation)
      return
    }

    if (method === 'POST' && annotationsArchiveMatch != null) {
      const sessionId = annotationsArchiveMatch[1] ?? ''
      const session = this.store.archiveAllAnnotations(sessionId)
      this.emitSessionUpdate(sessionId)
      sendJson(response, 200, session)
      return
    }

    if (method === 'POST' && annotationArchiveMatch != null) {
      const sessionId = annotationArchiveMatch[1] ?? ''
      const { archived } = parseArchiveInput(await readJson(request))
      const annotation = this.store.setAnnotationArchived(
        sessionId,
        annotationArchiveMatch[2] ?? '',
        archived,
      )
      this.emitSessionUpdate(sessionId)
      sendJson(response, 200, annotation)
      return
    }

    if (method === 'POST' && annotationViewedMatch != null) {
      const sessionId = annotationViewedMatch[1] ?? ''
      const { viewed } = parseAnnotationViewedInput(await readJson(request))
      const session = this.store.setAnnotationViewed(
        sessionId,
        annotationViewedMatch[2] ?? '',
        viewed,
      )
      this.emitSessionUpdate(sessionId)
      sendJson(response, 200, session)
      return
    }

    if (method === 'PATCH' && annotationMatch != null) {
      const sessionId = annotationMatch[1] ?? ''
      const input = parseAnnotationUpdateInput(await readJson(request))
      const session = this.store.getSession(sessionId)
      const existing = session.annotations.find((annotation) => annotation.id === annotationMatch[2])
      if (existing == null) {
        throw new AppError('ANNOTATION_NOT_FOUND', `Annotation not found: ${annotationMatch[2]}`, 404)
      }
      const intent = input.intent ?? existing.intent
      if (intent === 'review-comment') {
        assertReviewCommentAllowed(session, existing.source, existing.endSide)
      }
      const annotation = this.store.updateAnnotationComment(
        sessionId,
        annotationMatch[2] ?? '',
        input.comment,
        input.intent,
      )
      this.emitSessionUpdate(sessionId)
      sendJson(response, 200, annotation)
      return
    }

    if (method === 'POST' && fileStageMatch != null) {
      const sessionId = fileStageMatch[1] ?? ''
      const session = this.store.getSession(sessionId)
      if (!targetSupportsStaging(shownTarget(session))) {
        throw new AppError(
          'INVALID_REVIEW_TARGET',
          'Files can only be added from reviews with working tree changes',
        )
      }
      const { filePath } = parseFileInput(await readJson(request))
      await stageReviewFile(session.repositoryRoot, session.patch, filePath)
      const resolved = await resolveTarget(
        session.repositoryRoot,
        session.target,
        session.ignoreWhitespace,
      )
      const updated = this.store.updateResolvedReview(
        sessionId,
        resolved,
        resolved.commits.at(0)?.oid ?? null,
        resolved.commits.at(-1)?.oid ?? null,
        resolved.commits,
      )
      this.emitSessionUpdate(sessionId)
      sendJson(response, 200, updated)
      return
    }

    if (method === 'POST' && fileOrderMatch != null) {
      sendJson(response, 200, await this.ensureJevFileOrder(fileOrderMatch[1] ?? ''))
      return
    }

    if (method === 'POST' && fileViewedMatch != null) {
      const sessionId = fileViewedMatch[1] ?? ''
      const input = parseViewedFileInput(await readJson(request))
      const session = this.store.getSession(sessionId)
      const filePath = validateReviewFilePath(session.patch, input.filePath)
      const updated = this.store.setFileViewed(sessionId, filePath, input.viewed)
      this.emitSessionUpdate(sessionId)
      sendJson(response, 200, updated)
      return
    }

    if (method === 'POST' && openEditorMatch != null) {
      const sessionId = openEditorMatch[1] ?? ''
      const session = this.store.getSession(sessionId)
      const input = parseOpenEditorInput(await readJson(request))
      const filePath = validateReviewFilePath(session.patch, input.filePath)
      await openFileInEditor({
        repositoryRoot: session.repositoryRoot,
        filePath,
        line: input.line,
        editor: input.editor,
      })
      sendJson(response, 200, { ok: true })
      return
    }

    if (method === 'DELETE' && annotationMatch != null) {
      const sessionId = annotationMatch[1] ?? ''
      this.store.deleteAnnotation(sessionId, annotationMatch[2] ?? '')
      this.emitSessionUpdate(sessionId)
      response.writeHead(204).end()
      return
    }

    if (method === 'GET' && fileMatch != null) {
      const id = fileMatch[1] ?? ''
      const session = this.store.getSession(id)
      const resolved = this.store.getResolvedReview(id)
      const oldPath = url.searchParams.get('old')
      const newPath = url.searchParams.get('new')
      if (oldPath != null || newPath != null) {
        if ((oldPath != null && oldPath === '') || (newPath != null && newPath === '')) {
          throw new AppError('INVALID_INPUT', 'File path cannot be empty')
        }
        const [oldContents, newContents] = await Promise.all([
          oldPath == null
            ? Promise.resolve(null)
            : readSnapshotFile(session.repositoryRoot, resolved.oldSnapshot, oldPath),
          newPath == null
            ? Promise.resolve(null)
            : readSnapshotFile(session.repositoryRoot, resolved.newSnapshot, newPath),
        ])
        sendJson(response, 200, { old: oldContents, new: newContents })
        return
      }
      const filePath = requiredQuery(url, 'path')
      const side = requiredQuery(url, 'side')
      if (side !== 'old' && side !== 'new') {
        throw new AppError('INVALID_SIDE', 'File side must be old or new')
      }
      const contents = await readSnapshotFile(
        session.repositoryRoot,
        side === 'old' ? resolved.oldSnapshot : resolved.newSnapshot,
        filePath,
      )
      sendJson(response, 200, { path: filePath, side, contents })
      return
    }
    if (method === 'GET' && fileDifftasticMatch != null) {
      const id = fileDifftasticMatch[1] ?? ''
      const filePath = requiredQuery(url, 'path')
      const session = this.store.getSession(id)
      const resolved = this.store.getResolvedReview(id)
      const normalizedPath = validateReviewFilePath(resolved.patch, filePath)
      const file = reviewFileSides(resolved.patch, normalizedPath)
      sendJson(
        response,
        200,
        await renderDifftasticFile({
          repositoryRoot: session.repositoryRoot,
          review: resolved,
          filePath: normalizedPath,
          oldPath: file.old,
          newPath: file.new,
        }),
      )
      return
    }


    if (method === 'GET' && url.pathname === '/api/events') {
      this.openEventStream(request, response)
      return
    }

    throw new AppError('NOT_FOUND', `Route not found: ${method} ${url.pathname}`, 404)
  }

  private openEventStream(
    request: IncomingMessage,
    response: ServerResponse,
  ): void {
    response.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    })
    response.write(': connected\n\n')
    const listener = (sessionId: string) => {
      const event: SessionUpdatedEvent = { type: 'session-updated', sessionId }
      response.write(`data: ${JSON.stringify(event)}\n\n`)
    }
    const chatListener = (event: PiChatEvent) => {
      response.write(`data: ${JSON.stringify(event)}\n\n`)
    }
    this.events.on('session-updated', listener)
    this.events.on('pi-chat', chatListener)
    const heartbeat = setInterval(() => response.write(': heartbeat\n\n'), 20_000)
    const expiresAt = this.auth.streamExpiresAt(request)
    let expiryTimer: ReturnType<typeof setTimeout> | undefined
    const expire = () => {
      if (expiresAt === null) return
      const remaining = expiresAt - Date.now()
      if (remaining <= 0) {
        response.end()
        return
      }
      // Node timers cap at ~24.8 days; browser sessions last 30 days.
      expiryTimer = setTimeout(expire, Math.min(remaining, 2_147_483_647))
      expiryTimer.unref()
    }
    expire()
    request.on('close', () => {
      clearInterval(heartbeat)
      clearTimeout(expiryTimer)
      this.events.off('session-updated', listener)
      this.events.off('pi-chat', chatListener)
    })
  }

  private emitSessionUpdate(sessionId: string): void {
    this.events.emit('session-updated', sessionId)
  }

  private async markedAnnotation(marker: string): Promise<MarkedAnnotation> {
    const named = this.store.findMarkedAnnotation(marker)
    if (named == null) throw new AppError('ANNOTATION_NOT_FOUND', `Annotation not found: ${marker}`, 404)
    const session = this.store.getSession(named.sessionId)
    const annotation = session.annotations.find((candidate) => candidate.id === named.replyToId) ?? named
    return {
      marker,
      reviewSessionId: session.id,
      repositoryRoot: session.repositoryRoot,
      targetLabel: session.targetLabel,
      position: annotationPosition(annotation),
      code: await this.annotatedCode(session, annotation).catch(() => null),
      annotation,
      replies: session.annotations.filter((candidate) => candidate.replyToId === annotation.id),
    }
  }

  private async annotatedCode(session: ReviewSession, annotation: SessionAnnotation): Promise<string | null> {
    const { side, startLine } = annotation
    const resolved = this.store.getResolvedReview(session.id)
    const snapshotPath = reviewFileSides(resolved.patch, annotation.filePath)[side]
    if (snapshotPath == null) return null
    const contents = await readSnapshotFile(
      session.repositoryRoot,
      side === 'old' ? resolved.oldSnapshot : resolved.newSnapshot,
      snapshotPath,
    )
    const sameSide = annotation.endSide == null || annotation.endSide === side
    const endLine = Math.min(sameSide ? annotation.endLine : startLine, startLine + MAX_MARKED_CODE_LINES - 1)
    return contents?.split('\n').slice(startLine - 1, endLine).join('\n') || null
  }

  private async ensureJevFileOrder(sessionId: string): Promise<JevFileOrderResponse> {
    const session = this.store.getSession(sessionId)
    const files = currentFilePathsFromPatch(session.patch)
    const branch = await repositoryBranch(session.repositoryRoot)
    const commitMessages = reviewCommitMessages(session)
    const fingerprint = jevFileOrderFingerprint({ files, branch, commitMessages })
    const requestKey = `${sessionId}:${fingerprint}`
    const inflight = this.jevFileOrderRequests.get(requestKey)
    if (inflight != null) return inflight
    const pending = this.computeJevFileOrder(
      session,
      files,
      branch,
      commitMessages,
      fingerprint,
    ).finally(() => {
      this.jevFileOrderRequests.delete(requestKey)
    })
    this.jevFileOrderRequests.set(requestKey, pending)
    return pending
  }

  private async computeJevFileOrder(
    session: ReviewSession,
    files: string[],
    branch: string | null,
    commitMessages: string[],
    fingerprint: string,
  ): Promise<JevFileOrderResponse> {
    if (session.jevFileOrder?.fingerprint === fingerprint) {
      console.log(`diff-review jev cache: ${JSON.stringify({ sessionId: session.id, files })}`)
      return { status: 'ready', order: session.jevFileOrder }
    }
    if (files.length <= 1) {
      const order: JevFileOrder = {
        paths: files,
        fingerprint,
        createdAt: new Date().toISOString(),
      }
      this.store.setJevFileOrder(session.id, order)
      this.emitSessionUpdate(session.id)
      return { status: 'ready', order }
    }
    if (typesafeApiKey() == null) {
      console.log(`diff-review jev skipped: ${JSON.stringify({ sessionId: session.id, reason: 'missing-api-key' })}`)
      return {
        status: 'unavailable',
        reason: 'missing-api-key',
        message: JEV_FILE_ORDER_API_KEY_HINT,
      }
    }
    try {
      const paths = await rankFilesForReview({ files, branch, commitMessages })
      const order: JevFileOrder = {
        paths,
        fingerprint,
        createdAt: new Date().toISOString(),
      }
      this.store.setJevFileOrder(session.id, order)
      this.emitSessionUpdate(session.id)
      return { status: 'ready', order }
    } catch (error) {
      console.error(`diff-review jev failed: ${JSON.stringify({
        sessionId: session.id,
        message: errorMessage(error),
      })}`)
      return {
        status: 'unavailable',
        reason: 'failed',
        message: JEV_FILE_ORDER_FAILED_HINT,
      }
    }
  }

  private emitPiChat(
    sessionId: string,
    overlay: PiChatEvent['overlay'],
    transcriptRevision: string,
  ): void {
    const event: PiChatEvent = { type: 'pi-chat', sessionId, overlay, transcriptRevision }
    this.events.emit('pi-chat', event)
  }

  private async serveAvatar(response: ServerResponse, source: string): Promise<void> {
    let sourceUrl: URL
    try {
      sourceUrl = new URL(source)
    } catch {
      throw new AppError('INVALID_AVATAR_URL', 'Avatar URL is invalid')
    }
    if (sourceUrl.protocol !== 'https:') {
      throw new AppError('INVALID_AVATAR_URL', 'Avatar URL must use HTTPS')
    }

    let avatar = this.avatars.get(source)
    if (avatar == null) {
      avatar = fetchAvatar(sourceUrl)
      this.avatars.set(source, avatar)
      void avatar.catch(() => this.avatars.delete(source))
    }
    const cached = await avatar
    response.writeHead(200, {
      'Content-Type': cached.contentType,
      'Content-Security-Policy': "sandbox; default-src 'none'",
      'Cache-Control': 'private, no-store',
    })
    response.end(cached.body)
  }

  private async serveGitHubAttachment(response: ServerResponse, source: string): Promise<void> {
    const sourceUrl = parseGitHubAttachmentUrl(source)
    let attachment = this.githubAttachments.get(source)
    if (attachment == null) {
      attachment = fetchGitHubAttachment(sourceUrl)
      this.githubAttachments.set(source, attachment)
      void attachment.catch(() => this.githubAttachments.delete(source))
    }
    const cached = await attachment
    response.writeHead(200, {
      'Content-Type': cached.contentType,
      'Content-Length': cached.body.byteLength,
      'Content-Security-Policy': "sandbox; default-src 'none'",
      'Cache-Control': 'private, no-store',
    })
    response.end(cached.body)
  }

  private resolveOpenPullRequestSession(
    currentSession: ReviewSession,
    revisionId: string | null | undefined,
  ): ReviewSession {
    if (revisionId == null || revisionId === currentSession.id) return currentSession
    try {
      return selectOpenPullRequestSession(currentSession, this.store.getSession(revisionId))
    } catch (error) {
      if (!(error instanceof AppError) || error.code !== 'SESSION_NOT_FOUND') throw error
    }
    return currentSession
  }

  private async isStale(session: ReviewSession): Promise<boolean> {
    const resolved = this.store.getResolvedReview(session.id)
    const live = await computeReviewFingerprint(session.repositoryRoot, session.target)
    // PR fingerprints are `pr:<n>` and skip GitHub on poll. Legacy PR sessions
    // stored no fingerprint, so the range SHA fallback always looked stale.
    const stored = session.target.kind === 'pr'
      ? (resolved.fingerprint ?? live)
      : storedReviewFingerprint(resolved)
    return stored != null && live !== stored
  }

  private async openReview(root: string, target: ReviewTarget, ignoreWhitespace: boolean): Promise<ReviewSession> {
    const resolved = await resolveTarget(root, target, ignoreWhitespace)
    const session = this.createOrReuseSession(root, target, resolved, ignoreWhitespace)
    this.emitSessionUpdate(session.id)
    return session
  }

  /** Follows the review's target: a new SHA pair opens or reuses that revision. */
  private refreshReview(session: ReviewSession): Promise<ReviewSession> {
    return this.openReview(session.repositoryRoot, session.target, session.ignoreWhitespace)
  }

  private createOrReuseSession(
    root: string,
    target: ReviewTarget,
    resolved: Awaited<ReturnType<typeof resolveTarget>>,
    ignoreWhitespace: boolean,
  ): ReviewSession {
    // An automatic review must keep its own target, or reopening it would no longer choose again.
    if (
      target.kind !== 'auto' &&
      resolved.oldSnapshot.kind === 'commit' &&
      resolved.newSnapshot.kind === 'commit'
    ) {
      const existing = target.kind === 'pr'
        ? this.store.findPullRequestRevision(
          root,
          target.number,
          resolved.oldSnapshot.id,
          resolved.newSnapshot.id,
        )
        : this.store.findLocalRevision(
          root,
          resolved.oldSnapshot.id,
          resolved.newSnapshot.id,
        )
      if (existing != null) {
        if (target.kind === 'pr') return existing
        return this.store.updateResolvedReview(
          existing.id,
          resolved,
          resolved.commits.at(0)?.oid ?? null,
          resolved.commits.at(-1)?.oid ?? null,
          resolved.commits,
          ignoreWhitespace,
        )
      }
    }
    return this.store.createSession(
      root,
      path.basename(root),
      target,
      resolved,
      ignoreWhitespace,
    )
  }

  private async serveClient(request: IncomingMessage, response: ServerResponse, pathname: string): Promise<void> {
    if (this.clientDirectory == null) {
      sendJson(response, 503, {
        error: {
          code: 'CLIENT_NOT_BUILT',
          message: 'Browser client is not built. Run npm run dev or npm run build.',
        },
      })
      return
    }

    await serveStaticClient(request, response, this.clientDirectory, pathname)
  }

  private sendError(response: ServerResponse, error: unknown): void {
    if (response.headersSent) {
      response.end()
      return
    }
    const appError =
      error instanceof AppError
        ? error
        : new AppError('INTERNAL_ERROR', errorMessage(error), 500)
    const body: ApiErrorShape = {
      error: {
        code: appError.code,
        message: appError.message,
        details: appError.details,
      },
    }
    sendJson(response, appError.status, body)
  }
}


async function repositoryBranch(repositoryRoot: string): Promise<string | null> {
  try {
    return (await getRepositoryInfo(repositoryRoot)).branch
  } catch {
    return null
  }
}

function parseCreateSessionInput(value: unknown): CreateSessionInput {
  const object = expectObject(value)
  const repositoryPath = expectString(object.repositoryPath, 'repositoryPath')
  return { repositoryPath, target: parseTarget(object.target) }
}

function parseFileDiffRequest(value: unknown): FileDiffRequest {
  const object = expectObject(value)
  const file = expectString(object.file, 'file')
  if (!path.isAbsolute(file) || file.includes('\0')) throw new AppError('INVALID_INPUT', 'file must be an absolute path')
  let lines: FileDiffRequest['lines'] = null
  if (object.lines != null) {
    const { start, end } = expectObject(object.lines)
    if (typeof start !== 'number' || typeof end !== 'number' || !Number.isInteger(start) || !Number.isInteger(end) || start < 1 || end < start) {
      throw new AppError('INVALID_INPUT', 'lines must be an ascending range of line numbers')
    }
    lines = { start, end }
  }
  return {
    file,
    lines,
    revision: object.revision == null ? null : expectString(object.revision, 'revision'),
    currentSessionId: object.currentSessionId == null ? null : expectString(object.currentSessionId, 'currentSessionId'),
  }
}

function parsePullRequestListView(value: string): PullRequestListView {
  if (value === 'open' || value === 'additional-review' || value === 'merged') return value
  throw new AppError('INVALID_INPUT', `Unknown pull request list view: ${value}`)
}

function parseOpenPullRequestInput(value: unknown): OpenPullRequestInput {
  const object = expectObject(value)
  const revisionId = object.revisionId
  if (revisionId != null && typeof revisionId !== 'string') {
    throw new AppError('INVALID_INPUT', 'revisionId must be a string or null')
  }
  return {
    repositoryPath: expectString(object.repositoryPath, 'repositoryPath'),
    revisionId: revisionId as string | null | undefined,
  }
}

function parseUpdatePullRequestLabelInput(value: unknown): UpdatePullRequestLabelInput {
  const object = expectObject(value)
  return { repositoryPath: expectString(object.repositoryPath, 'repositoryPath') }
}

function parseUpdatePullRequestReviewerInput(value: unknown): UpdatePullRequestReviewerInput {
  const object = expectObject(value)
  const kind = object.kind
  if (kind !== 'user' && kind !== 'team') throw new AppError('INVALID_INPUT', 'kind must be user or team')
  return {
    repositoryPath: expectString(object.repositoryPath, 'repositoryPath'),
    login: expectTrimmedString(object.login, 'login'),
    kind,
  }
}

function parseAddPullRequestCommentInput(value: unknown): AddPullRequestCommentInput {
  const object = expectObject(value)
  const replyToId = object.replyToId
  if (replyToId != null && typeof replyToId !== 'string') {
    throw new AppError('INVALID_INPUT', 'replyToId must be a string or null')
  }
  return {
    repositoryPath: expectString(object.repositoryPath, 'repositoryPath'),
    body: expectTrimmedString(object.body, 'body'),
    replyToId: replyToId == null || replyToId === '' ? null : replyToId,
  }
}

function parseSubmitPullRequestReviewInput(value: unknown): SubmitPullRequestReviewInput {
  const object = expectObject(value)
  const event = expectString(object.event, 'event')
  if (event !== 'APPROVE' && event !== 'COMMENT' && event !== 'REQUEST_CHANGES') {
    throw new AppError('INVALID_INPUT', 'event must be APPROVE, COMMENT, or REQUEST_CHANGES')
  }
  if (typeof object.body !== 'string') {
    throw new AppError('INVALID_INPUT', 'body must be a string')
  }
  return {
    repositoryPath: expectString(object.repositoryPath, 'repositoryPath'),
    event,
    sessionId: expectTrimmedString(object.sessionId, 'sessionId'),
    body: object.body.trim(),
  }
}

function parseSquashMergePullRequestInput(value: unknown): SquashMergePullRequestInput {
  const object = expectObject(value)
  return {
    repositoryPath: expectString(object.repositoryPath, 'repositoryPath'),
    expectedHeadOid: expectTrimmedString(object.expectedHeadOid, 'expectedHeadOid'),
    markReady: object.markReady === undefined ? false : expectBoolean(object.markReady, 'markReady'),
  }
}

function parseUpdatePullRequestDraftInput(value: unknown): UpdatePullRequestDraftInput {
  const object = expectObject(value)
  return {
    repositoryPath: expectString(object.repositoryPath, 'repositoryPath'),
    isDraft: expectBoolean(object.isDraft, 'isDraft'),
  }
}

export function parseUpdatePullRequestInput(value: unknown): UpdatePullRequestInput {
  const object = expectObject(value)
  const input: UpdatePullRequestInput = {
    repositoryPath: expectString(object.repositoryPath, 'repositoryPath'),
  }
  if (object.title !== undefined) input.title = expectTrimmedString(object.title, 'title')
  if (object.body !== undefined) {
    if (typeof object.body !== 'string') {
      throw new AppError('INVALID_INPUT', 'body must be a string')
    }
    input.body = object.body
  }
  if (input.title === undefined && input.body === undefined) {
    throw new AppError('INVALID_INPUT', 'Update must include a title or body')
  }
  return input
}

function parseSendPiChatInput(value: unknown): SendPiChatInput {
  const object = expectObject(value)
  if (typeof object.message !== 'string') {
    throw new AppError('INVALID_INPUT', 'message must be a string')
  }
  if (object.explain != null && typeof object.explain !== 'boolean') {
    throw new AppError('INVALID_INPUT', 'explain must be a boolean')
  }
  return {
    message: object.message.trim(),
    explain: object.explain === true ? true : undefined,
    model: parseOptionalPiChatModel(object),
  }
}

function parsePiChatModelSettings(value: unknown): PiChatModelChoice | null {
  const object = expectObject(value)
  if (!('model' in object)) {
    throw new AppError('INVALID_INPUT', 'model is required')
  }
  if (object.model == null) return null
  const model = parsePiChatModelChoice(object.model)
  if (model == null) throw new AppError('INVALID_INPUT', 'Unknown Pi chat model')
  return model
}

function parseOptionalPiChatModel(
  object: Record<string, unknown>,
): PiChatModelChoice | null | undefined {
  if (!('model' in object)) return undefined
  if (object.model == null) return null
  const model = parsePiChatModelChoice(object.model)
  if (model == null) throw new AppError('INVALID_INPUT', 'Unknown Pi chat model')
  return model
}

async function resolvePullRequestCommitSelection(
  session: ReviewSession,
  start: string,
  end: string,
  startIndex: number,
  isFullRange: boolean,
): Promise<Awaited<ReturnType<typeof resolvePinnedCommitDiff>>> {
  if (session.revisionBaseOid == null || session.revisionHeadOid == null) {
    throw new AppError(
      'INVALID_PULL_REQUEST_REVISION',
      'This pull request revision is missing pinned snapshot bounds',
    )
  }
  if (isFullRange) {
    return resolvePinnedCommitDiff(
      session.repositoryRoot,
      session.revisionBaseOid,
      session.revisionHeadOid,
      session.ignoreWhitespace,
    )
  }
  if (startIndex === 0) {
    return resolvePinnedCommitDiff(
      session.repositoryRoot,
      session.revisionBaseOid,
      end,
      session.ignoreWhitespace,
    )
  }
  return resolveCommitSpan(
    session.repositoryRoot,
    start,
    end,
    session.ignoreWhitespace,
  )
}

function assertReviewCommentAllowed(
  session: ReviewSession,
  source: 'user' | 'agent',
  endSide: DiffSide | null | undefined,
): void {
  if (source !== 'user' || session.target.kind !== 'pr' || endSide != null) {
    throw new AppError(
      'INVALID_REVIEW_COMMENT',
      'Review comments must be user comments on one side of a pull request diff',
    )
  }
  if (!sessionUsesFullCommitRange(session)) {
    throw new AppError(
      'INVALID_REVIEW_COMMENT',
      'Review comments can only be added on the full pull request revision',
    )
  }
}

/**
 * The comparison an open review already shows. Changing its commit selection or whitespace must not
 * choose an automatic target again under the same commit list; freshness reports that change.
 */
async function resolveOpenTarget(session: ReviewSession, ignoreWhitespace: boolean) {
  const resolved = await resolveTarget(session.repositoryRoot, shownTarget(session), ignoreWhitespace)
  return session.target.kind === 'auto'
    ? { ...resolved, effectiveTarget: shownTarget(session), fingerprint: `auto:${resolved.fingerprint}` }
    : resolved
}

function parseTarget(value: unknown): ReviewTarget {
  const object = expectObject(value)
  const kind = expectString(object.kind, 'target.kind')
  switch (kind) {
    case 'auto':
    case 'stack-worktree': {
      return {
        kind,
        ...(object.parent === undefined ? {} : { parent: expectString(object.parent, 'target.parent') }),
        ...(object.branch === undefined ? {} : { branch: expectString(object.branch, 'target.branch') }),
      }
    }
    case 'worktree':
    case 'branch-worktree':
    case 'unstaged':
    case 'staged':
      return { kind }
    case 'range':
      return { kind, expression: expectString(object.expression, 'target.expression') }
    case 'pr': {
      const number = Number(object.number)
      if (!Number.isInteger(number) || number <= 0) {
        throw new AppError('INVALID_INPUT', 'target.number must be a positive integer')
      }
      return { kind, number }
    }
    default:
      throw new AppError('INVALID_INPUT', `Unknown target kind: ${kind}`)
  }
}

function parseSelectionInput(value: unknown): { start: string; end: string } {
  const object = expectObject(value)
  return {
    start: expectString(object.start, 'start'),
    end: expectString(object.end, 'end'),
  }
}

function parseWhitespaceInput(value: unknown): { ignoreWhitespace: boolean } {
  const object = expectObject(value)
  if (typeof object.ignoreWhitespace !== 'boolean') {
    throw new AppError('INVALID_INPUT', 'ignoreWhitespace must be a boolean')
  }
  return { ignoreWhitespace: object.ignoreWhitespace }
}

function rejectImportance(object: Record<string, unknown>): void {
  if (Object.hasOwn(object, 'importance')) throw new AppError('INVALID_INPUT', 'importance is no longer writable')
}

function parseAnnotationInput(value: unknown): AddAnnotationInput {
  const object = expectObject(value)
  rejectImportance(object)
  const side = expectString(object.side, 'side')
  if (side !== 'old' && side !== 'new') {
    throw new AppError('INVALID_INPUT', 'side must be old or new')
  }
  const parsedEndSide = object.endSide == null
    ? undefined
    : expectString(object.endSide, 'endSide')
  if (parsedEndSide != null && parsedEndSide !== 'old' && parsedEndSide !== 'new') {
    throw new AppError('INVALID_INPUT', 'endSide must be old or new')
  }
  const endSide = parsedEndSide === side ? undefined : parsedEndSide
  const startLine = Number(object.startLine)
  const endLine = Number(object.endLine)
  if (
    !Number.isInteger(startLine) ||
    !Number.isInteger(endLine) ||
    startLine <= 0 ||
    endLine <= 0 ||
    (endSide == null && endLine < startLine)
  ) {
    throw new AppError(
      'INVALID_INPUT',
      'Line range must contain positive integers and same-side ranges must be ascending',
    )
  }
  const comment = object.comment == null ? undefined : expectString(object.comment, 'comment').trim()
  if (!comment) throw new AppError('INVALID_INPUT', 'comment is required')
  const source = object.source === 'agent' ? 'agent' : 'user'
  const intent = object.intent == null ? 'annotation' : expectString(object.intent, 'intent')
  if (intent !== 'annotation' && intent !== 'review-comment') {
    throw new AppError('INVALID_INPUT', 'intent must be annotation or review-comment')
  }
  return {
    shortIdPrefix: object.shortIdPrefix == null ? undefined : expectString(object.shortIdPrefix, 'shortIdPrefix'),
    filePath: expectString(object.filePath, 'filePath'),
    side,
    startLine,
    endSide,
    endLine,
    comment,
    sectionPrefix: object.sectionPrefix == null ? undefined : expectString(object.sectionPrefix, 'sectionPrefix'),
    source,
    intent,
    replyToId: object.replyToId == null ? undefined : expectString(object.replyToId, 'replyToId'),
  }
}

function parseSentToChatInput(value: unknown): SentToChatInput {
  const object = expectObject(value)
  const items = (field: 'annotations' | 'globalComments') => {
    const list = object[field]
    if (!Array.isArray(list)) throw new AppError('INVALID_INPUT', `${field} must be an array`)
    return list.map((entry) => {
      const item = expectObject(entry)
      return { id: expectString(item.id, 'id'), comment: expectString(item.comment, 'comment') }
    })
  }
  return { annotations: items('annotations'), globalComments: items('globalComments') }
}

function parseArchiveInput(value: unknown): { archived: boolean } {
  const object = expectObject(value)
  if (typeof object.archived !== 'boolean') {
    throw new AppError('INVALID_INPUT', 'archived must be a boolean')
  }
  return { archived: object.archived }
}

function parseCommentInput(value: unknown): { comment: string } {
  const object = expectObject(value)
  const comment = expectString(object.comment, 'comment').trim()
  if (!comment) throw new AppError('INVALID_INPUT', 'comment must not be empty')
  return { comment }
}

function parseGlobalCommentInput(value: unknown): { comment: string; source: 'user' | 'agent' } {
  rejectImportance(expectObject(value))
  const { comment } = parseCommentInput(value)
  const object = expectObject(value)
  const source = object.source === 'agent' ? 'agent' : 'user'
  return { comment, source }
}


function parseAnnotationUpdateInput(value: unknown): UpdateAnnotationInput {
  rejectImportance(expectObject(value))
  const { comment } = parseCommentInput(value)
  const object = expectObject(value)
  if (object.intent == null) return { comment }
  const intent = expectString(object.intent, 'intent')
  if (intent !== 'annotation' && intent !== 'review-comment') {
    throw new AppError('INVALID_INPUT', 'intent must be annotation or review-comment')
  }
  return { comment, intent }
}

function parseAnnotationViewedInput(value: unknown): { viewed: boolean } {
  const object = expectObject(value)
  if (typeof object.viewed !== 'boolean') {
    throw new AppError('INVALID_INPUT', 'viewed must be a boolean')
  }
  return { viewed: object.viewed }
}

function parseViewedFileInput(value: unknown): { filePath: string; viewed: boolean } {
  const object = expectObject(value)
  if (typeof object.viewed !== 'boolean') {
    throw new AppError('INVALID_INPUT', 'viewed must be a boolean')
  }
  return { filePath: expectString(object.filePath, 'filePath'), viewed: object.viewed }
}

function parseFileInput(value: unknown): { filePath: string } {
  const object = expectObject(value)
  return { filePath: expectString(object.filePath, 'filePath') }
}

function parseOpenEditorInput(value: unknown): {
  filePath: string
  line: number
  editor: EditorId
} {
  const object = expectObject(value)
  const editor = parseEditorId(object.editor)
  if (editor == null) {
    throw new AppError('INVALID_INPUT', `editor must be one of: ${editorIdList()}`)
  }
  const line = Number(object.line)
  if (!Number.isInteger(line) || line <= 0) {
    throw new AppError('INVALID_INPUT', 'line must be a positive integer')
  }
  return { filePath: expectString(object.filePath, 'filePath'), line, editor }
}

async function readJson(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request) {
    const buffer = Buffer.from(chunk)
    size += buffer.length
    if (size > JSON_BODY_LIMIT) throw new AppError('BODY_TOO_LARGE', 'JSON body exceeds 2 MiB', 413)
    chunks.push(buffer)
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown
  } catch {
    throw new AppError('INVALID_JSON', 'Request body must be valid JSON')
  }
}


function expectObject(value: unknown): Record<string, unknown> {
  if (value == null || typeof value !== 'object' || Array.isArray(value)) {
    throw new AppError('INVALID_INPUT', 'Expected a JSON object')
  }
  return value as Record<string, unknown>
}

function expectString(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new AppError('INVALID_INPUT', `${field} must be a non-empty string`)
  }
  return value
}

function expectBoolean(value: unknown, field: string): boolean {
  if (typeof value !== 'boolean') {
    throw new AppError('INVALID_INPUT', `${field} must be a boolean`)
  }
  return value
}

function expectTrimmedString(value: unknown, field: string): string {
  const result = expectString(value, field).trim()
  if (!result) throw new AppError('INVALID_INPUT', `${field} must not be empty`)
  return result
}

function requiredQuery(url: URL, name: string): string {
  const value = url.searchParams.get(name)
  if (!value) throw new AppError('INVALID_INPUT', `Missing query parameter: ${name}`)
  return value
}

function setCommonHeaders(response: ServerResponse): void {
  response.setHeader('X-Content-Type-Options', 'nosniff')
}

function sendJson(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
  response.end(JSON.stringify(body))
}

async function fetchAvatar(url: URL): Promise<CachedMedia> {
  const response = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(8_000) })
  if (!response.ok) {
    throw new AppError('AVATAR_FETCH_FAILED', `Avatar request failed with ${response.status}`, 502)
  }
  const contentType = response.headers.get('content-type')?.split(';', 1)[0] ?? ''
  if (!contentType.startsWith('image/')) {
    throw new AppError('AVATAR_FETCH_FAILED', 'Avatar response was not an image', 502)
  }
  const contentLength = Number(response.headers.get('content-length'))
  if (Number.isFinite(contentLength) && contentLength > AVATAR_BODY_LIMIT) {
    throw new AppError('AVATAR_TOO_LARGE', 'Avatar exceeds 5 MiB', 502)
  }
  const body = new Uint8Array(await response.arrayBuffer())
  if (body.byteLength > AVATAR_BODY_LIMIT) {
    throw new AppError('AVATAR_TOO_LARGE', 'Avatar exceeds 5 MiB', 502)
  }
  return { body, contentType }
}

export function parseGitHubAttachmentUrl(source: string): URL {
  let url: URL
  try {
    url = new URL(source)
  } catch {
    throw new AppError('INVALID_GITHUB_ATTACHMENT_URL', 'GitHub attachment URL is invalid')
  }
  const allowed =
    url.protocol === 'https:' &&
    ((url.hostname === 'github.com' && url.pathname.startsWith('/user-attachments/')) ||
      url.hostname === 'private-user-images.githubusercontent.com' ||
      url.hostname === 'user-images.githubusercontent.com')
  if (!allowed) {
    throw new AppError('INVALID_GITHUB_ATTACHMENT_URL', 'URL is not a GitHub issue attachment')
  }
  return url
}

async function fetchGitHubAttachment(url: URL): Promise<CachedMedia> {
  const token = url.hostname === 'github.com' ? await getGitHubToken() : null
  let currentUrl = url
  let response: Response | null = null
  for (let redirect = 0; redirect <= 5; redirect += 1) {
    response = await fetch(currentUrl, {
      redirect: 'manual',
      signal: AbortSignal.timeout(8_000),
      headers: {
        Accept: 'image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8',
        ...(redirect === 0 && token != null ? { Authorization: `Bearer ${token}` } : {}),
      },
    })
    if (![301, 302, 303, 307, 308].includes(response.status)) break
    const location = response.headers.get('location')
    if (location == null) {
      throw new AppError(
        'GITHUB_ATTACHMENT_FETCH_FAILED',
        'GitHub attachment redirect had no location',
        502,
      )
    }
    currentUrl = new URL(location, currentUrl)
    if (currentUrl.protocol !== 'https:') {
      throw new AppError(
        'GITHUB_ATTACHMENT_FETCH_FAILED',
        'GitHub attachment redirected to an unsafe URL',
        502,
      )
    }
    response = null
  }
  if (response == null) {
    throw new AppError(
      'GITHUB_ATTACHMENT_FETCH_FAILED',
      'GitHub attachment redirected too many times',
      502,
    )
  }
  if (!response.ok) {
    throw new AppError(
      'GITHUB_ATTACHMENT_FETCH_FAILED',
      `GitHub attachment request failed with ${response.status}`,
      502,
    )
  }
  const contentType = response.headers.get('content-type')?.split(';', 1)[0] ?? ''
  if (!contentType.startsWith('image/') && !contentType.startsWith('video/')) {
    throw new AppError(
      'GITHUB_ATTACHMENT_FETCH_FAILED',
      'GitHub attachment was not an image or video',
      502,
    )
  }
  const contentLength = Number(response.headers.get('content-length'))
  if (Number.isFinite(contentLength) && contentLength > GITHUB_ATTACHMENT_BODY_LIMIT) {
    throw new AppError('GITHUB_ATTACHMENT_TOO_LARGE', 'GitHub attachment exceeds 100 MiB', 502)
  }
  const body = new Uint8Array(await response.arrayBuffer())
  if (body.byteLength > GITHUB_ATTACHMENT_BODY_LIMIT) {
    throw new AppError('GITHUB_ATTACHMENT_TOO_LARGE', 'GitHub attachment exceeds 100 MiB', 502)
  }
  return { body, contentType }
}
