// Suite 1 cryptographic primitive interoperability tests for HarmonyOS @yuyu/kit.
// Exercises Ed25519 (with prime-order subgroup validation), RFC 9180 HPKE + AES-256-GCM,
// and deterministic CBOR against the shared 455-vector v5.1 Suite 1 corpus.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import * as kitExports from '../main/ets/index.ts';
import {
  bytesEqual,
  currentCryptoPrimitives,
  decodeHex,
  decodeTeamCbor,
  decryptTeamObject,
  deriveTeamRecoveryKeys,
  encodeHex,
  encodeTeamCbor,
  encryptTeamObject,
  hkdfSha256Expand,
  hpkeOpenBase,
  isValidTeamKemKey,
  isValidTeamSigningKey,
  openTeamEnvelope,
  padIso7816,
  sealTeamEnvelope,
  TeamCborValue,
  TeamCryptoError,
  teamDeviceId,
  teamDomainMessage,
  teamEd25519Sign,
  teamEd25519Verify,
  teamEnvelopeInfo,
  teamFingerprint,
  teamKeyCheck,
  teamRecipientsHash,
  teamWrapAad,
  unpadIso7816,
  unwrapTeamDek,
  wrapTeamDek,
} from '../main/ets/index.ts';
import { hpkeSealBaseDeterministicForTest } from '../main/ets/crypto/TeamHpke.ts';

const EXPECTED_VECTOR_SHA256 = '01502d9849aa9984aacb35871b01003ed2b81581d30639ee4ca1d292ec491131';
const testDir = dirname(fileURLToPath(import.meta.url));
const vectorRaw = readFileSync(resolve(testDir, 'vectors', 'team-suite1.json'));
const vectors = JSON.parse(vectorRaw.toString('utf8'));
const vectorsByName = new Map(vectors.map((v) => [v.name, v]));

function expectCode(fn, expectedCode, label) {
  let actual = 'ok';
  try {
    fn();
  } catch (err) {
    if (!(err instanceof TeamCryptoError)) {
      throw err;
    }
    actual = err.code;
  }
  assert.equal(actual, expectedCode, `${label}: expected ${expectedCode}, got ${actual}`);
}

async function expectCodeAsync(fn, expectedCode, label) {
  let actual = 'ok';
  try {
    await fn();
  } catch (err) {
    if (!(err instanceof TeamCryptoError)) {
      throw err;
    }
    actual = err.code;
  }
  assert.equal(actual, expectedCode, `${label}: expected ${expectedCode}, got ${actual}`);
}

test('team-suite1.json matches canonical SHA-256 and vector counts', () => {
  const digest = createHash('sha256').update(vectorRaw).digest('hex');
  assert.equal(digest, EXPECTED_VECTOR_SHA256);
  assert.equal(vectors.length, 455);
  assert.equal(vectorsByName.size, 455);
  const positive = vectors.filter((v) => v.expect === 'ok').length;
  const negative = vectors.filter((v) => v.expect !== 'ok').length;
  assert.equal(positive, 210);
  assert.equal(negative, 245);
});

