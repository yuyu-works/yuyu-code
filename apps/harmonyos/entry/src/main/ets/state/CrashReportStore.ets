import { util } from '@kit.ArkTS';
import { AbilityConstant } from '@kit.AbilityKit';
import { deviceInfo } from '@kit.BasicServicesKit';
import { fileIo } from '@kit.CoreFileKit';
import { cryptoFramework } from '@kit.CryptoArchitectureKit';
import { encodeHex, RECOVERY_INSTANCE_ID, safeReportText, utf8Encode } from '@yuyu/kit';
import { accountScopeKey, accountSession } from './AccountState';
import { getAppVersionName } from './AppVersion';
import { securityLock } from './SecurityLockStore';

export type ExitKind = 'crash' | 'freeze' | 'script';

interface ExitRecord {
  at: number;
  estimated: boolean;
  kind: ExitKind;
  detail: string;
  version: string;
  api: number;
  seen: boolean;
  checkFeedback: boolean;
  submissionId: string;
  textHash?: string;
}

export interface ExitDraft extends ExitRecord {
  id: string;
}

export const EXIT_KEEP_MS: number = 7 * 86400000;
const CLOCK_TOLERANCE_MS = 5 * 60 * 1000;
const LIMIT = 8;
const MAX_BYTES = 512;
const FILE = /^\d{13}-[a-f0-9]{64}\.json$/;

function withinRetention(at: number, now: number): boolean {
  const age = now - at;
  return age >= -CLOCK_TOLERANCE_MS && age < EXIT_KEEP_MS;
}

function exitKind(reason: AbilityConstant.LastExitReason): ExitKind | 'system' | 'normal' | 'unknown' {
  switch (reason) {
    case AbilityConstant.LastExitReason.CPP_CRASH: return 'crash';
    case AbilityConstant.LastExitReason.ABILITY_NOT_RESPONDING:
    case AbilityConstant.LastExitReason.APP_FREEZE: return 'freeze';
    case AbilityConstant.LastExitReason.JS_ERROR: return 'script';
    case AbilityConstant.LastExitReason.NORMAL:
    case AbilityConstant.LastExitReason.USER_REQUEST: return 'normal';
    case AbilityConstant.LastExitReason.RESOURCE_CONTROL:
    case AbilityConstant.LastExitReason.PERFORMANCE_CONTROL:
    case AbilityConstant.LastExitReason.SIGNAL:
    case AbilityConstant.LastExitReason.UPGRADE: return 'system';
    default: return 'unknown';
  }
}

