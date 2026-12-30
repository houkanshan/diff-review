export type DiffSide = 'old' | 'new'
export type DiffRenderer = 'pierre' | 'difftastic'
export type DifftasticFileStatus = 'unchanged' | 'changed' | 'created' | 'deleted'
export type DifftasticLineKind = 'context' | 'delete' | 'insert' | 'change'
export type DifftasticHighlight =
  | 'delimiter'
  | 'normal'
  | 'string'
  | 'type'
  | 'comment'
  | 'keyword'
  | 'tree_sitter_error'

export interface DifftasticAvailability {
  available: boolean
  version: string | null
  installHint: string
}

export interface DifftasticSpan {
  start: number
  end: number
  content: string
  highlight: DifftasticHighlight
}

export interface DifftasticHunkLine {
  kind: DifftasticLineKind
  oldLine: number | null
  newLine: number | null
  oldText: string | null
  newText: string | null
  oldSpans: DifftasticSpan[]
  newSpans: DifftasticSpan[]
}

export interface DifftasticHunk {
  lines: DifftasticHunkLine[]
}

export interface DifftasticFileDiff {
  path: string
  language: string
  status: DifftasticFileStatus
  hunks: DifftasticHunk[]
}

export type AnnotationIntent = 'annotation' | 'review-comment'


export type ReviewTarget =
  /** Chosen again on every refresh: the stack layer, else local changes, else the branch's commits. */
  | { kind: 'auto'; parent?: string; branch?: string }
  /** From the commit where a stacked branch left its parent to the working tree. */
  | { kind: 'stack-worktree'; parent?: string; branch?: string }
  | { kind: 'worktree' }
  | { kind: 'branch-worktree' }
  | { kind: 'unstaged' }
  | { kind: 'staged' }
  | { kind: 'range'; expression: string }
  | { kind: 'pr'; number: number }

export function targetSupportsStaging(target: ReviewTarget): boolean {
  switch (target.kind) {
    case 'worktree':
    case 'branch-worktree':
    case 'stack-worktree':
    case 'unstaged':
      return true
    case 'auto':
    case 'staged':
    case 'range':
    case 'pr':
      return false
  }
}

/** The comparison a session shows, whichever target it was opened with. */
export function shownTarget(session: Pick<ReviewSession, 'target' | 'effectiveTarget'>): ReviewTarget {
  return session.effectiveTarget ?? session.target
}

export function sessionUsesFullCommitRange(session: {
  commits: Array<{ oid: string }>
  selectedCommitStart: string | null
  selectedCommitEnd: string | null
}): boolean {
  const first = session.commits.at(0)?.oid ?? null
  const last = session.commits.at(-1)?.oid ?? null
  return session.commits.length === 0
    || (session.selectedCommitStart === first && session.selectedCommitEnd === last)
}

export function reviewTargetsEqual(left: ReviewTarget, right: ReviewTarget): boolean {
  if (left.kind !== right.kind) return false
  if (left.kind === 'range' && right.kind === 'range') {
    return left.expression.trim() === right.expression.trim()
  }
  if (left.kind === 'pr' && right.kind === 'pr') return left.number === right.number
  return true
}

/** Target to open after switching repositories. `null` means the pull request list. */
export function reviewTargetForRepositorySwitch(
  target: ReviewTarget,
  ranges: {
    sourceBranchRange?: string | null
    destinationBranchRange?: string | null
  } = {},
): ReviewTarget | null {
  switch (target.kind) {
    case 'pr':
      return null
    case 'range': {
      const source = ranges.sourceBranchRange?.trim() ?? null
      const destination = ranges.destinationBranchRange?.trim() ?? null
      if (source != null && destination != null && target.expression.trim() === source) {
        return { kind: 'range', expression: destination }
      }
      return target
    }
    case 'auto':
    case 'stack-worktree':
      // A parent name belongs to the source repository.
      return { kind: target.kind }
    case 'worktree':
    case 'branch-worktree':
    case 'unstaged':
    case 'staged':
      return target
  }
}

export type SessionUpdatedEvent = {
  type: 'session-updated'
  sessionId: string
}

export type PiChatEvent = {
  type: 'pi-chat'
  sessionId: string
  overlay: PiChatOverlay | null
  transcriptRevision: string
}

export type ServerEvent = SessionUpdatedEvent | PiChatEvent

export interface CommitStats {
  additions: number
  deletions: number
}

export interface CommitSummary {
  oid: string
  shortOid: string
  subject: string
  author: string
  authoredAt: string
  /**
   * Line counts against the first parent (empty tree for root commits), with
   * rename detection; binary files count as zero lines. Absent for local changes
   * and for sessions persisted before stats existed.
   */
  stats?: CommitStats
}

