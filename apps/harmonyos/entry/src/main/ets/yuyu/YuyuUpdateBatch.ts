import {
  confirmationCanAnswer, effectiveUpdatePhase, fleetAutoConfirmAction, initiatorIsThisDevice, updateTargetVersion,
} from '../../../../../yuyu_kit/src/main/ets/index';
import type {
  CompletedUpdateRecord, FleetUpdateStrategy, HostUpdateStatus, UpdateConfirmationAction,
} from '../../../../../yuyu_kit/src/main/ets/index';

// One host in a batch. Only the response to our own call can supply the request ID.
export interface UpdateBatchItem {
  hostId: string;
  action: 'download' | 'downloadOnly' | 'restart';
  version: string;
  strategy: FleetUpdateStrategy;
  device: string;
  current: () => boolean;
  requestId?: string;
}

export function supportedFleetStrategy(strategy: FleetUpdateStrategy): boolean {
  return strategy === 'whenIdle' || strategy === 'now' || strategy === 'downloadOnly';
}

// The computer dismisses a ready or available version before an installation notice.
export function matchesCompletedUpdate(status?: HostUpdateStatus, notice?: CompletedUpdateRecord): boolean {
  return status !== undefined && notice !== undefined && status.stateKind !== 'ready' && status.stateKind !== 'available' &&
    status.current === notice.toVersion && status.updatedFrom === notice.fromVersion;
}

export function sameUpdateBatch(shown: UpdateBatchItem[], latest: UpdateBatchItem[]): boolean {
  if (shown.length !== latest.length) return false;
  return shown.every((item: UpdateBatchItem, index: number): boolean => {
    const next = latest[index];
    return item.hostId === next.hostId && item.device === next.device && item.version === next.version &&
      item.action === next.action && item.strategy === next.strategy && item.current();
  });
}

export function canStartUpdate(
  status: HostUpdateStatus | undefined,
  action: 'download' | 'downloadOnly' | 'restart',
  supportsDownloadOnly: boolean = false,
): boolean {
  if (!status || status.mode === 'link') return false;
  const phase = effectiveUpdatePhase(status);
  if (phase !== 'ready' && phase !== 'available' && phase !== 'failed' && phase !== 'cancelled') return false;
  if (action === 'restart') return status.stateKind === 'ready';
  if (action === 'downloadOnly') {
    if (!supportsDownloadOnly || status.readOnly) return false;
    return status.stateKind === 'error' ||
      (status.stateKind === 'available' && (status.availableMode ?? 'install') === 'install');
  }
  return status.stateKind === 'error' || (status.stateKind === 'available' && (status.availableMode ?? 'install') === 'install');
}

export function sameUpdateTarget(shown?: HostUpdateStatus, latest?: HostUpdateStatus): boolean {
  return shown !== undefined && latest !== undefined && shown.requestId === latest.requestId &&
    shown.stateKind === latest.stateKind && effectiveUpdatePhase(shown) === effectiveUpdatePhase(latest) &&
    shown.mode === latest.mode && shown.availableMode === latest.availableMode &&
    updateTargetVersion(shown) === updateTargetVersion(latest);
}

export function acceptedUpdate(item: UpdateBatchItem, status?: HostUpdateStatus): string | undefined {
  if (!status?.requestId || !status.initiator || !initiatorIsThisDevice(status.initiator, item.device) ||
    updateTargetVersion(status) !== item.version || !item.current()) return undefined;
  return status.requestId;
}

export function continuesUpdate(item: UpdateBatchItem, status: HostUpdateStatus): boolean {
  if (!item.current() || item.requestId !== status.requestId || status.outcome ||
    (status.initiator && !initiatorIsThisDevice(status.initiator, item.device)) ||
    updateTargetVersion(status) !== item.version) return false;
  const phase = effectiveUpdatePhase(status);
  if (item.strategy === 'downloadOnly' && phase === 'ready') return false;
  return phase === 'accepted' || phase === 'downloading' || phase === 'moving' || phase === 'ready' ||
    phase === 'awaiting_confirmation';
}

export function batchAnswer(item: UpdateBatchItem, status: HostUpdateStatus): UpdateConfirmationAction | undefined {
  const question = status.confirmation;
  if (!question || question.requestId !== item.requestId || !confirmationCanAnswer(question, item.device) ||
    effectiveUpdatePhase(status) !== 'awaiting_confirmation') return undefined;
  return fleetAutoConfirmAction(question, item.strategy, true);
}

/** Shown between the computer accepting an update and the first phase it reports. */
export function updateProcessingText(language: string): string {
  return language === 'zh-CN' ? '处理中…' : 'Processing…';
}

/** Shown when a computer has not come back after the time an update usually takes. */
export function updateCheckComputerText(language: string): string {
  return language === 'zh-CN' ? '更新可能还没装好，去电脑上看看。' : 'The update may still be installing. Check the computer.';
}

/** Shown on a computer row when fleet download-only is selected for a host that cannot stage downloads. */
export function downloadOnlyUnsupportedText(language: string): string {
  return language === 'zh-CN' ? '不支持仅下载' : "Doesn't support download only";
}
