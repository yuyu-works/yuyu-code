// Tests for RelayPin.ts: DER SPKI extraction against a real X.509 certificate (reference pin
// computed with python's hashlib over the same extraction), pinned-target parsing, the HTTP/1.1
// head parser, and pin validity.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import {
  buildPinnedGetRequest, certificateMatchesPin, certificatePin, decodeChunkedBody, isValidPin, isWebSocketUpgrade,
  literalAddress, parsePinnedHttpHead, parsePinnedHttpResponseHead, pinnedTarget, subjectPublicKeyInfo,
} from '../main/ets/protocol/RelayPin.ts';
import { utf8Decode, utf8Encode } from '../main/ets/crypto/BaseEncoding.ts';

const transportSource = stripTypeScriptTypes(
  readFileSync(new URL('../main/ets/transport/HarmonyTransport.ets', import.meta.url), 'utf8')
    .replace(/^import .*;\r?\n/gm, '').replace(/^export /gm, ''),
);

// A self-signed RSA certificate (CN=pin-test) generated with openssl for this test only.
const CERT_DER_B64 =
  'MIIDBzCCAe+gAwIBAgIUHrah304rEO9GFNpiOc05QoFTDMIwDQYJKoZIhvcNAQELBQAwEzERMA8GA1UEAwwIcGluLXRlc3QwHhcNMjYxMjAxMDQ1OTE2WhcNMjYxMjAyMDQ1OTE2WjATMREwDwYDVQQDDAhwaW4tdGVzdDCCASIwDQYJKoZIhvcNAQEBBQADggEPADCCAQoCggEBAIwON2gj5pl18Q4BvpIkIioSqqxNhaO+vC5NtNLIOWWH7H4e2+f4hm9jnEb2S9QVXAh8YD5S7JaH4steyg7253vg0NVujBCb3YWVH3jHezNnvVpLG+caTJqs4Md/KKeRLhR/J2cPOjbAX6r3kvnvA7t1ExrA4h3h5NDpp9YedDKkWVTQaa1JE2ReSgeeJiQaZeuDz1pV/aYAM8k3CxWeLsinjRif7Z2vN/wK8A5cQNubmiP/mOS0fHxmw+1YFLI2j0yxOhoG2l5FgocMFKaBHUCGdWjOm7bJTA7kJcoXXF8N7vE/ZmilCCU8uWGqh6057/i06p+DawAW0Nd/d3qkRzECAwEAAaNTMFEwHQYDVR0OBBYEFI19GUv02XKjPQL+gEi+MwuldP7hMB8GA1UdIwQYMBaAFI19GUv02XKjPQL+gEi+MwuldP7hMA8GA1UdEwEB/wQFMAMBAf8wDQYJKoZIhvcNAQELBQADggEBABCwZmggQT9FOaDIE7/AIQaqCoKZVRZkkkI4jJ8wplBum15eBNX7ZdApgE/U6qmpA8cyIhjiKrCCGY0lbvqeut2ZnYO+S8SeTYAr7UTmGEHeX2wyWk/3OiXxhfdCxfVX37pU4zmlBiAVHt+AhBtU/oAI9NFty84ENjgo2/9oNAm1E7gm0V659m8/jo/T+c8HmsFw+0DNnm3RL7uwkiOtaD3sLuq541GgW9cpaKQWl9RIaWw/3a9fbYVyYBF8hNnqJoSVTwa5cbB/xOvn0FU9F+lvQkRnQlUvJdqZnl6Y5AvmbUWUAuMcetaE6I4uHDcQ7UZp2uy6fz66+yAnbugVXVU=';
const REFERENCE_PIN = 'c6nJu3xRt612Z0qMAMw5Y_fqe7-69iGxSSpCDRENry4';

function certDer() {
  return new Uint8Array(Buffer.from(CERT_DER_B64, 'base64'));
}

