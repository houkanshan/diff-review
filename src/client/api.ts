import type { DictationStatus } from '../shared/dictation'
import type { EditorId } from '../shared/editor'
import type {
  AddAnnotationInput,
  UpdateAnnotationInput,
  AddPullRequestCommentInput,
  ApiErrorShape,
  CreateSessionInput,
  DifftasticAvailability,
  DifftasticFileDiff,
  GitHubLabel,
  GitHubReviewer,
  OpenPullRequestInput,
  PiChatModelChoice,
  PiChatModelSettings,
  PiChatPage,
  PiReviewStatus,
  PullRequestDetails,
  PullRequestListResponse,
  PullRequestListView,
  PullRequestRevision,
  PullRequestWorkspace,
  SquashMergePullRequestInput,
  SubmitPullRequestReviewInput,
  UpdatePullRequestDraftInput,
  UpdatePullRequestInput,
  UpdatePullRequestLabelInput,
  UpdatePullRequestReviewerInput,
  JevFileOrderResponse,
  RepositoryInfo,
  RepositoryStack,
  ReviewSession,
  SessionFreshness,
  SessionAnnotation,
  SessionGlobalComment,
} from '../shared/types'
import { authenticatedFetch } from './auth'
import { limitHeavyRequest } from './limitConcurrency'
export class ClientError extends Error {
  constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message)
  }
}

const BOOTSTRAP_TIMEOUT_MS = 20_000
const GITHUB_READ_TIMEOUT_MS = 25_000
const GITHUB_OPEN_TIMEOUT_MS = 60_000

export function getSession(id: string): Promise<ReviewSession> {
  return request(`/api/sessions/${encodeURIComponent(id)}`, { timeoutMs: BOOTSTRAP_TIMEOUT_MS })
}

export function getSessions(repositoryPath?: string): Promise<ReviewSession[]> {
  const query = repositoryPath == null
    ? ''
    : `?repositoryPath=${encodeURIComponent(repositoryPath)}`
  return request(`/api/sessions${query}`, { timeoutMs: BOOTSTRAP_TIMEOUT_MS })
}

export function getRepositoryInfo(repositoryPath: string): Promise<RepositoryInfo> {
  return request(`/api/repository?path=${encodeURIComponent(repositoryPath)}`, {
    timeoutMs: BOOTSTRAP_TIMEOUT_MS,
  })
}

export async function getRepositoryStack(
  repositoryPath: string,
  hint: { parent?: string; branch?: string },
): Promise<RepositoryStack | null> {
  const query = new URLSearchParams({ path: repositoryPath, ...hint })
  const { stack } = await request<{ stack: RepositoryStack | null }>(`/api/repository/stack?${query}`, {
    timeoutMs: BOOTSTRAP_TIMEOUT_MS,
  })
  return stack
}

export function getPullRequests(
  repositoryPath: string,
  view: PullRequestListView,
  options?: { fresh?: boolean; after?: string },
): Promise<PullRequestListResponse> {
  const fresh = options?.fresh === true ? '&fresh=1' : ''
  const after = options?.after == null || options.after === ''
    ? ''
    : `&after=${encodeURIComponent(options.after)}`
  return request(
    `/api/pull-requests?repositoryPath=${encodeURIComponent(repositoryPath)}&view=${view}${fresh}${after}`,
    { timeoutMs: GITHUB_READ_TIMEOUT_MS },
  )
}

export function getPullRequest(
  number: number,
  repositoryPath: string,
  options?: { fresh?: boolean },
): Promise<PullRequestDetails> {
  const fresh = options?.fresh === true ? '&fresh=1' : ''
  return request(
    `/api/pull-requests/${number}?repositoryPath=${encodeURIComponent(repositoryPath)}${fresh}`,
    { timeoutMs: GITHUB_READ_TIMEOUT_MS },
  )
}

