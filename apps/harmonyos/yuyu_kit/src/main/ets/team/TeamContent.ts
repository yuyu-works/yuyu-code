// What people read about a team: names, roles and texts, the way the last pass over it left them.

import { encodeHex } from '../crypto/BaseEncoding';
import type { TeamChainState, TeamDevice, TeamMember } from '../crypto/TeamChain';
import { isActiveTeamMember, isProjectLead, isTeamManager } from '../crypto/TeamChain';
import { teamFingerprint } from '../crypto/TeamHpke';
import type { TeamDeviceRow, TeamInviteRow, TeamPersonRow, TeamProjectRow, TeamRekeyRow } from './TeamHttp';
import type { TeamListEntry, TeamOpenedObject, TeamRepository } from './TeamObjects';
import type { TeamNotice, TeamRecord } from './TeamRecord';
import type { TeamCheckedRequest } from './TeamRequests';
import { teamIdText } from './TeamKeys';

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

/**
 * `waiting` for somebody to hand over the newest key, or `broken`: one came and does not open anything. `unknown` until
 * the record was read that says which key it is.
 */
export type TeamKeyState = 'open' | 'waiting' | 'broken' | 'unknown';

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
  /** How many of them the project uses, also those that are not here. */
  inUse: number;
  keyState: TeamKeyState;
  /** Something in the project has not come yet or cannot be read, so what is missing here may be there. */
  isPartial: boolean;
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
  /** Six groups of digits that stand for its keys. */
  fingerprint: string;
  /**
   * - `active`: it can be used, as far as anybody knows.
   * - `leaving`: the server lets it do nothing more, which has still to get on the record.
   * - `abandoned`: it was this phone, which has destroyed its keys since.
   */
  standing: 'active' | 'leaving' | 'abandoned';
}

/**
 * Who can let this phone into a team.
 * - `own-phone`, `own-computer`: another device of the account, and nobody else.
 * - `others`: the owner or an admin, since the account has no device in there.
 * - `lost-devices`: the same, once those are taken out that nobody has any more.
 * - `recovery-code`: nobody lets the owner in, so it takes a computer and the recovery code.
 */
export type TeamWayIn = 'own-phone' | 'own-computer' | 'others' | 'lost-devices' | 'recovery-code';

/** A device that asks to get into the team. */
export interface TeamWaitingDevice {
  requestId: string;
  accountId: string;
  kind: 'computer' | 'phone';
  /** Whose it is. */
  name: string;
  deviceName: string;
  model: string;
  /** Six groups of digits that stand for its keys. */
  fingerprint: string;
  /** What brought them: a link on the web, one for the app, or an invitation that anybody could use. */
  invite: '' | 'web' | 'app' | 'open';
  /** Who sent that last kind of invitation, or ''. */
  inviterId: string;
  /** The project that comes with it, '' for none or one that this account is not in. */
  projectId: string;
  /** They had devices in the team before and have none now. */
  isReturning: boolean;
  askedAt: number;
  expiresAt: number;
}

/** A device that waited here and was let in since, or turned down from here. */
export interface TeamHandledDevice {
  requestId: string;
  accountId: string;
  kind: 'computer' | 'phone';
  name: string;
  isApproved: boolean;
  /** Whose device let it in, or '' for one that is nobody's. Only this account's own refusals are known, as ''. */
  by: string;
  /** In milliseconds, by the clock of that device. */
  at: number;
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
  /** The names of everybody the server ever told of here, by account, also when they are no longer in the team. */
  names: Record<string, string>;
  projects: TeamProject[];
  resources: TeamResource[];
  /** The approved devices of this account. */
  devices: TeamDeviceEntry[];
  waiting: TeamWaitingDevice[];
  /** The latest first. */
  handled: TeamHandledDevice[];
  notices: TeamContentNotice[];
  keyState: TeamKeyState;
  /** The same for what was published for the whole team. */
  isPartial: boolean;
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
  requests: TeamCheckedRequest[];
  invites: TeamInviteRow[];
  rekeys: TeamRekeyRow[];
  active: Record<string, TeamListEntry[]>;
  withdrawn: Record<string, TeamListEntry[]>;
}

/** A device that this one let in, for as long as it may still lack keys. */
export interface TeamOwedKeys {
  deviceId: string;
  /** Until when its approval may still get into the record, in milliseconds. */
  until: number;
  /** The scopes whose keys it was given. */
  done: string[];
  /** Keep partial receipts separate from keys another phone may have to supply. */
  projects?: TeamProjectBackfill[];
}

/** A run of epochs a project peer may still need. The device ID is hex, as in the verified record. */
export interface TeamMissingKeys {
  device: string;
  first: number;
  last: number;
}

/** A full slot is not a receipt. Keep it away from the other epochs and bound its retries. */
export interface TeamDeliveryConflict {
  device: string;
  epoch: number;
  attempts: number;
  retryAt: number;
}

/** Only a hint for finding work. Eligibility comes from both current records on each attempt. */
export interface TeamProjectBackfill {
  projectId: string;
  nextCommit: number;
  pending: TeamMissingKeys[];
  conflicts?: TeamDeliveryConflict[];
  /** A refusal may reflect a pending removal. Recheck later without losing the batch. */
  refusedUntil?: number;
}

