// The rows of the shortage notice: what uses the most now, and stopping one of them. A row stops
// only after a new listing shows the same processes, by pid and start time, still in a row that may
// be stopped, so nothing that took over a pid since is ever touched, and another app's row reaches
// only the processes that were confirmed.

import path from 'node:path'
import type { Platform } from '@shared/platform'
import type { ShortageProcess, ShortageStopResult } from '@shared/yuyu/host-shortage'
import {
  START_SLACK_MS,
  isProcess,
  runTool,
  safeSubtreeSignalTargets,
  type ProcessControl,
  type ProcessId,
  type ProcessRow,
} from '../process-tree'
import type { ServingProcess } from '../agents'
import { groupProcesses, type ProcessGroup } from './groups'
import type { Short } from './monitor'
import { hasLinuxDesktop, listUsage, type UsageRow } from './usage'
import { endOnWindows } from './windows-end'

/** The rows shown at most, and what a process must use to take one. */
const ROWS = 6
const LEAST_MEMORY = 150 * 1024 * 1024
/** Writing this much a second fills 18 GB in an hour. */
export const HEAVY_WRITES = 5e6
/** How long the first look at what writes to the disk takes. */
const WRITES_SAMPLE_MS = 3_000
/** What a command gets to end by itself before it is killed, as much as Docker gives. */
const TERM_MS = 10_000
/** How long another app gets to quit before the row says it was asked. */
const QUIT_MS = 5_000
const POLL_MS = 200
const QUIT_TOOL_MS = 10_000
/** A simulated device ends its apps before it shuts down. */
const SHUTDOWN_MS = 30_000

/** The session an agent's process runs for, as a row names it. */
export type RowSession = NonNullable<ShortageProcess['session']>

export interface ShortageProcessesDeps {
  platform: Platform
  control: ProcessControl
  appName: string
  agents(): ServingProcess[]
  sessionOf(agent: ServingProcess): RowSession | null
  /** Ends what an agent's process runs the way the app does, keeping its sessions. */
  stopAgent(agent: ServingProcess): Promise<void>
  log(level: 'info' | 'warn', message: string): void
  /** The host's own process and the one that started it. */
  self?: number
  parent?: number
  usage?: () => Promise<UsageRow[]>
  desktop?: () => Promise<boolean>
  run?: typeof runTool
  now?: () => number
}

interface Writes extends ProcessId {
  written: number
}

// `terminate` is what the Dock's Quit does: the app may ask to save, and may stay. Unlike a script
// that tells the app to quit, it needs no permission to control other apps. The path is compared
// once more there, next to the request itself.
const MAC_QUIT_SCRIPT = `function run(argv) {
  ObjC.import('AppKit')
  const asked = []
  for (let i = 0; i + 1 < argv.length; i += 2) {
    const app = $.NSRunningApplication.runningApplicationWithProcessIdentifier(Number(argv[i]))
    if (app.isNil() || app.bundleURL.isNil()) continue
    if (ObjC.unwrap(app.bundleURL.path) === argv[i + 1] && app.terminate) asked.push(argv[i])
  }
  return asked.join(' ')
}`

/** What stopping a row may signal: all of it but the services the system runs for it. */
const signalled = ({ members, services }: ProcessGroup): UsageRow[] =>
  members.filter((row) => !services.has(row.pid))

export class ShortageProcesses {
  /** The rows last offered, by the id the clients got. */
  private offered = new Map<string, ProcessId[]>()
  /** Start times as first read: `ps` gives whole seconds, which shift from one listing to the next. */
  private started = new Map<number, number>()
  /** The simulated devices' names, by folder. */
  private devices = new Map<string, string>()
  private desktop = true
  private writes: { at: number; byPid: Map<number, Writes> } | null = null

  constructor(private readonly deps: ShortageProcessesDeps) {}

  private now(): number {
    return this.deps.now?.() ?? Date.now()
  }

