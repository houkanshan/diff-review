#!/usr/bin/env node

import { spawn } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import type {
  ApiErrorShape,
  MarkedAnnotation,
  ReviewSession,
  ReviewTarget,
  SessionAnnotation,
  SessionGlobalComment,
  SessionSection,
} from '../shared/types.js'
import { browserOrigin, configuredToken } from './auth.js'
import { daemonClientUrl, serveDaemon } from './daemon.js'
import { loadEnvFiles } from './env.js'
import { AppError, errorMessage } from './errors.js'
import { findPackageRoot } from './packageRoot.js'
import {
  formatServiceStatus,
  parseServiceCommand,
  runService,
  startService,
} from './service.js'

loadEnvFiles()

const API_URL = daemonClientUrl()

void main().catch((error: unknown) => {
  console.error(`diff-review: ${errorMessage(error)}`)
  process.exitCode = 1
})

async function main(): Promise<void> {
  const args = process.argv.slice(2)
  if (args[0] === 'daemon' && args[1] === 'serve') {
    await serveDaemon()
    return
  }

  if (args[0] === 'service') {
    if (wantsHelp(args.slice(1))) {
      printHelp()
      return
    }
    const command = parseServiceCommand(args[1])
    if (command == null) {
      throw new AppError('INVALID_ARGUMENTS', 'Usage: diff-review service status|start|restart|stop')
    }
    const status = await runService(command, fileURLToPath(import.meta.url))
    console.log(formatServiceStatus(status))
    if (status.state === 'unhealthy') process.exitCode = 1
    return
  }

  if (args[0] === 'session' && args[1] === 'create') {
    const result = await createSession(args.slice(2))
    printSession(result.session, result.json, result.url)
    return
  }

  if (args[0] === 'setup-skill') {
    setupSkill()
    return
  }

  if (args[0] === 'section' || args[0] === 'annotation') {
    if (wantsHelp(args.slice(1))) { printHelp(); return }
    await runNarrativeCommand(args[0], args.slice(1))
    return
  }

  if (args[0] === 'annotate') {
    if (wantsHelp(args.slice(1))) {
      printHelp()
      return
    }
    await ensureDaemon()
    const result = await addAnnotation(args.slice(1))
    if (result.json) console.log(JSON.stringify(result.payload, null, 2))
    else if (result.kind === 'global') console.log(`Added global comment ${result.payload.id}`)
    else console.log(`Added annotation [${result.payload.marker}] (${result.payload.id})`)
    return
  }

  if (args[0] === '--help' || args[0] === '-h' || args[0] === 'help') {
    printHelp()
    return
  }

  const result = await createSession(args)
  printSession(result.session, result.json, result.url)
  await openBrowser(result.url)
}

function setupSkill(): void {
  const packageRoot = findPackageRoot(path.dirname(fileURLToPath(import.meta.url)))
  const source = packageRoot == null
    ? null
    : path.join(packageRoot, 'skills', 'explain-diff', 'SKILL.md')
  if (source == null || !existsSync(source)) {
    throw new AppError('SKILL_NOT_FOUND', 'The bundled explain-diff skill could not be found')
  }

  const destinationDirectory = path.join(homedir(), '.agents', 'skills', 'explain-diff')
  const destination = path.join(destinationDirectory, 'SKILL.md')
  mkdirSync(destinationDirectory, { recursive: true })
  copyFileSync(source, destination)
  console.log(`Installed explain-diff skill to ${destination}`)
}

function browserUrlBase(): string {
  if (!process.env.DIFF_REVIEW_PUBLIC_ORIGIN) return API_URL
  let origin: string
  try {
    origin = browserOrigin(process.env.DIFF_REVIEW_PUBLIC_ORIGIN)
  } catch {
    throw new AppError('INVALID_CONFIGURATION', 'DIFF_REVIEW_PUBLIC_ORIGIN must be an HTTP(S) origin without path, credentials, query or fragment')
  }
  if (!configuredToken()) {
    throw new AppError('INVALID_CONFIGURATION', 'DIFF_REVIEW_PUBLIC_ORIGIN requires a token')
  }
  return origin
}

async function createSession(args: string[]): Promise<{ session: ReviewSession; json: boolean; url: string }> {
  const browserUrl = browserUrlBase()
  await ensureDaemon()
  const parsed = parseArgs(args)
  const repositoryPath = stringFlag(parsed, 'repo') ?? process.cwd()
  const target = await targetFromArguments(parsed, repositoryPath)
  const session = await requestJson<ReviewSession>('/api/sessions', {
    method: 'POST',
    body: JSON.stringify({ repositoryPath, target }),
  })
  return { session, json: booleanFlag(parsed, 'json'), url: `${browserUrl}/s/${session.id}` }
}

