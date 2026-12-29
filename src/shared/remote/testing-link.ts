import type { DeviceChannel } from './device-channel'
import type { Opened } from './link'
import type { Welcome } from './protocol'
import type { Transport } from './transport'

export function makeWelcome(): Welcome {
  return {
    type: 'welcome',
    protocol: 2,
    host: { name: 'Remote', platform: 'linux', version: '1.0.0-test' },
    features: [],
    role: 'owner',
    device: { id: 'a'.repeat(32), name: 'Browser' },
    terminal: false,
    addresses: [],
  }
}

export function makeFakeOpened(options?: {
  onSend?: (value: unknown, controls: { close: () => void }) => Promise<void> | void
  buffered?: () => number
  drained?: () => Promise<void>
}): {
  opened: Opened
  sent: unknown[]
  sentBytes: { stream: number; data: Uint8Array }[]
  deliver: (value: unknown) => void
  deliverBytes: (stream: number, data: Uint8Array) => void
  close: () => void
  closedCount: () => number
} {
  const sent: unknown[] = []
  const sentBytes: { stream: number; data: Uint8Array }[] = []
  let onMessage: ((value: unknown) => void) | null = null
  let onBytes: ((stream: number, data: Uint8Array) => void) | null = null
  let resolveClosed!: () => void
  const closed = new Promise<void>((resolve) => {
    resolveClosed = resolve
  })
  let closes = 0
  const close = (): void => {
    closes++
    resolveClosed()
  }
  const channel: DeviceChannel = {
    received: 0,
    onPart: () => {},
    handshakeHash: new Uint8Array(32),
    handshakeMs: 1,
    onMessage: (listener) => {
      onMessage = listener
    },
    onBytes: (listener) => {
      onBytes = listener
    },
    closed,
    send: async (value) => {
      sent.push(value)
      await options?.onSend?.(value, { close })
    },
    sendBytes: async (stream, data) => {
      sentBytes.push({ stream, data: data.slice() })
    },
    buffered: () => options?.buffered?.() ?? 0,
    drained: () => options?.drained?.() ?? Promise.resolve(),
    close,
  }
  const transport: Transport = {
    send: () => {},
    onMessage: () => {},
    onClose: () => {},
    close,
    buffered: () => options?.buffered?.() ?? 0,
    drained: () => options?.drained?.() ?? Promise.resolve(),
    pause: () => {},
    resume: () => {},
  }
  return {
    opened: { channel, transport },
    sent,
    sentBytes,
    deliver: (value) => onMessage?.(value),
    deliverBytes: (stream, data) => onBytes?.(stream, data),
    close,
    closedCount: () => closes,
  }
}
