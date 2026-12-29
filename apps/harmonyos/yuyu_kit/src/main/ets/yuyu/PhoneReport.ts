import { utf8Encode } from '../crypto/BaseEncoding';
import type { DeviceReportFile, RecordedSpan, ReportRange } from '../model/HostAdminModels';

export interface ReportOwner {
  scope: string;
  generation: number;
}

export function sameReportOwner(a: ReportOwner, b: ReportOwner): boolean {
  return a.scope === b.scope && a.generation === b.generation;
}

// Drop the whole line: a value can contain spaces, be quoted, or occur more than once.
const SECRET_FIELD = /authorization|cookie|bearer\s|basic\s+[a-z\d+/]+=*|password|passwd|passphrase|(?:private|access|api)[ _-]?key|secret|session-proof|account[ _-]?id|user[ _-]?id|token|credential|pairing|pair[ _-]?(code|key)|session[ _-]?id|(?:^|[^\w])(?:key|auth|pwd|code|account|email|login|user|signature|secret)["']?\s*[:=]|密码|口令|密钥|令牌|配对|验证码|授权码|账号[:：]/i;
const SECRET_VALUE = /:\/\/|@|%40|%3a%2f%2f|(?:sk[-_]|glpat-|gh[pousr]_|github_pat_|xox[baprs]-|yc[a-z]_|eyJ)[\w.-]+|(?:AKIA|ASIA)[A-Z0-9]{16}|[a-z\d_+/-]{28,}|(?:^|\s)\d{6}(?:$|\s)/i;

const LOCAL_PATH = /(?:^|[\\/])(?:users|home|accounts|data[\\/]storage)[\\/]|(?:^|[\s"'=:：(\[])(?:[~.]?|\.\.|[a-z]:)[\\/]\S/i;
// Match four octets or IPv6 groups, keeping app versions and ISO timestamps readable.
const IP_ADDRESS = /\b(?:\d{1,3}\.){3}\d{1,3}\b|\b[\da-f]{1,4}::|::[\da-f]{1,4}\b|\b(?:[\da-f]{1,4}:){3}[\da-f]{1,4}\b/i;
const HOST_ADDRESS = /\blocalhost\b|\.(?:local|localdomain|lan|internal|ts\.net|home\.arpa)\b|\bdirect\s+[\w-]+(?:\.[\w-]+)+\b/i;

// Mark before splitting so a wrapped code cannot leave a fragment on either line.
// Keep the original lines for field detection, including fields whose value follows.
function pairingCodeMask(text: string): Uint8Array {
  const mask = new Uint8Array(text.length);
  const pattern = /(?:^|[^a-z\d])([2-9a-hjkmnp-z]{4}\s*(?:[-\u2010-\u2015]\s*)?[2-9a-hjkmnp-z]{4})(?![a-z\d])/gi;
  let match = pattern.exec(text);
  while (match !== null) {
    const code = match[1];
    const start = pattern.lastIndex - code.length;
    if (/[\d\-\u2010-\u2015]/.test(code) || code === code.toUpperCase()) {
      mask.fill(1, start, pattern.lastIndex);
    }
    // A preceding four-letter word can also match with the first half of a code.
    pattern.lastIndex = start + 1;
    match = pattern.exec(text);
  }
  return mask;
}

// Without a separator, require a known root or drive so a list of languages
// separated by slashes stays readable.
const INLINE_PATH = /[「『“‘《【（，、：；。！？](?:[a-z]:)?[\\/]\S|[\u3400-\u9fff](?:[a-z]:[\\/]|\/(?:volumes|private|var|tmp|mnt|storage|sdcard)\/)\S/i;
const DIRECT_ENDPOINT = /\bdirect\s+[a-z\d][\w-]*(?::|\s+)\d{1,5}\b/i;

export function safeReportText(value: string): string {
  const text = value.replace(/-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-]*PRIVATE KEY-----|$)/gi,
    '[redacted]').replace(/\r\n?/g, '\n');
  const mask = pairingCodeMask(text);
  const lines = text.split('\n');
  let offset = 0;
  let nextValue = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (INLINE_PATH.test(line) || DIRECT_ENDPOINT.test(line)) lines[i] = '[redacted]';
    const paired = mask.subarray(offset, offset + line.length).includes(1);
    offset += line.length + 1;
    if (line.trim().length === 0) continue;
    const field = SECRET_FIELD.test(line);
    const shortCode = /^[2-9a-hjkmnp-z]{8}$/i.test(line.trim());
    if (nextValue || field || shortCode || paired || LOCAL_PATH.test(line) ||
      IP_ADDRESS.test(line) || HOST_ADDRESS.test(line) || SECRET_VALUE.test(line)) {
      lines[i] = '[redacted]';
    }
    nextValue = field && /[:=：]\s*["']?\s*$/.test(line);
  }
  return lines.join('\n').trim();
}

type ConnectionEvent = 'connected' | 'disconnected' | 'unavailable';

interface PhoneEvent {
  time: number;
  code: ConnectionEvent;
}

export function phoneLogBounds(range: ReportRange, now: number): RecordedSpan | undefined {
  let from = now - 3600000;
  let to = now;
  if (range.kind === 'span') {
    if (range.from === undefined || range.to === undefined) return undefined;
    from = range.from;
    to = Math.min(now, range.to);
  } else if (range.kind === 'today') {
    from = new Date(now).setHours(0, 0, 0, 0);
  } else if (range.kind === 'twoDays') {
    from = now - 48 * 3600000;
  }
  return { from, to };
}

/** In-memory only. No names, addresses, exceptions, session text or system logs. */
export class PhoneReportLog {
  private owner: ReportOwner | null = null;
  private events: PhoneEvent[] = [];

  record(owner: ReportOwner, code: ConnectionEvent, time: number = Date.now()): void {
    if (owner.scope.length === 0 || (code !== 'connected' && code !== 'disconnected' && code !== 'unavailable')) return;
    if (this.owner === null || !sameReportOwner(owner, this.owner)) {
      this.events = [];
      this.owner = owner;
    }
    this.events.push({ time, code });
    if (this.events.length > 128) this.events.shift();
  }

  text(owner: ReportOwner, range: ReportRange, now: number = Date.now()): string {
    if (this.owner === null || !sameReportOwner(owner, this.owner)) return '';
    const span = phoneLogBounds(range, now);
    if (!span) return '';
    return this.events.filter((e: PhoneEvent): boolean => e.time >= span.from && e.time <= span.to)
      .map((e: PhoneEvent): string => new Date(e.time).toISOString() + ' connection ' + e.code).join('\n');
  }
}

export interface PhoneReport {
  description: string;
  log: string;
  files: DeviceReportFile[];
  bytes: Uint8Array;
}

export function validReportId(id: string): boolean {
  return id.length === 9 && /^KR-[0-9A-HJKMNP-TV-Z]{6}$/.test(id);
}

export const REPORT_MAX_BYTES = 50 * 1024 * 1024;
export const REPORT_MAX_SHOTS = 4;

interface ReportEntry {
  name: string;
  data: Uint8Array;
}

function crcTable(): Uint32Array {
  const table = new Uint32Array(256);
  for (let i = 0; i < table.length; i++) {
    let crc = i;
    for (let j = 0; j < 8; j++) crc = (crc >>> 1) ^ ((crc & 1) === 0 ? 0 : 0xedb88320);
    table[i] = crc;
  }
  return table;
}

const CRC = crcTable();

function checksum(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i++) crc = (crc >>> 8) ^ CRC[(crc ^ data[i]) & 255];
  return (crc ^ 0xffffffff) >>> 0;
}

