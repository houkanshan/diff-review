import {
  CodeView,
  FileDiff,
  type CodeViewHandle,
  type CodeViewItem,
  type CodeViewReactOptions,
  type FileDiffOptions,
} from '@pierre/diffs/react'
import {
  type CodeViewLineSelection,
  type DiffLineAnnotation,
  type FileDiffMetadata,
  type LineAnnotation,
} from '@pierre/diffs'
import { parseReviewCommentDiff } from '../shared/reviewCommentDiff'
import { compareReviewFilePaths, compareReviewPathEntries } from './reviewFileOrder'
import { parseReviewPatch } from '../shared/parseReviewPatch'
import { Checkbox } from '@base-ui/react/checkbox'
import { Menu } from '@base-ui/react/menu'
import { Popover } from '@base-ui/react/popover'
import { Toggle } from '@base-ui/react/toggle'
import { ToggleGroup } from '@base-ui/react/toggle-group'
import { Tooltip } from '@base-ui/react/tooltip'
import { PiChatControl } from './PiChatDrawer'
import {
  PanelResizeHandle,
  storePanelVisible,
  storePanelWidth,
  storedPanelVisible,
  storedPanelWidth,
} from './PanelResizeHandle'
import {
  PullRequestListDrawer,
  ReviewPanelsDrawer,
  useCompactReviewLayout,
  type CompactLeftSurface,
} from './ReviewPanelsDrawer'
import type { GitStatusEntry } from '@pierre/trees'
import { FileTree, useFileTree } from '@pierre/trees/react'
import { Provider, createStore, useAtom, useAtomValue, useSetAtom, useStore } from 'jotai'
import { skipToken, useQuery, useQueryClient } from '@tanstack/react-query'
import { useVirtualizer } from '@tanstack/react-virtual'
import {
  readStoredPullRequestList,
  storePullRequestList,
} from './pullRequestListCache'
import { matchesPullRequestFilters, readPullRequestFilters } from './pullRequestFilters'
import { useHotkey } from '@tanstack/react-hotkeys'
import {
  MessageSquarePlus as AddCommentIcon,
  Archive as ArchiveIcon,
  GitBranch as BranchIcon,
  Flag as FlagIcon,
  GitMerge as MergeIcon,
  GitPullRequest as PullRequestIcon,
  GitPullRequestClosed as PullRequestClosedIcon,
  GitPullRequestDraft as PullRequestDraftIcon,
  Check as CheckIcon,
  LoaderCircle as CheckRunningIcon,
  CheckCheck as ChecksPassedIcon,
  ChevronDown as ChevronIcon,
  CircleDot as IssueIcon,
  CircleCheck as IssueCompletedIcon,
  CircleSlash as IssueNotPlannedIcon,
  X as CloseIcon,
  MessageSquare as CommentIcon,
  GitCommitHorizontal as CommitIcon,
  Copy as CopyIcon,
  Pencil as EditIcon,
  RefreshCw as RefreshIcon,
  Search as SearchIcon,
  Lock as LockIcon,
  FolderGit2 as RepositoryIcon,
  RotateCcw as RestoreIcon,
  Rocket as DeployIcon,
  Tag as TagIcon,
  Unlock as UnlockIcon,
  UserMinus as UserMinusIcon,
  UserPlus as UserPlusIcon,
  History as HistoryIcon,
  SendHorizontal as SendIcon,
  Reply as ReplyIcon,
  FoldVertical as CollapseFilesIcon,
  UnfoldVertical as ExpandFilesIcon,
  Rows3 as StackIcon,
  Columns2 as SplitIcon,
  AlignJustify as LineDiffIcon,
  Braces as StructuralDiffIcon,
  ListOrdered as SortIcon,
  PanelLeft as FilePanelIcon,
  PanelRight as AnnotationPanelIcon,
  Settings2 as SettingsIcon,
  CircleCheck,
  CircleX as RequestChangesIcon,
} from 'lucide-react'
import Markdown from 'react-markdown'
import rehypeRaw from 'rehype-raw'
import rehypeSanitize from 'rehype-sanitize'
import remarkGfm from 'remark-gfm'
import remarkBreaks from 'remark-breaks'
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ButtonHTMLAttributes,
  type ComponentPropsWithoutRef,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
  isValidElement,
} from 'react'

import { annotationPosition } from '../shared/annotationPosition'
import { formatCommentsForAgent } from './annotationMessage'
import type { RevealTarget } from './revealChannel'
import { isLineInHunks, lineTargetInFile, type DiffLineTarget } from './diffLineTarget'
import { ChatSendContext, useChatSend, useChatSendContext, type ChatSend } from './ChatSend'
import { AuthenticatedImage, AuthenticatedVideo } from './AuthenticatedMedia'
import { readStoredValue, writeStoredValue } from './browserStorage'
import { sectionBarHeight, sectionLead } from './SectionStickyBar'
import { difftasticScrollLocator, domFileTops, pierreScrollLocator, useDiffScrollMemory } from './useDiffScrollMemory'
import type { DiffScrollLocator } from './diffScrollMemory'
import { FileCollapseButton } from './FileCollapseButton'
import { NarrativeDiffView, revealNarrativeLine, type NarrativeDiffViewHandle } from './NarrativeDiffView'
import { issueReferenceKey, parseIssueReferenceUrl, remarkIssueReferences } from '../shared/markdown'
import {
  isLocalChangesOid,
  reviewTargetForRepositorySwitch,
  reviewTargetsEqual,
  sessionUsesFullCommitRange,
  shownTarget,
  targetSupportsStaging,
  JEV_FILE_ORDER_FAILED_HINT,
  type DiffRenderer,
} from '../shared/types'
import type {
  AnnotationIntent,
  CommitSummary,
  DiffSide,
  GitHubIssueReference,
  GitHubLabel,
  GitHubReviewer,
  GitHubUser,
  MinimizedCommentReason,
  PiReviewStatus,
  PullRequestActivity,
  PullRequestDetails,
  PullRequestReviewEvent,
  PullRequestReviewStatus,
  PullRequestCheckRun,
  PullRequestCheckRunStatus,
  PullRequestListResponse,
  PullRequestListView,
  PullRequestRevision,
  PullRequestSummary,
  PullRequestWorkspace,
  UpdatePullRequestInput,
  RepositoryInfo,
  StackLayerStats,
  JevFileOrder,
  ReviewSession,
  ReviewTarget,
  SessionAnnotation,
  SessionGlobalComment,
} from '../shared/types'
import { EDITORS, parseEditorId, type EditorId } from '../shared/editor'
import { pullRequestAllowsReviewEvent } from '../shared/pull-request'
import { repairedPullRequestRevisionId } from '../shared/pullRequestRevision'
import { annotationThreads } from '../shared/annotationThreads'
import { groupConversationActivities, type ReviewCommentThread } from '../shared/pullRequestActivity'
import {
  addAnnotation,
  addGlobalComment,
  addPullRequestComment,
  addPullRequestLabel,
  setPullRequestReviewer,
  archiveAllAnnotations,
  createSession,
  getPiReviewStatus,
  getPullRequest,
  getPullRequestRevisions,
  getPullRequests,
  getRepositoryInfo,
  getRepositoryStack,
  getSession,
  getSessionFreshness,
  getSessions,
  openPullRequest,
  removePullRequestLabel,
  refreshSession,
  requestJevFileOrder,
  selectCommits,
  setAnnotationArchived,
  setAnnotationViewed,
  setGlobalCommentArchived,
  setFileViewed,
  setIgnoreWhitespace,
  stageFile,
  setPullRequestDraft,
  squashMergePullRequest,
  submitPullRequestReview,
  updatePullRequest,
  updateAnnotationComment,
  updateGlobalComment,
} from './api'
import { applyHoveredRange } from './importance'
import { applyWrapIndents, wrapIndentCSS } from './wrapIndent'
import { formatTimestamp, relativeTime, relativeTimeAgo } from './time'
import {
  annotationEditCaretOffset,
  hasNonCollapsedSelectionIn,
} from './annotationCaret'
import { storedEditor, storeEditor, fileIdFromDiffsContainer } from './editor'
import { DifftasticView, scrollDifftasticTarget } from './DifftasticView'
import { OpenInEditorButton } from './OpenInEditorButton'
import { ShortcutTooltip } from './ShortcutTooltip'
import { writeClipboardText } from './clipboard'
import { showCopiedToast } from './Toasts'
import { publishEmbedLocation, setEmbedSearch } from './embedBridge'
import { type AppRoute } from './router'
import { useHostEnvironment, usePhonePage } from './hostEnvironment'
import { HostPortal } from './HostPortal'
import { DictationButton } from './DictationButton'
import { dictationQuote } from './dictationQuote'
import { useEditorFocus, useEditorReveal } from './editorFocus'
import { canAutoRefreshReview } from '../shared/sessionRefresh'
import { holdDraft, settleHeldDraft, takeHeldDraft } from './heldDrafts'
import { hasDocumentSelection } from './documentSelection'
import { subscribeSessionEvents } from './sessionEvents'
import {
  EMPTY_COMPOSER_DRAFT,
  activeAnnotationById,
  activeFilePathAtom,
  areCodeViewSelectionsEqual,
  buildCodeViewItems,
  composerDraftAtom,
  composerSelectionAtom,
  composerSessionIdAtom,
  fileCollapsedAtom,
  fileViewedAtom,
  inlineAnnotationUiAtom,
  reviewCommentAvailableAtom,
  stickyOverlayIdsAtom,
  type ReviewLineAnnotation,
} from './annotationComposer'
import { fileIdForAnnotation, groupReviewFiles, isTestFilePath, type NarrativeGroup } from './reviewFileGroups'
import { PIERRE_COLLAPSED_CONTEXT_THRESHOLD } from './annotationPlacement'
import { AnnotationStickyOverlay } from './AnnotationStickyOverlay'
import { ScopeStickyOverlay } from './ScopeStickyOverlay'
import { loadReviewFilePair } from './fileContents'
import { PullRequestCommits } from './PullRequestCommits'
import { CommitStatsLabel } from './CommitStatsLabel'
import { PullRequestLabels } from './PullRequestLabels'
import { PullRequestReviewers, reviewerIdentity } from './PullRequestReviewers'
import { PullRequestTextEditor, PullRequestTextEditsProvider } from './PullRequestTextEditor'
import { isModifiedSubmitEnter } from './textInputSubmit'

type DiffLayout = 'unified' | 'split'
type DiffOverflow = 'wrap' | 'scroll'
type PullRequestViewMode = 'overview' | 'diff'
type ThemePreference = 'system' | 'light' | 'dark'
type ResolvedTheme = 'light' | 'dark'

interface PullRequestWorkspaceContext {
  details: PullRequestDetails
  commits: CommitSummary[]
  revisions: PullRequestRevision[]
  currentSessionId: string
  historyRevisionSelected: boolean
  onCheckCurrentRevision(): Promise<PullRequestWorkspace>
  piStatus: PiReviewStatus
  onSelectRevision(sessionId: string, replace?: boolean): void
  onOpenCommit(commitId: string): Promise<void>
  onSetLabel(label: GitHubLabel, selected: boolean): Promise<void>
  onSetReviewer(reviewer: GitHubReviewer, requested: boolean): Promise<void>
  onUpdateText(changes: Pick<UpdatePullRequestInput, 'title' | 'body'>): Promise<void>
  onAddComment(body: string, replyToId?: string | null): Promise<void>
  onSubmitReview(event: PullRequestReviewEvent, body: string): Promise<void>
  onSetDraft(isDraft: boolean): Promise<void>
  onSquashMerge(): Promise<void>
  onRefreshDetails(): Promise<void>
}

interface FileChangeStats {
  additions: number
  deletions: number
  modifications: number
}

function pullRequestWorkspaceQueryKey(
  repositoryPath: string,
  number: number | null,
  revisionId: string | null,
) {
  return ['pull-request-workspace', repositoryPath, number, revisionId ?? 'current'] as const
}

function isTextareaSubmitEnter(event: KeyboardEvent<HTMLTextAreaElement>) {
  return event.key === 'Enter' &&
    !event.shiftKey &&
    !event.nativeEvent.isComposing &&
    event.keyCode !== 229
}

function queryErrorMessage(error: unknown): string | null {
  if (error == null) return null
  return error instanceof Error ? error.message : String(error)
}

function pullRequestRevisionHead(session: ReviewSession): string {
  if (session.target.kind !== 'pr' || session.revisionHeadOid == null) {
    throw new Error('The selected pull request revision has no head commit')
  }
  return session.revisionHeadOid
}

function pendingReviewComments(session: ReviewSession): SessionAnnotation[] {
  return session.annotations.filter((annotation) =>
    annotation.source === 'user' &&
    annotation.intent === 'review-comment' &&
    annotation.archivedAt == null &&
    annotation.submittedAt == null &&
    Boolean(annotation.comment?.trim()) &&
    annotation.endSide == null,
  )
}

const REVEAL_HIGHLIGHT_MS = 2400
/** A revealed line in view this long is settled; out of view this long is navigated to again. */
const REVEAL_STABLE_MS = 800
const REVEAL_RETRY_MS = 700
const REVEAL_SETTLE_LIMIT_MS = 8000

export default function App() {
  const theme = useThemePreference()
  const { reveal, router } = useHostEnvironment()
  const [route, setRoute] = useState<AppRoute>(() => router.initialRoute())

  useEffect(() => {
    publishEmbedLocation()
  }, [route])

  useEffect(() => router.subscribe(setRoute), [router])

  const openSession = useCallback((id: string, replace = false) => {
    const next: AppRoute = { kind: 'session', sessionId: id }
    router.navigate(next, replace)
    setRoute(next)
  }, [router])

  const openPullRequests = useCallback((
    repositoryPath: string,
    pullRequestNumber: number | null = null,
    revisionId: string | null = null,
    replace = false,
  ) => {
    const next: AppRoute = { kind: 'pull-requests', repositoryPath, pullRequestNumber, revisionId }
    router.navigate(next, replace)
    setRoute(next)
  }, [router])

  // A workspace already showing the review claims the request first (child effects run earlier).
  const revealTarget = useSyncExternalStore(reveal.subscribe, reveal.get)
  const routedReveal = useRef<object | null>(null)
  useEffect(() => {
    if (revealTarget == null || reveal.get() !== revealTarget) return
    const shown = route.kind === 'session' ? route.sessionId
      : route.kind === 'pull-requests' ? route.revisionId : null
    const routed = routedReveal.current === revealTarget
    routedReveal.current = revealTarget
    if (shown === revealTarget.sessionId) return
    // Navigate once; a later route change means the reader went elsewhere.
    if (routed) reveal.done(revealTarget)
    else openSession(revealTarget.sessionId)
  }, [openSession, reveal, revealTarget, route])

  if (route.kind === 'root') {
    return <RootRedirect onOpenSession={openSession} />
  }
  if (route.kind === 'pull-requests') {
    return (
      <PullRequestsPage
        route={route}
        onOpenSession={openSession}
        onOpenPullRequests={openPullRequests}
        themePreference={theme.preference}
        resolvedTheme={theme.resolved}
        onThemeChange={theme.setPreference}
      />
    )
  }
  return (
    <SessionPage
      sessionId={route.sessionId}
      onOpenSession={openSession}
      onOpenPullRequests={openPullRequests}
      themePreference={theme.preference}
      resolvedTheme={theme.resolved}
      onThemeChange={theme.setPreference}
    />
  )
}

function SessionPage({
  sessionId,
  onOpenSession,
  onOpenPullRequests,
  themePreference,
  resolvedTheme,
  onThemeChange,
}: {
  sessionId: string
  onOpenSession(id: string, replace?: boolean): void
  onOpenPullRequests(
    repositoryPath: string,
    pullRequestNumber?: number | null,
    revisionId?: string | null,
    replace?: boolean,
  ): void
  themePreference: ThemePreference
  resolvedTheme: ResolvedTheme
  onThemeChange(theme: ThemePreference): void
}) {
  const { router } = useHostEnvironment()
  const [session, setSession] = useState<ReviewSession | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const loadSession = useCallback(async (id: string, quiet = false) => {
    if (!quiet) setLoading(true)
    try {
      const next = await getSession(id)
      if (next.target.kind === 'pr') {
        onOpenPullRequests(next.repositoryRoot, next.target.number, next.id, true)
        return
      }
      setSession(next)
      setError(null)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught))
    } finally {
      if (!quiet) setLoading(false)
    }
  }, [onOpenPullRequests])

  useEffect(() => {
    if (sessionId == null) return
    void loadSession(sessionId)
    return subscribeSessionEvents(sessionId, () => void loadSession(sessionId, true))
  }, [loadSession, sessionId])

  if (loading && session == null) return <LoadingScreen />
  if (error != null && session == null) {
    return <ErrorScreen message={error} onBack={() => router.back()} />
  }
  if (session == null) return null

  return (
    <ReviewWorkspaceStore key={session.repositoryRoot} sessionId={session.id}>
      <ReviewWorkspace
        session={session}
        error={error}
        onSessionChange={setSession}
        onOpenSession={onOpenSession}
        onOpenPullRequests={onOpenPullRequests}
        onReload={() => loadSession(session.id, true)}
        themePreference={themePreference}
        resolvedTheme={resolvedTheme}
        onThemeChange={onThemeChange}
      />
    </ReviewWorkspaceStore>
  )
}

function RootRedirect({
  onOpenSession,
}: {
  onOpenSession(id: string, replace?: boolean): void
}) {
  const [empty, setEmpty] = useState(false)
  useEffect(() => {
    void getSessions()
      .then((sessions) => {
        const latest = sessions.find((session) => session.target.kind !== 'pr') ?? sessions.at(0)
        if (latest == null) setEmpty(true)
        else onOpenSession(latest.id, true)
      })
      .catch(() => setEmpty(true))
  }, [onOpenSession])
  useDocumentChrome(APP_TITLE, 'default')
  if (!empty) return <LoadingScreen />

  return (
    <main className="root-empty">
      <span className="welcome-mark">Δ</span>
      <h1>No local reviews yet</h1>
      <p>Run <code>diff-review</code> from a Git repository to open the review desk.</p>
    </main>
  )
}

const PULL_REQUEST_FOCUS_REFRESH_THRESHOLD_MS = 10 * 60_000

function PullRequestsPage({
  route,
  onOpenSession,
  onOpenPullRequests,
  themePreference,
  resolvedTheme,
  onThemeChange,
}: {
  route: Extract<AppRoute, { kind: 'pull-requests' }>
  onOpenSession(id: string, replace?: boolean): void
  onOpenPullRequests(
    repositoryPath: string,
    pullRequestNumber?: number | null,
    revisionId?: string | null,
    replace?: boolean,
  ): void
  themePreference: ThemePreference
  resolvedTheme: ResolvedTheme
  onThemeChange(theme: ThemePreference): void
}) {
  const [view, setView] = useState<PullRequestListView>('open')
  const [pendingPullRequestView, setPendingPullRequestView] = useState<PullRequestViewMode>('overview')
  const [loadingMore, setLoadingMore] = useState(false)
  const [loadMoreError, setLoadMoreError] = useState<string | null>(null)
  const queryClient = useQueryClient()
  const number = route.pullRequestNumber
  const [historySelection, setHistorySelection] = useState<{
    repositoryPath: string; number: number; sessionId: string
  } | null>(null)
  const workspaceKey = useMemo(
    () => pullRequestWorkspaceQueryKey(route.repositoryPath, number, route.revisionId),
    [number, route.repositoryPath, route.revisionId],
  )
  const repositoryQuery = useQuery({
    queryKey: ['repository', route.repositoryPath],
    queryFn: () => getRepositoryInfo(route.repositoryPath),
  })
  const pullRequestsQuery = useQuery({
    queryKey: ['pull-requests', route.repositoryPath, view],
    staleTime: 0,
    refetchOnWindowFocus: (query) =>
      Date.now() - query.state.dataUpdatedAt >= PULL_REQUEST_FOCUS_REFRESH_THRESHOLD_MS,
    initialData: () => readStoredPullRequestList(route.repositoryPath, view),
    initialDataUpdatedAt: () => {
      const stored = readStoredPullRequestList(route.repositoryPath, view)
      const updatedAt = stored == null ? Number.NaN : Date.parse(stored.fetchedAt)
      return Number.isFinite(updatedAt) ? updatedAt : undefined
    },
    queryFn: async () => {
      const list = await getPullRequests(route.repositoryPath, view, { fresh: true })
      storePullRequestList(route.repositoryPath, view, list)
      return list
    },
  })
  const detailsQuery = useQuery({
    queryKey: ['pull-request-details', route.repositoryPath, number],
    queryFn: number == null
      ? skipToken
      : () => getPullRequest(number, route.repositoryPath),
  })
  const workspaceQuery = useQuery({
    queryKey: workspaceKey,
    placeholderData: (previousData, previousQuery) => {
      const previousKey = previousQuery?.queryKey
      if (
        previousData == null ||
        previousKey?.[1] !== route.repositoryPath ||
        previousKey?.[2] !== number
      ) {
        return undefined
      }
      return previousData
    },
    queryFn: number == null
      ? skipToken
      : () => openPullRequest(number, {
          repositoryPath: route.repositoryPath,
          revisionId: route.revisionId,
        }),
  })
  const repository = repositoryQuery.data ?? null
  const pullRequests = pullRequestsQuery.data?.items ?? []
  const workspace = workspaceQuery.data
  const details = workspace?.details ?? detailsQuery.data ?? null
  const session = workspace?.selectedSession ?? null
  const currentSessionId = workspace?.currentSession.id ?? null
  const revisions = workspace?.revisions ?? []
  const piStatus = workspace?.piStatus ?? { state: 'idle' }
  const listLoading = pullRequestsQuery.isFetching && !loadingMore
  const listError = queryErrorMessage(pullRequestsQuery.error)
  const hasNextPage = pullRequestsQuery.data?.pageInfo.hasNextPage === true
  const endCursor = pullRequestsQuery.data?.pageInfo.endCursor ?? null
  const detailLoading = number != null && detailsQuery.isPending && workspaceQuery.isPending
  const detailError = queryErrorMessage(detailsQuery.error)
    ?? queryErrorMessage(workspaceQuery.error)
  const revisionLoading = number != null && workspaceQuery.isPending
  const listedPullRequest = number == null
    ? undefined
    : pullRequests.find((item) => item.number === number)

  const updateWorkspace = useCallback(
    (update: (current: PullRequestWorkspace) => PullRequestWorkspace) => {
      let updated: PullRequestWorkspace | undefined
      queryClient.setQueryData<PullRequestWorkspace>(workspaceKey, (current) => {
        updated = current == null ? undefined : update(current)
        return updated
      })
      if (
        number != null &&
        route.revisionId != null &&
        updated != null &&
        updated.selectedSession.id === updated.currentSession.id
      ) {
        queryClient.setQueryData(
          pullRequestWorkspaceQueryKey(route.repositoryPath, number, null),
          updated,
        )
      }
    },
    [number, queryClient, route.repositoryPath, route.revisionId, workspaceKey],
  )

  const refreshPullRequestData = useCallback(async (pullRequestNumber: number): Promise<void> => {
    await Promise.all([
      queryClient.invalidateQueries({
        queryKey: ['pull-request-workspace', route.repositoryPath, pullRequestNumber],
      }),
      queryClient.invalidateQueries({
        queryKey: ['pull-request-details', route.repositoryPath, pullRequestNumber],
      }),
      queryClient.invalidateQueries({ queryKey: ['pull-requests', route.repositoryPath] }),
    ])
  }, [queryClient, route.repositoryPath])

  const savePullRequestLabel = async (
    pullRequestNumber: number,
    label: GitHubLabel,
    selected: boolean,
  ): Promise<void> => {
    const mutate = selected ? addPullRequestLabel : removePullRequestLabel
    try {
      await mutate(pullRequestNumber, label.name, { repositoryPath: route.repositoryPath })
    } catch (error) {
      void refreshPullRequestData(pullRequestNumber)
      throw error
    }
    const updateLabels = (current: PullRequestDetails): PullRequestDetails => ({
      ...current,
      labels: selected
        ? [...current.labels.filter((item) => item.name !== label.name), label]
        : current.labels.filter((item) => item.name !== label.name),
    })
    queryClient.setQueryData<PullRequestDetails>(
      ['pull-request-details', route.repositoryPath, pullRequestNumber],
      (current) => current == null ? undefined : updateLabels(current),
    )
    queryClient.setQueriesData<PullRequestWorkspace>(
      { queryKey: ['pull-request-workspace', route.repositoryPath, pullRequestNumber] },
      (current) => current == null ? undefined : { ...current, details: updateLabels(current.details) },
    )
    void refreshPullRequestData(pullRequestNumber)
  }

  const savePullRequestReviewer = async (
    pullRequestNumber: number,
    reviewer: GitHubReviewer,
    requested: boolean,
  ): Promise<void> => {
    try {
      await setPullRequestReviewer(pullRequestNumber, requested, {
        repositoryPath: route.repositoryPath,
        login: reviewer.login,
        kind: reviewer.kind,
      })
    } catch (error) {
      void refreshPullRequestData(pullRequestNumber)
      throw error
    }
    const updateReviewers = (current: PullRequestDetails): PullRequestDetails => {
      const key = reviewerIdentity(reviewer)
      const others = current.reviewers.filter((item) => reviewerIdentity(item) !== key)
      const existing = current.reviewers.find((item) => reviewerIdentity(item) === key)
      // Removing a request keeps a reviewer who already submitted a review, as GitHub does.
      const next = requested
        ? { ...(existing ?? reviewer), requested: true }
        : existing != null && existing.reviewStatus !== 'none' ? { ...existing, requested: false } : null
      return { ...current, reviewers: next == null ? others : [...others, next] }
    }
    queryClient.setQueryData<PullRequestDetails>(
      ['pull-request-details', route.repositoryPath, pullRequestNumber],
      (current) => current == null ? undefined : updateReviewers(current),
    )
    queryClient.setQueriesData<PullRequestWorkspace>(
      { queryKey: ['pull-request-workspace', route.repositoryPath, pullRequestNumber] },
      (current) => current == null ? undefined : { ...current, details: updateReviewers(current.details) },
    )
    void refreshPullRequestData(pullRequestNumber)
  }

  const savePullRequestText = async (
    pullRequestNumber: number,
    changes: Pick<UpdatePullRequestInput, 'title' | 'body'>,
  ): Promise<void> => {
    await updatePullRequest(pullRequestNumber, { repositoryPath: route.repositoryPath, ...changes })
    queryClient.setQueryData<PullRequestDetails>(
      ['pull-request-details', route.repositoryPath, pullRequestNumber],
      (current) => current == null ? undefined : { ...current, ...changes },
    )
    queryClient.setQueriesData<PullRequestWorkspace>(
      { queryKey: ['pull-request-workspace', route.repositoryPath, pullRequestNumber] },
      (current) => current == null ? undefined : {
        ...current, details: { ...current.details, ...changes },
      },
    )
    queryClient.setQueriesData<PullRequestListResponse>(
      { queryKey: ['pull-requests', route.repositoryPath] },
      (current) => current == null ? current : {
        ...current,
        items: current.items.map((item) => item.number === pullRequestNumber
          ? { ...item, ...changes }
          : item),
      },
    )
    void refreshPullRequestData(pullRequestNumber)
  }

  const refreshPullRequestDetails = useCallback(async (pullRequestNumber: number): Promise<void> => {
    const details = await getPullRequest(pullRequestNumber, route.repositoryPath, { fresh: true })
    queryClient.setQueryData(
      ['pull-request-details', route.repositoryPath, pullRequestNumber],
      details,
    )
    queryClient.setQueriesData<PullRequestWorkspace>(
      { queryKey: ['pull-request-workspace', route.repositoryPath, pullRequestNumber] },
      (current) => current == null ? undefined : { ...current, details },
    )
    queryClient.setQueriesData<PullRequestListResponse>(
      { queryKey: ['pull-requests', route.repositoryPath] },
      (current) => current == null ? undefined : {
        ...current,
        items: current.items.map((item) => item.number === pullRequestNumber
          ? { ...item, checkStatus: details.checkStatus }
          : item),
      },
    )
  }, [queryClient, route.repositoryPath])

  const compactLayout = useCompactReviewLayout()
  const [leftSurface, setLeftSurface] = useState<CompactLeftSurface>('none')
  const listPresentation = !compactLayout ? 'column' : number != null ? 'drawer' : 'page'
  const onOpenPullRequestList = listPresentation === 'drawer'
    ? () => setLeftSurface('prs')
    : undefined
  const setReviewPanelsOpen = useCallback((open: boolean) => {
    if (open) setLeftSurface('review')
    else setLeftSurface((current) => current === 'review' ? 'none' : current)
  }, [])

  useEffect(() => {
    setPendingPullRequestView('overview')
  }, [number])

  useEffect(() => {
    if (!compactLayout) setLeftSurface('none')
  }, [compactLayout])

  useEffect(() => {
    setLeftSurface((current) => current === 'prs' ? 'none' : current)
  }, [number])

  useEffect(() => {
    const revisionId = repairedPullRequestRevisionId({
      pullRequestNumber: number,
      requestedRevisionId: route.revisionId,
      isPlaceholderData: workspaceQuery.isPlaceholderData,
      workspace: workspace ?? null,
    })
    if (revisionId == null || workspace == null || number == null) return
    queryClient.setQueryData(
      pullRequestWorkspaceQueryKey(route.repositoryPath, number, revisionId),
      workspace,
    )
    onOpenPullRequests(route.repositoryPath, number, revisionId, true)
  }, [
    number,
    onOpenPullRequests,
    queryClient,
    route.repositoryPath,
    route.revisionId,
    workspace,
    workspaceQuery.isPlaceholderData,
  ])

  useEffect(() => {
    if (session == null || number == null) return
    const sessionId = session.id
    return subscribeSessionEvents(sessionId, () => {
      void Promise.all([
        getSession(sessionId),
        getPullRequestRevisions(route.repositoryPath, number),
        getPiReviewStatus(sessionId),
      ]).then(([nextSession, nextRevisions, nextPiStatus]) => {
        updateWorkspace((current) => ({
          ...current,
          currentSession: current.currentSession.id === sessionId
            ? nextSession
            : current.currentSession,
          selectedSession: nextSession,
          revisions: nextRevisions,
          piStatus: nextPiStatus,
        }))
      })
    })
  }, [number, route.repositoryPath, session?.id, updateWorkspace])

  const rail = (
    <PullRequestRail
      key={route.repositoryPath}
      view={view}
      items={pullRequests}
      selectedNumber={route.pullRequestNumber}
      loading={listLoading}
      loadingMore={loadingMore}
      hasNextPage={hasNextPage}
      error={listError ?? loadMoreError}
      onViewChange={(nextView) => {
        setLoadMoreError(null)
        setView(nextView)
      }}
      fill={listPresentation !== 'column'}
      onSelect={(nextNumber) => {
        setLeftSurface('none')
        if (nextNumber === route.pullRequestNumber) return
        onOpenPullRequests(route.repositoryPath, nextNumber)
      }}
      onRefresh={() => {
        setLoadMoreError(null)
        void pullRequestsQuery.refetch()
      }}
      onLoadMore={() => {
        if (loadingMore || endCursor == null) return
        setLoadingMore(true)
        setLoadMoreError(null)
        void getPullRequests(route.repositoryPath, view, { after: endCursor })
          .then((page) => {
            queryClient.setQueryData<PullRequestListResponse>(
              ['pull-requests', route.repositoryPath, view],
              (current) => {
                const seen = new Set((current?.items ?? []).map((item) => item.number))
                const items = [
                  ...(current?.items ?? []),
                  ...page.items.filter((item) => !seen.has(item.number)),
                ]
                return {
                  items,
                  fetchedAt: current?.fetchedAt ?? page.fetchedAt,
                  stale: current?.stale === true,
                  pageInfo: page.pageInfo,
                }
              },
            )
          })
          .catch((error: unknown) => {
            setLoadMoreError(queryErrorMessage(error) ?? 'Could not load more pull requests.')
          })
          .finally(() => {
            setLoadingMore(false)
          })
      }}
    />
  )

  useDocumentChrome(
    formatDocumentTitle(
      repository?.name ?? repositoryNameFromPath(route.repositoryPath),
      details != null ? `PR #${details.number} · ${details.title}` : 'Pull requests',
    ),
    details != null ? 'pr' : 'default',
  )


  if (session == null || details == null || currentSessionId == null) {
    return (
      <PullRequestPageShell
        pullRequestKey={`${route.repositoryPath}:${number}`}
        rail={rail}
        listPresentation={listPresentation}
        prsOpen={leftSurface === 'prs'}
        onPrsOpenChange={(open) => setLeftSurface(open ? 'prs' : 'none')}
      >
        <header className="topbar">
          <div className="brand">
            <span className="brand-mark">Δ</span>
            <span>Diff Review</span>
          </div>
          {onOpenPullRequestList != null && details == null && (
            <button
              type="button"
              className="icon-button pr-list-trigger"
              aria-label="Open pull requests"
              onClick={onOpenPullRequestList}
            >
              <PullRequestIcon size={16} strokeWidth={2} />
            </button>
          )}
          <RepositoryPicker
            repositoryRoot={route.repositoryPath}
            repositoryName={repository?.name ?? repositoryNameFromPath(route.repositoryPath)}
            onSelect={onOpenPullRequests}
          />
          <ReviewSourcePicker
            repositoryRoot={route.repositoryPath}
            repositoryName={repository?.name ?? repositoryNameFromPath(route.repositoryPath)}
            currentSession={null}
            mode="pr"
            onOpenSession={onOpenSession}
            onOpenPullRequests={onOpenPullRequests}
          />
          <div className="topbar-spacer" />
        </header>
        {details == null && detailError == null && detailLoading && listedPullRequest?.body != null ? (
          <>
            <header className="pr-workspace-header" aria-hidden="true">
              <div className="pr-header-leading">
                <div className="pr-workspace-tabs">
                  <button type="button" className="active" disabled tabIndex={-1}>Overview</button>
                  <button type="button" disabled tabIndex={-1}>Diff</button>
                </div>
              </div>
            </header>
            <section className="pr-overview-stage" aria-label="Pull request overview">
              <PullRequestSummaryPreview summary={listedPullRequest} body={listedPullRequest.body} />
            </section>
          </>
        ) : details == null ? (
          <section className="pr-selection-empty">
            {detailError != null ? (
              <><span>Pull request unavailable</span><p>{detailError}</p></>
            ) : detailLoading ? (
              <><span className="loading-ring" /><p>Loading pull request…</p></>
            ) : (
              <><span className="empty-glyph">↗</span><p>Select a pull request to begin.</p></>
            )}
          </section>
        ) : (
          <>
            <PullRequestViewHeader
              key={details.number}
              view={pendingPullRequestView}
              details={details}
              onViewChange={setPendingPullRequestView}
              onOpenPullRequestList={onOpenPullRequestList}
              currentRevision={false}
              reviewComments={[]}
              reviewReady={false}
              onSubmitReview={async () => undefined}
              onSetDraft={async (isDraft) => {
                await setPullRequestDraft(details.number, {
                  repositoryPath: route.repositoryPath,
                  isDraft,
                })
                queryClient.setQueryData(
                  ['pull-request-details', route.repositoryPath, details.number],
                  (current: PullRequestDetails | undefined) => current == null ? undefined : ({
                    ...current,
                    isDraft,
                  }),
                )
                refreshPullRequestData(details.number)
              }}
              onSquashMerge={async () => undefined}
            />
            <section
              id="pull-request-overview"
              className={`pr-overview-stage${pendingPullRequestView === 'overview' ? '' : ' is-hidden'}`}
              role="tabpanel"
              aria-labelledby="pull-request-overview-tab"
              aria-hidden={pendingPullRequestView !== 'overview'}
            >
              {detailError != null && <div className="error-banner">{detailError}</div>}
              <PullRequestConversation
                key={details.number}
                details={details}
                repositoryPath={route.repositoryPath}
                onSetLabel={(label, selected) => savePullRequestLabel(details.number, label, selected)}
                onSetReviewer={(reviewer, requested) => savePullRequestReviewer(details.number, reviewer, requested)}
                onUpdateText={(changes) => savePullRequestText(details.number, changes)}
                oldRevision={false}
                resolvedTheme={resolvedTheme}
                onNavigate={() => undefined}
                onAddComment={async (body, replyToId) => {
                  await addPullRequestComment(details.number, {
                    repositoryPath: route.repositoryPath,
                    body,
                    replyToId,
                  })
                  refreshPullRequestData(details.number)
                }}
              />
            </section>
            <div
              id="pull-request-diff"
              className={`review-workspace-body${pendingPullRequestView !== 'diff' ? ' is-hidden' : ''}`}
              role="tabpanel"
              aria-labelledby="pull-request-diff-tab"
              aria-hidden={pendingPullRequestView !== 'diff'}
            >
              <section className="pr-selection-empty">
                {queryErrorMessage(workspaceQuery.error) != null ? (
                  <><span>Diff unavailable</span><p>{queryErrorMessage(workspaceQuery.error)}</p></>
                ) : revisionLoading ? (
                  <><span className="loading-ring" /><p>Resolving pull request revision…</p></>
                ) : (
                  <><span className="empty-glyph">Δ</span><p>Diff is not ready yet.</p></>
                )}
              </section>
            </div>
          </>
        )}
      </PullRequestPageShell>
    )
  }

  return (
    <PullRequestPageShell
      pullRequestKey={`${route.repositoryPath}:${number}`}
      rail={rail}
      listPresentation={listPresentation}
      prsOpen={leftSurface === 'prs'}
      onPrsOpenChange={(open) => setLeftSurface(open ? 'prs' : 'none')}
    >
      <ReviewWorkspaceStore sessionId={session.id}>
        <ReviewWorkspace
          embedded
          session={session}
          initialPullRequestView={pendingPullRequestView}
          panelsOpen={leftSurface === 'review'}
          onPanelsOpenChange={setReviewPanelsOpen}
          onChatOpen={() => setLeftSurface('none')}
          onOpenPullRequestList={onOpenPullRequestList}
          error={detailError}
          onSessionChange={(nextSession) => updateWorkspace((current) => ({
            ...current,
            currentSession: current.currentSession.id === nextSession.id
              ? nextSession
              : current.currentSession,
            selectedSession: nextSession,
          }))}
          onOpenSession={onOpenSession}
          onOpenPullRequests={onOpenPullRequests}
          onReload={async () => {
            const nextSession = await getSession(session.id)
            updateWorkspace((current) => ({
              ...current,
              currentSession: current.currentSession.id === nextSession.id
                ? nextSession
                : current.currentSession,
              selectedSession: nextSession,
            }))
          }}
          themePreference={themePreference}
          resolvedTheme={resolvedTheme}
          onThemeChange={onThemeChange}
          pullRequest={{
            details,
            commits: workspace?.currentSession.commits ?? [],
            revisions,
            currentSessionId,
            historyRevisionSelected: historySelection?.repositoryPath === route.repositoryPath &&
              historySelection.number === number && historySelection.sessionId === session.id,
            onCheckCurrentRevision: async () => {
              await refreshPullRequestDetails(details.number)
              return queryClient.fetchQuery({
                queryKey: workspaceKey,
                staleTime: 0,
                queryFn: () => openPullRequest(details.number, {
                  repositoryPath: route.repositoryPath, revisionId: session.id,
                }),
              })
            },
            piStatus,
            onSelectRevision: (id, replace) => {
              if (!replace) {
                setHistorySelection(id === currentSessionId ? null : {
                  repositoryPath: route.repositoryPath, number: details.number, sessionId: id,
                })
              }
              const currentWorkspace = queryClient.getQueryData<PullRequestWorkspace>(workspaceKey)
              if (replace && currentWorkspace && id === currentWorkspace.currentSession.id) {
                queryClient.setQueryData(
                  pullRequestWorkspaceQueryKey(route.repositoryPath, number, id),
                  { ...currentWorkspace, selectedSession: currentWorkspace.currentSession },
                )
              }
              onOpenPullRequests(route.repositoryPath, number, id, replace)
            },
            onOpenCommit: async (commitId) => {
              const next = await createSession({
                repositoryPath: route.repositoryPath,
                target: { kind: 'range', expression: commitId },
              })
              onOpenSession(next.id)
            },
            onSetLabel: (label, selected) => savePullRequestLabel(details.number, label, selected),
            onSetReviewer: (reviewer, requested) => savePullRequestReviewer(details.number, reviewer, requested),
            onUpdateText: (changes) => savePullRequestText(details.number, changes),
            onAddComment: async (body, replyToId) => {
              await addPullRequestComment(details.number, {
                repositoryPath: route.repositoryPath,
                body,
                replyToId,
              })
              refreshPullRequestData(details.number)
            },
            onSubmitReview: async (event, body) => {
              await submitPullRequestReview(details.number, {
                repositoryPath: route.repositoryPath,
                event,
                body,
                sessionId: session.id,
              })
              refreshPullRequestData(details.number)
            },
            onSetDraft: async (isDraft) => {
              await setPullRequestDraft(details.number, {
                repositoryPath: route.repositoryPath,
                isDraft,
              })
              queryClient.setQueriesData<PullRequestWorkspace>(
                { queryKey: ['pull-request-workspace', route.repositoryPath, details.number] },
                (current) => current == null ? undefined : ({
                  ...current,
                  details: { ...current.details, isDraft },
                }),
              )
              queryClient.setQueryData(
                ['pull-request-details', route.repositoryPath, details.number],
                (current: PullRequestDetails | undefined) => current == null ? undefined : ({
                  ...current,
                  isDraft,
                }),
              )
              refreshPullRequestData(details.number)
            },
            onSquashMerge: async () => {
              try {
                await squashMergePullRequest(details.number, {
                  repositoryPath: route.repositoryPath,
                  expectedHeadOid: pullRequestRevisionHead(session),
                  markReady: details.isDraft,
                })
              } catch (error) {
                // A failed merge may still have marked the pull request ready.
                void refreshPullRequestData(details.number)
                throw error
              }
              await refreshPullRequestData(details.number)
            },
            onRefreshDetails: () => refreshPullRequestDetails(details.number),
          }}
        />
      </ReviewWorkspaceStore>
    </PullRequestPageShell>
  )
}

