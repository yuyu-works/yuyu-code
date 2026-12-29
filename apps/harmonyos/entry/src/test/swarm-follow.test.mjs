import test from 'node:test';
import assert from 'node:assert/strict';
import { all, controls, load, open } from '../../../yuyu_kit/src/test/ets-page.mjs';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { openApp } from './app-store.mjs';
import { HostSessions } from '../main/ets/state/HostSessions.ts';
import * as swarm from '../main/ets/state/SwarmProtocol.ts';
import { LiveSessions } from '../main/ets/state/LiveSessions.ts';

const swarmOf = (id, text) => ({
  swarmId: `sw-${id}`, title: 'Ship it', status: 'active', channels: ['main'],
  members: [
    { name: 'coordinator', conversationId: 'c0', sessionId: id, role: 'coordinator', state: 'working', workspaceMode: 'inherit' },
    { name: 'ui', conversationId: 'c1', sessionId: `${id}-ui`, role: 'worker', state: 'working', workspaceMode: 'share' },
  ],
  posts: [{ seq: 1, agent: 'ui', text, kind: 'normal', channel: 'main', mentions: [] }],
});
const patches = (sessionId, seq, changes) => ({
  type: 'event', event: { type: 'session.patches', batch: { sessionId, seq, patches: [{ op: 'session.update', changes }] } },
});

test('each pending swarm approval opens its own block even when one member has two', () => {
  const source = (memberName, sessionId, ids) => ({
    memberName, sessionId, summary: { pendingRequestCount: ids.length, updatedAt: 3200 },
    requests: ids.map(([entryId, requestId, createdAt]) => ({
      kind: 'permission', entryId, entry: { createdAt, permission: {
        title: 'Read files', requestId, toolKind: 'other', options: [{ optionId: 'once', kind: 'allow_once' }],
      } },
    })),
  });
  const approvals = swarm.extractSwarmPendingApprovals([
    source('ui', 'h/work', [['step-2', 'second', 3000], ['step-1', 'first', 2000]]),
    source('api', 'h/work-step', [['1', 'other', 2000]]),
  ], 'Approval');
  const members = ['ui', 'api'].map(name => ({ name, state: 'working', model: null }));
  const snapshot = { swarmId: 'group', members, posts: [] };
  const lanes = swarm.deriveSwarmLanes(snapshot, approvals, 4000);
  const panel = Object.create(load('pages/SwarmPanelPage.ets').SwarmPanelPage.struct.prototype);
  const resolve = (sessionId, entryId) => {
    panel.store = { pendingSwarmApprovalOpen: { swarmId: 'group', sessionId, entryId } };
    const taskId = panel.resolveRequestedApprovalTaskId(snapshot, lanes);
    return lanes.tasks.find(task => task.id === taskId)?.approval.requestId;
  };
  const { SwarmThreadApprovalRows } = load('components/SwarmMarks.ets', {
    swarmApprovalId: kit.swarmApprovalId, swarmApprovalRowKey: kit.swarmApprovalRowKey, scaledFont: n => n,
    workbenchSwarmCopy: () => ({ swarmApprovalNeedsYou: '{member}', swarmApprovalOpen: 'Open' }),
  });
  const opened = [];
  const rows = open(SwarmThreadApprovalRows, { approvals, palette: {},
    onOpenApproval: approval => opened.push(resolve(approval.sessionId, approval.entryId)) });
  for (const button of controls(rows)) button.press();
  assert.deepEqual(opened, ['second', 'first', 'other']);
  assert.equal(new Set(all(rows, 'Row').flatMap(row => row.id ?? [])).size, 3);
  assert.equal(resolve('h/work', ''), 'first');
  assert.equal(new Set(lanes.tasks.map(task => task.id)).size, 3);
  assert.equal(lanes.needsYouCount, 2);
  assert.equal(lanes.workingCount, 0);

  const view = Object.create(load('components/SwarmLanesView.ets').SwarmLanesView.struct.prototype);
  Object.assign(view, { lanes, spanMs: 720000, cardWidthVp: 320 });
  const blocks = view.positionedBlocks().filter(b => b.task.agentId === 'ui');
  assert.deepEqual(blocks.map(b => b.task.approval.requestId), ['first', 'second']);
  assert.ok(blocks[0].left + blocks[0].width <= blocks[1].left);
  assert.ok(blocks.every(b => b.width >= 44 && b.left >= 0 && b.left + b.width <= view.trackWidth()));
});

