// Host update lifecycle, single-host update tracker, and multi-host fleet update coordinator,
// ported 1:1 from Kettu for iOS (HostAdminTypes.swift, HostUpdateTracker.swift, FleetUpdateCoordinator.swift, PR #46).
// Pure ArkTS-strict TypeScript (no any/unknown, no object spread).

import { YUYU_CLI } from '../yuyu/YuyuBrand';

export type UpdateConfirmationAction = 'now' | 'whenIdle' | 'cancel';

export type HostUpdateStateKind =
  | 'off'
  | 'idle'
  | 'checking'
  | 'available'
  | 'moving'
  | 'downloading'
  | 'ready'
  | 'error';

export type HostUpdatePhase =
  | 'off'
  | 'idle'
  | 'checking'
  | 'available'
  | 'moving'
  | 'accepted'
  | 'downloading'
  | 'ready'
  | 'awaiting_confirmation'
  | 'waiting_for_idle'
  | 'awaiting_host_confirmation'
  | 'restarting'
  | 'cancelled'
  | 'failed'
  | string;

export interface UpdateInitiator {
  kind: 'local' | 'remote' | string;
  deviceId?: string;
  deviceName?: string;
}

export interface UpdateBusySummary {
  sessions: number;
  waitableSessions: number;
  terminals: number;
  unsavedFiles: number;
}

export interface UpdateConfirmationRequest {
  requestId: string;
  version?: string;
  initiator: UpdateInitiator;
  busy: UpdateBusySummary;
  choices: UpdateConfirmationAction[];
  requestedAt: number;
}

export interface UpdateHostConfirmation {
  platform: string;
  kind: 'windows_system' | 'macos_authorization' | string;
  version?: string;
  initiator: UpdateInitiator;
  startedAt: number;
}

export interface UpdateRestartWhenIdle {
  sessions: number;
  terminals: number;
}

export interface UpdateOutcome {
  kind: 'cancelled' | 'failed' | string;
  code: string;
  message?: string;
  requestId?: string;
  by?: 'local' | 'remote' | 'host' | 'system' | string;
  at: number;
}

export interface HostUpdateStatus {
  stateKind: HostUpdateStateKind;
  offReason?: string;
  checkedAt?: number;
  availableVersion?: string;
  availableMode?: string;
  downloadUrl?: string;
  movingVersion?: string;
  downloadingVersion?: string;
  downloadingPercent?: number;
  readyVersion?: string;
  readyNotes?: Record<string, string[]>;
  errorMessage?: string;
  current: string;
  mode: string;
  readOnly: boolean;
  updatedFrom?: string;
  dismissed?: string;
  manual: boolean;
  restartWhenIdle?: UpdateRestartWhenIdle;
  phase?: HostUpdatePhase;
  requestId?: string;
  initiator?: UpdateInitiator;
  confirmation?: UpdateConfirmationRequest;
  hostConfirmation?: UpdateHostConfirmation;
  outcome?: UpdateOutcome;
  progress?: number;
  moveFailed: boolean;
  githubUnreachable: boolean;
  replaces?: string;
}

export function initiatorIsThisDevice(initiator: UpdateInitiator, currentDeviceId?: string): boolean {
  return initiator.kind === 'remote' && initiator.deviceId !== undefined &&
    currentDeviceId !== undefined && currentDeviceId.length > 0 &&
    initiator.deviceId === currentDeviceId;
}

export function confirmationCanAnswer(conf: UpdateConfirmationRequest, currentDeviceId?: string): boolean {
  return initiatorIsThisDevice(conf.initiator, currentDeviceId);
}

const KNOWN_UPDATE_PHASES: Set<string> = new Set<string>([
  'off', 'idle', 'checking', 'available', 'moving', 'accepted', 'downloading', 'ready',
  'awaiting_confirmation', 'waiting_for_idle', 'awaiting_host_confirmation', 'restarting',
  'cancelled', 'failed',
]);

