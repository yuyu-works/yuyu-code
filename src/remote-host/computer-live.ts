import { randomUUID } from 'node:crypto'
import type { PortChannel } from '@shared/port-channel'
import {
  ComputerLiveDecoder,
  isComputerLiveReason,
  type ComputerLiveReason,
  type ComputerLiveRequest,
  type ComputerLiveState,
} from '@shared/remote/computer-live'
import type {
  ComputerLiveBinding,
  FromComputerLive,
  ToComputerLive,
} from '@shared/remote/computer-live-port'
import type { MuxStream } from '@shared/remote/stream-mux'
import type { IncomingLaneRequest } from './data-lane'
import type { RdRelayControlConnection } from './rd-relay-preparations'
import type { RemoteServerOptions } from './server'

interface Owner {
  control: RdRelayControlConnection
  livePortId: string
  showing(sessionId: string): boolean
  send(value: object): void
}

interface Viewer {
  owner: Owner
  binding: ComputerLiveBinding
  id: string
  requestId: string
  state?: ComputerLiveState
  port?: PortChannel<ToComputerLive>
  stream?: MuxStream
  release?: () => void
  timer?: ReturnType<typeof setTimeout>
  opening?: ReturnType<typeof setTimeout>
  pending: number
}

function routeAllowed(request: IncomingLaneRequest, dedicated: boolean): boolean {
  if (request.viaCommunityRelay || request.viaMainRelay) return false
  if (dedicated) return request.acceptVia === 'rd-relay' && request.via === 'relay'
  if (request.viaOfficialRelay) return false
  switch (request.acceptVia) {
    case 'own-relay':
      return request.via === 'relay'
    case 'direct':
    case 'lan-direct':
    case 'ssh':
    case 'p2p':
      return request.via === 'direct'
    default:
      return false
  }
}

/** A viewer lives only as long as its original foreground connection and one data stream. */
export class ComputerLiveViewers {
  private readonly viewers = new Map<string, Viewer>()

  constructor(
    private readonly options: Pick<RemoteServerOptions, 'devices' | 'openComputerLive'>,
    private readonly cancel: (control: RdRelayControlConnection, id: string) => void,
  ) {}

  owns(id: string): boolean {
    return this.viewers.has(id)
  }

  allowed(control: RdRelayControlConnection, id: string): boolean {
    const viewer = this.viewers.get(id)
    return (
      !!viewer &&
      viewer.owner.control === control &&
      this.current(viewer) &&
      viewer.state?.state === 'ready' &&
      !viewer.stream
    )
  }

  private current(viewer: Viewer): boolean {
    const { devices } = this.options
    const { device } = viewer.owner.control
    return (
      this.owns(viewer.id) &&
      !!device &&
      device.id === viewer.binding.deviceId &&
      devices.isCurrent(device) &&
      !devices.isProvisional(device.id) &&
      viewer.owner.showing(viewer.binding.sessionId)
    )
  }

  revoke(control: RdRelayControlConnection, hiddenOnly = false): void {
    for (const viewer of this.viewers.values()) {
      if (viewer.owner.control === control && (!hiddenOnly || !this.current(viewer)))
        this.close(viewer)
    }
  }

  handle(owner: Owner, message: ComputerLiveRequest): void {
    if (message.type !== 'computer.live.subscribe') {
      const viewer = this.viewers.get(message.viewerId)
      if (!viewer || viewer.owner.control !== owner.control) return
      if (message.type === 'computer.live.unsubscribe' || !this.current(viewer))
        return this.close(viewer)
      this.renew(viewer)
      if (viewer.state) this.report(viewer, viewer.state)
      return
    }
    const { sessionId, requestId } = message
    const { device } = owner.control
    const { devices, openComputerLive } = this.options
    if (
      !device ||
      !openComputerLive ||
      !devices.isCurrent(device) ||
      devices.isProvisional(device.id) ||
      !owner.showing(sessionId)
    ) {
      owner.send({
        type: 'computer.live.status',
        requestId,
        state: 'unavailable',
        reason: 'forbidden',
        retryable: false,
        rev: 1,
      })
      return
    }
    for (const prior of this.viewers.values()) {
      if (prior.binding.deviceId === device.id && prior.binding.sessionId === sessionId)
        this.close(prior, 'idle')
    }
    if (this.viewers.size >= 64) {
      owner.send({
        type: 'computer.live.status',
        requestId,
        state: 'unavailable',
        reason: 'busy',
        retryable: true,
        rev: 1,
      })
      return
    }
    const binding = { deviceId: device.id, sessionId, livePortId: owner.livePortId }
    const viewer: Viewer = { owner, binding, id: randomUUID(), requestId, pending: 0 }
    this.viewers.set(viewer.id, viewer)
    this.renew(viewer)
    viewer.opening = setTimeout(() => this.close(viewer, 'host_timeout'), 5000)
    void openComputerLive(binding)
      .then((port) => {
        if (!port) return this.close(viewer, 'host_offline')
        if (!this.current(viewer)) {
          port.close()
          return this.close(viewer)
        }
        viewer.port = port
        port.onClose(() => this.close(viewer, 'host_offline'))
        port.onMessage((data) => this.receive(viewer, data as FromComputerLive))
      })
      .catch(() => this.close(viewer, 'host_offline'))
  }