function PullRequestPageShell({
  pullRequestKey,
  rail,
  listPresentation,
  prsOpen,
  onPrsOpenChange,
  children,
}: {
  pullRequestKey: string
  rail: ReactNode
  listPresentation: 'column' | 'page' | 'drawer'
  prsOpen: boolean
  onPrsOpenChange(open: boolean): void
  children: ReactNode
}) {
  return (
    <main
      className={`review-shell pr-review-shell${
        listPresentation === 'column' ? '' : ` is-pr-${listPresentation}`
      }`}
    >
      {listPresentation === 'drawer' ? (
        <PullRequestListDrawer open={prsOpen} onOpenChange={onPrsOpenChange}>
          {rail}
        </PullRequestListDrawer>
      ) : (
        rail
      )}
      <PullRequestTextEditsProvider key={pullRequestKey}>
        {children}
      </PullRequestTextEditsProvider>
    </main>
  )
}

function ReviewWorkspaceStore({
  sessionId,
  children,
}: {
  sessionId: string
  children: ReactNode
}) {
  const [store] = useState(() => createStore())
  useLayoutEffect(() => {
    store.set(composerSessionIdAtom, sessionId)
    store.set(activeFilePathAtom, null)
  }, [sessionId, store])
  return <Provider store={store}>{children}</Provider>
}

