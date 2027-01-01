// Opens viewers of other computers' screens over a port of their own, for each page that shows one.

import { ipcRenderer, webUtils } from 'electron'
import type {
  RemoteDesktopBinaryViewerHandle,
  RemoteDesktopBinaryViewerOpenParams,
  RemoteDesktopViewerError,
  RemoteDesktopViewerInbound,
  RemoteDesktopViewerOutbound,
  RemoteDesktopViewerToHostControl,
  SystemKeys,
} from '@shared/remote-desktop'
import { isClipboardImage, type PageClipboard } from '@shared/remote-desktop-clipboard'
import { invoke, send, subscribe } from './ipc'
import type { ClientPort } from './port-client'

/** This computer's clipboard, for the pages that show another one's screen. */
const onFileProgress = subscribe('remote-desktop:clip-progress')
export const ownClipboard: PageClipboard = {
  files: async (request, drop, progress) => {
    if (request.op === 'transfer' && progress) {
      const off = onFileProgress((event) => {
        if (event.token === request.token) progress(event.retry)
      })
      try {
        return await invoke('remote-desktop:clip-files', request, undefined)
      } finally {
        off()
      }
    }
    if (drop === undefined) return invoke('remote-desktop:clip-files', request, undefined)
    if (!Array.isArray(drop) || drop.length > 128) return 'failed'
    const paths: string[] = []
    let image = false
    for (let i = 0; i < drop.length; i++) {
      const file = drop[i]
      if (!(file instanceof File)) return 'failed'
      const path = webUtils.getPathForFile(file)
      if (path) paths.push(path)
      else if (isClipboardImage(file)) image = true
    }
    if (request.op === 'inspect' && request.paste && !paths.length) {
      if (image) return null
      return invoke('remote-desktop:clip-files', request, undefined)
    }
    if (paths.length !== drop.length) return 'failed'
    return invoke('remote-desktop:clip-files', request, paths)
  },
  read: (purpose) => invoke('remote-desktop:read-clipboard', purpose),
  sequence: () => invoke('remote-desktop:clipboard-sequence'),
  image: (request) => invoke('remote-desktop:write-clipboard', request),
  write: (text) => invoke('remote-desktop:write-clipboard', text),
}

const onSystemKey = subscribe('remote-desktop:system-key')
let nextCapture = 1

export const systemKeys: SystemKeys | undefined =
  process.platform === 'darwin'
    ? {
        recording(enabled) {
          void invoke('remote-desktop:recording', enabled).catch(() => {})
        },
        capture(listener) {
          const id = nextCapture++
          const unsubscribe = onSystemKey((message) => {
            if (message.id === id) listener(message.event)
          })
          void invoke('remote-desktop:system-keys', id, true).catch(() =>
            listener({ type: 'stopped' }),
          )
          return () => {
            unsubscribe()
            void invoke('remote-desktop:system-keys', id, false).catch(() => {})
          }
        },
        openAccessibility: () => invoke('remote-desktop:open-accessibility'),
      }
    : undefined

let nextRdViewerSessionId = 1
const pendingRdViewerSessions = new Map<
  number,
  {
    closed: boolean
    attach: (port: ClientPort) => void
    fail: (error: RemoteDesktopViewerError) => void
  }
>()

ipcRenderer.on('remote-desktop:viewer-port', (event, sessionId: number) => {
  const [port] = event.ports as unknown as ClientPort[]
  const entry = pendingRdViewerSessions.get(sessionId)
  pendingRdViewerSessions.delete(sessionId)
  if (!port) {
    if (entry && !entry.closed) {
      entry.fail({ code: 'unavailable', message: 'Remote host service is not running' })
    }
    return
  }
  if (!entry || entry.closed) {
    port.close()
    return
  }
  entry.attach(port)
})

