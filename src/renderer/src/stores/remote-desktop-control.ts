import type { RemoteDesktopMode } from '@shared/remote-desktop'
import { host } from '@renderer/lib/host'
import {
  mayControl,
  remoteDesktopSessionKey,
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
    const { connectEpoch, sink, snapshot } = entry
    if (!snapshot.attached || !snapshot.viewerId || snapshot.phase !== 'live') return
    if (entry.intent === 'pane-watch' && snapshot.mode === 'control') {
      void changeMode(entry, 'view').catch(() => {})
      return
    }
    if (entry.intent !== 'open') return
    // A failed, interrupted or superseded check leaves a new canvas free to try again.
    if (snapshot.mode === 'control') {
      entry.intent = 'desktop'
      return
    }
    entry.intent = 'watch'
    if (snapshot.watchOnly) return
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
          entry.intent === 'watch' &&
          !useScreenWindowsStore.getState().opening[entry.key] &&
          mayControl(snapshot)
        ) {
          entry.intent = 'desktop'
          return changeMode(entry, 'control')
        }
      })
      .catch(() => {})
  }

  function prepareCardWindow(
    session: RemoteDesktopSessionSnapshot,
    fromPage: boolean,
    open: (current?: RemoteDesktopSessionSnapshot, upgrade?: boolean) => void,
  ) {
    const entry = managed.get(session.key)
    if (
      !entry ||
      !(entry.intent === 'watch' || (!fromPage && entry.intent === 'pane-watch')) ||
      session.watchOnly
    )
      return open(session)
    void probe(entry).then((free) => {
      if (free === undefined || !entry.binary || !['live', 'paused'].includes(entry.snapshot.phase))
        return open()
      open(entry.snapshot, free)
    })
  }

  function alignComputerPane(
    hostId: string,
    canvas: HTMLCanvasElement | null,
    sessionId: string,
    changed: boolean,
  ) {
    const entry = managed.get(hostId)
    if (
      !entry ||
      !canvas ||
      entry.sink?.canvas !== canvas ||
      (entry.intent !== 'pane-watch' && entry.intent !== 'watch')
    )
      return
    const { snapshot } = entry
    if (snapshot.phase !== 'live' || !snapshot.viewerId) return
    if (snapshot.mode === 'control' || snapshot.watchOnly) return
    // Both the dock and the pane publish you/asks. A matching agent can still
    // appear in status while waiting for its human step, but must release first.
    const operator = snapshot.agentOperator
    if (operator && (operator.sourceSessionId ?? operator.sessionId) !== sessionId) return
    if (snapshot.activeController) {
      if (snapshot.activeController.callerKind !== 'agent') entry.intent = 'demoted'
      else if (changed) void probe(entry)
      return
    }
    entry.intent = 'pane-control'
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
    if (targetMode === 'control' || entry.intent !== 'demoted')
      entry.intent = targetMode === 'view' ? 'pane-watch' : 'pane-control'
    if (entry.snapshot.mode !== targetMode) {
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
    entry.intent = 'desktop'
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
    entry.intent = 'desktop'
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
