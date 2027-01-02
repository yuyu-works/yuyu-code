import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { openApp } from '../../../entry/src/test/app-store.mjs';
import { isSessionPending } from '../../../entry/src/main/ets/state/RequestStore.ts';
import { HostLink } from '../main/ets/protocol/HostLink.ts';
import { HostSessions } from '../../../entry/src/main/ets/state/HostSessions.ts';
import { LiveSessions } from '../../../entry/src/main/ets/state/LiveSessions.ts';
import { withSessionChanges } from '../../../entry/src/main/ets/state/SessionUpdates.ts';
import { exitCodeFromSummary, hostFailureReason, sessionBoardWork } from '../main/ets/model/SessionMenuModel.ts';

const task = { id: 't', kind: 'shell', status: 'running' };
function agent(id, parentId = 'p', change = {}) {
  return { id: 'h/' + id, hostId: 'h', parentId, status: 'running', origin: 'subagent', pendingRequestCount: 0, ...change };
}

function boardApp(background = [task]) {
  const { store } = openApp(new Map(), { isSessionPending });
  const id = 'h1/p';
  const host = store.hosts[0];
  const link = store.connections.get(host.id);
  const wire = store.clients.get(host.id).wire;
  store.sessions = [{ id, hostId: host.id, origin: 'user', status: 'ready' }];
  store.readySession = id;
  store.threads[id] = { sessionId: id, entries: [], queuedMessages: [], background };
  function refresh() {
    const request = wire.listSessions();
    wire.receive({ type: 'response', id: request.id, result: [] });
  }
  refresh();
  return { store, host, link, wire, refresh, work: () => store.boardWork(id) };
}

test('reconnectWaitsForFreshBoard', () => {
  const { host, wire, work, refresh } = boardApp();
  host.signal = 'reconnecting';
  assert.equal(work().status, 'connecting');
  wire.identify('Mac', 'phone', false);
  host.signal = 'connected';
  assert.equal(work().status, 'updating');
  assert.equal(work().runningCount, 0);
  assert.equal(work().lastCount, 1);
  refresh();
  assert.equal(work().status, 'live');
  assert.equal(work().runningCount, 1);
});

async function missingList(t, succeedOn = Infinity) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const app = boardApp();
  const { store, host, wire } = app;
  const client = store.clients.get(host.id);
  const id = 'h1/p';
  Object.assign(store, {
    activeSessionId: id, activeHost: host, reportSession() {}, refreshWorkflowSuggestions() {},
    refreshBrowserTabs() {}, scheduleNotificationSync() {}, countSessionOpen() {},
  });
  let reads = 0;
  client.cancelRequest = () => {};
  client.call = async request => {
    if (request.method !== 'sessions.list') return {};
    if (++reads < succeedOn) throw new Error('List unavailable');
    return wire.receive({ type: 'response', id: request.id, result: [] });
  };
  wire.identify('Mac', 'phone', false);
  await Promise.all([store.loadSession(id), store.loadHostList(host.id, client)]);
  assert.equal(store.readySession, id);
  assert.equal(reads, 2);
  assert.deepEqual(store.failedListHosts, ['h1']);
  const advance = async ms => {
    t.mock.timers.tick(ms);
    await new Promise(resolve => setImmediate(resolve));
  };
  return { ...app, advance, reads: () => reads };
}