/** A store with one computer that holds a swarm: coordinator `id`, member `<id>-ui`. */
function setup(id) {
  const { store } = openApp(undefined, { ...swarm, isSessionPending: () => false });
  const client = store.clients.get('h1');
  const wire = client.wire;
  const calls = [];
  let text = 'one';
  store.scheduleNotificationSync = () => {};
  store.refreshSwarmMemberAsks = () => {};
  store.reportSession = () => {};
  client.call = async (request) => {
    const sid = request.params.sessionId;
    let result = null;
    if (request.method === 'sessions.snapshot') {
      calls.push(`read ${sid}`);
      const session = sid === id
        ? { id, swarm: swarmOf(id, text) }
        : { id: sid, subagent: { swarmMember: { coordinatorSessionId: id, name: 'ui', role: 'worker', workspaceMode: 'share' } } };
      result = { session, entries: [], seq: 1 };
    } else {
      calls.push(`${request.method} ${sid}`);
    }
    return wire.receive({ type: 'response', id: request.id, result });
  };
  return {
    store, wire, calls,
    says: (next) => { text = next; },
    receive: (message) => store.receiveUpdate('h1', wire.receive(message) ?? {}),
    shown: () => store.swarmSnapshotFor(`h1/${id}-ui`)?.posts.map((post) => post.text),
  };
}

test('a swarm panel opened from a member follows the swarm until it closes', async () => {
  const { store, calls, receive, shown } = setup('a0');
  store.activeSessionId = 'h1/a0-ui';
  await store.followSwarm('panel', 'h1/a0-ui');
  // Read once more after the watch began, so that no change falls in between.
  assert.deepEqual(calls, ['read a0-ui', 'sessions.watch a0', 'read a0']);
  assert.deepEqual(shown(), ['one']);

  const heard = [];
  store.onHostEvent((hostId, event) => heard.push(event.type));
  const before = store.swarmRevision;
  receive(patches('a0', 7, { swarm: swarmOf('a0', 'two') }));
  assert.deepEqual(shown(), ['two']);
  assert.ok(store.swarmRevision > before);
  assert.deepEqual(heard, ['session.patches']);

  // What else happens in that session is not passed on.
  receive(patches('a0', 8, { title: 'Renamed' }));
  assert.equal(heard.length, 1);

  store.unfollowSwarm('panel');
  assert.equal(calls.at(-1), 'sessions.unwatch a0');
});

test('the session that is open stays watched, whichever panel closes', async () => {
  const { store, calls } = setup('b0');
  store.activeSessionId = 'h1/b0';
  await store.followSwarm('own', 'h1/b0');
  store.unfollowSwarm('own');
  assert.deepEqual(calls.filter((call) => !call.startsWith('read')), []);

  // The user opens the coordinator from the panel of a member.
  store.activeSessionId = 'h1/b0-ui';
  await store.followSwarm('first', 'h1/b0-ui');
  await store.followSwarm('second', 'h1/b0-ui');
  store.unfollowSwarm('first');
  store.activeSessionId = 'h1/b0';
  store.unfollowSwarm('second');
  assert.equal(calls.some((call) => call.startsWith('sessions.unwatch')), false);
});

test('a panel that closed before its swarm was known watches nothing', async () => {
  const { store, calls } = setup('c0');
  const opening = store.followSwarm('panel', 'h1/c0-ui');
  store.unfollowSwarm('panel');
  await opening;
  assert.equal(calls.some((call) => call.startsWith('sessions.')), false);
});

test('after a lost connection the panel watches and reads the swarm again', async () => {
  const { store, calls, shown, says } = setup('d0');
  await store.followSwarm('panel', 'h1/d0-ui');
  calls.length = 0;
  says('missed');
  await store.restoreSwarmWatches('h2');
  assert.deepEqual(calls, []);
  await store.restoreSwarmWatches('h1');
  assert.deepEqual(calls, ['sessions.watch d0', 'read d0']);
  assert.deepEqual(shown(), ['missed']);
});

test('a coordinator that is opened gets its whole thread, not only its swarm', () => {
  const wire = new LiveSessions('h1', 'Mac');
  wire.watchSwarm('e0');
  assert.equal(wire.receive(patches('e0', 3, { swarm: swarmOf('e0', 'x') })).hostEvent.type, 'session.patches');
  const open = wire.openSession('e0')[1];
  wire.receive({ type: 'response', id: open.id, result: { session: { id: 'e0', agentId: 'claude-code', status: 'ready', title: 'Lead' }, entries: [], seq: 3 } });
  const update = wire.receive(patches('e0', 4, { title: 'Renamed' }));
  assert.equal(update.hostEvent, undefined);
  assert.equal(update.thread.sessionId, 'e0');
});

test('the batch decoder takes the last matching update and still accepts legacy events', () => {
  const batch = patches('f0', 2, { swarm: swarmOf('f0', 'old') }).event;
  batch.batch.patches.push({ op: 'session.update', changes: { swarm: swarmOf('f0', 'new') } });
  const read = (event, id) => swarm.extractSwarmFromHostEvent(event.type, event, id)?.posts[0].text;
  assert.equal(read(batch, 'f0'), 'new');
  assert.equal(read(batch, 'other'), undefined);
  const { store, receive } = setup('f0');
  for (const type of ['session.patch', 'swarm.changed', 'swarm.snapshot']) {
    const snapshot = swarmOf('f0', type);
    const event = type === 'session.patch'
      ? { type, sessionId: 'f0', patches: [{ op: 'session', session: { swarm: snapshot } }] }
      : { type, sessionId: 'f0', snapshot };
    receive({ type: 'event', event });
    assert.equal(store.swarmSnapshotFor('h1/f0')?.posts[0].text, type);
  }
});

