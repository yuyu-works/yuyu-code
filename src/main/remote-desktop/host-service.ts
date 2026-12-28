// Host-side security gate, single-controller mutex, Computer Use coordinator, and dual-path
// transport (RPC + raw binary Data Lane) for Yuyu Code Remote Desktop (`sh.kettu.remote-desktop`).

import {
  connectLanePort,
  type DataLaneOutputSink,
  type RemoteDesktopLanePortMessage,
  viewerCapabilities,
} from './lane-port'
import { DesktopPermissions } from './permission-service'
import { ComputerLiveAccess } from './computer-live-access'
import { desktopReason } from '@shared/message-templates'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import {
  ComputerScreenCallError,
  parseComputerScreenCall,
  type ComputerScreenCall,
} from '@shared/computer-screen'
import type {
  ComputerAct,
  ComputerHold,
  ComputerScreenToolName,
  ComputerUseSettings,
  RemoteComputerCallResult,
  RemoteComputerCaller,
  RemoteComputerControlAction,
  RemoteComputerHoldSnapshot,
} from '@shared/computer-use'
import { CONTROL_WAIT_MS, ControlWait, SurfaceControls } from '@shared/control'
import { portError } from '@shared/hosts-text'
import { PRODUCT_NAME } from '@shared/yuyu/brand-text'
import type { PortChannel } from '@shared/port-channel'
import { PortRequestError, type ToPort } from '@shared/port-rpc'
import type { ComputerLiveReason } from '@shared/remote/computer-live'
import type { ComputerLiveCheck } from '@shared/remote/computer-live-port'
import type { MuxStream } from '@shared/remote/stream-mux'
import { macControlPermission } from '@shared/yuyu/mac-permissions'
import {
  REMOTE_DESKTOP_ID,
  byteToFrameKind,
  decodeRemoteDesktopVideoFrame,
  encodeRemoteDesktopControlMessage,
  encodeRemoteDesktopVideoFrame,
  isRemoteDesktopCodec,
  isRemoteDesktopMode,
  isRemoteDesktopPermissionKind,
  isRemoteDesktopQuality,
  isRemoteDesktopLocalMethod,
  parseRemoteDesktopViewerControl,
  pluginSupportsRemoteDesktopInputReleaseAll,
  REMOTE_DESKTOP_CLICKS_CAPABILITY,
  REMOTE_DESKTOP_CONTROL_CHANNEL,
  REMOTE_DESKTOP_MAX_VIDEO_PAYLOAD_BYTES,
  REMOTE_DESKTOP_RUNAWAY_IN_FLIGHT_FRAMES,
  REMOTE_DESKTOP_SCTP_MAX_BUFFERED_BYTES,
  REMOTE_DESKTOP_VIDEO_CHANNEL,
  REMOTE_DESKTOP_VIDEO_HEADER_BYTES,
  REMOTE_DESKTOP_VIDEO_PROTOCOL_VERSION,
  RemoteDesktopControlDecoder,
  RemoteDesktopVideoStreamDecoder,
  sanitizeRemoteDesktopInputEvent,
  supportsRemoteDesktopInput,
  type RemoteDesktopAgentOperator,
  type RemoteDesktopCloseReason,
  type RemoteDesktopCodec,
  type RemoteDesktopControllerInfo,
  type RemoteDesktopDisplay,
  type RemoteDesktopEvent,
  type RemoteDesktopHostToPluginControl,
  type RemoteDesktopHostToViewerControl,
  type RemoteDesktopHostStatus,
  type RemoteDesktopIndicatorState,
  type RemoteDesktopInputEvent,
  type RemoteDesktopMode,
  type RemoteDesktopModifier,
  type RemoteDesktopNoticeCode,
  type RemoteDesktopOpenParams,
  type RemoteDesktopOpenResult,
  type RemoteDesktopPointerEvent,
  type RemoteDesktopPermissionKind,
  type RemoteDesktopQuality,
  type RemoteDesktopSettings,
  type RemoteDesktopTransportHint,
  type RemoteDesktopVideoPacket,
} from '@shared/remote-desktop'
import { CursorCopies, InputGate } from '@shared/remote-desktop-copies'
import { cursorState, parseCursorImage } from '@shared/remote-desktop-cursor'
import { typedText, type RemoteDesktopOwnClipboard } from '@shared/remote-desktop-clipboard'
import { systemClock } from '../../remote-host/rd-media/line'
import type { DataLaneRouter, IncomingLaneRequest } from '../../remote-host/data-lane'
import type { NativePluginLogger } from '../native-plugins/host'
import { ClipboardShare, PASTE_MS, type CameText } from './clipboard'
import {
  LocalRemoteDesktopPluginBridge,
  type RemoteDesktopPluginBridge,
  type RemoteDesktopPluginState,
  type RemoteDesktopPluginViewerStreams,
} from './plugin-bridge'
import {
  inspectMacDisplayState,
  wakeMacDisplay,
  type DisplaySleepBlocker,
  type DisplayStateInspector,
  type DisplayWaker,
  type MacDisplayPowerState,
} from './display-wake'
import { lockHostScreen, type ScreenLocker } from './screen-lock'
import { ScreenLockNotices } from './screen-lock-notices'
import { PRIVACY_SCREEN } from '@shared/yuyu/features'
import { PrivacyScreen } from './privacy-screen'
import { RemoteDrag } from './window-drag'
import { agentFailure, agentStoppedFailure, toPortError } from './host-errors'

/** Identity attached to every incoming local, remote, or automated Agent Remote Desktop stream. */
export interface RemoteDesktopCaller {
  kind: 'local' | 'remote' | 'agent'
  deviceId: string
  deviceName: string
  via: 'direct' | 'p2p' | 'relay' | 'local'
  /** Opaque, host-only identity of the dedicated socket owning both streams. */
  rdSessionId?: string
  /** Caller authorization role; isolated external Bot sessions are always rejected. */
  role?: 'owner' | 'bot'
  /** Present when `kind === 'agent'`: identifies the calling Agent & session for overlay/hub provenance. */
  agent?: {
    agentId: string
    agentName: string
    sourceHostName: string
    sourceSessionId: string
    sessionTitle?: string
  }
}

export interface RemoteDesktopHostServiceDeps {
  /** False on headless Linux daemons; true on macOS/Windows desktop hosts. */
  supported: boolean
  platform?: NodeJS.Platform
  /** Reads the live `settings.remoteDesktop` slice. */
  getSettings(): RemoteDesktopSettings
  /** Reads the live `settings.computerUse.enabled` switch (defaults to true when omitted). */
  getComputerUseEnabled?: () => boolean
  hasAccessibility?(): boolean
  hasScreenRecording?(): boolean | Promise<boolean>
  guidePermission?(
    first: RemoteDesktopPermissionKind,
    request: (kind: RemoteDesktopPermissionKind, active?: () => boolean) => Promise<void>,
    enabled: () => boolean,
  ): Promise<void>
  revokeComputerLive?(reason: ComputerLiveReason): void
  /** Reads the independent local-only `settings.computerUse.allowRemoteAgentAutomation` switch. */
  getAllowRemoteAgentAutomation?: () => boolean
  /** Display name of this host for clear cross-host setup/error guidance. */
  getHostName?: () => string
  /** Where the program is that captures the screen and sends input; null in a build without it. */
  program: string | null
  /** Current Computer Use hold, if an agent turn is actively holding the desktop. */
  getComputerHold?: () => ComputerHold | null
  /** Pauses / takes over an active Computer Use session when a human remote controller acts. */
  pauseComputerUse?: (sessionId: string) => void | Promise<void>
  /** Notified whenever the top-of-screen indicator pill should show, update, or hide. */
  onIndicatorChange?: (indicator: RemoteDesktopIndicatorState | null) => void
  /** Notified right before a remote pointer event is injected into this computer. */
  onPointerInput?: (event: RemoteDesktopPointerEvent, onPrimaryDisplay: boolean) => void
  /** This computer's clipboard, where it can be shared. */
  clipboard?: RemoteDesktopOwnClipboard
  /** Injectable OS screen lock callback used when `autoLockOnDisconnect` is enabled. */
  lockScreen?: ScreenLocker
  /** Whether the OS session is locked now; null when that cannot be told. */
  isScreenLocked?: () => Promise<boolean | null>
  /** Injectable macOS display wake callback used when 0 active displays are reported. */
  wakeDisplay?: DisplayWaker
  /** Injectable macOS display power-state inspector distinguishing asleep vs headless hosts. */
  inspectDisplayState?: DisplayStateInspector
  /** Session-scoped assertion preventing idle display sleep while viewers are actively streaming. */
  displaySleepBlocker?: DisplaySleepBlocker
  cleanPrivacyPictures?(): Promise<void>
  /** Retry intervals (ms) between `rd.probe` polls after waking a sleeping macOS display. */
  wakeRetryDelaysMs?: readonly number[]
  /** Injectable plugin bridge (defaults to `LocalRemoteDesktopPluginBridge`). */
  bridge?: RemoteDesktopPluginBridge
  /** Optional override for `caller.kind = 'agent'` on-demand frame capture timeout (tests). */
  agentFrameTimeoutMs?: number
  /** Optional override for `caller.kind = 'agent'` idle auto-release timeout (tests). */
  agentIdleReleaseMs?: number
  socketDir?: string
  log?: NativePluginLogger
}

export type { RemoteDesktopLanePortMessage } from './lane-port'

interface ClientPortEntry {
  readonly port: PortChannel
  readonly caller: RemoteDesktopCaller
  readonly viewerIds: Set<string>
}

interface ViewerRecord {
  readonly viewerId: string
  readonly caller: RemoteDesktopCaller
  /** The viewer this one said it takes the place of, as the device named it. */
  readonly replaces: string | null
  /** Opening took control from another viewer, whose own end no longer locks the screen. */
  readonly tookControl: boolean
  readonly portEntry: ClientPortEntry | null
  readonly pluginStreams: RemoteDesktopPluginViewerStreams
  readonly videoDecoder: RemoteDesktopVideoStreamDecoder
  mode: RemoteDesktopMode
  quality: RemoteDesktopQuality
  codec: RemoteDesktopCodec
  displayIndex: number
  mapPrimaryModifier: boolean
  /** The viewer chose `mapPrimaryModifier` itself, so the computer's setting does not replace it. */
  readonly ownModifierMap: boolean
  readonly cursorImages: boolean
  /** Whether it can take part in sharing the clipboard. */
  clipboard: boolean
  paused: boolean
  width: number
  height: number
  hardwareEncoder: boolean
  /** Optional raw binary Data Lane stream attached for zero-base64 `rd/video` delivery. */
  dataLaneVideo: (DataLaneOutputSink & { controlId?: symbol }) | null
  /** Optional raw binary Data Lane stream attached for `rd/control` delivery. */
  dataLaneControl:
    (DataLaneOutputSink & { id: symbol; input: InputGate; cursors?: CursorCopies }) | null
  /** Unacknowledged RPC frame sequence numbers (bounded only by runaway safety net). */
  inFlightSeqs: number[]
  /** Set once on extreme runaway RPC backlog so deltas drop cleanly until the next IDR arrives. */
  waitingForKeyframe: boolean
  /** Packet-boundary framing cursor for zero-copy raw binary Data Lane `rd/video` streaming. */
  dataLanePacketRemaining: number
  dataLaneSkippingPacket: boolean
  dataLaneHeaderPending: Uint8Array
  dataLaneConfigPending: { buf: Uint8Array; filled: number } | null
  dataLaneWaitingForKeyframe: boolean
  /** True when the active Data Lane video sink needs a `config` before the next `key` frame. */
  dataLaneNeedsConfig: boolean
  /** Latest `avcC` config packet cached for fallback replay before recovery keyframes. */
  lastConfigPacket: RemoteDesktopVideoPacket | null
  /** True until the viewer acks a frame at or after `lastConfigPacket.seq`, or on keyframe request. */
  needsConfigReplay: boolean
  /** Avoids emitting a duplicate `config` when the previous RPC packet was already `config`. */
  lastDeliveredWasConfig: boolean
  /** Start after the RPC reply or the standalone video lane acknowledgement. */
  pendingStart: Extract<RemoteDesktopHostToPluginControl, { type: 'session.start' }> | null
  /** Key codes sent by this viewer with no matching key-up yet. */
  readonly pressedKeys: Set<string>
  inputGeneration: number
  /** Active FIFO barrier while a control write waits on an async precondition (wake / handoff). */
  controlWriteBarrier: Promise<void> | null
  /** In-flight plugin control writes awaited before closing the plugin stream. */
  readonly pendingControlWrites: Set<Promise<void>>
  /** True from a `no_active_display` notice until a display is back. */
  noActiveDisplayNotified?: boolean
  closing: boolean
}

interface VideoAckMetrics {
  recvAtUs?: number
  bytes?: number
  decodeMs?: number
}

interface AgentFrameWaiter {
  resolve(packet: RemoteDesktopVideoPacket): void
  reject(error: Error): void
  timer: ReturnType<typeof setTimeout>
}

interface AgentVisionSession {
  readonly key: string
  readonly deviceId: string
  readonly sourceSessionId: string
  readonly viewerId: string
  readonly agentId: string
  readonly agentName: string
  readonly sourceHostName: string
  readonly sessionTitle: string
  lastAction: 'read' | 'act' | null
  lastAct: ComputerAct | null
  actSeq: number
  idleTimer: ReturnType<typeof setTimeout> | null
  readonly frameWaiters: Set<AgentFrameWaiter>
}

type AgentOpenOutcome =
  | { ok: true; session: AgentVisionSession; viewer: ViewerRecord }
  | { ok: false; failure: RemoteComputerCallResult }

interface InFlightAgentOpen {
  readonly key: string
  readonly deviceId: string
  readonly sourceSessionId: string
  aborted: 'stopped' | 'released' | 'disconnected' | 'disabled' | null
  promise: Promise<AgentOpenOutcome>
}
const DEFAULT_AGENT_FRAME_TIMEOUT_MS = 8_000
const DEFAULT_AGENT_IDLE_RELEASE_MS = 2 * 60_000
const MAX_AGENT_SNAPSHOT_BYTES = 3_145_728
const DEFAULT_MAC_WAKE_RETRY_DELAYS_MS: readonly number[] = [150, 250, 400, 500, 600, 700]
// The Windows helper reports display changes every 3 s, so an empty list that outlives one report is
// not just a display mode switch.
const NO_ACTIVE_DISPLAY_CONFIRM_MS = 3_500
const DISPLAY_ASLEEP_NOTICE_MESSAGE = 'Host display is asleep and could not be woken.'
const NO_ACTIVE_DISPLAY_NOTICE_MESSAGE = 'No active display is available on the host computer.'
/** Modifier key codes released after regular keys during synthetic key-up flushes. */
const MODIFIER_KEY_CODES = new Set([
  'ShiftLeft',
  'ShiftRight',
  'ControlLeft',
  'ControlRight',
  'AltLeft',
  'AltRight',
  'MetaLeft',
  'MetaRight',
  'OSLeft',
  'OSRight',
])

interface MacDisplayWakeResult {
  displays: RemoteDesktopDisplay[]
  displayState: MacDisplayPowerState
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms)
    timer.unref?.()
  })
}

function agentSessionKey(deviceId: string, sourceSessionId: string): string {
  return `${deviceId}:${sourceSessionId}`
}

function agentWindowBusy(): RemoteComputerCallResult {
  return agentFailure('busy', 'The user holds a window on this computer. Wait for hand-back.')
}

const EMPTY_U8 = new Uint8Array(0)

const NO_PROGRAM_MESSAGE = `This build of ${PRODUCT_NAME} cannot share this computer’s screen`

const SILENT_LOG: NativePluginLogger = {
  info: () => {},
  warn: () => {},
  error: () => {},
}

function asRecord(params: unknown): Record<string, unknown> {
  if (params === undefined || params === null) return {}
  if (typeof params !== 'object' || Array.isArray(params)) {
    throw new PortRequestError({ code: 'invalid_params', message: 'params must be an object' })
  }
  return params as Record<string, unknown>
}

function requireViewerId(record: Record<string, unknown>): string {
  const id = record.viewerId
  if (typeof id !== 'string' || id.trim().length === 0 || id.length > 128) {
    throw new PortRequestError({
      code: 'invalid_params',
      message: 'viewerId must be a non-empty string',
    })
  }
  return id
}

function transportHintFromVia(via: RemoteDesktopCaller['via']): RemoteDesktopTransportHint {
  if (via === 'p2p') return 'p2p'
  if (via === 'relay') return 'relay'
  return 'direct'
}

/** Most viewers the owner's decisions are kept for; the oldest go first. */
const MAX_OWNER_DECISIONS = 128
/** The longest viewer id a device may name in `replaces`, as for a viewer over a node. */
const MAX_REPLACES_LENGTH = 128

/** What the owner did at this computer to a viewer. */
type OwnerDecision = 'disconnected' | 'read-only'

function replacesOf(value: unknown): string | null {
  const id = typeof value === 'string' ? value.trim() : ''
  return id && id.length <= MAX_REPLACES_LENGTH ? id : null
}

const viewerNotActive = (viewerId: string): PortRequestError =>
  new PortRequestError({
    code: 'not_found',
    message: `Remote Desktop viewer "${viewerId}" is not active`,
    data: desktopReason('rd_viewer_not_active', 'viewer_not_active'),
  })

const ownerDisconnected = (): PortRequestError =>
  new PortRequestError({
    code: 'forbidden',
    message: 'The owner of this computer disconnected this Remote Desktop session',
    data: desktopReason('rd_owner_disconnected', 'owner_disconnected'),
  })

export class RemoteDesktopHostService {
  private readonly platform: NodeJS.Platform
  private readonly log: NativePluginLogger
  private readonly bridge: RemoteDesktopPluginBridge
  private readonly privacy = new PrivacyScreen(
    async () => {
      const { program, supported } = this.deps
      if (!PRIVACY_SCREEN || !supported || !program || !this.isTurnedOn() || this.disposed) return
      await this.permissions.start(program)
      if (!this.disposed) return this.bridge.cover
      return undefined
    },
    () => this.deps.getSettings(),
    async () => (await import('./privacy-picture-system')).localPictures(),
    (message) => this.log.warn(message),
  )
  private readonly ownsBridge: boolean
  private readonly lockScreen: ScreenLocker
  private readonly wakeDisplay: DisplayWaker
  private readonly inspectDisplayState: DisplayStateInspector
  private readonly displaySleepBlocker: DisplaySleepBlocker | null
  private readonly wakeRetryDelaysMs: readonly number[]

  private readonly ports = new Set<ClientPortEntry>()
  private readonly viewers = new Map<string, ViewerRecord>()
  private readonly openingViewerIds = new Set<string>()
  private readonly agentSessions = new Map<string, AgentVisionSession>()
  private readonly agentByViewerId = new Map<string, AgentVisionSession>()
  private readonly agentOpenInFlight = new Map<string, InFlightAgentOpen>()
  private readonly stoppedAgentKeys = new Set<string>()
  private readonly agentControls: SurfaceControls

  private activeControllerId: string | null = null
  /**
   * By device and viewer id, so that a device learns nothing about another's viewers. A viewer whose
   * line broke may come back before or after this computer notices, and finds the decision here.
   */
  private readonly ownerDecisions = new Map<string, OwnerDecision>()
  /** Times the owner disconnected everyone, so a viewer still opening then is refused too. */
  private ownerDisconnects = 0
  private readonly windowGates = new Set<PortChannel>()
  private windowController: PortChannel | null = null
  /** The drag of the device in control, for this app's own windows to tell when it moves them. */
  readonly drag = new RemoteDrag((event) => {
    const viewer = this.activeControllerId ? this.viewers.get(this.activeControllerId) : undefined
    void viewer?.pluginStreams.sendControl({ type: 'input', event }).catch(() => {})
  })
  private pluginState: RemoteDesktopPluginState
  private hasProbedState: boolean
  private initialProbeInFlight: Promise<boolean> | null = null
  private displayWakeInFlight: Promise<MacDisplayWakeResult> | null = null
  private noActiveDisplayTimer: ReturnType<typeof setTimeout> | null = null
  private displaySleepBlockerId: number | null = null
  private probeEpoch = 0
  private readonly permissions: DesktopPermissions
  private openingViewers = 0
  private readonly liveAccess = new ComputerLiveAccess()
  private lastIndicatorJson: string | null = null
  private unsubBridgeState: (() => void) | null = null
  private unsubBridgeRunState: (() => void) | null = null
  private disposed = false
  private readonly screenLock: ScreenLockNotices<ViewerRecord>
  private readonly clipboard: ClipboardShare | null
  /** What came for the clipboard goes there in turn, and before any input that came after it. */
  private clipboardWork: Promise<void> | null = null

