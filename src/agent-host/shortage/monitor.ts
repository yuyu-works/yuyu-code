// Watches the computer's memory and disk space for the clients that show a session, and tells them
// while either is short. With room it only reads the two figures, every CALM_READ_MS; processes are
// listed only while something is short and a client wants the list. The app probe needs no reads.

import type { HostEvent } from '@shared/agent-host'
import {
  SHORTAGE_LEASE_MS,
  diskRoom,
  memoryRoom,
  type DiskFigures,
  type HostAppIssue,
  type HostShortage,
  type HostShortageState,
  type MemoryFigures,
  type Room,
  type ShortageProcess,
  type ShortageStopResult,
} from '@shared/yuyu/host-shortage'
import { watchMain, type MainProbe } from './main-response'

export const CALM_READ_MS = 30_000
/** A short reading counts once another one this much later is short too. */
export const CONFIRM_MS = 5_000
export const SHORT_READ_MS = 10_000
/** Room must last this long before the notice goes. */
export const RELIEF_MS = 60_000

export interface ShortageFigures {
  memory: MemoryFigures
  disk: DiskFigures | null
}

/** Which resources are short, for the list to say who uses them. */
export interface Short {
  memory: boolean
  disk: boolean
}

export interface ShortageMonitorDeps {
  main?: MainProbe
  read(): Promise<ShortageFigures>
  list(short: Short): Promise<ShortageProcess[]>
  stop(id: string, confirmed: boolean): Promise<ShortageStopResult>
  /** How often the processes may be listed. */
  listMs: number
  send(portIds: string[], event: HostEvent): void
  log(level: 'info' | 'warn', message: string): void
  now?: () => number
}

/** One resource's way in and out of being short, so a figure around the limit does not flicker. */
export class Gauge {
  short = false
  private shortSince: number | null = null
  private roomSince: number | null = null
  private readAt = -Infinity

  /** A reading may start a shortage, once confirmed. */
  get pending(): boolean {
    return !this.short && this.shortSince !== null
  }

  read(room: Room, now: number): void {
    const gap = now - this.readAt
    // A reading that failed says nothing, so what held before still does.
    if (room === 'unknown') return
    this.readAt = now
    if (!this.short) {
      if (room !== 'short') this.shortSince = null
      else if (this.shortSince === null) this.shortSince = now
      else if (now - this.shortSince >= CONFIRM_MS) {
        this.short = true
        this.shortSince = null
        this.roomSince = null
      }
      return
    }
    if (room !== 'room') {
      this.roomSince = null
      return
    }
    // After a time nobody watched, one reading with room is enough.
    this.roomSince ??= gap >= RELIEF_MS ? now - RELIEF_MS : now
    if (now - this.roomSince >= RELIEF_MS) {
      this.short = false
      this.roomSince = null
    }
  }
}

interface Watcher {
  until: number
  list: boolean
}

export class ShortageMonitor {
  private readonly watchers = new Map<string, Watcher>()
  private readonly memory = new Gauge()
  private readonly disk = new Gauge()
  private figures: ShortageFigures | null = null
  private readAt = -Infinity
  private reading: Promise<void> | null = null
  private processes: ShortageProcess[] | null = null
  private unlisted = false
  private listedAt = -Infinity
  private listing: Promise<void> | null = null
  private timer: ReturnType<typeof setTimeout> | null = null
  private stopped = false
  private failed = false

  private readonly probe?: ReturnType<typeof watchMain>
  private issue?: HostAppIssue

  constructor(private readonly deps: ShortageMonitorDeps) {
    const { main } = deps
    if (main?.desktop) {
      const changed = (issue: HostAppIssue | undefined): void => {
        this.issue = issue
        this.tell()
        // Phones have no resource watch. Only the app state goes to these ports.
        const devices = main.devices()
        this.tellApp(devices.filter((id) => !this.watchers.has(id)))
      }
      this.probe = watchMain(main, () => this.now(), deps.log, changed)
    }
  }

  get app(): HostAppIssue | undefined {
    return this.issue
  }

  mainAnswered(): void {
    if (!this.stopped) this.probe?.answered()
  }

  deviceConnected(portId: string): void {
    if (this.issue) this.tellApp([portId])
  }

  private tellApp(ports: string[]): void {
    if (ports.length) {
      this.deps.send(ports, {
        type: 'host.shortage',
        shortage: null,
        ...(this.issue ? { app: this.issue } : {}),
      })
    }
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now()
  }

  /** Watches for a port, or renews its watch, and answers what is short now. */
  async watch(portId: string, list: boolean): Promise<HostShortageState> {
    if (this.stopped) throw new Error('The host is shutting down.')
    const now = this.now()
    this.watchers.set(portId, { until: now + SHORTAGE_LEASE_MS, list })
    if (now - this.readAt >= CONFIRM_MS) await this.read()
    this.listSoon()
    this.schedule()
    return this.state()
  }

