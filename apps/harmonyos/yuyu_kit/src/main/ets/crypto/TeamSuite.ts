// Shared Suite 1 protocol value helpers, signed record framing, UUIDv4 validation,
// device key generation, and receipt verification built on TeamCbor, TeamEd25519, and TeamHpke.

import { bytesEqual } from './BaseEncoding';
import { currentCryptoPrimitives } from './Primitives';
import type { CryptoPrimitives, Ed25519KeyPair, X25519KeyPair } from './Primitives';
import {
  checkTeamBytes,
  checkTeamUint,
  decodeTeamCbor,
  encodeTeamCbor,
  TeamCborValue,
  teamCryptoCheck,
  TeamCryptoError,
} from './TeamCbor';
import { isValidTeamSigningKey, teamEd25519Sign, teamEd25519Verify } from './TeamEd25519';
import { isValidTeamKemKey, teamDomainMessage } from './TeamHpke';
import type { TeamScope } from './TeamHpke';

export interface TeamChainHead {
  seq: number;
  hash: Uint8Array;
}

export interface TeamDeviceKeys {
  sign: Uint8Array;
  kem: Uint8Array;
}

export interface TeamSignedRecord {
  body: Uint8Array;
  signature: Uint8Array;
}

export interface TeamGeneratedDevice {
  seed: Uint8Array;
  secret: Uint8Array;
  sign: Uint8Array;
  kem: Uint8Array;
}

export type TeamSignDomain = 'commit' | 'enroll-request' | 'transfer-accept' | 'rewrap-sig';

export function teamScopeCborValues(scope: TeamScope): ReadonlyArray<TeamCborValue | undefined> {
  return [
    TeamCborValue.bytes(checkTeamBytes(scope.instance, 16)),
    TeamCborValue.bytes(checkTeamBytes(scope.team, 16)),
    scope.project !== undefined
      ? TeamCborValue.bytes(checkTeamBytes(scope.project, 16))
      : undefined,
  ];
}

export function parseTeamHead(value: TeamCborValue | undefined): TeamChainHead {
  teamCryptoCheck(value !== undefined, 'invalid_format');
  const pair = (value as TeamCborValue).asArray(2, 2);
  return {
    seq: pair[0].asUint(),
    hash: pair[1].asBytes(32),
  };
}

export function encodeTeamHead(head: TeamChainHead): TeamCborValue {
  return TeamCborValue.array([
    TeamCborValue.uint(checkTeamUint(head.seq)),
    TeamCborValue.bytes(checkTeamBytes(head.hash, 32)),
  ]);
}

export function teamHeadMatches(left: TeamChainHead, right: TeamChainHead | undefined): boolean {
  return right !== undefined && left.seq === right.seq && bytesEqual(left.hash, right.hash);
}

export function sameTeamScope(a: TeamScope, b: TeamScope): boolean {
  if (!bytesEqual(a.instance, b.instance) || !bytesEqual(a.team, b.team)) {
    return false;
  }
  if (a.project === undefined) {
    return b.project === undefined;
  }
  return b.project !== undefined && bytesEqual(a.project, b.project);
}

/** `isReopened` is for keys this device read before, from the very same bytes. */
export function parseTeamDeviceKeys(
  sign: TeamCborValue | undefined,
  kem: TeamCborValue | undefined,
  isReopened: boolean = false
): TeamDeviceKeys {
  teamCryptoCheck(sign !== undefined && kem !== undefined, 'invalid_format');
  const signBytes = (sign as TeamCborValue).asBytes(32);
  const kemBytes = (kem as TeamCborValue).asBytes(32);
  teamCryptoCheck(
    isReopened || (isValidTeamSigningKey(signBytes) && isValidTeamKemKey(kemBytes)),
    'invalid_format'
  );
  return { sign: signBytes, kem: kemBytes };
}

export function checkTeamUuidV4Bytes(id: Uint8Array): Uint8Array {
  checkTeamBytes(id, 16);
  teamCryptoCheck((id[6] >>> 4) === 4 && (id[8] >>> 6) === 2, 'invalid_format');
  return id;
}

export function checkTeamUuidV4(value: TeamCborValue | undefined): Uint8Array {
  teamCryptoCheck(value !== undefined, 'invalid_format');
  return checkTeamUuidV4Bytes((value as TeamCborValue).asBytes(16));
}

export async function generateTeamDevice(
  primitives: CryptoPrimitives = currentCryptoPrimitives()
): Promise<TeamGeneratedDevice> {
  let edPair: Ed25519KeyPair | null = null;
  let xPair: X25519KeyPair | null = null;
  try {
    edPair = await primitives.generateEd25519KeyPair();
    xPair = await primitives.generateX25519KeyPair();
    return {
      seed: edPair.seed,
      secret: xPair.privateKey,
      sign: edPair.publicKey,
      kem: xPair.publicKey,
    };
  } catch (error) {
    if (edPair !== null) edPair.seed.fill(0);
    if (xPair !== null) xPair.privateKey.fill(0);
    throw error as Error;
  }
}

export async function signTeamBody(
  domain: TeamSignDomain,
  value: TeamCborValue,
  seed: Uint8Array,
  primitives: CryptoPrimitives = currentCryptoPrimitives()
): Promise<TeamSignedRecord> {
  checkTeamBytes(seed, 32);
  const body = encodeTeamCbor(value);
  const seedCopy = seed.slice();
  try {
    const signature = await teamEd25519Sign(
      seedCopy,
      teamDomainMessage(domain, [body]),
      primitives
    );
    return { body, signature };
  } finally {
    seedCopy.fill(0);
  }
}

export function parseTeamSigned(raw: Uint8Array): TeamSignedRecord {
  const m = decodeTeamCbor(raw).asMap([0, 1]);
  return {
    body: (m.get(0) as TeamCborValue).asBytes(),
    signature: (m.get(1) as TeamCborValue).asBytes(64),
  };
}

export async function verifyTeamReceipt(
  scope: TeamScope,
  head: TeamChainHead,
  signature: Uint8Array,
  publicKeys: ReadonlyArray<Uint8Array>,
  primitives: CryptoPrimitives = currentCryptoPrimitives()
): Promise<void> {
  const scopeParts = teamScopeCborValues(scope);
  const fields = TeamCborValue.fields([
    scopeParts[0],
    scopeParts[1],
    scopeParts[2],
    TeamCborValue.uint(checkTeamUint(head.seq)),
    TeamCborValue.bytes(checkTeamBytes(head.hash, 32)),
  ]);
  const input = teamDomainMessage('receipt', [encodeTeamCbor(fields)]);
  for (let i = 0; i < publicKeys.length; i++) {
    if (await teamEd25519Verify(publicKeys[i], input, signature, primitives)) {
      return;
    }
  }
  throw new TeamCryptoError('invalid_receipt');
}
