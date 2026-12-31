import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import type {
  ComputerAct,
  ComputerApp,
  ComputerAppAnswer,
  ComputerControl,
  ComputerHold,
  ComputerPermissions,
  ComputerSetupOutcome,
  ComputerSetupStep,
  ComputerUseSettings,
  ComputerWindowRef,
} from '@shared/computer-use'
import type { Platform } from '@shared/platform'
import type { ComputerUseView } from '@shared/thread'
import type { LogFn } from '../storage'
import type { DriverCallOptions } from './driver'
import type { BlockReason, Bounds, SelfApp } from './policy'
import type { Publisher } from './publisher'

/** What runs the driver's tools: `ComputerDriver`, or a stand-in in tests. */
export interface DriverLike {
  call(
    tool: string,
    args: Record<string, unknown>,
    options?: DriverCallOptions,
  ): Promise<CallToolResult>
  refreshPermissions?(): Promise<void>
  stop(): Promise<void>
}

export interface ComputerUseDeps {
  platform: Platform
  /** The driver, or null where this host has none: the daemon, or a checkout without it. */
  driver: DriverLike | null
  /** Kettu's own processes and app ids, which computer use never touches. */
  self: SelfApp
  settings(): ComputerUseSettings
  /** Why the session's running turn may not use the computer, or null when it may. */
  turnRefusal(sessionId: string): string | null
  /** The title a busy error names. */
  sessionTitle(sessionId: string): string
  /** Shows the first use of an app in the session's thread; the answer comes to `answer`. */
  asked(sessionId: string, requestId: number, app: ComputerApp): void
  /** The wait ended, with its answer, so the card shows it. */
  settled(requestId: number, answer: ComputerAppAnswer): void
  /** Always allow: main adds the app to the settings, which come back to `settings`. */
  allowAlways(app: ComputerApp): void
  /** The session took or released the computer, or used another app. */
  using(sessionId: string, view: ComputerUseView | null): void
  /**
   * macOS: Kettu's grants as a new driver process reports them, since the app's own process keeps
   * an old Screen Recording answer until it restarts; null when it cannot tell.
   */
  permissions?(): Promise<ComputerPermissions | null>
  /** Shows the setup a session's call waits on in its thread; Not now comes to `declineSetup`. */
  setupAsked(sessionId: string, requestId: number, steps: ComputerSetupStep[]): void
  /** Steps of a waiting setup were done since it asked. */
  setupDone(requestId: number, done: ComputerSetupStep[]): void
  /** The setup ended, so the card shows how. */
  setupSettled(requestId: number, outcome: ComputerSetupOutcome): void
  /** The user pressed Stop using: the thread says so. */
  stopped(sessionId: string): void
  /** The user handed the app back after holding it for `durationMs`: the thread says so. */
  handedBack(sessionId: string, durationMs: number): void
  /** The user's own click or key in `app` took it over: the thread says so. */
  paused(sessionId: string, app: string): void
  /** The session's agent, which the floating label names. */
  agent(sessionId: string): { id: string; name: string }
  /** The hold changed in any way main draws, or ended. */
  held(hold: ComputerHold | null): void
  /** Whether the session may access non-blocked desktop apps without per-app confirmation cards. */
  allowAppsDirectly?(sessionId: string): boolean
  /** Display name of this computer for clear cross-host refusal messages. */
  hostName?(): string
  /** Whether Settings › Permissions › Strict permissions is enabled on this host. */
  strictPermissions?(): boolean
  /** Test seam for `os.release()`, used to detect macOS 14 (Darwin 23.x) crash guards. */
  osRelease?: string
  /** Milliseconds since the last real user keyboard/mouse input, or null when unavailable. */
  userIdleMs?(): Promise<number | null>
  /** Optional publisher signature reader for executable approval binding on Windows/Linux. */
  readPublisher?(launchPath: string, platform: Platform): Promise<Publisher>
  log: LogFn
}

export interface RemoteHoldMeta {
  deviceId: string
  sourceHostName: string
  sourceSessionId: string
  agentId: string
  agentName: string
  sessionTitle: string
  turnId?: string
}

export interface RemoteTurn {
  id: string
  instance: string
  sequence: number
  retired: Set<string>
  stopped: boolean
}

export interface Waiting {
  sessionId: string
  app: ComputerApp
  timer: ReturnType<typeof setTimeout>
  resolve: (answer: ComputerAppAnswer) => void
}

/** Established by a local tool call, never by a viewer or the last displayed app name. */
export interface LiveWindowTarget {
  pid: number
  windowId: number
  appId: string
  /** Start of the first authorized call on this window, for checking process lifetime. */
  since: number
  epoch: string
}

export type LiveChange = 'refresh' | 'invalidate' | 'end' | 'forbidden'
export type OtherSurface = 'screen_only' | 'remote_target'

export interface LiveClaim {
  epoch: string
  ready: boolean
  wake(): void
}

export interface Hold {
  sessionId: string
  remote?: RemoteHoldMeta
  appId: string | null
  app: string | null
  appPath: string | null
  action: 'read' | 'act' | null
  window: ComputerWindowRef | null
  live?: { target: LiveWindowTarget; app: ComputerApp; ready: boolean }
  /** Bridge only the settings round trip after an explicit Always allow answer. */
  pendingAlways?: Map<string, number>
  /** Local driver calls already dispatched before the user paused the agent. */
  agentCalls: number
  /** A disconnected viewer leaves the surface paused, without retaining input rights. */
  liveOwner?: LiveClaim | 'released'
  liveInput?: 'active' | 'hand-back'
  /** Who has the app, as last told; the session's surface in `controls` decides it. */
  control: ComputerControl
  act: ComputerAct | null
  timer: ReturnType<typeof setTimeout> | null
}

/** Active driver invocation tracked so newly blocked apps stop mid-action immediately. */
export interface InFlightCall {
  sessionId: string
  app: ComputerApp
  pid: number
  abort: (reason: BlockReason) => void
}

/** The check for the user bringing the app the agent uses to the front, while the agent has it. */
export interface PauseWatch {
  pid: number
  windowId: number
  timer: ReturnType<typeof setTimeout> | null
  /** Whether the app was in front at the last check; null before a check counts. */
  front: boolean | null
  /** When the app was last observed in the background, for bounding real user input. */
  lastNotFrontAt: number | null
}

/** A window as its latest reads left it: where it is, its screenshot's size and its elements. */
export interface WindowRead {
  title: string | null
  bounds: Bounds | null
  shot: { width: number; height: number } | null
  /** Element frames in screen points, by their row in the window's latest snapshot. */
  frames: Map<number, Bounds>
}

/** The app a call touches, as the label on the composer shows it. */
export interface Using {
  id: string
  name: string
  path: string | null
  action: 'read' | 'act'
}

/** A setup a session's calls wait on. */
export interface Setup {
  sessionId: string
  requestId: number
  steps: ComputerSetupStep[]
  done: ComputerSetupStep[]
  timer: ReturnType<typeof setTimeout>
  outcome: Promise<ComputerSetupOutcome>
  resolve: (outcome: ComputerSetupOutcome) => void
}
