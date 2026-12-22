// Complete Suite 1 (v5.1, 455 vectors) team key protocol interoperability and hygiene tests
// for HarmonyOS @yuyu/kit: commits, chain state machine, identity/enrollment/SAS/recovery,
// object headers/rewraps, and local effective publication evaluation.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import * as kitExports from '../main/ets/index.ts';
import {
  bytesEqual,
  checkTeamAnchors,
  checkTeamEnvelopes,
  checkTeamVersion,
  cloneTeamState,
  confirmTeamPreview,
  confirmTeamSafetyCode,
  currentCryptoPrimitives,
  decodeHex,
  decodeTeamCbor,
  decodeTeamRecoveryCode,
  decryptTeamObject,
  deriveTeamRecoveryKeys,
  encodeHex,
  encodeTeamCbor,
  encodeTeamRecoveryCode,
  encryptTeamObject,
  evaluateTeamEffective,
  generateTeamDevice,
  hpkeOpenBase,
  initialTeamState,
  isValidTeamKemKey,
  isValidTeamSigningKey,
  mergeTeamWithdrawals,
  openTeamEnvelope,
  padIso7816,
  parseTeamCommit,
  parseTeamHead,
  parseTeamInvite,
  parseTeamSigned,
  receiveTeamCommit,
  requiredTeamVersions,
  rewrapTeamObject,
  sealTeamEnvelope,
  sealTeamObject,
  signTeamBody,
  signTeamEnrollment,
  TeamCborValue,
  TeamCryptoError,
  teamCryptoCheck,
  teamDeviceId,
  teamDomainDigest,
  teamDomainMessage,
  teamEd25519Verify,
  teamEnrollMac,
  teamEnvelopeInfo,
  teamFingerprint,
  teamKeyCheck,
  teamNonceCommit,
  teamRecipientsHash,
  teamSafetyCode,
  teamWrapAad,
  unpadIso7816,
  unwrapTeamDek,
  validateTeamPayload,
  verifyTeamEnrollment,
  verifyTeamInvite,
  verifyTeamObject,
  verifyTeamReceipt,
  verifyTeamRewrap,
} from '../main/ets/index.ts';
import { hpkeSealBaseDeterministicForTest } from '../main/ets/crypto/TeamHpke.ts';

const EXPECTED_VECTOR_SHA256 = '01502d9849aa9984aacb35871b01003ed2b81581d30639ee4ca1d292ec491131';
const CROCKFORD_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

const testDir = dirname(fileURLToPath(import.meta.url));
const vectorRaw = readFileSync(resolve(testDir, 'vectors', 'team-suite1.json'));
const vectors = JSON.parse(vectorRaw.toString('utf8'));
const byName = new Map(vectors.map((v) => [v.name, v]));

// Test-only GF(256) Shamir secret combiner (polynomial x^8 + x^4 + x^3 + x + 1 = 0x11b)
// for verifying offline YCRS recovery share test vectors. Never exported in production code.
function gf256Mul(a, b) {
  let p = 0;
  let x = a;
  let y = b;
  for (let i = 0; i < 8; i++) {
    if ((y & 1) !== 0) {
      p ^= x;
    }
    const hi = x & 0x80;
    x = (x << 1) & 0xff;
    if (hi !== 0) {
      x ^= 0x1b;
    }
    y >>= 1;
  }
  return p;
}

function gf256Inv(a) {
  teamCryptoCheck(a !== 0, 'invalid_format');
  let result = 1;
  let base = a;
  let exp = 254;
  while (exp > 0) {
    if ((exp & 1) !== 0) {
      result = gf256Mul(result, base);
    }
    base = gf256Mul(base, base);
    exp >>= 1;
  }
  return result;
}

function combineShamirSharesForTest(shares) {
  teamCryptoCheck(shares.length >= 2, 'invalid_format');
  const secretLen = shares[0].length - 1;
  teamCryptoCheck(secretLen === 32, 'invalid_format');
  const out = new Uint8Array(secretLen);
  for (let byteIdx = 0; byteIdx < secretLen; byteIdx++) {
    let acc = 0;
    for (let i = 0; i < shares.length; i++) {
      const xi = shares[i][secretLen];
      const yi = shares[i][byteIdx];
      let num = 1;
      let den = 1;
      for (let j = 0; j < shares.length; j++) {
        if (i === j) continue;
        const xj = shares[j][secretLen];
        teamCryptoCheck(xi !== xj, 'invalid_format');
        num = gf256Mul(num, xj);
        den = gf256Mul(den, xi ^ xj);
      }
      acc ^= gf256Mul(yi, gf256Mul(num, gf256Inv(den)));
    }
    out[byteIdx] = acc;
  }
  return out;
}