  constructor(private readonly deps: RemoteDesktopHostServiceDeps) {
    this.platform = deps.platform ?? process.platform
    this.log = deps.log ?? SILENT_LOG
    this.clipboard = deps.clipboard
      ? new ClipboardShare(deps.clipboard, (message) => this.log.warn(message))
      : null
    this.lockScreen = deps.lockScreen ?? (() => lockHostScreen(this.platform))
    this.wakeDisplay = deps.wakeDisplay ?? (() => wakeMacDisplay({ platform: this.platform }))
    this.inspectDisplayState =
      deps.inspectDisplayState ??
      ((activeDisplayCount?: number) =>
        inspectMacDisplayState({ platform: this.platform, activeDisplayCount }))
    this.displaySleepBlocker = deps.displaySleepBlocker ?? null
    this.wakeRetryDelaysMs = deps.wakeRetryDelaysMs ?? DEFAULT_MAC_WAKE_RETRY_DELAYS_MS
    this.agentControls = new SurfaceControls({
      changed: () => {
        this.syncIndicator()
        this.broadcastStatus()
      },
    })
    this.screenLock = new ScreenLockNotices({
      isScreenLocked: deps.isScreenLocked,
      lockChanged: () => {
        if (!this.disposed) this.syncClipboard()
      },
      viewers: () => [...this.viewers.values()],
      notice: (viewer, code, message) => this.emitNoticeToViewer(viewer, code, message),
      rejectFrameWaiters: (viewerId, message) => this.rejectAgentFrameWaiters(viewerId, message),
    })

    if (deps.bridge) {
      this.bridge = deps.bridge
      this.ownsBridge = false
    } else {
      this.bridge = new LocalRemoteDesktopPluginBridge({
        platform: this.platform,
        socketDir: deps.socketDir,
        log: this.log,
      })
      this.ownsBridge = true
    }

    this.permissions = new DesktopPermissions(deps, {
      platform: this.platform,
      bridge: this.bridge,
      enabled: () => !this.disposed && this.isTurnedOn(),
      epoch: () => this.probeEpoch,
      busy: () => this.viewers.size > 0 || this.openingViewers > 0,
      state: () => this.pluginState,
      update: (state, probed) => {
        this.pluginState = state
        if (probed) this.hasProbedState = true
      },
      status: () => this.getStatus(),
      broadcast: () => this.broadcastStatus(),
      wake: () => this.ensureMacDisplaysAwake({ forceProbe: false }),
      warn: (message) => this.log.warn(message),
    })
    this.pluginState = this.bridge.state
    this.hasProbedState = this.pluginState.version !== null
    this.unsubBridgeState = this.bridge.onStateChange((state) => {
      this.pluginState = state
      if (state.version !== null) {
        this.hasProbedState = true
      }
      this.syncNoActiveDisplayNotice()
      this.broadcastStatus()
    })
    this.unsubBridgeRunState = this.bridge.onRunStateChange((runState) => {
      if (runState.state === 'failed' || runState.state === 'off') {
        if (this.viewers.size > 0) {
          void this.disconnectAll('plugin_stopped')
        } else if (this.windowGates.size > 0) {
          this.revokeComputerLive('remote_disabled')
        }
      }
      this.broadcastStatus()
    })
  }

  /** Reads the permissions and displays once at the start, when Remote Desktop is on. */
  async start(): Promise<void> {
    if (this.deps.supported) void this.deps.cleanPrivacyPictures?.().catch(() => {})
    await this.ensureInitialStatusProbed()
    this.broadcastStatus()
  }

  /** Ends every session and then the program, which runs only while Remote Desktop is on. */
  private async stopProgram(): Promise<void> {
    this.probeEpoch++
    this.initialProbeInFlight = null
    this.displayWakeInFlight = null
    await this.disconnectAll('disabled')
    // Turned on again meanwhile.
    if (this.isTurnedOn()) return
    await this.bridge.stop()
    this.hasProbedState = this.bridge.state.version !== null
    this.broadcastStatus()
  }

  /** Check local viewing consent without starting the desktop program or a capture session. */
  async computerLiveUnavailable(): Promise<ComputerLiveReason | null> {
    return this.liveAccess.check(this.deps, this.platform, this.screenLock, () => this.disposed)
  }

  /** Each transferred port represents one viewer. No identity is accepted in a check. */
  connectComputerLiveGate(port: PortChannel): void {
    this.windowGates.add(port)
    let last = 0
    let epoch = 0
    let pending: Promise<void> = Promise.resolve()
    const release = (): void => {
      epoch += 1
      if (this.windowController === port) this.windowController = null
    }
    const close = (): void => {
      if (!this.windowGates.delete(port)) return
      release()
      port.close()
    }
    port.onClose(close)
    port.onMessage((raw) => {
      if (!this.windowGates.has(port)) return
      if (!raw || typeof raw !== 'object') return close()
      const { type, id, action } = raw as Record<string, unknown>
      if (type === 'release') return release()
      if (
        type !== 'check' ||
        typeof id !== 'number' ||
        id !== last + 1 ||
        (action !== 'inspect' && action !== 'claim' && action !== 'verify')
      )
        return close()
      last = id
      const at = epoch
      pending = pending.then(async () => {
        if (!this.windowGates.has(port)) return
        try {
          const reason = await this.checkWindowControl(port, action, () => epoch !== at)
          if (!this.windowGates.has(port)) return
          if (reason && this.windowController === port) this.windowController = null
          port.send({ type: 'checked', id, reason })
        } catch {
          close()
        }
      })
    })
  }

  private async checkWindowControl(
    port: PortChannel,
    action: ComputerLiveCheck,
    released: () => boolean,
  ): Promise<ComputerLiveReason | null> {
    const unavailable = await this.computerLiveUnavailable()
    if (unavailable) return unavailable
    if (!this.windowGates.has(port)) return 'not_controller'
    if (this.platform === 'darwin' && !this.deps.hasAccessibility?.()) return 'accessibility'
    if (action === 'inspect') return null
    if (released()) return 'not_controller'
    if (action === 'verify' && this.windowController !== port) return 'not_controller'
    if (
      this.activeControllerId !== null ||
      (this.windowController && this.windowController !== port)
    ) {
      return 'control_busy'
    }
    this.windowController = port
    return null
  }

  revokeComputerLive(reason: ComputerLiveReason): void {
    this.liveAccess.revoke(reason)
    this.windowController = null
    this.deps.revokeComputerLive?.(reason)
    for (const gate of this.windowGates) gate.close()
    this.windowGates.clear()
  }

  /** Returns the current host status snapshot (safe to expose to local UI and paired owner devices). */
  getStatus(): RemoteDesktopHostStatus {
    const settings = this.deps.getSettings()
    const installed = this.deps.supported && this.deps.program !== null
    const permissions = this.effectivePermissions()
    const permissionsReady =
      this.platform === 'darwin' ? permissions.screenRecording && permissions.accessibility : true
    const activeController = this.activeControllerInfo()
    const agentOperator = this.currentAgentOperator()

    return {
      supported: installed,
      installed,
      enabled: installed && settings.enabled,
      permissions,
      permissionsReady: installed ? permissionsReady : false,
      hardwareEncoder: this.pluginState.hardwareEncoder,
      displays: structuredClone(this.pluginState.displays),
      activeController,
      viewerCount: this.viewers.size,
      agentOperator,
    }
  }

  /** Current top-of-screen indicator state, or null when no remote desktop viewer is connected. */
  getIndicatorState(): RemoteDesktopIndicatorState | null {
    if (this.viewers.size === 0) return null
    const controller = this.activeControllerInfo()
    if (controller) {
      return {
        mode: 'control',
        deviceId: controller.deviceId,
        deviceName: controller.deviceName,
        viewerCount: this.viewers.size,
        ...(controller.agentName ? { agentName: controller.agentName } : {}),
        ...(controller.sourceHostName ? { sourceHostName: controller.sourceHostName } : {}),
      }
    }
    const first = this.viewers.values().next().value
    if (!first) return null
    return {
      mode: 'view',
      deviceId: first.caller.deviceId,
      deviceName: first.caller.deviceName,
      viewerCount: this.viewers.size,
      ...(first.caller.agent?.agentName ? { agentName: first.caller.agent.agentName } : {}),
      ...(first.caller.agent?.sourceHostName
        ? { sourceHostName: first.caller.agent.sourceHostName }
        : {}),
    }
  }

  /** Notified by main when `settings.remoteDesktop` changes. */
  onSettingsChanged(next: RemoteDesktopSettings): void {
    if (!next.enabled) void this.stopProgram()
    this.syncClipboard()
    for (const viewer of this.viewers.values()) {
      if (!viewer.ownModifierMap && viewer.mapPrimaryModifier !== next.smartModifierMap) {
        viewer.mapPrimaryModifier = next.smartModifierMap
        void this.sendPluginControl(viewer, {
          type: 'session.setModifierMap',
          mapPrimaryModifier: next.smartModifierMap,
        }).catch(() => {})
      }
    }
    this.broadcastStatus()
    if (next.enabled && !this.hasProbedState) {
      void this.ensureInitialStatusProbed().then((changed) => {
        if (changed) this.broadcastStatus()
      })
    }
  }

  /** Notified by main when Computer Use hold changes. */
  onComputerHoldChanged(): void {
    this.broadcastStatus()
  }

  /**
   * Notified by main when `settings.computerUse` changes: turning `enabled` off immediately ends
   * every active `caller.kind = 'agent'` vision session (local and cross-host); turning
   * `allowRemoteAgentAutomation` off immediately terminates cross-host agent vision sessions.
   * Global setting toggles never write turn-scoped `stoppedAgentKeys`, so re-enabling allows the
   * same session to resume without waiting for an explicit `release`.
   */
  onComputerUseSettingsChanged(next: ComputerUseSettings): void {
    if (!next.enabled) this.revokeComputerLive('disabled')
    if (next.enabled && next.allowRemoteAgentAutomation) return
    for (const entry of [...this.agentOpenInFlight.values()]) {
      if (next.enabled && entry.deviceId === 'local') continue
      entry.aborted = 'disabled'
      this.agentOpenInFlight.delete(entry.key)
      this.agentControls.forget(entry.key)
    }
    for (const session of [...this.agentSessions.values()]) {
      if (next.enabled && session.deviceId === 'local') continue
      this.agentControls.forget(session.key)
      const viewer = this.viewers.get(session.viewerId)
      if (viewer) {
        void this.closeViewer(viewer, 'disabled', false)
      } else {
        this.cleanupAgentSession(
          session,
          !next.enabled
            ? 'Computer use was turned off.'
            : 'Remote Agent automation was turned off.',
        )
      }
    }
  }

  /** The window's pause outlives its input port, including for the agent's own session. */
  private userHoldsWindow(): boolean {
    const hold = this.deps.getComputerHold?.()
    return this.windowController !== null || (hold?.control === 'you' && !hold.targetHostName)
  }

  /**
   * Executes a `computer_screen_snapshot` or `computer_screen_act` call from a local or paired
   * computer's Agent using `caller.kind = 'agent'`, sharing the single-controller mutex with human
   * Remote Desktop viewers and enforcing the local-only automation toggle + shortcut policy.
   */
  async handleAgentCall(
    deviceId: string,
    caller: RemoteComputerCaller,
    tool: ComputerScreenToolName,
    input: Record<string, unknown>,
    role: 'owner' | 'bot' = 'owner',
  ): Promise<RemoteComputerCallResult> {
    return this.permissions.connect(() => this.runAgentCall(deviceId, caller, tool, input, role))
  }

  private async runAgentCall(
    deviceId: string,
    caller: RemoteComputerCaller,
    tool: ComputerScreenToolName,
    input: Record<string, unknown>,
    role: 'owner' | 'bot',
  ): Promise<RemoteComputerCallResult> {
    if (this.disposed) {
      return agentFailure('unavailable', 'Remote Desktop service is shutting down.')
    }
    if (role === 'bot') {
      return agentFailure('unavailable', 'External bot sessions may not access Remote Desktop.')
    }
    const hostLabel = this.deps.getHostName?.().trim() || 'this computer'
    const isCrossHost = deviceId !== 'local'
    const key = agentSessionKey(deviceId, caller.sourceSessionId)

    if (this.stoppedAgentKeys.has(key)) {
      return agentStoppedFailure()
    }
    if (this.deps.getComputerUseEnabled?.() === false) {
      return agentFailure(
        'unavailable',
        `Computer use is turned off on “${hostLabel}”. Turn on Computer use on “${hostLabel}” in Settings › Permissions › Computer use first.`,
      )
    }
    if (isCrossHost && this.deps.getAllowRemoteAgentAutomation?.() !== true) {
      return agentFailure(
        'unavailable',
        `Remote Agent automation is turned off on “${hostLabel}”. Turn on “Allow paired computers’ Agents to automate this computer” locally on “${hostLabel}” in Settings › Permissions › Computer use or Remote Desktop.`,
      )
    }

    let program: string
    try {
      program = this.assertHostReadyForStreaming()
    } catch (error) {
      return agentFailure(
        'unavailable',
        error instanceof Error ? error.message : 'Remote Desktop is not ready on this computer.',
      )
    }

    let parsed: ComputerScreenCall
    try {
      parsed = parseComputerScreenCall(
        tool,
        input,
        this.platform === 'darwin' || this.platform === 'win32' || this.platform === 'linux'
          ? this.platform
          : 'linux',
      )
    } catch (error) {
      if (error instanceof ComputerScreenCallError) {
        return agentFailure(error.code, error.message)
      }
      return agentFailure('invalid', error instanceof Error ? error.message : String(error))
    }

    if (this.userHoldsWindow()) return agentWindowBusy()
    const wasAlreadyRunning = this.bridge.runState.state === 'running'
    let pluginState: RemoteDesktopPluginState
    try {
      pluginState = await this.permissions.start(program)
      this.pluginState = pluginState
    } catch (error) {
      const disallowed = this.checkAgentCallAllowed(key, isCrossHost, hostLabel)
      if (disallowed) return disallowed
      return agentFailure(
        'failed',
        `Could not start Remote Desktop on “${hostLabel}”: ${
          error instanceof Error ? error.message : String(error)
        }`,
      )
    }

    const postStartDisallowed = this.checkAgentCallAllowed(key, isCrossHost, hostLabel)
    if (postStartDisallowed) return postStartDisallowed

    const perms = this.effectivePermissions()
    if (this.platform === 'darwin' && (!perms.screenRecording || !perms.accessibility)) {
      const missing: string[] = []
      if (!perms.screenRecording) missing.push('Screen Recording')
      if (!perms.accessibility) missing.push(macControlPermission('en'))
      return agentFailure(
        'unavailable',
        `Remote Desktop on “${hostLabel}” needs ${missing.join(' and ')} permission. Grant it locally on “${hostLabel}” in System Settings first.`,
      )
    }

    if (this.userHoldsWindow()) return agentWindowBusy()
    if (
      this.platform === 'darwin' &&
      !(parsed.tool === 'computer_screen_act' && parsed.action === 'ask_user')
    ) {
      const existingSession = this.agentSessions.get(key)
      const existingViewer = existingSession
        ? this.viewers.get(existingSession.viewerId)
        : undefined
      const needsFreshProbe =
        wasAlreadyRunning && (!existingViewer || existingViewer.closing || existingViewer.paused)
      const wake = await this.ensureMacDisplaysAwake({ forceProbe: needsFreshProbe })
      const postWakeDisallowed = this.checkAgentCallAllowed(key, isCrossHost, hostLabel)
      if (postWakeDisallowed) return postWakeDisallowed
      const freshPerms = this.effectivePermissions()
      if (!freshPerms.screenRecording || !freshPerms.accessibility) {
        const missing: string[] = []
        if (!freshPerms.screenRecording) missing.push('Screen Recording')
        if (!freshPerms.accessibility) missing.push(macControlPermission('en'))
        return agentFailure(
          'unavailable',
          `Remote Desktop on “${hostLabel}” needs ${missing.join(' and ')} permission. Grant it locally on “${hostLabel}” in System Settings first.`,
        )
      }
      if (wake.displays.length === 0) {
        return agentFailure(
          'unavailable',
          wake.displayState === 'asleep'
            ? `Display on “${hostLabel}” is asleep and could not be woken.`
            : `No active display is available on “${hostLabel}”.`,
        )
      }
    }

    if (this.userHoldsWindow()) return agentWindowBusy()
    const resolved = await this.ensureAgentVisionSession(
      key,
      deviceId,
      caller,
      parsed.displayIndex ?? 0,
      hostLabel,
    )
    if (!resolved.ok) return resolved.failure
    const { session, viewer } = resolved

    if (viewer.closing || this.viewers.get(viewer.viewerId) !== viewer) {
      return agentFailure('unavailable', `Remote Desktop session on “${hostLabel}” ended.`)
    }

    this.touchAgentIdleTimer(session)
    if (this.userHoldsWindow()) return agentWindowBusy()

    if (parsed.displayIndex !== undefined && parsed.displayIndex !== viewer.displayIndex) {
      await this.handleSelectDisplay(viewer, parsed.displayIndex).catch(() => {})
      if (this.userHoldsWindow()) return agentWindowBusy()
    }

    if (parsed.tool === 'computer_screen_act' && parsed.action === 'ask_user') {
      session.lastAction = 'act'
      // Release active controller mutex so the user can interact with the remote screen immediately.
      await this.demoteAgentViewerToView(viewer)
      const preAskDisallowed = this.checkAgentCallAllowed(key, isCrossHost, hostLabel)
      if (preAskDisallowed) return preAskDisallowed
      if (viewer.closing || this.viewers.get(viewer.viewerId) !== viewer) {
        return agentFailure('unavailable', `Remote Desktop session on “${hostLabel}” ended.`)
      }
      try {
        const outcome = await this.agentControls.ask(
          key,
          {
            step: parsed.step,
            target: parsed.target ?? this.displayLabel(viewer.displayIndex),
            reason: parsed.reason,
          },
          { deadline: Date.now() + CONTROL_WAIT_MS },
        )
        if (this.stoppedAgentKeys.has(key)) return agentStoppedFailure()
        if (this.deps.getComputerUseEnabled?.() === false) {
          return agentFailure('unavailable', `Computer use was turned off on “${hostLabel}”.`)
        }
        if (isCrossHost && this.deps.getAllowRemoteAgentAutomation?.() !== true) {
          return agentFailure(
            'unavailable',
            `Remote Agent automation was turned off on “${hostLabel}”.`,
          )
        }
        if (!this.deps.getSettings().enabled) {
          return agentFailure('unavailable', `Remote Desktop was turned off on “${hostLabel}”.`)
        }
        if (viewer.closing || this.viewers.get(viewer.viewerId) !== viewer) {
          return agentFailure('unavailable', `Remote Desktop session on “${hostLabel}” ended.`)
        }
        await this.reacquireAgentControlIfFree(viewer)
        return {
          content: [
            {
              type: 'text',
              text:
                outcome === 'done'
                  ? 'The user finished the step. Call computer_screen_snapshot to inspect the updated screen.'
                  : 'The user skipped that step.',
            },
          ],
          structuredContent: { ok: true, outcome },
          hold: this.agentHoldSnapshot(session),
        }
      } catch (error) {
        if (error instanceof ControlWait) {
          if (error.reason === 'asking') {
            return {
              content: [
                {
                  type: 'text',
                  text: 'The user is still doing that step. Call computer_screen_act with action="ask_user" again to keep waiting.',
                },
              ],
              structuredContent: { waiting: true },
              hold: this.agentHoldSnapshot(session),
            }
          }
          if (error.reason === 'stopped' || this.stoppedAgentKeys.has(key)) {
            return agentStoppedFailure()
          }
          return (
            this.checkAgentCallAllowed(key, isCrossHost, hostLabel) ??
            agentFailure('unavailable', `Remote Desktop session on “${hostLabel}” ended.`)
          )
        }
        return agentFailure('failed', error instanceof Error ? error.message : String(error))
      }
    }

    // Wait cleanly if the user clicked Take over (or a human viewer took control).
    let endControl: () => void
    try {
      endControl = await this.agentControls.begin(key, {
        deadline: Date.now() + CONTROL_WAIT_MS,
      })
    } catch (error) {
      if (error instanceof ControlWait) {
        if (error.reason === 'held') {
          return {
            content: [
              {
                type: 'text',
                text: `The user is still holding “${hostLabel}”. Wait until they hand it back, or call again to keep waiting.`,
              },
            ],
            structuredContent: { waiting: true },
            hold: this.agentHoldSnapshot(session),
          }
        }
        if (error.reason === 'stopped' || this.stoppedAgentKeys.has(key)) {
          return agentStoppedFailure()
        }
        return (
          this.checkAgentCallAllowed(key, isCrossHost, hostLabel) ??
          agentFailure('unavailable', `Remote Desktop session on “${hostLabel}” ended.`)
        )
      }
      return agentFailure('failed', error instanceof Error ? error.message : String(error))
    }

    try {
      if (this.stoppedAgentKeys.has(key)) return agentStoppedFailure()
      if (this.deps.getComputerUseEnabled?.() === false) {
        return agentFailure('unavailable', `Computer use was turned off on “${hostLabel}”.`)
      }
      if (isCrossHost && this.deps.getAllowRemoteAgentAutomation?.() !== true) {
        return agentFailure(
          'unavailable',
          `Remote Agent automation was turned off on “${hostLabel}”.`,
        )
      }
      if (!this.deps.getSettings().enabled) {
        return agentFailure('unavailable', `Remote Desktop was turned off on “${hostLabel}”.`)
      }
      if (viewer.closing || this.viewers.get(viewer.viewerId) !== viewer) {
        return agentFailure('unavailable', `Remote Desktop session on “${hostLabel}” ended.`)
      }

      if (parsed.tool === 'computer_screen_snapshot') {
        session.lastAction = 'read'
        const frame = await this.captureAgentJpegFrame(session, viewer)
        if (!frame || this.userHoldsWindow()) return agentWindowBusy()
        const displays = this.pluginState.displays.map((d) => ({
          index: d.index,
          name: d.name,
          width: d.width,
          height: d.height,
          primary: d.primary,
        }))
        const base64 = Buffer.from(frame.payload).toString('base64')
        const summary =
          `Captured display ${frame.displayIndex} (${frame.width}×${frame.height}) on “${hostLabel}”. ` +
          `Use normalized coordinates in [0, 1] with computer_screen_act.`
        return {
          content: [
            { type: 'text', text: summary },
            { type: 'image', data: base64, mimeType: 'image/jpeg' },
          ],
          structuredContent: {
            display_index: frame.displayIndex,
            width: frame.width,
            height: frame.height,
            coord_space: 'normalized_0_to_1',
            displays,
          },
          hold: this.agentHoldSnapshot(session),
        }
      }

      // An action needs active single-controller ownership.
      await this.reacquireAgentControlIfFree(viewer)
      if (this.userHoldsWindow()) return agentWindowBusy()
      if (viewer.mode !== 'control') {
        const active = this.activeControllerInfo()
        return agentFailure(
          'busy',
          `${active?.deviceName ?? 'A human viewer'} currently holds control of “${hostLabel}”.`,
          this.agentHoldSnapshot(session),
        )
      }

      session.lastAction = 'act'
      session.lastAct = {
        seq: ++session.actSeq,
        kind: parsed.actKind,
        x: parsed.actPoint?.x ?? null,
        y: parsed.actPoint?.y ?? null,
      }
      for (const event of parsed.events) {
        if (this.activeControllerId !== viewer.viewerId || this.userHoldsWindow())
          return agentFailure('busy', 'Desktop control changed.')
        this.announcePointerInput(viewer, event)
        await this.sendPluginControl(viewer, { type: 'input', event })
      }

      const content: RemoteComputerCallResult['content'] = [
        {
          type: 'text',
          text: `Executed ${parsed.action} on display ${viewer.displayIndex} of “${hostLabel}”.`,
        },
      ]
      const structured: Record<string, unknown> = {
        ok: true,
        action: parsed.action,
        display_index: viewer.displayIndex,
      }
      if (parsed.includeScreenshot) {
        const frame = await this.captureAgentJpegFrame(session, viewer)
        if (!frame || this.userHoldsWindow()) return agentWindowBusy()
        content.push({
          type: 'image',
          data: Buffer.from(frame.payload).toString('base64'),
          mimeType: 'image/jpeg',
        })
        structured.width = frame.width
        structured.height = frame.height
      }
      return {
        content,
        structuredContent: structured,
        hold: this.agentHoldSnapshot(session),
      }
    } catch (error) {
      const disallowed = this.checkAgentCallAllowed(key, isCrossHost, hostLabel)
      if (disallowed) return disallowed
      return agentFailure(
        'failed',
        `Remote Desktop screen action failed on “${hostLabel}”: ${
          error instanceof Error ? error.message : String(error)
        }`,
        this.agentHoldSnapshot(session),
      )
    } finally {
      endControl()
      this.touchAgentIdleTimer(session)
    }
  }

