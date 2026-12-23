// What people read about a team: names, roles and texts, the way the last pass over it left them.

import { encodeHex } from '../crypto/BaseEncoding';
import type { TeamDevice, TeamMember } from '../crypto/TeamChain';
import { isActiveTeamMember, isProjectLead } from '../crypto/TeamChain';
import type { TeamDeviceRow, TeamPersonRow, TeamProjectRow, TeamRekeyRow, TeamRequestRow } from './TeamHttp';
import type { TeamListEntry, TeamOpenedObject, TeamRepository } from './TeamObjects';
import type { TeamNotice, TeamRecord } from './TeamRecord';
import { teamIdText } from './TeamStore';

export type TeamRole = 'owner' | 'admin' | 'member';

export interface TeamPerson {
  accountId: string;
  /** '' when nobody told one. Pages say what the person is then, and never the ID. */
  name: string;
  /** From the record, whatever the server says. */
  role: TeamRole;
  /** `waiting` has no approved device yet. */
  status: 'active' | 'waiting' | 'suspended';
  /** How many devices are approved. */
  devices: number;
}

export interface TeamProjectPerson {
  accountId: string;
  isLead: boolean;
}

/** `waiting` for somebody to hand over the newest key, or `broken`: one came and does not open anything. */
export type TeamKeyState = 'open' | 'waiting' | 'broken';

export interface TeamProject {
  id: string;
  code: string;
  /** '' as long as this device cannot read it. */
  name: string;
  about: string;
  people: TeamProjectPerson[];
  repository: TeamRepository | null;
  /** The skills and prompts in use, by the `key` of a resource. */
  active: string[];
  keyState: TeamKeyState;
  /** Since when the project waits for new keys, or 0. */
  updatingSince: number;
}

/** One version of a skill or prompt. */
export interface TeamResource {
  key: string;
  id: string;
  /** '' when it is the team's own. */
  projectId: string;
  version: number;
  digest: string;
  /** Not when it is only here because a project still uses this version. */
  isNewest: boolean;
  isWithdrawn: boolean;
  kind: 'skill' | 'prompt';
  name: string;
  summary: string;
  body: string;
}

export interface TeamDeviceEntry {
  id: string;
  kind: 'computer' | 'phone';
  /** What it calls itself, '' when nobody told. */
  name: string;
  model: string;
  /** In seconds, by the clock of the device that approved it. */
  approvedAt: number;
  /** Whose device approved it. */
  approvedBy: string;
  sign: string;
  kem: string;
}

/** A device that asks to get into the team. */
export interface TeamWaitingDevice {
  requestId: string;
  accountId: string;
  kind: 'computer' | 'phone';
  /** Whose it is. */
  name: string;
  deviceName: string;
  model: string;
  /** Whether somebody came with a web link and is not a member yet. */
  isByLink: boolean;
  askedAt: number;
  expiresAt: number;
}

export interface TeamContentNotice {
  id: string;
  kind: 'owner-recovered' | 'devices-replaced';
  accountId: string;
  /** Who owned the team before. */
  fromId: string;
  /** Until somebody has read it here. */
  isNew: boolean;
}

export interface TeamContent {
  /** When everything here was last read from the server. */
  savedAt: number;
  name: string;
  /** Whether the company can get back in without a member, which says who can read the team. */
  isRecoverable: boolean;
  people: TeamPerson[];
  projects: TeamProject[];
  resources: TeamResource[];
  /** The approved devices of this account. */
  devices: TeamDeviceEntry[];
  waiting: TeamWaitingDevice[];
  notices: TeamContentNotice[];
  keyState: TeamKeyState;
  updatingSince: number;
  /** Older keys are still to come, and with them older content. */
  isFilling: boolean;
  /** How many things were left out because they did not pass a check. */
  rejected: number;
}

/** The lists as they came last. The last two are by scope, and were published in the team. */
export interface TeamLists {
  people: TeamPersonRow[];
  projects: TeamProjectRow[];
  devices: TeamDeviceRow[];
  requests: TeamRequestRow[];
  rekeys: TeamRekeyRow[];
  active: Record<string, TeamListEntry[]>;
  withdrawn: Record<string, TeamListEntry[]>;
}

/** What is saved of a team for people to read, and for the next pass to go on from. */
export interface TeamSavedContent {
  view: TeamContent;
  lists: TeamLists;
  /** The names of everybody who ever was in one of the lists. */
  names: Record<string, string>;
  /** What was published and opened, by scope and digest. */
  opened: Record<string, TeamOpenedObject>;
  /** The notices somebody has read here. */
  dismissed: string[];
}

const REQUEST_SECONDS = 48 * 3600;

export function emptyTeamLists(): TeamLists {
  return { people: [], projects: [], devices: [], requests: [], rekeys: [], active: {}, withdrawn: {} };
}

function kindOf(kind: number): 'computer' | 'phone' {
  return kind === 2 ? 'phone' : 'computer';
}

/** The way a record names an account or a project. */
export function teamHex(id: string): string {
  return id.split('-').join('');
}

