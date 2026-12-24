// Team key protocol Suite 1 chain state machine (protocol sections 3.2-3.7, 7.3, 8.2, 8.5, 9).
// Pure strict ArkTS, reusing TeamEd25519 and TeamHpke primitives.

import { bytesEqual, encodeHex } from './BaseEncoding';
import { currentCryptoPrimitives } from './Primitives';
import type { CryptoPrimitives } from './Primitives';
import {
  compareUnsignedBytes,
  encodeTeamCbor,
  TeamCborValue,
  teamCryptoCheck,
} from './TeamCbor';
import { parseTeamCommit } from './TeamCommit';
import type { TeamAnchor, TeamCommit, TeamOperation } from './TeamCommit';
import { teamEd25519Verify } from './TeamEd25519';
import { teamDeviceId, teamDomainDigest, teamDomainMessage, teamRecipientsHash } from './TeamHpke';
import type { TeamScope } from './TeamHpke';
import {
  checkTeamUuidV4Bytes,
  encodeTeamHead,
  sameTeamScope,
  teamHeadMatches,
  verifyTeamReceipt,
} from './TeamSuite';
import type { TeamChainHead, TeamDeviceKeys, TeamSignedRecord } from './TeamSuite';

export interface TeamDevice {
  id: Uint8Array;
  sign: Uint8Array;
  kem: Uint8Array;
  kind: number;
  account: string;
  revoked: boolean;
  added: number;
}

export interface TeamMember {
  role: number;
  since: number;
  epoch: number;
}

export interface TeamPublication {
  type: number;
  id: Uint8Array;
  version: number;
  digest: Uint8Array;
  signer: Uint8Array;
  previous: TeamChainHead;
  team: TeamChainHead;
}

export interface TeamChainState {
  instance: Uint8Array;
  team: Uint8Array;
  project?: Uint8Array;
  mode: number;
  recovery: number;
  owner: string;
  head?: TeamChainHead;
  teamHead?: TeamChainHead;
  members: Map<string, TeamMember>;
  devices: Map<string, TeamDevice>;
  recovering: boolean;
  epoch: number;
  check?: Uint8Array;
  recipients: Uint8Array[];
  publications: Map<string, TeamPublication>;
}

export function initialTeamState(scope: TeamScope, mode: 1 | 2): TeamChainState {
  return {
    instance: scope.instance.slice(),
    team: scope.team.slice(),
    project: scope.project !== undefined ? scope.project.slice() : undefined,
    mode,
    recovery: 0,
    owner: '',
    members: new Map<string, TeamMember>(),
    devices: new Map<string, TeamDevice>(),
    recovering: false,
    epoch: 0,
    recipients: [],
    publications: new Map<string, TeamPublication>(),
  };
}

function cloneHead(head: TeamChainHead): TeamChainHead {
  return { seq: head.seq, hash: head.hash.slice() };
}

export function cloneTeamState(state: TeamChainState): TeamChainState {
  const members = new Map<string, TeamMember>();
  state.members.forEach((m: TeamMember, k: string): void => {
    members.set(k, { role: m.role, since: m.since, epoch: m.epoch });
  });
  const devices = new Map<string, TeamDevice>();
  state.devices.forEach((d: TeamDevice, k: string): void => {
    devices.set(k, {
      id: d.id.slice(),
      sign: d.sign.slice(),
      kem: d.kem.slice(),
      kind: d.kind,
      account: d.account,
      revoked: d.revoked,
      added: d.added,
    });
  });
  const publications = new Map<string, TeamPublication>();
  state.publications.forEach((p: TeamPublication, k: string): void => {
    publications.set(k, {
      type: p.type,
      id: p.id.slice(),
      version: p.version,
      digest: p.digest.slice(),
      signer: p.signer.slice(),
      previous: cloneHead(p.previous),
      team: cloneHead(p.team),
    });
  });
  const recipients: Uint8Array[] = [];
  for (let i = 0; i < state.recipients.length; i++) {
    recipients.push(state.recipients[i].slice());
  }
  return {
    instance: state.instance.slice(),
    team: state.team.slice(),
    project: state.project !== undefined ? state.project.slice() : undefined,
    mode: state.mode,
    recovery: state.recovery,
    owner: state.owner,
    head: state.head !== undefined ? cloneHead(state.head) : undefined,
    teamHead: state.teamHead !== undefined ? cloneHead(state.teamHead) : undefined,
    members,
    devices,
    recovering: state.recovering,
    epoch: state.epoch,
    check: state.check !== undefined ? state.check.slice() : undefined,
    recipients,
    publications,
  };
}

/**
 * Where a commit starts from. Its members, devices and publications are the ones of the state before: a commit puts new
 * ones in their place and never changes one. Copying each of them made a record grow with the square of its length.
 */
