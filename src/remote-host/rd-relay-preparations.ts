import { randomUUID } from 'node:crypto'
import { COMPUTER_LIVE_FEATURE } from '@shared/remote/computer-live'
import type { PairedDevice } from '@shared/remote/device'
import {
  sameRdRelayBinding,
  type RdRelayBinding,
  type RdRelayPrepared,
  type RdRelayReason,
} from '@shared/remote/rd-relay'
import { DataLaneRouter, type IncomingLaneRequest } from './data-lane'
import { bridgeRemoteDesktopDataLane } from './device-remote-desktop'
import type { RemoteServerOptions } from './server'

// Bound memory for unclaimed preparations. Active viewer limits are enforced by the node.
const MAX_PENDING = 64
const MAX_PENDING_PER_DEVICE = 8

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
  control: RdRelayControlConnection
  device: PairedDevice
  account: string
  abort: AbortController
  timer: ReturnType<typeof setTimeout>
  ready: boolean
  drop?: () => void
}

/** Only a live control connection may reserve a viewer, and only once per reservation. */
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
    return (
      !offer.abort.signal.aborted &&
      offer.control.supportsRdRelay &&
      offer.control.helloAccount === offer.account &&
      offer.control.device?.id === offer.device.id &&
      this.eligible(offer.device) &&
      this.options.account?.() === offer.account &&
      this.allowed(offer.control, offer.binding)
    )
  }

  async prepare(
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
      device,
      account,
      control,
      abort: new AbortController(),
      ready: false,
      timer: setTimeout(() => {
        if (!offer.ready) answer('failed')
        this.release(offer)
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
      this.release(offer)
      return answer(reason ?? 'forbidden')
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
  ): { router: DataLaneRouter; release: () => void } | null {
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
    const release = (): void => this.release(offer)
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
              clearTimeout(offer.timer)
              return stream
            },
            reject: (error) => {
              request.reject(error)
              rejected()
            },
          },
          binding.viewerId,
          offer.abort.signal,
          release,
        )
      })
      return { router, release }
    }
    bridgeRemoteDesktopDataLane(router, open, this.options.log, {
      viewerId: binding.viewerId,
      rdSessionId: randomUUID(),
      signal: offer.abort.signal,
      active: () => clearTimeout(offer.timer),
      release,
      rejected,
    })
    return { router, release }
  }

  cancelViewer(control: RdRelayControlConnection, viewerId: string): void {
    const offer = this.offers.get(viewerId)
    if (offer?.control === control && offer.binding.purpose === COMPUTER_LIVE_FEATURE) {
      this.release(offer)
    }
  }

  cancel(control: RdRelayControlConnection, binding?: RdRelayBinding): void {
    for (const offer of this.offers.values()) {
      if (offer.control === control && (!binding || sameRdRelayBinding(binding, offer.binding))) {
        this.release(offer)
      }
    }
  }

  reset(node?: Pick<RdRelayBinding, 'regionId' | 'generation'>): void {
    for (const offer of this.offers.values()) {
      if (
        !node ||
        (offer.binding.regionId === node.regionId && offer.binding.generation === node.generation)
      )
        this.release(offer)
    }
  }

  private release(offer: RdOffer): void {
    if (offer.abort.signal.aborted) return
    this.offers.delete(offer.binding.viewerId)
    clearTimeout(offer.timer)
    offer.abort.abort()
    offer.drop?.()
  }
}