test('Ed25519 verify and prime-order signKey vectors match Suite 1 exactly', async () => {
  const verifyVectors = vectors.filter((v) => v.kind === 'verify');
  assert.equal(verifyVectors.length, 21);

  for (const v of verifyVectors) {
    const ok = await teamEd25519Verify(
      decodeHex(v.input.key),
      decodeHex(v.input.msg),
      decodeHex(v.input.sig)
    );
    const expectedOk = v.expect === 'ok';
    assert.equal(ok, expectedOk, `verify vector ${v.name}`);
  }

  const signKeyVectors = vectors.filter((v) => v.kind === 'signKey');
  assert.equal(signKeyVectors.length, 2);
  for (const v of signKeyVectors) {
    assert.equal(isValidTeamSigningKey(decodeHex(v.input.key)), false, `signKey vector ${v.name}`);
  }

  // Verify transfer-accept signed CBOR vector and a fresh sign + verify round-trip.
  const acceptVectors = vectors.filter((v) => v.kind === 'accept');
  assert.equal(acceptVectors.length, 1);
  for (const v of acceptVectors) {
    const signedMap = decodeTeamCbor(decodeHex(v.input.signed)).asMap([0, 1]);
    const body = signedMap.get(0).asBytes();
    const signature = signedMap.get(1).asBytes(64);
    decodeTeamCbor(body);
    const verified = await teamEd25519Verify(
      decodeHex(v.input.key),
      teamDomainMessage('transfer-accept', [body]),
      signature
    );
    assert.equal(verified, true, `accept vector ${v.name}`);
  }

  // Fresh Ed25519 keypair: public key must pass prime-order check and sign/verify cleanly.
  const crypto = currentCryptoPrimitives();
  const generated = await crypto.generateEd25519KeyPair();
  assert.equal(isValidTeamSigningKey(generated.publicKey), true);
  const sampleMsg = teamDomainMessage('commit', [encodeTeamCbor(TeamCborValue.uint(1))]);
  const sig = await teamEd25519Sign(generated.seed, sampleMsg);
  assert.equal(sig.length, 64);
  assert.equal(await teamEd25519Verify(generated.publicKey, sampleMsg, sig), true);
  const tampered = sampleMsg.slice();
  tampered[tampered.length - 1] ^= 0x01;
  assert.equal(await teamEd25519Verify(generated.publicKey, tampered, sig), false);
});

test('X25519 KEM pre-check, RFC 9180 HPKE, and Suite 1 envelopes match byte-for-byte', async () => {
  const kemVectors = vectors.filter((v) => v.kind === 'kem');
  assert.equal(kemVectors.length, 7);
  for (const v of kemVectors) {
    assert.equal(isValidTeamKemKey(decodeHex(v.input.key)), false, `kem vector ${v.name}`);
  }

  const crypto = currentCryptoPrimitives();

  // Official RFC 9180 DHKEM(X25519, HKDF-SHA256) / HKDF-SHA256 / AES-256-GCM vector.
  const hpkeVectors = vectors.filter((v) => v.kind === 'hpke');
  assert.equal(hpkeVectors.length, 1);
  for (const v of hpkeVectors) {
    const sk = decodeHex(v.input.sk);
    const ek = decodeHex(v.input.ek);
    const info = decodeHex(v.input.info);
    const aad = decodeHex(v.input.aad ?? '');
    const plain = decodeHex(v.output.plain);
    const recipient = await crypto.importX25519KeyPair(sk);
    assert.equal(isValidTeamKemKey(recipient.publicKey), true);

    const sealed = await hpkeSealBaseDeterministicForTest(
      recipient.publicKey,
      ek,
      info,
      aad,
      plain
    );
    assert.equal(encodeHex(sealed), v.input.sealed, `hpke exact seal ${v.name}`);

    const opened = await hpkeOpenBase(sk, info, aad, sealed);
    assert.equal(bytesEqual(opened, plain), true, `hpke open ${v.name}`);
  }

  // Suite 1 80-byte team and project (longest ~130B info) envelopes: 2 positive + 12 negative.
  const envelopeVectors = vectors.filter((v) => v.kind === 'envelope');
  assert.equal(envelopeVectors.length, 14);
  for (const v of envelopeVectors) {
    const ctx = {
      instance: decodeHex(v.input.instance),
      team: decodeHex(v.input.team),
      project: v.input.project ? decodeHex(v.input.project) : undefined,
      epoch: Number(v.input.epoch),
      recipient: decodeHex(v.input.recipient),
      check: decodeHex(v.input.check),
    };
    const sk = decodeHex(v.input.sk);
    const sealedInput = decodeHex(v.input.sealed);

    if (v.expect === 'ok') {
      const expectedPlain = decodeHex(v.output.plain);
      const info = teamEnvelopeInfo(ctx);
      assert.equal(encodeHex(info), v.output.info, `envelope info ${v.name}`);
      if (ctx.project !== undefined) {
        assert.ok(info.length >= 120, 'project envelope info exercises > 64B HKDF info path');
      }

      const opened = await openTeamEnvelope(ctx, sk, sealedInput);
      assert.equal(encodeHex(opened), v.output.plain, `envelope open ${v.name}`);

      const computedCheck = await teamKeyCheck(
        { instance: ctx.instance, team: ctx.team, project: ctx.project },
        ctx.epoch,
        opened
      );
      assert.equal(bytesEqual(computedCheck, ctx.check), true, `envelope key_check ${v.name}`);

      const recipient = await crypto.importX25519KeyPair(sk);
      const exact = await hpkeSealBaseDeterministicForTest(
        recipient.publicKey,
        decodeHex(v.input.ek),
        info,
        new Uint8Array(0),
        expectedPlain
      );
      assert.equal(encodeHex(exact), v.input.sealed, `envelope exact seal ${v.name}`);

      // Randomized live seal + open round-trip.
      const randomSealed = await sealTeamEnvelope(ctx, recipient.publicKey, expectedPlain);
      assert.equal(randomSealed.length, 80);
      const randomOpened = await openTeamEnvelope(ctx, sk, randomSealed);
      assert.equal(bytesEqual(randomOpened, expectedPlain), true, `envelope round-trip ${v.name}`);
    } else {
      await expectCodeAsync(
        () => openTeamEnvelope(ctx, sk, sealedInput),
        v.expect,
        `envelope negative ${v.name}`
      );
    }
  }
});