// Even a redacted exception can quote a conversation. Keep only a known diagnostic label.
function exitDetail(kind: ExitKind, message: string): string {
  const label = message.slice(0, 48).split(/[\s:(]/)[0];
  const allowed = kind === 'crash' ? ['SIGSEGV', 'SIGABRT', 'SIGBUS', 'SIGFPE', 'SIGILL'] :
    kind === 'freeze' ? ['THREAD_BLOCK_6S', 'APP_INPUT_BLOCK', 'LIFECYCLE_TIMEOUT'] :
      ['TypeError', 'RangeError', 'ReferenceError', 'SyntaxError', 'URIError'];
  return allowed.includes(label) && safeReportText(label) === label ? label : '';
}

function appVersion(value: string): string {
  return /^\d{1,5}(\.\d{1,5}){1,3}$/.test(value) && safeReportText(value) === value ? value : '';
}

// An opaque file suffix separates accounts on the same server and the signed-out period.
// It is never part of the record, the preview or the archive.
function ownerSuffix(): string {
  const scope = accountScopeKey();
  const state = accountSession.state;
  if (!scope || scope === RECOVERY_INSTANCE_ID || state.error === 'storage') return '';
  const id = state.reading?.account.id ?? '';
  if (state.status === 'signedIn' ? !id : state.status !== 'signedOut' || id.length > 0) return '';
  try {
    const md = cryptoFramework.createMd('SHA256');
    md.updateSync({ data: utf8Encode(JSON.stringify([scope, id])) });
    return '-' + encodeHex(md.digestSync().data) + '.json';
  } catch {
    return '';
  }
}

function write(path: string, text: string): boolean {
  // Only fixed labels, IDs, hashes, booleans and numbers are written. Short writes must not replace a draft.
  if (text.length > MAX_BYTES) return false;
  const temp = path + '.tmp';
  try {
    const file = fileIo.openSync(temp, fileIo.OpenMode.CREATE | fileIo.OpenMode.TRUNC | fileIo.OpenMode.READ_WRITE);
    try {
      if (fileIo.writeSync(file.fd, text) !== text.length) throw new Error('short_write');
      fileIo.fsyncSync(file.fd);
    } finally {
      fileIo.closeSync(file);
    }
    fileIo.renameSync(temp, path);
    return true;
  } catch {
    try { fileIo.unlinkSync(temp); } catch { /* No temporary file. */ }
    return false;
  }
}

function read(path: string, at: number): ExitRecord | undefined {
  try {
    if (fileIo.statSync(path).size > MAX_BYTES) return undefined;
    const raw = fileIo.readTextSync(path);
    const r = JSON.parse(raw) as ExitRecord;
    if (r.at !== at || typeof r.estimated !== 'boolean' || typeof r.seen !== 'boolean' ||
      typeof r.checkFeedback !== 'boolean' || !Number.isInteger(r.api) || r.api < 0 || r.api > 999 ||
      !['crash', 'freeze', 'script'].includes(r.kind) || typeof r.detail !== 'string' ||
      exitDetail(r.kind, r.detail) !== r.detail || typeof r.version !== 'string' ||
      appVersion(r.version) !== r.version) return undefined;
    if (r.submissionId === undefined && Object.keys(r).length === 8) {
      r.submissionId = util.generateRandomUUID().toLowerCase();
      if (!write(path, JSON.stringify(r))) return undefined;
    }
    if (typeof r.submissionId !== 'string' || !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(r.submissionId) ||
      (r.textHash !== undefined && (typeof r.textHash !== 'string' || !/^[a-f0-9]{64}$/.test(r.textHash))) ||
      Object.keys(r).length !== (r.textHash === undefined ? 9 : 10)) return undefined;
    return r;
  } catch {
    return undefined;
  }
}

export class CrashReportStore {
  private directory: string = '';
  private now: () => number;
  private sending: Set<string> = new Set();
  private sendListeners: Set<(id: string) => void> = new Set();

  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  // Called after local account restoration, before handling a new sign-in link. Never contact a host.
  start(filesDir: string, launch: AbilityConstant.LaunchParam): void {
    if (this.directory || !filesDir) return;
    this.directory = filesDir + '/exit-reports/';
    try {
      const reason = exitKind(launch.lastExitReason);
      const kind = reason === 'normal' || reason === 'system' || reason === 'unknown' ? undefined : reason;
      if (!fileIo.accessSync(this.directory)) {
        if (!kind) return;
        fileIo.mkdirSync(this.directory);
      }
      const names = this.prune();
      if (!kind) return;
      const owner = ownerSuffix();
      if (!owner) return;
      const now = this.now();
      const stamp = launch.lastExitDetailInfo?.timestamp ?? 0;
      const time = stamp < 10000000000 ? stamp * 1000 : stamp;
      const estimated = !Number.isSafeInteger(time) || time <= 0 || time > now;
      const at = estimated ? now : time;
      if (now - at >= EXIT_KEEP_MS) return;
      // Keep just a timestamp after removal so another launch cannot recreate the same event.
      const last = this.directory + 'last-exit';
      if (names.some((name: string): boolean => name.startsWith(at.toString() + '-')) ||
        (fileIo.accessSync(last) && Number(fileIo.readTextSync(last)) >= at)) return;
      const api = deviceInfo.sdkApiVersion;
      const record: ExitRecord = {
        at, estimated, kind, detail: exitDetail(kind, launch.lastExitMessage ?? ''),
        version: appVersion(getAppVersionName()), api: Number.isInteger(api) && api > 0 && api < 1000 ? api : 0,
        seen: false, checkFeedback: false, submissionId: util.generateRandomUUID().toLowerCase(),
      };
      if (write(this.directory + at.toString() + owner, JSON.stringify(record))) {
        write(last, at.toString());
        if (names.length >= LIMIT) this.prune();
      }
    } catch {
      // A diagnostic must never prevent startup.
    }
  }

  private prune(): string[] {
    const now = this.now();
    const kept: string[] = [];
    const names = fileIo.listFileSync(this.directory).sort().reverse();
    for (const name of names) {
      const path = this.directory + name;
      if (FILE.test(name)) {
        const at = Number(name.slice(0, 13));
        if (withinRetention(at, now) && kept.length < LIMIT && fileIo.statSync(path).size <= MAX_BYTES) {
          kept.push(name);
          continue;
        }
      } else if (name === 'last-exit') {
        const at = fileIo.statSync(path).size === 13 ? Number(fileIo.readTextSync(path)) : 0;
        if (withinRetention(at, now)) continue;
      } else if (!name.endsWith('.tmp')) {
        continue;
      }
      fileIo.unlinkSync(path);
    }
    return kept;
  }

  list(): ExitDraft[] {
    if (!this.directory || securityLock.isLocked) return [];
    const owner = ownerSuffix();
    if (!owner) return [];
    const drafts: ExitDraft[] = [];
    try {
      if (!fileIo.accessSync(this.directory)) return [];
      for (const id of this.prune()) {
        if (!id.endsWith(owner)) continue;
        const r = read(this.directory + id, Number(id.slice(0, 13)));
        if (r) drafts.push({
          id, at: r.at, estimated: r.estimated, kind: r.kind, detail: r.detail, version: r.version,
          api: r.api, seen: r.seen, checkFeedback: r.checkFeedback, submissionId: r.submissionId,
        });
      }
    } catch {
      return [];
    }
    return drafts;
  }

  private current(id: string): ExitRecord | undefined {
    if (!this.directory || securityLock.isLocked || !FILE.test(id)) return undefined;
    const owner = ownerSuffix();
    const at = Number(id.slice(0, 13));
    if (!owner || !id.endsWith(owner) || !withinRetention(at, this.now())) return undefined;
    return read(this.directory + id, at);
  }

  submissionId(id: string, text: string): string {
    const record = this.current(id);
    if (!record) return '';
    const md = cryptoFramework.createMd('SHA256');
    md.updateSync({ data: utf8Encode(text) });
    const hash = encodeHex(md.digestSync().data);
    if (record.textHash === hash) return record.submissionId;
    if (record.textHash !== undefined) record.submissionId = util.generateRandomUUID().toLowerCase();
    record.textHash = hash;
    return write(this.directory + id, JSON.stringify(record)) ? record.submissionId : '';
  }

  markSeen(id: string): boolean {
    const record = this.current(id);
    if (!record) return false;
    if (record.seen) return true;
    record.seen = true;
    return write(this.directory + id, JSON.stringify(record));
  }

  onSendChanged(listener: (id: string) => void): () => void {
    this.sendListeners.add(listener);
    return (): void => { this.sendListeners.delete(listener); };
  }

  isSending(id: string): boolean {
    return this.sending.has(id);
  }

  // Mark the outcome unknown before leaving the device, including across an app restart.
  beginSend(id: string): boolean {
    const record = this.current(id);
    if (!record || !record.seen || record.checkFeedback || this.sending.has(id)) return false;
    record.checkFeedback = true;
    if (!write(this.directory + id, JSON.stringify(record))) return false;
    this.sending.add(id);
    this.sendListeners.forEach((notify: (id: string) => void): void => notify(id));
    return true;
  }

  finishSend(id: string, result: 'received' | 'refused' | 'unknown'): void {
    if (!this.sending.delete(id)) return;
    // A late receipt belongs to the exact file that started the upload, even after navigation.
    if (result === 'received') {
      try { fileIo.unlinkSync(this.directory + id); } catch { /* Keep the check reminder. */ }
    } else if (result === 'refused') {
      // Settle only the original file, including when the phone has since locked or changed accounts.
      const path = this.directory + id;
      const record = read(path, Number(id.slice(0, 13)));
      if (record?.checkFeedback) {
        record.checkFeedback = false;
        write(path, JSON.stringify(record));
      }
    }
    this.sendListeners.forEach((notify: (id: string) => void): void => notify(id));
  }

  checked(id: string): boolean {
    const record = this.current(id);
    if (!record || this.sending.has(id)) return false;
    record.checkFeedback = false;
    return write(this.directory + id, JSON.stringify(record));
  }

  remove(id: string): boolean {
    if (!this.current(id) || this.sending.has(id)) return false;
    try {
      fileIo.unlinkSync(this.directory + id);
      return true;
    } catch {
      return false;
    }
  }
}

export const crashReports = new CrashReportStore();
