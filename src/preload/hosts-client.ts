// The page's end of its ports to the sessions on other hosts: Electron main's relay port for
// lifecycle, media-grant and discovery calls, and the direct remote-host MessagePort for live
// events and eligible high-volume RPC requests. Never hands either port itself to the page.

import {
  isDirectRemoteMethod,
  isOtherHostMethod,
  type FromHosts,
  type HostSessionChange,
} from '@shared/host-sessions'
import type { ClientPort } from './port-client'
import { portError, toError, type PortRejection } from './port-client'

/** How the client reaches main: asking for the port, and hearing it arrive. */
export interface HostsTransport {
  requestPort(): void
  onPort(listener: (port: ClientPort) => void): void
  /** Optional direct MessagePort to remote-host for live events and eligible direct RPCs. */
  onEventPort?(listener: (port: ClientPort) => void): void
  /** How long a request waits for its answer before it fails with `timeout`; null for no limit. */
  limitMs?(method: string): number | null
}

interface Settle {
  resolve(value: unknown): void
  reject(error: PortRejection): void
}

export interface CancellableRequest {
  answer: Promise<unknown>
  cancel(): void
}

interface Pending extends Settle {
  /** The caller's own callbacks, which tell its request from the others. */
  settle: Settle
  /** The answer keeps coming, in parts. */
  progress?(): void
}

interface InFlight extends Pending {
  hostId: string
  via: 'main' | 'direct'
}

interface Queued extends Pending {
  hostId: string
  method: string
  params: unknown
}

const offlineError = (): PortRejection => portError('host_offline', 'The host is not connected')

export class HostsClient {
  private port: ClientPort | null = null
  private eventPort: ClientPort | null = null
  private requested = false
  private nextId = 1
  private readonly openHosts = new Set<string>()
  private readonly inFlight = new Map<number, InFlight>()
  private queued: Queued[] = []
  private readonly listeners = new Set<(hostId: string, change: HostSessionChange) => void>()

  constructor(private readonly transport: HostsTransport) {
    transport.onPort((port) => this.attach(port))
    transport.onEventPort?.((port) => this.attachEventPort(port))
  }

  /**
   * A request its caller may give up. `cancel` fails it at once, and a host reached over the
   * direct port stops sending the answer when it comes in parts.
   */
  cancellable(hostId: string, method: string, params: unknown): CancellableRequest {
    let cancel = (): void => {}
    const answer = new Promise<unknown>((resolve, reject) => {
      const settle = { resolve, reject }
      cancel = () => {
        this.finish(settle, portError('unavailable', 'The request was given up'), true)
      }
      this.start(hostId, method, params, settle)
    })
    return { answer, cancel: () => cancel() }
  }

  request(hostId: string, method: string, params: unknown): Promise<unknown> {
    return new Promise((resolve, reject) => this.start(hostId, method, params, { resolve, reject }))
  }

  private finish(settle: Settle, error: PortRejection, cancel: boolean): void {
    for (const [id, entry] of this.inFlight) {
      if (entry.settle !== settle) continue
      this.inFlight.delete(id)
      entry.reject(error)
      // A timed-out send can still arrive after reconnect. Only its caller can withdraw it.
      if (!cancel) return
      const port = entry.via === 'direct' ? this.eventPort : this.port
      port?.postMessage({ hostId: entry.hostId, message: { type: 'cancel', id } })
      return
    }
    const index = this.queued.findIndex((entry) => entry.settle === settle)
    if (index !== -1) this.queued.splice(index, 1)[0]!.reject(error)
  }

  private start(hostId: string, method: string, params: unknown, settle: Settle): void {
    if (!isOtherHostMethod(method)) {
      settle.reject(portError('unknown_method', `Unknown method "${String(method)}"`))
      return
    }
    this.connect()
    const pending = this.limited(method, { ...settle, settle })
    if (this.eventPort && this.openHosts.has(hostId) && isDirectRemoteMethod(method)) {
      this.post(this.eventPort, 'direct', hostId, method, params, pending)
    } else if (this.port) {
      this.post(this.port, 'main', hostId, method, params, pending)
    } else {
      this.queued.push({ hostId, method, params, ...pending })
    }
  }