export const LOCAL_CHANGES_OID = 'local-changes'

export function isLocalChangesOid(oid: string | null | undefined): boolean {
  return oid === LOCAL_CHANGES_OID
}

export function localChangesCommit(): CommitSummary {
  return {
    oid: LOCAL_CHANGES_OID,
    shortOid: 'local',
    subject: 'Local changes',
    author: '',
    authoredAt: '',
  }
}

export interface SessionSection {
  prefix: string
  sessionId: string
  body: string
  order: number
  createdAt: string
  updatedAt: string
}

export interface SetSectionInput {
  body?: string
  order?: number
}

export interface SessionAnnotation {
  id: string
  shortId: string
  /** `<shortId>@<review number>`, e.g. `RETRY-1@812`: identifies this annotation across all reviews. */
  marker: string
  sectionPrefix?: string | null
  sessionId: string
  filePath: string
  side: DiffSide
  startLine: number
  endSide: DiffSide | null
  endLine: number
  comment: string | null
  importance: number | null
  source: 'user' | 'agent'
  intent: AnnotationIntent
  replyToId: string | null
  archivedAt: string | null
  submittedAt: string | null
  viewedAt: string | null
  /** When this comment, as currently written, was last sent to the embedding host's chat. */
  sentToChatAt: string | null
  createdAt: string
  updatedAt: string
}

/** What a marker refers to: the annotation, or the parent thread when the marker names a reply. */
export interface MarkedAnnotation {
  marker: string
  reviewSessionId: string
  repositoryRoot: string
  targetLabel: string
  /** `new:42-48`, as in comment messages. */
  position: string
  /** Annotated source lines, or null when they can no longer be read. */
  code: string | null
  annotation: SessionAnnotation
  replies: SessionAnnotation[]
}

/** A comment message for a host's chat, and what to record as sent once the chat accepts it. */
export interface ChatMessage {
  message: string
  reviewSessionId: string
  sent: SentToChatInput
}

/** Comments are matched by text, so an edit made while sending stays unsent. */
export interface SentToChatInput {
  annotations: Array<{ id: string; comment: string }>
  globalComments: Array<{ id: string; comment: string }>
}

export interface SessionGlobalComment {
  id: string
  sessionId: string
  comment: string
  source: 'user' | 'agent'
  archivedAt: string | null
  sentToChatAt: string | null
  createdAt: string
  updatedAt: string
}

export interface AddGlobalCommentInput {
  comment: string
  source: 'user' | 'agent'
}

/** Asks which review shows lines of the new version of an absolute path. */
export interface FileDiffRequest {
  file: string
  lines: { start: number; end: number } | null
  /** A commit or range; null for the current changes. */
  revision: string | null
  /** The review the reader already has open. */
  currentSessionId: string | null
}

export type FileDiffResult =
  | { source: 'none' }
  | {
      source: 'current' | 'linked'
      sessionId: string
      /** Relative to the repository root. */
      filePath: string
      /** The file changed after this review, which has comments and so was not refreshed. */
      stale: boolean
    }

export interface SessionFreshness {
  stale: boolean
}

export const JEV_FILE_ORDER_API_KEY_HINT =
  'Set TYPESAFE_API_KEY to sort files without annotations.'
export const JEV_FILE_ORDER_FAILED_HINT = 'Could not sort files without annotations.'

export interface JevFileOrder {
  paths: string[]
  fingerprint: string
  createdAt: string
}

export type JevFileOrderResponse =
  | { status: 'ready'; order: JevFileOrder }
  | {
      status: 'unavailable'
      reason: 'missing-api-key' | 'failed'
      message: string
    }

export interface ReviewSession {
  id: string
  /** Short unique number used in annotation markers. */
  number: number
  repositoryRoot: string
  repositoryName: string
  target: ReviewTarget
  /** What `auto` resolved to; equals `target` for every other kind. Older daemons omit it. */
  effectiveTarget?: ReviewTarget
  targetLabel: string
  gitCommand: string
  patch: string
  commits: CommitSummary[]
  selectedCommitStart: string | null
  selectedCommitEnd: string | null
  sections: SessionSection[]
  annotations: SessionAnnotation[]
  globalComments: SessionGlobalComment[]
  viewedFiles: string[]
  ignoreWhitespace: boolean
  revisionBaseOid: string | null
  revisionHeadOid: string | null
  unstagedPaths: string[] | null
  jevFileOrder: JevFileOrder | null
  createdAt: string
  updatedAt: string
}

export interface RepositoryInfo {
  root: string
  name: string
  branch: string | null
  defaultBranchRef: string | null
  branchRange: string | null
}

