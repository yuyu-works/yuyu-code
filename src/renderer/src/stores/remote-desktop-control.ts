import { randomId } from '@shared/random-id'
import type { ScreenChoice, ScreenHandover } from '@shared/screen-window'
import {
  REMOTE_DESKTOP_CONTROL_FROM,
  type RemoteDesktopInputEvent,
  type RemoteDesktopMode,
} from '@shared/remote-desktop'
import { inputCanvas } from './remote-desktop-canvas'
import type { SessionView } from '@shared/thread'
import { host } from '@renderer/lib/host'
import {
  displayUnavailable,
  type RemoteDesktopAttachOptions,
  remoteDesktopSessionKey,
  type ManagedSession,
  type RemoteDesktopTransportAdapter,
} from './remote-desktop-session-model'
import type { RemoteDesktopSessionSnapshot } from './remote-desktop-sessions'
import { useScreenWindowsStore } from './screen-window-list'

export const GRANT_WAIT_MS = 5000

type Snapshot = RemoteDesktopSessionSnapshot
type Reason = 'desktop' | 'open' | 'temporary' | 'pane-watch' | 'pane-control' | 'demoted'
type PaneAction = {
  task: string
  askId?: number
  clickedAt?: number
  sentAt?: number
  pending?: {
    source: 'pane' | 'dock'
    epoch: number
    viewerId: Snapshot['viewerId']
    reply: Promise<void>
  }
  state: 'done' | 'awaiting-release' | 'pending' | 'ready' | 'checking' | 'sent' | 'granted'
}

function markSent(action: PaneAction) {
  action.state = 'sent'
  action.sentAt = performance.now()
}

function choice(watchOnly?: ScreenChoice['watchOnly']) {
  // Comparable across the two renderers, even though their performance clocks start apart.
  return { watchOnly, choiceAt: performance.timeOrigin + performance.now() }
}

export function latestChoice(
  local: ScreenChoice | undefined,
  incoming: ScreenChoice,
): ScreenChoice {
  const before = local?.choiceAt ?? 0
  const after = incoming.choiceAt ?? 0
  const { watchOnly, choiceAt } =
    after > before || (after === before && incoming.watchOnly) ? incoming : (local ?? {})
  return { watchOnly, choiceAt }
}

function ownerBlocksTakeover({ watchOnly, choiceAt }: ScreenChoice, clickedAt = 0) {
  return watchOnly === 'owner' && (choiceAt ?? 0) >= clickedAt
}

function mayControl(session: Snapshot): boolean {
  const holder = session.activeController
  return (
    !session.watchOnly &&
    (!holder || holder.viewerId === session.viewerId) &&
    !session.agentOperator
  )
}

export function displayController(session: Snapshot | null) {
  const holder = session?.activeController
  if (
    session?.mode !== 'view' ||
    !holder ||
    holder.callerKind === 'agent' ||
    !session.capabilities.includes(REMOTE_DESKTOP_CONTROL_FROM)
  )
    return
  // Only suppress the initial banner while the local window list is on its way.
  if (session.displayPeers === null) return null
  if (session.displayPeers?.includes(holder.viewerId)) return holder.viewerId
}

function takesDisplay(session: Snapshot): boolean {
  return (
    session.phase === 'live' &&
    session.hasFirstFrame &&
    !session.locked &&
    session.notice?.code !== 'permission_lost'
  )
}

/** Whether a click cannot bring over the control another window holds, or has asked for it. */
export function displaySwitchBlocked(session: Snapshot | null): boolean {
  const from = displayController(session)
  return !!session && !!from && (!takesDisplay(session) || session.controlAsked === from)
}

/** One control decision per computer. Renderers share only explicit choices, never pending work. */
export class ViewerAccess {
  intent: Reason = 'desktop'
  private retrying = false
  action?: PaneAction
  handBack?: { viewerId: string; id: string; cancel: () => void }
  display?: {
    viewerId: string
    index: number | null
    leave: (replacing?: boolean) => void
    /** This window is about to close and takes no control any more. */
    leaving?: boolean
    /** Another window that is about to close and waits for this one to take over. */
    closing?: string | undefined
    shared: boolean
  }
  granted?: RemoteDesktopMode
  probe?: { modeChanged: boolean; answered: boolean }
  waiting?: { result: Promise<boolean>; finish: (received: boolean) => void }

