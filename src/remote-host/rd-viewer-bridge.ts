// Runs a Desktop window's Remote Desktop viewer over its MessagePort: the session with the host is
// `ViewerSession`'s, and what is left here is the port, the question about sponsors' relays and
// hosts too old for data lanes. The picture goes straight to the window, without the main process.

import { readFile } from 'node:fs/promises'
import path from 'node:path'
import type { PortChannel } from '@shared/port-channel'
import type {
  RemoteDesktopBinaryViewerOpenParams,
  RemoteDesktopRouteKind,
  RemoteDesktopViewerInbound,
  RemoteDesktopViewerOutbound,
} from '@shared/remote-desktop'
import { writeFileAtomic, type LogFn } from '../agent-host/storage'
import type { HostClient, HostRouteInfo } from './client'
import type { MediaConnection } from './rd-media/line'
import type { DataLaneRouteKind } from './data-lane'
import { ViewerSession, viewerRouteKind, type ViewerConsent } from './rd-viewer-session'

function fallbackRouteKindOf(route?: DataLaneRouteKind | null): RemoteDesktopRouteKind {
  return route ? viewerRouteKind(route) : 'direct'
}

function canFallbackToControlRpc(info: HostRouteInfo): boolean {
  const blockedRdRelay = info.onBlockedRdRelay ?? info.onOfficialRelay
  return info.online && !info.supportsDataLane && !blockedRdRelay
}

/** Runs one Desktop binary Remote Desktop viewer over `port`, with `hostId` on the other end. */
export function attachRemoteDesktopViewerPort(
  client: HostClient | null,
  hostId: string,
  params: RemoteDesktopBinaryViewerOpenParams | undefined,
  port: PortChannel<RemoteDesktopViewerInbound>,
  log: LogFn,
  userDataPath?: string,
  media?: MediaConnection | null,
): void {
  let closed = false
  let session: ViewerSession | null = null
  let answerConsent: ((allow: boolean) => void) | undefined

  const cleanup = (): void => {
    if (closed) return
    closed = true
    session?.close()
    port.close()
  }

  const sendToRenderer = (msg: RemoteDesktopViewerInbound): void => {
    if (closed) return
    try {
      port.send(msg)
    } catch {
      cleanup()
    }
  }

  const noticeFile = userDataPath && path.join(userDataPath, 'remote', 'rd-relay-notice')
  const consent: ViewerConsent = {
    given: async () =>
      !!noticeFile && (await readFile(noticeFile, 'utf8').catch(() => '')) === 'v1',
    ask: async (nodeName, signal) => {
      const allow = await new Promise<boolean>((resolve) => {
        const cancel = (): void => answerConsent?.(false)
        answerConsent = (value) => {
          signal.removeEventListener('abort', cancel)
          answerConsent = undefined
          resolve(value)
        }
        signal.addEventListener('abort', cancel, { once: true })
        sendToRenderer({ type: 'rd-consent', nodeName })
      })
      if (allow && noticeFile && !signal.aborted) {
        await writeFileAtomic(noticeFile, 'v1').catch(() => {})
      }
      return allow && !signal.aborted
    },
  }

  port.onMessage((raw) => {
    if (closed || !raw || typeof raw !== 'object') return
    const msg = raw as RemoteDesktopViewerOutbound
    if (msg.type === 'close') cleanup()
    else if (msg.type === 'listen') session?.listen(msg.on === true, msg.requestId)
    else if (msg.type === 'rd-consent') answerConsent?.(msg.allow === true)
    else if (msg.type === 'clip' && session) {
      const reply = (ok: boolean, withdrawn?: boolean) =>
        sendToRenderer({ type: 'clip.written', serial: msg.serial, ok, withdrawn })
      void session.writeClip(msg.viewerId, msg.data).then(
        (sent) => reply(true, sent === false),
        () => reply(false),
      )
    } else if (msg.type === 'control' && msg.message && typeof msg.message === 'object') {
      session?.control(msg.message)
    }
  })
  port.onClose(() => cleanup())

  if (!client) {
    sendToRenderer({
      type: 'error',
      error: { code: 'unavailable', message: 'Host client is not running' },
    })
    cleanup()
    return
  }

  /** A host without data lanes shows its picture over RPC, on the routes that may carry one. */
  const fallBack = (info: HostRouteInfo): boolean => {
    if (!canFallbackToControlRpc(info)) return false
    sendToRenderer({ type: 'fallback-rpc', routeKind: fallbackRouteKindOf(info.routeKind) })
    cleanup()
    return true
  }
  const info = client.hostRouteInfo(hostId)
  if (fallBack(info)) return

  sendToRenderer({
    type: 'phase',
    phase: (info.onBlockedRdRelay ?? info.onOfficialRelay) ? 'p2p' : 'connecting',
  })
  const comesBack = params?.lastRoute === 'rd-relay'
  session = new ViewerSession({
    params: params ?? {},
    recovery: client.viewerRecovery?.(hostId),
    media,
    relayed: info.routeKind?.endsWith('-relay') === true,
    punchFailed: info.punchFailed === true,
    consent,
    readsReplaces: () => client.hostRouteInfo(hostId).readsReplaces === true,
    connect: async (way, { fresh, ...options }) =>
      way === 'node'
        ? client.openRdRelay(hostId, { ...options, comesBack })
        : { lane: await client.connectDataLane(hostId, way, options.signal, fresh) },
    send: (message) => {
      const unavailable = message.type === 'error' && message.error.code === 'unavailable'
      if (unavailable && fallBack(client.hostRouteInfo(hostId))) return
      sendToRenderer(message)
    },
    ended: cleanup,
    log: (line) => log('info', `Remote Desktop to host ${hostId}: ${line}`),
    warn: (message) => log('warn', `${message} (host ${hostId})`),
  })
}
