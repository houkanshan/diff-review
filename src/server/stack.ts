import { runCommand } from './command.js'

/**
 * Where the checked-out branch left the branch it is stacked on. Pi Session Monitor's src/stack.js
 * has the same algorithm and also writes the records; both run the same scenario table in tests.
 */
export interface BranchStack {
  parent: string
  /** Commit where this branch starts. */
  base: string
  /** Merge base of HEAD with the default branch. */
  trunk: string
  /** Merge base of `base` with the default branch: older than `trunk` once this branch merged the default one. */
  belowBase: string
}

export interface StackHint {
  parent?: string
  branch?: string
}

const RENAMED = /^(?:refs\/heads\/)?(.+)@\{.*\}$/

/**
 * Null for an ordinary branch, including one that no longer builds on its recorded parent.
 * `hint`, a parent known to the host, is used only for its own branch and without a recorded parent.
 * Never writes to the repository.
 */
export async function resolveBranchStack(
  root: string,
  defaultBranchRef: string | null,
  hint: StackHint | null = null,
): Promise<BranchStack | null> {
  if (defaultBranchRef == null) return null
  const git = async (...args: string[]): Promise<string | null> => {
    const result = await runCommand('git', args, root, true)
    return result.exitCode === 0 ? result.stdout.trim() : null
  }
  const commit = async (ref: string | null) =>
    ref ? (await git('rev-parse', '--verify', '--quiet', `${ref}^{commit}`)) || null : null
  const isAncestor = async (ancestor: string, descendant: string) =>
    (await git('merge-base', '--is-ancestor', ancestor, descendant)) != null

  const branch = await git('branch', '--show-current')
  if (!branch) return null
  const recorded = async (key: string) => (await git('config', '--get', `branch.${branch}.${key}`)) || null
  const requested = (await recorded('base-branch')) ?? (hint?.branch == null || hint.branch === branch ? hint?.parent ?? null : null)
  const defaultName = defaultBranchRef.replace(/^origin\//, '')
  if (!requested || requested.startsWith('-') || [branch, defaultName, defaultBranchRef].includes(requested)) return null

  let parent = requested
  if (await commit(`refs/heads/${parent}`) == null) {
    // A rename stays in the renamed branch's own reflog, also after further renames.
    const reflog = await git('log', '-g', '--branches', '-F',
      `--grep-reflog=renamed refs/heads/${parent} to`, '--format=%gD%x00%gs')
    for (const line of (reflog ?? '').split('\n')) {
      const [selector = '', message = ''] = line.split('\0')
      const name = RENAMED.exec(selector)?.[1]
      if (name != null && name !== branch
        && message.startsWith(`Branch: renamed refs/heads/${requested} to `)
        && await commit(`refs/heads/${name}`) != null) {
        parent = name
        break
      }
    }
  }
  const localTip = await commit(`refs/heads/${parent}`)
  const remoteTip = await commit(`refs/remotes/origin/${parent}`)
  // A local branch that only lags behind origin is stale, for example after a merge on GitHub.
  const localIsStale = localTip != null && remoteTip != null && localTip !== remoteTip && await isAncestor(localTip, remoteTip)
  const tip = localTip != null && !localIsStale
    ? { ref: `refs/heads/${parent}`, oid: localTip }
    : remoteTip != null ? { ref: `refs/remotes/origin/${parent}`, oid: remoteTip } : null

  // The recorded commit is authoritative while HEAD contains it. The parent's reflog is only for a
  // restack that was not recorded: it also remembers tips the parent has since abandoned.
  const head = await commit('HEAD')
  const recordedBase = await commit(await recorded('base-commit'))
  const recordHolds = recordedBase != null && await isAncestor(recordedBase, 'HEAD')
  const forkPoint = tip != null && !recordHolds ? await git('merge-base', '--fork-point', tip.ref, 'HEAD') : null
  const candidates = [
    recordHolds ? recordedBase : null,
    tip && await git('merge-base', tip.ref, 'HEAD'),
    forkPoint === head ? null : forkPoint,
  ]
  let nearest: { oid: string; distance: number } | null = null
  for (const candidate of new Set(candidates)) {
    if (!candidate || !(await isAncestor(candidate, 'HEAD'))) continue
    const count = await git('rev-list', '--count', `${candidate}..HEAD`)
    if (count == null) continue
    const distance = Number(count)
    if (nearest == null || distance < nearest.distance) nearest = { oid: candidate, distance }
  }
  const trunk = await git('merge-base', defaultBranchRef, 'HEAD')
  if (nearest == null || !trunk) return null
  // Rebased off the parent while the default branch stood still: only the old base disappearing shows it.
  if (nearest.oid === trunk && recordedBase != null && !recordHolds
    && tip != null && !(await isAncestor(tip.oid, defaultBranchRef))) return null
  if (trunk !== nearest.oid && await isAncestor(nearest.oid, trunk)) return null
  return { parent, base: nearest.oid, trunk, belowBase: await git('merge-base', defaultBranchRef, nearest.oid) || trunk }
}
