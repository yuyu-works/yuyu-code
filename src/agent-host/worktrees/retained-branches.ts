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

/** All changed paths must agree with one current descendant of the fork. */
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
  const diff = async (from: string, to: string) =>
    rawPaths(
      await run(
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
      ),
    )
  const changed = await diff(base, head)
  if (!changed?.size) return false
  const kept = await run(
    'for-each-ref',
    '--contains=' + base,
    '--format=%(refname)%00%(objectname)%00%(symref)%00',
    ...targets,
  )
  if (!ok(kept) || kept.stdout.includes('\uFFFD') || !kept.stdout.endsWith('\0\n')) return false
  const candidates = new Map<string, string>()
  for (const line of kept.stdout.slice(0, -1).split('\n')) {
    const fields = line.split('\0')
    const [ref, oid, symref, end] = fields
    if (!ref || fields.length !== 4 || end !== '') return false
    if (!oid || !/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(oid)) return false
    if (!symref && oid !== base) candidates.set(ref, oid)
  }
  const seen = new Set<string>()
  for (const ref of targets) {
    const oid = candidates.get(ref)
    if (!oid || seen.has(oid)) continue
    seen.add(oid)
    const different = await diff(head, oid)
    if (!different) return false
    if ([...changed].some((path) => different.has(path))) continue
    // Only actual local ancestry can replace a recovery ref. Tracking refs can be stale.
    if (ref.startsWith('refs/heads/')) {
      if (head === oid || ok(await run('merge-base', '--is-ancestor', head, oid))) return true
    }
    return 'content'
  }
  return false
}
