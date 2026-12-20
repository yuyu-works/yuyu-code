import { AccountError } from '../../../../../yuyu_kit/src/main/ets/index';
import type { AccountCrypto } from '../../../../../yuyu_kit/src/main/ets/index';

export type DaemonReapproval = 'request_expired' | 'request_revoked';

export interface DaemonRequestFiles {
  read(scope: string): string | null;
  write(scope: string, text: string): void;
}

interface RequestRecord {
  scope: string;
  id: string;
  createdAt: number;
  expired: boolean;
}

const REQUEST_LIFETIME_MS: number = 7 * 24 * 60 * 60 * 1000;
const CONFIRMATION_MS: number = 60_000;

function validRequest(record: RequestRecord, scope: string): boolean {
  return record !== null && record.scope === scope &&
    typeof record.id === 'string' && /^d1_[A-Za-z0-9_-]{43}$/.test(record.id) &&
    Number.isSafeInteger(record.createdAt) && record.createdAt > 0 && typeof record.expired === 'boolean';
}

function expired(record: RequestRecord, now: number): boolean {
  return record.expired || now < record.createdAt || now - record.createdAt >= REQUEST_LIFETIME_MS;
}

const running: Set<string> = new Set<string>();

export class DaemonRequests {
  private files: DaemonRequestFiles;
  private crypto: AccountCrypto;
  private service: string;
  private now: () => number;

  constructor(files: DaemonRequestFiles, crypto: AccountCrypto, service: string, now: () => number = Date.now) {
    this.files = files;
    this.crypto = crypto;
    this.service = service;
    this.now = now;
  }

  private read(scope: string): RequestRecord | null {
    const text = this.files.read(scope);
    if (text === null) return null;
    try {
      const record = JSON.parse(text) as RequestRecord;
      if (validRequest(record, scope)) return record;
    } catch {
      // A malformed record is never evidence that this target is new.
    }
    throw new AccountError('storage');
  }

  private save(record: RequestRecord): void {
    const text = JSON.stringify(record);
    this.files.write(record.scope, text);
    if (this.files.read(record.scope) !== text) throw new AccountError('storage');
  }

  private create(scope: string, previous: string = ''): RequestRecord {
    const record: RequestRecord = {
      scope: scope, id: 'd1_' + this.crypto.randomToken(32), createdAt: this.now(), expired: false,
    };
    if (!validRequest(record, scope) || record.id === previous) throw new AccountError('storage');
    this.save(record);
    return record;
  }

  /** Called only from an explicit Add for the currently verified host key. */
  async run(
    owner: string,
    hostKey: string,
    issue: (id: string) => Promise<void>,
    confirm?: (reason: DaemonReapproval) => Promise<boolean>,
  ): Promise<void> {
    const identity = JSON.stringify([this.service, owner, hostKey]);
    if (!owner || !hostKey || running.has(identity)) throw new AccountError('cancelled');
    running.add(identity);
    try {
      const scope = await this.crypto.challenge(identity);
      const record = this.read(scope) ?? this.create(scope);
      const stale = expired(record, this.now());
      if (stale && !record.expired) {
        // A later clock correction must not silently clear the approval requirement.
        record.expired = true;
        this.save(record);
      }
      if (!stale) {
        try {
          await issue(record.id);
          return;
        } catch (error) {
          // Only a live prepare refusal carries this reason. Delivery errors are ambiguous.
          if (!(error instanceof AccountError) || error.status !== 409 ||
            error.code !== 'device_conflict' || error.reason !== 'request_revoked') {
            throw error as Error;
          }
        }
      }

      const reason: DaemonReapproval = stale ? 'request_expired' : 'request_revoked';
      const started = this.now();
      if (confirm === undefined || !(await confirm(reason))) {
        if (stale) throw new AccountError('request_expired');
        throw new AccountError('device_conflict', reason, 409);
      }
      const now = this.now();
      if (now < started || now - started >= CONFIRMATION_MS || expired(record, now) !== stale ||
        this.files.read(scope) !== JSON.stringify(record)) {
        throw new AccountError('cancelled');
      }
      // One decision authorizes one replacement. Do not loop on another refusal.
      await issue(this.create(scope, record.id).id);
    } finally {
      running.delete(identity);
    }
  }
}