function stateAfter(before: TeamChainState): TeamChainState {
  return {
    instance: before.instance,
    team: before.team,
    project: before.project,
    mode: before.mode,
    recovery: before.recovery,
    owner: before.owner,
    head: before.head,
    teamHead: before.teamHead,
    members: new Map<string, TeamMember>(before.members),
    devices: new Map<string, TeamDevice>(before.devices),
    recovering: before.recovering,
    epoch: before.epoch,
    check: before.check,
    recipients: before.recipients,
    publications: new Map<string, TeamPublication>(before.publications),
  };
}

export function isActiveTeamMember(
  state: TeamChainState,
  team: TeamChainState,
  accountHex: string
): boolean {
  const member = state.members.get(accountHex);
  const teamMember = team.members.get(accountHex);
  if (member === undefined || teamMember === undefined) {
    return false;
  }
  return state.project === undefined || teamMember.since <= member.since;
}

export function isTeamManager(state: TeamChainState, accountHex: string): boolean {
  const member = state.members.get(accountHex);
  return member !== undefined && (state.owner === accountHex || member.role === 1);
}

export function isProjectLead(
  state: TeamChainState,
  team: TeamChainState,
  accountHex: string
): boolean {
  const member = state.members.get(accountHex);
  return isActiveTeamMember(state, team, accountHex) && member !== undefined && member.role === 1;
}

function countMemberDevices(state: TeamChainState, accountHex: string): number {
  let total = 0;
  state.devices.forEach((d: TeamDevice): void => {
    if (!d.revoked && d.kind <= 2 && d.account === accountHex) {
      total += 1;
    }
  });
  return total;
}

function findActiveRecovery(state: TeamChainState, kind: number): TeamDevice | undefined {
  let found: TeamDevice | undefined = undefined;
  state.devices.forEach((d: TeamDevice): void => {
    if (found === undefined && d.kind === kind && !d.revoked) {
      found = d;
    }
  });
  return found;
}

function isKeyAlreadyUsed(state: TeamChainState, keys: TeamDeviceKeys, deviceIdHex: string): boolean {
  if (state.devices.has(deviceIdHex)) {
    return true;
  }
  let duplicate = false;
  state.devices.forEach((d: TeamDevice): void => {
    if (!duplicate && (bytesEqual(d.sign, keys.sign) || bytesEqual(d.kem, keys.kem))) {
      duplicate = true;
    }
  });
  return duplicate;
}

export function teamRecipientIds(state: TeamChainState, team: TeamChainState): Uint8Array[] {
  const ids: Uint8Array[] = [];
  const isProject = state.project !== undefined;
  team.devices.forEach((d: TeamDevice): void => {
    if (d.revoked) {
      return;
    }
    if (
      d.kind === 5 ||
      (d.kind === 3 && !isProject) ||
      (d.kind <= 2 && isActiveTeamMember(state, team, d.account))
    ) {
      ids.push(d.id);
    }
  });
  const backup = findActiveRecovery(state, 4);
  if (backup !== undefined) {
    ids.push(backup.id);
  }
  ids.sort((a: Uint8Array, b: Uint8Array): number => compareUnsignedBytes(a, b));
  return ids;
}

export function checkTeamAnchors(
  anchors: ReadonlyArray<TeamAnchor>,
  expected: Map<string, TeamChainHead>
): void {
  teamCryptoCheck(anchors.length === expected.size, 'chain_conflict');
  for (let i = 0; i < anchors.length; i++) {
    const anchor = anchors[i];
    teamCryptoCheck(
      teamHeadMatches(anchor.head, expected.get(encodeHex(anchor.project))),
      'chain_conflict'
    );
  }
}

export function teamObjectKey(type: number, id: Uint8Array): string {
  return `${type}-${encodeHex(id)}`;
}

export function isValidTeamObjectId(state: TeamChainState, type: number, id: Uint8Array): boolean {
  checkTeamUuidV4Bytes(id);
  if (type === 3) {
    return true;
  }
  if (state.project === undefined) {
    return type === 5 && bytesEqual(state.team, id);
  }
  if (type === 2) {
    let matchesExistingRepo = true;
    state.publications.forEach((p: TeamPublication): void => {
      if (p.type === 2 && !bytesEqual(p.id, id)) {
        matchesExistingRepo = false;
      }
    });
    return matchesExistingRepo;
  }
  return (type === 1 || type === 4 || type === 5) && bytesEqual(state.project, id);
}

function matchesPattern(commit: TeamCommit, codes: ReadonlyArray<number>): boolean {
  if (commit.ops.length !== codes.length) {
    return false;
  }
  for (let i = 0; i < codes.length; i++) {
    if (commit.ops[i].code !== codes[i]) {
      return false;
    }
  }
  return true;
}

