// Account discovery pairing verification codes (single-host and multi-host batch)
// and remote discovery approval protocol models, parsers, and RPC helpers.

import { concatBytes, decodeBase64Url, encodeBase64Url, utf8Encode } from '../crypto/BaseEncoding';
import { currentCryptoPrimitives } from '../crypto/Primitives';

export const DISCOVER_PROLOGUE: Uint8Array = utf8Encode('kettu-channel/1 discover');
const CODE_CONTEXT: Uint8Array = utf8Encode('kettu-pair-code/1');
const GROUP_CODE_CONTEXT: Uint8Array = utf8Encode('kettu-pair-code-group/1');

export const REMOTE_DISCOVERY_EVENT: string = 'remote.discovery';
export const REMOTE_PENDING_DISCOVERY_METHOD: string = 'remote.pendingDiscovery';
export const REMOTE_ANSWER_DISCOVERY_METHOD: string = 'remote.answerDiscovery';
export const MAX_DISCOVERY_DEVICE_NAME_LENGTH: number = 64;

const SIX_DIGIT_CODE_RE: RegExp = /^\d{6}$/;

export interface GroupCodePart {
  relayId: string;
  hash: Uint8Array;
  hostNonce: Uint8Array;
  deviceNonce: Uint8Array;
}

export interface DiscoveryDeviceInfo {
  name: string;
  model: string;
  kind: string;
  platform: string;
  known: boolean;
}

export interface DiscoveryTranscript {
  hash: string;
  hostNonce: string;
  deviceNonce: string;
}

export interface DiscoveryPairGroup {
  id: string;
  hosts: string[];
}

export type DiscoveryCloseReason = 'added' | 'rejected' | 'cancelled' | 'expired' | 'stopped';

export interface DiscoveryConfirmRequest {
  state: 'confirm';
  device: DiscoveryDeviceInfo;
  code: string;
  startedAt: number;
  expiresAt: number;
  /** How long it had left when the computer sent it, for a reader whose clock is not its own. */
  remainingMs?: number;
  deviceConfirmed: boolean;
  transcript?: DiscoveryTranscript;
  group?: DiscoveryPairGroup;
}

/**
 * When a request that came at `arrivedMs` ends by this phone's clock: from the time it had left, or
 * by the computer's own time from a computer that does not say.
 */
export function discoveryEndsAt(request: DiscoveryConfirmRequest, arrivedMs: number): number {
  if (request.remainingMs === undefined) {
    return request.expiresAt;
  }
  return arrivedMs + Math.min(request.remainingMs, Math.max(0, request.expiresAt - request.startedAt));
}

export interface DiscoveryClosedRequest {
  state: 'closed';
  reason: DiscoveryCloseReason;
  answeredOn?: string;
}

export type DiscoveryRequestState = DiscoveryConfirmRequest | DiscoveryClosedRequest;

export interface DiscoveryRequestEvent {
  requestId: number;
  request: DiscoveryRequestState;
}

export interface DiscoveryAnswerParams {
  requestId: number;
  add: boolean;
  name: string;
}

export type DiscoveryAnswerResult = 'counted' | 'gone';

export interface DiscoveryRpcRequest {
  type: 'request';
  id: number;
  method: string;
  params: Record<string, unknown> | null;
}

export type DiscoveryRpcInvoker = (
  method: string,
  params: Record<string, unknown> | null,
) => Promise<unknown>;

export interface GroupTranscriptInput {
  relayId: string;
  transcript: DiscoveryTranscript;
}

export async function pairCommit(nonce: Uint8Array): Promise<string> {
  const digest = await currentCryptoPrimitives().sha256(nonce);
  return encodeBase64Url(digest);
}

async function sixDigits(parts: ReadonlyArray<Uint8Array>): Promise<string> {
  const digest = await currentCryptoPrimitives().sha256(concatBytes(parts));
  const value = new DataView(digest.buffer, digest.byteOffset, 4).getUint32(0, false);
  return String(value % 1_000_000).padStart(6, '0');
}

export async function pairCode(
  handshakeHash: Uint8Array,
  hostNonce: Uint8Array,
  deviceNonce: Uint8Array
): Promise<string> {
  return sixDigits([CODE_CONTEXT, handshakeHash, hostNonce, deviceNonce]);
}

export async function groupPairCode(parts: ReadonlyArray<GroupCodePart>): Promise<string> {
  const chunks: Uint8Array[] = [GROUP_CODE_CONTEXT];
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    chunks.push(utf8Encode(part.relayId));
    chunks.push(part.hash);
    chunks.push(part.hostNonce);
    chunks.push(part.deviceNonce);
  }
  return sixDigits(chunks);
}

/**
 * Computes the shared 6-digit verification code for a multi-host PairGroup from base64url
 * transcripts. When `order` is provided, every relay ID in `order` must be present and is
 * hashed strictly in that order. Returns null if any host is missing or any transcript field
 * is not a valid 32-byte base64url value.
 */
