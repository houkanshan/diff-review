import { randomBytes } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import type {
  AddAnnotationInput,
  AddGlobalCommentInput,
  AnnotationIntent,
  CommitSummary,
  JevFileOrder,
  PiReviewRun,
  PullRequestRevision,
  ReviewSession,
  ReviewTarget,
  SessionAnnotation,
  SessionGlobalComment,
  SessionSection,
  SentToChatInput,
  SetSectionInput,
} from '../shared/types.js'
import { sessionUsesFullCommitRange } from '../shared/types.js'
import type { ResolvedReview } from './git.js'
import { AppError } from './errors.js'

interface SessionRow {
  id: string
  number: number
  repository_root: string
  repository_name: string
  target_json: string
  target_label: string
  git_command: string
  patch: string
  resolved_json: string
  available_commits_json: string
  selected_commit_start: string | null
  selected_commit_end: string | null
  global_comment: string | null
  global_comment_source: 'user' | 'agent' | null
  global_comment_archived_at: string | null
  agent_global_comment: string | null
  agent_global_comment_archived_at: string | null
  viewed_files_json: string
  ignore_whitespace: number
  revision_base_oid: string | null
  revision_head_oid: string | null
  jev_file_order_json: string | null
  created_at: string
  updated_at: string
}

interface SectionRow {
  prefix: string
  session_id: string
  body: string
  sort_order: number
  created_at: string
  updated_at: string
}

interface AnnotationRow {
  review_number: number
  section_prefix: string | null
  id: string
  short_id: string
  session_id: string
  file_path: string
  side: 'old' | 'new'
  start_line: number
  end_side: 'old' | 'new' | null
  end_line: number
  comment: string | null
  importance: number | null
  source: 'user' | 'agent'
  intent: 'annotation' | 'review-comment'
  reply_to_id: string | null
  archived_at: string | null
  submitted_at: string | null
  viewed_at: string | null
  sent_to_chat_at: string | null
  created_at: string
  updated_at: string
}

interface GlobalCommentRow {
  id: string
  session_id: string
  comment: string
  source: 'user' | 'agent'
  archived_at: string | null
  sent_to_chat_at: string | null
  created_at: string
  updated_at: string
}

interface PiReviewRunRow {
  id: string
  session_id: string
  worktree_path: string
  pi_session_dir: string
  pi_session_id: string
  pi_session_path: string | null
  backend: PiReviewRun['backend']
  monitor_session_id: string | null
  worktree_head: string | null
  state: PiReviewRun['state']
  active_pid: number | null
  keep: number
  error: string | null
  started_at: string
  completed_at: string | null
  last_used_at: string
  cleanup_eligible_at: string
  cleaned_at: string | null
}

const SELECT_ANNOTATIONS = `SELECT annotations.*, sessions.number AS review_number
  FROM annotations JOIN sessions ON sessions.id = annotations.session_id`

export class ReviewStore {
  private readonly database: DatabaseSync
  private readonly databasePath: string

  constructor(databasePath = defaultDatabasePath()) {
    this.databasePath = databasePath
    mkdirSync(path.dirname(databasePath), { recursive: true })
    this.database = new DatabaseSync(databasePath)
    this.database.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;')
    this.database.exec(`
      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY,
        number INTEGER,
        repository_root TEXT NOT NULL,
        repository_name TEXT NOT NULL,
        target_json TEXT NOT NULL,
        target_label TEXT NOT NULL,
        git_command TEXT NOT NULL,
        patch TEXT NOT NULL,
        resolved_json TEXT NOT NULL,
        available_commits_json TEXT NOT NULL,
        selected_commit_start TEXT,
        selected_commit_end TEXT,
        global_comment TEXT,
        global_comment_source TEXT CHECK(global_comment_source IN ('user', 'agent')),
        global_comment_archived_at TEXT,
        agent_global_comment TEXT,
        agent_global_comment_archived_at TEXT,
        viewed_files_json TEXT NOT NULL DEFAULT '[]',
        ignore_whitespace INTEGER NOT NULL DEFAULT 0,
        revision_base_oid TEXT,
        revision_head_oid TEXT,
        jev_file_order_json TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS annotations (
        id TEXT PRIMARY KEY,
        short_id TEXT,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        file_path TEXT NOT NULL,
        side TEXT NOT NULL CHECK(side IN ('old', 'new')),
        start_line INTEGER NOT NULL,
        end_side TEXT CHECK(end_side IN ('old', 'new')),
        end_line INTEGER NOT NULL,
        comment TEXT,
        importance REAL,
        source TEXT NOT NULL CHECK(source IN ('user', 'agent')),
        intent TEXT NOT NULL DEFAULT 'annotation' CHECK(intent IN ('annotation', 'review-comment')),
        reply_to_id TEXT REFERENCES annotations(id) ON DELETE CASCADE,
        archived_at TEXT,
        submitted_at TEXT,
        viewed_at TEXT,
        sent_to_chat_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS sections (
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        prefix TEXT NOT NULL,
        body TEXT NOT NULL,
        sort_order REAL NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (session_id, prefix)
      );

      CREATE TABLE IF NOT EXISTS annotation_counters (
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        prefix TEXT NOT NULL,
        number INTEGER NOT NULL,
        PRIMARY KEY (session_id, prefix)
      );

      CREATE TABLE IF NOT EXISTS pi_review_runs (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        worktree_path TEXT NOT NULL,
        pi_session_dir TEXT NOT NULL,
        pi_session_id TEXT NOT NULL,
        pi_session_path TEXT,
        backend TEXT NOT NULL DEFAULT 'rpc',
        monitor_session_id TEXT,
        worktree_head TEXT,
        state TEXT NOT NULL CHECK(state IN (
          'creating', 'running', 'completed', 'failed', 'interrupted',
          'cleaning', 'cleanup-blocked', 'cleaned'
        )),
        active_pid INTEGER,
        keep INTEGER NOT NULL DEFAULT 0,
        error TEXT,
        started_at TEXT NOT NULL,
        completed_at TEXT,
        last_used_at TEXT NOT NULL,
        cleanup_eligible_at TEXT NOT NULL,
        cleaned_at TEXT
      );

      CREATE TABLE IF NOT EXISTS global_comments (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        comment TEXT NOT NULL,
        source TEXT NOT NULL CHECK(source IN ('user', 'agent')),
        archived_at TEXT,
        sent_to_chat_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS annotations_session_id ON annotations(session_id);
      CREATE INDEX IF NOT EXISTS global_comments_session_id ON global_comments(session_id);
      CREATE INDEX IF NOT EXISTS sessions_repository_root ON sessions(repository_root);
      CREATE INDEX IF NOT EXISTS pi_review_runs_session_latest
        ON pi_review_runs(session_id, started_at DESC);
      CREATE INDEX IF NOT EXISTS pi_review_runs_cleanup
        ON pi_review_runs(keep, state, cleanup_eligible_at);
    `)
    this.migrateSessionsTable()
    this.migrateAnnotationsTable()
    this.migrateGlobalCommentsTable()
    this.migratePiReviewRunsTable()
  }

