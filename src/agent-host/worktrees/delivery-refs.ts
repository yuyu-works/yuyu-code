// The Git inputs to inspectOne's merge decision. These can only keep unmerged work around.
// A checkout off its recorded branch needs more than these refs, so always inspect it.

import { lstat, readFile } from 'node:fs/promises'
import path from 'node:path'
import {
  baseRefProblem,
  branchFormatProblem,
  normalizeWorktreeBaseBranch,
} from '@shared/branch-name'
import type { ExecResult } from '../git/exec'
import { samePath } from '../paths'
import type { WorktreeRecord } from '../storage'
import { verifyMutualWorktreeLinks, type MutualWorktreeLinkDeps } from './mutual-links'
import { ok } from './stale-entries'

/** An inconclusive Git comparison keeps the worktree but must be retried. Local only. */
export const incompleteMergeCheck = Symbol('incompleteMergeCheck')

export interface DeliveryRefs {
  /** A repository-wide change makes this snapshot unusable for every worktree. */
  readonly stale: boolean
  fingerprint(
    worktree: Pick<WorktreeRecord, 'path' | 'base' | 'branch' | 'baseOid'>,
    deliveredInto?: string,
  ): Promise<{ head: string; key: string } | null>
}

interface Deps extends MutualWorktreeLinkDeps {
  git(repo: string, args: string[]): Promise<ExecResult>
  commonGitDir(repo: string): Promise<string | null>
  primaryRemote(repo: string): Promise<string | null>
}

interface Ref {
  oid: string
  upstream: string
  symref: string
}

const OID = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/
const HEADS = 'refs/heads/'
const REMOTES = 'refs/remotes/'

/** The origin counterpart mergeTargets also checks for a short base name. */
export function originMergeRef(base: string): string | null {
  return base.startsWith('refs/') || base.startsWith('origin/') || base === 'HEAD'
    ? null
    : `refs/remotes/origin/${base}`
}

function parseRefs(result: ExecResult): Map<string, Ref> | null {
  if (!ok(result) || result.stderr.trim() || result.stdout.includes('\ufffd')) return null
  const refs = new Map<string, Ref>()
  for (const line of result.stdout.split(/\r?\n/)) {
    if (!line) continue
    const [name, oid, upstream, symref, extra] = line.split('\0')
    if (
      !name?.startsWith('refs/') ||
      refs.has(name) ||
      name.startsWith('refs/replace/') ||
      !oid ||
      !OID.test(oid) ||
      /^0+$/.test(oid) ||
      upstream === undefined ||
      symref === undefined ||
      extra !== undefined
    ) {
      return null
    }
    refs.set(name, { oid, upstream, symref })
  }
  return refs.size ? refs : null
}

