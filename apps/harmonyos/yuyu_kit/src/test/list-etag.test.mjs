import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { deflateRawSync, inflateRawSync } from 'node:zlib';
import { setTimeout as delay } from 'node:timers/promises';
import {
  CONDITIONAL_LIST_METHODS,
  currentCryptoPrimitives,
  encodeBase64Url,
  EncryptedChannel,
  HostLink,
  HostResponseError,
  LIST_CACHE_LIMIT_BYTES,
  LIST_ETAG_FEATURE,
  ListAnswers,
  NoiseHandshake,
  PhoneReportLog,
  utf8Encode,
} from '../main/ets/index.ts';
import { HostDownloads } from '../main/ets/protocol/HostDownloads.ts';

const compression = {
  async deflate(body) { return new Uint8Array(deflateRawSync(body)); },
  async inflate(body, limit) {
    const out = new Uint8Array(inflateRawSync(body));
    return out.length > limit ? null : out;
  },
};

function sha256Hex(value) {
  const bytes = value instanceof Uint8Array ? value : Buffer.from(JSON.stringify(value), 'utf8');
  return createHash('sha256').update(bytes).digest('hex');
}

async function until(predicate, timeoutMs = 4000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await delay(1);
  }
  assert.fail('Condition did not settle in time');
}

async function fakeHostFixture(t, config = {}) {
  const crypto = currentCryptoPrimitives();
  const hostKey = await crypto.generateX25519KeyPair();
  const key = await crypto.generateX25519KeyPair();
  const rounds = [];
  const connections = [];
  const received = [];
  const states = [];
  let nextStream = 2;

  const welcomeOf = config.welcome ?? (() => ({
    features: [LIST_ETAG_FEATURE, 'response-stream'],
    listEpoch: 'epoch-1',
  }));

  const dialer = {
    async dialDirect() {
      const handshake = await NoiseHandshake.create({ role: 'responder', pattern: 'IK', staticKey: hostKey });
      const round = {
        messages: [],
        requests: [],
        closed: false,
        downlinkBytes: 0,
        uplinkBytes: 0,
      };
      rounds.push(round);
      let frameHandler;
      let closeHandler;
      let channel;
      round.deliver = bytes => {
        round.downlinkBytes += bytes.byteLength;
        frameHandler(bytes);
      };
      round.send = value => channel.send({ kind: 'json', value });
      round.sendBytes = (stream, data) => channel.send({ kind: 'bytes', stream, data });
      round.sendStream = async (id, payload, opts = {}) => {
        const raw = payload instanceof Uint8Array ? payload : new Uint8Array(Buffer.from(JSON.stringify(payload), 'utf8'));
        const deflate = opts.deflate === true;
        const body = deflate ? new Uint8Array(deflateRawSync(raw)) : raw;
        const stream = nextStream;
        nextStream += 2;
        const header = {
          type: 'response.stream',
          id,
          stream,
          size: body.length,
          ...(deflate ? { encoding: 'deflate' } : {}),
          ...(opts.etag !== undefined ? { etag: opts.etag } : {}),
        };
        await round.send(header);
        const chunkSize = opts.chunkSize ?? 16384;
        for (let offset = 0; offset < body.length; offset += chunkSize) {
          await round.sendBytes(stream, body.subarray(offset, Math.min(body.length, offset + chunkSize)));
          if (opts.onAfterChunk) await opts.onAfterChunk(offset, stream, body);
        }
        if (!opts.skipEnd) await round.send({ type: 'stream.end', stream });
        return stream;
      };
      round.drop = () => {
        if (round.closed) return;
        round.closed = true;
        closeHandler(1006);
      };
      return {
        onFrame(handler) { frameHandler = handler; },
        onClose(handler) { closeHandler = handler; },
        close() { round.closed = true; },
        async send(frame) {
          round.uplinkBytes += frame.byteLength;
          if (!handshake.finished) {
            await handshake.readMessage(frame);
            const response = await handshake.writeMessage();
            channel = new EncryptedChannel(await handshake.split(), {
              write(bytes) { round.deliver(bytes); },
              message(message) {
                if (message.value?.type === 'ping' && !round.began) {
                  round.began = true;
                  return;
                }
                if (message.kind === 'json') {
                  round.messages.push(message.value);
                  if (message.value.type === 'request') round.requests.push(message.value);
                }
              },
              end(error) { throw error; },
            }, { compression: config.useCompression ? compression : undefined });
            round.downlinkBytes += response.byteLength;
            frameHandler(response);
          } else {
            if (round.closed) throw new Error('Transport closed');
            const before = round.messages.length;
            await channel.receive(frame);
            for (const message of round.messages.slice(before)) {
              if (message.type === 'hello' || message.type === 'standby.promote') {
                round.hello = message;
                const extra = await welcomeOf(rounds.length, message, round);
                await round.send({
                  type: 'welcome',
                  protocol: 4,
                  resume: 'resume-tok',
                  host: { name: 'Desktop', platform: 'linux', version: '1.0.0' },
                  device: { id: 'phone-1', name: 'Phone' },
                  features: [LIST_ETAG_FEATURE, 'response-stream'],
                  ...extra,
                });
              } else if (message.type === 'ping') {
                await round.send({ type: 'pong' });
              } else if (message.type === 'request' && config.onRequest) {
                await config.onRequest(round, message);
              }
            }
          }
        },
      };
    },
  };

  const callbacks = {
    onState(state) { states.push(state); },
    onConnected(host, resumed, deviceId) { connections.push({ host, resumed, deviceId }); },
    onReceive(raw) { received.push(JSON.parse(raw)); },
  };
  const link = new HostLink(
    dialer,
    {
      appVersion: '1.0.0',
      osVersion: 'HarmonyOS',
      device: { name: 'Phone', model: 'Test' },
      ...(config.options ?? {}),
    },
    callbacks,
    config.useCompression ? compression : undefined,
  );
  t.after(() => link.close());

  const id = encodeBase64Url(hostKey.publicKey);
  const host = {
    id,
    hostKey: id,
    name: 'Desktop',
    platform: 'linux',
    version: '1.0.0',
    route: 'direct',
    addresses: [{ host: '127.0.0.1', port: 1234 }],
  };
  link.start(host, key);
  await until(() => connections.length === 1);
  return { link, rounds, connections, received, states, host };
}