export function effectiveUpdatePhase(status: HostUpdateStatus): HostUpdatePhase {
  if (status.phase !== undefined && status.phase.length > 0) {
    if (!KNOWN_UPDATE_PHASES.has(status.phase)) {
      if (status.hostConfirmation !== undefined) return 'awaiting_host_confirmation';
      if (status.confirmation !== undefined) return 'awaiting_confirmation';
      if (status.restartWhenIdle !== undefined) return 'waiting_for_idle';
      return status.phase;
    }
    return status.phase;
  }
  if (status.stateKind === 'off') return 'off';
  if (status.hostConfirmation !== undefined) return 'awaiting_host_confirmation';
  if (status.confirmation !== undefined) return 'awaiting_confirmation';
  if (status.restartWhenIdle !== undefined) return 'waiting_for_idle';
  if (status.outcome !== undefined) {
    return status.outcome.kind === 'failed' ? 'failed' : 'cancelled';
  }
  if (status.stateKind === 'error') return 'failed';
  return status.stateKind;
}

export function updateTargetVersion(status: HostUpdateStatus): string | undefined {
  if (status.confirmation?.version !== undefined && status.confirmation.version.length > 0) {
    return status.confirmation.version;
  }
  if (status.hostConfirmation?.version !== undefined && status.hostConfirmation.version.length > 0) {
    return status.hostConfirmation.version;
  }
  const v = status.availableVersion ?? status.movingVersion ?? status.downloadingVersion ?? status.readyVersion;
  return v !== undefined && v.length > 0 ? v : undefined;
}

export function updateDownloadPercent(status: HostUpdateStatus): number | undefined {
  if (status.progress !== undefined) {
    return Math.min(100, Math.max(0, status.progress));
  }
  if (status.stateKind === 'downloading' && status.downloadingPercent !== undefined) {
    return Math.min(100, Math.max(0, status.downloadingPercent));
  }
  return undefined;
}

export function updateCanCancel(status: HostUpdateStatus, currentDeviceId?: string): boolean {
  if (status.stateKind === 'downloading') return true;
  if (status.confirmation !== undefined) {
    return confirmationCanAnswer(status.confirmation, currentDeviceId);
  }
  if (status.restartWhenIdle !== undefined) {
    if (status.initiator !== undefined && status.initiator.kind === 'remote') {
      return initiatorIsThisDevice(status.initiator, currentDeviceId);
    }
    return true;
  }
  return false;
}

// Single-host update tracker (HostUpdateTracker.swift)

export type UpdatePendingActionKind = 'downloading' | 'restarting' | 'confirming' | 'cancelling';

export interface UpdatePendingAction {
  kind: UpdatePendingActionKind;
  confirmAction?: UpdateConfirmationAction;
}

export interface UpdateRestartSession {
  fromVersion: string;
  targetVersion?: string;
  startedAt: number;
  sawDisconnect: boolean;
  requestId?: string;
}

export interface CompletedUpdateRecord {
  fromVersion: string;
  toVersion: string;
  completedAt: number;
}

export interface HostUpdateTrackerState {
  status?: HostUpdateStatus;
  pendingAction?: UpdatePendingAction;
  restartSession?: UpdateRestartSession;
  completedUpdate?: CompletedUpdateRecord;
}

export const DEFAULT_RESTART_TIMEOUT_MS: number = 300_000;
export const FLEET_RESTART_TIMEOUT_MS: number = 90_000;

export function emptyHostUpdateTracker(): HostUpdateTrackerState {
  return {};
}

export function trackerIsRestarting(tracker: HostUpdateTrackerState): boolean {
  return tracker.restartSession !== undefined ||
    (tracker.status !== undefined && effectiveUpdatePhase(tracker.status) === 'restarting');
}

export function trackerIsRestartTimedOut(
  tracker: HostUpdateTrackerState,
  nowMs: number = Date.now(),
  thresholdMs: number = DEFAULT_RESTART_TIMEOUT_MS,
): boolean {
  if (tracker.restartSession === undefined) return false;
  return nowMs - tracker.restartSession.startedAt >= thresholdMs;
}

