// Team key protocol Suite 1 chain commit and operation CBOR parser (protocol sections 3.1, 3.3, 3.5).

import {
  compareUnsignedBytes,
  decodeTeamCbor,
  TeamCborValue,
  teamCryptoCheck,
} from './TeamCbor';
import {
  checkTeamUuidV4,
  parseTeamDeviceKeys,
  parseTeamHead,
} from './TeamSuite';
import type { TeamChainHead, TeamDeviceKeys } from './TeamSuite';

export interface TeamAnchor {
  project: Uint8Array;
  head: TeamChainHead;
}

export interface TeamOperation {
  code: number;
  mode?: number;
  recovery?: number;
  target?: Uint8Array;
  reason?: number;
  role?: number;
  device?: Uint8Array;
  signature?: Uint8Array;
  kind?: number;
  method?: number;
  keys?: TeamDeviceKeys;
  request?: Uint8Array;
  epoch?: number;
  check?: Uint8Array;
  recipients?: Uint8Array;
  type?: number;
  version?: number;
  digest?: Uint8Array;
}

export interface TeamCommit {
  instance: Uint8Array;
  team: Uint8Array;
  project?: Uint8Array;
  seq: number;
  previous?: Uint8Array;
  signer: Uint8Array;
  ops: TeamOperation[];
  teamHead?: TeamChainHead;
  events: Uint8Array[];
  time: number;
  anchors: TeamAnchor[];
}

const MAX_SAFE_UINT = 9007199254740991;

function reqBytes(m: Map<number, TeamCborValue>, key: number, size: number): Uint8Array {
  const val = m.get(key);
  teamCryptoCheck(val !== undefined, 'invalid_format');
  return (val as TeamCborValue).asBytes(size);
}

function reqUint(
  m: Map<number, TeamCborValue>,
  key: number,
  min: number = 1,
  max: number = MAX_SAFE_UINT
): number {
  const val = m.get(key);
  teamCryptoCheck(val !== undefined, 'invalid_format');
  return (val as TeamCborValue).asUint(min, max);
}

function parseOperation(value: TeamCborValue, isReopened: boolean): TeamOperation {
  const m = value.asMap();
  const code = reqUint(m, 0, 0);
  switch (code) {
    case 1:
      value.asMap([0, 1, 2, 3]);
      return {
        code: 1,
        mode: reqUint(m, 1, 1, 2),
        recovery: reqUint(m, 2, 1, 2),
        target: reqBytes(m, 3, 16),
      };
    case 2:
    case 21:
    case 25:
      value.asMap([0, 1]);
      return {
        code,
        target: reqBytes(m, 1, 16),
      };
    case 3:
    case 7:
    case 23:
      value.asMap([0, 1, 2]);
      return {
        code,
        target: reqBytes(m, 1, 16),
        reason: reqUint(m, 2, 1, code === 7 ? 5 : 4),
      };
    case 4:
    case 22:
      value.asMap([0, 1, 2]);
      return {
        code,
        target: reqBytes(m, 1, 16),
        role: reqUint(m, 2, 1, 2),
      };
    case 5:
      value.asMap([0, 1, 2, 3]);
      return {
        code: 5,
        target: reqBytes(m, 1, 16),
        device: reqBytes(m, 2, 16),
        signature: reqBytes(m, 3, 64),
      };
    case 6: {
      const kind = reqUint(m, 4, 1, 5);
      const method = reqUint(m, 5, 0, 5);
      teamCryptoCheck(kind !== 4 && (kind <= 2 || method === 0 || method === 5), 'invalid_format');
      const required: number[] = [0, 2, 3, 4, 5];
      if (kind <= 2) {
        required.push(1);
      }
      if (kind <= 2 && method !== 0) {
        required.push(6);
      }
      value.asMap(required);
      return {
        code: 6,
        kind,
        method,
        keys: parseTeamDeviceKeys(m.get(2), m.get(3), isReopened),
        target: kind <= 2 ? reqBytes(m, 1, 16) : undefined,
        request: m.has(6) ? checkTeamUuidV4(m.get(6)) : undefined,
      };
    }
    case 8:
    case 27:
      value.asMap([0, 1, 2, 3]);
      return {
        code,
        epoch: reqUint(m, 1, 1),
        check: reqBytes(m, 2, 32),
        recipients: reqBytes(m, 3, 32),
      };
    case 9:
    case 28: {
      value.asMap([0, 1, 2, 3, 4]);
      const objType = reqUint(m, 1, 1, 5);
      teamCryptoCheck(objType === 5 || (code === 28 && objType !== 3), 'invalid_format');
      return {
        code,
        type: objType,
        target: reqBytes(m, 2, 16),
        version: reqUint(m, 3, 1),
        digest: reqBytes(m, 4, 32),
      };
    }
    case 24:
      value.asMap([0, 1, 2, 3]);
      return {
        code: 24,
        keys: parseTeamDeviceKeys(m.get(1), m.get(2), isReopened),
        target: reqBytes(m, 3, 16),
      };
    default:
      teamCryptoCheck(false, 'invalid_format');
      return { code: 0 };
  }
}

