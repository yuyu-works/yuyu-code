import { devNull } from 'node:os'
import path from 'node:path'
import { HostError } from '../errors'
import type { WorktreeRecord } from '../storage'
import { completeIgnoredList, ignoredFileInfo, ignoredPaths } from '../git/ignored-files'
import { t } from '../i18n'
import type { WorktreeGitDeps } from './git'
import type { HiddenWorkReview } from './inside'
import {
  FILE_LIMIT,
  TOTAL_LIMIT,
  fingerprint,
  info,
  LocalStore,
  localPath,
  requireSafe,
  type LocalFile,
} from './local-store'
import { guardOf } from './task-removal'
import { ignoredInLeftover } from './unlisted'

// Only the first pass may reuse the list from the automatic removal's clean check.
const initialIgnored = Symbol('initialIgnored')

interface Part {
  [initialIgnored]?: string[]
  repo: string
  path: string
  exists: boolean
  unlisted?: boolean
  head?: string | null
}

export interface LocalInspection {
  [initialIgnored]?: string[]
  exists: boolean
  unlisted?: boolean
  head?: string | null
  repositories?: Part[]
}

function conflict(): HostError {
  return new HostError('conflict', t('worktree.changedSinceInspected'))
}

/** Pass through the specific path of an unreadable file, without exposing its contents. */
async function checked<T>(read: () => Promise<T>): Promise<T> {
  try {
    return await read()
  } catch (error) {
    if (error instanceof HostError && error.code === 'conflict') throw error
    throw conflict()
  }
}

export class LocalFiles {
  private readonly store: LocalStore
  private readonly checks = new WeakMap<object, (leftover?: boolean) => Promise<void>>()

  constructor(
    private readonly deps: WorktreeGitDeps,
    private readonly commonDir: (repo: string) => Promise<string>,
  ) {
    this.store = new LocalStore(deps.userDataPath, deps.now ?? Date.now)
  }

  private async git(cwd: string, args: string[]): Promise<string> {
    const result = await this.deps.exec(
      'git',
      [
        ...(this.deps.platform === 'win32' ? ['-c', 'core.longpaths=true'] : []),
        '-c',
        'core.fsmonitor=false',
        '-c',
        'core.untrackedCache=false',
        '-c',
        'core.hooksPath=' + devNull,
        ...args,
      ],
      { cwd, timeoutMs: 120000, env: { GIT_ALLOW_PROTOCOL: 'none', GIT_OPTIONAL_LOCKS: '0' } },
    )
    if (args.includes('--ignored=matching')) requireSafe(completeIgnoredList(result, cwd))
    else
      requireSafe(result.failure === null && result.code === 0 && !result.stdout.includes('\uFFFD'))
    return result.stdout
  }

  private async names(part: Part): Promise<string[]> {
    if (part.unlisted) {
      return ignoredInLeftover(
        {
          exec: this.deps.exec,
          platform: this.deps.platform,
          folder: part.path,
          commonDir: await this.commonDir(part.repo),
        },
        part.head ?? null,
      )
    }
    return (await this.taskStatus(part.path, true))[initialIgnored]
  }

  async taskStatus(folder: string, ignoreDirtySubmodules = false) {
    const raw = await this.git(folder, [
      '--git-dir=.git',
      '--work-tree=.',
      'status',
      '--porcelain=v1',
      '-z',
      '--no-renames',
      '--ignored=matching',
      '--untracked-files=normal',
      ...(ignoreDirtySubmodules ? ['--ignore-submodules=dirty'] : []),
    ]).catch(() => {
      throw new HostError('conflict', t('worktree.filesUnknown', { path: folder }))
    })
    const names: string[] = []
    let uncommitted = 0
    for (const line of raw.split('\0')) {
      if (line.startsWith('!! ')) names.push(line.slice(3))
      else if (line) uncommitted++
    }
    return { uncommitted, [initialIgnored]: names }
  }