export interface StackLayerStats {
  additions: number
  deletions: number
}

/** The layers of the checked-out stacked branch. */
export interface RepositoryStack {
  parent: string
  base: string
  trunk: string
  belowBase: string
  defaultBranchRef: string
  below: StackLayerStats
  /** These two include uncommitted and untracked files. */
  branch: StackLayerStats
  both: StackLayerStats
}

export type PullRequestListView = 'open' | 'additional-review' | 'merged'
export type PullRequestState = 'OPEN' | 'CLOSED' | 'MERGED'
export type PullRequestCheckStatus = 'none' | 'unknown' | 'pending' | 'pass' | 'fail'
export type PullRequestCheckRunStatus = 'pending' | 'pass' | 'fail' | 'skipped'
export type PullRequestMergeable = 'MERGEABLE' | 'CONFLICTING' | 'UNKNOWN'

export interface PullRequestCheckRun {
  name: string
  workflowName: string | null
  status: PullRequestCheckRunStatus
  url: string | null
}

export interface GitHubUser {
  login: string
  name: string | null
  avatarUrl: string | null
}

export interface GitHubReviewer extends GitHubUser {
  kind: 'user' | 'team'
  reviewStatus: PullRequestReviewStatus
  /** Whether a review is currently requested (removable) rather than only submitted. */
  requested: boolean
}

export interface GitHubLabel {
  name: string
  color: string
}

export type PullRequestReviewStatus = 'none' | 'approved' | 'rejected'

export interface GitHubIssueReference {
  token: string
  label: string
  owner: string
  repository: string
  number: number
  kind: 'issue' | 'pull-request'
  status: GitHubIssueReferenceStatus
  title: string
  url: string
}

export type GitHubIssueReferenceStatus =
  | 'open'
  | 'draft'
  | 'merged'
  | 'closed'
  | 'completed'
  | 'not-planned'

export interface PullRequestSummary {
  number: number
  title: string
  url: string
  state: PullRequestState
  isDraft: boolean
  baseRefName: string
  headRefName: string
  additions: number
  deletions: number
  createdAt: string
  updatedAt: string
  author: GitHubUser
  /** Present on list summaries from the authenticated GitHub query. */
  viewerDidAuthor?: boolean
  /** Present on list summaries so the description can render before details load. */
  body?: string
  assignees: GitHubUser[]
  reviewers: GitHubReviewer[]
  labels: GitHubLabel[]
  checkStatus: PullRequestCheckStatus
  commentCount: number
}

export interface PullRequestListPageInfo {
  hasNextPage: boolean
  endCursor: string | null
}

export interface PullRequestListResponse {
  items: PullRequestSummary[]
  fetchedAt: string
  stale: boolean
  pageInfo: PullRequestListPageInfo
}

export type MinimizedCommentReason =
  | 'abuse'
  | 'off-topic'
  | 'outdated'
  | 'resolved'
  | 'duplicate'
  | 'spam'
  | 'low-quality'

export type PullRequestActivity =
  | {
      kind: 'comment'
      id: string
      author: GitHubUser
      body: string
      createdAt: string
      updatedAt: string
      url: string | null
      minimizedReason: MinimizedCommentReason | null
    }
  | {
      kind: 'review'
      id: string
      author: GitHubUser
      body: string
      state: string
      createdAt: string
      updatedAt: string
      url: string | null
      minimizedReason: MinimizedCommentReason | null
    }
  | {
      kind: 'review-comment'
      id: string
      author: GitHubUser
      body: string
      path: string
      line: number | null
      side: DiffSide | null
      reviewId: string | null
      replyToId: string | null
      createdAt: string
      updatedAt: string
      url: string | null
      diffHunk: string
      minimizedReason: MinimizedCommentReason | null
    }
  | {
      kind: 'timeline'
      id: string
      event: string
      author: GitHubUser | null
      createdAt: string
      label: string | null
      subject: string | null
      commitId: string | null
      source: GitHubTimelineSource | null
      previousTitle: string | null
      currentTitle: string | null
    }

export interface GitHubTimelineSource {
  kind: 'issue' | 'pull-request'
  number: number
  title: string
  url: string | null
  repository: string | null
}

export interface PullRequestDetails extends PullRequestSummary {
  body: string
  mergedBy: GitHubUser | null
  mergeCommitOid: string | null
  mergeable: PullRequestMergeable
  conflictFiles: string[]
  issueReferences: GitHubIssueReference[]
  baseRefOid: string
  headRefOid: string
  checks: PullRequestCheckRun[]
  activity: PullRequestActivity[]
}

