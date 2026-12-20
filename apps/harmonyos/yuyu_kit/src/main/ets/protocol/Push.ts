// End-to-end encrypted push envelopes, collapse tags, and push gateway request validation.

import {
  concatBytes,
  decodeBase64Url,
  encodeBase64Url,
  utf8Encode,
} from '../crypto/BaseEncoding';
import { currentCryptoPrimitives } from '../crypto/Primitives';
import type { X25519KeyPair } from '../crypto/Primitives';
import { YUYU_PUSH } from '../yuyu/YuyuBrand';

export const PUSH_URL = YUYU_PUSH;
export const PUSH_PATH = '/v1/push';
export const REQUEST_CONTEXT = 'kettu-push-request/1';
export const SEAL_CONTEXT = 'kettu-push-seal/1';
export const CONTENT_CONTEXT = 'kettu-push-content/1';
export const TAG_CONTEXT = 'kettu-push-tag/1';

const SEAL_VERSION = 1;
const KEY_BYTES = 32;
const SIGNATURE_BYTES = 64;
const TAG_BYTES = 16;
const NONCE_BYTES = 12;
const MAX_SEALED = 3000;
const MAX_PUSH_BODY = 8192;
const MIN_ALERT_TTL_S = 60;
const MAX_ALERT_TTL_S = 24 * 60 * 60;

const APNS_TOKEN_RE = /^(?:[0-9a-f]{2}){16,200}$/;
const BASE64URL_RE = /^[A-Za-z0-9_-]+$/;
const COLLAPSE_RE = /^[A-Za-z0-9_-]{1,64}$/;

export interface OpenedPush {
  body: Uint8Array;
  signature: Uint8Array;
  signed: Uint8Array;
}

export interface GatewayAlertPush {
  type: 'alert';
  sealed: string;
  collapse: string;
  ttl?: number;
}

export interface GatewayBackgroundPush {
  type: 'background';
  sealed: string;
}

export interface GatewayLiveActivityPush {
  type: 'liveactivity';
  event: 'start' | 'update' | 'end';
  sealed: string;
  attributes?: string;
}

export type GatewayPush = GatewayAlertPush | GatewayBackgroundPush | GatewayLiveActivityPush;

export interface PushRequest {
  time: number;
  token: string;
  environment: 'production' | 'sandbox';
  push: GatewayPush;
}

async function hkdfSha256(
  ikm: Uint8Array,
  salt: Uint8Array,
  info: Uint8Array,
  length: number
): Promise<Uint8Array> {
  const primitives = currentCryptoPrimitives();
  const prk = await primitives.hmacSha256(salt, ikm);
  const out = new Uint8Array(length);
  let previous: Uint8Array = new Uint8Array(0);
  let offset = 0;
  for (let i = 1; offset < length; i++) {
    previous = await primitives.hmacSha256(prk, concatBytes([previous, info, new Uint8Array([i])]));
    const take = Math.min(previous.length, length - offset);
    out.set(previous.subarray(0, take), offset);
    offset += take;
  }
  return out;
}

export async function pushTag(
  devicePublicKey: Uint8Array,
  hostId: string,
  subject: string
): Promise<string> {
  const data = concatBytes([
    utf8Encode(`${TAG_CONTEXT}\n`),
    devicePublicKey,
    utf8Encode(`${hostId}\n${subject}`),
  ]);
  const digest = await currentCryptoPrimitives().sha256(data);
  return encodeBase64Url(digest.subarray(0, TAG_BYTES));
}

function contentSigningText(
  devicePublicKey: Uint8Array,
  ephemeralPublicKey: Uint8Array,
  body: Uint8Array
): Uint8Array {
  return concatBytes([
    utf8Encode(`${CONTENT_CONTEXT}\n`),
    devicePublicKey,
    ephemeralPublicKey,
    body,
  ]);
}

async function deriveEnvelopeKeyAndNonce(
  shared: Uint8Array,
  ephemeral: Uint8Array,
  device: Uint8Array
): Promise<{ key: Uint8Array; nonce: Uint8Array }> {
  const okm = await hkdfSha256(
    shared,
    concatBytes([ephemeral, device]),
    utf8Encode(SEAL_CONTEXT),
    KEY_BYTES + NONCE_BYTES
  );
  return {
    key: okm.subarray(0, KEY_BYTES),
    nonce: okm.subarray(KEY_BYTES, KEY_BYTES + NONCE_BYTES),
  };
}

