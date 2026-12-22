// Team key protocol Suite 1 local effective publication evaluation, withdrawal merging,
// monotonic version checks, and post-approval preview confirmation (protocol sections 3.7, 4.4, 5.4, 9).

import { bytesEqual, encodeHex } from './BaseEncoding';
import { TeamCborValue, teamCryptoCheck } from './TeamCbor';
import { teamObjectKey } from './TeamChain';
import type { TeamAnchor, TeamCommit } from './TeamCommit';
import { teamHeadMatches } from './TeamSuite';
import type { TeamChainHead } from './TeamSuite';

export interface TeamVerifiedCommit {
  commit: TeamCommit;
  hash: Uint8Array;
  account?: Uint8Array;
}

export interface TeamEffectiveState {
  marked: Set<number>;
  unconfirmed: Set<string>;
  blocked: Set<string>;
  review: Set<string>;
  versions: Map<string, number[]>;
  latest: Map<string, number>;
  pauseWrites: boolean;
}

export interface TeamVersionRef {
  version: number;
  team: TeamChainHead;
  project?: TeamChainHead;
}

export interface TeamPreviewSnapshot {
  recovery: number;
  fingerprint?: string;
}

interface RevocationEntry {
  seq: number;
  limit: number;
}

function findProjectAnchor(anchors: ReadonlyArray<TeamAnchor>, projectId: Uint8Array): TeamAnchor | undefined {
  for (let i = 0; i < anchors.length; i++) {
    if (bytesEqual(anchors[i].project, projectId)) {
      return anchors[i];
    }
  }
  return undefined;
}

function isAffectedByRevocation(
  revoked: Map<string, RevocationEntry[]>,
  key: string,
  refTeamSeq: number,
  projectSeq: number
): boolean {
  const entries = revoked.get(key);
  if (entries === undefined) {
    return false;
  }
  for (let i = 0; i < entries.length; i++) {
    if (entries[i].seq > refTeamSeq && projectSeq > entries[i].limit) {
      return true;
    }
  }
  return false;
}

/**
 * Computes local publication validity, marked commits, unconfirmed/blocked members,
 * and write-pause status from verified project and team histories starting at genesis.
 * Must be recomputed whenever either chain advances without mutating verified snapshots.
 */
export function evaluateTeamEffective(
  project: ReadonlyArray<TeamVerifiedCommit>,
  team: ReadonlyArray<TeamVerifiedCommit>
): TeamEffectiveState {
  teamCryptoCheck(project.length > 0 && project[0].commit.project !== undefined, 'chain_conflict');
  const projectId = project[0].commit.project as Uint8Array;
  const teamId = project[0].commit.team;
  const instanceId = project[0].commit.instance;

  const revoked = new Map<string, RevocationEntry[]>();
  for (let index = 0; index < team.length; index++) {
    const r = team[index].commit;
    teamCryptoCheck(
      r.seq === index &&
        r.project === undefined &&
        bytesEqual(r.team, teamId) &&
        bytesEqual(r.instance, instanceId),
      'chain_conflict'
    );
    const anchor = findProjectAnchor(r.anchors, projectId);
    if (anchor !== undefined) {
      teamCryptoCheck(anchor.head.seq < project.length, 'sync_required');
      const anchoredRow = project[anchor.head.seq];
      teamCryptoCheck(bytesEqual(anchor.head.hash, anchoredRow.hash), 'chain_conflict');
    }
    const limit = anchor !== undefined ? anchor.head.seq : -1;
    for (let j = 0; j < r.ops.length; j++) {
      const op = r.ops[j];
      if (op.code !== 3 && op.code !== 7) {
        continue;
      }
      const key = `${op.code}-${encodeHex(op.target as Uint8Array)}`;
      let rows = revoked.get(key);
      if (rows === undefined) {
        rows = [];
        revoked.set(key, rows);
      }
      rows.push({ seq: r.seq, limit });
    }
  }

  const members = new Set<string>();
  const unconfirmed = new Set<string>();
  const blocked = new Set<string>();
  const marked = new Set<number>();
  const review = new Set<string>();
  const versions = new Map<string, number[]>();
  const latest = new Map<string, number>();

  for (let i = 0; i < project.length; i++) {
    const entry = project[i];
    const c = entry.commit;
    teamCryptoCheck(
      c.seq === i &&
        c.project !== undefined &&
        bytesEqual(c.project, projectId) &&
        c.teamHead !== undefined,
      'chain_conflict'
    );
    const teamHead = c.teamHead as TeamChainHead;
    const ref = teamHead.seq;
    teamCryptoCheck(ref < team.length, 'sync_required');
    const refRow = team[ref];
    teamCryptoCheck(bytesEqual(refRow.hash, teamHead.hash), 'chain_conflict');

    const accountHex = entry.account !== undefined ? encodeHex(entry.account) : '';
    const bad =
      isAffectedByRevocation(revoked, `7-${encodeHex(c.signer)}`, ref, c.seq) ||
      (accountHex.length > 0 &&
        (isAffectedByRevocation(revoked, `3-${accountHex}`, ref, c.seq) ||
          unconfirmed.has(accountHex)));
    if (bad) {
      marked.add(i);
    }

    for (let j = 0; j < c.ops.length; j++) {
      const op = c.ops[j];
      if (op.code === 28) {
        const objType = op.type as number;
        const objVersion = op.version as number;
        const objKey = teamObjectKey(objType, op.target as Uint8Array);
        latest.set(objKey, objVersion);
        if (!bad) {
          versions.set(objKey, [objVersion]);
        } else if (objType === 5) {
          const existing = versions.get(objKey);
          const merged: number[] = [];
          if (existing !== undefined) {
            for (let k = 0; k < existing.length; k++) {
              merged.push(existing[k]);
            }
          }
          merged.push(objVersion);
          versions.set(objKey, merged);
        }
      } else if (op.code === 21 || op.code === 22 || op.code === 23) {
        const key = encodeHex(op.target as Uint8Array);
        if (op.code === 23) {
          members.delete(key);
          blocked.delete(key);
          unconfirmed.delete(key);
          if (bad) {
            review.add(key);
          }
        } else {
          if (op.code === 22) {
            if (op.role === 1) {
              if (bad || blocked.has(key)) {
                unconfirmed.add(key);
              }
            } else {
              unconfirmed.delete(key);
              if (bad) {
                if (members.has(key)) {
                  review.add(key);
                } else {
                  blocked.add(key);
                }
              }
            }
          }
          members.add(key);
        }
      }
    }
  }

  // In a verified history only an intermediate empty-project recovery batch ends in op 23.
  const lastCommit = project[project.length - 1].commit;
  const recovering =
    lastCommit.ops.length > 0 && lastCommit.ops[lastCommit.ops.length - 1].code === 23;
  return {
    marked,
    unconfirmed,
    blocked,
    review,
    versions,
    latest,
    pauseWrites: blocked.size > 0 || recovering,
  };
}