function idOf(hex: string): string {
  return [hex.substring(0, 8), hex.substring(8, 12), hex.substring(12, 16), hex.substring(16, 20), hex.substring(20)]
    .join('-');
}

/** Everybody in the record and in the server's list. Who is only in the list has no approved device yet. */
export function teamPeople(record: TeamRecord, rows: TeamPersonRow[], names: Record<string, string>): TeamPerson[] {
  const { state } = record;
  const devices = new Map<string, number>();
  state.devices.forEach((device: TeamDevice): void => {
    if (!device.revoked && device.kind <= 2) {
      devices.set(device.account, (devices.get(device.account) ?? 0) + 1);
    }
  });
  const people: TeamPerson[] = [];
  const add = (accountId: string, isSuspended: boolean): void => {
    const hex = teamHex(accountId);
    const count = devices.get(hex) ?? 0;
    const role = state.owner === hex ? 'owner' : state.members.get(hex)?.role === 1 ? 'admin' : 'member';
    const status = isSuspended ? 'suspended' : state.members.has(hex) && count > 0 ? 'active' : 'waiting';
    people.push({ accountId, name: names[accountId] ?? '', role, status, devices: count });
  };
  const listed = new Set<string>();
  for (const row of rows) {
    listed.add(teamHex(row.accountId));
    add(row.accountId, row.status === 'suspended' || row.isDisabled);
  }
  for (const hex of state.members.keys()) {
    if (!listed.has(hex)) {
      add(idOf(hex), false);
    }
  }
  const rank = (role: TeamRole): number => (role === 'owner' ? 0 : role === 'admin' ? 1 : 2);
  return people.sort((a: TeamPerson, b: TeamPerson): number => rank(a.role) - rank(b.role));
}

/** Who is in a project, the leads first. */
export function teamProjectPeople(project: TeamRecord, team: TeamRecord): TeamProjectPerson[] {
  const people: TeamProjectPerson[] = [];
  project.state.members.forEach((_: TeamMember, hex: string): void => {
    if (isActiveTeamMember(project.state, team.state, hex)) {
      people.push({ accountId: idOf(hex), isLead: isProjectLead(project.state, team.state, hex) });
    }
  });
  return people.sort((a: TeamProjectPerson, b: TeamProjectPerson): number => Number(b.isLead) - Number(a.isLead));
}

/** The approved devices of an account, the newest first. */
export function teamDevicesOf(record: TeamRecord, accountId: string, rows: TeamDeviceRow[]): TeamDeviceEntry[] {
  const mine: TeamDevice[] = [];
  record.state.devices.forEach((device: TeamDevice): void => {
    if (!device.revoked && device.kind <= 2 && device.account === teamHex(accountId)) {
      mine.push(device);
    }
  });
  mine.sort((a: TeamDevice, b: TeamDevice): number => b.added - a.added);
  return mine.map((device: TeamDevice): TeamDeviceEntry => {
    const id = teamIdText(device.id);
    const row = rows.find(({ deviceId }): boolean => deviceId === id);
    const { commit } = record.commits[device.added];
    const signer = record.states[device.added].devices.get(encodeHex(commit.signer));
    return {
      id, kind: kindOf(device.kind), name: row?.name ?? '', model: row?.model ?? '', approvedAt: commit.time,
      approvedBy: signer === undefined || signer.account.length === 0 ? '' : idOf(signer.account),
      sign: encodeHex(device.sign), kem: encodeHex(device.kem),
    };
  });
}

/** Who asks to get in, the oldest request first. */
export function teamWaitingDevices(rows: TeamRequestRow[], names: Record<string, string>): TeamWaitingDevice[] {
  return rows.map((row: TeamRequestRow): TeamWaitingDevice => ({
    requestId: row.requestId, accountId: row.accountId, kind: kindOf(row.kind),
    name: row.personName.length > 0 ? row.personName : names[row.accountId] ?? '',
    deviceName: row.deviceName, model: row.deviceModel, isByLink: row.inviteId.length > 0,
    askedAt: row.expiresAt - REQUEST_SECONDS * 1000, expiresAt: row.expiresAt,
  })).sort((a: TeamWaitingDevice, b: TeamWaitingDevice): number => a.askedAt - b.askedAt);
}

/** What happened in the team since this account came in that it should know of. */
export function teamNoticesOf(record: TeamRecord, accountId: string, dismissed: string[]): TeamContentNotice[] {
  const me = teamHex(accountId);
  const since = record.state.members.get(me)?.since;
  return record.notices
    .filter(({ account, kind, seq }: TeamNotice): boolean =>
      since !== undefined && seq > since && (kind === 'owner-recovered' || account !== me))
    .map(({ kind, seq, account, from }: TeamNotice): TeamContentNotice => {
      const id = `${kind}-${seq}`;
      return {
        id, kind, accountId: idOf(account), fromId: from.length > 0 ? idOf(from) : '', isNew: !dismissed.includes(id),
      };
    });
}