async function parseOfflineShareForTest(shareCode, expectedDeviceIdHex) {
  let offlineReason = 'ok';
  try {
    await decodeTeamRecoveryCode(shareCode, 3);
  } catch (err) {
    if (!(err instanceof TeamCryptoError)) throw err;
    offlineReason = err.code;
  }
  assert.equal(offlineReason, 'offline_only');
  teamCryptoCheck(shareCode.length === 68 && shareCode.startsWith('YCRS'), 'invalid_format');
  const raw = new Uint8Array(40);
  let bits = 0;
  let acc = 0;
  let pos = 0;
  for (let i = 4; i < shareCode.length; i++) {
    const idx = CROCKFORD_ALPHABET.indexOf(shareCode.charAt(i));
    teamCryptoCheck(idx >= 0, 'invalid_format');
    acc = (acc << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      raw[pos++] = (acc >>> bits) & 0xff;
      acc &= (1 << bits) - 1;
    }
  }
  const digest = await teamDomainDigest('recovery-share', [raw.subarray(0, 38)]);
  teamCryptoCheck(
    raw[0] === 18 &&
      encodeHex(raw.subarray(1, 5)) === expectedDeviceIdHex.slice(0, 8) &&
      bytesEqual(raw.subarray(38), digest.subarray(0, 2)),
    'invalid_format'
  );
  return raw.slice(5, 38);
}

const snapshotCache = new Map();

async function snapshot(name) {
  const cached = snapshotCache.get(name);
  if (cached !== undefined) {
    return cached;
  }
  const v = byName.get(name);
  assert.ok(v, `missing vector ${name}`);
  const i = v.input;
  const prev = i.prev
    ? await snapshot(i.prev)
    : initialTeamState(
        {
          instance: decodeHex(i.instance),
          team: decodeHex(i.group),
          project: i.project ? decodeHex(i.project) : undefined,
        },
        i.mode === '1' ? 1 : 2
      );
  const teamRef = i.team ? await snapshot(i.team) : undefined;
  const next = await receiveTeamCommit(
    prev,
    parseTeamSigned(decodeHex(i.signed)),
    decodeHex(i.receipt),
    [decodeHex(i.server)],
    teamRef
  );
  snapshotCache.set(name, next);
  return next;
}

async function exactHpkeSealForTest(i, plain, info) {
  const crypto = currentCryptoPrimitives();
  const ek = decodeHex(i.ek);
  const sk = decodeHex(i.sk);
  const recipient = await crypto.importX25519KeyPair(sk);
  const aad = decodeHex(i.aad ?? '');
  const sealed = await hpkeSealBaseDeterministicForTest(recipient.publicKey, ek, info, aad, plain);
  assert.equal(encodeHex(sealed), i.sealed);
  const opened = await hpkeOpenBase(sk, info, aad, sealed);
  assert.equal(bytesEqual(opened, plain), true);
}

async function replayHistories(input, projectFirst) {
  const project = [];
  const team = [];
  const teamNames = input.teamHistory.split(',');
  const teamStates = [];
  let projectState = undefined;

  async function readOne(name, prev, ref) {
    const i = byName.get(name).input;
    const signed = parseTeamSigned(decodeHex(i.signed));
    const commit = parseTeamCommit(signed.body);
    const before =
      prev ??
      initialTeamState(
        {
          instance: decodeHex(i.instance),
          team: decodeHex(i.group),
          project: i.project ? decodeHex(i.project) : undefined,
        },
        i.mode === '1' ? 1 : 2
      );
    const after = await receiveTeamCommit(
      before,
      signed,
      decodeHex(i.receipt),
      [decodeHex(i.server)],
      ref
    );
    const author = ref ? ref.devices.get(encodeHex(commit.signer)) : undefined;
    const row = {
      commit,
      hash: after.head.hash,
      account: author && author.account ? decodeHex(author.account) : undefined,
    };
    return { after, row };
  }

  async function syncTeam(length) {
    while (teamStates.length < length) {
      const prevTeam = teamStates.length > 0 ? teamStates[teamStates.length - 1] : undefined;
      const { after, row } = await readOne(teamNames[teamStates.length], prevTeam, undefined);
      teamStates.push(after);
      team.push(row);
    }
  }

  if (!projectFirst) {
    await syncTeam(teamNames.length);
  }
  for (const name of input.history.split(',')) {
    const i = byName.get(name).input;
    const ref = teamNames.indexOf(i.team);
    teamCryptoCheck(ref >= 0, 'sync_required');
    await syncTeam(ref + 1);
    const { after, row } = await readOne(name, projectState, teamStates[ref]);
    projectState = after;
    project.push(row);
    const allAnchorsCovered = team.every(({ commit }) =>
      commit.anchors.every(
        (a) => !bytesEqual(a.project, row.commit.project) || a.head.seq < project.length
      )
    );
    if (projectFirst || allAnchorsCovered) {
      evaluateTeamEffective(project, team);
    }
  }
  await syncTeam(teamNames.length);
  return { project, team };
}