export async function sealPushBytes(
  body: Uint8Array,
  devicePublicKey: Uint8Array,
  hostEd25519Seed: Uint8Array,
  ephemeral?: X25519KeyPair
): Promise<Uint8Array> {
  if (devicePublicKey.length !== KEY_BYTES) {
    throw new RangeError('An X25519 public key must be 32 bytes');
  }
  const primitives = currentCryptoPrimitives();
  const pair = ephemeral !== undefined ? ephemeral : await primitives.generateX25519KeyPair();
  const signature = await primitives.ed25519Sign(
    hostEd25519Seed,
    contentSigningText(devicePublicKey, pair.publicKey, body)
  );
  const shared = await primitives.x25519(pair.privateKey, devicePublicKey);
  const derived = await deriveEnvelopeKeyAndNonce(shared, pair.publicKey, devicePublicKey);
  const header = concatBytes([new Uint8Array([SEAL_VERSION]), pair.publicKey]);
  const cipher = await primitives.aesGcm(derived.key);
  const ciphertext = await cipher.seal(derived.nonce, concatBytes([signature, body]), header);
  return concatBytes([header, ciphertext]);
}

export async function openPush(envelope: Uint8Array, device: X25519KeyPair): Promise<OpenedPush | null> {
  const minimum = 1 + KEY_BYTES + 16 + SIGNATURE_BYTES;
  if (envelope.length < minimum || envelope[0] !== SEAL_VERSION) {
    return null;
  }
  const header = envelope.subarray(0, 1 + KEY_BYTES);
  const ephemeral = envelope.subarray(1, 1 + KEY_BYTES);
  try {
    const primitives = currentCryptoPrimitives();
    const shared = await primitives.x25519(device.privateKey, ephemeral);
    const derived = await deriveEnvelopeKeyAndNonce(shared, ephemeral, device.publicKey);
    const cipher = await primitives.aesGcm(derived.key);
    const plain = await cipher.open(derived.nonce, envelope.subarray(header.length), header);
    const signature = plain.subarray(0, SIGNATURE_BYTES);
    const body = plain.subarray(SIGNATURE_BYTES);
    return {
      body,
      signature,
      signed: contentSigningText(device.publicKey, ephemeral, body),
    };
  } catch {
    return null;
  }
}

export function pushRequestText(origin: string, id: string, body: string): Uint8Array {
  return utf8Encode(`${REQUEST_CONTEXT}\n${origin}\n${id}\n${body}`);
}

function isSealedString(value: unknown): value is string {
  return typeof value === 'string' && value.length <= MAX_SEALED && BASE64URL_RE.test(value);
}

function parseGatewayPush(value: unknown): GatewayPush | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return null;
  }
  const rec = value as Record<string, unknown>;
  const sealed = rec['sealed'];
  if (!isSealedString(sealed)) {
    return null;
  }
  const pushType = rec['type'];
  if (pushType === 'alert') {
    const collapse = rec['collapse'];
    if (typeof collapse !== 'string' || !COLLAPSE_RE.test(collapse)) {
      return null;
    }
    const ttl = rec['ttl'];
    if (ttl !== undefined) {
      if (
        typeof ttl !== 'number' ||
        !Number.isSafeInteger(ttl) ||
        ttl < MIN_ALERT_TTL_S ||
        ttl > MAX_ALERT_TTL_S
      ) {
        return null;
      }
      return { type: 'alert', sealed, collapse, ttl };
    }
    return { type: 'alert', sealed, collapse };
  }
  if (pushType === 'background') {
    return { type: 'background', sealed };
  }
  if (pushType === 'liveactivity') {
    const event = rec['event'];
    if (event === 'start') {
      const attributes = rec['attributes'];
      return isSealedString(attributes)
        ? { type: 'liveactivity', event: 'start', sealed, attributes }
        : null;
    }
    if (event === 'update' || event === 'end') {
      return { type: 'liveactivity', event, sealed };
    }
  }
  return null;
}

export function parsePushRequest(text: unknown): PushRequest | null {
  if (typeof text !== 'string' || text.length > MAX_PUSH_BODY) {
    return null;
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return null;
  }
  const rec = value as Record<string, unknown>;
  const time = rec['time'];
  const token = rec['token'];
  const environment = rec['environment'];
  if (typeof time !== 'number' || !Number.isSafeInteger(time) || time < 0) {
    return null;
  }
  if (typeof token !== 'string' || !APNS_TOKEN_RE.test(token)) {
    return null;
  }
  if (environment !== 'production' && environment !== 'sandbox') {
    return null;
  }
  const push = parseGatewayPush(rec['push']);
  if (push === null) {
    return null;
  }
  return { time, token, environment, push };
}

export function decodeSealedEnvelope(text: string): Uint8Array | null {
  return decodeBase64Url(text);
}
