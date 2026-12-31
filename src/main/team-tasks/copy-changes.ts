import { execFile } from 'node:child_process'
import { lstat, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { TeamCopyChanges, TeamCopyFile } from '@shared/teams'
import { verifyIsolatedWorktreeGitIntegrity } from '../../agent-host/team-isolation/clean-worktree'
import { hasDeliveryCredential } from './delivery-text'

const MAX_FILES = 100
const PARALLEL = 6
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
export async function readCopyChanges(
  userDataPath: string,
  id: string,
  searchPath = process.env.PATH,
): Promise<TeamCopyChanges> {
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

  const git = (args: string[], noIndex = false, maxBuffer = MAX_PATCH, input?: string) =>
    new Promise<Buffer>((resolve, reject) => {
      const timeout = end - Date.now()
      if (timeout <= 0) return reject(Error('Timed out reading changes'))
      const child = execFile(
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
            PATH: searchPath,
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
      if (input) child.stdin?.on('error', reject).end(input)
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
    const objects = new Set<string>()
    for (const { old, next } of committed) {
      objects.add(old)
      objects.add(next)
    }
    for (const { old } of pending) objects.add(old)
    // The all-zero ID means a missing side or a worktree file, never a Git object.
    const ids = [...objects].filter((oid) => oid && !/^0+$/.test(oid))
    if (ids.length) {
      const output = await git(
        ['cat-file', '--batch-check=%(objectname) %(objectsize)'],
        false,
        32 * 1024,
        ids.join('\n') + '\n',
      )
      const lines = output.toString().trimEnd().split('\n')
      if (lines.length !== ids.length) throw Error('Incomplete size list')
      for (const [i, oid] of ids.entries()) {
        const [name, size] = lines[i]!.split(' ')
        const n = Number(size)
        if (name !== oid || !size || !Number.isSafeInteger(n) || n < 0) throw Error('Invalid size')
        blobs.set(oid, n)
      }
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
      // Bound both the number of Git processes and the patches held ahead of the budget.
      // Consume each batch in Git's order, including a second edit of a committed path.
      for (let i = 0; i < rows.length; i += PARALLEL) {
        const batch = await Promise.all(
          rows.slice(i, i + PARALLEL).map(async ({ path, old, next, deleted, untracked }) => {
            const before = blobs.get(old) ?? 0
            const after = deleted ? 0 : staged ? (blobs.get(next) ?? 0) : await current(path)
            const bytes = deleted ? before : after
            const item: TeamCopyFile = { path, bytes, kind: 'large', patch: null }
            if (before + after > MAX_PATCH || budget <= 0) return { item }
            const data = untracked
              ? await git([...patch, '--no-index', '--', '/dev/null', path], true)
              : await git([...patch, ...(staged ? [base, head] : [head]), '--', path])
            if (!data.length) throw Error('Copy changed')
            // Export one net change from the original commit when both sections touch a path.
            const both = !staged && changed.has(path)
            const net = both && !untracked ? await git([...patch, base, '--', path]) : null
            return { item, data, net, both, inline: Math.max(before, after) <= INLINE }
          }),
        )
        for (const { item, data, net, both, inline } of batch) {
          if (staged) result.committed.push(item)
          else result.pending.push(item)
          if (!data || budget <= 0) {
            result.limited = true
            continue
          }
          budget -= data.length
          if (budget < 0) result.limited = true
          if (/^GIT binary patch$/m.test(data.toString())) item.kind = 'binary'
          else if (data.length <= INLINE && inline) {
            try {
              item.patch = new TextDecoder('utf-8', { fatal: true }).decode(data)
              item.kind = 'text'
            } catch {
              item.kind = 'binary'
            }
          }
          if (net) {
            if (net.length) byFile.set(item.path, net)
            else byFile.delete(item.path)
          } else if (both || byFile.has(item.path)) result.limited = true
          else byFile.set(item.path, data)
        }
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
