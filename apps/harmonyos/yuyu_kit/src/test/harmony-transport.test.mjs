// Regression tests for HarmonyTransport.ets socket/WebSocket/TLS failure and teardown paths.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import {
  CancelController,
  HostClosedError,
  RELAY_URL,
  connectMessage,
  connectSocketPath,
  dialRelays,
  literalAddress,
  relayRefusal,
  relaySocketUrl,
  trustedRelay,
} from '../main/ets/index.ts';

const transportSource = stripTypeScriptTypes(
  readFileSync(new URL('../main/ets/transport/HarmonyTransport.ets', import.meta.url), 'utf8')
    .replace(/^import .*;\r?\n/gm, '')
    .replace(/^export /gm, ''),
);

const TEST_HOST_ID = 'aaaaaaaaaaaaaaaaaaaaaaaaaa';

function makeRelayDialer(ws, warnings = []) {
  const create = new Function(
    'webSocket', 'HostClosedError', 'connectSocketPath', 'connectMessage',
    'relayRefusal', 'relaySocketUrl', 'RELAY_URL', 'trustedRelay', 'hilog',
    transportSource + '\nreturn new HarmonyTransportDialer();',
  );
  return create(
    { createWebSocket: () => ws },
    HostClosedError,
    connectSocketPath,
    connectMessage,
    relayRefusal,
    relaySocketUrl,
    RELAY_URL,
    trustedRelay,
    {
      info() {},
      warn(_domain, _tag, fmt, ...args) { warnings.push({ fmt, args }); },
    },
  );
}

function makeDirectDialer(tcp, { getAddressesByName = async () => [], warnings = [] } = {}) {
  const create = new Function(
    'socket', 'connection', 'literalAddress', 'hilog',
    transportSource + '\nreturn new HarmonyTransportDialer();',
  );
  return create(
    { constructTCPSocketInstance: () => tcp },
    { getAddressesByName },
    literalAddress,
    {
      info() {},
      warn(_domain, _tag, fmt, ...args) { warnings.push({ fmt, args }); },
    },
  );
}

function makePinnedEnv(tls, { getAddressesByName = async () => [], warnings = [] } = {}) {
  const create = new Function(
    'socket', 'connection', 'literalAddress', 'hilog', 'concatBytes',
    transportSource + '\nreturn { PinnedSocket, PinnedRelayTransport };',
  );
  return create(
    { constructTLSSocketInstance: () => tls, Protocol: { TLSv12: 'TLSv1.2', TLSv13: 'TLSv1.3' } },
    { getAddressesByName },
    literalAddress,
    {
      info() {},
      warn(_domain, _tag, fmt, ...args) { warnings.push({ fmt, args }); },
    },
    parts => Uint8Array.from(Buffer.concat(parts)),
  );
}

test('HarmonyRelayTransport falls back to 1006 when close callback delivers undefined CloseResult', async () => {
  // 1. Pre-open close with (err, undefined): rejects as unreachable (generic Error) without calling ws.close().
  const preListeners = new Map();
  const preDetached = [];
  let preCloseCalls = 0;
  const preWs = {
    on(event, fn) { preListeners.set(event, fn); },
    off(event) { preDetached.push(event); },
    async connect() { return true; },
    async send() { return true; },
    close() { preCloseCalls++; },
  };
  const preDialer = makeRelayDialer(preWs);
  const preJoining = preDialer.dialRelay(RELAY_URL, TEST_HOST_ID, 'tok');
  preListeners.get('close')({ code: 2302999, message: 'connect failed' }, undefined);
  await assert.rejects(preJoining, error => !(error instanceof HostClosedError) && /1006/.test(error.message));
  assert.equal(preCloseCalls, 0);
  assert.deepEqual(preDetached.sort(), ['close', 'error', 'message', 'open']);

  // 2. Post-open close with (err, undefined) before joined: degrades to HostClosedError('offline').
  const openListeners = new Map();
  let openCloseCalls = 0;
  const openWs = {
    on(event, fn) { openListeners.set(event, fn); },
    off() {},
    async connect() { return true; },
    async send() { return true; },
    close() { openCloseCalls++; },
  };
  const openJoining = makeRelayDialer(openWs).dialRelay(RELAY_URL, TEST_HOST_ID, 'tok');
  openListeners.get('open')(null, {});
  openListeners.get('close')({ code: 2302999, message: 'abrupt close' }, undefined);
  await assert.rejects(openJoining, error => error instanceof HostClosedError && error.reason === 'offline');
  assert.equal(openCloseCalls, 0);

  // 3. Post-join close with (err, undefined): reports 1006 to onClose and skips redundant ws.close().
  const joinedListeners = new Map();
  const joinedDetached = [];
  let joinedCloseCalls = 0;
  const joinedWs = {
    on(event, fn) { joinedListeners.set(event, fn); },
    off(event) { joinedDetached.push(event); },
    async connect() { return true; },
    async send() { return true; },
    close() { joinedCloseCalls++; },
  };
  const joinedPromise = makeRelayDialer(joinedWs).dialRelay(RELAY_URL, TEST_HOST_ID, 'tok');
  joinedListeners.get('open')(null, {});
  joinedListeners.get('message')(null, '{"type":"joined"}');
  const transport = await joinedPromise;
  const closeCodes = [];
  transport.onClose(code => closeCodes.push(code));
  joinedListeners.get('close')({ code: 2302999 }, undefined);
  transport.close();
  assert.deepEqual(closeCodes, [1006]);
  assert.equal(joinedCloseCalls, 0);
  assert.deepEqual(joinedDetached.sort(), ['close', 'error', 'message', 'open']);
});