function startRestartSession(
  existing: UpdateRestartSession | undefined,
  fromVersion: string,
  targetVersion: string | undefined,
  requestId: string | undefined,
  nowMs: number,
): UpdateRestartSession {
  if (existing !== undefined && existing.fromVersion === fromVersion) {
    return {
      fromVersion: existing.fromVersion,
      targetVersion: existing.targetVersion ?? targetVersion,
      startedAt: existing.startedAt,
      sawDisconnect: existing.sawDisconnect,
      requestId: existing.requestId ?? requestId,
    };
  }
  return {
    fromVersion,
    targetVersion,
    startedAt: nowMs,
    sawDisconnect: false,
    requestId,
  };
}

export function trackerBeginAction(
  tracker: HostUpdateTrackerState,
  action: UpdatePendingAction,
): HostUpdateTrackerState {
  return {
    status: tracker.status,
    pendingAction: action,
    restartSession: tracker.restartSession,
    completedUpdate: undefined,
  };
}

export function trackerFailAction(tracker: HostUpdateTrackerState): HostUpdateTrackerState {
  return {
    status: tracker.status,
    pendingAction: undefined,
    restartSession: tracker.restartSession,
    completedUpdate: tracker.completedUpdate,
  };
}

export function trackerApplyStatus(
  tracker: HostUpdateTrackerState,
  next: HostUpdateStatus,
  nowMs: number = Date.now(),
): HostUpdateTrackerState {
  const phase = effectiveUpdatePhase(next);
  if (phase === 'restarting') {
    return {
      status: next,
      pendingAction: undefined,
      restartSession: startRestartSession(
        tracker.restartSession,
        next.current,
        updateTargetVersion(next),
        next.requestId,
        nowMs,
      ),
      completedUpdate: undefined,
    };
  }
  const session = tracker.restartSession;
  if (session !== undefined) {
    if (next.current !== session.fromVersion || next.updatedFrom === session.fromVersion) {
      return {
        status: next,
        pendingAction: undefined,
        restartSession: undefined,
        completedUpdate: {
          fromVersion: session.fromVersion,
          toVersion: next.current,
          completedAt: nowMs,
        },
      };
    }
    if (phase !== 'accepted') {
      return {
        status: next,
        pendingAction: undefined,
        restartSession: undefined,
        completedUpdate: tracker.completedUpdate,
      };
    }
  }
  return {
    status: next,
    pendingAction: undefined,
    restartSession: tracker.restartSession,
    completedUpdate: tracker.completedUpdate,
  };
}

export function trackerFinishAction(
  tracker: HostUpdateTrackerState,
  returnedStatus: HostUpdateStatus | undefined,
  expectedRestart: boolean = false,
  nowMs: number = Date.now(),
): HostUpdateTrackerState {
  if (returnedStatus !== undefined) {
    return trackerApplyStatus(tracker, returnedStatus, nowMs);
  }
  if (expectedRestart && tracker.status !== undefined) {
    return {
      status: tracker.status,
      pendingAction: undefined,
      restartSession: startRestartSession(
        tracker.restartSession,
        tracker.status.current,
        updateTargetVersion(tracker.status),
        tracker.status.requestId,
        nowMs,
      ),
      completedUpdate: tracker.completedUpdate,
    };
  }
  return trackerFailAction(tracker);
}

export function trackerConnectionChanged(
  tracker: HostUpdateTrackerState,
  connected: boolean,
  nowMs: number = Date.now(),
): HostUpdateTrackerState {
  if (connected) return tracker;
  let restartSession = tracker.restartSession;
  if (restartSession !== undefined) {
    restartSession = {
      fromVersion: restartSession.fromVersion,
      targetVersion: restartSession.targetVersion,
      startedAt: restartSession.startedAt,
      sawDisconnect: true,
      requestId: restartSession.requestId,
    };
  } else if (tracker.status !== undefined && effectiveUpdatePhase(tracker.status) === 'restarting') {
    restartSession = {
      fromVersion: tracker.status.current,
      targetVersion: updateTargetVersion(tracker.status),
      startedAt: nowMs,
      sawDisconnect: true,
      requestId: tracker.status.requestId,
    };
  }
  return {
    status: tracker.status,
    pendingAction: undefined,
    restartSession,
    completedUpdate: tracker.completedUpdate,
  };
}

