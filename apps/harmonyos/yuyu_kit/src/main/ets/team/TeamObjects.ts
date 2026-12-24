// What was published in a team, from the bytes of the server to what people read.

import { encodeHex } from '../crypto/BaseEncoding';
import { decodeTeamCbor, TeamCborValue, teamCryptoCheck, TeamCryptoError } from '../crypto/TeamCbor';
import type { TeamChainState, TeamPublication } from '../crypto/TeamChain';
import { decryptTeamObject, teamWrapAad, unwrapTeamDek } from '../crypto/TeamHpke';
import type { TeamObjectContext } from '../crypto/TeamHpke';
import type { TeamVersionRef } from '../crypto/TeamLocal';
import { teamObjectDigest, validateTeamPayload, verifyTeamObject, verifyTeamRewrap } from '../crypto/TeamObject';
import { parseTeamHead } from '../crypto/TeamSuite';
import type { TeamChainHead } from '../crypto/TeamSuite';
import type { TeamObjectRow, TeamWrapRow } from './TeamHttp';
import type { TeamRecord } from './TeamRecord';
import { teamIdText } from './TeamStore';
import type { TeamSecret } from './TeamStore';

export const TEAM_PROJECT_INFO = 1;
export const TEAM_REPOSITORY = 2;
export const TEAM_RESOURCE = 3;
export const TEAM_ACTIVATIONS = 4;
export const TEAM_WITHDRAWALS = 5;

export interface TeamRepository {
  /** 1 GitHub, 2 GitLab, 3 Gitea, 4 any other. */
  host: number;
  url: string;
  branch: string;
  name: string;
}

/** A line of the list of what a project uses, or of what was taken back. */
export interface TeamListEntry {
  resourceId: string;
  /** Whether it is the team's own and not one of the project. */
  isOfTeam: boolean;
  version: number;
  /** Which bytes are meant, in hex. Only in the list of what is used. */
  digest: string;
}

/** An object that passed every check. Which of the last four it has depends on its type. */
export interface TeamOpenedObject {
  version: number;
  digest: string;
  info?: TeamProjectInfo;
  repository?: TeamRepository;
  text?: TeamResourceText;
  entries?: TeamListEntry[];
}

export interface TeamProjectInfo {
  name: string;
  about: string;
}

export interface TeamResourceText {
  kind: 'skill' | 'prompt';
  name: string;
  summary: string;
  body: string;
}

/** Where an object lies, as far as this device has checked it. */
export interface TeamObjectScope {
  record: TeamRecord;
  /** The record of the team, which is the same one for what lies in the team itself. */
  team: TeamRecord;
  keys: Map<number, TeamSecret>;
}

/** The commits that somebody knew when they wrote something. */
export interface TeamKnownHeads {
  team: TeamChainHead;
  project?: TeamChainHead;
}

export function readTeamHeads(header: Uint8Array): TeamKnownHeads {
  const map = decodeTeamCbor(header).asMap();
  return { team: parseTeamHead(map.get(9)), project: map.has(10) ? parseTeamHead(map.get(10)) : undefined };
}

interface States {
  scope: TeamChainState;
  team: TeamChainState | undefined;
}

/** What held when something was written. The caller has made sure that this device knows those commits. */
function statesAt(scope: TeamObjectScope, heads: TeamKnownHeads): States {
  const team = scope.team.states[heads.team.seq];
  const isProject = scope.record.scope.project !== undefined;
  teamCryptoCheck((heads.project !== undefined) === isProject, 'invalid_format');
  const own = isProject ? scope.record.states[(heads.project as TeamChainHead).seq] : team;
  teamCryptoCheck(team !== undefined && own !== undefined, 'sync_required');
  return { scope: own, team: isProject ? team : undefined };
}