function assertChainStatesEqual(actual, expected, label) {
  assert.equal(actual.mode, expected.mode, `${label} mode`);
  assert.equal(actual.recovery, expected.recovery, `${label} recovery`);
  assert.equal(actual.owner, expected.owner, `${label} owner`);
  assert.equal(actual.recovering, expected.recovering, `${label} recovering`);
  assert.equal(actual.epoch, expected.epoch, `${label} epoch`);
  assert.equal(actual.head?.seq, expected.head?.seq, `${label} head.seq`);
  assert.equal(
    actual.head ? encodeHex(actual.head.hash) : '',
    expected.head ? encodeHex(expected.head.hash) : '',
    `${label} head.hash`
  );
  assert.equal(actual.teamHead?.seq, expected.teamHead?.seq, `${label} teamHead.seq`);
  assert.equal(
    actual.teamHead ? encodeHex(actual.teamHead.hash) : '',
    expected.teamHead ? encodeHex(expected.teamHead.hash) : '',
    `${label} teamHead.hash`
  );
  assert.equal(
    actual.check ? encodeHex(actual.check) : '',
    expected.check ? encodeHex(expected.check) : '',
    `${label} check`
  );
  assert.equal(actual.members.size, expected.members.size, `${label} members.size`);
  for (const [k, m] of expected.members.entries()) {
    assert.deepEqual(actual.members.get(k), m, `${label} member ${k}`);
  }
  assert.equal(actual.devices.size, expected.devices.size, `${label} devices.size`);
  for (const [k, d] of expected.devices.entries()) {
    const ad = actual.devices.get(k);
    assert.ok(ad, `${label} device ${k}`);
    assert.equal(ad.kind, d.kind, `${label} device ${k} kind`);
    assert.equal(ad.account, d.account, `${label} device ${k} account`);
    assert.equal(ad.revoked, d.revoked, `${label} device ${k} revoked`);
    assert.equal(ad.added, d.added, `${label} device ${k} added`);
    assert.equal(encodeHex(ad.sign), encodeHex(d.sign), `${label} device ${k} sign`);
    assert.equal(encodeHex(ad.kem), encodeHex(d.kem), `${label} device ${k} kem`);
  }
  assert.deepEqual(
    actual.recipients.map((r) => encodeHex(r)),
    expected.recipients.map((r) => encodeHex(r)),
    `${label} recipients`
  );
  assert.equal(actual.publications.size, expected.publications.size, `${label} publications.size`);
}

async function runEffectiveOrder(i, o, projectFirst) {
  const { project, team } = await replayHistories(i, projectFirst);
  const last = project[project.length - 1];
  const teamEnd = team[team.length - 1];
  const evaluated = evaluateTeamEffective(project, team);
  const actual = {
    teamHash: encodeHex(teamEnd.hash),
    projectHash: encodeHex(last.hash),
    marked: [...evaluated.marked].join(','),
    paused: String(evaluated.pauseWrites),
  };
  for (const [key, latest] of evaluated.latest.entries()) {
    const type = key.split('-')[0];
    const selected = evaluated.versions.get(key) ?? [];
    actual['selected' + type] = selected.join(',');
    actual['required' + type] = requiredTeamVersions(selected, latest).join(',');
  }
  assert.deepEqual(actual, o);
}