export function trackerReconcileAfterReconnect(
  tracker: HostUpdateTrackerState,
  detailsVersion: string | undefined,
  nextStatus: HostUpdateStatus | undefined,
  nowMs: number = Date.now(),
): HostUpdateTrackerState {
  if (nextStatus !== undefined) {
    return trackerApplyStatus(tracker, nextStatus, nowMs);
  }
  const session = tracker.restartSession;
  if (session === undefined || detailsVersion === undefined || detailsVersion.length === 0) {
    return tracker;
  }
  if (detailsVersion !== session.fromVersion) {
    const completedUpdate: CompletedUpdateRecord = {
      fromVersion: session.fromVersion,
      toVersion: detailsVersion,
      completedAt: nowMs,
    };
    let status = tracker.status;
    if (status === undefined || status.current === session.fromVersion || effectiveUpdatePhase(status) === 'restarting') {
      status = {
        stateKind: 'idle',
        current: detailsVersion,
        mode: status?.mode ?? 'install',
        readOnly: false,
        updatedFrom: session.fromVersion,
        manual: false,
        phase: 'idle',
        moveFailed: false,
        githubUnreachable: false,
      };
    }
    return {
      status,
      pendingAction: undefined,
      restartSession: undefined,
      completedUpdate,
    };
  }
  return tracker;
}

export function trackerDismissCompleted(tracker: HostUpdateTrackerState): HostUpdateTrackerState {
  return {
    status: tracker.status,
    pendingAction: tracker.pendingAction,
    restartSession: tracker.restartSession,
    completedUpdate: undefined,
  };
}

// Fleet update coordinator (FleetUpdateCoordinator.swift)

export type FleetUpdateStrategy = 'whenIdle' | 'now' | 'downloadOnly';

export type FleetHostPhase =
  | 'unknown'
  | 'checking'
  | 'upToDate'
  | 'available'
  | 'downloading'
  | 'ready'
  | 'awaitingConfirmation'
  | 'waitingForIdle'
  | 'awaitingHostConfirmation'
  | 'restarting'
  | 'updated'
  | 'failed'
  | 'skipped';

export type FleetHostSkipReason =
  | 'offline'
  | 'upToDate'
  | 'development'
  | 'packageManager'
  | 'linkOnly'
  | 'manualDaemon';

export type FleetOverallPhase = 'idle' | 'checking' | 'available' | 'running' | 'attention' | 'done';

export interface FleetHostInput {
  id: string;
  name: string;
  currentVersion: string;
  isConnected: boolean;
  supportsUpdates?: boolean;
  supportsDownloadOnly?: boolean;
  tracker: HostUpdateTrackerState;
  runningSessions: number;
  localError?: string;
  inBatch: boolean;
  batchSkipped: boolean;
}

export interface FleetHostSnapshot {
  id: string;
  name: string;
  currentVersion: string;
  targetVersion?: string;
  phase: FleetHostPhase;
  downloadPercent: number;
  skipReason?: FleetHostSkipReason;
  manualCommand?: string;
  busySessions: number;
  busyTerminals: number;
  unsavedFiles: number;
  confirmation?: UpdateConfirmationRequest;
  hostConfirmation?: UpdateHostConfirmation;
  restartTimedOut: boolean;
  error?: string;
  updatedFrom?: string;
  canTrigger: boolean;
  inPrimaryList: boolean;
  downloadOnlyUnsupported?: boolean;
}

export interface FleetUpdateSummary {
  hosts: FleetHostSnapshot[];
  primaryHosts: FleetHostSnapshot[];
  skippedHosts: FleetHostSnapshot[];
  highestTargetVersion?: string;
  overallPhase: FleetOverallPhase;
  progress: number;
  triggerableCount: number;
  activeCount: number;
  updatedCount: number;
  waitingIdleCount: number;
  attentionCount: number;
  failedCount: number;
}