// ZIP STORE: JPEGs are already compressed. All names are fixed ASCII and the directory
// is written in the same bounded buffer as the files, never to a staging directory.
function archive(entries: ReportEntry[]): Uint8Array {
  let directory = 0;
  let directorySize = 0;
  for (const entry of entries) {
    directory += 30 + entry.name.length + entry.data.length;
    directorySize += 46 + entry.name.length;
  }
  const end = directory + directorySize;
  if (end + 22 > REPORT_MAX_BYTES) throw new Error('report_too_large');
  const bytes = new Uint8Array(end + 22);
  const view = new DataView(bytes.buffer);
  let local = 0;
  let central = directory;
  for (const entry of entries) {
    const name = utf8Encode(entry.name);
    view.setUint32(local, 0x04034b50, true);
    view.setUint16(local + 4, 20, true);
    view.setUint16(local + 12, 33, true);
    view.setUint32(local + 14, checksum(entry.data), true);
    view.setUint32(local + 18, entry.data.length, true);
    view.setUint32(local + 22, entry.data.length, true);
    view.setUint16(local + 26, name.length, true);
    bytes.set(name, local + 30);
    bytes.set(entry.data, local + 30 + name.length);
    view.setUint32(central, 0x02014b50, true);
    view.setUint16(central + 4, 20, true);
    bytes.set(bytes.subarray(local + 4, local + 30), central + 6);
    view.setUint32(central + 42, local, true);
    bytes.set(name, central + 46);
    central += 46 + name.length;
    local += 30 + name.length + entry.data.length;
  }
  view.setUint32(end, 0x06054b50, true);
  view.setUint16(end + 8, entries.length, true);
  view.setUint16(end + 10, entries.length, true);
  view.setUint32(end + 12, directorySize, true);
  view.setUint32(end + 16, directory, true);
  return bytes;
}

export function makePhoneReport(text: string, events: string, shots: Uint8Array[]): PhoneReport {
  if (text.trim().length > 10000) throw new Error('report_too_large');
  const description = safeReportText(text);
  if (description.length === 0) throw new Error('invalid_request');
  if (description.length > 10000 || shots.length > REPORT_MAX_SHOTS) throw new Error('report_too_large');
  const log = safeReportText(events);
  const entries: ReportEntry[] = [{ name: 'description.txt', data: utf8Encode(description) }];
  if (log.length > 0) entries.push({ name: 'phone.log', data: utf8Encode(log) });
  for (let i = 0; i < shots.length; i++) {
    const data = shots[i];
    if (data.length < 5 || data[0] !== 255 || data[1] !== 216 || data[2] !== 255 ||
      data[data.length - 2] !== 255 || data[data.length - 1] !== 217) throw new Error('invalid_image');
    entries.push({ name: 'screenshot-' + (i + 1).toString() + '.jpg', data });
  }
  const files = entries.map((e: ReportEntry): DeviceReportFile => ({ name: e.name, size: e.data.length }));
  return { description, log, files, bytes: archive(entries) };
}