  finishAction() {
    // A step can stay on screen briefly after Done. Consume that exact ask until it changes.
    if (this.action?.askId !== undefined) this.action.state = 'done'
    else this.action = undefined
  }

  cancelRequest() {
    if (this.action?.state === 'checking') this.action = { ...this.action, state: 'ready' }
    this.probe = undefined
    this.waiting?.finish(false)
  }

  disconnect() {
    if (this.action?.state === 'checking' || this.action?.state === 'sent') this.finishAction()
    this.cancelRequest()
    this.handBack?.cancel()
    this.display?.leave()
    this.display = undefined
    this.granted = undefined
  }

  waitForGrant() {
    this.cancelRequest()
    let resolve!: (received: boolean) => void
    const result = new Promise<boolean>((done) => {
      resolve = done
    })
    const finish = (received: boolean) => {
      if (this.waiting?.result !== result) return
      clearTimeout(timer)
      this.waiting = undefined
      resolve(received)
    }
    // A busy older host can ignore an ordinary request without replying.
    const timer = setTimeout(() => finish(false), GRANT_WAIT_MS)
    this.waiting = { result, finish }
  }

  open(
    snapshot: Snapshot,
    options?: RemoteDesktopAttachOptions & { automatic?: boolean; retry?: boolean },
  ) {
    // A retry can itself fail before reaching live. Keep the last working mode until a fresh open.
    if (!options?.automatic)
      this.retrying = !!options?.retry && (snapshot.connectedAt !== null || this.retrying)
    if (options?.automatic || this.retrying) {
      if (this.intent === 'open') this.intent = 'temporary'
      return {
        mode: snapshot.watchOnly ? 'view' : snapshot.mode,
        watchOnly: snapshot.watchOnly,
        choiceAt: snapshot.choiceAt,
      } as const
    }
    const { watchOnly, choiceAt } = options?.handover ? latestChoice(snapshot, options) : snapshot
    const pane = options?.initialMode !== undefined && !options.handover
    const blocked = pane && (this.intent === 'demoted' || !mayControl(snapshot))
    const mode = watchOnly || blocked ? 'view' : (options?.initialMode ?? 'control')
    if (!pane) this.intent = mode === 'view' && !watchOnly ? 'temporary' : 'desktop'
    else if (this.intent !== 'demoted')
      this.intent = mode === 'view' ? 'pane-watch' : 'pane-control'
    return { mode, watchOnly, choiceAt } as const
  }

  attach(snapshot: Snapshot, options?: RemoteDesktopAttachOptions) {
    if (options?.handover) {
      const merged = latestChoice(snapshot, options)
      this.intent = options.initialMode === 'view' && !merged.watchOnly ? 'temporary' : 'desktop'
      return merged
    }
    if (this.intent === 'demoted') return
    if (!options?.initialMode && snapshot.watchOnly) {
      if (this.action?.state === 'sent') this.finishAction()
      this.intent = 'pane-watch'
      return
    }
    const action = this.action
    if (
      action?.state === 'sent' &&
      (options?.initialMode ||
        (action.sentAt !== undefined && performance.now() - action.sentAt < GRANT_WAIT_MS))
    )
      return
    if (options?.initialMode === 'view') {
      this.intent = 'pane-watch'
    } else if (
      !options?.initialMode &&
      (this.intent === 'pane-watch' ||
        this.intent === 'temporary' ||
        this.intent === 'pane-control')
    ) {
      this.intent = 'open'
    } else if (options?.initialMode === 'control' && this.intent !== 'pane-control') {
      this.intent = snapshot.mode === 'control' ? 'pane-control' : 'pane-watch'
    }
  }