for (const outcome of ['cancelled', 'refused', 'two unreadable replies']) {
  test(`overlapping session lists keep Home readable: ${outcome}`, async t => {
    const { store } = openApp();
    store.refreshPendingAsks = store.scheduleNotificationSync = () => {};
    const sent = [];
    const client = new HostSessions('h1', 'Mac', async raw => {
      const request = JSON.parse(raw);
      if (request.method === 'sessions.list') sent.push(request);
    }, update => store.receiveUpdate('h1', update));
    t.after(() => client.close());
    store.clients.set('h1', client);
    const home = store.loadHostList('h1', client);
    let cancel;
    const page = store.requestHost('h1', 'sessions.list', null, stop => { cancel = stop; });
    assert.equal(sent.length, 2);
    const answer = (request, result) => client.receive({ type: 'response', id: request.id, result });
    const rows = [{ id: 's', agentId: 'codex', title: 'Home', status: 'ready', updatedAt: 5 }];
    if (outcome === 'two unreadable replies') {
      const broken = { revision: 8, full: false, changed: 'not-a-list', removed: [] };
      answer(sent[0], broken);
      answer(sent[1], broken);
      await assert.rejects(page);
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(sent.length, 3);
      assert.equal(client.wire.listRevision, undefined);
      assert.equal(client.wire.sessionListReady, false);
      assert.deepEqual(sent[2].params, {});
      answer(sent[2], rows);
    } else {
      if (outcome === 'cancelled') cancel();
      else client.receive({ type: 'error', id: sent[1].id, error: { code: 'forbidden', message: 'Denied' } });
      await assert.rejects(page);
      answer(sent[0], rows);
    }
    await home;
    assert.equal(client.wire.sessionListReady, true);
    assert.deepEqual(store.sessions.map(row => row.id), ['h1/s']);
    assert.deepEqual(store.failedListHosts, []);
  });
}

test('unreadable non-list session replies keep the board stale until a full list survives resume, while bad rows are skipped', () => {
  const { wire, work } = boardApp();
  const answer = (request, result) => wire.receive({ type: 'response', id: request.id, result });
  const row = { id: 'p', agentId: 'claude', status: 'ready', updatedAt: 100 };
  const full = { revision: 7, full: true, changed: [row], removed: [] };
  const broken = { revision: 8, full: false, changed: 'not-a-list', removed: [] };
  answer(wire.listSessions(), full);
  assert.equal(work().status, 'live');
  // A single malformed delta row is skipped without stalling the board.
  const skipped = answer(wire.listSessions(7), { revision: 7, full: false, changed: [{ id: 'p' }], removed: [] });
  assert.equal(skipped.error, undefined);
  assert.equal(work().status, 'live');
  const oldSuccess = wire.listSessions(7);
  const request = wire.listSessions(wire.listRevision);
  assert.equal(request.params.since, 7);
  assert.equal(answer(request, broken).error.unreadable, true);
  wire.identify('Mac', 'phone', true);
  answer(oldSuccess, full);
  assert.equal(work().status, 'updating');
  assert.equal(wire.needsSessionsSync, true);
  assert.equal(wire.listRevision, undefined);
  const again = wire.listSessions(wire.listRevision);
  assert.deepEqual(again.params, {});
  assert.equal(answer(again, 'not-a-list').error.unreadable, true);
  assert.equal(work().status, 'updating');
  const oldFailure = wire.listSessions();
  answer(wire.listSessions(), { ...full, revision: 9 });
  answer(oldFailure, broken);
  assert.equal(wire.listRevision, 9);
  assert.equal(work().status, 'live');
});

test('visible board recovers after two list failures without leaving the session', async t => {
  const { advance, reads, work, store } = await missingList(t, 3);
  await advance(499);
  assert.equal(reads(), 2);
  assert.equal(work().status, 'updating');
  assert.equal(work().lastCount, 1);
  assert.equal(work().runningCount, 0);
  assert.equal(await store.stopBackgroundTask('h1/p', 't'), false);
  await assert.rejects(store.readTaskOutput('h1/p', 't'));
  await advance(1);
  assert.equal(reads(), 3);
  assert.equal(work().status, 'live');
  assert.equal(work().runningCount, 1);
  await advance(60000);
  assert.equal(reads(), 3);
});

test('visible board list retries are bounded and a new visit starts one new round', async t => {
  const { advance, reads, work, store } = await missingList(t);
  let expected = 2;
  for (const delay of [500, 1000, 2000]) {
    await advance(delay - 1);
    assert.equal(reads(), expected);
    await advance(1);
    assert.equal(reads(), ++expected);
    assert.equal(work().status, 'updating');
  }
  await advance(60000);
  assert.equal(reads(), 5);
  store.closeSession();
  await Promise.all([store.openSession('h1/p'), store.openSession('h1/p')]);
  await advance(500);
  assert.equal(reads(), 6);
  store.closeSession();
  await advance(60000);
  assert.equal(reads(), 6);
});