async function addAnnotation(
  args: string[],
): Promise<
  | { kind: 'line'; payload: SessionAnnotation; json: boolean }
  | { kind: 'global'; payload: SessionGlobalComment; json: boolean }
> {
  const parsed = parseArgs(args)
  const sessionId = parsed.positionals[0]
  if (!sessionId) throw new AppError('INVALID_ARGUMENTS', 'annotate requires a session ID')
  const filePath = stringFlag(parsed, 'file')
  const oldLine = stringFlag(parsed, 'old-line')
  const newLine = stringFlag(parsed, 'new-line')
  const comment = stringFlag(parsed, 'comment')
  rejectImportanceFlag(parsed)
  const shortIdPrefix = stringFlag(parsed, 'id-prefix')

  const hasFile = filePath != null
  const hasLine = oldLine != null || newLine != null
  if (!hasFile && !hasLine) {
    if (comment == null || comment.trim() === '') {
      throw new AppError('INVALID_ARGUMENTS', 'global annotate requires --comment <text>')
    }
    if (shortIdPrefix != null) {
      throw new AppError('INVALID_ARGUMENTS', 'global annotate does not accept --id-prefix')
    }
    const globalComment = await requestJson<SessionGlobalComment>(
      `/api/sessions/${encodeURIComponent(sessionId)}/global-comments`,
      {
        method: 'POST',
        body: JSON.stringify({ comment, source: 'agent' }),
      },
    )
    return { kind: 'global', payload: globalComment, json: booleanFlag(parsed, 'json') }
  }

  if (!filePath) throw new AppError('INVALID_ARGUMENTS', 'annotate requires --file <path>')
  if ((oldLine == null) === (newLine == null)) {
    throw new AppError('INVALID_ARGUMENTS', 'Use exactly one of --old-line or --new-line')
  }
  const range = parseLineRange(oldLine ?? newLine ?? '')
  if (comment == null || !comment.trim()) {
    throw new AppError('INVALID_ARGUMENTS', 'Use --comment <text>')
  }

  const annotation = await requestJson<SessionAnnotation>(
    `/api/sessions/${encodeURIComponent(sessionId)}/annotations`,
    {
      method: 'POST',
      body: JSON.stringify({
        filePath,
        side: oldLine == null ? 'new' : 'old',
        startLine: range.start,
        endLine: range.end,
        comment,
        shortIdPrefix,
        source: 'agent',
      }),
    },
  )
  return { kind: 'line', payload: annotation, json: booleanFlag(parsed, 'json') }
}

function rejectImportanceFlag(args: ParsedArgs): void {
  if (args.flags.has('importance')) throw new AppError('INVALID_ARGUMENTS', '--importance is no longer writable')
}

function bodyFromFlags(args: ParsedArgs, required: boolean): string | undefined {
  const body = stringFlag(args, 'body')
  const file = stringFlag(args, 'body-file')
  if (body != null && file != null) throw new AppError('INVALID_ARGUMENTS', 'Use exactly one of --body or --body-file')
  const result = file == null ? body : readFileSync(file === '-' ? 0 : file, 'utf8')
  if (required && result == null) throw new AppError('INVALID_ARGUMENTS', 'Use --body or --body-file')
  if (result != null && !result.trim()) throw new AppError('INVALID_ARGUMENTS', 'body must not be empty')
  return result
}

async function showAnnotation(parsed: ParsedArgs): Promise<void> {
  const marker = parsed.positionals[1]?.replace(/^\[(.*)\]$/, '$1')
  if (!marker) throw new AppError('INVALID_ARGUMENTS', 'annotation show requires a marker such as RETRY-1@812')
  const browserUrl = browserUrlBase()
  await ensureDaemon()
  const found = await requestJson<MarkedAnnotation>(`/api/annotations/${encodeURIComponent(marker)}`)
  const { annotation } = found
  const url = `${browserUrl}/s/${found.reviewSessionId}?annotation=${annotation.shortId}`
  if (booleanFlag(parsed, 'json')) {
    console.log(JSON.stringify({ ...found, url }, null, 2))
    return
  }
  console.log([
    `[${annotation.marker}] ${annotation.filePath}:${found.position}`,
    `Repository: ${found.repositoryRoot} (${found.targetLabel})`,
    `Open: ${url}`,
    ...(found.code == null ? [] : ['', ...found.code.split('\n').map((line) => `> ${line}`)]),
    ...[annotation, ...found.replies].flatMap((item) => ['', `${item.source} (${item.shortId}):`, item.comment ?? '']),
  ].join('\n'))
}

