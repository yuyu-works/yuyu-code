// What the record of a team says about this device's own request, and what is still missing before that counts: the
// answer to the code that this device showed, digits that the user compared, or a look at what team it is.

import { bytesEqual, encodeHex } from '../crypto/BaseEncoding';
import type { TeamChainState, TeamDevice } from '../crypto/TeamChain';
import type { TeamOperation } from '../crypto/TeamCommit';
import { teamFingerprint } from '../crypto/TeamHpke';
import { teamHex, teamIdOf } from './TeamContent';
import { teamIdText } from './TeamKeys';
import type { TeamFacts, TeamOwnRequest, TeamRecovery } from './TeamKeys';
import type { TeamRecord } from './TeamRecord';

export interface TeamVerdict {
  /**
   * - `nothing`: nobody let this device in so far.
   * - `revoked`: it was let in and taken out again.
   * - `scanned`: `signer` read its code. Whether it gave the answer to that is still to be looked up.
   * - `unconfirmed`: it is in as soon as the user says that the digits are the same.
   * - `unreviewed`: it is in as soon as the user says that `facts` are about the team they meant.
   * - `good`: it is in.
   * - `refused`: this approval does not count.
   */
  says: 'nothing' | 'revoked' | 'scanned' | 'unconfirmed' | 'unreviewed' | 'good' | 'refused';
  signer: TeamDevice | null;
  facts: TeamFacts | null;
}

/** The ways to let a device in, as the record names them. */
const BY_CODE = 1;
const BY_MANAGER = 4;
const PHONE = 2;
const COMPANY = 2;
const COMPANY_DEVICE = 5;

function verdict(
  says: TeamVerdict['says'], signer: TeamDevice | null = null, facts: TeamFacts | null = null
): TeamVerdict {
  return { says, signer, facts };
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

export async function judgeTeamApproval(
  record: TeamRecord, request: TeamOwnRequest, accountId: string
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
    return verdict('refused');
  }
  if (op.method === BY_CODE) {
    return verdict('scanned', signer);
  }
  const { check } = request;
  if (check === null || check.deviceId !== teamIdText(signer.id) || !bytesEqual(check.sign, signer.sign)) {
    return verdict('refused');
  }
  if (!check.isConfirmed) {
    return verdict('unconfirmed');
  }
  // A device of the account's own says enough about the team.
  if (op.method !== BY_MANAGER) {
    return verdict('good');
  }
  const facts: TeamFacts = {
    ownerId: teamIdOf(record.state.owner), approverId: teamIdOf(signer.account),
    recovery: await teamRecoveryOf(record.state), wasPreviewed: false,
  };
  return request.isReviewed && sameTeamFacts(request.facts, facts)
    ? verdict('good')
    : verdict('unreviewed', null, facts);
}