  unwatch(portId: string): void {
    if (this.watchers.delete(portId)) this.schedule()
  }

  portClosed(portId: string): void {
    this.unwatch(portId)
  }

  stop(): void {
    this.stopped = true
    this.probe?.stop()
    this.watchers.clear()
    this.schedule()
  }

  /** Stops a row the list offered, then shows what is left. */
  async stopProcess(id: string, confirmed: boolean): Promise<ShortageStopResult> {
    const result = await this.deps.stop(id, confirmed)
    if (result.outcome !== 'refused') {
      await this.listing
      this.listedAt = -Infinity
      this.listSoon()
    }
    return result
  }

  state(): HostShortageState {
    const app = this.issue ? { app: this.issue } : {}
    const { figures } = this
    if (!figures || (!this.memory.short && !this.disk.short)) return { shortage: null, ...app }
    const shortage: HostShortage = {
      ...(this.memory.short
        ? { memory: { available: figures.memory.available, total: figures.memory.total } }
        : {}),
      ...(this.disk.short && figures.disk ? { disk: figures.disk } : {}),
      processes: this.processes,
      ...(this.unlisted ? { unlisted: true as const } : {}),
    }
    return { shortage, ...app }
  }

  private expire(): void {
    const now = this.now()
    for (const [portId, { until }] of this.watchers) {
      if (until <= now) this.watchers.delete(portId)
    }
  }

  private schedule(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    this.expire()
    if (this.stopped || this.watchers.size === 0) return
    const pending = this.memory.pending || this.disk.pending
    const short = this.memory.short || this.disk.short
    const wait = pending ? CONFIRM_MS : short ? SHORT_READ_MS : CALM_READ_MS
    this.timer = setTimeout(
      () => void this.tick(),
      Math.max(0, this.readAt + wait - this.now(), this.failed ? wait : 0),
    )
    this.timer.unref?.()
  }

  private async tick(): Promise<void> {
    this.expire()
    if (this.stopped || this.watchers.size === 0) return
    await this.read()
    this.listSoon()
    this.schedule()
  }

  /** Reads both figures, one read at a time, and tells the watchers what changed. */
  private read(): Promise<void> {
    this.reading ??= this.measure().finally(() => (this.reading = null))
    return this.reading
  }

  private async measure(): Promise<void> {
    let figures: ShortageFigures
    try {
      figures = await this.deps.read()
      this.failed = false
    } catch (error) {
      if (!this.failed) {
        this.deps.log('warn', `Could not read the free memory and space: ${message(error)}`)
      }
      this.failed = true
      return
    }
    const now = this.now()
    const before: Short = { memory: this.memory.short, disk: this.disk.short }
    this.readAt = now
    this.memory.read(memoryRoom(figures.memory), now)
    this.disk.read(diskRoom(figures.disk), now)
    // A figure that could not be read leaves the last one standing.
    this.figures = {
      memory:
        figures.memory.state === 'unknown' && this.figures ? this.figures.memory : figures.memory,
      disk: figures.disk ?? this.figures?.disk ?? null,
    }
    const short = this.memory.short || this.disk.short
    if (before.memory !== this.memory.short || before.disk !== this.disk.short) {
      // The last list was made for something else.
      this.listedAt = -Infinity
      this.processes = null
      this.unlisted = false
      this.deps.log('info', this.summary())
    }
    if (short || before.memory || before.disk) this.tell()
  }

  private summary(): string {
    const parts = [
      ...(this.memory.short ? ['memory'] : []),
      ...(this.disk.short ? ['disk space'] : []),
    ]
    return parts.length > 0 ? `Short of ${parts.join(' and ')}` : 'Memory and disk have room again'
  }

  /** Lists the processes when something is short, a client wants them and the last list is old. */
  private listSoon(): void {
    const short: Short = { memory: this.memory.short, disk: this.disk.short }
    if ((!short.memory && !short.disk) || this.listing || this.stopped) return
    if (![...this.watchers.values()].some(({ list }) => list)) return
    if (this.now() - this.listedAt < this.deps.listMs) return
    this.listedAt = this.now()
    this.listing = this.deps
      .list(short)
      .then(
        (processes) => {
          this.processes = processes
          this.unlisted = false
        },
        (error: unknown) => {
          this.deps.log('warn', `Could not list what uses the computer: ${message(error)}`)
          this.processes = null
          this.unlisted = true
        },
      )
      .finally(() => {
        this.listing = null
        if (short.memory !== this.memory.short || short.disk !== this.disk.short) {
          // Something else runs short since, which this list was not made for.
          this.processes = null
          this.listSoon()
        } else {
          this.tell()
        }
      })
  }

  private tell(): void {
    this.expire()
    if (this.watchers.size === 0) return
    this.deps.send([...this.watchers.keys()], { type: 'host.shortage', ...this.state() })
  }
}

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error))