  /**
   * Handles Take over / Hand back (or Done) / Stop / Release for a `caller.kind = 'agent'` vision
   * session, called either from the local host or over HostBridge from the calling computer.
   */
  handleAgentControl(
    deviceId: string,
    sourceSessionId: string,
    action: RemoteComputerControlAction,
  ): RemoteComputerHoldSnapshot | null {
    const key = agentSessionKey(deviceId, sourceSessionId)
    const session = this.agentSessions.get(key)
    const viewer = session ? this.viewers.get(session.viewerId) : undefined

    if (action === 'release') {
      this.stoppedAgentKeys.delete(key)
      this.agentControls.forget(key)
      const inFlight = this.agentOpenInFlight.get(key)
      if (inFlight) {
        inFlight.aborted = 'released'
        this.agentOpenInFlight.delete(key)
      }
      if (viewer) {
        void this.closeViewer(viewer, 'host_disconnected', false)
      } else if (session) {
        this.cleanupAgentSession(session, 'Agent session released.')
      }
      return null
    }

    if (action === 'stop') {
      this.stoppedAgentKeys.add(key)
      this.agentControls.turnEnded(key)
      const inFlight = this.agentOpenInFlight.get(key)
      if (inFlight) {
        inFlight.aborted = 'stopped'
        this.agentOpenInFlight.delete(key)
      }
      if (viewer) {
        void this.closeViewer(viewer, 'kicked_by_owner', false)
      } else if (session) {
        this.cleanupAgentSession(session, 'Stopped by user.')
      }
      return null
    }

    if (!session || !viewer || viewer.closing) return null

    if (action === 'take-over') {
      this.agentControls.takeOver(key)
      void this.demoteAgentViewerToView(viewer)
      return this.agentHoldSnapshot(session)
    }

    // 'hand-back' also settles an active 'asks' step as 'done'.
    const currentState = this.agentControls.state(key)
    if (currentState.kind === 'asks') {
      this.agentControls.answer(key, 'done')
    } else {
      this.agentControls.handBack(key)
    }
    // If the same calling device currently holds human control while handing back, demote it cleanly.
    if (this.activeControllerId && this.activeControllerId !== viewer.viewerId) {
      const currentHuman = this.viewers.get(this.activeControllerId)
      if (
        currentHuman &&
        currentHuman.caller.kind !== 'agent' &&
        (deviceId === 'local' || currentHuman.caller.deviceId === deviceId)
      ) {
        void this.handleSetMode(currentHuman, 'view').then(() =>
          this.reacquireAgentControlIfFree(viewer),
        )
      }
    } else {
      void this.reacquireAgentControlIfFree(viewer)
    }
    return this.agentHoldSnapshot(session)
  }

  /** Releases any active `caller.kind = 'agent'` vision sessions belonging to a disconnected peer. */
  releaseAgentDevice(deviceId: string): void {
    const targets = new Map<string, { deviceId: string; sourceSessionId: string }>()
    for (const session of this.agentSessions.values()) {
      if (session.deviceId !== deviceId) continue
      targets.set(session.key, {
        deviceId: session.deviceId,
        sourceSessionId: session.sourceSessionId,
      })
    }
    for (const entry of this.agentOpenInFlight.values()) {
      if (entry.deviceId !== deviceId) continue
      targets.set(entry.key, {
        deviceId: entry.deviceId,
        sourceSessionId: entry.sourceSessionId,
      })
    }
    for (const target of targets.values()) {
      this.handleAgentControl(target.deviceId, target.sourceSessionId, 'release')
    }
  }

  /** Connects a local desktop renderer window port (raw `Uint8Array` frames, full local access). */
  connectLocalPort(port: PortChannel): void {
    this.attachPort(port, {
      kind: 'local',
      deviceId: 'local',
      deviceName: 'This computer',
      via: 'local',
      role: 'owner',
    })
  }

  /** Connects a paired remote device port (forwarded from `remote-host` utility process). */
  connectRemotePort(caller: Omit<RemoteDesktopCaller, 'kind'>, port: PortChannel): void {
    this.attachPort(port, {
      ...caller,
      kind: 'remote',
    })
  }

  /**
   * Registers `sh.kettu.remote-desktop` channels (`rd/control` and `rd/video`) directly on a
   * `DataLaneRouter` so Data Lane clients stream raw 24-byte-header video packets with zero base64.
   */
  registerDataLane(router: DataLaneRouter): () => void {
    const offControl = router.registerPlugin(
      REMOTE_DESKTOP_ID,
      REMOTE_DESKTOP_CONTROL_CHANNEL,
      (req) => this.handleIncomingLaneRequest(req, REMOTE_DESKTOP_CONTROL_CHANNEL),
    )
    const offVideo = router.registerPlugin(REMOTE_DESKTOP_ID, REMOTE_DESKTOP_VIDEO_CHANNEL, (req) =>
      this.handleIncomingLaneRequest(req, REMOTE_DESKTOP_VIDEO_CHANNEL),
    )
    return () => {
      offControl()
      offVideo()
    }
  }

  /**
   * Accepts a cross-process binary Data Lane bridge port from `remote-host` (raw `Uint8Array`,
   * zero base64). Answers `{ type: 'lane.ack', ok: true }` or `{ type: 'lane.ack', ok: false, error }`.
   */
  connectDataLanePort(
    caller: Omit<RemoteDesktopCaller, 'kind'>,
    channel: string,
    meta: Record<string, unknown> | undefined,
    port: PortChannel<RemoteDesktopLanePortMessage>,
  ): void {
    if (channel !== REMOTE_DESKTOP_CONTROL_CHANNEL && channel !== REMOTE_DESKTOP_VIDEO_CHANNEL) {
      port.send({
        type: 'lane.ack',
        ok: false,
        error: {
          code: 'invalid_params',
          message: `Unsupported remote desktop lane channel: ${channel}`,
        },
      })
      port.close()
      return
    }

    const fullCaller: RemoteDesktopCaller = { ...caller, kind: 'remote' }
    const route = caller.rdSessionId !== undefined ? 'rd-relay' : caller.via
    connectLanePort(
      port,
      meta?.media === true && (route === 'direct' || route === 'p2p' || route === 'rd-relay')
        ? route
        : undefined,
      async (sink, onData, onClose, accepted) => {
        const { viewer, afterAccept } = await this.attachDataLane(
          fullCaller,
          channel,
          meta,
          sink,
          onData,
          onClose,
          accepted,
        )
        if (
          channel !== REMOTE_DESKTOP_VIDEO_CHANNEL ||
          !sink.media ||
          !this.pluginState.capabilities.includes('video.rate')
        )
          return { afterAccept }
        const pairedControl = () => {
          const video = viewer.dataLaneVideo
          const control = viewer.dataLaneControl
          return video === sink && video.controlId === control?.id ? control : null
        }
        return {
          afterAccept,
          quality: () => viewer.quality,
          side: (data) => {
            const control = pairedControl()
            if (control?.media) control.input.copies(data)
          },
          current: () => viewer.dataLaneVideo === sink && !viewer.closing,
          setOpen: (open) => pairedControl()?.cursors?.setOpen(open),
          requestKey: () =>
            void this.handleDataLaneControlMessage(viewer, { type: 'video.requestKeyframe' }),
          rate: (message) => void this.sendPluginControl(viewer, message).catch(() => {}),
        }
      },
      toPortError,
    )
  }

  /**
   * Demotes the active controller to read-only `'view'` mode (triggered by the host top-of-screen
   * indicator pill's "Read-only" button).
   */
  async demoteActiveControllerToReadOnly(): Promise<void> {
    if (this.windowController) this.revokeComputerLive('not_controller')
    if (!this.activeControllerId) return
    const controller = this.viewers.get(this.activeControllerId)
    this.activeControllerId = null
    if (controller) {
      this.recordReadOnly(controller)
      controller.mode = 'view'
      const agentSession = this.agentByViewerId.get(controller.viewerId)
      if (agentSession) {
        this.agentControls.takeOver(agentSession.key)
      }
      const release = this.releaseTrackedKeys(controller)
      const modeWrite = this.sendPluginControl(controller, {
        type: 'session.setMode',
        mode: 'view',
      }).catch(() => {})
      this.notifyControllerChanged()
      this.syncIndicator()
      this.broadcastStatus()
      await (release ? Promise.all([release, modeWrite]) : modeWrite)
      return
    }
    if (this.activeControllerId === null) {
      this.notifyControllerChanged()
    }
    this.syncIndicator()
    this.broadcastStatus()
  }

  /** Ends every viewer because the owner asked for it here, so none comes back by itself. */
  disconnectByOwner(): Promise<void> {
    this.ownerDisconnects++
    for (const viewer of this.viewers.values()) this.recordDecision(viewer, 'disconnected')
    return this.disconnectAll('host_disconnected')
  }

  private decisionKey(caller: RemoteDesktopCaller, viewerId: string): string {
    return `${caller.deviceId}\n${viewerId}`
  }

  private decisionOn(caller: RemoteDesktopCaller, viewerId: string | null): OwnerDecision | null {
    if (viewerId === null) return null
    return this.ownerDecisions.get(this.decisionKey(caller, viewerId)) ?? null
  }

  /**
   * Whether the controller is the line this device lost, so the viewer replacing it goes on with
   * control. Left to a `takeOver` from the device, one could undo what the owner did in between.
   */
  private holdsControlFor(caller: RemoteDesktopCaller, replaces: string | null): boolean {
    const holder = this.activeControllerId ? this.viewers.get(this.activeControllerId) : undefined
    if (replaces === null || !holder || holder.caller.kind === 'agent') return false
    if (holder.caller.deviceId !== caller.deviceId) return false
    // Or it is an earlier try to replace that line, which the device never heard the id of.
    return holder.viewerId === replaces || holder.replaces === replaces
  }

  /** Also under the id it replaced: a device that never heard this one's id still names that. */
  private recordDecision(viewer: ViewerRecord, decision: OwnerDecision): void {
    if (viewer.caller.kind === 'agent') return
    for (const id of [viewer.replaces, viewer.viewerId]) {
      if (id === null) continue
      const key = this.decisionKey(viewer.caller, id)
      this.ownerDecisions.delete(key)
      this.ownerDecisions.set(key, decision)
    }
    for (const key of this.ownerDecisions.keys()) {
      if (this.ownerDecisions.size <= MAX_OWNER_DECISIONS) break
      this.ownerDecisions.delete(key)
    }
  }

  /** The controller may be a dead line the device has replaced already, so its successors count. */
  private recordReadOnly(controller: ViewerRecord): void {
    const ids = new Set([controller.viewerId])
    this.recordDecision(controller, 'read-only')
    // In the order they opened, so a successor comes after the viewer it replaced.
    for (const viewer of this.viewers.values()) {
      if (viewer.replaces === null || !ids.has(viewer.replaces)) continue
      if (viewer.caller.deviceId !== controller.caller.deviceId) continue
      ids.add(viewer.viewerId)
      this.recordDecision(viewer, 'read-only')
    }
  }

  /** The user took control again, which settles what the owner decided before. */
  private forgetDecision(viewer: ViewerRecord): void {
    for (const id of [viewer.replaces, viewer.viewerId]) {
      if (id !== null) this.ownerDecisions.delete(this.decisionKey(viewer.caller, id))
    }
  }

  /** Immediately disconnects all active remote desktop viewers and stops capture. */
  async disconnectAll(reason: RemoteDesktopCloseReason = 'host_disconnected'): Promise<void> {
    this.revokeComputerLive(
      reason === 'plugin_stopped' || reason === 'disabled' ? 'remote_disabled' : 'idle',
    )
    const active = [...this.viewers.values()]
    for (const viewer of active) viewer.closing = true
    const hadRemoteController = active.some(
      (v) => v.mode === 'control' && v.caller.via !== 'local' && v.caller.kind !== 'agent',
    )
    this.activeControllerId = null
    this.viewers.clear()
    this.screenLock.left()

    const isUserStop = reason === 'kicked_by_owner' || reason === 'host_disconnected'

    for (const entry of [...this.agentOpenInFlight.values()]) {
      this.agentOpenInFlight.delete(entry.key)
      if (isUserStop) {
        entry.aborted = 'stopped'
        this.stoppedAgentKeys.add(entry.key)
        this.agentControls.turnEnded(entry.key)
      } else {
        entry.aborted = reason === 'disabled' ? 'disabled' : 'disconnected'
        this.agentControls.forget(entry.key)
      }
    }

    for (const session of [...this.agentSessions.values()]) {
      if (isUserStop) {
        this.stoppedAgentKeys.add(session.key)
        this.agentControls.turnEnded(session.key)
      } else {
        this.agentControls.forget(session.key)
      }
      this.cleanupAgentSession(session, `Remote Desktop closed: ${reason}`)
    }

    // A stalled capture write must not keep any viewer connected.
    for (const viewer of active) {
      this.releaseTrackedKeys(viewer)
      this.emitToViewer(viewer, {
        type: 'remoteDesktop.closed',
        viewerId: viewer.viewerId,
        reason,
      })
      viewer.portEntry?.viewerIds.delete(viewer.viewerId)
      // Viewers read the reason in these words when the goodbye got lost on a full line.
      viewer.dataLaneVideo?.close({ code: 'unavailable', message: `Closed: ${reason}` })
      viewer.dataLaneControl?.close({ code: 'unavailable', message: `Closed: ${reason}` })
    }

    await Promise.all(
      active.map(async (viewer) => {
        await this.drainPluginControls(viewer)
        await viewer.pluginStreams.close().catch(() => {})
      }),
    )

    await this.bridge.disconnectAll().catch(() => {})
    this.permissions.idle()
    this.syncDisplaySleepBlocker()
    this.syncIndicator()
    this.broadcastStatus()

    if (hadRemoteController && this.deps.getSettings().autoLockOnDisconnect) {
      await Promise.resolve(this.lockScreen()).catch(() => {})
    }
  }

  /** Disposes all active viewers and stops the underlying helper process. */
  async dispose(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    this.probeEpoch++
    this.initialProbeInFlight = null
    this.displayWakeInFlight = null
    this.clearNoActiveDisplayTimer()
    await this.disconnectAll('plugin_stopped')
    this.syncDisplaySleepBlocker()
    this.unsubBridgeState?.()
    this.unsubBridgeRunState?.()
    if (this.ownsBridge && this.bridge instanceof LocalRemoteDesktopPluginBridge) {
      await this.bridge.dispose()
    } else {
      await this.bridge.stop()
    }
    for (const entry of [...this.ports]) {
      this.ports.delete(entry)
      entry.port.close()
    }
  }

