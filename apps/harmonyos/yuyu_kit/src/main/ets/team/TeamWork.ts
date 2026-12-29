// What this device knows of a team while the app runs.

import { TeamCryptoError } from '../crypto/TeamCbor';
import { confirmTeamSafetyCode } from '../crypto/TeamIdentity';
import type { TeamSavedContent } from './TeamContent';
import type { TeamListing } from './TeamHttp';
import type { TeamOwnCheck } from './TeamKeys';
import type { TeamRecord } from './TeamRecord';
import type { TeamRestore } from './TeamRestore';
import type { TeamSaved } from './TeamStore';

/** Three groups of digits that two devices compare. Printing them shows none. */
export class TeamDigits {
  private readonly read: () => string[];

  constructor(code: string) {
    const groups = code.split(' ');
    this.read = (): string[] => groups;
  }

  groups(): string[] {
    return this.read();
  }

  toString(): string {
    return '[digits]';
  }

  toJSON(): string {
    return '[digits]';
  }
}

/**
 * The digits that another device has to show. They are not given out, or somebody could go by what stands here. This
 * only says whether the ones that the user typed are right.
 */
export class TeamExpectedDigits {
  private readonly read: () => string;

  constructor(code: string) {
    this.read = (): string => code;
  }

  /** Whether a group is the one at `index`. */
  matches(group: string, index: number): boolean {
    return this.read().split(' ')[index] === group;
  }

  /** Whether these are all of them. */
  matchesAll(groups: string[]): boolean {
    try {
      confirmTeamSafetyCode(this.read(), groups);
      return true;
    } catch (error) {
      if (error instanceof TeamCryptoError) {
        return false;
      }
      throw error;
    }
  }

  toString(): string {
    return '[digits]';
  }

  toJSON(): string {
    return '[digits]';
  }
}

/** A device that is ready to compare digits with this one. */
export interface TeamOffer {
  /** What is kept of it once it was picked. */
  check: TeamOwnCheck;
  fingerprint: string;
}

/** How it stands with this device's own request, as far as that is not kept with it. */
export interface TeamAskingNow {
  /** Six groups of digits that stand for the keys of the request, '' until they are worked out. */
  fingerprint: string;
  /** The same for the device to compare digits with. */
  checkFingerprint: string;
  digits: TeamDigits | null;
  /** Whether the request shows that this device has the link that its account came by. */
  isByLink: boolean;
  offers: TeamOffer[];
  /** The record has the approval, and only the user's word is missing. */
  awaitsWord: boolean;
  /** Devices that wanted to compare digits and may not by the record, which was read again for them. */
  strangers: Set<string>;
}

export interface TeamWork {
  teamId: string;
  restore: TeamRestore;
  saved: TeamSaved;
  content: TeamSavedContent | null;
  /** The records that are open, by scope. */
  records: Map<string, TeamRecord>;
  /** What the server was told since the app runs. */
  told: Set<string>;
  /** What is not saved yet. Rows and keys change together, so that no key file is ahead of its commits. */
  hasNewRows: boolean;
  hasNewKeys: boolean;
  hasNewMarks: boolean;
  asking: TeamAskingNow;
  /** What the devices have to show that this one compares digits with, by request. */
  expected: Map<string, TeamExpectedDigits>;
  /** The scopes whose next key is left to other devices, with the time until when, in milliseconds. */
  leftUntil: Map<string, number>;
}

/**
 * Whether the account has used an invitation that was for whoever has the link, and somebody who runs the team still has
 * to say yes to it. It may read the record then, and what becomes of its own requests.
 */
export function isTeamGuest(work: TeamWork, listing: TeamListing | null): boolean {
  const { device, invite } = work.saved.keys;
  return listing === null && device === null && invite?.isOpen === true;
}

/** Forgets how far comparing digits with a device was. */
export function forgetTeamCheck(work: TeamWork, requestId: string): void {
  work.expected.delete(requestId);
  work.hasNewKeys = work.saved.keys.checks.delete(requestId) || work.hasNewKeys;
}

export function emptyTeamAskingNow(): TeamAskingNow {
  return {
    fingerprint: '', checkFingerprint: '', digits: null, isByLink: false, offers: [], awaitsWord: false,
    strangers: new Set<string>(),
  };
}

export function newTeamWork(
  teamId: string, saved: TeamSaved, content: TeamSavedContent | null, restore: TeamRestore
): TeamWork {
  const work: TeamWork = {
    teamId, restore, saved, content, records: new Map<string, TeamRecord>(), told: new Set<string>(),
    hasNewRows: false,
    hasNewKeys: false, hasNewMarks: false, asking: emptyTeamAskingNow(),
    expected: new Map<string, TeamExpectedDigits>(), leftUntil: new Map<string, number>(),
  };
  restore.open(work);
  return work;
}