  ready(
    mode: RemoteDesktopMode | undefined,
    requested: RemoteDesktopMode,
    busy: boolean,
    continuing: boolean,
  ) {
    if (this.granted !== undefined) return
    this.granted = mode
    if (this.intent === 'pane-control' && this.action && mode === 'control')
      this.action.state = 'granted'
    if (mode === 'control' && this.intent === 'demoted') this.intent = 'desktop'
    if (mode !== 'view' || requested !== 'control') return
    if (busy) {
      if (this.intent === 'desktop') this.intent = 'temporary'
    } else if (continuing) {
      this.intent = 'demoted'
      this.action = undefined
      return choice('owner')
    }
  }

  changed(
    { snapshot, sink }: ManagedSession,
    { mode, activeController, viewerId }: Pick<Snapshot, 'mode' | 'activeController' | 'viewerId'>,
  ): Partial<Snapshot> {
    if (this.probe) this.probe.modeChanged = true
    // The agent's release can arrive after the pane has already sent its takeover.
    if (
      this.action?.state === 'sent' &&
      snapshot.activeController?.callerKind === 'agent' &&
      mode === 'view' &&
      !activeController
    )
      return { activeController }
    if (this.action?.state === 'awaiting-release') {
      if (!activeController) this.action.state = 'ready'
      else if (activeController.callerKind !== 'agent') this.finishAction()
    }
    // Returning a late grant changes the local mode before the host confirms the loss.
    // Cancel the pending takeover on confirmation, keeping the original choice timestamp.
    const returnedGrant = snapshot.watchOnly === 'owner' && this.granted === 'control'
    this.granted = mode
    this.waiting?.finish(true)
    const patch: Partial<Snapshot> = { mode, activeController }
    const from = snapshot.controlAsked
    if (from) patch.controlAsked = undefined
    // A refusal can name a viewer we mistook for a sibling. Offer ordinary takeover.
    if (from && activeController?.viewerId === from && mode === 'view')
      patch.displayPeers = snapshot.displayPeers?.filter((id) => id !== from)
    if (mode === 'control') {
      if (this.intent !== 'pane-watch') {
        if (this.action?.state === 'sent') this.action.state = 'granted'
        this.intent = 'desktop'
        // A fresh grant on a legacy desktop viewer is authoritative. A pane can still
        // receive a late grant while its explicit takeover is being cancelled.
        if (
          snapshot.watchOnly === 'owner' &&
          sink &&
          sink.interactive === undefined &&
          !this.action?.pending &&
          !snapshot.capabilities.includes(REMOTE_DESKTOP_CONTROL_FROM)
        )
          Object.assign(patch, choice())
      }
    } else {
      if (returnedGrant || (snapshot.mode === 'control' && this.intent !== 'pane-watch')) {
        this.finishAction()
        if (!snapshot.watchOnly && (activeController || this.handBack?.viewerId === viewerId)) {
          this.intent = 'temporary'
        } else {
          this.intent = 'demoted'
          if (!activeController && !snapshot.watchOnly) Object.assign(patch, choice('owner'))
        }
      } else if (this.action?.state === 'sent') this.finishAction()
      this.handBack?.cancel()
    }
    return patch
  }
}