function ReviewWorkspace({
  session,
  initialPullRequestView = 'overview',
  error,
  onSessionChange,
  onOpenSession,
  onOpenPullRequests,
  onReload,
  themePreference,
  resolvedTheme,
  onThemeChange,
  pullRequest,
  embedded = false,
  panelsOpen: panelsOpenProp,
  onPanelsOpenChange,
  onChatOpen,
  onOpenPullRequestList,
}: {
  session: ReviewSession
  initialPullRequestView?: PullRequestViewMode
  error: string | null
  onSessionChange(session: ReviewSession): void
  onOpenSession(id: string, replace?: boolean): void
  onOpenPullRequests(repositoryPath: string, pullRequestNumber?: number | null): void
  onReload(): Promise<void>
  themePreference: ThemePreference
  resolvedTheme: ResolvedTheme
  onThemeChange(theme: ThemePreference): void
  pullRequest?: PullRequestWorkspaceContext
  embedded?: boolean
  panelsOpen?: boolean
  onPanelsOpenChange?(open: boolean): void
  onChatOpen?(): void
  onOpenPullRequestList?(): void
}) {
  const viewerRef = useRef<CodeViewHandle<ReviewLineAnnotation, undefined>>(null)
  const narrativeViewerRef = useRef<NarrativeDiffViewHandle>(null)
  const narrativeMode = (session.sections?.length ?? 0) > 0
  const [layout, setLayout] = useState<DiffLayout>('unified')
  const [renderer, setRenderer] = useState<DiffRenderer>(() => storedDiffRenderer())
  const [orderByAnnotation, setOrderByAnnotation] = useState(() => storedOrderByAnnotation())
  const [jevFileOrder, setJevFileOrder] = useState<JevFileOrder | null>(session.jevFileOrder)
  const [jevFileOrderHint, setJevFileOrderHint] = useState<string | null>(null)
  const [editor, setEditor] = useState<EditorId>(() => storedEditor())
  const [overflow, setOverflow] = useState<DiffOverflow>('wrap')
  const [diffStage, setDiffStage] = useState<HTMLElement | null>(null)
  const [pullRequestView, setPullRequestView] = useState<PullRequestViewMode>(initialPullRequestView)
  const previousSessionIdRef = useRef(session.id)
  const automaticNavigationRef = useRef(false)
  const overviewScrollRef = useRef<HTMLElement>(null)
  const host = useHostEnvironment()
  const diffWorkspaceRef = useRef<HTMLDivElement>(null)
  const [diffScroller, setDiffScroller] = useState<HTMLElement | null>(null)
  const lastPointerRef = useRef<{ x: number; y: number } | null>(null)
  // null: leave that view's scroller where it is (the diff restores its remembered position itself).
  const pullRequestScrollPositions = useRef<Record<PullRequestViewMode, number | null>>({
    overview: 0,
    diff: null,
  })
  const [selection, setSelection] = useState<CodeViewLineSelection | null>(null)
  const [hoveredAnnotationId, setHoveredAnnotationId] = useState<string | null>(null)
  const setActiveFilePath = useSetAtom(activeFilePathAtom)
  const [composerSelection, setComposerSelection] = useAtom(composerSelectionAtom)
  const setComposerDraft = useSetAtom(composerDraftAtom)
  const setReviewCommentAvailable = useSetAtom(reviewCommentAvailableAtom)
  const [leftPanelWidth, setLeftPanelWidth] = useState(() =>
    storedPanelWidth('left', 235, 160, 440),
  )
  const [rightPanelWidth, setRightPanelWidth] = useState(() =>
    storedPanelWidth('right', 310, 240, 480),
  )
  const [filePanelVisible, setFilePanelVisible] = useState(() => storedPanelVisible('left'))
  const [annotationPanelVisible, setAnnotationPanelVisible] = useState(() =>
    storedPanelVisible('right'),
  )
  const [busy, setBusy] = useState(false)
  const [repositorySwitchError, setRepositorySwitchError] = useState<string | null>(null)
  const [commentsCopied, setCommentsCopied] = useState(false)
  const [localPanelsOpen, setLocalPanelsOpen] = useState(false)
  const compactLayout = useCompactReviewLayout()
  const panelsOpen = onPanelsOpenChange != null ? panelsOpenProp === true : localPanelsOpen
  const setPanelsOpen = onPanelsOpenChange ?? setLocalPanelsOpen
  const viewedFiles = useMemo(() => new Set(session.viewedFiles), [session.viewedFiles])
  const [collapsedFiles, setCollapsedFiles] = useState(() => new Set(session.viewedFiles))
  const previousItemsRef = useRef<CodeViewItem<ReviewLineAnnotation>[]>([])
  const store = useStore()
  const composerSelectionRef = useRef(composerSelection)
  const onReloadRef = useRef(onReload)
  const annotationsRef = useRef(session.annotations)
  const hoveredAnnotationRef = useRef<SessionAnnotation | null>(null)
  const sessionContentsRef = useRef({ id: session.id, contentKey: patchContentKey(session.patch) })
  composerSelectionRef.current = composerSelection
  onReloadRef.current = onReload
  annotationsRef.current = session.annotations
  hoveredAnnotationRef.current = activeAnnotationById(session.annotations, hoveredAnnotationId)
  const sessionContentKey = useMemo(() => patchContentKey(session.patch), [session.patch])
  sessionContentsRef.current = { id: session.id, contentKey: sessionContentKey }

  useDocumentChrome(
    formatDocumentTitle(
      session.repositoryName,
      pullRequest != null
        ? `PR #${pullRequest.details.number} · ${pullRequest.details.title}`
        : session.targetLabel,
    ),
    pullRequest != null ? 'pr' : 'local',
  )


  const setFileCollapsed = useCallback((filePath: string, collapsed: boolean) => {
    store.set(fileCollapsedAtom(filePath), collapsed)
    setCollapsedFiles((current) => {
      if (current.has(filePath) === collapsed) return current
      const next = new Set(current)
      if (collapsed) next.add(filePath)
      else next.delete(filePath)
      return next
    })
  }, [store])

  // Layout effects, so an unsaved comment is held before the next review's state replaces it.
  useLayoutEffect(() => {
    const contentKey = patchContentKey(session.patch)
    const held = takeHeldDraft(session.id, contentKey)
    setSelection(held?.selection ?? null)
    setComposerSelection(held?.selection ?? null)
    setComposerDraft(held?.draft ?? EMPTY_COMPOSER_DRAFT)
    setActiveFilePath(null)
    return () => holdDraft(session.id, contentKey, store.get(composerSelectionAtom), store.get(composerDraftAtom))
  }, [session.id, session.patch, setActiveFilePath, setComposerDraft, setComposerSelection, store])

  useEffect(() => {
    setReviewCommentAvailable(pullRequest != null && sessionUsesFullCommitRange(session))
  }, [pullRequest, setReviewCommentAvailable])

  useEffect(() => {
    if (!compactLayout) setPanelsOpen(false)
  }, [compactLayout, setPanelsOpen])

  useEffect(() => {
    if (pullRequest != null && pullRequestView !== 'diff') setPanelsOpen(false)
  }, [pullRequest, pullRequestView, setPanelsOpen])

  useEffect(() => {
    setCollapsedFiles(new Set(session.viewedFiles))
  }, [session.id])

  useEffect(() => {
    if (previousSessionIdRef.current === session.id) return
    previousSessionIdRef.current = session.id
    if (automaticNavigationRef.current) {
      automaticNavigationRef.current = false
      return
    }
    setPullRequestView('overview')
    pullRequestScrollPositions.current = { overview: 0, diff: null }
    window.requestAnimationFrame(() => {
      if (overviewScrollRef.current != null) overviewScrollRef.current.scrollTop = 0
      const diffScroller = diffWorkspaceRef.current?.querySelector<HTMLElement>('.diff-view')
      if (diffScroller != null) diffScroller.scrollTop = 0
    })
  }, [session.id])

  const parsedFiles = useMemo(() => {
    if (!session.patch.trim()) return []
    try {
      const contentKey = patchContentKey(session.patch)
      const files = parseReviewPatch(session.patch, `${session.id}:${contentKey}`)
      return files.sort((left, right) => compareReviewFilePaths(left.name, right.name))
    } catch (caught) {
      console.error('Could not parse diff', caught)
      return []
    }
  }, [session.id, session.patch])

  useLayoutEffect(() => {
    for (const file of parsedFiles) {
      store.set(fileCollapsedAtom(file.name), collapsedFiles.has(file.name))
      store.set(fileViewedAtom(file.name), viewedFiles.has(file.name))
    }
  }, [collapsedFiles, parsedFiles, store, viewedFiles])

  const filePaths = useMemo(
    () => parsedFiles.map((file) => file.name),
    [parsedFiles],
  )
  const viewedFilePaths = useMemo(
    () => filePaths.filter((name) => viewedFiles.has(name)),
    [filePaths, viewedFiles],
  )
  const testFilePaths = useMemo(
    () => filePaths.filter(isTestFilePath),
    [filePaths],
  )
  const anyFileExpanded = filePaths.some((name) => !collapsedFiles.has(name))
  const anyViewedExpanded = viewedFilePaths.some((name) => !collapsedFiles.has(name))
  const anyTestExpanded = testFilePaths.some((name) => !collapsedFiles.has(name))
  const setFilesCollapsed = useCallback((paths: readonly string[], collapsed: boolean) => {
    for (const filePath of paths) {
      store.set(fileCollapsedAtom(filePath), collapsed)
    }
    setCollapsedFiles((current) => {
      const next = new Set(current)
      for (const filePath of paths) {
        if (collapsed) next.add(filePath)
        else next.delete(filePath)
      }
      return next
    })
  }, [store])

  useEffect(() => {
    setJevFileOrder(session.jevFileOrder)
  }, [session.id])

  useEffect(() => {
    if (session.jevFileOrder != null) setJevFileOrder(session.jevFileOrder)
  }, [session.jevFileOrder])

  useEffect(() => {
    if (!orderByAnnotation) {
      setJevFileOrderHint(null)
      return
    }
    let cancelled = false
    setJevFileOrderHint('Sorting files…')
    void requestJevFileOrder(session.id)
      .then((result) => {
        if (cancelled) return
        if (result.status === 'ready') {
          setJevFileOrder(result.order)
          setJevFileOrderHint('Sorted files without annotations.')
          return
        }
        setJevFileOrderHint(result.message)
      })
      .catch(() => {
        if (!cancelled) setJevFileOrderHint(JEV_FILE_ORDER_FAILED_HINT)
      })
    return () => {
      cancelled = true
    }
  }, [
    orderByAnnotation,
    session.id,
    session.patch,
    session.selectedCommitStart,
    session.selectedCommitEnd,
  ])

  const narrativeGroups = useMemo(
    () => groupReviewFiles(parsedFiles, session.annotations, session.sections ?? [],
      orderByAnnotation ? jevFileOrder?.paths ?? null : null),
    [jevFileOrder, orderByAnnotation, parsedFiles, session.annotations, session.sections],
  )
  const showGroups = narrativeMode || narrativeGroups.length > 1
  const displayFiles = useMemo(() => narrativeGroups.flatMap((group) => group.files), [narrativeGroups])

  const items = useMemo<CodeViewItem<ReviewLineAnnotation>[]>(() => {
    const nextItems = buildCodeViewItems(
      displayFiles,
      session.annotations,
      composerSelection,
      collapsedFiles,
      previousItemsRef.current,
    )
    previousItemsRef.current = nextItems
    return nextItems
  }, [collapsedFiles, composerSelection, displayFiles, session.annotations])

  const openComposer = useCallback((next: CodeViewLineSelection) => {
    setSelection(next)
    const current = composerSelectionRef.current
    if (current != null && areCodeViewSelectionsEqual(current, next)) return
    setComposerSelection(next)
    setComposerDraft(EMPTY_COMPOSER_DRAFT)
  }, [setComposerDraft, setComposerSelection])

  const closeComposer = useCallback(() => {
    setSelection(null)
    setComposerSelection(null)
    setComposerDraft(EMPTY_COMPOSER_DRAFT)
  }, [setComposerDraft, setComposerSelection])

  // Pinned bars cover too much of a phone screen, so nothing sticks over the diff there.
  const stickyDiff = !usePhonePage()
  const diffOptions = useMemo<CodeViewReactOptions<ReviewLineAnnotation, undefined>>(
    () => ({
      theme: { dark: 'pierre-dark', light: 'pierre-light' },
      themeType: resolvedTheme,
      diffStyle: layout,
      diffIndicators: 'bars',
      overflow,
      enableLineSelection: true,
      lineHoverHighlight: 'both',
      hunkSeparators: 'line-info-basic',
      stickyHeaders: stickyDiff,
      layout: { paddingTop: 0, paddingBottom: 0, gap: 0 },
      collapsedContextThreshold: PIERRE_COLLAPSED_CONTEXT_THRESHOLD,
      expansionLineCount: 20,
      lineDiffType: 'word-alt',
      itemMetrics: { lineHeight: 16 },
      onLineSelectionEnd(range, context) {
        if (range == null) return
        openComposer({ id: context.item.id, range })
      },
      async loadDiffFiles(fileDiff) {
        const { id, contentKey } = sessionContentsRef.current
        const oldPath = fileDiff.prevName ?? fileDiff.name
        const newPath = fileDiff.name
        if (fileDiff.type === 'rename-pure') {
          const pair = await loadReviewFilePair(id, contentKey, null, newPath)
          if (pair.new == null) throw new Error(`Could not load ${newPath}`)
          return {
            oldFile: null,
            newFile: {
              name: newPath,
              contents: pair.new,
              cacheKey: `${id}:${contentKey}:new:${newPath}`,
            },
          }
        }
        const pair = await loadReviewFilePair(id, contentKey, oldPath, newPath)
        if (pair.old == null || pair.new == null) {
          throw new Error(`Could not load both versions of ${newPath}`)
        }
        return {
          oldFile: {
            name: oldPath,
            contents: pair.old,
            cacheKey: `${id}:${contentKey}:old:${oldPath}`,
          },
          newFile: {
            name: newPath,
            contents: pair.new,
            cacheKey: `${id}:${contentKey}:new:${newPath}`,
          },
        }
      },
      onPostRender(node, _instance, phase, context) {
        if (phase !== 'unmount') {
          applyWrapIndents(node, context.item.id)
          applyHoveredRange(node, context, hoveredAnnotationRef.current)
        }
      },
      unsafeCSS: [
        '[data-diffs-header="default"] { cursor: pointer; }',
        '[data-code] { scrollbar-gutter: auto; }',
        // Not keyed on data-sticky: Pierre caches header HTML, so the attribute goes stale when stickyHeaders changes.
        '[data-diffs-header] { position: var(--diff-header-position); top: var(--section-bar-height, 0px); z-index: 1; background-color: var(--diffs-bg); }',
        '[data-review-hover] { box-shadow: inset 2px 0 0 color-mix(in srgb, var(--blue) 50%, transparent); background-image: linear-gradient(color-mix(in srgb, var(--blue) 8%, transparent), color-mix(in srgb, var(--blue) 8%, transparent)); }',
        wrapIndentCSS,
      ].join(' '),
    }),
    [layout, openComposer, overflow, resolvedTheme, stickyDiff],
  )

  // FileDiff has its own supported option surface, without CodeView-only layout or callbacks.
  const narrativeOptions = useMemo<FileDiffOptions<ReviewLineAnnotation, undefined>>(() => ({
    theme: diffOptions.theme,
    themeType: diffOptions.themeType,
    diffStyle: diffOptions.diffStyle,
    diffIndicators: diffOptions.diffIndicators,
    overflow: diffOptions.overflow,
    enableLineSelection: diffOptions.enableLineSelection,
    lineHoverHighlight: diffOptions.lineHoverHighlight,
    hunkSeparators: 'line-info-basic',
    stickyHeader: diffOptions.stickyHeaders,
    collapsedContextThreshold: diffOptions.collapsedContextThreshold,
    expansionLineCount: diffOptions.expansionLineCount,
    lineDiffType: diffOptions.lineDiffType,
    loadDiffFiles: diffOptions.loadDiffFiles,
    unsafeCSS: diffOptions.unsafeCSS,
  }), [diffOptions])
  const handleNarrativePostRender = useCallback((node: HTMLElement, id: string) => {
    applyWrapIndents(node, id)
    applyHoveredRange(node, { item: { id } }, hoveredAnnotationRef.current)
  }, [])

  const handleSelection = useCallback((next: CodeViewLineSelection | null) => {
    if (next == null && composerSelectionRef.current != null) {
      setComposerSelection(null)
      setComposerDraft(EMPTY_COMPOSER_DRAFT)
    }
    setSelection(next)
  }, [setComposerDraft, setComposerSelection])

  useEffect(() => {
    const root = diffWorkspaceRef.current
    if (root == null) return
    const hovered = hoveredAnnotationRef.current
    for (const node of root.querySelectorAll<HTMLElement>('diff-review-diffs')) {
      const fileId = node.querySelector('[data-file-id]')?.getAttribute('data-file-id')
      if (fileId == null) continue
      const context = { item: { id: fileId } }
      applyHoveredRange(node, context, hovered)
    }
  }, [hoveredAnnotationId, session.annotations])

  const setArchived = useCallback(async (annotationId: string, archived: boolean) => {
    if (archived) {
      setHoveredAnnotationId((current) => current === annotationId ? null : current)
      const annotation = session.annotations.find((candidate) => candidate.id === annotationId)
      if (annotation?.comment?.trim()) {
        // Copying is a convenience: it must neither delay nor block archiving.
        void copyAnnotationForAgent(session.id, annotation, session.annotations, parsedFiles)
          .catch(() => showCopiedToast('Could not copy annotation'))
      }
    }
    await setAnnotationArchived(session.id, annotationId, archived)
    await onReload()
  }, [onReload, parsedFiles, session.annotations, session.id])

  const setViewedAnnotation = useCallback(async (annotationId: string, viewed: boolean) => {
    onSessionChange(await setAnnotationViewed(session.id, annotationId, viewed))
  }, [onSessionChange, session.id])

  const editAnnotation = useCallback(async (
    annotationId: string,
    nextComment: string,
    intent?: AnnotationIntent,
  ) => {
    await updateAnnotationComment(session.id, annotationId, {
      comment: nextComment,
      intent,
    })
    await onReload()
  }, [onReload, session.id])

  const addUserGlobalComment = useCallback(async (nextComment: string) => {
    await addGlobalComment(session.id, nextComment)
    await onReload()
  }, [onReload, session.id])

  const editGlobalComment = useCallback(async (commentId: string, nextComment: string) => {
    await updateGlobalComment(session.id, commentId, nextComment)
    await onReload()
  }, [onReload, session.id])

  const archiveGlobalComment = useCallback(async (commentId: string, archived: boolean) => {
    await setGlobalCommentArchived(session.id, commentId, archived)
    await onReload()
  }, [onReload, session.id])

  const archiveAll = useCallback(async () => {
    setHoveredAnnotationId(null)
    onSessionChange(await archiveAllAnnotations(session.id))
  }, [onSessionChange, session.id])

  const setViewed = useCallback(async (filePath: string, viewed: boolean) => {
    const updated = await setFileViewed(session.id, filePath, viewed)
    store.set(fileViewedAtom(filePath), viewed)
    setFileCollapsed(filePath, viewed)
    onSessionChange(updated)
    const afterCollapseLayout = () => {
      if (viewed) revealFileHeaderInViewport(diffWorkspaceRef.current, filePath)
      const pointer = lastPointerRef.current
      const next = pointer != null ? fileIdAtClientPoint(host.root, pointer.x, pointer.y) : null
      if (next != null) {
        setActiveFilePath((current) => current === next ? current : next)
      }
    }
    // Collapse height updates after paint; one extra frame lets hit-test see the new file.
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(afterCollapseLayout)
    })
  }, [onSessionChange, session.id, setFileCollapsed, store])
  const addFile = useCallback(async (filePath: string) => {
    onSessionChange(await stageFile(session.id, filePath))
  }, [onSessionChange, session.id])

  const stagingEnabled = targetSupportsStaging(shownTarget(session))
  const unstagedPathSet = useMemo(
    () => session.unstagedPaths == null ? null : new Set(session.unstagedPaths),
    [session.unstagedPaths],
  )
  const renderHeaderPrefix = useCallback((item: CodeViewItem<ReviewLineAnnotation>) => {
    // Sections show their label in the overview instead of in the file header.
    const group = showGroups && !narrativeMode
      ? narrativeGroups.find((candidate) => candidate.files[0]?.name === item.id)
      : undefined
    return (
      <div className="file-header-prefix">
        <FileHeaderCollapse filePath={item.id} onToggleCollapsed={setFileCollapsed} />
        {group != null && <span className="default-group-label">{group.label}</span>}
      </div>
    )
  }, [narrativeGroups, narrativeMode, setFileCollapsed, showGroups])

  const renderHeaderFilenameSuffix = useCallback((item: CodeViewItem<ReviewLineAnnotation>) => (
    <FileCopyButton filePath={item.id} />
  ), [])

  const renderHeaderMetadata = useCallback((item: CodeViewItem<ReviewLineAnnotation>) => (
    <FileHeaderControls
      filePath={item.id}
      stagingEnabled={stagingEnabled && (unstagedPathSet == null || unstagedPathSet.has(item.id))}
      onAdd={addFile}
      onSetViewed={setViewed}
    />
  ), [addFile, setViewed, stagingEnabled, unstagedPathSet])

  const handleComposerSubmitted = useCallback(async () => {
    closeComposer()
    await onReloadRef.current()
  }, [closeComposer])

  const renderInlineAnnotation = useCallback((
    annotation: SessionAnnotation,
    replies: SessionAnnotation[],
    interactive: boolean,
  ) => (
    <InlineAnnotation
      interactive={interactive}
      annotation={annotation}
      files={parsedFiles}
      onHover={setHoveredAnnotationId}
      replies={replies}
      onArchive={(annotationId) => setArchived(annotationId, true)}
      onUpdateComment={editAnnotation}
      onCopy={(item) => copyAnnotationForAgent(
        session.id,
        item,
        session.annotations,
        parsedFiles,
      )}
      onReply={annotation.source === 'agent' && annotation.replyToId == null
        ? (comment) => addAnnotation(session.id, {
            filePath: annotation.filePath,
            side: annotation.side,
            startLine: annotation.startLine,
            endSide: annotation.endSide ?? undefined,
            endLine: annotation.endLine,
            comment,
            source: 'user',
            replyToId: annotation.id,
          }).then(() => onReloadRef.current())
        : undefined}
    />
  ), [editAnnotation, parsedFiles, session.annotations, session.id, setArchived])

  const renderAnnotation = useCallback((annotation: DiffLineAnnotation<ReviewLineAnnotation> | LineAnnotation<ReviewLineAnnotation>) => {
    const metadata = annotation.metadata
    if (metadata == null) return null
    return metadata.kind === 'composer' ? (
      <InlineComposer
        selection={metadata.selection}
        files={parsedFiles}
        onCancel={closeComposer}
        onSubmitted={handleComposerSubmitted}
      />
    ) : renderInlineAnnotation(
      metadata.annotation,
      session.annotations.filter((item) =>
        item.replyToId === metadata.annotation.id &&
        item.archivedAt == null &&
        item.comment != null
      ),
      false,
    )
  }, [closeComposer, handleComposerSubmitted, parsedFiles, renderInlineAnnotation, session.annotations])

  useLayoutEffect(() => {
    setDiffScroller(diffWorkspaceRef.current?.querySelector<HTMLElement>('.diff-view') ?? null)
  }, [items.length, layout, renderer, resolvedTheme, session.id, session.patch, narrativeMode, pullRequestView])

  // One remembered position per session (a target at one revision) and commit selection within it.
  const diffLocator = (scroller: HTMLElement): DiffScrollLocator => {
    if (renderer === 'difftastic') return difftasticScrollLocator(scroller)
    if (narrativeMode) {
      return pierreScrollLocator(domFileTops(scroller), (id) => narrativeViewerRef.current?.getFileLayout(id))
    }
    const viewer = viewerRef.current?.getInstance()
    const rendered = new Map(viewer?.getRenderedItems().map((item) => [item.id, item]))
    return pierreScrollLocator(
      items.map((item) => ({ id: item.id, top: viewer?.getTopForItem(item.id) })),
      (id) => {
        const item = rendered.get(id)
        return item?.type === 'diff' ? item.instance : undefined
      },
    )
  }
  const diffScrollMemory = useDiffScrollMemory({
    scroller: diffScroller,
    viewKey: `${session.id}:${session.selectedCommitStart ?? ''}..${session.selectedCommitEnd ?? ''}`,
    contentKey: sessionContentKey,
    locator: diffLocator,
  })
  const diffNavigated = diffScrollMemory.navigated
  useEditorReveal(diffScroller)

  useEffect(() => {
    const onPointerMove = (event: PointerEvent) => {
      lastPointerRef.current = { x: event.clientX, y: event.clientY }
    }
    const clearPointer = () => {
      lastPointerRef.current = null
    }
    window.addEventListener('pointermove', onPointerMove)
    document.addEventListener('pointerleave', clearPointer)
    window.addEventListener('blur', clearPointer)
    return () => {
      window.removeEventListener('pointermove', onPointerMove)
      document.removeEventListener('pointerleave', clearPointer)
      window.removeEventListener('blur', clearPointer)
    }
  }, [])

  // Only advertise search for a visible Pierre diff, not the PR overview or Difftastic.
  const searchAvailable = (pullRequest == null || pullRequestView === 'diff')
    && renderer !== 'difftastic' && items.length > 0
  const openSearch = useCallback(() => {
    if (narrativeMode) narrativeViewerRef.current?.openSearch()
    else viewerRef.current?.openSearch({ scope: 'all' })
  }, [narrativeMode])
  useHotkey('Mod+F', openSearch, { enabled: searchAvailable, target: host.hotkeyTarget })
  useEffect(() => {
    if (!searchAvailable) return
    const register = host.embedded ? host.onSearchChange : setEmbedSearch
    register?.(openSearch)
    return () => register?.(null)
  }, [searchAvailable, host.embedded, host.onSearchChange, openSearch])

  useHotkey('V', (event) => {
    // Diff text need not take focus. Only consume the document shortcut for the
    // hovered or focused mount; other review tabs share this document too.
    if (event.defaultPrevented || event.isComposing) return
    const target = host.hotkeyTarget
    if (target && !event.composedPath().includes(target) && !target.matches(':hover')) return
    event.preventDefault()
    event.stopPropagation()
    if (event.repeat) return

    const pointer = lastPointerRef.current
    // Hit-test now, like files. Hover state goes stale on scroll, collapse, and blur.
    const annotationId = pointer != null
      ? annotationIdAtClientPoint(host.root, pointer.x, pointer.y)
      : null
    if (annotationId != null) {
      const annotation = activeAnnotationById(annotationsRef.current, annotationId)
      if (annotation != null) {
        void setViewedAnnotation(annotation.id, annotation.viewedAt == null).catch((caught) => {
          console.error(`Could not toggle viewed state for annotation ${annotation.id}`, caught)
        })
      }
      return
    }

    const viewer = viewerRef.current?.getInstance()
    const filePath =
      (pointer != null ? fileIdAtClientPoint(host.root, pointer.x, pointer.y) : null)
      ?? store.get(activeFilePathAtom)
      ?? (viewer != null ? fileIdAtCodeViewScroll(viewer, items, viewer.getScrollTop()) : null)
      ?? items.at(0)?.id

    if (filePath == null) return
    void setViewed(filePath, !viewedFiles.has(filePath)).catch((caught) => {
      console.error(`Could not toggle viewed state for ${filePath}`, caught)
    })
  }, {
    enabled: pullRequest == null || pullRequestView === 'diff',
    conflictBehavior: 'allow',
    preventDefault: false,
    stopPropagation: false,
    ignoreInputs: true,
    meta: {
      name: 'Toggle viewed',
      description: 'Toggle viewed for the hovered annotation or current file',
    },
  })

  const [localRefreshAvailable, setRefreshAvailable] = useState(false)
  const refreshAvailable = localRefreshAvailable || Boolean(
    pullRequest && pullRequest.currentSessionId !== session.id,
  )
  const refreshInFlight = useRef(false)
  const autoRefreshState = useRef({ session, busy, pullRequest })
  autoRefreshState.current = { session, busy, pullRequest }
  const canAutoRefresh = (ignoreBusy = false, checkedPiStatus?: PiReviewStatus) => {
    const current = autoRefreshState.current
    const piStatus = checkedPiStatus ?? current.pullRequest?.piStatus
    const draft = store.get(composerDraftAtom)
    return canAutoRefreshReview(current.session,
      (!ignoreBusy && current.busy) || store.get(composerSelectionAtom) != null ||
      draft.busy || draft.comment.length > 0 ||
      (piStatus != null && piStatus.state !== 'idle'),
    )
  }

  const canAutoRefreshRef = useRef(canAutoRefresh)
  canAutoRefreshRef.current = canAutoRefresh
  const onRefreshDetails = pullRequest?.onRefreshDetails
  const refresh = useCallback(async (automatic = false) => {
    if (refreshInFlight.current) return
    refreshInFlight.current = true
    setBusy(true)
    try {
      const [updated] = await Promise.all([
        refreshSession(session.id),
        onRefreshDetails?.() ?? Promise.resolve(),
      ])
      // An annotation or draft may have appeared while the request was running.
      if (automatic && (autoRefreshState.current.session.id !== session.id || !canAutoRefreshRef.current(true))) return
      setRefreshAvailable(false)
      if (updated.id === session.id) onSessionChange(updated)
      else {
        automaticNavigationRef.current = automatic
        onOpenSession(updated.id, automatic)
      }
    } finally {
      refreshInFlight.current = false
      setBusy(false)
    }
  }, [onOpenSession, onRefreshDetails, onSessionChange, session.id, store])
  const refreshRef = useRef(refresh)
  refreshRef.current = refresh

  useEffect(() => {
    let cancelled = false
    let checking = false
    setRefreshAvailable(false)
    const check = async (automatic: boolean, revalidatePr = false) => {
      if (checking || document.visibilityState === 'hidden') return
      checking = true
      try {
        const prior = autoRefreshState.current
        // Revalidate on tab return, not on every 10-second badge check.
        const latestPr = revalidatePr && prior.pullRequest
          ? await prior.pullRequest.onCheckCurrentRevision()
          : null
        if (cancelled) return
        const current = autoRefreshState.current
        const currentPrSessionId = latestPr?.currentSession.id ?? current.pullRequest?.currentSessionId
        const stale = current.pullRequest != null
          ? currentPrSessionId !== session.id
          : (await getSessionFreshness(session.id)).stale
        if (cancelled) return
        setRefreshAvailable(stale)
        if (!stale || !automatic || refreshInFlight.current || !canAutoRefreshRef.current(false, latestPr?.piStatus)) return
        if (current.pullRequest != null && currentPrSessionId) {
          // Busy checks may retry; only a deliberate history selection blocks following latest.
          if (current.pullRequest.historyRevisionSelected) return
          if (latestPr && !canAutoRefreshReview(latestPr.selectedSession, latestPr.piStatus.state !== 'idle')) return
          automaticNavigationRef.current = true
          current.pullRequest.onSelectRevision(currentPrSessionId, true)
        } else {
          await refreshRef.current(true)
        }
      } catch (caught) {
        // Keep the update badge available when an automatic refresh fails.
        console.error('Could not check or refresh diff', caught)
      } finally {
        checking = false
      }
    }
    void check(true)
    const timer = window.setInterval(() => void check(false), 10_000)
    const onVisibility = () => {
      if (document.visibilityState === 'visible') void check(true, true)
    }
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      cancelled = true
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [session.id])

  const updateIgnoreWhitespace = useCallback(async (ignoreWhitespace: boolean) => {
    setBusy(true)
    try {
      onSessionChange(await setIgnoreWhitespace(session.id, ignoreWhitespace))
    } finally {
      setBusy(false)
    }
  }, [onSessionChange, session.id])

  const selectRepository = useCallback(async (repositoryPath: string) => {
    if (repositoryPath === session.repositoryRoot) return
    setRepositorySwitchError(null)
    setBusy(true)
    try {
      const ranges = session.target.kind === 'range'
        ? await Promise.all([
          getRepositoryInfo(session.repositoryRoot),
          getRepositoryInfo(repositoryPath),
        ]).then(([source, destination]) => ({
          sourceBranchRange: source.branchRange,
          destinationBranchRange: destination.branchRange,
        }))
        : {}
      const target = reviewTargetForRepositorySwitch(session.target, ranges)
      if (target == null) {
        onOpenPullRequests(repositoryPath)
        return
      }
      const next = await createSession({ repositoryPath, target })
      onOpenSession(next.id)
    } catch (caught) {
      setRepositorySwitchError(queryErrorMessage(caught) ?? 'Could not open repository.')
    } finally {
      setBusy(false)
    }
  }, [onOpenPullRequests, onOpenSession, session.repositoryRoot, session.target])

  const humanAnnotations = useMemo(() => session.annotations.filter(
    (annotation) =>
      annotation.archivedAt == null &&
      annotation.source === 'user' &&
      annotation.intent === 'annotation' &&
      Boolean(annotation.comment?.trim()),
  ), [session.annotations])
  const humanGlobalComments = useMemo(() => session.globalComments.filter(
    (comment) => comment.archivedAt == null && comment.source === 'user',
  ), [session.globalComments])
  const hasHumanComments = humanAnnotations.length > 0 || humanGlobalComments.length > 0
  const copyHumanComments = useCallback(async () => {
    await writeClipboardText(
      await formatCommentsForAgent(
        session.id,
        humanGlobalComments.map((comment) => comment.comment),
        humanAnnotations,
        session.annotations,
        parsedFiles,
      ),
    )
    const count = humanAnnotations.length + humanGlobalComments.length
    showCopiedToast(`Copied ${count} annotation${count === 1 ? '' : 's'}`)
    setCommentsCopied(true)
    window.setTimeout(() => setCommentsCopied(false), 1600)
  }, [humanAnnotations, humanGlobalComments, parsedFiles, session.annotations, session.id])

  useEffect(() => {
    const onCopy = (event: globalThis.KeyboardEvent) => {
      const isCommandC =
        event.metaKey &&
        !event.ctrlKey &&
        !event.altKey &&
        !event.shiftKey &&
        event.key.toLowerCase() === 'c'
      if (!isCommandC) return
      if (!hasHumanComments || hasDocumentSelection(host.root)) return
      event.preventDefault()
      void copyHumanComments()
    }
    // A hosted client owns ⌘C only for key events from its own tree; the host keeps its own copy.
    const target: HTMLElement | Document = host.hotkeyTarget ?? document
    target.addEventListener('keydown', onCopy as EventListener)
    return () => target.removeEventListener('keydown', onCopy as EventListener)
  }, [copyHumanComments, hasHumanComments, host])

  const chatSend = useChatSend(session, parsedFiles)
  const unsentAnnotations = humanAnnotations.filter((annotation) => annotation.sentToChatAt == null)
  const unsentGlobalComments = humanGlobalComments.filter((comment) => comment.sentToChatAt == null)
  const unsentCount = unsentAnnotations.length + unsentGlobalComments.length

  const switchPullRequestView = useCallback((next: PullRequestViewMode) => {
    if (next === pullRequestView) return
    const currentScroller = pullRequestView === 'overview'
      ? overviewScrollRef.current
      : diffWorkspaceRef.current?.querySelector<HTMLElement>('.diff-view')
    pullRequestScrollPositions.current[pullRequestView] = currentScroller?.scrollTop ?? 0
    setPullRequestView(next)
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        const nextScroller = next === 'overview'
          ? overviewScrollRef.current
          : diffWorkspaceRef.current?.querySelector<HTMLElement>('.diff-view')
        const position = pullRequestScrollPositions.current[next]
        if (nextScroller != null && position != null) nextScroller.scrollTop = position
      })
    })
  }, [pullRequestView])

  const navigateToPullRequestActivity = useCallback((activity: PullRequestActivity) => {
    if (activity.kind === 'timeline' && activity.event === 'committed' && activity.commitId != null) {
      void pullRequest?.onOpenCommit(activity.commitId)
      return
    }
    if (activity.kind !== 'review-comment' || activity.line == null) return
    diffNavigated()
    const lineNumber = activity.line
    switchPullRequestView('diff')
    const fileId = activity.path
    if (fileId == null) return
    setActiveFilePath(fileId)
    setFileCollapsed(fileId, false)
    const side = activity.side === 'old' ? 'old' : 'new'
    if (renderer === 'difftastic') {
      scheduleDifftasticScroll(diffWorkspaceRef.current, fileId, { line: lineNumber, side })
      return
    }
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        if (narrativeMode) {
          narrativeViewerRef.current?.scrollToAnnotation(fileId, lineNumber, side === 'old' ? 'deletions' : 'additions', 'start')
          return
        }
        viewerRef.current?.scrollTo({
          type: 'line',
          id: fileId,
          lineNumber,
          side: side === 'old' ? 'deletions' : 'additions',
          align: 'start',
          behavior: 'smooth-auto',
        })
      })
    })
  }, [diffNavigated, narrativeMode, pullRequest, renderer, setFileCollapsed, switchPullRequestView])

  const selectFile = useCallback((id: string) => {
    diffNavigated()
    setActiveFilePath(id)
    setFileCollapsed(id, false)
    setPanelsOpen(false)
    if (pullRequest != null) switchPullRequestView('diff')
    if (renderer === 'difftastic') {
      scheduleDifftasticScroll(diffWorkspaceRef.current, id)
      return
    }
    window.requestAnimationFrame(() => {
      if (narrativeMode) narrativeViewerRef.current?.scrollToFile(id)
      else viewerRef.current?.scrollTo({ type: 'item', id, align: 'start', offset: 8 })
    })
  }, [diffNavigated, narrativeMode, pullRequest, renderer, setFileCollapsed, switchPullRequestView])

  const scopeNavigationFrame = useRef<number | null>(null)
  useEffect(() => () => {
    if (scopeNavigationFrame.current != null) window.cancelAnimationFrame(scopeNavigationFrame.current)
  }, [])
  const navigateToScopeLine = useCallback((fileId: string, side: 'old' | 'new', lineNumber: number, depth: number) => {
    diffNavigated()
    const selectionSide = side === 'old' ? 'deletions' : 'additions'
    if (narrativeMode) {
      narrativeViewerRef.current?.scrollToAnnotation(fileId, lineNumber, selectionSide, 'start')
      return
    }
    if (scopeNavigationFrame.current != null) window.cancelAnimationFrame(scopeNavigationFrame.current)
    // The pinned rows above this one stay pinned after the jump.
    const offset = depth * 16
    let attempts = 0
    let revealed = false
    const tick = () => {
      scopeNavigationFrame.current = null
      const viewer = viewerRef.current
      const rendered = viewer?.getInstance()?.getRenderedItems().find((item) => item.id === fileId)
      if (viewer == null) return
      if (rendered?.type === 'diff' && rendered.instance.getLinePosition(lineNumber, selectionSide) == null) {
        // The declaration is folded into a collapsed gap: expand it first.
        if (!revealed) revealed = revealNarrativeLine(rendered.instance, lineNumber, selectionSide)
        if (revealed && ++attempts < 60) {
          scopeNavigationFrame.current = window.requestAnimationFrame(tick)
          return
        }
      }
      viewer.scrollTo({ type: 'line', id: fileId, lineNumber, side: selectionSide, align: 'start', offset })
    }
    tick()
  }, [diffNavigated, narrativeMode])

  const navigateToLine = useCallback(({ fileId, side: diffSide, line, annotationId }: DiffLineTarget) => {
    diffNavigated()
    setActiveFilePath(fileId)
    setFileCollapsed(fileId, false)
    setPanelsOpen(false)
    if (pullRequest != null) switchPullRequestView('diff')
    if (renderer === 'difftastic') {
      scheduleDifftasticScroll(diffWorkspaceRef.current, fileId, {
        line,
        side: diffSide,
        annotationId,
      })
      return
    }
    const side = diffSide === 'new' ? 'additions' : 'deletions'
    if (narrativeMode) {
      window.requestAnimationFrame(() => {
        narrativeViewerRef.current?.scrollToAnnotation(fileId, line, side)
      })
      return
    }
    const file = parsedFiles.find((candidate) => candidate.name === fileId)
    if (file != null && !isLineInHunks(file, line, side)) {
      // A folded line has no position to scroll to: render its file first, then unfold it.
      viewerRef.current?.scrollTo({ type: 'item', id: fileId, align: 'start', offset: 8 })
      window.requestAnimationFrame(() => window.requestAnimationFrame(() => {
        navigateToScopeLine(fileId, diffSide, line, 2)
      }))
      return
    }
    viewerRef.current?.scrollTo({
      type: 'line',
      id: fileId,
      lineNumber: line,
      side,
      align: 'center',
      behavior: 'smooth-auto',
    })
  }, [diffNavigated, narrativeMode, navigateToScopeLine, parsedFiles, pullRequest, renderer, setFileCollapsed, switchPullRequestView])

  const annotationLine = useCallback((annotation: SessionAnnotation): DiffLineTarget => ({
    fileId: fileIdForAnnotation(annotation, parsedFiles),
    side: annotation.endSide ?? annotation.side,
    line: annotation.endLine,
    annotationId: annotation.id,
  }), [parsedFiles])
  const navigateToAnnotation = useCallback((annotation: SessionAnnotation) => {
    navigateToLine(annotationLine(annotation))
  }, [annotationLine, navigateToLine])

  // Show an annotation or lines requested by a host or a link, once this workspace can scroll to it.
  const revealTarget = useSyncExternalStore(host.reveal.subscribe, host.reveal.get)
  const [pendingReveal, setPendingReveal] = useState<RevealTarget & { reloaded?: boolean } | null>(null)
  const reloadingReveal = useRef<object | null>(null)
  useEffect(() => {
    if (revealTarget == null) return
    if (revealTarget.sessionId !== session.id) {
      if (store.get(composerSelectionAtom) == null || store.get(composerDraftAtom).comment.trim() === '') return
      // Following the request would leave the unsaved comment behind in this review.
      host.reveal.done(revealTarget)
      if ('file' in revealTarget && parsedFiles.some((file) => file.name === revealTarget.file.path)) {
        setPendingReveal({ ...revealTarget, sessionId: session.id })
        showCopiedToast('Not refreshed, to keep your unsaved comment', 6000)
      } else {
        showCopiedToast('Save or discard your comment to open the updated review', 6000)
      }
      return
    }
    // Claimed at once, so the page neither navigates for it nor offers it to another workspace.
    host.reveal.done(revealTarget)
    setPendingReveal(revealTarget)
  }, [host.reveal, parsedFiles, revealTarget, session.id, store])
  const revealLatest = useRef({ navigateToLine, diffLocator })
  revealLatest.current = { navigateToLine, diffLocator }
  const stopSettling = useRef<() => void>(() => {})
  useEffect(() => () => stopSettling.current(), [session.id])
  // A freshly opened review keeps changing height, which can clamp or displace a single scroll:
  // repeat the navigation until the line stays in view, unless the reader takes over.
  const navigateUntilSettled = useCallback((target: DiffLineTarget) => {
    stopSettling.current()
    const workspace = diffWorkspaceRef.current
    const { fileId } = target
    const line = { side: target.side, number: target.line }
    const started = performance.now()
    let navigated = started
    let visibleSince: number | null = null
    let frame = 0
    const stop = () => {
      window.cancelAnimationFrame(frame)
      for (const event of ['wheel', 'pointerdown', 'keydown']) workspace?.removeEventListener(event, stop, true)
    }
    stopSettling.current = stop
    for (const event of ['wheel', 'pointerdown', 'keydown']) workspace?.addEventListener(event, stop, true)
    revealLatest.current.navigateToLine(target)
    const check = () => {
      const now = performance.now()
      const scroller = workspace?.querySelector<HTMLElement>('.diff-view')
      let visible = false
      if (scroller != null) {
        const locator = revealLatest.current.diffLocator(scroller)
        const fileTop = locator.fileTop(fileId)
        const top = fileTop == null ? null : locator.lineTop(fileId, fileTop, line)
        visible = top != null && top >= scroller.scrollTop && top < scroller.scrollTop + scroller.clientHeight
      }
      visibleSince = visible ? visibleSince ?? now : null
      if ((visibleSince != null && now - visibleSince >= REVEAL_STABLE_MS) || now - started >= REVEAL_SETTLE_LIMIT_MS) {
        stop()
        return
      }
      if (!visible && now - navigated >= REVEAL_RETRY_MS) {
        navigated = now
        revealLatest.current.navigateToLine(target)
      }
      frame = window.requestAnimationFrame(check)
    }
    frame = window.requestAnimationFrame(check)
  }, [])
  useEffect(() => {
    if (pendingReveal == null) return
    if (pendingReveal.sessionId !== session.id) {
      setPendingReveal(null)
      return
    }
    let frame = 0
    let attempts = 0
    const whenReady = (show: () => void) => {
      const tick = () => {
        const ready = renderer === 'difftastic' || (narrativeMode ? narrativeViewerRef.current : viewerRef.current) != null
        if (!ready && ++attempts < 300) {
          frame = window.requestAnimationFrame(tick)
          return
        }
        setPendingReveal(null)
        show()
      }
      frame = window.requestAnimationFrame(tick)
      return () => window.cancelAnimationFrame(frame)
    }
    if ('file' in pendingReveal) {
      const { path: filePath, lines } = pendingReveal.file
      const file = parsedFiles.find((candidate) => candidate.name === filePath)
      if (pullRequest != null) switchPullRequestView('diff')
      if (file == null) {
        setPendingReveal(null)
        showCopiedToast(`${filePath} is not in this diff`, 6000)
        return
      }
      const target = lineTargetInFile(file, lines)
      return whenReady(() => {
        navigateUntilSettled({ fileId: file.name, side: target.side, line: target.start })
        const side = target.side === 'new' ? 'additions' : 'deletions'
        if (lines != null) setSelection({ id: file.name, range: { start: target.start, end: target.end, side, endSide: side } })
      })
    }
    const named = session.annotations.find((annotation) => annotation.shortId === pendingReveal.shortId)
    const annotation = session.annotations.find((candidate) => candidate.id === named?.replyToId) ?? named
    if (annotation == null && !pendingReveal.reloaded) {
      // The note may be newer than this copy of the session; decide after one reload settles.
      if (reloadingReveal.current === pendingReveal) return
      reloadingReveal.current = pendingReveal
      void onReloadRef.current().catch(() => undefined).then(() => {
        setPendingReveal((current) => current === pendingReveal ? { ...pendingReveal, reloaded: true } : current)
      })
      return
    }
    if (annotation == null) {
      setPendingReveal(null)
      showCopiedToast(`${pendingReveal.shortId} is no longer in this review`, 6000)
      return
    }
    if (pullRequest != null) switchPullRequestView('diff')
    if (!parsedFiles.some((file) => file.name === fileIdForAnnotation(annotation, parsedFiles))) {
      setPendingReveal(null)
      showCopiedToast(`${annotation.shortId} is outside the selected commits`, 6000)
      return
    }
    return whenReady(() => {
      navigateUntilSettled(annotationLine(annotation))
      if (annotation.archivedAt != null) showCopiedToast(`${annotation.shortId} is archived`, 4000)
      else {
        setHoveredAnnotationId(annotation.id)
        window.setTimeout(() => {
          setHoveredAnnotationId((current) => current === annotation.id ? null : current)
        }, REVEAL_HIGHLIGHT_MS)
      }
    })
  }, [annotationLine, narrativeMode, navigateUntilSettled, parsedFiles, pendingReveal, pullRequest != null, renderer, session.annotations, session.id, switchPullRequestView])

  const renderNarrativeOverview = (group: NarrativeGroup<FileDiffMetadata>) => (
    <section className="narrative-overview" data-section-prefix={group.section?.prefix ?? group.key}>
      <SectionFoldButton
        paths={group.files.map((file) => file.name)}
        collapsedFiles={collapsedFiles}
        onSetCollapsed={setFilesCollapsed}
      />
      <div className="narrative-overview-title">
        <h2>{group.label}</h2>
        <SectionStatsLabel files={group.files} />
      </div>
      {group.section != null && <MarkdownBody body={group.section.body} issueReferences={[]} />}
      {group.references.length > 0 && (
        <ul className="narrative-references">
          {group.references.map((note) => (
            <li key={note.id}>
              <button type="button" onClick={() => navigateToAnnotation(note)}>
                {note.shortId} · {fileIdForAnnotation(note, parsedFiles)}
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  )

  const scrollToSectionOverview = (group: NarrativeGroup<FileDiffMetadata>) => {
    const overview = [...diffScroller?.querySelectorAll<HTMLElement>('.narrative-overview') ?? []]
      .find((node) => node.dataset.sectionPrefix === (group.section?.prefix ?? group.key))
    if (diffScroller == null || overview == null) return
    diffNavigated()
    diffScroller.scrollTop += overview.getBoundingClientRect().top - diffScroller.getBoundingClientRect().top
  }

  const renderSectionBar = (group: NarrativeGroup<FileDiffMetadata>) => (
    <>
      <button
        type="button"
        className="section-sticky-title"
        title="Go to section overview"
        onClick={() => scrollToSectionOverview(group)}
      >
        <strong>{group.label}</strong>
        <SectionStatsLabel files={group.files} />
        {group.section != null && (
          <span className="section-sticky-lead">
            <Markdown skipHtml unwrapDisallowed allowedElements={['strong', 'em', 'code', 'del']} remarkPlugins={[remarkGfm]}>
              {sectionLead(group.section.body)}
            </Markdown>
          </span>
        )}
      </button>
      <SectionFoldButton
        paths={group.files.map((file) => file.name)}
        collapsedFiles={collapsedFiles}
        onSetCollapsed={(paths, collapsed) => {
          // Otherwise the files shrink away above the viewport and the reader lands in another section.
          if (collapsed) scrollToSectionOverview(group)
          setFilesCollapsed(paths, collapsed)
        }}
      />
    </>
  )

  const workspaceStyle = {
    '--left-panel-width': `${leftPanelWidth}px`,
    '--right-panel-width': `${rightPanelWidth}px`,
  } as CSSProperties

  const renderFileRail = () => (
    <FileRail
      files={parsedFiles}
      groups={showGroups ? narrativeGroups : null}
      viewedFiles={viewedFiles}
      resolvedTheme={resolvedTheme}
      onSelect={selectFile}
    />
  )
  const renderInspector = () => (
    <Inspector
      session={session}
      files={parsedFiles}
      orderByAnnotation={orderByAnnotation}
      fileOrderHint={orderByAnnotation ? jevFileOrderHint : null}
      commentsCopied={commentsCopied}
      hasHumanComments={hasHumanComments}
      onCopyComments={copyHumanComments}
      onSetArchived={setArchived}
      onSetViewed={setViewedAnnotation}
      onUpdateComment={editAnnotation}
      onReload={onReload}
      onAddGlobalComment={addUserGlobalComment}
      onUpdateGlobalComment={editGlobalComment}
      onSetGlobalArchived={archiveGlobalComment}
      onArchiveAll={archiveAll}
      onOpenSession={onOpenSession}
      onHoverAnnotation={setHoveredAnnotationId}
      onNavigate={navigateToAnnotation}
      onOrderByAnnotationChange={(next) => {
        setOrderByAnnotation(next)
        storeOrderByAnnotation(next)
      }}
    />
  )

  const content = (
    <>
      <header className="topbar">
        {compactLayout || (pullRequest != null && pullRequestView !== 'diff') ? null : (
          <ReviewPanelToggle
            side="left"
            visible={filePanelVisible}
            onVisibleChange={(visible) => {
              setFilePanelVisible(visible)
              storePanelVisible('left', visible)
            }}
          />
        )}
        <div className="brand">
          <span className="brand-mark">Δ</span>
          <span>Diff Review</span>
        </div>
        {compactLayout && (pullRequest == null || pullRequestView === 'diff') && (
          <ReviewPanelsDrawer
            open={panelsOpen}
            onOpenChange={setPanelsOpen}
            files={renderFileRail()}
            inspector={renderInspector()}
          />
        )}
        <RepositoryPicker
          repositoryRoot={session.repositoryRoot}
          repositoryName={session.repositoryName}
          onSelect={(repositoryPath) => void selectRepository(repositoryPath)}
        />
        <ReviewSourcePicker
          repositoryRoot={session.repositoryRoot}
          repositoryName={session.repositoryName}
          currentSession={session}
          mode={pullRequest == null ? 'local' : 'pr'}
          onOpenSession={onOpenSession}
          onOpenPullRequests={onOpenPullRequests}
        />
        {pullRequest != null && (
          <RevisionPicker
            revisions={pullRequest.revisions}
            selectedSessionId={session.id}
            currentSessionId={pullRequest.currentSessionId}
            onSelect={pullRequest.onSelectRevision}
          />
        )}
        <CommitPicker session={session} onSessionChange={onSessionChange} />
        <div className="topbar-spacer" />
        {(pullRequest == null || pullRequestView === 'diff') && (
          <>
            <FoldFilesMenu
              anyFileExpanded={anyFileExpanded}
              anyViewedExpanded={anyViewedExpanded}
              anyTestExpanded={anyTestExpanded}
              fileCount={filePaths.length}
              viewedCount={viewedFilePaths.length}
              onToggleAll={() => setFilesCollapsed(filePaths, anyFileExpanded)}
              onToggleViewed={() => setFilesCollapsed(viewedFilePaths, anyViewedExpanded)}
              onCollapseTests={() => setFilesCollapsed(testFilePaths, true)}
            />
            <ToggleGroup
              className="layout-switch"
              aria-label="Diff layout"
              value={[layout]}
              onValueChange={(value) => {
                const next = value.at(0)
                if (next === 'unified' || next === 'split') setLayout(next)
              }}
            >
              <Tooltip.Root>
                <Tooltip.Trigger
                  render={
                    <Toggle value="unified" aria-label="Stacked layout">
                      <StackIcon />
                    </Toggle>
                  }
                />
                <HostPortal portal={Tooltip.Portal}>
                  <Tooltip.Positioner className="tooltip-positioner" sideOffset={6}>
                    <Tooltip.Popup className="tooltip-popup">Stacked layout</Tooltip.Popup>
                  </Tooltip.Positioner>
                </HostPortal>
              </Tooltip.Root>
              <Tooltip.Root>
                <Tooltip.Trigger
                  render={
                    <Toggle value="split" aria-label="Split layout">
                      <SplitIcon />
                    </Toggle>
                  }
                />
                <HostPortal portal={Tooltip.Portal}>
                  <Tooltip.Positioner className="tooltip-positioner" sideOffset={6}>
                    <Tooltip.Popup className="tooltip-popup">Split layout</Tooltip.Popup>
                  </Tooltip.Positioner>
                </HostPortal>
              </Tooltip.Root>
            </ToggleGroup>
            <RendererSwitch
              value={renderer}
              onChange={(next) => {
                setRenderer(next)
                storeDiffRenderer(next)
              }}
            />
            <DiffOptionsMenu
              wrap={overflow === 'wrap'}
              ignoreWhitespace={session.ignoreWhitespace}
              editor={editor}
              theme={themePreference}
              busy={busy}
              onWrapChange={(wrap) => setOverflow(wrap ? 'wrap' : 'scroll')}
              onIgnoreWhitespaceChange={updateIgnoreWhitespace}
              onEditorChange={(next) => {
                setEditor(next)
                storeEditor(next)
              }}
              onThemeChange={onThemeChange}
            />
            {searchAvailable && (
              <ShortcutTooltip label="Search diff" shortcut="⌘F">
                <button
                  className="icon-button"
                  onClick={openSearch}
                  aria-label="Search diff"
                >
                  <SearchIcon />
                </button>
              </ShortcutTooltip>
            )}
          </>
        )}
        <button
          className="icon-button"
          onClick={() => void refresh()}
          aria-label={refreshAvailable ? 'Refresh diff, updates available' : 'Refresh diff'}
          disabled={busy}
        >
          <RefreshIcon className={busy ? 'spinning' : ''} />
          {refreshAvailable ? <span className="icon-button-badge" aria-hidden="true" /> : null}
        </button>
        <ShortcutTooltip
          label={commentsCopied ? 'Copied' : 'Copy my comments'}
          shortcut="⌘C"
        >
          <button
            className="icon-button"
            onClick={() => void copyHumanComments()}
            aria-label={commentsCopied ? 'Copied' : 'Copy my comments'}
            disabled={!hasHumanComments}
          >
            {commentsCopied ? <CheckIcon /> : <CopyIcon />}
          </button>
        </ShortcutTooltip>
        {chatSend != null && (
          <button
            className="icon-button send-to-chat"
            onClick={() => void chatSend.send(unsentAnnotations, unsentGlobalComments)}
            aria-label={sendCommentsLabel(unsentCount)}
            title={sendCommentsLabel(unsentCount)}
            disabled={chatSend.sending || unsentCount === 0}
          >
            <SendIcon />
            {unsentCount > 0 && <span className="send-to-chat-count">{unsentCount}</span>}
          </button>
        )}
        {pullRequest != null && (
          <PiChatControl
            sessionId={session.id}
            status={pullRequest.piStatus}
            onOpen={onChatOpen}
          />
        )}
        {compactLayout || (pullRequest != null && pullRequestView !== 'diff') ? null : (
          <ReviewPanelToggle
            side="right"
            visible={annotationPanelVisible}
            onVisibleChange={(visible) => {
              setAnnotationPanelVisible(visible)
              storePanelVisible('right', visible)
            }}
          />
        )}
      </header>
      {pullRequest == null && <StackLayers session={session} onOpenSession={onOpenSession} />}

      <div
        className={`workspace${pullRequest == null
          ? ''
          : ` pr-workspace pr-${pullRequestView}-mode`}`}
        style={workspaceStyle}
      >
        {pullRequest != null && (
          <>
            <PullRequestViewHeader
              key={pullRequest.details.number}
              view={pullRequestView}
              details={pullRequest.details}
              onViewChange={switchPullRequestView}
              onOpenPullRequestList={onOpenPullRequestList}
              currentRevision={session.id === pullRequest.currentSessionId}
              reviewComments={pendingReviewComments(session)}
              onSubmitReview={pullRequest.onSubmitReview}
              onSetDraft={pullRequest.onSetDraft}
              onSquashMerge={pullRequest.onSquashMerge}
            />
            <section
              ref={overviewScrollRef}
              id="pull-request-overview"
              className={`pr-overview-stage${pullRequestView === 'overview' ? '' : ' is-hidden'}`}
              role="tabpanel"
              aria-labelledby="pull-request-overview-tab"
              aria-hidden={pullRequestView !== 'overview'}
            >
              {(error ?? repositorySwitchError) != null && (
                <div className="error-banner">{error ?? repositorySwitchError}</div>
              )}
              <PullRequestConversation
                key={pullRequest.details.number}
                details={pullRequest.details}
                repositoryPath={session.repositoryRoot}
                onSetLabel={pullRequest.onSetLabel}
                onSetReviewer={pullRequest.onSetReviewer}
                onUpdateText={pullRequest.onUpdateText}
                commits={pullRequest.commits}
                oldRevision={session.id !== pullRequest.currentSessionId}
                resolvedTheme={resolvedTheme}
                onNavigate={navigateToPullRequestActivity}
                onAddComment={pullRequest.onAddComment}
              />
            </section>
          </>
        )}
        <div
          ref={diffWorkspaceRef}
          id={pullRequest == null ? undefined : 'pull-request-diff'}
          className={[
            'review-workspace-body',
            pullRequest != null && pullRequestView !== 'diff' ? 'is-hidden' : '',
            !compactLayout && !filePanelVisible ? 'file-panel-hidden' : '',
            !compactLayout && !annotationPanelVisible ? 'annotation-panel-hidden' : '',
          ].filter(Boolean).join(' ')}
          role={pullRequest == null ? undefined : 'tabpanel'}
          aria-labelledby={pullRequest == null ? undefined : 'pull-request-diff-tab'}
          aria-hidden={pullRequest == null ? undefined : pullRequestView !== 'diff'}
        >
          {compactLayout || !filePanelVisible ? null : renderFileRail()}
          {compactLayout || !filePanelVisible ? null : (
            <PanelResizeHandle
              label="Resize file panel"
              side="left"
              size={leftPanelWidth}
              min={160}
              max={440}
              onChange={(width) => {
                setLeftPanelWidth(width)
                storePanelWidth('left', width)
              }}
            />
          )}
          <section
            ref={setDiffStage}
            className="diff-stage"
            onClick={(event) => {
              const fileId = fileHeaderIdFromEvent(event.nativeEvent)
              if (fileId != null) {
                setFileCollapsed(fileId, !collapsedFiles.has(fileId))
              }
            }}
          >
            {(error ?? repositorySwitchError) != null && (
              <div className="error-banner">{error ?? repositorySwitchError}</div>
            )}
            {items.length === 0 && (session.sections?.length ?? 0) === 0 ? (
              <EmptyDiff
                session={session}
                onOpenSession={onOpenSession}
                onRefresh={() => refresh()}
              />
            ) : renderer === 'difftastic' ? (
              <DifftasticView
                session={session}
                narrativeGroups={narrativeGroups}
                renderOverview={showGroups ? renderNarrativeOverview : undefined}
                renderSectionBar={renderSectionBar}
                sticky={stickyDiff}
                layout={layout}
                resolvedTheme={resolvedTheme}
                hoveredAnnotationId={hoveredAnnotationId}
                onHoverAnnotation={setHoveredAnnotationId}
                collapsedFiles={collapsedFiles}
                viewedFiles={viewedFiles}
                onToggleCollapsed={(filePath) => {
                  setFileCollapsed(filePath, !collapsedFiles.has(filePath))
                }}
                onSetViewed={setViewed}
                onVisibleFileChange={setActiveFilePath}
                onScrollerChange={setDiffScroller}
                renderAnnotation={(annotation, replies) => renderInlineAnnotation(annotation, replies, true)}
              />
            ) : (
              <div className="diff-view-host">
                {narrativeMode ? <NarrativeDiffView
                  ref={narrativeViewerRef}
                  groups={narrativeGroups}
                  items={items}
                  options={narrativeOptions}
                  selection={selection}
                  onSelectionChange={handleSelection}
                  onSelectionEnd={openComposer}
                  onVisibleFileChange={setActiveFilePath}
                  onPostRender={handleNarrativePostRender}
                  onSearchNavigate={diffNavigated}
                  renderOverview={renderNarrativeOverview}
                  renderSectionBar={renderSectionBar}
                  renderHeaderPrefix={renderHeaderPrefix}
                  renderHeaderFilenameSuffix={renderHeaderFilenameSuffix}
                  renderHeaderMetadata={renderHeaderMetadata}
                  renderAnnotation={renderAnnotation}
                /> : <CodeView<ReviewLineAnnotation>
                  ref={viewerRef}
                  key={`${layout}:${resolvedTheme}`}
                  className={`diff-view${stickyDiff ? ' has-sticky-headers' : ''}`}
                  items={items}
                  options={diffOptions}
                  selectedLines={selection}
                  onSelectedLinesChange={handleSelection}
                  onScroll={(scrollTop, viewer) => {
                    const next = fileIdAtCodeViewScroll(viewer, items, scrollTop)
                    if (next != null) {
                      setActiveFilePath((current) => current === next ? current : next)
                    }
                  }}
                  renderHeaderPrefix={renderHeaderPrefix}
                  renderHeaderFilenameSuffix={renderHeaderFilenameSuffix}
                  renderHeaderMetadata={renderHeaderMetadata}
                  renderAnnotation={(...args) => renderAnnotation(args[0])}
                />}
                {stickyDiff && <>
                  <ScopeStickyOverlay
                    scroller={diffScroller}
                    files={parsedFiles}
                    sessionId={session.id}
                    contentKey={sessionContentKey}
                    onNavigate={navigateToScopeLine}
                  />
                  <AnnotationStickyOverlay
                    scroller={diffScroller}
                    annotations={session.annotations}
                    files={parsedFiles}
                    collapsedFiles={collapsedFiles}
                    renderCard={(annotation, replies) => renderInlineAnnotation(annotation, replies, true)}
                  />
                </>}
              </div>
            )}
            <OpenInEditorButton sessionId={session.id} editor={editor} stage={diffStage} />
          </section>
          {compactLayout || !annotationPanelVisible ? null : (
            <PanelResizeHandle
              label="Resize annotations panel"
              side="right"
              size={rightPanelWidth}
              min={240}
              max={480}
              onChange={(width) => {
                setRightPanelWidth(width)
                storePanelWidth('right', width)
              }}
            />
          )}
          {compactLayout || !annotationPanelVisible ? null : renderInspector()}
        </div>
      </div>
    </>
  )
  return (
    <ChatSendContext.Provider value={chatSend}>
      {embedded ? content : <main className="review-shell">{content}</main>}
    </ChatSendContext.Provider>
  )
}

function ReviewPanelToggle({
  side,
  visible,
  onVisibleChange,
}: {
  side: 'left' | 'right'
  visible: boolean
  onVisibleChange(visible: boolean): void
}) {
  const label = side === 'left'
    ? (visible ? 'Hide file panel' : 'Show file panel')
    : (visible ? 'Hide annotations panel' : 'Show annotations panel')
  const trigger = (
    <button
      type="button"
      className={`icon-button${visible ? ' is-active' : ''}`}
      aria-pressed={visible}
      aria-label={label}
      onClick={() => onVisibleChange(!visible)}
    >
      {side === 'left' ? <FilePanelIcon /> : <AnnotationPanelIcon />}
    </button>
  )
  return (
    <Tooltip.Root>
      <Tooltip.Trigger render={trigger} />
      <HostPortal portal={Tooltip.Portal}>
        <Tooltip.Positioner className="tooltip-positioner" sideOffset={6}>
          <Tooltip.Popup className="tooltip-popup">{label}</Tooltip.Popup>
        </Tooltip.Positioner>
      </HostPortal>
    </Tooltip.Root>
  )
}

/** Git-style `+N −N` line totals for the files in one narrative section. */
function SectionStatsLabel({
  files,
  stats,
}: {
  files: readonly FileDiffMetadata[]
  stats?: ReadonlyMap<string, FileChangeStats>
}) {
  if (files.length === 0) return null
  let additions = 0
  let deletions = 0
  for (const file of files) {
    const fileStats = stats?.get(file.name) ?? fileChangeStats(file)
    // fileChangeStats splits paired lines into `modifications`; count them on both sides like `git diff --stat`.
    additions += fileStats.additions + fileStats.modifications
    deletions += fileStats.deletions + fileStats.modifications
  }
  return (
    <span
      className="commit-stats section-stats"
      title={`${additions} ${additions === 1 ? 'line' : 'lines'} added, ${deletions} ${deletions === 1 ? 'line' : 'lines'} deleted`}
    >
      <span className="addition">+{additions}</span>{' '}
      <span className="deletion">−{deletions}</span>
    </span>
  )
}

/** Toggles every file in one narrative section: collapses if any is expanded, otherwise expands. */
function SectionFoldButton({
  paths,
  collapsedFiles,
  onSetCollapsed,
}: {
  paths: readonly string[]
  collapsedFiles: ReadonlySet<string>
  onSetCollapsed(paths: readonly string[], collapsed: boolean): void
}) {
  if (paths.length === 0) return null
  const anyExpanded = paths.some((name) => !collapsedFiles.has(name))
  const label = anyExpanded ? 'Collapse section files' : 'Expand section files'
  return (
    <Tooltip.Root>
      <Tooltip.Trigger
        render={
          <button
            type="button"
            className="icon-button"
            aria-label={label}
            onClick={() => onSetCollapsed(paths, anyExpanded)}
          >
            {anyExpanded ? <CollapseFilesIcon /> : <ExpandFilesIcon />}
          </button>
        }
      />
      <HostPortal portal={Tooltip.Portal}>
        <Tooltip.Positioner className="tooltip-positioner" sideOffset={6}>
          <Tooltip.Popup className="tooltip-popup">{label}</Tooltip.Popup>
        </Tooltip.Positioner>
      </HostPortal>
    </Tooltip.Root>
  )
}

function FoldFilesMenu({
  anyFileExpanded,
  anyViewedExpanded,
  anyTestExpanded,
  fileCount,
  viewedCount,
  onToggleAll,
  onToggleViewed,
  onCollapseTests,
}: {
  anyFileExpanded: boolean
  anyViewedExpanded: boolean
  anyTestExpanded: boolean
  fileCount: number
  viewedCount: number
  onToggleAll(): void
  onToggleViewed(): void
  onCollapseTests(): void
}) {
  const [open, setOpen] = useState(false)
  const [focusOnOpen, setFocusOnOpen] = useState(false)
  const closeTimerRef = useRef(0)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const defaultLabel = anyFileExpanded ? 'Collapse all' : 'Expand all'
  const viewedLabel = anyViewedExpanded ? 'Collapse viewed' : 'Expand viewed'

  const clearHoverTimers = useCallback(() => {
    window.clearTimeout(closeTimerRef.current)
  }, [])

  const focusMenuItem = useCallback((index: number) => {
    const items = [...(menuRef.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [])]
    if (items.length === 0) return
    items[(index + items.length) % items.length]?.focus()
  }, [])

  const openMenuFromKeyboard = useCallback(() => {
    clearHoverTimers()
    setFocusOnOpen(true)
    setOpen(true)
  }, [clearHoverTimers])

  useLayoutEffect(() => {
    if (!open || !focusOnOpen) return
    setFocusOnOpen(false)
    focusMenuItem(0)
  }, [focusMenuItem, focusOnOpen, open])

  const closeMenuToTrigger = useCallback(() => {
    clearHoverTimers()
    setOpen(false)
    triggerRef.current?.focus()
  }, [clearHoverTimers])

  useEffect(() => clearHoverTimers, [clearHoverTimers])

  return (
    <div
      className="fold-files-control"
      onMouseEnter={() => {
        clearHoverTimers()
        setOpen(true)
      }}
      onMouseLeave={() => {
        clearHoverTimers()
        closeTimerRef.current = window.setTimeout(() => setOpen(false), 160)
      }}
      onBlur={(event) => {
        if (event.currentTarget.contains(event.relatedTarget as Node | null)) return
        clearHoverTimers()
        setOpen(false)
      }}
    >
      <button
        ref={triggerRef}
        type="button"
        className="icon-button"
        aria-label={defaultLabel}
        aria-expanded={open}
        aria-haspopup="menu"
        disabled={fileCount === 0}
        onClick={onToggleAll}
        onKeyDown={(event) => {
          if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
          event.preventDefault()
          openMenuFromKeyboard()
        }}
      >
        {anyFileExpanded ? <CollapseFilesIcon /> : <ExpandFilesIcon />}
      </button>
      {open && (
        <div
          ref={menuRef}
          className="fold-files-menu"
          role="menu"
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.preventDefault()
              closeMenuToTrigger()
              return
            }
            if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
            event.preventDefault()
            const items = [...(menuRef.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [])]
            const current = items.indexOf(event.target as HTMLButtonElement)
            focusMenuItem(current + (event.key === 'ArrowDown' ? 1 : -1))
          }}
        >
          <button type="button" className="fold-files-option" role="menuitem" onClick={onToggleAll}>
            {defaultLabel}
          </button>
          <button
            type="button"
            className="fold-files-option"
            role="menuitem"
            disabled={viewedCount === 0}
            onClick={onToggleViewed}
          >
            {viewedLabel}
          </button>
          <button
            type="button"
            className="fold-files-option"
            role="menuitem"
            disabled={!anyTestExpanded}
            onClick={onCollapseTests}
          >
            Collapse test files
          </button>
        </div>
      )}
    </div>
  )
}

function EditorOptions({
  value,
  onChange,
}: {
  value: EditorId
  onChange(editor: EditorId): void
}) {
  return (
    <Menu.Group>
      <Menu.GroupLabel className="menu-kicker">Default editor</Menu.GroupLabel>
      <Menu.RadioGroup
        value={value}
        onValueChange={(next) => {
          const parsed = parseEditorId(next)
          if (parsed != null) onChange(parsed)
        }}
      >
        {EDITORS.map((item) => (
          <Menu.RadioItem
            key={item.id}
            value={item.id}
            closeOnClick
            className="theme-option"
          >
            <Menu.RadioItemIndicator keepMounted className="theme-check">
              <CheckIcon />
            </Menu.RadioItemIndicator>
            <span>{item.label}</span>
          </Menu.RadioItem>
        ))}
      </Menu.RadioGroup>
    </Menu.Group>
  )
}

function ThemeOptions({
  value,
  onChange,
}: {
  value: ThemePreference
  onChange(theme: ThemePreference): void
}) {
  return (
    <Menu.Group>
      <Menu.GroupLabel className="menu-kicker">Color theme</Menu.GroupLabel>
      <Menu.RadioGroup value={value} onValueChange={onChange}>
        {(['system', 'light', 'dark'] as const).map((theme) => (
          <Menu.RadioItem
            key={theme}
            value={theme}
            closeOnClick
            className="theme-option"
          >
            <Menu.RadioItemIndicator keepMounted className="theme-check">
              <CheckIcon />
            </Menu.RadioItemIndicator>
            <span>{theme === 'system' ? 'System' : capitalize(theme)}</span>
            <small>{theme === 'system' ? 'Follow device' : `${capitalize(theme)} colors`}</small>
          </Menu.RadioItem>
        ))}
      </Menu.RadioGroup>
    </Menu.Group>
  )
}

function RendererSwitch({
  value,
  onChange,
}: {
  value: 'pierre' | 'difftastic'
  onChange(next: 'pierre' | 'difftastic'): void
}) {
  return (
    <ToggleGroup
      className="layout-switch"
      aria-label="Diff renderer"
      value={[value]}
      onValueChange={(nextValue) => {
        const next = nextValue.at(0)
        if (next === 'pierre' || next === 'difftastic') onChange(next)
      }}
    >
      <Tooltip.Root>
        <Tooltip.Trigger
          render={
            <Toggle value="pierre" aria-label="Line diff">
              <LineDiffIcon />
            </Toggle>
          }
        />
        <HostPortal portal={Tooltip.Portal}>
          <Tooltip.Positioner className="tooltip-positioner" sideOffset={6}>
            <Tooltip.Popup className="tooltip-popup">Line diff</Tooltip.Popup>
          </Tooltip.Positioner>
        </HostPortal>
      </Tooltip.Root>
      <Tooltip.Root>
        <Tooltip.Trigger
          render={
            <Toggle value="difftastic" aria-label="Structural diff">
              <StructuralDiffIcon />
            </Toggle>
          }
        />
        <HostPortal portal={Tooltip.Portal}>
          <Tooltip.Positioner className="tooltip-positioner" sideOffset={6}>
            <Tooltip.Popup className="tooltip-popup">
              Structural diff powered by difftastic. Easier to read, but fewer features.
            </Tooltip.Popup>
          </Tooltip.Positioner>
        </HostPortal>
      </Tooltip.Root>
    </ToggleGroup>
  )
}

function DiffOptionsMenu({
  wrap,
  ignoreWhitespace,
  editor,
  theme,
  busy,
  onWrapChange,
  onIgnoreWhitespaceChange,
  onEditorChange,
  onThemeChange,
}: {
  wrap: boolean
  ignoreWhitespace: boolean
  editor: EditorId
  theme: ThemePreference
  busy: boolean
  onWrapChange(wrap: boolean): void
  onIgnoreWhitespaceChange(ignoreWhitespace: boolean): void
  onEditorChange(editor: EditorId): void
  onThemeChange(theme: ThemePreference): void
}) {
  return (
    <Menu.Root>
      <Menu.Trigger className="diff-options-trigger" aria-label="Review settings">
        <SettingsIcon />
        <span>Settings</span>
        <ChevronIcon />
      </Menu.Trigger>
      <HostPortal portal={Menu.Portal}>
        <Menu.Positioner className="popup-positioner" sideOffset={8} align="end">
          <Menu.Popup className="diff-options-menu">
            <Menu.Group>
              <Menu.GroupLabel className="menu-kicker">Diff options</Menu.GroupLabel>
              <Menu.CheckboxItem
                checked={wrap}
                onCheckedChange={onWrapChange}
                className="diff-option"
              >
                <Menu.CheckboxItemIndicator keepMounted className="diff-option-check">
                  <CheckIcon />
                </Menu.CheckboxItemIndicator>
                <span>Wrap lines</span>
              </Menu.CheckboxItem>
              <Menu.CheckboxItem
                checked={ignoreWhitespace}
                disabled={busy}
                onCheckedChange={onIgnoreWhitespaceChange}
                className="diff-option"
              >
                <Menu.CheckboxItemIndicator keepMounted className="diff-option-check">
                  <CheckIcon />
                </Menu.CheckboxItemIndicator>
                <span>Ignore whitespace</span>
              </Menu.CheckboxItem>
            </Menu.Group>
            <EditorOptions value={editor} onChange={onEditorChange} />
            <ThemeOptions value={theme} onChange={onThemeChange} />
          </Menu.Popup>
        </Menu.Positioner>
      </HostPortal>
    </Menu.Root>
  )
}

function PullRequestStateIcon({ pullRequest }: { pullRequest: PullRequestSummary }) {
  const props = { size: 12, strokeWidth: 2.2, 'aria-hidden': true as const }
  if (pullRequest.isDraft) return <PullRequestDraftIcon {...props} />
  if (pullRequest.state === 'MERGED') return <MergeIcon {...props} />
  if (pullRequest.state === 'CLOSED') return <PullRequestClosedIcon {...props} />
  return <PullRequestIcon {...props} />
}

function CheckStatusIcon({ status }: { status: PullRequestSummary['checkStatus'] }) {
  const props = { size: 12, strokeWidth: 2.8, 'aria-hidden': true as const }
  if (status === 'pass') return <CheckIcon {...props} />
  if (status === 'fail') return <CloseIcon {...props} />
  if (status === 'pending') return <CheckRunningIcon {...props} />
  return null
}

function PullRequestRail({
  view,
  items,
  selectedNumber,
  loading,
  loadingMore,
  hasNextPage,
  error,
  fill = false,
  onViewChange,
  onSelect,
  onRefresh,
  onLoadMore,
}: {
  view: PullRequestListView
  items: PullRequestSummary[]
  selectedNumber: number | null
  loading: boolean
  loadingMore: boolean
  hasNextPage: boolean
  error: string | null
  fill?: boolean
  onViewChange(view: PullRequestListView): void
  onSelect(number: number): void
  onRefresh(): void
  onLoadMore(): void
}) {
  const views: { id: PullRequestListView; label: string }[] = [
    { id: 'open', label: 'Open' },
    { id: 'additional-review', label: 'Additional' },
    { id: 'merged', label: 'Merged' },
  ]
  const [width, setWidth] = useState(() => storedPanelWidth('pr', 292, 220, 520))
  const [authorLogin, setAuthorLogin] = useState('')
  const [filters, setFilters] = useState(readPullRequestFilters)
  const authors = useMemo(() => {
    const logins = new Set<string>()
    const next: string[] = []
    for (const item of items) {
      if (logins.has(item.author.login)) continue
      logins.add(item.author.login)
      next.push(item.author.login)
    }
    next.sort((left, right) => left.localeCompare(right))
    if (authorLogin !== '' && !logins.has(authorLogin)) next.unshift(authorLogin)
    return next
  }, [authorLogin, items])
  const visibleItems = items.filter((item) => matchesPullRequestFilters(item, filters, authorLogin))
  return (
    <>
    <aside className="pr-rail" style={fill ? undefined : { width }}>
      <div className="pr-rail-heading">
        <div>
          <div className="pr-rail-title">
            <span>Pull requests</span>
            <button
              className="pr-refresh"
              type="button"
              aria-label="Refresh pull requests"
              disabled={loading || loadingMore}
              onClick={onRefresh}
            >
              <RefreshIcon className={loading ? 'spinning' : ''} size={10} strokeWidth={2.5} />
            </button>
          </div>
          <select
            className="pr-author-filter"
            aria-label="Filter by author"
            value={authorLogin}
            onChange={(event) => setAuthorLogin(event.target.value)}
          >
            <option value="">Filter by author</option>
            {authors.map((login) => (
              <option key={login} value={login}>{login}</option>
            ))}
          </select>
        </div>
        <div className="pr-view-tabs" role="tablist" aria-label="Pull request view">
          {views.map((item) => {
            const selected = view === item.id
            return (
              <button
                key={item.id}
                role="tab"
                aria-selected={selected}
                aria-busy={selected && loading}
                className={selected ? 'active' : ''}
                title={selected && error != null ? error : undefined}
                onClick={() => onViewChange(item.id)}
              >
                <span>{item.label}</span>
                {selected && loading ? <span className="loading-ring" /> : null}
                {selected && !loading && error != null ? <span className="pr-tab-error">Error</span> : null}
              </button>
            )
          })}
        </div>
        <div className="pr-exclusion-filters" aria-label="Pull request exclusions">
          <label>
            <input
              type="checkbox"
              checked={filters.excludeUserGuides}
              onChange={(event) => {
                const checked = event.target.checked
                setFilters((current) => ({ ...current, excludeUserGuides: checked }))
                writeStoredValue('diff-review-exclude-user-guides', String(checked))
              }}
            />
            Exclude user guides
          </label>
          <label>
            <input
              type="checkbox"
              checked={filters.excludeE2e}
              onChange={(event) => {
                const checked = event.target.checked
                setFilters((current) => ({ ...current, excludeE2e: checked }))
                writeStoredValue('diff-review-exclude-e2e', String(checked))
              }}
            />
            Exclude E2E
          </label>
          <span>Your pull requests stay visible.</span>
        </div>
      </div>
      <div className="pr-list">
        {items.length === 0 && error != null ? (
          <div className="pr-list-message error">{error}</div>
        ) : items.length === 0 && loading ? (
          <div className="pr-list-message"><span className="loading-ring" /> Loading pull requests…</div>
        ) : items.length === 0 ? (
          <div className="pr-list-message">No pull requests in this view.</div>
        ) : visibleItems.length === 0 ? (
          <div className="pr-list-message">No pull requests match these filters.</div>
        ) : visibleItems.map((pullRequest) => (
          <button
            key={pullRequest.number}
            className={`pr-list-item${selectedNumber === pullRequest.number ? ' selected' : ''}`}
            onClick={() => onSelect(pullRequest.number)}
          >
            <span
              className={`pr-state-icon ${pullRequest.isDraft ? 'draft' : pullRequest.state.toLowerCase()}`}
              title={pullRequest.isDraft ? 'Draft' : titleCase(pullRequest.state)}
              aria-label={pullRequest.isDraft ? 'Draft' : titleCase(pullRequest.state)}
            >
              <PullRequestStateIcon pullRequest={pullRequest} />
            </span>
            <span
              className={`check-state-icon ${pullRequest.checkStatus}`}
              title={checkStatusLabel(pullRequest.checkStatus)}
              aria-label={checkStatusLabel(pullRequest.checkStatus)}
            >
              <CheckStatusIcon status={pullRequest.checkStatus} />
            </span>
            <span className="pr-item-title">
              <code>#{pullRequest.number}</code>
              {pullRequest.title}
            </span>
            <div className="pr-item-meta">
              <span className="pr-item-people" title={pullRequest.author.login} aria-label={pullRequest.author.login}>
                <UserAvatar user={pullRequest.author} />
              </span>
              {pullRequest.reviewers.length > 0 && (
                <span
                  className="pr-item-reviewers"
                  title={pullRequest.reviewers.map((reviewer) => reviewer.login).join(', ')}
                  aria-label={pullRequest.reviewers.map((reviewer) => reviewer.login).join(', ')}
                >
                  {pullRequest.reviewers.map((reviewer) => (
                    <span className="pr-item-reviewer" key={reviewer.login}>
                      <UserAvatar user={reviewer} />
                    </span>
                  ))}
                </span>
              )}
              {pullRequest.commentCount > 0 && (
                <span className="pr-item-comments" title={`${pullRequest.commentCount} comments and reviews`} aria-label={`${pullRequest.commentCount} comments and reviews`}>
                  <CommentIcon size={12} strokeWidth={2} />
                  {pullRequest.commentCount}
                </span>
              )}
              <ReviewStatus status={aggregateReviewStatus(pullRequest.reviewers)} showLabel />
              <span className="pr-item-stats">
                <span className="addition">+{pullRequest.additions}</span>
                <span className="deletion">−{pullRequest.deletions}</span>
                <time
                  title={pullRequest.updatedAt === pullRequest.createdAt
                    ? `Created ${formatTimestamp(pullRequest.createdAt)}`
                    : `Updated ${formatTimestamp(pullRequest.updatedAt)}`}
                >
                  {relativeTime(
                    pullRequest.updatedAt === pullRequest.createdAt
                      ? pullRequest.createdAt
                      : pullRequest.updatedAt,
                  )}
                </time>
              </span>
            </div>
          </button>
        ))}
        {items.length > 0 && hasNextPage ? (
          <button
            className="pr-load-more"
            disabled={loadingMore}
            onClick={onLoadMore}
          >
            {loadingMore ? <span className="loading-ring" /> : null}
            {loadingMore ? 'Loading more…' : 'Load more'}
          </button>
        ) : null}
        {items.length > 0 && error != null ? (
          <div className="pr-list-message error">{error}</div>
        ) : null}
      </div>
    </aside>
    {fill ? null : (
    <PanelResizeHandle
      label="Resize pull request list"
      side="left"
      size={width}
      min={220}
      max={520}
      onChange={(next) => {
        setWidth(next)
        storePanelWidth('pr', next)
      }}
    />
    )}
    </>
  )
}

function RevisionPicker({
  revisions,
  selectedSessionId,
  currentSessionId,
  onSelect,
}: {
  revisions: PullRequestRevision[]
  selectedSessionId: string
  currentSessionId: string
  onSelect(sessionId: string): void
}) {
  const selected = revisions.find((revision) => revision.sessionId === selectedSessionId)
  const isCurrent = selectedSessionId === currentSessionId
  return (
    <Popover.Root>
      <Popover.Trigger className={`revision-trigger${isCurrent ? '' : ' old'}`}>
        <CommitIcon />
        <span>{isCurrent ? 'Current' : 'Older revision'}</span>
        <code>{selected?.headOid.slice(0, 8) ?? 'revision'}</code>
        <ChevronIcon />
      </Popover.Trigger>
      <HostPortal portal={Popover.Portal}>
        <Popover.Positioner className="popup-positioner" sideOffset={8} align="start">
          <Popover.Popup className="revision-menu">
            <Popover.Title className="menu-kicker">Pull request revisions</Popover.Title>
            {revisions.map((revision) => {
              const current = revision.sessionId === currentSessionId
              const selectedRevision = revision.sessionId === selectedSessionId
              return (
                <button
                  key={revision.sessionId}
                  className={selectedRevision ? 'selected' : ''}
                  onClick={() => onSelect(revision.sessionId)}
                >
                  <span className="revision-status">{current ? 'Current' : 'Previous'}</span>
                  <code>{revision.headOid.slice(0, 8)}</code>
                  <time>{relativeTime(revision.createdAt)}</time>
                  <small>{revision.annotationCount} annotations</small>
                </button>
              )
            })}
          </Popover.Popup>
        </Popover.Positioner>
      </HostPortal>
    </Popover.Root>
  )
}

function squashMergeBlockedReason(
  details: PullRequestDetails,
  currentRevision: boolean,
): string | null {
  if (!currentRevision) return 'Switch to the current revision before merging'
  if (details.mergeable === 'CONFLICTING') return 'Resolve merge conflicts before merging'
  return null
}

function PullRequestViewHeader({
  view,
  details,
  currentRevision,
  reviewComments,
  reviewReady = true,
  onViewChange,
  onOpenPullRequestList,
  onSubmitReview,
  onSetDraft,
  onSquashMerge,
}: {
  view: PullRequestViewMode
  details: PullRequestDetails
  currentRevision: boolean
  reviewComments: SessionAnnotation[]
  reviewReady?: boolean
  onViewChange(view: PullRequestViewMode): void
  onOpenPullRequestList?(): void
  onSubmitReview(event: PullRequestReviewEvent, body: string): Promise<void>
  onSetDraft(isDraft: boolean): Promise<void>
  onSquashMerge(): Promise<void>
}) {
  const [draftBusy, setDraftBusy] = useState(false)
  const [draftError, setDraftError] = useState<string | null>(null)
  const [mergeBusy, setMergeBusy] = useState(false)
  const [mergeError, setMergeError] = useState<string | null>(null)
  const [mergeOpen, setMergeOpen] = useState(false)
  const { onUnseenError } = useHostEnvironment()
  const headerRef = useRef<HTMLElement>(null)
  const mergeBlockedReason = squashMergeBlockedReason(details, currentRevision)
  const setDraft = async (isDraft: boolean) => {
    setDraftBusy(true)
    setDraftError(null)
    try {
      await onSetDraft(isDraft)
    } catch (caught) {
      setDraftError(caught instanceof Error ? caught.message : String(caught))
    } finally {
      setDraftBusy(false)
    }
  }
  const squashMerge = async () => {
    if (mergeBlockedReason != null) {
      setMergeError(mergeBlockedReason)
      return
    }
    setMergeBusy(true)
    setMergeError(null)
    try {
      await onSquashMerge()
      setMergeOpen(false)
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : String(caught)
      setMergeError(message)
      // The reader left this pull request: the header is unmounted, or a host hid it in an inactive tab.
      if (!headerRef.current?.getClientRects().length) onUnseenError(`Could not merge #${details.number}`, message)
    } finally {
      setMergeBusy(false)
    }
  }
  return (
    <header ref={headerRef} className="pr-workspace-header">
      <div className="pr-header-leading">
        {onOpenPullRequestList != null && (
          <button
            type="button"
            className="icon-button pr-list-trigger"
            aria-label="Open pull requests"
            onClick={onOpenPullRequestList}
          >
            <PullRequestIcon size={16} strokeWidth={2} />
          </button>
        )}
        <div className="pr-workspace-tabs" role="tablist" aria-label="Pull request content">
        <button
          id="pull-request-overview-tab"
          role="tab"
          aria-controls="pull-request-overview"
          aria-selected={view === 'overview'}
          className={view === 'overview' ? 'active' : ''}
          onClick={() => onViewChange('overview')}
        >
          Overview
        </button>
        <button
          id="pull-request-diff-tab"
          role="tab"
          aria-controls="pull-request-diff"
          aria-selected={view === 'diff'}
          className={view === 'diff' ? 'active' : ''}
          onClick={() => onViewChange('diff')}
        >
          Diff
        </button>
      </div>
      </div>
      <div className="pr-header-actions">
        {details.state === 'OPEN' && details.mergeable === 'CONFLICTING' && (
          <span className="merge-conflict-badge" role="status">Merge conflicts</span>
        )}
        {draftError != null && <span role="alert">{draftError}</span>}
        {mergeError != null && <span role="alert">{mergeError}</span>}
        {reviewReady && (
          <SubmitReviewPopover
            key={`${details.number}:${details.state}`}
            comments={reviewComments}
            allowedEvents={reviewEventsForPullRequest(details.state)}
            onSubmit={onSubmitReview}
          />
        )}
        {details.state === 'OPEN' && (
          <button
            type="button"
            className="pr-draft-button"
            disabled={draftBusy || mergeBusy}
            aria-pressed={details.isDraft}
            onClick={() => void setDraft(!details.isDraft)}
          >
            {draftBusy
              ? details.isDraft ? 'Marking as ready…' : 'Converting to draft…'
              : details.isDraft ? 'Mark as ready' : 'Convert to draft'}
          </button>
        )}
        {details.state === 'OPEN' && (
          <Popover.Root
            open={mergeOpen}
            onOpenChange={(open) => {
              if (mergeBusy) return
              setMergeOpen(open)
            }}
          >
            <Popover.Trigger
              type="button"
              className={`squash-merge-button${mergeBlockedReason != null ? ' is-blocked' : ''}`}
              disabled={mergeBusy || draftBusy}
              title={mergeBlockedReason ?? undefined}
            >
              <MergeIcon />
              {mergeBusy ? 'Merging…' : details.isDraft ? 'Ready & merge' : 'Squash & merge'}
            </Popover.Trigger>
            <HostPortal portal={Popover.Portal}>
              <Popover.Positioner className="popup-positioner" sideOffset={8} align="end">
                <Popover.Popup className="submit-review-popover squash-merge-popover">
                  <Popover.Title>
                    {details.isDraft ? 'Mark as ready and squash merge' : 'Squash and merge'} #{details.number}?
                  </Popover.Title>
                  <p>This cannot be undone.</p>
                  {(mergeBlockedReason ?? mergeError) != null && (
                    <p className="submit-review-error" role="alert">
                      {mergeBlockedReason ?? mergeError}
                    </p>
                  )}
                  <footer>
                    <button
                      type="button"
                      disabled={mergeBusy}
                      onClick={() => setMergeOpen(false)}
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      disabled={mergeBusy || mergeBlockedReason != null}
                      onClick={() => void squashMerge()}
                    >
                      {mergeBusy ? 'Merging…' : details.isDraft ? 'Confirm ready & merge' : 'Confirm squash & merge'}
                    </button>
                  </footer>
                </Popover.Popup>
              </Popover.Positioner>
            </HostPortal>
          </Popover.Root>
        )}
        {details.state === 'MERGED' && (
          <span className="pr-header-merged" role="status">
            <MergeIcon />
            Merged
          </span>
        )}
      </div>
    </header>
  )
}

function reviewEventsForPullRequest(state: PullRequestDetails['state']): PullRequestReviewEvent[] {
  return (['COMMENT', 'APPROVE', 'REQUEST_CHANGES'] as const).filter((event) =>
    pullRequestAllowsReviewEvent(state, event),
  )
}

function SubmitReviewPopover({
  comments,
  allowedEvents,
  onSubmit,
}: {
  comments: SessionAnnotation[]
  allowedEvents: PullRequestReviewEvent[]
  onSubmit(event: PullRequestReviewEvent, body: string): Promise<void>
}) {
  const [open, setOpen] = useState(false)
  const summaryInput = useRef<HTMLTextAreaElement>(null)
  const [event, setEvent] = useState<PullRequestReviewEvent>('COMMENT')
  const [body, setBody] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const canSubmit = event !== 'COMMENT' || Boolean(body.trim()) || comments.length > 0
  const submit = async () => {
    if (busy || !canSubmit) return
    setBusy(true)
    setError(null)
    try {
      await onSubmit(event, body.trim())
      setBody('')
      setOpen(false)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger className="submit-review-button">
        Submit review
        <span className="review-comment-count" aria-label={`${comments.length} review comments`}>
          {comments.length}
        </span>
      </Popover.Trigger>
      <HostPortal portal={Popover.Portal}>
        <Popover.Positioner className="popup-positioner" sideOffset={8} align="end">
          <Popover.Popup className="submit-review-popover">
            <Popover.Title>Submit review</Popover.Title>
            {allowedEvents.length > 1 && (
              <div className="review-type-field">
                <span>Review type</span>
                <ToggleGroup
                  className="layout-switch review-type-switch"
                  aria-label="Review type"
                  disabled={busy}
                  value={[event]}
                  onValueChange={(value) => {
                    const next = value.at(0)
                    if (next === 'APPROVE' || next === 'COMMENT' || next === 'REQUEST_CHANGES') {
                      if (allowedEvents.includes(next)) setEvent(next)
                    }
                  }}
                >
                  {allowedEvents.includes('COMMENT') && (
                    <Toggle value="COMMENT"><CommentIcon />Comment</Toggle>
                  )}
                  {allowedEvents.includes('APPROVE') && (
                    <Toggle value="APPROVE"><CheckIcon />Approve</Toggle>
                  )}
                  {allowedEvents.includes('REQUEST_CHANGES') && (
                    <Toggle value="REQUEST_CHANGES"><RequestChangesIcon />Request changes</Toggle>
                  )}
                </ToggleGroup>
              </div>
            )}
            <label className="review-summary-field">
              Review summary
              <textarea
                ref={summaryInput}
                rows={4}
                value={body}
                disabled={busy}
                placeholder="Add a review summary…"
                aria-label="Review summary"
                onChange={(input) => setBody(input.target.value)}
                onKeyDown={(event) => {
                  if (!isModifiedSubmitEnter(event.nativeEvent)) return
                  event.preventDefault()
                  void submit()
                }}
              />
            </label>
            <section className="review-comments-preview" aria-label="Review comments to submit">
              <header>
                <strong>Review comments</strong>
                <span>{comments.length}</span>
              </header>
              {comments.length === 0 ? (
                <p>No pending review comments.</p>
              ) : (
                <ul>
                  {comments.map((comment) => (
                    <li key={comment.id}>
                      <code>{comment.filePath}:{lineLabel(comment)}</code>
                      <p>{comment.comment}</p>
                    </li>
                  ))}
                </ul>
              )}
            </section>
            {error != null && <p className="submit-review-error" role="alert">{error}</p>}
            <footer>
              <button type="button" disabled={busy} onClick={() => setOpen(false)}>Cancel</button>
              <DictationButton input={summaryInput} onChange={setBody} disabled={busy} />
              <button
                type="button"
                disabled={busy || !canSubmit}
                onClick={() => void submit()}
              >
                {busy ? 'Submitting…' : 'Submit review'}
              </button>
            </footer>
          </Popover.Popup>
        </Popover.Positioner>
      </HostPortal>
    </Popover.Root>
  )
}

function PullRequestConversation({
  details,
  repositoryPath,
  onSetLabel,
  onSetReviewer,
  commits = [],
  oldRevision,
  resolvedTheme,
  onNavigate,
  onAddComment,
  onUpdateText,
}: {
  details: PullRequestDetails
  repositoryPath: string
  onSetLabel(label: GitHubLabel, selected: boolean): Promise<void>
  onSetReviewer(reviewer: GitHubReviewer, requested: boolean): Promise<void>
  commits?: CommitSummary[]
  oldRevision: boolean
  resolvedTheme: ResolvedTheme
  onNavigate(activity: PullRequestActivity): void
  onAddComment(body: string, replyToId?: string | null): Promise<void>
  onUpdateText(changes: Pick<UpdatePullRequestInput, 'title' | 'body'>): Promise<void>
} ) {
  return (
    <section className="pr-conversation">
      {oldRevision && (
        <div className="old-revision-banner">
          You are viewing an older code revision. The GitHub conversation below is current.
        </div>
      )}
      <div className="pr-overview-grid">
        <header className="pr-conversation-header">
          <PullRequestTextEditor
            field="title"
            value={details.title}
            onSave={(title) => onUpdateText({ title })}
          >
            <h1>{details.title}</h1>
          </PullRequestTextEditor>
          <div className="pr-conversation-meta">
            <span className="pr-author">
              <UserAvatar user={details.author} />
              <strong>{details.author.name ?? details.author.login}</strong>
            </span>
            <CopyableMetaText value={`#${details.number}`}>#{details.number}</CopyableMetaText>
            <code className="pr-branch-range">
              <CopyableMetaText value={details.baseRefName}>{details.baseRefName}</CopyableMetaText>
              {' ← '}
              <CopyableMetaText value={details.headRefName}>{details.headRefName}</CopyableMetaText>
            </code>
            <a href={details.url} target="_blank" rel="noreferrer">Open on GitHub ↗</a>
          </div>
        </header>
        <PullRequestSidebar
          key={`${details.number}:${details.checkStatus}`}
          details={details}
          repositoryPath={repositoryPath}
          onSetLabel={onSetLabel}
          onSetReviewer={onSetReviewer}
          commits={commits}
        />
        <div className="pr-overview-main">
          <section className="pr-description" aria-label="Pull request description">
            <PullRequestTextEditor
              field="body"
              value={details.body}
              onSave={(body) => onUpdateText({ body })}
            >
              <MarkdownBody
                body={details.body || 'No description provided.'}
                issueReferences={details.issueReferences}
              />
            </PullRequestTextEditor>
          </section>
          <section className="pr-activity-section" aria-labelledby="pr-activity-heading">
            <h2 id="pr-activity-heading">Activity</h2>
            <div className="pr-activity" aria-label="Pull request timeline">
              <TimelineItem
                text={<>Opened by <strong>{details.author.login}</strong></>}
                timestamp={details.createdAt}
              />
              {groupConversationActivities(details.activity).map((group) => {
                if (group.kind === 'item') {
                  return (
                    <ActivityItem
                      key={`${group.activity.kind}:${group.activity.id}`}
                      activity={group.activity}
                      count={group.count}
                      issueReferences={details.issueReferences}
                      resolvedTheme={resolvedTheme}
                      onNavigate={onNavigate}
                    />
                  )
                }
                if (group.kind === 'review-group') {
                  return (
                    <ReviewActivityGroup
                      key={`review:${group.review.id}`}
                      review={group.review}
                      comments={group.comments}
                      issueReferences={details.issueReferences}
                      resolvedTheme={resolvedTheme}
                      onNavigate={onNavigate}
                      onReply={oldRevision ? undefined : onAddComment}
                    />
                  )
                }
                return (
                  <ReviewCommentThreadList
                    key={`orphan-comments:${group.comments[0]?.comment.id ?? 'empty'}`}
                    comments={group.comments}
                    issueReferences={details.issueReferences}
                    resolvedTheme={resolvedTheme}
                    onNavigate={onNavigate}
                    onReply={oldRevision ? undefined : onAddComment}
                  />
                )
              })}
            </div>
          </section>
          {!oldRevision && (
            <PullRequestCommentComposer
              key={details.number}
              onAddComment={onAddComment}
            />
          )}
        </div>
      </div>
    </section>
  )
}

/** Read-only overview from the PR list while the full details request is pending. */
function PullRequestSummaryPreview({ summary, body }: {
  summary: PullRequestSummary
  body: string
}) {
  return (
    <div className="pr-conversation pr-summary-preview" aria-busy="true">
      <div className="pr-overview-grid">
        <header className="pr-conversation-header">
          <h1>{summary.title}</h1>
          <div className="pr-conversation-meta">
            <span className="pr-author">
              <UserAvatar user={summary.author} />
              <strong>{summary.author.name ?? summary.author.login}</strong>
            </span>
            <span>#{summary.number}</span>
            <code className="pr-branch-range">{summary.baseRefName} ← {summary.headRefName}</code>
            <a href={summary.url} target="_blank" rel="noreferrer">Open on GitHub ↗</a>
          </div>
        </header>
        <aside className="pr-overview-sidebar" aria-hidden="true" />
        <div className="pr-overview-main">
          <section className="pr-description" aria-label="Pull request description">
            <MarkdownBody body={body || 'No description provided.'} issueReferences={[]} />
          </section>
          <p className="pr-summary-preview-loading">
            <span className="loading-ring" />Loading activity…
          </p>
        </div>
      </div>
    </div>
  )
}

function PullRequestCommentComposer({
  onAddComment,
  compact = false,
  heading = 'Add comment',
  placeholder = 'Add to the conversation…',
  submitLabel = 'Add comment',
  ariaLabel = 'Add comment',
  quote,
}: {
  onAddComment(body: string, replyToId?: string | null): Promise<void>
  compact?: boolean
  heading?: string
  placeholder?: string
  submitLabel?: string
  ariaLabel?: string
  /** What the comment answers, for dictation. */
  quote?(): string
} ) {
  const [body, setBody] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const commentInput = useRef<HTMLTextAreaElement>(null)
  const submit = async () => {
    const comment = body.trim()
    if (busy || !comment) return
    setBusy(true)
    setError(null)
    try {
      await onAddComment(comment)
      setBody('')
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught))
    } finally {
      setBusy(false)
    }
  }
  return (
    <section
      className={`pr-action-composer${compact ? ' is-compact' : ''}`}
      aria-label={ariaLabel}
    >
      <header className="pr-comment-heading">{heading}</header>
      <textarea
        ref={commentInput}
        value={body}
        onChange={(input) => setBody(input.target.value)}
        placeholder={placeholder}
        rows={compact ? 3 : 5}
        aria-label={ariaLabel}
        disabled={busy}
        onKeyDown={(event) => {
          if (!isModifiedSubmitEnter(event.nativeEvent)) return
          event.preventDefault()
          void submit()
        }}
      />
      {error != null && <p className="pr-action-error" role="alert">{error}</p>}
      <footer>
        <small>⌘/Ctrl+Enter to submit</small>
        <DictationButton input={commentInput} onChange={setBody} disabled={busy} standing={!compact} quote={quote} />
        <button
          type="button"
          disabled={busy || !body.trim()}
          onClick={() => void submit()}
        >
          {busy ? 'Submitting…' : submitLabel}
        </button>
      </footer>
    </section>
  )
}