  private async scan(part: Part, remaining: number | undefined, firstOnly = false) {
    const entries = []
    let root: string | undefined
    let at = part.path
    try {
      const initial = firstOnly ? part[initialIgnored] : undefined
      const names = initial ?? (await this.names(part))
      const configs = guardOf(part)?.configs
      for await (const name of ignoredPaths(part.path, names.sort(), configs, this.deps.platform)) {
        at = path.join(part.path, name)
        const stat = await ignoredFileInfo(part.path, name)
        if (!stat) continue
        requireSafe(stat.isFile())
        if (!root) {
          const top = await this.git(part.repo, ['rev-parse', '--show-toplevel'])
          root = top.replace(/\r?\n$/, '')
          requireSafe(path.isAbsolute(root) && !/[\r\n]/.test(root) && !root.includes('\0'))
        }
        const source = await localPath(part.path, name)
        const original = await localPath(root, name)
        const other = await info(original)
        requireSafe(!other || other.isFile())
        const sameSize = other?.size === stat.size
        // Only a same-size project copy can exempt a large file from the budget.
        const fits = remaining === undefined || (stat.size <= FILE_LIMIT && stat.size <= remaining)
        requireSafe(sameSize || fits)
        const file = { repo: part.repo, name, ...(await fingerprint(source)) }
        requireSafe(file.size === stat.size)
        const same = sameSize && (await fingerprint(original)).hash === file.hash
        if (!same && remaining !== undefined) {
          requireSafe(fits)
          remaining -= file.size
        }
        entries.push({ source, file, same })
        if (firstOnly && !same) break
        at = part.path
      }
    } catch (error) {
      const failed = (error as NodeJS.ErrnoException).path
      throw new HostError('conflict', t('worktree.filesUnknown', { path: failed ?? at }))
    }
    return entries.sort((a, b) => (a.source < b.source ? -1 : a.source > b.source ? 1 : 0))
  }

  /** Prepare the entire task before allowing even its first repository to go. */
  async prepare(
    project: string,
    folder: string,
    state: LocalInspection,
    record: WorktreeRecord | undefined,
    review: HiddenWorkReview | null,
    firstOnly = false,
  ): Promise<void> {
    await checked(async () => {
      const parts = state.repositories ?? [{ ...state, repo: project, path: folder }]
      const whole = parts.every((part) => part.exists && !part.unlisted)
      let retire = whole && record ? () => this.store.retire(project, record) : undefined
      let verifySaved: (() => Promise<void>) | undefined
      const files: LocalFile[] = []
      const sources = new Map<string, string>()
      let total = 0
      const checks: Array<() => Promise<void>> = []
      for (const sourcePart of parts) {
        if (!sourcePart.exists) continue
        const base =
          record?.repositories?.find((item) => item.repo === sourcePart.repo)?.baseOid ??
          record?.baseOid
        const part = { ...sourcePart, head: sourcePart.head ?? base ?? null }
        const remaining = review ? undefined : TOTAL_LIMIT - total
        const entries = await this.scan(part, remaining, firstOnly)
        for (const { source, file, same } of entries) {
          if (same) continue
          if (review) {
            review.add({ path: source, reason: 'uncommitted' }, firstOnly ? source : folder)
            if (firstOnly) return
            review.record([source, String(file.mode), file.hash])
          } else {
            total += file.size
            requireSafe(record)
            files.push(file)
            sources.set(file.hash, source)
          }
        }
        const verify = async (leftover = false) => {
          const current = leftover ? { ...part, unlisted: true } : part
          requireSafe(
            JSON.stringify(await this.scan(current, remaining)) === JSON.stringify(entries),
          )
          await verifySaved?.()
          verifySaved = undefined
          await retire?.()
          retire = undefined
        }
        checks.push(verify)
        this.checks.set(state.repositories ? sourcePart : state, verify)
      }
      if (files.length && record) {
        retire = undefined
        verifySaved = await this.store.save(project, record, files, sources, whole)
        this.deps.log?.('info', 'Kept ' + files.length + ' local files (' + total + ' bytes)')
      }
      if (parts.length > 1 && !review) {
        for (const verify of checks) await verify()
      }
    })
  }

  async recheck(state?: object, leftover = false): Promise<void> {
    const check = state && this.checks.get(state)
    if (check) await checked(() => check(leftover))
  }

  async restore(
    project: string,
    previous: WorktreeRecord,
    next: WorktreeRecord,
    created: ReadonlySet<string>,
  ): Promise<void> {
    const kept = await checked(() => this.store.restore(project, previous, next, created))
    if (kept)
      this.deps.log?.('warn', 'Skipped restoring ' + kept + ' local files in existing trees')
  }

  sweep(gone: (folder: string) => Promise<boolean>): Promise<void> {
    return this.store.sweep(gone)
  }
}