/** What is saved of a team for people to read, and for the next pass to go on from. */
export interface TeamSavedContent {
  view: TeamContent;
  lists: TeamLists;
  /** The devices that no longer wait here, as long as nothing says what became of them. */
  gone: TeamWaitingDevice[];
  /** What was published and opened, by scope and digest. */
  opened: Record<string, TeamOpenedObject>;
  /** The notices somebody has read here. */
  dismissed: string[];
  /** The requests that are not for this device to answer any more. */
  aside: string[];
  owed: TeamOwedKeys[];
  backfill?: TeamProjectBackfill[];
  /** Next project to try before spending the rest of the pass on resources. */
  nextDelivery?: string;
  /** The scopes whose published objects somebody new cannot open yet, because this device let them in. */
  toWrap: string[];
}

const REQUEST_SECONDS = 48 * 3600;
const MOST_HANDLED = 20;

export function emptyTeamLists(): TeamLists {
  return { people: [], projects: [], devices: [], requests: [], invites: [], rekeys: [], active: {}, withdrawn: {} };
}

function kindOf(kind: number): 'computer' | 'phone' {
  return kind === 2 ? 'phone' : 'computer';
}

/** The way a record names an account or a project. */
export function teamHex(id: string): string {
  return id.split('-').join('');
}

/** The same ID the way the server writes it. */
export function teamIdOf(hex: string): string {
  return [hex.substring(0, 8), hex.substring(8, 12), hex.substring(12, 16), hex.substring(16, 20), hex.substring(20)]
    .join('-');
}

/** The role of somebody who is in a record. */
export function teamRoleOf({ members, owner }: TeamChainState, hex: string): TeamRole {
  return owner === hex ? 'owner' : members.get(hex)?.role === 1 ? 'admin' : 'member';
}

/** How many devices of each account are approved, without `except`. */
function countDevices(record: TeamRecord, except: string = ''): Map<string, number> {
  const devices = new Map<string, number>();
  record.state.devices.forEach((device: TeamDevice): void => {
    if (!device.revoked && device.kind <= 2 && teamIdText(device.id) !== except) {
      devices.set(device.account, (devices.get(device.account) ?? 0) + 1);
    }
  });
  return devices;
}

/**
 * Everybody in the record and in the server's list. Who is only in the list has no approved device yet. `except` is a
 * device that does not count.
 */
export function teamPeople(
  record: TeamRecord, rows: TeamPersonRow[], names: Record<string, string>, except: string = '',
): TeamPerson[] {
  const { state } = record;
  const devices = countDevices(record, except);
  const people: TeamPerson[] = [];
  const add = (accountId: string, isSuspended: boolean): void => {
    const hex = teamHex(accountId);
    const count = devices.get(hex) ?? 0;
    const role = teamRoleOf(state, hex);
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
      add(teamIdOf(hex), false);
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
      people.push({ accountId: teamIdOf(hex), isLead: isProjectLead(project.state, team.state, hex) });
    }
  });
  return people.sort((a: TeamProjectPerson, b: TeamProjectPerson): number => Number(b.isLead) - Number(a.isLead));
}

/**
 * The approved devices of an account, the newest first, without `except`. `abandoned` are those whose keys this phone
 * has destroyed.
 */
export async function teamDevicesOf(
  record: TeamRecord, accountId: string, { devices: rows, rekeys }: Pick<TeamLists, 'devices' | 'rekeys'>,
  except: string = '', abandoned: string[] = [],
): Promise<TeamDeviceEntry[]> {
  const leaving = rekeys.filter(({ reason }: TeamRekeyRow): boolean => reason === 'device_revoked')
    .map(({ deviceId }: TeamRekeyRow): string => deviceId);
  const mine: TeamDevice[] = [];
  record.state.devices.forEach((device: TeamDevice): void => {
    if (!device.revoked && device.kind <= 2 && device.account === teamHex(accountId) &&
      teamIdText(device.id) !== except) {
      mine.push(device);
    }
  });
  mine.sort((a: TeamDevice, b: TeamDevice): number => b.added - a.added);
  return Promise.all(mine.map(async (device: TeamDevice): Promise<TeamDeviceEntry> => {
    const id = teamIdText(device.id);
    const row = rows.find(({ deviceId }): boolean => deviceId === id);
    return {
      id, kind: kindOf(device.kind), name: row?.name ?? '', model: row?.model ?? '',
      approvedAt: record.commits[device.added].commit.time, approvedBy: teamSignerOf(record, device.added),
      fingerprint: await teamFingerprint(device.sign, device.kem),
      standing: leaving.includes(id) ? 'leaving' : abandoned.includes(id) ? 'abandoned' : 'active',
    };
  }));
}