/** Keep control decisions with the connection across canvas changes. */
export function createViewerControl(
  managed: Map<string, ManagedSession>,
  getEntry: (id: string, name: string) => ManagedSession,
  request: RemoteDesktopTransportAdapter['request'],
  commitSnapshot: (entry: ManagedSession, patch: Partial<RemoteDesktopSessionSnapshot>) => void,
  releaseEntryInputs: (entry: ManagedSession) => void,
) {
  function controlled(
    hostId: string | null,
    input?: RemoteDesktopInputEvent | 'down' | 'up' | 'bind',
  ): ManagedSession | null {
    const entry = managed.get(remoteDesktopSessionKey(hostId))
    if (
      !entry ||
      entry.documentHidden ||
      entry.target.selecting ||
      entry.snapshot.watchOnly === 'owner'
    )
      return null
    if (entry.sink?.small && !inputCanvas(entry)?.interactive) return null
    const { phase, mode, hasFirstFrame, notice, attached } = entry.snapshot
    if (phase !== 'live' || mode !== 'control' || !attached) return null
    if (notice?.code === 'permission_lost' || notice?.code === 'no_active_display') return null
    if (notice?.code === 'display_asleep') return entry.sleep.allows(input) ? entry : null
    if (entry.snapshot.locked === 'dark' || notice?.code === 'capture_failed') return null
    return hasFirstFrame ? entry : null
  }

  // Only the newest status read for this attachment may authorize an upgrade.
  async function probe(entry: ManagedSession, opening = false) {
    const read = { modeChanged: false, answered: false }
    entry.access.probe = read
    const { connectEpoch, sink } = entry
    const status = await request(entry.hostId, 'remoteDesktop.status', {}).catch(() => null)
    if (
      entry.connectEpoch !== connectEpoch ||
      entry.access.probe !== read ||
      (!opening && entry.sink !== sink)
    )
      return
    entry.access.probe = undefined
    if (!status || status.agentOperator === undefined || (!opening && read.modeChanged))
      return false
    read.answered = status.activeController !== undefined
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
    if (!snapshot.viewerId) return
    const live = snapshot.attached && snapshot.phase === 'live'
    // The owner's choice also covers a late grant before the first frame or while paused.
    if (
      snapshot.mode === 'control' &&
      (snapshot.watchOnly === 'owner' || (live && entry.access.intent === 'pane-watch'))
    ) {
      void changeMode(entry, 'view').catch(() => {})
      return
    }
    if (!live || entry.access.intent !== 'open') return
    // A failed, interrupted or superseded check leaves a new canvas free to try again.
    if (snapshot.mode === 'control') {
      entry.access.intent = 'desktop'
      return
    }
    entry.access.intent = 'temporary'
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
          entry.access.intent === 'temporary' &&
          !useScreenWindowsStore.getState().opening[entry.key] &&
          mayControl(snapshot)
        ) {
          entry.access.waitForGrant()
          return changeMode(entry, 'control').catch(() => entry.access.cancelRequest())
        }
      })
      .catch(() => {})
  }

  /** Only replace our own controller. An ordinary open must never steal another device's. */
  function remoteDesktopHandover(
    session: Snapshot,
    fromCard = false,
  ): Pick<ScreenHandover, 'mode' | 'watchOnly' | 'choiceAt' | 'replaces'> {
    const entry = managed.get(session.key)
    const { watchOnly, choiceAt } = session
    const reason = entry?.access.intent
    const mode = watchOnly
      ? 'view'
      : fromCard &&
          (reason === 'temporary' || reason === 'pane-watch' || reason === 'pane-control') &&
          mayControl(session)
        ? 'control'
        : session.mode
    const replaces =
      session.mode === 'control' && (entry?.comeback.params().replaces ?? session.viewerId)
    return {
      mode,
      ...(watchOnly ? { watchOnly } : {}),
      ...(choiceAt !== undefined ? { choiceAt } : {}),
      ...(replaces ? { replaces } : {}),
    } as const
  }

  function prepareCardWindow(
    session: RemoteDesktopSessionSnapshot,
    fromPage: boolean,
    open: (current?: RemoteDesktopSessionSnapshot, upgrade?: boolean) => void,
  ) {
    const entry = managed.get(session.key)
    if (entry?.access.waiting) {
      const { sink, connectEpoch } = entry
      void entry.access.waiting.result.then((received) => {
        const current = entry.snapshot
        if (
          !received ||
          !entry.binary ||
          entry.connectEpoch !== connectEpoch ||
          current.viewerId !== session.viewerId ||
          entry.sink !== sink ||
          current.phase !== 'live'
        )
          return open()
        open(current)
      })
      return
    }
    if (
      !entry ||
      !(
        entry.access.intent === 'temporary' ||
        (!fromPage &&
          session.mode === 'view' &&
          (entry.access.intent === 'pane-watch' || entry.access.intent === 'pane-control'))
      ) ||
      session.watchOnly
    )
      return open(session)
    void probe(entry).then((free) => {
      if (free === undefined || !entry.binary || !['live', 'paused'].includes(entry.snapshot.phase))
        return open()
      open(entry.snapshot, free)
    })
  }

  type Turn = number | null | undefined
  function taskKey(sessionId: string, turn: Turn) {
    return JSON.stringify([sessionId, turn])
  }

  function canControlPane(hostId: string, sessionId: string, turn: Turn, askId?: number) {
    const action = managed.get(hostId)?.access.action
    return (
      action?.task === taskKey(sessionId, turn) &&
      action.askId === askId &&
      (action.state === 'granted' || (askId !== undefined && action.state === 'ready'))
    )
  }

  function paneMode(
    hostId: string,
    sessionId: string,
    turn: Turn,
    askId?: number,
  ): RemoteDesktopMode {
    const entry = getEntry(hostId, '')
    const { access } = entry
    const task = taskKey(sessionId, turn)
    const previous = access.action
    if (previous && (previous.task !== task || previous.askId !== askId)) {
      access.action = undefined
      if (previous.state === 'checking') access.cancelRequest()
      if (
        previous.state === 'sent' ||
        previous.state === 'granted' ||
        access.intent === 'pane-control'
      ) {
        // The canvas can survive a task switch. Return both an existing and a late grant.
        access.intent = 'pane-watch'
        applyHandoff(entry)
      }
    }
    if (askId !== undefined && access.action?.askId !== askId)
      access.action = { task, askId, state: 'ready' }
    return canControlPane(hostId, sessionId, turn, askId) ? 'control' : 'view'
  }

  async function takeOverComputer(
    sessionId: string,
    hostId: string | undefined,
    turn: Turn,
    source: 'pane' | 'dock',
    currentSession: () => SessionView | undefined,
  ) {
    if (!hostId) return host('computer.takeOver', { sessionId })
    const entry = getEntry(hostId, '')
    const { access, sink, connectEpoch } = entry
    const { activeController, viewerId } = entry.snapshot
    const task = taskKey(sessionId, turn)
    const pending = access.action?.task === task ? access.action.pending : undefined
    // The pane may replace another viewer. It cannot settle for a request from the dock.
    if (
      pending &&
      (pending.source === source || pending.source === 'pane') &&
      pending.epoch === connectEpoch &&
      pending.viewerId === viewerId
    )
      return pending.reply
    const click = choice()
    const action: PaneAction = { task, state: 'pending', clickedAt: click.choiceAt }
    access.action = action
    try {
      const reply = host('computer.takeOver', { sessionId })
      action.pending = { source, epoch: connectEpoch, viewerId, reply }
      await reply
      action.pending = undefined
      // The computer can be gone by now, or paired again.
      if (access.action !== action || managed.get(hostId) !== entry) return
      const current = currentSession()
      const now = entry.snapshot.activeController?.viewerId
      const ownerReadOnly = entry.snapshot.watchOnly === 'owner'
      // Only the pane's explicit button can replace another viewer.
      const direct =
        source === 'pane' &&
        entry.sink === sink &&
        entry.connectEpoch === connectEpoch &&
        entry.snapshot.phase === 'live'
      const requestControl = direct && entry.snapshot.mode !== 'control'
      const grantedHere = direct && !requestControl && now === entry.snapshot.viewerId
      if (
        current?.turnStartedAt !== turn ||
        current?.computer?.remoteHost?.hostId !== hostId ||
        (now && now !== activeController?.viewerId && !grantedHere) ||
        ownerBlocksTakeover(entry.snapshot, click.choiceAt)
      ) {
        access.action = undefined
        return
      }
      // The click supersedes only the owner's read-only decision that preceded it.
      if (ownerReadOnly && access.intent === 'demoted') access.intent = 'pane-watch'
      if (requestControl) markSent(action)
      else action.state = direct ? 'granted' : 'ready'
      if (entry.snapshot.watchOnly !== 'user') commitSnapshot(entry, click)
      else if (!requestControl) commitSnapshot(entry, {})
      if (requestControl) await setRemoteDesktopMode(hostId, 'control')
    } catch (error) {
      if (access.action === action) access.action = undefined
      throw error
    }
  }

  function alignComputerPane(
    hostId: string,
    canvas: HTMLCanvasElement | null,
    sessionId: string,
    turn: Turn,
    askId?: number,
  ) {
    const entry = managed.get(hostId)
    if (!entry || !canvas) return
    const current = () => (entry.sink?.small?.mirror ?? entry.sink)?.canvas === canvas
    if (!current()) return
    const { access, snapshot } = entry
    const task = taskKey(sessionId, turn)
    if (access.action?.task !== task) return
    if (snapshot.phase !== 'live' || !snapshot.viewerId || snapshot.watchOnly) return
    const action = access.action
    if (!action || action.askId !== askId || action.state !== 'ready') return
    if (snapshot.mode === 'control') {
      action.state = 'granted'
      commitSnapshot(entry, {})
      return
    }
    if (access.intent === 'demoted') return
    if (!entry.sink?.small && access.intent !== 'pane-watch' && access.intent !== 'temporary')
      return
    const operator = snapshot.agentOperator
    const holder = snapshot.activeController
    if (
      (operator && (operator.sourceSessionId ?? operator.sessionId) !== sessionId) ||
      (holder && holder.callerKind !== 'agent')
    ) {
      access.finishAction()
      access.intent = 'demoted'
      return
    }
    const acquire = () => {
      if (
        access.action !== action ||
        !current() ||
        entry.snapshot.watchOnly ||
        entry.snapshot.mode !== 'view' ||
        entry.snapshot.phase !== 'live' ||
        entry.snapshot.activeController
      )
        return
      markSent(action)
      access.intent = 'pane-control'
      void changeMode(entry, 'control', { action }).catch(() => {
        if (access.action === action) access.finishAction()
      })
    }
    if (!holder) return acquire()
    // Older binary viewers miss the agent's release while the pane is closed.
    action.state = 'checking'
    const read = probe(entry)
    const check = access.probe
    void read.then((free) => {
      if (access.action !== action || action.state !== 'checking') return
      if (free || (check?.modeChanged && !entry.snapshot.activeController)) return acquire()
      if (check?.answered && entry.snapshot.activeController?.viewerId === holder.viewerId)
        action.state = 'awaiting-release'
      else access.finishAction()
    })
  }

  function markHandBack(hostId: string, { id, cancel }: { id: string; cancel: boolean }) {
    const entry = managed.get(hostId)
    if (cancel) {
      if (entry?.access.handBack?.id === id) entry.access.handBack.cancel()
      return
    }
    if (entry) entry.access.finishAction()
    const viewerId = entry?.snapshot.viewerId
    if (!entry || !viewerId || entry.snapshot.mode !== 'control') return
    entry.access.handBack?.cancel()
    const clear = () => {
      clearTimeout(timer)
      if (entry.access.handBack?.id === id) entry.access.handBack = undefined
    }
    const timer = setTimeout(clear, 5000)
    entry.access.handBack = { viewerId, id, cancel: clear }
  }

  async function handBackComputer(sessionId: string, hostId?: string) {
    const id = randomId()
    const win = useScreenWindowsStore.getState().windows.find((w) => w.hostId === hostId && w.taken)
    const mark = (cancel: boolean) => {
      if (!hostId) return
      markHandBack(hostId, { id, cancel })
      if (win?.requestId)
        return window.kettu.screenWindows?.handBack(hostId, win.requestId, id, cancel)
    }
    try {
      await mark(false)
      await host('computer.handBack', { sessionId })
    } catch (error) {
      await mark(true)?.catch(() => {})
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
    if (targetMode === 'control' && entry.snapshot.watchOnly === 'owner') return
    entry.access.cancelRequest()
    if (targetMode === 'view') entry.access.finishAction()
    if (targetMode === 'control' || entry.access.intent !== 'demoted')
      entry.access.intent = targetMode === 'view' ? 'pane-watch' : 'pane-control'
    if (entry.snapshot.mode !== targetMode) {
      await changeMode(entry, targetMode, { takeOver: true, action: entry.access.action })
    }
  }

  function acceptRpcMode(
    entry: ManagedSession,
    viewerId: string,
    reply: Pick<Snapshot, 'mode' | 'activeController'>,
    action?: PaneAction,
  ) {
    const { mode, activeController } = reply
    if (mode === 'control') {
      commitSnapshot(entry, entry.access.changed(entry, { mode, activeController, viewerId }))
      applyHandoff(entry)
    } else {
      if (action && entry.access.action !== action) return
      if (action?.state === 'sent') entry.access.finishAction()
      commitSnapshot(entry, { mode, activeController })
    }
  }

  async function changeMode(
    entry: ManagedSession,
    mode: RemoteDesktopMode,
    pane?: { takeOver?: boolean; action?: PaneAction },
  ): Promise<void> {
    const { activeController, viewerId } = entry.snapshot
    if (entry.hostId) useScreenWindowsStore.getState().cancelMove?.(entry.hostId)
    if (mode === 'view') {
      releaseEntryInputs(entry)
      // A handover or reconnect can start before the mode acknowledgement.
      if (entry.binary || entry.snapshot.watchOnly === 'owner') commitSnapshot(entry, { mode })
    } else if (activeController && activeController.viewerId !== viewerId) {
      if (pane?.takeOver) await takeOver(entry, pane.action)
      return
    }
    if (entry.binary) return entry.binary.send({ type: 'session.setMode', mode })
    if (!viewerId) return
    const epoch = entry.connectEpoch
    const res = await request(entry.hostId, 'remoteDesktop.setMode', { viewerId, mode })
    if (entry.connectEpoch !== epoch || entry.snapshot.viewerId !== viewerId) return
    if (mode === 'control') acceptRpcMode(entry, viewerId, res, pane?.action)
    else commitSnapshot(entry, { mode: res.mode, activeController: res.activeController })
  }

  async function takeOverRemoteDesktopSession(hostId: string | null): Promise<void> {
    const entry = managed.get(remoteDesktopSessionKey(hostId))
    if (!entry) return
    entry.access.cancelRequest()
    entry.access.intent = 'desktop'
    commitSnapshot(entry, choice())
    return takeOver(entry)
  }

  async function takeOver(entry: ManagedSession, action?: PaneAction): Promise<void> {
    if (entry.binary) {
      entry.binary.send({ type: 'session.takeOver' })
      return
    }
    const id = entry.snapshot.viewerId
    if (!id) return
    const epoch = entry.connectEpoch
    const res = await request(entry.hostId, 'remoteDesktop.takeOver', { viewerId: id })
    if (entry.connectEpoch !== epoch || entry.snapshot.viewerId !== id) return
    acceptRpcMode(entry, id, res, action)
  }

  function switchDisplayControl(hostId: string | null, source: 'peer' | 'picture' | 'explicit') {
    const entry = hostId && managed.get(hostId)
    if (!entry || !entry.binary || !entry.access.display || entry.access.display.leaving) return
    const { snapshot, access } = entry
    const from = displayController(snapshot)
    if (
      !takesDisplay(snapshot) ||
      (source !== 'explicit' && (entry.sink?.small || entry.documentHidden))
    )
      return
    if (!from) {
      if (
        source === 'picture' &&
        entry.access.display.shared &&
        snapshot.mode === 'view' &&
        !snapshot.activeController &&
        mayControl(snapshot) &&
        !displayUnavailable(entry)
      )
        void changeMode(entry, 'control')
      return
    }
    if (displaySwitchBlocked(snapshot)) return
    if (snapshot.watchOnly) {
      if (source !== 'explicit') return
      access.intent = 'desktop'
      commitSnapshot(entry, choice())
    }
    commitSnapshot(entry, { controlAsked: from })
    entry.binary.send({ type: 'session.setMode', mode: 'control', from })
  }

  /** Tells the window that is about to close when nothing is left to wait for. */
  function answerClosing({ hostId, snapshot, access: { display } }: ManagedSession) {
    const from = display?.closing
    if (!hostId || !from || snapshot.controlAsked === from) return
    display.closing = undefined
    const done = snapshot.activeController?.viewerId !== from
    const { viewerId } = display
    window.kettu?.displayWindows?.send({ type: 'relieved', hostId, viewerId, from, done })
  }

  async function toggleRemoteDesktopReadOnly(hostId: string | null): Promise<void> {
    const entry = managed.get(remoteDesktopSessionKey(hostId))
    if (!entry || entry.snapshot.phase !== 'live') return
    const { mode, activeController, viewerId } = entry.snapshot
    if (displayController(entry.snapshot)) return switchDisplayControl(hostId, 'explicit')
    if (mode === 'view' && activeController && activeController.viewerId !== viewerId) return
    entry.access.cancelRequest()
    entry.access.intent = 'desktop'
    commitSnapshot(entry, choice(mode === 'control' ? 'user' : undefined))
    await changeMode(entry, mode === 'control' ? 'view' : 'control')
  }

  return {
    applyHandoff,
    probe,
    syncDisplay(entry: ManagedSession, patch: Partial<Snapshot>) {
      const { snapshot, access, hostId } = entry
      if (patch.mode) answerClosing(entry)
      if (!hostId || typeof window === 'undefined') return
      if (
        snapshot.viewerId &&
        patch.mode === 'view' &&
        patch.watchOnly === 'owner' &&
        patch.choiceAt
      )
        window.kettu?.displayWindows?.send({ type: 'owner', hostId, choiceAt: patch.choiceAt })
      if (
        !patch.phase &&
        !patch.viewerId &&
        !patch.displays &&
        patch.activeDisplayIndex === undefined
      )
        return
      const { phase } = snapshot
      const index = snapshot.activeDisplayIndex
      const viewerId = entry.comeback.params().replaces ?? snapshot.viewerId
      const live = entry.binary && snapshot.viewerId && (phase === 'live' || phase === 'paused')
      const displays = snapshot.displays.map(({ id, index }) => ({ id, index }))
      if (live && access.display?.viewerId === viewerId && access.display?.index === index) {
        if (patch.displays && viewerId)
          window.kettu?.displayWindows?.send({ type: 'state', hostId, viewerId, index, displays })
        return
      }
      access.display?.leave(!!live)
      access.display = undefined
      snapshot.displayPeers = undefined
      snapshot.controlAsked = undefined
      if (!live || !viewerId) return
      const api = window.kettu?.displayWindows
      if (!api) return
      snapshot.displayPeers = null
      const display: NonNullable<ViewerAccess['display']> = {
        viewerId,
        index,
        shared: false,
        leave(replacing?: boolean) {
          off()
          if (!replacing) api.send({ type: 'leave', hostId, viewerId })
        },
      }
      access.display = display
      const off = api.subscribe((update) => {
        if (access.display !== display || update.hostId !== hostId || update.viewerId !== viewerId)
          return
        // The last window can still request control after its sibling closes.
        if (update.peers.length) display.shared = true
        commitSnapshot(entry, { displayPeers: update.peers })
        if (update.closing === viewerId) display.leaving = true
        else if (update.closing) {
          display.closing = update.closing
          const holds = displayController(entry.snapshot) === update.closing
          if (holds && access.intent !== 'pane-watch') switchDisplayControl(hostId, 'peer')
          answerClosing(entry)
        }
      })
      api.send({ type: 'state', hostId, viewerId, index, displays })
    },
    switchDisplayControl,
    controlled,
    prepareCardWindow,
    remoteDesktopHandover,
    mergeWindowChoice(hostId: string, selection: ScreenChoice) {
      const entry = managed.get(hostId)
      if (!entry) return
      const merged = latestChoice(entry.snapshot, selection)
      if (
        merged.choiceAt === entry.snapshot.choiceAt &&
        merged.watchOnly === entry.snapshot.watchOnly
      )
        return
      if (merged.watchOnly) {
        entry.access.cancelRequest()
        const { action } = entry.access
        const clickedAt = action?.state === 'pending' ? action.clickedAt : undefined
        if (merged.watchOnly === 'user' || ownerBlocksTakeover(merged, clickedAt))
          entry.access.finishAction()
      }
      commitSnapshot(entry, merged)
      if (merged.watchOnly === 'owner') applyHandoff(entry)
    },
    paneMode,
    canControlPane,
    takeOverComputer,
    alignComputerPane,
    markHandBack,
    handBackComputer,
    setRemoteDesktopMode,
    takeOverRemoteDesktopSession,
    toggleRemoteDesktopReadOnly,
  }
}
