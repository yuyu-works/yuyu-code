import type { RemoteDesktopMode } from '@shared/remote-desktop'
import { host } from '@renderer/lib/host'
import {
  mayControl,
  remoteDesktopSessionKey,
  takeHandoff,
  type ManagedSession,
  type RemoteDesktopTransportAdapter,
} from './remote-desktop-session-model'
import type { RemoteDesktopSessionSnapshot } from './remote-desktop-sessions'
import { useScreenWindowsStore } from './screen-window-list'

/** Keep control decisions with the connection across canvas changes. */
export function createViewerControl(
  managed: Map<string, ManagedSession>,
  request: RemoteDesktopTransportAdapter['request'],
  commitSnapshot: (entry: ManagedSession, patch: Partial<RemoteDesktopSessionSnapshot>) => void,
  releaseEntryInputs: (entry: ManagedSession) => void,
) {
  // Only the newest status read for this attachment may authorize an upgrade.
  async function probe(entry: ManagedSession, opening = false) {
    const read = { modeChanged: false }
    entry.probe = read
    const { connectEpoch, sink } = entry
    const status = await request(entry.hostId, 'remoteDesktop.status', {}).catch(() => null)
    if (
      entry.connectEpoch !== connectEpoch ||
      entry.probe !== read ||
      (!opening && entry.sink !== sink)
    )
      return
    entry.probe = undefined
    if (!status || status.agentOperator === undefined || (!opening && read.modeChanged))
      return false
    commitSnapshot(entry, {
      agentOperator: status.agentOperator,
      ...(!opening && status.activeController !== undefined
        ? { activeController: status.activeController }
        : {}),
    })
    return status.activeController !== undefined && mayControl(entry.snapshot)
  }

  function applyHandoff(entry: ManagedSession) {
    const mode = takeHandoff(entry)
    if (mode === 'view') void changeMode(entry, mode).catch(() => {})
    if (mode !== 'control' || entry.snapshot.watchOnly || entry.paneBlocked) return
    const { connectEpoch, sink } = entry
    void probe(entry)
      .then((free) => {
        const { snapshot } = entry
        if (
          free &&
          entry.connectEpoch === connectEpoch &&
          entry.sink === sink &&
          snapshot.attached &&
          snapshot.phase === 'live' &&
          snapshot.mode === 'view' &&
          !entry.paneBlocked &&
          mayControl(snapshot)
        )
          return changeMode(entry, 'control')
      })
      .catch(() => {})
  }

  function prepareCardWindow(
    session: RemoteDesktopSessionSnapshot,
    open: (current?: RemoteDesktopSessionSnapshot, upgrade?: boolean) => void,
  ) {
    const entry = managed.get(session.key)
    if (!entry?.paneView || session.watchOnly || entry.paneBlocked) return open(session)
    void probe(entry).then((free) => {
      if (free === undefined || !entry.binary || !['live', 'paused'].includes(entry.snapshot.phase))
        return open()
      open(entry.snapshot, free && !entry.paneBlocked)
    })
  }

  function alignComputerPane(hostId: string, canvas: HTMLCanvasElement | null) {
    const entry = managed.get(hostId)
    if (!entry || !canvas || entry.sink?.canvas !== canvas || entry.paneAsked) return
    const { snapshot } = entry
    if (snapshot.phase !== 'live' || !snapshot.viewerId) return
    entry.paneAsked = true
    if (snapshot.mode === 'control' || entry.paneBlocked || !mayControl(snapshot)) return
    entry.handoff = undefined
    entry.paneView = false
    void changeMode(entry, 'control').catch(() => {})
  }

  async function handBackComputer(sessionId: string, hostId?: string) {
    const entry = hostId ? managed.get(hostId) : undefined
    const viewerId = entry?.snapshot.viewerId
    let cancel: (() => void) | undefined
    if (entry && viewerId && entry.snapshot.mode === 'control') {
      entry.handBack?.cancel()
      cancel = () => {
        clearTimeout(timer)
        if (entry.handBack?.cancel === cancel) entry.handBack = undefined
      }
      const timer = setTimeout(cancel, 5000)
      entry.handBack = { viewerId, cancel }
    }
    try {
      await host('computer.handBack', { sessionId })
    } catch (error) {
      cancel?.()
      throw error
    }
  }

  /** Explicitly switches an active viewer between read-only watch (`view`) and interactive (`control`). */
  async function setRemoteDesktopMode(
    hostId: string | null,
    targetMode: RemoteDesktopMode,
  ): Promise<void> {
    const entry = managed.get(remoteDesktopSessionKey(hostId))
    if (!entry || entry.snapshot.phase !== 'live') return
    entry.probe = undefined
    entry.handoff = targetMode === 'view' ? 'view' : undefined
    entry.paneAsked = targetMode === 'control'
    if (entry.snapshot.mode !== targetMode) {
      entry.paneView = targetMode === 'view'
      await changeMode(entry, targetMode, true)
    }
  }

  async function changeMode(
    entry: ManagedSession,
    mode: RemoteDesktopMode,
    pane = false,
  ): Promise<void> {
    const { activeController, viewerId } = entry.snapshot
    if (entry.hostId) useScreenWindowsStore.getState().cancelMove?.(entry.hostId)
    if (mode === 'view') {
      releaseEntryInputs(entry)
      // A handover or reconnect can start before the mode acknowledgement.
      if (entry.binary) commitSnapshot(entry, { mode })
    } else if (activeController && activeController.viewerId !== viewerId) {
      if (pane) await takeOver(entry)
      return
    }
    if (entry.binary) return entry.binary.send({ type: 'session.setMode', mode })
    if (!viewerId) return
    const epoch = entry.connectEpoch
    const res = await request(entry.hostId, 'remoteDesktop.setMode', { viewerId, mode })
    if (entry.connectEpoch !== epoch || entry.snapshot.viewerId !== viewerId) return
    commitSnapshot(entry, { mode: res.mode, activeController: res.activeController })
  }

  async function takeOverRemoteDesktopSession(hostId: string | null): Promise<void> {
    const entry = managed.get(remoteDesktopSessionKey(hostId))
    if (!entry) return
    entry.probe = undefined
    entry.handoff = undefined
    entry.paneView = false
    commitSnapshot(entry, { watchOnly: undefined })
    return takeOver(entry)
  }

  async function takeOver(entry: ManagedSession): Promise<void> {
    if (entry.binary) {
      entry.binary.send({ type: 'session.takeOver' })
      return
    }
    const id = entry.snapshot.viewerId
    if (!id) return
    const epoch = entry.connectEpoch
    const res = await request(entry.hostId, 'remoteDesktop.takeOver', { viewerId: id })
    if (entry.connectEpoch !== epoch || entry.snapshot.viewerId !== id) return
    commitSnapshot(entry, { mode: res.mode, activeController: res.activeController })
  }

  async function toggleRemoteDesktopReadOnly(hostId: string | null): Promise<void> {
    const entry = managed.get(remoteDesktopSessionKey(hostId))
    if (!entry || entry.snapshot.phase !== 'live') return
    const { mode, activeController, viewerId } = entry.snapshot
    if (mode === 'view' && activeController && activeController.viewerId !== viewerId) return
    entry.probe = undefined
    entry.handoff = undefined
    entry.paneView = false
    commitSnapshot(entry, { watchOnly: mode === 'control' ? 'user' : undefined })
    await changeMode(entry, mode === 'control' ? 'view' : 'control')
  }

  return {
    applyHandoff,
    probe,
    prepareCardWindow,
    alignComputerPane,
    handBackComputer,
    setRemoteDesktopMode,
    takeOverRemoteDesktopSession,
    toggleRemoteDesktopReadOnly,
  }
}