/** Who can let a phone of an account into a team that it is not in. */
export function teamWayIn({ devices, people }: TeamContent, accountId: string): TeamWayIn {
  const known = devices.filter(({ standing }: TeamDeviceEntry): boolean => standing !== 'leaving');
  const usable = known.filter(({ standing }: TeamDeviceEntry): boolean => standing === 'active');
  if (usable.length > 0) {
    return usable.some(({ kind }: TeamDeviceEntry): boolean => kind === 'phone') ? 'own-phone' : 'own-computer';
  }
  if (people.some((person: TeamPerson): boolean => person.accountId === accountId && person.role === 'owner')) {
    return 'recovery-code';
  }
  return known.length > 0 ? 'lost-devices' : 'others';
}

/** Whose device signed a commit of the team, or '' when that belongs to nobody. */
export function teamSignerOf(record: TeamRecord, seq: number): string {
  const account = record.states[seq].devices.get(encodeHex(record.commits[seq].commit.signer))?.account ?? '';
  return account.length > 0 ? teamIdOf(account) : '';
}

/** What tells who asks to get in. */
export interface TeamAskers {
  names: Record<string, string>;
  invites: TeamInviteRow[];
  /** Everybody the server has in the team, or null while that is not known. */
  people: TeamPersonRow[] | null;
}

/** Whether the server takes somebody for a member who may use the team now. */
export function isInTeamList(people: TeamPersonRow[], id: string): boolean {
  return people.some(({ accountId, isDisabled, status }: TeamPersonRow): boolean =>
    accountId === id && status !== 'suspended' && !isDisabled);
}

/** The open invitation that brought whoever made a request, if one did. */
export function teamInviteOf(row: TeamCheckedRequest, invites: TeamInviteRow[]): TeamInviteRow | null {
  const isTheirs = ({ accountId, claimedBy, id }: TeamInviteRow): boolean =>
    accountId.length === 0 && claimedBy === row.accountId && (row.inviteId.length === 0 || id === row.inviteId);
  return invites.find(isTheirs) ?? null;
}

/**
 * The devices that an account may let in, the latest request first: its own, and for the owner and admins those of
 * people who have none in the team. Only the recovery code brings back an owner without devices.
 */
export function teamWaitingDevices(
  record: TeamRecord, accountId: string, rows: TeamCheckedRequest[], askers: TeamAskers,
): TeamWaitingDevice[] {
  const { state } = record;
  const { invites, names, people } = askers;
  const devices = countDevices(record);
  const me = teamHex(accountId);
  const waiting: TeamWaitingDevice[] = [];
  for (const row of rows) {
    const whose = teamHex(row.accountId);
    const isMine = whose === me;
    const invite = isMine ? null : teamInviteOf(row, invites);
    // Whoever is not in the team came by an invitation. Once that is over, nobody can let them in.
    const isExpected = invite !== null || people === null || isInTeamList(people, row.accountId);
    const isTheirs = isMine || (isTeamManager(state, me) && whose !== state.owner && !devices.has(whose) && isExpected);
    if (!isTheirs || record.approvals.has(teamHex(row.requestId))) {
      continue;
    }
    waiting.push({
      requestId: row.requestId, accountId: row.accountId, kind: kindOf(row.kind),
      name: row.personName.length > 0 ? row.personName : names[row.accountId] ?? '',
      deviceName: row.deviceName, model: row.deviceModel, fingerprint: row.fingerprint,
      invite: invite === null ? row.invite : 'open', inviterId: invite?.inviterId ?? '',
      projectId: invite?.projectId ?? '', isReturning: record.withoutDevices.has(whose),
      askedAt: row.expiresAt - REQUEST_SECONDS * 1000,
      expiresAt: Math.min(row.expiresAt, invite?.expiresAt ?? row.expiresAt),
    });
  }
  return waiting.sort((a: TeamWaitingDevice, b: TeamWaitingDevice): number => b.askedAt - a.askedAt);
}

/** Whether only somebody who leads the project that comes with a device can let it in, and this account does not. */
export function teamNeedsLead(view: TeamContent, device: TeamWaitingDevice, me: string): boolean {
  const people = view.projects.find(({ id }: TeamProject): boolean => id === device.projectId)?.people ?? [];
  return people.length > 0 && !people.some(({ accountId, isLead }: TeamProjectPerson): boolean =>
    isLead && accountId === me);
}

/** What the record says of the devices in `gone`, before those that were known already. */
export function teamHandledDevices(
  record: TeamRecord, gone: TeamWaitingDevice[], known: TeamHandledDevice[],
): TeamHandledDevice[] {
  const added: TeamHandledDevice[] = [];
  for (const { requestId, accountId, kind, name } of gone) {
    const seq = record.approvals.get(teamHex(requestId));
    if (seq !== undefined) {
      added.push({
        requestId, accountId, kind, name, isApproved: true, by: teamSignerOf(record, seq),
        at: record.commits[seq].commit.time * 1000,
      });
    }
  }
  return latestHandled(added.concat(known));
}

export function latestHandled(devices: TeamHandledDevice[]): TeamHandledDevice[] {
  return [...devices].sort((a: TeamHandledDevice, b: TeamHandledDevice): number => b.at - a.at).slice(0, MOST_HANDLED);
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
        id, kind, accountId: teamIdOf(account), fromId: from.length > 0 ? teamIdOf(from) : '',
        isNew: !dismissed.includes(id),
      };
    });
}
