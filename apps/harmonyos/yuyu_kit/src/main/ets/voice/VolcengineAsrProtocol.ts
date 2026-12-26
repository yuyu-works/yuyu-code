import { utf8Decode, utf8Encode } from '../crypto/BaseEncoding';
import type { ChannelCompression } from '../protocol/Channel';

export const ASR_HOST = 'openspeech.bytedance.com';
export const ASR_PATH = '/api/v3/sauc/bigmodel_async';
export const ASR_CHUNK = 6400;
export const ASR_LIMIT = 1024 * 1024;
export const ASR_RESOURCE = 'volc.seedasr.sauc.duration';
export type AsrFailure = 'credentials' | 'network' | 'quota' | 'server' | 'audio';

export interface VoiceCredentials {
  legacy: boolean;
  apiKey: string;
  appId: string;
  accessToken: string;
  resourceId: string;
}

export interface VoicePolish {
  punctuation: boolean;
  numbers: boolean;
  fillers: boolean;
  refine: boolean;
}

export function defaultPolish(): VoicePolish {
  return { punctuation: true, numbers: true, fillers: true, refine: true };
}

export function maskVoiceSecret(secret: string): string {
  const s = secret.trim();
  return !s ? '' : s.length <= 6 ? '•'.repeat(Math.max(4, s.length)) : '••••••' + s.slice(-4);
}

export function redactVoiceSecrets(text: string, auth: VoiceCredentials): string {
  let safe = text;
  for (const value of [auth.apiKey, auth.appId, auth.accessToken]) {
    if (value.length >= 4) safe = safe.split(value).join('[redacted]');
  }
  return safe;
}

function headerValue(value: string): string {
  if (typeof value !== 'string' || !/^[!-~]+$/.test(value.trim())) throw new Error('credentials');
  return value.trim();
}

export function normalizeVoiceCredentials(input: VoiceCredentials): VoiceCredentials {
  if (typeof input.legacy !== 'boolean' || typeof input.resourceId !== 'string') throw new Error('credentials');
  return {
    legacy: input.legacy,
    apiKey: input.legacy ? '' : headerValue(input.apiKey),
    appId: input.legacy ? headerValue(input.appId) : '',
    accessToken: input.legacy ? headerValue(input.accessToken) : '',
    resourceId: headerValue(input.resourceId.trim() || ASR_RESOURCE),
  };
}

export function asrHeaders(input: VoiceCredentials, uuid: () => string): Record<string, string> {
  const auth = normalizeVoiceCredentials(input);
  const headers: Record<string, string> = {
    'X-Api-Resource-Id': auth.resourceId, 'X-Api-Sequence': '-1',
    'X-Api-Request-Id': uuid(), 'X-Api-Connect-Id': uuid(),
  };
  if (auth.legacy) {
    headers['X-Api-App-Key'] = auth.appId;
    headers['X-Api-Access-Key'] = auth.accessToken;
  } else {
    headers['X-Api-Key'] = auth.apiKey;
  }
  return headers;
}

export function asrConfiguration(options: VoicePolish): Uint8Array {
  const user: Record<string, string> = { uid: 'yuyu-harmonyos', platform: 'HarmonyOS' };
  const audio: Record<string, Object> = { format: 'pcm', codec: 'raw', rate: 16000, bits: 16, channel: 1 };
  const request: Record<string, Object> = {
    model_name: 'bigmodel', enable_punc: options.punctuation, enable_itn: options.numbers,
    enable_ddc: options.fillers, enable_nonstream: options.refine, show_utterances: true, result_type: 'full',
  };
  const config: Record<string, Object> = { user, audio, request };
  return utf8Encode(JSON.stringify(config));
}

export async function asrFrame(gzip: ChannelCompression, sequence: number, data: Uint8Array): Promise<Uint8Array> {
  const payload = await gzip.deflate(data);
  const bytes = new Uint8Array(12 + payload.length);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, sequence === 1 ? 0x11111100 : sequence < 0 ? 0x11230100 : 0x11210100);
  view.setInt32(4, sequence);
  view.setUint32(8, payload.length);
  bytes.set(payload, 12);
  return bytes;
}

