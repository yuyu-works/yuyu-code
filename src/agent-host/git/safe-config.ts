// Limit background Git reads without changing writes, transports, signing or content filters.
import type { Stats } from 'node:fs'
import * as fs from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'

const GIT_GLOBAL_VALUE_FLAGS = new Set([
  '-C',
  '-c',
  '--git-dir',
  '--work-tree',
  '--namespace',
  '--super-prefix',
  '--config-env',
])

export const NETWORK_GIT_SUBCOMMANDS: ReadonlySet<string> = new Set([
  'fetch',
  'pull',
  'push',
  'ls-remote',
  'clone',
])

const DIFF_CAPABLE_GIT_SUBCOMMANDS: ReadonlySet<string> = new Set([
  'diff',
  'show',
  'log',
  'diff-tree',
  'diff-index',
  'diff-files',
])

const TEXTCONV_ONLY_GIT_SUBCOMMANDS: ReadonlySet<string> = new Set(['blame', 'annotate'])

const MAX_CONFIG_FILES = 64
const MAX_INCLUDE_DEPTH = 10
const MAX_CONFIG_BYTES = 1024 * 1024
const MAX_CACHE_ENTRIES = 128

export interface ParsedGitInvocation {
  subcommand: string | null
  subcommandIndex: number
  /** First non-option token after `subcommand` (before `--`), e.g. `list` in `stash list`. */
  nextArg: string | null
  nextArgIndex: number
  /** Working directory after applying any `-C <dir>` global flags. */
  effectiveCwd: string | undefined
  /** Explicit `--git-dir` flag or `GIT_DIR` env var, if set. */
  explicitGitDir: string | undefined
}

export function isGitExecutable(file: string): boolean {
  const base = file.replace(/^.*[\\/]/, '').toLowerCase()
  return base === 'git' || base === 'git.exe'
}

export function parseGitInvocation(
  args: readonly string[],
  cwd: string | undefined,
  env?: NodeJS.ProcessEnv,
): ParsedGitInvocation {
  let effectiveCwd = cwd
  let explicitGitDir: string | undefined
  let subcommand: string | null = null
  let subcommandIndex = -1

  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!
    if (arg === '--') break
    if (GIT_GLOBAL_VALUE_FLAGS.has(arg)) {
      const value = args[i + 1]
      if (value !== undefined) {
        if (arg === '-C') {
          effectiveCwd = effectiveCwd ? path.resolve(effectiveCwd, value) : path.resolve(value)
        } else if (arg === '--git-dir') {
          explicitGitDir = effectiveCwd ? path.resolve(effectiveCwd, value) : path.resolve(value)
        }
      }
      i++
      continue
    }
    if (arg.startsWith('--git-dir=')) {
      const value = arg.slice('--git-dir='.length)
      if (value !== '') {
        explicitGitDir = effectiveCwd ? path.resolve(effectiveCwd, value) : path.resolve(value)
      }
      continue
    }
    if (arg.startsWith('-C') && arg.length > 2) {
      const value = arg.slice(2)
      effectiveCwd = effectiveCwd ? path.resolve(effectiveCwd, value) : path.resolve(value)
      continue
    }
    if (arg.startsWith('-')) continue
    subcommand = arg
    subcommandIndex = i
    break
  }

  if (explicitGitDir === undefined && env?.GIT_DIR) {
    explicitGitDir = effectiveCwd
      ? path.resolve(effectiveCwd, env.GIT_DIR)
      : path.resolve(env.GIT_DIR)
  }

  let nextArg: string | null = null
  let nextArgIndex = -1
  if (subcommandIndex >= 0) {
    for (let i = subcommandIndex + 1; i < args.length; i++) {
      const arg = args[i]!
      if (arg === '--') break
      if (arg.startsWith('-')) continue
      nextArg = arg
      nextArgIndex = i
      break
    }
  }

  return {
    subcommand,
    subcommandIndex,
    nextArg,
    nextArgIndex,
    effectiveCwd,
    explicitGitDir,
  }
}

