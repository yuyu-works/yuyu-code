import { canStageRemoteUpdate, type HostInfo } from '@shared/remote/host-admin'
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

/** A host can broadcast another controller's transfer while our RPC is still in flight. */
export class RemoteBatchRequest {
  private readonly deviceId = useHostsStore.getState().status?.self?.deviceId
  private readonly legacy: boolean
  private requestId: string | null | undefined

  constructor(info: HostInfo | undefined) {
    this.legacy = Boolean(info && !info.remoteUpdateFlow && !info.remoteDownloadOnly)
  }

  matches(status: UpdateStatus | null | undefined): boolean {
    if (!status || this.requestId === undefined) return false
    const { initiator, requestId } = status.confirmation ?? status
    if (this.requestId === null) {
      // Only older hosts can acknowledge a download without identifying the operation.
      return this.legacy && !initiator && !requestId
    }
    return (
      Boolean(this.deviceId) &&
      this.deviceId === useHostsStore.getState().status?.self?.deviceId &&
      initiator?.kind === 'remote' &&
      initiator.deviceId === this.deviceId &&
      requestId === this.requestId
    )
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