  private async usage(): Promise<UsageRow[]> {
    const { platform, run } = this.deps
    if (platform === 'linux') this.desktop = await (this.deps.desktop ?? hasLinuxDesktop)()
    return (this.deps.usage ?? (() => listUsage(platform, run)))()
  }

  private groups(rows: readonly UsageRow[]): ProcessGroup[] {
    const { platform, appName } = this.deps
    return groupProcesses(rows, {
      platform,
      appName,
      self: this.deps.self ?? process.pid,
      parent: this.deps.parent ?? process.ppid,
      agents: this.deps.agents(),
      desktop: this.desktop,
    })
  }

  /** What uses the most of what is short. */
  async list(short: Short): Promise<ShortageProcess[]> {
    let rows = await this.usage()
    // What a process writes shows only between two looks, and an old one says nothing about now.
    if (short.disk && (!this.writes || this.now() - this.writes.at > 10 * 60_000)) {
      this.noteWrites(rows)
      await this.deps.control.delay(WRITES_SAMPLE_MS)
      rows = await this.usage()
    }
    const writing = short.disk ? this.noteWrites(rows) : new Map<number, number>()
    if (!short.disk) this.writes = null
    const sum = (group: ProcessGroup, of: (row: UsageRow) => number): number =>
      group.members.reduce((total, row) => total + of(row), 0)
    const measured = this.groups(rows).map((group) => ({
      group,
      memory: sum(group, (row) => row.memory),
      writes: sum(group, (row) => writing.get(row.pid) ?? 0),
    }))
    const shown = new Set<(typeof measured)[number]>()
    if (short.disk) {
      measured
        .filter(({ group, writes }) => writes >= HEAVY_WRITES && group.stop !== null)
        .sort((a, b) => b.writes - a.writes)
        .slice(0, short.memory ? ROWS / 2 : ROWS)
        .forEach((item) => shown.add(item))
    }
    if (short.memory) {
      const large = measured
        .filter(({ memory }) => memory >= LEAST_MEMORY)
        .sort((a, b) => b.memory - a.memory)
      // What the app started stops with one click, so the largest of it has a row in any case.
      const stopsNow = ({ group }: (typeof measured)[number]): boolean => group.stop === 'now'
      const ours = [...shown].some(stopsNow) ? undefined : large.find(stopsNow)
      if (ours) shown.add(ours)
      for (const item of large) if (shown.size < ROWS) shown.add(item)
    }
    await Promise.all([...shown].map(({ group }) => this.nameDevice(group)))
    this.forgetEnded(rows)
    this.offered = new Map()
    return [...shown]
      .sort((a, b) => (short.memory ? b.memory - a.memory : b.writes - a.writes))
      .map(({ group, memory, writes }) => {
        const id = this.offer(group)
        const session = group.agent ? this.deps.sessionOf(group.agent) : null
        return {
          id,
          kind: group.kind,
          name: group.name,
          memory,
          ...(writes >= HEAVY_WRITES ? { writing: Math.round(writes) } : {}),
          count: group.members.length,
          stop: group.stop,
          ...(group.holdsHost ? { holdsHost: true as const } : {}),
          ...(group.terminals ? { terminals: true as const } : {}),
          ...(session ? { session } : {}),
        }
      })
  }

  /** Stops a row it offered: at once when the app started it, else by asking it to quit. */
  async stop(id: string, confirmed: boolean): Promise<ShortageStopResult> {
    const wanted = this.offered.get(id)
    if (!wanted) return { outcome: 'gone' }
    const rows = await this.usage()
    const running = wanted.filter((item) => rows.some((row) => isProcess(row, item)))
    if (running.length === 0) return { outcome: 'gone' }
    const group = this.groups(rows).find((item) =>
      item.roots.some((row) => running.some((one) => isProcess(row, one))),
    )
    if (!group?.stop || (group.stop === 'confirm' && !confirmed)) return { outcome: 'refused' }
    const { log } = this.deps
    try {
      const left =
        group.kind === 'agent' && group.agent
          ? await this.stopAgent(group.agent)
          : group.stop === 'now' || group.own
            ? await this.stopTree(group, rows)
            : await this.askToQuit(group, running)
      const outcome = !left
        ? 'stopped'
        : group.stop === 'confirm' && !group.own
          ? 'asked'
          : 'failed'
      log('info', `Stopping ${group.kind} ${group.roots[0]!.pid} from the notice: ${outcome}`)
      return { outcome }
    } catch (error) {
      log(
        'warn',
        `Could not stop ${group.kind} ${group.roots[0]!.pid}: ${(error as Error).message}`,
      )
      return { outcome: 'failed' }
    }
  }

