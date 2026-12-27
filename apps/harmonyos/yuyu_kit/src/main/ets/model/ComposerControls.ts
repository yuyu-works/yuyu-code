import type { PermissionRequest, QueuedMessage, SessionStatus, ThreadEntry } from './DomainModels';
import { effectiveRunningSendMode } from './ComposerPreferences';
import type { RunningSendMode } from './ComposerPreferences';
import { isQueuedMessageSendable } from './ComposerQueueState';

export type ComposerAction = 'deny' | 'queue' | 'steer' | 'sendQueued' | 'stop' | 'send';

export interface ComposerControls {
  action: ComposerAction;
  enabled: boolean;
  separateStop: boolean;
  stopEnabled: boolean;
  item?: QueuedMessage;
}

export function waitingPermissionRequest(entries: ThreadEntry[]): PermissionRequest | undefined {
  return entries.find((entry: ThreadEntry): boolean => entry.permission !== undefined &&
    entry.permission.resolvedOptionId === undefined && entry.permission.options.some((option): boolean => option.tone === 'danger'))?.permission;
}

export function waitingPermission(entries: ThreadEntry[]): boolean {
  return waitingPermissionRequest(entries) !== undefined;
}

export function composerControls(
  status: SessionStatus,
  waiting: boolean,
  hasDraft: boolean,
  canSend: boolean,
  online: boolean,
  queue: QueuedMessage[],
  paused: boolean,
  sending: boolean,
  runningSendMode: RunningSendMode = 'queue',
  supportsSteering: boolean = false,
  waitingBackground: boolean = false,
): ComposerControls {
  const activelyRunning = (status === 'running' && !waitingBackground) || status === 'awaiting_permission';
  const draftReady = hasDraft && canSend;
  if (waiting && draftReady && online) {
    return { action: 'deny', enabled: true, separateStop: activelyRunning, stopEnabled: activelyRunning };
  }
  if (activelyRunning && draftReady) {
    const mode = effectiveRunningSendMode(runningSendMode, supportsSteering);
    return {
      action: mode === 'steer' && online ? 'steer' : 'queue',
      enabled: true,
      separateStop: true,
      stopEnabled: online,
    };
  }
  if (status === 'running' && !waitingBackground && !waiting && !hasDraft && !paused && online) {
    const head = queue.find((item: QueuedMessage): boolean => isQueuedMessageSendable(item));
    if (head !== undefined) {
      return { action: 'sendQueued', enabled: !sending, separateStop: true, stopEnabled: true, item: head };
    }
  }
  if (activelyRunning) {
    return { action: 'stop', enabled: online, separateStop: false, stopEnabled: online };
  }
  return { action: 'send', enabled: draftReady, separateStop: false, stopEnabled: false };
}