  /** Executes a single RPC call directly (also convenient for unit testing). */
  async handleRequest(
    caller: RemoteDesktopCaller,
    method: string,
    params: unknown,
    portEntry: ClientPortEntry | null = null,
  ): Promise<unknown> {
    this.assertAuthorizedCaller(caller)

    if (caller.kind !== 'local' && isRemoteDesktopLocalMethod(method)) {
      throw new PortRequestError({
        code: 'forbidden',
        message: `Method "${method}" is only allowed locally on the host computer`,
        data: { ...desktopReason('rd_local_only'), params: { method } },
      })
    }

    switch (method) {
      case 'remoteDesktop.status': {
        const changed = await this.ensureInitialStatusProbed()
        if (changed) this.broadcastStatus()
        return this.getStatus()
      }

      case 'remoteDesktop.probePermissions':
        return this.permissions.connect(() => this.permissions.probe())

      case 'remoteDesktop.requestPermission': {
        const record = asRecord(params)
        if (!isRemoteDesktopPermissionKind(record.permission)) {
          throw new PortRequestError({
            code: 'invalid_params',
            message: '"permission" must be "screenRecording" or "accessibility"',
          })
        }
        return this.permissions.handleRequestPermission(
          this.requireProgram('unsupported'),
          record.permission,
        )
      }

      case 'remoteDesktop.privacyInfo':
        return this.privacy.info()
      case 'remoteDesktop.choosePrivacyPicture':
        return this.privacy.choose()
      case 'remoteDesktop.previewPrivacy':
        return this.privacy.preview()

      case 'remoteDesktop.disconnectAll':
        await this.disconnectByOwner()
        return { ok: true }

      case 'remoteDesktop.open': {
        const opened = await this.permissions.connect(() =>
          this.handleOpen(
            caller,
            asRecord(params) as RemoteDesktopOpenParams,
            portEntry,
            undefined,
            portEntry ? () => !this.ports.has(portEntry) : undefined,
          ),
        )
        if (!portEntry) {
          const viewer = this.viewers.get(opened.viewerId)
          if (viewer) this.flushViewerStart(viewer)
        }
        return opened
      }

      case 'remoteDesktop.close': {
        const viewerId = requireViewerId(asRecord(params))
        const viewer = this.requireOwnedViewer(caller, viewerId)
        await this.closeViewer(viewer, 'host_disconnected', false)
        return { ok: true }
      }

      case 'remoteDesktop.takeOver': {
        const viewerId = requireViewerId(asRecord(params))
        const viewer = this.requireOwnedViewer(caller, viewerId)
        return this.promoteToController(viewer)
      }

      case 'remoteDesktop.setMode': {
        const record = asRecord(params)
        const viewerId = requireViewerId(record)
        if (!isRemoteDesktopMode(record.mode)) {
          throw new PortRequestError({
            code: 'invalid_params',
            message: '"mode" must be "control" or "view"',
          })
        }
        const viewer = this.requireOwnedViewer(caller, viewerId)
        return this.handleSetMode(viewer, record.mode)
      }

      case 'remoteDesktop.selectDisplay': {
        const record = asRecord(params)
        const viewerId = requireViewerId(record)
        const displayIndex = record.displayIndex
        if (
          typeof displayIndex !== 'number' ||
          !Number.isInteger(displayIndex) ||
          displayIndex < 0
        ) {
          throw new PortRequestError({
            code: 'invalid_params',
            message: '"displayIndex" must be a non-negative integer',
          })
        }
        const viewer = this.requireOwnedViewer(caller, viewerId)
        return this.handleSelectDisplay(viewer, displayIndex)
      }

      case 'remoteDesktop.setQuality': {
        const record = asRecord(params)
        const viewerId = requireViewerId(record)
        if (!isRemoteDesktopQuality(record.quality)) {
          throw new PortRequestError({
            code: 'invalid_params',
            message: '"quality" must be "auto", "smooth", "crisp", or "native"',
          })
        }
        const viewer = this.requireOwnedViewer(caller, viewerId)
        const qualityChanged = viewer.quality !== record.quality
        viewer.quality = record.quality
        if (qualityChanged) {
          this.invalidateCachedConfig(viewer)
          viewer.dataLaneVideo?.limits?.(viewer.quality)
        }
        await this.sendPluginControl(viewer, {
          type: 'session.setQuality',
          quality: record.quality,
        })
        return { quality: viewer.quality }
      }

      case 'remoteDesktop.pause': {
        const record = asRecord(params)
        const viewerId = requireViewerId(record)
        if (typeof record.paused !== 'boolean') {
          throw new PortRequestError({
            code: 'invalid_params',
            message: '"paused" must be a boolean',
          })
        }
        const viewer = this.requireOwnedViewer(caller, viewerId)
        const wasPaused = viewer.paused
        const hadOtherUnpaused = this.hasActiveUnpausedViewer(viewer.viewerId)
        viewer.paused = record.paused
        if (!record.paused) {
          viewer.dataLaneNeedsConfig = true
          viewer.needsConfigReplay = true
        }
        this.syncDisplaySleepBlocker()
        let wake: Promise<MacDisplayWakeResult> | undefined
        let release: Promise<void> | undefined
        if (record.paused && viewer.mode === 'control') {
          release = this.releaseTrackedKeys(viewer)
        } else if (
          wasPaused &&
          !record.paused &&
          this.platform === 'darwin' &&
          (!hadOtherUnpaused || this.pluginState.displays.length === 0)
        ) {
          wake = this.ensureMacDisplaysAwake({ forceProbe: true })
        }
        const pauseWrite = this.sendPluginControl(
          viewer,
          {
            type: 'video.pause',
            paused: record.paused,
          },
          wake,
        )
        await (release ? Promise.all([release, pauseWrite]) : pauseWrite)
        return { paused: viewer.paused }
      }

      case 'remoteDesktop.requestKeyframe': {
        const record = asRecord(params)
        const viewerId = requireViewerId(record)
        const viewer = this.requireOwnedViewer(caller, viewerId)
        viewer.needsConfigReplay = true
        viewer.dataLaneNeedsConfig = true
        viewer.inFlightSeqs = []
        viewer.waitingForKeyframe = false
        await this.sendPluginControl(viewer, { type: 'video.requestKeyframe' }).catch(() => {})
        return { ok: true }
      }

      case 'remoteDesktop.ack': {
        const record = asRecord(params)
        const viewerId = requireViewerId(record)
        const seq = record.seq
        if (typeof seq !== 'number' || !Number.isInteger(seq) || seq < 0) {
          throw new PortRequestError({
            code: 'invalid_params',
            message: '"seq" must be a non-negative integer',
          })
        }
        const decodeMs = record.decodeMs
        if (
          decodeMs !== undefined &&
          (typeof decodeMs !== 'number' || !Number.isFinite(decodeMs) || decodeMs < 0)
        ) {
          throw new PortRequestError({
            code: 'invalid_params',
            message: '"decodeMs" must be a non-negative finite number',
          })
        }
        const recvAtUs = record.recvAtUs
        if (
          recvAtUs !== undefined &&
          (typeof recvAtUs !== 'number' || !Number.isFinite(recvAtUs) || recvAtUs < 0)
        ) {
          throw new PortRequestError({
            code: 'invalid_params',
            message: '"recvAtUs" must be a non-negative finite number',
          })
        }
        const bytes = record.bytes
        if (
          bytes !== undefined &&
          (typeof bytes !== 'number' || !Number.isInteger(bytes) || bytes < 0)
        ) {
          throw new PortRequestError({
            code: 'invalid_params',
            message: '"bytes" must be a non-negative integer',
          })
        }
        const viewer = this.requireOwnedViewer(caller, viewerId)
        this.handleAck(viewer, seq, {
          ...(recvAtUs !== undefined ? { recvAtUs } : {}),
          ...(bytes !== undefined ? { bytes } : {}),
          ...(decodeMs !== undefined ? { decodeMs } : {}),
        })
        return { ok: true }
      }

      case 'remoteDesktop.input': {
        const record = asRecord(params)
        const viewerId = requireViewerId(record)
        const viewer = this.requireOwnedViewer(caller, viewerId)
        const sanitized = sanitizeRemoteDesktopInputEvent(record.event)
        if (!sanitized) {
          throw new PortRequestError({
            code: 'invalid_params',
            message: 'Invalid remote desktop input event',
          })
        }
        // Hard security invariant: read-only viewers can never inject input.
        if (viewer.mode !== 'control') {
          return { ok: true }
        }
        await this.forwardViewerInput(viewer, sanitized)
        return { ok: true }
      }

      case 'remoteDesktop.releaseAll': {
        const viewerId = requireViewerId(asRecord(params))
        const viewer = this.requireOwnedViewer(caller, viewerId)
        // Hard security invariant: read-only viewers cannot release the active controller's inputs.
        if (viewer.mode !== 'control') {
          return { ok: true }
        }
        await this.releaseViewerInputs(viewer)
        return { ok: true }
      }

      default:
        throw new PortRequestError({
          code: 'unknown_method',
          message: `Unknown remote desktop method "${method}"`,
        })
    }
  }

  private attachPort(port: PortChannel, caller: RemoteDesktopCaller): void {
    const entry: ClientPortEntry = { port, caller, viewerIds: new Set() }
    this.ports.add(entry)

    port.onMessage((raw) => {
      if (!raw || typeof raw !== 'object') return
      const msg = raw as Partial<ToPort>
      if (msg.type !== 'request' || typeof msg.id !== 'number' || typeof msg.method !== 'string') {
        return
      }
      const { id, method, params } = msg
      void this.handleRequest(caller, method, params, entry).then(
        (result) => {
          const openedViewer =
            method === 'remoteDesktop.open' &&
            result &&
            typeof result === 'object' &&
            typeof (result as { viewerId?: unknown }).viewerId === 'string'
              ? this.viewers.get((result as { viewerId: string }).viewerId)
              : undefined
          if (this.ports.has(entry)) {
            port.send({ type: 'response', id, result })
            if (openedViewer) this.flushViewerStart(openedViewer)
          } else if (openedViewer) {
            void this.closeViewer(openedViewer, 'host_disconnected', false, {
              allowAutoLock: false,
            })
          }
        },
        (error) => {
          if (this.ports.has(entry)) {
            port.send({ type: 'error', id, error: toPortError(error) })
          }
        },
      )
    })

    port.onClose(() => {
      this.ports.delete(entry)
      for (const viewerId of [...entry.viewerIds]) {
        const viewer = this.viewers.get(viewerId)
        if (viewer) {
          void this.closeViewer(viewer, 'host_disconnected', false)
        }
      }
    })
  }

  private async handleIncomingLaneRequest(
    request: IncomingLaneRequest,
    channel: typeof REMOTE_DESKTOP_CONTROL_CHANNEL | typeof REMOTE_DESKTOP_VIDEO_CHANNEL,
  ): Promise<void> {
    const blockedRdRelay =
      request.acceptVia !== undefined
        ? request.acceptVia === 'rd-relay' ||
          request.acceptVia === 'community-relay' ||
          request.acceptVia === 'main-relay'
        : request.viaCommunityRelay === true ||
          request.viaMainRelay === true ||
          request.viaOfficialRelay === true
    if (blockedRdRelay) {
      request.reject({
        ...portError('restricted', 'remoteDesktop.officialRelayRestricted'),
        data: desktopReason('rd_restricted'),
      })
      return
    }
    const caller: RemoteDesktopCaller = {
      kind: 'remote',
      deviceId: request.device.id,
      deviceName: request.device.name,
      via: request.acceptVia === 'p2p' ? 'p2p' : request.via,
      role: 'owner',
    }

    let acceptedStream: MuxStream | null = null
    let closed = false
    let handshakeComplete = false
    let attached: { viewer: ViewerRecord; created: boolean; afterAccept: () => void } | null = null
    const dataListeners = new Set<(chunk: Uint8Array) => void>()
    const closeListeners = new Set<() => void>()

    const notifyClosed = (): void => {
      if (closed) return
      closed = true
      dataListeners.clear()
      const listeners = [...closeListeners]
      closeListeners.clear()
      for (const listener of listeners) listener()
    }

    const sink: DataLaneOutputSink = {
      write: async (data) => {
        if (closed || !acceptedStream || acceptedStream.closed) return
        await acceptedStream.write(data)
      },
      close: (error) => {
        if (closed) return
        closed = true
        dataListeners.clear()
        closeListeners.clear()
        if (!acceptedStream || acceptedStream.closed) return
        void acceptedStream.cancel(error).catch(() => {})
      },
      bufferedBytes: () => request.bufferedBytes?.() ?? 0,
    }

    const rollbackAttached = async (): Promise<void> => {
      if (!attached) return
      const { viewer, created } = attached
      attached = null
      if (viewer.dataLaneControl === sink) {
        viewer.dataLaneControl = null
      }
      if (viewer.dataLaneVideo === sink) {
        viewer.dataLaneVideo = null
      }
      if (created && viewer.portEntry === null && !viewer.closing) {
        await this.closeViewer(viewer, 'host_disconnected', false, { allowAutoLock: false })
      }
    }

    try {
      attached = await this.attachDataLane(
        caller,
        channel,
        request.meta,
        sink,
        (listener) => {
          if (closed) return
          dataListeners.add(listener)
        },
        (listener) => {
          if (closed) {
            listener()
            return
          }
          closeListeners.add(listener)
        },
        () => handshakeComplete,
      )
      if (closed) {
        await rollbackAttached()
        request.reject({ code: 'unavailable', message: 'Remote Desktop data lane closed' })
        return
      }
      acceptedStream = request.accept({
        initWindow: channel === REMOTE_DESKTOP_VIDEO_CHANNEL ? 1_048_576 : 262_144,
      })
      if (acceptedStream.closed) {
        closed = true
        dataListeners.clear()
        closeListeners.clear()
        await rollbackAttached()
        return
      }
      handshakeComplete = true
      acceptedStream.onData((chunk) => {
        acceptedStream?.consume(chunk.byteLength)
        for (const listener of [...dataListeners]) listener(chunk)
      })
      acceptedStream.onClose(() => {
        notifyClosed()
      })
      attached.afterAccept()
    } catch (error) {
      closed = true
      dataListeners.clear()
      closeListeners.clear()
      await rollbackAttached()
      request.reject(toPortError(error))
    }
  }

  // The caller must acknowledge the lane before writing any initial frames. A microtask
  // scheduled here can run before the caller resumes from awaiting this method.
  private async attachDataLane(
    caller: RemoteDesktopCaller,
    channel: typeof REMOTE_DESKTOP_CONTROL_CHANNEL | typeof REMOTE_DESKTOP_VIDEO_CHANNEL,
    meta: Record<string, unknown> | undefined,
    sink: DataLaneOutputSink,
    onData: (listener: (chunk: Uint8Array) => void) => void,
    onClose: (listener: () => void) => void,
    isHandshakeComplete?: () => boolean,
  ): Promise<{ viewer: ViewerRecord; created: boolean; afterAccept: () => void }> {
    this.assertAuthorizedCaller(caller)
    this.assertHostReadyForStreaming()

    // Register close tracking before any async handshake work so a disconnect during `handleOpen`
    // is never dropped.
    let laneClosed = false
    let onLaneClosed: (() => void) | null = null
    onClose(() => {
      if (laneClosed) return
      laneClosed = true
      onLaneClosed?.()
    })
    if (laneClosed) {
      throw new PortRequestError({
        code: 'unavailable',
        message: 'Remote Desktop data lane closed before attach',
      })
    }

    const requestedViewerId =
      typeof meta?.viewerId === 'string' && meta.viewerId.trim() ? meta.viewerId.trim() : null

    if (caller.rdSessionId !== undefined && (!requestedViewerId || caller.via !== 'relay')) {
      throw new PortRequestError({ code: 'forbidden', message: 'Missing dedicated viewer' })
    }
    if (channel === REMOTE_DESKTOP_VIDEO_CHANNEL) {
      if (!requestedViewerId) {
        throw new PortRequestError({
          code: 'invalid_params',
          message: 'rd/video stream requires meta.viewerId',
        })
      }
      const viewer = this.requireOwnedViewer(caller, requestedViewerId)
      if (caller.rdSessionId !== undefined && (!viewer.dataLaneControl || viewer.dataLaneVideo)) {
        throw new PortRequestError({ code: 'forbidden', message: 'Invalid dedicated video stream' })
      }
      onLaneClosed = () => {
        if (viewer.dataLaneVideo === sink) {
          viewer.dataLaneVideo = null
        }
      }
      // A media port buffers writes until the ack and limits. Pair it now so even a
      // keyframe arriving during the handshake goes to the new port, not the old one.
      const pairVideo = () => {
        const wasOnDataLane = viewer.dataLaneVideo !== null || !viewer.portEntry
        viewer.dataLaneVideo?.close()
        viewer.dataLaneVideo = Object.assign(sink, { controlId: viewer.dataLaneControl?.id })
        if (!wasOnDataLane) {
          viewer.dataLanePacketRemaining = 0
          viewer.dataLaneSkippingPacket = false
          viewer.dataLaneHeaderPending = EMPTY_U8
          viewer.dataLaneConfigPending = null
        } else if (!viewer.pendingStart) {
          // The plugin stream survives a video lane gap or replacement; drop any packet already in
          // progress so the new sink starts cleanly on a packet boundary.
          viewer.dataLaneSkippingPacket =
            viewer.dataLanePacketRemaining > 0 || viewer.dataLaneHeaderPending.byteLength > 0
        }
        // A newly attached sink on an already-started viewer has no decoder state yet: drop stale
        // deltas until a keyframe arrives, and replay cached config only if the plugin omits one.
        const alreadyStarted = !viewer.pendingStart
        viewer.dataLaneWaitingForKeyframe = alreadyStarted
        viewer.dataLaneNeedsConfig = alreadyStarted
      }
      if (sink.media) pairVideo()
      const afterAccept = (): void => {
        if (laneClosed || viewer.closing) return
        if (sink.media) {
          if (viewer.dataLaneVideo !== sink) return
        } else {
          if (
            caller.rdSessionId !== undefined &&
            (!viewer.dataLaneControl || viewer.dataLaneVideo)
          ) {
            sink.close()
            return
          }
          pairVideo()
        }
        if (viewer.pendingStart && viewer.lastConfigPacket) {
          void sink.write(encodeRemoteDesktopVideoFrame(viewer.lastConfigPacket)).catch(() => {})
        }
        // Standalone viewers have no RPC sink. Starting at control open can exhaust the
        // encoder's unacked frame budget before rd/video arrives, blocking even a new IDR.
        if (!viewer.portEntry && viewer.pendingStart) {
          this.flushViewerStart(viewer)
          return
        }
        if (viewer.paused) return
        if (!viewer.portEntry) {
          // Resume clears unacknowledged frames from the lost lane and requests fresh config + IDR.
          void this.sendPluginControl(viewer, { type: 'video.pause', paused: false }).catch(
            () => {},
          )
          return
        }
        void this.sendPluginControl(viewer, { type: 'video.requestKeyframe' }).catch(() => {})
      }
      return { viewer, created: false, afterAccept }
    }

    // `rd/control`: attach to an existing viewer if owned, or open a fresh standalone viewer session.
    let viewer = requestedViewerId ? this.viewers.get(requestedViewerId) : undefined
    let created = false
    if (viewer) {
      if (
        viewer.caller.deviceId !== caller.deviceId ||
        viewer.caller.rdSessionId !== undefined ||
        caller.rdSessionId !== undefined
      ) {
        throw new PortRequestError({
          code: 'forbidden',
          message: 'Viewer belongs to another device or connection',
          data: desktopReason('rd_viewer_not_owned', 'viewer_not_owned'),
        })
      }
    } else {
      const openParams: RemoteDesktopOpenParams = {
        mode: isRemoteDesktopMode(meta?.mode) ? meta.mode : 'control',
        takeOver: meta?.takeOver === true,
        quality: isRemoteDesktopQuality(meta?.quality) ? meta.quality : undefined,
        codec: isRemoteDesktopCodec(meta?.codec) ? meta.codec : 'h264',
        displayIndex:
          typeof meta?.displayIndex === 'number' && Number.isInteger(meta.displayIndex)
            ? meta.displayIndex
            : 0,
        ...(typeof meta?.mapPrimaryModifier === 'boolean'
          ? { mapPrimaryModifier: meta.mapPrimaryModifier }
          : {}),
        ...(typeof meta?.localCursor === 'boolean' ? { localCursor: meta.localCursor } : {}),
        ...(typeof meta?.replaces === 'string' ? { replaces: meta.replaces } : {}),
        clipboard: meta?.clipboard === true,
        cursorImages: meta?.cursorImages === true,
      }
      // Plugin startup can yield. Reserve the id across all paths until the viewer exists.
      if (requestedViewerId && this.openingViewerIds.has(requestedViewerId)) {
        throw new PortRequestError({
          code: 'conflict',
          message: 'Viewer already opening',
          data: desktopReason('rd_viewer_opening'),
        })
      }
      if (requestedViewerId) this.openingViewerIds.add(requestedViewerId)
      try {
        const opened = await this.permissions.connect(() =>
          this.handleOpen(
            caller,
            openParams,
            null,
            requestedViewerId ?? undefined,
            () => laneClosed,
          ),
        )
        viewer = this.viewers.get(opened.viewerId)
      } finally {
        if (requestedViewerId) this.openingViewerIds.delete(requestedViewerId)
      }
      if (!viewer) {
        throw new PortRequestError({
          code: 'internal',
          message: 'Failed to create viewer',
          data: desktopReason('rd_viewer_failed'),
        })
      }
      created = true
      if (laneClosed || viewer.closing) {
        if (!viewer.closing) {
          await this.closeViewer(viewer, 'host_disconnected', false, {
            allowAutoLock: false,
          })
        }
        throw new PortRequestError({
          code: 'unavailable',
          message: 'Remote Desktop data lane closed during handshake',
        })
      }
    }

    const controlDecoder = new RemoteDesktopControlDecoder()
    const targetViewer = viewer
    const input = new InputGate(
      (message) => void this.handleDataLaneControlMessage(targetViewer, message),
    )
    let accepted = false

    // Emit initial session metadata on `rd/control` right after `lane.ack` so standalone Data Lane
    // viewers immediately learn their `viewerId`, mode, displays, and controller state.
    const afterAccept = (): void => {
      if (laneClosed || targetViewer.closing) return
      accepted = true
      targetViewer.dataLaneControl?.cursors?.setOpen(false)
      // A video lane can precede its control stream, but must never inherit another stream's numbers.
      const id = Symbol()
      if (targetViewer.dataLaneVideo) targetViewer.dataLaneVideo.controlId ??= id
      const pairedVideo = () => {
        const video = targetViewer.dataLaneVideo
        return targetViewer.dataLaneControl === sink && video?.controlId === id ? video : null
      }
      const cursors = sink.media
        ? new CursorCopies(systemClock, (data) => pairedVideo()?.side?.(data))
        : undefined
      targetViewer.dataLaneControl = Object.assign(sink, { id, input, cursors })
      cursors?.setOpen(!!pairedVideo()?.side)
      const displays =
        this.pluginState.displays.length > 0
          ? structuredClone(this.pluginState.displays)
          : [
              {
                id: targetViewer.displayIndex,
                index: targetViewer.displayIndex,
                name: `Display ${targetViewer.displayIndex + 1}`,
                width: targetViewer.width,
                height: targetViewer.height,
                scaleFactor: 1,
                primary: targetViewer.displayIndex === 0,
              },
            ]
      this.sendDataLaneControl(targetViewer, {
        type: 'session.ready',
        viewerId: targetViewer.viewerId,
        mode: targetViewer.mode,
        displays,
        activeDisplayIndex: targetViewer.displayIndex,
        codec: targetViewer.codec,
        hardware: targetViewer.hardwareEncoder,
        width: targetViewer.width,
        height: targetViewer.height,
        activeController: this.activeControllerInfo(),
        agentOperator: this.currentAgentOperator(),
        capabilities: viewerCapabilities(this.pluginState.capabilities, sink),
        clipboard: targetViewer.clipboard && this.sharesClipboard(),
      })
      this.syncClipboard()
      if (this.deps.isScreenLocked) void this.screenLock.ask()
    }

    onData((chunk) => {
      if (laneClosed || targetViewer.closing || targetViewer.dataLaneControl !== sink) return
      const decoded = controlDecoder.push(chunk)
      if (!decoded.ok) {
        this.log.warn(
          `Invalid rd/control packet from device ${caller.deviceId}: ${decoded.message}`,
        )
        return
      }
      for (const raw of decoded.messages) {
        if (!raw || typeof raw !== 'object') continue
        input.reliable(raw as Record<string, unknown>)
      }
    })

    onLaneClosed = () => {
      const wasActiveSink = targetViewer.dataLaneControl === sink
      if (wasActiveSink) {
        targetViewer.dataLaneControl?.cursors?.setOpen(false)
        targetViewer.dataLaneControl = null
      }
      // Standalone Data Lane viewers close when their control lane drops.
      if (
        (wasActiveSink || (!accepted && created)) &&
        targetViewer.dataLaneControl === null &&
        targetViewer.portEntry === null &&
        !targetViewer.closing
      ) {
        void this.closeViewer(targetViewer, 'host_disconnected', false, {
          allowAutoLock: isHandshakeComplete ? isHandshakeComplete() : true,
        })
      }
    }

    return { viewer: targetViewer, created, afterAccept }
  }