function parseSemverTriplet(raw?: string): number[] | undefined {
  if (raw === undefined) return undefined;
  let text = raw.trim();
  if (text.length === 0) return undefined;
  if (text.startsWith('v') || text.startsWith('V')) text = text.slice(1);
  const dash = text.indexOf('-');
  const core = dash >= 0 ? text.slice(0, dash) : text;
  const parts = core.split('.');
  if (parts.length < 3) return undefined;
  const nums: number[] = [];
  for (let i = 0; i < 3; i++) {
    const n = Number(parts[i]);
    if (!Number.isInteger(n) || n < 0) return undefined;
    nums.push(n);
  }
  return nums;
}

export function compareSemver(lhs?: string, rhs?: string): number {
  const a = parseSemverTriplet(lhs);
  const b = parseSemverTriplet(rhs);
  if (a === undefined || b === undefined) return 0;
  if (a[0] !== b[0]) return a[0] - b[0];
  if (a[1] !== b[1]) return a[1] - b[1];
  return a[2] - b[2];
}

export function fleetAutoConfirmAction(
  confirmation: UpdateConfirmationRequest | undefined,
  strategy: FleetUpdateStrategy,
  inBatch: boolean,
): UpdateConfirmationAction | undefined {
  if (!inBatch || confirmation === undefined) return undefined;
  if (confirmation.busy.unsavedFiles > 0) return undefined;
  if (strategy === 'downloadOnly') return undefined;
  if (strategy === 'whenIdle') {
    return confirmation.choices.includes('whenIdle') ? 'whenIdle' : undefined;
  }
  return confirmation.choices.includes('now') ? 'now' : undefined;
}