async function resolveCommitSigner(
  state: TeamChainState,
  team: TeamChainState,
  commit: TeamCommit,
  primitives: CryptoPrimitives
): Promise<TeamDevice> {
  if (state.project === undefined && state.head === undefined) {
    const genesis = commit.ops[0];
    teamCryptoCheck(commit.ops.length >= 4 && genesis.code === 1, 'invalid_commit');
    const genesisTarget = genesis.target as Uint8Array;
    for (let i = 0; i < commit.ops.length; i++) {
      const op = commit.ops[i];
      if (
        op.code === 6 &&
        op.kind !== undefined &&
        op.kind <= 2 &&
        op.target !== undefined &&
        op.keys !== undefined &&
        bytesEqual(op.target, genesisTarget)
      ) {
        const candidateId = await teamDeviceId(op.keys.sign, op.keys.kem, primitives);
        if (bytesEqual(candidateId, commit.signer)) {
          return {
            id: candidateId,
            sign: op.keys.sign,
            kem: op.keys.kem,
            kind: op.kind,
            account: encodeHex(op.target),
            added: 0,
            revoked: false,
          };
        }
      }
    }
    teamCryptoCheck(false, 'commit_forbidden');
  }
  const signerHex = encodeHex(commit.signer);
  const found = team.devices.get(signerHex) ?? state.devices.get(signerHex);
  teamCryptoCheck(found !== undefined && !(found as TeamDevice).revoked, 'commit_forbidden');
  return found as TeamDevice;
}

async function checkTransferCommit(
  before: TeamChainState,
  commit: TeamCommit,
  signer: TeamDevice,
  isReopened: boolean,
  primitives: CryptoPrimitives
): Promise<void> {
  teamCryptoCheck(matchesPattern(commit, [5, 7, 6, 8]), 'commit_forbidden');
  const transfer = commit.ops[0];
  const revoke = commit.ops[1];
  const add = commit.ops[2];
  const transferTarget = transfer.target as Uint8Array;
  const transferDevice = transfer.device as Uint8Array;
  const transferSig = transfer.signature as Uint8Array;
  const revokeTarget = revoke.target as Uint8Array;
  const addKeys = add.keys as TeamDeviceKeys;

  teamCryptoCheck(
    (signer.kind === 3 || signer.kind === 5 || before.owner === signer.account) &&
      encodeHex(transferTarget) !== before.owner,
    'commit_forbidden'
  );
  const oldRecovery = findActiveRecovery(before, 3);
  const acceptDevice = before.devices.get(encodeHex(transferDevice));
  teamCryptoCheck(
    oldRecovery !== undefined &&
      bytesEqual(revokeTarget, oldRecovery.id) &&
      revoke.reason === 4 &&
      add.kind === 3 &&
      add.method === 5 &&
      acceptDevice !== undefined &&
      !acceptDevice.revoked &&
      acceptDevice.kind <= 2 &&
      acceptDevice.account === encodeHex(transferTarget) &&
      before.head !== undefined,
    'invalid_commit'
  );
  if (isReopened) {
    return;
  }
  const acceptBody = TeamCborValue.fields([
    TeamCborValue.bytes(before.instance),
    TeamCborValue.bytes(before.team),
    TeamCborValue.bytes(transferTarget),
    TeamCborValue.bytes(revokeTarget),
    TeamCborValue.bytes(addKeys.sign),
    TeamCborValue.bytes(addKeys.kem),
    TeamCborValue.bytes(transferDevice),
    encodeTeamHead(before.head as TeamChainHead),
  ]);
  const validAccept = await teamEd25519Verify(
    (acceptDevice as TeamDevice).sign,
    teamDomainMessage('transfer-accept', [encodeTeamCbor(acceptBody)]),
    transferSig,
    primitives
  );
  teamCryptoCheck(validAccept, 'invalid_signature');
}

