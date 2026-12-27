import { randomUUID } from 'node:crypto'
import { COMPUTER_LIVE_FEATURE } from '@shared/remote/computer-live'
import type { PairedDevice } from '@shared/remote/device'
import {
  sameRdRelayBinding,
  type RdRelayBinding,
  type RdRelayPrepared,
  type RdRelayReason,
} from '@shared/remote/rd-relay'
import type { ConnectionEnd } from './connection-end'
import { DataLaneRouter, type IncomingLaneRequest } from './data-lane'
import { bridgeRemoteDesktopDataLane } from './device-remote-desktop'
import type { MediaConnection } from './rd-media/line'
import type { RemoteServerOptions } from './server'

// Bound memory for unclaimed preparations. Active viewer limits are enforced by the node.
const MAX_PENDING = 64
const MAX_PENDING_PER_DEVICE = 8

const WITHDRAWN: ConnectionEnd = 'by this computer (authorization withdrawn)'

/** What ended this computer's registration at a node: a close code, or what it found itself. */
export function registrationLost(reason: RdRelayReason, code?: number): ConnectionEnd {
  if (code === 1006) return 'by a broken line (code 1006)'
  if (code !== undefined) return `by the node (code ${code})`
  return reason === 'unavailable' ? WITHDRAWN : 'by this computer (node stopped answering)'
}

export type RdRelayControlConnection = {
  device: PairedDevice | null
  supportsRdRelay: boolean
  helloAccount: string | null
}

interface LiveWindowRelay {
  owns(viewerId: string): boolean
  allowed(control: RdRelayControlConnection, viewerId: string): boolean
  open(
    request: IncomingLaneRequest,
    viewerId: string,
    signal: AbortSignal,
    release: () => void,
  ): void
}

export interface RdOffer {
  binding: RdRelayBinding
  /** The session that asked for it, the only one that may keep it past its connection. */
  session: object
  /** The session's connection; null while an open desktop waits for the session's next one. */
  control: RdRelayControlConnection | null
  /** Whether an earlier connection of the session opened it. */
  carried: boolean
  device: PairedDevice
  account: string
  abort: AbortController
  timer: ReturnType<typeof setTimeout>
  ready: boolean
  drop?: () => void
  /** When the device began to watch. */
  openedAt?: number
  /** What began to end it, where that is not what releases it. */
  end?: ConnectionEnd
}

/**
 * Only a live control connection may reserve a viewer, and only once per reservation. A desktop
 * the device has opened may outlive that connection, but not the session: it moves to the
 * session's next connection, which is checked as the first one was. Nothing else outlives it.
 */
export class RdRelayPreparations {
  private readonly offers = new Map<string, RdOffer>()

  constructor(
    private readonly options: RemoteServerOptions,
    private readonly live?: LiveWindowRelay,
  ) {}

  private eligible(device: PairedDevice): boolean {
    const { devices } = this.options
    return devices.isCurrent(device) && !devices.isProvisional(device.id)
  }

  private allowed(control: RdRelayControlConnection, binding: RdRelayBinding): boolean {
    const { viewerId, purpose } = binding
    if (purpose === undefined) return !this.live?.owns(viewerId)
    return purpose === COMPUTER_LIVE_FEATURE && this.live?.allowed(control, viewerId) === true
  }

  private current(offer: RdOffer): boolean {
    const { control } = offer
    return (
      !offer.abort.signal.aborted &&
      !!control?.device &&
      control.supportsRdRelay &&
      control.helloAccount === offer.account &&
      control.device.id === offer.device.id &&
      this.eligible(control.device) &&
      this.eligible(offer.device) &&
      this.options.account?.() === offer.account &&
      this.allowed(control, offer.binding)
    )
  }

