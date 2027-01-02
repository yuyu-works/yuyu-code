// Only the host owns the ledger. Each checkout has an independent write-ahead record so
// a slow refill never holds up a foreground add in this or another repository.
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, readdir, realpath, rmdir, statfs, unlink } from 'node:fs/promises'
import path from 'node:path'
import type { Platform } from '@shared/platform'
import type { Exec } from '../git/exec'
import { writeFileAtomic, type SessionRecord } from '../storage'
import { exists, parseDotGitPointer, resolveGitPath } from './checkout-env'
import { verifyMutualWorktreeLinks } from './mutual-links'
import { checkWorktreeBranch, folderNameFor } from './names'
import { gitError, ok } from './stale-entries'

const DAY = 86_400_000
const FLOOR = 10 * 1024 ** 3
const SPARES = '.yuyu-spare-worktrees'
const OID = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/
type Spare = {
  id: string
  repo: string
  root: string
  common: string
  oid: string
  created: number
  state: 'building' | 'ready' | 'claimed'
  claim?: { branch: string; oid: string }
}

interface Options {
  exec: Exec
  platform: Platform
  userDataPath: string
  root(): string | null
  enabled(): boolean
  idle(): boolean
  includes(repo: string): boolean
  sessions(): Iterable<Pick<SessionRecord, 'projectPath' | 'createdAt' | 'worktree'>> | null
  log(level: 'warn', message: string): void
  now?: () => number
}

const folder = (s: Spare) => path.join(s.root, SPARES, s.id)
async function free(root: string) {
  const { bsize, bavail } = await statfs(root)
  return bsize * bavail
}

export class SpareWorktrees {
  private readonly entries = new Set<Spare>()
  // Keep the claim on disk until the host has a session at its final path.
  private readonly handed = new Set<Spare>()
  private readonly busy = new Set<Spare>()
  private readonly expired = new Map<string, number>()
  private readonly ledger: string
  private readonly now: () => number
  private timer?: NodeJS.Timeout
  private running?: Promise<void>
  private stopped = false
  private loaded = false
  private next = 0
  resolve!: (repo: string, root: string | null) => Promise<string>
  base!: (repo: string) => Promise<{ baseOid: string } | null>
  common!: (repo: string) => Promise<string>

  bind(
    resolve: SpareWorktrees['resolve'],
    base: SpareWorktrees['base'],
    common: SpareWorktrees['common'],
  ) {
    Object.assign(this, { resolve, base, common })
  }

  constructor(private readonly options: Options) {
    this.ledger = path.join(options.userDataPath, 'spare-worktrees')
    this.now = options.now ?? Date.now
  }

  private warn = (error: unknown) => this.options.log('warn', `Spare worktree: ${String(error)}`)

