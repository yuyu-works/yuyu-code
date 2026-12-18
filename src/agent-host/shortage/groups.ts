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
import { isDesktopShell, type UsageRow } from './usage'

export interface GroupContext {
  platform: Platform
  /** The host's own process. */
  self: number
  /** The process that started the host: the app's main process, or the daemon. */
  parent: number
  appName: string
  agents: readonly ServingProcess[]
  /** Linux: it shows a desktop, so a program may be an app with unsaved work. */
  desktop?: boolean
}

export interface ProcessGroup {
  /** The same group in the next listing has the same key. */
  key: string
  kind: ShortageKind
  name: string
  /** The processes it began with; stopping it starts from these. */
  roots: UsageRow[]
  members: UsageRow[]
  /** macOS: services the system runs for it and ends itself, such as a virtual machine's. */
  services: Set<number>
  stop: ShortageStop
  /** The host runs inside it. */
  holdsHost?: true
  /** A person's shells run in it, and end with it. */
  terminals?: true
  /** The app started it, so it is ended once confirmed, not only asked. */
  own?: true
  /** macOS: the app's bundle, which is asked to quit. */
  bundle?: string
  /** macOS: the folder of the simulated device, named by the id it is shut down by. */
  device?: string
  /** The agent this is, or the one whose command it is. */
  agent?: ServingProcess
}

const SHELLS = /^(?:sh|bash|zsh|dash|ash|ksh|csh|tcsh|fish|nu|elvish|pwsh|powershell|cmd)$/
/** Programs that hold a person's shells: ending one ends everything in them. */
const SHELL_HOLDERS =
  /^(?:tmux(?:: server)?|screen|zellij|dtach|abduco|shpool|sshd(?:-session)?|login|mosh-server|openconsole)$/i
/** Programs that run many unrelated things, so two of them are two rows. */
const RUNTIMES =
  /^(?:node|nodejs|bun|deno|python[\d.]*|ruby[\d.]*|perl[\d.]*|php[\d.]*|java|dotnet|electron)$/i

/** Package runners: an agent starts its MCP servers through them, and those go with the agent. */
const RUNNERS = /^(?:npm|npx|pnpm|yarn|bunx|uvx?|pipx|docker)(?:-cli)?(?:\.[cm]?js)?$/i

/** The daemon's processes, which Node.js runs: another host of this app, with sessions of its own. */
const DAEMON = /(?:^|[\\/])daemon[\\/](?:main|[a-z]+-host)\.cjs$/

/** A program's name without its folder, its `.exe` and a login shell's dash. */
function programOf(file: string | undefined): string {
  return (file ?? '')
    .replace(/^.*[\\/]/, '')
    .replace(/\.exe$/i, '')
    .replace(/^-/, '')
}

const nameOf = (row: UsageRow): string => programOf(row.argv[0] ?? row.exe ?? undefined)

const holdsShells = (row: UsageRow): boolean => SHELL_HOLDERS.test(nameOf(row).replace(/:$/, ''))

const isDaemon = (row: UsageRow): boolean =>
  RUNTIMES.test(programOf(row.exe ?? row.argv[0])) &&
  row.argv.slice(1, 6).some((word) => DAEMON.test(word))