test('HostDownloads propagates stream header etag on both JSON and raw-bytes paths', async () => {
  const etag = sha256Hex({ items: [1, 2, 3] });
  const payload = new Uint8Array(Buffer.from(JSON.stringify({ items: [1, 2, 3] }), 'utf8'));

  // 1. Default JSON deliver path preserves etag from response.stream header.
  const delivered = [];
  const jsonDownloads = new HostDownloads(raw => delivered.push(JSON.parse(raw)), () => {});
  jsonDownloads.beginResponse(11, 2, payload.length, false, etag);
  jsonDownloads.append(2, payload);
  await jsonDownloads.end(2, true);
  assert.deepEqual(delivered, [{ type: 'response', id: 11, result: { items: [1, 2, 3] }, etag }]);

  // 2. Direct stream callback path preserves raw bytes, parsed value, and etag.
  const streamed = [];
  const directDownloads = new HostDownloads(
    () => assert.fail('deliver should not be called when onStreamResponse is set'),
    () => {},
    compression,
    undefined,
    (id, result, rawBytes, tag) => streamed.push({ id, result, rawBytes, tag }),
  );
  const deflated = new Uint8Array(deflateRawSync(payload));
  directDownloads.beginResponse(12, 4, deflated.length, true, etag);
  directDownloads.append(4, deflated);
  await directDownloads.end(4, true);
  assert.equal(streamed.length, 1);
  assert.equal(streamed[0].id, 12);
  assert.deepEqual(streamed[0].result, { items: [1, 2, 3] });
  assert.equal(streamed[0].tag, etag);
  assert.deepEqual(Buffer.from(streamed[0].rawBytes), Buffer.from(payload));

  // 3. Raw-bytes path delivers inflated bytes and stream header etag.
  const rawGot = [];
  const rawDownloads = new HostDownloads(() => {}, () => {}, compression);
  rawDownloads.expectRawResponse(13, (bytes, tag) => rawGot.push({ text: Buffer.from(bytes).toString('utf8'), tag }));
  rawDownloads.beginResponse(13, 6, deflated.length, true, etag);
  rawDownloads.append(6, deflated);
  await rawDownloads.end(6, true);
  assert.deepEqual(rawGot, [{ text: JSON.stringify({ items: [1, 2, 3] }), tag: etag }]);
});

test('ListAnswers enforces 4 MiB LRU eviction, canonical params, and scope isolation', () => {
  const smallLimit = 512;
  const cache = new ListAnswers(smallLimit);
  cache.welcome('host-a', 'dev-1', 'acc-1', 'acc-1', [LIST_ETAG_FEATURE], 'epoch-1');
  assert.equal(cache.enabled, true);

  // Key order independence and full parameter distinction.
  const r1 = cache.begin('usage.summary', { b: 2, a: 1 });
  assert.ok(r1);
  assert.equal(r1.tag, '');
  const val1 = { days: [1] };
  const tag1 = sha256Hex(val1);
  assert.equal(cache.saveJson(r1, tag1, val1), true);

  const r1SameOrder = cache.begin('usage.summary', { a: 1, b: 2 });
  assert.equal(r1SameOrder.tag, tag1);
  const restored = cache.restore(r1SameOrder, tag1);
  assert.deepEqual(restored, val1);
  assert.notEqual(restored, val1, 'restore must return a freshly parsed object');
  restored.days.push(999);
  assert.deepEqual(cache.restore(r1SameOrder, tag1), val1, 'mutating restored object must not corrupt cache');

  const rawCopy = cache.restoreBytes(r1SameOrder, tag1);
  assert.ok(rawCopy);
  rawCopy[0] = 0;
  assert.deepEqual(cache.restore(r1SameOrder, tag1), val1, 'mutating restored bytes copy must not corrupt cache');

  // trimMemory frees entries without clearing scope or bumping generation; clear() also clears scope.
  cache.trimMemory();
  assert.equal(cache.size, 0);
  assert.equal(cache.usedBytes, 0);
  assert.equal(cache.enabled, true);
  assert.equal(cache.current(r1SameOrder), true);
  cache.clear();
  assert.equal(cache.enabled, false);
  assert.equal(cache.current(r1SameOrder), false);

  cache.welcome('host-a', 'dev-1', 'acc-1', 'acc-1', [LIST_ETAG_FEATURE], 'epoch-1');
  const r1DiffParams = cache.begin('usage.summary', { a: 1, b: 3 });
  assert.equal(r1DiffParams.tag, '');

  // LRU eviction: insert A, B, touch A, then insert C so B is evicted while A stays.
  const lru = new ListAnswers(420);
  lru.welcome('host-a', 'dev-1', 'acc-1', 'acc-1', [LIST_ETAG_FEATURE], 'epoch-1');
  const payloadA = { v: 'a'.repeat(100) };
  const payloadB = { v: 'b'.repeat(100) };
  const payloadC = { v: 'c'.repeat(100) };
  const tagA = sha256Hex(payloadA);
  const tagB = sha256Hex(payloadB);
  const tagC = sha256Hex(payloadC);
  assert.equal(lru.saveJson(lru.begin('bots.list', { k: 'a' }), tagA, payloadA), true);
  assert.equal(lru.saveJson(lru.begin('bots.list', { k: 'b' }), tagB, payloadB), true);
  // Touch A via restore to make B the least recently used.
  const touchA = lru.begin('bots.list', { k: 'a' });
  assert.ok(lru.restore(touchA, tagA));
  assert.equal(lru.saveJson(lru.begin('bots.list', { k: 'c' }), tagC, payloadC), true);
  assert.equal(lru.begin('bots.list', { k: 'a' }).tag, tagA);
  assert.equal(lru.begin('bots.list', { k: 'b' }).tag, '');
  assert.equal(lru.begin('bots.list', { k: 'c' }).tag, tagC);
  assert.ok(lru.usedBytes <= 420);

  // Oversized single entry (> 4 MiB) is not cached and drops stale entry for same key.
  const big = new ListAnswers(LIST_CACHE_LIMIT_BYTES);
  big.welcome('host-a', 'dev-1', 'acc-1', 'acc-1', [LIST_ETAG_FEATURE], 'epoch-1');
  const oldSmall = { ok: 1 };
  const oldTag = sha256Hex(oldSmall);
  big.saveJson(big.begin('artifacts.list', {}), oldTag, oldSmall);
  assert.equal(big.begin('artifacts.list', {}).tag, oldTag);
  const hugeBytes = new Uint8Array(LIST_CACHE_LIMIT_BYTES + 16).fill(97);
  assert.equal(big.save(big.begin('artifacts.list', {}), sha256Hex(hugeBytes), hugeBytes), false);
  assert.equal(big.begin('artifacts.list', {}).tag, '');
  assert.equal(big.usedBytes, 0);
});

