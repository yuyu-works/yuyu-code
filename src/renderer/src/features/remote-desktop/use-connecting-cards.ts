// A connecting card is the foreground prompt until the viewer (or its window) takes over.
// Unattended attempts cannot answer a relay request and are cancelled by the session store.
import { useEffect, useRef } from 'react'
import {
  attachRemoteDesktopViewer,
  detachRemoteDesktopViewer,
  remoteDesktopSessionKey,
  useRemoteDesktopSessionsStore,
  type RemoteDesktopCanvasSink,
  type RemoteDesktopSessionSnapshot,
} from '@renderer/stores/remote-desktop-sessions'
import { useScreenWindowsStore } from '@renderer/stores/screen-window-list'
import { useViewStore } from '@renderer/stores/view'

type Session = RemoteDesktopSessionSnapshot
type Card = { release: () => void; leave: () => void }

export function isConnectingPhase(phase: Session['phase'] | null | undefined) {
  return (
    phase === 'connecting' ||
    phase === 'p2p' ||
    phase === 'reconnecting' ||
    phase === 'reconnecting-p2p'
  )
}

export function useConnectingCards() {
  const cards = useRef(new Map<string, Card>())
  useEffect(() => {
    const pending = cards.current
    return () => {
      for (const card of pending.values()) card.leave()
    }
  }, [])

  return (hostId: string | null, name: string) => {
    const key = remoteDesktopSessionKey(hostId)
    const session = useRemoteDesktopSessionsStore.getState().byKey[key]
    if (!session || session.attached || !isConnectingPhase(session.phase)) return

    cards.current.get(key)?.release()
    // Never accept input or acknowledge a frame before the real canvas can draw it.
    const sink: RemoteDesktopCanvasSink = {
      interactive: false,
      drawFrame: () => false,
      resizeCanvas: () => {},
    }
    attachRemoteDesktopViewer(hostId, name, sink)
    let timer: ReturnType<typeof setTimeout> | undefined
    let leaving = false
    const release = () => {
      stop()
      clearTimeout(timer)
      cards.current.delete(key)
      detachRemoteDesktopViewer(hostId, undefined, sink)
    }
    // React cleans up the hub before the new viewer installs its sink. Once installed,
    // the expected-sink check makes this timeout harmless.
    const handOver = () => {
      timer ??= setTimeout(release, 2000)
    }
    const leave = () => {
      leaving = true
      const main = useViewStore.getState().main
      const toViewer = main.kind === 'remote-desktop' && main.hostId === hostId
      const toWindow = hostId !== null && useScreenWindowsStore.getState().opening[hostId]
      const consent = useRemoteDesktopSessionsStore.getState().byKey[key]?.relayConsent
      if ((toViewer || toWindow) && !consent) handOver()
      else release()
    }
    const stop = useRemoteDesktopSessionsStore.subscribe(({ byKey }) => {
      const current = byKey[key]
      const phase = current?.phase
      if (
        !phase ||
        phase === 'error' ||
        phase === 'closed' ||
        phase === 'paused' ||
        (leaving && current?.relayConsent)
      ) {
        release()
      } else if (phase === 'live') {
        handOver()
      } else if (!leaving && timer !== undefined) {
        // A drop before navigation leaves the card in charge of the retry.
        clearTimeout(timer)
        timer = undefined
      }
    })
    cards.current.set(key, { release, leave })
  }
}
