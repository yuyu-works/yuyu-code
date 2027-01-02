// Only the host owns the ledger. Each checkout has an independent write-ahead record so
// a slow refill never holds up a foreground add in this or another repository.
import { createHash, randomUUID } from 'node:crypto'
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rmdir,
  statfs,
  unlink,
} from 'node:fs/promises'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { isInside, samePath } from '../paths'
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
  config: string
  slot?: string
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

const folder = (s: Spare) => path.join(s.root, SPARES, s.slot ?? '', s.id)
async function free(root: string) {
  const { bsize, bavail } = await statfs(root)
  return bsize * bavail
}

export class SpareWorktrees {
  private readonly entries = new Set<Spare>()
  private owner?: DatabaseSync
  private unknown = 0
  private wasBusy = false
  private readonly busy = new Set<Spare>()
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
    if (!this.timer) this.schedule(this.loaded ? 30_000 : 0)
  }

  async stop() {
    this.stopped = true
    clearTimeout(this.timer)
    try {
      await this.running
    } finally {
      this.release()
    }
  }

  private release() {
    if (this.stopped && !this.running && !this.busy.size && this.owner?.isOpen) this.owner.close()
  }

  refresh() {
    return (this.running ??= this.maintain().finally(() => {
      this.running = undefined
      if (!this.timer) this.schedule(this.next > this.now() ? this.next - this.now() : 30_000)
    }))
  }

  private file(s: Spare) {
    return path.join(this.ledger, s.id + '.json')
  }

  private save(s: Spare) {
    return writeFileAtomic(this.file(s), JSON.stringify(s), 0o600)
  }

  private async forget(s: Spare) {
    await unlink(this.file(s)).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error
    })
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

  // A detached checkout cannot reproduce branch-dependent includes. Never
  // persist Git configuration values (which can include credentials).
  private async configuration(repo: string, common: string) {
    const [config, ...paths] = await Promise.all([
      this.git(repo, ['config', '--includes', '--null', '--list']),
      this.git(repo, ['var', 'GIT_ATTR_SYSTEM']),
      this.git(repo, ['var', 'GIT_ATTR_GLOBAL']),
    ])
    const keys =
      /^(includeif\.|extensions\.worktreeconfig|core\.(hookspath|sparsecheckout|attributesfile)|submodule\.|lfs\.)/i
    const relevant = config
      .split('\0')
      .filter((line) => /^(core|extensions|filter|includeif|submodule|lfs)\./i.test(line))
    if (
      relevant.some((line) => keys.test(line) || /^core\.filemode\n(false|off|no|0)$/i.test(line))
    )
      return
    for (const file of [
      path.join(common, 'hooks', 'post-checkout'),
      path.join(common, 'info', 'attributes'),
      ...paths,
    ]) {
      if (!path.isAbsolute(file.trim()) || (await exists(file.trim()))) return
    }
    return createHash('sha256').update(relevant.join('\0')).digest('hex')
  }

  private async eligible(repo: string, root: string) {
    const list = await this.git(repo, ['worktree', 'list', '--porcelain', '-z'])
    const inside = (base: string) =>
      samePath(root, base, this.options.platform) || isInside(root, base, this.options.platform)
    return (
      list.startsWith('worktree ') &&
      !list.split('\0').some((row) => row.startsWith('worktree ') && inside(row.slice(9)))
    )
  }

  private async fits(repo: string, oid: string, budget: number) {
    const tree = await this.git(repo, ['ls-tree', '--full-tree', '-rlz', oid], true)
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
        ['grep', '-i', '-q', 'filter', oid, '--', '*.gitattributes'],
        { cwd: repo, timeoutMs: 10_000 },
      )
      if (result.failure || result.code !== 1) return false
    }
    return true
  }

  private async load() {
    await mkdir(this.ledger, { recursive: true })
    // SQLite keeps this exclusive file lock across commits and releases it on
    // process death. Never take over after starting with somebody else's snapshot.
    const db = new DatabaseSync(path.join(this.ledger, 'owner.sqlite'))
    try {
      db.exec(
        'PRAGMA locking_mode=EXCLUSIVE; BEGIN EXCLUSIVE; CREATE TABLE IF NOT EXISTS expired(repo TEXT PRIMARY KEY, at INTEGER); COMMIT',
      )
      this.owner = db
    } catch (error) {
      db.close()
      this.stopped = true
      this.warn(error)
      return
    }
    for (const name of await readdir(this.ledger)) {
      if (!/^spare-[a-f0-9-]{36}\.json$/.test(name)) continue
      try {
        const s: Spare = JSON.parse(await readFile(path.join(this.ledger, name), 'utf8'))
        if (
          name !== s.id + '.json' ||
          ![s.repo, s.root, s.common].every((p) => path.isAbsolute(p) && p === path.resolve(p)) ||
          !OID.test(s.oid) ||
          !/^[0-9a-f]{64}$/.test(s.config) ||
          (s.slot !== undefined && !/^private-[a-zA-Z0-9]{6}$/.test(s.slot)) ||
          !Number.isFinite(s.created) ||
          !['building', 'ready', 'claimed'].includes(s.state) ||
          (s.claim && (!OID.test(s.claim.oid) || !checkWorktreeBranch(s.claim.branch)))
        )
          throw new Error('Invalid spare ledger')
        this.entries.add(s)
      } catch (error) {
        this.unknown++
        this.warn('Kept invalid ' + name + ': ' + String(error))
      }
    }
    this.loaded = true
  }

  private async maintain() {
    const o = this.options
    if (this.stopped) return
    const records = o.sessions()
    if (!records) return
    const startup = !this.loaded
    if (startup) await this.load()
    if (!this.owner) return
    if (!o.idle()) this.wasBusy = true
    else if (this.wasBusy) {
      this.wasBusy = false
      this.used()
    }
    const expired = this.owner.prepare('SELECT at FROM expired WHERE repo=?')
    const used = (repo: string) => Number(expired.get(repo)?.at ?? 0)
    const recent = new Map<string, number>()
    const cutoff = this.now() - 7 * DAY
    for (const { projectPath: repo, createdAt, worktree } of records) {
      if (!worktree) continue
      if (
        !o.enabled() ||
        worktree.externalWorktree ||
        worktree.repositories?.length ||
        createdAt < cutoff
      )
        continue
      if (createdAt > (recent.get(repo) ?? 0)) recent.set(repo, createdAt)
    }
    const top = [...recent]
      .filter(([repo, at]) => at > used(repo) && o.includes(repo))
      .sort((a, b) => b[1] - a[1])
      .slice(0, 2)
    for (const s of this.entries) {
      if (this.busy.has(s)) continue
      this.busy.add(s)
      try {
        // Once outside the spare root the directory can belong to a session
        // on another host, even if this host has no record of that session.
        if (!(await exists(folder(s)))) {
          this.warn('Missing ' + folder(s))
          if (await exists(path.dirname(folder(s)))) await this.forget(s)
          continue
        }
        if (await this.external(s)) continue
        const old = this.now() - s.created >= DAY
        if (old)
          this.owner.prepare('INSERT OR REPLACE INTO expired VALUES (?,?)').run(s.repo, s.created)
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
      if (this.entries.size + this.unknown >= 2 || !this.idle()) break
      if (at <= used(repo) || [...this.entries].some((s) => s.repo === repo)) continue
      await this.prepare(repo).catch(this.warn)
    }
  }

  private idle() {
    return !this.stopped && this.now() >= this.next && this.options.enabled() && this.options.idle()
  }

  private async prepare(repo: string) {
    // Require a positive top-level match. The interactive resolver can fall
    // back to the requested path on Git errors, which is unsafe here.
    const top = (await this.git(repo, ['rev-parse', '--show-toplevel'])).trim()
    if (!top || (await realpath(top)) !== repo) return
    const base = await this.base(repo)
    if (!base || !OID.test(base.baseOid)) return
    const root = await this.resolve(repo, this.options.root())
    if (!(await this.eligible(repo, root))) return
    const available = await free(root)
    if (available < FLOOR) return
    const common = await this.common(repo)
    if ([...this.entries].some((s) => s.common === common)) return
    const oid = base.baseOid
    const config = await this.configuration(repo, common)
    if (!config || !(await this.fits(repo, oid, available * 0.05))) return
    const parent = path.join(root, SPARES)
    await mkdir(parent, { recursive: true })
    if ((await realpath(parent)) !== parent || !this.idle() || !this.options.includes(repo)) return
    const id = 'spare-' + randomUUID()
    const s: Spare = { id, root, repo, oid, common, config, created: this.now(), state: 'building' }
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

  // Opening an external checkout transfers it permanently, including across
  // restarts or when the other host does not own the maintenance lock.
  async opened(dir: string) {
    const id = path.basename(dir)
    if (!/^spare-[a-f0-9-]{36}$/.test(id) || !dir.split(path.sep).includes(SPARES)) return
    await mkdir(this.ledger, { recursive: true })
    await writeFileAtomic(path.join(this.ledger, id + '.opened'), '', 0o600)
  }

  private async external(s: Spare) {
    if (await exists(path.join(this.ledger, s.id + '.opened'))) return true
    const records = this.options.sessions()
    if (!records) return true
    const original = path.join(s.root, SPARES, s.id)
    const paths = [original, folder(s)]
    if (s.claim) paths.push(path.join(s.root, folderNameFor(s.claim.branch, this.options.platform)))
    for (const { worktree } of records) {
      if (!worktree || !paths.some((dir) => samePath(worktree.path, dir, this.options.platform)))
        continue
      await this.opened(original)
      return true
    }
    return false
  }

  private async verify(s: Spare, dir = folder(s), final = false) {
    const gitDir = path.join(s.common, 'worktrees', s.id)
    const [files, common, config] = await Promise.all([
      readdir(gitDir),
      this.common(s.repo),
      this.configuration(s.repo, s.common),
    ])
    if (
      !this.owner?.isOpen ||
      (await this.external(s)) ||
      (await realpath(dir)) !== dir ||
      (await realpath(gitDir)) !== gitDir ||
      common !== s.common ||
      (await readFile(this.file(s), 'utf8')) !== JSON.stringify(s) ||
      files.some(
        (name) =>
          !['HEAD', 'ORIG_HEAD', 'gitdir', 'index', 'commondir', 'logs', 'refs'].includes(name),
      ) ||
      config !== s.config
    )
      throw new Error(`Kept unverified ${dir}`)
    const history = await readFile(path.join(gitDir, 'logs', 'HEAD'), 'utf8')
    const allowed = new Set([s.oid, s.claim?.oid])
    if (
      !history.endsWith('\n') ||
      history
        .trimEnd()
        .split('\n')
        .some((line) => {
          const [from, to] = line.split(' ')
          return !from || !to || (!/^0+$/.test(from) && !allowed.has(from)) || !allowed.has(to)
        })
    )
      throw new Error('Unexpected spare HEAD history')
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
    if (await this.external(s)) throw new Error('Worktree opened during validation')
    if (/(^|\0)[^H]/.test(index)) throw new Error(`Kept masked files in ${dir}`)
    const detached = `# branch.oid ${s.oid}\n# branch.head (detached)\n`
    const claimed = s.claim && `# branch.oid ${s.claim.oid}\n# branch.head ${s.claim.branch}\n`
    const switched = s.claim && `# branch.oid ${s.claim.oid}\n# branch.head (detached)\n`
    if (
      final ? status !== claimed : status !== detached && status !== switched && status !== claimed
    )
      throw new Error(`Kept changed spare ${dir}`)
  }

  // An old pathname can be written again, even after a clean status. Only
  // operate on a fresh private name and check again after the atomic rename.
  private async isolate(s: Spare, claim?: Spare['claim']) {
    await this.verify(s)
    if (claim && (!this.options.enabled() || !this.options.includes(s.repo)))
      throw new Error('Spare disabled')
    if (!s.slot) {
      const old = folder(s)
      const parent = await mkdtemp(path.join(path.dirname(old), 'private-'))
      if ((await realpath(parent)) !== parent) throw new Error('Spare root changed')
      s.state = 'claimed'
      s.slot = path.basename(parent)
      await this.save(s)
      if (await this.external(s)) throw new Error('Worktree is in use')
      await this.git(s.repo, ['worktree', 'move', '--', old, folder(s)])
      await this.verify(s)
    }
    if (claim) {
      s.claim = claim
      await this.save(s)
    }
  }

  private async finish(s: Spare) {
    if (s.slot) await rmdir(path.dirname(folder(s))).catch(this.warn)
    await this.forget(s)
  }

  private async discard(s: Spare) {
    await this.isolate(s)
    await this.git(s.repo, ['worktree', 'remove', '--', folder(s)], true)
    if (s.claim) {
      const ref = 'refs/heads/' + s.claim.branch
      const reason = await this.git(s.repo, ['reflog', 'show', '-1', '--format=%gs', ref]).catch(
        () => '',
      )
      if (reason.trim() === s.id) await this.git(s.repo, ['update-ref', '-d', ref, s.claim.oid])
    }
    await this.finish(s)
  }

  async claim(repo: string, root: string, branch: string, oid: string) {
    const s = [...this.entries].find((entry) => entry.repo === repo && entry.root === root)
    if (this.stopped || !this.loaded || !s || s.claim || this.busy.has(s) || s.state !== 'ready')
      return false
    if (!this.options.enabled() || !this.options.includes(repo)) return false
    if (this.now() - s.created >= DAY) return false
    this.busy.add(s)
    const target = path.join(root, folderNameFor(branch, this.options.platform))
    try {
      const records = this.options.sessions()
      if (!records) return false
      for (const { worktree } of records) {
        if (worktree && samePath(worktree.path, target, this.options.platform)) {
          await rmdir(target).catch(this.warn)
          return 'retry'
        }
      }
      const [common, allowed, available] = await Promise.all([
        this.common(repo),
        this.eligible(repo, root),
        free(root),
      ])
      if (common !== s.common || !allowed || available < FLOOR || (await this.external(s)))
        return false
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
          if ((await readFile(this.file(s), 'utf8')) !== JSON.stringify(s)) return false
          s.state = 'claimed'
          await this.save(s)
          this.schedule(0)
          return false
        }
      }
      await this.isolate(s, { branch, oid })
      const dir = folder(s)
      if (s.oid !== oid) {
        try {
          await this.git(dir, ['checkout', '-q', '--detach', '--no-overwrite-ignore', oid, '--'])
        } catch (error) {
          this.warn(error)
          await this.opened(dir)
          return false
        }
      }
      const ref = 'refs/heads/' + branch
      await this.git(repo, ['update-ref', '--create-reflog', '-m', s.id, ref, oid, ''])
      await this.git(dir, ['symbolic-ref', 'HEAD', ref])
      if ((await this.git(dir, ['rev-parse', 'HEAD'])).trim() !== oid)
        throw new Error('Branch moved')
      if (await this.external(s)) throw new Error('Worktree opened while switching')
      await rmdir(target)
      await this.git(repo, ['worktree', 'move', '--', dir, target])
      await this.verify(s, target, true)
      await this.finish(s)
      return true
    } catch (error) {
      this.warn(error)
      if (s.claim) {
        if (!(await exists(folder(s))) && (await exists(target))) return 'retry'
        await this.discard(s).catch(this.warn)
      }
      return false
    } finally {
      this.busy.delete(s)
      this.release()
    }
  }
}