test('relay and address updates cannot restart exhausted board retries before a new welcome', async t => {
  const { store, host, link, reads, advance } = await missingList(t);
  for (const wait of [500, 1000, 2000]) await advance(wait);
  assert.equal(reads(), 5);
  const client = store.clients.get(host.id);
  client.setConnected = client.cancelCalls = () => {};
  for (const name of ['refreshHostAgents', 'refreshDevices', 'refreshArtifacts', 'syncRelayPrefer',
    'readChangingLists', 'loadSession', 'refreshBots', 'refreshSshServers', 'refreshAgentInbox',
    'refreshPendingDiscovery', 'refreshHostSettings', 'refreshHostRemoteStatus', 'refreshStarState',
    'reconcileHostUpdateOnConnect']) store[name] = () => {};
  Object.assign(host, { route: 'direct', addresses: [], relay: {} });
  link.welcomeGeneration = link.connectionGeneration = 1;
  store.hostConnectionGenByHost.set(host.id, 1);
  store.gitWatchConnections.set(host.id, { link, generation: 1 });
  const live = {
    host, connection: { deviceId: 'phone' }, checkDesktopRelay() {},
    callbacks: { onConnected: (...args) => store.connected(...args) },
  };
  HostLink.prototype.remember.call(live, { type: 'relay.own', own: null });
  await advance(0);
  HostLink.prototype.remember.call(live, { type: 'addresses', addresses: [] });
  await advance(0);
  for (const wait of [500, 1000, 2000]) await advance(wait);
  assert.equal(reads(), 5);
  link.welcomeGeneration++;
  store.connected(host, true, 'phone');
  await advance(0);
  assert.equal(reads(), 7);
  await advance(500);
  assert.equal(reads(), 8);
  store.closeSession();
});

test('manual refresh starts a fresh round after all three board retries', async t => {
  const { store, reads, advance } = await missingList(t);
  for (const wait of [500, 1000, 2000]) await advance(wait);
  store.retryCardList('h1');
  await advance(0);
  assert.equal(reads(), 6);
  for (const wait of [500, 1000, 2000, 60000]) await advance(wait);
  assert.equal(reads(), 9);
  store.closeSession();
});

test('two taps and a host switch cannot keep a board retry for the previous host', async t => {
  const { advance, reads, store } = await missingList(t);
  const late = Promise.withResolvers();
  const old = store.clients.get('h1');
  const call = old.call;
  let retries = 0;
  old.call = async request => {
    if (request.method !== 'sessions.list') return call(request);
    retries++;
    return late.promise;
  };
  store.retryCardList('h1');
  store.retryCardList('h1');
  assert.equal(retries, 1);
  const other = 'h2/p';
  const wire = new LiveSessions('h2', 'Another');
  wire.receive({ type: 'response', id: wire.listSessions().id, result: [] });
  store.hosts.push({ id: 'h2', name: 'Another', signal: 'connected', connection: 'direct' });
  store.clients.set('h2', { wire, cancelRequest() {}, call: async () => ({}) });
  store.sessions.push({ id: other, hostId: 'h2', status: 'ready', origin: 'user' });
  store.threads[other] = { sessionId: other, entries: [], queuedMessages: [], background: [task] };
  await store.openSession(other);
  late.reject(new Error('Old host is still unavailable'));
  await advance(0);
  await advance(5000);
  assert.equal(reads(), 2);
  assert.equal(retries, 1);
  assert.equal(store.boardWork(other).status, 'live');
});

test('terminal refusals override an update restart while a normal shutdown waits', () => {
  const { store, host, link, work } = boardApp();
  host.signal = 'unreachable';
  link.timeToDial = 0;
  store.hostUpdateTrackersByHost.h1 = { status: { phase: 'restarting' } };
  for (const reason of ['removed', 'rejected', 'invalid', 'other_account', 'update_client', 'update_host']) {
    host.connectionReason = reason;
    assert.equal(work().status, 'lost', reason);
  }
  host.connectionReason = 'stopping';
  assert.equal(work().status, 'connecting');
});

