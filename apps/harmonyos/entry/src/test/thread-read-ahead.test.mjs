// Mirrors apps/ios/Packages/YuyuKit/Tests/YuyuKitTests/ThreadReadAheadTests.swift one-for-one,
// plus HarmonyOS HostLink/HostSessions/LiveSessions/AppStore/EntryAbility/DeviceCacheStore tests.

import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';

import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { DeviceCache } from '../main/ets/state/DeviceCache.ts';
import { HostCallError, HostSessions } from '../main/ets/state/HostSessions.ts';
import { LiveSessions } from '../main/ets/state/LiveSessions.ts';
import { isSessionPending } from '../main/ets/state/RequestStore.ts';
import { isSlowWatchedMethod } from '../main/ets/yuyu/YuyuPendingActions.ts';
import {
  classifyNetworkCost,
  DEFAULT_READ_AHEAD_LIMITS,
  isSessionArchived,
  likelySessions,
  parseNetworkCost,
  ThreadReadAhead,
} from '../main/ets/state/ThreadReadAhead.ts';
import { openApp } from './app-store.mjs';
function listedSummary(id, opts = {}) {
  const status = opts.status ?? 'ready';
  const attention = opts.attention ?? 'none';
  const permissionCount = opts.pendingRequestCount ?? (attention === 'permission' ? 1 : 0);
  return {
    id,
    hostId: opts.hostId ?? 'mac',
    hostName: 'Mac',
    title: 'Title',
    projectName: 'project',
    projectPath: '/tmp/project',
    agentId: 'codex',
    agentName: 'Codex',
    model: 'gpt-5',
    effort: 'medium',
    permissionMode: 'default',
    phase: status === 'running' ? 'running' : 'idle',
    status,
    attention,
    pendingRequestCount: permissionCount,
    contextPercent: 0,
    updatedAt: opts.updatedAt ?? 1,
    unread: attention === 'unread',
    parentId: opts.parentId,
    origin: opts.origin ?? 'user',
    archivedAt: opts.archivedAt,
    bot: opts.botId ? { botId: opts.botId, role: opts.botRole ?? 'main' } : undefined,
    prepared: opts.prepared ? true : undefined,
  };
}

function makeThread(id, opts = {}) {
  return {
    sessionId: opts.qualifiedHost ? `${opts.qualifiedHost}/${id}` : id,
    title: 'Title',
    agentId: 'codex',
    projectPath: '/tmp/project',
    status: opts.status ?? 'ready',
    updatedAt: opts.updatedAt ?? 1,
    origin: opts.origin ?? 'user',
    entries: opts.entries ?? [{
      id: 'e:1',
      kind: 'user',
      text: opts.text ?? 'Hi',
    }],
    queuedMessages: [],
  };
}

/** Deterministic clock mirroring HandClock in ThreadReadAheadTests.swift. */
class HandClock {
  constructor() {
    this.now = 0;
    this.nextId = 1;
    this.sleepers = new Map();
  }

  sleep(ms, signal) {
    if (signal.aborted) return Promise.resolve(false);
    if (ms <= 0) return Promise.resolve(true);
    const id = this.nextId++;
    const deadline = this.now + ms;
    return new Promise((resolve) => {
      const cleanup = signal.onAbort(() => {
        if (!this.sleepers.delete(id)) return;
        resolve(false);
      });
      this.sleepers.set(id, {
        deadline,
        wake() {
          cleanup();
          resolve(true);
        },
      });
    });
  }

  async pass(ms) {
    const end = this.now + ms;
    await waitFor(() => {
      for (const s of this.sleepers.values()) {
        if (s.deadline === end) return true;
      }
      return false;
    });
    this.now = end;
    const due = [];
    for (const [id, sleeper] of this.sleepers.entries()) {
      if (sleeper.deadline <= end) {
        due.push([id, sleeper]);
      }
    }
    due.sort((a, b) => a[1].deadline - b[1].deadline);
    for (const [id, sleeper] of due) {
      this.sleepers.delete(id);
      sleeper.wake();
    }
  }
}

async function waitFor(predicate, maxTicks = 500) {
  for (let i = 0; i < maxTicks; i++) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  assert.fail('Condition did not become true in time');
}

function diskFiles() {
  const ops = {
    exists(path) { return existsSync(path); },
    read(path) {
      try {
        if (!existsSync(path)) return undefined;
        return readFileSync(path, 'utf8');
      } catch {
        return undefined;
      }
    },
    write(path, text) {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, text, 'utf8');
    },
    remove(path, recursive) {
      if (!existsSync(path)) return;
      rmSync(path, { recursive, force: true });
    },
    list(path) {
      if (!existsSync(path)) return [];
      try {
        return readdirSync(path).map((name) => join(path, name));
      } catch {
        return [];
      }
    },
    size(path) {
      if (!existsSync(path)) return 0;
      try {
        const st = statSync(path);
        if (!st.isDirectory()) return st.size;
        let total = 0;
        for (const child of ops.list(path)) total += ops.size(child);
        return total;
      } catch {
        return 0;
      }
    },
  };
  return ops;
}