function PullRequestSidebar({ details, commits, repositoryPath, onSetLabel, onSetReviewer }: {
  details: PullRequestDetails
  commits: CommitSummary[]
  repositoryPath: string
  onSetLabel(label: GitHubLabel, selected: boolean): Promise<void>
  onSetReviewer(reviewer: GitHubReviewer, requested: boolean): Promise<void>
}) {
  const checksShouldOpen = details.checkStatus === 'fail' || details.checkStatus === 'pending'
  const [checksOpen, setChecksOpen] = useState(checksShouldOpen)
  return (
    <aside className="pr-overview-sidebar" aria-label="Pull request details">
      <section className="pr-sidebar-section pr-sidebar-status-section">
        <h2>Status</h2>
        <div className={`pr-sidebar-status state-${details.state.toLowerCase()}`}>
          <BranchIcon />
          <strong>{details.isDraft ? 'Draft' : titleCase(details.state)}</strong>
        </div>
        {details.mergeCommitOid != null && (
          <div className="pr-sidebar-merge-commit">
            <CopyableMetaText value={details.mergeCommitOid}>
              <code>{details.mergeCommitOid.slice(0, 7)}</code>
            </CopyableMetaText>
            {' on '}{details.baseRefName}
          </div>
        )}
        {details.state === 'OPEN' && details.mergeable === 'CONFLICTING' && (
          <div className="pr-sidebar-conflict">
            <strong>Has conflicts</strong>
            {details.conflictFiles.length === 0
              ? <p>Conflicts must be resolved before merging.</p>
              : (
                  <>
                    <p>
                      {details.conflictFiles.length === 1
                        ? '1 file must be resolved before merging.'
                        : `${details.conflictFiles.length} files must be resolved before merging.`}
                    </p>
                    <ul className="pr-sidebar-conflict-files">
                      {details.conflictFiles.map((filePath) => (
                        <li key={filePath} title={filePath}>{filePath}</li>
                      ))}
                    </ul>
                  </>
                )}
          </div>
        )}
        <div className="pr-sidebar-changes" aria-label="Pull request changes">
          <span className="addition">+{details.additions}</span>
          <span className="deletion">−{details.deletions}</span>
        </div>
      </section>
      {details.mergedBy != null && (
        <section className="pr-sidebar-section pr-sidebar-merger-section">
          <h2>Merged by</h2>
          <div className="pr-sidebar-person pr-sidebar-status-person">
            <UserAvatar user={details.mergedBy} />
            <span><strong>{details.mergedBy.name ?? details.mergedBy.login}</strong> merged</span>
          </div>
        </section>
      )}

      <details
        className={`pr-sidebar-section pr-sidebar-checks checks-${details.checkStatus}`}
        open={checksOpen}
        onToggle={(event) => setChecksOpen(event.currentTarget.open)}
      >
        <summary>
          <span>Checks</span>
          <strong>
            {details.checkStatus === 'pass' && <ChecksPassedIcon aria-hidden="true" />}
            {checkStatusSummary(details)}
          </strong>
          <ChevronIcon />
        </summary>
        {details.checks.length === 0
          ? <p className="pr-sidebar-empty">No checks reported.</p>
          : (
              <div className="pr-check-list">
                {groupChecks(details.checks).map((group) => (
                  <PullRequestCheckGroup
                    key={`${group.name}:${group.status}`}
                    name={group.name}
                    status={group.status}
                    checks={group.checks}
                  />
                ))}
              </div>
            )}
      </details>

      <PullRequestReviewers
        repositoryPath={repositoryPath}
        reviewers={details.reviewers}
        onSetReviewer={onSetReviewer}
        renderReviewer={(reviewer) => (
          <>
            <UserAvatar user={reviewer} />
            <span>
              <strong>{reviewer.name ?? reviewer.login}</strong>
              {reviewer.name != null && <small>{reviewer.login}</small>}
            </span>
            <ReviewStatus status={reviewer.reviewStatus} />
          </>
        )}
      />
      <SidebarPeople
        className="pr-sidebar-assignees-section"
        title="Assignees"
        people={details.assignees}
        emptyLabel="No assignees"
      />

      <PullRequestLabels
        repositoryPath={repositoryPath}
        labels={details.labels}
        onSetLabel={onSetLabel}
      />
      <PullRequestCommits commits={commits} pullRequestUrl={details.url} />
    </aside>
  )
}

