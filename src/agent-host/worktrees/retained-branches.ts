import type { ExecResult } from '../git/exec'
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
): Promise<{ all: string[]; task: string[] }> {
  const ask = async (...args: string[]): Promise<string> => {
    const result = await git(args)
    if (!ok(result)) throw gitError(`git ${args[0]}`, result)
    return result.stdout
  }
  const remote = await remoteBranches(ask)
  const all = [...remote]
  const task = [...remote]
  const heads = 'refs/heads/'
  const local = await ask('for-each-ref', '--format=%(refname)%00%(symref)', heads)
  for (const line of local.split(/\r?\n/)) {
    const [ref, symref] = line.split('\0')
    if (!ref?.startsWith(heads) || symref !== '') continue
    const name = ref.slice(heads.length)
    if (fold(name) === fold(branch)) continue
    all.push(ref)
    if (into?.includes(name)) task.push(ref)
  }
  return { all, task }
}
