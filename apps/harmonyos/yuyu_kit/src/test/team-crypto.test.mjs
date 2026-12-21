// Suite 1 cryptographic primitive interoperability tests for HarmonyOS @yuyu/kit.
// Exercises Ed25519 (with prime-order subgroup validation), RFC 9180 HPKE + AES-256-GCM,
// and deterministic CBOR against the shared 336-vector Suite 1 corpus.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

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
  hpkeOpenBase,
  hpkeSealBaseDeterministicForTest,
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

const EXPECTED_VECTOR_SHA256 = 'b3efa5e0487d65bba0a1a5fdb826d64ba5e8a3945de79629a8fc82e5d9649ddc';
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
  assert.equal(vectors.length, 336);
  assert.equal(vectorsByName.size, 336);
  const positive = vectors.filter((v) => v.expect === 'ok').length;
  const negative = vectors.filter((v) => v.expect !== 'ok').length;
  assert.equal(positive, 138);
  assert.equal(negative, 198);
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

  // Round-trip every positive signed CBOR record (commits, enroll, objects, rewraps, accept) in the 336-vector corpus.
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
  assert.equal(signedCount, 81);

  // Verify self-signed enroll vector signature using Suite 1 Ed25519 + CBOR.
  const enrollOk = vectors.find((v) => v.kind === 'enroll' && v.expect === 'ok');
  assert.ok(enrollOk);
  const enrollSigned = decodeTeamCbor(decodeHex(enrollOk.input.signed)).asMap([0, 1]);
  const enrollBody = enrollSigned.get(0).asBytes();
  const enrollSig = enrollSigned.get(1).asBytes(64);
  const enrollFields = decodeTeamCbor(enrollBody).asMap();
  const enrollSignPk = enrollFields.get(3).asBytes(32);
  const enrollKemPk = enrollFields.get(4).asBytes(32);
  assert.equal(isValidTeamSigningKey(enrollSignPk), true);
  assert.equal(isValidTeamKemKey(enrollKemPk), true);
  assert.equal(
    await teamEd25519Verify(enrollSignPk, teamDomainMessage('enroll-request', [enrollBody]), enrollSig),
    true
  );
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
