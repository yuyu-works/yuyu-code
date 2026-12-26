import {
  confirmationCanAnswer, effectiveUpdatePhase, fleetAutoConfirmAction, initiatorIsThisDevice, updateTargetVersion,
} from '../../../../../yuyu_kit/src/main/ets/index';
import type {
  FleetUpdateStrategy, HostUpdateStatus, UpdateConfirmationAction,
} from '../../../../../yuyu_kit/src/main/ets/index';

// One host in a batch. Only the response to our own call can supply the request ID.
export interface UpdateBatchItem {
  version: string;
  strategy: FleetUpdateStrategy;
  device: string;
  current: () => boolean;
  requestId?: string;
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
  return phase === 'accepted' || phase === 'downloading' || phase === 'moving' || phase === 'ready' ||
    phase === 'awaiting_confirmation';
}

export function batchAnswer(item: UpdateBatchItem, status: HostUpdateStatus): UpdateConfirmationAction | undefined {
  const question = status.confirmation;
  if (!question || question.requestId !== item.requestId || !confirmationCanAnswer(question, item.device) ||
    effectiveUpdatePhase(status) !== 'awaiting_confirmation') return undefined;
  return fleetAutoConfirmAction(question, item.strategy, true);
}