test('closing the active thread leaves the panel subscribed and read-ahead independent', async () => {
  const { store, wire, calls, shown, receive } = setup('g0');
  store.activeSessionId = 'h1/g0';
  wire.openSession('g0');
  await store.followSwarm('panel', 'h1/g0-ui');
  const ahead = wire.readAheadSnapshot('g0');
  store.closeSession();
  assert.ok(!calls.includes('sessions.unwatch g0'));
  receive(patches('g0', 5, { swarm: swarmOf('g0', 'still live') }));
  assert.deepEqual(shown(), ['still live']);
  store.unfollowSwarm('panel');
  assert.equal(calls.at(-1), 'sessions.unwatch g0');
  const saved = wire.receive({ type: 'response', id: ahead.id, result: {
    session: { id: 'g0', swarm: swarmOf('g0', 'cached') }, entries: [], seq: 2,
  } });
  assert.equal(saved.readAheadThread.sessionId, 'g0');
  assert.deepEqual(shown(), ['still live']);
});

test('a panel snapshot cannot drain a pending open or overwrite a newer swarm event', async () => {
  const { store, wire, receive, shown } = setup('i0');
  await store.followSwarm('panel', 'h1/i0-ui');
  const reading = store.ensureSwarmSnapshot('h1/i0', true);
  receive(patches('i0', 4, { swarm: swarmOf('i0', 'newest') }));
  await reading;
  assert.deepEqual(shown(), ['newest']);
  store.activeSessionId = 'h1/i0';
  const open = wire.openSession('i0')[1];
  wire.receive(patches('i0', 6, { title: 'renamed' }));
  await store.ensureSwarmSnapshot('h1/i0', true);
  store.unfollowSwarm('panel');
  const update = wire.receive({ type: 'response', id: open.id, result: {
    session: { id: 'i0', agentId: 'claude-code', status: 'ready', title: 'original' }, entries: [], seq: 5,
  } });
  assert.equal(update.summary.title, 'renamed');
});

test('an older host without watch still supplies a snapshot', async () => {
  const { store, shown } = setup('j0');
  const client = store.clients.get('h1');
  const call = client.call;
  client.call = async (request) => {
    if (request.method === 'sessions.watch') throw new Error('unsupported');
    return call(request);
  };
  await store.followSwarm('panel', 'h1/j0-ui');
  assert.deepEqual(shown(), ['one']);
});

test('a legacy swarm event reaches the store even without an open thread', () => {
  const { receive, store } = setup('legacy');
  receive({ type: 'event', event: {
    type: 'swarm.changed', sessionId: 'legacy', swarm: swarmOf('legacy', 'live'),
  } });
  assert.equal(store.swarmSnapshotFor('h1/legacy')?.posts[0].text, 'live');
});

test('a panel refresh does not make a background read yield', async (t) => {
  let waits = 0;
  const client = new HostSessions('h1', 'Mac', async () => {}, () => {}, undefined, undefined, undefined,
    () => { waits++; });
  client.setConnected(true);
  t.after(() => client.close());
  const req = client.wire.panelSnapshot('k0');
  const refresh = client.call(req);
  const awaited = client.isAwaited;
  client.receive({ type: 'response', id: req.id, result: { session: { id: 'k0' } } });
  await refresh;
  assert.equal(awaited, false);
  assert.equal(waits, 0);
});

test('reconnecting recovers a member whose coordinator was not known while offline', async () => {
  const { store, calls, shown } = setup('l0');
  store.hosts[0].signal = 'offline';
  await store.followSwarm('panel', 'h1/l0-ui');
  assert.deepEqual(calls, []);
  store.hosts[0].signal = 'connected';
  await store.restoreSwarmWatches('h1');
  assert.deepEqual(shown(), ['one']);
  assert.deepEqual(calls, ['read l0-ui', 'sessions.watch l0', 'read l0']);
});

test('two panels share one watch and release it only when the last closes', async () => {
  const { store, calls } = setup('m0');
  await store.followSwarm('first', 'h1/m0-ui');
  await store.followSwarm('second', 'h1/m0');
  store.unfollowSwarm('first');
  assert.deepEqual(calls, ['read m0-ui', 'sessions.watch m0', 'read m0']);
  store.unfollowSwarm('second');
  assert.equal(calls.at(-1), 'sessions.unwatch m0');
});

test('a workbench read started before watching cannot hide the post-watch snapshot', async () => {
  const { store, shown, says } = setup('n0');
  await store.readPanelSnapshot('h1', 'n0-ui');
  const grid = store.readPanelSnapshot('h1', 'n0');
  says('after');
  const newer = store.readPanelSnapshot('h1', 'n0');
  await Promise.all([grid, newer]);
  assert.deepEqual(shown(), ['after']);
});
