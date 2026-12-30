import type { SessionError, SessionOrigin, SessionStatus } from './DomainModels';

export interface SessionStartFailureInput {
  status?: SessionStatus;
  origin?: SessionOrigin;
  isBotWork: boolean;
  error?: SessionError;
  isOnline: boolean;
  isArchived: boolean;
  worktreeUnreadable: boolean;
  agentRemoved: boolean;
}

export interface SessionStartFailureNone {
  kind: 'none';
}

export interface SessionStartFailureAuthRequired {
  kind: 'auth_required';
}

export interface SessionStartFailureFailed {
  kind: 'failed';
  message: string;
  usesFallbackMessage: boolean;
  detail?: string;
  showRetry: boolean;
  showStartOver: boolean;
}

export type SessionStartFailureState =
  | SessionStartFailureNone
  | SessionStartFailureAuthRequired
  | SessionStartFailureFailed;

/**
 * Decides which trailing startup-failure card (and which recovery buttons) a regular session shows.
 * Bot work and subagent sessions keep their existing paths without duplicating cards.
 */
export function resolveSessionStartFailure(input: SessionStartFailureInput): SessionStartFailureState {
  if (input.origin === 'subagent' || input.origin === 'bot_work' || input.isBotWork) {
    return { kind: 'none' };
  }
  if (input.status === 'auth_required') {
    return { kind: 'auth_required' };
  }
  if (input.status !== 'failed') {
    return { kind: 'none' };
  }
  const message = (input.error?.message ?? '').trim();
  const rawDetail = (input.error?.detail ?? '').trim();
  const detail = rawDetail.length > 0 ? rawDetail : undefined;
  const canAct = input.isOnline && !input.isArchived && !input.worktreeUnreadable && !input.agentRemoved;
  return {
    kind: 'failed',
    message,
    usesFallbackMessage: message.length === 0,
    detail,
    showRetry: canAct,
    showStartOver: canAct && input.error?.canStartOver === true,
  };
}

export function sessionStartFailureDetail(state: SessionStartFailureState): string {
  return state.kind === 'failed' ? (state.detail ?? '') : '';
}

export function sessionStartFailureShowStartOver(state: SessionStartFailureState): boolean {
  return state.kind === 'failed' && state.showStartOver;
}