export function deriveFleetHost(
  input: FleetHostInput,
  fleetLatestVersion?: string,
  nowMs: number = Date.now(),
  strategy: FleetUpdateStrategy = 'whenIdle',
): FleetHostSnapshot {
  const status = input.tracker.status;
  const current = status !== undefined && status.current.length > 0 ? status.current : input.currentVersion;
  const target = (status !== undefined ? updateTargetVersion(status) : undefined) ??
    input.tracker.restartSession?.targetVersion;

  if (trackerIsRestarting(input.tracker)) {
    return {
      id: input.id,
      name: input.name,
      currentVersion: current,
      targetVersion: target ?? fleetLatestVersion,
      phase: 'restarting',
      downloadPercent: 0,
      busySessions: input.runningSessions,
      busyTerminals: 0,
      unsavedFiles: 0,
      restartTimedOut: trackerIsRestartTimedOut(input.tracker, nowMs, FLEET_RESTART_TIMEOUT_MS),
      error: input.localError,
      canTrigger: false,
      inPrimaryList: true,
    };
  }

  if (input.tracker.completedUpdate !== undefined) {
    const done = input.tracker.completedUpdate;
    return {
      id: input.id,
      name: input.name,
      currentVersion: done.toVersion,
      targetVersion: done.toVersion,
      phase: 'updated',
      downloadPercent: 100,
      busySessions: input.runningSessions,
      busyTerminals: 0,
      unsavedFiles: 0,
      restartTimedOut: false,
      updatedFrom: done.fromVersion,
      canTrigger: false,
      inPrimaryList: true,
    };
  }

  if (!input.isConnected) {
    return {
      id: input.id,
      name: input.name,
      currentVersion: current,
      phase: 'skipped',
      downloadPercent: 0,
      skipReason: 'offline',
      busySessions: 0,
      busyTerminals: 0,
      unsavedFiles: 0,
      restartTimedOut: false,
      canTrigger: false,
      inPrimaryList: false,
    };
  }

  if (input.supportsUpdates === false) {
    const trails = fleetLatestVersion !== undefined && compareSemver(fleetLatestVersion, current) > 0;
    return {
      id: input.id,
      name: input.name,
      currentVersion: current,
      targetVersion: trails ? fleetLatestVersion : undefined,
      phase: trails ? 'skipped' : 'upToDate',
      downloadPercent: 0,
      skipReason: trails ? 'manualDaemon' : 'upToDate',
      manualCommand: trails ? `${YUYU_CLI} update` : undefined,
      busySessions: input.runningSessions,
      busyTerminals: 0,
      unsavedFiles: 0,
      restartTimedOut: false,
      canTrigger: false,
      inPrimaryList: false,
    };
  }

  if (status === undefined) {
    if (input.localError !== undefined && input.localError.length > 0) {
      const unsupported = strategy === 'downloadOnly' && input.supportsDownloadOnly !== true;
      return {
        id: input.id,
        name: input.name,
        currentVersion: current,
        targetVersion: target,
        phase: 'failed',
        downloadPercent: 0,
        busySessions: input.runningSessions,
        busyTerminals: 0,
        unsavedFiles: 0,
        restartTimedOut: false,
        error: input.localError,
        canTrigger: !unsupported,
        inPrimaryList: true,
        downloadOnlyUnsupported: unsupported,
      };
    }
    return {
      id: input.id,
      name: input.name,
      currentVersion: current,
      phase: 'unknown',
      downloadPercent: 0,
      busySessions: input.runningSessions,
      busyTerminals: 0,
      unsavedFiles: 0,
      restartTimedOut: false,
      canTrigger: false,
      inPrimaryList: false,
    };
  }

  if (status.stateKind === 'off') {
    return {
      id: input.id,
      name: input.name,
      currentVersion: current,
      phase: 'skipped',
      downloadPercent: 0,
      skipReason: status.offReason === 'development' ? 'development' : 'packageManager',
      busySessions: input.runningSessions,
      busyTerminals: 0,
      unsavedFiles: 0,
      restartTimedOut: false,
      canTrigger: false,
      inPrimaryList: false,
    };
  }

  if (status.mode === 'link') {
    const trails = target !== undefined && compareSemver(target, current) > 0;
    return {
      id: input.id,
      name: input.name,
      currentVersion: current,
      targetVersion: target,
      phase: trails ? 'skipped' : 'upToDate',
      downloadPercent: 0,
      skipReason: trails ? 'linkOnly' : 'upToDate',
      busySessions: input.runningSessions,
      busyTerminals: 0,
      unsavedFiles: 0,
      restartTimedOut: false,
      canTrigger: false,
      inPrimaryList: false,
    };
  }

  const phase = effectiveUpdatePhase(status);
  if (phase === 'awaiting_host_confirmation') {
    return {
      id: input.id,
      name: input.name,
      currentVersion: current,
      targetVersion: target,
      phase: 'awaitingHostConfirmation',
      downloadPercent: 0,
      busySessions: input.runningSessions,
      busyTerminals: 0,
      unsavedFiles: 0,
      hostConfirmation: status.hostConfirmation,
      restartTimedOut: false,
      canTrigger: false,
      inPrimaryList: true,
    };
  }
  if (phase === 'awaiting_confirmation') {
    const conf = status.confirmation;
    return {
      id: input.id,
      name: input.name,
      currentVersion: current,
      targetVersion: target,
      phase: 'awaitingConfirmation',
      downloadPercent: 0,
      busySessions: conf?.busy.sessions ?? input.runningSessions,
      busyTerminals: conf?.busy.terminals ?? 0,
      unsavedFiles: conf?.busy.unsavedFiles ?? 0,
      confirmation: conf,
      restartTimedOut: false,
      canTrigger: false,
      inPrimaryList: true,
    };
  }
  if (phase === 'waiting_for_idle') {
    return {
      id: input.id,
      name: input.name,
      currentVersion: current,
      targetVersion: target,
      phase: 'waitingForIdle',
      downloadPercent: 0,
      busySessions: status.restartWhenIdle?.sessions ?? input.runningSessions,
      busyTerminals: status.restartWhenIdle?.terminals ?? 0,
      unsavedFiles: 0,
      restartTimedOut: false,
      canTrigger: false,
      inPrimaryList: true,
    };
  }
  if (phase === 'accepted') {
    return {
      id: input.id,
      name: input.name,
      currentVersion: current,
      targetVersion: target,
      phase: 'downloading',
      downloadPercent: 0,
      busySessions: input.runningSessions,
      busyTerminals: 0,
      unsavedFiles: 0,
      restartTimedOut: false,
      canTrigger: false,
      inPrimaryList: true,
    };
  }

  if (status.stateKind === 'checking') {
    return {
      id: input.id,
      name: input.name,
      currentVersion: current,
      targetVersion: target,
      phase: 'checking',
      downloadPercent: 0,
      busySessions: input.runningSessions,
      busyTerminals: 0,
      unsavedFiles: 0,
      restartTimedOut: false,
      canTrigger: false,
      inPrimaryList: input.inBatch,
    };
  }
  if (status.stateKind === 'moving') {
    return {
      id: input.id,
      name: input.name,
      currentVersion: current,
      targetVersion: target,
      phase: 'downloading',
      downloadPercent: 15,
      busySessions: input.runningSessions,
      busyTerminals: 0,
      unsavedFiles: 0,
      restartTimedOut: false,
      canTrigger: false,
      inPrimaryList: true,
    };
  }
  if (status.stateKind === 'downloading') {
    const pct = Math.round(updateDownloadPercent(status) ?? 0);
    return {
      id: input.id,
      name: input.name,
      currentVersion: current,
      targetVersion: target,
      phase: 'downloading',
      downloadPercent: pct,
      busySessions: input.runningSessions,
      busyTerminals: 0,
      unsavedFiles: 0,
      restartTimedOut: false,
      canTrigger: false,
      inPrimaryList: true,
    };
  }
  if (status.stateKind === 'ready') {
    return {
      id: input.id,
      name: input.name,
      currentVersion: current,
      targetVersion: target,
      phase: input.batchSkipped ? 'skipped' : 'ready',
      downloadPercent: 100,
      busySessions: input.runningSessions,
      busyTerminals: 0,
      unsavedFiles: 0,
      restartTimedOut: false,
      error: input.localError,
      canTrigger: !input.batchSkipped && strategy !== 'downloadOnly',
      inPrimaryList: !input.batchSkipped,
      downloadOnlyUnsupported: false,
    };
  }
  if (status.stateKind === 'available') {
    if ((status.availableMode ?? 'install') !== 'install') {
      return {
        id: input.id,
        name: input.name,
        currentVersion: current,
        targetVersion: target,
        phase: 'skipped',
        downloadPercent: 0,
        skipReason: 'linkOnly',
        busySessions: input.runningSessions,
        busyTerminals: 0,
        unsavedFiles: 0,
        restartTimedOut: false,
        canTrigger: false,
        inPrimaryList: false,
      };
    }
    const unsupported = !input.batchSkipped && strategy === 'downloadOnly' &&
      (input.supportsDownloadOnly !== true || status.readOnly);
    return {
      id: input.id,
      name: input.name,
      currentVersion: current,
      targetVersion: target,
      phase: input.batchSkipped ? 'skipped' : 'available',
      downloadPercent: 0,
      busySessions: input.runningSessions,
      busyTerminals: 0,
      unsavedFiles: 0,
      restartTimedOut: false,
      error: input.localError,
      canTrigger: !input.batchSkipped && !unsupported,
      inPrimaryList: !input.batchSkipped,
      downloadOnlyUnsupported: unsupported,
    };
  }
  if (status.stateKind === 'error') {
    const msg = status.errorMessage !== undefined && status.errorMessage.length > 0
      ? status.errorMessage : input.localError;
    const unsupported = strategy === 'downloadOnly' &&
      (input.supportsDownloadOnly !== true || status.readOnly);
    return {
      id: input.id,
      name: input.name,
      currentVersion: current,
      targetVersion: target,
      phase: 'failed',
      downloadPercent: 0,
      busySessions: input.runningSessions,
      busyTerminals: 0,
      unsavedFiles: 0,
      restartTimedOut: false,
      error: msg,
      canTrigger: !unsupported,
      inPrimaryList: true,
      downloadOnlyUnsupported: unsupported,
    };
  }

  if (input.localError !== undefined && input.localError.length > 0) {
    const unsupported = strategy === 'downloadOnly' &&
      (input.supportsDownloadOnly !== true || status.readOnly);
    return {
      id: input.id,
      name: input.name,
      currentVersion: current,
      targetVersion: target,
      phase: 'failed',
      downloadPercent: 0,
      busySessions: input.runningSessions,
      busyTerminals: 0,
      unsavedFiles: 0,
      restartTimedOut: false,
      error: input.localError,
      canTrigger: !unsupported,
      inPrimaryList: true,
      downloadOnlyUnsupported: unsupported,
    };
  }

  return {
    id: input.id,
    name: input.name,
    currentVersion: current,
    phase: 'upToDate',
    downloadPercent: 0,
    skipReason: 'upToDate',
    busySessions: input.runningSessions,
    busyTerminals: 0,
    unsavedFiles: 0,
    restartTimedOut: false,
    canTrigger: false,
    inPrimaryList: false,
  };
}

