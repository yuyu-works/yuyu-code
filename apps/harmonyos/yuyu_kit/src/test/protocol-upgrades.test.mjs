import test from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import {
  buildHarmonyHello,
  currentCryptoPrimitives,
  DEVICE_LIST_WATCH_FEATURE,
  encodeBase64Url,
  EncryptedChannel,
  HostConnection,
  HostLink,
  IMAGE_REFS_FEATURE,
  isAgentNameTooLong,
  LOAD_FEATURE,
  MAX_AGENT_NAME,
  MAX_DEVICE_NAME,
  NoiseHandshake,
  normalizedAgentName,
  normalizedDeviceName,
  RELAY_REGIONS_FEATURE,
  RELAY_URL,
  RESPONSE_STREAM_FEATURE,
  SESSION_LIST_DELTA_FEATURE,
  TOOL_DIGESTS_FEATURE,
  TOOL_OUTPUT_APPEND_FEATURE,
} from '../main/ets/index.ts';

const nodeCompression = {
  deflate: async (bytes) => new Uint8Array(zlib.deflateRawSync(bytes)),
  inflate: async (bytes) => new Uint8Array(zlib.inflateRawSync(bytes)),
};

async function createConnectedFixture(t, welcomeFeatures = ['bytes', 'standby', LOAD_FEATURE, SESSION_LIST_DELTA_FEATURE]) {
  const crypto = currentCryptoPrimitives();
  const hostKey = await crypto.generateX25519KeyPair();
  const deviceKey = await crypto.generateX25519KeyPair();
  const hostId = encodeBase64Url(hostKey.publicKey);
  const received = [];
  const hostMessages = [];
  const connectedEvents = [];
  let hostChannel;
  let frameHandler;

  const dialer = {
    async dialDirect() {
      const handshake = await NoiseHandshake.create({ role: 'responder', pattern: 'IK', staticKey: hostKey });
      return {
        onFrame(h) { frameHandler = h; },
        onClose() {},
        close() {},
        async send(frame) {
          if (!handshake.finished) {
            await handshake.readMessage(frame);
            const reply = await handshake.writeMessage();
            hostChannel = new EncryptedChannel(await handshake.split(), {
              write(bytes) { frameHandler(bytes); },
              message(msg) {
                if (msg.kind === 'json') {
                  hostMessages.push(msg.value);
                  if (msg.value.type === 'hello') {
                    void hostChannel.send({
                      kind: 'json',
                      value: {
                        type: 'welcome',
                        protocol: 4,
                        features: welcomeFeatures,
                        resume: 'tok123',
                        host: { name: 'Studio Mac', platform: 'darwin', version: '0.1.51' },
                        device: { id: 'dev-1' },
                        addresses: [{ host: '127.0.0.1', port: 9001 }],
                      },
                    });
                  }
                }
              },
              end() {},
            }, { compression: nodeCompression });
            frameHandler(reply);
          } else {
            await hostChannel.receive(frame);
          }
        },
      };
    },
    async dialRelay() { throw new Error('unused'); },
  };

  const link = new HostLink(dialer, {
    appVersion: '0.1.7',
    osVersion: 'HarmonyOS 6',
    device: { name: 'Mate', model: 'Harmony' },
    features: [RELAY_REGIONS_FEATURE],
  }, {
    onState() {},
    onConnected(host, resumed) { connectedEvents.push({ host, resumed }); },
    onReceive(raw) { received.push(JSON.parse(raw)); },
  }, nodeCompression);

  t.after(() => link.close());
  link.start({
    id: hostId,
    hostKey: hostId,
    name: 'Studio Mac',
    platform: 'darwin',
    version: '0.1.51',
    route: 'direct',
    addresses: [{ host: '127.0.0.1', port: 9001 }],
  }, deviceKey);

  for (let i = 0; i < 200 && connectedEvents.length === 0; i++) {
    await new Promise(r => setTimeout(r, 5));
  }
  assert.equal(connectedEvents.length, 1);

  return {
    link,
    received,
    hostMessages,
    connectedEvents,
    sendJson: (value) => hostChannel.send({ kind: 'json', value }),
    sendBytes: (stream, data) => hostChannel.send({ kind: 'bytes', stream, data }),
  };
}

test('buildHarmonyHello negotiates all HM-6 wire protocol features and deduplicates extras', () => {
  const hello = buildHarmonyHello('0.1.7', 'HarmonyOS', { name: 'Phone', model: 'Mate' }, undefined, [
    RELAY_REGIONS_FEATURE,
    IMAGE_REFS_FEATURE,
  ]);
  assert.deepEqual(hello.features, [
    IMAGE_REFS_FEATURE,
    TOOL_DIGESTS_FEATURE,
    TOOL_OUTPUT_APPEND_FEATURE,
    RESPONSE_STREAM_FEATURE,
    DEVICE_LIST_WATCH_FEATURE,
    RELAY_REGIONS_FEATURE,
  ]);
});