  private async handleDataLaneControlMessage(
    viewer: ViewerRecord,
    msg: Record<string, unknown>,
  ): Promise<void> {
    const parsed = parseRemoteDesktopViewerControl(msg)
    if (!parsed) return

    // Keep releases behind presses waiting for a paste. Delaying session or display changes
    // could undo a later owner decision or wake a disconnected host.
    if (this.clipboardWork && (parsed.type === 'input' || parsed.type === 'input.releaseAll')) {
      await this.clipboardWork
    }

    switch (parsed.type) {
      case 'clipboard': {
        if (viewer.mode !== 'control' || !viewer.clipboard || this.screenLock.locked) return
        this.syncClipboard()
        const came = this.clipboard?.receive(parsed)
        if (!came) return
        const work = (this.clipboardWork ?? Promise.resolve())
          .then(() => this.handleClipboardText(viewer, came))
          .catch((error: unknown) => this.log.warn(`Could not paste: ${(error as Error).message}`))
        this.clipboardWork = work
        await work
        if (this.clipboardWork === work) this.clipboardWork = null
        break
      }
      case 'input': {
        if (viewer.mode !== 'control') return
        if (viewer.clipboard) this.clipboard?.noteInput(parsed.event)
        await this.forwardViewerInput(viewer, parsed.event).catch(() => {})
        break
      }
      case 'input.releaseAll': {
        if (viewer.mode !== 'control') return
        await this.releaseViewerInputs(viewer)
        break
      }
      case 'video.ack': {
        this.handleAck(viewer, parsed.seq, {
          ...(parsed.recvAtUs !== undefined ? { recvAtUs: parsed.recvAtUs } : {}),
          ...(parsed.bytes !== undefined ? { bytes: parsed.bytes } : {}),
          ...(parsed.decodeMs !== undefined ? { decodeMs: parsed.decodeMs } : {}),
        })
        break
      }
      case 'video.pause': {
        const wasPaused = viewer.paused
        const hadOtherUnpaused = this.hasActiveUnpausedViewer(viewer.viewerId)
        viewer.paused = parsed.paused
        if (!parsed.paused) {
          viewer.dataLaneNeedsConfig = true
          viewer.needsConfigReplay = true
        }
        this.syncDisplaySleepBlocker()
        let wake: Promise<MacDisplayWakeResult> | undefined
        let release: Promise<void> | undefined
        this.syncClipboard()
        if (parsed.paused && viewer.mode === 'control') {
          release = this.releaseTrackedKeys(viewer)
        } else if (
          wasPaused &&
          !parsed.paused &&
          this.platform === 'darwin' &&
          (!hadOtherUnpaused || this.pluginState.displays.length === 0)
        ) {
          wake = this.ensureMacDisplaysAwake({ forceProbe: true })
        }
        const pauseWrite = this.sendPluginControl(
          viewer,
          { type: 'video.pause', paused: parsed.paused },
          wake,
        ).catch(() => {})
        await (release ? Promise.all([release, pauseWrite]) : pauseWrite)
        break
      }
      case 'video.requestKeyframe': {
        viewer.needsConfigReplay = true
        viewer.dataLaneNeedsConfig = true
        await this.sendPluginControl(viewer, { type: 'video.requestKeyframe' }).catch(() => {})
        break
      }
      case 'session.setQuality': {
        const qualityChanged = viewer.quality !== parsed.quality
        viewer.quality = parsed.quality
        if (qualityChanged) {
          this.invalidateCachedConfig(viewer)
          viewer.dataLaneVideo?.limits?.(viewer.quality)
        }
        await this.sendPluginControl(viewer, {
          type: 'session.setQuality',
          quality: parsed.quality,
        }).catch(() => {})
        break
      }
      case 'session.selectDisplay': {
        await this.handleSelectDisplay(viewer, parsed.displayIndex).catch(() => {})
        break
      }
      case 'session.setMode': {
        await this.handleSetMode(viewer, parsed.mode).catch(() => {})
        break
      }
      case 'session.setLocalCursor': {
        if (viewer.pendingStart) viewer.pendingStart.localCursor = parsed.localCursor
        await this.sendPluginControl(viewer, {
          type: 'session.setLocalCursor',
          localCursor: parsed.localCursor,
        }).catch(() => {})
        break
      }
      case 'session.takeOver': {
        await this.promoteToController(viewer).catch(() => {})
        break
      }
      case 'session.ping': {
        this.sendDataLaneControl(viewer, {
          type: 'session.pong',
          id: parsed.id,
          sentAtMs: parsed.sentAtMs,
          hostTimeMs: Date.now(),
        })
        break
      }
    }
  }

  screenPermissionGranted(): Promise<void> {
    return this.permissions.screenPermissionGranted()
  }

  private async handleOpen(
    caller: RemoteDesktopCaller,
    params: RemoteDesktopOpenParams,
    portEntry: ClientPortEntry | null,
    forcedViewerId?: string,
    isAborted?: () => boolean,
  ): Promise<RemoteDesktopOpenResult> {
    const abortIfClosed = (): void => {
      if (this.disposed || isAborted?.()) {
        throw new PortRequestError({
          code: 'unavailable',
          message: 'Remote Desktop connection closed during handshake',
        })
      }
    }

    abortIfClosed()
    const program = this.assertHostReadyForStreaming()
    const replaces = replacesOf(params.replaces)
    // Before anything wakes the display or starts the plugin.
    if (this.decisionOn(caller, replaces) === 'disconnected') throw ownerDisconnected()
    const disconnectsBefore = this.ownerDisconnects
    const decisionNow = (): OwnerDecision | null =>
      this.ownerDisconnects === disconnectsBefore
        ? this.decisionOn(caller, replaces)
        : 'disconnected'
    const settings = this.deps.getSettings()
    const wasAlreadyRunning = this.bridge.runState.state === 'running'

    const pluginState = await this.permissions.start(program).catch((error: unknown) => {
      // Turned off meanwhile answers as when it was off from the start.
      this.assertHostReadyForStreaming()
      throw error
    })
    this.pluginState = pluginState
    abortIfClosed()

    const perms = this.effectivePermissions()
    if (this.platform === 'darwin' && (!perms.screenRecording || !perms.accessibility)) {
      throw new PortRequestError({
        code: 'forbidden',
        message:
          'Remote Desktop permissions (Screen Recording and Accessibility) are not granted on this computer',
        data: desktopReason('rd_permissions_missing', 'permissions_missing'),
      })
    }

    if (this.platform === 'darwin') {
      await this.ensureMacDisplaysAwake({
        forceProbe: wasAlreadyRunning && this.viewers.size === 0,
      })
      abortIfClosed()
      const freshPerms = this.effectivePermissions()
      if (!freshPerms.screenRecording || !freshPerms.accessibility) {
        throw new PortRequestError({
          code: 'forbidden',
          message:
            'Remote Desktop permissions (Screen Recording and Accessibility) are not granted on this computer',
          data: desktopReason('rd_permissions_missing', 'permissions_missing'),
        })
      }
    }

    const requestedMode: RemoteDesktopMode = isRemoteDesktopMode(params.mode)
      ? params.mode
      : 'control'
    const quality: RemoteDesktopQuality = isRemoteDesktopQuality(params.quality)
      ? params.quality
      : settings.defaultQuality
    const codec: RemoteDesktopCodec = isRemoteDesktopCodec(params.codec) ? params.codec : 'h264'
    const mapPrimaryModifier =
      typeof params.mapPrimaryModifier === 'boolean'
        ? params.mapPrimaryModifier
        : settings.smartModifierMap
    const localCursor = typeof params.localCursor === 'boolean' ? params.localCursor : true

    const displays = this.pluginState.displays
    const requestedDisplay =
      typeof params.displayIndex === 'number' &&
      Number.isInteger(params.displayIndex) &&
      params.displayIndex >= 0
        ? params.displayIndex
        : 0
    const activeDisplay = displays.find((d) => d.index === requestedDisplay) ??
      displays.find((d) => d.primary) ??
      displays[0] ?? {
        id: 0,
        index: 0,
        name: 'Primary Display',
        width: 1920,
        height: 1080,
        scaleFactor: 1,
        primary: true,
      }

    const viewerId = forcedViewerId ?? `rd_${randomUUID().replaceAll('-', '').slice(0, 16)}`
    if (this.viewers.has(viewerId)) {
      throw new PortRequestError({
        code: 'conflict',
        message: `Viewer ${viewerId} already exists`,
        data: desktopReason('rd_viewer_exists'),
      })
    }

    this.openingViewers++
    let pluginStreams: RemoteDesktopPluginViewerStreams
    try {
      pluginStreams = await this.bridge.openViewerStreams({
        viewerId,
        peerDeviceId: caller.deviceId,
        peerDeviceName: caller.deviceName,
        via: caller.via === 'p2p' ? 'direct' : caller.via,
      })
    } catch (error) {
      // Disconnecting everyone may also be what broke these streams.
      if (decisionNow() === 'disconnected') throw ownerDisconnected()
      throw error
    } finally {
      this.openingViewers--
    }

    // Read again: the owner may have decided while this was opening.
    const decision = decisionNow()
    if (this.disposed || isAborted?.() || decision === 'disconnected') {
      await pluginStreams.close().catch(() => {})
      if (this.viewers.size === 0 && this.openingViewers === 0) {
        await this.bridge.disconnectAll().catch(() => {})
      }
      if (decision === 'disconnected') throw ownerDisconnected()
      throw new PortRequestError({
        code: 'unavailable',
        message: 'Remote Desktop connection closed during handshake',
      })
    }

    if (this.viewers.has(viewerId)) {
      await pluginStreams.close().catch(() => {})
      throw new PortRequestError({ code: 'conflict', message: `Viewer ${viewerId} already exists` })
    }

    // Enforce Single-Controller Mutex atomically.
    let grantedMode: RemoteDesktopMode = 'view'
    let demotedPrevious: ViewerRecord | null = null
    if (requestedMode === 'control' && !this.windowController && decision !== 'read-only') {
      if (this.activeControllerId === null) {
        grantedMode = 'control'
        this.activeControllerId = viewerId
      } else if (params.takeOver === true || this.holdsControlFor(caller, replaces)) {
        demotedPrevious = this.viewers.get(this.activeControllerId) ?? null
        grantedMode = 'control'
        this.activeControllerId = viewerId
      } else {
        grantedMode = 'view'
      }
    }

    const viewer: ViewerRecord = {
      viewerId,
      caller,
      replaces,
      tookControl: demotedPrevious !== null,
      portEntry,
      pluginStreams,
      videoDecoder: new RemoteDesktopVideoStreamDecoder(),
      mode: grantedMode,
      quality,
      codec,
      displayIndex: activeDisplay.index,
      mapPrimaryModifier,
      ownModifierMap: typeof params.mapPrimaryModifier === 'boolean',
      clipboard: params.clipboard === true,
      cursorImages:
        params.cursorImages === true && this.pluginState.capabilities.includes('cursor.image'),
      paused: false,
      width: activeDisplay.width,
      height: activeDisplay.height,
      hardwareEncoder: this.pluginState.hardwareEncoder,
      dataLaneVideo: null,
      dataLaneControl: null,
      inFlightSeqs: [],
      waitingForKeyframe: false,
      dataLanePacketRemaining: 0,
      dataLaneSkippingPacket: false,
      dataLaneHeaderPending: EMPTY_U8,
      dataLaneConfigPending: null,
      dataLaneWaitingForKeyframe: false,
      dataLaneNeedsConfig: false,
      lastConfigPacket: null,
      needsConfigReplay: true,
      lastDeliveredWasConfig: false,
      pendingStart: null,
      pressedKeys: new Set(),
      inputGeneration: 0,
      controlWriteBarrier: null,
      pendingControlWrites: new Set(),
      closing: false,
    }

    this.viewers.set(viewerId, viewer)
    if (decision === 'read-only') this.recordDecision(viewer, decision)
    portEntry?.viewerIds.add(viewerId)
    this.syncDisplaySleepBlocker()

    if (demotedPrevious) {
      demotedPrevious.mode = 'view'
      const demotedAgent = this.agentByViewerId.get(demotedPrevious.viewerId)
      if (demotedAgent) {
        this.agentControls.takeOver(demotedAgent.key)
      }
      const release = this.releaseTrackedKeys(demotedPrevious)
      const modeWrite = this.sendPluginControl(demotedPrevious, {
        type: 'session.setMode',
        mode: 'view',
      }).catch(() => {})
      await (release ? Promise.all([release, modeWrite]) : modeWrite)
    }

    // From here on the mode is the viewer's: the owner may have pressed "Read-only" meanwhile.
    if (viewer.mode === 'control') {
      await this.pauseAgentComputerUseIfNeeded()
    }

    // An open can resume after `disconnectAll` has detached the viewer.
    const dropped = this.viewers.get(viewerId) !== viewer
    if (this.disposed || isAborted?.() || viewer.closing || dropped) {
      if (!dropped) {
        await this.closeViewer(viewer, 'host_disconnected', false, { allowAutoLock: false })
      }
      if (decisionNow() === 'disconnected') throw ownerDisconnected()
      throw new PortRequestError({
        code: 'unavailable',
        message: 'Remote Desktop connection closed during handshake',
      })
    }

    this.wirePluginStreams(viewer)

    const startMsg: RemoteDesktopHostToPluginControl = {
      type: 'session.start',
      viewerId,
      mode: viewer.mode,
      quality,
      codec,
      displayIndex: activeDisplay.index,
      mapPrimaryModifier,
      localCursor,
      ...(viewer.cursorImages ? { cursorImages: true } : {}),
      transportHint: transportHintFromVia(caller.via),
    }
    viewer.pendingStart = startMsg

    if (grantedMode === 'control' && this.activeControllerId === viewerId) {
      this.notifyControllerChanged(viewerId)
    }
    this.syncNoActiveDisplayNotice()
    this.syncIndicator()
    this.broadcastStatus()

    return {
      viewerId,
      mode: viewer.mode,
      displays: structuredClone(displays.length > 0 ? displays : [activeDisplay]),
      activeDisplayIndex: activeDisplay.index,
      codec,
      hardwareEncoder: viewer.hardwareEncoder,
      width: viewer.width,
      height: viewer.height,
      activeController: this.activeControllerInfo(),
      capabilities: viewerCapabilities(this.pluginState.capabilities),
    }
  }

  private async promoteToController(
    viewer: ViewerRecord,
  ): Promise<{ mode: RemoteDesktopMode; activeController: RemoteDesktopControllerInfo | null }> {
    const stillController = (): boolean =>
      !viewer.closing &&
      this.viewers.get(viewer.viewerId) === viewer &&
      this.activeControllerId === viewer.viewerId
    const result = () => ({ mode: viewer.mode, activeController: this.activeControllerInfo() })
    // A promotion request can already be in flight when `disconnectAll` marks everyone closing.
    if (viewer.closing || this.viewers.get(viewer.viewerId) !== viewer) {
      throw viewerNotActive(viewer.viewerId)
    }
    if (this.windowController) {
      throw new PortRequestError({
        code: 'busy',
        message: 'A window viewer holds control.',
        data: desktopReason('rd_window_busy', 'window_viewer_busy'),
      })
    }
    this.forgetDecision(viewer)
    const previousId = this.activeControllerId
    if (previousId !== viewer.viewerId) {
      const previous = previousId ? this.viewers.get(previousId) : undefined
      this.activeControllerId = viewer.viewerId
      viewer.mode = 'control'

      let previousWrite: Promise<void> | undefined
      if (previous) {
        previous.mode = 'view'
        const previousAgent = this.agentByViewerId.get(previous.viewerId)
        if (previousAgent) {
          this.agentControls.takeOver(previousAgent.key)
        }
        const prevRelease = this.releaseTrackedKeys(previous)
        const prevMode = this.sendPluginControl(previous, {
          type: 'session.setMode',
          mode: 'view',
        }).catch(() => {})
        previousWrite = prevRelease ? Promise.all([prevRelease, prevMode]).then(() => {}) : prevMode
      }

      const controlWrite = this.sendPluginControl(
        viewer,
        { type: 'session.setMode', mode: 'control' },
        previousWrite,
      ).catch(() => {})
      if (stillController()) this.notifyControllerChanged()

      if (previousWrite) await previousWrite
      await controlWrite
      if (!stillController()) return result()
      await this.pauseAgentComputerUseIfNeeded()
      if (!stillController()) return result()
      this.syncIndicator()
      this.broadcastStatus()
    }

    return result()
  }

  private async handleSetMode(
    viewer: ViewerRecord,
    mode: RemoteDesktopMode,
  ): Promise<{ mode: RemoteDesktopMode; activeController: RemoteDesktopControllerInfo | null }> {
    if (viewer.closing || this.viewers.get(viewer.viewerId) !== viewer) {
      return { mode: viewer.mode, activeController: this.activeControllerInfo() }
    }
    if (mode === 'view') {
      const wasController = this.activeControllerId === viewer.viewerId
      if (wasController) {
        this.activeControllerId = null
      }
      if (viewer.mode !== 'view') {
        viewer.mode = 'view'
        const release = this.releaseTrackedKeys(viewer)
        const modeWrite = this.sendPluginControl(viewer, {
          type: 'session.setMode',
          mode: 'view',
        }).catch(() => {})
        if (wasController) {
          if (this.activeControllerId === null) {
            this.notifyControllerChanged()
          }
        } else if (!viewer.closing) {
          this.emitToViewer(viewer, {
            type: 'remoteDesktop.modeChanged',
            viewerId: viewer.viewerId,
            mode: 'view',
            activeController: this.activeControllerInfo(),
          })
        }
        this.syncIndicator()
        this.broadcastStatus()
        await (release ? Promise.all([release, modeWrite]) : modeWrite)
      }
      return { mode: viewer.mode, activeController: this.activeControllerInfo() }
    }

    // Requesting `control` via `setMode` only succeeds when no other viewer holds control;
    // taking over from another controller requires explicit `remoteDesktop.takeOver`.
    if (
      !this.windowController &&
      (this.activeControllerId === null || this.activeControllerId === viewer.viewerId)
    ) {
      return this.promoteToController(viewer)
    }

    return {
      mode: viewer.mode,
      activeController: this.activeControllerInfo(),
    }
  }

  private invalidateCachedConfig(viewer: ViewerRecord): void {
    viewer.lastConfigPacket = null
    viewer.dataLaneConfigPending = null
    viewer.dataLaneNeedsConfig = true
    viewer.needsConfigReplay = true
  }