const READ_COMMANDS = new Set([
  ...DIFF_CAPABLE_GIT_SUBCOMMANDS,
  ...TEXTCONV_ONLY_GIT_SUBCOMMANDS,
  'status',
  'rev-parse',
  'rev-list',
  'for-each-ref',
  'ls-files',
  'ls-tree',
  'cat-file',
  'merge-base',
  'merge-tree',
])

function isRead(args: readonly string[], parsed: ParsedGitInvocation): boolean {
  const { subcommand, subcommandIndex } = parsed
  if (!subcommand) return false
  const action = args[subcommandIndex + 1]
  if (subcommand === 'stash') return action === 'list' || action === 'show'
  if (subcommand === 'worktree') return action === 'list'
  if (subcommand === 'branch') {
    let list = false
    for (const arg of args.slice(subcommandIndex + 1)) {
      if (arg === '--') return list
      if (!arg.startsWith('-')) {
        if (!list) return false
      } else if (/^-[larv]+$/.test(arg)) {
        if (arg.includes('l')) list = true
      } else if (/^--(?:list|(?:no-)?(?:contains|merged)|points-at)(?:=.*)?$/.test(arg)) {
        list = true
      } else if (
        !/^--(?:show-current|all|remotes|verbose|no-color|no-column|(?:format|sort|color)=.*)$/.test(
          arg,
        )
      ) {
        return false
      }
    }
    return true
  }
  return READ_COMMANDS.has(subcommand)
}

/**
 * Ensures diff- and blame-capable subcommands never invoke repo-configured `diff.external`,
 * `diff.<name>.command`, or `diff.<name>.textconv` drivers.
 */
export function withSafeDiffArgs(
  args: readonly string[],
  parsed: Pick<ParsedGitInvocation, 'subcommand' | 'subcommandIndex' | 'nextArg' | 'nextArgIndex'>,
): readonly string[] {
  const { subcommand, subcommandIndex, nextArg, nextArgIndex } = parsed
  if (subcommand === null || subcommandIndex < 0) return args

  const isStashShow = subcommand === 'stash' && nextArg === 'show' && nextArgIndex >= 0
  const isDiff = DIFF_CAPABLE_GIT_SUBCOMMANDS.has(subcommand) || isStashShow
  const isTextconvOnly = !isDiff && TEXTCONV_ONLY_GIT_SUBCOMMANDS.has(subcommand)
  if (!isDiff && !isTextconvOnly) return args

  let insertAt = isStashShow ? nextArgIndex + 1 : subcommandIndex + 1
  if (subcommand === 'diff' && args[insertAt] === '--no-index') {
    insertAt += 1
  }

  let hasNoExtDiff = !isDiff
  let hasNoTextconv = false
  for (let i = insertAt; i < args.length; i++) {
    const token = args[i]!
    if (token === '--') break
    if (token === '--no-ext-diff') hasNoExtDiff = true
    if (token === '--no-textconv') hasNoTextconv = true
  }

  const additions: string[] = []
  if (!hasNoExtDiff) additions.push('--no-ext-diff')
  if (!hasNoTextconv) additions.push('--no-textconv')
  if (additions.length === 0) return args

  return [...args.slice(0, insertAt), ...additions, ...args.slice(insertAt)]
}

/** Appends git `-c` key/value pairs through `GIT_CONFIG_COUNT` without clobbering prior entries. */
export function appendGitConfig(
  env: NodeJS.ProcessEnv,
  entries: readonly (readonly [string, string])[],
): NodeJS.ProcessEnv {
  if (entries.length === 0) return env
  const existing = Number.parseInt(env.GIT_CONFIG_COUNT ?? '0', 10)
  let index = Number.isInteger(existing) && existing >= 0 ? existing : 0
  const next: NodeJS.ProcessEnv = { ...env }
  for (const [key, value] of entries) {
    next[`GIT_CONFIG_KEY_${index}`] = key
    next[`GIT_CONFIG_VALUE_${index}`] = value
    index += 1
  }
  next.GIT_CONFIG_COUNT = String(index)
  return next
}

export interface GitConfigFs {
  stat(
    file: string,
  ): Promise<Pick<Stats, 'isDirectory' | 'isFile' | 'size' | 'ino' | 'mtimeMs' | 'ctimeMs'>>
  readFile(file: string, encoding: 'utf8'): Promise<string>
}

