// Sorts processes into the rows a person would recognise, and says which of them may be stopped: an
// agent, each command it or a terminal runs, other apps with all their helpers, this app itself.
// A row is only ever offered for stopping when every rule here lets it, so anything not understood
// stays without a button.

import path from 'node:path'
import type { Platform } from '@shared/platform'
import type { ShortageKind, ShortageStop } from '@shared/yuyu/host-shortage'
import { commandTitle, typedTitle } from '../../terminal-host/command-title'
import { START_SLACK_MS, isProcess } from '../process-tree'
import type { ServingProcess } from '../agents'
import type { UsageRow } from './usage'

export interface GroupContext {
  platform: Platform
  /** The host's own process. */
  self: number
  /** The process that started the host: the app's main process, or the daemon. */
  parent: number
  appName: string
  agents: readonly ServingProcess[]
}

export interface ProcessGroup {
  /** The same group in the next listing has the same key. */
  key: string
  kind: ShortageKind
  name: string
  /** The processes it began with; stopping it starts from these. */
  roots: UsageRow[]
  members: UsageRow[]
  stop: ShortageStop
  /** macOS: the app's bundle, which is asked to quit. */
  bundle?: string
  /** macOS: the folder of the simulated device, named by the id it is shut down by. */
  device?: string
  /** The agent this is, or the one whose command it is. */
  agent?: ServingProcess
}

const SHELLS = /^(?:sh|bash|zsh|dash|ash|ksh|fish|pwsh|powershell|cmd)$/
/** Programs that hold a person's shells: ending one ends everything in them. */
const SHELL_HOLDERS = /^(?:tmux(?:: server)?|screen|zellij|sshd(?:-session)?|login|mosh-server)$/
/** Programs that run many unrelated things, so two of them are two rows. */
const RUNTIMES =
  /^(?:node|nodejs|bun|deno|python[\d.]*|ruby[\d.]*|perl[\d.]*|php[\d.]*|java|dotnet|electron)$/i

/** Package runners: an agent starts its MCP servers through them, and those go with the agent. */
const RUNNERS = /^(?:npm|npx|pnpm|yarn|bunx|uvx?|pipx|docker)(?:-cli)?(?:\.[cm]?js)?$/i

/** A program's name without its folder, its `.exe` and a login shell's dash. */
function programOf(file: string | undefined): string {
  return (file ?? '')
    .replace(/^.*[\\/]/, '')
    .replace(/\.exe$/i, '')
    .replace(/^-/, '')
}

const nameOf = (row: UsageRow): string => programOf(row.argv[0] ?? row.exe ?? undefined)

/** What a shell does: hold a prompt, or run one command or script and end. */
export function shellUse(argv: readonly string[]): 'prompt' | 'command' | null {
  const program = programOf(argv[0]).toLowerCase()
  if (!SHELLS.test(program)) return null
  const words = argv.slice(1)
  if (program === 'cmd') {
    return words.some((word) => /^\/c/i.test(word)) ? 'command' : 'prompt'
  }
  if (program === 'pwsh' || program === 'powershell') {
    if (words.some((word) => /^-noexit$/i.test(word))) return 'prompt'
    return words.some((word) => /^-(?:c|command|e|ec|encodedcommand|f|file)$/i.test(word))
      ? 'command'
      : 'prompt'
  }
  for (let i = 0; i < words.length; i++) {
    const word = words[i]!
    if (/^--(?:rcfile|init-file|init-command)$/.test(word) || word === '-C') i++
    else if (/^-[a-z]*c$/i.test(word)) return 'command'
    else if (!word.startsWith('-')) return 'command'
  }
  return 'prompt'
}

/** The first process of a simulated device, which names the device's folder. */
const SIMULATOR = /^(\/.*\/CoreSimulator\/Devices\/[0-9A-F-]{36})\//

const BUNDLE = /^(\/.*?\.app)\/Contents\//

/** The outermost app a macOS program belongs to, so a helper counts with its app. */
export const bundleOf = (exe: string | null): string | null => BUNDLE.exec(exe ?? '')?.[1] ?? null

const simulatorOf = ({ argv }: UsageRow): string | null =>
  programOf(argv[0]) === 'launchd_sim' ? (SIMULATOR.exec(argv[1] ?? '')?.[1] ?? null) : null