test('update restart deadline refreshes the board once without another link event', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1000 });
  const { store, host, work } = boardApp();
  host.signal = 'unreachable';
  store.boardRoundMissed(host.id);
  const status = { current: '1', phase: 'restarting' };
  store.applyHostUpdateStatus(host.id, status);
  t.mock.timers.tick(10000);
  store.applyHostUpdateStatus(host.id, status);
  const before = store.hostUpdatesRevision;
  t.mock.timers.tick(289999);
  assert.equal(store.hostUpdatesRevision, before);
  assert.equal(work().status, 'connecting');
  t.mock.timers.tick(1);
  assert.equal(store.hostUpdatesRevision, before + 1);
  assert.equal(work().status, 'lost');
  t.mock.timers.tick(300000);
  assert.equal(store.hostUpdatesRevision, before + 1);
});

test('foregroundRoundAndAutomaticRetries', () => {
  const { store, host, link, work } = boardApp();
  host.signal = 'offline';
  assert.equal(work().status, 'lost');
  host.signal = 'unreachable';
  store.boardRoundMissed(host.id);
  Object.assign(link, { setForeground(value) { this.timeToDial = value ? 0 : null; } });
  Object.assign(store, { refreshDevices: async () => {}, readChangingLists() {}, connectDeferredPairs() {} });
  store.setForeground(false);
  store.setForeground(true);
  assert.equal(work().status, 'connecting');
  host.connectionReason = 'remote_off';
  assert.equal(work().status, 'lost');
  host.connectionReason = undefined;
  store.boardRoundMissed(host.id);
  assert.equal(work().status, 'lost');
  host.signal = 'connecting';
  assert.equal(work().status, 'lost');
  store.hostUpdateTrackersByHost.h1 = { status: { phase: 'restarting' } };
  assert.equal(work().status, 'connecting');
});

test('returning to an online host retries the failed open of the displayed session once', async () => {
  const { store, host, link, work } = boardApp();
  const id = 'h1/p';
  const client = store.clients.get(host.id);
  let opens = 0;
  client.cancelRequest = () => {};
  client.call = async request => {
    if (request.method === 'sessions.open' && ++opens === 1) throw new Error('Interrupted read');
    return {};
  };
  link.setForeground = () => {};
  Object.assign(store, {
    activeSessionId: id, activeHost: host, refreshDevices: async () => {}, refreshBrowserTabs() {},
    readChangingLists() {}, connectDeferredPairs() {}, reportSession() {}, refreshWorkflowSuggestions() {},
  });
  await store.loadSession(id);
  assert.equal(store.threadError, id);
  assert.equal(work().status, 'updating');
  for (let i = 0; i < 2; i++) {
    store.setForeground(false);
    store.setForeground(true);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(opens, 2);
    assert.equal(work().status, 'live');
  }
});

test('everyStaleInputBlocksLiveActions', async () => {
  for (const change of [
    store => { store.sessions = []; },
    store => { store.clients.clear(); },
    store => { store.readySession = null; },
    store => { store.threads['h1/p'].sessionId = 'h1/other'; },
    store => { store.failedListHosts = ['h1']; },
  ]) {
    const { store, work } = boardApp();
    change(store);
    assert.equal(work().status, 'updating');
    assert.equal(work().runningCount, 0);
    assert.equal(await store.stopBackgroundTask('h1/p', 't'), false);
    await assert.rejects(store.readTaskOutput('h1/p', 't'));
  }
});

test('noWorkInAnyState', () => {
  const { host, store, work } = boardApp([]);
  for (const signal of ['unreachable', 'connecting', 'connected']) {
    host.signal = signal;
    assert.equal(work().hasWork, false);
  }
  store.readySession = null;
  assert.equal(work().hasWork, false);
});