/** What a shell does: hold a prompt, or run one command or script and end. */
export function shellUse(argv: readonly string[]): 'prompt' | 'command' | null {
  const program = programOf(argv[0]).toLowerCase()
  if (!SHELLS.test(program)) return null
  const words = argv.slice(1)
  if (program === 'cmd') {
    return words.some((word) => /^\/c/i.test(word)) ? 'command' : 'prompt'
  }
  if (program === 'pwsh' || program === 'powershell') {
    if (words.some((word) => /^[-/]noe/i.test(word))) return 'prompt'
    // It takes any start of an option's name.
    for (let i = 0; i < words.length; i++) {
      const word = words[i]!
      if (/^[-/](?:ex.*|ep|v.*|w.*|inp.*|if|o.*|conf.*|cus.*|psc.*|set.*)$/i.test(word)) i++
      else if (!/^[-/]/.test(word) || /^[-/](?:c(?:om.*)?|co|e|ec|en.*|f.*)$/i.test(word)) {
        return 'command'
      }
    }
    return 'prompt'
  }
  for (let i = 0; i < words.length; i++) {
    const word = words[i]!
    if (/^--(?:rcfile|init-file|init-command)$/.test(word) || word === '-C') i++
    else if (/^-(?:[a-z]*c|s)$/i.test(word)) return 'command'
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
  const start = (
    key: string,
    make: () => Pick<ProcessGroup, 'kind' | 'name' | 'stop' | 'bundle' | 'device' | 'agent'>,
  ) => {
    let group = groups.get(key)
    if (!group) {
      group = { key, roots: [], members: [], services: new Set(), ...make() }
      groups.set(key, group)
    }
    return group
  }
  const selfGroup = (): ProcessGroup =>
    start('self', () => ({ kind: 'self', name: context.appName, stop: null }))

  /** The shells the app started, in its terminals. */
  const ownShells = new Set<ProcessGroup>()
  const ours = (group: ProcessGroup | null): boolean =>
    group !== null &&
    (group.key === 'self' ||
      group.agent !== undefined ||
      (group.kind === 'command' && group.stop === 'now') ||
      ownShells.has(group))
  const shell = (row: UsageRow): ProcessGroup =>
    start(`shell:${row.pid}`, () => ({ kind: 'shell', name: nameOf(row), stop: null }))

  /** Whether a person's shell runs somewhere below it. */
  const opensShells = (row: UsageRow, seen = new Set<number>()): boolean => {
    if (seen.has(row.pid)) return false
    seen.add(row.pid)
    return (children.get(row.pid) ?? []).some(
      (child) =>
        parentOf(child) === row && (shellUse(child.argv) === 'prompt' || opensShells(child, seen)),
    )
  }

  // Windows can only force a program without a window, so one the app did not start stays.
  const elsewhere: ShortageStop = platform === 'win32' ? null : 'confirm'

  const command = (row: UsageRow, mine: boolean, agent?: ServingProcess): ProcessGroup =>
    start(`command:${row.pid}`, () => ({
      kind: 'command',
      name: commandName(row, children),
      stop: mine ? 'now' : elsewhere,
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
    if (row.system || row.pid === 1) {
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
    const desktop = platform === 'linux' && context.desktop
    if (
      platform === 'darwin' ||
      (platform === 'linux' && !desktop) ||
      RUNTIMES.test(program) ||
      shellUse(row.argv) !== null
    ) {
      const group = command(row, false)
      // Several apps may share one Electron, so each is a row, but they are apps all the same.
      if (desktop && /^electron$/i.test(program)) group.stop = null
      return group
    }
    return start(`app:${row.exe ?? program}`, () => ({
      kind: 'app',
      name: row.label || program,
      // Linux has no way to ask an app to quit that lets it ask about unsaved work.
      stop: platform === 'linux' ? null : 'confirm',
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
    const above = place(parent)
    if (isDaemon(row)) {
      if (above?.kind === 'self') return above
      return start(`copy:${row.pid}`, () => ({ kind: 'self', name: context.appName, stop: null }))
    }
    // Every app opened since it started may be below it.
    if (row.system && isDesktopShell(row.exe)) return root(row)
    if (holdsShells(row)) return shell(row)
    if (shellUse(row.argv) === 'prompt') {
      const group = shell(row)
      if (ours(above)) ownShells.add(group)
      return group
    }
    if (parent && holdsShells(parent)) {
      // Whoever started it, people attach to it from anywhere, so what runs in it may be theirs.
      return platform === 'darwin' && bundleOf(row.exe) !== null ? root(row) : command(row, false)
    }
    if (parent && shellUse(parent.argv) === 'prompt') {
      // macOS tells an app from a command, and asks the app to quit, since it may hold unsaved work.
      const opened = platform === 'darwin' && bundleOf(row.exe) !== null
      return opened ? root(row) : command(row, ours(above))
    }
    if (above?.kind === 'agent' && shellUse(row.argv) === 'command' && !throughRunner(row)) {
      return command(row, true, above.agent)
    }
    const starts =
      simulatorOf(row) !== null ||
      !above ||
      above.kind === 'shell' ||
      (above.kind === 'system' && !row.system) ||
      parent?.own === false
    if (!starts) {
      if (parent && above.services.has(parent.pid)) above.services.add(row.pid)
      return above
    }
    if (simulatorOf(row) !== null) return root(row)
    // macOS starts an app's services itself, and a program whose parent ended has none left; the
    // app it holds responsible says whose both are.
    const responsible =
      row.responsible && row.responsible !== row.pid ? byPid.get(row.responsible) : undefined
    const owner = responsible?.own ? place(responsible) : null
    if (owner) {
      const bundle = bundleOf(row.exe)
      if (bundle !== null && bundle === owner.bundle) return owner
      if (row.system) {
        owner.services.add(row.pid)
        return owner
      }
      if (bundle === null) return command(row, owner.key === 'self' && !opensShells(row))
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
    if (group.services.has(row.pid)) continue
    if (!parent || placed.get(parent.pid) !== group) group.roots.push(row)
  }

  for (const group of groups.values()) {
    if (group.kind !== 'shell') continue
    for (const row of group.roots) {
      const seen = new Set<number>()
      for (let at = parentOf(row); at && !seen.has(at.pid); at = parentOf(at)) {
        seen.add(at.pid)
        const holder = placed.get(at.pid)
        if (holder?.kind !== 'app' && holder?.kind !== 'command') continue
        holder.terminals = true
        if (holder.kind === 'app' || !holder.stop) continue
        // One that runs on its own, as tmux does, may be attached to from anywhere.
        const above = holder.roots.map((from) => placed.get(parentOf(from)?.pid ?? 0))
        const alone = above.every((from) => !from || from.kind === 'system')
        if (alone) holder.stop = null
        else if (holder.stop === 'now') Object.assign(holder, { stop: 'confirm', own: true })
      }
    }
  }
  for (const group of groups.values()) {
    if (group.members.some((row) => held.has(row.pid))) {
      group.stop = null
      group.holdsHost = true
    }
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