for (const mode of ['stream', 'raw']) {
  test(`[${mode}] full lifecycle: first full, notModified hit, changed update, reconnect preserve, restart epoch, account, feature loss, legacy host`, async t => {
    let epoch = 'epoch-1';
    let features = [LIST_ETAG_FEATURE, 'response-stream'];
    let hostAccount = 'acc-1';
    let clientAccount = 'acc-1';
    let currentData = { items: ['alpha', 'beta'], ver: 1 };
    let nextClientId = 1;

    let notModifiedSent = 0;

    const reply = async (round, req, data, opts = {}) => {
      const tag = sha256Hex(data);
      if (!opts.forceFull && features.includes(LIST_ETAG_FEATURE) && epoch && req.ifNoneMatch === tag) {
        notModifiedSent++;
        await round.send({ type: 'response', id: req.id, notModified: true, etag: tag });
        return;
      }
      const includeTag = features.includes(LIST_ETAG_FEATURE) && epoch ? tag : undefined;
      await round.sendStream(req.id, data, { deflate: true, etag: includeTag });
    };

    const f = await fakeHostFixture(t, {
      useCompression: true,
      welcome: () => ({
        features,
        ...(epoch !== undefined ? { listEpoch: epoch } : {}),
        account: hostAccount,
      }),
      options: { getAccount: () => clientAccount },
      onRequest: async (round, req) => {
        if (req.method === 'bots.list') {
          await reply(round, req, currentData);
        } else if (req.method === 'sessions.list') {
          await round.send({ type: 'response', id: req.id, result: [] });
        }
      },
    });

    const sendList = async (params = {}) => {
      const id = nextClientId++;
      const rawOut = [];
      const reqPromise = f.link.send(
        JSON.stringify({ type: 'request', id, method: 'bots.list', params }),
        undefined,
        mode === 'raw' ? bytes => {
          rawOut.push(JSON.parse(Buffer.from(bytes).toString('utf8')));
          bytes.fill(0); // Caller mutating delivered bytes must never corrupt stored cache bytes.
        } : undefined,
      );
      await reqPromise;
      if (mode === 'raw') {
        assert.equal(rawOut.length, 1);
        return { id, result: rawOut[0] };
      }
      const delivered = f.received.find(msg => msg.id === id);
      assert.ok(delivered);
      assert.equal('etag' in delivered, false, 'etag must never leak to upper layers');
      return { id, result: delivered.result };
    };

    // 1. First read: empty ifNoneMatch, receives full streamed list with etag.
    const first = await sendList();
    assert.deepEqual(first.result, currentData);
    assert.equal(f.rounds[0].requests[0].ifNoneMatch, '');
    assert.equal(notModifiedSent, 0);
    first.result.items.push('caller-mutated');

    // PairedHost and PhoneReportLog must never contain listEpoch or etag.
    assert.equal('listEpoch' in f.connections[0].host, false);
    assert.equal(JSON.stringify(f.connections[0].host).includes('epoch-1'), false);
    assert.equal(JSON.stringify(f.connections[0].host).includes(sha256Hex(currentData)), false);
    const reportLog = new PhoneReportLog();
    reportLog.record({ scope: 'official', generation: 1 }, 'connected');
    const reportText = reportLog.text({ scope: 'official', generation: 1 }, { kind: 'today' });
    assert.equal(reportText.includes('epoch-1'), false);
    assert.equal(reportText.includes(sha256Hex(currentData)), false);

    // Non-conditional method (`sessions.list`) never carries ifNoneMatch.
    const sessId = nextClientId++;
    await f.link.send(JSON.stringify({ type: 'request', id: sessId, method: 'sessions.list', params: {} }));
    const sessReq = f.rounds[0].requests.find(r => r.method === 'sessions.list');
    assert.equal('ifNoneMatch' in sessReq, false);

    // 2. Second read unchanged: sends cached etag, host returns notModified, client returns a fresh object/copy.
    const second = await sendList();
    assert.deepEqual(second.result, currentData);
    assert.equal(f.rounds[0].requests.at(-1).ifNoneMatch, sha256Hex(currentData));
    assert.equal(notModifiedSent, 1);
    assert.notEqual(second.result, first.result);
    second.result.items.push('caller-mutated-2');

    // 3. Normal disconnect & reconnect (same epoch): cache preserved, immediate hit with unmutated data.
    f.rounds[0].drop();
    await until(() => f.connections.length === 2);
    const afterReconnect = await sendList();
    assert.deepEqual(afterReconnect.result, currentData);
    assert.equal(f.rounds[1].requests[0].ifNoneMatch, sha256Hex(currentData));
    assert.equal(notModifiedSent, 2);
    assert.notEqual(afterReconnect.result, second.result);

    // 4. Data changes on host: client sends old tag, receives new full response and updates cache.
    const oldTag = sha256Hex(currentData);
    currentData = { items: ['alpha', 'beta', 'gamma'], ver: 2 };
    const updated = await sendList();
    assert.deepEqual(updated.result, currentData);
    assert.equal(f.rounds[1].requests[1].ifNoneMatch, oldTag);
    assert.equal(notModifiedSent, 2);

    const updatedHit = await sendList();
    assert.deepEqual(updatedHit.result, currentData);
    assert.equal(f.rounds[1].requests[2].ifNoneMatch, sha256Hex(currentData));
    assert.equal(notModifiedSent, 3);

    // 5. Host restart with new listEpoch: cache cleared, sends empty ifNoneMatch.
    epoch = 'epoch-2';
    f.rounds[1].drop();
    await until(() => f.connections.length === 3);
    const afterRestart = await sendList();
    assert.deepEqual(afterRestart.result, currentData);
    assert.equal(f.rounds[2].requests[0].ifNoneMatch, '');

    // 6. Account change clears cache immediately; switching back reconnects with empty ifNoneMatch.
    const afterRestartHit = await sendList();
    assert.equal(f.rounds[2].requests[1].ifNoneMatch, sha256Hex(currentData));
    assert.deepEqual(afterRestartHit.result, currentData);
    clientAccount = 'acc-2';
    f.link.accountChanged();
    assert.equal(f.link.lists.size, 0);
    // Switching back to the host's account reconnects cleanly with an empty cache.
    clientAccount = 'acc-1';
    f.link.accountChanged();
    await until(() => f.connections.length === 4);
    const afterAccount = await sendList();
    assert.deepEqual(afterAccount.result, currentData);
    assert.equal(f.rounds[3].requests[0].ifNoneMatch, '');

    // 7. Feature disappears on next welcome (or empty listEpoch): cache cleared and falls back to legacy protocol.
    features = ['response-stream'];
    f.rounds[3].drop();
    await until(() => f.connections.length === 5);
    assert.equal(f.link.lists.enabled, false);
    assert.equal(f.link.lists.size, 0);
    const afterFeatureLost = await sendList();
    assert.deepEqual(afterFeatureLost.result, currentData);
    assert.equal('ifNoneMatch' in f.rounds[4].requests[0], false);

    // 8. Empty listEpoch with list-etag feature still disables conditional requests.
    features = [LIST_ETAG_FEATURE, 'response-stream'];
    epoch = '';
    f.rounds[4].drop();
    await until(() => f.connections.length === 6);
    assert.equal(f.link.lists.enabled, false);
    const emptyEpochRead = await sendList();
    assert.deepEqual(emptyEpochRead.result, currentData);
    assert.equal('ifNoneMatch' in f.rounds[5].requests[0], false);

    // 9. Resumed welcome re-evaluates features and listEpoch from the raw welcome message.
    epoch = 'epoch-3';
    f.rounds[5].drop();
    await until(() => f.connections.length === 7);
    assert.equal(f.link.lists.enabled, true);
    const seededAgain = await sendList();
    assert.equal(f.rounds[6].requests[0].ifNoneMatch, '');
    assert.deepEqual(seededAgain.result, currentData);
    // Closing with `removed` (unpair) clears cache immediately.
    await f.rounds[6].send({ type: 'closing', reason: 'removed' });
    await until(() => f.link.lists.size === 0);
    assert.equal(f.link.lists.size, 0);
  });

  test(`[${mode}] wrong etag retries unconditionally once; second mismatch fails with error (never empty list)`, async t => {
    const data = { rows: ['one', 'two'] };
    const goodTag = sha256Hex(data);
    const wrongTag = 'f'.repeat(64);
    let scenario = 'seed';
    let nextId = 1;

    const f = await fakeHostFixture(t, {
      useCompression: true,
      onRequest: async (round, req) => {
        if (scenario === 'seed') {
          await round.sendStream(req.id, data, { deflate: true, etag: goodTag });
        } else if (scenario === 'retry-succeeds') {
          if (req.ifNoneMatch !== undefined) {
            await round.send({ type: 'response', id: req.id, notModified: true, etag: wrongTag });
          } else {
            await round.sendStream(req.id, { rows: ['fresh'] }, { deflate: true, etag: sha256Hex({ rows: ['fresh'] }) });
          }
        } else if (scenario === 'retry-fails') {
          await round.send({ type: 'response', id: req.id, notModified: true, etag: wrongTag });
        }
      },
    });

    const callList = async () => {
      const id = nextId++;
      const rawOut = [];
      await f.link.send(
        JSON.stringify({ type: 'request', id, method: 'artifacts.list', params: {} }),
        undefined,
        mode === 'raw' ? bytes => rawOut.push(JSON.parse(Buffer.from(bytes).toString('utf8'))) : undefined,
      );
      if (mode === 'raw') return rawOut[0];
      return f.received.find(m => m.id === id).result;
    };

    assert.deepEqual(await callList(), data);

    // Wrong tag triggers exactly one unconditional retry without ifNoneMatch.
    scenario = 'retry-succeeds';
    const retried = await callList();
    assert.deepEqual(retried, { rows: ['fresh'] });
    const round = f.rounds[0];
    assert.equal(round.requests.length, 3);
    assert.equal(round.requests[1].ifNoneMatch, goodTag);
    assert.equal('ifNoneMatch' in round.requests[2], false);

    // Second bad notModified fails with HostResponseError rather than yielding an empty list.
    scenario = 'retry-fails';
    const beforeCount = f.received.length;
    await assert.rejects(
      callList(),
      err => err instanceof HostResponseError && err.code === 'invalid_message',
    );
    assert.equal(round.requests.length, 5);
    assert.equal('ifNoneMatch' in round.requests[4], false);
    assert.equal(f.received.length, beforeCount);
  });

  test(`[${mode}] truncated stream disconnect and cancelled request never pollute cache; invalid raw bytes fail cleanly`, async t => {
    const bigPayload = { list: 'x'.repeat(20000) };
    const tag = sha256Hex(bigPayload);
    let action = 'half-drop';
    let nextId = 1;
    let holdGate;

    const f = await fakeHostFixture(t, {
      useCompression: true,
      onRequest: async (round, req) => {
        if (action === 'half-drop') {
          await round.sendStream(req.id, bigPayload, {
            chunkSize: 4096,
            etag: tag,
            skipEnd: true,
            onAfterChunk: async offset => {
              if (offset === 0) round.drop();
            },
          }).catch(() => {});
        } else if (action === 'cancel-mid-stream') {
          holdGate = Promise.withResolvers();
          await round.sendStream(req.id, bigPayload, {
            chunkSize: 4096,
            etag: tag,
            onAfterChunk: async offset => {
              if (offset === 0) await holdGate.promise;
            },
          }).catch(() => {});
        } else if (action === 'corrupt-bytes') {
          const badBytes = new Uint8Array(Buffer.from('{"broken": [1, 2', 'utf8'));
          await round.sendStream(req.id, badBytes, { etag: tag });
        } else if (action === 'valid') {
          await round.sendStream(req.id, bigPayload, { etag: tag });
        }
      },
    });

    // 1. Half-received stream dropped mid-transfer must not save anything.
    const dropReq = f.link.send(
      JSON.stringify({ type: 'request', id: nextId++, method: 'routines.list', params: {} }),
      undefined,
      mode === 'raw' ? () => assert.fail('must not deliver partial stream') : undefined,
    );
    await assert.rejects(dropReq);
    await until(() => f.connections.length === 2);
    assert.equal(f.link.lists.size, 0);

    // 2. Cancelled in-flight request must not save to cache even if bytes finish arriving.
    action = 'cancel-mid-stream';
    const cancelId = nextId++;
    const cancelReq = f.link.send(
      JSON.stringify({ type: 'request', id: cancelId, method: 'routines.list', params: {} }),
      undefined,
      mode === 'raw' ? () => assert.fail('cancelled request must not deliver') : undefined,
    );
    await until(() => holdGate !== undefined);
    f.link.cancelRequest(cancelId);
    await assert.rejects(cancelReq, /cancelled/i);
    holdGate.resolve();
    await delay(20);
    assert.equal(f.link.lists.size, 0);

    // 3. Corrupt JSON bytes must fail cleanly and never be cached.
    action = 'corrupt-bytes';
    await assert.rejects(
      f.link.send(
        JSON.stringify({ type: 'request', id: nextId++, method: 'routines.list', params: {} }),
        undefined,
        mode === 'raw' ? () => assert.fail('corrupt bytes must not reach raw callback') : undefined,
      ),
      err => err instanceof HostResponseError && err.code === 'invalid_message',
    );
    assert.equal(f.link.lists.size, 0);

    // 4. Subsequent valid read sends empty ifNoneMatch and populates cache cleanly.
    action = 'valid';
    const rawGot = [];
    const okId = nextId++;
    await f.link.send(
      JSON.stringify({ type: 'request', id: okId, method: 'routines.list', params: {} }),
      undefined,
      mode === 'raw' ? bytes => rawGot.push(JSON.parse(Buffer.from(bytes).toString('utf8'))) : undefined,
    );
    assert.equal(f.rounds[1].requests.at(-1).ifNoneMatch, '');
    assert.equal(f.link.lists.size, 1);
    if (mode === 'raw') assert.deepEqual(rawGot[0], bigPayload);
  });

  test(`[${mode}] evicts least-recently-used entry past 4 MiB over real HostLink`, async t => {
    const chunkText = 'z'.repeat(1_600_000);
    const items = {
      a: { id: 'a', blob: chunkText },
      b: { id: 'b', blob: chunkText },
      c: { id: 'c', blob: chunkText },
    };
    let nextId = 1;

    const f = await fakeHostFixture(t, {
      useCompression: true,
      onRequest: async (round, req) => {
        const key = req.params.key;
        const data = items[key];
        const tag = sha256Hex(data);
        if (req.ifNoneMatch === tag) {
          await round.send({ type: 'response', id: req.id, notModified: true, etag: tag });
          return;
        }
        await round.sendStream(req.id, data, { deflate: true, etag: tag });
      },
    });

    const read = async key => {
      const id = nextId++;
      const out = [];
      await f.link.send(
        JSON.stringify({ type: 'request', id, method: 'usage.summary', params: { key } }),
        undefined,
        mode === 'raw' ? bytes => out.push(JSON.parse(Buffer.from(bytes).toString('utf8'))) : undefined,
      );
      return mode === 'raw' ? out[0] : f.received.find(m => m.id === id).result;
    };

    await read('a'); // ~1.6 MB
    await read('b'); // ~3.2 MB
    await read('a'); // hit -> refreshes 'a' as most recently used; 'b' is now LRU
    await read('c'); // ~4.8 MB > 4 MiB -> evicts 'b'

    assert.ok(f.link.lists.usedBytes <= LIST_CACHE_LIMIT_BYTES);
    assert.equal(f.link.lists.size, 2);

    // 'a' and 'c' still hit cache; 'b' was evicted and sends empty ifNoneMatch.
    await read('a');
    await read('c');
    await read('b');
    const reqs = f.rounds[0].requests;
    assert.equal(reqs[4].ifNoneMatch, sha256Hex(items.a));
    assert.equal(reqs[5].ifNoneMatch, sha256Hex(items.c));
    assert.equal(reqs[6].ifNoneMatch, '');
  });
}