  private async handleSelectDisplay(
    viewer: ViewerRecord,
    displayIndex: number,
  ): Promise<{ activeDisplayIndex: number; display: RemoteDesktopDisplay }> {
    const displays = this.pluginState.displays
    const display = displays.find((d) => d.index === displayIndex) ?? {
      id: displayIndex,
      index: displayIndex,
      name: `Display ${displayIndex + 1}`,
      width: viewer.width,
      height: viewer.height,
      scaleFactor: 1,
      primary: displayIndex === 0,
    }
    const displayChanged = viewer.displayIndex !== display.index
    viewer.displayIndex = display.index
    viewer.width = display.width
    viewer.height = display.height
    if (displayChanged) this.invalidateCachedConfig(viewer)
    await this.sendPluginControl(viewer, {
      type: 'session.selectDisplay',
      displayIndex: display.index,
    })
    return { activeDisplayIndex: display.index, display }
  }

  private handleAck(viewer: ViewerRecord, seq: number, metrics: VideoAckMetrics = {}): void {
    void this.sendPluginControl(viewer, {
      type: 'video.ack',
      seq,
      ...(metrics.recvAtUs !== undefined ? { recvAtUs: metrics.recvAtUs } : {}),
      ...(metrics.bytes !== undefined ? { bytes: metrics.bytes } : {}),
      ...(metrics.decodeMs !== undefined ? { decodeMs: metrics.decodeMs } : {}),
    }).catch(() => {})

    // Release acknowledged frames (cumulative up to `seq`).
    viewer.inFlightSeqs = viewer.inFlightSeqs.filter((s) => s > seq)
    if (viewer.lastConfigPacket !== null && seq >= viewer.lastConfigPacket.seq) {
      viewer.needsConfigReplay = false
    }
  }

  private wirePluginStreams(viewer: ViewerRecord): void {
    viewer.pluginStreams.onControl((msg) => {
      if (viewer.closing) return
      switch (msg.type) {
        case 'session.ready':
          viewer.displayIndex = msg.activeDisplayIndex
          viewer.codec = msg.codec
          viewer.hardwareEncoder = msg.hardware
          viewer.width = msg.width
          viewer.height = msg.height
          if (msg.displays.length > 0) {
            this.pluginState = {
              ...this.pluginState,
              displays: structuredClone(msg.displays),
              hardwareEncoder: msg.hardware,
            }
          }
          this.sendDataLaneControl(viewer, {
            ...msg,
            mode: viewer.mode,
            activeController: this.activeControllerInfo(),
            agentOperator: this.currentAgentOperator(),
            capabilities: viewerCapabilities(this.pluginState.capabilities, viewer.dataLaneControl),
            clipboard: viewer.clipboard && this.sharesClipboard(),
          })
          // The helper is ready before it captures anything, so this holds with no picture too.
          void this.screenLock.connected(viewer)
          break

        case 'displays.changed': {
          const prevDisplays = new Map(this.pluginState.displays.map((d) => [d.index, d]))
          const nextDisplays = new Map(msg.displays.map((d) => [d.index, d]))
          const changedDisplayIndices = new Set<number>()
          for (const [idx, prev] of prevDisplays) {
            const next = nextDisplays.get(idx)
            if (!next || next.width !== prev.width || next.height !== prev.height) {
              changedDisplayIndices.add(idx)
            }
          }
          const activeDisplayChanged = viewer.displayIndex !== msg.activeDisplayIndex
          viewer.displayIndex = msg.activeDisplayIndex
          const nextActive = nextDisplays.get(msg.activeDisplayIndex)
          if (nextActive) {
            viewer.width = nextActive.width
            viewer.height = nextActive.height
          }
          if (
            activeDisplayChanged ||
            (viewer.lastConfigPacket !== null &&
              viewer.lastConfigPacket.displayIndex !== msg.activeDisplayIndex)
          ) {
            this.invalidateCachedConfig(viewer)
          }
          if (changedDisplayIndices.size > 0) {
            for (const activeViewer of this.viewers.values()) {
              if (changedDisplayIndices.has(activeViewer.displayIndex)) {
                this.invalidateCachedConfig(activeViewer)
              }
            }
          }
          this.pluginState = {
            ...this.pluginState,
            displays: structuredClone(msg.displays),
          }
          this.emitToViewer(viewer, {
            type: 'remoteDesktop.displays',
            viewerId: viewer.viewerId,
            displays: msg.displays,
            activeDisplayIndex: msg.activeDisplayIndex,
          })
          this.sendDataLaneControl(viewer, msg)
          if (msg.displays.length > 0) viewer.noActiveDisplayNotified = false
          this.syncNoActiveDisplayNotice()
          break
        }

        case 'cursor.image': {
          if (!viewer.cursorImages) break
          const parsed = parseCursorImage(msg)
          if (!parsed) break
          this.emitToViewer(viewer, {
            type: 'remoteDesktop.cursorImage',
            viewerId: viewer.viewerId,
            image: parsed.image,
          })
          this.sendDataLaneControl(viewer, parsed.image)
          break
        }

        case 'cursor.state': {
          const state = cursorState(msg, viewer.cursorImages)
          if (!state) break
          this.emitToViewer(viewer, {
            type: 'remoteDesktop.cursor',
            viewerId: viewer.viewerId,
            ...state,
          })
          const cursor = { type: 'cursor.state' as const, ...state }
          this.sendDataLaneControl(viewer, viewer.dataLaneControl?.cursors?.take(cursor) ?? cursor)
          break
        }

        case 'notice':
          if (msg.code === 'permission_lost' && this.platform === 'darwin') {
            void this.handleMacPermissionLostNotice(viewer, msg.message)
          } else {
            this.emitNoticeToViewer(viewer, msg.code, msg.message)
          }
          break

        case 'session.stats': {
          const stats = {
            fps: msg.fps,
            bitrateBps: msg.bitrateBps,
            estimatedBandwidthBps: msg.estimatedBandwidthBps,
            width: msg.width,
            height: msg.height,
            rttMs: msg.rttMs,
            minRttMs: msg.minRttMs,
            queueDelayMs: msg.queueDelayMs,
            decodeMs: msg.decodeMs,
            inFlightFrames: msg.inFlightFrames,
            inFlightBytes: msg.inFlightBytes,
            droppedFrames: msg.droppedFrames,
            keyframesLastMinute: msg.keyframesLastMinute,
            idrReasons: msg.idrReasons,
            timing: msg.timing,
            hardware: msg.hardware,
            localCursor: msg.localCursor,
          }
          this.emitToViewer(viewer, {
            type: 'remoteDesktop.stats',
            viewerId: viewer.viewerId,
            stats,
          })
          this.sendDataLaneControl(viewer, msg)
          break
        }
      }
    })

    viewer.pluginStreams.onVideoBytes((chunk) => {
      if (viewer.closing) return
      // Fast path: raw 24-byte-header packets straight over Data Lane with zero base64.
      // Keep standalone viewers on this framing path even while rd/video is closed so packet
      // boundaries stay intact across video lane reopens.
      if (viewer.dataLaneVideo || (!viewer.portEntry && viewer.dataLaneControl)) {
        this.deliverDataLaneVideoBytes(viewer, chunk)
        return
      }

      const decoded = viewer.videoDecoder.push(chunk)
      if (!decoded.ok) {
        this.log.warn(
          `Invalid rd/video packet from the program for ${viewer.viewerId}: ${decoded.message}`,
        )
        return
      }
      for (const packet of decoded.packets) {
        const agentSession = this.agentByViewerId.get(viewer.viewerId)
        if (agentSession) {
          this.deliverAgentVideoPacket(agentSession, viewer, packet)
          continue
        }
        this.enqueueRpcVideoPacket(viewer, packet)
      }
    })

    viewer.pluginStreams.onClose(() => {
      if (!viewer.closing) {
        void this.closeViewer(viewer, 'plugin_stopped', true)
      }
    })
  }

  /**
   * Streams raw 24-byte-header `rd/video` chunks over the binary Data Lane with zero base64/JSON
   * wrapping. Inspects packet headers in-place so `avcC` configs are cached for replay and extreme
   * SCTP/transport backpressure drops only whole delta packets cleanly until the next IDR arrives.
   */
  private deliverDataLaneVideoBytes(viewer: ViewerRecord, chunk: Uint8Array): void {
    const sink = viewer.dataLaneVideo
    if (chunk.byteLength === 0) return

    let bytes = chunk
    if (viewer.dataLaneHeaderPending.byteLength > 0) {
      const merged = new Uint8Array(viewer.dataLaneHeaderPending.byteLength + chunk.byteLength)
      merged.set(viewer.dataLaneHeaderPending, 0)
      merged.set(chunk, viewer.dataLaneHeaderPending.byteLength)
      viewer.dataLaneHeaderPending = EMPTY_U8
      bytes = merged
    }

    let offset = 0
    let forwardStart = -1
    const flushForward = (end: number): void => {
      if (sink && forwardStart >= 0 && end > forwardStart) {
        const slice =
          forwardStart === 0 && end === bytes.byteLength ? bytes : bytes.subarray(forwardStart, end)
        void sink.write(slice).catch(() => {})
      }
      forwardStart = -1
    }

    while (offset < bytes.byteLength) {
      if (viewer.dataLanePacketRemaining > 0) {
        const take = Math.min(viewer.dataLanePacketRemaining, bytes.byteLength - offset)
        if (viewer.dataLaneConfigPending) {
          viewer.dataLaneConfigPending.buf.set(
            bytes.subarray(offset, offset + take),
            viewer.dataLaneConfigPending.filled,
          )
          viewer.dataLaneConfigPending.filled += take
          if (viewer.dataLaneConfigPending.filled === viewer.dataLaneConfigPending.buf.byteLength) {
            const parsed = decodeRemoteDesktopVideoFrame(viewer.dataLaneConfigPending.buf)
            if (parsed) viewer.lastConfigPacket = parsed
            viewer.dataLaneConfigPending = null
          }
        }
        if (sink && !viewer.dataLaneSkippingPacket && forwardStart < 0) {
          forwardStart = offset
        }
        offset += take
        viewer.dataLanePacketRemaining -= take
        if (viewer.dataLanePacketRemaining === 0) {
          viewer.dataLaneSkippingPacket = false
          viewer.dataLaneConfigPending = null
        }
        continue
      }

      const remaining = bytes.byteLength - offset
      if (remaining < REMOTE_DESKTOP_VIDEO_HEADER_BYTES) {
        flushForward(offset)
        viewer.dataLaneHeaderPending = bytes.slice(offset)
        return
      }

      const version = bytes[offset]!
      const kind = byteToFrameKind(bytes[offset + 1]!)
      const displayIndex = bytes[offset + 2]!
      const view = new DataView(
        bytes.buffer,
        bytes.byteOffset + offset,
        REMOTE_DESKTOP_VIDEO_HEADER_BYTES,
      )
      const payloadLength = view.getUint32(20, false)
      if (
        version !== REMOTE_DESKTOP_VIDEO_PROTOCOL_VERSION ||
        !kind ||
        payloadLength > REMOTE_DESKTOP_MAX_VIDEO_PAYLOAD_BYTES
      ) {
        viewer.dataLaneSkippingPacket = false
        viewer.dataLaneConfigPending = null
        if (sink) {
          if (forwardStart < 0) forwardStart = offset
          flushForward(bytes.byteLength)
        }
        return
      }

      const packetTotal = REMOTE_DESKTOP_VIDEO_HEADER_BYTES + payloadLength
      if (kind === 'config') {
        if (remaining >= packetTotal) {
          const parsed = decodeRemoteDesktopVideoFrame(bytes.subarray(offset, offset + packetTotal))
          if (parsed) viewer.lastConfigPacket = parsed
          viewer.dataLaneConfigPending = null
        } else {
          const buf = new Uint8Array(packetTotal)
          buf.set(bytes.subarray(offset), 0)
          viewer.dataLaneConfigPending = { buf, filled: remaining }
        }
      }

      // Keep parsing during a video lane gap, and never forward the remainder of an old packet.
      let skip = !sink || viewer.dataLaneSkippingPacket
      viewer.dataLaneSkippingPacket = false
      if (sink && !skip) {
        if (kind === 'config') {
          viewer.dataLaneNeedsConfig = false
        } else if (kind === 'key' || kind === 'jpeg') {
          viewer.dataLaneWaitingForKeyframe = false
          if (kind === 'jpeg') {
            viewer.dataLaneNeedsConfig = false
          } else if (
            viewer.dataLaneNeedsConfig &&
            viewer.lastConfigPacket !== null &&
            viewer.lastConfigPacket.displayIndex === displayIndex
          ) {
            viewer.dataLaneNeedsConfig = false
            flushForward(offset)
            void sink.write(encodeRemoteDesktopVideoFrame(viewer.lastConfigPacket)).catch(() => {})
          }
        } else if (kind === 'delta') {
          if (viewer.dataLaneWaitingForKeyframe) {
            skip = true
          } else if ((sink.bufferedBytes?.() ?? 0) >= REMOTE_DESKTOP_SCTP_MAX_BUFFERED_BYTES) {
            flushForward(offset)
            viewer.dataLaneWaitingForKeyframe = true
            viewer.dataLaneNeedsConfig = true
            skip = true
            void this.sendPluginControl(viewer, { type: 'video.requestKeyframe' }).catch(() => {})
          }
        }
      }

      if (skip) {
        flushForward(offset)
        if (remaining >= packetTotal) {
          offset += packetTotal
        } else {
          viewer.dataLanePacketRemaining = packetTotal - remaining
          viewer.dataLaneSkippingPacket = true
          offset = bytes.byteLength
        }
      } else {
        if (forwardStart < 0) forwardStart = offset
        if (remaining >= packetTotal) {
          offset += packetTotal
        } else {
          viewer.dataLanePacketRemaining = packetTotal - remaining
          viewer.dataLaneSkippingPacket = false
          offset = bytes.byteLength
        }
      }
    }

    flushForward(bytes.byteLength)
  }

  /**
   * Delivers encoded packets on the fallback RPC path without ever overwriting or dropping
   * intermediate P-frames mid-stream (pacing lives pre-encode in the program). Only as an extreme
   * runaway-queue safety net when unacknowledged frames exceed `REMOTE_DESKTOP_RUNAWAY_IN_FLIGHT_FRAMES`
   * does it drop deltas cleanly until the next IDR keyframe once.
   */
  private enqueueRpcVideoPacket(viewer: ViewerRecord, packet: RemoteDesktopVideoPacket): void {
    if (packet.kind === 'config') {
      viewer.lastConfigPacket = packet
      viewer.needsConfigReplay = true
      this.deliverRpcVideoPacket(viewer, packet)
      return
    }
    if (viewer.waitingForKeyframe) {
      if (packet.kind === 'delta') return
      viewer.waitingForKeyframe = false
      viewer.inFlightSeqs = []
      this.deliverRpcVideoPacket(viewer, packet)
      return
    }
    if (
      packet.kind === 'delta' &&
      viewer.inFlightSeqs.length >= REMOTE_DESKTOP_RUNAWAY_IN_FLIGHT_FRAMES
    ) {
      viewer.waitingForKeyframe = true
      viewer.needsConfigReplay = true
      void this.sendPluginControl(viewer, { type: 'video.requestKeyframe' }).catch(() => {})
      return
    }
    this.deliverRpcVideoPacket(viewer, packet)
  }

  private deliverRpcVideoPacket(viewer: ViewerRecord, packet: RemoteDesktopVideoPacket): void {
    if (packet.kind === 'config') {
      viewer.lastDeliveredWasConfig = true
      this.emitRpcVideoPacket(viewer, packet)
      return
    }
    if (
      packet.kind === 'key' &&
      viewer.needsConfigReplay &&
      viewer.lastConfigPacket !== null &&
      viewer.lastConfigPacket.displayIndex === packet.displayIndex &&
      !viewer.lastDeliveredWasConfig &&
      packet.seq > viewer.lastConfigPacket.seq + 1
    ) {
      this.emitRpcVideoPacket(viewer, viewer.lastConfigPacket)
    }
    viewer.lastDeliveredWasConfig = false
    viewer.inFlightSeqs.push(packet.seq)
    this.emitRpcVideoPacket(viewer, packet)
  }

  private emitRpcVideoPacket(viewer: ViewerRecord, packet: RemoteDesktopVideoPacket): void {
    this.emitToViewer(viewer, {
      type: 'remoteDesktop.frame',
      viewerId: viewer.viewerId,
      kind: packet.kind,
      displayIndex: packet.displayIndex,
      seq: packet.seq,
      timestampUs: packet.timestampUs,
      width: packet.width,
      height: packet.height,
      cursorIncluded: packet.cursorIncluded,
      hardwareEncoded: packet.hardwareEncoded,
      data: packet.payload,
    })
  }

  private flushViewerStart(viewer: ViewerRecord): void {
    const startMsg = viewer.pendingStart
    if (!startMsg || viewer.closing || this.viewers.get(viewer.viewerId) !== viewer) return
    viewer.pendingStart = null
    // Control messages can change these while a standalone viewer opens its video lane.
    startMsg.mode = viewer.mode
    startMsg.quality = viewer.quality
    startMsg.displayIndex = viewer.displayIndex
    startMsg.mapPrimaryModifier = viewer.mapPrimaryModifier
    void this.sendPluginControl(viewer, startMsg).catch(() => {
      if (!viewer.closing) {
        void this.closeViewer(viewer, 'plugin_stopped', true)
      }
    })
    if (viewer.paused) {
      void this.sendPluginControl(viewer, { type: 'video.pause', paused: true }).catch(() => {})
    }
  }

  private async closeViewer(
    viewer: ViewerRecord,
    reason: RemoteDesktopCloseReason,
    emitClosedEvent: boolean,
    options?: { allowAutoLock?: boolean },
  ): Promise<void> {
    if (viewer.closing) return
    viewer.closing = true

    const wasController = this.activeControllerId === viewer.viewerId
    const wasRemoteController =
      wasController && viewer.caller.via !== 'local' && viewer.caller.kind !== 'agent'

    this.viewers.delete(viewer.viewerId)
    this.screenLock.left()
    const agentSession = this.agentByViewerId.get(viewer.viewerId)
    if (agentSession) {
      this.cleanupAgentSession(agentSession, `Remote Desktop viewer closed: ${reason}`)
    }
    viewer.portEntry?.viewerIds.delete(viewer.viewerId)
    if (wasController) {
      this.activeControllerId = null
    }

    if (emitClosedEvent) {
      this.emitToViewer(viewer, {
        type: 'remoteDesktop.closed',
        viewerId: viewer.viewerId,
        reason,
      })
    }

    viewer.dataLaneVideo?.close()
    viewer.dataLaneControl?.close()
    this.releaseTrackedKeys(viewer)
    await this.drainPluginControls(viewer)
    await viewer.pluginStreams.close().catch(() => {})

    if (this.viewers.size === 0 && this.openingViewers === 0) {
      await this.bridge.disconnectAll().catch(() => {})
    }
    this.permissions.idle()

    if (wasController && this.activeControllerId === null) {
      this.notifyControllerChanged()
    }
    this.syncDisplaySleepBlocker()
    this.syncIndicator()
    this.broadcastStatus()

    if (
      (options?.allowAutoLock !== false || viewer.tookControl) &&
      wasRemoteController &&
      this.activeControllerId === null &&
      this.deps.getSettings().autoLockOnDisconnect
    ) {
      await Promise.resolve(this.lockScreen()).catch(() => {})
    }
  }

  private assertAuthorizedCaller(caller: RemoteDesktopCaller): void {
    if (caller.role === 'bot') {
      throw new PortRequestError({
        code: 'forbidden',
        message: 'External bot sessions may not access Remote Desktop',
        data: desktopReason('rd_bot_forbidden', 'bot_forbidden'),
      })
    }
  }

  private requireProgram(code: 'unsupported' | 'unavailable'): string {
    if (!this.deps.supported) {
      throw new PortRequestError({
        code,
        message: 'Remote Desktop is not supported on this host',
        data: desktopReason('rd_host_unsupported', 'host_unsupported'),
      })
    }
    if (!this.deps.program) {
      throw new PortRequestError({
        code: 'unavailable',
        message: NO_PROGRAM_MESSAGE,
        data: desktopReason('rd_not_installed', 'plugin_not_installed'),
      })
    }
    return this.deps.program
  }

  private assertHostReadyForStreaming(): string {
    const program = this.requireProgram('unavailable')
    if (!this.isTurnedOn()) {
      throw new PortRequestError({
        code: 'forbidden',
        message: 'Remote Desktop is disabled on this computer; enable it locally first',
        data: desktopReason('rd_disabled', 'host_disabled'),
      })
    }
    return program
  }

  private requireOwnedViewer(caller: RemoteDesktopCaller, viewerId: string): ViewerRecord {
    const viewer = this.viewers.get(viewerId)
    if (!viewer) {
      throw viewerNotActive(viewerId)
    }
    if (
      caller.kind === 'remote' &&
      (viewer.caller.deviceId !== caller.deviceId ||
        viewer.caller.rdSessionId !== caller.rdSessionId)
    ) {
      throw new PortRequestError({
        code: 'forbidden',
        message: 'You may only control your own Remote Desktop viewer session',
        data: desktopReason('rd_viewer_not_owned', 'viewer_not_owned'),
      })
    }
    return viewer
  }