/**
 * Returns the deduplicated list of object versions that must be fetched and verified,
 * always placing the latest on-chain published version first even if locally excluded.
 */
export function requiredTeamVersions(selected: ReadonlyArray<number>, latest: number): number[] {
  const seen = new Set<number>();
  const out: number[] = [];
  seen.add(latest);
  out.push(latest);
  for (let i = 0; i < selected.length; i++) {
    const version = selected[i];
    if (!seen.has(version)) {
      seen.add(version);
      out.push(version);
    }
  }
  return out;
}

/**
 * Merges project withdrawal list versions additively, preferring action 2 (hard stop)
 * over action 1 when the same (resourceId, scope, version) appears across versions.
 */
export function mergeTeamWithdrawals(
  selected: ReadonlyArray<number>,
  rows: Map<number, ReadonlyArray<TeamCborValue>>
): TeamCborValue[][] {
  const union = new Map<string, TeamCborValue[]>();
  for (let i = 0; i < selected.length; i++) {
    const entries = rows.get(selected[i]);
    teamCryptoCheck(entries !== undefined, 'invalid_object');
    const versionEntries = entries as ReadonlyArray<TeamCborValue>;
    for (let j = 0; j < versionEntries.length; j++) {
      const row = versionEntries[j].asArray(5, 5);
      const resourceHex = encodeHex(row[0].asBytes(16));
      const scopeKind = row[1].asUint(1, 2);
      const version = row[2].asUint(1);
      row[3].asUint(1, 4);
      const action = row[4].asUint(1, 2);
      const key = `${resourceHex}/${scopeKind}/${version}`;
      if (!union.has(key) || action === 2) {
        union.set(key, row);
      }
    }
  }
  const result: TeamCborValue[][] = [];
  union.forEach((row: TeamCborValue[]): void => {
    result.push(row);
  });
  return result;
}

function isHeadOrdered(before: TeamChainHead, after: TeamChainHead): boolean {
  return before.seq < after.seq || teamHeadMatches(before, after);
}

export function checkTeamVersion(before: TeamVersionRef, after: TeamVersionRef): void {
  const projectOk =
    before.project !== undefined
      ? after.project !== undefined && isHeadOrdered(before.project, after.project)
      : after.project === undefined;
  teamCryptoCheck(
    after.version >= before.version && isHeadOrdered(before.team, after.team) && projectOk,
    'chain_conflict'
  );
}

/**
 * Compares unanchored join-preview recovery metadata against the verified chain anchored
 * by the approver device. Any mismatch triggers an alarm; matching previews still require
 * explicit user confirmation before first decrypt or write.
 */
export function confirmTeamPreview(
  preview: TeamPreviewSnapshot,
  actual: TeamPreviewSnapshot,
  confirmed: boolean
): void {
  teamCryptoCheck(
    preview.recovery === actual.recovery && preview.fingerprint === actual.fingerprint,
    'chain_conflict'
  );
  teamCryptoCheck(confirmed, 'commit_forbidden');
}