test('board button follows copied work, including compact accessibility', async () => {
  const { all, load, textOn } = await import('./ets-page.mjs');
  const kit = await import('../main/ets/index.ts');
  const strings = load('theme/Strings.ets', kit);
  const words = { ...load('theme/SessionStrings.ets', kit), ...load('yuyu/BoardStrings.ets', strings) };
  const { BoardWorkButton } = load('components/BoardWorkButton.ets', { ...kit, ...words, scaledFont: n => n });
  const { host, store, work } = boardApp();
  host.signal = 'reconnecting';
  const button = Object.assign(new BoardWorkButton.struct(), {
    work: structuredClone(work()), language: 'zh-CN', palette: {}, scaledWidth: n => n,
  });
  assert.match(textOn(button), /正在连接.*上次有 1 项运行中/);
  host.signal = 'connected';
  store.readySession = null;
  button.work = structuredClone(work());
  assert.match(textOn(button), /正在更新…/);
  button.compact = true;
  assert.doesNotMatch(textOn(button), /正在更新|连接中断/);
  assert.match(all(button, 'Row').find(row => row.accessibilityText).accessibilityText[0], /正在更新….*上次有 1 项运行中/);
});

test('readsOnlyTheTrailingExitCode', () => {
  assert.equal(exitCodeFromSummary('Background command "x" failed with exit code 1'), 1);
  assert.equal(exitCodeFromSummary('Background command "x" completed (exit code 0)'), 0);
  assert.equal(exitCodeFromSummary('(exit code -1)'), -1);
  assert.equal(exitCodeFromSummary('Failed with exit code 2.'), 2);
  assert.equal(exitCodeFromSummary('Completed (exit code 0).'), 0);
  assert.equal(exitCodeFromSummary('Background command "check exit code 3 handling" failed with exit code 1'), 1);
  assert.equal(exitCodeFromSummary('Background command "explain exit code 3" was stopped'), undefined);
  assert.equal(exitCodeFromSummary('Check (exit code 3) was stopped'), undefined);
  assert.equal(exitCodeFromSummary('Command exited with code 1.'), 1);
  assert.equal(exitCodeFromSummary('Command exited with code 0.'), 0);
  assert.equal(exitCodeFromSummary('Command exited with code -1.'), -1);
  assert.equal(exitCodeFromSummary('Command was terminated by signal or canceled.'), undefined);
  assert.equal(exitCodeFromSummary('Background command "echo exited with code 3" was stopped'), undefined);
  assert.equal(exitCodeFromSummary('Failed with exit code'), undefined);
  assert.equal(exitCodeFromSummary(''), undefined);
  assert.equal(exitCodeFromSummary(undefined), undefined);
});

test('showsHostReasonOnlyForUnrecognizedFailures', () => {
  const message = 'The preview server could not start because the port is in use.';
  assert.equal(hostFailureReason({ ...task, status: 'failed', summary: message }), message);
  assert.equal(hostFailureReason({ ...task, status: 'failed', summary: 'Background command failed with exit code 1' }), undefined);
  assert.equal(hostFailureReason({ ...task, status: 'failed', summary: 'Command exited with code 1.' }), undefined);
  assert.equal(hostFailureReason({ ...task, status: 'failed', summary: undefined }), undefined);
  assert.equal(hostFailureReason({ ...task, status: 'failed', summary: '' }), undefined);
  assert.equal(hostFailureReason({ ...task, status: 'failed', summary: '  \n' }), undefined);
  assert.equal(hostFailureReason({ ...task, status: 'stopped', summary: message }), undefined);
  assert.equal(hostFailureReason({ ...task, status: 'completed', summary: message }), undefined);
  assert.equal(hostFailureReason({ ...task, status: 'running', summary: message }), undefined);
});

test('current thread, host, duplicate updates and reconnect', () => {
  const sessions = [agent('p', 'other', { status: 'ready' }), agent('a'), agent('b', 'p', { hostId: 'other', id: 'other/b' })];
  const work = (sessionId, background, live = true) =>
    sessionBoardWork(sessions, sessionId, { sessionId, background, queuedMessages: [{}] }, live ? 'live' : 'lost');
  assert.equal(work('h/p', []).runningCount, 1);
  assert.equal(work('h/p', [task, task]).runningCount, 2);
  assert.equal(work('h/next', []).runningCount, 0);
  assert.equal(work('h/next', [task]).runningCount, 1);
  assert.equal(work('h/p', [task], false).runningCount, 0);
  assert.equal(work('h/p', [task], false).lastCount, 2);
  assert.equal(sessionBoardWork([], 'h/p', { sessionId: 'other/p', background: [task] }, 'live').runningCount, 0);
  assert.equal(work('h/p', [task]).runningCount, 2);
  sessions.push(agent('a', 'p', { status: 'closed' }));
  assert.equal(work('h/p', []).lastCount, 0);
  sessions.pop();
  for (const status of ['completed', 'failed', 'stopped']) {
    const end = { ...task, status };
    assert.equal(work('h/p', [task, end]).runningCount, 1);
    assert.equal(work('h/next', [end]).runningCount, 0);
  }
});