test('same-connection account switch and seamless resume re-check scope and block stale writes', async t => {
  let clientAccount = 'acc-1';
  let epoch = 'epoch-1';
  let deviceId = 'phone-1';
  let nextId = 1;
  const payload = { bots: [{ id: 'b1' }] };
  const tag = sha256Hex(payload);
  let holdOldStream;

  let notModifiedSent = 0;

  const f = await fakeHostFixture(t, {
    useCompression: true,
    options: { getAccount: () => clientAccount },
    welcome: (roundNum, hello) => ({
      features: [LIST_ETAG_FEATURE, 'response-stream'],
      listEpoch: epoch,
      device: { id: deviceId, name: 'Phone' },
      ...(roundNum > 1 && hello.resume ? { resumed: { request: 0 } } : {}),
    }),
    onRequest: async (round, req) => {
      if (holdOldStream) {
        const gate = holdOldStream;
        holdOldStream = undefined;
        await gate.promise;
        await round.sendStream(req.id, payload, { deflate: true, etag: tag });
        return;
      }
      if (req.ifNoneMatch === tag) {
        notModifiedSent++;
        await round.send({ type: 'response', id: req.id, notModified: true, etag: tag });
      } else {
        await round.sendStream(req.id, payload, { deflate: true, etag: tag });
      }
    },
  });

  // Unbound direct connection stays up across client account change:
  // 1) in-flight old read cannot write back, and
  // 2) clear() also resets scope so subsequent reads on the same connection do not cache under the old account.
  const gate = Promise.withResolvers();
  holdOldStream = gate;
  const inFlight = f.link.send(JSON.stringify({ type: 'request', id: nextId++, method: 'bots.list', params: {} }));
  await until(() => f.rounds[0].requests.length === 1);
  clientAccount = 'acc-2';
  f.link.accountChanged();
  assert.equal(f.link.lists.enabled, false, 'accountChanged() must clear scope until next welcome');
  gate.resolve();
  await inFlight;
  assert.equal(f.link.lists.size, 0, 'in-flight reply from prior account generation must not populate cache');

  // A new read on the still-open direct connection before reconnect stays unconditional and is not cached under acc-1.
  await f.link.send(JSON.stringify({ type: 'request', id: nextId++, method: 'bots.list', params: {} }));
  assert.equal('ifNoneMatch' in f.rounds[0].requests[1], false);
  assert.equal(f.link.lists.size, 0);

  // Reconnect under acc-2 so welcome establishes the new account scope, seed cache,
  // then verify seamless resume with same scope keeps cache.
  f.rounds[0].drop();
  await until(() => f.connections.length === 2);
  await f.link.send(JSON.stringify({ type: 'request', id: nextId++, method: 'bots.list', params: {} }));
  assert.equal(f.rounds[1].requests[0].ifNoneMatch, '');
  assert.equal(f.link.lists.size, 1);

  f.rounds[1].drop();
  await until(() => f.connections.length === 3);
  assert.equal(f.connections[2].resumed, true);
  assert.equal(f.link.lists.size, 1);
  await f.link.send(JSON.stringify({ type: 'request', id: nextId++, method: 'bots.list', params: {} }));
  assert.equal(f.rounds[2].requests[0].ifNoneMatch, tag);
  assert.equal(notModifiedSent, 1);

  // Seamless resume with changed deviceId clears cache.
  deviceId = 'phone-2';
  f.rounds[2].drop();
  await until(() => f.connections.length === 4);
  assert.equal(f.connections[3].resumed, true);
  assert.equal(f.link.lists.size, 0);
  await f.link.send(JSON.stringify({ type: 'request', id: nextId++, method: 'bots.list', params: {} }));
  assert.equal(f.rounds[3].requests[0].ifNoneMatch, '');
});

