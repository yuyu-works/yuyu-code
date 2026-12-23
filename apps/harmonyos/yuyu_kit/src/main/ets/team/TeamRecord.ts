// The record of a team, or of one of its projects: every commit since the first, and what they add up to. A commit only
// gets in here after it was checked against the ones before it.

import { bytesEqual, decodeBase64, decodeHex, encodeBase64, encodeHex } from '../crypto/BaseEncoding';
import { teamCryptoCheck, TeamCryptoError } from '../crypto/TeamCbor';
import { initialTeamState, reapplyTeamCommit, receiveTeamCommit, teamObjectKey } from '../crypto/TeamChain';
import type { TeamChainState, TeamDevice, TeamPublication } from '../crypto/TeamChain';
import { parseTeamCommit } from '../crypto/TeamCommit';
import type { TeamCommit, TeamOperation } from '../crypto/TeamCommit';
import { teamDomainDigest } from '../crypto/TeamHpke';
import type { TeamScope } from '../crypto/TeamHpke';
import type { TeamVerifiedCommit } from '../crypto/TeamLocal';
import { teamHeadMatches } from '../crypto/TeamSuite';
import type { TeamChainHead } from '../crypto/TeamSuite';
import type { TeamApi, TeamChainPage, TeamChainRow } from './TeamHttp';

/** Something in the record that people are told about. The accounts are hex. */
export interface TeamNotice {
  /** The company made somebody else the owner, or a person came back after losing every device. */
  kind: 'owner-recovered' | 'devices-replaced';
  seq: number;
  account: string;
  /** Who owned the team before. */
  from: string;
}

export interface TeamRecord {
  scope: TeamScope;
  rows: TeamChainRow[];
  commits: TeamVerifiedCommit[];
  /** What held after each commit. */
  states: TeamChainState[];
  /** What holds now. */
  state: TeamChainState;
  /** What tells the right key of an epoch from another one. */
  keyChecks: Map<number, Uint8Array>;
  /** Every published version of an object, by its key. */
  published: Map<string, Map<number, TeamPublication>>;
  notices: TeamNotice[];
  /** The accounts that had devices and have none now. */
  withoutDevices: Set<string>;
  /** The commits that let a device in, by the request it had made. */
  approvals: Map<string, number>;
}

/**
 * A record with the commits that passed, and why the next one did not. `fault` is empty when all of them did, and
 * `sync_required` when the next one refers to a team commit that is not here.
 */
export interface TeamRecordCheck {
  record: TeamRecord;
  fault: string;
}

export interface TeamPull {
  /**
   * 'whole' goes up to the last commit the server has, and 'more' stops before it. 'shorter' and 'other' are servers
   * that no longer have the commits this device checked.
   */
  found: 'whole' | 'more' | 'shorter' | 'other';
  rows: TeamChainRow[];
}

export function emptyTeamRecord(scope: TeamScope, mode: 1 | 2): TeamRecord {
  return {
    scope,
    rows: [],
    commits: [],
    states: [],
    state: initialTeamState(scope, mode),
    keyChecks: new Map<number, Uint8Array>(),
    published: new Map<string, Map<number, TeamPublication>>(),
    notices: [],
    withoutDevices: new Set<string>(),
    approvals: new Map<string, number>(),
  };
}

function copyOf(record: TeamRecord): TeamRecord {
  return {
    scope: record.scope,
    rows: record.rows.slice(),
    commits: record.commits.slice(),
    states: record.states.slice(),
    state: record.state,
    keyChecks: new Map<number, Uint8Array>(record.keyChecks),
    published: new Map<string, Map<number, TeamPublication>>(record.published),
    notices: record.notices.slice(),
    withoutDevices: new Set<string>(record.withoutDevices),
    approvals: new Map<string, number>(record.approvals),
  };
}

function bytesOf(text: string): Uint8Array {
  const bytes = decodeBase64(text);
  teamCryptoCheck(bytes !== null && encodeBase64(bytes) === text, 'invalid_format');
  return bytes as Uint8Array;
}

function hasDevice(state: TeamChainState, account: string): boolean {
  let found = false;
  state.devices.forEach((device: TeamDevice): void => {
    found = found || (!device.revoked && device.kind <= 2 && device.account === account);
  });
  return found;
}

/** Takes down what an operation of a team's own record means for the people in it. */
function notice(record: TeamRecord, commit: TeamCommit, op: TeamOperation, next: TeamChainState): void {
  if (op.target === undefined) {
    return;
  }
  const id = encodeHex(op.target);
  if (op.code === 5 && record.state.devices.get(encodeHex(commit.signer))?.kind === 5) {
    record.notices.push({ kind: 'owner-recovered', seq: commit.seq, account: id, from: record.state.owner });
  } else if (op.code === 7) {
    const account = record.state.devices.get(id)?.account ?? '';
    if (account.length > 0 && !hasDevice(next, account)) {
      record.withoutDevices.add(account);
    }
  } else if (op.code === 6 && commit.seq > 0 && record.withoutDevices.delete(id)) {
    record.notices.push({ kind: 'devices-replaced', seq: commit.seq, account: id, from: '' });
  }
}

