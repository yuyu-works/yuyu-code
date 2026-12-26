// When a host's computer runs short of memory or disk space, and what uses the most there. Read
// only while a client watches, sent only to the clients watching, and never kept.

import type { HostAppIssue } from '../agent-host'
import type { MemoryState } from '../idle-release'

/** How long a `host.shortage.watch` lasts unless the client asks again. */
export const SHORTAGE_LEASE_MS = 90_000

// Disk space is counted in decimal units, as Finder and drive makers count it.
const GB = 1e9

/**
 * A disk is short below this much free space: 10 GB, which a few builds or one worktree's
 * dependencies fill, but at most 5% of the disk, since 10 GB free of 64 GB is usual. A small
 * server's disk is short below 2 GB all the same, unless that is over 10% of it.
 */
export function diskLimit(total: number): number {
  return Math.max(Math.min(10 * GB, total * 0.05), Math.min(2 * GB, total * 0.1))
}

/** A short disk has room again at this many times the limit, so it does not flicker around it. */
const DISK_ROOM = 1.25
/** Memory has room again at this share available; `critical`, which is short, ends at 10%. */
const MEMORY_ROOM_PERCENT = 15
/** macOS's pressure level at which the system compresses and swaps to find memory. */
const PRESSURE_WARNING = 2

/** One reading of a resource: short, with room again, between the two, or not known. */
export type Room = 'short' | 'between' | 'room' | 'unknown'

export interface MemoryFigures {
  /** The state idle sessions follow. */
  state: MemoryState
  /** macOS's pressure level, which decides there. */
  pressure?: number
  /** Bytes a program could still get without the system compressing or swapping. */
  available: number
  total: number
}

export interface DiskFigures {
  name: string
  free: number
  total: number
}

/**
 * Memory is short when it is critical, as idle sessions see it, and on macOS as soon as the system
 * reports pressure. `tight` alone, under 20% available, is not: that is still 12 GB of 64 GB.
 */
export function memoryRoom({ state, pressure, available, total }: MemoryFigures): Room {
  if (state === 'unknown') return 'unknown'
  if (state === 'critical') return 'short'
  if (pressure !== undefined) return pressure >= PRESSURE_WARNING ? 'short' : 'room'
  return (available / total) * 100 >= MEMORY_ROOM_PERCENT ? 'room' : 'between'
}

export function diskRoom(disk: DiskFigures | null): Room {
  if (!disk || disk.total <= 0) return 'unknown'
  const limit = diskLimit(disk.total)
  if (disk.free < limit) return 'short'
  return disk.free >= limit * DISK_ROOM ? 'room' : 'between'
}

/**
 * What a row stands for: an agent, a command or server, another app, a simulated iPhone or other
 * device, this app itself, a part of the system, or a shell.
 */
export type ShortageKind = 'agent' | 'command' | 'app' | 'simulator' | 'self' | 'system' | 'shell'

/**
 * How a row stops: at once with everything it started, only after the user confirms and then by
 * asking it to quit, or not from here.
 */
export type ShortageStop = 'now' | 'confirm' | null

export interface ShortageProcess {
  /** Names the row in `host.shortage.stop`; only the host knows which processes it holds. */
  id: string
  kind: ShortageKind
  /** An app's name, an agent's, a device's, or the command as a person would have typed it. */
  name: string
  /** Bytes, of all its processes. */
  memory: number
  /** Bytes it writes per second, once it writes a lot. */
  writing?: number
  /** How many processes the row holds. */
  count: number
  stop: ShortageStop
  /** The host itself runs inside it. */
  holdsHost?: true
  /** A person's terminals run in it, and close with it. */
  terminals?: true
  /** The session an agent or its command runs for. */
  session?: {
    id: string
    title: string | null
    /** It is answering, or something it started still runs. */
    busy: boolean
    /** Other sessions the same process serves. */
    others: number
  }
}

export interface HostShortage {
  /** Present while memory is short. */
  memory?: { available: number; total: number }
  /** Present while the disk is short. */
  disk?: DiskFigures
  /** What uses the most, the largest first; null until it is read, or when it cannot be. */
  processes: ShortageProcess[] | null
  /** The processes could not be listed. */
  unlisted?: true
}

/** Resource state shared by watch answers and `host.shortage` events. */
export interface HostShortageState {
  shortage: HostShortage | null
}

export interface HostShortageAnswer extends HostShortageState {
  /** Only for paired devices. Null clears a stall. Omission leaves its status unchanged. */
  app?: HostAppIssue | null
}

export interface ShortageStopResult {
  /**
   * `stopped`: it no longer runs. `asked`: it was asked to quit and still runs, perhaps to let the
   * user save. `gone`: it had already ended. `refused`: it may not be stopped from here any more.
   */
  outcome: 'stopped' | 'asked' | 'gone' | 'refused' | 'failed'
}

export type ShortageResource = 'memory' | 'disk'

/** What is left to show once what the user sent away is taken out; null when nothing is. */
export function undismissed(
  shortage: HostShortage | undefined,
  dismissed: readonly ShortageResource[] = [],
): HostShortage | null {
  if (!shortage) return null
  const { processes, unlisted } = shortage
  const memory = dismissed.includes('memory') ? undefined : shortage.memory
  const disk = dismissed.includes('disk') ? undefined : shortage.disk
  if (!memory && !disk) return null
  // The list names who uses either; only who uses what is left to show belongs to it.
  const rows =
    !memory && shortage.memory
      ? processes?.filter(({ writing }) => writing !== undefined)
      : !disk && shortage.disk
        ? processes?.map((process) => ({ ...process, writing: undefined }))
        : processes
  return {
    ...(memory ? { memory } : {}),
    ...(disk ? { disk } : {}),
    processes: rows ?? null,
    ...(unlisted ? { unlisted } : {}),
  }
}

/** What stays sent away: a resource with room again may show the next time it runs short. */
export function stillDismissed(
  shortage: HostShortage | null,
  dismissed: readonly ShortageResource[] = [],
): ShortageResource[] {
  return dismissed.filter((resource) => shortage?.[resource])
}

/** A host too old to know `host.shortage.watch` reports no shortage and no app status. */
export async function shortageAnswer(
  answer: Promise<HostShortageAnswer>,
): Promise<HostShortageAnswer> {
  try {
    return await answer
  } catch (error) {
    if ((error as { code?: unknown } | null)?.code === 'unknown_method') return { shortage: null }
    throw error
  }
}
