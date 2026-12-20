import { randomUUID } from 'node:crypto'
import type { PairedDevice } from '@shared/remote/device'
import {
  sameRdRelayBinding,
  type RdRelayBinding,
  type RdRelayPrepared,
  type RdRelayReason,
} from '@shared/remote/rd-relay'
import { DataLaneRouter } from './data-lane'
import { bridgeRemoteDesktopDataLane } from './device-remote-desktop'
import type { RemoteServerOptions } from './server'

// Bound memory for unclaimed preparations. Active viewer limits are enforced by the node.
const MAX_PENDING = 64
const MAX_PENDING_PER_DEVICE = 8

type Control = {
  device: PairedDevice | null
  supportsRdRelay: boolean
  helloAccount: string | null
}

export interface RdOffer {
  binding: RdRelayBinding
  control: Control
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

  constructor(private readonly options: RemoteServerOptions) {}

  private eligible(device: PairedDevice): boolean {
    const { devices } = this.options
    return devices.isCurrent(device) && !devices.isProvisional(device.id)
  }

  async prepare(
    control: Control,
    binding: RdRelayBinding,
    send: (value: RdRelayPrepared) => void,
  ): Promise<void> {
    const answer = (reason?: RdRelayReason): void =>
      send({ type: 'rd.prepared', ...binding, ...(reason ? { reason } : {}) })
    const { prepareRdRelay, openRemoteDesktopLanePort } = this.options
    const { device } = control
    if (!control.supportsRdRelay || !device || !this.eligible(device)) return answer('forbidden')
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
    if (reason !== null || !this.eligible(device) || this.options.account?.() !== account) {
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
      !candidates.includes(offer) ||
      offer.drop ||
      !sameRdRelayBinding(binding, offer.binding) ||
      offer.device.id !== device.id ||
      !this.eligible(offer.device) ||
      this.options.account?.() !== offer.account
    ) {
      return null
    }
    offer.drop = drop
    const release = (): void => this.release(offer)
    // A separate router excludes core services, wildcard handlers and other plugins.
    const router = new DataLaneRouter()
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

  cancel(control: Control, binding?: RdRelayBinding): void {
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