function PullRequestCheckGroup({
  name,
  status,
  checks,
}: {
  name: string
  status: PullRequestCheckRunStatus
  checks: PullRequestCheckRun[]
}) {
  const [open, setOpen] = useState(status === 'fail' || status === 'pending')
  return (
    <details
      className={`pr-check-group checks-${status}`}
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>
        <span className={`pr-check-dot ${status}`} aria-hidden="true" />
        <strong>{name}</strong>
        <span>{checkRunStatusSummary(checks)}</span>
        <ChevronIcon />
      </summary>
      <div className="pr-check-group-items">
        {checks.map((check, index) => {
          const content = (
            <>
              <span className={`pr-check-dot ${check.status}`} aria-hidden="true" />
              <strong>{check.name}</strong>
            </>
          )
          return check.url == null
            ? <div className="pr-check-item" key={`${check.name}:${index}`}>{content}</div>
            : (
                <a
                  className="pr-check-item"
                  href={check.url}
                  target="_blank"
                  rel="noreferrer"
                  key={`${check.name}:${index}`}
                >
                  {content}
                </a>
              )
        })}
      </div>
    </details>
  )
}

function groupChecks(checks: PullRequestCheckRun[]): Array<{
  name: string
  status: PullRequestCheckRunStatus
  checks: PullRequestCheckRun[]
}> {
  const groups = new Map<string, PullRequestCheckRun[]>()
  for (const check of checks) {
    const name = check.workflowName ?? 'Other checks'
    const group = groups.get(name) ?? []
    group.push(check)
    groups.set(name, group)
  }
  // Failing and running groups come first and start expanded; passed groups stay collapsed below.
  return Array.from(groups, ([name, groupedChecks]) => ({
    name,
    status: aggregateCheckRunStatus(groupedChecks),
    checks: groupedChecks.sort((left, right) => checkRunStatusRank(left.status) - checkRunStatusRank(right.status)),
  })).sort((left, right) => checkRunStatusRank(left.status) - checkRunStatusRank(right.status))
}

function checkRunStatusRank(status: PullRequestCheckRunStatus): number {
  return status === 'fail' ? 0 : status === 'pending' ? 1 : status === 'pass' ? 2 : 3
}

function aggregateCheckRunStatus(checks: PullRequestCheckRun[]): PullRequestCheckRunStatus {
  if (checks.some((check) => check.status === 'fail')) return 'fail'
  if (checks.some((check) => check.status === 'pending')) return 'pending'
  if (checks.some((check) => check.status === 'pass')) return 'pass'
  return 'skipped'
}

function checkRunStatusSummary(checks: PullRequestCheckRun[]): string {
  const status = aggregateCheckRunStatus(checks)
  const label = status === 'fail' ? 'Failed' : status === 'pass' ? 'Passed' : titleCase(status)
  return `${label} · ${checks.length}`
}

function SidebarPeople<T extends GitHubUser>({
  title,
  people,
  emptyLabel,
  className,
  renderTrailing,
}: {
  title: string
  people: T[]
  emptyLabel: string
  className?: string
  renderTrailing?: (person: T) => ReactNode
}) {
  return (
    <section className={className == null ? 'pr-sidebar-section' : `pr-sidebar-section ${className}`}>
      <h2>{title}</h2>
      {people.length === 0
        ? <p className="pr-sidebar-empty">{emptyLabel}</p>
        : (
            <div className="pr-sidebar-people">
              {people.map((person) => (
                <div className="pr-sidebar-person" key={person.login}>
                  <UserAvatar user={person} />
                  <span>
                    <strong>{person.name ?? person.login}</strong>
                    {person.name != null && <small>{person.login}</small>}
                  </span>
                  {renderTrailing?.(person)}
                </div>
              ))}
            </div>
          )}
    </section>
  )
}

function aggregateReviewStatus(reviewers: GitHubReviewer[]): PullRequestReviewStatus {
  if (reviewers.some((reviewer) => reviewer.reviewStatus === 'rejected')) return 'rejected'
  if (reviewers.some((reviewer) => reviewer.reviewStatus === 'approved')) return 'approved'
  return 'none'
}

function ReviewStatus({
  status,
  showLabel = false,
}: {
  status: PullRequestReviewStatus
  showLabel?: boolean
}) {
  if (status !== 'approved' && status !== 'rejected') return null
  const label = status === 'approved' ? 'Approved' : 'Rejected'
  return (
    <span className={`review-status ${status}`} title={label} aria-label={label}>
      {status === 'approved' ? <CheckIcon /> : <CloseIcon />}
      {showLabel && <span>{label}</span>}
    </span>
  )
}

function checkStatusSummary(details: PullRequestDetails): string {
  if (details.checkStatus === 'fail') {
    const failed = details.checks.filter((check) => check.status === 'fail').length
    const pending = details.checks.filter((check) => check.status === 'pending').length
    return pending === 0 ? `${failed} failed` : `${failed} failed · ${pending} pending`
  }
  if (details.checkStatus === 'pending') {
    const pending = details.checks.filter((check) => check.status === 'pending').length
    return `${pending} pending`
  }
  if (details.checkStatus === 'pass') return 'All passed'
  if (details.checkStatus === 'unknown') return 'Unknown'
  return 'None'
}

function ReviewActivityGroup({
  review,
  comments,
  issueReferences,
  resolvedTheme,
  onNavigate,
  onReply,
}: {
  review: Extract<PullRequestActivity, { kind: 'review' }>
  comments: ReviewCommentThread[]
  issueReferences: GitHubIssueReference[]
  resolvedTheme: ResolvedTheme
  onNavigate(activity: PullRequestActivity): void
  onReply?(body: string, replyToId?: string | null): Promise<void>
} ) {
  return (
    <div className="pr-review-group">
      <ActivityItem
        activity={review}
        count={1}
        issueReferences={issueReferences}
        resolvedTheme={resolvedTheme}
        onNavigate={onNavigate}
      />
      <ReviewCommentThreadList
        comments={comments}
        issueReferences={issueReferences}
        resolvedTheme={resolvedTheme}
        onNavigate={onNavigate}
        onReply={onReply}
      />
    </div>
  )
}

function ReviewCommentThreadList({
  comments,
  issueReferences,
  resolvedTheme,
  onNavigate,
  onReply,
}: {
  comments: ReviewCommentThread[]
  issueReferences: GitHubIssueReference[]
  resolvedTheme: ResolvedTheme
  onNavigate(activity: PullRequestActivity): void
  onReply?(body: string, replyToId?: string | null): Promise<void>
} ) {
  if (comments.length === 0) return null
  return (
    <div className="pr-review-comments">
      {comments.map((thread) => (
        <ReviewCommentThreadItem
          key={thread.comment.id}
          thread={thread}
          issueReferences={issueReferences}
          resolvedTheme={resolvedTheme}
          onNavigate={onNavigate}
          onReply={onReply}
        />
      ))}
    </div>
  )
}

function ReviewCommentThreadItem({
  thread,
  issueReferences,
  resolvedTheme,
  onNavigate,
  onReply,
}: {
  thread: ReviewCommentThread
  issueReferences: GitHubIssueReference[]
  resolvedTheme: ResolvedTheme
  onNavigate(activity: PullRequestActivity): void
  onReply?(body: string, replyToId?: string | null): Promise<void>
}) {
  return (
    <div className="pr-review-thread">
      <ActivityItem
        activity={thread.comment}
        count={1}
        issueReferences={issueReferences}
        resolvedTheme={resolvedTheme}
        onNavigate={onNavigate}
      />
      {thread.replies.length > 0 && (
        <div className="pr-review-replies">
          {thread.replies.map((reply) => (
            <ActivityItem
              key={reply.id}
              activity={reply}
              count={1}
              issueReferences={issueReferences}
              resolvedTheme={resolvedTheme}
              onNavigate={onNavigate}
              showTarget={false}
            />
          ))}
        </div>
      )}
      {onReply != null && (
        <ReviewCommentReplyComposer
          quote={() => [`${thread.comment.path}\n${thread.comment.diffHunk}`, thread.comment.body, ...thread.replies.map(({ body }) => body)].join('\n\n')}
          onReply={(body) => onReply(body, thread.comment.id)}
        />
      )}
    </div>
  )
}

function ReviewCommentReplyComposer({
  quote,
  onReply,
}: {
  quote(): string
  onReply(body: string): Promise<void>
}) {
  const [open, setOpen] = useState(false)
  if (!open) {
    return (
      <button
        className="conversation-reply-button"
        type="button"
        onClick={() => setOpen(true)}
      >
        Reply
      </button>
    )
  }
  return (
    <PullRequestCommentComposer
      compact
      quote={quote}
      heading="Reply"
      placeholder="Reply to this comment…"
      submitLabel="Reply"
      ariaLabel="Reply to review comment"
      onAddComment={async (comment) => {
        await onReply(comment)
        setOpen(false)
      }}
    />
  )
}

function ActivityItem({
  activity,
  count,
  issueReferences,
  resolvedTheme,
  onNavigate,
  showTarget = true,
}: {
  activity: PullRequestActivity
  count: number
  issueReferences: GitHubIssueReference[]
  resolvedTheme: ResolvedTheme
  onNavigate(activity: PullRequestActivity): void
  showTarget?: boolean
}) {
  if (activity.kind === 'timeline') {
    return (
      <TimelineItem
        text={timelineActivityText(activity, onNavigate)}
        timestamp={activity.createdAt}
        icon={timelineActivityIcon(activity)}
        count={count}
        author={activity.event === 'committed' ? activity.author : null}
      />
    )
  }
  if (activity.kind === 'review' && !activity.body.trim()) {
    return (
      <TimelineItem
        text={<><strong>{activity.author.login}</strong> {reviewTimelineText(activity.state)}</>}
        timestamp={activity.createdAt}
        icon={<CommentIcon />}
      />
    )
  }
  const reviewComment = activity.kind === 'review-comment' && showTarget ? activity : null
  return (
    <ConversationItem
      eyebrow={activityLabel(activity)}
      author={activity.author}
      body={activity.body}
      timestamp={activity.createdAt}
      target={reviewComment == null
        ? undefined
        : `${reviewComment.path}${reviewComment.line == null ? '' : `:${reviewComment.line}`}`}
      diffHunk={reviewComment?.diffHunk}
      diffPath={reviewComment?.path}
      resolvedTheme={resolvedTheme}
      onTarget={reviewComment != null && reviewComment.line != null
        ? () => onNavigate(reviewComment)
        : undefined}
      url={activity.url}
      issueReferences={issueReferences}
      minimizedReason={'minimizedReason' in activity ? activity.minimizedReason : null}
    />
  )
}

function TimelineItem({
  text,
  timestamp,
  count = 1,
  icon = <BranchIcon />,
  author = null,
}: {
  text: ReactNode
  timestamp: string
  count?: number
  icon?: ReactNode
  author?: GitHubUser | null
}) {
  return (
    <div className={`pr-timeline-item${author == null ? '' : ' has-avatar'}`}>
      {author == null ? icon : <UserAvatar user={author} />}
      <span className="pr-timeline-copy">
        {text}
        {count > 1 && ` × ${count}`}
        <time title={formatTimestamp(timestamp)}>{relativeTime(timestamp)}</time>
      </span>
    </div>
  )
}