test('subjectPublicKeyInfo extracts the SPKI and certificatePin matches the reference', async () => {
  const der = certDer();
  const spki = subjectPublicKeyInfo(der);
  assert.ok(spki !== null);
  assert.equal(spki[0], 0x30);
  assert.equal(await certificatePin(der), REFERENCE_PIN);
  assert.equal(await certificateMatchesPin(der, REFERENCE_PIN), true);
  assert.equal(await certificateMatchesPin(der, 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'), false);
});

test('subjectPublicKeyInfo refuses truncated or malformed input', () => {
  const der = certDer();
  assert.equal(subjectPublicKeyInfo(der.slice(0, 20)), null);
  assert.equal(subjectPublicKeyInfo(new Uint8Array(0)), null);
  assert.equal(subjectPublicKeyInfo(utf8Encode('not a certificate')), null);
  const broken = der.slice();
  broken[0] = 0x31;
  assert.equal(subjectPublicKeyInfo(broken), null);
});

test('pinnedTarget parses IP literals and named owner-hosted HTTPS origins', () => {
  assert.deepEqual(pinnedTarget('https://47.77.214.74:34945'), {
    host: '47.77.214.74', port: 34945, hostHeader: '47.77.214.74:34945',
  });
  assert.deepEqual(pinnedTarget('https://203.0.113.7'), {
    host: '203.0.113.7', port: 443, hostHeader: '203.0.113.7',
  });
  assert.deepEqual(pinnedTarget('https://[2001:db8::1]:8443'), {
    host: '2001:db8::1', port: 8443, hostHeader: '[2001:db8::1]:8443',
  });
  assert.deepEqual(pinnedTarget('https://relay.example:8443'), {
    host: 'relay.example', port: 8443, hostHeader: 'relay.example:8443',
  });
  assert.equal(pinnedTarget('https://name@relay.example'), null);
  assert.equal(pinnedTarget('http://47.77.214.74:34945'), null);
  assert.equal(pinnedTarget('https://47.77.214.74:0'), null);
  assert.equal(pinnedTarget('https://999.1.1.1'), null);
});

test('parsePinnedHttpHead reads status and consumes lengths', () => {
  const head = utf8Encode('HTTP/1.1 204 No Content\r\nServer: test\r\n\r\n');
  assert.deepEqual(parsePinnedHttpHead(head), { status: 204, bodyLength: 0, bodyStart: head.length });
  const withBody = utf8Encode('HTTP/1.1 200 OK\r\nContent-Length: 5\r\n\r\nhello');
  assert.deepEqual(parsePinnedHttpHead(withBody), { status: 200, bodyLength: 5, bodyStart: withBody.length - 5 });
  const upgrade = utf8Encode('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\n\r\n');
  assert.deepEqual(parsePinnedHttpHead(upgrade), { status: 101, bodyLength: 0, bodyStart: upgrade.length });
  assert.equal(parsePinnedHttpHead(utf8Encode('HTTP/1.1 200 OK\r\nContent-')), null);
  assert.equal(parsePinnedHttpHead(utf8Encode('garbage\r\n\r\n')), null);
});

test('isValidPin accepts base64url SHA-256 only', () => {
  assert.equal(isValidPin(REFERENCE_PIN), true);
  assert.equal(isValidPin('AAAA'), false);
  assert.equal(isValidPin(''), false);
});

test('pinned WebSocket upgrade must acknowledge the challenge and protocol', () => {
  const header = utf8Encode('HTTP/1.1 101 Switching Protocols\r\nUpgrade: WebSocket\r\n' +
    'Connection: keep-alive, Upgrade\r\nSec-WebSocket-Accept: answer\r\n\r\n');
  assert.ok(isWebSocketUpgrade(header, 'answer'));
  assert.equal(isWebSocketUpgrade(header, 'different'), false);
  assert.equal(isWebSocketUpgrade(utf8Encode('HTTP/1.1 101 OK\r\nSec-WebSocket-Accept: answer\r\n\r\n'), 'answer'), false);
});

test('pinned ping binds before listening, verifies before writing, and times a second request', async () => {
  const calls = [];
  const listeners = new Map();
  let bound = false;
  const tls = {
    async bind() { bound = true; },
    on(event, fn) { if (bound) listeners.set(event, fn); },
    async connect() { calls.push('connect'); },
    async getRemoteCertificate() { calls.push('certificate'); return { data: certDer() }; },
    async send(bytes) {
      assert.match(Buffer.from(bytes).toString(), /^GET \/v1\/ping HTTP\/1\.1/);
      calls.push('ping');
      listeners.get('message')({ message: utf8Encode('HTTP/1.1 204 No Content\r\n\r\n').buffer });
    },
    close() { calls.push('close'); },
  };
  const create = new Function('socket', 'hilog', 'pinnedTarget', 'certificateMatchesPin', 'parsePinnedHttpHead',
    'concatBytes', 'systemDateTime', 'literalAddress', 'connection', transportSource + '\nreturn pinnedPing;');
  const ping = create({ constructTLSSocketInstance: () => tls, Protocol: {} }, { info() {} },
    pinnedTarget, certificateMatchesPin, parsePinnedHttpHead, parts => Uint8Array.from(Buffer.concat(parts)),
    { getUptime: () => Math.floor(performance.now()), TimeType: { STARTUP: 0 } }, literalAddress,
    { getAddressesByName: () => new Promise(() => {}) });
  const origin = 'https://127.0.0.1:443';
  const rtt = await ping(origin, REFERENCE_PIN, 500);
  assert.ok(typeof rtt === 'number' && rtt >= 0);
  assert.deepEqual(calls.splice(0), ['connect', 'certificate', 'ping', 'ping', 'close']);
  assert.equal(await ping(origin, 'different', 500), null);
  assert.deepEqual(calls.splice(0), ['connect', 'certificate', 'close']);
  assert.equal(await ping('https://relay.example', REFERENCE_PIN, 10), null);
  assert.deepEqual(calls, ['close']);
});

test('pinned relay enforces message limits as soon as the frame header is available', () => {
  const read = new Function('MAX_RELAY_MESSAGE', transportSource + '\nreturn readFrame;')(65536);
  assert.deepEqual([...read(Uint8Array.of(0x82, 1, 42)).frame.payload], [42]);
  assert.equal(read(Uint8Array.of(0x82, 126, 0)), null);
  assert.throws(() => read(Uint8Array.of(0x82, 127, 0xff, 0, 0, 0, 0, 0, 0, 0)), /too large/);
  assert.throws(() => read(Uint8Array.of(0x82, 127, 0, 0, 0, 0, 0, 1, 0, 1)), /too large/);
});

test('fragmented relay text and a binary frame in the same TLS read preserve their message boundaries', async () => {
  const wire = Uint8Array.of(0x01, 1, 65, 0x8a, 0, 0x80, 1, 66, 0x82, 1, 42);
  const stream = { async read() { return wire; } };
  const makeTransport = new Function('MAX_RELAY_MESSAGE', 'concatBytes', 'stream', transportSource +
    '\nreturn new PinnedRelayTransport(stream, {});');
  const transport = makeTransport(65536, parts => Uint8Array.from(Buffer.concat(parts)), stream);
  const textFrame = await transport.nextMessage();
  assert.equal(textFrame.opcode, 1);
  assert.equal(Buffer.from(textFrame.payload).toString(), 'AB');
  const binaryFrame = await transport.nextMessage();
  assert.equal(binaryFrame.opcode, 2);
  assert.deepEqual([...binaryFrame.payload], [42]);
});

test('socketAddress strips brackets from IPv6 literals', async () => {
  const resolveAddr = new Function('literalAddress', 'connection', transportSource + '\nreturn socketAddress;')(
    literalAddress,
    { getAddressesByName: async () => { throw new Error('should not DNS lookup literal'); } },
  );
  assert.deepEqual(await resolveAddr('[::1]', 7443), { address: '::1', port: 7443, family: 2 });
  assert.deepEqual(await resolveAddr('[2001:db8::7]', 34945), { address: '2001:db8::7', port: 34945, family: 2 });
  assert.deepEqual(await resolveAddr('47.77.214.74', 34945), { address: '47.77.214.74', port: 34945, family: 1 });
});

test('HarmonyRelayTransport preserves 4403 close code after error event and honors CancelSignal', async () => {
  const { CancelController, HostClosedError, connectSocketPath, connectMessage, relayRefusal, relaySocketUrl, RELAY_URL, trustedRelay } =
    await import('../main/ets/index.ts');
  const makeDialer = ws => {
    const create = new Function('webSocket', 'HostClosedError', 'connectSocketPath', 'connectMessage',
      'relayRefusal', 'relaySocketUrl', 'RELAY_URL', 'trustedRelay', 'hilog',
      transportSource + '\nreturn new HarmonyTransportDialer();');
    return create({ createWebSocket: () => ws }, HostClosedError, connectSocketPath, connectMessage,
      relayRefusal, relaySocketUrl, RELAY_URL, trustedRelay, { warn() {}, info() {} });
  };

  // Error right before close(4403) after open must reject with HostClosedError('forbidden'), not generic error.
  const listeners = new Map();
  const detached = [];
  let closedCount = 0;
  const ws = {
    on(event, fn) { listeners.set(event, fn); },
    off(event) { detached.push(event); },
    async connect() { return true; },
    async send() { return true; },
    close(_opts, cb) { closedCount++; cb?.(null); },
  };
  const dialer = makeDialer(ws);
  const joining = dialer.dialRelay(RELAY_URL, 'aaaaaaaaaaaaaaaaaaaaaaaaaa', 'tok');
  listeners.get('open')();
  listeners.get('error')(new Error('peer closed'));
  listeners.get('close')(null, { code: 4403 });
  await assert.rejects(joining, error => error instanceof HostClosedError && error.reason === 'forbidden');

  // Winning transport unsubscribes from CancelSignal so aborting race losers never closes the winner.
  const winListeners = new Map();
  let winClosed = 0;
  const winWs = {
    on(event, fn) { winListeners.set(event, fn); },
    async connect() { return true; },
    async send() { return true; },
    close(_opts, cb) { winClosed++; cb?.(null); },
  };
  const controller = new CancelController();
  const winJoin = makeDialer(winWs).dialRelay(RELAY_URL, 'aaaaaaaaaaaaaaaaaaaaaaaaaa', 'tok', undefined, undefined, {
    signal: controller.signal,
  });
  winListeners.get('open')();
  winListeners.get('message')(null, '{"type":"joined"}');
  await winJoin;
  controller.abort();
  assert.equal(winClosed, 0);
  // Once the close event fires, the native socket is already closed so ws.close() must not be invoked again.
  assert.equal(closedCount, 0);
  assert.deepEqual(detached.sort(), ['close', 'error', 'message', 'open']);
});

test('PinnedSocket serializes concurrent writes in submission order', async () => {
  const order = [];
  let releaseFirst;
  const tls = {
    send(buf) {
      const value = new Uint8Array(buf)[0];
      order.push(`start-${value}`);
      if (value === 1) {
        return new Promise(resolve => {
          releaseFirst = () => { order.push('end-1'); resolve(); };
        });
      }
      order.push(`end-${value}`);
      return Promise.resolve();
    },
    close() {},
  };
  const sock = new Function('socket', transportSource + '\nreturn new PinnedSocket();')({
    constructTLSSocketInstance: () => tls,
  });
  const first = sock.write(Uint8Array.of(1));
  const second = sock.write(Uint8Array.of(2));
  await Promise.resolve();
  assert.deepEqual(order, ['start-1']);
  releaseFirst();
  await Promise.all([first, second]);
  assert.deepEqual(order, ['start-1', 'end-1', 'start-2', 'end-2']);
});

test('parsePinnedHttpResponseHead, decodeChunkedBody, and buildPinnedGetRequest handle framing and reject injection', () => {
  const head = parsePinnedHttpResponseHead(utf8Encode(
    'HTTP/1.1 200 OK\r\nETag: "v1"\r\nTransfer-Encoding: chunked\r\n\r\n5\r\nhello\r\n0\r\n\r\n',
  ));
  assert.notEqual(head, null);
  assert.equal(head.status, 200);
  assert.equal(head.chunked, true);
  assert.equal(head.contentLength, null);
  assert.equal(head.headers.etag, '"v1"');

  const body = decodeChunkedBody(utf8Encode('5\r\nhello\r\n6\r\n world\r\n0\r\n\r\n'), 1024);
  assert.equal(utf8Decode(body), 'hello world');
  assert.equal(decodeChunkedBody(utf8Encode('5\r\nhel'), 1024), null);
  assert.throws(() => decodeChunkedBody(utf8Encode('5\r\nhello\r\n0\r\n\r\n'), 4), /too large/);

  const target = pinnedTarget('https://47.77.214.74:34945');
  const req = utf8Decode(buildPinnedGetRequest(target, '/v1/hosts', {
    Authorization: 'Bearer tok',
    Accept: 'application/json',
  }));
  assert.match(req, /^GET \/v1\/hosts HTTP\/1\.1\r\nHost: 47\.77\.214\.74:34945\r\nConnection: close\r\n/);
  assert.match(req, /Authorization: Bearer tok\r\n/);
  assert.throws(() => buildPinnedGetRequest(target, '/v1/hosts\r\nInjected: 1'), /invalid/);
  assert.throws(() => buildPinnedGetRequest(target, '/v1/hosts', { 'Bad\r\nName': 'x' }), /invalid/);
  assert.throws(() => buildPinnedGetRequest(target, '/v1/hosts', { Accept: 'a\r\nb' }), /invalid/);
});

test('pinnedHttpGet verifies SPKI pin before writing headers and decodes chunked and content-length responses', async () => {
  const calls = [];
  const makeGet = responseText => {
    const listeners = new Map();
    let bound = false;
    const tls = {
      async bind() { bound = true; },
      on(event, fn) { if (bound) listeners.set(event, fn); },
      async connect() { calls.push('connect'); },
      async getRemoteCertificate() { calls.push('certificate'); return { data: certDer() }; },
      async send(bytes) {
        calls.push('send:' + Buffer.from(bytes).toString().split('\r\n')[0]);
        listeners.get('message')({ message: utf8Encode(responseText).buffer });
      },
      close() { calls.push('close'); },
    };
    const create = new Function(
      'socket', 'hilog', 'pinnedTarget', 'isValidPin', 'buildPinnedGetRequest',
      'certificateMatchesPin', 'parsePinnedHttpResponseHead', 'decodeChunkedBody',
      'concatBytes', 'utf8Decode', 'literalAddress', 'connection',
      transportSource + '\nreturn pinnedHttpGet;',
    );
    return create(
      { constructTLSSocketInstance: () => tls, Protocol: {} },
      { info() {}, warn() {} },
      pinnedTarget, isValidPin, buildPinnedGetRequest,
      certificateMatchesPin, parsePinnedHttpResponseHead, decodeChunkedBody,
      parts => Uint8Array.from(Buffer.concat(parts)), utf8Decode, literalAddress,
      { getAddressesByName: async () => { throw new Error('no dns'); } },
    );
  };

  const getFixed = makeGet('HTTP/1.1 200 OK\r\nContent-Length: 12\r\nETag: "r9"\r\n\r\n{"hosts":[]}');
  const res = await getFixed('https://47.77.214.74:34945', '/v1/hosts', REFERENCE_PIN, { Authorization: 'Bearer scoped' }, 500);
  assert.deepEqual(res, { status: 200, body: '{"hosts":[]}', headers: { 'content-length': '12', etag: '"r9"' } });
  assert.deepEqual(calls.splice(0), ['connect', 'certificate', 'send:GET /v1/hosts HTTP/1.1', 'close']);

  const getChunked = makeGet('HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\nc\r\n{"hosts":[]}\r\n0\r\n\r\n');
  const chunkedRes = await getChunked('https://47.77.214.74:34945', '/v1/regions', REFERENCE_PIN, { Accept: 'application/json' }, 500);
  assert.equal(chunkedRes.status, 200);
  assert.equal(chunkedRes.body, '{"hosts":[]}');

  calls.length = 0;
  const wrongPin = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
  assert.equal(await getFixed('https://47.77.214.74:34945', '/v1/hosts', wrongPin, { Authorization: 'Bearer secret' }, 500), null);
  assert.deepEqual(calls, ['connect', 'certificate', 'close']);
});