export function openRemoteDesktopBinaryViewer(
  hostId: string | null,
  params?: RemoteDesktopBinaryViewerOpenParams,
): RemoteDesktopBinaryViewerHandle {
  const sessionId = nextRdViewerSessionId++
  const listeners = new Set<(message: RemoteDesktopViewerInbound) => void>()
  const queuedInbound: RemoteDesktopViewerInbound[] = []
  const queuedOutbound: RemoteDesktopViewerToHostControl[] = []
  let serial = 0
  const pending = new Map<number, (ok: boolean, withdrawn?: boolean) => void>()
  let port: ClientPort | null = null
  let closed = false

  const deliver = (message: RemoteDesktopViewerInbound): void => {
    if (closed) return
    if (message.type === 'clip.written') {
      pending.get(message.serial)?.(message.ok, message.withdrawn)
      pending.delete(message.serial)
      return
    }
    if (listeners.size === 0) {
      if (queuedInbound.length < 256) queuedInbound.push(message)
      return
    }
    for (const listener of [...listeners]) listener(message)
  }

  const entry = {
    closed: false,
    attach: (nextPort: ClientPort): void => {
      if (closed) {
        nextPort.close()
        return
      }
      port = nextPort
      nextPort.onmessage = (ev: { data: unknown }) => {
        if (closed || !ev.data || typeof ev.data !== 'object') return
        deliver(ev.data as RemoteDesktopViewerInbound)
      }
      nextPort.start()
      for (const msg of queuedOutbound.splice(0)) {
        if (closed) break
        nextPort.postMessage({
          type: 'control',
          message: msg,
        } satisfies RemoteDesktopViewerOutbound)
      }
    },
    fail: (error: RemoteDesktopViewerError): void => {
      if (closed) return
      deliver({ type: 'error', error })
    },
  }

  if (typeof hostId !== 'string' || hostId.length === 0) {
    queueMicrotask(() => {
      deliver({ type: 'fallback-rpc', routeKind: 'local' })
    })
  } else {
    pendingRdViewerSessions.set(sessionId, entry)
    send('remote-desktop:open-viewer', sessionId, hostId, params)
  }

  return {
    listen(on, requestId) {
      if (!closed && port)
        port.postMessage({ type: 'listen', on, requestId } satisfies RemoteDesktopViewerOutbound)
    },
    writeClip(viewerId, data) {
      return new Promise<false | void>((resolve, reject) => {
        if (closed || !port) return reject(new Error('Clipboard lane closed'))
        pending.set(++serial, (ok, withdrawn) =>
          ok ? resolve(withdrawn ? false : undefined) : reject(new Error('Clipboard write failed')),
        )
        port.postMessage({
          type: 'clip',
          viewerId,
          data,
          serial,
        } satisfies RemoteDesktopViewerOutbound)
      })
    },
    answerConsent(allow) {
      if (!closed && port)
        port.postMessage({ type: 'rd-consent', allow } satisfies RemoteDesktopViewerOutbound)
    },
    send(message) {
      if (closed) return
      if (port) {
        port.postMessage({ type: 'control', message } satisfies RemoteDesktopViewerOutbound)
      } else if (queuedOutbound.length < 128) {
        queuedOutbound.push(message)
      }
    },
    onMessage(listener) {
      listeners.add(listener)
      if (queuedInbound.length > 0) {
        for (const msg of queuedInbound.splice(0)) {
          if (closed || !listeners.has(listener)) break
          listener(msg)
        }
      }
      return () => {
        listeners.delete(listener)
      }
    },
    close() {
      if (closed) return
      closed = true
      entry.closed = true
      pendingRdViewerSessions.delete(sessionId)
      for (const reply of pending.values()) reply(false)
      pending.clear()
      listeners.clear()
      queuedInbound.length = 0
      queuedOutbound.length = 0
      if (port) {
        try {
          port.postMessage({ type: 'close' } satisfies RemoteDesktopViewerOutbound)
        } catch {
          // Ignore close send errors.
        }
        port.close()
        port = null
      }
    },
  }
}