export function summarizeFleetUpdates(
  inputs: FleetHostInput[],
  checkingAll: boolean,
  nowMs: number = Date.now(),
  strategy: FleetUpdateStrategy = 'whenIdle',
): FleetUpdateSummary {
  let latest: string | undefined = undefined;
  for (let i = 0; i < inputs.length; i++) {
    const item = inputs[i];
    const candidate = (item.tracker.status !== undefined ? updateTargetVersion(item.tracker.status) : undefined) ??
      item.tracker.status?.current ?? item.currentVersion;
    if (latest === undefined || compareSemver(candidate, latest) > 0) {
      latest = candidate;
    }
  }

  const hosts: FleetHostSnapshot[] = [];
  const primaryHosts: FleetHostSnapshot[] = [];
  const skippedHosts: FleetHostSnapshot[] = [];
  let highestTargetVersion: string | undefined = undefined;

  for (let i = 0; i < inputs.length; i++) {
    const snap = deriveFleetHost(inputs[i], latest, nowMs, strategy);
    hosts.push(snap);
    if (snap.inPrimaryList) primaryHosts.push(snap);
    else skippedHosts.push(snap);
    if (snap.targetVersion !== undefined &&
      (highestTargetVersion === undefined || compareSemver(snap.targetVersion, highestTargetVersion) > 0)) {
      highestTargetVersion = snap.targetVersion;
    }
  }

  let triggerableCount = 0;
  let activeCount = 0;
  let updatedCount = 0;
  let waitingIdleCount = 0;
  let attentionCount = 0;
  let failedCount = 0;
  let totalWeight = 0;

  for (let i = 0; i < primaryHosts.length; i++) {
    const h = primaryHosts[i];
    if (h.canTrigger) triggerableCount++;
    if (h.phase === 'downloading' || h.phase === 'restarting' || h.phase === 'checking') activeCount++;
    if (h.phase === 'updated') updatedCount++;
    if (h.phase === 'waitingForIdle') waitingIdleCount++;
    if (h.phase === 'awaitingConfirmation' || h.phase === 'awaitingHostConfirmation' || h.restartTimedOut) {
      attentionCount++;
    }
    if (h.phase === 'failed') failedCount++;

    if (h.phase === 'updated') totalWeight += 1.0;
    else if (h.phase === 'restarting') totalWeight += 0.92;
    else if (h.phase === 'ready' || h.phase === 'waitingForIdle' ||
      h.phase === 'awaitingConfirmation' || h.phase === 'awaitingHostConfirmation') totalWeight += 0.85;
    else if (h.phase === 'downloading') totalWeight += (h.downloadPercent / 100) * 0.8;
  }

  const progress = primaryHosts.length > 0 ? totalWeight / primaryHosts.length : 0;

  let overallPhase: FleetOverallPhase = 'idle';
  if (checkingAll) overallPhase = 'checking';
  else if (attentionCount > 0 || failedCount > 0) overallPhase = 'attention';
  else if (activeCount > 0 || waitingIdleCount > 0) overallPhase = 'running';
  else if (primaryHosts.length > 0 && updatedCount === primaryHosts.length) overallPhase = 'done';
  else if (triggerableCount > 0) overallPhase = 'available';

  return {
    hosts,
    primaryHosts,
    skippedHosts,
    highestTargetVersion,
    overallPhase,
    progress,
    triggerableCount,
    activeCount,
    updatedCount,
    waitingIdleCount,
    attentionCount,
    failedCount,
  };
}