async function runNarrativeCommand(kind: string, args: string[]): Promise<void> {
  const parsed = parseArgs(args)
  rejectImportanceFlag(parsed)
  if (kind === 'annotation' && parsed.positionals[0] === 'show') {
    await showAnnotation(parsed)
    return
  }
  const [action, sessionId, identifier] = parsed.positionals
  if (!sessionId) throw new AppError('INVALID_ARGUMENTS', `${kind} requires an action and session ID`)
  const base = `/api/sessions/${encodeURIComponent(sessionId)}`
  let route: string
  let method = 'GET'
  let input: unknown
  if (kind === 'section' && action === 'list') {
    route = `${base}/sections`
  } else if (kind === 'section' && action === 'set') {
    if (!identifier) throw new AppError('INVALID_ARGUMENTS', 'section set requires a prefix')
    const body = bodyFromFlags(parsed, false)
    const value = stringFlag(parsed, 'order')
    const order = value == null ? undefined : Number(value)
    if (order != null && !Number.isFinite(order)) throw new AppError('INVALID_ARGUMENTS', '--order must be a finite number')
    route = `${base}/sections/${encodeURIComponent(identifier)}`
    method = 'PUT'
    input = { body, order }
  } else if (kind === 'annotation' && action === 'add') {
    if (!identifier) throw new AppError('INVALID_ARGUMENTS', 'annotation add requires a section prefix')
    const filePath = stringFlag(parsed, 'file')
    const oldLine = stringFlag(parsed, 'old-line')
    const newLine = stringFlag(parsed, 'new-line')
    if (!filePath || (oldLine == null) === (newLine == null)) {
      throw new AppError('INVALID_ARGUMENTS', 'Use --file and exactly one of --old-line or --new-line')
    }
    const range = parseLineRange(oldLine ?? newLine ?? '')
    input = {
      sectionPrefix: identifier, filePath, side: oldLine == null ? 'new' : 'old',
      startLine: range.start, endLine: range.end, comment: bodyFromFlags(parsed, true), source: 'agent',
    }
    route = `${base}/annotations`
    method = 'POST'
  } else if (kind === 'annotation' && action === 'update') {
    if (!identifier) throw new AppError('INVALID_ARGUMENTS', 'annotation update requires a short ID')
    route = `${base}/annotations/${encodeURIComponent(identifier)}/body`
    method = 'PATCH'
    input = { body: bodyFromFlags(parsed, true) }
  } else {
    throw new AppError('INVALID_ARGUMENTS', 'Use section set|list or annotation add|update|show')
  }
  await ensureDaemon()
  const result = await requestJson<SessionSection | SessionSection[] | SessionAnnotation>(
    route, { method, ...(input == null ? {} : { body: JSON.stringify(input) }) },
  )
  if (booleanFlag(parsed, 'json')) console.log(JSON.stringify(result, null, 2))
  else if (Array.isArray(result)) console.log(result.map((section) => `${section.prefix} (${section.order})\n${section.body}`).join('\n\n'))
  else if ('shortId' in result) console.log(`Annotation [${result.marker}] (${result.id})`)
  else console.log(`Section ${result.prefix} (${result.order})`)
}

async function targetFromArguments(args: ParsedArgs, repositoryPath: string): Promise<ReviewTarget> {
  if (booleanFlag(args, 'staged')) return { kind: 'staged' }
  if (booleanFlag(args, 'unstaged')) return { kind: 'unstaged' }
  const pullRequest = stringFlag(args, 'pr')
  if (pullRequest != null) {
    const number = Number(pullRequest)
    if (!Number.isInteger(number) || number <= 0) {
      throw new AppError('INVALID_ARGUMENTS', '--pr requires a positive pull request number')
    }
    return { kind: 'pr', number }
  }
  const expression = args.positionals[0]
  if (expression != null) return { kind: 'range', expression }
  return (await hasUnstagedChanges(repositoryPath))
    ? { kind: 'unstaged' }
    : { kind: 'range', expression: 'origin/master...HEAD' }
}

function hasUnstagedChanges(repositoryPath: string): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const child = spawn('git', ['-C', repositoryPath, 'diff', '--quiet'], {
      stdio: 'ignore',
    })
    child.on('error', reject)
    child.on('close', (status) => resolve(status === 1))
  })
}

async function ensureDaemon(): Promise<void> {
  await startService(fileURLToPath(import.meta.url))
}

