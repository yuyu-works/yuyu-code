import test from 'node:test';
import assert from 'node:assert/strict';
import { gzipSync, gunzipSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import * as kit from '../main/ets/index.ts';
import * as relay from '../main/ets/protocol/RelayPin.ts';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import {
  asrHeaders, asrFrame, decodeAsr, asrFailure, asrConfiguration, maskVoiceSecret,
  normalizeVoiceCredentials, defaultPolish, asrTestAudio,
} from '../main/ets/voice/VolcengineAsrProtocol.ts';

const gzip = {
  deflate: async data => gzipSync(data),
  inflate: async (data, maxOutputLength) => gunzipSync(data, { maxOutputLength }),
};
const key = { legacy: false, apiKey: '  fake-key  ', resourceId: ' ', appId: '', accessToken: 'obsolete' };

test('headers contain only active credentials, with fresh IDs and a default resource', () => {
  const first = asrHeaders(key, randomUUID);
  assert.equal(first['X-Api-Key'], 'fake-key');
  assert.equal(first['X-Api-Sequence'], '-1');
  assert.equal(first['X-Api-Resource-Id'], 'volc.seedasr.sauc.duration');
  assert.equal(first['X-Api-Access-Key'], undefined);
  const other = asrHeaders({ ...key, legacy: true, appId: '123', accessToken: 'token' }, randomUUID);
  assert.equal(other['X-Api-Key'], undefined);
  assert.equal(other['X-Api-App-Key'], '123');
  assert.equal(other['X-Api-Access-Key'], 'token');
  assert.notEqual(first['X-Api-Connect-Id'], other['X-Api-Connect-Id']);
  assert.notEqual(first['X-Api-Request-Id'], first['X-Api-Connect-Id']);
  assert.equal(normalizeVoiceCredentials(key).accessToken, '');
  for (const apiKey of ['', 'key\r\nX-Test: value', 'abc def', '音']) {
    assert.throws(() => asrHeaders({ ...key, apiKey }, randomUUID), /credentials/);
  }
  assert.equal(maskVoiceSecret('fake-key'), '••••••-key');
  assert.equal(maskVoiceSecret('abc'), '••••');
});

test('gzip configuration, audio and the empty end packet match the mobile wire format', async () => {
  const pcm = asrTestAudio();
  assert.equal(pcm.length, 19200);
  for (const n of [1, 2, 3, 4, -5]) {
    const payload = n === 1 ? asrConfiguration(defaultPolish()) : pcm.slice((Math.abs(n) - 2) * 6400, (Math.abs(n) - 1) * 6400);
    const frame = Buffer.from(await asrFrame(gzip, n, payload));
    assert.equal(frame.readInt32BE(), n === 1 ? 0x11111100 : n < 0 ? 0x11230100 : 0x11210100);
    assert.equal(frame.readInt32BE(4), n);
    assert.equal(frame.readInt32BE(8), frame.length - 12);
    const body = gunzipSync(frame.subarray(12));
    if (n !== 1) {
      assert.equal(body.length, n < 0 ? 0 : 6400);
      assert.equal(body.some(x => x !== 0), n > 0);
    } else {
      const { audio, request } = JSON.parse(body);
      assert.deepEqual(audio, { format: 'pcm', codec: 'raw', rate: 16000, bits: 16, channel: 1 });
      for (const flag of ['enable_punc', 'enable_itn', 'enable_ddc', 'enable_nonstream']) assert.equal(request[flag], true);
      assert.equal(request.result_type, 'full');
      assert.equal(body.includes('fake-key'), false);
    }
  }
});

function reply(json, header = 0x11931100, sequence = -2) {
  const body = Buffer.from(typeof json === 'string' ? json : JSON.stringify(json));
  const payload = header & 0x100 ? gzipSync(body) : body;
  const frame = Buffer.alloc(12 + payload.length);
  frame.writeInt32BE(header);
  frame.writeInt32BE(sequence, 4);
  frame.writeInt32BE(payload.length, 8);
  payload.copy(frame, 12);
  return frame;
}

test('partial and final revisions, including an array result', async () => {
  assert.deepEqual(await decodeAsr(gzip, reply({ result: { text: 'hello' } }, 0x11911000, 2)),
    { text: 'hello', isFinal: false });
  assert.deepEqual(await decodeAsr(gzip, reply({ result: [{ text: '最终结果' }] })),
    { text: '最终结果', isFinal: true });
});

test('overload, auth, quota, timeout, rejected audio and binary errors never echo input', async () => {
  for (const [code, kind] of [[55000031, 'server'], [45000081, 'network'], [429, 'quota'], [401, 'credentials']]) {
    assert.equal(asrFailure(code), kind);
  }
  for (const [frame, kind] of [
    [reply('quota exceeded for fake-key', 0x11f01000, 45000001), 'quota'],
    [reply({ code: 45000002, message: 'empty audio' }), 'audio'],
    [reply({ status_code: 45000081, message: 'fake-key' }), 'network'],
    [reply({ error: 'invalid key fake-key' }), 'credentials'],
  ]) {
    await assert.rejects(decodeAsr(gzip, frame), error => error.message === kind && !error.stack.includes('fake-key'));
  }
});

test('reject broken headers, lengths, truncated gzip, invalid JSON and oversized input or expansion', async () => {
  const sound = reply({ result: { text: 'ok' } });
  const wrongSize = Buffer.from(sound);
  wrongSize.writeUInt32BE(0xffffffff, 8);
  const corrupt = Buffer.from(sound);
  corrupt[corrupt.length - 5] ^= 1;
  for (const frame of [wrongSize, new Uint8Array(0), sound.subarray(0, 9), sound.subarray(0, -1), corrupt,
    reply('invalid fake-key'), reply({}), reply({ result: { text: 4 } }), reply(null),
    reply({}, 0x21931100), reply({}, 0x11931300), new Uint8Array(1048577),
    reply({ result: { text: 'x'.repeat(1048577) } })]) {
    await assert.rejects(decodeAsr(gzip, frame), error => error.message === 'server');
  }
});

function socketFixture(status, matches = true) {
  const sent = [], connections = [], logs = [];
  const handlers = {};
  const tls = {
    bind() {}, on: (name, fn) => { handlers[name] = fn; }, off() {}, close() {},
    connect: options => connections.push(options),
    getRemoteCertificate: () => ({ data: new Uint8Array(1) }),
    send(raw) {
      sent.push(Buffer.from(raw));
      if (sent.length !== 1) return;
      const nonce = /Sec-WebSocket-Key: (\S+)/.exec(sent[0].toString())[1];
      const accept = createHash('sha1').update(nonce + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
      const headers = status === 101 ? 'Upgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + accept :
        'Location: https://other.invalid/\r\nX-Api-Message: fake-key' +
        ([401, 429].includes(status) ? '\r\nX-Api-Status-Code: 45000001' : '');
      handlers.message({ message: new TextEncoder().encode('HTTP/1.1 ' + status + ' Result\r\n' + headers + '\r\n\r\n').buffer });
    },
  };
  const deps = {
    ...kit, ...relay, currentCryptoPrimitives: () => ({ randomBytes }),
    hilog: { warn: (...args) => logs.push(args) },
    socket: { constructTLSSocketInstance: () => tls, Protocol: { TLSv12: '1.2', TLSv13: '1.3' } },
    util: { generateRandomUUID: randomUUID, Base64Helper: class { encodeToStringSync(bytes) { return Buffer.from(bytes).toString('base64'); } } },
    cryptoFramework: { createMd: () => {
      const hash = createHash('sha1');
      return { update: ({ data }) => hash.update(data), digest: () => ({ data: hash.digest() }) };
    } },
    inspectCertificateDer: async () => ({}), certificateMatchesHostname: (_, host) => matches && host === 'openspeech.bytedance.com',
  };
  function load(path, names) {
    const code = readFileSync(new URL('../main/ets/' + path, import.meta.url), 'utf8')
      .replace(/^import [\s\S]*?;$/gm, '').replace(/^export /gm, '');
    return new Function(...Object.keys(deps), stripTypeScriptTypes(code) + '\nreturn { ' + names + ' };')(...Object.values(deps));
  }
  Object.assign(deps, load('transport/HarmonyTransport.ets', 'PinnedSocket, readFrame, writeFrame'));
  const { HarmonyAsrSocket } = load('voice/HarmonyAsrSocket.ets', 'HarmonyAsrSocket');
  return { socket: new HarmonyAsrSocket(), sent, connections, logs, handlers };
}

test('the TLS upgrade cannot redirect, bypass certificate checks or send after losing consent', async () => {
  for (const [status, expected] of [[301, 'server'], [401, 'credentials'], [429, 'quota'], [503, 'server'], [101, '']]) {
    const { socket, sent, connections, logs } = socketFixture(status);
    const open = socket.connect(key, () => true);
    if (expected) await assert.rejects(open, error => error.message === expected);
    else await open;
    assert.equal(connections.length, 1);
    assert.equal(connections[0].skipRemoteValidation, false);
    assert.equal(connections[0].address.address, 'openspeech.bytedance.com');
    assert.equal(connections[0].address.port, 443);
    assert.equal(sent.length, 1);
    assert.match(sent[0].toString(), /^GET \/api\/v3\/sauc\/bigmodel_async HTTP\/1\.1\r\nHost: openspeech\.bytedance\.com\r\n/);
    assert.match(sent[0].toString(), /X-Api-Key: fake-key\r\n/);
    assert.equal(JSON.stringify(logs).includes('fake-key'), false);
    socket.close();
  }
  for (const matches of [false, true]) {
    const { socket, sent } = socketFixture(101, matches);
    await assert.rejects(socket.connect(key, () => !matches));
    assert.equal(sent.length, 0);
    socket.close();
  }
});

test('read fragmented messages, reject oversized frames and recheck queued writes at the TLS socket', async () => {
  const { socket, sent, handlers } = socketFixture(101);
  await socket.connect(key, () => true);
  const receive = (...bytes) => handlers.message({ message: Uint8Array.from(bytes).buffer });
  const read = socket.read();
  receive(0x02, 2, 1);
  receive(2, 0x80, 1, 3);
  assert.deepEqual(await read, Uint8Array.of(1, 2, 3));
  let allowed = true;
  const pending = socket.send(Uint8Array.of(1), () => allowed);
  allowed = false;
  await assert.rejects(pending);
  assert.equal(sent.length, 1);
  receive(0x82, 127, 0, 0, 0, 0, 0, 16, 0, 1);
  await assert.rejects(socket.read());
  socket.close();
});