  private async stopAgent(agent: ServingProcess): Promise<boolean> {
    await this.deps.stopAgent(agent)
    if (await this.ended([agent], QUIT_MS)) return false
    const rows = await this.usage()
    if (!rows.some((row) => isProcess(row, agent))) return false
    const left = this.groups(rows).find((item) => item.roots.some((row) => isProcess(row, agent)))
    return left?.stop === 'now' ? this.stopTree(left, rows) : true
  }

  /** `SIGTERM`, then `SIGKILL` to what a new listing still shows; true when something is left. */
  private async stopTree(group: ProcessGroup, rows: readonly UsageRow[]): Promise<boolean> {
    const members = signalled(group)
    if (this.deps.platform === 'win32') {
      await endOnWindows(members, { force: true }, this.deps.run)
      return !(await this.ended(members, TERM_MS))
    }
    const asked = [...members, ...(await this.signalTree(members, rows, 'SIGTERM'))]
    if (await this.ended(asked, TERM_MS)) return false
    const killed = await this.signalTree(asked, rows, 'SIGKILL')
    return !(await this.ended([...asked, ...killed], TERM_MS))
  }

  /**
   * Signals those of a tree that still run, and what they started since it was listed: the full
   * listing takes a moment, in which a build starts the next compiler.
   */
  private async signalTree(
    members: readonly ProcessId[],
    listed: readonly UsageRow[],
    signal: NodeJS.Signals,
  ): Promise<ProcessRow[]> {
    const rows = await this.quickly(listed)
    const before = new Set(listed.map((row) => row.pid))
    const tree = rows.filter((row) => members.some((member) => isProcess(row, member)))
    // Grows as it is walked, so what a new process started is found too.
    for (const { pid } of tree) {
      for (const row of rows) {
        if (row.ppid === pid && !before.has(row.pid) && !tree.includes(row)) tree.push(row)
      }
    }
    this.signal(safeSubtreeSignalTargets(tree, rows), signal)
    return tree
  }

  /**
   * The processes once more, with start times by the clock of the full listing: `ps` on macOS, which
   * the figures there take longer than, and `/proc` on Linux, where `ps` can be two seconds off it.
   */
  private async quickly(listed: readonly UsageRow[]): Promise<readonly ProcessRow[]> {
    if (this.deps.platform === 'linux') return this.usage()
    return this.deps.control.list().catch(() => listed)
  }

  /** A simulated device's own name, such as "iPhone 17 Pro". */
  private async nameDevice(group: ProcessGroup): Promise<void> {
    const { device } = group
    if (!device) return
    let name = this.devices.get(device)
    if (name === undefined) {
      const file = path.posix.join(device, 'device.plist')
      const args = ['-extract', 'name', 'raw', '-o', '-', file]
      const read = (this.deps.run ?? runTool)('/usr/bin/plutil', args, QUIT_TOOL_MS)
      name = (await read.catch(() => '')).trim()
      if (name) this.devices.set(device, name)
    }
    if (name) group.name = name
  }