/** The key an object was sealed with, from a newer key of its scope. Null when this device has none that opens it. */
async function rewrapped(
  scope: TeamObjectScope,
  original: TeamObjectContext,
  wraps: ReadonlyArray<TeamWrapRow>
): Promise<Uint8Array | null> {
  for (const wrap of wraps) {
    try {
      const { scope: state, team } = statesAt(scope, readTeamHeads(wrap.record));
      const { ctx, wrapNonce, wrapped } = await verifyTeamRewrap(state, team, { body: wrap.record,
        signature: wrap.signature }, original);
      const key = scope.keys.get(ctx.epoch);
      if (key !== undefined) {
        return await unwrapTeamDek(key.bytes(), wrapNonce, wrapped, teamWrapAad(ctx));
      }
    } catch (error) {
      // A bad one is worth nothing, and another may do.
      if (!(error instanceof TeamCryptoError)) {
        throw error;
      }
    }
  }
  return null;
}

/**
 * Checks and opens one version of an object. Null when this device does not have the key yet. Whatever is wrong with it
 * is thrown as a `TeamCryptoError`. All types but resources need the commit that published them.
 */
export async function openTeamObject(
  scope: TeamObjectScope,
  type: number,
  id: Uint8Array,
  row: TeamObjectRow,
  publication?: TeamPublication
): Promise<TeamOpenedObject | null> {
  const heads = readTeamHeads(row.header);
  const { scope: state, team } = statesAt(scope, heads);
  const { ctx, nonce, wrapNonce, wrapped } = await verifyTeamObject(state, team, { body: row.header,
    signature: row.signature }, row.ciphertext, publication);
  teamCryptoCheck(ctx.type === type && encodeHex(ctx.id) === encodeHex(id) && ctx.version === row.version,
    'invalid_object');
  const key = scope.keys.get(ctx.epoch);
  const dek = key !== undefined
    ? await unwrapTeamDek(key.bytes(), wrapNonce, wrapped, teamWrapAad(ctx))
    : await rewrapped(scope, ctx, row.wraps);
  if (dek === null) {
    return null;
  }
  let plain: Uint8Array;
  try {
    plain = await decryptTeamObject(dek, nonce, row.header, row.ciphertext, type);
  } finally {
    dek.fill(0);
  }
  const digest = encodeHex(await teamObjectDigest(row.header, row.ciphertext));
  return read(type, validateTeamPayload(type, plain), row.version, digest);
}

/** What `checkTeamVersion` compares two versions of a resource by. */
export function teamVersionOf(row: TeamObjectRow): TeamVersionRef {
  const heads = readTeamHeads(row.header);
  return { version: row.version, team: heads.team, project: heads.project };
}

function textAt(map: Map<number, TeamCborValue>, key: number): string {
  return map.get(key)?.asText() ?? '';
}

function read(type: number, value: TeamCborValue, version: number, digest: string): TeamOpenedObject {
  const map = value.asMap();
  const first = map.get(0) as TeamCborValue;
  switch (type) {
    case TEAM_PROJECT_INFO:
      return { version, digest, info: { name: first.asText(), about: textAt(map, 1) } };
    case TEAM_REPOSITORY:
      return {
        version, digest,
        repository: { host: first.asUint(), url: textAt(map, 1), branch: textAt(map, 3), name: textAt(map, 4) },
      };
    case TEAM_RESOURCE:
      return {
        version, digest,
        text: {
          kind: first.asUint() === 1 ? 'skill' : 'prompt', name: textAt(map, 1), summary: textAt(map, 3),
          body: textAt(map, 2),
        },
      };
    default:
      return {
        version, digest,
        entries: first.asArray().map((line: TeamCborValue): TeamListEntry => {
          const row = line.asArray();
          return {
            resourceId: teamIdText(row[0].asBytes()), isOfTeam: row[1].asUint() === 1, version: row[2].asUint(),
            digest: type === TEAM_ACTIVATIONS ? encodeHex(row[3].asBytes()) : '',
          };
        }),
      };
  }
}
