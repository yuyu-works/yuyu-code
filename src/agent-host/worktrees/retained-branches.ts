import { GIT_TIMEOUT_MS, type Exec, type ExecResult } from '../git/exec'
import { remoteBranches } from './remote-branches'
import { gitError, ok } from './stale-entries'

/** Local to the workflow's inspection and its recheck during removal. */
export const parallelTargets = Symbol('parallelTargets')

/** Only named branches can keep the fork point alive after the worktree's branch goes. */
export async function retainedBranches(
  git: (args: string[]) => Promise<ExecResult>,
  branch: string,
  into: readonly string[] | undefined,
  fold: (name: string) => string,
  base: string,
  baseOid: string,
): Promise<{ all: string[]; task: string[] }> {
  const ask = async (...args: string[]): Promise<string> => {
    const result = await git(args)
    if (!ok(result)) throw gitError(`git ${args[0]}`, result)
    return result.stdout
  }
  const remote = await remoteBranches(ask)
  const all = [...remote]
  const task: string[] = []
  const names = new Set(into?.map(fold))
  const heads = 'refs/heads/'
  const local = await ask('for-each-ref', '--format=%(refname)%00%(symref)', heads)
  for (const line of local.split(/\r?\n/)) {
    const [ref, symref] = line.split('\0')
    if (!ref?.startsWith(heads) || symref !== '') continue
    const name = ref.slice(heads.length)
    if (fold(name) === fold(branch)) continue
    all.push(ref)
    if (names.has(fold(name))) task.push(ref)
  }
  if (into) {
    // Single-repository lanes often record only the fork commit, not a branch name.
    const fromTask = base === baseOid || names.has(fold(base))
    const defaults = fromTask ? ['main', 'master'] : [base]
    for (const name of defaults) {
      const ref = all.find((ref) => fold(ref) === fold(heads + name))
      if (!ref) continue
      if (!task.includes(ref)) task.push(ref)
      break
    }
  }
  task.push(...remote)
  return { all, task }
}

/** A past cherry-pick or merge may have been reverted. Check the current trees instead. */
export async function laneMerged(
  exec: Exec,
  cwd: string,
  base: string,
  head: string,
  targets: readonly string[],
): Promise<boolean> {
  if (!targets.length) return false
  const run = (args: string[], stdin?: string) =>
    exec('git', args, { cwd, timeoutMs: GIT_TIMEOUT_MS, stdin })
  const refs = [base, head, ...targets].map((ref) => `${ref}^{tree}`)
  const resolved = await run(['rev-parse', '--revs-only', '--end-of-options', ...refs, ...targets])
  if (!ok(resolved)) return false
  const [start, tip, ...values] = resolved.stdout.trim().split(/\r?\n/)
  if (!start || !tip || start === tip || values.length !== targets.length * 2) return false
  const trees = values.slice(0, targets.length)
  const commits = values.slice(targets.length)
  if (trees.every((tree) => tree === start)) return false

  // At least one retained branch must keep the inherited work alive, even after a reset.
  const kept = await run([
    'for-each-ref',
    `--contains=${base}`,
    '--format=%(objectname)',
    ...targets,
  ])
  if (!ok(kept)) return false
  const descendants = new Set(kept.stdout.trim().split(/\r?\n/))
  if (!commits.some((oid) => descendants.has(oid))) return false
  const candidates = new Map<string, string>()
  trees.forEach((tree, index) => {
    const oid = commits[index]!
    if (tree !== start && (!candidates.has(tree) || descendants.has(oid))) {
      candidates.set(tree, oid)
    }
  })
  const exact = candidates.get(tip)
  if (exact && descendants.has(exact)) return true
  candidates.delete(tip)

  // Use the original fork even when head is already an ancestor. A clean merge must
  // leave the target unchanged. An ancestor or patch-id alone can survive a revert.
  const matches = exact ? [exact] : []
  if (candidates.size) {
    const stdin = [...candidates.values()].map((oid) => `${base} -- ${oid} ${head}\n`).join('')
    const merged = await run(['merge-tree', '--stdin', '--name-only', '--no-messages'], stdin)
    if (!ok(merged)) return false
    // Each record ends with an empty path. Conflicts start with 0 and list paths.
    const records = merged.stdout.split('\0\0')
    if (records.pop() !== '' || records.length !== candidates.size) return false
    let index = 0
    for (const [tree, oid] of candidates) {
      if (records[index++] === `1\0${tree}`) matches.push(oid)
    }
  }
  if (matches.some((oid) => descendants.has(oid))) return true

  // Squashing the entire task can omit the fork. Require evidence the target actually
  // changed the lane's files: an older main can already lack a file the lane deleted.
  const target = matches[0]
  if (!target) return false
  const diff = ['diff', '--name-only', '-z', '--no-renames', '--ignore-submodules=none']
  const lane = await run([...diff, base, head, '--'])
  const changed = await run([...diff, '--merge-base', base, target, '--'])
  if (!ok(lane) || !ok(changed) || !lane.stdout) return false
  const files = new Set(changed.stdout.split('\0'))
  return lane.stdout.split('\0').every((file) => files.has(file))
}
