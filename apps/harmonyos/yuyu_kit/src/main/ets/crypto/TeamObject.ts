// Team key protocol Suite 1 encrypted object header validation, payload schema checks,
// sealing, and DEK rewrapping (protocol sections 5.4, 5.5, 5.7).
// Reuses AES-256-GCM, ISO 7816-4 padding, and Ed25519 primitives from TeamHpke and TeamEd25519.

import { bytesEqual, concatBytes, encodeHex, utf8Encode } from './BaseEncoding';
import { currentCryptoPrimitives } from './Primitives';
import type { CryptoPrimitives, Ed25519KeyPair } from './Primitives';
import {
  checkTeamBytes,
  decodeTeamCbor,
  encodeTeamCbor,
  TeamCborValue,
  teamCryptoCheck,
} from './TeamCbor';
import {
  isProjectLead,
  isTeamManager,
  isValidTeamObjectId,
} from './TeamChain';
import type { TeamChainState, TeamDevice, TeamPublication } from './TeamChain';
import { teamEd25519Sign, teamEd25519Verify } from './TeamEd25519';
import {
  encryptTeamObject,
  teamDomainMessage,
  teamWrapAad,
  wrapTeamDek,
} from './TeamHpke';
import type { TeamObjectContext } from './TeamHpke';
import {
  encodeTeamHead,
  parseTeamHead,
  sameTeamScope,
  signTeamBody,
  teamHeadMatches,
} from './TeamSuite';
import type { TeamChainHead, TeamSignedRecord } from './TeamSuite';

