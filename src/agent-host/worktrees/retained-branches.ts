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
  const heads = 'refs/heads/'
  const local = await ask('for-each-ref', '--format=%(refname)%00%(symref)', heads)
  const refs = local.split(/\r?\n/).flatMap((line) => {
    const [ref, symref] = line.split('\0')
    return ref?.startsWith(heads) && symref === '' ? [ref] : []
  })
  const other = refs.filter((ref) => fold(ref) !== fold(heads + branch))
  const task = new Set<string>()
  const select = (name: string): boolean => {
    const exact = heads + name
    const matches = refs.includes(exact) ? [exact] : refs.filter((ref) => fold(ref) === fold(exact))
    if (matches.length === 1 && other.includes(matches[0]!)) task.add(matches[0]!)
    return matches.length > 0
  }
  if (into) {
    for (const name of into) select(name)
    if (base === baseOid || into.some((name) => fold(name) === fold(base))) {
      if (!select('main')) select('master')
    } else select(base)
  }
  return { all: [...remote, ...other], task: [...task, ...remote] }
}

/** Exact lists can exceed the Windows command line limit. Older Git needs options on argv. */
export async function countOutside(
  exec: Exec,
  cwd: string,
  head: string | null,
  known: readonly string[],
  exact: boolean,
  noReplace = false,
): Promise<number> {
  if (head === null) return 0
  const args = noReplace ? ['--no-replace-objects'] : []
  args.push('rev-list', '--count')
  let stdin: string | undefined
  if (exact) {
    args.push('--stdin')
    stdin = [head, ...known.map((ref) => '^' + ref)].join('\n') + '\n'
  } else {
    args.push(head, '--not', '--remotes', ...known)
  }
  const count = await exec('git', args, { cwd, timeoutMs: GIT_TIMEOUT_MS, stdin })
  if (!ok(count) || !/^\d+$/.test(count.stdout.trim())) throw gitError('git rev-list', count)
  return Number(count.stdout.trim())
}

/** Internal to the removal inspection, including each repository in a task folder. */
export const laneKey = Symbol('laneKey')
export interface LaneRemoval {
  branch: string | null | undefined
  head: string | null | undefined
  backup: boolean
}

export function laneOf(state: object | undefined): LaneRemoval | undefined {
  return (state as { [laneKey]?: LaneRemoval } | undefined)?.[laneKey]
}

/** Reject undecodable paths instead of comparing replacement characters. */
function rawPaths(result: ExecResult): Set<string> | null {
  const raw = result.stdout
  if (result.failure || raw.includes('\uFFFD')) return null
  // With --exit-code, an empty stream is valid only for identical trees.
  if (result.code === 0 && raw === '') return new Set()
  if (result.code !== 1 || !raw.endsWith('\0')) return null
  const fields = raw.slice(0, -1).split('\0')
  const paths = new Set<string>()
  const header =
    /^:[0-7]{6} [0-7]{6} [0-9a-f]{40}(?:[0-9a-f]{24})? [0-9a-f]{40}(?:[0-9a-f]{24})? [ADMT]$/
  for (let i = 0; i < fields.length; i += 2) {
    const path = fields[i + 1]
    if (!path || !header.test(fields[i]!)) return null
    paths.add(path)
  }
  return paths
}

/** Prefer retained history. Otherwise require every changed path on one descendant of the fork. */
export async function laneMerged(
  exec: Exec,
  cwd: string,
  base: string,
  head: string,
  targets: readonly string[],
): Promise<boolean | 'content'> {
  if (!targets.length) return false
  const run = (...args: string[]) =>
    exec('git', ['--no-replace-objects', ...args], { cwd, timeoutMs: GIT_TIMEOUT_MS })
  const wanted = new Set(targets)
  const patterns = targets.filter((ref) => !ref.startsWith('refs/remotes/'))
  if (patterns.length !== targets.length) patterns.push('refs/remotes/')
  const objectId = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/
  const containing = async (commit: string, withTrees = false) => {
    const treeField = withTrees ? '%(tree)%00' : ''
    const kept = await run(
      'for-each-ref',
      '--contains=' + commit,
      '--format=%(refname)%00%(objectname)%00%(symref)%00' + treeField,
      ...patterns,
    )
    // Abort the inspection on read errors: a zero unpushed count alone can allow removal.
    if (!ok(kept)) throw gitError('git for-each-ref', kept)
    const refs = new Map<string, { oid: string; tree: string }>()
    if (kept.stdout === '') return refs
    const malformed = () => gitError('git for-each-ref', { ...kept, message: 'Invalid ref list' })
    if (!kept.stdout.endsWith('\0\n')) throw malformed()
    for (const line of kept.stdout.slice(0, -1).split('\n')) {
      const fields = line.split('\0')
      const [ref, oid, symref, tree = ''] = fields
      if (!ref || !wanted.has(ref)) continue
      if (
        line.includes('\uFFFD') ||
        fields.length !== (withTrees ? 5 : 4) ||
        fields.at(-1) !== ''
      ) {
        throw malformed()
      }
      if (!oid || !objectId.test(oid)) throw malformed()
      if (withTrees && (tree.length !== oid.length || !objectId.test(tree))) throw malformed()
      if (!symref) refs.set(ref, { oid, tree })
    }
    return refs
  }
  const history = await containing(head)
  if (targets.some((ref) => ref.startsWith('refs/heads/') && history.has(ref))) return true
  // A remote tracking ref may be stale. Keep a recovery ref just as for a content match.
  if (targets.some((ref) => history.has(ref))) return 'content'

  const diff = async (from: string, to: string) => {
    const result = await run(
      'diff-tree',
      '-r',
      '-z',
      '--no-renames',
      '--raw',
      '--no-abbrev',
      '--exit-code',
      '--ignore-submodules=none',
      from,
      to,
      '--',
    )
    const paths = rawPaths(result)
    if (!paths) throw gitError('git diff-tree', result)
    return paths
  }
  const changed = await diff(base, head)
  if (!changed.size) return false
  const candidates = await containing(base, true)
  const seen = new Set<string>()
  for (const ref of targets) {
    const candidate = candidates.get(ref)
    if (!candidate || candidate.oid === base || seen.has(candidate.tree)) continue
    seen.add(candidate.tree)
    const different = await diff(head, candidate.oid)
    if ([...changed].some((path) => different.has(path))) continue
    return 'content'
  }
  return false
}