test('path switch via standby.promote re-checks raw welcome features and listEpoch', async t => {
  const crypto = currentCryptoPrimitives();
  const hostKey = await crypto.generateX25519KeyPair();
  const key = await crypto.generateX25519KeyPair();
  const id = encodeBase64Url(hostKey.publicKey);
  const relayOrigin = 'https://standby.example.test';
  const relay = { id: 'a'.repeat(26), urls: [relayOrigin] };
  const payload = { bots: [{ id: 'b-move' }] };
  const tag = sha256Hex(payload);
  let promoteFeatures = [LIST_ETAG_FEATURE, 'response-stream', 'standby'];
  let promoteEpoch = 'epoch-1';
  const connections = [];
  const parsed = [];
  const directRounds = [];
  const relayRounds = [];

  let promoted = false;
  let promotedRound;
  let standbyJoined = false;
  const makeEndpoint = async (bucket) => {
    const handshake = await NoiseHandshake.create({ role: 'responder', pattern: 'IK', staticKey: hostKey });
    const round = { requests: [], closed: false };
    bucket.push(round);
    let frameHandler;
    let closeHandler;
    let channel;
    round.send = value => channel.send({ kind: 'json', value });
    round.drop = () => {
      if (round.closed) return;
      round.closed = true;
      closeHandler?.(1006);
    };
    return {
      onFrame(h) { frameHandler = h; },
      onClose(h) { closeHandler = h; },
      close() { round.closed = true; },
      async send(frame) {
        if (round.closed) throw new Error('closed');
        if (!handshake.finished) {
          await handshake.readMessage(frame);
          const resp = await handshake.writeMessage();
          channel = new EncryptedChannel(await handshake.split(), {
            write(bytes) { frameHandler?.(bytes); },
            message(msg) {
              if (msg.kind !== 'json') return;
              const v = msg.value;
              if (v.type === 'hello' && v.standby === 'join') {
                void round.send({ type: 'standby' }).then(() => { standbyJoined = true; });
              } else if (v.type === 'hello') {
                void round.send({
                  type: 'welcome',
                  protocol: 4,
                  resume: 'tok',
                  features: [LIST_ETAG_FEATURE, 'response-stream', 'standby'],
                  listEpoch: 'epoch-1',
                  host: { name: 'Desktop', platform: 'linux', version: '1' },
                  device: { id: 'phone-1', name: 'Phone' },
                  addresses: [{ host: '127.0.0.1', port: 1234 }],
                  relay,
                });
              } else if (v.type === 'standby.promote') {
                promoted = true;
                promotedRound = round;
                void round.send({
                  type: 'welcome',
                  protocol: 4,
                  resume: 'tok',
                  resumed: { request: 1 },
                  features: promoteFeatures,
                  ...(promoteEpoch !== undefined ? { listEpoch: promoteEpoch } : {}),
                  host: { name: 'Desktop', platform: 'linux', version: '1' },
                  device: { id: 'phone-1', name: 'Phone' },
                  addresses: [{ host: '127.0.0.1', port: 1234 }],
                  relay,
                });
              } else if (v.type === 'ping') {
                void round.send({ type: 'pong' });
              } else if (v.type === 'request') {
                round.requests.push(v);
                if (promoteFeatures.includes(LIST_ETAG_FEATURE) && promoteEpoch && v.ifNoneMatch === tag) {
                  void round.send({ type: 'response', id: v.id, notModified: true, etag: tag });
                } else {
                  void round.send({
                    type: 'response',
                    id: v.id,
                    result: payload,
                    ...(promoteFeatures.includes(LIST_ETAG_FEATURE) && promoteEpoch ? { etag: tag } : {}),
                  });
                }
              }
            },
            end() {},
          });
          frameHandler(resp);
        } else {
          await channel.receive(frame);
        }
      },
    };
  };

  const dialer = {
    dialDirect: () => makeEndpoint(directRounds),
    dialRelay: async () => {
      if (connections.length === 0) throw new Error('direct wins initial dial deterministically');
      return makeEndpoint(relayRounds);
    },
  };
  const link = new HostLink(
    dialer,
    {
      appVersion: '1',
      osVersion: 'HarmonyOS',
      device: { name: 'Phone', model: 'Test' },
      relayCredentialCheck: () => ({ canSend: () => true, refused: () => {} }),
    },
    {
      onState() {},
      onConnected(host, resumed, deviceId) { connections.push({ host, resumed, deviceId }); },
      onReceive(raw) { parsed.push(JSON.parse(raw)); },
    },
  );
  t.after(() => link.close());
  link.start(
    { id, hostKey: id, name: 'Desktop', platform: 'linux', version: '1', route: 'direct',
      addresses: [{ host: '127.0.0.1', port: 1234 }], relay },
    key,
  );
  await until(() => connections.length === 1 && standbyJoined);
  await delay(10);
  // Seed cache on direct path.
  await link.send(JSON.stringify({ type: 'request', id: 1, method: 'bots.list', params: {} }));
  assert.equal(link.lists.size, 1);

  // Drop direct path so HostLink promotes the standby relay with a new epoch -> cache must clear.
  promoteEpoch = 'epoch-promoted';
  directRounds[0].drop();
  await until(() => connections.length === 2);
  assert.equal(promoted, true, 'must switch path via standby.promote');
  assert.equal(link.lists.size, 0, 'epoch change on standby.promote must clear cache');
  await link.send(JSON.stringify({ type: 'request', id: 2, method: 'bots.list', params: {} }));
  assert.equal(promotedRound.requests[0].ifNoneMatch, '');
  assert.equal(link.lists.size, 1);
});

