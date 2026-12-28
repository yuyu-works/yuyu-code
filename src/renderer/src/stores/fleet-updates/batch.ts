import type { FleetLegacySshWaiting, FleetNodeSnapshot } from '@shared/fleet-updates'
import { canonicalJson } from '@shared/mcp-tool-schema'
import {
  canCancelRemoteUpdate,
  canStageRemoteUpdate,
  type HostInfo,
} from '@shared/remote/host-admin'
import type { UpdateStatus } from '@shared/updates'
import { toast } from '@renderer/components/ui/toast'
import { i18n } from '@renderer/lib/i18n'
import { useHostsStore } from '../hosts'

export function canDownloadOnly(
  hostId: string | null,
  status: UpdateStatus | null,
  info?: HostInfo | null,
): boolean {
  if (hostId !== null) {
    const host = useHostsStore.getState().status?.hosts?.find((h) => h.id === hostId)
    return (
      info?.updates === true &&
      info.remoteDownloadOnly === true &&
      host?.connection.state === 'online' &&
      host.version === info.version &&
      info.version === status?.current &&
      canStageRemoteUpdate(status)
    )
  }
  return (
    status?.mode === 'install' &&
    !status.readOnly &&
    typeof window.kettu.updates?.downloadOnly === 'function'
  )
}

export function canAdoptDownload(status: UpdateStatus | null): boolean {
  return status?.state.kind === 'downloading' && !status.state.manual && !status.initiator
}

const MAX_RETIRED_REQUESTS = 200
const retiredRequests = new Set<string>()

function operationKey(hostId: string, status: UpdateStatus | null): string | undefined {
  if (!status) return
  const { initiator, requestId } = status.confirmation ?? status
  if (initiator?.kind === 'remote' && initiator.deviceId && requestId) {
    return `${hostId}\0${initiator.deviceId}\0${requestId}`
  }
}

/** Only known past IDs are stale. An unfamiliar ID might be a new transfer. */
export function acceptUpdateTransition(
  hostId: string,
  previous: UpdateStatus | null,
  next: UpdateStatus,
): boolean {
  const key = operationKey(hostId, next)
  if (key && retiredRequests.has(key)) return false
  const old = operationKey(hostId, previous)
  if (!old) return true
  if (old === key) {
    const settled = previous?.phase === 'cancelled' || previous?.phase === 'failed'
    return !settled || !canCancelRemoteUpdate(next)
  }
  if (key || next.phase === 'available' || next.phase === 'cancelled' || next.phase === 'failed') {
    retiredRequests.add(old)
    if (retiredRequests.size > MAX_RETIRED_REQUESTS) {
      const oldest = retiredRequests.values().next().value
      if (oldest !== undefined) retiredRequests.delete(oldest)
    }
  }
  return true
}

function canStop(status: UpdateStatus): boolean {
  return (
    canCancelRemoteUpdate(status) ||
    (!status.phase && (status.state.kind === 'downloading' || !!status.restartWhenIdle))
  )
}

function ownedId(status: UpdateStatus): string | undefined {
  const { initiator, requestId } = status.confirmation ?? status
  if (
    initiator?.kind === 'remote' &&
    initiator.deviceId &&
    initiator.deviceId === useHostsStore.getState().status?.self?.deviceId &&
    requestId
  ) {
    return requestId
  }
}

/** Progress may have advanced on the same transfer while the stop was in flight. */
export function stopErrorApplies(
  requestId: string | undefined,
  previous: UpdateStatus | undefined,
  current: UpdateStatus | undefined,
): boolean {
  if (!requestId || current === previous) return true
  return !!current && canCancelRemoteUpdate(current) && ownedId(current) === requestId
}

/** An unscoped cancel can reach the host after another download has taken over. */
function scopedStopId(node: FleetNodeSnapshot, requestId: string | null): string | undefined {
  if (requestId && node.hostInfo?.remoteCancelByRequest !== false) return requestId
  toast(i18n.t('updates:fleet.batchStopUnavailable', { host: node.name }), undefined, {
    tone: 'warning',
  })
}

/** A pending status read can return a fresh copy of the pre-request snapshot. */
function sameSnapshot(
  before: UpdateStatus | null | undefined,
  status: UpdateStatus | null | undefined,
): boolean {
  if (!before || !status) return !before && !status
  return before === status || canonicalJson(before) === canonicalJson(status)
}

/**
 * Replaying the old snapshot would retire the request that overtook the read.
 * A different reply can itself be the first report of a new request.
 */
export function isStaleStatusRead(
  before: UpdateStatus | undefined,
  current: UpdateStatus | undefined,
  reply: UpdateStatus,
): boolean {
  return !sameSnapshot(before, current) && sameSnapshot(before, reply)
}