test('HarmonyRelayTransport avoids ws.close() when unopened and catches throwing or repeated close()', async () => {
  // Cancel before open: detaches listeners and never invokes ws.close().
  const cancelDetached = [];
  let cancelCloseCalls = 0;
  const cancelWs = {
    on() {},
    off(event) { cancelDetached.push(event); },
    connect() { return new Promise(() => {}); },
    close() { cancelCloseCalls++; },
  };
  const controller = new CancelController();
  const cancelledJoin = makeRelayDialer(cancelWs).dialRelay(
    RELAY_URL, TEST_HOST_ID, 'tok', undefined, undefined, { signal: controller.signal },
  );
  controller.abort();
  await assert.rejects(cancelledJoin, /cancelled/i);
  assert.equal(cancelCloseCalls, 0);
  assert.deepEqual(cancelDetached.sort(), ['close', 'error', 'message', 'open']);

  // Synchronous throw from ws.connect(): fails cleanly without calling ws.close().
  let syncCloseCalls = 0;
  const syncThrowWs = {
    on() {},
    off() {},
    connect() { throw Object.assign(new Error('invalid url'), { code: 2302001 }); },
    close() { syncCloseCalls++; },
  };
  await assert.rejects(makeRelayDialer(syncThrowWs).dialRelay(RELAY_URL, TEST_HOST_ID, 'tok'), /Relay connection failed/);
  assert.equal(syncCloseCalls, 0);

  // Opened socket whose ws.close() throws synchronously: caught and strictly idempotent across repeat close().
  const openListeners = new Map();
  const openDetached = [];
  const warnings = [];
  let throwingCloseCalls = 0;
  const throwingWs = {
    on(event, fn) { openListeners.set(event, fn); },
    off(event) { openDetached.push(event); },
    async connect() { return true; },
    async send() { return true; },
    close() {
      throwingCloseCalls++;
      throw Object.assign(new Error('native close failed'), { code: 2302999 });
    },
  };
  const joined = makeRelayDialer(throwingWs, warnings).dialRelay(RELAY_URL, TEST_HOST_ID, 'tok');
  openListeners.get('open')(null, {});
  openListeners.get('message')(null, '{"type":"joined"}');
  const transport = await joined;
  assert.doesNotThrow(() => transport.close());
  assert.doesNotThrow(() => transport.close(1000, 'repeat'));
  assert.equal(throwingCloseCalls, 1);
  assert.deepEqual(openDetached.sort(), ['close', 'error', 'message', 'open']);
  assert.equal(warnings.length, 1);

  // Async error passed to ws.close callback: logged safely and idempotent.
  const cbListeners = new Map();
  const cbWarnings = [];
  let cbCloseCalls = 0;
  const cbWs = {
    on(event, fn) { cbListeners.set(event, fn); },
    off() {},
    async connect() { return true; },
    async send() { return true; },
    close(_opts, cb) {
      cbCloseCalls++;
      cb({ code: 2302999, message: 'already closed' });
    },
  };
  const cbJoined = makeRelayDialer(cbWs, cbWarnings).dialRelay(RELAY_URL, TEST_HOST_ID, 'tok');
  cbListeners.get('open')(null, {});
  cbListeners.get('message')(null, '{"type":"joined"}');
  const cbTransport = await cbJoined;
  assert.doesNotThrow(() => cbTransport.close());
  assert.doesNotThrow(() => cbTransport.close());
  assert.equal(cbCloseCalls, 1);
  assert.equal(cbWarnings.length, 1);

  // Cancel after open (before joined): detaches listeners and invokes ws.close() once.
  const afterOpenListeners = new Map();
  const afterOpenDetached = [];
  let afterOpenCloseCalls = 0;
  const afterOpenWs = {
    on(event, fn) { afterOpenListeners.set(event, fn); },
    off(event) { afterOpenDetached.push(event); },
    async connect() { return true; },
    async send() { return true; },
    close(_opts, cb) { afterOpenCloseCalls++; cb?.(null); },
  };
  const afterOpenCtrl = new CancelController();
  const afterOpenJoin = makeRelayDialer(afterOpenWs).dialRelay(
    RELAY_URL, TEST_HOST_ID, 'tok', undefined, undefined, { signal: afterOpenCtrl.signal },
  );
  afterOpenListeners.get('open')(null, {});
  afterOpenCtrl.abort();
  await assert.rejects(afterOpenJoin, /cancelled/i);
  assert.equal(afterOpenCloseCalls, 1);
  assert.deepEqual(afterOpenDetached.sort(), ['close', 'error', 'message', 'open']);
});