test('traverses only unarchived agents and handles cycles', () => {
  const sessions = [
    agent('a', 'p', { status: 'closed' }), agent('b', 'a'), agent('b', 'a', { status: 'starting' }),
    agent('p', 'b'), agent('wait', 'p', { status: 'awaiting_permission' }), agent('ask', 'p', { pendingRequestCount: 1 }),
    agent('blocked', 'p', { status: undefined, needsYouReason: 'awaiting_permission' }),
    agent('old', 'p', { archivedAt: 1 }), agent('hidden', 'old'), agent('user', 'p', { origin: 'user' }),
    agent('other', 'user'), agent('failed', 'p', { status: 'failed' }),
  ];
  assert.deepEqual(sessionBoardWork(sessions, 'h/p', undefined, 'live').runningAgents.map(a => a.id), ['h/b']);
});

test('ignores idle servers but keeps schedules and monitors', () => {
  const thread = { sessionId: 'h/p', background: [
    { ...task, id: 'd', daemon: true }, { ...task, id: 'm', kind: 'monitor', daemon: true },
    { ...task, id: 's', schedule: { mode: 'timer' } }, task,
  ] };
  assert.deepEqual(sessionBoardWork([], 'h/p', thread, 'live', true).runningTasks.map(t => t.id), ['m', 's']);
  assert.deepEqual(sessionBoardWork([], 'h/p', thread, 'live', true).tasks.map(t => t.id), ['d', 'm', 's', 't']);
  assert.equal(sessionBoardWork([], 'h/p', thread, 'live').runningCount, 3);
});

test('opening and patching the watched thread updates the board before visiting it', () => {
  const client = new LiveSessions('h', 'Mac');
  const [watch, open] = client.openSession('p');
  client.receive({ type: 'response', id: watch.id, result: null });
  const session = {
    id: 'p', agentId: 'a', projectPath: '/p', status: 'ready', updatedAt: 1,
    background: [task, { ...task, id: 'server', daemon: true }],
  };
  const snapshot = client.receive({ type: 'response', id: open.id, result: { session, entries: [], seq: 0 } });
  const count = thread => sessionBoardWork([], 'h/p', withSessionChanges(thread, { sessionId: 'h/p' }), 'live').runningCount;
  assert.equal(count(snapshot.thread), 1);
  const batch = {
    sessionId: 'p', from: 1, seq: 1,
    patches: [{ op: 'session.update', changes: { background: [{ ...task, status: 'failed' }] } }],
  };
  const patch = { type: 'event', event: { type: 'session.patches', batch } };
  assert.equal(count(client.receive(patch).thread), 0);
  const replay = client.receive(patch);
  assert.equal(count(replay.thread), 0);
  assert.equal(replay.thread.background.length, 1);
});

function report(client, stillRunning) {
  const summary = { id: 'p', agentId: 'a', projectPath: '/p', status: 'ready', updatedAt: 2, stillRunning };
  return client.receive({ type: 'event', event: { type: 'session.summary', summary } }).summary;
}

test('cleared host report overrides stale descendants but keeps approvals and old hosts', () => {
  const client = new LiveSessions('h', 'Mac');
  const rows = [agent('a'), agent('b', 'a', { status: 'starting' })];
  const work = (still, extra = []) => sessionBoardWork([...rows, report(client, still), ...extra], 'h/p',
    { sessionId: 'h/p', background: [{ ...task, status: 'stopped' }] }, 'live');
  assert.equal(work(undefined).agentCount, 2);
  assert.equal(work(null).hasWork, false);
  assert.deepEqual(work(null).runningAgents, []);
  assert.deepEqual(work(null).agents, []);
  assert.equal(work({ commands: 1, subagents: 0 }).agentCount, 0);
  const waiting = work({ subagents: 1 }, [agent('ask', 'p', { pendingRequestCount: 1 })]);
  assert.deepEqual(waiting.agents.map(row => row.id), ['h/ask']);
  assert.equal(waiting.hasWork, false);
});