export function openPullRequest(
  number: number,
  input: OpenPullRequestInput,
): Promise<PullRequestWorkspace> {
  return request(`/api/pull-requests/${number}/open`, {
    method: 'POST',
    body: JSON.stringify(input),
    timeoutMs: GITHUB_OPEN_TIMEOUT_MS,
  })
}

export function getRepositoryLabels(repositoryPath: string): Promise<GitHubLabel[]> {
  return request(`/api/labels?repositoryPath=${encodeURIComponent(repositoryPath)}`, {
    timeoutMs: GITHUB_OPEN_TIMEOUT_MS,
  })
}

export function getReviewerCandidates(repositoryPath: string, search: string): Promise<GitHubReviewer[]> {
  const query = new URLSearchParams({ repositoryPath, search })
  return request(`/api/reviewer-candidates?${query}`, { timeoutMs: GITHUB_OPEN_TIMEOUT_MS })
}

export function setPullRequestReviewer(
  number: number,
  requested: boolean,
  input: UpdatePullRequestReviewerInput,
): Promise<void> {
  return request(
    `/api/pull-requests/${number}/reviewers`,
    { method: requested ? 'POST' : 'DELETE', body: JSON.stringify(input) },
  )
}

export function addPullRequestLabel(
  number: number,
  label: string,
  input: UpdatePullRequestLabelInput,
): Promise<void> {
  return request(
    `/api/pull-requests/${number}/labels/${encodeURIComponent(label)}`,
    { method: 'POST', body: JSON.stringify(input) },
  )
}

export function removePullRequestLabel(
  number: number,
  label: string,
  input: UpdatePullRequestLabelInput,
): Promise<void> {
  return request(
    `/api/pull-requests/${number}/labels/${encodeURIComponent(label)}`,
    { method: 'DELETE', body: JSON.stringify(input) },
  )
}

export function addPullRequestComment(
  number: number,
  input: AddPullRequestCommentInput,
): Promise<void> {
  return request(`/api/pull-requests/${number}/comments`, {
    method: 'POST',
    body: JSON.stringify(input),
  })
}

export function submitPullRequestReview(
  number: number,
  input: SubmitPullRequestReviewInput,
): Promise<void> {
  return request(`/api/pull-requests/${number}/reviews`, {
    method: 'POST',
    body: JSON.stringify(input),
  })
}

export function squashMergePullRequest(
  number: number,
  input: SquashMergePullRequestInput,
): Promise<void> {
  return request(`/api/pull-requests/${number}/merge`, {
    method: 'POST',
    body: JSON.stringify(input),
  })
}

export function setPullRequestDraft(
  number: number,
  input: UpdatePullRequestDraftInput,
): Promise<void> {
  return request(`/api/pull-requests/${number}/draft`, {
    method: 'POST',
    body: JSON.stringify(input),
  })
}

export function updatePullRequest(
  number: number,
  input: UpdatePullRequestInput,
): Promise<void> {
  return request(`/api/pull-requests/${number}/update`, {
    method: 'POST',
    body: JSON.stringify(input),
  })
}

export function getPullRequestRevisions(
  repositoryPath: string,
  number: number,
): Promise<PullRequestRevision[]> {
  return request(
    `/api/pull-requests/${number}/revisions?repositoryPath=${encodeURIComponent(repositoryPath)}`,
    { timeoutMs: GITHUB_READ_TIMEOUT_MS },
  )
}

export function createSession(input: CreateSessionInput): Promise<ReviewSession> {
  return request('/api/sessions', {
    method: 'POST',
    body: JSON.stringify(input),
  })
}

export function refreshSession(id: string): Promise<ReviewSession> {
  return request(`/api/sessions/${encodeURIComponent(id)}/refresh`, { method: 'POST' })
}

export function requestJevFileOrder(id: string): Promise<JevFileOrderResponse> {
  return request(`/api/sessions/${encodeURIComponent(id)}/file-order`, {
    method: 'POST',
    timeoutMs: 60_000,
  })
}

export function getSessionFreshness(id: string): Promise<SessionFreshness> {
  return request(`/api/sessions/${encodeURIComponent(id)}/freshness`)
}