test('HKDF recovery derivation vectors produce exact Ed25519/X25519 keys, device ID, and fingerprint', async () => {
  const deriveVectors = vectors.filter((v) => v.kind === 'derive');
  assert.equal(deriveVectors.length, 3);
  for (const v of deriveVectors) {
    const derived = await deriveTeamRecoveryKeys(decodeHex(v.input.seed), Number(v.input.kind));
    assert.equal(encodeHex(derived.signPublicKey), v.output.sign, `derive sign ${v.name}`);
    assert.equal(encodeHex(derived.kemPublicKey), v.output.kem, `derive kem ${v.name}`);
    assert.equal(isValidTeamSigningKey(derived.signPublicKey), true, `derive sign prime order ${v.name}`);
    assert.equal(isValidTeamKemKey(derived.kemPublicKey), true, `derive kem valid ${v.name}`);
    const id = await teamDeviceId(derived.signPublicKey, derived.kemPublicKey);
    assert.equal(encodeHex(id), v.output.id, `derive device id ${v.name}`);
    const fp = await teamFingerprint(derived.signPublicKey, derived.kemPublicKey);
    assert.equal(fp, v.output.fingerprint, `derive fingerprint ${v.name}`);
  }
});

test('Deterministic CBOR rejects all invalid vectors and round-trips all canonical payloads and corpus structures', async () => {
  const cborVectors = vectors.filter((v) => v.kind === 'cbor');
  assert.equal(cborVectors.length, 15);
  for (const v of cborVectors) {
    expectCode(
      () => decodeTeamCbor(decodeHex(v.input.raw), v.input.text === 'true'),
      v.expect,
      `cbor vector ${v.name}`
    );
  }

  // Recipients hash: CBOR byte-string array + unsigned lexicographic order (0x7f vs 0x80).
  const recipientsVectors = vectors.filter((v) => v.kind === 'recipients');
  assert.equal(recipientsVectors.length, 3);
  for (const v of recipientsVectors) {
    if (v.expect === 'ok') {
      const items = decodeTeamCbor(decodeHex(v.input.ids)).asArray();
      const ids = items.map((item) => item.asBytes(16));
      const hash = await teamRecipientsHash(ids);
      assert.equal(encodeHex(hash), v.output.hash, `recipients vector ${v.name}`);
    } else {
      await expectCodeAsync(async () => {
        const items = decodeTeamCbor(decodeHex(v.input.ids)).asArray();
        const ids = items.map((item) => item.asBytes(16));
        await teamRecipientsHash(ids);
      }, v.expect, `recipients negative ${v.name}`);
    }
  }

  // Payload CBOR (types 1-5) including valid non-NFC UTF-8 ("e\u0301" in payload_1).
  const payloadVectors = vectors.filter((v) => v.kind === 'payload');
  assert.equal(payloadVectors.length, 5);
  for (const v of payloadVectors) {
    const rawBytes = decodeHex(v.input.raw);
    const decoded = decodeTeamCbor(rawBytes, true);
    const reencoded = encodeTeamCbor(decoded, true);
    assert.equal(encodeHex(reencoded), v.input.raw, `payload round-trip ${v.name}`);
  }
  const p1Map = decodeTeamCbor(decodeHex(vectorsByName.get('payload_1').input.raw), true).asMap();
  assert.equal(p1Map.get(0).asText(), 'e\u0301');

  // Lone UTF-16 surrogates must be rejected on encode.
  expectCode(
    () => encodeTeamCbor(TeamCborValue.text('\ud800'), true),
    'invalid_format',
    'unpaired high surrogate'
  );
  expectCode(
    () => encodeTeamCbor(TeamCborValue.text('\udc00'), true),
    'invalid_format',
    'unpaired low surrogate'
  );

  // Round-trip every positive signed CBOR record (commits, enroll, objects, rewraps, accept) in the 455-vector corpus.
  let signedCount = 0;
  for (const v of vectors) {
    if (v.expect === 'ok' && v.input && typeof v.input.signed === 'string') {
      const signedRaw = decodeHex(v.input.signed);
      const signedVal = decodeTeamCbor(signedRaw);
      assert.equal(encodeHex(encodeTeamCbor(signedVal)), v.input.signed, `signed CBOR ${v.name}`);
      const bodyRaw = signedVal.asMap([0, 1]).get(0).asBytes();
      const bodyVal = decodeTeamCbor(bodyRaw);
      assert.equal(encodeHex(encodeTeamCbor(bodyVal)), encodeHex(bodyRaw), `body CBOR ${v.name}`);
      signedCount += 1;
    }
  }
  assert.equal(signedCount, 126);

  // Verify all enroll vectors (positive self-signature, invalid key pre-check, invalid signature).
  const enrollVectors = vectors.filter((v) => v.kind === 'enroll');
  assert.equal(enrollVectors.length, 3);
  for (const v of enrollVectors) {
    await expectCodeAsync(async () => {
      const enrollSigned = decodeTeamCbor(decodeHex(v.input.signed)).asMap([0, 1]);
      const enrollBody = enrollSigned.get(0).asBytes();
      const enrollSig = enrollSigned.get(1).asBytes(64);
      const enrollFields = decodeTeamCbor(enrollBody).asMap([0, 1, 2, 3, 4, 5, 6, 7], [8, 9]);
      const enrollSignPk = enrollFields.get(3).asBytes(32);
      const enrollKemPk = enrollFields.get(4).asBytes(32);
      if (!isValidTeamSigningKey(enrollSignPk) || !isValidTeamKemKey(enrollKemPk)) {
        throw new TeamCryptoError('invalid_format');
      }
      const verified = await teamEd25519Verify(
        enrollSignPk,
        teamDomainMessage('enroll-request', [enrollBody]),
        enrollSig
      );
      if (!verified) {
        throw new TeamCryptoError('invalid_signature');
      }
    }, v.expect, `enroll vector ${v.name}`);
  }
});