const REPO_URL_FORBIDDEN_RE = /[?#@]/;

export interface TeamVerifiedObjectHeader {
  ctx: TeamObjectContext;
  signer: Uint8Array;
  pk: Uint8Array;
  teamHead: TeamChainHead;
  projectHead?: TeamChainHead;
  nonce: Uint8Array;
  wrapNonce: Uint8Array;
  wrapped: Uint8Array;
}

export interface TeamSealedObject {
  body: Uint8Array;
  ciphertext: Uint8Array;
  signature: Uint8Array;
}

function iso7816BucketSize(size: number): number {
  teamCryptoCheck(Number.isSafeInteger(size) && size > 0, 'invalid_object');
  if (size <= 4096) {
    return Math.ceil(size / 256) * 256;
  }
  if (size <= 65536) {
    return Math.ceil(size / 1024) * 1024;
  }
  return Math.ceil(size / 16384) * 16384;
}

export async function teamObjectDigest(
  header: Uint8Array,
  ciphertext: Uint8Array,
  primitives: CryptoPrimitives = currentCryptoPrimitives()
): Promise<Uint8Array> {
  return primitives.sha256(concatBytes([header, ciphertext]));
}

function checkPayloadText(
  value: TeamCborValue | undefined,
  minBytes: number,
  maxBytes: number
): string {
  teamCryptoCheck(value !== undefined, 'invalid_format');
  const text = (value as TeamCborValue).asText();
  const byteLength = utf8Encode(text).length;
  teamCryptoCheck(byteLength >= minBytes && byteLength <= maxBytes, 'invalid_format');
  return text;
}

/** Validates a Suite 1 object plaintext CBOR payload (types 1..5) without NFC normalization. */
export function validateTeamPayload(type: number, raw: Uint8Array): TeamCborValue {
  const value = decodeTeamCbor(raw, true);
  if (type === 1) {
    const m = value.asMap([0], [1]);
    checkPayloadText(m.get(0), 1, 128);
    if (m.has(1)) {
      checkPayloadText(m.get(1), 0, 2048);
    }
    return value;
  }
  if (type === 2) {
    const m = value.asMap([0, 1], [2, 3, 4]);
    (m.get(0) as TeamCborValue).asUint(1, 4);
    const url = checkPayloadText(m.get(1), 1, 1024);
    teamCryptoCheck(!REPO_URL_FORBIDDEN_RE.test(url), 'invalid_format');
    if (m.has(2)) checkPayloadText(m.get(2), 1, 256);
    if (m.has(3)) checkPayloadText(m.get(3), 1, 256);
    if (m.has(4)) checkPayloadText(m.get(4), 1, 128);
    return value;
  }
  if (type === 3) {
    const m = value.asMap([0, 1, 2], [3]);
    (m.get(0) as TeamCborValue).asUint(1, 2);
    checkPayloadText(m.get(1), 1, 128);
    checkPayloadText(m.get(2), 0, 256 * 1024);
    if (m.has(3)) {
      checkPayloadText(m.get(3), 0, 512);
    }
    return value;
  }
  teamCryptoCheck(type === 4 || type === 5, 'invalid_format');
  const m = value.asMap([0]);
  const entries = (m.get(0) as TeamCborValue).asArray();
  for (let i = 0; i < entries.length; i++) {
    const row = entries[i].asArray(type, type);
    row[0].asBytes(16);
    row[1].asUint(1, 2);
    row[2].asUint(1);
    if (type === 4) {
      row[3].asBytes(32);
    } else {
      row[3].asUint(1, 4);
      row[4].asUint(1, 2);
    }
  }
  return value;
}

function verifyObjectAuthor(
  state: TeamChainState,
  team: TeamChainState | undefined,
  record: TeamSignedRecord,
  rewrap: boolean
): TeamVerifiedObjectHeader {
  teamCryptoCheck(!state.recovering, 'commit_forbidden');
  const requiredKeys: number[] = rewrap
    ? [0, 1, 2, 4, 5, 6, 7, 8, 9, 11, 12]
    : [0, 1, 2, 4, 5, 6, 7, 8, 9, 11, 12, 13];
  const m = decodeTeamCbor(record.body).asMap(requiredKeys, [3, 10]);
  const ctx: TeamObjectContext = {
    instance: (m.get(1) as TeamCborValue).asBytes(16),
    team: (m.get(2) as TeamCborValue).asBytes(16),
    project: m.has(3) ? (m.get(3) as TeamCborValue).asBytes(16) : undefined,
    type: (m.get(4) as TeamCborValue).asUint(1, 5),
    id: (m.get(5) as TeamCborValue).asBytes(16),
    version: (m.get(6) as TeamCborValue).asUint(1),
    epoch: (m.get(7) as TeamCborValue).asUint(1),
  };
  teamCryptoCheck(
    (m.get(0) as TeamCborValue).asUint() === 1 &&
      sameTeamScope(
        { instance: ctx.instance, team: ctx.team, project: ctx.project },
        { instance: state.instance, team: state.team, project: state.project }
      ) &&
      isValidTeamObjectId(state, ctx.type, ctx.id) &&
      (ctx.project !== undefined) === m.has(10),
    'invalid_format'
  );
  const teamHead = parseTeamHead(m.get(9));
  const projectHead = m.has(10) ? parseTeamHead(m.get(10)) : undefined;
  const teamState = state.project !== undefined ? team : state;
  teamCryptoCheck(
    teamState !== undefined &&
      teamState.project === undefined &&
      bytesEqual(teamState.instance, state.instance) &&
      bytesEqual(teamState.team, state.team) &&
      teamHeadMatches(teamHead, teamState.head) &&
      (state.project === undefined ||
        (projectHead !== undefined &&
          teamHeadMatches(projectHead, state.head) &&
          state.teamHead !== undefined &&
          teamHead.seq >= state.teamHead.seq)),
    'chain_conflict'
  );
  teamCryptoCheck(state.epoch === ctx.epoch, 'stale_epoch');
  const resolvedTeam = teamState as TeamChainState;
  const signer = (m.get(8) as TeamCborValue).asBytes(16);
  const device = resolvedTeam.devices.get(encodeHex(signer));
  teamCryptoCheck(
    device !== undefined &&
      !device.revoked &&
      device.kind <= 2 &&
      (state.project !== undefined
        ? isProjectLead(state, resolvedTeam, device.account)
        : isTeamManager(resolvedTeam, device.account)),
    'commit_forbidden'
  );
  const resolvedDevice = device as TeamDevice;
  return {
    ctx,
    signer,
    pk: resolvedDevice.sign,
    teamHead,
    projectHead,
    nonce: (m.get(11) as TeamCborValue).asBytes(12),
    wrapNonce: (m.get(rewrap ? 11 : 12) as TeamCborValue).asBytes(12),
    wrapped: (m.get(rewrap ? 12 : 13) as TeamCborValue).asBytes(48),
  };
}

export async function verifyTeamObject(
  state: TeamChainState,
  team: TeamChainState | undefined,
  record: TeamSignedRecord,
  ciphertext: Uint8Array,
  pub?: TeamPublication,
  primitives: CryptoPrimitives = currentCryptoPrimitives()
): Promise<TeamVerifiedObjectHeader> {
  const header = verifyObjectAuthor(state, team, record, false);
  const paddedLength = ciphertext.length - 16;
  const maxLength = header.ctx.type === 3 ? 256 * 1024 : 32 * 1024;
  teamCryptoCheck(
    paddedLength > 0 && paddedLength <= maxLength && paddedLength === iso7816BucketSize(paddedLength),
    'invalid_object'
  );
  if (header.ctx.type !== 3) {
    const computedDigest = await teamObjectDigest(record.body, ciphertext, primitives);
    teamCryptoCheck(
      pub !== undefined &&
        pub.version === header.ctx.version &&
        pub.type === header.ctx.type &&
        bytesEqual(pub.id, header.ctx.id) &&
        bytesEqual(pub.signer, header.signer) &&
        teamHeadMatches(pub.previous, state.head) &&
        teamHeadMatches(pub.team, header.teamHead) &&
        bytesEqual(pub.digest, computedDigest),
      'invalid_object'
    );
  }
  const ctHash = await primitives.sha256(ciphertext);
  const validSig = await teamEd25519Verify(
    header.pk,
    teamDomainMessage('object-sig', [record.body, ctHash]),
    record.signature,
    primitives
  );
  teamCryptoCheck(validSig, 'invalid_signature');
  return header;
}

export async function verifyTeamRewrap(
  state: TeamChainState,
  team: TeamChainState | undefined,
  record: TeamSignedRecord,
  original: TeamObjectContext,
  primitives: CryptoPrimitives = currentCryptoPrimitives()
): Promise<TeamVerifiedObjectHeader> {
  const header = verifyObjectAuthor(state, team, record, true);
  teamCryptoCheck(
    sameTeamScope(
      { instance: header.ctx.instance, team: header.ctx.team, project: header.ctx.project },
      { instance: original.instance, team: original.team, project: original.project }
    ) &&
      header.ctx.type === original.type &&
      bytesEqual(header.ctx.id, original.id) &&
      header.ctx.version === original.version,
    'invalid_format'
  );
  teamCryptoCheck(header.ctx.epoch > original.epoch, 'stale_epoch');
  const validSig = await teamEd25519Verify(
    header.pk,
    teamDomainMessage('rewrap-sig', [record.body]),
    record.signature,
    primitives
  );
  teamCryptoCheck(validSig, 'invalid_signature');
  return header;
}

export async function sealTeamObject(
  ctx: TeamObjectContext,
  state: TeamChainState,
  team: TeamChainState | undefined,
  signer: Uint8Array,
  seed: Uint8Array,
  key: Uint8Array,
  plain: Uint8Array,
  primitives: CryptoPrimitives = currentCryptoPrimitives()
): Promise<TeamSealedObject> {
  validateTeamPayload(ctx.type, plain);
  checkTeamBytes(signer, 16);
  checkTeamBytes(seed, 32);
  checkTeamBytes(key, 32);
  const teamRef = team !== undefined ? team : state;
  teamCryptoCheck(
    teamRef.head !== undefined && (ctx.project === undefined || state.head !== undefined),
    'chain_conflict'
  );
  const seedCopy = seed.slice();
  const keyCopy = key.slice();
  const nonce = primitives.randomBytes(12);
  const wrapNonce = primitives.randomBytes(12);
  const dek = primitives.randomBytes(32);
  let signerPair: Ed25519KeyPair | null = null;
  try {
    const wrappedDek = await wrapTeamDek(keyCopy, wrapNonce, dek, teamWrapAad(ctx), primitives);
    const body = encodeTeamCbor(
      TeamCborValue.fields([
        TeamCborValue.uint(1),
        TeamCborValue.bytes(ctx.instance),
        TeamCborValue.bytes(ctx.team),
        ctx.project !== undefined ? TeamCborValue.bytes(ctx.project) : undefined,
        TeamCborValue.uint(ctx.type),
        TeamCborValue.bytes(ctx.id),
        TeamCborValue.uint(ctx.version),
        TeamCborValue.uint(ctx.epoch),
        TeamCborValue.bytes(signer),
        encodeTeamHead(teamRef.head as TeamChainHead),
        ctx.project !== undefined ? encodeTeamHead(state.head as TeamChainHead) : undefined,
        TeamCborValue.bytes(nonce),
        TeamCborValue.bytes(wrapNonce),
        TeamCborValue.bytes(wrappedDek),
      ])
    );
    const ciphertext = await encryptTeamObject(dek, nonce, body, plain, ctx.type, primitives);
    const ctHash = await primitives.sha256(ciphertext);
    const signature = await teamEd25519Sign(
      seedCopy,
      teamDomainMessage('object-sig', [body, ctHash]),
      primitives
    );
    const header = verifyObjectAuthor(state, team, { body, signature }, false);
    signerPair = await primitives.importEd25519KeyPair(seedCopy);
    teamCryptoCheck(bytesEqual(header.pk, signerPair.publicKey), 'commit_forbidden');
    return { body, ciphertext, signature };
  } finally {
    dek.fill(0);
    seedCopy.fill(0);
    keyCopy.fill(0);
    if (signerPair !== null) {
      signerPair.seed.fill(0);
    }
  }
}

export async function rewrapTeamObject(
  ctx: TeamObjectContext,
  state: TeamChainState,
  team: TeamChainState | undefined,
  signer: Uint8Array,
  seed: Uint8Array,
  key: Uint8Array,
  dek: Uint8Array,
  primitives: CryptoPrimitives = currentCryptoPrimitives()
): Promise<TeamSignedRecord> {
  checkTeamBytes(signer, 16);
  checkTeamBytes(seed, 32);
  checkTeamBytes(key, 32);
  checkTeamBytes(dek, 32);
  const teamRef = team !== undefined ? team : state;
  teamCryptoCheck(
    teamRef.head !== undefined && (ctx.project === undefined || state.head !== undefined),
    'chain_conflict'
  );
  const keyCopy = key.slice();
  const dekCopy = dek.slice();
  const nonce = primitives.randomBytes(12);
  try {
    const newCtx: TeamObjectContext = {
      instance: ctx.instance,
      team: ctx.team,
      project: ctx.project,
      type: ctx.type,
      id: ctx.id,
      version: ctx.version,
      epoch: state.epoch,
    };
    const wrapped = await wrapTeamDek(keyCopy, nonce, dekCopy, teamWrapAad(newCtx), primitives);
    const record = await signTeamBody(
      'rewrap-sig',
      TeamCborValue.fields([
        TeamCborValue.uint(1),
        TeamCborValue.bytes(ctx.instance),
        TeamCborValue.bytes(ctx.team),
        ctx.project !== undefined ? TeamCborValue.bytes(ctx.project) : undefined,
        TeamCborValue.uint(ctx.type),
        TeamCborValue.bytes(ctx.id),
        TeamCborValue.uint(ctx.version),
        TeamCborValue.uint(state.epoch),
        TeamCborValue.bytes(signer),
        encodeTeamHead(teamRef.head as TeamChainHead),
        ctx.project !== undefined ? encodeTeamHead(state.head as TeamChainHead) : undefined,
        TeamCborValue.bytes(nonce),
        TeamCborValue.bytes(wrapped),
      ]),
      seed,
      primitives
    );
    await verifyTeamRewrap(state, team, record, ctx, primitives);
    return record;
  } finally {
    keyCopy.fill(0);
    dekCopy.fill(0);
  }
}
