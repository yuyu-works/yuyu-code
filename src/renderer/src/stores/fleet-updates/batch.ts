import type { FleetLegacySshWaiting, FleetNodeSnapshot } from '@shared/fleet-updates'
import {
  canCancelRemoteUpdate,
  canStageRemoteUpdate,
  type HostInfo,
} from '@shared/remote/host-admin'
import type { UpdateStatus } from '@shared/updates'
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

/** A host can broadcast another controller's transfer while our RPC is still in flight. */
class RemoteBatchRequest {
  private readonly deviceId = useHostsStore.getState().status?.self?.deviceId
  private readonly legacy: boolean
  private requestId: string | null | undefined
  private stopId?: string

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
    return this.ownedId(status) === this.requestId
  }

  private ownedId(status: UpdateStatus): string | undefined {
    const { initiator, requestId } = status.confirmation ?? status
    if (
      this.deviceId &&
      this.deviceId === useHostsStore.getState().status?.self?.deviceId &&
      initiator?.kind === 'remote' &&
      initiator.deviceId === this.deviceId &&
      requestId
    ) {
      return requestId
    }
  }

  /** A broadcast is a candidate for a stop, never proof that the batch owns it. */
  stop(status: UpdateStatus): boolean {
    if (this.requestId === undefined && canCancelRemoteUpdate(status)) {
      this.stopId = this.ownedId(status)
    }
    return this.matches(status)
  }

  async finishStop(
    reply: UpdateStatus | undefined,
    current: UpdateStatus | undefined,
    cancel: (hostId: string, requestId: string) => Promise<void>,
  ): Promise<void> {
    if (!this.stopId || batchRequests.has(this.hostId)) return
    if (!reply || !canCancelRemoteUpdate(reply) || this.ownedId(reply) !== this.stopId) return
    if (!current || !canCancelRemoteUpdate(current) || this.ownedId(current) !== this.stopId) return
    await cancel(this.hostId, this.stopId)
  }

  /** Only the direct reply can bind a batch to an operation. Keep newer pushed progress. */
  accept(
    reply: UpdateStatus,
    before: UpdateStatus | null,
    latest: UpdateStatus | undefined,
  ): UpdateStatus {
    this.requestId = (reply.confirmation ?? reply).requestId ?? null
    if (!this.matches(reply)) this.requestId = undefined
    if (!latest || latest === before) return reply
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
  for (const { id, inBatch, phase, status, hostInfo } of nodes) {
    if (
      !inBatch ||
      (phase !== 'downloading' && phase !== 'waiting_idle' && phase !== 'awaiting_confirmation')
    ) {
      continue
    }
    if (id === null || legacySshWaiting[id]) {
      stops.push({ id })
      continue
    }
    if (hostInfo?.remoteCancelByRequest === false || !status) continue
    if (!batchRequests.get(id)?.stop(status)) continue
    const { requestId } = status.confirmation ?? status
    // Only an already acknowledged operation on an older host can use the original method.
    if (hostInfo && hostInfo.remoteCancelByRequest === undefined) stops.push({ id })
    else if (requestId) stops.push({ id, requestId })
  }
  batchRequests.clear()
  return stops
}