/** Checks one commit and adds it. Without `receiptKeys` it is one that this device checked before. */
async function append(
  record: TeamRecord,
  row: TeamChainRow,
  receiptKeys: ReadonlyArray<Uint8Array> | null,
  team: TeamRecord | null
): Promise<void> {
  const body = bytesOf(row.body);
  const commit = parseTeamCommit(body, receiptKeys === null);
  const hash = await teamDomainDigest('commit-hash', [body]);
  teamCryptoCheck(commit.seq === row.seq && bytesEqual(hash, bytesOf(row.hash)), 'chain_conflict');
  let teamState: TeamChainState | undefined = undefined;
  if (record.scope.project !== undefined) {
    teamCryptoCheck(commit.teamHead !== undefined && team !== null, 'chain_conflict');
    teamState = (team as TeamRecord).states[(commit.teamHead as TeamChainHead).seq];
    teamCryptoCheck(teamState !== undefined, 'sync_required');
  }
  const next = receiptKeys === null
    ? await reapplyTeamCommit(record.state, body, teamState)
    : await receiveTeamCommit(
      record.state,
      { body, signature: bytesOf(row.signature) },
      bytesOf(row.receipt),
      receiptKeys,
      teamState
    );

  const account = (teamState ?? record.state).devices.get(encodeHex(commit.signer))?.account ?? '';
  for (let i = 0; i < commit.ops.length; i++) {
    const op = commit.ops[i];
    if (op.code === 9 || op.code === 28) {
      const key = teamObjectKey(op.type as number, op.target as Uint8Array);
      const versions = new Map<number, TeamPublication>(record.published.get(key));
      versions.set(op.version as number, next.publications.get(key) as TeamPublication);
      record.published.set(key, versions);
    } else if (teamState === undefined) {
      notice(record, commit, op, next);
      if (op.request !== undefined) {
        record.approvals.set(encodeHex(op.request), commit.seq);
      }
    }
  }
  if (next.epoch > record.state.epoch) {
    record.keyChecks.set(next.epoch, next.check as Uint8Array);
  }
  record.rows.push(row);
  record.commits.push({ commit, hash, account: account.length > 0 ? decodeHex(account) : undefined });
  record.states.push(next);
  record.state = next;
}

/** Checks `rows` one after the other. The record they go on from stays as it is. */
export async function extendTeamRecord(
  before: TeamRecord,
  rows: ReadonlyArray<TeamChainRow>,
  receiptKeys: ReadonlyArray<Uint8Array>,
  team: TeamRecord | null = null
): Promise<TeamRecordCheck> {
  const record = copyOf(before);
  for (const row of rows) {
    try {
      await append(record, row, receiptKeys, team);
    } catch (error) {
      if (!(error instanceof TeamCryptoError)) {
        throw error;
      }
      return { record, fault: error.code };
    }
  }
  return { record, fault: '' };
}

/**
 * Opens saved rows without checking their signatures again. `head` is the last commit this device checked, and comes
 * from storage nobody else can write to: every commit up to it is tied to it by its hash. Null when they do not match.
 */
export async function reopenTeamRecord(
  scope: TeamScope,
  mode: 1 | 2,
  rows: ReadonlyArray<TeamChainRow>,
  head: TeamChainHead,
  team: TeamRecord | null = null
): Promise<TeamRecord | null> {
  const record = emptyTeamRecord(scope, mode);
  try {
    for (let i = 0; i <= head.seq && i < rows.length; i++) {
      await append(record, rows[i], null, team);
    }
  } catch (error) {
    if (error instanceof TeamCryptoError) {
      return null;
    }
    throw error;
  }
  return teamHeadMatches(head, record.state.head) ? record : null;
}

/** Whether `head` is one of the commits of a record. */
export function holdsTeamHead(record: TeamRecord, head: TeamChainHead): boolean {
  return head.seq < record.states.length && teamHeadMatches(head, record.states[head.seq].head);
}

/** Asks for the commits after the ones this device has. What comes is not checked yet. */
export async function pullTeamChain(
  api: TeamApi,
  teamId: string,
  projectId: string,
  known: ReadonlyArray<TeamChainRow>
): Promise<TeamPull> {
  const rows: TeamChainRow[] = [];
  let page: TeamChainPage = await api.chain(teamId, projectId, known.length);
  if (known.length > 0) {
    const last = known[known.length - 1];
    if (page.headSeq < last.seq) {
      return { found: 'shorter', rows };
    }
    if (page.headSeq === last.seq) {
      return { found: page.headHash === last.hash ? 'whole' : 'other', rows };
    }
  }
  while (page.commits.length > 0) {
    for (let i = 0; i < page.commits.length; i++) {
      rows.push(page.commits[i]);
    }
    if (!page.hasMore) {
      break;
    }
    page = await api.chain(teamId, projectId, known.length + rows.length);
  }
  return { found: known.length + rows.length > page.headSeq ? 'whole' : 'more', rows };
}
