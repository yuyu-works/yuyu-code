// The requests of devices that want to get into a team.

import { decodeBase64, encodeHex } from '../crypto/BaseEncoding';
import { TeamCryptoError } from '../crypto/TeamCbor';
import { teamDeviceId } from '../crypto/TeamHpke';
import type { TeamScope } from '../crypto/TeamHpke';
import { verifyTeamEnrollment } from '../crypto/TeamIdentity';
import type { TeamEnrollment } from '../crypto/TeamIdentity';
import type { TeamRequestRow } from './TeamHttp';
import { teamIdText } from './TeamStore';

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
