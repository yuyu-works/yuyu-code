// The requests of devices that want to get into a team.

import { decodeBase64, encodeHex } from '../crypto/BaseEncoding';
import { TeamCryptoError } from '../crypto/TeamCbor';
import { teamDeviceId, teamFingerprint } from '../crypto/TeamHpke';
import type { TeamScope } from '../crypto/TeamHpke';
import { verifyTeamEnrollment } from '../crypto/TeamIdentity';
import type { TeamEnrollment } from '../crypto/TeamIdentity';
import type { TeamRequestRow } from './TeamHttp';
import { teamIdText } from './TeamKeys';

/** A request that its device signed the way the server tells it. */
export interface TeamCheckedRequest extends TeamRequestRow {
  /** Whether a link brought whoever asks, on the web or one for the app. */
  invite: '' | 'web' | 'app';
  /** Six groups of digits that stand for the keys of the device. */
  fingerprint: string;
}

/** What a device signed when it asked, or null when it did not sign it or the server says something else about it. */
export async function readTeamEnrollment(row: TeamRequestRow, scope: TeamScope): Promise<TeamEnrollment | null> {
  const body = decodeBase64(row.body);
  const signature = decodeBase64(row.signature);
  if (body === null || signature === null) {
    return null;
  }
  try {
    const asked = await verifyTeamEnrollment({ body, signature });
    const isTheirs = encodeHex(asked.instance) === encodeHex(scope.instance) &&
      encodeHex(asked.team) === encodeHex(scope.team) && teamIdText(asked.account) === row.accountId &&
      teamIdText(asked.request) === row.requestId && asked.kind === row.kind &&
      teamIdText(await teamDeviceId(asked.sign, asked.kem)) === row.deviceId;
    return isTheirs ? asked : null;
  } catch (error) {
    if (error instanceof TeamCryptoError) {
      return null;
    }
    throw error;
  }
}

/** Everything about a request that the signature speaks for. */
function signedPart({ requestId, accountId, deviceId, kind, body, signature }: TeamRequestRow): string {
  return [requestId, accountId, deviceId, kind, body, signature].join(' ');
}

/** The requests that hold. Those among `known` were checked before. */
export async function checkTeamRequests(
  rows: TeamRequestRow[], known: TeamCheckedRequest[], scope: TeamScope,
): Promise<TeamCheckedRequest[]> {
  const before = new Map(known.map((row: TeamCheckedRequest): [string, TeamCheckedRequest] => [signedPart(row), row]));
  const checked = await Promise.all(rows.map(async (row: TeamRequestRow): Promise<TeamCheckedRequest | null> => {
    const same = before.get(signedPart(row));
    if (same !== undefined) {
      return { ...row, invite: same.invite, fingerprint: same.fingerprint };
    }
    const asked = await readTeamEnrollment(row, scope);
    return asked === null ? null : {
      ...row, invite: asked.invite === undefined ? '' : asked.mac === undefined ? 'web' : 'app',
      fingerprint: await teamFingerprint(asked.sign, asked.kem),
    };
  }));
  return checked.filter((row: TeamCheckedRequest | null): row is TeamCheckedRequest => row !== null);
}