function CopyableMetaText({ value, children }: { value: string; children: ReactNode }) {
  const [copied, setCopied] = useState(false)

  return (
    <button
      className="pr-copyable-meta"
      type="button"
      title={copied ? 'Copied' : `Copy ${value}`}
      onClick={async () => {
        await writeClipboardText(value)
        showCopiedToast()
        setCopied(true)
        window.setTimeout(() => setCopied(false), 1200)
      }}
    >
      {children}
    </button>
  )
}

function ConversationItem({
  eyebrow,
  author,
  body,
  timestamp,
  target,
  onTarget,
  diffHunk,
  diffPath,
  resolvedTheme,
  url,
  issueReferences,
  minimizedReason,
}: {
  eyebrow: string
  author: GitHubUser
  body: string
  timestamp: string
  target?: string
  onTarget?: () => void
  diffHunk?: string
  diffPath?: string
  resolvedTheme: ResolvedTheme
  url?: string | null
  issueReferences: GitHubIssueReference[]
  minimizedReason?: MinimizedCommentReason | null
} ) {
  const [expanded, setExpanded] = useState(false)
  const minimized = minimizedReason != null && !expanded
  return (
    <article className={`conversation-item${minimized ? ' is-minimized' : ''}`}>
      <header className="conversation-item-header">
        <UserAvatar user={author} />
        <div className="conversation-item-heading">
          <div>
            <strong>{author.login}</strong>
            <span>{minimized ? minimizedCommentLabel(minimizedReason) : eyebrow}</span>
          </div>
          <div className="conversation-item-meta">
            <time title={formatTimestamp(timestamp)}>{relativeTime(timestamp)}</time>
            {url != null && <a href={url} target="_blank" rel="noreferrer">GitHub ↗</a>}
          </div>
        </div>
      </header>
      {minimized
        ? (
            <button
              className="conversation-hidden-toggle"
              type="button"
              onClick={() => setExpanded(true)}
            >
              Show comment
            </button>
          )
        : (
            <>
              {target != null && (
                <div className="conversation-target">
                  <ReviewCommentDiff
                    target={target}
                    filePath={diffPath}
                    diffHunk={diffHunk}
                    resolvedTheme={resolvedTheme}
                    onTarget={onTarget}
                  />
                </div>
              )}
              <MarkdownBody body={body} issueReferences={issueReferences} />
            </>
          )}
    </article>
  )
}

function ReviewCommentDiff({
  target,
  filePath,
  diffHunk,
  resolvedTheme,
  onTarget,
}: {
  target: string
  filePath?: string
  diffHunk?: string
  resolvedTheme: ResolvedTheme
  onTarget?: () => void
}) {
  const fileDiff = useMemo(
    () => filePath == null || diffHunk == null ? null : parseReviewCommentDiff(filePath, diffHunk),
    [diffHunk, filePath],
  )
  return (
    <>
      {onTarget == null
        ? <code className="conversation-diff-path">{target}</code>
        : (
            <button
              className="conversation-diff-path conversation-diff-link"
              type="button"
              onClick={onTarget}
              aria-label={`Open ${target} in the Diff tab`}
            >
              {target}
            </button>
          )}
      {fileDiff != null && (
        <FileDiff
          className="conversation-file-diff"
          fileDiff={fileDiff}
          disableWorkerPool
          options={{
            theme: { dark: 'pierre-dark', light: 'pierre-light' },
            themeType: resolvedTheme,
            diffStyle: 'unified',
            diffIndicators: 'bars',
            overflow: 'scroll',
            disableFileHeader: true,
            hunkSeparators: 'line-info-basic',
            lineDiffType: 'word-alt',
          }}
        />
      )}
    </>
  )
}

function MarkdownBody({
  body,
  issueReferences,
}: {
  body: string
  issueReferences: GitHubIssueReference[]
}) {
  return (
    <div className="markdown-body">
      <Markdown
        remarkPlugins={[remarkGfm, remarkBreaks, [remarkIssueReferences, { references: issueReferences }]]}
        rehypePlugins={[rehypeRaw, rehypeSanitize]}
        components={{
          a: (props) => <MarkdownLink {...props} issueReferences={issueReferences} />,
          img: MarkdownImage,
          pre: MarkdownPre,
        }}
      >
        {body}
      </Markdown>
    </div>
  )
}

type MermaidRender =
  | { source: string; svg: string }
  | { source: string; error: string }

function MarkdownImage({ src, node: _node, ...props }: ComponentPropsWithoutRef<'img'> & { node?: unknown }) {
  return (
    <AuthenticatedImage
      {...props}
      src={src == null ? undefined : githubAttachmentUrl(src)}
      loading="lazy"
    />
  )
}

function MarkdownLink({
  href,
  children,
  node: _node,
  issueReferences = [],
  ...props
}: ComponentPropsWithoutRef<'a'> & {
  node?: unknown
  issueReferences?: GitHubIssueReference[]
}) {
  if (href != null && children === href && isGitHubAttachmentUrl(href)) {
    return <AuthenticatedVideo src={githubAttachmentUrl(href)} />
  }
  const reference = findIssueReference(issueReferences, href)
  if (reference != null) {
    const status = issueReferenceStatusLabel(reference)
    return (
      <a
        {...props}
        className={`markdown-issue-reference ${reference.status}`}
        href={href}
        target="_blank"
        rel="noreferrer"
        title={`${reference.label} ${reference.title} (${status})`}
      >
        <IssueReferenceStatusIcon reference={reference} />
        <span className="sr-only">{status}: </span>
        {children}
      </a>
    )
  }
  return <a {...props} href={href}>{children}</a>
}

function findIssueReference(
  references: GitHubIssueReference[],
  href: string | undefined,
): GitHubIssueReference | undefined {
  if (href == null) return undefined
  // Shorthand links use GitHub's canonical URL, which differs from the typed owner/repo
  // after a repository rename or transfer; typed URLs match by owner/repo#number.
  const exact = references.find((item) => item.url === href)
  if (exact != null) return exact
  const parsed = parseIssueReferenceUrl(href)
  if (parsed == null) return undefined
  const key = issueReferenceKey(parsed)
  return references.find((item) => issueReferenceKey(item) === key)
}

function issueReferenceStatusLabel(reference: GitHubIssueReference): string {
  const kind = reference.kind === 'pull-request' ? 'pull request' : 'issue'
  switch (reference.status) {
    case 'draft': return `Draft ${kind}`
    case 'merged': return `Merged ${kind}`
    case 'closed': return `Closed ${kind}`
    case 'completed': return `Closed ${kind} (completed)`
    case 'not-planned': return `Closed ${kind} (not planned)`
    default: return `Open ${kind}`
  }
}

function IssueReferenceStatusIcon({ reference }: { reference: GitHubIssueReference }) {
  const props = { 'aria-hidden': true as const }
  if (reference.kind === 'pull-request') {
    if (reference.status === 'draft') return <PullRequestDraftIcon {...props} />
    if (reference.status === 'merged') return <MergeIcon {...props} />
    if (reference.status === 'closed') return <PullRequestClosedIcon {...props} />
    return <PullRequestIcon {...props} />
  }
  if (reference.status === 'completed') return <IssueCompletedIcon {...props} />
  if (reference.status === 'not-planned') return <IssueNotPlannedIcon {...props} />
  return <IssueIcon {...props} />
}

function githubAttachmentUrl(source: string): string {
  return isGitHubAttachmentUrl(source)
    ? `/api/github-attachment?url=${encodeURIComponent(source)}`
    : source
}

function isGitHubAttachmentUrl(source: string): boolean {
  return source.startsWith('https://github.com/user-attachments/') ||
    source.startsWith('https://private-user-images.githubusercontent.com/') ||
    source.startsWith('https://user-images.githubusercontent.com/')
}

let mermaidPromise: Promise<typeof import('mermaid').default> | undefined

function loadMermaid() {
  mermaidPromise ??= import('mermaid').then(({ default: mermaid }) => {
    mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', theme: 'neutral' })
    return mermaid
  })
  return mermaidPromise
}

type SyntaxHighlight =
  | { source: string; language: string; html: string }
  | { source: string; language: string; failed: true }

let shikiPromise: Promise<typeof import('shiki')> | undefined

function loadShiki() {
  shikiPromise ??= import('shiki')
  return shikiPromise
}

function SyntaxHighlightedCode({ source, language }: { source: string; language: string }) {
  const [highlight, setHighlight] = useState<SyntaxHighlight | null>(null)

  useEffect(() => {
    let cancelled = false
    setHighlight(null)
    loadShiki()
      .then(({ codeToHtml }) => codeToHtml(source, {
        lang: language,
        themes: { light: 'github-light', dark: 'github-dark' },
        defaultColor: false,
      }))
      .then((html) => {
        if (!cancelled) setHighlight({ source, language, html })
      })
      .catch(() => {
        if (!cancelled) setHighlight({ source, language, failed: true })
      })
    return () => { cancelled = true }
  }, [language, source])

  if (
    highlight == null ||
    highlight.source !== source ||
    highlight.language !== language ||
    'failed' in highlight
  ) {
    return <pre><code className={`language-${language}`}>{source}</code></pre>
  }
  return <div className="markdown-highlighted-code" dangerouslySetInnerHTML={{ __html: highlight.html }} />
}

function MarkdownPre({
  children,
  node: _node,
  ...props
}: ComponentPropsWithoutRef<'pre'> & { node?: unknown }) {
  const child = isValidElement<{ className?: string; children?: ReactNode }>(children)
    ? children
    : null
  const languages = child?.props.className?.split(' ') ?? []
  const language = languages.find((value) => value.startsWith('language-'))?.slice('language-'.length)

  if (child != null && language === 'mermaid') {
    return <MermaidDiagram source={String(child.props.children).replace(/\n$/, '')} />
  }
  if (child != null && language != null) {
    return (
      <SyntaxHighlightedCode
        source={String(child.props.children).replace(/\n$/, '')}
        language={language}
      />
    )
  }

  return <pre {...props}>{children}</pre>
}

function MermaidDiagram({ source }: { source: string }) {
  const reactId = useId()
  const [render, setRender] = useState<MermaidRender | null>(null)

  useEffect(() => {
    let cancelled = false

    void loadMermaid()
      .then((mermaid) => mermaid.render(`mermaid-${reactId.replace(/:/g, '')}`, source))
      .then(({ svg }) => {
        if (!cancelled) setRender({ source, svg })
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setRender({ source, error: error instanceof Error ? error.message : String(error) })
        }
      })

    return () => { cancelled = true }
  }, [reactId, source])

  if (render?.source === source && 'svg' in render) {
    return (
      <div
        className="mermaid-diagram"
        role="img"
        aria-label="Mermaid diagram"
        dangerouslySetInnerHTML={{ __html: render.svg }}
      />
    )
  }

  return (
    <div className="mermaid-source">
      <pre><code className="language-mermaid">{source}</code></pre>
      {render?.source === source && 'error' in render && (
        <small title={render.error}>Mermaid diagram could not be rendered.</small>
      )}
    </div>
  )
}

function UserAvatar({ user }: { user: GitHubUser }) {
  const fallback = <span className="user-avatar fallback">{avatarFallback(user.login)}</span>
  if (user.avatarUrl == null || isGitHubActionsLogin(user.login)) return fallback
  return (
    <AuthenticatedImage
      className="user-avatar"
      src={`/api/avatar?url=${encodeURIComponent(user.avatarUrl)}`}
      alt=""
      loading="lazy"
      fallback={fallback}
    />
  )
}

function isGitHubActionsLogin(login: string): boolean {
  return login === 'github-actions' || login.startsWith('github-actions[')
}

function avatarFallback(login: string): ReactNode {
  if (isGitHubActionsLogin(login)) return <GitHubMarkIcon />
  return login.slice(0, 2).toUpperCase()
}

function GitHubMarkIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path
        fill="currentColor"
        d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27s1.36.09 2 .27c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8"
      />
    </svg>
  )
}

interface RecentRepository {
  root: string
  name: string
}

function RepositoryPicker({
  repositoryRoot,
  repositoryName,
  onSelect,
}: {
  repositoryRoot: string
  repositoryName: string
  onSelect(repositoryPath: string): void
}) {
  const [open, setOpen] = useState(false)
  const [repositories, setRepositories] = useState<RecentRepository[]>([])
  const [loading, setLoading] = useState(false)

  useEffect(() => {
    if (!open) return
    setLoading(true)
    void getSessions()
      .then((sessions) => {
        const recent = new Map<string, RecentRepository>()
        recent.set(repositoryRoot, { root: repositoryRoot, name: repositoryName })
        for (const session of sessions) {
          if (!recent.has(session.repositoryRoot)) {
            recent.set(session.repositoryRoot, {
              root: session.repositoryRoot,
              name: session.repositoryName,
            })
          }
        }
        setRepositories([...recent.values()])
      })
      .catch(() => {
        setRepositories([{ root: repositoryRoot, name: repositoryName }])
      })
      .finally(() => setLoading(false))
  }, [open, repositoryName, repositoryRoot])

  return (
    <Menu.Root open={open} onOpenChange={setOpen}>
      <Menu.Trigger className="repository-trigger">
        <RepositoryIcon />
        <span>{repositoryName}</span>
        <ChevronIcon />
      </Menu.Trigger>
      <HostPortal portal={Menu.Portal}>
        <Menu.Positioner className="popup-positioner" sideOffset={8} align="start">
          <Menu.Popup className="repository-menu">
            <Menu.Group>
              <Menu.GroupLabel className="menu-kicker">Recent repositories</Menu.GroupLabel>
              {repositories.map((repository) => (
                <Menu.Item
                  key={repository.root}
                  className="repository-option"
                  onClick={() => onSelect(repository.root)}
                >
                  <RepositoryIcon />
                  <span>
                    <strong>{repository.name}</strong>
                    <small>{repository.root}</small>
                  </span>
                  {repository.root === repositoryRoot && <CheckIcon />}
                </Menu.Item>
              ))}
              {loading && repositories.length === 0 && (
                <div className="repository-menu-status">Loading repositories…</div>
              )}
            </Menu.Group>
          </Menu.Popup>
        </Menu.Positioner>
      </HostPortal>
    </Menu.Root>
  )
}

// A parent known only to the host (a pull request base) stays usable while switching layers.
const stackHints = new Map<string, { parent?: string; branch?: string }>()

/** Switches a stacked branch between the layers below it, its own changes, and both. */
function StackLayers({ session, onOpenSession }: {
  session: ReviewSession
  onOpenSession(id: string): void
}) {
  const root = session.repositoryRoot
  if ('parent' in session.target && session.target.parent != null) {
    stackHints.set(root, { parent: session.target.parent, ...(session.target.branch == null ? {} : { branch: session.target.branch }) })
  }
  // The server ignores a hint for another branch, so switching branches cannot reuse it.
  const hint = stackHints.get(root) ?? {}
  const stackQuery = useQuery({
    queryKey: ['repository-stack', root, hint, session.id],
    queryFn: () => getRepositoryStack(root, hint),
    // A daemon without stacks answers 404; the switch is then simply absent.
    retry: false,
    placeholderData: (previous, query) => query?.queryKey[1] === root ? previous : undefined,
  })
  const { busyTarget, error, choose } = useLocalTargetSwitcher(root, false, onOpenSession)
  const stack = stackQuery.data
  if (stack == null) return null
  const trunkName = stack.defaultBranchRef.replace(/^origin\//, '')
  const layers: Array<{ name: string; title: string; target: ReviewTarget; stats: StackLayerStats }> = [
    {
      name: `Below: ${stack.parent}`,
      title: `Everything between ${trunkName} and this branch`,
      target: { kind: 'range', expression: `${stack.belowBase}..${stack.base}` },
      stats: stack.below,
    },
    {
      name: 'This branch',
      title: `Changes since ${stack.base.slice(0, 8)}, where this branch left ${stack.parent}`,
      target: { kind: 'stack-worktree', ...hint },
      stats: stack.branch,
    },
    {
      name: 'Both',
      title: `Everything since ${trunkName}`,
      target: { kind: 'branch-worktree' },
      stats: stack.both,
    },
  ]
  return (
    <div className="stack-layers">
      <div className="stack-layers-options" role="group" aria-label="Stack layer">
        {layers.map((layer) => (
          <button
            key={layer.target.kind}
            type="button"
            title={layer.title}
            aria-pressed={reviewTargetsEqual(shownTarget(session), layer.target)}
            disabled={busyTarget != null}
            onClick={() => {
              if (!reviewTargetsEqual(shownTarget(session), layer.target)) void choose(layer.target)
            }}
          >
            <span>{layer.name}</span>
            <small>+{layer.stats.additions} −{layer.stats.deletions}</small>
          </button>
        ))}
      </div>
      {error != null && <div className="menu-error" role="alert">{error}</div>}
    </div>
  )
}

interface LocalTargetOption {
  target: ReviewTarget
  label: string
  detail: string
}

interface LocalTargetGroups {
  branch: LocalTargetOption[]
  local: LocalTargetOption[]
}

function localTargetGroups(repository: RepositoryInfo | null): LocalTargetGroups {
  const branch: LocalTargetOption[] = []
  if (repository?.defaultBranchRef != null) {
    branch.push({
      target: { kind: 'branch-worktree' },
      label: 'Branch + local changes',
      detail: `git diff --merge-base ${repository.defaultBranchRef}`,
    })
  }
  if (repository?.branchRange != null) {
    branch.push({
      target: { kind: 'range', expression: repository.branchRange },
      label: 'Branch commits',
      detail: repository.branchRange,
    })
  }
  return {
    branch,
    local: [
      { target: { kind: 'worktree' }, label: 'All local changes', detail: 'git diff HEAD' },
      { target: { kind: 'staged' }, label: 'Staged changes', detail: 'git diff --cached' },
      { target: { kind: 'unstaged' }, label: 'Unstaged changes', detail: 'git diff' },
    ],
  }
}

function useLocalTargetSwitcher(
  repositoryRoot: string,
  enabled: boolean,
  onOpenSession: (id: string) => void,
) {
  const repositoryQuery = useQuery({
    queryKey: ['repository', repositoryRoot],
    queryFn: () => getRepositoryInfo(repositoryRoot),
    enabled,
  })
  const [busyTarget, setBusyTarget] = useState<ReviewTarget | null>(null)
  const [switchError, setSwitchError] = useState<string | null>(null)

  const choose = async (target: ReviewTarget) => {
    setBusyTarget(target)
    setSwitchError(null)
    try {
      const next = await createSession({ repositoryPath: repositoryRoot, target })
      onOpenSession(next.id)
    } catch (caught) {
      setSwitchError(queryErrorMessage(caught))
    } finally {
      setBusyTarget(null)
    }
  }

  return {
    repository: repositoryQuery.data ?? null,
    busyTarget,
    error: switchError ?? queryErrorMessage(repositoryQuery.error),
    choose,
  }
}

function ReviewSourcePicker({
  repositoryRoot,
  repositoryName,
  currentSession,
  mode,
  onOpenSession,
  onOpenPullRequests,
}: {
  repositoryRoot: string
  repositoryName: string
  currentSession: ReviewSession | null
  mode: 'pr' | 'local'
  onOpenSession(id: string): void
  onOpenPullRequests(repositoryPath: string, pullRequestNumber?: number | null): void
}) {
  const [open, setOpen] = useState(false)
  const [sessions, setSessions] = useState<ReviewSession[]>([])
  const [customRange, setCustomRange] = useState('')
  const [sessionsError, setSessionsError] = useState<string | null>(null)
  const { repository, busyTarget, error: switchError, choose } = useLocalTargetSwitcher(
    repositoryRoot,
    open,
    (sessionId) => {
      setOpen(false)
      onOpenSession(sessionId)
    },
  )
  const revisionSessions = localRevisionSessions(sessions)

  useEffect(() => {
    if (!open) return
    setSessionsError(null)
    void getSessions(repositoryRoot)
      .then(setSessions)
      .catch((caught) => setSessionsError(queryErrorMessage(caught)))
  }, [open, repositoryRoot])

  const openExisting = (sessionId: string) => {
    setOpen(false)
    onOpenSession(sessionId)
  }

  const error = sessionsError ?? switchError
  const targetGroups = localTargetGroups(repository)

  const pullRequestNumber =
    currentSession?.target.kind === 'pr' ? currentSession.target.number : null
  const triggerLabel = mode === 'pr' ? 'Pull requests' : 'Local diffs'
  const triggerValue = mode === 'pr'
    ? pullRequestNumber != null ? `#${pullRequestNumber}` : null
    : currentSession?.targetLabel ?? null
  const triggerTitle = triggerValue != null ? `${triggerLabel} ${triggerValue}` : triggerLabel

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger className="local-review-trigger" title={triggerTitle}>
        {mode === 'pr' ? <PullRequestIcon /> : <BranchIcon />}
        <span>{triggerLabel}</span>
        {triggerValue != null && <code>{triggerValue}</code>}
        <ChevronIcon />
      </Popover.Trigger>
      <HostPortal portal={Popover.Portal}>
        <Popover.Positioner className="popup-positioner" sideOffset={8} align="start">
          <Popover.Popup className="target-menu">
            <Popover.Title className="menu-kicker">{repositoryName}</Popover.Title>
            <TargetOption
              selected={mode === 'pr'}
              label="Pull requests"
              detail="Open GitHub pull request reviews"
              onClick={() => {
                setOpen(false)
                onOpenPullRequests(repositoryRoot, pullRequestNumber)
              }}
            />
            <div className="target-group-grid">
              {(['branch', 'local'] as const).map((group) => (
                <section className="target-group" key={group}>
                  <div className="menu-section-label">
                    {group === 'branch' ? 'Branch' : 'Local'}
                  </div>
                  {targetGroups[group].map((option) => (
                    <TargetOption
                      key={`${option.target.kind}:${option.detail}`}
                      selected={
                        currentSession != null &&
                        reviewTargetsEqual(shownTarget(currentSession), option.target)
                      }
                      label={option.label}
                      detail={option.detail}
                      onClick={() => void choose(option.target)}
                    />
                  ))}
                </section>
              ))}
            </div>

            {revisionSessions.length > 0 && (
              <>
                <div className="menu-section-label">Sessions</div>
                {revisionSessions.map((item) => {
                  const revision = localRevisionLabel(item)!
                  return (
                    <TargetOption
                      key={item.id}
                      selected={item.id === currentSession?.id}
                      label={item.targetLabel}
                      detail={revision}
                      onClick={() => openExisting(item.id)}
                    />
                  )
                })}
              </>
            )}

            <div className="menu-section-label">Revision range</div>
            <form
              className="compact-form"
              onSubmit={(event) => {
                event.preventDefault()
                void choose({ kind: 'range', expression: customRange })
              }}
            >
              <input value={customRange} onChange={(event) => setCustomRange(event.target.value)} placeholder="origin/master...HEAD" />
              <button disabled={!customRange || busyTarget != null}>Open</button>
            </form>
            {error != null && <div className="menu-error">{error}</div>}
          </Popover.Popup>
        </Popover.Positioner>
      </HostPortal>
    </Popover.Root>
  )
}

function TargetOption({
  label,
  detail,
  selected = false,
  onClick,
}: {
  label: string
  detail: string
  selected?: boolean
  onClick(): void
}) {
  return (
    <button
      className={`target-option ${selected ? 'selected' : ''}`}
      aria-current={selected ? 'true' : undefined}
      onClick={onClick}
    >
      <span>{label}</span>
      <code>{detail}</code>
    </button>
  )
}


function localRevisionLabel(session: ReviewSession | null): string | null {
  if (session?.revisionBaseOid == null || session.revisionHeadOid == null) return null
  return `${session.revisionBaseOid.slice(0, 7)}…${session.revisionHeadOid.slice(0, 7)}`
}

function localRevisionSessions(sessions: ReviewSession[]): ReviewSession[] {
  const byRevision = new Map<string, ReviewSession>()
  for (const session of sessions) {
    if (session.target.kind === 'pr' || session.target.kind === 'auto') continue
    if (session.revisionBaseOid == null || session.revisionHeadOid == null) continue
    const key = `${session.revisionBaseOid}:${session.revisionHeadOid}`
    const existing = byRevision.get(key)
    if (existing == null || session.annotations.length > existing.annotations.length) {
      byRevision.set(key, session)
    }
  }
  return [...byRevision.values()].sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
}

function CommitPicker({
  session,
  onSessionChange,
}: {
  session: ReviewSession
  onSessionChange(session: ReviewSession): void
}) {
  const [anchorIndex, setAnchorIndex] = useState<number | null>(null)
  const [busy, setBusy] = useState(false)
  if (session.commits.length === 0) return null

  const rawStart = session.commits.findIndex((commit) => commit.oid === session.selectedCommitStart)
  const rawEnd = session.commits.findIndex((commit) => commit.oid === session.selectedCommitEnd)
  const selectedStart = rawStart < 0 ? 0 : Math.min(rawStart, rawEnd)
  const selectedEnd = rawEnd < 0 ? session.commits.length - 1 : Math.max(rawStart, rawEnd)
  const selectedCount = selectedEnd - selectedStart + 1
  const firstSelected = session.commits[selectedStart]
  const lastSelected = session.commits[selectedEnd]
  const selectionLabel = selectedCount === 1 && isLocalChangesOid(firstSelected?.oid)
    ? 'Local changes'
    : selectedCount === 1
      ? `${firstSelected?.shortOid} ${firstSelected?.subject}`
      : isLocalChangesOid(lastSelected?.oid)
        ? `${firstSelected?.shortOid}…local · ${selectedCount}`
        : `${firstSelected?.shortOid}…${lastSelected?.shortOid} · ${selectedCount} commits`

  const choose = async (startIndex: number, endIndex: number) => {
    const start = session.commits[Math.min(startIndex, endIndex)]
    const end = session.commits[Math.max(startIndex, endIndex)]
    if (start == null || end == null) return
    setBusy(true)
    try {
      onSessionChange(await selectCommits(session.id, start.oid, end.oid))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Popover.Root>
      <Popover.Trigger className="commit-trigger" disabled={busy} title={selectionLabel}>
        <CommitIcon />
        <span>Commits</span>
        <code>{selectionLabel}</code>
        <ChevronIcon />
      </Popover.Trigger>
      <HostPortal portal={Popover.Portal}>
        <Popover.Positioner className="popup-positioner" sideOffset={8} align="start">
          <Popover.Popup className={`commit-menu ${busy ? 'busy' : ''}`} aria-busy={busy}>
            <div className="commit-menu-header">
              <div>
                <Popover.Title>Select commits</Popover.Title>
                <Popover.Description>Choose one, or Shift-click for a continuous range.</Popover.Description>
              </div>
              <button
                onClick={() => {
                  setAnchorIndex(0)
                  void choose(0, session.commits.length - 1)
                }}
              >
                All commits
              </button>
            </div>
            <div className="commit-options">
              {session.commits.map((commit, index) => {
                const selected = index >= selectedStart && index <= selectedEnd
                return (
                  <label key={commit.oid} className={`commit-option ${selected ? 'selected' : ''}`}>
                    <Checkbox.Root
                      checked={selected}
                      onCheckedChange={(_checked, details) => {
                        const shiftKey = details.event instanceof MouseEvent && details.event.shiftKey
                        if (shiftKey && anchorIndex != null) void choose(anchorIndex, index)
                        else {
                          setAnchorIndex(index)
                          void choose(index, index)
                        }
                      }}
                      className="commit-checkbox"
                    >
                      <Checkbox.Indicator className="commit-checkbox-indicator">
                        <CheckIcon />
                      </Checkbox.Indicator>
                    </Checkbox.Root>
                    <span className="commit-option-copy">
                      <span>{commit.subject}</span>
                      {!isLocalChangesOid(commit.oid) && (
                        <small>
                          <code>{commit.shortOid}</code>
                          <span>{commit.author}</span>
                          <CommitStatsLabel commit={commit} />
                          {commit.authoredAt !== '' && (
                            <time dateTime={commit.authoredAt} title={formatTimestamp(commit.authoredAt)}>
                              {relativeTimeAgo(commit.authoredAt)}
                            </time>
                          )}
                        </small>
                      )}
                    </span>
                  </label>
                )
              }).reverse()}
            </div>
            <div className="commit-menu-footer">
              Reviewing {selectedCount} of {session.commits.length} commits
            </div>
          </Popover.Popup>
        </Popover.Positioner>
      </HostPortal>
    </Popover.Root>
  )
}

function FileRail({
  files,
  groups,
  viewedFiles,
  resolvedTheme,
  onSelect,
}: {
  files: FileDiffMetadata[]
  /** Narrative sections; when present, files are listed per section in reading order. */
  groups: NarrativeGroup<FileDiffMetadata>[] | null
  viewedFiles: Set<string>
  resolvedTheme: ResolvedTheme
  onSelect(id: string): void
}) {
  const activeFilePath = useAtomValue(activeFilePathAtom)
  const [query, setQuery] = useState('')
  const normalizedQuery = query.trim().toLowerCase()
  const matchesQuery = (file: FileDiffMetadata) =>
    normalizedQuery === '' || file.name.toLowerCase().includes(normalizedQuery)
  const filteredFiles = normalizedQuery === '' ? files : files.filter(matchesQuery)
  const stats = new Map<string, FileChangeStats>()
  const totalStats: FileChangeStats = { additions: 0, deletions: 0, modifications: 0 }
  for (const file of files) {
    const fileStats = fileChangeStats(file)
    stats.set(file.name, fileStats)
    totalStats.additions += fileStats.additions
    totalStats.deletions += fileStats.deletions
    totalStats.modifications += fileStats.modifications
  }
  const treeKey = (treeFiles: FileDiffMetadata[]) => treeFiles
    .map((file) => {
      const fileStats = stats.get(file.name)!
      return `${file.name}:${file.type}:${fileStats.additions}:${fileStats.deletions}:${fileStats.modifications}:${viewedFiles.has(file.name) ? 'v' : 'u'}`
    })
    .join('|')

  return (
    <nav className="file-rail" aria-label="Changed files">
      <div className="rail-heading">
        <div className="rail-heading-title">
          <span>Files</span>
          <span
            title={`${totalStats.additions} added, ${totalStats.deletions} deleted, ${totalStats.modifications} modified`}
          >
            <span className="addition">+{totalStats.additions}</span>{' '}
            <span className="deletion">−{totalStats.deletions}</span>{' '}
            <span className="modification">~{totalStats.modifications}</span>
          </span>
        </div>
        <input
          className="file-filter"
          type="search"
          value={query}
          onChange={(event) => setQuery(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === 'Escape') setQuery('')
          }}
          placeholder="Search"
          aria-label="Filter files"
          autoComplete="off"
          spellCheck={false}
        />
      </div>
      {filteredFiles.length > 0 && groups != null && (
        <SectionFileList
          groups={groups
            .map((group) => ({ ...group, files: group.files.filter(matchesQuery) }))
            .filter((group) => group.files.length > 0)}
          treeKey={treeKey}
          viewedFiles={viewedFiles}
          stats={stats}
          resolvedTheme={resolvedTheme}
          activeFilePath={activeFilePath}
          onSelect={onSelect}
        />
      )}
      {filteredFiles.length > 0 && groups == null && (
        <ChangedFileTree
          key={treeKey(filteredFiles)}
          files={filteredFiles}
          viewedFiles={viewedFiles}
          stats={stats}
          resolvedTheme={resolvedTheme}
          activeFilePath={activeFilePath}
          onSelect={onSelect}
        />
      )}
      {files.length > 0 && filteredFiles.length === 0 && (
        <p className="file-filter-empty">No matching files</p>
      )}
    </nav>
  )
}

function fileGitStatus(file: FileDiffMetadata): GitStatusEntry['status'] {
  return file.type === 'new'
    ? 'added'
    : file.type === 'deleted'
      ? 'deleted'
      : file.type.startsWith('rename')
        ? 'renamed'
        : 'modified'
}

/** One folder tree per narrative section, in the same order the diff renders them. */
function SectionFileList({
  groups,
  treeKey,
  viewedFiles,
  stats,
  resolvedTheme,
  activeFilePath,
  onSelect,
}: {
  groups: NarrativeGroup<FileDiffMetadata>[]
  treeKey(files: FileDiffMetadata[]): string
  viewedFiles: Set<string>
  stats: Map<string, FileChangeStats>
  resolvedTheme: ResolvedTheme
  activeFilePath: string | null
  onSelect(id: string): void
}) {
  return (
    <div className="section-file-list">
      {groups.map((group) => {
        const label = group.label
        return (
          <section key={group.key} className="section-file-group" aria-label={label}>
            <h3 className="section-file-heading">
              <span className="section-file-label">{label}</span>
              <SectionStatsLabel files={group.files} stats={stats} />
              <em>{group.files.length}</em>
            </h3>
            <ChangedFileTree
              key={treeKey(group.files)}
              files={group.files}
              viewedFiles={viewedFiles}
              stats={stats}
              resolvedTheme={resolvedTheme}
              activeFilePath={activeFilePath}
              onSelect={onSelect}
              fitContent
            />
          </section>
        )
      })}
    </div>
  )
}