test('dialRelays degrades gracefully to unreachable or offline when HarmonyRelayTransport receives undefined CloseResult', async () => {
  const unreachableResult = await dialRelays({
    endpoints: [{ origin: RELAY_URL, pin: null, sendsToken: true }],
    timeoutMs: 1000,
    open: (_endpoint, signal) => {
      const listeners = new Map();
      const ws = {
        on(event, fn) { listeners.set(event, fn); },
        off() {},
        async connect() {
          queueMicrotask(() => listeners.get('close')?.({ code: 2302999 }, undefined));
          return true;
        },
        close() { assert.fail('ws.close should not be called on unopened closed socket'); },
      };
      return makeRelayDialer(ws).dialRelay(RELAY_URL, TEST_HOST_ID, 'tok', undefined, undefined, { signal });
    },
  });
  assert.deepEqual(unreachableResult, { kind: 'unreachable' });

  const offlineResult = await dialRelays({
    endpoints: [{ origin: RELAY_URL, pin: null, sendsToken: true }],
    timeoutMs: 1000,
    open: (_endpoint, signal) => {
      const listeners = new Map();
      const ws = {
        on(event, fn) { listeners.set(event, fn); },
        off() {},
        async connect() {
          queueMicrotask(() => {
            listeners.get('open')?.(null, {});
            listeners.get('close')?.({ code: 2302999 }, undefined);
          });
          return true;
        },
        async send() { return true; },
        close() { assert.fail('ws.close should not be called after close event'); },
      };
      return makeRelayDialer(ws).dialRelay(RELAY_URL, TEST_HOST_ID, 'tok', undefined, undefined, { signal });
    },
  });
  assert.deepEqual(offlineResult, { kind: 'offline' });
});

test('dialDirect binds before registering TCP listeners and detaches off() before idempotent close()', async () => {
  const events = [];
  const listeners = new Map();
  let closeCalls = 0;
  const tcp = {
    async bind(addr) { events.push(`bind:${addr.address}:${addr.family}:${addr.port}`); },
    on(event, fn) {
      events.push(`on:${event}`);
      listeners.set(event, fn);
    },
    off(event) {
      events.push(`off:${event}`);
      listeners.delete(event);
    },
    async connect(opts) { events.push(`connect:${opts.address.address}:${opts.address.port}`); },
    async setExtraOptions() { events.push('setExtraOptions'); },
    async send() {},
    close(cb) {
      closeCalls++;
      events.push('close');
      cb?.(null);
    },
  };

  const transport = await makeDirectDialer(tcp).dialDirect('192.168.1.10', 7443);
  assert.deepEqual(events, [
    'bind:0.0.0.0:1:0',
    'on:message',
    'on:close',
    'on:error',
    'connect:192.168.1.10:7443',
    'setExtraOptions',
  ]);

  const received = [];
  transport.onFrame(frame => received.push([...frame]));
  listeners.get('message')({ message: Uint8Array.of(0, 2, 0xca, 0xfe).buffer });
  assert.deepEqual(received, [[0xca, 0xfe]]);

  events.length = 0;
  transport.close();
  transport.close();
  assert.equal(closeCalls, 1);
  assert.deepEqual(events, ['off:message', 'off:close', 'off:error', 'close']);

  // IPv6 literal binds to :: with family 2 before attaching listeners.
  const v6Events = [];
  const v6Tcp = {
    async bind(addr) { v6Events.push(`bind:${addr.address}:${addr.family}:${addr.port}`); },
    on(event) { v6Events.push(`on:${event}`); },
    off(event) { v6Events.push(`off:${event}`); },
    async connect(opts) { v6Events.push(`connect:${opts.address.address}:${opts.address.family}`); },
    async setExtraOptions() {},
    close(cb) { cb?.(null); },
  };
  await makeDirectDialer(v6Tcp).dialDirect('[fe80::1]', 7443);
  assert.deepEqual(v6Events.slice(0, 5), [
    'bind::::2:0',
    'on:message',
    'on:close',
    'on:error',
    'connect:fe80::1:2',
  ]);
});