async function runVector(v) {
  const { name, kind, input: i, output: o = {} } = v;
  const read = (k) => decodeHex(i[k]);
  const signed = () => parseTeamSigned(read('signed'));

  switch (kind) {
    case 'verify':
      teamCryptoCheck(
        await teamEd25519Verify(read('key'), read('msg'), read('sig')),
        'invalid_signature'
      );
      break;
    case 'signKey':
      teamCryptoCheck(isValidTeamSigningKey(read('key')), 'invalid_format');
      break;
    case 'kem':
      teamCryptoCheck(isValidTeamKemKey(read('key')), 'invalid_format');
      break;
    case 'recipients': {
      const items = decodeTeamCbor(read('ids')).asArray().map((item) => item.asBytes(16));
      assert.equal(encodeHex(await teamRecipientsHash(items)), o.hash);
      break;
    }
    case 'cbor':
      decodeTeamCbor(read('raw'), i.text === 'true');
      break;
    case 'hpke':
      await exactHpkeSealForTest(i, decodeHex(o.plain), read('info'));
      break;
    case 'envelope': {
      const ctx = {
        instance: read('instance'),
        team: read('team'),
        project: i.project ? read('project') : undefined,
        epoch: Number(i.epoch),
        recipient: read('recipient'),
        check: read('check'),
      };
      const sk = read('sk');
      const key = await openTeamEnvelope(ctx, sk, read('sealed'));
      assert.equal(encodeHex(key), o.plain);
      const info = teamEnvelopeInfo(ctx);
      assert.equal(encodeHex(info), o.info);
      assert.equal(bytesEqual(await teamKeyCheck(ctx, ctx.epoch, key), ctx.check), true);
      await exactHpkeSealForTest(i, key, info);
      const recipient = await currentCryptoPrimitives().importX25519KeyPair(sk);
      const sealed = await sealTeamEnvelope(ctx, recipient.publicKey, key);
      assert.equal(bytesEqual(await openTeamEnvelope(ctx, sk, sealed), key), true);
      break;
    }
    case 'derive': {
      const k = await deriveTeamRecoveryKeys(read('seed'), Number(i.kind));
      assert.deepEqual(
        {
          sign: encodeHex(k.signPublicKey),
          kem: encodeHex(k.kemPublicKey),
          id: encodeHex(await teamDeviceId(k.signPublicKey, k.kemPublicKey)),
          fingerprint: await teamFingerprint(k.signPublicKey, k.kemPublicKey),
        },
        o
      );
      break;
    }
    case 'code': {
      const n = Number(i.kind);
      const seed = await decodeTeamRecoveryCode(i.code, n);
      assert.equal(encodeHex(seed), o.seed);
      const encoded = await encodeTeamRecoveryCode(seed, n);
      assert.equal(encoded.replaceAll('-', ''), o.canonical);
      break;
    }
    case 'shares': {
      const shareA = await parseOfflineShareForTest(i.a, i.id);
      const shareB = await parseOfflineShareForTest(i.b, i.id);
      const seed = combineShamirSharesForTest([shareA, shareB]);
      assert.equal(encodeHex(seed), o.seed);
      const derived = await deriveTeamRecoveryKeys(seed, 5);
      assert.equal(encodeHex(await teamDeviceId(derived.signPublicKey, derived.kemPublicKey)), i.id);
      break;
    }
    case 'enroll': {
      const e = await verifyTeamEnrollment(signed());
      await verifyTeamInvite(e, e.invite, e.account, read('secret'));
      assert.equal(encodeHex(e.mac), o.mac);
      assert.equal(encodeHex(e.commitment), o.commitment);
      break;
    }
    case 'sas': {
      const e = await verifyTeamEnrollment(parseTeamSigned(decodeHex(byName.get(i.enroll).input.signed)));
      await verifyTeamInvite(e, e.invite, e.account, read('secret'));
      const code = await teamSafetyCode(
        e,
        read('reveal'),
        { sign: read('sign'), kem: read('kem') },
        read('locked'),
        read('challenge')
      );
      confirmTeamSafetyCode(code, i.groups.split(' '));
      assert.equal(code, o.code);
      break;
    }
    case 'invite': {
      const link = parseTeamInvite(i.uri, i.instance, true);
      assert.equal(encodeHex(link.token), o.token);
      assert.equal(link.method, o.parts === '1' ? 4 : 3);
      break;
    }
    case 'accept': {
      const s = signed();
      decodeTeamCbor(s.body);
      teamCryptoCheck(
        await teamEd25519Verify(read('key'), teamDomainMessage('transfer-accept', [s.body]), s.signature),
        'invalid_signature'
      );
      break;
    }
    case 'chain': {
      const n = await snapshot(name);
      assert.equal(n.head.seq, Number(o.seq));
      assert.equal(encodeHex(n.head.hash), o.hash);
      assert.equal(n.epoch, Number(o.epoch));
      assert.equal(String(n.recovering), o.recovering);
      assert.equal(n.members.size, Number(o.members));
      const encodedRecipients = encodeTeamCbor(
        TeamCborValue.array(n.recipients.map((r) => TeamCborValue.bytes(r)))
      );
      assert.equal(encodeHex(encodedRecipients), o.recipients);
      break;
    }
    case 'anchors': {
      const commit = parseTeamCommit(parseTeamSigned(decodeHex(byName.get(i.record).input.signed)).body);
      if (i.projectHead) {
        const state = await snapshot(i.projectHead);
        checkTeamAnchors(commit.anchors, new Map([[encodeHex(state.project), state.head]]));
      }
      const expectedRows = decodeTeamCbor(read('expected')).asArray();
      const expectedMap = new Map();
      for (const rowVal of expectedRows) {
        const row = rowVal.asArray(3, 3);
        expectedMap.set(
          encodeHex(row[0].asBytes(16)),
          parseTeamHead(TeamCborValue.array([row[1], row[2]]))
        );
      }
      checkTeamAnchors(commit.anchors, expectedMap);
      break;
    }
    case 'preview':
      confirmTeamPreview(
        { recovery: Number(i.preview) },
        { recovery: Number(i.actual) },
        i.confirmed === 'true'
      );
      break;
    case 'version':
      checkTeamVersion(
        { version: Number(i.before), team: { seq: Number(i.from), hash: new Uint8Array(32) } },
        { version: Number(i.after), team: { seq: Number(i.to), hash: new Uint8Array(32) } }
      );
      break;
    case 'union': {
      const { project, team } = await replayHistories(byName.get(i.source).input, false);
      const evaluated = evaluateTeamEffective(project, team);
      const selected = evaluated.versions.get('5-' + encodeHex(project[0].commit.project));
      const rawRows = decodeTeamCbor(read('rows')).asArray();
      const rows = new Map();
      for (let idx = 0; idx < rawRows.length; idx++) {
        rows.set(idx + 1, rawRows[idx].asArray());
      }
      if (i.missing) {
        rows.delete(Number(i.missing));
      }
      const merged = mergeTeamWithdrawals(selected, rows);
      assert.equal(merged.length, Number(o.count));
      const matched = merged.find((row) => encodeHex(row[0].asBytes(16)) === i.resource);
      assert.ok(matched, `missing resource ${i.resource} in union ${name}`);
      assert.equal(matched[4].asUint(), Number(o.action));
      break;
    }
    case 'effective': {
      // Check both arrival orders independently so negative vectors are verified in both orders.
      for (const projectFirst of [true, false]) {
        let orderReason = 'ok';
        try {
          await runEffectiveOrder(i, o, projectFirst);
        } catch (err) {
          if (!(err instanceof TeamCryptoError)) throw err;
          orderReason = err.code;
        }
        assert.equal(
          orderReason,
          v.expect,
          `${name} (projectFirst=${projectFirst}): expected ${v.expect}, got ${orderReason}`
        );
      }
      if (v.expect !== 'ok') {
        throw new TeamCryptoError(v.expect);
      }
      break;
    }
    case 'receipt': {
      const target = byName.get(i.record).input;
      await receiveTeamCommit(
        await snapshot(target.prev),
        parseTeamSigned(decodeHex(target.signed)),
        read('proof'),
        [read('key')]
      );
      break;
    }
    case 'collection': {
      const sizes = new Map();
      for (const [k, val] of Object.entries(i)) {
        if (k === 'prev') continue;
        sizes.set(k, new Uint8Array(Number(val)));
      }
      checkTeamEnvelopes(await snapshot(i.prev), sizes);
      break;
    }
    case 'resume': {
      let state = cloneTeamState(await snapshot(i.prev));
      for (const stepName of [i.first, i.next, i.done]) {
        const row = byName.get(stepName).input;
        state = await receiveTeamCommit(
          state,
          parseTeamSigned(decodeHex(row.signed)),
          decodeHex(row.receipt),
          [decodeHex(row.server)],
          await snapshot(row.team)
        );
        const expected = await snapshot(stepName);
        assertChainStatesEqual(state, expected, `${name}/${stepName}`);
        assert.equal(state.recovering, stepName !== i.done);
        state = cloneTeamState(state);
      }
      assert.equal(encodeHex(state.head.hash), o.hash);
      break;
    }
    case 'replay': {
      const source = byName.get(i.record).input;
      const s = parseTeamSigned(decodeHex(source.signed));
      const prev = i.prev ? await snapshot(i.prev) : undefined;
      teamCryptoCheck(i.maintenance === 'true' && prev !== undefined, 'commit_forbidden');
      const commit = parseTeamCommit(s.body);
      const hash = await teamDomainDigest('commit-hash', [s.body]);
      await verifyTeamReceipt(prev, { seq: commit.seq, hash }, read('receipt'), [decodeHex(source.server)]);
      if (i.stored) {
        teamCryptoCheck(i.stored === encodeHex(hash) && commit.seq <= prev.head.seq, 'chain_conflict');
      } else {
        const received = await receiveTeamCommit(prev, s, read('receipt'), [decodeHex(source.server)]);
        const expected = await snapshot(i.record);
        assert.equal(received.head.seq, expected.head.seq);
        assert.equal(encodeHex(received.head.hash), encodeHex(expected.head.hash));
      }
      break;
    }
    case 'padding': {
      const p = padIso7816(new Uint8Array(Number(i.size)), 3);
      assert.equal(p.length, Number(o.size));
      assert.equal(unpadIso7816(p, 3).length, Number(i.size));
      break;
    }
    case 'unpad':
      unpadIso7816(read('data'), 3);
      break;
    case 'payload':
      assert.equal(encodeHex(encodeTeamCbor(validateTeamPayload(Number(i.type), read('raw')), true)), i.raw);
      break;
    case 'object': {
      const pubState = await snapshot(i.publication);
      const firstPub = pubState.publications.values().next().value;
      const pub = firstPub
        ? {
            type: firstPub.type,
            id: firstPub.id.slice(),
            version: firstPub.version,
            digest: firstPub.digest.slice(),
            signer: firstPub.signer.slice(),
            previous: { seq: firstPub.previous.seq, hash: firstPub.previous.hash.slice() },
            team: { seq: firstPub.team.seq, hash: firstPub.team.hash.slice() },
          }
        : undefined;
      if (i.case === 'digest' && pub) pub.digest[0] = (pub.digest[0] + 1) & 0xff;
      if (i.case === 'older' && pub) pub.version += 1;
      const s = signed();
      const h = await verifyTeamObject(
        await snapshot(i.prev),
        i.team ? await snapshot(i.team) : undefined,
        s,
        read('ct'),
        i.case === 'absent' ? undefined : pub
      );
      const dek = await unwrapTeamDek(read('key'), h.wrapNonce, h.wrapped, teamWrapAad(h.ctx));
      assert.equal(encodeHex(dek), i.dek);
      assert.equal(encodeHex(await encryptTeamObject(dek, h.nonce, s.body, read('plain'), h.ctx.type)), i.ct);
      assert.equal(encodeHex(await decryptTeamObject(dek, h.nonce, s.body, read('ct'), h.ctx.type)), i.plain);
      break;
    }
    case 'aad':
      await decryptTeamObject(read('dek'), read('nonce'), read('header'), read('ct'), 1);
      break;
    case 'rewrap': {
      const m = decodeTeamCbor(read('original')).asMap([0, 1, 2, 3, 4, 5, 6, 7]);
      const h = await verifyTeamRewrap(await snapshot(i.prev), await snapshot(i.team), signed(), {
        instance: m.get(1).asBytes(16),
        team: m.get(2).asBytes(16),
        project: m.get(3).asBytes(16),
        type: m.get(4).asUint(1, 5),
        id: m.get(5).asBytes(16),
        version: m.get(6).asUint(1),
        epoch: m.get(7).asUint(1),
      });
      const unwrapped = await unwrapTeamDek(read('key'), h.wrapNonce, h.wrapped, teamWrapAad(h.ctx));
      assert.equal(encodeHex(unwrapped), o.dek);
      break;
    }
    default:
      throw new Error(`unknown vector kind ${kind}`);
  }
}