  /** Asks another app or command to end, and never forces it; true when it still runs. */
  private async askToQuit(group: ProcessGroup, confirmed: readonly ProcessId[]): Promise<boolean> {
    const { platform } = this.deps
    const run = this.deps.run ?? runTool
    // A second copy of an app may have opened since the row was shown.
    const roots = group.roots.filter((row) => confirmed.some((one) => isProcess(row, one)))
    if (group.device) {
      // Shuts it down as its own menu does, with what is installed on it kept.
      const udid = path.posix.basename(group.device)
      await run('/usr/bin/xcrun', ['simctl', 'shutdown', udid], SHUTDOWN_MS)
    } else if (group.bundle) {
      const asked = await run(
        '/usr/bin/osascript',
        [
          '-l',
          'JavaScript',
          '-e',
          MAC_QUIT_SCRIPT,
          ...roots.flatMap((row) => [String(row.pid), group.bundle!]),
        ],
        QUIT_TOOL_MS,
      )
      if (!asked.trim()) throw new Error('macOS would not ask it to quit')
    } else if (platform === 'win32') {
      await endOnWindows(roots, { force: false }, run)
    } else {
      this.signal(
        roots.map((row) => row.pid),
        'SIGTERM',
      )
      if (!(await this.ended(roots, QUIT_MS))) return true
      // It had its time to end what it started; what it left behind is asked as well.
      const now = await this.usage()
      const members = signalled(group)
      const left = now.filter((row) => members.some((member) => isProcess(row, member)))
      this.signal(safeSubtreeSignalTargets(left, now), 'SIGTERM')
      return false
    }
    return !(await this.ended(roots, QUIT_MS))
  }

  private signal(targets: number[], signal: NodeJS.Signals): void {
    for (const target of targets) {
      try {
        this.deps.control.kill(target, signal)
      } catch (error) {
        // ESRCH: it has ended, which is what was wanted. Anything else still runs, which `ended` sees.
        if ((error as NodeJS.ErrnoException).code === 'ESRCH') continue
        this.deps.log('warn', `Could not signal ${target}: ${(error as Error).message}`)
      }
    }
  }

  /** Waits until none of them runs, up to `ms`. */
  private async ended(processes: readonly ProcessId[], ms: number): Promise<boolean> {
    const { control } = this.deps
    const runs = ({ pid }: ProcessId): boolean => {
      try {
        control.kill(pid, 0)
        return true
      } catch {
        return false
      }
    }
    for (let waited = 0; ; waited += POLL_MS) {
      if (!processes.some(runs)) return true
      if (waited >= ms) return false
      await control.delay(POLL_MS)
    }
  }

  /** The id a client names a row by, the same while the row's first process runs. */
  private offer(group: ProcessGroup): string {
    const first = group.roots[0]
    if (!first) return group.key
    const known = this.started.get(first.pid)
    const startedAt =
      known !== undefined && Math.abs(known - first.startedAt) <= START_SLACK_MS
        ? known
        : first.startedAt
    this.started.set(first.pid, startedAt)
    const id = `${first.pid}-${Math.round(startedAt)}`
    this.offered.set(
      id,
      group.roots.map(({ pid, startedAt: at }) => ({ pid, startedAt: at })),
    )
    return id
  }

  private forgetEnded(rows: readonly UsageRow[]): void {
    const pids = new Set(rows.map((row) => row.pid))
    for (const pid of this.started.keys()) if (!pids.has(pid)) this.started.delete(pid)
  }

  /** Bytes a second each process has written since the last look. */
  private noteWrites(rows: readonly UsageRow[]): Map<number, number> {
    const at = this.now()
    const before = this.writes
    const rates = new Map<number, number>()
    const byPid = new Map<number, Writes>()
    for (const row of rows) {
      if (row.written === null) continue
      byPid.set(row.pid, { pid: row.pid, startedAt: row.startedAt, written: row.written })
      const last = before?.byPid.get(row.pid)
      if (!before || !last || at <= before.at || !isProcess(row, last)) continue
      const rate = ((row.written - last.written) * 1000) / (at - before.at)
      if (rate > 0) rates.set(row.pid, rate)
    }
    this.writes = { at, byPid }
    return rates
  }
}