test('dialDirect cleans up safely without double-close on connect error, cancel, DNS failure, and throwing close()', async () => {
  // 1. Connect failure with throwing off() and throwing close(): rejects cleanly with single close attempt.
  const failEvents = [];
  const failWarnings = [];
  let failCloseCalls = 0;
  const failTcp = {
    async bind() { failEvents.push('bind'); },
    on(event) { failEvents.push(`on:${event}`); },
    off(event) {
      failEvents.push(`off:${event}`);
      if (event === 'message') throw new Error('off failed');
    },
    async connect() {
      failEvents.push('connect');
      throw Object.assign(new Error('ECONNREFUSED'), { code: 2301111 });
    },
    close() {
      failCloseCalls++;
      failEvents.push('close');
      throw Object.assign(new Error('EBADF'), { code: 2301009 });
    },
  };
  await assert.rejects(
    makeDirectDialer(failTcp, { warnings: failWarnings }).dialDirect('10.0.0.5', 7443),
    /Direct connection failed/,
  );
  assert.equal(failCloseCalls, 1);
  assert.deepEqual(failEvents, [
    'bind', 'on:message', 'on:close', 'on:error', 'connect',
    'off:message', 'off:close', 'off:error', 'close',
  ]);
  assert.equal(failWarnings.length, 1);

  // 2. Cancel during pending connect(): closes once on cancel, catch does not double-close.
  let rejectConnect;
  let cancelCloseCalls = 0;
  const cancelOffs = [];
  const cancelTcp = {
    async bind() {},
    on() {},
    off(event) { cancelOffs.push(event); },
    connect() {
      return new Promise((_resolve, reject) => { rejectConnect = reject; });
    },
    close(cb) {
      cancelCloseCalls++;
      rejectConnect?.(new Error('aborted'));
      cb?.(null);
    },
  };
  const cancelCtrl = new CancelController();
  const pendingDial = makeDirectDialer(cancelTcp).dialDirect('10.0.0.6', 7443, { signal: cancelCtrl.signal });
  await Promise.resolve();
  await Promise.resolve();
  cancelCtrl.abort();
  await assert.rejects(pendingDial, /Direct connection cancelled/);
  assert.equal(cancelCloseCalls, 1);
  assert.deepEqual(cancelOffs, ['message', 'close', 'error']);

  // 3. Cancel while bind() is in flight: closes the newly bound socket once without attaching listeners.
  let resolveBind;
  let bindCancelCloseCalls = 0;
  let bindCancelOnCalls = 0;
  const bindCancelTcp = {
    bind() {
      return new Promise(resolve => { resolveBind = resolve; });
    },
    on() { bindCancelOnCalls++; },
    off() {},
    connect() { assert.fail('connect must not run after cancel during bind'); },
    close(cb) {
      bindCancelCloseCalls++;
      cb?.(null);
    },
  };
  const bindCtrl = new CancelController();
  const bindDial = makeDirectDialer(bindCancelTcp).dialDirect('10.0.0.7', 7443, { signal: bindCtrl.signal });
  await Promise.resolve();
  bindCtrl.abort();
  assert.equal(bindCancelCloseCalls, 0);
  resolveBind();
  await assert.rejects(bindDial, /Direct connection cancelled/);
  assert.equal(bindCancelOnCalls, 0);
  assert.equal(bindCancelCloseCalls, 1);

  // 4. DNS failure: never calls bind, on, off, or close on the unbound TCPSocket.
  const dnsOps = [];
  const dnsTcp = {
    bind() { dnsOps.push('bind'); },
    on() { dnsOps.push('on'); },
    off() { dnsOps.push('off'); },
    connect() { dnsOps.push('connect'); },
    close() { dnsOps.push('close'); },
  };
  await assert.rejects(
    makeDirectDialer(dnsTcp, {
      getAddressesByName: async () => { throw new Error('ENOTFOUND'); },
    }).dialDirect('offline-host.local', 7443),
    /Direct connection failed/,
  );
  assert.deepEqual(dnsOps, []);
});

