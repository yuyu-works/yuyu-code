import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import { load, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import * as model from '../main/ets/yuyu/parity/YuyuBotAboutModel.ts';
import * as protocol from '../main/ets/state/BotProtocol.ts';
import { PendingActionTracker } from '../main/ets/yuyu/YuyuPendingActions.ts';
import { pendingErrorMessage } from '../main/ets/yuyu/YuyuPendingText.ts';
import { parseRoutineList } from '../main/ets/state/RoutineProtocol.ts';

function route(t, hostId = 'a') {
  const accountSession = { sessionGeneration: 1 };
  const requests = [], events = new Set(), connections = new Set(), replies = new Map();
  const failed = new Set(['b']);
  const writes = [], dialogs = [], messages = [], opened = [], reviews = new Map();
  const generations = { a: 1, b: 1 };
  const listen = group => fn => { group.add(fn); return () => group.delete(fn); };
  let child;
  const store = {
    hosts: ['a', 'b', 'c', 'old'].map(id => ({ id, name: id.toUpperCase() })), bots: [], routines: [],
    routinesLoadedByHost: { a: true, b: true }, routinesErrorByHost: {},
    botById: (h, id) => store.bots.find(bot => bot.hostId === h && bot.id === id),
    isHostConnected: h => h !== 'c', hostConnectionGeneration: h => generations[h] ?? 1,
    showToast: msg => messages.push(msg),
    async setBotPaused(h, id, paused, current) {
      writes.push([h, id, paused, current]);
      return protocol.parseBotView({ id, name: 'Bot ' + h, paused }, h);
    },
    async newBotChat(h, id, current) {
      writes.push([h, id, current]);
      return { chatId: 'chat', bot: protocol.parseBotView({ id, name: 'Bot ' + h }, h) };
    },
    onHostConnectionChange: listen(connections), onHostEvent: listen(events),
    async requestHost(h, method, params) {
      requests.push([h, method, params?.botId]);
      if (failed.has(h)) throw new Error('offline');
      if (h === 'old' && method !== 'bots.get') throw Object.assign(new Error('old'), { code: 'unknown_method' });
      if (method === 'bots.get') return { id: params.botId, name: 'Bot ' + h };
      if (method === 'bots.memoryProposals') return reviews.get(h) ?? [];
      if (method === 'routines.list') return { routines: [] };
      assert.equal(method, 'bots.spaceList');
      return replies.get(h) ?? { botId: params.botId, notes: [], inbox: [], temp: [], totalBytes: 27 };
    },
  };
  const parts = {
    PendingActionTracker, pendingErrorMessage, ...load('theme/Strings.ets'),
    ...load('theme/BotStrings.ets'), ...load('theme/BotV2Strings.ets'),
  };
  const { YuyuBotAboutRoute } = load('yuyu/parity/YuyuBotAboutRoute.ets', {
    ...load('yuyu/parity/YuyuBotAboutActions.ets', parts),
    ...protocol, ...model, parseRoutineList, accountSession, initialAccountState: () => ({}),
    accountScopeKey: () => 'official', YuyuBotAboutPage: props => { child = props; },
  });
  const page = open(YuyuBotAboutRoute, { store, hostId, botId: 'bot', palette: {},
    getUIContext: () => ({ showAlertDialog: options => dialogs.push(options) }),
    onOpenChat: (...args) => opened.push(args), onDispatch: (...args) => opened.push(['job', ...args]) });
  t.after(() => page.aboutToDisappear());
  const props = () => { textOn(page); return child; };
  const profile = () => model.botAbout(page.hostId, page.botId, store.hosts, store.bots,
    store.isHostConnected(page.hostId), props().readings);
  props();
  return { writes, dialogs, messages, opened, reviews, page, props, profile, store, replies, requests, events, connections, failed, accountSession, generations };
}

test('Bot details accept desktop space, memory proposals and uncached schedules together', async t => {
  const f = route(t, 'c');
  f.store.bots = [protocol.parseBotView({ id: 'bot', name: 'Helper' }, 'a')];
  f.store.routinesLoadedByHost.a = false;
  const now = 1700000000000;
  const file = { name: 'Plan.md', path: 'notes/Plan.md', kind: 'file', size: 19, updatedAt: now };
  const proposal = { sessionId: 'chat', entryId: 'entry', title: 'Plan', description: 'Review', createdAt: now };
  const replies = {
    'bots.spaceList': { botId: 'bot', displayPath: '/sample/space', totalBytes: 19, notes: [file], inbox: [], temp: [] },
    'bots.memoryProposals': [proposal],
    'routines.list': { problem: null, timeZone: 'Asia/Singapore', routines: [{
      id: 'r-123456789abc', botId: 'bot', name: 'Review', prompt: 'Read the plan', agentId: 'codex',
      projectPath: null, options: [], trigger: { kind: 'schedule', schedule: { kind: 'every', minutes: 60, from: now } },
      scope: { level: 'read', web: false }, timeLimitMinutes: 60, keptRunSessions: 10, enabled: false,
      createdAt: now, updatedAt: now, checkedThrough: now, state: 'off', nextRunAt: null, pause: null,
      activeRun: null, lastRun: null, unseen: { failed: 0, ended: 0 }, runs: 0, sessions: 0,
    }] },
  };
  f.store.requestHost = async (id, method, params) => {
    f.requests.push([id, method, params]);
    return replies[method];
  };
  f.page.hostId = 'a';
  f.props();
  await settle();
  assert.equal(f.profile().state, 'ready');
  assert.deepEqual(f.requests.map(([, method]) => method).sort(), Object.keys(replies).sort());
  for (const [host, method, params] of f.requests) {
    assert.equal(host, 'a');
    assert.deepEqual(params, method === 'routines.list' ? null : { botId: 'bot' });
  }
  const read = f.props().readings[0];
  assert.equal(read.space.notes[0].path, file.path);
  assert.equal(read.reviews, 1);
  assert.equal(read.routines[0].botId, 'bot');
});

test('Bot details distinguish online, failed and disconnected computers and hide unavailable files', async t => {
  const f = route(t);
  for (const [hostId, state] of [['a', 'ready'], ['b', 'failed'], ['c', 'offline'], ['old', 'ready']]) {
    f.page.hostId = hostId;
    f.props();
    await settle();
    assert.equal(f.profile().state, state);
    if (hostId === 'a') assert.equal(f.profile().bytes, 27);
  }
  assert.ok(!f.profile().panels.includes('space'));
  assert.ok(!f.profile().groups.flatMap(g => g.rows).includes('routines'));
  assert.ok(!f.requests.some(([id]) => id === 'c'));
});

test('retry reads the current Bot and can reuse a stored profile and routines', async t => {
  const f = route(t, 'b');
  await settle();
  assert.equal(f.profile().state, 'failed');
  f.failed.clear();
  f.props().onRefresh('b', 'bot');
  await settle();
  assert.equal(f.profile().bot.name, 'Bot b');
  assert.equal(f.profile().bytes, 27);
  f.store.bots = [protocol.parseBotView({ id: 'next', name: 'New' }, 'a')];
  f.page.hostId = 'a';
  f.page.botId = 'next';
  f.props();
  await settle();
  assert.equal(f.profile().bot.name, 'New');
  assert.deepEqual(f.requests.filter(([id]) => id === 'a').map(([, method]) => method), ['bots.spaceList', 'bots.memoryProposals']);
});

test('Bot reads are scoped to a single target, connection, account and attempt', async t => {
  const f = route(t);
  await settle();
  for (const change of ['bot', 'reconnect', 'account', 'retry']) {
    const gate = Promise.withResolvers();
    const oldId = f.page.botId;
    f.replies.set('a', gate.promise);
    f.props().onRefresh('a', oldId);
    await settle();
    f.replies.clear();
    if (change === 'bot') f.page.botId = 'next';
    if (change === 'reconnect') { f.generations.a++; for (const fn of f.connections) fn('a'); }
    if (change === 'account') { f.accountSession.sessionGeneration++; f.page.account = {}; }
    if (change === 'retry') f.props().onRefresh('a', oldId);
    f.props();
    await settle();
    gate.resolve({ botId: oldId, notes: [], inbox: [], temp: [], totalBytes: 555 });
    await settle();
    assert.equal(f.profile().bytes, 27);
  }
});

test('closing Bot details drops delayed results, listeners and refreshes', async t => {
  const f = route(t);
  const gate = Promise.withResolvers();
  f.replies.set('a', gate.promise);
  await settle();
  const before = f.props();
  f.page.aboutToDisappear();
  gate.resolve({ botId: 'bot', notes: [], inbox: [], temp: [], totalBytes: 333 });
  await settle();
  assert.equal(f.events.size + f.connections.size, 0);
  assert.equal(f.props().readings, before.readings);
});

test('older computers can supply workspace files, without treating an unavailable Bot as empty', async t => {
  const f = route(t, 'c');
  f.store.requestHost = async (id, method) => {
    if (id === 'a' && method === 'bots.get') return { id: 'bot', name: 'Legacy' };
    if (method === 'bots.workspaceList') return { botId: 'bot', entries: [], totalBytes: 91 };
    throw Object.assign(new Error('Unavailable'), { code: 'method_not_found' });
  };
  f.page.hostId = 'a';
  f.props();
  await settle();
  assert.equal(f.profile().bytes, 91);
  f.page.hostId = 'b';
  f.props();
  await settle();
  assert.equal(f.profile().state, 'unsupported');
});

test('Bot changes from the computer take precedence over an earlier profile request', async t => {
  const f = route(t);
  await settle();
  const gate = Promise.withResolvers();
  f.replies.set('a', gate.promise);
  f.props().onRefresh('a', 'bot');
  await settle();
  f.replies.clear();
  f.store.bots = [protocol.parseBotView({ id: 'bot', name: 'Fresh' }, 'a')];
  for (const handler of f.events) handler('a', { type: 'bot.changed' });
  await settle();
  gate.resolve({ botId: 'bot', notes: [], inbox: [], temp: [], totalBytes: 555 });
  await settle();
  assert.equal(f.profile().bot.name, 'Fresh');
  assert.equal(f.profile().bytes, 27);
  f.store.bots = [];
  for (const handler of f.events) handler('a', { type: 'bot.removed' });
  assert.equal(f.profile().state, 'empty');
});

test('a split view never sends an intermediate host and Bot pair, even when closed mid-switch', async t => {
  const f = route(t);
  f.failed.clear();
  await settle();
  f.page.hostId = 'b';
  f.props();
  f.page.botId = 'other';
  f.props();
  await settle();
  f.page.botId = 'three';
  f.props();
  f.page.hostId = 'a';
  f.props();
  await settle();
  f.page.hostId = 'b';
  f.props();
  f.page.aboutToDisappear();
  await settle();
  assert.deepEqual(f.requests.filter(([, method]) => method === 'bots.get'),
    [['a', 'bots.get', 'bot'], ['b', 'bots.get', 'other'], ['a', 'bots.get', 'three']]);
  assert.ok(!f.requests.some(([host, , id]) => host === 'b' ? id !== 'other' : id === 'other'));
});

test('review counts load on entry and refresh, distinguish failure from zero and ignore stale replies', async t => {
  const f = route(t);
  const item = { sessionId: 's', entryId: 'e' };
  f.reviews.set('a', [item]);
  await settle();
  const data = () => f.props().readings[0];
  assert.equal(data().reviews, 1);
  for (const reply of [[], [{}], {}, 'failed']) {
    f.reviews.set('a', reply === 'failed' ? Promise.resolve().then(() => { throw new Error('offline'); }) : reply);
    f.props().onRefresh('a', 'bot');
    await settle();
    assert.equal(data().reviews, Array.isArray(reply) && !reply.length ? 0 : undefined);
    assert.equal(!!data().reviewsFailed, !(Array.isArray(reply) && !reply.length));
    assert.equal(f.profile().bytes, 27);
  }
  const gate = Promise.withResolvers();
  f.reviews.set('a', gate.promise);
  f.props().onRefresh('a', 'bot');
  await settle();
  f.reviews.set('a', []);
  f.page.botId = 'new';
  f.props();
  await settle();
  gate.resolve([item]);
  await settle();
  assert.equal(data().reviews, 0);
});

test('pause asks once and rechecks Bot, connection, account and the direction of the change', async t => {
  for (const change of ['ok', 'cancel', 'account', 'reconnect', 'offline', 'removed', 'paused', 'other', 'failed']) {
    const f = route(t);
    await settle();
    const pause = () => f.props().onSetPaused('a', 'bot', true);
    pause();
    pause();
    assert.equal(f.dialogs.length, 1);
    assert.equal(f.writes.length, 0);
    const dialog = f.dialogs[0];
    assert.match(dialog.title, /Bot a/);
    if (change === 'cancel') dialog.primaryButton.action();
    if (change === 'account') f.accountSession.sessionGeneration++;
    if (change === 'reconnect') f.generations.a++;
    if (change === 'offline') f.store.isHostConnected = () => false;
    if (change === 'removed') for (const fn of f.events) fn('a', { type: 'bot.removed', raw: { botId: 'bot' } });
    if (change === 'paused') f.store.bots = [{ ...f.profile().bot, paused: true }];
    if (change === 'other') f.page.botId = 'other';
    if (change === 'failed') f.store.setBotPaused = async () => { throw new Error('transport'); };
    dialog.secondaryButton.action();
    dialog.secondaryButton.action();
    await settle();
    assert.deepEqual(f.writes.map(w => w.slice(0, 3)), change === 'ok' ? [['a', 'bot', true]] : [], change);
    assert.equal(f.messages.length, change === 'failed' ? 1 : 0);
  }
});

test('a paused Bot opens an empty chat without resuming, even when its state changes during the request', async t => {
  for (const resumed of [false, true]) {
    const f = route(t);
    await settle();
    const paused = { ...f.profile().bot, paused: true };
    f.store.bots = [paused];
    for (const fn of f.events) fn('a', { type: 'bot.changed' });
    await settle();
    const gate = Promise.withResolvers();
    f.store.newBotChat = (...args) => { f.writes.push(args); return gate.promise; };
    const ui = f.props();
    ui.onNewChat('a', 'bot');
    ui.onNewChat('a', 'bot');
    assert.equal(f.writes.length, 1);
    assert.deepEqual(f.writes[0].slice(0, 2), ['a', 'bot']);
    assert.deepEqual(f.dialogs, []);
    f.store.bots = [{ ...paused, paused: !resumed }];
    gate.resolve({ bot: f.store.bots[0], chatId: 'empty' });
    await settle();
    assert.deepEqual(f.opened, [['a', 'bot', 'empty']]);
    assert.equal(f.store.bots[0].paused, !resumed);
  }
});

test('a job tap rechecks the live Bot before opening dispatch', async t => {
  const f = route(t);
  await settle();
  const dispatch = f.props().onDispatch;
  const bot = f.profile().bot;
  f.store.bots = [{ ...bot, paused: true }];
  dispatch('a', 'bot');
  assert.deepEqual(f.opened, []);
  f.store.bots = [bot];
  dispatch('a', 'bot');
  assert.deepEqual(f.opened, [['job', 'a', 'bot']]);
});

test('resume and chat are single flight and only a valid chat reply can navigate', async t => {
  for (const resume of [true, false]) {
    for (const outcome of ['ok', 'error', 'account', 'reconnect', 'removed', 'opposite', 'malformed']) {
      const f = route(t);
      await settle();
      const bot = { ...f.profile().bot, paused: resume };
      f.store.bots = [bot];
      for (const fn of f.events) fn('a', { type: 'bot.changed' });
      await settle();
      const gate = Promise.withResolvers();
      const method = resume ? 'setBotPaused' : 'newBotChat';
      f.store[method] = (...args) => { f.writes.push(args); return gate.promise; };
      const props = f.props();
      if (outcome === 'opposite') f.store.bots = [{ ...bot, paused: !resume }];
      const tap = () => resume ? props.onSetPaused('a', 'bot', false) : props.onNewChat('a', 'bot');
      tap();
      tap();
      if (resume && outcome === 'opposite') {
        assert.deepEqual(f.writes, []);
        continue;
      }
      assert.equal(f.writes.length, 1);
      assert.deepEqual(f.opened, []);
      if (outcome === 'account') f.accountSession.sessionGeneration++;
      if (outcome === 'reconnect') f.generations.a++;
      if (outcome === 'removed') f.store.bots = [];
      assert.equal(f.writes[0].at(-1)(), ['ok', 'error', 'malformed', 'opposite'].includes(outcome));
      if (outcome === 'error') gate.reject(new Error('transport'));
      else if (resume) gate.resolve({ ...bot, paused: outcome === 'malformed' });
      else gate.resolve({ bot, chatId: outcome === 'malformed' ? '' : 'chat' });
      await settle();
      assert.deepEqual(f.opened, !resume && ['ok', 'opposite'].includes(outcome) ? [['a', 'bot', 'chat']] : []);
      assert.equal(f.messages.length, outcome === 'error' || outcome === 'malformed' ? 1 : 0);
    }
  }
});
