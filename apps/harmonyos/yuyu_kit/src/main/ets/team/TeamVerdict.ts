// What the record of a team says about this device's own request, and what is still missing before that counts: the
// answer to the code that this device showed, digits that the user compared, or a look at what team it is. Whoever came
// by a link that names the record needs none of these when the link itself let them in.

import { bytesEqual, encodeHex } from '../crypto/BaseEncoding';
import type { TeamChainState, TeamDevice } from '../crypto/TeamChain';
import type { TeamOperation } from '../crypto/TeamCommit';
import { teamFingerprint } from '../crypto/TeamHpke';
import { parseTeamEnrollment } from '../crypto/TeamIdentity';
import { teamHex, teamIdOf } from './TeamContent';
import { teamIdText } from './TeamKeys';
import type { TeamFacts, TeamOwnInvite, TeamOwnRequest, TeamRecovery } from './TeamKeys';
import { holdsTeamHead } from './TeamRecord';
import type { TeamRecord } from './TeamRecord';

export interface TeamVerdict {
  /**
   * - `nothing`: nobody let this device in so far.
   * - `revoked`: it was let in and taken out again.
   * - `scanned`: `signer` read its code. Whether it gave the answer to that is still to be looked up.
   * - `unconfirmed`: it is in as soon as the user says that the digits are the same.
   * - `unreviewed`: it is in as soon as the user says that `facts` are about the team they meant.
   * - `good`: it is in.
   * - `changed`: others can open the team, by what is in `facts`, than the user was told before they joined.
   * - `refused`: this approval does not count.
   */
  says: 'nothing' | 'revoked' | 'scanned' | 'unconfirmed' | 'unreviewed' | 'good' | 'changed' | 'refused';
  signer: TeamDevice | null;
  facts: TeamFacts | null;
  /** What was wrong when it does not count, for the server to know. */
  fault: string;
}

/** The ways to let a device in, as the record names them. */
const BY_CODE = 1;
const BY_LINK = 3;
const BY_MANAGER = 4;
const PHONE = 2;
const COMPANY = 2;
const COMPANY_DEVICE = 5;

/** Nothing shows that whoever approved the device had its digits or its link. */
const NOT_RIGHT = 'invalid_signature';
/** The record is not the one that it was said to be. */
const NOT_THE_SAME = 'chain_conflict';

function verdict(
  says: TeamVerdict['says'], signer: TeamDevice | null = null, facts: TeamFacts | null = null
): TeamVerdict {
  return { says, signer, facts, fault: '' };
}

function refusal(fault: string): TeamVerdict {
  return { says: 'refused', signer: null, facts: null, fault };
}

/** Who can open the team besides the devices of its members. */
export async function teamRecoveryOf(state: TeamChainState): Promise<TeamRecovery> {
  const company = [...state.devices.values()].find(({ kind, revoked }: TeamDevice): boolean =>
    kind === COMPANY_DEVICE && !revoked);
  return {
    isByCompany: state.recovery === COMPANY,
    fingerprint: company === undefined ? '' : await teamFingerprint(company.sign, company.kem),
  };
}

export function sameTeamFacts(a: TeamFacts | null, b: TeamFacts | null): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function sameRecovery(a: TeamRecovery, b: TeamRecovery): boolean {
  return a.isByCompany === b.isByCompany && a.fingerprint === b.fingerprint;
}

/** `invite` is what the account came by, or null. */
export async function judgeTeamApproval(
  record: TeamRecord, request: TeamOwnRequest, invite: TeamOwnInvite | null, accountId: string
): Promise<TeamVerdict> {
  const device = record.state.devices.get(teamHex(request.device.id));
  if (device === undefined) {
    return verdict('nothing');
  }
  if (device.revoked) {
    return verdict('revoked');
  }
  const { commit } = record.commits[device.added];
  const op = commit.ops.find(({ code, keys }: TeamOperation): boolean =>
    code === 6 && keys !== undefined && bytesEqual(keys.sign, request.device.sign));
  const signer = record.states[device.added].devices.get(encodeHex(commit.signer));
  if (device.account !== teamHex(accountId) || device.kind !== PHONE || op === undefined || signer === undefined) {
    return refusal(NOT_RIGHT);
  }
  const anchor = invite?.anchor ?? null;
  if (anchor !== null && !holdsTeamHead(record, anchor)) {
    return refusal(NOT_THE_SAME);
  }
  if (op.method === BY_CODE) {
    return verdict('scanned', signer);
  }
  const { check } = request;
  if (op.method === BY_LINK) {
    // It takes a link that names the record, and a request that showed that this device has it.
    if (anchor === null || parseTeamEnrollment(request.body).mac === undefined) {
      return refusal(NOT_RIGHT);
    }
  } else if (check === null || check.deviceId !== teamIdText(signer.id) || !bytesEqual(check.sign, signer.sign)) {
    return refusal(NOT_RIGHT);
  } else if (!check.isConfirmed) {
    return verdict('unconfirmed');
  } else if (op.method !== BY_MANAGER) {
    // A device of the account's own says enough about the team.
    return verdict('good');
  }
  const preview = invite?.preview ?? null;
  const facts: TeamFacts = {
    ownerId: teamIdOf(record.state.owner), approverId: teamIdOf(signer.account),
    recovery: await teamRecoveryOf(record.state), wasPreviewed: preview !== null,
  };
  if (preview !== null && !sameRecovery(preview, facts.recovery)) {
    return { says: 'changed', signer: null, facts, fault: NOT_THE_SAME };
  }
  const isKnown = anchor !== null && preview === null;
  return isKnown || (request.isReviewed && sameTeamFacts(request.facts, facts))
    ? verdict('good')
    : verdict('unreviewed', null, facts);
}