test('host reports fill gaps by category without counting nested approvals twice', () => {
  const client = new LiveSessions('h', 'Mac');
  const rows = [agent('a'), agent('wait', 'a', { pendingRequestCount: 1 }),
    agent('ask', 'p', { status: 'awaiting_permission' })];
  const still = { commands: 1, monitors: 1, workflows: 1, scheduled: 2, subagents: 4 };
  const thread = { sessionId: 'h/p', background: [
    task, task, { ...task, id: 'timer', schedule: { mode: 'timer' } }, { ...task, id: 'monitor', kind: 'monitor' },
  ] };
  const work = (summary, live = true) => sessionBoardWork([...rows, summary], 'h/p', thread, live ? 'live' : 'lost');
  const merged = work(report(client, still));
  assert.equal(merged.runningCount, 7);
  assert.equal(merged.taskCount, 5);
  assert.equal(merged.agentCount, 2);
  assert.equal(merged.runningAgents.length, 1);
  assert.equal(merged.tasks.length, 3);
  assert.equal(work(report(client, still), false).runningCount, 0);
  assert.equal(work(report(client, still), false).lastCount, 7);
  assert.equal(work(report(client, undefined)).runningCount, 4);
  assert.equal(work(report(client, null)).runningCount, 3);
  const waiting = [report(client, { subagents: 2 }), agent('a', 'p', { pendingRequestCount: 1 }), rows[1]];
  assert.equal(sessionBoardWork(waiting, 'h/p', undefined, 'live').hasWork, false);
});

test('summary-only work follows the selected host and clears without inventing task rows', () => {
  const client = new LiveSessions('h', 'Mac');
  const work = still => sessionBoardWork([report(client, still)], 'h/p', undefined, 'live');
  assert.equal(work({ scheduled: 2, subagents: 3 }).runningCount, 5);
  assert.equal(work({ subagents: 1 }).agentCount, 1);
  const unnamed = work({ unnamed: true });
  assert.equal(unnamed.hasWork, true);
  assert.equal(unnamed.taskCount, 0);
  assert.equal(unnamed.tasks.length, 0);
  assert.equal(work(null).hasWork, false);
  const other = report(new LiveSessions('other', 'Mac'), { scheduled: 3 });
  assert.equal(sessionBoardWork([other], 'h/p', undefined, 'live').hasWork, false);
});