test('all seven conditional list methods opt in while legacy host without list-etag matches prior behavior', async t => {
  const allSeven = Array.from(CONDITIONAL_LIST_METHODS);
  assert.equal(allSeven.length, 7);

  // Legacy host (no list-etag feature)
  const legacy = await fakeHostFixture(t, {
    welcome: () => ({ features: ['response-stream'] }),
    onRequest: async (round, req) => {
      await round.send({ type: 'response', id: req.id, result: { method: req.method } });
    },
  });
  let lid = 1;
  for (const method of allSeven) {
    await legacy.link.send(JSON.stringify({ type: 'request', id: lid++, method, params: {} }));
  }
  assert.equal(legacy.link.lists.enabled, false);
  for (const req of legacy.rounds[0].requests) {
    assert.equal('ifNoneMatch' in req, false, `legacy host must not receive ifNoneMatch for ${req.method}`);
  }

  // Modern host with list-etag
  let modernHits = 0;
  const modern = await fakeHostFixture(t, {
    onRequest: async (round, req) => {
      const payload = { method: req.method, ok: true };
      const tag = sha256Hex(payload);
      if (req.ifNoneMatch === tag) {
        modernHits++;
        await round.send({ type: 'response', id: req.id, notModified: true, etag: tag });
      } else {
        await round.send({ type: 'response', id: req.id, result: payload, etag: tag });
      }
    },
  });
  let mid = 1;
  for (const method of allSeven) {
    await modern.link.send(JSON.stringify({ type: 'request', id: mid++, method, params: {} }));
  }
  for (const method of allSeven) {
    await modern.link.send(JSON.stringify({ type: 'request', id: mid++, method, params: {} }));
  }
  assert.equal(modern.rounds[0].requests.slice(0, 7).every(r => r.ifNoneMatch === ''), true);
  assert.equal(modern.rounds[0].requests.slice(7, 14).every(r => /^[a-f0-9]{64}$/.test(r.ifNoneMatch)), true);
  assert.equal(modernHits, 7);
});