  private async ensureInitialStatusProbed(): Promise<boolean> {
    if (this.disposed || !this.deps.supported || this.hasProbedState) return false
    const { program } = this.deps
    if (!program || !this.isTurnedOn()) return false

    if (this.initialProbeInFlight) {
      return this.initialProbeInFlight
    }

    const epoch = this.probeEpoch
    const beforeJson = JSON.stringify(this.pluginState)
    const run = this.permissions.connect(async (): Promise<boolean> => {
      try {
        const startedState = await this.permissions.start(program)
        if (this.disposed || this.probeEpoch !== epoch) return false
        if (startedState.version === null) {
          const probedState = await this.bridge.probe()
          if (this.disposed || this.probeEpoch !== epoch) return false
          this.pluginState = probedState
        }
        this.hasProbedState = true
        return JSON.stringify(this.pluginState) !== beforeJson
      } catch (error) {
        this.log.warn(
          `Failed to probe initial Remote Desktop status: ${
            error instanceof Error ? error.message : String(error)
          }`,
        )
        return false
      } finally {
        if (this.probeEpoch === epoch) {
          this.initialProbeInFlight = null
        }
      }
    })

    this.initialProbeInFlight = run
    return run
  }

  private isTurnedOn(): boolean {
    return this.deps.getSettings().enabled
  }

  private effectivePermissions(): { screenRecording: boolean; accessibility: boolean } {
    if (this.platform !== 'darwin') {
      return { screenRecording: true, accessibility: true }
    }
    return { ...this.pluginState.permissions }
  }

  private activeControllerInfo(): RemoteDesktopControllerInfo | null {
    if (!this.activeControllerId) return null
    const viewer = this.viewers.get(this.activeControllerId)
    if (!viewer) return null
    return {
      viewerId: viewer.viewerId,
      deviceId: viewer.caller.deviceId,
      deviceName: viewer.caller.deviceName,
      via: viewer.caller.via,
      ...(viewer.caller.kind === 'agent'
        ? {
            callerKind: 'agent' as const,
            ...(viewer.caller.agent?.agentName ? { agentName: viewer.caller.agent.agentName } : {}),
            ...(viewer.caller.agent?.sourceHostName
              ? { sourceHostName: viewer.caller.agent.sourceHostName }
              : {}),
          }
        : {}),
    }
  }

  private checkAgentCallAllowed(
    key: string,
    isCrossHost: boolean,
    hostLabel: string,
  ): RemoteComputerCallResult | null {
    if (this.disposed) {
      return agentFailure('unavailable', 'Remote Desktop service is shutting down.')
    }
    if (this.stoppedAgentKeys.has(key)) {
      return agentStoppedFailure()
    }
    if (this.deps.getComputerUseEnabled?.() === false) {
      return agentFailure(
        'unavailable',
        `Computer use is turned off on “${hostLabel}”. Turn on Computer use on “${hostLabel}” in Settings › Permissions › Computer use first.`,
      )
    }
    if (isCrossHost && this.deps.getAllowRemoteAgentAutomation?.() !== true) {
      return agentFailure(
        'unavailable',
        `Remote Agent automation is turned off on “${hostLabel}”. Turn on “Allow paired computers’ Agents to automate this computer” locally on “${hostLabel}” in Settings › Permissions › Computer use or Remote Desktop.`,
      )
    }
    try {
      this.assertHostReadyForStreaming()
    } catch (error) {
      return agentFailure(
        'unavailable',
        error instanceof Error ? error.message : 'Remote Desktop is not ready on this computer.',
      )
    }
    return null
  }

  private checkAgentControlConflict(
    caller: RemoteComputerCaller,
    hostLabel: string,
    ownViewerId?: string,
  ): RemoteComputerCallResult | null {
    // Shared single-controller mutex: never steal control from an active human viewer or another Agent.
    if (this.activeControllerId !== null) {
      const active = this.viewers.get(this.activeControllerId)
      if (active && active.viewerId !== ownViewerId) {
        const holder =
          active.caller.kind === 'agent'
            ? `${active.caller.agent?.agentName ?? 'Another agent'} from ${
                active.caller.agent?.sourceHostName ?? active.caller.deviceName
              }`
            : active.caller.deviceName
        return agentFailure(
          'busy',
          `${holder} is currently controlling “${hostLabel}” via Remote Desktop.`,
        )
      }
    }
    // Also honor an active window-level Computer Use hold belonging to another session.
    const cuHold = this.deps.getComputerHold?.() ?? null
    if (
      cuHold &&
      !cuHold.targetHostName &&
      cuHold.sourceSessionId !== caller.sourceSessionId &&
      cuHold.sessionId !== caller.sourceSessionId
    ) {
      const holder = cuHold.sourceHostName
        ? `${cuHold.agentName} from ${cuHold.sourceHostName}`
        : cuHold.agentName
      return agentFailure('busy', `${holder} is currently using “${hostLabel}”.`)
    }
    return null
  }

  private async ensureAgentVisionSession(
    key: string,
    deviceId: string,
    caller: RemoteComputerCaller,
    requestedDisplay: number,
    hostLabel: string,
  ): Promise<AgentOpenOutcome> {
    const isCrossHost = deviceId !== 'local'

    // Coalesce concurrent opens for the same key until stream setup and initial pause settle.
    const inFlight = this.agentOpenInFlight.get(key)
    if (inFlight) {
      return inFlight.promise
    }

    const existingSession = this.agentSessions.get(key)
    const existingViewer = existingSession ? this.viewers.get(existingSession.viewerId) : undefined
    if (existingSession && existingViewer && !existingViewer.closing) {
      return { ok: true, session: existingSession, viewer: existingViewer }
    }
    if (existingSession && (!existingViewer || existingViewer.closing)) {
      this.cleanupAgentSession(existingSession, 'Stale Agent session cleaned up before reopen.')
    }

    const disallowed = this.checkAgentCallAllowed(key, isCrossHost, hostLabel)
    if (disallowed) return { ok: false, failure: disallowed }

    const conflict = this.checkAgentControlConflict(caller, hostLabel)
    if (conflict) return { ok: false, failure: conflict }

    let resolvePromise!: (outcome: AgentOpenOutcome) => void
    const promise = new Promise<AgentOpenOutcome>((resolve) => {
      resolvePromise = resolve
    })
    const entry: InFlightAgentOpen = {
      key,
      deviceId,
      sourceSessionId: caller.sourceSessionId,
      aborted: null,
      promise,
    }
    this.agentOpenInFlight.set(key, entry)

    void this.openAgentVisionSession(
      key,
      deviceId,
      caller,
      requestedDisplay,
      hostLabel,
      entry,
    ).then(
      (outcome) => {
        if (this.agentOpenInFlight.get(key) === entry) {
          this.agentOpenInFlight.delete(key)
        }
        resolvePromise(outcome)
      },
      (error) => {
        if (this.agentOpenInFlight.get(key) === entry) {
          this.agentOpenInFlight.delete(key)
        }
        resolvePromise({
          ok: false,
          failure: agentFailure(
            'failed',
            `Could not open Remote Desktop session on “${hostLabel}”: ${
              error instanceof Error ? error.message : String(error)
            }`,
          ),
        })
      },
    )

    return promise
  }

  private async openAgentVisionSession(
    key: string,
    deviceId: string,
    caller: RemoteComputerCaller,
    requestedDisplay: number,
    hostLabel: string,
    inFlight: InFlightAgentOpen,
  ): Promise<AgentOpenOutcome> {
    const isCrossHost = deviceId !== 'local'
    const abortFailure = (): RemoteComputerCallResult | null => {
      if (this.disposed) {
        return agentFailure('unavailable', 'Remote Desktop service is shutting down.')
      }
      if (inFlight.aborted === 'stopped' || this.stoppedAgentKeys.has(key)) {
        return agentStoppedFailure()
      }
      const disallowed = this.checkAgentCallAllowed(key, isCrossHost, hostLabel)
      if (disallowed) return disallowed
      if (
        inFlight.aborted === 'released' ||
        inFlight.aborted === 'disconnected' ||
        inFlight.aborted === 'disabled'
      ) {
        return agentFailure('unavailable', `Remote Desktop session on “${hostLabel}” ended.`)
      }
      return null
    }

    const preOpenAborted = abortFailure()
    if (preOpenAborted) {
      return { ok: false, failure: preOpenAborted }
    }

    const displays = this.pluginState.displays
    const activeDisplay = displays.find((d) => d.index === requestedDisplay) ??
      displays.find((d) => d.primary) ??
      displays[0] ?? {
        id: 0,
        index: 0,
        name: 'Primary Display',
        width: 1920,
        height: 1080,
        scaleFactor: 1,
        primary: true,
      }

    const viewerId = `rd_agent_${randomUUID().replaceAll('-', '').slice(0, 14)}`
    const fullCaller: RemoteDesktopCaller = {
      kind: 'agent',
      deviceId,
      deviceName: caller.sourceHostName || 'Paired computer',
      via: deviceId === 'local' ? 'local' : 'direct',
      role: 'owner',
      agent: {
        agentId: caller.agentId,
        agentName: caller.agentName || 'Agent',
        sourceHostName: caller.sourceHostName || 'Paired computer',
        sourceSessionId: caller.sourceSessionId,
        sessionTitle: caller.sessionTitle,
      },
    }
    this.openingViewers++
    let pluginStreams: RemoteDesktopPluginViewerStreams
    try {
      pluginStreams = await this.bridge.openViewerStreams({
        viewerId,
        peerDeviceId: fullCaller.deviceId,
        peerDeviceName: fullCaller.deviceName,
        via: fullCaller.via === 'p2p' ? 'direct' : fullCaller.via,
      })
    } catch (error) {
      return {
        ok: false,
        failure:
          abortFailure() ??
          agentFailure(
            'failed',
            `Could not open Remote Desktop session on “${hostLabel}”: ${
              error instanceof Error ? error.message : String(error)
            }`,
          ),
      }
    } finally {
      this.openingViewers--
    }

    const closeOrphanStreams = async (): Promise<void> => {
      await pluginStreams.close().catch(() => {})
      const otherOpens =
        this.agentOpenInFlight.size - (this.agentOpenInFlight.get(key) === inFlight ? 1 : 0)
      if (
        this.viewers.size === 0 &&
        this.openingViewers === 0 &&
        this.openingViewerIds.size === 0 &&
        otherOpens === 0
      ) {
        await this.bridge.disconnectAll().catch(() => {})
      }
    }

    const aborted = abortFailure()
    if (aborted) {
      await closeOrphanStreams()
      return { ok: false, failure: aborted }
    }
    // Re-check same-key session map so an already active viewer is never overwritten or leaked.
    const existingSession = this.agentSessions.get(key)
    const existingViewer = existingSession ? this.viewers.get(existingSession.viewerId) : undefined
    if (existingSession && existingViewer && !existingViewer.closing) {
      await closeOrphanStreams()
      return { ok: true, session: existingSession, viewer: existingViewer }
    }
    if (existingSession && (!existingViewer || existingViewer.closing)) {
      this.cleanupAgentSession(existingSession, 'Stale Agent session cleaned up before open.')
    }

    // Re-check single-controller mutex and local Computer Use hold atomically before claiming control.
    const conflict = this.checkAgentControlConflict(caller, hostLabel)
    if (conflict) {
      await closeOrphanStreams()
      return { ok: false, failure: conflict }
    }

    const freshPerms = this.effectivePermissions()
    if (this.platform === 'darwin' && (!freshPerms.screenRecording || !freshPerms.accessibility)) {
      await closeOrphanStreams()
      const missing: string[] = []
      if (!freshPerms.screenRecording) missing.push('Screen Recording')
      if (!freshPerms.accessibility) missing.push(macControlPermission('en'))
      return {
        ok: false,
        failure: agentFailure(
          'unavailable',
          `Remote Desktop on “${hostLabel}” needs ${missing.join(' and ')} permission. Grant it locally on “${hostLabel}” in System Settings first.`,
        ),
      }
    }

    if (this.userHoldsWindow()) {
      await pluginStreams.close().catch(() => {})
      return { ok: false, failure: agentWindowBusy() }
    }
    const initialMode: RemoteDesktopMode = !this.activeControllerId ? 'control' : 'view'
    const viewer: ViewerRecord = {
      viewerId,
      caller: fullCaller,
      replaces: null,
      tookControl: false,
      portEntry: null,
      pluginStreams,
      videoDecoder: new RemoteDesktopVideoStreamDecoder(),
      mode: initialMode,
      quality: 'crisp',
      codec: 'jpeg',
      displayIndex: activeDisplay.index,
      mapPrimaryModifier: false,
      ownModifierMap: true,
      cursorImages: false,
      clipboard: false,
      paused: true,
      width: activeDisplay.width,
      height: activeDisplay.height,
      hardwareEncoder: this.pluginState.hardwareEncoder,
      dataLaneVideo: null,
      dataLaneControl: null,
      inFlightSeqs: [],
      waitingForKeyframe: false,
      dataLanePacketRemaining: 0,
      dataLaneSkippingPacket: false,
      dataLaneHeaderPending: EMPTY_U8,
      dataLaneConfigPending: null,
      dataLaneWaitingForKeyframe: false,
      dataLaneNeedsConfig: false,
      lastConfigPacket: null,
      needsConfigReplay: false,
      lastDeliveredWasConfig: false,
      pendingStart: null,
      pressedKeys: new Set(),
      inputGeneration: 0,
      controlWriteBarrier: null,
      pendingControlWrites: new Set(),
      closing: false,
    }

    const session: AgentVisionSession = {
      key,
      deviceId,
      sourceSessionId: caller.sourceSessionId,
      viewerId,
      agentId: caller.agentId,
      agentName: caller.agentName || 'Agent',
      sourceHostName: caller.sourceHostName || 'Paired computer',
      sessionTitle: caller.sessionTitle || 'Untitled',
      lastAction: null,
      lastAct: null,
      actSeq: 0,
      idleTimer: null,
      frameWaiters: new Set(),
    }

    this.viewers.set(viewerId, viewer)
    if (initialMode === 'control') {
      this.activeControllerId = viewerId
    }
    this.agentSessions.set(key, session)
    this.agentByViewerId.set(viewerId, session)
    this.wirePluginStreams(viewer)

    try {
      await this.sendPluginControl(viewer, {
        type: 'session.start',
        viewerId,
        mode: initialMode,
        quality: 'crisp',
        codec: 'jpeg',
        displayIndex: activeDisplay.index,
        mapPrimaryModifier: false,
        localCursor: false,
        transportHint: 'direct',
      })
    } catch (error) {
      await this.closeViewer(viewer, 'plugin_stopped', false, { allowAutoLock: false })
      return {
        ok: false,
        failure:
          abortFailure() ??
          agentFailure(
            'failed',
            `Could not start Remote Desktop session on “${hostLabel}”: ${
              error instanceof Error ? error.message : String(error)
            }`,
          ),
      }
    }

    // Stay paused between on-demand snapshots so capture consumes zero idle CPU/bandwidth.
    if (!viewer.closing && this.viewers.get(viewerId) === viewer) {
      await this.sendPluginControl(viewer, { type: 'video.pause', paused: true }).catch(() => {})
    }

    const postStartAborted = abortFailure()
    if (
      postStartAborted ||
      viewer.closing ||
      this.viewers.get(viewerId) !== viewer ||
      this.agentSessions.get(key) !== session
    ) {
      if (!viewer.closing && this.viewers.get(viewerId) === viewer) {
        await this.closeViewer(viewer, 'host_disconnected', false, { allowAutoLock: false })
      }
      return {
        ok: false,
        failure:
          postStartAborted ??
          agentFailure('unavailable', `Remote Desktop session on “${hostLabel}” ended.`),
      }
    }

    if (initialMode === 'control' && this.activeControllerId === viewerId) {
      this.notifyControllerChanged(viewerId)
    }
    this.syncIndicator()
    this.broadcastStatus()
    return { ok: true, session, viewer }
  }

  private deliverAgentVideoPacket(
    session: AgentVisionSession,
    viewer: ViewerRecord,
    packet: RemoteDesktopVideoPacket,
  ): void {
    if (packet.kind !== 'jpeg') return
    this.handleAck(viewer, packet.seq, { bytes: packet.payload.byteLength })
    if (session.frameWaiters.size === 0) return
    const waiters = [...session.frameWaiters]
    session.frameWaiters.clear()
    for (const waiter of waiters) {
      clearTimeout(waiter.timer)
      waiter.resolve(packet)
    }
  }

  private async captureAgentJpegFrame(
    session: AgentVisionSession,
    viewer: ViewerRecord,
  ): Promise<RemoteDesktopVideoPacket | null> {
    if (this.userHoldsWindow()) return null
    const timeoutMs = this.deps.agentFrameTimeoutMs ?? DEFAULT_AGENT_FRAME_TIMEOUT_MS
    let waiter!: AgentFrameWaiter
    const framePromise = new Promise<RemoteDesktopVideoPacket>((resolve, reject) => {
      waiter = {
        resolve,
        reject,
        timer: setTimeout(() => {
          session.frameWaiters.delete(waiter)
          reject(new Error('Timed out waiting for a Remote Desktop frame'))
        }, timeoutMs),
      }
      session.frameWaiters.add(waiter)
    })
    void framePromise.catch(() => {})

    viewer.paused = false
    this.syncDisplaySleepBlocker()
    try {
      await this.sendPluginControl(viewer, { type: 'video.pause', paused: false })
      if (this.userHoldsWindow()) return null
      await this.sendPluginControl(viewer, { type: 'video.requestKeyframe' })
      const packet = await framePromise
      if (packet instanceof Error) throw packet
      if (packet.payload.byteLength > MAX_AGENT_SNAPSHOT_BYTES) {
        throw new Error('Captured screenshot exceeded the 3 MiB limit')
      }
      viewer.width = packet.width
      viewer.height = packet.height
      viewer.displayIndex = packet.displayIndex
      return packet
    } finally {
      clearTimeout(waiter.timer)
      session.frameWaiters.delete(waiter)
      if (session.frameWaiters.size === 0 && !viewer.paused) {
        viewer.paused = true
        this.syncDisplaySleepBlocker()
        if (!viewer.closing) {
          await this.sendPluginControl(viewer, { type: 'video.pause', paused: true }).catch(
            () => {},
          )
        }
      }
    }
  }

  private async demoteAgentViewerToView(viewer: ViewerRecord): Promise<void> {
    const wasController = this.activeControllerId === viewer.viewerId
    if (wasController) {
      this.activeControllerId = null
    }
    if (viewer.mode !== 'view') {
      viewer.mode = 'view'
      await this.sendPluginControl(viewer, { type: 'session.setMode', mode: 'view' }).catch(
        () => {},
      )
    }
    if (wasController && this.activeControllerId === null) {
      this.notifyControllerChanged()
    }
    this.syncIndicator()
    this.broadcastStatus()
  }

  private async reacquireAgentControlIfFree(viewer: ViewerRecord): Promise<void> {
    if (viewer.closing || this.userHoldsWindow()) return
    if (this.activeControllerId === null || this.activeControllerId === viewer.viewerId) {
      const changed = this.activeControllerId !== viewer.viewerId
      this.activeControllerId = viewer.viewerId
      if (viewer.mode !== 'control') {
        viewer.mode = 'control'
        await this.sendPluginControl(viewer, {
          type: 'session.setMode',
          mode: 'control',
        }).catch(() => {})
      }
      if (changed && this.activeControllerId === viewer.viewerId) {
        this.notifyControllerChanged()
      }
      this.syncIndicator()
      this.broadcastStatus()
    }
  }

  private touchAgentIdleTimer(session: AgentVisionSession): void {
    if (session.idleTimer) {
      clearTimeout(session.idleTimer)
      session.idleTimer = null
    }
    if (this.disposed || this.agentSessions.get(session.key) !== session) return
    const viewer = this.viewers.get(session.viewerId)
    if (!viewer || viewer.closing) return
    const idleMs = this.deps.agentIdleReleaseMs ?? DEFAULT_AGENT_IDLE_RELEASE_MS
    session.idleTimer = setTimeout(() => {
      session.idleTimer = null
      if (this.agentSessions.get(session.key) !== session) return
      this.handleAgentControl(session.deviceId, session.sourceSessionId, 'release')
    }, idleMs)
  }

  private cleanupAgentSession(session: AgentVisionSession, reason: string): void {
    if (session.idleTimer) {
      clearTimeout(session.idleTimer)
      session.idleTimer = null
    }
    for (const waiter of [...session.frameWaiters]) {
      clearTimeout(waiter.timer)
      waiter.reject(new Error(reason))
    }
    session.frameWaiters.clear()
    if (this.agentSessions.get(session.key) === session) {
      this.agentSessions.delete(session.key)
    }
    if (this.agentByViewerId.get(session.viewerId) === session) {
      this.agentByViewerId.delete(session.viewerId)
    }
  }