const MAX_WAIT_MS = 1000
const BACKOFF_MS = 30_000
type MonitorSetting = { include: string } | { program: boolean }
const cache = new Map<string, { signature: string; settings: MonitorSetting[] }>()

type Listener<T> = (result: T) => void
const directories = new Map<string, Set<Listener<string | null>>>()
const monitors = new Map<string, Set<Listener<boolean>>>()
const retryAt = new Map<string, number>()
const linkedDirs = new Map<string, string>()

function remember<T>(map: Map<string, T>, key: string, value: T): void {
  if (map.size >= MAX_CACHE_ENTRIES && !map.has(key)) map.delete(map.keys().next().value!)
  map.set(key, value)
}

export function clearSafeGitConfigCache(): void {
  cache.clear()
  directories.clear()
  monitors.clear()
  retryAt.clear()
  linkedDirs.clear()
}

/** Parse only local monitor settings and includes, in the order Git reads them. */
async function monitorSettings(file: string, disk: GitConfigFs): Promise<MonitorSetting[]> {
  const settings: MonitorSetting[] = []
  try {
    const info = await disk.stat(file)
    if (!info.isFile() || info.size > MAX_CONFIG_BYTES) return settings
    const signature = [info.ino, info.size, info.mtimeMs, info.ctimeMs].join(':')
    const cached = cache.get(file)
    if (cached?.signature === signature) return cached.settings
    let section = ''
    for (let line of (await disk.readFile(file, 'utf8')).replace(/\\\r?\n/g, '').split(/\r?\n/)) {
      line = line.trimStart()
      if (line.startsWith('[')) {
        const header = /^\[\s*([\w-]+)(?:\s+"(?:[^"\\]|\\.)*")?\s*\]/.exec(line)
        section = header?.[1]?.toLowerCase() ?? ''
        if (!header) continue
        line = line.slice(header[0].length).trimStart()
      }
      const entry = /^(fsmonitor|path)\s*(?:=\s*(.*)|[;#].*)?$/i.exec(line)
      if (!entry) continue
      const key = entry[1]!.toLowerCase()
      const raw = entry[2] ?? ''
      let value = ''
      let quoted = false
      for (let i = 0; i < raw.length; i++) {
        const char = raw[i]!
        if (!quoted && (char === '#' || char === ';')) break
        if (char === '"') quoted = !quoted
        else if (char === '\\') value += raw[++i] ?? ''
        else value += char
      }
      value = value.trimEnd()
      if (section === 'core' && key === 'fsmonitor') {
        settings.push({ program: value !== '' && !/^(true|false|yes|no|on|off|0|1)$/i.test(value) })
      } else if ((section === 'include' || section === 'includeif') && key === 'path' && value) {
        settings.push({
          include: value.startsWith('~/')
            ? path.join(homedir(), value.slice(2))
            : path.resolve(path.dirname(file), value),
        })
      }
    }
    remember(cache, file, { signature, settings })
  } catch {
    // Missing local config leaves global settings in effect.
  }
  return settings
}

async function readPointer(file: string, disk: GitConfigFs): Promise<string | undefined> {
  try {
    const stat = await disk.stat(file)
    if (stat.isFile() && stat.size <= 4096) return (await disk.readFile(file, 'utf8')).trim()
  } catch {
    // Most repositories have no commondir.
  }
  return undefined
}

async function findGitDir(cwd: string, disk: GitConfigFs): Promise<string | null> {
  let dir = path.resolve(cwd)
  while (true) {
    const marker = path.join(dir, '.git')
    try {
      if ((await disk.stat(marker)).isDirectory()) return marker
      const target = /^gitdir:\s*(.+)$/.exec((await readPointer(marker, disk)) ?? '')?.[1]
      if (target) return path.resolve(dir, target)
    } catch {
      // Git also accepts a working directory below the repository root.
    }
    const parent = path.dirname(dir)
    if (parent === dir) return null
    dir = parent
  }
}

async function localMonitorProgram(gitDir: string, disk: GitConfigFs): Promise<boolean> {
  const common = await readPointer(path.join(gitDir, 'commondir'), disk)
  let program = false
  let remaining = MAX_CONFIG_FILES
  async function visit(file: string, depth: number): Promise<void> {
    if (depth > MAX_INCLUDE_DEPTH || remaining-- <= 0) return
    for (const setting of await monitorSettings(file, disk)) {
      if ('include' in setting) await visit(setting.include, depth + 1)
      else program = setting.program
    }
  }
  await visit(path.resolve(gitDir, common || '.', 'config'), 0)
  await visit(path.join(gitDir, 'config.worktree'), 0)
  return program
}

interface ConfigWait {
  timeoutMs?: number
  signal?: AbortSignal
  disk?: GitConfigFs | null
}

// Share the underlying I/O, but release each caller on its own deadline or abort.
// A disconnected disk may never answer, so do not retain timed-out waiters.
function sharedRead<T>(
  pending: Map<string, Set<Listener<T>>>,
  key: string,
  load: () => Promise<T>,
  missing: T,
  deadline: number,
  signal?: AbortSignal,
): Promise<T | undefined> {
  const now = Date.now()
  if (signal?.aborted || (retryAt.get(key) ?? 0) > now || deadline <= now) {
    return Promise.resolve(undefined)
  }
  const waiting = pending.get(key) ?? new Set<Listener<T>>()
  if (!pending.has(key)) {
    if (pending.size >= MAX_CACHE_ENTRIES) return Promise.resolve(undefined)
    pending.set(key, waiting)
    const complete = (value: T) => {
      if (pending.get(key) === waiting) pending.delete(key)
      for (const done of waiting) done(value)
    }
    void load().then(complete, () => complete(missing))
  }
  return new Promise((resolve) => {
    const done = (value?: T) => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
      waiting.delete(done)
      resolve(value)
    }
    const abort = () => done()
    const timer = setTimeout(() => {
      remember(retryAt, key, Date.now() + BACKOFF_MS)
      done()
    }, deadline - now)
    waiting.add(done)
    signal?.addEventListener('abort', abort, { once: true })
  })
}

async function disableMonitor(parsed: ParsedGitInvocation, wait: ConfigWait): Promise<boolean> {
  const { effectiveCwd: cwd, explicitGitDir } = parsed
  if (wait.disk === null) return false
  const disk = wait.disk ?? fs
  const deadline = Date.now() + Math.min(MAX_WAIT_MS, wait.timeoutMs ?? MAX_WAIT_MS)
  let gitDir = explicitGitDir
  if (!gitDir) {
    if (!cwd) return false
    const marker = path.resolve(cwd, '.git')
    // Reuse a worktree pointer only during a pending check or its backoff.
    const known = linkedDirs.get(marker) ?? marker
    if ((retryAt.get(known) ?? 0) > Date.now()) return true
    if (monitors.has(known)) gitDir = known
    else {
      linkedDirs.delete(marker)
      const directory = await sharedRead(
        directories,
        marker,
        () => findGitDir(cwd, disk),
        null,
        deadline,
        wait.signal,
      )
      if (directory === null) return false
      if (directory === undefined) return true
      if (directory !== marker) remember(linkedDirs, marker, directory)
      gitDir = directory
    }
  }
  return (
    (await sharedRead(
      monitors,
      gitDir,
      () => localMonitorProgram(gitDir, disk),
      false,
      deadline,
      wait.signal,
    )) ?? true
  )
}

export async function hardenGitExec(
  args: readonly string[],
  env: NodeJS.ProcessEnv,
  cwd: string | undefined,
  wait: ConfigWait = {},
): Promise<{ args: readonly string[]; env: NodeJS.ProcessEnv }> {
  const parsed = parseGitInvocation(args, cwd, env)
  if (!isRead(args, parsed)) return { args, env }
  const overrides: Array<[string, string]> = [
    ['core.hooksPath', '/dev/null'],
    ['core.pager', 'cat'],
    ['core.alternateRefsCommand', ''],
    ['log.showSignature', 'false'],
    ['gc.auto', '0'],
    ['maintenance.auto', 'false'],
  ]
  if (await disableMonitor(parsed, wait)) overrides.push(['core.fsmonitor', 'false'])
  return {
    args: withSafeDiffArgs(args, parsed),
    env: appendGitConfig({ ...env, GIT_PAGER: 'cat' }, overrides),
  }
}