export function getPiReviewStatus(id: string): Promise<PiReviewStatus> {
  return request(`/api/sessions/${encodeURIComponent(id)}/pi-review`)
}

export function getPiChat(
  id: string,
  input: { before?: string | null; limit?: number } = {},
): Promise<PiChatPage> {
  const query = new URLSearchParams()
  if (input.before) query.set('before', input.before)
  if (input.limit != null) query.set('limit', String(input.limit))
  const suffix = query.size > 0 ? `?${query}` : ''
  return request(`/api/sessions/${encodeURIComponent(id)}/pi-chat${suffix}`)
}

export function sendPiChat(
  id: string,
  message: string,
  explain = false,
  model?: PiChatModelChoice | null,
): Promise<PiChatPage> {
  return request(`/api/sessions/${encodeURIComponent(id)}/pi-chat`, {
    method: 'POST',
    body: JSON.stringify({
      message,
      explain: explain || undefined,
      ...(model === undefined ? {} : { model }),
    }),
    timeoutMs: 60_000,
  })
}

export function setPiChatModel(
  id: string,
  model: PiChatModelChoice | null,
): Promise<PiChatModelSettings> {
  return request(`/api/sessions/${encodeURIComponent(id)}/pi-chat/model`, {
    method: 'PUT',
    body: JSON.stringify({ model }),
  })
}

export function selectCommits(
  id: string,
  start: string,
  end: string,
): Promise<ReviewSession> {
  return request(`/api/sessions/${encodeURIComponent(id)}/selection`, {
    method: 'POST',
    body: JSON.stringify({ start, end }),
  })
}

export function setIgnoreWhitespace(
  id: string,
  ignoreWhitespace: boolean,
): Promise<ReviewSession> {
  return request(`/api/sessions/${encodeURIComponent(id)}/whitespace`, {
    method: 'POST',
    body: JSON.stringify({ ignoreWhitespace }),
  })
}

export function openInEditor(
  id: string,
  input: { filePath: string; line: number; editor: EditorId },
): Promise<void> {
  return request(`/api/sessions/${encodeURIComponent(id)}/open-editor`, {
    method: 'POST',
    body: JSON.stringify(input),
  })
}

export function addAnnotation(
  id: string,
  input: AddAnnotationInput,
): Promise<SessionAnnotation> {
  return request(`/api/sessions/${encodeURIComponent(id)}/annotations`, {
    method: 'POST',
    body: JSON.stringify(input),
  })
}

export async function deleteAnnotation(id: string, annotationId: string): Promise<void> {
  await request(`/api/sessions/${encodeURIComponent(id)}/annotations/${annotationId}`, {
    method: 'DELETE',
  })
}

export function setAnnotationArchived(
  id: string,
  annotationId: string,
  archived: boolean,
): Promise<SessionAnnotation> {
  return request(
    `/api/sessions/${encodeURIComponent(id)}/annotations/${annotationId}/archive`,
    {
      method: 'POST',
      body: JSON.stringify({ archived }),
    },
  )
}

export function setAnnotationViewed(
  id: string,
  annotationId: string,
  viewed: boolean,
): Promise<ReviewSession> {
  return request(
    `/api/sessions/${encodeURIComponent(id)}/annotations/${annotationId}/viewed`,
    {
      method: 'POST',
      body: JSON.stringify({ viewed }),
    },
  )
}

export function updateAnnotationComment(
  id: string,
  annotationId: string,
  input: UpdateAnnotationInput,
): Promise<SessionAnnotation> {
  return request(`/api/sessions/${encodeURIComponent(id)}/annotations/${annotationId}`, {
    method: 'PATCH',
    body: JSON.stringify(input),
  })
}

export function addGlobalComment(
  id: string,
  comment: string,
): Promise<SessionGlobalComment> {
  return request(`/api/sessions/${encodeURIComponent(id)}/global-comments`, {
    method: 'POST',
    body: JSON.stringify({ comment, source: 'user' }),
  })
}