test('suite1.json corpus integrity (455 unique vectors: 210 positive, 245 negative)', () => {
  const sha = createHash('sha256').update(vectorRaw).digest('hex');
  assert.equal(sha, EXPECTED_VECTOR_SHA256);
  assert.equal(vectors.length, 455);
  assert.equal(byName.size, 455);
  assert.equal(vectors.filter((v) => v.expect === 'ok').length, 210);
  assert.equal(vectors.filter((v) => v.expect !== 'ok').length, 245);
});

let executedVectors = 0;
for (const v of vectors) {
  test(`Suite 1 vector [${v.kind}]: ${v.name}`, async () => {
    let reason = 'ok';
    try {
      await runVector(v);
    } catch (err) {
      if (!(err instanceof TeamCryptoError)) {
        throw err;
      }
      reason = err.code;
    }
    executedVectors += 1;
    assert.equal(reason, v.expect, `${v.name}: expected ${v.expect}, got ${reason}`);
  });
}

test('all 455 Suite 1 vectors executed', () => {
  assert.equal(executedVectors, 455);
});

function isAllZero(bytes) {
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] !== 0) return false;
  }
  return true;
}

test('production barrel omits test-only Shamir and deterministic HPKE helpers', () => {
  assert.equal('hpkeSealBaseDeterministicForTest' in kitExports, false);
  assert.equal('combineShamirSharesForTest' in kitExports, false);
});