export async function groupCodeOf(
  parts: ReadonlyArray<GroupTranscriptInput>,
  order?: ReadonlyArray<string>,
): Promise<string | null> {
  const ordered: GroupTranscriptInput[] = [];
  if (order !== undefined) {
    if (order.length === 0) {
      return null;
    }
    const byId: Map<string, GroupTranscriptInput> = new Map();
    for (let i = 0; i < parts.length; i++) {
      byId.set(parts[i].relayId, parts[i]);
    }
    for (let i = 0; i < order.length; i++) {
      const match = byId.get(order[i]);
      if (match === undefined) {
        return null;
      }
      ordered.push(match);
    }
  } else {
    if (parts.length === 0) {
      return null;
    }
    for (let i = 0; i < parts.length; i++) {
      ordered.push(parts[i]);
    }
  }

  const decoded: GroupCodePart[] = [];
  for (let i = 0; i < ordered.length; i++) {
    const entry = ordered[i];
    const hash = decodeBase64Url(entry.transcript.hash);
    const hostNonce = decodeBase64Url(entry.transcript.hostNonce);
    const deviceNonce = decodeBase64Url(entry.transcript.deviceNonce);
    if (
      hash === null || hash.length !== 32 ||
      hostNonce === null || hostNonce.length !== 32 ||
      deviceNonce === null || deviceNonce.length !== 32
    ) {
      return null;
    }
    decoded.push({
      relayId: entry.relayId,
      hash,
      hostNonce,
      deviceNonce,
    });
  }
  return groupPairCode(decoded);
}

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

/** Parses a `DiscoveryRequestEvent` payload from either a live event or `remote.pendingDiscovery`. */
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

function unwrapDiscoveryEnvelope(raw: unknown): Record<string, unknown> | null {
  const rec = recordOf(raw);
  if (rec === null) {
    return null;
  }
  if (rec['type'] === REMOTE_DISCOVERY_EVENT) {
    return rec;
  }
  if (rec['type'] === 'event') {
    const inner = recordOf(rec['event']);
    if (inner !== null && inner['type'] === REMOTE_DISCOVERY_EVENT) {
      return inner;
    }
  }
  return null;
}

/** Returns true when a raw host channel frame is a `remote.discovery` event envelope. */
export function isDiscoveryEventMessage(raw: unknown): boolean {
  return unwrapDiscoveryEnvelope(raw) !== null;
}

/** Parses an incoming `remote.discovery` HostAdmin event (direct or wrapped in `{ type: "event" }`). */
export function parseDiscoveryEventMessage(raw: unknown): DiscoveryRequestEvent | null {
  const envelope = unwrapDiscoveryEnvelope(raw);
  if (envelope === null) {
    return null;
  }
  return parseDiscoveryRequestEvent(envelope['event']);
}

/** Parses the RPC result of `remote.pendingDiscovery` (`DiscoveryRequestEvent | null`). */
export function parsePendingDiscoveryResult(raw: unknown): DiscoveryRequestEvent | null {
  if (raw === null || raw === undefined) {
    return null;
  }
  return parseDiscoveryRequestEvent(raw);
}

/** Parses the RPC result of `remote.answerDiscovery` (`null` when counted, `"gone"` when already closed). */
export function parseAnswerDiscoveryResult(raw: unknown): DiscoveryAnswerResult {
  if (raw === null || raw === undefined) {
    return 'counted';
  }
  if (raw === 'gone') {
    return 'gone';
  }
  throw new Error('Invalid remote.answerDiscovery response');
}

/** Formats a 6-digit verification code as `XXX XXX` for display. */
export function formatDiscoveryCode(code: string): string {
  const trimmed = code.trim();
  if (trimmed.length === 6) {
    return `${trimmed.slice(0, 3)} ${trimmed.slice(3)}`;
  }
  return trimmed;
}

/** Trims and caps an edited device name to 64 characters, falling back to the reported device name. */
export function sanitizeDiscoveryDeviceName(name: string, fallback: string): string {
  const trimmed = name.trim();
  if (trimmed.length > 0) {
    return trimmed.slice(0, MAX_DISCOVERY_DEVICE_NAME_LENGTH);
  }
  return fallback.trim().slice(0, MAX_DISCOVERY_DEVICE_NAME_LENGTH);
}

/** Builds a JSON-RPC request frame for `remote.pendingDiscovery`. */
export function buildPendingDiscoveryRequest(id: number): DiscoveryRpcRequest {
  if (!isPositiveInt(id)) {
    throw new Error('Invalid RPC request id');
  }
  return {
    type: 'request',
    id,
    method: REMOTE_PENDING_DISCOVERY_METHOD,
    params: null,
  };
}

/** Builds a JSON-RPC request frame for `remote.answerDiscovery`. */
export function buildAnswerDiscoveryRequest(
  id: number,
  requestId: number,
  add: boolean,
  name: string,
): DiscoveryRpcRequest {
  if (!isPositiveInt(id) || !isPositiveInt(requestId)) {
    throw new Error('Invalid discovery request id');
  }
  const cleanName = name.trim().slice(0, MAX_DISCOVERY_DEVICE_NAME_LENGTH);
  return {
    type: 'request',
    id,
    method: REMOTE_ANSWER_DISCOVERY_METHOD,
    params: {
      requestId,
      add,
      name: cleanName,
    },
  };
}

/** Invokes `remote.pendingDiscovery` over an admin RPC channel and returns the parsed pending event or null. */
export async function fetchPendingDiscovery(
  invoke: DiscoveryRpcInvoker,
): Promise<DiscoveryRequestEvent | null> {
  const result = await invoke(REMOTE_PENDING_DISCOVERY_METHOD, null);
  return parsePendingDiscoveryResult(result);
}

/** Invokes `remote.answerDiscovery` over an admin RPC channel and returns `'counted'` or `'gone'`. */
export async function submitDiscoveryAnswer(
  invoke: DiscoveryRpcInvoker,
  requestId: number,
  add: boolean,
  name: string,
): Promise<DiscoveryAnswerResult> {
  if (!isPositiveInt(requestId)) {
    throw new Error('Invalid discovery request id');
  }
  const cleanName = name.trim().slice(0, MAX_DISCOVERY_DEVICE_NAME_LENGTH);
  const result = await invoke(REMOTE_ANSWER_DISCOVERY_METHOD, {
    requestId,
    add,
    name: cleanName,
  });
  return parseAnswerDiscoveryResult(result);
}