  async prepare(
    session: object,
    control: RdRelayControlConnection,
    binding: RdRelayBinding,
    send: (value: RdRelayPrepared) => void,
  ): Promise<void> {
    const answer = (reason?: RdRelayReason): void =>
      send({ type: 'rd.prepared', ...binding, ...(reason ? { reason } : {}) })
    const { prepareRdRelay, openRemoteDesktopLanePort } = this.options
    const { device } = control
    if (!control.supportsRdRelay || !device || !this.eligible(device)) return answer('forbidden')
    if (!this.allowed(control, binding)) return answer('forbidden')
    if (!prepareRdRelay || !openRemoteDesktopLanePort) return answer('unavailable')
    const account = this.options.account?.()
    if (!account) return answer('signed-out')
    if (control.helloAccount !== account) return answer('forbidden')
    const existing = this.offers.get(binding.viewerId)
    if (existing) {
      if (
        existing.control !== control ||
        existing.drop ||
        !sameRdRelayBinding(existing.binding, binding)
      ) {
        return answer('forbidden')
      }
      if (existing.ready) answer()
      return
    }

    let pending = 0
    let devicePending = 0
    for (const offer of this.offers.values()) {
      if (offer.drop) continue
      pending++
      if (offer.device.id === device.id) devicePending++
      if (pending >= MAX_PENDING || devicePending >= MAX_PENDING_PER_DEVICE) return answer('failed')
    }

    const offer: RdOffer = {
      binding,
      session,
      device,
      account,
      control,
      carried: false,
      abort: new AbortController(),
      ready: false,
      timer: setTimeout(() => {
        if (!offer.ready) answer('failed')
        this.release(offer, 'by this computer (canceled here)')
      }, 30_000),
    }
    offer.timer.unref?.()
    this.offers.set(binding.viewerId, offer)
    let reason: RdRelayReason | null
    try {
      reason = await prepareRdRelay(binding, offer.abort.signal)
    } catch {
      reason = 'failed'
    }
    if (offer.abort.signal.aborted) return
    if (reason !== null || !this.current(offer)) {
      this.release(offer, WITHDRAWN)
      return answer(reason ?? 'forbidden')
    }
    // A device watches one desktop here. Asking for the next on a new connection, it has given up
    // the one it had, which would keep the control until its lane is found silent.
    if (binding.purpose === undefined) {
      for (const older of this.offers.values()) {
        if (older.session === session && older.carried) {
          this.release(older, 'by this computer (replaced by a newer picture)')
        }
      }
    }
    offer.ready = true
    offer.timer.refresh()
    answer()
  }

  /** Bind the socket to offers already ready when the trusted registration accepted it. */
  candidates(node: Pick<RdRelayBinding, 'regionId' | 'generation'>): RdOffer[] {
    return [...this.offers.values()].filter(
      ({ ready, drop, binding }) =>
        ready &&
        !drop &&
        binding.regionId === node.regionId &&
        binding.generation === node.generation,
    )
  }

  claim(
    candidates: readonly RdOffer[],
    device: PairedDevice,
    binding: RdRelayBinding,
    drop: () => void,
    rejected: () => void,
    media?: MediaConnection,
  ): { router: DataLaneRouter; release: (end: ConnectionEnd) => void } | null {
    const open = this.options.openRemoteDesktopLanePort
    const offer = this.offers.get(binding.viewerId)
    if (
      !open ||
      !offer ||
      !offer.ready ||
      !candidates.includes(offer) ||
      offer.drop ||
      !sameRdRelayBinding(binding, offer.binding) ||
      offer.device.id !== device.id ||
      !this.current(offer)
    ) {
      return null
    }
    offer.drop = drop
    const release = (end: ConnectionEnd): void => this.release(offer, end)
    const opened = (): void => {
      clearTimeout(offer.timer)
      offer.openedAt = this.now()
    }
    const refused = (): void => {
      offer.end ??= 'by this computer (canceled here)'
      rejected()
    }
    // Register only the authorized service on this socket, with no fallback handlers.
    const router = new DataLaneRouter()
    const live = this.live
    if (binding.purpose === COMPUTER_LIVE_FEATURE && live) {
      let used = false
      router.registerCore('computer-live', (request) => {
        if (
          used ||
          request.acceptVia !== 'rd-relay' ||
          request.via !== 'relay' ||
          request.viaMainRelay ||
          request.viaCommunityRelay ||
          request.device.id !== device.id ||
          request.meta?.v !== 1 ||
          request.meta.viewerId !== binding.viewerId ||
          !this.current(offer)
        ) {
          request.reject({
            code: 'forbidden',
            message: 'Invalid window stream',
            data: { reason: 'forbidden' },
          })
          return
        }
        used = true
        live.open(
          {
            ...request,
            accept: (options) => {
              const stream = request.accept(options)
              opened()
              return stream
            },
            reject: (error) => {
              request.reject(error)
              refused()
            },
          },
          binding.viewerId,
          offer.abort.signal,
          () => release('with its window'),
        )
      })
      return { router, release }
    }
    bridgeRemoteDesktopDataLane(router, open, this.options.log, {
      viewerId: binding.viewerId,
      rdSessionId: randomUUID(),
      media,
      signal: offer.abort.signal,
      active: opened,
      leaving: () => {
        offer.end ??= 'by this computer (canceled here)'
      },
      release: (by) =>
        release(
          by === 'device' ? 'by the device (stream closed)' : 'by this computer (canceled here)',
        ),
      rejected: refused,
    })
    return { router, release }
  }