  private displayLabel(displayIndex: number): string {
    const found = this.pluginState.displays.find((d) => d.index === displayIndex)
    return found?.name || `Display ${displayIndex + 1}`
  }

  private agentHoldSnapshot(session: AgentVisionSession): RemoteComputerHoldSnapshot | null {
    const viewer = this.viewers.get(session.viewerId)
    if (!viewer || viewer.closing) return null
    const state = this.agentControls.state(session.key)
    return {
      app: this.displayLabel(viewer.displayIndex),
      appPath: null,
      action: session.lastAction,
      control: state.kind === 'you' ? 'you' : 'agent',
      ask: state.kind === 'asks' ? state.ask : null,
      surface: 'screen',
      window: null,
      act: session.lastAct,
    }
  }

  private pauseAgentComputerUseIfNeeded(): Promise<void> | undefined {
    const hold = this.deps.getComputerHold?.() ?? null
    if (!hold || hold.targetHostName || hold.control !== 'agent') return
    return this.pauseAgentComputerUse(hold.sessionId)
  }

  private async pauseAgentComputerUse(sessionId: string): Promise<void> {
    try {
      await this.deps.pauseComputerUse?.(sessionId)
    } catch (error) {
      this.log.warn(
        `Failed to pause Computer Use session ${sessionId} for remote desktop controller: ${
          error instanceof Error ? error.message : String(error)
        }`,
      )
    }
  }

  private currentAgentOperator(): RemoteDesktopAgentOperator | null {
    const hold = this.deps.getComputerHold?.() ?? null
    if (hold && !hold.targetHostName && hold.control === 'agent') {
      return {
        sessionId: hold.sessionId,
        agentName: hold.agentName || 'Agent',
        ...(hold.sourceHostName ? { sourceHostName: hold.sourceHostName } : {}),
        ...(hold.sourceSessionId ? { sourceSessionId: hold.sourceSessionId } : {}),
      }
    }
    for (const session of this.agentSessions.values()) {
      const viewer = this.viewers.get(session.viewerId)
      if (!viewer || viewer.closing) continue
      const state = this.agentControls.state(session.key)
      if (state.kind === 'you') continue
      return {
        sessionId: session.key,
        agentName: session.agentName,
        ...(session.deviceId !== 'local'
          ? {
              sourceHostName: session.sourceHostName,
              sourceSessionId: session.sourceSessionId,
            }
          : {}),
      }
    }
    return null
  }

  private sendPluginControl(
    viewer: ViewerRecord,
    message: RemoteDesktopHostToPluginControl,
    after?: Promise<unknown>,
  ): Promise<void> {
    const run = (): Promise<void> => {
      if (
        message.type === 'session.setMode' &&
        message.mode === 'control' &&
        (viewer.closing || this.activeControllerId !== viewer.viewerId || this.windowController)
      ) {
        return Promise.resolve()
      }
      // Control can change while a handoff or wake blocks writes. Releases still clean up holds.
      if (
        message.type === 'input' &&
        (viewer.closing || this.activeControllerId !== viewer.viewerId || this.windowController) &&
        !('action' in message.event && message.event.action === 'up')
      ) {
        return Promise.resolve()
      }
      try {
        return Promise.resolve(viewer.pluginStreams.sendControl(message))
      } catch (error) {
        return Promise.reject(error)
      }
    }
    const barrier = viewer.controlWriteBarrier
    let next: Promise<void>
    if (barrier || after) {
      const wait = barrier && after ? Promise.allSettled([barrier, after]) : (barrier ?? after!)
      next = wait.then(run, run)
      const settled = next.then(
        () => {
          if (viewer.controlWriteBarrier === settled) viewer.controlWriteBarrier = null
        },
        () => {
          if (viewer.controlWriteBarrier === settled) viewer.controlWriteBarrier = null
        },
      )
      viewer.controlWriteBarrier = settled
    } else {
      next = run()
    }
    const tracked = next.then(
      () => {
        viewer.pendingControlWrites.delete(tracked)
      },
      () => {
        viewer.pendingControlWrites.delete(tracked)
      },
    )
    viewer.pendingControlWrites.add(tracked)
    return next
  }

  private async drainPluginControls(viewer: ViewerRecord): Promise<void> {
    while (viewer.controlWriteBarrier || viewer.pendingControlWrites.size > 0) {
      if (viewer.controlWriteBarrier) {
        await viewer.controlWriteBarrier
      }
      if (viewer.pendingControlWrites.size > 0) {
        await Promise.all([...viewer.pendingControlWrites])
      }
    }
  }

  private async forwardViewerInput(
    viewer: ViewerRecord,
    input: RemoteDesktopInputEvent,
  ): Promise<void> {
    // A release can arrive in the same control packet. Only yield for a real handoff.
    const generation = viewer.inputGeneration
    const pause = this.pauseAgentComputerUseIfNeeded()
    if (pause) await pause
    if (
      generation !== viewer.inputGeneration ||
      this.activeControllerId !== viewer.viewerId ||
      this.windowController
    ) {
      return
    }
    const event = this.pluginInput(input)
    if (!event) return
    if (event.kind === 'key') {
      if (event.action === 'down') viewer.pressedKeys.add(event.code)
      else if (event.action === 'up') viewer.pressedKeys.delete(event.code)
    }
    this.announcePointerInput(viewer, event)
    this.drag.noteInput(event)
    await this.sendPluginControl(viewer, { type: 'input', event })
  }

  /** The event without what the running plugin did not name in its capabilities. */
  private pluginInput(event: RemoteDesktopInputEvent): RemoteDesktopInputEvent | null {
    if (!supportsRemoteDesktopInput(this.pluginState.capabilities, event)) return null
    if (
      event.kind !== 'mouseButton' ||
      event.clicks === undefined ||
      this.pluginState.capabilities.includes(REMOTE_DESKTOP_CLICKS_CAPABILITY)
    ) {
      return event
    }
    const uncounted = { ...event }
    delete uncounted.clicks
    return uncounted
  }

  private announcePointerInput(viewer: ViewerRecord, event: RemoteDesktopInputEvent): void {
    if (event.kind === 'key' || event.kind === 'text') return
    const display = this.pluginState.displays.find((d) => d.index === viewer.displayIndex)
    this.deps.onPointerInput?.(event, display?.primary ?? viewer.displayIndex === 0)
  }

  private async releaseViewerInputs(viewer: ViewerRecord): Promise<void> {
    const release = this.releaseTrackedKeys(viewer)
    const releaseAll = pluginSupportsRemoteDesktopInputReleaseAll(this.pluginState.version)
      ? this.sendPluginControl(viewer, { type: 'input.releaseAll' }).catch(() => {})
      : undefined
    if (release && releaseAll) {
      await Promise.all([release, releaseAll])
    } else {
      await (releaseAll ?? release)
    }
  }

  private releaseTrackedKeys(viewer: ViewerRecord): Promise<void> | undefined {
    viewer.inputGeneration++
    if (viewer.pressedKeys.size === 0) return undefined
    const reversed = [...viewer.pressedKeys].reverse()
    viewer.pressedKeys.clear()
    // The macOS backend accepts input.releaseAll but does not synthesize key-ups.
    if (
      this.platform !== 'darwin' &&
      pluginSupportsRemoteDesktopInputReleaseAll(this.pluginState.version)
    ) {
      return undefined
    }
    const nonModifiers: string[] = []
    const modifiers: string[] = []
    for (const code of reversed) {
      if (MODIFIER_KEY_CODES.has(code)) modifiers.push(code)
      else nonModifiers.push(code)
    }
    const writes: Promise<void>[] = []
    for (const code of [...nonModifiers, ...modifiers]) {
      writes.push(
        this.sendPluginControl(viewer, {
          type: 'input',
          event: { kind: 'key', code, action: 'up', modifiers: [] },
        }).catch(() => {}),
      )
    }
    return writes.length > 0 ? Promise.all(writes).then(() => {}) : undefined
  }

  private hasActiveUnpausedViewer(excludeViewerId?: string): boolean {
    for (const viewer of this.viewers.values()) {
      if (excludeViewerId && viewer.viewerId === excludeViewerId) continue
      if (!viewer.closing && !viewer.paused) return true
    }
    return false
  }

  private syncDisplaySleepBlocker(): void {
    if (!this.displaySleepBlocker) return
    const shouldHold = !this.disposed && this.hasActiveUnpausedViewer()
    if (shouldHold) {
      if (this.displaySleepBlockerId === null) {
        try {
          this.displaySleepBlockerId = this.displaySleepBlocker.start()
        } catch {
          // Never fail viewer streaming if the OS power-save assertion cannot be acquired.
        }
      }
      return
    }
    if (this.displaySleepBlockerId !== null) {
      const id = this.displaySleepBlockerId
      this.displaySleepBlockerId = null
      try {
        if (!this.displaySleepBlocker.isStarted || this.displaySleepBlocker.isStarted(id)) {
          this.displaySleepBlocker.stop(id)
        }
      } catch {
        // Ignore power-save release failures during teardown.
      }
    }
  }

  /**
   * Ensures at least one macOS display is active before starting or resuming capture.
   * When permissions are granted and `rd.probe` reports 0 active displays, wakes sleeping displays
   * via user-activity assertion and performs bounded `rd.probe` retries without unlocking the Mac.
   */
  private async ensureMacDisplaysAwake(options: {
    forceProbe: boolean
  }): Promise<MacDisplayWakeResult> {
    if (this.platform !== 'darwin' || this.disposed) {
      return {
        displays: this.pluginState.displays,
        displayState: this.pluginState.displays.length > 0 ? 'active' : 'unknown',
      }
    }
    if (this.displayWakeInFlight) {
      return this.displayWakeInFlight
    }

    const epoch = this.probeEpoch
    const run = (async (): Promise<MacDisplayWakeResult> => {
      if (options.forceProbe) {
        const probed = await this.bridge.probe().catch(() => null)
        if (this.disposed || this.probeEpoch !== epoch) {
          return { displays: this.pluginState.displays, displayState: 'unknown' }
        }
        if (probed) {
          this.pluginState = probed
          this.hasProbedState = true
        }
      }

      const perms = this.effectivePermissions()
      if (!perms.screenRecording || !perms.accessibility) {
        return {
          displays: this.pluginState.displays,
          displayState: this.pluginState.displays.length > 0 ? 'active' : 'unknown',
        }
      }
      if (this.pluginState.displays.length > 0) {
        return { displays: this.pluginState.displays, displayState: 'active' }
      }

      this.log.info(
        'macOS host reported 0 active displays with permissions granted; waking display and retrying probe',
      )
      await Promise.resolve(this.wakeDisplay()).catch(() => false)

      for (const delayMs of this.wakeRetryDelaysMs) {
        if (this.disposed || this.probeEpoch !== epoch) {
          return { displays: this.pluginState.displays, displayState: 'unknown' }
        }
        if (delayMs > 0) {
          await sleep(delayMs)
        }
        if (this.disposed || this.probeEpoch !== epoch) {
          return { displays: this.pluginState.displays, displayState: 'unknown' }
        }
        const retried = await this.bridge.probe().catch(() => null)
        if (!retried) continue
        this.pluginState = retried
        this.hasProbedState = true
        if (retried.displays.length > 0) {
          this.broadcastStatus()
          this.log.info(`macOS host display woke with ${retried.displays.length} active display(s)`)
          return { displays: retried.displays, displayState: 'active' }
        }
        if (!retried.permissions.screenRecording || !retried.permissions.accessibility) {
          this.broadcastStatus()
          return { displays: [], displayState: 'unknown' }
        }
      }

      const displayState = await Promise.resolve(this.inspectDisplayState(0)).catch(
        () => 'unknown' as const,
      )
      this.broadcastStatus()
      this.log.warn(
        `macOS host still has 0 active displays after wake attempt (state=${displayState})`,
      )
      return { displays: [], displayState }
    })().finally(() => {
      if (this.displayWakeInFlight === run) {
        this.displayWakeInFlight = null
      }
    })

    this.displayWakeInFlight = run
    return run
  }

  /**
   * Re-probes macOS TCC permissions and active displays when the program emits `permission_lost`.
   * Reclassifies 0-active-display failures with intact TCC permissions to `display_asleep` or
   * `no_active_display` so viewers do not display a false permission-revoked banner.
   */
  private async handleMacPermissionLostNotice(
    viewer: ViewerRecord,
    originalMessage: string,
  ): Promise<void> {
    const beforeJson = JSON.stringify(this.pluginState)
    const freshState = await this.bridge.probe().catch(() => this.pluginState)
    if (this.disposed || viewer.closing) return
    this.pluginState = freshState
    if (freshState.version !== null) {
      this.hasProbedState = true
    }
    if (JSON.stringify(freshState) !== beforeJson) {
      this.broadcastStatus()
    }

    const permsOk = freshState.permissions.screenRecording && freshState.permissions.accessibility
    if (permsOk && freshState.displays.length === 0) {
      const displayState = await Promise.resolve(this.inspectDisplayState(0)).catch(
        () => 'unknown' as const,
      )
      if (this.disposed || viewer.closing) return
      const code: RemoteDesktopNoticeCode =
        displayState === 'asleep' ? 'display_asleep' : 'no_active_display'
      const message =
        displayState === 'asleep' ? DISPLAY_ASLEEP_NOTICE_MESSAGE : NO_ACTIVE_DISPLAY_NOTICE_MESSAGE
      this.log.warn(
        `Reclassified macOS permission_lost notice to ${code} (permissions intact, 0 active displays, state=${displayState})`,
      )
      this.emitNoticeToViewer(viewer, code, message)
      this.rejectAgentFrameWaiters(viewer.viewerId, message)
      return
    }

    this.emitNoticeToViewer(viewer, 'permission_lost', originalMessage)
    this.rejectAgentFrameWaiters(viewer.viewerId, originalMessage)
  }

  /**
   * Tells viewers of a Windows host that it has no active display, and every notified viewer when
   * one is back. Only the helper's display list counts: it still names the displays while capture
   * fails for another reason, such as the lock screen or a permission prompt.
   */
  private syncNoActiveDisplayNotice(): void {
    const { displays } = this.pluginState
    if (displays.length > 0) {
      this.clearNoActiveDisplayTimer()
      for (const viewer of this.viewers.values()) {
        if (!viewer.noActiveDisplayNotified || viewer.closing) continue
        viewer.noActiveDisplayNotified = false
        // The helper skips `displays.changed` when a probe was first to see the new display.
        const active = displays.find((d) => d.index === viewer.displayIndex) ?? displays[0]!
        viewer.displayIndex = active.index
        const change = {
          displays: structuredClone(displays),
          activeDisplayIndex: active.index,
        }
        this.emitToViewer(viewer, {
          type: 'remoteDesktop.displays',
          viewerId: viewer.viewerId,
          ...change,
        })
        this.sendDataLaneControl(viewer, { type: 'displays.changed', ...change })
      }
      return
    }

    if (this.platform !== 'win32' || this.disposed || this.noActiveDisplayTimer) return
    if (![...this.viewers.values()].some((v) => !v.noActiveDisplayNotified)) return
    this.noActiveDisplayTimer = setTimeout(() => {
      this.noActiveDisplayTimer = null
      if (this.disposed || this.pluginState.displays.length > 0) return
      for (const viewer of this.viewers.values()) {
        if (viewer.noActiveDisplayNotified || viewer.closing) continue
        this.emitNoticeToViewer(viewer, 'no_active_display', NO_ACTIVE_DISPLAY_NOTICE_MESSAGE)
      }
    }, NO_ACTIVE_DISPLAY_CONFIRM_MS)
    this.noActiveDisplayTimer.unref?.()
  }

  private clearNoActiveDisplayTimer(): void {
    if (!this.noActiveDisplayTimer) return
    clearTimeout(this.noActiveDisplayTimer)
    this.noActiveDisplayTimer = null
  }

  /** The OS session was locked, or unlocked. */
  onScreenLockChanged(locked: boolean): void {
    if (this.disposed) return
    if (locked) this.revokeComputerLive('locked')
    this.screenLock.changed(locked)
  }

  private emitNoticeToViewer(
    viewer: ViewerRecord,
    code: RemoteDesktopNoticeCode,
    message: string,
  ): void {
    if (code === 'no_active_display') viewer.noActiveDisplayNotified = true
    this.emitToViewer(viewer, {
      type: 'remoteDesktop.notice',
      viewerId: viewer.viewerId,
      code,
      message,
    })
    this.sendDataLaneControl(viewer, {
      type: 'notice',
      code,
      message,
    })
  }

  private rejectAgentFrameWaiters(viewerId: string, message: string): void {
    const agentSession = this.agentByViewerId.get(viewerId)
    if (!agentSession || agentSession.frameWaiters.size === 0) return
    const waiters = [...agentSession.frameWaiters]
    agentSession.frameWaiters.clear()
    for (const waiter of waiters) {
      clearTimeout(waiter.timer)
      waiter.reject(new Error(message))
    }
  }

  private sendDataLaneControl(
    viewer: ViewerRecord,
    message: RemoteDesktopHostToViewerControl,
  ): void {
    if (!viewer.dataLaneControl) return
    void viewer.dataLaneControl.write(encodeRemoteDesktopControlMessage(message)).catch(() => {})
  }

  /**
   * Notifies every connected, non-closing viewer across all transports of its own current `mode`
   * and the host's current `activeController` whenever the active controller changes.
   */
  private notifyControllerChanged(excludeViewerId?: string): void {
    const activeController = this.activeControllerInfo()
    for (const viewer of this.viewers.values()) {
      if (viewer.closing || viewer.viewerId === excludeViewerId) continue
      this.emitToViewer(viewer, {
        type: 'remoteDesktop.modeChanged',
        viewerId: viewer.viewerId,
        mode: viewer.mode,
        activeController,
      })
    }
  }

  private emitToViewer(viewer: ViewerRecord, event: RemoteDesktopEvent): void {
    if (viewer.portEntry && this.ports.has(viewer.portEntry)) {
      viewer.portEntry.port.send({ type: 'event', event })
    }
    if (viewer.dataLaneControl) {
      if (event.type === 'remoteDesktop.modeChanged') {
        this.sendDataLaneControl(viewer, {
          type: 'mode.changed',
          viewerId: event.viewerId,
          mode: event.mode,
          activeController: event.activeController,
        })
      } else if (event.type === 'remoteDesktop.closed') {
        this.sendDataLaneControl(viewer, {
          type: 'session.closed',
          viewerId: event.viewerId,
          reason: event.reason,
        })
      }
    }
  }

  private broadcastStatus(): void {
    const event: RemoteDesktopEvent = {
      type: 'remoteDesktop.status',
      status: this.getStatus(),
    }
    for (const entry of this.ports) {
      entry.port.send({ type: 'event', event })
    }
  }

  private sharesClipboard(): boolean {
    return this.clipboard !== null && this.deps.getSettings().shareClipboard
  }

  /** Shares the clipboard with the device that controls this computer now, if it can take part. */
  private syncClipboard(): void {
    const viewer = this.activeControllerId ? this.viewers.get(this.activeControllerId) : undefined
    const shares =
      viewer?.clipboard &&
      viewer.dataLaneControl &&
      !viewer.paused &&
      this.screenLock.locked === false &&
      this.sharesClipboard()
    this.clipboard?.follow(
      viewer && shares
        ? {
            viewerId: viewer.viewerId,
            send: (message) => this.sendDataLaneControl(viewer, message),
          }
        : null,
    )
  }

  private async handleClipboardText(viewer: ViewerRecord, came: CameText): Promise<void> {
    if (viewer.mode !== 'control' || !this.clipboard) return
    if (this.screenLock.locked === null) await this.screenLock.ask()
    if (this.screenLock.locked) return
    const kept = this.sharesClipboard() && (await this.clipboard.keep(came))
    if (!came.paste || viewer.mode !== 'control' || this.screenLock.locked) return
    await this.pauseAgentComputerUseIfNeeded()
    if (viewer.mode !== 'control' || this.screenLock.locked) return
    const input: RemoteDesktopInputEvent[] = kept
      ? [{ kind: 'key', code: 'KeyV', action: 'press', modifiers: [this.pasteModifier] }]
      : typedText(came.text)
    for (const event of input) {
      await this.sendPluginControl(viewer, { type: 'input', event }).catch(() => {})
    }
    // An app may take a moment to act on the shortcut, and would take an Enter that follows first.
    if (kept) await delay(PASTE_MS)
  }

  private get pasteModifier(): RemoteDesktopModifier {
    return this.platform === 'darwin' ? 'meta' : 'ctrl'
  }

  private syncIndicator(): void {
    this.syncClipboard()
    const indicator = this.getIndicatorState()
    const encoded = JSON.stringify(indicator)
    if (encoded === this.lastIndicatorJson) return
    this.lastIndicatorJson = encoded
    this.deps.onIndicatorChange?.(indicator)
  }
}