test('AES-256-GCM object encryption, DEK wrap/unwrap, AAD tampering, and ISO 7816-4 padding match Suite 1', async () => {
  const paddingVectors = vectors.filter((v) => v.kind === 'padding');
  assert.equal(paddingVectors.length, 13);
  for (const v of paddingVectors) {
    const size = Number(v.input.size);
    if (v.expect === 'ok') {
      const padded = padIso7816(new Uint8Array(size), 3);
      assert.equal(padded.length, Number(v.output.size), `padding size ${v.name}`);
      const unpadded = unpadIso7816(padded, 3);
      assert.equal(unpadded.length, size, `unpad round-trip ${v.name}`);
    } else {
      expectCode(() => padIso7816(new Uint8Array(size), 3), v.expect, `padding reject ${v.name}`);
    }
  }

  const unpadVectors = vectors.filter((v) => v.kind === 'unpad');
  assert.equal(unpadVectors.length, 3);
  for (const v of unpadVectors) {
    expectCode(() => unpadIso7816(decodeHex(v.input.data), 3), v.expect, `unpad reject ${v.name}`);
  }

  // All 14 tampered-header AAD vectors must fail AES-256-GCM authentication.
  const aadVectors = vectors.filter((v) => v.kind === 'aad');
  assert.equal(aadVectors.length, 14);
  for (const v of aadVectors) {
    await expectCodeAsync(
      () =>
        decryptTeamObject(
          decodeHex(v.input.dek),
          decodeHex(v.input.nonce),
          decodeHex(v.input.header),
          decodeHex(v.input.ct),
          1
        ),
      v.expect,
      `aad vector ${v.name}`
    );
  }

  // Positive object vectors: exact AES-256-GCM DEK wrap/unwrap and exact object ciphertext/plaintext.
  const objectOkVectors = vectors.filter((v) => v.kind === 'object' && v.expect === 'ok');
  assert.equal(objectOkVectors.length, 2);
  for (const v of objectOkVectors) {
    const signedMap = decodeTeamCbor(decodeHex(v.input.signed)).asMap([0, 1]);
    const headerRaw = signedMap.get(0).asBytes();
    const headerMap = decodeTeamCbor(headerRaw).asMap();
    const objectType = headerMap.get(4).asUint();
    const wrapNonce = headerMap.get(12).asBytes(12);
    const wrappedDek = headerMap.get(13).asBytes(48);
    const objNonce = headerMap.get(11).asBytes(12);
    const ctx = {
      instance: headerMap.get(1).asBytes(16),
      team: headerMap.get(2).asBytes(16),
      project: headerMap.has(3) ? headerMap.get(3).asBytes(16) : undefined,
      type: objectType,
      id: headerMap.get(5).asBytes(16),
      version: headerMap.get(6).asUint(1),
      epoch: headerMap.get(7).asUint(1),
    };
    const aad = teamWrapAad(ctx);
    const unwrapped = await unwrapTeamDek(decodeHex(v.input.key), wrapNonce, wrappedDek, aad);
    assert.equal(encodeHex(unwrapped), v.input.dek, `object unwrap DEK ${v.name}`);

    const rewrapped = await wrapTeamDek(decodeHex(v.input.key), wrapNonce, unwrapped, aad);
    assert.equal(encodeHex(rewrapped), encodeHex(wrappedDek), `object rewrap DEK ${v.name}`);

    const encrypted = await encryptTeamObject(
      unwrapped,
      objNonce,
      headerRaw,
      decodeHex(v.input.plain),
      objectType
    );
    assert.equal(encodeHex(encrypted), v.input.ct, `object exact encrypt ${v.name}`);

    const decrypted = await decryptTeamObject(
      unwrapped,
      objNonce,
      headerRaw,
      decodeHex(v.input.ct),
      objectType
    );
    assert.equal(encodeHex(decrypted), v.input.plain, `object exact decrypt ${v.name}`);
  }

  // Positive rewrap vector: exact AES-256-GCM DEK unwrap under new epoch AAD.
  const rewrapOk = vectors.find((v) => v.kind === 'rewrap' && v.expect === 'ok');
  assert.ok(rewrapOk);
  const origMap = decodeTeamCbor(decodeHex(rewrapOk.input.original)).asMap();
  const rewrapMap = decodeTeamCbor(decodeHex(rewrapOk.input.signed)).asMap([0, 1]);
  const rewrapBody = decodeTeamCbor(rewrapMap.get(0).asBytes()).asMap();
  const rewrapCtx = {
    instance: origMap.get(1).asBytes(16),
    team: origMap.get(2).asBytes(16),
    project: origMap.has(3) ? origMap.get(3).asBytes(16) : undefined,
    type: origMap.get(4).asUint(1),
    id: origMap.get(5).asBytes(16),
    version: origMap.get(6).asUint(1),
    epoch: rewrapBody.get(7).asUint(1),
  };
  const rewrapDek = await unwrapTeamDek(
    decodeHex(rewrapOk.input.key),
    rewrapBody.get(11).asBytes(12),
    rewrapBody.get(12).asBytes(48),
    teamWrapAad(rewrapCtx)
  );
  assert.equal(encodeHex(rewrapDek), rewrapOk.output.dek, 'rewrap exact DEK unwrap');
});

