// Writes commits of team key protocol suite 1 (sections 3.1 to 3.6 and 5.1 to 5.3). A draft goes through the same
// checks as a commit of somebody else, so nothing leaves this device that others would refuse.

import { encodeHex } from './BaseEncoding';
import { currentCryptoPrimitives } from './Primitives';
import type { CryptoPrimitives } from './Primitives';
import { compareUnsignedBytes, TeamCborValue, teamCryptoCheck } from './TeamCbor';
import { applyTeamCommit, checkTeamEnvelopes, cloneTeamState, teamRecipientIds } from './TeamChain';
import type { TeamChainState, TeamDevice } from './TeamChain';
import type { TeamAnchor, TeamCommit, TeamOperation } from './TeamCommit';
import { sealTeamEnvelope, teamDeviceId, teamKeyCheck, teamRecipientsHash } from './TeamHpke';
import type { TeamScope } from './TeamHpke';
import { encodeTeamHead, signTeamBody } from './TeamSuite';
import type { TeamChainHead, TeamDeviceKeys, TeamSignedRecord } from './TeamSuite';

export interface TeamCommitSigner {
  id: Uint8Array;
  signSeed: Uint8Array;
}

export interface TeamCommitPlan {
  /** Everything but the new key itself, which comes last and is added here. */
  ops: TeamOperation[];
  /** The scope's next key, when what is done calls for one. */
  nextKey?: Uint8Array;
  /** The tasks of the server that this sees to, in any order. */
  events?: Uint8Array[];
  /** Where every project stands, when somebody loses rights in the team, in any order. */
  anchors?: TeamAnchor[];
  /** Unix seconds. */
  time: number;
}

/** A key of the scope for one device. */
export interface TeamSealedKey {
  device: Uint8Array;
  epoch: number;
  envelope: Uint8Array;
}

export interface TeamDraft {
  record: TeamSignedRecord;
  /** The state once the commit is on the record. */
  next: TeamChainState;
  /** The new key for everybody who is to have it, none when the key stays. */
  envelopes: TeamSealedKey[];
}

function bytesOf(value: Uint8Array | undefined): TeamCborValue | undefined {
  return value !== undefined ? TeamCborValue.bytes(value) : undefined;
}

function uintOf(value: number | undefined): TeamCborValue | undefined {
  return value !== undefined ? TeamCborValue.uint(value) : undefined;
}

function encodeOperation(op: TeamOperation): TeamCborValue {
  const code = TeamCborValue.uint(op.code);
  const target = bytesOf(op.target);
  const sign = bytesOf(op.keys?.sign);
  const kem = bytesOf(op.keys?.kem);
  switch (op.code) {
    case 1:
      return TeamCborValue.fields([code, uintOf(op.mode), uintOf(op.recovery), target]);
    case 3:
    case 7:
    case 23:
      return TeamCborValue.fields([code, target, uintOf(op.reason)]);
    case 4:
    case 22:
      return TeamCborValue.fields([code, target, uintOf(op.role)]);
    case 5:
      return TeamCborValue.fields([code, target, bytesOf(op.device), bytesOf(op.signature)]);
    case 6:
      return TeamCborValue.fields([code, target, sign, kem, uintOf(op.kind), uintOf(op.method), bytesOf(op.request)]);
    case 8:
    case 27:
      return TeamCborValue.fields([code, uintOf(op.epoch), bytesOf(op.check), bytesOf(op.recipients)]);
    case 9:
    case 28:
      return TeamCborValue.fields([code, uintOf(op.type), target, uintOf(op.version), bytesOf(op.digest)]);
    case 24:
      return TeamCborValue.fields([code, sign, kem, target]);
    default:
      return TeamCborValue.fields([code, target]);
  }
}

/** What `parseTeamCommit` read, as it is written. */
export function encodeTeamCommit(commit: TeamCommit): TeamCborValue {
  return TeamCborValue.fields([
    TeamCborValue.uint(1),
    TeamCborValue.uint(commit.project !== undefined ? 2 : 1),
    TeamCborValue.bytes(commit.instance),
    TeamCborValue.bytes(commit.team),
    bytesOf(commit.project),
    TeamCborValue.uint(commit.seq),
    bytesOf(commit.previous),
    TeamCborValue.bytes(commit.signer),
    TeamCborValue.array(commit.ops.map((op: TeamOperation): TeamCborValue => encodeOperation(op))),
    commit.teamHead !== undefined ? encodeTeamHead(commit.teamHead) : undefined,
    commit.events.length > 0
      ? TeamCborValue.array(commit.events.map((id: Uint8Array): TeamCborValue => TeamCborValue.bytes(id)))
      : undefined,
    TeamCborValue.uint(commit.time),
    commit.anchors.length > 0
      ? TeamCborValue.array(commit.anchors.map((anchor: TeamAnchor): TeamCborValue => TeamCborValue.array([
        TeamCborValue.bytes(anchor.project), TeamCborValue.uint(anchor.head.seq), TeamCborValue.bytes(anchor.head.hash),
      ])))
      : undefined,
  ]);
}