  schedule(delay: number) {
    if (this.stopped) return
    clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      this.timer = undefined
      void this.refresh().catch(this.warn)
    }, delay)
    this.timer.unref()
  }

  used() {
    this.next = this.now() + 30_000
    this.schedule(this.loaded ? 30_000 : 0)
  }

  stop() {
    this.stopped = true
    clearTimeout(this.timer)
    return this.running
  }

  refresh() {
    return (this.running ??= this.maintain().finally(() => {
      this.running = undefined
      if (!this.timer) this.schedule(this.next > this.now() ? 30_000 : 60_000)
    }))
  }

  private file(s: Spare) {
    return path.join(this.ledger, s.id + '.json')
  }

  private save(s: Spare) {
    return writeFileAtomic(this.file(s), JSON.stringify(s), 0o600)
  }

  private async forget(s: Spare) {
    await unlink(this.file(s))
    this.entries.delete(s)
  }

  private async git(cwd: string, args: string[], low = false) {
    const result = await this.options.exec('git', args, {
      cwd,
      timeoutMs: 300_000,
      priority: low ? 'low' : 'normal',
    })
    if (!ok(result)) throw gitError('git ' + args[0], result)
    return result.stdout
  }

  private async allowed(repo: string, common: string) {
    const keys = '^(core\\.(hookspath|sparsecheckout)|submodule\\.|lfs\\.)'
    const args = ['config', '--get-regexp', keys]
    const cfg = await this.options.exec('git', args, { cwd: repo, timeoutMs: 5000 })
    if (cfg.failure || cfg.code !== 1) return false
    if (await exists(path.join(common, 'hooks', 'post-checkout'))) return false
    const info = path.join(common, 'info', 'attributes')
    return !(await exists(info)) || !/filter=lfs/i.test(await readFile(info, 'utf8'))
  }

  private async fits(repo: string, oid: string, budget: number) {
    const tree = await this.git(repo, ['ls-tree', '-rlz', oid], true)
    for (const line of tree.split('\0')) {
      if (!line) continue
      const match = /^\d+ blob \w+ +(\d+)\t/.exec(line)
      if (!match || /\t\.(gitmodules|lfsconfig)$/.test(line)) return false
      budget -= Math.max(4096, Number(match[1]))
      if (budget < 0) return false
    }
    if (tree.includes('.gitattributes\0')) {
      const result = await this.options.exec(
        'git',
        ['grep', '-i', '-q', 'filter=lfs', oid, '--', '*.gitattributes'],
        { cwd: repo, timeoutMs: 10_000 },
      )
      if (result.failure || result.code !== 1) return false
    }
    return true
  }

  private async load() {
    await mkdir(this.ledger, { recursive: true })
    this.entries.clear()
    for (const name of await readdir(this.ledger)) {
      if (!/^spare-[a-f0-9-]{36}\.json$/.test(name)) continue
      const s: Spare = JSON.parse(await readFile(path.join(this.ledger, name), 'utf8'))
      if (
        name !== s.id + '.json' ||
        ![s.repo, s.root, s.common].every((p) => path.isAbsolute(p) && p === path.resolve(p)) ||
        !OID.test(s.oid) ||
        !Number.isFinite(s.created) ||
        !['building', 'ready', 'claimed'].includes(s.state) ||
        (s.claim && (!OID.test(s.claim.oid) || !checkWorktreeBranch(s.claim.branch)))
      )
        throw new Error('Invalid spare ledger')
      this.entries.add(s)
    }
    this.loaded = true
  }

  private async maintain() {
    const o = this.options
    const records = o.sessions()
    if (!records) return
    const startup = !this.loaded
    if (startup) await this.load()
    const recent = new Map<string, number>()
    const inUse = new Set<string>()
    const cutoff = this.now() - 7 * DAY
    for (const { projectPath: repo, createdAt, worktree } of records) {
      if (!worktree) continue
      inUse.add(worktree.path)
      if (
        !o.enabled() ||
        worktree.externalWorktree ||
        worktree.repositories?.length ||
        createdAt < cutoff ||
        createdAt <= (this.expired.get(repo) ?? 0)
      )
        continue
      if (createdAt > (recent.get(repo) ?? 0)) recent.set(repo, createdAt)
    }
    for (const s of this.handed) {
      if (inUse.has(this.destination(s)) || !(await exists(this.destination(s)))) {
        await this.forget(s)
        this.handed.delete(s)
      }
    }
    const top = [...recent]
      .filter(([repo]) => o.includes(repo))
      .sort((a, b) => b[1] - a[1])
      .slice(0, 2)
    for (const s of this.entries) {
      if (this.busy.has(s)) continue
      this.busy.add(s)
      try {
        if (!(await exists(folder(s))) && (!s.claim || !(await exists(this.destination(s))))) {
          this.warn('Missing ' + folder(s))
          if (await exists(path.dirname(folder(s)))) await this.forget(s)
          continue
        }
        if (s.claim && inUse.has(this.destination(s)) && !(await exists(folder(s)))) {
          await this.forget(s)
          continue
        }
        const old = this.now() - s.created >= DAY
        if (old) this.expired.set(s.repo, s.created)
        if (
          old ||
          s.state !== 'ready' ||
          !top.some(([repo]) => repo === s.repo) ||
          (await free(s.root)) < FLOOR ||
          (await this.resolve(s.repo, o.root())) !== s.root
        ) {
          await this.discard(s)
        } else if (startup) await this.verify(s)
      } catch (error) {
        this.warn(error)
      } finally {
        this.busy.delete(s)
      }
    }
    for (const [repo, at] of top) {
      if (this.entries.size >= 2 || !this.idle()) break
      if (at <= (this.expired.get(repo) ?? 0) || [...this.entries].some((s) => s.repo === repo))
        continue
      await this.prepare(repo).catch(this.warn)
    }
  }

  private idle() {
    return !this.stopped && this.now() >= this.next && this.options.enabled() && this.options.idle()
  }

  private async prepare(repo: string) {
    const base = await this.base(repo)
    if (!base || !OID.test(base.baseOid)) return
    const root = await this.resolve(repo, this.options.root())
    const available = await free(root)
    if (available < FLOOR) return
    const common = await this.common(repo)
    if ([...this.entries].some((s) => s.common === common)) return
    const oid = base.baseOid
    if (!(await this.allowed(repo, common)) || !(await this.fits(repo, oid, available * 0.05)))
      return
    const parent = path.join(root, SPARES)
    await mkdir(parent, { recursive: true })
    if ((await realpath(parent)) !== parent || !this.idle() || !this.options.includes(repo)) return
    const id = 'spare-' + randomUUID()
    const s: Spare = { id, root, repo, oid, common, created: this.now(), state: 'building' }
    await this.save(s)
    this.entries.add(s)
    try {
      await this.git(
        repo,
        ['-c', 'checkout.workers=2', 'worktree', 'add', '--detach', '--', folder(s), oid],
        true,
      )
      // A fresh index can share its timestamp with thousands of files. Pay Git's
      // content comparison once in the background before publishing the checkout.
      await new Promise((resolve) => setTimeout(resolve, 1100))
      await this.git(folder(s), ['update-index', '--refresh'], true)
      if (!this.options.enabled() || !this.options.includes(repo)) return await this.discard(s)
      s.state = 'ready'
      await this.save(s)
    } catch (error) {
      await this.discard(s).catch(this.warn)
      throw error
    }
  }

  private destination(s: Spare) {
    return path.join(s.root, folderNameFor(s.claim!.branch, this.options.platform))
  }

  private async verify(s: Spare, dir = folder(s)) {
    const gitDir = path.join(s.common, 'worktrees', s.id)
    if (
      (await realpath(dir)) !== dir ||
      (await realpath(gitDir)) !== gitDir ||
      (await readFile(this.file(s), 'utf8')) !== JSON.stringify(s)
    )
      throw new Error(`Kept unverified ${dir}`)
    const match = await verifyMutualWorktreeLinks(dir, gitDir, s.common, {
      platform: this.options.platform,
      canonical: realpath,
      parseDotGitPointer,
      resolveGitPath,
    })
    if (!match.ok) throw new Error(match.reason)
    const options = ['-c', 'core.fsmonitor=false', '-c', 'core.untrackedCache=false']
    const flags = ['--porcelain=v2', '--branch', '--untracked-files=all', '--ignored=matching']
    // Status alone trusts assume-unchanged and skip-worktree entries.
    const [status, index] = await Promise.all([
      this.git(dir, [...options, 'status', ...flags]),
      this.git(dir, ['ls-files', '-v', '-z']),
    ])
    if (/(^|\0)[^H]/.test(index)) throw new Error(`Kept masked files in ${dir}`)
    const detached = `# branch.oid ${s.oid}\n# branch.head (detached)\n`
    const claimed = s.claim && `# branch.oid ${s.claim.oid}\n# branch.head ${s.claim.branch}\n`
    if (status !== detached && status !== claimed) throw new Error(`Kept changed spare ${dir}`)
  }

  private async discard(s: Spare) {
    const dir = folder(s)
    if (s.claim && !(await exists(dir))) {
      const target = this.destination(s)
      await this.verify(s, target)
      if ((await realpath(path.dirname(dir))) !== path.dirname(dir))
        throw new Error('Moved spare root')
      await this.git(s.repo, ['worktree', 'move', '--', target, dir])
    }
    await this.verify(s)
    await this.git(s.repo, ['worktree', 'remove', '--', dir], true)
    if (s.claim) {
      const ref = 'refs/heads/' + s.claim.branch
      const reason = await this.git(s.repo, ['reflog', 'show', '-1', '--format=%gs', ref]).catch(
        () => '',
      )
      if (reason.trim() === s.id) await this.git(s.repo, ['update-ref', '-d', ref, s.claim.oid])
    }
    await this.forget(s)
  }

  async claim(repo: string, root: string, branch: string, oid: string, session = false) {
    const s = [...this.entries].find((entry) => entry.repo === repo && entry.root === root)
    if (!this.loaded || !s || s.claim || this.busy.has(s) || s.state !== 'ready') return false
    if (!this.options.enabled() || !this.options.includes(repo)) return false
    if (this.now() - s.created >= DAY) return false
    this.busy.add(s)
    const target = path.join(root, folderNameFor(branch, this.options.platform))
    try {
      const dir = folder(s)
      const [common, allowed, available] = await Promise.all([
        this.common(repo),
        this.allowed(repo, s.common),
        free(root),
      ])
      if (common !== s.common || !allowed || available < FLOOR) return false
      if (s.oid !== oid) {
        const diff = await this.git(repo, ['diff', '--raw', '--no-renames', '-z', s.oid, oid, '--'])
        // Merge drivers alone do not change checkout contents.
        const attrs = ['diff', '-U0', s.oid, oid, '--', '*.gitattributes']
        const conversion =
          diff.includes('.gitattributes\0') &&
          (await this.git(repo, attrs))
            .split('\n')
            .some((line) => /^[+-][^+-]/.test(line) && !/^[+-]\S+\s+merge=\S+$/.test(line))
        if (
          conversion ||
          diff.split('\0').length > 601 ||
          /160000 |\.(gitmodules|lfsconfig)\0/.test(diff)
        ) {
          s.state = 'claimed'
          await this.save(s)
          this.schedule(0)
          return false
        }
      }
      await this.verify(s)
      if (!this.options.enabled() || !this.options.includes(repo)) return false
      s.state = 'claimed'
      s.claim = { branch, oid }
      await this.save(s)
      // Reserve without overwriting a branch created outside the host after the pre-check.
      const ref = 'refs/heads/' + branch
      await this.git(repo, ['update-ref', '--create-reflog', '-m', s.id, ref, oid, ''])
      if (s.oid === oid) await this.git(dir, ['symbolic-ref', 'HEAD', ref])
      else await this.git(dir, ['checkout', '-q', '-f', '--no-track', '-B', branch, ref])
      await rmdir(target)
      await this.git(repo, ['worktree', 'move', '--', dir, target])
      if (session) {
        this.entries.delete(s)
        this.handed.add(s)
      } else await this.forget(s)
      return true
    } catch (error) {
      this.warn(error)
      if (s.claim) {
        await this.discard(s).catch(this.warn)
        await rmdir(target).catch(() => {})
        throw error
      }
      return false
    } finally {
      this.busy.delete(s)
    }
  }
}