test('normalizedDeviceName strips control chars, trims JS whitespace, and caps at 64', () => {
  assert.equal(normalizedDeviceName('  \tMy\u0007 Mac\u3000 '), 'My Mac');
  assert.equal(normalizedDeviceName('   \n\r  '), null);
  const long = 'A'.repeat(MAX_DEVICE_NAME + 20);
  assert.equal(normalizedDeviceName(long).length, MAX_DEVICE_NAME);
  assert.equal(normalizedDeviceName('X'.repeat(1025)), null);
});

test('normalizedAgentName enforces host 40-char limit without silent truncation', () => {
  assert.equal(normalizedAgentName('  Claude 主号 \n'), 'Claude 主号');
  assert.equal(normalizedAgentName('a\u0007b\u007fc'), 'abc');
  assert.equal(normalizedAgentName('   \n\t  '), null);
  assert.equal(normalizedAgentName('x'.repeat(MAX_AGENT_NAME)), 'x'.repeat(MAX_AGENT_NAME));
  assert.equal(normalizedAgentName('x'.repeat(MAX_AGENT_NAME + 1)), null);
  assert.equal(isAgentNameTooLong('x'.repeat(MAX_AGENT_NAME)), false);
  assert.equal(isAgentNameTooLong('x'.repeat(MAX_AGENT_NAME + 1)), true);
  assert.equal(Array.from(normalizedAgentName('🦊'.repeat(MAX_AGENT_NAME))).length, MAX_AGENT_NAME);
  assert.equal(isAgentNameTooLong('🦊'.repeat(MAX_AGENT_NAME + 1)), true);
});

test('response.stream reassembles multi-chunk uncompressed and deflated payloads in strict FIFO order', async (t) => {
  const f = await createConnectedFixture(t);
  assert.equal(f.link.loadSupported, true);
  assert.equal(f.link.sessionListDeltaSupported, true);
  assert.ok(f.link.welcomeFeatures.includes(LOAD_FEATURE));
  assert.ok(f.link.welcomeFeatures.includes(SESSION_LIST_DELTA_FEATURE));

  // Uncompressed response.stream
  const req1 = f.link.send(JSON.stringify({ type: 'request', id: 10, method: 'sessions.open', params: { sessionId: 's1' } }));
  for (let i = 0; i < 100 && !f.hostMessages.some(m => m.type === 'request'); i++) await new Promise(r => setTimeout(r, 5));
  const wireId1 = f.hostMessages.find(m => m.type === 'request').id;
  const payload1 = new TextEncoder().encode(JSON.stringify({ session: { id: 's1' }, entries: [{ id: 'e1' }] }));
  await f.sendJson({ type: 'response.stream', id: wireId1, stream: 2, size: payload1.length });
  await f.sendBytes(2, payload1.slice(0, 12));
  await f.sendBytes(2, payload1.slice(12));
  await f.sendJson({ type: 'stream.end', stream: 2 });
  await req1;
  assert.equal(f.received.length, 1);
  assert.equal(f.received[0].type, 'response');
  assert.equal(f.received[0].id, 10);
  assert.deepEqual(f.received[0].result, { session: { id: 's1' }, entries: [{ id: 'e1' }] });

  // Deflated response.stream followed immediately by a session.patches event (FIFO ordering check!)
  const req2 = f.link.send(JSON.stringify({ type: 'request', id: 11, method: 'sessions.snapshot', params: { sessionId: 's1' } }));
  for (let i = 0; i < 100 && f.hostMessages.filter(m => m.type === 'request').length < 2; i++) await new Promise(r => setTimeout(r, 5));
  const wireId2 = f.hostMessages.filter(m => m.type === 'request')[1].id;
  const bigJson = JSON.stringify({ session: { id: 's1' }, entries: Array.from({ length: 40 }, (_, i) => ({ id: `e${i}`, text: 'hello world '.repeat(8) })) });
  const deflated = new Uint8Array(zlib.deflateRawSync(new TextEncoder().encode(bigJson)));
  await f.sendJson({ type: 'response.stream', id: wireId2, stream: 4, size: deflated.length, encoding: 'deflate' });
  await f.sendBytes(4, deflated.slice(0, Math.floor(deflated.length / 2)));
  await f.sendBytes(4, deflated.slice(Math.floor(deflated.length / 2)));
  await f.sendJson({ type: 'stream.end', stream: 4 });
  await f.sendJson({ type: 'event', event: { type: 'session.patches', batch: { sessionId: 's1', seq: 2, patches: [] } } });
  await req2;
  for (let i = 0; i < 100 && f.received.length < 3; i++) await new Promise(r => setTimeout(r, 5));

  assert.equal(f.received[1].type, 'response');
  assert.equal(f.received[1].id, 11);
  assert.equal(f.received[1].result.entries.length, 40);
  assert.equal(f.received[2].type, 'event');
  assert.equal(f.received[2].event.type, 'session.patches');
});