  /**
   * The request's callbacks, failing it with `timeout` once its limit passes without an answer or
   * another part of one, queued or in flight; an answer that comes later is dropped.
   */
  private limited(method: string, pending: Pending): Pending {
    const limitMs = this.transport.limitMs?.(method) ?? null
    if (limitMs === null) return pending
    let settled = false
    const expire = (): void => {
      if (settled) return
      const seconds = Math.round(limitMs / 1000)
      this.finish(
        pending.settle,
        portError('timeout', `The remote host did not answer ${method} in ${seconds} s`),
        false,
      )
    }
    let timer = setTimeout(expire, limitMs)
    const limited: Pending = {
      settle: pending.settle,
      resolve: (value) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        pending.resolve(value)
      },
      reject: (error) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        pending.reject(error)
      },
      progress: () => {
        if (settled) return
        clearTimeout(timer)
        timer = setTimeout(expire, limitMs)
      },
    }
    return limited
  }

  onSession(listener: (hostId: string, change: HostSessionChange) => void): () => void {
    this.listeners.add(listener)
    this.connect()
    return () => {
      this.listeners.delete(listener)
    }
  }

  private connect(): void {
    if (this.requested) return
    this.requested = true
    this.transport.requestPort()
  }

  private post(
    port: ClientPort,
    via: 'main' | 'direct',
    hostId: string,
    method: string,
    params: unknown,
    pending: Pending,
  ): void {
    const id = this.nextId++
    this.inFlight.set(id, { ...pending, hostId, via })
    try {
      port.postMessage({ hostId, message: { type: 'request', id, method, params } })
    } catch (error) {
      this.inFlight.delete(id)
      pending.reject(portError('invalid_params', (error as Error).message))
    }
  }

  private attach(port: ClientPort): void {
    if (!this.requested || this.port) {
      port.close()
      return
    }
    this.port = port
    port.onmessage = (message) => this.receive(port, message.data)
    port.start()
    const queued = this.queued
    this.queued = []
    for (const { hostId, method, params, ...pending } of queued) {
      this.post(port, 'main', hostId, method, params, pending)
    }
  }

  private attachEventPort(port: ClientPort): void {
    if (!this.requested) {
      port.close()
      return
    }
    if (this.eventPort) this.dropEventPort(this.eventPort)
    this.eventPort = port
    port.onmessage = (message) => this.receive(port, message.data)
    port.onclose = () => this.dropEventPort(port)
    port.start()
  }

  private dropEventPort(port: ClientPort): void {
    if (this.eventPort !== port) return
    this.eventPort = null
    port.onmessage = null
    port.onclose = null
    port.close()
    this.failDirectInFlight()
  }

  private failDirectInFlight(hostId?: string): void {
    for (const [id, pending] of [...this.inFlight]) {
      if (pending.via !== 'direct') continue
      if (hostId !== undefined && pending.hostId !== hostId) continue
      this.inFlight.delete(id)
      pending.reject(offlineError())
    }
  }

  private receive(sourcePort: ClientPort, data: unknown): void {
    if (sourcePort !== this.port && sourcePort !== this.eventPort) return
    if (typeof data !== 'object' || data === null) return
    const message = data as FromHosts
    if (typeof message.hostId !== 'string') return
    if (message.kind === 'open' || message.kind === 'closed') {
      if (sourcePort !== this.port) return
      if (message.kind === 'open') {
        this.openHosts.add(message.hostId)
      } else {
        this.openHosts.delete(message.hostId)
        this.failDirectInFlight(message.hostId)
      }
      return this.emit(message.hostId, { kind: message.kind })
    }
    if (message.kind !== 'message') return
    const inner = message.message
    if (inner.type === 'resync') return this.emit(message.hostId, { kind: 'resync' })
    if (inner.type === 'terminals.restarted') {
      const ids = inner.ids.filter((id): id is string => typeof id === 'string')
      return this.emit(message.hostId, { kind: 'terminals-restarted', ids })
    }
    if (inner.type === 'event')
      return this.emit(message.hostId, { kind: 'event', event: inner.event })
    const pending = this.inFlight.get(inner.id)
    if (!pending) return
    const expectedPort = pending.via === 'direct' ? this.eventPort : this.port
    if (sourcePort !== expectedPort || pending.hostId !== message.hostId) return
    if (inner.type === 'progress') return pending.progress?.()
    this.inFlight.delete(inner.id)
    if (inner.type === 'response') pending.resolve(inner.result)
    else pending.reject(toError(inner.error))
  }

  private emit(hostId: string, change: HostSessionChange): void {
    for (const listener of this.listeners) {
      try {
        listener(hostId, change)
      } catch (error) {
        console.error('A listener for another host failed', error)
      }
    }
  }
}