function isAllZero(bytes) {
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] !== 0) return false;
  }
  return true;
}

test('top-level @yuyu/kit barrel excludes test-only deterministic HPKE seal', () => {
  assert.equal('hpkeSealBaseDeterministicForTest' in kitExports, false);
});

test('TeamCborValue.asMap rejects unknown keys even when only optionalKeys is passed', () => {
  const withExtra = decodeTeamCbor(
    encodeTeamCbor(TeamCborValue.map(new Map([[0, TeamCborValue.uint(1)], [5, TeamCborValue.uint(2)]])))
  );
  expectCode(() => withExtra.asMap(undefined, [0]), 'invalid_format', 'optionalKeys rejects key 5');
  expectCode(() => withExtra.asMap(undefined, []), 'invalid_format', 'empty optionalKeys rejects non-empty map');

  const allowedOnly = decodeTeamCbor(
    encodeTeamCbor(TeamCborValue.map(new Map([[0, TeamCborValue.uint(1)]])))
  );
  assert.equal(allowedOnly.asMap(undefined, [0, 1]).get(0).asUint(), 1);
  const emptyMap = decodeTeamCbor(encodeTeamCbor(TeamCborValue.map(new Map())));
  assert.equal(emptyMap.asMap(undefined, []).size, 0);
});