/** A missing file matters too. A read failure, link or unexpected file type is not a miss. */
async function stamp(file: string): Promise<string | null> {
  try {
    const info = await lstat(file, { bigint: true })
    if (!info.isFile()) throw new Error('Expected a regular Git metadata file')
    return [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(':')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

async function readPacked(file: string): Promise<Map<string, string>> {
  const packed = new Map<string, string>()
  if ((await stamp(file)) === null) return packed
  for (const line of (await readFile(file, 'utf8')).split(/\r?\n/)) {
    if (!line || line.startsWith('#') || line.startsWith('^')) continue
    const [oid, ref] = line.split(' ')
    if (!oid || !OID.test(oid) || !ref) throw new Error('Invalid packed Git ref')
    packed.set(ref, oid)
  }
  return packed
}

/** Keep a loose ref that got deleted distinct from one that was packed all along. */
async function matchesRef(
  common: string,
  name: string,
  refs: Map<string, Ref>,
  packed: Map<string, string>,
): Promise<boolean> {
  if (!name.startsWith('refs/') || branchFormatProblem(name)) return false
  const file = path.join(common, name)
  const expected = refs.get(name)
  const actual =
    (await stamp(file)) === null ? packed.get(name) : (await readFile(file, 'utf8')).trim()
  return actual === (expected?.symref ? `ref: ${expected.symref}` : expected?.oid)
}

/** The checked out branch is the recorded one, not another branch at the same commit. */
async function linkedDir(
  folder: string,
  branch: string,
  common: string,
  deps: Deps,
): Promise<string | null> {
  const dotGit = path.join(folder, '.git')
  if (!(await stamp(dotGit))) return null
  const pointer = deps.parseDotGitPointer(await readFile(dotGit, 'utf8'))
  if (!pointer) return null
  const dir = deps.resolveGitPath(folder, pointer, deps.platform)
  if (!samePath(path.dirname(dir), path.join(common, 'worktrees'), deps.platform)) return null
  if (!(await verifyMutualWorktreeLinks(folder, dir, common, deps)).ok) return null
  const [parent, head] = await Promise.all([
    readFile(path.join(dir, 'commondir'), 'utf8'),
    readFile(path.join(dir, 'HEAD'), 'utf8'),
  ])
  if (!samePath(deps.resolveGitPath(dir, parent, deps.platform), common, deps.platform)) {
    return null
  }
  return head.trim() === `ref: ${branch}` ? dir : null
}

/** Resolve only unambiguous branch names. Watch absent alternatives in case one appears. */
async function baseRefs(
  repo: string,
  common: string,
  base: string,
  refs: Map<string, Ref>,
): Promise<string[] | null> {
  if (baseRefProblem(base)) return null
  let name = base
  if (base === 'HEAD') {
    const head = (await readFile(path.join(repo, '.git', 'HEAD'), 'utf8')).trim()
    if (!head.startsWith('ref: refs/heads/')) return null
    name = head.slice('ref: '.length)
  }
  const full = name.startsWith('refs/')
  if (!full && (await stamp(path.join(common, name))) !== null) return null
  const names = full ? [name] : [`refs/${name}`, `refs/tags/${name}`, HEADS + name, REMOTES + name]
  // A remote-tracking branch may itself be a loose file, never a directory containing HEAD.
  if (!full && !refs.has(REMOTES + name)) names.push(REMOTES + name + '/HEAD')
  const found = names.filter((candidate) => refs.has(candidate))
  if (found.length !== 1 || (!found[0]!.startsWith(HEADS) && !found[0]!.startsWith(REMOTES))) {
    return null
  }
  const upstream = refs.get(base === 'HEAD' ? name : HEADS + base)?.upstream
  if (upstream) names.push(upstream)
  const origin = originMergeRef(base)
  if (origin) names.push(origin)
  names.push('refs/remotes/origin/HEAD')
  return names
}

/** Once per repository, not once per worktree. No Git process runs in fingerprint. */
export async function readDeliveryRefs(repo: string, deps: Deps): Promise<DeliveryRefs | null> {
  try {
    const common = await deps.commonGitDir(repo)
    if (!common) return null
    const file = (name: string): string => path.join(common, name)
    const generation = async (): Promise<string | null> => {
      const [config, packed, shallow, grafts, replace, reftable, local] = await Promise.all([
        stamp(file('config')),
        stamp(file('packed-refs')),
        stamp(file('shallow')),
        stamp(file('info/grafts')),
        stamp(file('refs/replace')),
        stamp(file('reftable')),
        stamp(file('config.worktree')),
      ])
      if (!config || shallow || grafts || replace || reftable) return null
      return JSON.stringify([config, packed, local])
    }
    const initial = await generation()
    if (!initial) return null
    const [listing, remote, packed] = await Promise.all([
      deps.git(repo, [
        'for-each-ref',
        '--format=%(refname)%00%(objectname)%00%(upstream)%00%(symref)',
      ]),
      deps.primaryRemote(repo),
      readPacked(file('packed-refs')),
    ])
    const refs = parseRefs(listing)
    if (!refs || (remote && branchFormatProblem(remote)) || (await generation()) !== initial) {
      return null
    }

    let stale = false
    return {
      get stale() {
        return stale
      },
      async fingerprint({ path: folder, base, baseOid, branch }, deliveredInto) {
        try {
          if (branchFormatProblem(branch) || !OID.test(baseOid) || /^0+$/.test(baseOid)) return null
          const own = HEADS + branch
          const tip = refs.get(own)
          if (!tip || tip.symref) return null
          const [linked, targets] = await Promise.all([
            linkedDir(folder, own, common, deps),
            baseRefs(repo, common, base, refs),
          ])
          if (!linked || !targets) return null
          const watched = new Set([own, ...targets])
          const name = remote && normalizeWorktreeBaseBranch(deliveredInto, remote)
          const delivery = name && !branchFormatProblem(name) ? `${REMOTES}${remote}/${name}` : null
          const logs: string[] = []
          if (delivery) {
            const delivered = refs.get(delivery)
            // A remote may hold the work under another name. mayBePushedWork also reads its
            // reflog and the start of both local logs before accepting this extra target.
            if (delivered && ![...watched].some((ref) => refs.get(ref)?.oid === delivered.oid)) {
              logs.push(
                file('logs/' + delivery),
                file('logs/' + own),
                path.join(linked, 'logs/HEAD'),
              )
            }
            watched.add(delivery)
          }
          for (const ref of watched) {
            const symref = refs.get(ref)?.symref
            if (symref) {
              if (!refs.has(symref) || refs.get(symref)?.symref) return null
              watched.add(symref)
            }
          }
          const [current, unchanged, moves] = await Promise.all([
            generation(),
            Promise.all([...watched].map((ref) => matchesRef(common, ref, refs, packed))),
            Promise.all(logs.map(stamp)),
          ])
          if (current !== initial) stale = true
          if (stale || !unchanged.every(Boolean)) return null
          const inputs = [...watched].map((ref) => [ref, refs.get(ref)?.oid, refs.get(ref)?.symref])
          const key = JSON.stringify([linked, base, baseOid, deliveredInto, inputs, moves])
          return { head: tip.oid, key }
        } catch {
          return null
        }
      },
    }
  } catch {
    return null
  }
}
