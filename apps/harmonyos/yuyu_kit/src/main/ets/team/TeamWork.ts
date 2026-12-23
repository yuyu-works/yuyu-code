// What this device knows of a team while the app runs.

import type { TeamSavedContent } from './TeamContent';
import type { TeamOwnCheck } from './TeamKeys';
import type { TeamRecord } from './TeamRecord';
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
  offers: TeamOffer[];
  /** The record has the approval, and only the user's word is missing. */
  awaitsWord: boolean;
  /** Devices that want to compare digits and were looked for in the record already. */
  strangers: Set<string>;
}

export interface TeamWork {
  teamId: string;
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
}

export function emptyTeamAskingNow(): TeamAskingNow {
  return {
    fingerprint: '', checkFingerprint: '', digits: null, offers: [], awaitsWord: false, strangers: new Set<string>(),
  };
}

export function newTeamWork(teamId: string, saved: TeamSaved, content: TeamSavedContent | null): TeamWork {
  return {
    teamId, saved, content, records: new Map<string, TeamRecord>(), told: new Set<string>(), hasNewRows: false,
    hasNewKeys: false, hasNewMarks: false, asking: emptyTeamAskingNow(),
  };
}