function makeFolder(t) {
  const dir = mkdtempSync(join(tmpdir(), 'harmony-read-ahead-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** Computer over a controllable line that notes every request and cancellation. */
class FakeComputer {
  constructor(clock) {
    this.clock = clock;
    this.asked = [];
    this.methods = new Set();
    this.takenBack = [];
    this.updatedAt = new Map();
    this.delayMs = 0;
    this.failure = null;
    this.arriving = null;
  }

  read(sessionId) {
    this.asked.push(sessionId);
    this.methods.add('sessions.snapshot');
    let aborted = false;
    const listeners = new Set();
    const signal = {
      get aborted() { return aborted; },
      onAbort(fn) {
        if (aborted) { fn(); return () => {}; }
        listeners.add(fn);
        return () => listeners.delete(fn);
      },
    };
    const cancel = () => {
      if (aborted) return;
      aborted = true;
      for (const fn of Array.from(listeners)) fn();
      listeners.clear();
    };
    const promise = (async () => {
      if (this.delayMs > 0) {
        const finished = await this.clock.sleep(this.delayMs, signal);
        if (!finished || aborted) {
          this.takenBack.push(sessionId);
          throw new Error('Request cancelled');
        }
      }
      if (aborted) {
        this.takenBack.push(sessionId);
        throw new Error('Request cancelled');
      }
      if (this.failure !== null) throw this.failure;
      if (this.arriving !== null) this.arriving();
      return makeThread(sessionId, { updatedAt: this.updatedAt.get(sessionId) ?? 1 });
    })();
    return { promise, cancel };
  }
}

/** Phone test harness mirroring Phone in ThreadReadAheadTests.swift. */
class FakePhone {
  constructor(sessions, folder, readOverride) {
    this.clock = new HandClock();
    this.computer = new FakeComputer(this.clock);
    this.cache = new DeviceCache(folder, diskFiles());
    this.limits = { ...DEFAULT_READ_AHEAD_LIMITS };
    this.summaryMap = new Map();
    this.inFront = true;
    this.awaited = false;
    this.net = { isExpensive: false, isConstrained: false };
    this.followed = new Set();
    this.readAheadIds = [];
    this.source = {
      summaries: () => this.currentSummaries(),
      isInFront: () => this.inFront,
      isAwaited: () => this.awaited,
      network: () => this.net,
      follows: (id) => this.followed.has(id),
      didReadAhead: (id) => this.readAheadIds.push(id),
    };
    this.ahead = new ThreadReadAhead(
      'mac',
      this.cache,
      this.source,
      readOverride ?? ((id) => this.computer.read(id)),
      this.limits,
      this.clock,
    );
    this.list(sessions);
  }

  currentSummaries() {
    return this.summaryMap;
  }

  list(sessions) {
    this.summaryMap = new Map(sessions.map((s) => [s.id, s]));
    this.computer.updatedAt = new Map(sessions.map((s) => [s.id, s.updatedAt]));
  }

  connect(sessions) {
    this.ahead.connected();
    if (sessions !== undefined) this.list(sessions);
    this.ahead.synced();
  }

  change(id, mutate) {
    const old = this.summaryMap.get(id);
    if (old === undefined) return;
    const next = { ...old };
    mutate(next);
    this.summaryMap.set(id, next);
    this.computer.updatedAt.set(id, next.updatedAt);
    this.ahead.changed(old, next);
    this.ahead.update();
  }

  async idle() {
    await this.clock.pass(this.limits.idleMs);
    await this.ahead.finishReading();
  }

  saved(...ids) {
    return ids.filter((id) => this.cache.thread('mac', id) !== undefined);
  }

  close() {
    this.ahead.stop();
    this.cache.close();
  }
}

class ArchivingPhone extends FakePhone {
  currentSummaries() {
    if (this.cache.bytesWritten <= 0) return this.summaryMap;
    const archived = new Map();
    for (const [id, summary] of this.summaryMap.entries()) {
      archived.set(id, { ...summary, archivedAt: 5 });
    }
    return archived;
  }
}

// 1. iOS: sessionsNeverOpenedCanBeReadOnceTheLineIsGone
test('sessions never opened can be read once the line is gone', async (t) => {
  const folder = makeFolder(t);
  const opened = Array.from({ length: 10 }, (_, i) => `opened-${i}`);
  const unopened = Array.from({ length: 12 }, (_, i) => `unopened-${i}`);
  const phone = new FakePhone([...opened, ...unopened].map((id) => listedSummary(id)), folder);
  for (const id of opened) {
    phone.cache.saveThread('mac', id, () => ({ savedAt: 1000, thread: makeThread(id) }));
  }
  phone.cache.flush();

  phone.connect();
  await phone.idle();
  phone.ahead.disconnected();
  assert.equal(phone.computer.asked.length, 12);
  assert.deepEqual(new Set(phone.computer.asked), new Set(unopened));
  assert.deepEqual(Array.from(phone.computer.methods), ['sessions.snapshot']);

  const next = new DeviceCache(folder, diskFiles());
  for (const id of [...opened, ...unopened]) {
    assert.notEqual(next.thread('mac', id), undefined, `${id} should be cached`);
  }
  phone.close();
  next.close();
});

// 2. iOS: whatTheUserOpensTakesBackTheReadUnderWay (over real Noise HostLink + HostSessions!)
test('what the user opens takes back the read under way and cancels the stream on the wire', async (t) => {
  const folder = makeFolder(t);
  const crypto = kit.currentCryptoPrimitives();
  const hostKey = await crypto.generateX25519KeyPair();
  const deviceKey = await crypto.generateX25519KeyPair();
  const hostId = kit.encodeBase64Url(hostKey.publicKey);

  const wireRequests = [];
  const wireCancelledStreams = [];
  let serverSend = null;

  const dialDirect = async () => {
    const handshake = await kit.NoiseHandshake.create({ role: 'responder', pattern: 'IK', staticKey: hostKey });
    let frameHandler;
    let closeHandler;
    let channel = null;
    let closed = false;
    const incoming = [];
    const handle = async (val) => {
      if (val.type === 'hello') {
        await channel.send({
          kind: 'json',
          value: {
            type: 'welcome',
            protocol: 4,
            features: ['bytes'],
            host: { name: 'Mac', platform: 'darwin', version: '1.0.0' },
            device: { id: 'dev-1' },
            addresses: [{ host: '127.0.0.1', port: 1234 }],
            resume: 'tok',
          },
        });
        return;
      }
      if (val.type === 'request') {
        wireRequests.push(val);
      } else if (val.type === 'stream.cancel') {
        wireCancelledStreams.push(val.stream);
      }
    };
    return {
      onFrame(h) { frameHandler = h; },
      onClose(h) { closeHandler = h; },
      close() { closed = true; },
      async send(frame) {
        if (closed) throw new Error('Transport closed');
        if (!handshake.finished) {
          await handshake.readMessage(frame);
          const reply = await handshake.writeMessage();
          channel = new kit.EncryptedChannel(await handshake.split(), {
            write(bytes) { frameHandler?.(bytes); },
            message(msg) { if (msg.kind === 'json') incoming.push(msg.value); },
            end() {},
          });
          serverSend = (value) => channel.send({ kind: 'json', value });
          frameHandler?.(reply);
          return;
        }
        await channel.receive(frame);
        while (incoming.length > 0) await handle(incoming.shift());
      },
    };
  };

  let connected = false;
  let client;
  const link = new kit.HostLink(
    {
      dialDirect: () => dialDirect(),
      dialRelay: () => Promise.reject(new Error('No relay')),
    },
    {
      device: { name: 'Phone', model: 'Harmony' },
      appVersion: '1.0.0',
      osVersion: 'HarmonyOS',
    },
    {
      onState: (sig) => { if (sig === 'connected') connected = true; },
      onConnected: () => { connected = true; },
      onReceive: (raw) => client.receive(JSON.parse(raw)),
      onDisconnect: () => {},
    },
  );
  t.after(() => link.close());

  let phone;
  const publishedUpdates = [];
  client = new HostSessions(
    'mac',
    'Mac',
    (raw, upload) => link.send(raw, upload),
    (update) => publishedUpdates.push(update),
    (reqId) => link.cancelRequest(reqId),
    undefined,
    undefined,
    () => {
      if (phone) {
        phone.awaited = client.isAwaited;
        phone.ahead.update();
      }
    },
  );
  t.after(() => client.close());

  phone = new FakePhone([listedSummary('s-1')], folder, (sessionId) => {
    const handle = client.startReadAhead(sessionId);
    return {
      promise: handle.promise,
      cancel: () => client.cancelRequest(handle.requestId),
    };
  });
  t.after(() => phone.close());

  link.start({
    id: hostId,
    hostKey: hostId,
    name: 'Mac',
    addresses: [{ host: '127.0.0.1', port: 1234 }],
  }, deviceKey);
  await waitFor(() => connected);

  phone.connect();
  await phone.clock.pass(phone.limits.idleMs);
  await waitFor(() => wireRequests.length === 1);
  assert.equal(wireRequests[0].method, 'sessions.snapshot');
  // Begin streaming response for request 1.
  await serverSend({ type: 'response.stream', id: wireRequests[0].id, stream: 2, size: 100_000 });
  await new Promise((r) => setTimeout(r, 10));

  // User opens s-2 -> read-ahead request must be cancelled on the wire immediately.
  const openReqs = client.wire.openSession('s-2');
  const openPromises = openReqs.map((r) => client.call(r));
  await waitFor(() => wireCancelledStreams.includes(2));
  assert.equal(phone.ahead.isReading, false);
  await waitFor(() => wireRequests.length === 3); // snapshot, watch, open
  assert.deepEqual(wireRequests.map((r) => r.method), ['sessions.snapshot', 'sessions.watch', 'sessions.open']);

  // Reply to watch + open so user stops waiting.
  await serverSend({ type: 'response', id: wireRequests[1].id, result: { ok: true } });
  await serverSend({
    type: 'response',
    id: wireRequests[2].id,
    result: {
      session: { id: 's-2', agentId: 'codex', projectPath: '/p', status: 'ready', title: 'S2', updatedAt: 1 },
      entries: [{ id: 'e:2', kind: 'user', content: [{ type: 'text', text: 'open' }] }],
      seq: 1,
    },
  });
  await Promise.all(openPromises);

  // After idle, read-ahead resumes and completes s-1.
  await phone.clock.pass(phone.limits.idleMs);
  await waitFor(() => wireRequests.length === 4);
  assert.equal(wireRequests[3].method, 'sessions.snapshot');
  assert.equal(wireRequests[3].params.sessionId, 's-1');
  await serverSend({
    type: 'response',
    id: wireRequests[3].id,
    result: {
      session: { id: 's-1', agentId: 'codex', projectPath: '/p', status: 'ready', title: 'S1', updatedAt: 1 },
      entries: [{ id: 'e:1', kind: 'user', content: [{ type: 'text', text: 'ahead' }] }],
      seq: 1,
    },
  });
  await waitFor(() => phone.readAheadIds.includes('s-1'));
  assert.deepEqual(phone.saved('s-1'), ['s-1']);
  // Read-ahead did not touch LiveSessions.threads for s-1 or publish s-1 to UI.
  assert.equal(client.wire.thread('s-1'), undefined);
  assert.equal(publishedUpdates.some((u) => u.thread?.sessionId === 's-1'), false);
});

// 3. iOS: aSlowLineIsLeftAloneForAWhileOrUntilTheNetworkChanges
test('a slow line is left alone for a while or until the network changes', async (t) => {
  const folder = makeFolder(t);
  const phone = new FakePhone([listedSummary('a'), listedSummary('b')], folder);
  phone.computer.delayMs = 6700;
  phone.connect();
  await phone.clock.pass(phone.limits.idleMs);
  await phone.clock.pass(phone.limits.patienceMs);
  await phone.ahead.finishReading();
  assert.deepEqual(phone.computer.takenBack, ['a']);

  phone.change('a', (s) => { s.updatedAt = 2; });
  phone.ahead.disconnected();
  phone.connect();
  assert.equal(phone.ahead.isReading, false);
  assert.deepEqual(phone.computer.asked, ['a']);

  // After 10 min rest, the slow session 'a' moves behind 'b'.
  await phone.clock.pass(phone.limits.restMs);
  await phone.clock.pass(phone.limits.idleMs);
  await phone.clock.pass(phone.limits.patienceMs);
  await phone.ahead.finishReading();
  assert.deepEqual(phone.computer.takenBack, ['a', 'b']);
  assert.equal(phone.ahead.isReading, false);

  // Network change cancels rest immediately.
  phone.computer.delayMs = 0;
  phone.ahead.networkChanged();
  await phone.idle();
  assert.deepEqual(phone.saved('a', 'b'), ['a', 'b']);
  assert.equal(phone.ahead.isReading, false);
  phone.close();
});

// 4. iOS: readsLessWhereItCostsAndNothingWhereItMayNot
test('reads less where it costs and nothing where it may not', async (t) => {
  const folder = makeFolder(t);
  const sessions = Array.from({ length: 40 }, (_, i) => listedSummary(`s-${i}`, { updatedAt: i }));
  const phone = new FakePhone(sessions, folder);
  phone.net = undefined;
  phone.connect();
  assert.equal(phone.ahead.isReading, false);

  phone.net = { isExpensive: true, isConstrained: true };
  phone.ahead.update();
  assert.equal(phone.ahead.isReading, false);

  phone.net = { isExpensive: true, isConstrained: false };
  phone.inFront = false;
  phone.ahead.update();
  assert.equal(phone.ahead.isReading, false);
  assert.deepEqual(phone.computer.asked, []);

  phone.inFront = true;
  phone.ahead.update();
  await phone.idle();
  const top10 = Array.from({ length: 10 }, (_, i) => `s-${39 - i}`);
  assert.deepEqual(phone.computer.asked, top10);

  phone.net = { isExpensive: false, isConstrained: false };
  phone.ahead.update();
  await phone.idle();
  const top30 = Array.from({ length: 30 }, (_, i) => `s-${39 - i}`);
  assert.deepEqual(phone.computer.asked, top30);
  phone.close();
});

// 5. iOS: leavingTheFrontTakesBackTheReadUnderWay
test('leaving the front takes back the read under way', async (t) => {
  const folder = makeFolder(t);
  const phone = new FakePhone([listedSummary('a')], folder);
  phone.computer.delayMs = 1000;
  phone.connect();
  await phone.clock.pass(phone.limits.idleMs);
  await waitFor(() => phone.computer.asked.length === 1);
  phone.inFront = false;
  phone.ahead.update();
  await waitFor(() => phone.computer.takenBack.length === 1);
  assert.deepEqual(phone.computer.takenBack, ['a']);
  assert.equal(phone.ahead.isReading, false);
  assert.deepEqual(phone.saved('a'), []);
  phone.close();
});

// 6. iOS: readsAgainWhatChangedButDoesNotChaseASessionAtWork
test('reads again what changed but does not chase a session at work', async (t) => {
  const folder = makeFolder(t);
  const phone = new FakePhone([listedSummary('s')], folder);
  phone.connect();
  await phone.idle();
  phone.change('s', (s) => { s.updatedAt = 2; });
  await phone.idle();
  assert.equal(phone.computer.asked.length, 2);
  assert.equal((await phone.cache.notes('mac')).get('s')?.updatedAt, 2);

  for (let i = 3; i < 23; i++) {
    phone.change('s', (s) => {
      s.status = 'running';
      s.updatedAt = i;
    });
    await phone.idle();
  }
  assert.equal(phone.computer.asked.length, 2);

  // Asking permission moves no time, yet triggers read; a second question after an answer does too.
  for (const count of [3, 4]) {
    phone.change('s', (s) => {
      s.status = 'awaiting_permission';
      s.pendingRequestCount = 1;
    });
    await phone.idle();
    assert.equal(phone.computer.asked.length, count);
    phone.change('s', (s) => {
      s.status = 'running';
      s.pendingRequestCount = 0;
    });
    await phone.idle();
    assert.equal(phone.computer.asked.length, count);
  }

  phone.change('s', (s) => {
    s.status = 'ready';
    s.updatedAt = 30;
  });
  await phone.idle();
  assert.equal(phone.computer.asked.length, 5);
  phone.close();
});

// 7. iOS: goesByTheComputersTimeAndNotThePhones (-600s and +600s)
for (const aheadSeconds of [-600, 600]) {
  test(`goes by the computer's time and not the phone's (${aheadSeconds}s skew)`, async (t) => {
    const folder = makeFolder(t);
    const now = Date.now() + aheadSeconds * 1000;
    const sessions = [0, 1, 2].map((i) => listedSummary(`s-${i}`, { updatedAt: now }));
    const phone = new FakePhone(sessions, folder);
    phone.connect();
    await phone.idle();
    assert.equal(phone.computer.asked.length, 3);
    phone.ahead.disconnected();
    phone.connect();
    await phone.idle();
    assert.equal(phone.computer.asked.length, 3);
    phone.close();

    const next = new FakePhone(sessions, folder);
    next.connect();
    await next.idle();
    assert.deepEqual(next.computer.asked, []);
    next.change('s-1', (s) => { s.updatedAt = now + 1; });
    await next.idle();
    assert.deepEqual(next.computer.asked, ['s-1']);
    next.close();
  });
}

// 8. iOS: leavesOutTheSessionsThatSaveThemselves
test('leaves out the sessions that save themselves', async (t) => {
  const folder = makeFolder(t);
  const phone = new FakePhone([listedSummary('open'), listedSummary('other')], folder);
  phone.followed.add('open');
  phone.connect();
  await phone.idle();
  assert.deepEqual(phone.computer.asked, ['other']);

  phone.change('open', (s) => {
    s.status = 'awaiting_permission';
    s.pendingRequestCount = 1;
  });
  phone.cache.saveThread('mac', 'open', () => ({ savedAt: 1000, thread: makeThread('open') }));
  phone.cache.flush();
  phone.change('open', (s) => {
    s.status = 'running';
    s.pendingRequestCount = 0;
  });
  phone.followed.clear();
  phone.ahead.update();
  await phone.idle();
  assert.deepEqual(phone.computer.asked, ['other']);
  phone.close();
});

// 9. iOS: archivedSessionsKeepNoThread
test('archived sessions keep no thread', async (t) => {
  const folder = makeFolder(t);
  const phone = new FakePhone([
    listedSummary('archived'),
    listedSummary('below', { parentId: 'archived' }),
    listedSummary('later'),
    listedSummary('run', { origin: 'routine' }),
    listedSummary('kept'),
  ], folder);
  phone.connect();
  await phone.idle();
  assert.equal(phone.readAheadIds.length, 5);

  phone.change('archived', (s) => { s.archivedAt = 5; });
  phone.ahead.tidy();
  await waitFor(() => phone.saved('archived', 'below').length === 0);

  // Archived while away; unlisted routine run stays.
  phone.ahead.disconnected();
  phone.connect([listedSummary('later', { archivedAt: 6 }), listedSummary('kept')]);
  await waitFor(() => phone.saved('later').length === 0);
  assert.deepEqual(phone.saved('run', 'kept'), ['run', 'kept']);
  phone.close();
});

// 10. iOS: aSessionArchivedWhileItIsReadKeepsNoThread (s, above, other)
for (const archived of ['s', 'above', 'other']) {
  test(`a session archived while it is read keeps no thread (${archived})`, async (t) => {
    const folder = makeFolder(t);
    const phone = new FakePhone([
      listedSummary('s', { parentId: 'above' }),
      listedSummary('above'),
      listedSummary('other'),
    ], folder);
    phone.followed.add('above');
    phone.followed.add('other');
    phone.computer.arriving = () => {
      phone.change(archived, (s) => { s.archivedAt = 5; });
      phone.ahead.tidy();
    };
    phone.connect();
    await phone.clock.pass(phone.limits.idleMs);
    await phone.idle();
    await phone.cache.notes('mac');
    const kept = archived === 'other' ? ['s'] : [];
    assert.deepEqual(phone.computer.asked, ['s']);
    assert.deepEqual(phone.saved('s'), kept);
    assert.deepEqual(phone.readAheadIds, kept);

    // Restoring moves no time on host; archived session must be read again.
    phone.computer.arriving = null;
    phone.change(archived, (s) => { s.archivedAt = undefined; });
    await phone.idle();
    assert.deepEqual(phone.saved('s'), ['s']);
    assert.deepEqual(phone.readAheadIds, ['s']);
    phone.close();
  });
}

// 11. iOS: aSessionArchivedWhileItIsWrittenKeepsNoThread
test('a session archived while it is written keeps no thread', async (t) => {
  const folder = makeFolder(t);
  const phone = new ArchivingPhone([listedSummary('s')], folder);
  phone.connect();
  await phone.idle();
  await phone.cache.notes('mac');
  assert.ok(phone.cache.bytesWritten > 0);
  assert.deepEqual(phone.saved('s'), []);
  assert.deepEqual(phone.readAheadIds, []);
  phone.close();
});

// 12. iOS: whatTheUserClearedStaysAwayUntilTheNextConnection
test('what the user cleared stays away until the next connection', async (t) => {
  const folder = makeFolder(t);
  const phone = new FakePhone([listedSummary('a')], folder);
  phone.connect();
  await phone.idle();
  phone.cache.removeAll();
  phone.change('a', (s) => { s.updatedAt = 2; });
  assert.equal(phone.ahead.isReading, false);
  assert.deepEqual(phone.saved('a'), []);

  phone.ahead.disconnected();
  phone.connect();
  await phone.idle();
  assert.deepEqual(phone.saved('a'), ['a']);
  phone.close();
});

// 13. iOS: whatArrivesOnceTheHostIsGoneIsNotSaved
test('what arrives once the host is gone is not saved', async (t) => {
  const folder = makeFolder(t);
  const phone = new FakePhone([listedSummary('a')], folder);
  phone.computer.arriving = () => { phone.ahead.stop(); };
  phone.connect();
  await phone.clock.pass(phone.limits.idleMs);
  await phone.ahead.finishReading();
  assert.deepEqual(phone.computer.asked, ['a']);
  assert.deepEqual(phone.saved('a'), []);
  phone.close();
});

// 14. iOS: aSessionTheComputerRefusesIsNotAskedForAgainAtOnce
test('a session the computer refuses is not asked for again at once', async (t) => {
  const folder = makeFolder(t);
  const phone = new FakePhone([listedSummary('a')], folder);
  phone.computer.failure = new HostCallError('not_found', 'No such session');
  phone.connect();
  await phone.idle();
  phone.ahead.update();
  await phone.idle();
  assert.deepEqual(phone.computer.asked, ['a']);
  phone.change('a', (s) => { s.updatedAt = 2; });
  await phone.idle();
  assert.deepEqual(phone.computer.asked, ['a', 'a']);
  phone.close();
});

// 15. iOS: theLikeliestToBeOpenedComeFirst
test('the likeliest to be opened come first', () => {
  const sessions = [
    listedSummary('older', { updatedAt: 1 }),
    listedSummary('newer', { updatedAt: 9 }),
    listedSummary('bot', { updatedAt: 3, origin: 'bot_main', botId: 'b' }),
    listedSummary('bot-before', { updatedAt: 2, origin: 'bot_main', botId: 'b' }),
    listedSummary('unread', { updatedAt: 4, attention: 'unread' }),
    listedSummary('failed', { updatedAt: 5, status: 'failed', attention: 'error' }),
    listedSummary('running', { updatedAt: 6, status: 'running' }),
    listedSummary('asks', { updatedAt: 0, status: 'awaiting_permission', attention: 'permission' }),
    listedSummary('archived', { updatedAt: 10, archivedAt: 11 }),
    listedSummary('below', { updatedAt: 10, parentId: 'archived' }),
    listedSummary('sub-agent', { updatedAt: 10, origin: 'subagent', parentId: 'newer' }),
    listedSummary('prepared', { updatedAt: 10, prepared: true }),
    listedSummary('newer-kind', { updatedAt: 10, origin: 'unknown' }),
  ];
  const byId = new Map(sessions.map((s) => [s.id, s]));
  const expected = ['asks', 'running', 'failed', 'unread', 'bot', 'newer', 'bot-before', 'older'];
  assert.deepEqual(likelySessions(byId, 30).map((s) => s.id), expected);
  assert.deepEqual(likelySessions(byId, 3).map((s) => s.id), expected.slice(0, 3));
});

// 16. HarmonyOS LiveSessions: readAheadSnapshot has zero UI / thread / swarm / unread side effects
test('LiveSessions.readAheadSnapshot maps a thread without touching threads, buffers, summaries, or swarm registries', () => {
  const wire = new LiveSessions('h1', 'Mac');
  const req = wire.readAheadSnapshot('s-swarm');
  assert.equal(req.method, 'sessions.snapshot');
  assert.deepEqual(req.params, { sessionId: 's-swarm' });

  const update = wire.receive({
    type: 'response',
    id: req.id,
    result: {
      session: {
        id: 's-swarm',
        agentId: 'claude',
        projectPath: '/work',
        status: 'ready',
        title: 'Swarm Chat',
        updatedAt: 42,
        attention: 'unread',
        swarm: {
          id: 'sw-1',
          title: 'Goal',
          goal: 'Ship',
          status: 'active',
          members: [{ name: 'worker-1', status: 'working' }],
          doneCount: 0,
          totalCount: 1,
          boardPostCount: 1,
          updatedAt: 42,
        },
        lastTurn: { continuesAt: 999 },
      },
      entries: [
        { id: 'e:1', kind: 'user', content: [{ type: 'text', text: 'hello' }] },
        { id: 'e:2', kind: 'unknown_future_kind_ra' },
      ],
      seq: 3,
    },
  });
  assert.ok(update);
  assert.equal(update.thread, undefined);
  assert.equal(update.summary, undefined);
  assert.equal(update.sessions, undefined);
  assert.ok(update.readAheadThread);
  assert.equal(update.readAheadThread.sessionId, 's-swarm');
  assert.equal(update.readAheadThread.updatedAt, 42);
  assert.equal(update.readAheadThread.entries.length, 2);
  assert.equal(wire.thread('s-swarm'), undefined);
  assert.equal(wire.resync().length, 0);
  // Global swarm/continuesAt/unknown registries must stay untouched by read-ahead.
  assert.equal(kit.sessionSwarmOf('s-swarm'), undefined);
  assert.equal(kit.sessionSwarmOf('h1/s-swarm'), undefined);
  assert.equal(kit.sessionContinuesAtOf('s-swarm'), undefined);
  assert.equal(kit.unknownEntryKindOf('e:2'), undefined);
});

// 17. HarmonyOS EntryAbility network cost classification
test('network cost classification handles metered, free, and unknown capabilities', () => {
  const NOT_METERED = 11;
  assert.equal(classifyNetworkCost(false, [12, NOT_METERED], NOT_METERED), 'unknown');
  assert.equal(classifyNetworkCost(true, undefined, NOT_METERED), 'unknown');
  assert.equal(classifyNetworkCost(true, [], NOT_METERED), 'unknown');
  assert.equal(classifyNetworkCost(true, [12, 16], NOT_METERED), 'metered');
  assert.equal(classifyNetworkCost(true, [12, NOT_METERED, 16], NOT_METERED), 'free');
  assert.equal(parseNetworkCost('unknown'), undefined);
  assert.equal(parseNetworkCost(''), undefined);
  assert.deepEqual(parseNetworkCost('metered'), { isExpensive: true, isConstrained: false });
  assert.deepEqual(parseNetworkCost('free'), { isExpensive: false, isConstrained: false });
});

// Clock calibration uses a state-only snapshot, independent of the read-ahead being delayed or cancelled.
function answerClockRead(client, req) {
  if (req.method !== 'sessions.snapshot' || req.params.from !== Number.MAX_SAFE_INTEGER) return false;
  client.receive({ type: 'response', id: req.id, result: {} });
  return true;
}

// 18. HarmonyOS AppStore end-to-end integration: offline open, archive/debounce, offline deletion keeping draft,
// resaveCache, removeHost, instance switch, didReadAhead memory release without disturbing active screen.
test('AppStore integrates read-ahead across connect, offline open, archive, deletion, clear, removeHost, and instance switch', async (t) => {
  const folder = makeFolder(t);
  const folderNext = makeFolder(t);
  const clock = new HandClock();
  const appStoreDeps = {
    isSessionPending,
    relayRegions: {
      relayOn: false,
      onStateChange: null,
      officialPinOf: () => null,
      networkChanged: () => {},
      setHostRoutePreference: () => {},
      registerOwnRelays: () => {},
      resolveEndpoints: () => [],
      signedList: () => null,
      preferSponsorMessage: () => null,
      preferredRegions: () => [],
      hostRelayStatus: () => null,
      sponsorNode: () => null,
      preferring: () => ({ kind: 'auto' }),
    },
    APPEARANCE_KEY_STAR_RECORD: 'k_star',
    refreshAccountComputers: async () => [],
    refreshOwnRelayComputers: async () => [],
    removeAgentInboxHost: (st) => st,
    removeFromSequence: (item, seq) => seq.filter((x) => x !== item),
    removePrefixFromSequence: (prefix, seq) => seq.filter((x) => !x.startsWith(prefix)),
    homeHostFoldKey: (id) => `host:${id}`,
    HOME_DISPLAY_STORAGE_KEYS: { hostOrder: 'k_ho', flatProjectOrder: 'k_fpo' },
    LiveHost: {
      pairingKey: id => id,
      forgetHost: async () => {},
      loadScopeHosts: async () => [],
      loadPairedHosts: async () => ({ hosts: [], unreadable: [], removable: [] }),
    },
    writeAppearancePref: () => {},
    writeHomeFolds: () => {},
    writeStoredStringListPref: () => {},
  };
  const app = openApp(undefined, appStoreDeps);
  const { store } = app;
  store.readAheadClock = clock;
  store.deviceCache = new DeviceCache(folder, diskFiles());
  t.after(() => { store.closeConnections(); store.deviceCache?.close(); });

  const asked = [];
  let heldRead = null;
  let summariesOnHost = [
    { id: 's1', agentId: 'claude', projectPath: '/p', title: 'S1', status: 'ready', origin: 'user', createdAt: 1, updatedAt: 10 },
    { id: 's2', agentId: 'claude', projectPath: '/p', title: 'S2', status: 'ready', origin: 'user', createdAt: 1, updatedAt: 20 },
    { id: 's3', agentId: 'claude', projectPath: '/p', title: 'S3', status: 'ready', origin: 'user', createdAt: 1, updatedAt: 15 },
    { id: 'r1', agentId: 'claude', projectPath: '/p', title: 'Run', status: 'ready', origin: 'routine', createdAt: 1, updatedAt: 5 },
  ];
  const threadTextById = new Map([['s1', 'from-s1'], ['s2', 'from-s2'], ['s3', 'from-s3'], ['r1', 'from-r1']]);
  let liveCallbacks = null;

  store.connections.clear();
  store.clients.clear();
  store.hosts = [{ id: 'h1', name: 'Mac', connection: 'direct', signal: 'connecting' }];
  store.savedHosts.set('h1', { id: 'h1', name: 'Mac', addresses: [] });
  store.newLink = (id) => ({
    carriesBytes: true,
    personalAgentSupported: false,
    sessionListDeltaSupported: false,
    connectionGeneration: 1,
    cancelRequest() {},
    disconnect() {},
    retry() {},
    setForeground() {},
    networkChanged() {},
    setDesktopLocked() {},
    connect: async (host) => {
      liveCallbacks = {
        connect(resumed = false) { store.connected(host, resumed, 'dev-1'); },
      };
      liveCallbacks.connect(false);
    },
    async send(raw) {
      const req = JSON.parse(raw);
      asked.push({ method: req.method, params: req.params });
      const client = store.clients.get(id);
      if (answerClockRead(client, req)) return;
      if (req.method === 'sessions.list') {
        queueMicrotask(() => client.receive({ type: 'response', id: req.id, result: summariesOnHost }));
        return;
      }
      if (req.method === 'sessions.snapshot') {
        const sid = req.params.sessionId;
        if (heldRead && heldRead.sessionId === sid) {
          await heldRead.gate;
        }
        const sum = summariesOnHost.find((s) => s.id === sid) ?? { id: sid, updatedAt: 1 };
        queueMicrotask(() => client.receive({
          type: 'response',
          id: req.id,
          result: {
            session: {
              id: sid, agentId: 'claude', projectPath: '/p', title: sid,
              status: 'ready', origin: sum.origin ?? 'user', updatedAt: sum.updatedAt,
            },
            entries: [{ id: `e:${sid}`, kind: 'user', content: [{ type: 'text', text: threadTextById.get(sid) ?? sid }] }],
            seq: 1,
          },
        }));
        return;
      }
      queueMicrotask(() => client.receive({ type: 'response', id: req.id, result: [] }));
    },
  });

  store.setForeground(true);
  store.setNetworkCost('free');
  await store.reconnect('h1');
  await waitFor(() => store.sessions.length >= 3);

  // Put an older in-memory thread for s1 (not on screen) and open s2 (on screen) to verify didReadAhead behavior.
  store.threads['h1/s1'] = makeThread('s1', { updatedAt: 1, text: 'stale-in-memory', qualifiedHost: 'h1' });
  store.activeSessionId = 'h1/s2';
  store.threads['h1/s2'] = makeThread('s2', { updatedAt: 1, text: 'active-on-screen', qualifiedHost: 'h1' });

  await clock.pass(DEFAULT_READ_AHEAD_LIMITS.idleMs);
  await waitFor(() => store.deviceCache.thread('h1', 's1') !== undefined && store.deviceCache.thread('h1', 's3') !== undefined);

  // s1's stale in-memory thread was dropped so reopening reads the fresh disk copy; active s2 stayed untouched.
  assert.equal(store.threads['h1/s1'], undefined);
  assert.equal(store.threads['h1/s2']?.entries[0]?.text, 'active-on-screen');
  // No sessions.watch or sessions.open was ever sent by read-ahead, and no session gained unread state.
  assert.equal(asked.some((r) => r.method === 'sessions.watch' || r.method === 'sessions.open'), false);
  assert.equal(store.sessions.filter((s) => s.unread).length, 0);

  // Disconnect: opening never-opened s3 draws cached content immediately.
  store.closeSession();
  store.hosts = [{ id: 'h1', name: 'Mac', connection: 'offline', signal: 'offline' }];
  await store.openSession('h1/s3');
  assert.equal(store.threads['h1/s3']?.entries[0]?.text, 'from-s3');
  store.closeSession();

  // Debounced saveThreadToCache must not save a session archived during debounce.
  store.threads['h1/s3'] = makeThread('s3', { updatedAt: 16, text: 'edited', qualifiedHost: 'h1' });
  store.saveThreadToCache('h1', 's3');
  store.clients.get('h1').receive({
    type: 'event',
    event: {
      type: 'session.summary',
      summary: { id: 's3', agentId: 'claude', projectPath: '/p', title: 'S3', status: 'ready', origin: 'user', createdAt: 1, updatedAt: 15, archivedAt: 99 },
    },
  });
  store.deviceCache.flush();
  await waitFor(() => store.deviceCache.thread('h1', 's3') === undefined);
  // Opening an archived session later and attempting to save must also keep no file.
  store.saveThreadToCache('h1', 's3');
  store.deviceCache.flush();
  assert.equal(store.deviceCache.thread('h1', 's3'), undefined);

  // Offline deletion on computer: s1 removed from next full sessions.list, draft text & image attachments kept, routine r1 kept.
  const savedDraft = {
    text: 'unsent draft',
    held: [],
    attachments: [{ id: 'att-1', name: 'photo.png', mimeType: 'image/png', thumb: 'data:image/jpeg;base64,/9j/4AAQ' }],
  };
  await app.disk.set('h1/s1', savedDraft);
  summariesOnHost = [
    { id: 's2', agentId: 'claude', projectPath: '/p', title: 'S2', status: 'ready', origin: 'user', createdAt: 1, updatedAt: 20 },
  ];
  store.hosts = [{ id: 'h1', name: 'Mac', connection: 'direct', signal: 'connected' }];
  const client = store.clients.get('h1');
  await client.call(client.wire.listSessions());
  await waitFor(() => store.deviceCache.thread('h1', 's1') === undefined);
  assert.deepEqual(app.disk.get('h1/s1'), savedDraft);
  assert.notEqual(store.deviceCache.thread('h1', 'r1'), undefined);

  // Clearing storage + resaveCache keeps read-ahead paused until next connection.
  const askedBeforeClear = asked.length;
  store.deviceCache.removeAll();
  store.resaveCache();
  summariesOnHost = [
    { id: 's2', agentId: 'claude', projectPath: '/p', title: 'S2', status: 'ready', origin: 'user', createdAt: 1, updatedAt: 25 },
  ];
  await client.call(client.wire.listSessions());
  assert.equal(asked.filter((r, idx) => idx >= askedBeforeClear && r.method === 'sessions.snapshot').length, 0);

  // Instance switch while a read-ahead is in flight must not write into the next server's cache.
  liveCallbacks.connect(false);
  await waitFor(() => summariesOnHost[0].updatedAt === 25);
  let releaseHeld;
  heldRead = { sessionId: 's2', gate: new Promise((resolve) => { releaseHeld = resolve; }) };
  await clock.pass(DEFAULT_READ_AHEAD_LIMITS.idleMs);
  await waitFor(() => asked.some((r, idx) => idx >= askedBeforeClear && r.method === 'sessions.snapshot' && r.params.sessionId === 's2'));
  const nextCache = new DeviceCache(folderNext, diskFiles());
  t.after(() => nextCache.close());
  store.handleInstanceSwitched(nextCache);
  releaseHeld();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(nextCache.thread('h1', 's2'), undefined);
});

// 18b. AppStore: deleting mid-read and removeHost keep no cached thread
test('AppStore drops a session deleted mid-read and clears everything on removeHost', async (t) => {
  const folder = makeFolder(t);
  const clock = new HandClock();
  const deletedPrefs = [];
  const app = openApp(undefined, {
    isSessionPending,
    relayRegions: {
      relayOn: false,
      onStateChange: null,
      officialPinOf: () => null,
      networkChanged: () => {},
      setHostRoutePreference: () => {},
      registerOwnRelays: () => {},
      resolveEndpoints: () => [],
      signedList: () => null,
      preferSponsorMessage: () => null,
      preferredRegions: () => [],
      hostRelayStatus: () => null,
      sponsorNode: () => null,
      preferring: () => ({ kind: 'auto' }),
    },
    APPEARANCE_KEY_STAR_RECORD: 'k_star',
    refreshAccountComputers: async () => [],
    refreshOwnRelayComputers: async () => [],
    removeAgentInboxHost: (st) => st,
    removeFromSequence: (item, seq) => seq.filter((x) => x !== item),
    removePrefixFromSequence: (prefix, seq) => seq.filter((x) => !x.startsWith(prefix)),
    homeHostFoldKey: (id) => `host:${id}`,
    HOME_DISPLAY_STORAGE_KEYS: { hostOrder: 'k_ho', flatProjectOrder: 'k_fpo' },
    LiveHost: {
      forgetHost: async () => {},
      loadScopeHosts: async () => [],
      loadPairedHosts: async () => ({ hosts: [], unreadable: [], removable: [] }),
    },
    deleteAppearancePref: key => deletedPrefs.push(key),
    writeAppearancePref: () => {},
    writeHomeFolds: () => {},
    writeStoredStringListPref: () => {},
  });
  const { store } = app;
  store.readAheadClock = clock;
  store.deviceCache = new DeviceCache(folder, diskFiles());
  t.after(() => { store.closeConnections(); store.deviceCache?.close(); });

  let releaseSnap;
  let snapSent;
  const snapSentPromise = new Promise((r) => { snapSent = r; });
  const summaries = [
    { id: 's-del', agentId: 'claude', projectPath: '/p', title: 'Del', status: 'ready', origin: 'user', createdAt: 1, updatedAt: 10 },
    { id: 's-keep', agentId: 'claude', projectPath: '/p', title: 'Keep', status: 'ready', origin: 'user', createdAt: 1, updatedAt: 5 },
  ];
  store.connections.clear();
  store.clients.clear();
  store.hosts = [{ id: 'h1', name: 'Mac', connection: 'direct', signal: 'connecting' }];
  store.savedHosts.set('h1', { id: 'h1', name: 'Mac', addresses: [] });
  store.newLink = (id) => ({
    carriesBytes: true,
    personalAgentSupported: false,
    sessionListDeltaSupported: false,
    connectionGeneration: 1,
    cancelRequest() {},
    disconnect() {},
    retry() {},
    setForeground() {},
    networkChanged() {},
    setDesktopLocked() {},
    connect: async (host) => { store.connected(host, false, 'dev-1'); },
    async send(raw) {
      const req = JSON.parse(raw);
      const client = store.clients.get(id);
      if (answerClockRead(client, req)) return;
      if (req.method === 'sessions.list') {
        queueMicrotask(() => client.receive({ type: 'response', id: req.id, result: summaries }));
        return;
      }
      if (req.method === 'sessions.snapshot') {
        const sid = req.params.sessionId;
        if (sid === 's-del') {
          snapSent();
          await new Promise((r) => { releaseSnap = r; });
        }
        queueMicrotask(() => client.receive({
          type: 'response',
          id: req.id,
          result: {
            session: { id: sid, agentId: 'claude', projectPath: '/p', title: sid, status: 'ready', origin: 'user', updatedAt: 10 },
            entries: [{ id: `e:${sid}`, kind: 'user', content: [{ type: 'text', text: sid }] }],
            seq: 1,
          },
        }));
        return;
      }
      queueMicrotask(() => client.receive({ type: 'response', id: req.id, result: [] }));
    },
  });

  store.setForeground(true);
  store.setNetworkCost('free');
  await store.reconnect('h1');
  await waitFor(() => store.sessions.length === 2);

  await clock.pass(DEFAULT_READ_AHEAD_LIMITS.idleMs);
  await snapSentPromise;
  // Session is deleted on computer while read-ahead snapshot is in flight.
  store.clients.get('h1').receive({ type: 'event', event: { type: 'session.removed', sessionId: 's-del' } });
  releaseSnap();
  await waitFor(() => store.deviceCache.thread('h1', 's-keep') !== undefined);
  assert.equal(store.deviceCache.thread('h1', 's-del'), undefined);

  // Removing host deletes its cached thread and stops read-ahead.
  await store.removeHost('h1');
  assert.deepEqual(deletedPrefs, ['nf.official.h1']);
  assert.equal(store.deviceCache.thread('h1', 's-keep'), undefined);
  assert.equal((await store.deviceCache.notes('h1')).size, 0);
});

// 19. HarmonyOS DeviceCacheStore: TaskPool background offloading wiring check
test('DeviceCacheStore offloads read-ahead notes, write, and session deletion onto taskpool.execute', () => {
  const src = readFileSync(new URL('../main/ets/state/DeviceCacheStore.ets', import.meta.url), 'utf8');
  assert.match(src, /import\s*\{[^}]*taskpool[^}]*\}\s*from\s*'@kit\.ArkTS'/);
  assert.match(src, /@Concurrent\s*\n\s*function\s+runLoadNotesTask/);
  assert.match(src, /@Concurrent\s*\n\s*function\s+runWriteReadAheadTask/);
  assert.match(src, /@Concurrent\s*\n\s*function\s+runRemoveSessionsTask/);
  assert.match(src, /taskpool\.execute\(/);
});

// 20. HarmonyOS AppStore: resumed connection restores read-ahead and user wait on host B cancels host A read-ahead
test('AppStore resumes read-ahead on resumed connections and cancels across hosts when user waits on another host', async (t) => {
  const folder = makeFolder(t);
  const clock = new HandClock();
  const app = openApp(undefined, {
    APPEARANCE_KEY_STAR_RECORD: 'k_star',
    isSessionPending,
    relayRegions: {
      relayOn: false,
      onStateChange: null,
      officialPinOf: () => null,
      networkChanged: () => {},
      setHostRoutePreference: () => {},
      registerOwnRelays: () => {},
      resolveEndpoints: () => [],
      signedList: () => null,
      preferSponsorMessage: () => null,
      preferredRegions: () => [],
      hostRelayStatus: () => null,
      sponsorNode: () => null,
      preferring: () => ({ kind: 'auto' }),
    },
    refreshAccountComputers: async () => [],
    refreshOwnRelayComputers: async () => [],
    removeAgentInboxHost: (st) => st,
    removeFromSequence: (item, seq) => seq.filter((x) => x !== item),
    removePrefixFromSequence: (prefix, seq) => seq.filter((x) => !x.startsWith(prefix)),
    homeHostFoldKey: (id) => `host:${id}`,
    HOME_DISPLAY_STORAGE_KEYS: { hostOrder: 'k_ho', flatProjectOrder: 'k_fpo' },
    LiveHost: {
      forgetHost: async () => {},
      loadScopeHosts: async () => [],
      loadPairedHosts: async () => ({ hosts: [], unreadable: [], removable: [] }),
    },
    writeAppearancePref: () => {},
    writeHomeFolds: () => {},
    writeStoredStringListPref: () => {},
  });
  const { store } = app;
  store.readAheadClock = clock;
  store.deviceCache = new DeviceCache(folder, diskFiles());
  t.after(() => { store.closeConnections(); store.deviceCache?.close(); });

  const cancelledA = [];
  let holdSnapA = true;
  let snapARequested;
  const snapARequestedPromise = new Promise((r) => { snapARequested = r; });
  let releaseWaitB;

  store.connections.clear();
  store.clients.clear();
  store.hosts = [
    { id: 'hA', name: 'HostA', connection: 'direct', signal: 'connecting' },
    { id: 'hB', name: 'HostB', connection: 'direct', signal: 'connecting' },
  ];
  store.savedHosts.set('hA', { id: 'hA', name: 'HostA', addresses: [] });
  store.savedHosts.set('hB', { id: 'hB', name: 'HostB', addresses: [] });
  store.newLink = (id) => ({
    carriesBytes: true,
    personalAgentSupported: false,
    sessionListDeltaSupported: false,
    connectionGeneration: 1,
    cancelRequest(reqId) { if (id === 'hA') cancelledA.push(reqId); },
    disconnect() {},
    retry() {},
    setForeground() {},
    networkChanged() {},
    setDesktopLocked() {},
    connect: async (host) => { store.connected(host, false, 'dev-1'); },
    async send(raw) {
      const req = JSON.parse(raw);
      const client = store.clients.get(id);
      if (answerClockRead(client, req)) return;
      if (req.method === 'sessions.list') {
        const list = id === 'hA'
          ? [{ id: 'sa1', agentId: 'claude', projectPath: '/p', title: 'A1', status: 'ready', origin: 'user', createdAt: 1, updatedAt: 10 }]
          : [];
        queueMicrotask(() => client.receive({ type: 'response', id: req.id, result: list }));
        return;
      }
      if (id === 'hA' && req.method === 'sessions.snapshot') {
        if (holdSnapA) {
          snapARequested();
          return; // stays in flight until cancelled
        }
        queueMicrotask(() => client.receive({
          type: 'response',
          id: req.id,
          result: {
            session: { id: 'sa1', agentId: 'claude', projectPath: '/p', title: 'A1', status: 'ready', origin: 'user', updatedAt: 10 },
            entries: [{ id: 'e:a1', kind: 'user', content: [{ type: 'text', text: 'A1' }] }],
            seq: 1,
          },
        }));
        return;
      }
      if (id === 'hB' && req.method === 'sessions.open') {
        await new Promise((r) => { releaseWaitB = r; });
        queueMicrotask(() => client.receive({
          type: 'response',
          id: req.id,
          result: {
            session: { id: 'sb1', agentId: 'claude', projectPath: '/p', title: 'B1', status: 'ready', origin: 'user', updatedAt: 1 },
            entries: [],
            seq: 1,
          },
        }));
        return;
      }
      queueMicrotask(() => client.receive({ type: 'response', id: req.id, result: [] }));
    },
  });

  store.setForeground(true);
  store.setNetworkCost('free');
  await store.reconnect('hA');
  await store.reconnect('hB');
  await waitFor(() => store.sessions.length === 1);

  // Brief disconnect followed by resumed connection without needing full list reload resumes read-ahead.
  store.readAheads.get('hA').disconnected();
  store.connected(store.savedHosts.get('hA'), true, 'dev-1');
  await clock.pass(DEFAULT_READ_AHEAD_LIMITS.idleMs);
  await snapARequestedPromise;

  // User starts a watched request on host B -> host A's in-flight read-ahead is cancelled immediately.
  const openB = store.clients.get('hB').call(store.clients.get('hB').wire.request('sessions.open', { sessionId: 'sb1' }));
  await waitFor(() => cancelledA.length === 1);

  // Once host B finishes, host A resumes after idle and caches sa1.
  holdSnapA = false;
  releaseWaitB();
  await openB;
  await clock.pass(DEFAULT_READ_AHEAD_LIMITS.idleMs);
  await waitFor(() => store.deviceCache.thread('hA', 'sa1') !== undefined);
});

// 21. Part 1: streamed read-ahead bypasses UI JSON parse/deliver and decodes + writes inside background task
test('streamed read-ahead delivers raw bytes straight to background write without JSON parsing on UI thread', async (t) => {
  const folder = makeFolder(t);
  const crypto = kit.currentCryptoPrimitives();
  const hostKey = await crypto.generateX25519KeyPair();
  const deviceKey = await crypto.generateX25519KeyPair();
  const hostId = kit.encodeBase64Url(hostKey.publicKey);
  const { deflateRawSync, inflateRawSync } = await import('node:zlib');

  const wireRequests = [];
  let serverSendJson = null;
  let serverSendBytes = null;

  const dialDirect = async () => {
    const handshake = await kit.NoiseHandshake.create({ role: 'responder', pattern: 'IK', staticKey: hostKey });
    let frameHandler;
    let channel = null;
    let closed = false;
    const incoming = [];
    const handle = async (val) => {
      if (val.type === 'hello') {
        await channel.send({
          kind: 'json',
          value: {
            type: 'welcome',
            protocol: 4,
            features: ['bytes', 'response-stream'],
            host: { name: 'Mac', platform: 'darwin', version: '1.0.0' },
            device: { id: 'dev-1' },
            addresses: [{ host: '127.0.0.1', port: 1234 }],
            resume: 'tok',
          },
        });
        return;
      }
      if (val.type === 'request') wireRequests.push(val);
    };
    return {
      onFrame(h) { frameHandler = h; },
      onClose() {},
      close() { closed = true; },
      async send(frame) {
        if (closed) throw new Error('Transport closed');
        if (!handshake.finished) {
          await handshake.readMessage(frame);
          const reply = await handshake.writeMessage();
          channel = new kit.EncryptedChannel(await handshake.split(), {
            write(bytes) { frameHandler?.(bytes); },
            message(msg) { if (msg.kind === 'json') incoming.push(msg.value); },
            end() {},
          });
          serverSendJson = (value) => channel.send({ kind: 'json', value });
          serverSendBytes = (stream, data) => channel.send({ kind: 'bytes', stream, data });
          frameHandler?.(reply);
          return;
        }
        await channel.receive(frame);
        while (incoming.length > 0) await handle(incoming.shift());
      },
    };
  };

  let connected = false;
  let client;
  const uiDelivered = [];
  const link = new kit.HostLink(
    {
      dialDirect: () => dialDirect(),
      dialRelay: () => Promise.reject(new Error('No relay')),
    },
    {
      device: { name: 'Phone', model: 'Harmony' },
      appVersion: '1.0.0',
      osVersion: 'HarmonyOS',
    },
    {
      onState: (sig) => { if (sig === 'connected') connected = true; },
      onConnected: () => { connected = true; },
      onReceive: (raw) => {
        uiDelivered.push(raw);
        client.receive(JSON.parse(raw));
      },
      onDisconnect: () => {},
    },
    {
      async inflate(bytes) { return new Uint8Array(inflateRawSync(bytes)); },
    },
  );
  t.after(() => link.close());

  client = new HostSessions(
    'mac',
    'Mac',
    (raw, upload, onRaw) => link.send(raw, upload, onRaw),
    () => {},
    (reqId) => link.cancelRequest(reqId),
  );
  t.after(() => client.close());

  const files = diskFiles();
  const bgInputs = [];
  const bgOps = {
    async loadNotes(_h, tf, nf, hid) {
      const { loadNotesFromFiles } = await import('../main/ets/state/DeviceCache.ts');
      return loadNotesFromFiles(files, tf, nf, hid);
    },
    async writeReadAhead(input) {
      bgInputs.push(input);
      const { writeReadAheadToFiles } = await import('../main/ets/state/DeviceCache.ts');
      return writeReadAheadToFiles(files, input);
    },
    async removeSessions(_h, tf, nf, hid, keys, known) {
      const { removeSessionsFromFiles } = await import('../main/ets/state/DeviceCache.ts');
      return removeSessionsFromFiles(files, tf, nf, hid, keys, known);
    },
  };

  const clock = new HandClock();
  const cache = new DeviceCache(folder, files, undefined, 2000, 10000, bgOps);
  t.after(() => cache.close());
  const readAheadIds = [];
  const summaries = new Map([
    ['s-stream', listedSummary('s-stream', { updatedAt: 42 })],
    ['s-bad', listedSummary('s-bad', { updatedAt: 41 })],
    ['s-mismatch', listedSummary('s-mismatch', { updatedAt: 40 })],
  ]);
  const ahead = new ThreadReadAhead(
    'mac',
    cache,
    {
      summaries: () => summaries,
      isInFront: () => true,
      isAwaited: () => false,
      network: () => ({ isExpensive: false, isConstrained: false }),
      follows: () => false,
      didReadAhead: (id) => readAheadIds.push(id),
    },
    (sid) => {
      const h = client.startReadAhead(sid);
      return { promise: h.promise, cancel: () => client.cancelRequest(h.requestId) };
    },
    DEFAULT_READ_AHEAD_LIMITS,
    clock,
  );
  t.after(() => ahead.stop());

  link.start({ id: hostId, hostKey: hostId, name: 'Mac', addresses: [{ host: '127.0.0.1', port: 1234 }] }, deviceKey);
  await waitFor(() => connected);
  ahead.connected();
  ahead.synced();
  await clock.pass(DEFAULT_READ_AHEAD_LIMITS.idleMs);

  // 1. Valid deflated response.stream for s-stream: must bypass uiDelivered and pass rawSnapshotBytes to bgOps.
  await waitFor(() => wireRequests.length === 1);
  assert.equal(wireRequests[0].params.sessionId, 's-stream');
  const validPayload = Buffer.from(JSON.stringify({
    session: { id: 's-stream', agentId: 'codex', projectPath: '/p', status: 'ready', title: 'Streamed', updatedAt: 42 },
    entries: [{ id: 'e:stream', kind: 'user', content: [{ type: 'text', text: 'streamed-body' }] }],
    seq: 7,
  }), 'utf8');
  const deflated = new Uint8Array(deflateRawSync(validPayload));
  await serverSendJson({ type: 'response.stream', id: wireRequests[0].id, stream: 2, size: deflated.length, encoding: 'deflate' });
  await serverSendBytes(2, deflated);
  await serverSendJson({ type: 'stream.end', stream: 2 });

  // 2. Corrupted JSON bytes for s-bad: refused and never written.
  await waitFor(() => wireRequests.length === 2);
  assert.equal(wireRequests[1].params.sessionId, 's-bad');
  const badBytes = Buffer.from('{not valid json', 'utf8');
  await serverSendJson({ type: 'response.stream', id: wireRequests[1].id, stream: 4, size: badBytes.length });
  await serverSendBytes(4, new Uint8Array(badBytes));
  await serverSendJson({ type: 'stream.end', stream: 4 });

  // 3. Mismatched session id for s-mismatch: refused and never written.
  await waitFor(() => wireRequests.length === 3);
  assert.equal(wireRequests[2].params.sessionId, 's-mismatch');
  const wrongIdBytes = Buffer.from(JSON.stringify({
    session: { id: 'other-session', agentId: 'codex', projectPath: '/p', status: 'ready', title: 'Wrong', updatedAt: 40 },
    entries: [{ id: 'e:wrong', kind: 'user', content: [{ type: 'text', text: 'wrong' }] }],
    seq: 1,
  }), 'utf8');
  await serverSendJson({ type: 'response.stream', id: wireRequests[2].id, stream: 6, size: wrongIdBytes.length });
  await serverSendBytes(6, new Uint8Array(wrongIdBytes));
  await serverSendJson({ type: 'stream.end', stream: 6 });

  await ahead.finishReading();
  assert.deepEqual(readAheadIds, ['s-stream']);
  assert.equal(uiDelivered.length, 0, 'streamed read-ahead must never pass through UI onReceive');
  assert.equal(bgInputs.length, 3);
  assert.equal(bgInputs[0].thread, undefined);
  assert.ok(bgInputs[0].rawSnapshotBytes instanceof Uint8Array);
  assert.equal(cache.thread('mac', 's-stream')?.thread.entries[0]?.text, 'streamed-body');
  assert.equal((await cache.notes('mac')).get('s-stream')?.updatedAt, 42);
  assert.equal(cache.thread('mac', 's-bad'), undefined);
  assert.equal(cache.thread('mac', 's-mismatch'), undefined);

  // Refused sessions are not requested again until their summary changes.
  ahead.update();
  await clock.pass(DEFAULT_READ_AHEAD_LIMITS.idleMs);
  await ahead.finishReading();
  assert.equal(wireRequests.length, 3);

  // Unregistered regular streamed request still goes through normal deliver/onReceive unchanged.
  const regularReq = client.wire.listFiles('/p');
  const regularPromise = client.call(regularReq);
  await waitFor(() => wireRequests.length === 4);
  const regularBytes = Buffer.from(JSON.stringify({ paths: ['a.ts'], truncated: false }), 'utf8');
  await serverSendJson({ type: 'response.stream', id: wireRequests[3].id, stream: 8, size: regularBytes.length });
  await serverSendBytes(8, new Uint8Array(regularBytes));
  await serverSendJson({ type: 'stream.end', stream: 8 });
  const regularRes = await regularPromise;
  assert.deepEqual(regularRes.fileList?.paths, ['a.ts']);
  assert.equal(uiDelivered.length, 1);
});

// 22. Part 1: LiveSessions.allSummaries() reuses mapped SessionSummary per unchanged raw object and prunes removed ones
test('LiveSessions.allSummaries caches unchanged summary objects and drops removed entries', () => {
  const wire = new LiveSessions('h1', 'Mac');
  const listReq = wire.listSessions();
  wire.receive({
    type: 'response',
    id: listReq.id,
    result: [
      { id: 's1', agentId: 'codex', projectPath: '/p', title: 'One', status: 'ready', updatedAt: 10 },
      { id: 's2', agentId: 'codex', projectPath: '/p', title: 'Two', status: 'ready', updatedAt: 20 },
    ],
  });
  const first = wire.allSummaries();
  const s1First = first.get('s1');
  const s2First = first.get('s2');
  assert.ok(s1First && s2First);

  // Single summary event updates only s1; s2 raw object is untouched so allSummaries() reuses s2First.
  wire.receive({
    type: 'event',
    event: {
      type: 'session.summary',
      summary: { id: 's1', agentId: 'codex', projectPath: '/p', title: 'One updated', status: 'running', updatedAt: 15 },
    },
  });
  const second = wire.allSummaries();
  assert.equal(second.get('s2'), s2First);
  assert.notEqual(second.get('s1'), s1First);
  assert.equal(second.get('s1')?.updatedAt, 15);

  // Removing s2 drops it from the cache too.
  wire.receive({ type: 'event', event: { type: 'session.removed', sessionId: 's2' } });
  const third = wire.allSummaries();
  assert.equal(third.has('s2'), false);
  assert.equal(third.get('s1'), second.get('s1'));
});

// 23. Part 1: HostDownloads clears raw response registrations on cancelRequest, fail, and close
test('HostDownloads clears raw response handlers on cancel, stream error, and close', async () => {
  const { HostDownloads } = await import('../../../yuyu_kit/src/main/ets/protocol/HostDownloads.ts');
  const delivered = [];
  const cancelled = [];
  const rawSeen = [];
  const downloads = new HostDownloads(
    (msg) => delivered.push(JSON.parse(msg)),
    (stream) => cancelled.push(stream),
  );

  // Cancel clears handler and emits stream.cancel.
  downloads.expectRawResponse(1, (b) => rawSeen.push([1, b]));
  assert.equal(downloads.hasRawResponse(1), true);
  downloads.beginResponse(1, 2, 10, false);
  downloads.cancelRequest(1);
  assert.equal(downloads.hasRawResponse(1), false);
  assert.deepEqual(cancelled, [2]);

  // Stream error (fail) clears handler and delivers protocol error.
  downloads.expectRawResponse(2, (b) => rawSeen.push([2, b]));
  downloads.beginResponse(2, 4, 10, false);
  await downloads.end(4, false, { code: 'stream', message: 'reset' });
  assert.equal(downloads.hasRawResponse(2), false);
  assert.equal(delivered.at(-1)?.type, 'error');
  assert.equal(delivered.at(-1)?.id, 2);

  // Close clears both active and pending raw registrations.
  downloads.expectRawResponse(3, (b) => rawSeen.push([3, b]));
  downloads.expectRawResponse(4, (b) => rawSeen.push([4, b]));
  downloads.beginResponse(3, 6, 10, false);
  downloads.close();
  assert.equal(downloads.hasRawResponse(3), false);
  assert.equal(downloads.hasRawResponse(4), false);
  assert.deepEqual(rawSeen, []);
});

// 24. Part 3: removed/rejected wipes host cache and stops read-ahead, while other_account/offline keep cache, and reconnect restarts read-ahead
test('AppStore clears host cache on removed and rejected states, preserves it on other_account/offline, and restarts read-ahead on reconnect', async (t) => {
  const folder = makeFolder(t);
  const clock = new HandClock();
  const summaries = [
    { id: 's1', agentId: 'claude', projectPath: '/p', title: 'S1', status: 'ready', origin: 'user', createdAt: 1, updatedAt: 10 },
  ];
  let createdLink = null;
  let appStore = null;
  class StubLiveHost {
    constructor(_opts, callbacks) {
      this.callbacks = callbacks;
      this.carriesBytes = true;
      this.personalAgentSupported = false;
      this.sessionListDeltaSupported = false;
      this.connectionGeneration = 1;
      createdLink = this;
    }
    cancelRequest() {}
    disconnect() {}
    retry() {}
    setForeground() {}
    networkChanged() {}
    setDesktopLocked() {}
    async connect(host) {
      this.callbacks.onConnected(host, false, 'dev-1');
    }
    async send(raw) {
      const req = JSON.parse(raw);
      const client = appStore.clients.get('h1');
      if (answerClockRead(client, req)) return;
      if (req.method === 'sessions.list') {
        queueMicrotask(() => client.receive({ type: 'response', id: req.id, result: summaries }));
        return;
      }
      if (req.method === 'sessions.snapshot') {
        const sid = req.params.sessionId;
        queueMicrotask(() => client.receive({
          type: 'response',
          id: req.id,
          result: {
            session: { id: sid, agentId: 'claude', projectPath: '/p', title: sid, status: 'ready', origin: 'user', updatedAt: 10 },
            entries: [{ id: `e:${sid}`, kind: 'user', content: [{ type: 'text', text: 'cached-s1' }] }],
            seq: 1,
          },
        }));
        return;
      }
      queueMicrotask(() => client.receive({ type: 'response', id: req.id, result: [] }));
    }
    static async forgetHost() {}
    static async loadScopeHosts() { return []; }
    static async loadPairedHosts() { return { hosts: [], unreadable: [], removable: [] }; }
  }

  const deletedPrefs = [];
  const app = openApp(undefined, {
    APPEARANCE_KEY_STAR_RECORD: 'k_star',
    isSessionPending,
    getAppVersionName: () => '0.2.5',
    deviceInfo: { marketName: 'Mate', productModel: 'Mate', osFullName: 'HarmonyOS' },
    RELAY_URL: 'https://relay.example',
    ownRelayEndpoint: () => null,
    relayRegions: {
      relayOn: false,
      onStateChange: null,
      officialPinOf: () => null,
      networkChanged: () => {},
      failed: () => {},
      setHostRoutePreference: () => {},
      registerOwnRelays: () => {},
      resolveEndpoints: () => [],
      signedList: () => null,
      preferSponsorMessage: () => null,
      preferredRegions: () => [],
      hostRelayStatus: () => null,
      sponsorNode: () => null,
      preferring: () => ({ kind: 'auto' }),
      mainCredential: async () => null,
      token: async () => null,
      resolveTargets: () => [],
      dialed: () => {},
      regionPenalty: () => 0,
      isRelayBarred: () => false,
      noteDrain: () => {},
    },
    refreshAccountComputers: async () => [],
    refreshOwnRelayComputers: async () => [],
    removeAgentInboxHost: (st) => st,
    removeFromSequence: (item, seq) => seq.filter((x) => x !== item),
    removePrefixFromSequence: (prefix, seq) => seq.filter((x) => !x.startsWith(prefix)),
    homeHostFoldKey: (id) => `host:${id}`,
    HOME_DISPLAY_STORAGE_KEYS: { hostOrder: 'k_ho', flatProjectOrder: 'k_fpo' },
    LiveHost: StubLiveHost,
    deleteAppearancePref: key => deletedPrefs.push(key),
    writeAppearancePref: () => {},
    writeHomeFolds: () => {},
    writeStoredStringListPref: () => {},
  });
  const { store } = app;
  appStore = store;
  store.readAheadClock = clock;
  store.deviceCache = new DeviceCache(folder, diskFiles());
  store.scheduleNotificationSync = () => {};
  t.after(() => { store.closeConnections(); store.deviceCache?.close(); });

  store.connections.clear();
  store.clients.clear();
  store.hosts = [{ id: 'h1', name: 'Mac', connection: 'direct', signal: 'connecting' }];
  store.savedHosts.set('h1', { id: 'h1', name: 'Mac', route: 'direct', addresses: [] });

  store.setForeground(true);
  store.setNetworkCost('free');
  await store.reconnect('h1');
  assert.notEqual(createdLink, null);
  await waitFor(() => store.sessions.length === 1);
  await clock.pass(DEFAULT_READ_AHEAD_LIMITS.idleMs);
  await waitFor(() => store.deviceCache.thread('h1', 's1') !== undefined);

  // other_account and offline/unreachable stop reading without deleting cached threads.
  createdLink.callbacks.onState('unreachable', 'other_account');
  assert.notEqual(store.deviceCache.thread('h1', 's1'), undefined);
  assert.equal(store.readAheads.get('h1')?.isReading, false);

  createdLink.callbacks.onState('offline');
  assert.notEqual(store.deviceCache.thread('h1', 's1'), undefined);

  assert.deepEqual(deletedPrefs, []);
  // removed wipes the host cache and permanently stops the old ThreadReadAhead.
  createdLink.callbacks.onState('unreachable', 'removed');
  assert.deepEqual(deletedPrefs, ['nf.official.h1']);
  assert.equal(store.readAheads.has('h1'), false, 'removed must stop and discard read-ahead');
  assert.equal(store.deviceCache.thread('h1', 's1'), undefined, 'removed must delete host cached threads');
  assert.equal((await store.deviceCache.notes('h1')).size, 0);

  // Reconnecting creates a fresh ThreadReadAhead that caches s1 again.
  createdLink.callbacks.onConnected(store.savedHosts.get('h1'), false, 'dev-1');
  await waitFor(() => store.readAheads.has('h1'));
  await clock.pass(DEFAULT_READ_AHEAD_LIMITS.idleMs);
  await waitFor(() => store.deviceCache.thread('h1', 's1') !== undefined);

  // rejected also wipes the host cache and stops read-ahead.
  createdLink.callbacks.onState('unreachable', 'rejected');
  assert.deepEqual(deletedPrefs, ['nf.official.h1', 'nf.official.h1']);
  assert.equal(store.readAheads.has('h1'), false, 'rejected must stop and discard read-ahead');
  assert.equal(store.deviceCache.thread('h1', 's1'), undefined, 'rejected must delete host cached threads');
  assert.equal((await store.deviceCache.notes('h1')).size, 0);
});

// 25. Part 3: sessions archived (including via parent) or removed mid-read never write to disk
test('a session archived or removed mid-read is rejected before writing to disk', async (t) => {
  // 25a. Parent archived mid-read -> bytesWritten stays 0 and restoring still reads it.
  {
    const folder = makeFolder(t);
    const phone = new FakePhone([
      listedSummary('child', { parentId: 'parent' }),
      listedSummary('parent'),
    ], folder);
    t.after(() => phone.close());
    phone.followed.add('parent');
    phone.computer.arriving = () => {
      phone.change('parent', (s) => { s.archivedAt = 5; });
    };
    phone.connect();
    await phone.clock.pass(phone.limits.idleMs);
    await phone.idle();
    assert.deepEqual(phone.computer.asked, ['child']);
    assert.equal(phone.cache.bytesWritten, 0, 'archived mid-read session must never be written to disk');
    assert.deepEqual(phone.saved('child'), []);

    // Restoring parent allows child to be read ahead.
    phone.computer.arriving = null;
    phone.change('parent', (s) => { s.archivedAt = undefined; });
    await phone.idle();
    assert.deepEqual(phone.saved('child'), ['child']);
  }

  // 25b. Session vanishes from summaries mid-read -> bytesWritten stays 0.
  {
    const folder = makeFolder(t);
    const phone = new FakePhone([listedSummary('vanished')], folder);
    t.after(() => phone.close());
    phone.computer.arriving = () => {
      phone.summaryMap.delete('vanished');
    };
    phone.connect();
    await phone.idle();
    assert.deepEqual(phone.computer.asked, ['vanished']);
    assert.equal(phone.cache.bytesWritten, 0, 'removed mid-read session must never be written to disk');
    assert.deepEqual(phone.saved('vanished'), []);
  }
});

// 26. Part 4: user-awaited reads make read-ahead yield and cancel in-flight reads without tripping SlowLineMonitor
test('user-awaited reads yield read-ahead and cancel in-flight reads without tripping SlowLineMonitor', async (t) => {
  const yieldMethods = [
    'sessions.page',
    'sessions.entry',
    'sessions.blob',
    'media.read',
    'artifacts.read',
    'artifacts.file',
    'artifacts.versions',
    'artifacts.openFrame',
    'artifacts.export',
    'artifacts.printPdf',
    'file.read',
    'files.list',
    'files.read',
    'files.search',
    'git.fileDiff',
    'git.pullRequest',
    'git.currentPullRequest',
    'sessions.prepare',
    'sessions.retryEmpty',
    'sessions.search',
    'sessions.find',
    'sessions.pin',
    'projects.pin',
    'tasks.pin',
    'workflows.pin',
    'sessions.markUnread',
    'tasks.get',
    'routines.runNow',
  ];

  // 26a. Every read-ahead yield method flips isAwaited + fires onWaitChange without entering SLOW_WATCHED_METHODS.
  {
    const sent = [];
    let waitChanges = 0;
    let slowChanges = 0;
    const client = new HostSessions(
      'h1',
      'Mac',
      async (raw) => { sent.push(JSON.parse(raw)); },
      () => {},
      () => {},
      () => { slowChanges++; },
      undefined,
      () => { waitChanges++; },
    );
    client.setConnected(true);
    t.after(() => client.close());

    for (const method of yieldMethods) {
      assert.equal(isSlowWatchedMethod(method), false, `${method} must NOT be added to SLOW_WATCHED_METHODS`);
      const beforeChanges = waitChanges;
      const req = client.wire.request(method, null);
      const pending = client.call(req).catch(() => null);
      assert.equal(client.isAwaited, true, `${method} must flip client.isAwaited to true`);
      assert.equal(waitChanges, beforeChanges + 1, `${method} must fire onWaitChange on wait enter`);
      assert.equal(client.isSlow, false);
      client.receive({ type: 'response', id: req.id, result: {} });
      await pending;
      assert.equal(client.isAwaited, false, `${method} must clear client.isAwaited on reply`);
      assert.equal(waitChanges, beforeChanges + 2, `${method} must fire onWaitChange on wait exit`);
    }
    assert.equal(slowChanges, 0);
    assert.equal(sent.some((r) => r.method === 'projects.noProject'), false, 'yield reads must never trigger slow probe');

    // Overlapping slow-watched and read-ahead-yield calls keep isAwaited true until BOTH finish.
    const yieldReq = client.wire.request('sessions.page', { sessionId: 's1', before: 5 });
    const slowReq = client.wire.request('sessions.open', { sessionId: 's1' });
    const pYield = client.call(yieldReq).catch(() => null);
    const pSlow = client.call(slowReq).catch(() => null);
    assert.equal(client.isAwaited, true);
    client.receive({ type: 'response', id: slowReq.id, result: {} });
    await pSlow;
    assert.equal(client.isAwaited, true, 'isAwaited stays true while yield read is still in flight');
    client.receive({ type: 'response', id: yieldReq.id, result: {} });
    await pYield;
    assert.equal(client.isAwaited, false);

    // Closing the client while a yield read is in flight clears isAwaited cleanly.
    const dangling = client.wire.request('files.read', { projectPath: '/p', path: 'a.ts' });
    const pDangling = client.call(dangling).catch(() => null);
    assert.equal(client.isAwaited, true);
    client.close();
    await pDangling;
    assert.equal(client.isAwaited, false);
  }

  // 26b. End-to-end: an in-flight read-ahead snapshot is cancelled on the wire when user triggers a yield read,
  // and resumes automatically once the user read finishes.
  {
    const folder = makeFolder(t);
    const clock = new HandClock();
    const cache = new DeviceCache(folder, diskFiles());
    const sent = [];
    const cancelled = [];
    let ahead = null;
    const client = new HostSessions(
      'h1',
      'Mac',
      async (raw) => { sent.push(JSON.parse(raw)); },
      () => {},
      (reqId) => { cancelled.push(reqId); },
      () => {},
      undefined,
      () => { ahead?.update(); },
    );
    client.setConnected(true);
    const summaries = new Map([['s1', listedSummary('s1', { hostId: 'h1', updatedAt: 10 })]]);
    ahead = new ThreadReadAhead(
      'h1',
      cache,
      {
        summaries: () => summaries,
        isInFront: () => true,
        isAwaited: () => client.isAwaited,
        network: () => ({ isExpensive: false, isConstrained: false }),
        follows: () => false,
        didReadAhead: () => {},
      },
      (sid) => {
        const active = client.startReadAhead(sid);
        return { promise: active.promise, cancel: () => client.cancelRequest(active.requestId) };
      },
      DEFAULT_READ_AHEAD_LIMITS,
      clock,
    );
    t.after(() => { ahead.stop(); client.close(); cache.close(); });

    ahead.connected();
    ahead.synced();
    await clock.pass(DEFAULT_READ_AHEAD_LIMITS.idleMs);
    await waitFor(() => sent.some((r) => r.method === 'sessions.snapshot'));
    const firstSnap = sent.find((r) => r.method === 'sessions.snapshot');

    // User loads older history (`sessions.page`) while read-ahead snapshot is in flight.
    const pageReq = client.wire.page('s1', 5);
    const pagePromise = client.call(pageReq).catch(() => null);
    assert.ok(cancelled.includes(firstSnap.id), 'in-flight read-ahead must be cancelled on the wire when user awaits sessions.page');
    assert.equal(ahead.isReading, false);

    // User read finishes -> read-ahead resumes after idleMs and caches s1.
    client.receive({ type: 'response', id: pageReq.id, result: { entries: [], hasMore: false } });
    await pagePromise;
    await clock.pass(DEFAULT_READ_AHEAD_LIMITS.idleMs);
    await waitFor(() => sent.filter((r) => r.method === 'sessions.snapshot').length === 2);
    const secondSnap = sent.filter((r) => r.method === 'sessions.snapshot')[1];
    client.receive({
      type: 'response',
      id: secondSnap.id,
      result: {
        session: { id: 's1', agentId: 'codex', projectPath: '/tmp/project', title: 'S1', status: 'ready', origin: 'user', updatedAt: 10 },
        entries: [{ id: 'e:1', kind: 'user', content: [{ type: 'text', text: 'resumed' }] }],
        seq: 1,
      },
    });
    await ahead.finishReading();
    assert.notEqual(cache.thread('h1', 's1'), undefined);
  }
});

// 27. Part 4: background and event-driven RPCs must NOT make read-ahead yield
test('background and event-driven RPCs do not make read-ahead yield', async (t) => {
  const backgroundMethods = [
    'sessions.list',
    'tasks.sessions',
    'artifacts.list',
    'artifacts.comments',
    'git.status',
    'git.changes',
    'agents.list',
    'projects.noProject',
  ];
  const folder = makeFolder(t);
  const clock = new HandClock();
  const cache = new DeviceCache(folder, diskFiles());
  const sent = [];
  const cancelled = [];
  let waitChanges = 0;
  let ahead = null;
  const client = new HostSessions(
    'h1',
    'Mac',
    async (raw) => { sent.push(JSON.parse(raw)); },
    () => {},
    (reqId) => { cancelled.push(reqId); },
    () => {},
    undefined,
    () => { waitChanges++; ahead?.update(); },
  );
  client.setConnected(true);
  const summaries = new Map([['s1', listedSummary('s1', { hostId: 'h1', updatedAt: 10 })]]);
  ahead = new ThreadReadAhead(
    'h1',
    cache,
    {
      summaries: () => summaries,
      isInFront: () => true,
      isAwaited: () => client.isAwaited,
      network: () => ({ isExpensive: false, isConstrained: false }),
      follows: () => false,
      didReadAhead: () => {},
    },
    (sid) => {
      const active = client.startReadAhead(sid);
      return { promise: active.promise, cancel: () => client.cancelRequest(active.requestId) };
    },
    DEFAULT_READ_AHEAD_LIMITS,
    clock,
  );
  t.after(() => { ahead.stop(); client.close(); cache.close(); });

  ahead.connected();
  ahead.synced();
  await clock.pass(DEFAULT_READ_AHEAD_LIMITS.idleMs);
  await waitFor(() => sent.some((r) => r.method === 'sessions.snapshot'));
  const snap = sent.find((r) => r.method === 'sessions.snapshot');

  for (const method of backgroundMethods) {
    const req = client.wire.request(method, null);
    const p = client.call(req).catch(() => null);
    assert.equal(client.isAwaited, false, `background/event method ${method} must NOT flip isAwaited`);
    assert.equal(waitChanges, 0, `background/event method ${method} must NOT fire onWaitChange`);
    assert.deepEqual(cancelled, [], `background/event method ${method} must NOT cancel in-flight read-ahead`);
    client.receive({ type: 'response', id: req.id, result: {} });
    await p;
  }

  client.receive({
    type: 'response',
    id: snap.id,
    result: {
      session: { id: 's1', agentId: 'codex', projectPath: '/tmp/project', title: 'S1', status: 'ready', origin: 'user', updatedAt: 10 },
      entries: [{ id: 'e:1', kind: 'user', content: [{ type: 'text', text: 'uninterrupted' }] }],
      seq: 1,
    },
  });
  await ahead.finishReading();
  assert.notEqual(cache.thread('h1', 's1'), undefined);
});


// 28. Background writeReadAhead cancellation/error skips that session and keeps reading the rest
test('background writeReadAhead failure skips that session and reads subsequent sessions without unhandled rejection', async (t) => {
  const folder = makeFolder(t);
  const files = diskFiles();
  const clock = new HandClock();
  const unhandled = [];
  const onUnhandled = (err) => unhandled.push(err);
  process.on('unhandledRejection', onUnhandled);
  t.after(() => process.off('unhandledRejection', onUnhandled));

  const bgOps = {
    async loadNotes(_h, tf, nf, hid) {
      const { loadNotesFromFiles } = await import('../main/ets/state/DeviceCache.ts');
      return loadNotesFromFiles(files, tf, nf, hid);
    },
    async writeReadAhead(input) {
      if (input.sessionId === 's1') {
        throw new Error('TaskPool task cancelled by system');
      }
      const { writeReadAheadToFiles } = await import('../main/ets/state/DeviceCache.ts');
      return writeReadAheadToFiles(files, input);
    },
    async removeSessions(_h, tf, nf, hid, keys, known) {
      const { removeSessionsFromFiles } = await import('../main/ets/state/DeviceCache.ts');
      return removeSessionsFromFiles(files, tf, nf, hid, keys, known);
    },
  };

  const cache = new DeviceCache(folder, files, undefined, 2000, 10000, bgOps);
  t.after(() => cache.close());
  const asked = [];
  const readAheadIds = [];
  const summaries = new Map([
    ['s1', listedSummary('s1', { updatedAt: 20 })],
    ['s2', listedSummary('s2', { updatedAt: 10 })],
  ]);
  const ahead = new ThreadReadAhead(
    'mac',
    cache,
    {
      summaries: () => summaries,
      isInFront: () => true,
      isAwaited: () => false,
      network: () => ({ isExpensive: false, isConstrained: false }),
      follows: () => false,
      didReadAhead: (id) => readAheadIds.push(id),
    },
    (sid) => {
      asked.push(sid);
      return {
        promise: Promise.resolve(makeThread(sid, { updatedAt: summaries.get(sid).updatedAt, text: `body-${sid}` })),
        cancel: () => {},
      };
    },
    DEFAULT_READ_AHEAD_LIMITS,
    clock,
  );
  t.after(() => ahead.stop());

  ahead.connected();
  ahead.synced();
  await clock.pass(DEFAULT_READ_AHEAD_LIMITS.idleMs);
  await ahead.finishReading();
  await new Promise((r) => setTimeout(r, 10));

  assert.deepEqual(unhandled, []);
  assert.deepEqual(asked, ['s1', 's2']);
  assert.deepEqual(readAheadIds, ['s2']);
  assert.equal(cache.thread('mac', 's1'), undefined);
  assert.equal(cache.thread('mac', 's2')?.thread?.entries?.[0]?.text, 'body-s2');
});

// 29. Cancelling or closing during async inflate drops the raw response instead of falling back to UI thread
test('HostDownloads drops inflated raw response when cancelled or closed mid-inflate', async () => {
  const { HostDownloads } = await import('../../../yuyu_kit/src/main/ets/protocol/HostDownloads.ts');
  const delivered = [];
  const rawSeen = [];
  const failures = [];
  let releaseInflate = null;
  let inflateStarted = null;
  const resetGate = () => new Promise((resolve) => { inflateStarted = resolve; });
  const downloads = new HostDownloads(
    (msg) => delivered.push(JSON.parse(msg)),
    () => {},
    {
      async inflate() {
        inflateStarted?.();
        return await new Promise((resolve) => { releaseInflate = resolve; });
      },
    },
    (id, cause) => failures.push([id, cause]),
  );

  // Case 1: cancelRequest while inflate is suspended.
  const payload = new Uint8Array(Buffer.from(JSON.stringify({ session: { id: 's1' }, entries: [] }), 'utf8'));
  let started = resetGate();
  downloads.expectRawResponse(1, (b) => rawSeen.push([1, b]));
  downloads.beginResponse(1, 2, 4, true);
  downloads.append(2, Uint8Array.of(1, 2, 3, 4));
  const ending1 = downloads.end(2, true);
  await started;
  downloads.cancelRequest(1);
  releaseInflate(payload);
  await ending1;
  assert.deepEqual(rawSeen, []);
  assert.deepEqual(delivered, []);

  // Case 2: close() while inflate is suspended.
  started = resetGate();
  downloads.expectRawResponse(2, (b) => rawSeen.push([2, b]));
  downloads.beginResponse(2, 4, 4, true);
  downloads.append(4, Uint8Array.of(5, 6, 7, 8));
  const ending2 = downloads.end(4, true);
  await started;
  downloads.close();
  assert.deepEqual(failures, [[2, 'transport']]);
  assert.equal(downloads.active.size, 0);
  assert.equal(downloads.allocated, 0);
  assert.equal(downloads.rawResponseHandlers.size, 0);
  downloads.expectRawResponse(2, b => rawSeen.push([2, b]));
  downloads.beginResponse(2, 4, 1, false);
  releaseInflate(payload);
  await ending2;
  assert.deepEqual(rawSeen, []);
  downloads.append(4, Uint8Array.of(7));
  await downloads.end(4, true);
  assert.deepEqual(rawSeen, [[2, Uint8Array.of(7)]]);
  assert.deepEqual(failures, [[2, 'transport']]);
  assert.deepEqual(delivered, []);
});