async function checkSpecialRules(
  before: TeamChainState,
  team: TeamChainState,
  commit: TeamCommit,
  signer: TeamDevice,
  empty: boolean,
  isReopened: boolean,
  primitives: CryptoPrimitives
): Promise<void> {
  if (before.project === undefined) {
    for (let i = 0; i < commit.ops.length; i++) {
      if (commit.ops[i].code === 5) {
        await checkTransferCommit(before, commit, signer, isReopened, primitives);
        return;
      }
    }
    if (signer.kind === 3) {
      let addedMemberDevice = false;
      let revokedMemberDevice = false;
      let addedKind3 = false;
      for (let i = 0; i < commit.ops.length; i++) {
        const op = commit.ops[i];
        if (op.code === 6 && op.kind !== undefined && op.kind <= 2) {
          addedMemberDevice = true;
        }
        if (op.code === 6 && op.kind === 3) {
          addedKind3 = true;
        }
        if (op.code === 7 && op.target !== undefined) {
          const existing = before.devices.get(encodeHex(op.target));
          const existingKind = existing !== undefined ? existing.kind : 3;
          if (existingKind <= 2) {
            revokedMemberDevice = true;
          }
        }
      }
      teamCryptoCheck(addedKind3 && (!revokedMemberDevice || addedMemberDevice), 'invalid_commit');
      if (addedMemberDevice) {
        before.devices.forEach((oldDev: TeamDevice, id: string): void => {
          if (!oldDev.revoked && oldDev.account === before.owner && oldDev.kind <= 2) {
            let revokedOld = false;
            for (let i = 0; i < commit.ops.length; i++) {
              const op = commit.ops[i];
              if (op.code === 7 && op.target !== undefined && encodeHex(op.target) === id) {
                revokedOld = true;
                break;
              }
            }
            teamCryptoCheck(revokedOld, 'invalid_commit');
          }
        });
      }
      teamCryptoCheck(commit.ops[commit.ops.length - 1].code === 8, 'invalid_commit');
    }
    if (signer.kind === 5) {
      teamCryptoCheck(
        matchesPattern(commit, [8]) || matchesPattern(commit, [7, 6, 8]),
        'commit_forbidden'
      );
    }
    return;
  }
  teamCryptoCheck(signer.kind !== 3, 'commit_forbidden');
  if (signer.kind === 4 && !empty) {
    teamCryptoCheck(
      isProjectLead(before, team, signer.account) &&
        (matchesPattern(commit, [27]) || matchesPattern(commit, [25, 24, 27])),
      'commit_forbidden'
    );
  }
}

// Only a cleanup-only batch may postpone rotation and departed-member checks.
// The final batch uses the normal transition and checks all invariants.
function handleEmptyRecovery(
  before: TeamChainState,
  next: TeamChainState,
  team: TeamChainState,
  commit: TeamCommit,
  signer: TeamDevice,
  empty: boolean
): boolean {
  const expectedRecoveryKind = team.recovery === 1 ? 4 : 5;
  teamCryptoCheck(
    empty && signer.kind === expectedRecoveryKind && commit.events.length === 0,
    'commit_forbidden'
  );
  const hasBackup = findActiveRecovery(before, 4) !== undefined;
  const tail = hasBackup ? 3 : 2;
  const lastOp = commit.ops[commit.ops.length - 1];
  if (lastOp.code === 23) {
    teamCryptoCheck(before.members.size + tail > 64, 'invalid_commit');
    for (let i = 0; i < commit.ops.length; i++) {
      const op = commit.ops[i];
      teamCryptoCheck(
        op.code === 23 && op.target !== undefined && next.members.delete(encodeHex(op.target)),
        'invalid_commit'
      );
    }
    next.recovering = true;
    return true;
  }
  for (let i = 0; i < commit.ops.length; i++) {
    teamCryptoCheck(commit.ops[i].code !== 24, 'commit_forbidden');
  }
  const cleanupCount = commit.ops.length - tail;
  let allCleanupAre23 = commit.ops.length === before.members.size + tail && cleanupCount >= 0;
  for (let i = 0; i < cleanupCount && allCleanupAre23; i++) {
    if (commit.ops[i].code !== 23) {
      allCleanupAre23 = false;
    }
  }
  teamCryptoCheck(
    allCleanupAre23 &&
      commit.ops[commit.ops.length - tail].code === 22 &&
      (!hasBackup || commit.ops[commit.ops.length - 2].code === 25) &&
      lastOp.code === 27,
    'invalid_commit'
  );
  next.recovering = false;
  return false;
}

function isAutoAllowedOp(code: number): boolean {
  return code === 3 || code === 7 || code === 8 || code === 23 || code === 25 || code === 27;
}

function isGenesisAllowedOp(code: number): boolean {
  return code === 1 || code === 6 || code === 8 || code === 21 || code === 24 || code === 27;
}

export async function applyTeamCommit(
  before: TeamChainState,
  record: TeamSignedRecord,
  team?: TeamChainState,
  primitives: CryptoPrimitives = currentCryptoPrimitives()
): Promise<TeamChainState> {
  return applyCommit(before, record.body, record.signature, team, primitives);
}

/**
 * Applies a commit whose signatures this device has checked before, which it can tell by the hash of the last commit.
 * Every other rule is checked again.
 */
export async function reapplyTeamCommit(
  before: TeamChainState,
  body: Uint8Array,
  team?: TeamChainState,
  primitives: CryptoPrimitives = currentCryptoPrimitives()
): Promise<TeamChainState> {
  return applyCommit(before, body, null, team, primitives);
}

