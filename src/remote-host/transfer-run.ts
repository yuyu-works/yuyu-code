// What keeps a file transfer going. A transfer whose connection is lost goes on over the next one,
// from where it stopped. One on a direct connection that turns out slow tries a relay and stays
// there only when that is clearly faster; a direct connection that fails makes way for a relay too.

import { BlockList, isIP } from 'node:net'
import { networkInterfaces, type NetworkInterfaceInfo } from 'node:os'
import { portErrorCode } from '@shared/port-rpc'
import type { RemoteTransferFailure, RemoteTransferPhase } from '@shared/remote/transfers'
import type { ClientDataLane, OpenDataStreamOptions } from './data-lane'

/** A transfer's end that another try would not change, with why. */
export class TransferFailure extends Error {
  constructor(
    readonly failure: RemoteTransferFailure,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options)
    this.name = 'TransferFailure'
  }
}

/** Why a transfer ended, for the interface to word. */
export function transferFailureOf(error: unknown): RemoteTransferFailure {
  if (error instanceof TransferFailure) return error.failure
  switch (portErrorCode(error)) {
    case 'ENOSPC':
    case 'EDQUOT':
      return 'disk_full'
    case 'EACCES':
    case 'EPERM':
    case 'EROFS':
    case 'forbidden':
      return 'no_access'
    case 'ENOENT':
    case 'not_found':
      return 'not_found'
    case 'unavailable':
    case 'timeout':
      return 'connection_lost'
    case 'host_offline':
      return 'unreachable'
    default:
      return 'failed'
  }
}

export interface TransferTiming {
  /** How long a connection's speed is measured before it is judged. */
  windowMs: number
  /** Skipped before that, while the connection still speeds up. */
  settleMs: number
  tickMs: number
  /** A direct connection at least this fast is never compared with a relay. */
  slowBytesPerSec: number
  /** Nor is one that would be done this soon. */
  nearlyDoneMs: number
  /** How long until a direct connection that was compared may be again. */
  compareAgainMs: number
  /** How long a transfer tries to go on without one more byte arriving. */
  giveUpMs: number
  /** The wait before the next try, by how many in a row moved nothing. */
  retryMs: readonly number[]
}

export const TRANSFER_TIMING: TransferTiming = {
  windowMs: 5_000,
  settleMs: 1_000,
  tickMs: 1_000,
  slowBytesPerSec: 1024 * 1024,
  nearlyDoneMs: 10_000,
  compareAgainMs: 5 * 60_000,
  giveUpMs: 2 * 60_000,
  retryMs: [500, 1_000, 2_000, 4_000, 5_000],
}

/** The relay keeps a transfer only when it is at least this many times as fast. */
const CLEARLY_FASTER = 1.5

/** What a transfer needs of the connection it runs on. */
export type TransferLane = Pick<ClientDataLane, 'routeKind' | 'via' | 'closed'>

/** How far an attempt is, read while it runs. */
export interface TransferPace {
  /** Bytes the other side has of this attempt. */
  moved: number
  /** Bytes still to go, or null when nobody knows. */
  left: number | null
  /** Whether going on over another connection costs little. */
  movable: boolean
}

/** One connection's worth of a transfer. */
export interface TransferAttempt {
  /** Ends the attempt: the user cancelled, or it goes on over another connection. */
  signal: AbortSignal
  /** Whether `signal` ended it for another connection. */
  moving(): boolean
  /** What the stream is to be opened with. */
  open: Pick<OpenDataStreamOptions, 'relayOnly' | 'onLane'>
  /** The stream is open; its speed counts from here. */
  opened(pace: () => TransferPace): void
  /** The host answered: a connection lost from here on is worth another. */
  started(): void
}

export interface TransferRunOptions {
  signal?: AbortSignal
  /** Asked for after a try that failed, so what is wrong on this computer is said as it is. */
  retry?: boolean
  /** Has a connection through a relay ready; without it a transfer keeps to what it gets. */
  readyRelay?(signal: AbortSignal): Promise<void>
  /** The connection an attempt runs on. */
  onLane?(lane: ClientDataLane): void
  onPhase?(phase: RemoteTransferPhase | null): void
  timing?: Partial<TransferTiming>
  /** This computer's networks, for which addresses share one with it. */
  interfaces?(): NodeJS.Dict<NetworkInterfaceInfo[]>
}

/** Networks that reach further than the wire they look like. */
const TUNNEL_INTERFACE = /^(?:utun|tun|tap|wg|zt|ppp|ipsec)|tailscale|wireguard|zerotier/i

/** Whether `host` is on a network this computer is on itself, not through a VPN. */
export function onSameNetwork(
  host: string,
  interfaces: NodeJS.Dict<NetworkInterfaceInfo[]> = networkInterfaces(),
): boolean {
  if (host.toLowerCase().endsWith('.local') || host === 'localhost') return true
  const family = isIP(host)
  if (family === 0) return false
  const type = family === 4 ? 'ipv4' : 'ipv6'
  const near = new BlockList()
  for (const [name, entries] of Object.entries(interfaces)) {
    if (TUNNEL_INTERFACE.test(name)) continue
    for (const { address, cidr, family: own } of entries ?? []) {
      const prefix = Number(cidr?.split('/')[1])
      if (own.toLowerCase() !== type || !Number.isInteger(prefix)) continue
      near.addSubnet(address, prefix, type)
    }
  }
  return near.check(host, type)
}

/** Waits `ms`, or less once `signal` aborts. */
function pause(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve()
    const done = (): void => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    signal?.addEventListener('abort', done, { once: true })
  })
}