test('the open board follows task, approval, failure and connection changes in place', async () => {
  const { controls, load, textOn } = await import('./ets-page.mjs');
  const kit = await import('../main/ets/index.ts');
  const strings = load('theme/Strings.ets', kit);
  const { sessionStrings } = load('theme/SessionStrings.ets', kit);
  const { boardStatusLabel } = load('yuyu/BoardStrings.ets', strings);
  const { SessionPanelSheet } = load('components/SessionPanelSheets.ets', {
    ...kit, boardStatusLabel, scaledFont: n => n,
    sessionStrings: language => ({ ...sessionStrings(language), boardWaitingForYou: 'Needs you' }),
    isLargeTextScale: () => false, formatSubagentTook: () => '', formatSubagentTools: () => '',
    subagentStateWord: () => 'Needs you',
  });
  const store = {
    sessions: [agent('a', 'p', { title: 'Worker' })],
    background: [{ ...task, title: 'Build' }],
    status: 'live', artifacts: [], subSessionModelOf: () => null, agentDotColor: () => '', agentNameForHost: () => 'Agent',
    subagentDetailOf: () => undefined, followSubagentDetail() {}, cancelPendingSubagentRead() {},
    swarmSidebarMembersFor: () => [],
    boardWork(id) {
      return sessionBoardWork(this.sessions, id, { sessionId: id, background: this.background }, this.status);
    },
    stopBackgroundTask(id, taskId) { this.stopped = [id, taskId]; },
  };
  const sheet = Object.assign(new SessionPanelSheet.struct(), {
    panel: 'board', embedded: true, sessionId: 'h/p', palette: {}, strings: { language: 'en' }, store,
  });
  assert.match(textOn(sheet), /Build.*Running/);
  store.background = [{ ...task, title: 'Build', status: 'completed' }];
  store.sessions = [agent('a', 'p', { title: 'Worker', pendingRequestCount: 1 })];
  assert.match(textOn(sheet), /Needs you.*Build.*Completed/);
  assert.ok(!controls(sheet).some(c => c.label === 'Stop'));
  store.background = [{ ...task, title: 'Build', status: 'failed', summary: 'Command exited with code 1.' }];
  assert.match(textOn(sheet), /Build.*Failed · Exit 1/);
  sheet.strings = { language: 'zh-CN' };
  assert.match(textOn(sheet), /Build.*失败 · 退出码 1/);
  sheet.strings = { language: 'en' };
  store.background = [{ ...task, title: 'Build', status: 'failed', summary: '  \n' }];
  assert.match(textOn(sheet), /Build.*Failed/);
  store.background = [{ ...task, title: 'Build', status: 'failed', summary: 'Port in use' }];
  assert.match(textOn(sheet), /Build.*Failed · Port in use/);
  sheet.taskOutputTitle = 'Build';
  sheet.taskOutputText = 'Cached output';
  store.status = 'connecting';
  assert.match(textOn(sheet), /Connecting.*Cached output/);
  sheet.closeSubView();
  assert.match(textOn(sheet), /Connecting…/);
  assert.doesNotMatch(textOn(sheet), /Cached output/);
  assert.doesNotMatch(textOn(sheet), /Disconnected|Build|Worker/);
  store.status = 'updating';
  assert.match(textOn(sheet), /Updating…/);
  store.status = 'lost';
  assert.match(textOn(sheet), /Disconnected/);
  assert.doesNotMatch(textOn(sheet), /Build|Worker/);
  store.status = 'live';
  store.sessions = [agent('a', 'p', { title: 'Worker', status: 'failed' })];
  store.background = [{ ...task, title: 'Server', daemon: true }];
  assert.match(textOn(sheet), /Worker.*Failed.*Server/);
  controls(sheet).find(c => c.label === 'Stop').press();
  assert.deepEqual(store.stopped, ['h/p', 't']);
  store.background = [];
  store.sessions = [report(new LiveSessions('h', 'Mac'), { scheduled: 2 })];
  assert.match(textOn(sheet), /2 background tasks/);
  assert.ok(!controls(sheet).some(c => c.label === 'Stop'));
  store.sessions = [];
  assert.match(textOn(sheet), /No sub-agents/);
});

test('separate Swarm workers are not lost when another agent waits for approval', () => {
  const client = new LiveSessions('h', 'Mac');
  const [watch, open] = client.openSession('p');
  client.receive({ type: 'response', id: watch.id, result: null });
  const session = {
    id: 'p', agentId: 'a', projectPath: '/p', status: 'ready', updatedAt: 1,
    swarm: { members: [
      { name: 'lead', role: 'coordinator', state: 'working' },
      { name: 'ask', sessionId: 'ask', role: 'worker', state: 'working' },
      { name: 'build', role: 'worker', state: 'working' },
      { name: 'verify', role: 'verifier', state: 'working' },
    ] },
    background: [{ ...task, kind: 'monitor', schedule: { mode: 'timeout' } }],
  };
  const opened = client.receive({ type: 'response', id: open.id, result: { session, entries: [], seq: 0 } });
  const thread = withSessionChanges(opened.thread, { sessionId: 'h/p' });
  const rows = [report(client, { subagents: 3, monitors: 1, scheduled: 1 }),
    agent('ask', 'p', { pendingRequestCount: 1 }), agent('wait', 'ask', { pendingRequestCount: 1 })];
  const work = sessionBoardWork(rows, 'h/p', thread, 'live');
  assert.equal(work.agentCount, 2);
  assert.equal(work.taskCount, 2);
  assert.equal(work.runningCount, 4);
});
