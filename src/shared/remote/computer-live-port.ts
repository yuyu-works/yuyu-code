import type { PortChannel } from '../port-channel'
import {
  isComputerLiveReason,
  type ComputerLiveCommand,
  type ComputerLiveReason,
  type ComputerLiveState,
} from './computer-live'
import { DEVICE_ID } from './device'

/** Host-only. The live port is tied to a particular paired session port. */
export interface ComputerLiveBinding {
  deviceId: string
  sessionId: string
  livePortId: string
}

export function isComputerLiveBinding(value: unknown): value is ComputerLiveBinding {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const { deviceId, sessionId, livePortId } = value as Record<string, unknown>
  return (
    Object.keys(value).length === 3 &&
    typeof deviceId === 'string' &&
    DEVICE_ID.test(deviceId) &&
    typeof sessionId === 'string' &&
    sessionId.length > 0 &&
    sessionId.length <= 256 &&
    typeof livePortId === 'string' &&
    /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(livePortId)
  )
}

export type ToComputerLive = { type: 'start' } | ComputerLiveCommand
export type FromComputerLive =
  { type: 'status'; state: ComputerLiveState } | { type: 'packet'; data: Uint8Array }

export type ComputerLiveCheck = 'inspect' | 'claim' | 'verify'

/** Private agent-to-main connection. The other end never travels to the remote host. */
export interface ComputerLiveGate {
  check(action: ComputerLiveCheck): Promise<ComputerLiveReason | null>
  release(): void
  close(): void
}

export function createComputerLiveGate(port: PortChannel): ComputerLiveGate {
  type Result = ComputerLiveReason | null
  const pending = new Map<number, (result: Result) => void>()
  let last = 0
  let releasedThrough = 0
  let closed = false

  function close(reason: ComputerLiveReason = 'not_controller'): void {
    if (closed) return
    closed = true
    for (const finish of pending.values()) finish(reason)
    port.close()
  }

  port.onClose(() => close())
  port.onMessage((raw) => {
    if (!raw || typeof raw !== 'object') return close()
    const { type, id, reason } = raw as Record<string, unknown>
    if (
      type !== 'checked' ||
      typeof id !== 'number' ||
      Object.keys(raw).length !== 3 ||
      (reason !== null && !isComputerLiveReason(reason))
    )
      return close()
    const finish = pending.get(id)
    if (!finish) return close()
    finish(reason)
  })
  return {
    check(action) {
      if (closed) return Promise.resolve('not_controller')
      return new Promise<Result>((resolve) => {
        const id = ++last
        const timer = setTimeout(() => close('host_timeout'), 2000)
        pending.set(id, (reason) => {
          clearTimeout(timer)
          pending.delete(id)
          resolve(action !== 'inspect' && id <= releasedThrough ? 'not_controller' : reason)
        })
        try {
          port.send({ type: 'check', id, action })
        } catch {
          close()
        }
      })
    },
    release() {
      if (closed) return
      releasedThrough = last
      try {
        port.send({ type: 'release' })
      } catch {
        close()
      }
    },
    close: () => close(),
  }
}
