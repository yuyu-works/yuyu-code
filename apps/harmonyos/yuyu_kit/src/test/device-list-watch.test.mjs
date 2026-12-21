import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildHarmonyHello,
  COMPUTER_LIVE_FEATURE,
  currentCryptoPrimitives,
  DATA_LANE_FEATURE,
  DEVICE_LIST_WATCH_FEATURE,
  encodeBase64Url,
  EncryptedChannel,
  HostLink,
  IMAGE_REFS_FEATURE,
  MobileDeviceListWatcher,
  NoiseHandshake,
  RELAY_REGIONS_FEATURE,
  RESPONSE_STREAM_FEATURE,
  TOOL_DIGESTS_FEATURE,
  TOOL_OUTPUT_APPEND_FEATURE,
} from '../main/ets/index.ts';

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

test('buildHarmonyHello declares device-list-watch by default and deduplicates extras', () => {
  const base = buildHarmonyHello('0.1.17', 'HarmonyOS 6', { name: 'Phone', model: 'Mate' });
  assert.equal(DEVICE_LIST_WATCH_FEATURE, 'device-list-watch');
  assert.deepEqual(base.features, [
    IMAGE_REFS_FEATURE,
    TOOL_DIGESTS_FEATURE,
    TOOL_OUTPUT_APPEND_FEATURE,
    RESPONSE_STREAM_FEATURE,
    DEVICE_LIST_WATCH_FEATURE,
  ]);

  const withExtras = buildHarmonyHello('0.1.17', 'HarmonyOS 6', undefined, undefined, [
    DEVICE_LIST_WATCH_FEATURE,
    RELAY_REGIONS_FEATURE,
  ]);
  assert.deepEqual(withExtras.features, [
    IMAGE_REFS_FEATURE,
    TOOL_DIGESTS_FEATURE,
    TOOL_OUTPUT_APPEND_FEATURE,
    RESPONSE_STREAM_FEATURE,
    DEVICE_LIST_WATCH_FEATURE,
    RELAY_REGIONS_FEATURE,
  ]);
});