/** The speed of one attempt, over its last few seconds. */
class Speed {
  private readonly marks: { at: number; moved: number }[] = []
  private readonly since = Date.now()

  constructor(private readonly timing: TransferTiming) {}

  /** Bytes a second, or null before it has run long enough to say. */
  read(moved: number): number | null {
    const now = Date.now()
    if (now - this.since < this.timing.settleMs) return null
    this.marks.push({ at: now, moved })
    while (this.marks.length > 1 && now - this.marks[1]!.at >= this.timing.windowMs) {
      this.marks.shift()
    }
    const first = this.marks[0]!
    const took = now - first.at
    return took < this.timing.windowMs ? null : ((moved - first.moved) * 1000) / took
  }
}

/** Runs `attempt` until it ends, over as many connections as that takes. */
export async function runTransfer<T>(
  attempt: (attempt: TransferAttempt) => Promise<T>,
  options: TransferRunOptions = {},
): Promise<T> {
  const timing = { ...TRANSFER_TIMING, ...options.timing }
  const { signal: cancelled, readyRelay } = options
  let relayOnly = false
  let started = false
  let idleTries = 0
  let directLost = 0
  let movedAt = Date.now()
  let compareAt = 0
  /** The direct connection's speed while a relay has yet to beat it. */
  let toBeat: number | null = null

  for (;;) {
    const hop = new AbortController()
    const signal = cancelled ? AbortSignal.any([cancelled, hop.signal]) : hop.signal
    let lane: ClientDataLane | null = null
    let pace: (() => TransferPace) | null = null
    let watch: ReturnType<typeof setInterval> | null = null
    let readying = false
    let over = false

    const look = (speed: Speed): void => {
      const { moved, left, movable } = pace!()
      const rate = speed.read(moved)
      if (rate === null || over || hop.signal.aborted) return
      if (toBeat !== null) {
        const direct = toBeat
        toBeat = null
        if (movable && left !== 0 && rate < direct * CLEARLY_FASTER) {
          relayOnly = false
          hop.abort()
        }
        return
      }
      if (!readyRelay || readying || !movable || left === 0 || rate >= timing.slowBytesPerSec)
        return
      if (Date.now() < compareAt || !lane || !farDirect(lane, options)) return
      if (left !== null && left < (rate * timing.nearlyDoneMs) / 1000) return
      compareAt = Date.now() + timing.compareAgainMs
      readying = true
      readyRelay(signal).then(
        () => {
          if (over || signal.aborted) return
          toBeat = rate
          relayOnly = true
          hop.abort()
        },
        () => {},
      )
    }

    try {
      return await attempt({
        signal,
        moving: () => hop.signal.aborted && cancelled?.aborted !== true,
        open: {
          ...(relayOnly ? { relayOnly } : {}),
          onLane: (next) => {
            lane = next
            options.onLane?.(next)
          },
        },
        opened: (read) => {
          // An attempt may open a second stream, as to check what the first one brought.
          if (watch) clearInterval(watch)
          if (pace?.().moved) movedAt = Date.now()
          pace = read
          const speed = new Speed(timing)
          watch = setInterval(() => look(speed), timing.tickMs)
        },
        started: () => {
          started = true
          options.onPhase?.(null)
        },
      })
    } catch (error) {
      over = true
      if (cancelled?.aborted) throw error
      if ((pace as (() => TransferPace) | null)?.().moved) {
        movedAt = Date.now()
        idleTries = 0
      }
      if (hop.signal.aborted) continue

      const used = lane as ClientDataLane | null
      if (!connectionLost(error, used, pace !== null, started)) {
        // Nothing of the host's answered, so this says why it could not be reached.
        if (!used && pace === null && options.onLane && portErrorCode(error) !== null) {
          throw new TransferFailure('unreachable', messageOf(error), { cause: error })
        }
        throw error
      }
      if (Date.now() - movedAt >= timing.giveUpMs) {
        throw new TransferFailure('connection_lost', messageOf(error), { cause: error })
      }
      toBeat = null
      if (relayOnly) {
        // Whatever connects first, then: the direct connection may be all there is.
        relayOnly = false
        compareAt = 0
      } else if (readyRelay && used && 'address' in used.via && used.routeKind !== 'ssh') {
        directLost++
        relayOnly = farDirect(used, options) || directLost > 1
      }
      options.onPhase?.('reconnecting')
      await pause(timing.retryMs[Math.min(idleTries, timing.retryMs.length - 1)]!, cancelled)
      idleTries++
      if (cancelled?.aborted) throw error
    } finally {
      over = true
      if (watch) clearInterval(watch)
    }
  }
}

/** Whether `lane` is a direct connection a relay could beat, as one on the same network is not. */
function farDirect(lane: TransferLane, options: TransferRunOptions): boolean {
  const { via } = lane
  if (!('address' in via) || lane.routeKind === 'ssh') return false
  return !onSameNetwork(via.address.host, options.interfaces?.())
}

/** Whether `error` came of the connection, so another one may go on. */
function connectionLost(
  error: unknown,
  lane: TransferLane | null,
  opened: boolean,
  started: boolean,
): boolean {
  if (error instanceof TransferFailure) return false
  const code = portErrorCode(error)
  if (opened) {
    return lane?.closed ? code !== 'forbidden' : code === 'unavailable' || code === 'timeout'
  }
  // Opening failed on a connection: lost with it, or the host turned the transfer down.
  if (lane) return lane.closed ? code !== 'forbidden' : code === 'timeout'
  return started && code !== 'not_found' && code !== 'invalid_params'
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