function viewedFileGitCss(paths: Iterable<string>) {
  return [...paths]
    .map((path) => {
      const selector = `[data-item-path="${CSS.escape(path)}"][data-item-type="file"]`
      return `
        ${selector} > [data-item-section="git"] { position: relative; }
        ${selector} > [data-item-section="git"] > * { visibility: hidden; }
        ${selector} > [data-item-section="git"]::after {
          content: "✓";
          position: absolute;
          inset: 0;
          display: grid;
          place-items: center;
          color: var(--green);
          font-size: 11px;
          font-weight: 650;
        }
        ${selector}:hover > [data-item-section="git"] > * { visibility: visible; }
        ${selector}:hover > [data-item-section="git"]::after { content: none; }
      `
    })
    .join('')
}

function ChangedFileTree({
  files,
  viewedFiles,
  stats,
  resolvedTheme,
  activeFilePath,
  onSelect,
  fitContent = false,
}: {
  files: FileDiffMetadata[]
  viewedFiles: Set<string>
  stats: Map<string, FileChangeStats>
  resolvedTheme: ResolvedTheme
  activeFilePath: string | null
  onSelect(id: string): void
  /** Size the tree to its visible rows so an outer container scrolls several trees together. */
  fitContent?: boolean
}) {
  const syncingSelectionRef = useRef(false)
  const activeFilePathRef = useRef(activeFilePath)
  activeFilePathRef.current = activeFilePath
  const filePaths = new Set(files.map((file) => file.name))
  const gitStatus: GitStatusEntry[] = files.map((file) => ({
    path: file.name,
    status: fileGitStatus(file),
  }))
  const { model } = useFileTree({
    paths: files.map((file) => file.name),
    flattenEmptyDirectories: true,
    initialExpansion: 'open',
    sort: compareReviewPathEntries,
    initialSelectedPaths: activeFilePath != null ? [activeFilePath] : undefined,
    density: 'compact',
    icons: { set: 'standard', colored: false },
    unsafeCSS: `
      [data-item-type="file"] > [data-item-section="icon"] { display: none; }
      [data-item-type="folder"] > [data-item-section="git"] { display: none; }
      [data-icon-name="file-tree-icon-chevron"] { width: 11px; height: 11px; }
      [data-item-section="content"] { flex: 1 1 auto; }
      [data-item-section="decoration"] {
        flex: 0 0 auto;
        min-width: max-content;
        overflow: visible;
      }
      [data-item-section="decoration"] > span {
        min-width: max-content;
        max-width: none;
        overflow: visible;
      }
      ${viewedFileGitCss(files.filter((file) => viewedFiles.has(file.name)).map((file) => file.name))}
    `,
    gitStatus,
    onSelectionChange(selectedPaths) {
      if (syncingSelectionRef.current) return
      const selectedFile = selectedPaths.find((path) => filePaths.has(path))
      if (selectedFile != null && selectedFile !== activeFilePathRef.current) onSelect(selectedFile)
    },
    renderRowDecoration({ item }) {
      if (item.kind !== 'file') return null
      const fileStats = stats.get(item.path)
      if (fileStats == null) return null
      const parts: { text: string; color: string }[] = []
      if (fileStats.additions > 0) {
        parts.push({ text: `+${fileStats.additions}`, color: 'var(--green)' })
      }
      if (fileStats.deletions > 0) {
        parts.push({
          text: `${parts.length > 0 ? ' ' : ''}-${fileStats.deletions}`,
          color: 'var(--red)',
        })
      }
      if (fileStats.modifications > 0) {
        parts.push({
          text: `${parts.length > 0 ? ' ' : ''}~${fileStats.modifications}`,
          color: 'var(--accent)',
        })
      }
      if (parts.length === 0) return null
      return {
        text: parts.map((part) => part.text).join(''),
        title: `${fileStats.additions} added, ${fileStats.deletions} deleted, ${fileStats.modifications} modified`,
        parts,
      }
    },
  })

  const [visibleRowCount, setVisibleRowCount] = useState(() => model.getVisibleCount())
  useEffect(() => {
    if (!fitContent) return
    setVisibleRowCount(model.getVisibleCount())
    return model.subscribe(() => setVisibleRowCount(model.getVisibleCount()))
  }, [fitContent, model])
  const hostRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const item = activeFilePath == null ? null : model.getItem(activeFilePath)
    // With several trees, only the one owning the active file keeps a selection.
    if (item == null && !fitContent) return
    syncingSelectionRef.current = true
    try {
      for (const path of model.getSelectedPaths()) {
        if (path !== activeFilePath) model.getItem(path)?.deselect()
      }
      if (item == null || activeFilePath == null) return
      if (!item.isSelected()) item.select()
      if (!fitContent) {
        model.scrollToPath(activeFilePath, { offset: 'nearest' })
        return
      }
      // A fitted tree does not scroll itself; reveal the row in the outer list.
      const row = [...(hostRef.current?.querySelector('.changed-file-tree')?.shadowRoot?.querySelectorAll<HTMLElement>('[data-item-path]') ?? [])]
        .find((element) => element.dataset.itemPath === activeFilePath)
      row?.scrollIntoView({ block: 'nearest' })
    } finally {
      syncingSelectionRef.current = false
    }
  }, [activeFilePath, fitContent, model])

  const tree = (
    <FileTree
      model={model}
      className={fitContent ? 'changed-file-tree fit-content' : 'changed-file-tree'}
      style={{
        colorScheme: resolvedTheme,
        ...(fitContent ? { height: visibleRowCount * model.getItemHeight() } : {}),
      }}
    />
  )
  return fitContent ? <div ref={hostRef}>{tree}</div> : tree
}

function FileCopyButton({ filePath }: { filePath: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <button
      className="file-copy-button"
      type="button"
      aria-label={copied ? `Copied ${filePath}` : `Copy ${filePath}`}
      title={copied ? 'Copied' : 'Copy file name'}
      onClick={async (event) => {
        event.stopPropagation()
        await writeClipboardText(filePath)
        showCopiedToast()
        setCopied(true)
        window.setTimeout(() => setCopied(false), 1200)
      }}
    >
      {copied ? <CheckIcon /> : <CopyIcon />}
    </button>
  )
}
function FileHeaderCollapse({ filePath, onToggleCollapsed }: {
  filePath: string
  onToggleCollapsed(filePath: string, collapsed: boolean): void
}) {
  const collapsed = useAtomValue(fileCollapsedAtom(filePath))
  return (
    <FileCollapseButton
      filePath={filePath}
      collapsed={collapsed}
      onToggle={() => onToggleCollapsed(filePath, !collapsed)}
    />
  )
}

function FileHeaderControls({
  filePath,
  stagingEnabled,
  onAdd,
  onSetViewed,
}: {
  filePath: string
  stagingEnabled: boolean
  onAdd(filePath: string): Promise<void>
  onSetViewed(filePath: string, viewed: boolean): Promise<void>
}) {
  const viewed = useAtomValue(fileViewedAtom(filePath))
  return (
    <div
      className="file-header-controls"
      data-file-id={filePath}
      onClick={(event) => event.stopPropagation()}
    >
      {stagingEnabled && (
        <FileStageButton filePath={filePath} onAdd={() => onAdd(filePath)} />
      )}
      <FileViewedToggle
        viewed={viewed}
        onChange={(nextViewed) => onSetViewed(filePath, nextViewed)}
      />
    </div>
  )
}


function FileStageButton({
  filePath,
  onAdd,
}: {
  filePath: string
  onAdd(): Promise<void>
}) {
  const [busy, setBusy] = useState(false)
  return (
    <button
      className="file-stage-button"
      disabled={busy}
      title={`git add -- ${filePath}`}
      onClick={async () => {
        setBusy(true)
        try {
          await onAdd()
        } finally {
          setBusy(false)
        }
      }}
    >
      {busy ? 'Adding…' : 'Add'}
    </button>
  )
}

function FileViewedToggle({
  viewed,
  onChange,
}: {
  viewed: boolean
  onChange(viewed: boolean): Promise<void>
}) {
  const [busy, setBusy] = useState(false)
  return (
    <ShortcutTooltip label={viewed ? 'Mark as unread' : 'Mark as read'} shortcut="V">
      <Checkbox.Root
        className="file-viewed-toggle"
        checked={viewed}
        disabled={busy}
        onCheckedChange={async (checked) => {
          setBusy(true)
          try {
            await onChange(checked === true)
          } finally {
            setBusy(false)
          }
        }}
      >
        <span className="file-viewed-checkbox">
          <Checkbox.Indicator>
            <CheckIcon />
          </Checkbox.Indicator>
        </span>
        <span>Viewed</span>
      </Checkbox.Root>
    </ShortcutTooltip>
  )
}

function AnnotationViewedToggle({
  viewed,
  disabled,
  onChange,
}: {
  viewed: boolean
  disabled?: boolean
  onChange(viewed: boolean): Promise<void>
}) {
  const [busy, setBusy] = useState(false)
  return (
    <ShortcutTooltip label={viewed ? 'Mark as unread' : 'Mark as read'} shortcut="V">
      <button
        type="button"
        className={`note-viewed-status ${viewed ? 'viewed' : ''}`}
        aria-pressed={viewed}
        aria-label={viewed ? 'Viewed' : 'Not viewed'}
        disabled={disabled || busy}
        onClick={async () => {
          setBusy(true)
          try {
            await onChange(!viewed)
          } finally {
            setBusy(false)
          }
        }}
      >
        {viewed && <CheckIcon />}
      </button>
    </ShortcutTooltip>
  )
}

function SessionHistoryMenu({
  repositoryRoot,
  currentSessionId,
  onOpenSession,
}: {
  repositoryRoot: string
  currentSessionId: string
  onOpenSession(id: string): void
}) {
  const [open, setOpen] = useState(false)
  const sessionsQuery = useQuery({
    queryKey: ['session-history', repositoryRoot],
    queryFn: () => getSessions(repositoryRoot),
    enabled: open,
  })
  const sessions = sessionsQuery.data ?? []

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger className="session-history-trigger" aria-label="Session history">
        <HistoryIcon />
      </Popover.Trigger>
      <HostPortal portal={Popover.Portal}>
        <Popover.Positioner className="popup-positioner" sideOffset={6} align="start">
          <Popover.Popup className="revision-menu session-history-menu">
            <Popover.Title className="menu-kicker">Repository history</Popover.Title>
            {sessionsQuery.isPending && <p className="session-history-empty">Loading…</p>}
            {sessionsQuery.error != null && (
              <div className="menu-error">
                {sessionsQuery.error instanceof Error
                  ? sessionsQuery.error.message
                  : String(sessionsQuery.error)}
              </div>
            )}
            {sessionsQuery.isSuccess && sessions.length === 0 && (
              <p className="session-history-empty">No sessions for this repository</p>
            )}
            {sessions.map((item) => {
              const revision = localRevisionLabel(item)
              return (
                <button
                  key={item.id}
                  className={item.id === currentSessionId ? 'selected' : ''}
                  onClick={() => {
                    setOpen(false)
                    if (item.id !== currentSessionId) onOpenSession(item.id)
                  }}
                >
                  <span className="revision-status">
                    {item.target.kind === 'pr' ? `PR #${item.target.number}` : 'Local'}
                  </span>
                  <code>{revision ?? item.targetLabel}</code>
                  <span className="session-history-meta">
                    <time dateTime={item.updatedAt} title={formatTimestamp(item.updatedAt)}>
                      {relativeTimeAgo(item.updatedAt)}
                    </time>
                    {item.annotations.length > 0 && (
                      <EditIcon size={12} aria-label="Has annotations" />
                    )}
                  </span>
                  <small>{item.targetLabel}</small>
                </button>
              )
            })}
          </Popover.Popup>
        </Popover.Positioner>
      </HostPortal>
    </Popover.Root>
  )
}


type NotesListItem =
  | { key: 'composer'; kind: 'composer' }
  | { key: string; kind: 'global'; note: SessionGlobalComment }
  | {
      key: string
      kind: 'thread'
      annotation: SessionAnnotation
      replies: SessionAnnotation[]
      fileId: string
    }

function Inspector({
  session,
  files,
  orderByAnnotation,
  fileOrderHint,
  commentsCopied,
  hasHumanComments,
  onCopyComments,
  onSetArchived,
  onSetViewed,
  onUpdateComment,
  onAddGlobalComment,
  onUpdateGlobalComment,
  onSetGlobalArchived,
  onArchiveAll,
  onOpenSession,
  onNavigate,
  onHoverAnnotation,
  onReload,
  onOrderByAnnotationChange,
}: {
  session: ReviewSession
  files: FileDiffMetadata[]
  orderByAnnotation: boolean
  fileOrderHint: string | null
  commentsCopied: boolean
  hasHumanComments: boolean
  onCopyComments(): Promise<void>
  onSetArchived(annotationId: string, archived: boolean): Promise<void>
  onSetViewed(annotationId: string, viewed: boolean): Promise<void>
  onUpdateComment(annotationId: string, comment: string, intent?: AnnotationIntent): Promise<void>
  onAddGlobalComment(comment: string): Promise<void>
  onUpdateGlobalComment(commentId: string, comment: string): Promise<void>
  onSetGlobalArchived(commentId: string, archived: boolean): Promise<void>
  onArchiveAll(): Promise<void>
  onOpenSession(id: string): void
  onNavigate(annotation: SessionAnnotation): void
  onHoverAnnotation(annotationId: string | null): void
  onReload(): Promise<void>
  onOrderByAnnotationChange(orderByAnnotation: boolean): void
}) {
  const reviewCommentAvailable = useAtomValue(reviewCommentAvailableAtom)
  const activeFilePath = useAtomValue(activeFilePathAtom)
  const [view, setView] = useState<'active' | 'archived'>('active')
  const [busyId, setBusyId] = useState<string | null>(null)
  const [bulkBusy, setBulkBusy] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [caretOffset, setCaretOffset] = useState<number | null>(null)
  const [addingGlobal, setAddingGlobal] = useState(false)
  const [drafts, setDrafts] = useState<Record<string, { comment: string; intent: AnnotationIntent }>>({})
  const setDraftComment = (id: string, comment: string) => {
    setDrafts((current) => {
      const existing = current[id] ?? { comment: '', intent: 'annotation' }
      return { ...current, [id]: { ...existing, comment } }
    })
  }
  const setDraftIntent = (id: string, intent: AnnotationIntent) => {
    setDrafts((current) => {
      const existing = current[id] ?? { comment: '', intent: 'annotation' }
      return { ...current, [id]: { ...existing, intent } }
    })
  }
  const clearDraft = (id: string) => {
    setDrafts((current) => {
      if (!(id in current)) return current
      const next = { ...current }
      delete next[id]
      return next
    })
  }
  const startEditing = (
    id: string,
    comment: string,
    nextCaretOffset: number | null = null,
    intent: AnnotationIntent = 'annotation',
  ) => {
    setDrafts((current) => (
      current[id] != null ? current : { ...current, [id]: { comment, intent } }
    ))
    setCaretOffset(nextCaretOffset)
    setEditingId(id)
  }
  const stopEditing = () => {
    if (editingId != null) clearDraft(editingId)
    setCaretOffset(null)
    setEditingId(null)
  }
  const startAddingGlobal = () => {
    setDrafts((current) => (
      current.composer != null ? current : { ...current, composer: { comment: '', intent: 'annotation' } }
    ))
    setAddingGlobal(true)
  }
  const stopAddingGlobal = () => {
    clearDraft('composer')
    setAddingGlobal(false)
  }
  const notesListRef = useRef<HTMLDivElement>(null)
  const active = session.annotations.filter((annotation) => annotation.archivedAt == null)
  const archived = session.annotations.filter((annotation) => annotation.archivedAt != null)
  const visible = view === 'active' ? active : archived
  const activeGlobals = session.globalComments.filter((comment) => comment.archivedAt == null)
  const archivedGlobals = session.globalComments.filter((comment) => comment.archivedAt != null)
  const visibleGlobals = view === 'active' ? activeGlobals : archivedGlobals
  const showGlobalComment = visibleGlobals.length > 0 || addingGlobal
  const activeCount = active.length + activeGlobals.length
  const archivedCount = archived.length + archivedGlobals.length
  const notes = useMemo<NotesListItem[]>(() => {
    const visibleAnnotations = view === 'active'
      ? session.annotations.filter((annotation) => annotation.archivedAt == null)
      : session.annotations.filter((annotation) => annotation.archivedAt != null)
    const visibleGlobalComments = view === 'active'
      ? session.globalComments.filter((comment) => comment.archivedAt == null)
      : session.globalComments.filter((comment) => comment.archivedAt != null)
    const items: NotesListItem[] = []
    if (addingGlobal) items.push({ key: 'composer', kind: 'composer' })
    for (const note of visibleGlobalComments) {
      items.push({ key: note.id, kind: 'global', note })
    }
    for (const thread of annotationThreads(visibleAnnotations)) {
      items.push({
        key: thread.root.id,
        kind: 'thread',
        annotation: thread.root,
        replies: thread.replies,
        fileId: fileIdForAnnotation(thread.root, files),
      })
    }
    return items
  }, [addingGlobal, files, session.annotations, session.globalComments, view])
  const notesRef = useRef(notes)
  notesRef.current = notes
  const virtualizer = useVirtualizer({
    count: notes.length,
    getScrollElement: () => notesListRef.current,
    estimateSize: () => 140,
    overscan: 6,
    getItemKey: (index) => notes[index]?.key ?? index,
  })
  useEffect(() => {
    if (activeFilePath == null) return
    const index = notesRef.current.findIndex(
      (item) => item.kind === 'thread' && item.fileId === activeFilePath,
    )
    if (index < 0) return
    virtualizer.scrollToIndex(index, { align: 'auto' })
  }, [activeFilePath, view, virtualizer])

  return (
    <aside className="inspector">
      <section className="notes-panel">
        <div className="notes-heading">
          <div className="notes-heading-title">
            <span>Annotations</span>
            <SessionHistoryMenu
              repositoryRoot={session.repositoryRoot}
              currentSessionId={session.id}
              onOpenSession={onOpenSession}
            />
          </div>
          <div>
            {view === 'active' && !addingGlobal && (
              <AnnotationIconButton
                label="Add global comment"
                onClick={startAddingGlobal}
              >
                <AddCommentIcon />
              </AnnotationIconButton>
            )}
            {hasHumanComments ? (
              <AnnotationIconButton
                label={commentsCopied ? 'Copied' : 'Copy my comments'}
                onClick={() => void onCopyComments()}
              >
                {commentsCopied ? <CheckIcon /> : <CopyIcon />}
              </AnnotationIconButton>
            ) : null}
            {view === 'active' && activeCount > 0 && (
              <AnnotationIconButton
                label="Archive all"
                disabled={bulkBusy}
                onClick={async () => {
                  setBulkBusy(true)
                  try {
                    await onArchiveAll()
                  } finally {
                    setBulkBusy(false)
                  }
                }}
              >
                <ArchiveIcon />
              </AnnotationIconButton>
            )}
            <AnnotationIconButton
              label="Sort other changes"
              aria-pressed={orderByAnnotation}
              onClick={() => onOrderByAnnotationChange(!orderByAnnotation)}
            >
              <SortIcon />
            </AnnotationIconButton>
            <em>{activeCount}</em>
          </div>
        </div>
        {fileOrderHint != null ? <p className="notes-order-hint">{fileOrderHint}</p> : null}
        <ToggleGroup
          className="annotation-filter"
          aria-label="Annotation view"
          value={[view]}
          onValueChange={(value) => {
            const next = value.at(0)
            if (next !== 'active' && next !== 'archived') return
            onHoverAnnotation(null)
            setView(next)
          }}
        >
          <Toggle value="active">Active {activeCount}</Toggle>
          <Toggle value="archived">Archived {archivedCount}</Toggle>
        </ToggleGroup>
        {visible.length === 0 && !showGlobalComment ? (
          <p className="notes-empty">
            {view === 'active'
              ? 'Comments will collect here.'
              : 'Archived annotations will remain available here.'}
          </p>
        ) : (
          <div className="notes-list" ref={notesListRef}>
            <div className="notes-virtual" style={{ height: virtualizer.getTotalSize() }}>
              {virtualizer.getVirtualItems().map((virtualItem) => {
                const item = notes[virtualItem.index]
                if (item == null) return null
                let card: ReactNode = null
                if (item.kind === 'composer') {
                  card = (
              <article className="note-card global-comment-card user">
                <div className="global-comment-heading">
                  <strong>Global comment</strong>
                </div>
                <CommentEditor
                  comment=""
                  value={drafts.composer?.comment ?? ''}
                  onValueChange={(comment) => setDraftComment('composer', comment)}
                  onCancel={stopAddingGlobal}
                  onSave={async (comment) => {
                    await onAddGlobalComment(comment)
                    stopAddingGlobal()
                  }}
                />
              </article>
                  )
                } else if (item.kind === 'global') {
              const note = item.note
              const editing = editingId === note.id
              card = (
                <article className={`note-card global-comment-card ${note.source}`}>
                  <div className="global-comment-heading">
                    <strong>Global comment</strong>
                    <div className="note-actions">
                      {!editing && <SendCommentButton comment={note} onSend={(chat) => chat.send([], [note])} />}
                      {note.source === 'user' && note.archivedAt == null && !editing && (
                        <AnnotationIconButton
                          label="Edit global comment"
                          onClick={() => startEditing(note.id, note.comment)}
                        >
                          <EditIcon />
                        </AnnotationIconButton>
                      )}
                      {!editing && (
                        <AnnotationIconButton
                          label={view === 'active' ? 'Archive' : 'Restore'}
                          disabled={busyId === note.id}
                          onClick={async () => {
                            setBusyId(note.id)
                            try {
                              await onSetGlobalArchived(note.id, view === 'active')
                            } finally {
                              setBusyId(null)
                            }
                          }}
                        >
                          {view === 'active' ? <ArchiveIcon /> : <RestoreIcon />}
                        </AnnotationIconButton>
                      )}
                    </div>
                  </div>
                  {editing ? (
                    <CommentEditor
                      comment={note.comment}
                      value={drafts[note.id]?.comment ?? note.comment}
                      onValueChange={(comment) => setDraftComment(note.id, comment)}
                      caretOffset={caretOffset ?? undefined}
                      onCancel={stopEditing}
                      onSave={async (comment) => {
                        await onUpdateGlobalComment(note.id, comment)
                        stopEditing()
                      }}
                    />
                  ) : (
                    <AnnotationBody
                      comment={note.comment}
                      onEdit={note.source === 'user' && note.archivedAt == null
                        ? (offset) => startEditing(note.id, note.comment, offset)
                        : undefined}
                    />
                  )}
                  <footer>
                    <div className="note-source">
                      <span className={`source ${note.source}`}>{note.source}</span>
                    </div>
                  </footer>
                </article>
              )
                } else {
              const annotation = item.annotation
              const replies = item.replies
              const viewed = annotation.viewedAt != null
              const editing = editingId === annotation.id
              const canReply =
                view === 'active' &&
                annotation.source === 'agent' &&
                annotation.replyToId == null
              card = (
                <article
                  className={`note-card ${annotation.source}${item.fileId === activeFilePath ? ' is-active' : ''}`}
                  data-annotation-id={annotation.id}
                  data-file-path={item.fileId}
                  onPointerEnter={() => {
                    if (view === 'active') onHoverAnnotation(annotation.id)
                  }}
                  onPointerLeave={() => onHoverAnnotation(null)}
                >
                  <div className="note-target">
                    <AnnotationViewedToggle
                      viewed={viewed}
                      disabled={view !== 'active'}
                      onChange={(nextViewed) => onSetViewed(annotation.id, nextViewed)}
                    />
                    <button className="note-target-link" onClick={() => onNavigate(annotation)}>
                      <code>{compactPath(annotation.filePath)}</code>
                      <span className={`note-position ${annotation.side}`}>
                        {annotationPosition(annotation)}
                      </span>
                      <code>{annotation.shortId}</code>
                    </button>
                  </div>
                  {editing ? (
                    <CommentEditor
                      comment={annotation.comment ?? ''}
                      quote={() => dictationQuote(files, annotation, replies)}
                      intent={annotation.intent}
                      value={drafts[annotation.id]?.comment ?? annotation.comment ?? ''}
                      onValueChange={(comment) => setDraftComment(annotation.id, comment)}
                      intentValue={drafts[annotation.id]?.intent ?? annotation.intent}
                      onIntentChange={(intent) => setDraftIntent(annotation.id, intent)}
                      reviewCommentAvailable={
                        reviewCommentAvailable &&
                        annotation.source === 'user' &&
                        annotation.submittedAt == null &&
                        annotation.endSide == null
                      }
                      caretOffset={caretOffset ?? undefined}
                      onCancel={stopEditing}
                      onSave={async (comment, intent) => {
                        await onUpdateComment(annotation.id, comment, intent)
                        stopEditing()
                      }}
                    />
                  ) : annotation.comment != null ? (
                    <AnnotationBody
                      comment={annotation.comment}
                      onEdit={annotation.source === 'user' && annotation.submittedAt == null
                        ? (offset) => startEditing(
                            annotation.id,
                            annotation.comment ?? '',
                            offset,
                            annotation.intent,
                          )
                        : undefined}
                    />
                  ) : null}
                  <footer>
                    <div className="note-source">
                      <span className={`source ${annotation.source}`}>{annotation.source}</span>
                      <time className="note-time" title={formatTimestamp(annotation.createdAt)}>
                        {relativeTimeAgo(annotation.createdAt)}
                      </time>
                      {annotation.intent === 'review-comment' && annotation.submittedAt == null && annotation.archivedAt == null && (
                        <span className="review-comment-source">pending review</span>
                      )}
                    </div>
                    <div className="note-actions">
                      {canReply && editingId !== `reply:${annotation.id}` && (
                        <AnnotationIconButton
                          label="Reply"
                          onClick={() => startEditing(`reply:${annotation.id}`, '')}
                        >
                          <ReplyIcon />
                        </AnnotationIconButton>
                      )}
                      <SendAnnotationButton annotation={annotation} />
                      <CopyAnnotationButton
                        annotation={annotation}
                        onCopy={(item) => copyAnnotationForAgent(
                          session.id,
                          item,
                          session.annotations,
                          files,
                        )}
                      />
                      {annotation.source === 'user' && annotation.submittedAt == null && annotation.comment != null && !editing && (
                        <AnnotationIconButton
                          label="Edit comment"
                          onClick={() => startEditing(
                            annotation.id,
                            annotation.comment ?? '',
                            null,
                            annotation.intent,
                          )}
                        >
                          <EditIcon />
                        </AnnotationIconButton>
                      )}
                      <AnnotationIconButton
                        label={annotation.submittedAt != null
                          ? 'Submitted review comment'
                          : view === 'active' ? 'Archive' : 'Restore'}
                        disabled={busyId === annotation.id || (
                          view === 'archived' && annotation.submittedAt != null
                        )}
                        onClick={async () => {
                          setBusyId(annotation.id)
                          try {
                            await onSetArchived(annotation.id, view === 'active')
                          } finally {
                            setBusyId(null)
                          }
                        }}
                      >
                        {view === 'active' ? <ArchiveIcon /> : <RestoreIcon />}
                      </AnnotationIconButton>
                    </div>
                  </footer>
                  {editingId === `reply:${annotation.id}` && (
                    <CommentEditor
                      comment=""
                      quote={() => dictationQuote(files, annotation, [annotation, ...replies])}
                      value={drafts[`reply:${annotation.id}`]?.comment ?? ''}
                      onValueChange={(comment) => setDraftComment(`reply:${annotation.id}`, comment)}
                      onCancel={stopEditing}
                      onSave={async (comment) => {
                        await addAnnotation(session.id, {
                          filePath: annotation.filePath,
                          side: annotation.side,
                          startLine: annotation.startLine,
                          endSide: annotation.endSide ?? undefined,
                          endLine: annotation.endLine,
                          comment,
                          source: 'user',
                          replyToId: annotation.id,
                        })
                        await onReload()
                        stopEditing()
                      }}
                    />
                  )}
                  {replies.map((reply) => {
                    const replyEditing = editingId === reply.id
                    return (
                      <div key={reply.id} className={`note-reply ${reply.source}`}>
                        {replyEditing ? (
                          <CommentEditor
                            comment={reply.comment ?? ''}
                            quote={() => dictationQuote(files, annotation, [annotation, ...replies.filter(({ id }) => id !== reply.id)])}
                            value={drafts[reply.id]?.comment ?? reply.comment ?? ''}
                            onValueChange={(comment) => setDraftComment(reply.id, comment)}
                            caretOffset={caretOffset ?? undefined}
                            onCancel={stopEditing}
                            onSave={async (comment) => {
                              await onUpdateComment(reply.id, comment)
                              stopEditing()
                            }}
                          />
                        ) : (
                          <AnnotationBody
                            comment={reply.comment ?? ''}
                            onEdit={reply.source === 'user' && reply.submittedAt == null
                              ? (offset) => startEditing(reply.id, reply.comment ?? '', offset)
                              : undefined}
                          />
                        )}
                        <footer>
                          <div className="note-source">
                            <span className={`source ${reply.source}`}>{reply.source}</span>
                            <code>{reply.shortId}</code>
                            <time className="note-time" title={formatTimestamp(reply.createdAt)}>
                              {relativeTimeAgo(reply.createdAt)}
                            </time>
                          </div>
                          <div className="note-actions">
                            <SendAnnotationButton annotation={reply} />
                            <CopyAnnotationButton
                              annotation={reply}
                              onCopy={(item) => copyAnnotationForAgent(
                                session.id,
                                item,
                                session.annotations,
                                files,
                              )}
                            />
                            {reply.source === 'user' && reply.submittedAt == null && !replyEditing && (
                              <AnnotationIconButton
                                label="Edit comment"
                                onClick={() => startEditing(reply.id, reply.comment ?? '')}
                              >
                                <EditIcon />
                              </AnnotationIconButton>
                            )}
                            <AnnotationIconButton
                              label={view === 'active' ? 'Archive' : 'Restore'}
                              disabled={busyId === reply.id}
                              onClick={async () => {
                                setBusyId(reply.id)
                                try {
                                  await onSetArchived(reply.id, view === 'active')
                                } finally {
                                  setBusyId(null)
                                }
                              }}
                            >
                              {view === 'active' ? <ArchiveIcon /> : <RestoreIcon />}
                            </AnnotationIconButton>
                          </div>
                        </footer>
                      </div>
                    )
                  })}
                </article>
              )
                }
                return (
                  <div
                    key={virtualItem.key}
                    data-index={virtualItem.index}
                    ref={virtualizer.measureElement}
                    className="notes-virtual-item"
                    style={{ transform: `translateY(${virtualItem.start}px)` }}
                  >
                    {card}
                  </div>
                )
              })}
            </div>
          </div>
        )}
      </section>
    </aside>
  )
}