test('HostLink.trimAllListCaches frees cached bytes without breaking in-flight conditional reads', async t => {
  const payload = { items: ['a', 'b', 'c'] };
  const tag = sha256Hex(payload);
  let holdSecond;
  let nextId = 1;

  const f = await fakeHostFixture(t, {
    useCompression: true,
    onRequest: async (round, req) => {
      if (holdSecond && req.ifNoneMatch === tag) {
        const gate = holdSecond;
        holdSecond = undefined;
        await gate.promise;
        await round.send({ type: 'response', id: req.id, notModified: true, etag: tag });
        return;
      }
      if (req.ifNoneMatch === tag) {
        await round.send({ type: 'response', id: req.id, notModified: true, etag: tag });
      } else {
        await round.sendStream(req.id, payload, { deflate: true, etag: tag });
      }
    },
  });

  // Seed cache.
  await f.link.send(JSON.stringify({ type: 'request', id: nextId++, method: 'bots.list', params: {} }));
  assert.equal(f.link.lists.size, 1);
  assert.ok(f.link.lists.usedBytes > 0);

  // Start an in-flight conditional read, then trim memory before host responds notModified.
  const gate = Promise.withResolvers();
  holdSecond = gate;
  const inflightId = nextId++;
  const inflight = f.link.send(JSON.stringify({ type: 'request', id: inflightId, method: 'bots.list', params: {} }));
  await until(() => f.rounds[0].requests.length === 2);
  assert.equal(f.rounds[0].requests[1].ifNoneMatch, tag);

  HostLink.trimAllListCaches();
  assert.equal(f.link.lists.size, 0);
  assert.equal(f.link.lists.usedBytes, 0);
  assert.equal(f.link.lists.enabled, true, 'trimMemory must preserve active scope');

  // Host replies notModified to the in-flight read -> client retries unconditionally once and succeeds.
  gate.resolve();
  await inflight;
  assert.equal(f.rounds[0].requests.length, 3);
  assert.equal('ifNoneMatch' in f.rounds[0].requests[2], false);
  assert.deepEqual(f.received.find(m => m.id === inflightId).result, payload);

  // EntryAbility.onMemoryLevel must invoke HostLink.trimAllListCaches().
  const entryAbility = readFileSync(
    new URL('../../../entry/src/main/ets/entryability/EntryAbility.ets', import.meta.url),
    'utf8',
  );
  assert.match(entryAbility, /onMemoryLevel\([\s\S]*HostLink\.trimAllListCaches\(\)/);
});

test('reconnect downlink byte benchmark across the seven lists before and after list-etag', async t => {
  // Deterministic realistic payloads matching desktop/iOS benchmark scale.
  const makeText = (seed, bytes) => {
    let out = '';
    for (let i = 0; out.length < bytes; i++) {
      out += `${seed}-${i.toString(36)}-${((i * 2654435761) >>> 0).toString(16)};`;
    }
    return out.slice(0, bytes);
  };
  const payloads = {
    'bots.list': {
      bots: Array.from({ length: 12 }, (_, i) => ({
        id: `bot-${i}`,
        name: `Assistant ${i}`,
        prompt: makeText(`bot${i}`, 6000),
        updatedAt: 1700000000 + i,
      })),
      requests: Array.from({ length: 30 }, (_, i) => ({
        id: `req-${i}`,
        botId: `bot-${i % 12}`,
        summary: makeText(`req${i}`, 1200),
        updatedAt: 1700000000 + i,
      })),
      channels: [],
    },
    'routines.list': {
      timeZone: 'Asia/Shanghai',
      routines: Array.from({ length: 24 }, (_, i) => ({
        id: `rt-${i}`,
        name: `Routine ${i}`,
        prompt: makeText(`rt${i}`, 3200),
        enabled: true,
        updatedAt: 1700000000 + i,
      })),
    },
    'agents.list': Array.from({ length: 10 }, (_, i) => ({
      id: `agent-${i}`,
      name: `Agent ${i}`,
      state: 'ready',
      registered: true,
      detail: makeText(`ag${i}`, 1800),
    })),
    'agents.options': Array.from({ length: 10 }, (_, i) => ({
      agentId: `agent-${i}`,
      config: [{ id: 'model', options: Array.from({ length: 20 }, (__, j) => ({ id: `m-${j}`, label: makeText(`opt${i}_${j}`, 120) })) }],
    })),
    'agentInbox.list': {
      items: Array.from({ length: 40 }, (_, i) => ({
        id: `in-${i}`,
        title: `Notice ${i}`,
        body: makeText(`in${i}`, 1100),
      })),
    },
    'artifacts.list': Array.from({ length: 45 }, (_, i) => ({
      id: `art-${i}`,
      title: `Artifact ${i} ${makeText(`art${i}`, 950)}`,
      project: '/workspace/demo',
      version: 3,
      updatedAt: 1700000000 + i,
    })),
    'usage.summary': {
      days: Array.from({ length: 30 }, (_, i) => ({
        day: i,
        agentId: `agent-${i % 5}`,
        note: makeText(`u${i}`, 1400),
        parts: { input: 10000 + i, output: 5000 + i, cost: 1.25 },
      })),
    },
  };
  const sessionSnapshot = {
    session: { id: 's-visible', agentId: 'agent-0', status: 'ready', projectPath: '/workspace/demo' },
    seq: 42,
    entries: Array.from({ length: 60 }, (_, i) => ({
      id: `e-${i}`,
      kind: 'agent',
      markdown: makeText(`snap${i}`, 3600),
    })),
  };

  const runReconnect = async (enabled, includeSnapshot) => {
    let nextId = 1;
    const f = await fakeHostFixture(t, {
      useCompression: true,
      welcome: () => enabled
        ? { features: [LIST_ETAG_FEATURE, 'response-stream'], listEpoch: 'bench-epoch' }
        : { features: ['response-stream'] },
      onRequest: async (round, req) => {
        if (req.method === 'sessions.snapshot') {
          const raw = new Uint8Array(Buffer.from(JSON.stringify(sessionSnapshot), 'utf8'));
          await round.sendStream(req.id, raw, { deflate: true });
          return;
        }
        const data = payloads[req.method];
        const raw = new Uint8Array(Buffer.from(JSON.stringify(data), 'utf8'));
        const tag = enabled ? sha256Hex(raw) : undefined;
        if (enabled && req.ifNoneMatch === tag) {
          await round.send({ type: 'response', id: req.id, notModified: true, etag: tag });
          return;
        }
        if (raw.length > 64 * 1024) {
          await round.sendStream(req.id, raw, { deflate: true, etag: tag });
        } else {
          await round.send({ type: 'response', id: req.id, result: data, ...(tag ? { etag: tag } : {}) });
        }
      },
    });

    const pullAll = async () => {
      const methods = Array.from(CONDITIONAL_LIST_METHODS);
      if (includeSnapshot) methods.push('sessions.snapshot');
      await Promise.all(methods.map(method =>
        f.link.send(JSON.stringify({ type: 'request', id: nextId++, method, params: {} }))));
    };

    await pullAll();
    const firstBytes = f.rounds[0].downlinkBytes;
    f.rounds[0].drop();
    await until(() => f.connections.length === 2);
    await pullAll();
    const reconnectBytes = f.rounds[1].downlinkBytes;
    return { firstBytes, reconnectBytes };
  };

  const listsBefore = await runReconnect(false, false);
  const listsAfter = await runReconnect(true, false);
  const mixedBefore = await runReconnect(false, true);
  const mixedAfter = await runReconnect(true, true);

  assert.ok(listsAfter.reconnectBytes < listsBefore.reconnectBytes * 0.05,
    `seven-list reconnect bytes should drop by >95% (${listsBefore.reconnectBytes} -> ${listsAfter.reconnectBytes})`);
  assert.ok(mixedAfter.reconnectBytes < mixedBefore.reconnectBytes * 0.55,
    `mixed reconnect bytes should drop substantially (${mixedBefore.reconnectBytes} -> ${mixedAfter.reconnectBytes})`);
});
