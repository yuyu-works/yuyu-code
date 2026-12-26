// Who signs the receipts of a server. Every commit of a record comes with one, and is checked against it.

import { encodeHex } from '../crypto/BaseEncoding';
import type { ServerSigner } from '../protocol/AccountClient';
import type { TeamChainRow } from './TeamHttp';
import { extendTeamRecord } from './TeamRecord';
import type { TeamRecord, TeamRecordCheck } from './TeamRecord';

/** Who signs the receipts of a server, asked as seldom as that goes. */
export class TeamSigner {
  private readonly read: () => Promise<ServerSigner>;
  private signer: ServerSigner | null = null;
  private reading: Promise<boolean> | null = null;

  constructor(read: () => Promise<ServerSigner>) {
    this.read = read;
  }

  /** Null when the server could not be asked, so that nothing it says can be checked now. */
  async current(): Promise<ServerSigner | null> {
    if (this.signer === null) {
      await this.renew();
    }
    return this.signer;
  }

  /**
   * Checks the commits after `before`, also with keys that the server tells of only now. Null when it may have others
   * by now and cannot be asked for them.
   */
  async extend(before: TeamRecord, rows: TeamChainRow[], team: TeamRecord | null): Promise<TeamRecordCheck | null> {
    const signer = await this.current();
    if (signer === null) {
      return null;
    }
    const check = await extendTeamRecord(before, rows, signer.receiptKeys, team);
    if (check.fault !== 'invalid_receipt') {
      return check;
    }
    const next = await this.after(signer);
    if (next === null || next === signer) {
      return next === null ? null : check;
    }
    const rest = rows.slice(check.record.rows.length - before.rows.length);
    return extendTeamRecord(check.record, rest, next.receiptKeys, team);
  }

  /** The keys after `used`, which were not enough: `used` again when the server has no others, null if it is silent. */
  private async after(used: ServerSigner): Promise<ServerSigner | null> {
    return this.signer !== used || await this.renew() ? this.signer : null;
  }

  /** Whether the server answered. Everybody who asks meanwhile shares the answer. */
  private renew(): Promise<boolean> {
    this.reading = this.reading ?? this.readAgain();
    return this.reading;
  }

  private async readAgain(): Promise<boolean> {
    try {
      const signer = await this.read();
      const known = new Set((this.signer?.receiptKeys ?? []).map(encodeHex));
      if (signer.receiptKeys.some((key: Uint8Array): boolean => !known.has(encodeHex(key)))) {
        this.signer = signer;
      }
      return signer.receiptKeys.length > 0;
    } catch {
      return false;
    } finally {
      this.reading = null;
    }
  }
}