  cancelViewer(control: RdRelayControlConnection, viewerId: string): void {
    const offer = this.offers.get(viewerId)
    if (offer?.control === control && offer.binding.purpose === COMPUTER_LIVE_FEATURE) {
      this.release(offer, 'with its window')
    }
  }

  /** The device gives one up, on the connection its session is on now. */
  cancel(control: RdRelayControlConnection, binding: RdRelayBinding): void {
    for (const offer of this.offers.values()) {
      if (offer.control === control && sameRdRelayBinding(binding, offer.binding)) {
        this.release(offer, 'by the device (canceled)')
      }
    }
  }

  /**
   * The session goes on on `control`, or waits for its device with null. The desktop it has open
   * goes along, to a connection that may have one; what it only reserved, and a window, do not.
   */
  move(session: object, control: RdRelayControlConnection | null): void {
    for (const offer of this.offers.values()) {
      if (offer.session !== session || offer.control === control) continue
      if (!offer.drop || offer.binding.purpose !== undefined) {
        this.release(offer, 'with its connection')
        continue
      }
      offer.control = control
      offer.carried = true
      if (control && !this.current(offer)) this.release(offer, WITHDRAWN)
    }
  }

  /** The session is over, and with it all it reserved or opened, on a connection or waiting. */
  end(session: object, end: ConnectionEnd): void {
    for (const offer of this.offers.values()) {
      if (offer.session === session) this.release(offer, end)
    }
  }

  /**
   * The device was removed or approved anew, or a hello named the account it has now. What it opened
   * under an earlier approval ends, and what waits for its session does unless the account is still
   * the same. While the session has a connection, that one's hello speaks for the account.
   */
  recheck(deviceId: string): void {
    const device = this.options.devices.get(deviceId)
    for (const offer of this.offers.values()) {
      if (offer.device.id !== deviceId) continue
      const account = offer.control ? offer.control.helloAccount : device?.account
      if (!this.eligible(offer.device) || account !== offer.account) this.release(offer, WITHDRAWN)
    }
  }

  reset(
    node?: Pick<RdRelayBinding, 'regionId' | 'generation'>,
    end: ConnectionEnd = WITHDRAWN,
  ): void {
    for (const offer of this.offers.values()) {
      if (
        !node ||
        (offer.binding.regionId === node.regionId && offer.binding.generation === node.generation)
      )
        this.release(offer, end)
    }
  }

  private now(): number {
    return (this.options.now ?? Date.now)()
  }

  private release(offer: RdOffer, end: ConnectionEnd): void {
    if (offer.abort.signal.aborted) return
    this.offers.delete(offer.binding.viewerId)
    clearTimeout(offer.timer)
    offer.abort.abort()
    if (!offer.drop) return
    const { openedAt } = offer
    const watched =
      openedAt === undefined
        ? 'never opened'
        : `watched ${Math.round((this.now() - openedAt) / 1000)} s`
    this.options.log('info', `Data lane: rd-relay closed ${offer.end ?? end}, ${watched}`)
    offer.drop()
  }
}