function CommentEditor({
  comment,
  intent,
  reviewCommentAvailable = false,
  autoFocus = true,
  caretOffset,
  value: controlledValue,
  intentValue,
  quote,
  onValueChange,
  onIntentChange,
  onCancel,
  onSave,
}: {
  comment: string
  intent?: AnnotationIntent
  reviewCommentAvailable?: boolean
  autoFocus?: boolean
  caretOffset?: number
  value?: string
  intentValue?: AnnotationIntent
  /** What the comment is about, for dictation. */
  quote?(): string
  onValueChange?(value: string): void
  onIntentChange?(intent: AnnotationIntent): void
  onCancel(): void
  onSave(comment: string, intent?: AnnotationIntent): Promise<void>
}) {
  const [localValue, setLocalValue] = useState(comment)
  const [localIntent, setLocalIntent] = useState<AnnotationIntent>(intent ?? 'annotation')
  const value = controlledValue ?? localValue
  const draftIntent = intentValue ?? localIntent
  const setValue = onValueChange ?? setLocalValue
  const setDraftIntent = onIntentChange ?? setLocalIntent
  const [busy, setBusy] = useState(false)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  useEditorFocus(textareaRef, { enabled: autoFocus, caretOffset })
  const save = async () => {
    if (busy || !value.trim()) return
    setBusy(true)
    try {
      await onSave(
        value.trim(),
        reviewCommentAvailable ? draftIntent : undefined,
      )
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="note-editor">
      <textarea
        ref={textareaRef}
        value={value}
        onChange={(event) => setValue(event.target.value)}
        onKeyDown={(event) => {
          if (!isTextareaSubmitEnter(event)) return
          event.preventDefault()
          void save()
        }}
      />
      <div>
        {reviewCommentAvailable && (
          <ReviewCommentToggle
            checked={draftIntent === 'review-comment'}
            disabled={busy}
            onCheckedChange={(checked) => {
              setDraftIntent(checked ? 'review-comment' : 'annotation')
            }}
          />
        )}
        <button disabled={busy} onClick={onCancel}>
          Cancel
        </button>
        <DictationButton input={textareaRef} onChange={setValue} disabled={busy} quote={quote} />
        <button
          disabled={busy || !value.trim()}
          onClick={() => void save()}
        >
          Save
        </button>
      </div>
    </div>
  )
}

function AnnotationBody({
  comment,
  onEdit,
}: {
  comment: string
  onEdit?(caretOffset: number): void
}) {
  // Comments render as Markdown without raw HTML, so code-like text such as `Array<T>` stays literal.
  // The edit caret offset is measured in rendered text, so it is approximate once Markdown syntax is hidden.
  return (
    <div
      className={`annotation-body${onEdit == null ? '' : ' is-editable'}`}
      onClick={onEdit == null ? undefined : (event) => {
        if ((event.target as Element).closest('a') != null) return
        if (hasNonCollapsedSelectionIn(event.currentTarget)) return
        onEdit(annotationEditCaretOffset(
          event.currentTarget,
          event.clientX,
          event.clientY,
          comment,
        ))
      }}
    >
      <Markdown
        remarkPlugins={[remarkGfm, remarkBreaks]}
        components={{
          a: ({ node: _node, ...props }) => <a {...props} target="_blank" rel="noreferrer" />,
          pre: MarkdownPre,
        }}
      >
        {comment}
      </Markdown>
    </div>
  )
}

/** Sends one of the reader's comments to the host's chat; absent where there is no chat. */
function SendAnnotationButton({ annotation }: { annotation: SessionAnnotation }) {
  return <SendCommentButton comment={annotation} onSend={(chat) => chat.send([annotation])} />
}

function SendCommentButton({ comment, onSend }: {
  comment: Pick<SessionAnnotation, 'source' | 'comment' | 'sentToChatAt'>
  onSend(chat: ChatSend): Promise<void>
}) {
  const chat = useChatSendContext()
  if (chat == null || comment.source !== 'user' || !comment.comment?.trim()) return null
  const sent = comment.sentToChatAt != null
  return (
    <AnnotationIconButton
      label={sent ? 'Sent to chat. Send again' : 'Send to chat'}
      className={sent ? 'is-sent' : undefined}
      disabled={chat.sending}
      onClick={() => void onSend(chat)}
    >
      <SendIcon />
    </AnnotationIconButton>
  )
}

function CopyAnnotationButton({
  annotation,
  onCopy,
}: {
  annotation: SessionAnnotation
  onCopy(annotation: SessionAnnotation): Promise<void>
}) {
  const [copied, setCopied] = useState(false)
  if (!annotation.comment?.trim()) return null
  return (
    <AnnotationIconButton
      label={copied ? 'Copied' : 'Copy comment'}
      onClick={async () => {
        await onCopy(annotation)
        setCopied(true)
        window.setTimeout(() => setCopied(false), 1600)
      }}
    >
      {copied ? <CheckIcon /> : <CopyIcon />}
    </AnnotationIconButton>
  )
}

function AnnotationIconButton({
  label,
  className,
  children,
  ...props
}: Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'aria-label' | 'title'> & {
  label: string
  children: ReactNode
}) {
  const trigger = (
    <button
      {...props}
      className={`annotation-action-button${className == null ? '' : ` ${className}`}`}
      aria-label={label}
    >
      {children}
    </button>
  )
  return (
    <Tooltip.Root>
      <Tooltip.Trigger render={trigger} />
      <HostPortal portal={Tooltip.Portal}>
        <Tooltip.Positioner className="tooltip-positioner" sideOffset={6}>
          <Tooltip.Popup className="tooltip-popup">{label}</Tooltip.Popup>
        </Tooltip.Positioner>
      </HostPortal>
    </Tooltip.Root>
  )
}

function ReviewCommentToggle({
  checked,
  disabled,
  onCheckedChange,
}: {
  checked: boolean
  disabled: boolean
  onCheckedChange(checked: boolean): void
}) {
  return (
    <Checkbox.Root
      className="review-comment-toggle"
      checked={checked}
      disabled={disabled}
      title="Include this comment when submitting the review"
      onCheckedChange={(next) => onCheckedChange(next === true)}
    >
      <span className="review-comment-checkbox">
        <Checkbox.Indicator><CheckIcon /></Checkbox.Indicator>
      </span>
      <span>Review comment</span>
    </Checkbox.Root>
  )
}

function InlineComposer({
  selection,
  files,
  onCancel,
  onSubmitted,
}: {
  selection: CodeViewLineSelection
  files: FileDiffMetadata[]
  onCancel(): void
  onSubmitted(): Promise<void>
}) {
  const [draft, setDraft] = useAtom(composerDraftAtom)
  const commentInput = useRef<HTMLTextAreaElement>(null)
  useEditorFocus(commentInput)
  const sessionId = useAtomValue(composerSessionIdAtom)
  const store = useStore()
  const reviewCommentAvailable = useAtomValue(reviewCommentAvailableAtom) &&
    annotationRangeFromSelection(selection).endSide == null

  const submit = async () => {
    if (sessionId == null || !draft.comment.trim()) return
    const range = annotationRangeFromSelection(selection)
    const effectiveIntent: AnnotationIntent =
      draft.intent === 'review-comment' &&
      reviewCommentAvailable &&
      range.endSide == null
        ? 'review-comment'
        : 'annotation'
    // The reader may move to another review or comment before this finishes; leave that one alone.
    const isShown = () => store.get(composerSelectionAtom) === selection
    setDraft((current) => ({ ...current, busy: true, error: null }))
    try {
      await addAnnotation(sessionId, {
        filePath: selection.id,
        ...range,
        comment: draft.comment.trim(),
        source: 'user',
        intent: effectiveIntent,
      })
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : String(caught)
      settleHeldDraft(sessionId, selection, message)
      if (isShown()) setDraft((current) => ({ ...current, busy: false, error: message }))
      return
    }
    settleHeldDraft(sessionId, selection, null)
    if (isShown()) await onSubmitted()
  }

  return (
    <section className="inline-composer">
      <div className="composer-heading">
        <span><CommentIcon /> {draft.intent === 'review-comment' && reviewCommentAvailable ? 'Add review comment' : 'Add annotation'}</span>
        <button onClick={onCancel} aria-label="Cancel selection">
          <CloseIcon />
        </button>
      </div>
      <textarea
        ref={commentInput}
        value={draft.comment}
        onChange={(event) => setDraft((current) => ({ ...current, comment: event.target.value }))}
        placeholder="What should the reviewer know?"
        onKeyDown={(event) => {
          if (!isTextareaSubmitEnter(event)) return
          event.preventDefault()
          void submit()
        }}
      />
      {draft.error != null && <div className="composer-error">{draft.error}</div>}
      <div className="composer-actions">
        {reviewCommentAvailable ? (
          <ReviewCommentToggle
            checked={draft.intent === 'review-comment'}
            disabled={draft.busy}
            onCheckedChange={(checked) => setDraft((current) => ({
              ...current,
              intent: checked ? 'review-comment' : 'annotation',
            }))}
          />
        ) : <span />}
        <div>
          <small>Enter · Shift Enter</small>
          <DictationButton input={commentInput} disabled={draft.busy}
            quote={() => dictationQuote(files, { filePath: selection.id, ...annotationRangeFromSelection(selection) })}
            onChange={comment => setDraft(current => ({ ...current, comment }))} />
          <button disabled={!draft.comment.trim() || draft.busy} onClick={() => void submit()}>
            {draft.intent === 'review-comment' && reviewCommentAvailable ? 'Add review comment' : 'Add annotation'}
          </button>
        </div>
      </div>
    </section>
  )
}

function InlineAnnotation({
  annotation,
  files,
  replies,
  interactive = true,
  onHover,
  onArchive,
  onUpdateComment,
  onCopy,
  onReply,
}: {
  annotation: SessionAnnotation
  files: FileDiffMetadata[]
  replies: SessionAnnotation[]
  interactive?: boolean
  onHover?(annotationId: string | null): void
  onArchive(annotationId: string): Promise<void>
  onUpdateComment(annotationId: string, comment: string, intent?: AnnotationIntent): Promise<void>
  onCopy(annotation: SessionAnnotation): Promise<void>
  onReply?(comment: string): Promise<void>
}) {
  const [ui, setUi] = useAtom(inlineAnnotationUiAtom(annotation.id))
  const overlayIds = useAtomValue(stickyOverlayIdsAtom)
  const spacer = !interactive && overlayIds.has(annotation.id)
  const live = interactive || !spacer
  const busyId = ui.busyId
  const editingId = ui.editingId
  const setBusyId = (busyId: string | null) => setUi((current) => ({ ...current, busyId }))
  const [caretOffset, setCaretOffset] = useState<number | null>(null)
  const openEditor = (
    editingId: string,
    draft: string,
    draftIntent: AnnotationIntent = 'annotation',
    nextCaretOffset: number | null = null,
  ) => {
    setCaretOffset(nextCaretOffset)
    setUi((current) => ({ ...current, editingId, draft, draftIntent }))
  }
  const closeEditor = () => {
    setCaretOffset(null)
    setUi((current) => ({ ...current, editingId: null, draft: '' }))
  }
  const reviewCommentAvailable = useAtomValue(reviewCommentAvailableAtom) &&
    annotation.endSide == null &&
    annotation.source === 'user' &&
    annotation.submittedAt == null
  const editing = editingId === annotation.id
  return (
    <div
      className={`inline-annotation ${annotation.source}${spacer ? ' is-spacer' : ''}`}
      data-annotation-id={annotation.id}
      inert={!live ? true : undefined}
      aria-hidden={!live ? true : undefined}
      onPointerEnter={() => live ? onHover?.(annotation.id) : undefined}
      onPointerLeave={() => live ? onHover?.(null) : undefined}
    >
      <div className="inline-source">
        <div>
          <span>{annotation.source === 'agent'
            ? 'Agent note'
            : annotation.submittedAt != null
              ? 'Submitted review comment'
              : annotation.intent === 'review-comment'
                ? 'Pending review comment'
                : 'Annotation'}</span>
          <time className="note-time" title={formatTimestamp(annotation.createdAt)}>
            {relativeTimeAgo(annotation.createdAt)}
          </time>
          <code>{lineLabel(annotation)}</code>
          <code>{annotation.shortId}</code>
        </div>
        <div>
          {onReply != null && editingId !== 'reply' && (
            <AnnotationIconButton
              label="Reply"
              onClick={() => openEditor('reply', '')}
            >
              <ReplyIcon />
            </AnnotationIconButton>
          )}
          <SendAnnotationButton annotation={annotation} />
          <CopyAnnotationButton annotation={annotation} onCopy={onCopy} />
          {annotation.source === 'user' && annotation.comment != null && !editing && (
            <AnnotationIconButton
              label="Edit comment"
              onClick={() => openEditor(annotation.id, annotation.comment ?? '', annotation.intent)}
            >
              <EditIcon />
            </AnnotationIconButton>
          )}
          <AnnotationIconButton
            label="Archive"
            disabled={busyId === annotation.id}
            onClick={async () => {
              setBusyId(annotation.id)
              try {
                await onArchive(annotation.id)
              } finally {
                setBusyId(null)
              }
            }}
          >
            <ArchiveIcon />
          </AnnotationIconButton>
        </div>
      </div>
      {editing ? (
        <CommentEditor
          comment={annotation.comment ?? ''}
          intent={annotation.intent}
          reviewCommentAvailable={reviewCommentAvailable}
          autoFocus={live}
          caretOffset={caretOffset ?? undefined}
          quote={() => dictationQuote(files, annotation, replies)}
          value={ui.draft}
          intentValue={ui.draftIntent}
          onValueChange={(draft) => setUi((current) => ({ ...current, draft }))}
          onIntentChange={(draftIntent) => setUi((current) => ({ ...current, draftIntent }))}
          onCancel={closeEditor}
          onSave={async (comment, intent) => {
            await onUpdateComment(annotation.id, comment, intent)
            closeEditor()
          }}
        />
      ) : annotation.comment != null ? (
        <AnnotationBody
          comment={annotation.comment}
          onEdit={annotation.source === 'user'
            ? (offset) => openEditor(annotation.id, annotation.comment ?? '', annotation.intent, offset)
            : undefined}
        />
      ) : null}
      {editingId === 'reply' && onReply != null && (
        <CommentEditor
          comment=""
          autoFocus={live}
          quote={() => dictationQuote(files, annotation, [annotation, ...replies])}
          value={ui.draft}
          onValueChange={(draft) => setUi((current) => ({ ...current, draft }))}
          onCancel={closeEditor}
          onSave={async (comment) => {
            await onReply(comment)
            closeEditor()
          }}
        />
      )}
      {replies.map((reply) => {
        const replyEditing = editingId === reply.id
        return (
          <div key={reply.id} className={`note-reply ${reply.source}`}>
            <div className="inline-source">
              <div>
                <span>Reply</span>
                <code>{reply.shortId}</code>
                <time className="note-time" title={formatTimestamp(reply.createdAt)}>
                  {relativeTimeAgo(reply.createdAt)}
                </time>
              </div>
              <div>
                <SendAnnotationButton annotation={reply} />
                <CopyAnnotationButton annotation={reply} onCopy={onCopy} />
                {reply.source === 'user' && reply.comment != null && !replyEditing && (
                  <AnnotationIconButton
                    label="Edit comment"
                    onClick={() => openEditor(reply.id, reply.comment ?? '')}
                  >
                    <EditIcon />
                  </AnnotationIconButton>
                )}
                <AnnotationIconButton
                  label="Archive"
                  disabled={busyId === reply.id}
                  onClick={async () => {
                    setBusyId(reply.id)
                    try {
                      await onArchive(reply.id)
                    } finally {
                      setBusyId(null)
                    }
                  }}
                >
                  <ArchiveIcon />
                </AnnotationIconButton>
              </div>
            </div>
            {replyEditing ? (
              <CommentEditor
                comment={reply.comment ?? ''}
                autoFocus={live}
                quote={() => dictationQuote(files, annotation, [annotation, ...replies.filter(({ id }) => id !== reply.id)])}
                caretOffset={caretOffset ?? undefined}
                value={ui.draft}
                onValueChange={(draft) => setUi((current) => ({ ...current, draft }))}
                onCancel={closeEditor}
                onSave={async (comment) => {
                  await onUpdateComment(reply.id, comment)
                  closeEditor()
                }}
              />
            ) : (
              <AnnotationBody
                comment={reply.comment ?? ''}
                onEdit={reply.source === 'user'
                  ? (offset) => openEditor(reply.id, reply.comment ?? '', 'annotation', offset)
                  : undefined}
              />
            )}
          </div>
        )
      })}
    </div>
  )
}

function LoadingScreen() {
  useDocumentChrome(APP_TITLE, 'default')
  return (
    <main className="loading-screen">
      <span>Δ</span>
      <div className="loading-line" />
      <p>Resolving change set</p>
    </main>
  )
}

function ErrorScreen({ message, onBack }: { message: string; onBack(): void }) {
  useDocumentChrome(formatDocumentTitle('Unavailable'), 'default')
  return (
    <main className="error-screen">
      <span>Session unavailable</span>
      <h1>{message}</h1>
      <button onClick={onBack}>Back to reviews</button>
    </main>
  )
}

function EmptyDiff({
  session,
  onOpenSession,
  onRefresh,
}: {
  session: ReviewSession
  onOpenSession(id: string): void
  onRefresh(): void
}) {
  const { repository, busyTarget, error, choose } = useLocalTargetSwitcher(
    session.repositoryRoot,
    session.target.kind !== 'pr',
    onOpenSession,
  )

  const targetGroups = localTargetGroups(repository)
  const alternatives: LocalTargetGroups = session.target.kind === 'pr'
    ? { branch: [], local: [] }
    : {
        branch: targetGroups.branch.filter(
          (option) => !reviewTargetsEqual(shownTarget(session), option.target),
        ),
        local: targetGroups.local.filter(
          (option) => !reviewTargetsEqual(shownTarget(session), option.target),
        ),
      }
  const hasAlternatives = alternatives.branch.length > 0 || alternatives.local.length > 0

  return (
    <div className="empty-diff">
      <span className="empty-glyph">∅</span>
      <h2>No changes in this range</h2>
      <p>The selected snapshots resolve to the same content.</p>
      {hasAlternatives && (
        <div className="empty-range-targets" aria-label="Other ranges">
          <strong>Try another range</strong>
          <div className="empty-range-grid">
            {(['branch', 'local'] as const).map((group) => (
              <section className="empty-range-group" key={group}>
                <strong>{group === 'branch' ? 'Branch' : 'Local'}</strong>
                <div>
                  {alternatives[group].map((option) => {
                    const selected =
                      busyTarget != null && reviewTargetsEqual(busyTarget, option.target)
                    return (
                      <button
                        key={`${option.target.kind}:${option.detail}`}
                        className="empty-range-option"
                        disabled={busyTarget != null}
                        onClick={() => void choose(option.target)}
                      >
                        <span>{option.label}</span>
                        <code>{option.detail}</code>
                        {selected && <RefreshIcon className="spinning" />}
                      </button>
                    )
                  })}
                </div>
              </section>
            ))}
          </div>
        </div>
      )}
      {error != null && <div className="menu-error">{error}</div>}
      <button className="empty-refresh" onClick={onRefresh}>Refresh current range</button>
    </div>
  )
}



function lineLabel(annotation: SessionAnnotation): string {
  const prefix = annotation.side === 'new' ? '+' : '−'
  if (annotation.endSide != null && annotation.endSide !== annotation.side) {
    const endPrefix = annotation.endSide === 'new' ? '+' : '−'
    return `${prefix}${annotation.startLine} → ${endPrefix}${annotation.endLine}`
  }
  return `${prefix}${annotation.startLine}${annotation.startLine === annotation.endLine ? '' : `–${annotation.endLine}`}`
}

function sendCommentsLabel(count: number): string {
  return count === 0 ? 'No unsent comments' : `Send ${count} comment${count === 1 ? '' : 's'} to chat`
}

async function copyAnnotationForAgent(
  sessionId: string,
  annotation: SessionAnnotation,
  allAnnotations: SessionAnnotation[],
  files: FileDiffMetadata[],
): Promise<void> {
  await writeClipboardText(
    await formatCommentsForAgent(sessionId, [], [annotation], allAnnotations, files),
  )
  showCopiedToast('Copied annotation')
}

function annotationRangeFromSelection(selection: CodeViewLineSelection): {
  side: DiffSide
  startLine: number
  endSide?: DiffSide
  endLine: number
} {
  const side = selectionSideToDiffSide(selection.range.side)
  const endSide = selectionSideToDiffSide(selection.range.endSide ?? selection.range.side)
  if (side !== endSide) {
    return {
      side,
      startLine: selection.range.start,
      endSide,
      endLine: selection.range.end,
    }
  }
  return {
    side,
    startLine: Math.min(selection.range.start, selection.range.end),
    endLine: Math.max(selection.range.start, selection.range.end),
  }
}

function selectionSideToDiffSide(side: 'deletions' | 'additions' | undefined): DiffSide {
  return side === 'deletions' ? 'old' : 'new'
}

function fileIdAtCodeViewScroll(
  viewer: { getTopForItem(id: string): number | null | undefined },
  items: readonly { id: string; collapsed?: boolean }[],
  scrollTop: number,
): string | null {
  let current: string | null = null
  let firstExpanded: string | null = null
  for (const item of items) {
    if (item.collapsed) continue
    firstExpanded ??= item.id
    const top = viewer.getTopForItem(item.id)
    if (top == null) continue
    if (top > scrollTop + 24) break
    current = item.id
  }
  return current ?? firstExpanded
}
function fileHeaderIdFromEvent(event: MouseEvent): string | null {
  const path = event.composedPath()
  const clickedHeader = path.some(
    (target) => target instanceof HTMLElement && target.hasAttribute('data-diffs-header'),
  )
  if (!clickedHeader) return null
  return fileIdFromEvent(event) ?? fileIdFromDiffsContainer(path)
}

function fileIdFromEvent(event: MouseEvent): string | null {
  return fileIdFromComposedPath(event.composedPath())
}

function fileIdAtClientPoint(root: Document | ShadowRoot, x: number, y: number): string | null {
  for (const node of root.elementsFromPoint(x, y)) {
    const path = composedAncestors(node)
    const fileId = fileIdFromComposedPath(path) ?? fileIdFromDiffsContainer(path)
    if (fileId != null) return fileId
  }
  return null
}

function annotationIdAtClientPoint(root: Document | ShadowRoot, x: number, y: number): string | null {
  for (const node of root.elementsFromPoint(x, y)) {
    const path = composedAncestors(node)
    const annotation = path.find(
      (target) => target instanceof HTMLElement && target.dataset.annotationId != null,
    )
    if (annotation instanceof HTMLElement) return annotation.dataset.annotationId ?? null
  }
  return null
}

function fileIdFromComposedPath(path: readonly EventTarget[]): string | null {
  const file = path.find(
    (target) => target instanceof HTMLElement && target.dataset.fileId != null,
  )
  return file instanceof HTMLElement ? file.dataset.fileId ?? null : null
}

function composedAncestors(start: Element): EventTarget[] {
  const path: EventTarget[] = []
  let node: EventTarget | null = start
  while (node instanceof Node) {
    path.push(node)
    if (node instanceof ShadowRoot) {
      node = node.host
      continue
    }
    const parent: Node | null = node.parentNode
    if (parent != null) {
      node = parent
      continue
    }
    break
  }
  return path
}

function fileChangeStats(file: FileDiffMetadata): FileChangeStats {
  const stats: FileChangeStats = { additions: 0, deletions: 0, modifications: 0 }
  for (const hunk of file.hunks) {
    for (const content of hunk.hunkContent) {
      if (content.type !== 'change') continue
      const modifications = Math.min(content.additions, content.deletions)
      stats.modifications += modifications
      stats.additions += content.additions - modifications
      stats.deletions += content.deletions - modifications
    }
  }
  return stats
}

function patchContentKey(patch: string): string {
  let hash = 2166136261
  for (let index = 0; index < patch.length; index += 1) {
    hash ^= patch.charCodeAt(index)
    hash = Math.imul(hash, 16777619)
  }
  return `${patch.length.toString(36)}:${(hash >>> 0).toString(36)}`
}

function storedOrderByAnnotation(): boolean {
  return readStoredValue('diff-review-order-by-annotation') === '1'
}

function storeOrderByAnnotation(orderByAnnotation: boolean): void {
  writeStoredValue('diff-review-order-by-annotation', orderByAnnotation ? '1' : null)
}

function storedDiffRenderer(): DiffRenderer {
  return readStoredValue('diff-review-renderer') === 'difftastic'
    ? 'difftastic'
    : 'pierre'
}

function storeDiffRenderer(renderer: DiffRenderer): void {
  writeStoredValue('diff-review-renderer', renderer === 'pierre' ? null : renderer)
}

function scheduleDifftasticScroll(
  root: HTMLElement | null,
  fileId: string,
  target?: { line: number; side: 'old' | 'new'; annotationId?: string },
): void {
  let frames = 0
  const tick = () => {
    if (scrollDifftasticTarget(root, fileId, target)) return
    if (++frames < 90) window.requestAnimationFrame(tick)
  }
  window.requestAnimationFrame(tick)
}

function revealFileHeaderInViewport(workspace: HTMLElement | null, filePath: string): void {
  const scroller = workspace?.querySelector('.diff-view')
  if (!(scroller instanceof HTMLElement)) return
  const header = fileHeaderInDiffView(scroller, filePath)
  if (header == null) return
  const scrollerRect = scroller.getBoundingClientRect()
  const headerRect = header.getBoundingClientRect()
  const inViewport = headerRect.bottom > scrollerRect.top + sectionBarHeight(scroller) && headerRect.top < scrollerRect.bottom
  if (inViewport) return
  header.scrollIntoView({ block: 'nearest', behavior: 'instant' })
}

function fileHeaderInDiffView(root: Element, filePath: string): HTMLElement | null {
  const article = root.querySelector<HTMLElement>(`article[data-file-id="${cssEscape(filePath)}"]`)
  if (article != null) {
    return article.querySelector<HTMLElement>('[data-diffs-header]') ?? article
  }
  const marked = root.querySelector<HTMLElement>(`[data-file-id="${cssEscape(filePath)}"]`)
  if (marked == null) return null
  return marked.closest<HTMLElement>('[data-diffs-header], header, diff-review-diffs') ?? marked
}

function cssEscape(value: string): string {
  return typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
    ? CSS.escape(value)
    : value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
}

const APP_TITLE = 'Diff Review'

function formatDocumentTitle(...parts: Array<string | null | undefined>): string {
  const labels: string[] = []
  const seen = new Set<string>()
  for (const part of parts) {
    const value = part?.trim()
    if (value == null || value === '' || seen.has(value) || value === APP_TITLE) continue
    seen.add(value)
    labels.push(value)
  }
  return labels.length === 0 ? APP_TITLE : `${labels.join(' · ')} · ${APP_TITLE}`
}

type FaviconVariant = 'default' | 'local' | 'pr'

const FAVICON_HREF: Record<FaviconVariant, string> = {
  default: '/favicon.svg',
  local: '/favicon.svg',
  pr: '/favicon-pr.svg',
}

function useDocumentChrome(title: string, variant: FaviconVariant) {
  const { embedded } = useHostEnvironment()
  useEffect(() => {
    // A hosted client never renames the host page or swaps its icon.
    if (embedded) return
    const previousTitle = document.title
    document.title = title
    const icon = document.querySelector<HTMLLinkElement>('link[rel="icon"]')
    const previousHref = icon?.getAttribute('href')
    if (icon != null) icon.href = FAVICON_HREF[variant]
    return () => {
      document.title = previousTitle
      if (icon != null && previousHref != null) icon.href = previousHref
    }
  }, [embedded, title, variant])
}

function compactPath(filePath: string): string {
  const parts = filePath.split('/')
  return parts.length <= 2 ? filePath : `…/${parts.slice(-2).join('/')}`
}

function repositoryNameFromPath(repositoryPath: string): string {
  return repositoryPath.replace(/\/$/, '').split('/').at(-1) || repositoryPath
}

function titleCase(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1).toLowerCase()
}

function checkStatusLabel(status: PullRequestSummary['checkStatus']): string {
  switch (status) {
    case 'none':
      return 'No checks'
    case 'unknown':
      return 'Unknown'
    case 'pending':
      return 'Pending'
    case 'pass':
      return 'Passing'
    case 'fail':
      return 'Failing'
  }
}

function activityLabel(activity: PullRequestActivity): string {
  if (activity.kind === 'comment') return 'Commented'
  if (activity.kind === 'review-comment') return 'Review comment'
  if (activity.kind === 'review') return titleCase(activity.state.replaceAll('_', ' '))
  return titleCase(activity.event.replaceAll('_', ' '))
}


function minimizedCommentLabel(reason: MinimizedCommentReason): string {
  return `Hidden as ${reason.replaceAll('-', ' ')}`
}

type TimelineActivity = Extract<PullRequestActivity, { kind: 'timeline' }>

function timelineActivityIcon(activity: TimelineActivity): ReactNode {
  switch (activity.event) {
    case 'labeled':
    case 'unlabeled':
      return <TagIcon />
    case 'committed':
      return <CommitIcon />
    case 'cross-referenced':
    case 'cross_referenced':
      return activity.source?.kind === 'issue' ? <IssueIcon /> : <PullRequestIcon />
    case 'merged':
      return <MergeIcon />
    case 'closed':
      return <CloseIcon />
    case 'reopened':
    case 'head_ref_restored':
      return <RestoreIcon />
    case 'ready_for_review':
      return <CircleCheck />
    case 'convert_to_draft':
    case 'renamed':
      return <EditIcon />
    case 'review_requested':
    case 'assigned':
      return <UserPlusIcon />
    case 'review_request_removed':
    case 'unassigned':
      return <UserMinusIcon />
    case 'deployed':
    case 'deployment_environment_changed':
      return <DeployIcon />
    case 'milestoned':
    case 'demilestoned':
      return <FlagIcon />
    case 'locked':
      return <LockIcon />
    case 'unlocked':
      return <UnlockIcon />
    case 'head_ref_deleted':
      return <ArchiveIcon />
    case 'head_ref_force_pushed':
      return <RefreshIcon />
    default:
      return <PullRequestIcon />
  }
}

function timelineActivityText(
  activity: TimelineActivity,
  onNavigate: (activity: PullRequestActivity) => void,
): ReactNode {
  const actor = activity.author?.login
  const prefix = actor == null ? null : <strong>{actor}</strong>
  switch (activity.event) {
    case 'labeled':
      return <>{prefix} added label <code>{activity.label ?? 'unknown'}</code></>
    case 'unlabeled':
      return <>{prefix} removed label <code>{activity.label ?? 'unknown'}</code></>
    case 'committed': {
      const shortOid = activity.commitId?.slice(0, 7) ?? 'changes'
      const commitLabel = activity.commitId == null
        ? <code>{shortOid}</code>
        : (
            <button
              className="pr-timeline-commit"
              type="button"
              onClick={() => onNavigate(activity)}
            >
              <code>{shortOid}</code>
            </button>
          )
      return <>{prefix} committed {commitLabel}{activity.subject == null ? null : ` · ${activity.subject}`}</>
    }
    case 'cross-referenced':
    case 'cross_referenced':
      return <>{prefix} referenced {timelineSourceText(activity.source)}</>
    case 'merged':
      return <>{prefix} merged this pull request</>
    case 'closed':
      return <>{prefix} closed this pull request</>
    case 'reopened':
      return <>{prefix} reopened this pull request</>
    case 'ready_for_review':
      return <>{prefix} marked this pull request ready for review</>
    case 'convert_to_draft':
      return <>{prefix} converted this pull request to draft</>
    case 'review_requested':
      return <>{prefix} requested a review from <strong>{activity.subject ?? 'a reviewer'}</strong></>
    case 'review_request_removed':
      return <>{prefix} removed the review request for <strong>{activity.subject ?? 'a reviewer'}</strong></>
    case 'assigned':
      return <>{prefix} assigned <strong>{activity.subject ?? 'a contributor'}</strong></>
    case 'unassigned':
      return <>{prefix} unassigned <strong>{activity.subject ?? 'a contributor'}</strong></>
    case 'renamed':
      return <>{prefix} renamed <code>{activity.previousTitle ?? 'the pull request'}</code> to <code>{activity.currentTitle ?? 'a new title'}</code></>
    default:
      return <>{prefix} {activity.event.replaceAll('_', ' ')}</>
  }
}

function timelineSourceText(source: Extract<PullRequestActivity, { kind: 'timeline' }>['source']): ReactNode {
  if (source == null) return 'another issue'
  const kind = source.kind === 'pull-request' ? 'pull request' : 'issue'
  const label = source.repository == null ? `#${source.number}` : `${source.repository}#${source.number}`
  const copy = (
    <>
      {kind} <code>{label}</code>
      {source.title === '' ? null : ` · ${source.title}`}
    </>
  )
  return source.url == null
    ? copy
    : <a href={source.url} target="_blank" rel="noreferrer">{copy}</a>
}

function reviewTimelineText(state: string): string {
  switch (state.toUpperCase()) {
    case 'APPROVED':
      return 'approved these changes'
    case 'CHANGES_REQUESTED':
      return 'requested changes'
    case 'DISMISSED':
      return 'had a review dismissed'
    default:
      return 'reviewed these changes'
  }
}

function capitalize(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1)
}

function useThemePreference(): {
  preference: ThemePreference
  resolved: ResolvedTheme
  setPreference(theme: ThemePreference): void
} {
  const [preference, setPreference] = useState<ThemePreference>(() => {
    const stored = readStoredValue('diff-review-theme')
    return stored === 'light' || stored === 'dark' ? stored : 'system'
  })
  const [systemTheme, setSystemTheme] = useState<ResolvedTheme>(() =>
    window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light',
  )
  const resolved = preference === 'system' ? systemTheme : preference

  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    const update = () => setSystemTheme(media.matches ? 'dark' : 'light')
    update()
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [])

  const { themeElement } = useHostEnvironment()
  useEffect(() => {
    themeElement.dataset.theme = resolved
    themeElement.style.colorScheme = resolved
    writeStoredValue('diff-review-theme', preference === 'system' ? null : preference)
  }, [preference, resolved, themeElement])

  return { preference, resolved, setPreference }
}
