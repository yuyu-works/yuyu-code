// The encrypted channel carries lane control as JSON and stream payloads as raw bytes.
import { utf8Encode } from '../crypto/BaseEncoding';

export const DATA_LANE_FEATURE = 'data-lane';
export const COMPUTER_LIVE_FEATURE = 'computer-live-v1';
export const DATA_LANE_IDLE_MS = 60_000;
export const DEFAULT_STREAM_WINDOW_BYTES = 512 * 1024;
export const MAX_STREAM_WINDOW_BYTES = 2 * 1024 * 1024;
export const LANE_CREDIT_THRESHOLD = 0.25;
export const MAX_LANE_STREAMS = 128;
export const MAX_LANE_META_BYTES = 16 * 1024;

export type CoreLaneService = 'forward' | 'inbox' | 'ports' | 'sync' | 'file-transfer' | 'computer-live';
export type LaneTarget =
  | { kind: 'plugin'; pluginId: string; channel: string }
  | { kind: 'core'; service: CoreLaneService };

export interface LaneError {
  code: string;
  message: string;
  dataReason?: string;
}

export class LaneRequestError extends Error {
  readonly code: string;
  readonly dataReason?: string;

  constructor(error: LaneError) {
    super(error.message);
    this.name = 'LaneRequestError';
    this.code = error.code;
    this.dataReason = error.dataReason;
  }
}

export interface LaneOpen {
  type: 'lane.open';
  stream: number;
  target: LaneTarget;
  initWindow: number;
  meta?: Record<string, unknown>;
}

export type DataLaneControlMessage =
  | LaneOpen
  | { type: 'lane.ack'; stream: number; ok: true; initWindow: number }
  | { type: 'lane.ack'; stream: number; ok: false; error?: LaneError }
  | { type: 'lane.credit'; stream: number; addBytes: number }
  | { type: 'stream.end'; stream: number }
  | { type: 'stream.cancel'; stream: number; error?: LaneError };

const ERROR_CODES: Set<string> = new Set([
  'invalid_params', 'unknown_method', 'unsupported', 'not_found', 'busy', 'restricted',
  'forbidden', 'terminal_not_allowed', 'agent_unavailable', 'auth_required', 'agent_error',
  'git_error', 'conflict', 'host_restarted', 'window_revoked', 'unavailable', 'host_offline',
  'timeout', 'internal', 'audio_unsupported', 'audio_denied', 'audio_failed',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === null || proto === Object.prototype;
}

export function isLaneStreamId(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 0xffffffff;
}

export function isValidLaneWindow(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= MAX_STREAM_WINDOW_BYTES;
}

function laneTarget(value: unknown): LaneTarget | null {
  if (!isRecord(value)) return null;
  if (value.kind === 'core') {
    const service = value.service;
    if (service === 'forward' || service === 'inbox' || service === 'ports' ||
      service === 'sync' || service === 'file-transfer' || service === 'computer-live') {
      return { kind: 'core', service };
    }
  } else if (value.kind === 'plugin') {
    const id = value.pluginId;
    const channel = value.channel;
    if (typeof id !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(id) || id.includes('..')) return null;
    if (typeof channel !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,63}$/.test(channel) ||
      channel.includes('..') || channel.endsWith('/')) return null;
    return { kind: 'plugin', pluginId: id, channel };
  }
  return null;
}

function laneMeta(value: unknown): Record<string, unknown> | null {
  if (!isRecord(value)) return null;
  try {
    const json = JSON.stringify(value);
    if (json === undefined || json.length > MAX_LANE_META_BYTES || utf8Encode(json).length > MAX_LANE_META_BYTES) {
      return null;
    }
    // Snapshot metadata before sending so the caller cannot change it after validation.
    const meta: unknown = JSON.parse(json);
    if (!isRecord(meta)) return null;
    const clean: Record<string, unknown> = {};
    for (const key of Object.keys(meta)) {
      if (key !== '__proto__' && key !== 'prototype' && key !== 'constructor') clean[key] = meta[key];
    }
    return clean;
  } catch {
    return null;
  }
}

export function parseLaneError(value: unknown): LaneError | null {
  if (!isRecord(value) || typeof value.code !== 'string' || !ERROR_CODES.has(value.code) ||
    typeof value.message !== 'string' || value.message.length > 1024) return null;
  let dataReason: string | undefined;
  if (isRecord(value.data) && typeof value.data.reason === 'string' && value.data.reason.length <= 128) {
    dataReason = value.data.reason;
  }
  return dataReason !== undefined
    ? { code: value.code, message: value.message, dataReason }
    : { code: value.code, message: value.message };
}

export function laneOpenId(value: unknown): number | undefined {
  if (isRecord(value) && value.type === 'lane.open' && isLaneStreamId(value.stream)) return value.stream;
  return undefined;
}

export function parseDataLaneMessage(value: unknown): DataLaneControlMessage | null {
  if (!isRecord(value) || !isLaneStreamId(value.stream)) return null;
  const stream = value.stream;
  switch (value.type) {
    case 'lane.open': {
      const target = laneTarget(value.target);
      if (!target || !isValidLaneWindow(value.initWindow)) return null;
      const open: LaneOpen = { type: 'lane.open', stream, target, initWindow: value.initWindow };
      if (value.meta !== undefined) {
        const meta = laneMeta(value.meta);
        if (!meta) return null;
        open.meta = meta;
      }
      return open;
    }
    case 'lane.ack': {
      if (value.ok === true) {
        if (!isValidLaneWindow(value.initWindow) || value.error !== undefined) return null;
        return { type: 'lane.ack', stream, ok: true, initWindow: value.initWindow };
      }
      if (value.ok !== false || value.initWindow !== undefined) return null;
      if (value.error === undefined) return { type: 'lane.ack', stream, ok: false };
      const error = parseLaneError(value.error);
      return error ? { type: 'lane.ack', stream, ok: false, error } : null;
    }
    case 'lane.credit':
      return isValidLaneWindow(value.addBytes) ? { type: 'lane.credit', stream, addBytes: value.addBytes } : null;
    case 'stream.end':
      return { type: 'stream.end', stream };
    case 'stream.cancel': {
      if (value.error === undefined) return { type: 'stream.cancel', stream };
      const error = parseLaneError(value.error);
      return error ? { type: 'stream.cancel', stream, error } : null;
    }
    default:
      return null;
  }
}
