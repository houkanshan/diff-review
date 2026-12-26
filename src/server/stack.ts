import { runCommand } from './command.js'

/**
 * Where the checked-out branch left the branch it is stacked on. Pi Session Monitor's src/stack.js
 * has the same algorithm and also writes the records; both run the same scenario table in tests.
 */
export interface BranchStack {
  parent: string
  /** Commit where this branch starts. */
  base: string
  /** Merge base with the default branch, where the lowest layer starts. */
  trunk: string
}

const RENAMED = /^(?:refs\/heads\/)?(.+)@\{.*\}$/

/**
 * Null for an ordinary branch, including one that no longer builds on its recorded parent.
 * `parentHint` is used only when the branch has no recorded parent. Never writes to the repository.
 */
export async function resolveBranchStack(
  root: string,
  defaultBranchRef: string | null,
  parentHint: string | null = null,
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
  const requested = (await recorded('base-branch')) ?? parentHint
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
  const remoteTip = localTip == null ? await commit(`refs/remotes/origin/${parent}`) : null
  const tipRef = localTip != null ? `refs/heads/${parent}` : remoteTip != null ? `refs/remotes/origin/${parent}` : null
  const candidates = [
    await commit(await recorded('base-commit')),
    tipRef && await git('merge-base', '--fork-point', tipRef, 'HEAD'),
    tipRef && await git('merge-base', tipRef, 'HEAD'),
  ]

  // Commits HEAD no longer contains are obsolete records; of the rest the nearest one wins.
  let nearest: { oid: string; distance: number } | null = null
  for (const candidate of new Set(candidates)) {
    if (!candidate || !(await isAncestor(candidate, 'HEAD'))) continue
    const distance = Number(await git('rev-list', '--count', `${candidate}..HEAD`))
    if (nearest == null || distance < nearest.distance) nearest = { oid: candidate, distance }
  }
  const trunk = await git('merge-base', defaultBranchRef, 'HEAD')
  if (nearest == null || !trunk) return null
  if (trunk !== nearest.oid && await isAncestor(nearest.oid, trunk)) return null
  return { parent, base: nearest.oid, trunk }
}