/** Without a `signature` it is a commit that was checked before. */
async function applyCommit(
  before: TeamChainState,
  body: Uint8Array,
  signature: Uint8Array | null,
  team: TeamChainState | undefined,
  primitives: CryptoPrimitives
): Promise<TeamChainState> {
  const isReopened = signature === null;
  const commit = parseTeamCommit(body, isReopened);
  const isProject = before.project !== undefined;
  const teamState = isProject ? team : before;

  teamCryptoCheck(
    sameTeamScope(
      { instance: before.instance, team: before.team, project: before.project },
      { instance: commit.instance, team: commit.team, project: commit.project }
    ) &&
      (before.head !== undefined
        ? commit.seq === before.head.seq + 1 &&
          commit.previous !== undefined &&
          bytesEqual(before.head.hash, commit.previous)
        : commit.seq === 0),
    'chain_conflict'
  );
  teamCryptoCheck(
    teamState !== undefined &&
      teamState.project === undefined &&
      bytesEqual(teamState.team, before.team) &&
      bytesEqual(teamState.instance, before.instance) &&
      (!isProject ||
        (commit.teamHead !== undefined &&
          teamHeadMatches(commit.teamHead, teamState.head) &&
          (before.teamHead === undefined || commit.teamHead.seq >= before.teamHead.seq))),
    'chain_conflict'
  );

  const resolvedTeam = teamState as TeamChainState;
  const signer = await resolveCommitSigner(before, resolvedTeam, commit, primitives);
  if (signature !== null) {
    const validSig = await teamEd25519Verify(
      signer.sign,
      teamDomainMessage('commit', [body]),
      signature,
      primitives
    );
    teamCryptoCheck(validSig, 'invalid_signature');
  }

  const next = stateAfter(before);
  next.teamHead = commit.teamHead !== undefined ? cloneHead(commit.teamHead) : undefined;

  const auto = commit.events.length > 0;
  const isUserDevice = signer.kind <= 2;
  const isOwner = isUserDevice && signer.account === resolvedTeam.owner;
  const isAdmin = isUserDevice && isTeamManager(resolvedTeam, signer.account);
  const isLead = isUserDevice && isProjectLead(before, resolvedTeam, signer.account);

  const activeMemberIds: string[] = [];
  before.members.forEach((_m: TeamMember, memberId: string): void => {
    if (isActiveTeamMember(before, resolvedTeam, memberId)) {
      activeMemberIds.push(memberId);
    }
  });
  const empty = activeMemberIds.length === 0;
  let hasActiveLead = false;
  for (let i = 0; i < activeMemberIds.length; i++) {
    if (isProjectLead(before, resolvedTeam, activeMemberIds[i])) {
      hasActiveLead = true;
      break;
    }
  }
  const leaderless = !hasActiveLead;
  const since = commit.teamHead !== undefined ? commit.teamHead.seq : commit.seq;
  let rotate = false;
  let rotated = false;

  if (auto) {
    teamCryptoCheck(isUserDevice && isActiveTeamMember(before, resolvedTeam, signer.account), 'commit_forbidden');
  }

  if (commit.seq === 0) {
    const genesis = commit.ops[0];
    if (isProject) {
      teamCryptoCheck(
        isAdmin &&
          genesis.code === 21 &&
          genesis.target !== undefined &&
          encodeHex(genesis.target) === signer.account &&
          (matchesPattern(commit, [21, 27]) || matchesPattern(commit, [21, 24, 27])),
        'invalid_commit'
      );
    } else {
      teamCryptoCheck(
        genesis.code === 1 &&
          genesis.mode === next.mode &&
          !(genesis.mode === 1 && genesis.recovery === 2) &&
          genesis.recovery !== undefined &&
          commit.ops.length === 3 + genesis.recovery,
        'invalid_commit'
      );
      let middleAddsOk = commit.ops[commit.ops.length - 1].code === 8;
      for (let i = 1; i < commit.ops.length - 1 && middleAddsOk; i++) {
        if (commit.ops[i].code !== 6 || commit.ops[i].method !== 0) {
          middleAddsOk = false;
        }
      }
      teamCryptoCheck(middleAddsOk, 'invalid_commit');
      next.owner = encodeHex(genesis.target as Uint8Array);
      next.recovery = genesis.recovery as number;
    }
  } else if (isProject && commit.seq === 1) {
    teamCryptoCheck(
      matchesPattern(commit, [28]) && commit.ops[0].type === 1,
      'invalid_commit'
    );
  }

  if (
    isProject &&
    commit.seq > 1 &&
    (before.recovering || (empty && (signer.kind === 4 || signer.kind === 5))) &&
    handleEmptyRecovery(before, next, resolvedTeam, commit, signer, empty)
  ) {
    next.head = {
      seq: commit.seq,
      hash: await teamDomainDigest('commit-hash', [body], primitives),
    };
    return next;
  }

  await checkSpecialRules(before, resolvedTeam, commit, signer, empty, isReopened, primitives);

  const lastOpCode = commit.ops[commit.ops.length - 1].code;
  for (let i = 0; i < commit.ops.length; i++) {
    const op: TeamOperation = commit.ops[i];
    if (auto) {
      teamCryptoCheck(isAutoAllowedOp(op.code), 'invalid_commit');
    }
    if (commit.seq === 0) {
      teamCryptoCheck(isGenesisAllowedOp(op.code), 'invalid_commit');
    }
    const id = op.target !== undefined ? encodeHex(op.target) : '';
    const existingMember = next.members.get(id);

    switch (op.code) {
      case 1:
      case 21:
        teamCryptoCheck(commit.seq === 0 && i === 0, 'invalid_commit');
        next.members.set(id, { role: 1, since, epoch: 1 });
        rotate = true;
        break;
      case 2:
        teamCryptoCheck(isAdmin && existingMember === undefined, 'commit_forbidden');
        next.members.set(id, { role: 2, since, epoch: before.epoch + 1 });
        rotate = true;
        break;
      case 3: {
        const beforeMember = before.members.get(id);
        teamCryptoCheck(
          existingMember !== undefined &&
            id !== before.owner &&
            (isOwner || (isAdmin && beforeMember !== undefined && beforeMember.role === 2) || auto),
          'commit_forbidden'
        );
        next.members.delete(id);
        rotate = true;
        break;
      }
      case 4: {
        const nextRole = op.role as number;
        teamCryptoCheck(
          isOwner &&
            existingMember !== undefined &&
            id !== before.owner &&
            existingMember.role !== nextRole,
          'commit_forbidden'
        );
        const cur = existingMember as TeamMember;
        next.members.set(id, { role: nextRole, since: cur.since, epoch: cur.epoch });
        if (nextRole === 2) {
          rotate = true;
        }
        break;
      }
      case 5: {
        const prevOwnerMember = before.members.get(before.owner);
        teamCryptoCheck(existingMember !== undefined && prevOwnerMember !== undefined, 'invalid_commit');
        const oldOwner = prevOwnerMember as TeamMember;
        const newOwner = existingMember as TeamMember;
        next.members.set(before.owner, { role: 2, since: oldOwner.since, epoch: oldOwner.epoch });
        next.members.set(id, { role: 1, since: newOwner.since, epoch: newOwner.epoch });
        next.owner = id;
        rotate = true;
        break;
      }
      case 6: {
        const opKeys = op.keys as TeamDeviceKeys;
        const opKind = op.kind as number;
        const opMethod = op.method as number;
        const devId = await teamDeviceId(opKeys.sign, opKeys.kem, primitives);
        const devHex = encodeHex(devId);
        teamCryptoCheck(!isKeyAlreadyUsed(next, opKeys, devHex), 'invalid_commit');
        if (opKind <= 2) {
          teamCryptoCheck(
            existingMember !== undefined && countMemberDevices(next, id) < 20,
            'invalid_commit'
          );
          if (commit.seq === 0) {
            teamCryptoCheck(
              opMethod === 0 && id === next.owner && bytesEqual(devId, commit.signer),
              'invalid_commit'
            );
          } else if (countMemberDevices(before, id) > 0 && isUserDevice) {
            teamCryptoCheck(
              signer.account === id && (opMethod === 1 || opMethod === 2),
              'commit_forbidden'
            );
          } else if (id === before.owner) {
            teamCryptoCheck(signer.kind === 3 && opMethod === 5, 'commit_forbidden');
          } else {
            teamCryptoCheck(
              isAdmin && (opMethod === 4 || (!before.members.has(id) && opMethod === 3)),
              'commit_forbidden'
            );
          }
        } else {
          teamCryptoCheck(findActiveRecovery(next, opKind) === undefined, 'invalid_commit');
          if (commit.seq === 0) {
            teamCryptoCheck(opMethod === 0, 'invalid_commit');
          } else {
            const allowedRecoveryAdd =
              opKind === 3
                ? isOwner || signer.kind === 3 || (signer.kind === 5 && commit.ops[0].code === 5)
                : signer.kind === 5;
            teamCryptoCheck(opMethod === 5 && allowedRecoveryAdd, 'commit_forbidden');
          }
        }
        next.devices.set(devHex, {
          id: devId,
          sign: opKeys.sign,
          kem: opKeys.kem,
          kind: opKind,
          account: id,
          added: commit.seq,
          revoked: false,
        });
        break;
      }
      case 7: {
        const target = before.devices.get(id);
        const currentTarget = next.devices.get(id);
        teamCryptoCheck(
          target !== undefined && currentTarget !== undefined && !currentTarget.revoked,
          'invalid_commit'
        );
        const dev = target as TeamDevice;
        let allowed = false;
        if (auto) {
          allowed = dev.kind <= 2 && dev.account !== before.owner;
        } else if (dev.kind === 3) {
          allowed =
            isOwner || signer.kind === 3 || (signer.kind === 5 && commit.ops[0].code === 5);
        } else if (dev.kind === 5) {
          allowed = signer.kind === 5;
        } else if (isUserDevice) {
          const targetOwnerMember = before.members.get(dev.account);
          allowed =
            signer.account === dev.account ||
            isOwner ||
            (isAdmin && targetOwnerMember !== undefined && targetOwnerMember.role === 2);
        } else {
          allowed = signer.kind === 3 && dev.account === before.owner;
        }
        teamCryptoCheck(allowed, 'commit_forbidden');
        next.devices.set(id, {
          id: dev.id,
          sign: dev.sign,
          kem: dev.kem,
          kind: dev.kind,
          account: dev.account,
          added: dev.added,
          revoked: true,
        });
        rotate = true;
        break;
      }
      case 22: {
        const teamMember = resolvedTeam.members.get(id);
        const nextRole = op.role as number;
        teamCryptoCheck(
          teamMember !== undefined &&
            (existingMember === undefined ||
              (teamMember.since <= existingMember.since && existingMember.role !== nextRole)),
          'invalid_commit'
        );
        teamCryptoCheck(
          isLead ||
            (leaderless &&
              nextRole === 1 &&
              ((isOwner && existingMember !== undefined) ||
                signer.kind === 5 ||
                (signer.kind === 4 && empty && resolvedTeam.recovery === 1))),
          'commit_forbidden'
        );
        next.members.set(id, {
          role: nextRole,
          since: existingMember !== undefined ? existingMember.since : since,
          epoch: existingMember !== undefined ? existingMember.epoch : before.epoch + 1,
        });
        if (existingMember === undefined || nextRole === 2) {
          rotate = true;
        }
        break;
      }
      case 23:
        teamCryptoCheck(
          existingMember !== undefined &&
            (auto ||
              (isLead && id !== signer.account) ||
              ((signer.kind === 5 || (signer.kind === 4 && empty)) &&
                !isActiveTeamMember(before, resolvedTeam, id))),
          'commit_forbidden'
        );
        next.members.delete(id);
        rotate = true;
        break;
      case 24: {
        const opKeys = op.keys as TeamDeviceKeys;
        const devId = await teamDeviceId(opKeys.sign, opKeys.kem, primitives);
        const devHex = encodeHex(devId);
        teamCryptoCheck(
          findActiveRecovery(next, 4) === undefined &&
            !isKeyAlreadyUsed(next, opKeys, devHex) &&
            !isKeyAlreadyUsed(resolvedTeam, opKeys, devHex),
          'invalid_commit'
        );
        teamCryptoCheck(
          (isLead || commit.seq === 0 || signer.kind === 4) && signer.account === id,
          'commit_forbidden'
        );
        next.devices.set(devHex, {
          id: devId,
          sign: opKeys.sign,
          kem: opKeys.kem,
          kind: 4,
          account: id,
          added: commit.seq,
          revoked: false,
        });
        rotate = true;
        break;
      }
      case 25: {
        const old = before.devices.get(id);
        const currentOld = next.devices.get(id);
        teamCryptoCheck(
          old !== undefined && currentOld !== undefined && !currentOld.revoked,
          'invalid_commit'
        );
        const oldDev = old as TeamDevice;
        if (auto) {
          let custodianRemoved = false;
          for (let j = 0; j < commit.ops.length; j++) {
            const candidate = commit.ops[j];
            if (
              candidate.code === 23 &&
              candidate.target !== undefined &&
              encodeHex(candidate.target) === oldDev.account
            ) {
              custodianRemoved = true;
              break;
            }
          }
          teamCryptoCheck(
            !isProjectLead(before, resolvedTeam, oldDev.account) || custodianRemoved,
            'commit_forbidden'
          );
        } else if (signer.kind === 5) {
          teamCryptoCheck(!isProjectLead(before, resolvedTeam, oldDev.account), 'commit_forbidden');
        } else {
          teamCryptoCheck(signer.kind === 4 || isLead, 'commit_forbidden');
        }
        next.devices.set(id, {
          id: oldDev.id,
          sign: oldDev.sign,
          kem: oldDev.kem,
          kind: oldDev.kind,
          account: oldDev.account,
          added: oldDev.added,
          revoked: true,
        });
        rotate = true;
        break;
      }
      case 8:
      case 27: {
        teamCryptoCheck(i === commit.ops.length - 1, 'invalid_commit');
        const nextEpoch = op.epoch as number;
        teamCryptoCheck(nextEpoch === before.epoch + 1, 'stale_epoch');
        if (isProject && isUserDevice && commit.seq > 0) {
          teamCryptoCheck(isActiveTeamMember(before, resolvedTeam, signer.account), 'commit_forbidden');
        }
        next.recipients = teamRecipientIds(next, isProject ? resolvedTeam : next);
        const expectedRecipientsHash = await teamRecipientsHash(next.recipients, primitives);
        teamCryptoCheck(
          bytesEqual(expectedRecipientsHash, op.recipients as Uint8Array),
          'invalid_recipients'
        );
        next.epoch = nextEpoch;
        next.check = (op.check as Uint8Array).slice();
        rotated = true;
        break;
      }
      case 9:
      case 28: {
        teamCryptoCheck(commit.seq > 0 && (isProject ? isLead : isAdmin), 'commit_forbidden');
        const objType = op.type as number;
        const objId = op.target as Uint8Array;
        const objVersion = op.version as number;
        const objDigest = op.digest as Uint8Array;
        // Publications cannot be combined with key rotation on either team or project chains.
        teamCryptoCheck(
          lastOpCode !== (isProject ? 27 : 8) && isValidTeamObjectId(next, objType, objId),
          'invalid_commit'
        );
        const pubKey = teamObjectKey(objType, objId);
        const prevPub = next.publications.get(pubKey);
        const expectedVersion = prevPub !== undefined ? prevPub.version + 1 : 1;
        teamCryptoCheck(objVersion === expectedVersion && before.head !== undefined, 'invalid_commit');
        const prevHead = before.head as TeamChainHead;
        const teamHeadForPub = commit.teamHead !== undefined ? commit.teamHead : prevHead;
        next.publications.set(pubKey, {
          type: objType,
          id: objId.slice(),
          version: objVersion,
          digest: objDigest.slice(),
          signer: commit.signer.slice(),
          previous: { seq: prevHead.seq, hash: prevHead.hash.slice() },
          team: { seq: teamHeadForPub.seq, hash: teamHeadForPub.hash.slice() },
        });
        break;
      }
    }
  }

  if (isProject) {
    let hasRemainingLead = false;
    next.members.forEach((_m: TeamMember, memberId: string): void => {
      teamCryptoCheck(isActiveTeamMember(next, resolvedTeam, memberId), 'invalid_commit');
      if (isProjectLead(next, resolvedTeam, memberId)) {
        hasRemainingLead = true;
      }
    });
    teamCryptoCheck(auto || next.members.size === 0 || hasRemainingLead, 'invalid_commit');
    const backup = findActiveRecovery(next, 4);
    teamCryptoCheck(
      backup === undefined || isProjectLead(next, resolvedTeam, backup.account),
      'invalid_commit'
    );
    for (let i = 0; i < before.recipients.length; i++) {
      const prevDev = resolvedTeam.devices.get(encodeHex(before.recipients[i]));
      if (prevDev !== undefined && prevDev.revoked) {
        rotate = true;
        break;
      }
    }
  } else {
    teamCryptoCheck(
      next.members.has(next.owner) &&
        findActiveRecovery(next, 3) !== undefined &&
        (findActiveRecovery(next, 5) !== undefined) === (next.recovery === 2),
      'invalid_commit'
    );
    next.devices.forEach((dev: TeamDevice): void => {
      if (dev.kind <= 2 && !dev.revoked) {
        teamCryptoCheck(next.members.has(dev.account), 'invalid_commit');
      }
    });
  }

  teamCryptoCheck(!rotate || rotated, 'stale_epoch');
  next.head = {
    seq: commit.seq,
    hash: await teamDomainDigest('commit-hash', [body], primitives),
  };
  return next;
}

export async function receiveTeamCommit(
  before: TeamChainState,
  record: TeamSignedRecord,
  receipt: Uint8Array,
  publicKeys: ReadonlyArray<Uint8Array>,
  team?: TeamChainState,
  primitives: CryptoPrimitives = currentCryptoPrimitives()
): Promise<TeamChainState> {
  const next = await applyTeamCommit(before, record, team, primitives);
  await verifyTeamReceipt(
    { instance: next.instance, team: next.team, project: next.project },
    next.head as TeamChainHead,
    receipt,
    publicKeys,
    primitives
  );
  return next;
}

export function checkTeamEnvelopes(
  state: TeamChainState,
  envelopes: Map<string, Uint8Array>
): void {
  teamCryptoCheck(state.recipients.length === envelopes.size, 'invalid_recipients');
  for (let i = 0; i < state.recipients.length; i++) {
    const env = envelopes.get(encodeHex(state.recipients[i]));
    teamCryptoCheck(env !== undefined && env.length === 80, 'invalid_recipients');
  }
}