test('HostLink advertises device-list-watch in hello.features during handshake', async (t) => {
  const crypto = currentCryptoPrimitives();
  const hostKey = await crypto.generateX25519KeyPair();
  const deviceKey = await crypto.generateX25519KeyPair();
  const hostId = encodeBase64Url(hostKey.publicKey);
  const hellos = [];
  let connected = false;
  let hostChannel;
  let frameHandler;

  const dialer = {
    async dialDirect() {
      const handshake = await NoiseHandshake.create({ role: 'responder', pattern: 'IK', staticKey: hostKey });
      return {
        onFrame(handler) { frameHandler = handler; },
        onClose() {},
        close() {},
        async send(frame) {
          if (!handshake.finished) {
            await handshake.readMessage(frame);
            const reply = await handshake.writeMessage();
            hostChannel = new EncryptedChannel(await handshake.split(), {
              write(bytes) { frameHandler(bytes); },
              message(msg) {
                if (msg.kind === 'json' && msg.value.type === 'hello') {
                  hellos.push(msg.value);
                  void hostChannel.send({
                    kind: 'json',
                    value: {
                      type: 'welcome',
                      protocol: 4,
                      features: [DEVICE_LIST_WATCH_FEATURE],
                      host: { name: 'Studio Mac', platform: 'darwin', version: '0.1.70' },
                      device: { id: 'dev-1' },
                      addresses: [{ host: '127.0.0.1', port: 9001 }],
                    },
                  });
                }
              },
              end() {},
            });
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
    appVersion: '0.1.17',
    osVersion: 'HarmonyOS 6',
    device: { name: 'Phone', model: 'Mate' },
    features: [RELAY_REGIONS_FEATURE],
  }, {
    onState() {},
    onConnected() { connected = true; },
    onReceive() {},
  });

  t.after(() => link.close());
  link.start({
    id: hostId,
    hostKey: hostId,
    name: 'Studio Mac',
    platform: 'darwin',
    version: '0.1.70',
    route: 'direct',
    addresses: [{ host: '127.0.0.1', port: 9001 }],
  }, deviceKey);

  for (let i = 0; i < 200 && !connected; i++) {
    await new Promise((r) => setTimeout(r, 5));
  }
  assert.equal(connected, true);
  assert.equal(hellos.length, 1);
  assert.ok(hellos[0].features.includes(DEVICE_LIST_WATCH_FEATURE));
  assert.deepEqual(hellos[0].features, [
    IMAGE_REFS_FEATURE,
    TOOL_DIGESTS_FEATURE,
    TOOL_OUTPUT_APPEND_FEATURE,
    RESPONSE_STREAM_FEATURE,
    DEVICE_LIST_WATCH_FEATURE,
    RELAY_REGIONS_FEATURE,
    DATA_LANE_FEATURE,
    COMPUTER_LIVE_FEATURE,
  ]);
});

test('MobileDeviceListWatcher ref-counts overlapping consumers and serializes RPC order', async () => {
  const calls = [];
  const firstWatchStarted = deferred();
  const releaseFirstWatch = deferred();
  let watchCount = 0;

  const watcher = new MobileDeviceListWatcher({
    async watchList() {
      watchCount += 1;
      calls.push('devices.watchList');
      if (watchCount === 1) {
        firstWatchStarted.resolve();
        await releaseFirstWatch.promise;
      }
    },
    async unwatchList() {
      calls.push('devices.unwatchList');
    },
  });

  // Unwatched connection sends nothing.
  watcher.reconnected();
  await watcher.flush();
  assert.deepEqual(calls, []);
  assert.equal(watcher.isWatching(), false);

  // First consumer starts devices.watchList.
  watcher.retain('surfaces-1');
  assert.equal(watcher.isWatching(), true);
  assert.equal(watcher.isRetained('surfaces-1'), true);
  await firstWatchStarted.promise;

  // Duplicate retain and second overlapping consumer send no extra watchList.
  watcher.retain('surfaces-1');
  watcher.retain('settings-1');
  assert.equal(watcher.isRetained('settings-1'), true);

  // Releasing unknown or only one of two consumers does not unwatch.
  watcher.release('unknown-token');
  watcher.release('surfaces-1');
  assert.equal(watcher.isWatching(), true);
  assert.equal(watcher.isRetained('surfaces-1'), false);

  // Releasing the final consumer queues unwatchList strictly after the in-flight watchList finishes.
  watcher.release('settings-1');
  assert.equal(watcher.isWatching(), false);
  assert.deepEqual(calls, ['devices.watchList']);

  releaseFirstWatch.resolve();
  await watcher.flush();
  assert.deepEqual(calls, ['devices.watchList', 'devices.unwatchList']);

  // Redundant release sends nothing.
  watcher.release('settings-1');
  await watcher.flush();
  assert.deepEqual(calls, ['devices.watchList', 'devices.unwatchList']);
});

test('MobileDeviceListWatcher re-sends watchList on devices.restarted and non-resume reconnect, not resume', async () => {
  const calls = [];
  const watcher = new MobileDeviceListWatcher({
    async watchList() { calls.push('devices.watchList'); },
    async unwatchList() { calls.push('devices.unwatchList'); },
  });

  watcher.reconnected();

  // Restart while unwatched sends nothing.
  watcher.onDevicesRestarted();
  await watcher.flush();
  assert.deepEqual(calls, []);

  // Retain while online sends watchList.
  watcher.retain('surfaces-1');
  await watcher.flush();
  assert.deepEqual(calls, ['devices.watchList']);

  // devices.restarted while watching must re-send watchList.
  watcher.onDevicesRestarted();
  await watcher.flush();
  assert.deepEqual(calls, ['devices.watchList', 'devices.watchList']);

  // Resumed connection preserves host watch registration without a redundant RPC.
  watcher.disconnected();
  watcher.resumed();
  await watcher.flush();
  assert.deepEqual(calls, ['devices.watchList', 'devices.watchList']);

  // Fresh non-resume connection starts unwatched on host and must re-send watchList.
  watcher.disconnected();
  watcher.reconnected();
  await watcher.flush();
  assert.deepEqual(calls, ['devices.watchList', 'devices.watchList', 'devices.watchList']);

  // Leaving while offline and then resuming must send unwatchList.
  watcher.disconnected();
  watcher.release('surfaces-1');
  await watcher.flush();
  assert.equal(calls.length, 3);

  watcher.resumed();
  await watcher.flush();
  assert.deepEqual(calls, ['devices.watchList', 'devices.watchList', 'devices.watchList', 'devices.unwatchList']);

  // Retaining while offline and then resuming must send watchList.
  watcher.disconnected();
  watcher.retain('surfaces-2');
  await watcher.flush();
  assert.equal(calls.length, 4);

  watcher.resumed();
  await watcher.flush();
  assert.deepEqual(calls, [
    'devices.watchList',
    'devices.watchList',
    'devices.watchList',
    'devices.unwatchList',
    'devices.watchList',
  ]);

  // Leaving while offline followed by a non-resume reconnect sends nothing.
  watcher.disconnected();
  watcher.release('surfaces-2');
  watcher.reconnected();
  await watcher.flush();
  assert.equal(calls.length, 5);
});

test('MobileDeviceListWatcher retries after transient errors and skips stale queued RPCs after reconnect', async () => {
  let attempts = 0;
  const retryWatcher = new MobileDeviceListWatcher({
    async watchList() {
      attempts += 1;
      if (attempts === 1) throw new Error('unavailable');
    },
    async unwatchList() {},
  });

  retryWatcher.reconnected();
  retryWatcher.retain('surfaces-1');
  await retryWatcher.flush();
  assert.equal(attempts, 1);

  // Prior watchList failed transiently, so resume retries it.
  retryWatcher.disconnected();
  retryWatcher.resumed();
  await retryWatcher.flush();
  assert.equal(attempts, 2);

  // Subsequent resume after success does not retry again.
  retryWatcher.disconnected();
  retryWatcher.resumed();
  await retryWatcher.flush();
  assert.equal(attempts, 2);

  // Stale queued unwatchList invalidated by non-resume reconnect must not fire on the fresh connection.
  const firstStarted = deferred();
  const releaseFirst = deferred();
  const staleCalls = [];
  const staleWatcher = new MobileDeviceListWatcher({
    async watchList() {
      staleCalls.push('devices.watchList');
      firstStarted.resolve();
      await releaseFirst.promise;
      throw new Error('disconnected');
    },
    async unwatchList() {
      staleCalls.push('devices.unwatchList');
    },
  });

  staleWatcher.reconnected();
  staleWatcher.retain('surfaces-1');
  await firstStarted.promise;
  staleWatcher.release('surfaces-1');

  staleWatcher.disconnected();
  staleWatcher.reconnected();
  releaseFirst.resolve();
  await staleWatcher.flush();
  assert.deepEqual(staleCalls, ['devices.watchList']);

  // Resuming afterward while still unwatched sends nothing.
  staleWatcher.disconnected();
  staleWatcher.resumed();
  await staleWatcher.flush();
  assert.deepEqual(staleCalls, ['devices.watchList']);
});