  get dataDirectory(): string {
    return path.dirname(this.databasePath)
  }

  createSession(
    repositoryRoot: string,
    repositoryName: string,
    target: ReviewTarget,
    resolved: ResolvedReview,
    ignoreWhitespace: boolean,
  ): ReviewSession {
    const id = createId('drs')
    const now = new Date().toISOString()
    const start = resolved.commits.at(0)?.oid ?? null
    const end = resolved.commits.at(-1)?.oid ?? null
    const revision = revisionFromResolved(resolved)
    this.database
      .prepare(`
        INSERT INTO sessions (
          id, repository_root, repository_name, target_json, target_label,
          git_command, patch, resolved_json, available_commits_json,
          selected_commit_start, selected_commit_end, ignore_whitespace, revision_base_oid,
          revision_head_oid, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        id,
        repositoryRoot,
        repositoryName,
        JSON.stringify(target),
        resolved.label,
        resolved.gitCommand,
        resolved.patch,
        JSON.stringify(withoutPatch(resolved)),
        JSON.stringify(resolved.commits),
        start,
        end,
        Number(ignoreWhitespace),
        revision?.baseOid ?? null,
        revision?.headOid ?? null,
        now,
        now,
      )
    return this.getSession(id)
  }

  listSessions(repositoryRoot?: string): ReviewSession[] {
    const rows = repositoryRoot
      ? (this.database
          .prepare('SELECT * FROM sessions WHERE repository_root = ? ORDER BY updated_at DESC')
          .all(repositoryRoot) as unknown as SessionRow[])
      : (this.database
          .prepare('SELECT * FROM sessions ORDER BY updated_at DESC LIMIT 50')
          .all() as unknown as SessionRow[])
    return rows.map((row) => this.sessionFromRow(row))
  }

  findPullRequestRevision(
    repositoryRoot: string,
    number: number,
    baseOid: string,
    headOid: string,
  ): ReviewSession | null {
    return this.findRevisionSession(repositoryRoot, baseOid, headOid, (target) => (
      target.kind === 'pr' && target.number === number
    ))
  }

  findPullRequestHeadRevision(
    repositoryRoot: string,
    number: number,
    headOid: string,
  ): ReviewSession | null {
    const rows = this.database
      .prepare(`
        SELECT * FROM sessions
        WHERE repository_root = ? AND revision_head_oid = ?
        ORDER BY updated_at DESC
      `)
      .all(repositoryRoot, headOid) as unknown as SessionRow[]
    const row = rows.find((candidate) => {
      const target = JSON.parse(candidate.target_json) as ReviewTarget
      return target.kind === 'pr' && target.number === number
    })
    return row == null ? null : this.sessionFromRow(row)
  }

  /** The checkout's newest branch review, unless it shows only some of its commits. */
  findBranchReview(repositoryRoot: string): ReviewSession | null {
    const row = this.database
      .prepare(`
        SELECT * FROM sessions
        WHERE repository_root = ? AND target_json = ?
        ORDER BY number DESC LIMIT 1
      `)
      .get(repositoryRoot, JSON.stringify({ kind: 'branch-worktree' } satisfies ReviewTarget)) as unknown as SessionRow | undefined
    const session = row == null ? null : this.sessionFromRow(row)
    return session != null && sessionUsesFullCommitRange(session) ? session : null
  }

  findLocalRevision(
    repositoryRoot: string,
    baseOid: string,
    headOid: string,
  ): ReviewSession | null {
    return this.findRevisionSession(repositoryRoot, baseOid, headOid, (target) => (
      target.kind === 'range'
    ))
  }

  private findRevisionSession(
    repositoryRoot: string,
    baseOid: string,
    headOid: string,
    match: (target: ReviewTarget) => boolean,
  ): ReviewSession | null {
    const rows = this.database
      .prepare(`
        SELECT * FROM sessions
        WHERE repository_root = ? AND revision_base_oid = ? AND revision_head_oid = ?
        ORDER BY updated_at DESC
      `)
      .all(repositoryRoot, baseOid, headOid) as unknown as SessionRow[]
    const row = rows.find((candidate) => match(JSON.parse(candidate.target_json) as ReviewTarget))
    return row == null ? null : this.sessionFromRow(row)
  }

  listPullRequestRevisions(repositoryRoot: string, number: number): PullRequestRevision[] {
    const rows = this.database
      .prepare(`
        SELECT * FROM sessions
        WHERE repository_root = ? AND revision_base_oid IS NOT NULL AND revision_head_oid IS NOT NULL
        ORDER BY created_at DESC
      `)
      .all(repositoryRoot) as unknown as SessionRow[]
    const revisions = new Map<string, PullRequestRevision>()
    for (const row of rows) {
      const target = JSON.parse(row.target_json) as ReviewTarget
      if (target.kind !== 'pr' || target.number !== number) continue
      const baseOid = row.revision_base_oid
      const headOid = row.revision_head_oid
      if (baseOid == null || headOid == null) continue
      const key = `${baseOid}:${headOid}`
      const candidate = {
        sessionId: row.id,
        baseOid,
        headOid,
        annotationCount: this.annotationsForSession(row.id).length,
        createdAt: row.created_at,
      }
      const existing = revisions.get(key)
      if (existing == null || candidate.annotationCount > existing.annotationCount) {
        revisions.set(key, candidate)
      }
    }
    return [...revisions.values()]
  }

  findSession(id: string): ReviewSession | null {
    const row = this.database
      .prepare('SELECT * FROM sessions WHERE id = ?')
      .get(id) as unknown as SessionRow | undefined
    return row == null ? null : this.sessionFromRow(row)
  }

  getSession(id: string): ReviewSession {
    const session = this.findSession(id)
    if (session == null) throw new AppError('SESSION_NOT_FOUND', `Review session not found: ${id}`, 404)
    return session
  }

  /**
   * Deletes reviews last updated or used before `cutoff` that hold nothing but a saved diff.
   * The newest review always stays: new numbers continue from the highest one, so
   * deleting it would let a later review reuse a number that chat markers refer to.
   */
  deleteUnusedSessions(cutoff: string): number {
    return Number(this.database
      .prepare(`
        DELETE FROM sessions
        WHERE MAX(updated_at, COALESCE(last_used_at, '')) < ?
          AND number < (SELECT MAX(number) FROM sessions)
          AND COALESCE(global_comment, '') = '' AND COALESCE(agent_global_comment, '') = ''
          AND NOT EXISTS (SELECT 1 FROM annotations WHERE session_id = sessions.id)
          AND NOT EXISTS (SELECT 1 FROM global_comments WHERE session_id = sessions.id)
          AND NOT EXISTS (SELECT 1 FROM sections WHERE session_id = sessions.id)
          AND NOT EXISTS (SELECT 1 FROM pi_review_runs WHERE session_id = sessions.id)
      `)
      .run(cutoff).changes)
  }

  createPiReviewRun(
    sessionId: string,
    worktreePath: string,
    piSessionDir: string,
    piSessionId: string,
    cleanupEligibleAt: string,
    backend: PiReviewRun['backend'] = 'rpc',
  ): PiReviewRun {
    this.getSession(sessionId)
    const id = createId('pir')
    const now = new Date().toISOString()
    this.database
      .prepare(`
        INSERT INTO pi_review_runs (
          id, session_id, worktree_path, pi_session_dir, pi_session_id, pi_session_path, backend,
          state, active_pid, keep, error, started_at, completed_at, last_used_at,
          cleanup_eligible_at, cleaned_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        id,
        sessionId,
        worktreePath,
        piSessionDir,
        piSessionId,
        null,
        backend,
        'creating',
        null,
        0,
        null,
        now,
        null,
        now,
        cleanupEligibleAt,
        null,
      )
    return this.getPiReviewRun(id)!
  }

  getPiReviewRun(runId: string): PiReviewRun | null {
    const row = this.database
      .prepare('SELECT * FROM pi_review_runs WHERE id = ?')
      .get(runId) as unknown as PiReviewRunRow | undefined
    return row == null ? null : piReviewRunFromRow(row)
  }

  latestPiReviewRun(sessionId: string): PiReviewRun | null {
    const row = this.database
      .prepare(`
        SELECT * FROM pi_review_runs
        WHERE session_id = ?
        ORDER BY started_at DESC, rowid DESC
        LIMIT 1
      `)
      .get(sessionId) as unknown as PiReviewRunRow | undefined
    return row == null ? null : piReviewRunFromRow(row)
  }

  latestPiReviewRunForChat(sessionId: string): PiReviewRun | null {
    const ids = this.chatSessionIds(sessionId)
    if (ids.length === 0) return null
    if (ids.length === 1) return this.latestPiReviewRun(ids[0]!)
    const placeholders = ids.map(() => '?').join(', ')
    const row = this.database
      .prepare(`
        SELECT * FROM pi_review_runs
        WHERE session_id IN (${placeholders})
        ORDER BY started_at DESC, rowid DESC
        LIMIT 1
      `)
      .get(...ids) as unknown as PiReviewRunRow | undefined
    return row == null ? null : piReviewRunFromRow(row)
  }

  chatSessionIds(sessionId: string): string[] {
    const session = this.getSession(sessionId)
    if (session.target.kind !== 'pr') return [sessionId]
    const pullRequestNumber = session.target.number
    const rows = this.database
      .prepare('SELECT id, target_json FROM sessions WHERE repository_root = ?')
      .all(session.repositoryRoot) as Array<{ id: string; target_json: string }>
    return rows.flatMap((row) => {
      const target = JSON.parse(row.target_json) as ReviewTarget
      return target.kind === 'pr' && target.number === pullRequestNumber ? [row.id] : []
    })
  }

  listPiReviewRunsEligibleForCleanup(now: string): PiReviewRun[] {
    const rows = this.database
      .prepare(`
        SELECT * FROM pi_review_runs
        WHERE keep = 0
          AND state IN ('completed', 'failed', 'interrupted', 'cleaning', 'cleanup-blocked')
          AND cleanup_eligible_at <= ?
        ORDER BY cleanup_eligible_at ASC
      `)
      .all(now) as unknown as PiReviewRunRow[]
    return rows.map(piReviewRunFromRow)
  }

  listActivePiReviewRuns(): PiReviewRun[] {
    const rows = this.database
      .prepare("SELECT * FROM pi_review_runs WHERE state IN ('creating', 'running')")
      .all() as unknown as PiReviewRunRow[]
    return rows.map(piReviewRunFromRow)
  }

  claimPiReviewRunForCleanup(runId: string): PiReviewRun | null {
    const result = this.database
      .prepare(`
        UPDATE pi_review_runs
        SET state = 'cleaning', error = NULL
        WHERE id = ?
          AND keep = 0
          AND active_pid IS NULL
          AND state IN ('completed', 'failed', 'interrupted', 'cleaning', 'cleanup-blocked')
      `)
      .run(runId)
    return result.changes === 0 ? null : this.getPiReviewRun(runId)
  }

  updatePiReviewRun(
    runId: string,
    patch: Partial<
      Pick<
        PiReviewRun,
        | 'piSessionPath'
        | 'backend'
        | 'monitorSessionId'
        | 'worktreeHead'
        | 'state'
        | 'activePid'
        | 'keep'
        | 'error'
        | 'completedAt'
        | 'lastUsedAt'
        | 'cleanupEligibleAt'
        | 'cleanedAt'
      >
    >,
  ): PiReviewRun {
    const fields: string[] = []
    const values: (string | number | null)[] = []
    const add = (key: keyof typeof patch, column: string, value: string | number | null): void => {
      if (!(key in patch)) return
      fields.push(`${column} = ?`)
      values.push(value)
    }
    add('piSessionPath', 'pi_session_path', patch.piSessionPath ?? null)
    if (patch.backend != null) add('backend', 'backend', patch.backend)
    add('monitorSessionId', 'monitor_session_id', patch.monitorSessionId ?? null)
    add('worktreeHead', 'worktree_head', patch.worktreeHead ?? null)
    add('state', 'state', patch.state ?? null)
    add('activePid', 'active_pid', patch.activePid ?? null)
    add('keep', 'keep', patch.keep == null ? null : Number(patch.keep))
    add('error', 'error', patch.error ?? null)
    add('completedAt', 'completed_at', patch.completedAt ?? null)
    add('lastUsedAt', 'last_used_at', patch.lastUsedAt ?? null)
    add('cleanupEligibleAt', 'cleanup_eligible_at', patch.cleanupEligibleAt ?? null)
    add('cleanedAt', 'cleaned_at', patch.cleanedAt ?? null)

    if (fields.length === 0) {
      const run = this.getPiReviewRun(runId)
      if (run == null) throw piReviewRunNotFound(runId)
      return run
    }
    const result = this.database
      .prepare(`UPDATE pi_review_runs SET ${fields.join(', ')} WHERE id = ?`)
      .run(...values, runId)
    if (result.changes === 0) throw piReviewRunNotFound(runId)
    return this.getPiReviewRun(runId)!
  }

  getResolvedReview(id: string): ResolvedReview {
    const row = this.database
      .prepare('SELECT resolved_json, patch FROM sessions WHERE id = ?')
      .get(id) as unknown as { resolved_json: string; patch: string } | undefined
    if (row == null) throw new AppError('SESSION_NOT_FOUND', `Review session not found: ${id}`, 404)
    return { ...(JSON.parse(row.resolved_json) as Omit<ResolvedReview, 'patch'>), patch: row.patch }
  }

  updateResolvedReview(
    id: string,
    resolved: ResolvedReview,
    selectedStart: string | null,
    selectedEnd: string | null,
    availableCommits?: CommitSummary[],
    ignoreWhitespace?: boolean,
  ): ReviewSession {
    const now = new Date().toISOString()
    const result = this.database
      .prepare(`
        UPDATE sessions
        SET target_label = ?, git_command = ?, patch = ?, resolved_json = ?,
            available_commits_json = COALESCE(?, available_commits_json),
            selected_commit_start = ?, selected_commit_end = ?,
            ignore_whitespace = COALESCE(?, ignore_whitespace), updated_at = ?
        WHERE id = ?
      `)
      .run(
        resolved.label,
        resolved.gitCommand,
        resolved.patch,
        JSON.stringify(withoutPatch(resolved)),
        availableCommits == null ? null : JSON.stringify(availableCommits),
        selectedStart,
        selectedEnd,
        ignoreWhitespace == null ? null : Number(ignoreWhitespace),
        now,
        id,
      )
    if (result.changes === 0) {
      throw new AppError('SESSION_NOT_FOUND', `Review session not found: ${id}`, 404)
    }
    return this.getSession(id)
  }

  listSections(sessionId: string): SessionSection[] {
    if (this.database.prepare('SELECT id FROM sessions WHERE id = ?').get(sessionId) == null) {
      throw new AppError('SESSION_NOT_FOUND', `Session not found: ${sessionId}`, 404)
    }
    const rows = this.database.prepare(
      'SELECT * FROM sections WHERE session_id = ? ORDER BY sort_order, created_at, rowid',
    ).all(sessionId) as unknown as SectionRow[]
    return rows.map((row) => ({
      prefix: row.prefix, sessionId: row.session_id, body: row.body,
      order: row.sort_order, createdAt: row.created_at, updatedAt: row.updated_at,
    }))
  }

  setSection(sessionId: string, prefix: string, input: SetSectionInput): SessionSection {
    if (!/^[A-Z][A-Z0-9]{1,11}$/.test(prefix)) {
      throw new AppError('INVALID_INPUT', 'prefix must be 2–12 uppercase letters or digits and start with a letter')
    }
    if (input.body !== undefined && (typeof input.body !== 'string' || !input.body.trim())) {
      throw new AppError('INVALID_INPUT', 'body must not be empty')
    }
    if (input.order !== undefined && !Number.isFinite(input.order)) {
      throw new AppError('INVALID_INPUT', 'order must be a finite number')
    }
    this.database.exec('BEGIN IMMEDIATE')
    try {
      const sections = this.listSections(sessionId)
      const existing = sections.find((section) => section.prefix === prefix)
      if (existing == null && input.body === undefined) {
        throw new AppError('INVALID_INPUT', 'body is required when creating a section')
      }
      const order = input.order ?? existing?.order
        ?? (sections.length === 0 ? 10 : Math.max(...sections.map((section) => section.order)) + 10)
      if (!Number.isFinite(order)) throw new AppError('INVALID_INPUT', 'default order must be finite')
      const now = new Date().toISOString()
      this.database.prepare(`
        INSERT INTO sections (session_id, prefix, body, sort_order, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(session_id, prefix) DO UPDATE SET
          body = excluded.body, sort_order = excluded.sort_order, updated_at = excluded.updated_at
      `).run(sessionId, prefix, input.body ?? existing!.body, order, now, now)
      this.database.exec('COMMIT')
    } catch (error) {
      this.database.exec('ROLLBACK')
      throw error
    }
    return this.listSections(sessionId).find((section) => section.prefix === prefix)!
  }

  updateAgentAnnotationBody(sessionId: string, shortId: string, body: string): SessionAnnotation {
    if (!body.trim()) throw new AppError('INVALID_INPUT', 'body must not be empty')
    const existing = this.getSession(sessionId).annotations.find((annotation) => annotation.shortId === shortId)
    if (existing == null || existing.source !== 'agent' || existing.replyToId != null) {
      throw new AppError('ANNOTATION_NOT_EDITABLE', `Agent annotation not found: ${shortId}`, 404)
    }
    this.database.prepare('UPDATE annotations SET comment = ?, updated_at = ? WHERE id = ?')
      .run(body, new Date().toISOString(), existing.id)
    return this.getAnnotation(existing.id)
  }

  addAnnotation(sessionId: string, input: AddAnnotationInput): SessionAnnotation {
    if (Object.hasOwn(input, 'importance')) throw new AppError('INVALID_INPUT', 'importance is no longer writable')
    this.getSession(sessionId)
    if (input.sectionPrefix != null) {
      if (input.source !== 'agent' || input.replyToId != null) {
        throw new AppError('INVALID_INPUT', 'Only top-level agent annotations can belong to a section')
      }
      if (!this.listSections(sessionId).some((section) => section.prefix === input.sectionPrefix)) {
        throw new AppError('SECTION_NOT_FOUND', `Section not found: ${input.sectionPrefix}`, 404)
      }
      if (input.shortIdPrefix != null && input.shortIdPrefix !== input.sectionPrefix) {
        throw new AppError('INVALID_INPUT', 'shortIdPrefix must match sectionPrefix')
      }
    }
    const parent = input.replyToId == null ? null : this.getAnnotation(input.replyToId)
    if (parent != null && parent.sessionId !== sessionId) {
      throw new AppError('ANNOTATION_NOT_FOUND', `Annotation not found: ${input.replyToId}`, 404)
    }
    if (parent != null && (parent.source !== 'agent' || parent.replyToId != null)) {
      throw new AppError(
        'INVALID_ANNOTATION_REPLY',
        'Replies can only be added to a top-level agent annotation',
      )
    }
    if (parent != null && input.source !== 'user') {
      throw new AppError('INVALID_ANNOTATION_REPLY', 'Only user replies to agent annotations are supported')
    }
    if (parent != null && (input.comment == null || input.comment.trim() === '')) {
      throw new AppError('INVALID_ANNOTATION_REPLY', 'A reply must include a comment')
    }
    const prefix = input.sectionPrefix ?? input.shortIdPrefix ?? 'ANNO'
    if (!/^[A-Z][A-Z0-9]{1,11}$/.test(prefix) || (input.source !== 'agent' && input.shortIdPrefix != null)) {
      throw new AppError('INVALID_INPUT', 'shortIdPrefix must be 2–12 uppercase letters or digits, start with a letter, and be set only for agent annotations')
    }
    const id = createId('ann')
    const now = new Date().toISOString()
    this.database.exec('BEGIN IMMEDIATE')
    try {
      // Include legacy padded IDs in the high-water mark; deleted numbers remain in the counter.
      const ids = this.database.prepare('SELECT short_id FROM annotations WHERE session_id = ?')
        .all(sessionId) as Array<{ short_id: string }>
      const largest = ids.reduce((max, row) => {
        const match = new RegExp(`^${prefix}-(\\d+)$`).exec(row.short_id)
        return match == null ? max : Math.max(max, Number(match[1]))
      }, 0)
      const counter = this.database.prepare(`
        INSERT INTO annotation_counters (session_id, prefix, number) VALUES (?, ?, ?)
        ON CONFLICT(session_id, prefix) DO UPDATE SET number = MAX(number, excluded.number - 1) + 1
        RETURNING number
      `).get(sessionId, prefix, largest + 1) as { number: number }
      const suffix = input.sectionPrefix == null ? String(counter.number).padStart(2, '0') : String(counter.number)
      const shortId = `${prefix}-${suffix}`
      this.database
        .prepare(`
          INSERT INTO annotations (
            id, short_id, section_prefix, session_id, file_path, side, start_line, end_side, end_line,
            comment, importance, source, intent, reply_to_id, archived_at, submitted_at, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `)
        .run(
          id,
          shortId,
          input.sectionPrefix ?? null,
          sessionId,
          parent?.filePath ?? input.filePath,
          parent?.side ?? input.side,
          parent?.startLine ?? input.startLine,
          parent?.endSide ?? input.endSide ?? null,
          parent?.endLine ?? input.endLine,
          input.comment ?? null,
          null,
          input.source,
          parent == null && input.source === 'user' ? input.intent ?? 'annotation' : 'annotation',
          parent?.id ?? null,
          null,
          null,
          now,
          now,
        )
      this.database.exec('COMMIT')
    } catch (error) {
      this.database.exec('ROLLBACK')
      throw error
    }
    return this.getAnnotation(id)
  }

  setAnnotationViewed(
    sessionId: string,
    annotationId: string,
    viewed: boolean,
  ): ReviewSession {
    const now = new Date().toISOString()
    const result = this.database
      .prepare(`
        UPDATE annotations
        SET viewed_at = ?, updated_at = ?
        WHERE id = ? AND session_id = ?
      `)
      .run(viewed ? now : null, now, annotationId, sessionId)
    if (result.changes === 0) {
      throw new AppError('ANNOTATION_NOT_FOUND', `Annotation not found: ${annotationId}`, 404)
    }
    return this.getSession(sessionId)
  }

  setAnnotationArchived(
    sessionId: string,
    annotationId: string,
    archived: boolean,
  ): SessionAnnotation {
    const now = new Date().toISOString()
    const result = this.database
      .prepare(`
        UPDATE annotations
        SET archived_at = ?, updated_at = ?
        WHERE id = ? AND session_id = ? AND (? = 1 OR submitted_at IS NULL)
      `)
      .run(archived ? now : null, now, annotationId, sessionId, Number(archived))
    if (result.changes === 0) {
      throw new AppError('ANNOTATION_NOT_FOUND', `Annotation not found: ${annotationId}`, 404)
    }
    return this.getAnnotation(annotationId)
  }

  markAnnotationsSubmitted(sessionId: string, annotationIds: string[]): void {
    this.getSession(sessionId)
    if (annotationIds.length === 0) return
    const now = new Date().toISOString()
    const placeholders = annotationIds.map(() => '?').join(', ')
    this.database
      .prepare(`
        UPDATE annotations
        SET submitted_at = ?, archived_at = ?, updated_at = ?
        WHERE session_id = ? AND id IN (${placeholders})
          AND source = 'user' AND intent = 'review-comment' AND submitted_at IS NULL
      `)
      .run(now, now, now, sessionId, ...annotationIds)
  }

  updateAnnotationComment(
    sessionId: string,
    annotationId: string,
    comment: string,
    intent?: AnnotationIntent,
  ): SessionAnnotation {
    const result = this.database
      .prepare(`
        UPDATE annotations
        SET sent_to_chat_at = CASE WHEN comment = ? THEN sent_to_chat_at END,
            comment = ?, intent = COALESCE(?, intent), updated_at = ?
        WHERE id = ? AND session_id = ? AND source = 'user' AND submitted_at IS NULL
      `)
      .run(comment, comment, intent ?? null, new Date().toISOString(), annotationId, sessionId)
    if (result.changes === 0) {
      throw new AppError(
        'ANNOTATION_NOT_EDITABLE',
        `User annotation not found: ${annotationId}`,
        404,
      )
    }
    return this.getAnnotation(annotationId)
  }

  /** Resolves `<shortId>@<review number>`; undefined when it is malformed or names nothing. */
  findMarkedAnnotation(marker: string): SessionAnnotation | undefined {
    const match = /^([A-Z][A-Z0-9]{1,11}-\d+)@([1-9]\d{0,14})$/.exec(marker)
    if (match == null) return undefined
    const row = this.database
      .prepare(`${SELECT_ANNOTATIONS} WHERE sessions.number = ? AND annotations.short_id = ?`)
      .get(Number(match[2]), match[1]!) as unknown as AnnotationRow | undefined
    return row == null ? undefined : annotationFromRow(row)
  }

  markSentToChat(sessionId: string, input: SentToChatInput): ReviewSession {
    this.getSession(sessionId)
    const now = new Date().toISOString()
    for (const [table, items] of [
      ['annotations', input.annotations],
      ['global_comments', input.globalComments],
    ] as const) {
      const update = this.database.prepare(`
        UPDATE ${table} SET sent_to_chat_at = ?
        WHERE session_id = ? AND id = ? AND comment = ? AND source = 'user'
      `)
      for (const item of items) update.run(now, sessionId, item.id, item.comment)
    }
    return this.getSession(sessionId)
  }

  archiveAllAnnotations(sessionId: string): ReviewSession {
    this.getSession(sessionId)
    const now = new Date().toISOString()
    this.database
      .prepare(`
        UPDATE annotations
        SET archived_at = ?, updated_at = ?
        WHERE session_id = ? AND archived_at IS NULL
      `)
      .run(now, now, sessionId)
    this.database
      .prepare(`
        UPDATE global_comments
        SET archived_at = ?, updated_at = ?
        WHERE session_id = ? AND archived_at IS NULL
      `)
      .run(now, now, sessionId)
    return this.getSession(sessionId)
  }

  setFileViewed(sessionId: string, filePath: string, viewed: boolean): ReviewSession {
    const session = this.getSession(sessionId)
    const viewedFiles = new Set(session.viewedFiles)
    if (viewed) viewedFiles.add(filePath)
    else viewedFiles.delete(filePath)
    this.database
      .prepare('UPDATE sessions SET viewed_files_json = ? WHERE id = ?')
      .run(JSON.stringify([...viewedFiles]), sessionId)
    this.markUsed(sessionId)
    return this.getSession(sessionId)
  }

  setJevFileOrder(sessionId: string, order: JevFileOrder): ReviewSession {
    this.getSession(sessionId)
    const now = new Date().toISOString()
    this.database
      .prepare('UPDATE sessions SET jev_file_order_json = ?, updated_at = ? WHERE id = ?')
      .run(JSON.stringify(order), now, sessionId)
    return this.getSession(sessionId)
  }

  addGlobalComment(sessionId: string, input: AddGlobalCommentInput): SessionGlobalComment {
    this.getSession(sessionId)
    const id = createId('glc')
    const now = new Date().toISOString()
    this.database
      .prepare(`
        INSERT INTO global_comments (id, session_id, comment, source, archived_at, created_at, updated_at)
        VALUES (?, ?, ?, ?, NULL, ?, ?)
      `)
      .run(id, sessionId, input.comment, input.source, now, now)
    return this.getGlobalComment(id)
  }

  updateGlobalComment(sessionId: string, commentId: string, comment: string): SessionGlobalComment {
    const result = this.database
      .prepare(`
        UPDATE global_comments
        SET sent_to_chat_at = CASE WHEN comment = ? THEN sent_to_chat_at END,
            comment = ?, updated_at = ?
        WHERE id = ? AND session_id = ? AND source = 'user'
      `)
      .run(comment, comment, new Date().toISOString(), commentId, sessionId)
    if (result.changes === 0) {
      throw new AppError(
        'GLOBAL_COMMENT_NOT_EDITABLE',
        `User global comment not found: ${commentId}`,
        404,
      )
    }
    return this.getGlobalComment(commentId)
  }

  setGlobalCommentArchived(
    sessionId: string,
    commentId: string,
    archived: boolean,
  ): SessionGlobalComment {
    const now = new Date().toISOString()
    const result = this.database
      .prepare(`
        UPDATE global_comments
        SET archived_at = ?, updated_at = ?
        WHERE id = ? AND session_id = ?
      `)
      .run(archived ? now : null, now, commentId, sessionId)
    if (result.changes === 0) {
      throw new AppError('GLOBAL_COMMENT_NOT_FOUND', `Global comment not found: ${commentId}`, 404)
    }
    return this.getGlobalComment(commentId)
  }

  deleteAnnotation(sessionId: string, annotationId: string): void {
    const result = this.database
      .prepare('DELETE FROM annotations WHERE id = ? AND session_id = ?')
      .run(annotationId, sessionId)
    if (result.changes === 0) {
      throw new AppError('ANNOTATION_NOT_FOUND', `Annotation not found: ${annotationId}`, 404)
    }
    this.markUsed(sessionId)
  }

  /** Postpones automatic deletion. `updated_at` stays as is: clients key cached diffs by it. */
  private markUsed(sessionId: string): void {
    this.database
      .prepare('UPDATE sessions SET last_used_at = ? WHERE id = ?')
      .run(new Date().toISOString(), sessionId)
  }

  private getAnnotation(id: string): SessionAnnotation {
    const row = this.database
      .prepare(`${SELECT_ANNOTATIONS} WHERE annotations.id = ?`)
      .get(id) as unknown as AnnotationRow | undefined
    if (row == null) throw new AppError('ANNOTATION_NOT_FOUND', `Annotation not found: ${id}`, 404)
    return annotationFromRow(row)
  }

  private annotationsForSession(sessionId: string): SessionAnnotation[] {
    const rows = this.database
      .prepare(`${SELECT_ANNOTATIONS} WHERE annotations.session_id = ?
        ORDER BY annotations.created_at ASC, annotations.rowid ASC`)
      .all(sessionId) as unknown as AnnotationRow[]
    return rows.map(annotationFromRow)
  }

  private getGlobalComment(id: string): SessionGlobalComment {
    const row = this.database
      .prepare('SELECT * FROM global_comments WHERE id = ?')
      .get(id) as unknown as GlobalCommentRow | undefined
    if (row == null) throw new AppError('GLOBAL_COMMENT_NOT_FOUND', `Global comment not found: ${id}`, 404)
    return globalCommentFromRow(row)
  }

  private globalCommentsForSession(sessionId: string): SessionGlobalComment[] {
    const rows = this.database
      .prepare('SELECT * FROM global_comments WHERE session_id = ? ORDER BY created_at ASC')
      .all(sessionId) as unknown as GlobalCommentRow[]
    return rows.map(globalCommentFromRow)
  }

  private migratePiReviewRunsTable(): void {
    const columns = this.database
      .prepare('PRAGMA table_info(pi_review_runs)')
      .all() as unknown as { name: string }[]
    if (!columns.some((column) => column.name === 'backend')) {
      this.database.exec("ALTER TABLE pi_review_runs ADD COLUMN backend TEXT NOT NULL DEFAULT 'rpc'")
    }
    if (!columns.some((column) => column.name === 'monitor_session_id')) {
      this.database.exec('ALTER TABLE pi_review_runs ADD COLUMN monitor_session_id TEXT')
    }
    if (!columns.some((column) => column.name === 'worktree_head')) {
      this.database.exec('ALTER TABLE pi_review_runs ADD COLUMN worktree_head TEXT')
    }
  }

  private migrateSessionsTable(): void {
    const columns = this.database
      .prepare('PRAGMA table_info(sessions)')
      .all() as unknown as { name: string }[]
    if (!columns.some((column) => column.name === 'available_commits_json')) {
      this.database.exec(
        "ALTER TABLE sessions ADD COLUMN available_commits_json TEXT NOT NULL DEFAULT '[]'",
      )
      const rows = this.database
        .prepare('SELECT id, resolved_json FROM sessions')
        .all() as unknown as { id: string; resolved_json: string }[]
      const update = this.database.prepare(
        'UPDATE sessions SET available_commits_json = ? WHERE id = ?',
      )
      for (const row of rows) {
        const resolved = JSON.parse(row.resolved_json) as Partial<ResolvedReview>
        update.run(JSON.stringify(resolved.commits ?? []), row.id)
      }
    }
    if (!columns.some((column) => column.name === 'viewed_files_json')) {
      this.database.exec(
        "ALTER TABLE sessions ADD COLUMN viewed_files_json TEXT NOT NULL DEFAULT '[]'",
      )
    }
    if (!columns.some((column) => column.name === 'ignore_whitespace')) {
      this.database.exec(
        'ALTER TABLE sessions ADD COLUMN ignore_whitespace INTEGER NOT NULL DEFAULT 0',
      )
    }
    if (!columns.some((column) => column.name === 'global_comment')) {
      this.database.exec('ALTER TABLE sessions ADD COLUMN global_comment TEXT')
    }
    if (!columns.some((column) => column.name === 'global_comment_source')) {
      this.database.exec(
        "ALTER TABLE sessions ADD COLUMN global_comment_source TEXT CHECK(global_comment_source IN ('user', 'agent'))",
      )
      this.database.exec(
        "UPDATE sessions SET global_comment_source = 'user' WHERE global_comment IS NOT NULL",
      )
    }
    if (!columns.some((column) => column.name === 'last_used_at')) {
      this.database.exec('ALTER TABLE sessions ADD COLUMN last_used_at TEXT')
    }
    if (!columns.some((column) => column.name === 'global_comment_archived_at')) {
      this.database.exec('ALTER TABLE sessions ADD COLUMN global_comment_archived_at TEXT')
    }
    if (!columns.some((column) => column.name === 'agent_global_comment')) {
      this.database.exec('ALTER TABLE sessions ADD COLUMN agent_global_comment TEXT')
      this.database.exec('ALTER TABLE sessions ADD COLUMN agent_global_comment_archived_at TEXT')
      this.database.exec(`
        UPDATE sessions
        SET agent_global_comment = global_comment,
            agent_global_comment_archived_at = global_comment_archived_at,
            global_comment = NULL,
            global_comment_archived_at = NULL
        WHERE global_comment_source = 'agent'
      `)
    }
    if (!columns.some((column) => column.name === 'revision_base_oid')) {
      this.database.exec('ALTER TABLE sessions ADD COLUMN revision_base_oid TEXT')
    }
    if (!columns.some((column) => column.name === 'revision_head_oid')) {
      this.database.exec('ALTER TABLE sessions ADD COLUMN revision_head_oid TEXT')
    }
    if (!columns.some((column) => column.name === 'jev_file_order_json')) {
      this.database.exec('ALTER TABLE sessions ADD COLUMN jev_file_order_json TEXT')
    }
    if (!columns.some((column) => column.name === 'number')) {
      this.database.exec('ALTER TABLE sessions ADD COLUMN number INTEGER')
    }
    // The trigger numbers every new session, including one inserted by an older daemon that is
    // still running on this database and does not know the column.
    this.database.exec(`
      BEGIN IMMEDIATE;
      UPDATE sessions SET number = numbered.number FROM (
        SELECT id, ROW_NUMBER() OVER (ORDER BY created_at, rowid)
          + (SELECT COALESCE(MAX(number), 0) FROM sessions) AS number
        FROM sessions WHERE number IS NULL
      ) AS numbered WHERE sessions.id = numbered.id;
      CREATE UNIQUE INDEX IF NOT EXISTS sessions_number ON sessions(number);
      CREATE TRIGGER IF NOT EXISTS sessions_assign_number AFTER INSERT ON sessions WHEN NEW.number IS NULL
      BEGIN
        UPDATE sessions SET number = (SELECT COALESCE(MAX(number), 0) + 1 FROM sessions) WHERE id = NEW.id;
      END;
      COMMIT;
    `)
    const rows = this.database
      .prepare(`
        SELECT id, target_json, resolved_json, revision_base_oid, revision_head_oid
        FROM sessions
        WHERE revision_base_oid IS NULL OR revision_head_oid IS NULL
      `)
      .all() as unknown as Pick<
        SessionRow,
        'id' | 'target_json' | 'resolved_json' | 'revision_base_oid' | 'revision_head_oid'
      >[]
    const updateRevision = this.database.prepare(
      'UPDATE sessions SET revision_base_oid = ?, revision_head_oid = ? WHERE id = ?',
    )
    for (const row of rows) {
      const revision = revisionFromResolved(JSON.parse(row.resolved_json) as ResolvedReview)
      if (revision != null) updateRevision.run(revision.baseOid, revision.headOid, row.id)
    }
  }

  private migrateAnnotationsTable(): void {
    const columns = this.database
      .prepare('PRAGMA table_info(annotations)')
      .all() as unknown as { name: string }[]
    if (!columns.some((column) => column.name === 'section_prefix')) {
      this.database.exec('ALTER TABLE annotations ADD COLUMN section_prefix TEXT')
    }
    if (!columns.some((column) => column.name === 'end_side')) {
      this.database.exec(
        "ALTER TABLE annotations ADD COLUMN end_side TEXT CHECK(end_side IN ('old', 'new'))",
      )
    }
    if (!columns.some((column) => column.name === 'archived_at')) {
      this.database.exec('ALTER TABLE annotations ADD COLUMN archived_at TEXT')
    }
    if (!columns.some((column) => column.name === 'intent')) {
      this.database.exec(
        "ALTER TABLE annotations ADD COLUMN intent TEXT NOT NULL DEFAULT 'annotation' CHECK(intent IN ('annotation', 'review-comment'))",
      )
    }
    if (!columns.some((column) => column.name === 'submitted_at')) {
      this.database.exec('ALTER TABLE annotations ADD COLUMN submitted_at TEXT')
    }
    if (!columns.some((column) => column.name === 'viewed_at')) {
      this.database.exec('ALTER TABLE annotations ADD COLUMN viewed_at TEXT')
    }
    if (!columns.some((column) => column.name === 'sent_to_chat_at')) {
      this.database.exec('ALTER TABLE annotations ADD COLUMN sent_to_chat_at TEXT')
    }
    if (!columns.some((column) => column.name === 'reply_to_id')) {
      this.database.exec(
        'ALTER TABLE annotations ADD COLUMN reply_to_id TEXT REFERENCES annotations(id) ON DELETE CASCADE',
      )
    }
    if (!columns.some((column) => column.name === 'short_id')) {
      this.database.exec('ALTER TABLE annotations ADD COLUMN short_id TEXT')
    }
    this.database.exec('BEGIN IMMEDIATE')
    try {
      const missing = this.database.prepare(`
        SELECT id, session_id FROM annotations WHERE short_id IS NULL ORDER BY session_id, created_at, rowid
      `).all() as Array<{ id: string; session_id: string }>
      const next = this.database.prepare(`
        INSERT INTO annotation_counters (session_id, prefix, number) VALUES (?, 'ANNO', 1)
        ON CONFLICT(session_id, prefix) DO UPDATE SET number = number + 1
        RETURNING number
      `)
      const update = this.database.prepare('UPDATE annotations SET short_id = ? WHERE id = ?')
      for (const row of missing) {
        const counter = next.get(row.session_id) as { number: number }
        update.run(`ANNO-${String(counter.number).padStart(2, '0')}`, row.id)
      }
      this.database.exec(`CREATE UNIQUE INDEX IF NOT EXISTS annotations_session_short_id
        ON annotations(session_id, short_id)`)
      this.database.exec('COMMIT')
    } catch (error) {
      this.database.exec('ROLLBACK')
      throw error
    }
  }

  private migrateGlobalCommentsTable(): void {
    const columns = this.database
      .prepare('PRAGMA table_info(global_comments)')
      .all() as unknown as { name: string }[]
    if (!columns.some((column) => column.name === 'sent_to_chat_at')) {
      this.database.exec('ALTER TABLE global_comments ADD COLUMN sent_to_chat_at TEXT')
    }
    const sessions = this.database
      .prepare(`
        SELECT id, global_comment, global_comment_source, global_comment_archived_at,
               agent_global_comment, agent_global_comment_archived_at, created_at, updated_at
        FROM sessions
        WHERE (global_comment IS NOT NULL OR agent_global_comment IS NOT NULL)
          AND NOT EXISTS (SELECT 1 FROM global_comments WHERE session_id = sessions.id)
      `)
      .all() as unknown as Array<{
        id: string
        global_comment: string | null
        global_comment_source: 'user' | 'agent' | null
        global_comment_archived_at: string | null
        agent_global_comment: string | null
        agent_global_comment_archived_at: string | null
        created_at: string
        updated_at: string
      }>
    const insert = this.database.prepare(`
      INSERT INTO global_comments (id, session_id, comment, source, archived_at, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `)
    for (const session of sessions) {
      if (session.global_comment != null) {
        insert.run(
          createId('glc'),
          session.id,
          session.global_comment,
          session.global_comment_source === 'agent' ? 'agent' : 'user',
          session.global_comment_archived_at,
          session.created_at,
          session.updated_at,
        )
      }
      if (session.agent_global_comment != null) {
        insert.run(
          createId('glc'),
          session.id,
          session.agent_global_comment,
          'agent',
          session.agent_global_comment_archived_at,
          session.created_at,
          session.updated_at,
        )
      }
    }
  }

  private sessionFromRow(row: SessionRow): ReviewSession {
    const resolved = JSON.parse(row.resolved_json) as Omit<ResolvedReview, 'patch'>
    return {
      id: row.id,
      number: row.number,
      repositoryRoot: row.repository_root,
      repositoryName: row.repository_name,
      target: JSON.parse(row.target_json) as ReviewTarget,
      effectiveTarget: resolved.effectiveTarget ?? JSON.parse(row.target_json) as ReviewTarget,
      targetLabel: row.target_label,
      gitCommand: row.git_command,
      patch: row.patch,
      commits: JSON.parse(row.available_commits_json) as ReviewSession['commits'],
      selectedCommitStart: row.selected_commit_start,
      selectedCommitEnd: row.selected_commit_end,
      sections: this.listSections(row.id),
      annotations: this.annotationsForSession(row.id),
      globalComments: this.globalCommentsForSession(row.id),
      viewedFiles: JSON.parse(row.viewed_files_json) as string[],
      ignoreWhitespace: row.ignore_whitespace === 1,
      revisionBaseOid: row.revision_base_oid,
      revisionHeadOid: row.revision_head_oid,
      unstagedPaths: Array.isArray(resolved.unstagedPaths) ? resolved.unstagedPaths : null,
      jevFileOrder: parseJevFileOrder(row.jev_file_order_json),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }
  }
}

function parseJevFileOrder(value: string | null | undefined): JevFileOrder | null {
  if (value == null || value === '') return null
  try {
    const parsed = JSON.parse(value) as Partial<JevFileOrder>
    if (!Array.isArray(parsed.paths) || parsed.paths.some((path) => typeof path !== 'string')) {
      return null
    }
    if (typeof parsed.fingerprint !== 'string' || parsed.fingerprint.length === 0) return null
    if (typeof parsed.createdAt !== 'string' || parsed.createdAt.length === 0) return null
    return {
      paths: parsed.paths,
      fingerprint: parsed.fingerprint,
      createdAt: parsed.createdAt,
    }
  } catch {
    return null
  }
}

function piReviewRunFromRow(row: PiReviewRunRow): PiReviewRun {
  return {
    id: row.id,
    sessionId: row.session_id,
    worktreePath: row.worktree_path,
    piSessionDir: row.pi_session_dir,
    piSessionId: row.pi_session_id,
    piSessionPath: row.pi_session_path,
    backend: row.backend,
    monitorSessionId: row.monitor_session_id,
    worktreeHead: row.worktree_head,
    state: row.state,
    activePid: row.active_pid,
    keep: row.keep === 1,
    error: row.error,
    startedAt: row.started_at,
    completedAt: row.completed_at,
    lastUsedAt: row.last_used_at,
    cleanupEligibleAt: row.cleanup_eligible_at,
    cleanedAt: row.cleaned_at,
  }
}

function piReviewRunNotFound(runId: string): AppError {
  return new AppError('PI_REVIEW_RUN_NOT_FOUND', `Pi review run not found: ${runId}`, 404)
}

function annotationFromRow(row: AnnotationRow): SessionAnnotation {
  return {
    id: row.id,
    shortId: row.short_id,
    marker: `${row.short_id}@${row.review_number}`,
    sectionPrefix: row.section_prefix,
    sessionId: row.session_id,
    filePath: row.file_path,
    side: row.side,
    startLine: row.start_line,
    endSide: row.end_side,
    endLine: row.end_line,
    comment: row.comment,
    importance: row.importance,
    source: row.source,
    intent: row.intent,
    replyToId: row.reply_to_id,
    archivedAt: row.archived_at,
    submittedAt: row.submitted_at,
    viewedAt: row.viewed_at,
    sentToChatAt: row.sent_to_chat_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function globalCommentFromRow(row: GlobalCommentRow): SessionGlobalComment {
  return {
    id: row.id,
    sessionId: row.session_id,
    comment: row.comment,
    source: row.source,
    archivedAt: row.archived_at,
    sentToChatAt: row.sent_to_chat_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function withoutPatch(resolved: ResolvedReview): Omit<ResolvedReview, 'patch'> {
  const { patch: _, ...rest } = resolved
  return rest
}

function revisionFromResolved(
  resolved: Pick<ResolvedReview, 'oldSnapshot' | 'newSnapshot'>,
): { baseOid: string; headOid: string } | null {
  if (resolved.oldSnapshot.kind !== 'commit' || resolved.newSnapshot.kind !== 'commit') return null
  return { baseOid: resolved.oldSnapshot.id, headOid: resolved.newSnapshot.id }
}

function createId(prefix: string): string {
  return `${prefix}_${randomBytes(6).toString('hex')}`
}

function defaultDatabasePath(): string {
  const dataDirectory =
    process.env.DIFF_REVIEW_DATA_DIR ?? path.join(homedir(), '.diff-review')
  return path.join(dataDirectory, 'reviews.db')
}