test('PinnedSocket.close() is exception-safe, detaches listeners, and is idempotent', async () => {
  const warnings = [];
  const ops = [];
  let closeCalls = 0;
  const tls = {
    async bind() { ops.push('bind'); },
    on(event) { ops.push(`on:${event}`); },
    off(event) {
      ops.push(`off:${event}`);
      if (event === 'close') throw new Error('off close failed');
    },
    async connect() { throw new Error('unreachable'); },
    close() {
      closeCalls++;
      ops.push('close');
      throw Object.assign(new Error('SSL is null'), { code: 2303501 });
    },
  };
  const { PinnedSocket } = makePinnedEnv(tls, { warnings });
  const sock = new PinnedSocket();
  await assert.rejects(
    sock.connect({ host: '127.0.0.1', port: 443, hostHeader: '127.0.0.1:443' }, 'pin', 500),
    /unreachable/,
  );
  const pendingRead = sock.read();
  assert.doesNotThrow(() => sock.close());
  assert.doesNotThrow(() => sock.close());
  assert.equal((await pendingRead).length, 0);
  assert.equal(closeCalls, 1);
  assert.deepEqual(ops, ['bind', 'on:message', 'on:close', 'on:error', 'off:message', 'off:close', 'off:error', 'close']);
  assert.equal(warnings.length, 1);

  // withDeadline still rejects cleanly when signal aborts and tls.close() throws synchronously.
  let deadlineCloseCalls = 0;
  const deadlineTls = {
    close() {
      deadlineCloseCalls++;
      throw Object.assign(new Error('SSL is null'), { code: 2303501 });
    },
  };
  const { PinnedSocket: DeadlinePinnedSocket } = makePinnedEnv(deadlineTls, { warnings: [] });
  const deadlineSock = new DeadlinePinnedSocket();
  const cancel = new CancelController();
  const raced = deadlineSock.withDeadline(5000, () => new Promise(() => {}), cancel.signal);
  cancel.abort();
  await assert.rejects(raced, /pinned relay cancelled/);
  assert.equal(deadlineCloseCalls, 1);

  // Async error passed to tls.close callback is logged safely without throwing.
  const cbWarnings = [];
  let cbCloseCalls = 0;
  const cbTls = {
    close(cb) {
      cbCloseCalls++;
      cb({ code: 2303506, message: 'Failed to close TLS' });
    },
  };
  const { PinnedSocket: CbPinnedSocket } = makePinnedEnv(cbTls, { warnings: cbWarnings });
  const cbSock = new CbPinnedSocket();
  assert.doesNotThrow(() => cbSock.close());
  assert.doesNotThrow(() => cbSock.close());
  assert.equal(cbCloseCalls, 1);
  assert.equal(cbWarnings.length, 1);

  // PinnedRelayTransport.close() is idempotent and shields against broken stream writes.
  let streamWrites = 0;
  let streamCloses = 0;
  const fakeStream = {
    async write() {
      streamWrites++;
      throw new Error('broken stream');
    },
    close() { streamCloses++; },
  };
  const makePinnedTransport = new Function(
    'currentCryptoPrimitives', 'concatBytes', 'stream',
    transportSource + '\nreturn new PinnedRelayTransport(stream, {});',
  );
  const pinnedTransport = makePinnedTransport(
    () => ({ randomBytes: n => new Uint8Array(n) }),
    parts => Uint8Array.from(Buffer.concat(parts)),
    fakeStream,
  );
  assert.doesNotThrow(() => pinnedTransport.close(1000));
  assert.doesNotThrow(() => pinnedTransport.close(1000));
  assert.equal(streamWrites, 1);
  assert.equal(streamCloses, 1);
});