export function asrFailure(code: number, detail: string = '', http: number = 0): AsrFailure {
  if (http === 401 || http === 403) return 'credentials';
  if (http === 402 || http === 429) return 'quota';
  if (http === 408) return 'network';
  if (code === 408 || code === 45000081) return 'network';
  if (code === 55000031) return 'server';
  if (code === 402 || code === 429 ||
    /quota|balance|arrears|overdue|exhausted|insufficient|concurren|rate limit|too many requests|qps|额度|余额|欠费|超限|并发|配额/i.test(detail)) return 'quota';
  if (code === 401 || code === 403 ||
    /auth|forbidden|invalid key|api[ -]key|access key|token|app key|app ?id|signature|permission|resource not granted|resource id|鉴权|认证|密钥|无权限/i.test(detail)) return 'credentials';
  if (code === 45000001 || code === 45000002 || code === 45000151) return 'audio';
  return 'server';
}

export class AsrError extends Error {
  readonly kind: AsrFailure;

  constructor(kind: AsrFailure) {
    super(kind);
    this.kind = kind;
  }
}

interface AsrResult {
  text?: string;
}

interface AsrReply {
  result?: AsrResult | AsrResult[];
  code?: number | string;
  status_code?: number | string;
  error?: Object;
  message?: string;
}

export interface AsrTranscript {
  text: string;
  isFinal: boolean;
}

export async function decodeAsr(gzip: ChannelCompression, bytes: Uint8Array): Promise<AsrTranscript> {
  try {
    const type = bytes[1] >> 4;
    const flags = bytes[1] & 15;
    const encoding = bytes[2];
    let at = (bytes[0] & 15) * 4;
    if (bytes.length > ASR_LIMIT || bytes[0] >> 4 !== 1 || at < 4 || flags > 7 ||
      (type !== 9 && type !== 15) || (encoding & 15) > 1 || (type === 9 && encoding >> 4 !== 1)) {
      throw new AsrError('server');
    }
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (flags & 1) at += 4;
    if (flags & 4) at += 4;
    const error = type === 15 ? view.getUint32(at) : 0;
    if (type === 15) at += 4;
    if (view.getUint32(at) !== bytes.length - at - 4) throw new AsrError('server');
    const payload = bytes.subarray(at + 4);
    const raw = (encoding & 1) ? await gzip.inflate(payload, ASR_LIMIT) : payload;
    if (!raw || raw.length > ASR_LIMIT) throw new AsrError('server');
    const json = utf8Decode(raw);
    if (type === 15) throw new AsrError(asrFailure(error, json));
    const root = JSON.parse(json) as AsrReply;
    if (!root || typeof root !== 'object' || Array.isArray(root)) throw new AsrError('server');
    const status = root.code ?? root.status_code ?? 0;
    if (typeof status !== 'number' && typeof status !== 'string') throw new AsrError('server');
    const code = Number(status);
    if ((root.error != null && root.error !== '') || (code !== 0 && code !== 20000000)) {
      throw new AsrError(asrFailure(code, JSON.stringify(root.error || root.message || '')));
    }
    const result = Array.isArray(root.result) ? root.result[0] : root.result;
    const text = result?.text;
    const isFinal = (flags & 2) !== 0;
    if ((text !== undefined && typeof text !== 'string') || (isFinal && text === undefined && code !== 20000000)) {
      throw new AsrError('server');
    }
    return { text: text ?? '', isFinal };
  } catch (error) {
    // Parse and service errors can include both the transcript and request headers.
    throw error instanceof AsrError ? error : new AsrError('server');
  }
}

export function asrTestAudio(): Uint8Array {
  const pcm = new Uint8Array(3 * ASR_CHUNK);
  const view = new DataView(pcm.buffer);
  for (let i = 0; i < pcm.length / 2; i++) {
    const phase = 2 * Math.PI * 220 * i / 16000;
    const wave = 0.6 * Math.sin(phase) + 0.4 * Math.sin(phase * 2);
    view.setInt16(i * 2, wave * Math.sin(Math.PI * i / 9600) * 8000, true);
  }
  return pcm;
}
