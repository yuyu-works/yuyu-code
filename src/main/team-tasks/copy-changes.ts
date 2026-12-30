import { execFile } from 'node:child_process'
import { lstat, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { TeamCopyChanges, TeamCopyFile } from '@shared/teams'
import { verifyIsolatedWorktreeGitIntegrity } from '../../agent-host/team-isolation/clean-worktree'
import { hasDeliveryCredential } from './delivery-text'

const MAX_FILES = 100
const MAX_PATCH = 8 * 1024 * 1024
const INLINE = 256 * 1024
const OID = /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/
const empty = (): TeamCopyChanges => ({
  committed: [],
  pending: [],
  fileCount: 0,
  patch: null,
  sensitive: false,
  limited: false,
})

/** Only the main process supplies userDataPath, after matching the member's run journal. */
export async function readCopyChanges(userDataPath: string, id: string): Promise<TeamCopyChanges> {
  if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id)) throw Error('Invalid attempt')
  const end = Date.now() + 15000
  const folder = join(userDataPath, 'team-isolation', 'runs', id)
  const root = join(folder, 'workspace')
  const file = join(folder, 'worktree.json')
  for (const path of [folder, root]) {
    if (!(await lstat(path)).isDirectory()) throw Error('Missing copy')
  }
  const meta = await lstat(file)
  if (!meta.isFile() || meta.size > 16384) throw Error('Invalid record')
  const { baseCommit: base, gitConfigSha256: config } = JSON.parse(
    await readFile(file, 'utf8'),
  ) as Record<string, string>
  if (!base || !OID.test(base) || !config || !/^[a-f0-9]{64}$/.test(config))
    throw Error('Invalid record')
  await verifyIsolatedWorktreeGitIntegrity(root, config)

  const git = (args: string[], noIndex = false, maxBuffer = MAX_PATCH) =>
    new Promise<Buffer>((resolve, reject) => {
      const timeout = end - Date.now()
      if (timeout <= 0) return reject(Error('Timed out reading changes'))
      execFile(
        'git',
        [
          '--no-optional-locks',
          '--no-replace-objects',
          '--literal-pathspecs',
          '-c',
          'core.hooksPath=/dev/null',
          '-c',
          'core.fsmonitor=false',
          '-c',
          'protocol.allow=never',
          '-c',
          'submodule.recurse=false',
          ...args,
        ],
        {
          cwd: root,
          encoding: 'buffer',
          timeout,
          maxBuffer,
          killSignal: 'SIGKILL',
          env: {
            PATH: process.env.PATH,
            HOME: '/nonexistent',
            GIT_CONFIG_NOSYSTEM: '1',
            GIT_CONFIG_GLOBAL: '/dev/null',
            GIT_TERMINAL_PROMPT: '0',
            LC_ALL: 'C',
          },
        },
        (error, data) => {
          if (!error || (noIndex && error.code === 1 && !error.killed)) resolve(data)
          else reject(error)
        },
      )
    })
  const head = (await git(['rev-parse', '--verify', 'HEAD'])).toString().trim()
  if (!OID.test(head)) throw Error('Invalid revision')
  const diff = [
    'diff',
    '--no-ext-diff',
    '--no-textconv',
    '--no-color',
    '--no-renames',
    '--ignore-submodules=all',
  ]
  const patch = [...diff, '--binary', '--full-index', '--src-prefix=a/', '--dst-prefix=b/']
  const result = empty()
  const plain = (data: Buffer) => {
    const words = new TextDecoder('utf-8', { fatal: true }).decode(data).split('\0')
    if (words.pop() !== '') throw Error('Incomplete file list')
    return words
  }
  const list = async (revs: string[]) => {
    const words = plain(
      await git([...diff, '--raw', '-z', '--no-abbrev', ...revs, '--'], false, 512 * 1024),
    )
    const rows = []
    for (let i = 0; i < words.length; i += 2) {
      const path = words[i + 1]
      const [, , old, next, status] = words[i]!.split(' ')
      if (
        !path ||
        !old ||
        !next ||
        !OID.test(old) ||
        !OID.test(next) ||
        !status ||
        !['A', 'D', 'M', 'T'].includes(status)
      )
        throw Error('Incomplete change')
      rows.push({ path, old, next, deleted: status === 'D', untracked: false })
      if (rows.length > MAX_FILES) break
    }
    return rows
  }
  try {
    const committed = await list([base, head])
    const pending = await list([head])
    const extra = plain(
      await git(['ls-files', '--others', '--exclude-standard', '-z'], false, 512 * 1024),
    )
    for (const path of extra) {
      pending.push({ path, old: '', next: '', deleted: false, untracked: true })
      if (pending.length > MAX_FILES) break
    }
    if (committed.length + pending.length > MAX_FILES) return { ...result, limited: true }

    const blobs = new Map<string, number>()
    async function size(oid: string) {
      if (!oid || /^0+$/.test(oid)) return 0
      const cached = blobs.get(oid)
      if (cached !== undefined) return cached
      const n = Number((await git(['cat-file', '-s', oid])).toString())
      if (!Number.isSafeInteger(n) || n < 0) throw Error('Invalid size')
      blobs.set(oid, n)
      return n
    }
    async function current(path: string) {
      let dir = root
      const parts = path.split('/')
      if (parts.some((p) => !p || p === '..' || p === '.')) throw Error('Invalid file name')
      for (const part of parts.slice(0, -1)) {
        dir = join(dir, part)
        if (!(await lstat(dir)).isDirectory()) throw Error('Not a directory')
      }
      const file = await lstat(join(root, path))
      if (!file.isFile() && !file.isSymbolicLink()) throw Error('Not a file')
      return file.size
    }
    // Keep the patch bytes intact for Git. Only small UTF-8 text belongs in the viewer.
    let budget = MAX_PATCH
    const byFile = new Map<string, Buffer>()
    const changed = new Set(committed.map((f) => f.path))
    for (const staged of [true, false]) {
      const rows = staged ? committed : pending
      for (const { path, old, next, deleted, untracked } of rows) {
        const before = await size(old)
        const after = deleted ? 0 : staged ? await size(next) : await current(path)
        const bytes = deleted ? before : after
        let kind: TeamCopyFile['kind'] = 'large'
        let text: string | null = null
        if (before + after > MAX_PATCH || budget <= 0) result.limited = true
        else {
          const data = untracked
            ? await git([...patch, '--no-index', '--', '/dev/null', path], true)
            : await git([...patch, ...(staged ? [base, head] : [head]), '--', path])
          if (!data.length) throw Error('Copy changed')
          budget -= data.length
          if (budget < 0) result.limited = true
          if (/^GIT binary patch$/m.test(data.toString())) kind = 'binary'
          else if (data.length <= INLINE && Math.max(before, after) <= INLINE) {
            try {
              text = new TextDecoder('utf-8', { fatal: true }).decode(data)
              kind = 'text'
            } catch {
              kind = 'binary'
            }
          }
          // The patch to apply starts at the original commit. A path touched in both parts
          // needs one net diff, not two successive edits to the same file.
          if (!staged && changed.has(path)) {
            if (untracked) {
              result.limited = true
            } else {
              const net = await git([...patch, base, '--', path])
              if (net.length) byFile.set(path, net)
              else byFile.delete(path)
            }
          } else if (byFile.has(path)) result.limited = true
          else byFile.set(path, data)
        }
        const item = { path, kind, bytes, patch: text }
        if (staged) result.committed.push(item)
        else result.pending.push(item)
      }
    }
    if (result.limited || [...byFile.values()].reduce((n, v) => n + v.length, 0) > MAX_PATCH)
      return { ...result, limited: true }
    const bytes = Buffer.concat([...byFile.values()])
    result.fileCount = byFile.size
    result.patch = Uint8Array.from(bytes).buffer
    result.sensitive = hasDeliveryCredential(bytes.toString())
    return result
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER')
      return { ...result, limited: true }
    throw error
  }
}