export interface PullRequestRevision {
  sessionId: string
  baseOid: string
  headOid: string
  annotationCount: number
  createdAt: string
}

export interface PullRequestWorkspace {
  details: PullRequestDetails
  currentSession: ReviewSession
  selectedSession: ReviewSession
  revisions: PullRequestRevision[]
  piStatus: PiReviewStatus
}

export type PiReviewRunState =
  | 'creating'
  | 'running'
  | 'completed'
  | 'failed'
  | 'interrupted'
  | 'cleaning'
  | 'cleanup-blocked'
  | 'cleaned'

export interface PiReviewRun {
  id: string
  sessionId: string
  worktreePath: string
  piSessionDir: string
  piSessionId: string
  piSessionPath: string | null
  /** Runs this chat: a Pi process of this daemon, or a Durable session in Pi Session Monitor. */
  backend: 'rpc' | 'monitor'
  monitorSessionId: string | null
  /** Commit this daemon last checked out in a Monitor chat's worktree. */
  worktreeHead: string | null
  /** Where a browser opens that session. */
  monitorUrl?: string
  state: PiReviewRunState
  activePid: number | null
  keep: boolean
  error: string | null
  startedAt: string
  completedAt: string | null
  lastUsedAt: string
  cleanupEligibleAt: string
  cleanedAt: string | null
}

export type PiReviewStatus = { state: 'idle' } | PiReviewRun

export interface PiChatWork {
  durationMs: number | null
  detail: string
}

export interface PiChatTurn {
  id: string
  userText: string
  assistantText: string
  work: PiChatWork | null
}

export interface PiChatOverlay {
  overlayId: string
  requestId: string
  afterTurnId: string | null
  baseRevision: string
  userText: string
  assistantText: string
  working: boolean
  hasWork: boolean
  workDetail: string
  startedAt: string
  seq: number
  /** User messages steered into the running turn, in delivery order. */
  steered: PiChatSteeredTurn[]
  /** Steering messages accepted by Pi but not delivered yet. */
  queued: string[]
}

export interface PiChatSteeredTurn {
  userText: string
  assistantText: string
}

export type PiChatThinkingLevel =
  | 'off'
  | 'minimal'
  | 'low'
  | 'medium'
  | 'high'
  | 'xhigh'
  | 'max'

export interface PiChatModelChoice {
  provider: string
  modelId: string
  thinkingLevel: PiChatThinkingLevel | null
}

export interface PiChatModelOption {
  provider: string
  id: string
  name: string
  thinking: boolean
}

export interface PiChatPage {
  turns: PiChatTurn[]
  nextBefore: string | null
  transcriptRevision: string
  overlay: PiChatOverlay | null
  busy: boolean
  error: string | null
  piInstalled: boolean
  model: PiChatModelChoice | null
  models: PiChatModelOption[]
}

export interface SendPiChatInput {
  message: string
  explain?: boolean
  model?: PiChatModelChoice | null
}

export interface PiChatModelSettings {
  model: PiChatModelChoice | null
}

export interface CreateSessionInput {
  repositoryPath: string
  target: ReviewTarget
}

export interface OpenPullRequestInput {
  repositoryPath: string
  revisionId?: string | null
}

export interface UpdatePullRequestLabelInput {
  repositoryPath: string
}

export interface UpdatePullRequestReviewerInput {
  repositoryPath: string
  login: string
  kind: 'user' | 'team'
}

export interface AddPullRequestCommentInput {
  repositoryPath: string
  body: string
  replyToId?: string | null
}

export type PullRequestReviewEvent = 'APPROVE' | 'COMMENT' | 'REQUEST_CHANGES'

export interface SubmitPullRequestReviewInput {
  repositoryPath: string
  event: PullRequestReviewEvent
  sessionId: string
  body: string
}

export interface SquashMergePullRequestInput {
  repositoryPath: string
  expectedHeadOid: string
  /** Marks a draft ready first. If the merge then fails, the pull request stays ready. */
  markReady?: boolean
}

export interface UpdatePullRequestDraftInput {
  repositoryPath: string
  isDraft: boolean
}

export interface UpdatePullRequestInput {
  repositoryPath: string
  title?: string
  body?: string
}

export interface AddAnnotationInput {
  sectionPrefix?: string
  shortIdPrefix?: string
  filePath: string
  side: DiffSide
  startLine: number
  endSide?: DiffSide
  endLine: number
  comment?: string
  source: 'user' | 'agent'
  intent?: AnnotationIntent
  replyToId?: string
}

export interface UpdateAnnotationInput {
  comment: string
  intent?: AnnotationIntent
}

export interface ApiErrorShape {
  error: {
    code: string
    message: string
    details?: unknown
  }
}