  private renew(viewer: Viewer): void {
    clearTimeout(viewer.timer)
    viewer.timer = setTimeout(() => this.close(viewer, 'idle'), 15000)
  }

  private report(viewer: Viewer, status: ComputerLiveState): void {
    // Only enumerated metadata may enter the resumable control channel.
    const { rev, state, retryable, reason, actions } = status
    viewer.owner.send({
      type: 'computer.live.status',
      requestId: viewer.requestId,
      viewerId: viewer.id,
      rev,
      state,
      retryable,
      ...(isComputerLiveReason(reason) ? { reason } : {}),
      ...(actions
        ? { actions: actions.filter((action) => action === 'click' || action === 'type') }
        : {}),
    })
  }

  private receive(viewer: Viewer, value: FromComputerLive): void {
    if (!this.current(viewer)) return this.close(viewer)
    if (value.type === 'status') {
      const status = value.state
      if (viewer.state && status.rev <= viewer.state.rev) return
      clearTimeout(viewer.opening)
      viewer.state = status
      this.report(viewer, status)
      if (status.state === 'ended' || status.state === 'unavailable') this.close(viewer)
      return
    }
    const { stream } = viewer
    if (
      !stream ||
      value.type !== 'packet' ||
      !(value.data instanceof Uint8Array) ||
      viewer.pending >= 4
    )
      return this.close(viewer, 'frame_timeout')
    viewer.pending++
    void stream.write(value.data).then(
      () => {
        viewer.pending--
      },
      () => this.close(viewer, 'frame_timeout'),
    )
  }

  open(
    request: IncomingLaneRequest,
    dedicatedId?: string,
    signal?: AbortSignal,
    release?: () => void,
  ): void {
    const id = request.meta?.viewerId
    const viewer = typeof id === 'string' ? this.viewers.get(id) : undefined
    const reject = (reason: ComputerLiveReason): void =>
      request.reject({
        code: 'forbidden',
        message: 'Window stream unavailable',
        data: { reason },
      })
    if (!routeAllowed(request, dedicatedId !== undefined)) return reject('relay_restricted')
    if (
      !viewer ||
      request.meta?.v !== 1 ||
      signal?.aborted ||
      (dedicatedId !== undefined && id !== dedicatedId) ||
      request.device.id !== viewer.binding.deviceId ||
      !this.options.devices.isCurrent(request.device) ||
      !viewer.port ||
      !this.allowed(viewer.owner.control, viewer.id)
    )
      return reject('forbidden')

    const stream = request.accept()
    viewer.stream = stream
    // Once a non-dedicated stream wins, this viewer cannot use its reserved relay.
    if (dedicatedId === undefined) this.cancel(viewer.owner.control, viewer.id)
    const ended = (): void => this.close(viewer, 'idle')
    signal?.addEventListener('abort', ended, { once: true })
    viewer.release = () => {
      signal?.removeEventListener('abort', ended)
      release?.()
    }
    stream.onEnd(ended)
    stream.onClose(ended)
    const decoder = new ComputerLiveDecoder()
    if (!this.current(viewer)) return this.close(viewer)
    viewer.port.send({ type: 'start' })
    stream.onData((chunk) => {
      if (!this.current(viewer)) return this.close(viewer)
      try {
        const commands = decoder.push(chunk)
        if (commands.length > 32) return this.close(viewer, 'forbidden')
        for (const command of commands) viewer.port?.send(command)
        stream.consume(chunk.byteLength)
      } catch {
        this.close(viewer, 'forbidden')
      }
    })
  }

  private close(viewer: Viewer, reason?: ComputerLiveReason): void {
    if (!this.viewers.delete(viewer.id)) return
    clearTimeout(viewer.timer)
    clearTimeout(viewer.opening)
    if (reason)
      this.report(viewer, {
        state: reason === 'idle' ? 'ended' : 'unavailable',
        rev: (viewer.state?.rev ?? 0) + 1,
        reason,
        retryable: reason !== 'forbidden',
      })
    viewer.port?.close()
    void viewer.stream?.cancel().catch(() => {})
    viewer.release?.()
    this.cancel(viewer.owner.control, viewer.id)
  }
}