/** A host can broadcast another controller's transfer while our RPC is still in flight. */
class RemoteBatchRequest {
  private readonly deviceId = useHostsStore.getState().status?.self?.deviceId
  private readonly legacy: boolean
  private requestId: string | null | undefined
  private pendingStop?: FleetNodeSnapshot

  constructor(
    private readonly hostId: string,
    info: HostInfo | undefined,
  ) {
    this.legacy = Boolean(
      info && !info.remoteUpdateFlow && !info.remoteDownloadOnly && !info.remoteCancelByRequest,
    )
  }

  matches(status: UpdateStatus | null | undefined): boolean {
    if (!status || this.requestId === undefined) return false
    const { initiator, requestId } = status.confirmation ?? status
    if (this.requestId === null) {
      // Only older hosts can acknowledge a download without identifying the operation.
      return this.legacy && !initiator && !requestId
    }
    return initiator?.deviceId === this.deviceId && ownedId(status) === this.requestId
  }

  private bind(reply: UpdateStatus): void {
    this.requestId = (reply.confirmation ?? reply).requestId ?? null
    if (!this.matches(reply)) this.requestId = undefined
  }

  /** The host can cancel a download and restore its offer before the start reply arrives. */
  cancelledBeforeReply(reply: UpdateStatus, status: UpdateStatus | undefined): boolean {
    if (status?.phase !== 'cancelled' || status.state.kind !== 'available') return false
    if (reply.phase !== 'accepted' && reply.phase !== 'downloading') return false
    if (!this.requestId || !this.matches(status)) return false
    const { outcome } = status
    return (
      !outcome ||
      (outcome.kind === 'cancelled' &&
        (outcome.requestId == null || outcome.requestId === this.requestId))
    )
  }

  stop(node: FleetNodeSnapshot): string | undefined {
    if (this.requestId === undefined) {
      // Another host can make Stop available before this one sends its first event.
      this.pendingStop = node
      return
    }
    if (!node.status || !canStop(node.status) || !this.matches(node.status)) return
    return scopedStopId(node, this.requestId)
  }

  async finishStop(
    reply: UpdateStatus | undefined,
    before: UpdateStatus | null | undefined,
    current: UpdateStatus | undefined,
    cancel: (hostId: string, requestId: string) => Promise<void>,
  ): Promise<void> {
    if (!this.pendingStop || batchRequests.has(this.hostId) || !reply || !canStop(reply)) return
    this.bind(reply)
    if (this.requestId === undefined) return
    // Both the status at Stop and any later progress must agree with the reply if they changed.
    for (const status of [this.pendingStop.status, current]) {
      if (sameSnapshot(before, status)) continue
      if (!status || !canStop(status) || !this.matches(status)) return
    }
    const id = scopedStopId(this.pendingStop, this.requestId)
    if (id) await cancel(this.hostId, id)
  }

  /** Only the direct reply can bind a batch to an operation. Keep newer pushed progress. */
  accept(
    reply: UpdateStatus,
    before: UpdateStatus | null,
    latest: UpdateStatus | undefined,
  ): UpdateStatus {
    this.bind(reply)
    if (!latest || sameSnapshot(before, latest)) return reply
    if (
      latest.requestId !== reply.requestId ||
      latest.initiator?.deviceId !== reply.initiator?.deviceId
    ) {
      return latest
    }
    if (
      reply.phase === 'accepted' ||
      (reply.phase === 'downloading' && latest.phase !== 'accepted')
    ) {
      return latest
    }
    return reply
  }
}

export const batchRequests = new Map<string, RemoteBatchRequest>()

export function beginBatchRequest(
  hostId: string,
  store: {
    batchActive: boolean
    batchMembers: Record<string, true>
    hostInfos: Record<string, HostInfo>
  },
): RemoteBatchRequest | undefined {
  if (!store.batchActive || !store.batchMembers[hostId]) return
  const request = new RemoteBatchRequest(hostId, store.hostInfos[hostId])
  batchRequests.set(hostId, request)
  return request
}

type BatchStop = { id: string | null; requestId?: string }

export function collectBatchStops(
  nodes: FleetNodeSnapshot[],
  legacySshWaiting: Record<string, FleetLegacySshWaiting>,
): BatchStop[] {
  const stops: BatchStop[] = []
  for (const node of nodes) {
    const { id, inBatch, phase } = node
    if (!inBatch) continue
    if (id === null || legacySshWaiting[id]) {
      if (
        phase === 'downloading' ||
        phase === 'waiting_idle' ||
        phase === 'awaiting_confirmation'
      ) {
        stops.push({ id })
      }
      continue
    }
    const requestId = batchRequests.get(id)?.stop(node)
    if (requestId) stops.push({ id, requestId })
  }
  batchRequests.clear()
  return stops
}