test('response.stream handles stream.cancel error and unsupported encoding gracefully', async (t) => {
  const f = await createConnectedFixture(t);
  const req1 = f.link.send(JSON.stringify({ type: 'request', id: 20, method: 'sessions.open', params: { sessionId: 's1' } }));
  for (let i = 0; i < 100 && !f.hostMessages.some(m => m.type === 'request'); i++) await new Promise(r => setTimeout(r, 5));
  const wireId1 = f.hostMessages.find(m => m.type === 'request').id;
  await f.sendJson({ type: 'response.stream', id: wireId1, stream: 6, size: 100 });
  await f.sendJson({ type: 'stream.cancel', stream: 6, error: { code: 'aborted', message: 'Host cancelled stream', data: { reason: 'test' } } });
  await req1;
  assert.equal(f.received[0].type, 'error');
  assert.equal(f.received[0].id, 20);
  assert.equal(f.received[0].error.code, 'aborted');

  const req2 = f.link.send(JSON.stringify({ type: 'request', id: 21, method: 'sessions.open', params: { sessionId: 's2' } }));
  for (let i = 0; i < 100 && f.hostMessages.filter(m => m.type === 'request').length < 2; i++) await new Promise(r => setTimeout(r, 5));
  const wireId2 = f.hostMessages.filter(m => m.type === 'request')[1].id;
  await f.sendJson({ type: 'response.stream', id: wireId2, stream: 8, size: 10, encoding: 'brotli' });
  await assert.rejects(req2, { code: 'invalid_message' });
  assert.equal(f.received.length, 1);
  assert.deepEqual(f.received[0].error.data, { reason: 'test' });
});

for (const problem of ['short field', 'unfinished pair', 'field overflow', 'bad size', 'response overflow',
  'too large', 'bad compression', 'bad JSON', 'unexplained cancel']) {
  test('unreadable replies stay local: ' + problem, async t => {
    const f = await createConnectedFixture(t);
    const call = f.link.send(JSON.stringify({ type: 'request', id: 301, method: 'roles.save', params: {} }));
    const outcome = call.then(() => 'answered', error => error.code);
    for (let i = 0; i < 100 && !f.hostMessages.some(m => m.type === 'request'); i++) await new Promise(r => setTimeout(r, 5));
    const id = f.hostMessages.find(m => m.type === 'request').id;
    const downloads = f.link.connection.downloads;
    if (['short field', 'unfinished pair', 'field overflow'].includes(problem)) {
      await f.sendJson({ type: 'response', id, result: {
        a: { $stream: 2, size: 2 }, b: { $stream: 4, size: 2 }, c: { $stream: 6 },
      } });
      await f.sendBytes(2, Buffer.from(problem === 'field overflow' ? 'abc' : problem === 'short field' ? 'a' : 'ab'));
      await f.sendJson({ type: 'stream.end', stream: 2 });
      if (problem === 'unfinished pair') await f.sendJson({ type: 'stream.end', stream: 4 });
      await f.sendJson({ type: 'stream.end', stream: 6 });
    } else {
      const size = problem === 'bad size' ? -1 : problem === 'too large' ? 2 ** 32 : 2;
      await f.sendJson({ type: 'response.stream', id, stream: 2, size,
        encoding: problem === 'bad compression' ? 'deflate' : undefined });
      await f.sendBytes(2, Buffer.from(problem === 'response overflow' ? 'abc' : 'xx'));
      await f.sendJson({ type: problem === 'unexplained cancel' ? 'stream.cancel' : 'stream.end', stream: 2 });
    }
    assert.equal(await outcome, 'invalid_message');
    assert.deepEqual(f.received, []);
    assert.equal(downloads.allocated, 0);
    assert.equal(downloads.active.size, 0);
    assert.equal(downloads.rawResponseHandlers.size, 0);
    assert.equal(f.link.requests.size, 0);
    if (problem === 'unfinished pair') {
      const cancelled = () => f.hostMessages.some(m => m.type === 'stream.cancel' && m.stream === 6);
      for (let i = 0; i < 100 && !cancelled(); i++) await new Promise(r => setTimeout(r, 5));
      assert.ok(cancelled());
    }
  });
}

test('host.renamed updates host name and notifies onConnected', async (t) => {
  const f = await createConnectedFixture(t);
  await f.sendJson({ type: 'host.renamed', name: 'MacBook Pro M4' });
  for (let i = 0; i < 100 && f.connectedEvents.length < 2; i++) await new Promise(r => setTimeout(r, 5));
  assert.equal(f.connectedEvents.length, 2);
  assert.equal(f.connectedEvents[1].host.name, 'MacBook Pro M4');
  assert.equal(f.link.host.name, 'MacBook Pro M4');
});