test('signTeamEnrollment, sealTeamObject, rewrapTeamObject, and sensitive buffer zeroization', async () => {
  const base = currentCryptoPrimitives();

  // 1. generateTeamDevice + signTeamEnrollment + verifyTeamEnrollment + teamEnrollMac cleanup
  const dev = await generateTeamDevice();
  assert.equal(isValidTeamSigningKey(dev.sign), true);
  assert.equal(isValidTeamKemKey(dev.kem), true);
  const instance = decodeHex('01000000000040008000000000000001');
  const team = decodeHex('02000000000040008000000000000002');
  const account = decodeHex('03000000000040008000000000000003');
  const invite = decodeHex('04000000000040008000000000000004');
  const request = decodeHex('05000000000040008000000000000005');
  const secret = new Uint8Array(16).fill(0x2a);
  const nonce = new Uint8Array(16).fill(0x3b);
  const commitment = await teamNonceCommit(nonce);

  const macKeys = [];
  const spyMac = Object.assign(Object.create(base), {
    name: 'spy-mac',
    async hmacSha256(key, data) {
      if (key.length === 32 && data.length > 20) {
        macKeys.push(key);
      }
      return base.hmacSha256(key, data);
    },
  });
  const applicant = { instance, team, account, sign: dev.sign, kem: dev.kem, kind: 2 };
  const mac = await teamEnrollMac(applicant, invite, secret, spyMac);
  assert.equal(mac.length, 32);
  assert.ok(macKeys.length >= 1);
  assert.equal(isAllZero(macKeys[macKeys.length - 1]), true, 'teamEnrollMac must zero derived key');

  const signedEnroll = await signTeamEnrollment(
    { ...applicant, request, commitment, invite, mac },
    dev.seed
  );
  const verifiedEnroll = await verifyTeamEnrollment(signedEnroll);
  assert.equal(encodeHex(verifiedEnroll.mac), encodeHex(mac));
  await verifyTeamInvite(verifiedEnroll, invite, account, secret);

  // 2. encodeTeamRecoveryCode / decodeTeamRecoveryCode cleanup on success & failure
  const seed = new Uint8Array(32).fill(0x5c);
  const shaInputs = [];
  const spyCode = Object.assign(Object.create(base), {
    name: 'spy-code',
    async sha256(data) {
      shaInputs.push(data);
      return base.sha256(data);
    },
  });
  const formatted = await encodeTeamRecoveryCode(seed, 3, spyCode);
  assert.equal(formatted.startsWith('YTRK-'), true);
  assert.equal(isAllZero(seed), false, 'caller seed buffer must not be mutated');
  assert.equal(isAllZero(shaInputs[0]), true, 'encodeTeamRecoveryCode must zero domain message buffer');

  const decodedSeed = await decodeTeamRecoveryCode(formatted, 3, spyCode);
  assert.equal(bytesEqual(decodedSeed, seed), true);
  assert.equal(isAllZero(shaInputs[1]), true, 'decodeTeamRecoveryCode must zero domain message buffer');

  // Bad checksum path must still zero intermediate digest input
  const badFormatted = formatted.slice(0, -1) + (formatted.endsWith('0') ? '1' : '0');
  let badCodeReason = 'ok';
  try {
    await decodeTeamRecoveryCode(badFormatted, 3, spyCode);
  } catch (err) {
    if (!(err instanceof TeamCryptoError)) throw err;
    badCodeReason = err.code;
  }
  assert.equal(badCodeReason, 'invalid_format');
  assert.equal(isAllZero(shaInputs[2]), true, 'decodeTeamRecoveryCode error path must zero domain message');

  // YCRS rejected as offline_only
  let ycrsReason = 'ok';
  try {
    await decodeTeamRecoveryCode('ycrs-28wsq26jwp31', 3);
  } catch (err) {
    if (!(err instanceof TeamCryptoError)) throw err;
    ycrsReason = err.code;
  }
  assert.equal(ycrsReason, 'offline_only');

  // 3. sealTeamObject & rewrapTeamObject zeroize DEK, seed copies, and padded buffers
  const metadataSnap = await snapshot('metadata');
  const teamSnap = await snapshot('promote');
  const signerEntry = [...teamSnap.devices.values()].find((d) => !d.revoked && d.kind <= 2);
  assert.ok(signerEntry);

  // Use a synthetic fresh project state with our generated device as owner+lead to test seal & rewrap end-to-end.
  const ownerAccount = decodeHex('aa000000000040008000000000000001');
  const projectId = decodeHex('bb000000000040008000000000000002');
  const devId = await teamDeviceId(dev.sign, dev.kem);
  const devHex = encodeHex(devId);
  const ownerHex = encodeHex(ownerAccount);
  const teamState = initialTeamState({ instance, team }, 1);
  teamState.owner = ownerHex;
  teamState.recovery = 1;
  teamState.epoch = 1;
  teamState.head = { seq: 1, hash: new Uint8Array(32).fill(0x11) };
  teamState.members.set(ownerHex, { role: 1, since: 0, epoch: 1 });
  teamState.devices.set(devHex, {
    id: devId,
    sign: dev.sign,
    kem: dev.kem,
    kind: 1,
    account: ownerHex,
    revoked: false,
    added: 0,
  });

  const projState = initialTeamState({ instance, team, project: projectId }, 1);
  projState.epoch = 1;
  projState.head = { seq: 1, hash: new Uint8Array(32).fill(0x22) };
  projState.teamHead = { seq: 1, hash: new Uint8Array(32).fill(0x11) };
  projState.members.set(ownerHex, { role: 1, since: 0, epoch: 1 });

  const pk1 = new Uint8Array(32).fill(0x71);
  const pk2 = new Uint8Array(32).fill(0x72);
  const resourceId = decodeHex('cc000000000040008000000000000003');
  const plainPayload = encodeTeamCbor(
    TeamCborValue.fields([
      TeamCborValue.uint(1),
      TeamCborValue.text('skill-name'),
      TeamCborValue.text('body content'),
    ]),
    true
  );

  const generatedRandoms = [];
  const signSeedsSeen = [];
  const spySeal = Object.assign(Object.create(base), {
    name: 'spy-seal',
    randomBytes(len) {
      const buf = base.randomBytes(len);
      if (len === 32) generatedRandoms.push(buf);
      return buf;
    },
    async ed25519Sign(s, msg) {
      signSeedsSeen.push(s);
      return base.ed25519Sign(s, msg);
    },
  });

  const objCtx = {
    instance,
    team,
    project: projectId,
    type: 3,
    id: resourceId,
    version: 1,
    epoch: 1,
  };
  const sealedObj = await sealTeamObject(
    objCtx,
    projState,
    teamState,
    devId,
    dev.seed,
    pk1,
    plainPayload,
    spySeal
  );
  assert.equal(generatedRandoms.length, 1);
  assert.equal(isAllZero(generatedRandoms[0]), true, 'sealTeamObject must zero generated DEK');
  assert.equal(isAllZero(signSeedsSeen[0]), true, 'sealTeamObject must zero seed copy');
  assert.equal(isAllZero(dev.seed), false, 'caller seed must remain intact');

  const verifiedHeader = await verifyTeamObject(
    projState,
    teamState,
    { body: sealedObj.body, signature: sealedObj.signature },
    sealedObj.ciphertext
  );
  const recoveredDek = await unwrapTeamDek(
    pk1,
    verifiedHeader.wrapNonce,
    verifiedHeader.wrapped,
    teamWrapAad(verifiedHeader.ctx)
  );
  const decryptedPlain = await decryptTeamObject(
    recoveredDek,
    verifiedHeader.nonce,
    sealedObj.body,
    sealedObj.ciphertext,
    3
  );
  assert.equal(bytesEqual(decryptedPlain, plainPayload), true);

  // Rewrap to epoch 2 and verify
  const projStateEpoch2 = cloneTeamState(projState);
  projStateEpoch2.epoch = 2;
  projStateEpoch2.head = { seq: 2, hash: new Uint8Array(32).fill(0x23) };
  const rewrapped = await rewrapTeamObject(
    objCtx,
    projStateEpoch2,
    teamState,
    devId,
    dev.seed,
    pk2,
    recoveredDek,
    spySeal
  );
  assert.equal(isAllZero(signSeedsSeen[1]), true, 'rewrapTeamObject must zero seed copy');
  const verifiedRewrap = await verifyTeamRewrap(projStateEpoch2, teamState, rewrapped, objCtx);
  const unwrappedEpoch2 = await unwrapTeamDek(
    pk2,
    verifiedRewrap.wrapNonce,
    verifiedRewrap.wrapped,
    teamWrapAad(verifiedRewrap.ctx)
  );
  assert.equal(bytesEqual(unwrappedEpoch2, recoveredDek), true);

  // Confirm sealTeamObject zeroes generated DEK, seed copy, and key copy on encryption failure
  const failSealRandoms = [];
  const failSealAesKeys = [];
  const spySealFail = Object.assign(Object.create(base), {
    name: 'spy-seal-fail',
    randomBytes(len) {
      const buf = base.randomBytes(len);
      if (len === 32) failSealRandoms.push(buf);
      return buf;
    },
    async aesGcm(k) {
      failSealAesKeys.push(k);
      if (failSealAesKeys.length === 2) {
        throw new Error('simulated object encrypt failure');
      }
      return base.aesGcm(k);
    },
  });
  await assert.rejects(
    () =>
      sealTeamObject(
        objCtx,
        projState,
        teamState,
        devId,
        dev.seed,
        pk1,
        plainPayload,
        spySealFail
      ),
    /simulated object encrypt failure/
  );
  assert.equal(failSealRandoms.length, 1);
  assert.equal(isAllZero(failSealRandoms[0]), true, 'sealTeamObject error must zero DEK');
  assert.equal(isAllZero(failSealAesKeys[0]), true, 'sealTeamObject error must zero key copy');

  // Confirm sealTeamObject rejects oversized plaintext before encrypting and zeroes DEK/key copies
  const oversizedPlain = encodeTeamCbor(
    TeamCborValue.fields([
      TeamCborValue.uint(1),
      TeamCborValue.text('oversized'),
      TeamCborValue.text('a'.repeat(256 * 1024)),
    ]),
    true
  );
  const oversizeRandoms = [];
  const oversizeKeys = [];
  const spyOversize = Object.assign(Object.create(base), {
    name: 'spy-oversize',
    randomBytes(len) {
      const buf = base.randomBytes(len);
      if (len === 32) oversizeRandoms.push(buf);
      return buf;
    },
    async aesGcm(k) {
      oversizeKeys.push(k);
      return base.aesGcm(k);
    },
  });
  let oversizeReason = 'ok';
  try {
    await sealTeamObject(
      objCtx,
      projState,
      teamState,
      devId,
      dev.seed,
      pk1,
      oversizedPlain,
      spyOversize
    );
  } catch (err) {
    if (!(err instanceof TeamCryptoError)) throw err;
    oversizeReason = err.code;
  }
  assert.equal(oversizeReason, 'invalid_object');
  assert.equal(isAllZero(oversizeRandoms[0]), true, 'oversized sealTeamObject must zero DEK');
  assert.equal(isAllZero(oversizeKeys[0]), true, 'oversized sealTeamObject must zero key copy');

  // Confirm rewrapTeamObject zeroes DEK copy and key copy on failure
  const failRewrapAesKeys = [];
  const failRewrapDeks = [];
  const spyRewrapFail = Object.assign(Object.create(base), {
    name: 'spy-rewrap-fail',
    async aesGcm(k) {
      failRewrapAesKeys.push(k);
      const inner = await base.aesGcm(k);
      return {
        async seal(n, pt, aad) {
          failRewrapDeks.push(pt);
          throw new Error('simulated rewrap failure');
        },
        open: inner.open,
      };
    },
  });
  await assert.rejects(
    () =>
      rewrapTeamObject(
        objCtx,
        projStateEpoch2,
        teamState,
        devId,
        dev.seed,
        pk2,
        recoveredDek,
        spyRewrapFail
      ),
    /simulated rewrap failure/
  );
  assert.equal(isAllZero(failRewrapAesKeys[0]), true, 'rewrapTeamObject error must zero key copy');
  assert.equal(isAllZero(failRewrapDeks[0]), true, 'rewrapTeamObject error must zero DEK copy');
  assert.equal(isAllZero(recoveredDek), false, 'caller DEK must not be mutated');

  // Confirm signTeamBody zeroes seed copy even on sign failure
  const failSignSeeds = [];
  const spySignFail = Object.assign(Object.create(base), {
    name: 'spy-sign-fail',
    async ed25519Sign(s) {
      failSignSeeds.push(s);
      throw new Error('simulated sign failure');
    },
  });
  await assert.rejects(
    () => signTeamBody('commit', TeamCborValue.uint(1), dev.seed, spySignFail),
    /simulated sign failure/
  );
  assert.equal(failSignSeeds.length, 1);
  assert.equal(isAllZero(failSignSeeds[0]), true, 'signTeamBody error path must zero seed copy');
  assert.ok(metadataSnap.head);
});