async function requestJson<T>(pathname: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${API_URL}${pathname}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(configuredToken() ? { Authorization: `Bearer ${configuredToken()}` } : {}), ...init?.headers },
  })
  const body = (await response.json()) as T | ApiErrorShape
  if (!response.ok) {
    const apiError = body as ApiErrorShape
    throw new AppError(
      apiError.error?.code ?? 'REQUEST_FAILED',
      apiError.error?.message ?? `Request failed with ${response.status}`,
    )
  }
  return body as T
}

async function openBrowser(url: string): Promise<void> {
  const command: [executable: string, arguments: string[]] =
    process.platform === 'darwin'
      ? ['open', [url]]
      : process.platform === 'win32'
        ? ['cmd', ['/c', 'start', '', url]]
        : ['xdg-open', [url]]
  const child = spawn(command[0], command[1], { detached: true, stdio: 'ignore' })
  child.unref()
}

function parseLineRange(value: string): { start: number; end: number } {
  const match = /^(\d+)(?:-(\d+))?$/.exec(value)
  if (match == null) {
    throw new AppError('INVALID_ARGUMENTS', `Invalid line range: ${value}. Use 42 or 42-48.`)
  }
  const start = Number(match[1])
  const end = Number(match[2] ?? match[1])
  if (start <= 0 || end < start) {
    throw new AppError('INVALID_ARGUMENTS', `Invalid line range: ${value}`)
  }
  return { start, end }
}

interface ParsedArgs {
  positionals: string[]
  flags: Map<string, string | true>
}

function parseArgs(args: string[]): ParsedArgs {
  const result: ParsedArgs = { positionals: [], flags: new Map() }
  const booleanFlags = new Set(['json', 'staged', 'unstaged', 'help'])
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index] ?? ''
    if (!argument.startsWith('--')) {
      result.positionals.push(argument)
      continue
    }
    const name = argument.slice(2)
    if (booleanFlags.has(name)) {
      result.flags.set(name, true)
      continue
    }
    const value = args[index + 1]
    if (value == null || value.startsWith('--')) {
      throw new AppError('INVALID_ARGUMENTS', `${argument} requires a value`)
    }
    result.flags.set(name, value)
    index += 1
  }
  return result
}

function stringFlag(args: ParsedArgs, name: string): string | undefined {
  const value = args.flags.get(name)
  return typeof value === 'string' ? value : undefined
}

function booleanFlag(args: ParsedArgs, name: string): boolean {
  return args.flags.get(name) === true
}

function printSession(session: ReviewSession, json: boolean, url: string): void {
  if (json) {
    console.log(
      JSON.stringify(
        {
          sessionId: session.id,
          repository: session.repositoryRoot,
          target: session.targetLabel,
          gitCommand: session.gitCommand,
          url,
        },
        null,
        2,
      ),
    )
    return
  }
  console.log(`Session: ${session.id}`)
  console.log(`Repository: ${session.repositoryRoot}`)
  console.log(`Review with: ${session.gitCommand}`)
  console.log(`Open: ${url}`)
}

function wantsHelp(args: string[]): boolean {
  return args.some((argument) => argument === '--help' || argument === '-h' || argument === 'help')
}

function printHelp(): void {
  console.log(`Usage:
  diff-review [revision-range] [--repo <path>]
  diff-review --staged | --unstaged | --pr <number>
  diff-review session create [revision-range] [--repo <path>] [--json]
  diff-review setup-skill
  diff-review service status | start | restart | stop
  diff-review annotate <session-id> --comment <text> [--json]
  diff-review annotate <session-id> --file <path> \\
    (--old-line <line[-end]> | --new-line <line[-end]>) \\
    --comment <text> [--id-prefix <PREFIX>] [--json]
  diff-review section set <session-id> <PREFIX> [--body <text> | --body-file <path|->] [--order <number>] [--json]
  diff-review section list <session-id> [--json]
  diff-review annotation add <session-id> <PREFIX> --file <path> (--old-line <line[-end]> | --new-line <line[-end]>) (--body <text> | --body-file <path|->) [--json]
  diff-review annotation update <session-id> <shortId> (--body <text> | --body-file <path|->) [--json]
  diff-review annotation show <marker> [--json]    (marker such as RETRY-1@812)

Examples:
  diff-review
  diff-review origin/master...HEAD
  diff-review session create --pr 42 --json
  diff-review setup-skill
  diff-review service status
  diff-review annotate drs_abc123 --comment "Summary of the change"
  diff-review annotate drs_abc123 --file src/retry.ts --new-line 42-48 \\
    --comment "Generated code; safe to skim"
`)
}