function checkStrictlyOrdered(ids: ReadonlyArray<Uint8Array>): void {
  for (let i = 1; i < ids.length; i++) {
    teamCryptoCheck(compareUnsignedBytes(ids[i - 1], ids[i]) < 0, 'invalid_format');
  }
}

export function parseTeamCommit(raw: Uint8Array, isReopened: boolean = false): TeamCommit {
  const m = decodeTeamCbor(raw).asMap([0, 1, 2, 3, 5, 7, 8, 11], [4, 6, 9, 10, 12]);
  teamCryptoCheck((m.get(0) as TeamCborValue).asUint() === 1, 'invalid_format');
  const isProject = (m.get(1) as TeamCborValue).asUint(1, 2) === 2;
  const seq = (m.get(5) as TeamCborValue).asUint();
  teamCryptoCheck(
    m.has(4) === isProject && m.has(9) === isProject && m.has(6) === (seq > 0),
    'invalid_format'
  );

  const opValues = (m.get(8) as TeamCborValue).asArray(1, 64);
  const ops: TeamOperation[] = [];
  let hasRevokeOrRemove = false;
  for (let i = 0; i < opValues.length; i++) {
    const op = parseOperation(opValues[i], isReopened);
    teamCryptoCheck((op.code >= 21) === isProject, 'invalid_format');
    if (op.code === 3 || op.code === 7) {
      hasRevokeOrRemove = true;
    }
    ops.push(op);
  }

  const events: Uint8Array[] = [];
  if (m.has(10)) {
    const eventValues = (m.get(10) as TeamCborValue).asArray(1, 64);
    for (let i = 0; i < eventValues.length; i++) {
      events.push(eventValues[i].asBytes(16));
    }
    checkStrictlyOrdered(events);
  }

  const anchors: TeamAnchor[] = [];
  if (m.has(12)) {
    teamCryptoCheck(!isProject && hasRevokeOrRemove, 'invalid_format');
    const anchorRows = (m.get(12) as TeamCborValue).asArray(1);
    const projectIds: Uint8Array[] = [];
    for (let i = 0; i < anchorRows.length; i++) {
      const row = anchorRows[i].asArray(3, 3);
      const projectId = row[0].asBytes(16);
      const anchorHead: TeamChainHead = {
        seq: row[1].asUint(),
        hash: row[2].asBytes(32),
      };
      anchors.push({ project: projectId, head: anchorHead });
      projectIds.push(projectId);
    }
    checkStrictlyOrdered(projectIds);
  }

  return {
    instance: (m.get(2) as TeamCborValue).asBytes(16),
    team: (m.get(3) as TeamCborValue).asBytes(16),
    project: isProject ? (m.get(4) as TeamCborValue).asBytes(16) : undefined,
    seq,
    previous: seq > 0 ? (m.get(6) as TeamCborValue).asBytes(32) : undefined,
    signer: (m.get(7) as TeamCborValue).asBytes(16),
    ops,
    teamHead: isProject ? parseTeamHead(m.get(9)) : undefined,
    events,
    time: (m.get(11) as TeamCborValue).asUint(),
    anchors,
  };
}