export function groupProcesses(rows: readonly UsageRow[], context: GroupContext): ProcessGroup[] {
  const { platform } = context
  const byPid = new Map(rows.map((row) => [row.pid, row]))
  const children = new Map<number, UsageRow[]>()
  for (const row of rows) {
    const list = children.get(row.ppid)
    if (list) list.push(row)
    else children.set(row.ppid, [row])
  }
  // A parent that started after its child took the pid of the real one.
  const parentOf = (row: UsageRow): UsageRow | null => {
    const parent = row.ppid > 0 && row.ppid !== row.pid ? byPid.get(row.ppid) : undefined
    return parent && parent.startedAt <= row.startedAt + START_SLACK_MS ? parent : null
  }

  // The app and whatever it was started from: none of it may go while the host runs.
  const held = new Set<number>()
  for (let row = byPid.get(context.self) ?? null; row && !held.has(row.pid); row = parentOf(row)) {
    held.add(row.pid)
  }
  // An orphaned host's parent is the system's first process, which is not the app.
  const appRoot = context.parent > 1 ? context.parent : context.self
  const appBundle = bundleOf(byPid.get(appRoot)?.exe ?? null)

  const groups = new Map<string, ProcessGroup>()
  const placed = new Map<number, ProcessGroup | null>()
  const start = (key: string, make: () => Omit<ProcessGroup, 'key' | 'roots' | 'members'>) => {
    let group = groups.get(key)
    if (!group) {
      group = { key, roots: [], members: [], ...make() }
      groups.set(key, group)
    }
    return group
  }
  const selfGroup = (): ProcessGroup =>
    start('self', () => ({ kind: 'self', name: context.appName, stop: null }))

  const ours = (group: ProcessGroup | null): boolean =>
    group !== null &&
    (group.key === 'self' ||
      group.agent !== undefined ||
      (group.kind === 'command' && group.stop === 'now') ||
      (group.kind === 'shell' && group.roots.some((row) => ours(place(parentOf(row))))))

  const command = (row: UsageRow, mine: boolean, agent?: ServingProcess): ProcessGroup =>
    start(`command:${row.pid}`, () => ({
      kind: 'command',
      name: commandName(row, children),
      stop: mine ? 'now' : 'confirm',
      ...(agent ? { agent } : {}),
    }))

  /** The group a process that no other of its own app started begins or joins. */
  const root = (row: UsageRow): ProcessGroup => {
    const bundle = platform === 'darwin' ? bundleOf(row.exe) : null
    const name = bundle !== null ? path.posix.basename(bundle, '.app') : row.label
    if (bundle !== null && bundle === appBundle) return selfGroup()
    // Another copy of this app may hold sessions of its own, so it is no app to quit from here, and
    // what it runs is not this one's to stop without asking.
    if (name === context.appName) {
      return start(`copy:${bundle ?? row.exe}`, () => ({ kind: 'self', name, stop: null }))
    }
    const device = simulatorOf(row)
    if (device !== null) {
      return start(`simulator:${device}`, () => ({
        kind: 'simulator',
        name: 'Simulator',
        stop: 'confirm',
        device,
      }))
    }
    if (row.system) {
      return start(`system:${nameOf(row)}`, () => ({
        kind: 'system',
        name: nameOf(row),
        stop: null,
      }))
    }
    if (bundle !== null) {
      return start(`app:${bundle}`, () => ({
        kind: 'app',
        name: path.posix.basename(bundle, '.app'),
        bundle,
        stop: 'confirm',
      }))
    }
    const program = programOf(row.exe ?? row.argv[0])
    if (SHELL_HOLDERS.test(nameOf(row))) {
      return start(`shell:${row.pid}`, () => ({ kind: 'shell', name: nameOf(row), stop: null }))
    }
    if (platform === 'darwin' || RUNTIMES.test(program) || shellUse(row.argv) !== null) {
      return command(row, false)
    }
    return start(`app:${row.exe ?? program}`, () => ({
      kind: 'app',
      name: row.label || program,
      stop: 'confirm',
    }))
  }

  const place = (row: UsageRow | null): ProcessGroup | null => {
    if (!row) return null
    const known = placed.get(row.pid)
    if (known !== undefined) return known
    // Read before its parents are, so a loop between reused pids ends here.
    placed.set(row.pid, null)
    const group = locate(row)
    placed.set(row.pid, group)
    return group
  }

  const locate = (row: UsageRow): ProcessGroup | null => {
    const parent = parentOf(row)
    const agent = context.agents.find((item) => isProcess(row, item))
    if (agent) {
      return start(`agent:${row.pid}`, () => ({
        kind: 'agent',
        name: agent.name,
        agent,
        stop: 'now',
      }))
    }
    if (row.pid === context.self || row.pid === appRoot) return selfGroup()
    if (shellUse(row.argv) === 'prompt') {
      return start(`shell:${row.pid}`, () => ({ kind: 'shell', name: nameOf(row), stop: null }))
    }
    if (parent && shellUse(parent.argv) === 'prompt') {
      // An app opened from a terminal is still asked to quit, since it may hold unsaved work.
      const opened = platform === 'darwin' && bundleOf(row.exe) !== null
      return opened ? root(row) : command(row, ours(place(parent)))
    }
    const above = place(parent)
    if (above?.kind === 'agent' && shellUse(row.argv) === 'command' && !throughRunner(row)) {
      return command(row, true, above.agent)
    }
    const starts =
      simulatorOf(row) !== null ||
      !above ||
      above.kind === 'shell' ||
      (above.kind === 'system' && !row.system) ||
      parent?.own === false
    if (!starts) return above
    if (simulatorOf(row) !== null) return root(row)
    // macOS starts an app's services itself, and a program whose parent ended has none left; the
    // app it holds responsible says whose both are.
    const responsible =
      row.responsible && row.responsible !== row.pid ? byPid.get(row.responsible) : undefined
    const owner = responsible?.own ? place(responsible) : null
    if (owner) {
      const bundle = bundleOf(row.exe)
      if (row.system || (bundle !== null && bundle === owner.bundle)) return owner
      if (bundle === null) return command(row, owner.key === 'self')
    }
    return root(row)
  }

  /** Whether a package runner stands between a process and the agent above it. */
  const throughRunner = (row: UsageRow): boolean => {
    for (let at = parentOf(row); at && placed.get(at.pid)?.kind === 'agent'; at = parentOf(at)) {
      const script = programOf(at.argv[0]) === 'node' ? programOf(at.argv[1]) : nameOf(at)
      if (RUNNERS.test(script)) return true
    }
    return false
  }

  for (const row of rows) {
    if (row.own !== true) continue
    const group = place(row)
    if (!group) continue
    group.members.push(row)
    const parent = parentOf(row)
    if (!parent || placed.get(parent.pid) !== group) group.roots.push(row)
  }

  for (const group of groups.values()) {
    if (group.members.some((row) => held.has(row.pid))) group.stop = null
    if (group.bundle) {
      // Its helpers may have no parent left; the app itself is what can be asked to quit.
      const own = `${group.bundle}/Contents/MacOS/`
      const main = group.roots.filter((row) => row.exe?.startsWith(own))
      if (main.length > 0) group.roots = main
    }
    if (group.roots.length === 0) group.stop = null
  }
  return [...groups.values()].filter((group) => group.members.length > 0)
}

/** The command as a person would have typed it, out of the shell that was started to run it. */
function commandName(row: UsageRow, children: ReadonlyMap<number, UsageRow[]>): string {
  let at = row
  for (let depth = 0; depth < 4 && shellUse(at.argv) === 'command'; depth++) {
    const below = (children.get(at.pid) ?? []).filter((child) => child.own === true)
    if (below.length === 0) break
    at = below.reduce((most, child) => (child.memory > most.memory ? child : most))
  }
  if (at === row && shellUse(row.argv) === 'command') {
    // Claude Code wraps what it runs: `zsh -c 'source ... && eval "pnpm dev" ...'`.
    const text = row.argv.slice(1).join(' ')
    const typed = /\beval (['"])(.+?)\1/.exec(text)?.[2] ?? text.replace(/^(?:-\S+\s+)+/, '')
    if (typed) return typedTitle(typed)
  }
  return commandTitle(at.argv) ?? nameOf(at)
}
