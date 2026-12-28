// Pure TypeScript wire parsers and RPC constants for same-account discovery approval in entry.
// Mirrors yuyu_kit/src/main/ets/protocol/Discovery.ts while keeping .ts files free of ArkTS
// package imports (required by hvigor ArkTS compiler rule 10605999).

import type {
  DiscoveryAnswerResult,
  DiscoveryClosedRequest,
  DiscoveryCloseReason,
  DiscoveryConfirmRequest,
  DiscoveryDeviceInfo,
  DiscoveryPairGroup,
  DiscoveryRequestEvent,
  DiscoveryTranscript,
} from '../../../../../yuyu_kit/src/main/ets/index';

export const REMOTE_DISCOVERY_EVENT = 'remote.discovery';
export const REMOTE_PENDING_DISCOVERY_METHOD = 'remote.pendingDiscovery';
export const REMOTE_ANSWER_DISCOVERY_METHOD = 'remote.answerDiscovery';
export const MAX_DISCOVERY_DEVICE_NAME_LENGTH = 64;

const SIX_DIGIT_CODE_RE = /^\d{6}$/;

function recordOf(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function nonEmptyText(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function optionalText(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function isPositiveInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function isPositiveTimestamp(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

function parseCloseReason(value: unknown): DiscoveryCloseReason | null {
  switch (value) {
    case 'added':
    case 'rejected':
    case 'cancelled':
    case 'expired':
    case 'stopped':
      return value;
    default:
      return null;
  }
}

function parseTranscript(value: unknown): DiscoveryTranscript | undefined | null {
  if (value === undefined || value === null) {
    return undefined;
  }
  const rec = recordOf(value);
  if (rec === null) {
    return null;
  }
  const hash = nonEmptyText(rec['hash']);
  const hostNonce = nonEmptyText(rec['hostNonce']);
  const deviceNonce = nonEmptyText(rec['deviceNonce']);
  if (hash === null || hostNonce === null || deviceNonce === null) {
    return null;
  }
  return { hash, hostNonce, deviceNonce };
}

function parsePairGroup(value: unknown): DiscoveryPairGroup | undefined | null {
  if (value === undefined || value === null) {
    return undefined;
  }
  const rec = recordOf(value);
  if (rec === null) {
    return null;
  }
  const id = nonEmptyText(rec['id']);
  const rawHosts = rec['hosts'];
  if (id === null || !Array.isArray(rawHosts) || rawHosts.length === 0) {
    return null;
  }
  const hosts: string[] = [];
  for (let i = 0; i < rawHosts.length; i++) {
    const host = nonEmptyText(rawHosts[i]);
    if (host === null) {
      return null;
    }
    hosts.push(host);
  }
  return { id, hosts };
}

function parseDeviceInfo(value: unknown): DiscoveryDeviceInfo | null {
  const rec = recordOf(value);
  if (rec === null) {
    return null;
  }
  const name = nonEmptyText(rec['name']);
  if (name === null || name.length > 256) {
    return null;
  }
  const rawKnown = rec['known'];
  if (rawKnown !== undefined && typeof rawKnown !== 'boolean') {
    return null;
  }
  return {
    name,
    model: optionalText(rec['model']),
    kind: optionalText(rec['kind']),
    platform: optionalText(rec['platform']),
    known: rawKnown === true,
  };
}

export function parseDiscoveryRequestEvent(raw: unknown): DiscoveryRequestEvent | null {
  const rec = recordOf(raw);
  if (rec === null) {
    return null;
  }
  const requestId = rec['requestId'];
  if (!isPositiveInt(requestId)) {
    return null;
  }
  const req = recordOf(rec['request']);
  if (req === null) {
    return null;
  }
  const state = req['state'];
  if (state === 'confirm') {
    const device = parseDeviceInfo(req['device']);
    const code = nonEmptyText(req['code']);
    const startedAt = req['startedAt'];
    const expiresAt = req['expiresAt'];
    const deviceConfirmed = req['deviceConfirmed'];
    if (
      device === null ||
      code === null ||
      !SIX_DIGIT_CODE_RE.test(code) ||
      !isPositiveTimestamp(startedAt) ||
      !isPositiveTimestamp(expiresAt) ||
      typeof deviceConfirmed !== 'boolean'
    ) {
      return null;
    }
    const transcript = parseTranscript(req['transcript']);
    if (transcript === null) {
      return null;
    }
    const group = parsePairGroup(req['group']);
    if (group === null) {
      return null;
    }
    const confirm: DiscoveryConfirmRequest = {
      state: 'confirm',
      device,
      code,
      startedAt,
      expiresAt,
      deviceConfirmed,
    };
    const remainingMs = req['remainingMs'];
    if (typeof remainingMs === 'number' && Number.isFinite(remainingMs) && remainingMs >= 0) {
      confirm.remainingMs = remainingMs;
    }
    if (transcript !== undefined) {
      confirm.transcript = transcript;
    }
    if (group !== undefined) {
      confirm.group = group;
    }
    return { requestId, request: confirm };
  }
  if (state === 'closed') {
    const reason = parseCloseReason(req['reason']);
    if (reason === null) {
      return null;
    }
    const rawAnsweredOn = req['answeredOn'];
    if (rawAnsweredOn !== undefined && rawAnsweredOn !== null && typeof rawAnsweredOn !== 'string') {
      return null;
    }
    const closed: DiscoveryClosedRequest = { state: 'closed', reason };
    if (typeof rawAnsweredOn === 'string' && rawAnsweredOn.length > 0) {
      closed.answeredOn = rawAnsweredOn;
    }
    return { requestId, request: closed };
  }
  return null;
}

export function parsePendingDiscoveryResult(raw: unknown): DiscoveryRequestEvent | null {
  if (raw === null || raw === undefined) {
    return null;
  }
  return parseDiscoveryRequestEvent(raw);
}

export function parseAnswerDiscoveryResult(raw: unknown): DiscoveryAnswerResult {
  if (raw === null || raw === undefined) {
    return 'counted';
  }
  if (raw === 'gone') {
    return 'gone';
  }
  throw new Error('Invalid remote.answerDiscovery response');
}