export function updateGlobalComment(
  id: string,
  commentId: string,
  comment: string,
): Promise<SessionGlobalComment> {
  return request(`/api/sessions/${encodeURIComponent(id)}/global-comments/${commentId}`, {
    method: 'PATCH',
    body: JSON.stringify({ comment }),
  })
}

export function setGlobalCommentArchived(
  id: string,
  commentId: string,
  archived: boolean,
): Promise<SessionGlobalComment> {
  return request(`/api/sessions/${encodeURIComponent(id)}/global-comments/${commentId}/archive`, {
    method: 'POST',
    body: JSON.stringify({ archived }),
  })
}

export function archiveAllAnnotations(id: string): Promise<ReviewSession> {
  return request(`/api/sessions/${encodeURIComponent(id)}/annotations/archive`, {
    method: 'POST',
  })
}

export function setFileViewed(
  id: string,
  filePath: string,
  viewed: boolean,
): Promise<ReviewSession> {
  return request(`/api/sessions/${encodeURIComponent(id)}/files/viewed`, {
    method: 'POST',
    body: JSON.stringify({ filePath, viewed }),
  })
}

export function stageFile(id: string, filePath: string): Promise<ReviewSession> {
  return request(`/api/sessions/${encodeURIComponent(id)}/files/stage`, {
    method: 'POST',
    body: JSON.stringify({ filePath }),
  })
}

export async function getFileContents(
  sessionId: string,
  filePath: string,
  side: 'old' | 'new',
): Promise<string | null> {
  const pair = await getFilePair(
    sessionId,
    side === 'old' ? filePath : null,
    side === 'new' ? filePath : null,
  )
  return side === 'old' ? pair.old : pair.new
}

export function getFilePair(
  sessionId: string,
  oldPath: string | null,
  newPath: string | null,
): Promise<{ old: string | null; new: string | null }> {
  const query = new URLSearchParams()
  if (oldPath != null) query.set('old', oldPath)
  if (newPath != null) query.set('new', newPath)
  return limitHeavyRequest(() => request(
    `/api/sessions/${encodeURIComponent(sessionId)}/file?${query}`,
  ))
}

export function getDifftasticAvailability(): Promise<DifftasticAvailability> {
  return request('/api/difftastic')
}

export function getDifftasticFile(
  sessionId: string,
  filePath: string,
): Promise<DifftasticFileDiff> {
  return limitHeavyRequest(() => request(
    `/api/sessions/${encodeURIComponent(sessionId)}/difftastic?path=${encodeURIComponent(filePath)}`,
  ))
}

export function getDictationStatus(): Promise<DictationStatus> {
  return request('/api/dictation')
}

export function transcribeRecording(audio: Blob, signal: AbortSignal): Promise<{ text: string }> {
  return request('/api/dictation', {
    method: 'POST', headers: { 'Content-Type': audio.type }, body: audio, signal,
  })
}

type RequestOptions = RequestInit & { timeoutMs?: number }

async function request<T>(pathname: string, init?: RequestOptions): Promise<T> {
  const { timeoutMs, ...fetchInit } = init ?? {}
  const response = await authenticatedFetch(pathname, {
    ...fetchInit,
    signal: fetchInit.signal ?? (timeoutMs == null ? undefined : AbortSignal.timeout(timeoutMs)),
    headers: { 'Content-Type': 'application/json', ...fetchInit.headers },
  }).catch((error: unknown) => {
    if (error instanceof DOMException && error.name === 'TimeoutError') {
      throw new ClientError('REQUEST_TIMEOUT', 'Request timed out')
    }
    throw error
  })
  if (response.status === 204) return undefined as T
  const body = (await response.json()) as T | ApiErrorShape
  if (!response.ok) {
    const error = body as ApiErrorShape
    throw new ClientError(
      error.error?.code ?? 'REQUEST_FAILED',
      error.error?.message ?? `Request failed with ${response.status}`,
    )
  }
  return body as T
}