test('objectType validation restricts padding and wrap AAD to Suite 1 types 1..5', () => {
  const sample = new Uint8Array(16);
  expectCode(() => padIso7816(sample, 0), 'invalid_format', 'pad rejects type 0');
  expectCode(() => padIso7816(sample, 6), 'invalid_format', 'pad rejects type 6');
  const validPadded = padIso7816(sample, 1);
  expectCode(() => unpadIso7816(validPadded, 0), 'invalid_format', 'unpad rejects type 0');
  expectCode(() => unpadIso7816(validPadded, 6), 'invalid_format', 'unpad rejects type 6');
  const baseCtx = {
    instance: new Uint8Array(16).fill(1),
    team: new Uint8Array(16).fill(2),
    type: 0,
    id: new Uint8Array(16).fill(3),
    version: 1,
    epoch: 1,
  };
  expectCode(() => teamWrapAad(baseCtx), 'invalid_format', 'wrapAAD rejects type 0');
  expectCode(() => teamWrapAad({ ...baseCtx, type: 6 }), 'invalid_format', 'wrapAAD rejects type 6');
});

test('sensitive private-key copies, HKDF intermediates, and padded plaintexts are zeroed on success and error', async () => {
  const base = currentCryptoPrimitives();

  // 1. hpkeOpenBase must zeroize the privateKey copy returned by importX25519KeyPair.
  const sk = new Uint8Array(32).fill(0x41);
  const recipient = await base.importX25519KeyPair(sk);
  const info = new Uint8Array([1, 2, 3]);
  const sealed = await hpkeSealBaseDeterministicForTest(
    recipient.publicKey,
    new Uint8Array(32).fill(0x22),
    info,
    new Uint8Array(0),
    new Uint8Array(32).fill(0x55)
  );
  const capturedRecipientKeys = [];
  const spyHpke = Object.assign(Object.create(base), {
    name: 'spy-hpke',
    async importX25519KeyPair(privateKey) {
      const pair = await base.importX25519KeyPair(privateKey);
      capturedRecipientKeys.push(pair.privateKey);
      return pair;
    },
  });
  await hpkeOpenBase(sk, info, new Uint8Array(0), sealed, spyHpke);
  assert.equal(capturedRecipientKeys.length, 1);
  assert.equal(isAllZero(capturedRecipientKeys[0]), true, 'hpkeOpenBase must zero recipientPair.privateKey');
  const badSealed = sealed.slice();
  badSealed[badSealed.length - 1] ^= 0xff;
  await expectCodeAsync(
    () => hpkeOpenBase(sk, info, new Uint8Array(0), badSealed, spyHpke),
    'invalid_envelope',
    'hpkeOpenBase failure path'
  );
  assert.equal(capturedRecipientKeys.length, 2);
  assert.equal(isAllZero(capturedRecipientKeys[1]), true, 'hpkeOpenBase error path must zero recipientPair.privateKey');

  // 2. deriveTeamRecoveryKeys must zero imported keypair copies and clean up derived keys on mid-way failure.
  const seed = new Uint8Array(32).fill(0x33);
  const importedEdSeeds = [];
  const importedKemKeys = [];
  const derivedSignSeedsPassed = [];
  const derivedKemPassed = [];
  const spyDeriveOk = Object.assign(Object.create(base), {
    name: 'spy-derive-ok',
    async importEd25519KeyPair(s) {
      const pair = await base.importEd25519KeyPair(s);
      importedEdSeeds.push(pair.seed);
      return pair;
    },
    async importX25519KeyPair(k) {
      const pair = await base.importX25519KeyPair(k);
      importedKemKeys.push(pair.privateKey);
      return pair;
    },
  });
  const derived = await deriveTeamRecoveryKeys(seed, 3, spyDeriveOk);
  assert.equal(isAllZero(derived.signSeed), false);
  assert.equal(isAllZero(derived.kemSecret), false);
  assert.equal(isAllZero(importedEdSeeds[0]), true, 'deriveTeamRecoveryKeys must zero signPair.seed');
  assert.equal(isAllZero(importedKemKeys[0]), true, 'deriveTeamRecoveryKeys must zero kemPair.privateKey');

  const spyDeriveFail = Object.assign(Object.create(base), {
    name: 'spy-derive-fail',
    async importEd25519KeyPair(s) {
      derivedSignSeedsPassed.push(s);
      const pair = await base.importEd25519KeyPair(s);
      importedEdSeeds.push(pair.seed);
      return pair;
    },
    async importX25519KeyPair(k) {
      derivedKemPassed.push(k);
      throw new Error('simulated import failure');
    },
  });
  await assert.rejects(() => deriveTeamRecoveryKeys(seed, 3, spyDeriveFail), /simulated import failure/);
  assert.equal(isAllZero(importedEdSeeds[1]), true, 'deriveTeamRecoveryKeys error must zero signPair.seed');
  assert.equal(isAllZero(derivedSignSeedsPassed[0]), true, 'deriveTeamRecoveryKeys error must zero signSeed');
  assert.equal(isAllZero(derivedKemPassed[0]), true, 'deriveTeamRecoveryKeys error must zero kemSecret');

  // 3. hkdfSha256Expand must zero intermediate HMAC inputs and previous blocks on success and failure.
  const prk = new Uint8Array(32).fill(0x77);
  const hmacInputs = [];
  const hmacOutputs = [];
  const spyHkdf = Object.assign(Object.create(base), {
    name: 'spy-hkdf',
    async hmacSha256(key, data) {
      hmacInputs.push(data);
      const out = await base.hmacSha256(key, data);
      hmacOutputs.push(out);
      return out;
    },
  });
  await hkdfSha256Expand(prk, new Uint8Array([9, 8, 7]), 96, spyHkdf);
  assert.equal(hmacInputs.length, 3);
  for (let i = 0; i < hmacInputs.length; i++) {
    assert.equal(isAllZero(hmacInputs[i]), true, `hkdfSha256Expand must zero input block ${i}`);
    assert.equal(isAllZero(hmacOutputs[i]), true, `hkdfSha256Expand must zero previous block ${i}`);
  }
  const failInputs = [];
  const failOutputs = [];
  const spyHkdfFail = Object.assign(Object.create(base), {
    name: 'spy-hkdf-fail',
    async hmacSha256(key, data) {
      failInputs.push(data);
      if (failInputs.length === 2) throw new Error('simulated hmac failure');
      const out = await base.hmacSha256(key, data);
      failOutputs.push(out);
      return out;
    },
  });
  await assert.rejects(() => hkdfSha256Expand(prk, new Uint8Array([9, 8, 7]), 96, spyHkdfFail), /simulated hmac failure/);
  for (let i = 0; i < failInputs.length; i++) {
    assert.equal(isAllZero(failInputs[i]), true, `hkdfSha256Expand error must zero input ${i}`);
  }
  assert.equal(isAllZero(failOutputs[0]), true, 'hkdfSha256Expand error must zero previous block');

  // 4. encryptTeamObject and decryptTeamObject must zero the padded plaintext buffer on success and error.
  const dek = new Uint8Array(32).fill(0x66);
  const nonce = new Uint8Array(12).fill(0x11);
  const header = new Uint8Array([0xa0]);
  const plain = new Uint8Array(100).fill(0xab);
  const sealedPaddedRefs = [];
  const openedPaddedRefs = [];
  const spyObj = Object.assign(Object.create(base), {
    name: 'spy-obj',
    async aesGcm(k) {
      const inner = await base.aesGcm(k);
      return {
        async seal(n, pt, aad) {
          sealedPaddedRefs.push(pt);
          return inner.seal(n, pt, aad);
        },
        async open(n, ct, aad) {
          const out = await inner.open(n, ct, aad);
          openedPaddedRefs.push(out);
          return out;
        },
      };
    },
  });
  const ct = await encryptTeamObject(dek, nonce, header, plain, 3, spyObj);
  assert.equal(sealedPaddedRefs.length, 1);
  assert.equal(isAllZero(sealedPaddedRefs[0]), true, 'encryptTeamObject must zero padded buffer');
  const decrypted = await decryptTeamObject(dek, nonce, header, ct, 3, spyObj);
  assert.equal(bytesEqual(decrypted, plain), true);
  assert.equal(openedPaddedRefs.length, 1);
  assert.equal(isAllZero(openedPaddedRefs[0]), true, 'decryptTeamObject must zero padded buffer');
  // Error path in decryptTeamObject: valid GCM decrypt of bad ISO 7816-4 padding must still zero padded buffer.
  const badPadded = new Uint8Array(256).fill(0x42);
  const badCt = await (await base.aesGcm(dek)).seal(nonce, badPadded, teamDomainMessage('object', [header]));
  await expectCodeAsync(
    () => decryptTeamObject(dek, nonce, header, badCt, 3, spyObj),
    'invalid_object',
    'decryptTeamObject bad padding'
  );
  assert.equal(openedPaddedRefs.length, 2);
  assert.equal(isAllZero(openedPaddedRefs[1]), true, 'decryptTeamObject error path must zero padded buffer');
});