/** Who gets the next key once `ops` are done. That they may be done at all is checked with the whole commit. */
async function recipientsAfter(
  before: TeamChainState,
  ops: ReadonlyArray<TeamOperation>,
  team: TeamChainState | undefined,
  primitives: CryptoPrimitives
): Promise<Uint8Array[]> {
  const next = cloneTeamState(before);
  for (const op of ops) {
    const id = encodeHex(op.target as Uint8Array);
    if (op.code === 2 || (op.code === 22 && !next.members.has(id))) {
      next.members.set(id, { role: 2, since: team?.head?.seq ?? 0, epoch: before.epoch + 1 });
    } else if (op.code === 3 || op.code === 23) {
      next.members.delete(id);
    } else if (op.code === 6) {
      const keys = op.keys as TeamDeviceKeys;
      const device = await teamDeviceId(keys.sign, keys.kem, primitives);
      next.devices.set(encodeHex(device), {
        id: device, sign: keys.sign, kem: keys.kem, kind: op.kind as number, account: id, revoked: false, added: 0,
      });
    } else if (op.code === 7 || op.code === 25) {
      const device = next.devices.get(id);
      if (device !== undefined) {
        device.revoked = true;
      }
    }
  }
  return teamRecipientIds(next, team ?? next);
}

/** Writes the commit that follows `before`. For a project, `team` is the state of the team as it is now. */
export async function draftTeamCommit(
  signer: TeamCommitSigner,
  before: TeamChainState,
  plan: TeamCommitPlan,
  team?: TeamChainState,
  primitives: CryptoPrimitives = currentCryptoPrimitives()
): Promise<TeamDraft> {
  teamCryptoCheck(before.head !== undefined, 'invalid_commit');
  const head = before.head as TeamChainHead;
  const scope: TeamScope = { instance: before.instance, team: before.team, project: before.project };
  const ops = plan.ops.slice();
  const epoch = before.epoch + 1;
  const envelopes: TeamSealedKey[] = [];
  const nextKey = plan.nextKey;
  if (nextKey !== undefined) {
    const recipients = await recipientsAfter(before, ops, team, primitives);
    ops.push({
      code: before.project !== undefined ? 27 : 8, epoch, check: await teamKeyCheck(scope, epoch, nextKey, primitives),
      recipients: await teamRecipientsHash(recipients, primitives),
    });
  }
  const events = (plan.events ?? []).slice();
  events.sort((a: Uint8Array, b: Uint8Array): number => compareUnsignedBytes(a, b));
  const anchors = (plan.anchors ?? []).slice();
  anchors.sort((a: TeamAnchor, b: TeamAnchor): number => compareUnsignedBytes(a.project, b.project));
  const record = await signTeamBody('commit', encodeTeamCommit({
    instance: scope.instance, team: scope.team, project: scope.project, seq: head.seq + 1, previous: head.hash,
    signer: signer.id, ops, teamHead: before.project !== undefined ? team?.head : undefined, events, time: plan.time,
    anchors,
  }), signer.signSeed, primitives);
  const next = await applyTeamCommit(before, record, team, primitives);
  if (nextKey !== undefined) {
    const sealed = new Map<string, Uint8Array>();
    for (const id of next.recipients) {
      const hex = encodeHex(id);
      const device = (team?.devices.get(hex) ?? next.devices.get(hex)) as TeamDevice;
      const envelope = await sealTeamEnvelope({
        instance: scope.instance, team: scope.team, project: scope.project, epoch, recipient: id,
        check: next.check as Uint8Array,
      }, device.kem, nextKey, primitives);
      sealed.set(hex, envelope);
      envelopes.push({ device: id, epoch, envelope });
    }
    checkTeamEnvelopes(next, sealed);
  }
  return { record, next, envelopes };
}
