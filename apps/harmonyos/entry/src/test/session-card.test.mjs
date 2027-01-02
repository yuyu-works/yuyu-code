import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import { utf8Encode } from '@yuyu/kit';
import { load } from '../../../yuyu_kit/src/test/ets-page.mjs';
import * as copy from '../main/ets/yuyu/YuyuSessionCardText.ts';
import { SessionCardFeed } from '../main/ets/form/SessionCardFeed.ts';
import { targetComputerNotPairedText } from '../main/ets/yuyu/YuyuWorkflowText.ts';
import { sessionCardText } from '../main/ets/yuyu/YuyuSessionCardText.ts';
import { cardKey } from '../main/ets/form/HomeItems.ts';
import { readSnapshot } from '../main/ets/form/SessionSnapshot.ts';
import { launch } from './external-arrival.mjs';

const computer = { id: 'h', connection: 'direct', addresses: ['192.0.2.1'], relayOrigin: 'https://relay.invalid' };
const session = (id, phase = 'running', updatedAt = 1) => ({
  id: 'h/' + id, hostId: 'h', title: id, phase, updatedAt, pendingRequestCount: 0,
  message: 'private body', token: 'secret', projectPath: '/private/project', entries: [{ content: 'private' }],
});
const account = (id) => id ? { status: 'signedIn', reading: { account: { id } } } : { status: 'signedOut' };

function widget(files = new Map()) {
  const sent = [];
  const fileIo = {
    accessSync: name => files.has(name), readTextSync: name => files.get(name),
    OpenMode: {}, openSync: name => ({ fd: name }), closeSync() {},
    writeSync(name, bytes) { files.set(name, Buffer.from(bytes).toString()); return bytes.byteLength; },
    renameSync(from, to) { files.set(to, files.get(from)); files.delete(from); },
    unlinkSync: name => files.delete(name),
  };
  let language = 'en';
  const data = load('form/SessionCardData.ets', {
    ...copy, fileIo, readSnapshot, formBindingData: { createFormBindingData: value => value },
    i18n: { System: { getAppPreferredLanguage: () => language } },
  });
  const formProvider = {
    getPublishedRunningFormInfos: async () => ['a', 'b'].map(formId => ({ formId, formName: 'Sessions' })),
    updateForm: async (id, value) => { sent.push({ id, value }); },
  };
  let showDetails = true;
  let locked = false;
  let loaded = true;
  const card = load('form/SessionWidget.ets', {
    ...data, fileIo, formProvider, utf8Encode, SessionCardFeed,
    securityLock: { snapshot: () => ({ enabled: locked, loaded }) },
    notificationController: { snapshot: () => ({ prefs: { showDetails } }) },
  });
  return {
    updateSessionCard(hosts, sessions, details, freshHost, appLock = false) {
      showDetails = details;
      locked = appLock;
      card.updateSessionCard({ sessionCardHosts: () => hosts, sessions }, freshHost);
    },
    setLoaded(value) { loaded = value; },
    setLanguage(value) { language = value; },
    card, files, sent, read: () => readSnapshot(files.get(data.snapshotPath('app'))),
    add: () => data.storedSessionCard('app'),
    owner: (id, server = 'official') => card.observeCardAccount('app', server, account(id)),
  };
}

test('the widget saves only three display rows, waiting before running, newest first within each group', () => {
  const card = widget();
  card.owner('user');
  card.updateSessionCard([computer], [
    session('idle', 'idle', 9), session('old run'), session('新会话', 'running', 5),
    session('review', 'needs_you', 2), { ...session('answer', 'running', 4), pendingRequestCount: 1 },
    { ...session('archived', 'needs_you', 10), archivedAt: 11 }, { ...session('other'), hostId: 'elsewhere' },
  ], true, 'h');
  const saved = JSON.parse([...card.files.values()][0]);
  assert.deepEqual(saved, {
    ownerId: cardKey(JSON.stringify(['official', 'user'])),
    status: 'sessions', updatedAt: saved.updatedAt, rows: [
      { id: 'h/answer', title: 'answer', status: 'waiting', updatedAt: 4 },
      { id: 'h/review', title: 'review', status: 'waiting', updatedAt: 2 },
      { id: 'h/新会话', title: '新会话', status: 'running', updatedAt: 5 },
    ],
  });
  assert.ok(saved.updatedAt > 0);
  assert.deepEqual(card.read(), saved);
  assert.deepEqual(card.add().rows.map(row => row.title), ['answer', 'review', '新会话']);
});

test('a restored account sees the saved lock and notification settings on the first card update', () => {
  let lockReady = false;
  let notificationsReady = false;
  const updates = [];
  const { ability } = launch({}, {
    securityLock: { initialize() { lockReady = true; } },
    notificationController: { initialize() { notificationsReady = true; }, takePress: () => null },
    accountAvatarStore: { ensureStorageInitialized() {}, onAccountState() {} },
    voiceVault: { bind() {} },
    observeAccountState: observer => observer(account('user')),
    observeCardAccount: () => updates.push([lockReady, notificationsReady]),
  });
  ability.onCreate({});
  assert.deepEqual(updates, [[true, true]]);
});

test('session timestamps trigger a save only when they change the displayed order', () => {
  const saves = [];
  const feed = new SessionCardFeed({
    save(snapshot, name) {
      if (name === 'Sessions' && snapshot) saves.push(snapshot);
      return true;
    },
    async refresh() {},
  });
  feed.observe('official', account('user'));
  const first = session('first', 'running', 3);
  const second = session('second', 'running', 1);
  feed.update([computer], [first, second], true, 'h');
  second.updatedAt = 2;
  feed.update([computer], [first, second], true);
  assert.equal(saves.length, 1);
  second.updatedAt = 4;
  feed.update([computer], [first, second], true);
  assert.equal(saves.length, 2);
  assert.deepEqual(saves[1].rows.map(row => row.id), ['h/second', 'h/first']);
});

test('hidden details replace titles on disk and on the launcher without losing the destination', async () => {
  const card = widget();
  card.owner('user');
  const rows = [{ ...session('one'), title: 'private title' }];
  card.updateSessionCard([computer], rows, true, 'h');
  assert.equal(card.read().rows[0].title, 'private title');
  card.setLoaded(false);
  card.updateSessionCard([computer], rows, true);
  assert.equal(card.read().rows[0].title, '');
  card.setLoaded(true);
  card.updateSessionCard([computer], rows, false);
  await settle();
  assert.equal(card.read().rows[0].title, '');
  assert.equal(card.add().rows[0].id, 'h/one');
  assert.equal(JSON.stringify(card.sent.at(-1)).includes('private title'), false);
  card.updateSessionCard([computer], rows, true);
  assert.equal(card.read().rows[0].title, 'private title');
  card.updateSessionCard([computer], rows, true, undefined, true);
  assert.equal(card.read().rows[0].title, '');
});

for (const [change, next, scope] of [
  ['sign-out', null, 'official'], ['account switch', 'two', 'official'], ['server switch', 'one', 'company'],
]) {
  test(change + ' clears the stored snapshot immediately and refreshes every widget', async () => {
    const card = widget();
    card.owner('one');
    const sessions = [session('private')];
    card.updateSessionCard([computer], sessions, true, 'h');
    await settle();
    assert.equal(card.read().rows[0].title, 'private');
    card.sent.length = 0;
    card.owner(next, scope);
    assert.equal(card.files.size, 0);
    assert.equal(card.read(), null);
    await settle();
    assert.deepEqual(card.sent.map(update => [update.id, update.value.rows]), [['a', []], ['b', []]]);
    card.updateSessionCard([computer], sessions, true);
    assert.deepEqual(card.read().rows, []);
    card.updateSessionCard([computer], [session('new')], true, 'h');
    assert.equal(card.read().rows[0].title, 'new');
  });
}

test('an update already in flight cannot restore the old account after a clear', async () => {
  const gate = Promise.withResolvers();
  const displayed = [];
  const feed = new SessionCardFeed({
    save: () => true,
    async refresh(latest) { if (latest()) await gate.promise; displayed.push(latest()); },
  });
  feed.observe('official', account('one'));
  await settle();
  feed.update([computer], [session('private')], true, 'h');
  feed.observe('official', account(null));
  gate.resolve();
  await settle();
  assert.ok(displayed.every(value => value === null));
});

test('no computer, offline, and no sessions have distinct empty states', () => {
  const card = widget();
  card.owner(null);
  card.updateSessionCard([], [], true);
  assert.equal(card.read().status, 'noHosts');
  card.updateSessionCard([computer], [], true, 'h');
  assert.equal(card.read().status, 'empty');
  card.updateSessionCard([{ ...computer, connection: 'offline' }], [session('stale')], true);
  assert.equal(card.read().status, 'offline');
  assert.deepEqual(card.add().rows, []);
});

test('malformed snapshots never return even a partial session', () => {
  const good = { id: 'h/one', title: 'one', status: 'running', updatedAt: 1 };
  assert.equal(readSnapshot('{'), null);
  for (const row of [null, {}, { ...good, status: 'unsupported' }, { ...good, updatedAt: -5 },
    { ...good, title: {} }, { ...good, id: 'no-host' }]) {
    assert.equal(readSnapshot(JSON.stringify({ status: 'sessions', updatedAt: 1, rows: [good, row] })), null);
  }
});

test('changing the app language republishes unchanged rows and reconnecting restores the same list', async () => {
  const card = widget();
  const rows = [session('build')];
  card.owner(null);
  card.updateSessionCard([computer], rows, true, 'h');
  await settle();
  assert.equal(card.sent.at(-1).value.rows[0].label, 'Running');
  card.setLanguage('zh-CN');
  card.updateSessionCard([computer], rows, true);
  await settle();
  assert.equal(card.sent.at(-1).value.rows[0].label, '运行中');
  card.updateSessionCard([{ ...computer, connection: 'offline' }], rows, true);
  assert.equal(card.add().hint, '电脑已离线');
  card.updateSessionCard([computer], rows, true);
  assert.equal(card.add().rows[0].title, 'build');
});

async function connectedCard() {
  const { openApp } = await import('./app-store.mjs');
  const { HostSessions } = await import('../main/ets/state/HostSessions.ts');
  const { store } = openApp();
  store.refreshPendingAsks = () => {};
  const host = store.hosts[0];
  const old = widget();
  old.owner('owner');
  old.updateSessionCard([host], [{ ...session('A'), id: 'h1/A', hostId: 'h1' }], true, 'h1');
  const { card, read, owner } = widget(old.files);
  owner('owner');
  const feed = card.sessionCardFeed;
  const link = feed.link({ sessionCardId: 'h1/A' });
  const target = () => feed.destination(link, store.sessionCardHosts(), store.sessions, 'en');
  const client = new HostSessions('h1', 'Mac', async () => {}, update => store.receiveUpdate('h1', update));
  store.clients.set('h1', client);
  store.onSessionCardChange = id => card.updateSessionCard(store, id);
  const connect = resumed => {
    client.wire.identify('Mac', 'device', resumed);
    store.onSessionCardChange();
  };
  const event = event => client.receive({ type: 'event', event });
  const list = () => {
    const request = client.wire.listSessions(client.wire.listRevision);
    const reply = client.call(request);
    return async result => {
      client.receive({ type: 'response', id: request.id, result });
      await reply;
    };
  };
  connect(false);
  return { store, read, target, event, list, connect };
}

const summary = (id, title = id) => ({ id, agentId: 'codex', status: 'ready', title, updatedAt: 5 });

test('a session widget waits through partial events before opening a retained row', async () => {
  const { store, read, target, event, list } = await connectedCard();
  const reply = list();
  event({ type: 'session.removed', sessionId: 'B' });
  assert.equal(target(), null);
  assert.equal(read().status, 'reading');
  assert.equal(read().rows[0].id, 'h1/A');
  event({ type: 'session.summary', summary: summary('C') });
  assert.deepEqual(store.sessions.map(row => row.id), ['h1/C']);
  assert.equal(target(), null);
  assert.deepEqual(read().rows.map(row => row.id), ['h1/A']);
  await reply([summary('A'), summary('B')]);
  assert.deepEqual(target(), { sessionId: 'h1/A' });
  assert.deepEqual(read().rows.map(row => row.id).sort(), ['h1/A', 'h1/C']);
  event({ type: 'session.removed', sessionId: 'A' });
  assert.ok(target().notice);
  assert.deepEqual(read().rows.map(row => row.id), ['h1/C']);
});

test('a session widget carries a complete list through resume but waits again on a new connection', async () => {
  const { read, target, event, list, connect } = await connectedCard();
  await list()({ full: true, revision: 1, changed: [summary('A')], removed: [] });
  connect(true);
  assert.deepEqual(target(), { sessionId: 'h1/A' });
  event({ type: 'session.summary', summary: summary('A', 'Resumed'), rev: 2 });
  assert.equal(read().rows[0].title, 'Resumed');
  const late = list();
  connect(false);
  assert.equal(target(), null);
  assert.equal(read().status, 'reading');
  const current = list();
  await late([summary('B')]);
  event({ type: 'session.removed', sessionId: 'B', rev: 3 });
  assert.equal(target(), null);
  assert.equal(read().rows[0].title, 'Resumed');
  await current({ full: false, revision: 4, changed: [summary('A', 'New')], removed: ['B'] });
  assert.deepEqual(target(), { sessionId: 'h1/A' });
  assert.equal(read().rows[0].title, 'New');
});

test('widget tap for an unpaired computer says not paired once the paired host list is ready', () => {
  const feed = new SessionCardFeed({ save: () => true, async refresh() {} });
  feed.observe('official', { status: 'signedOut' });
  const h1 = { id: 'h1', name: 'Mac', connection: 'direct', signal: 'connected' };

  // 1. Before paired host list is ready (hostsReady = false) -> do not claim unpaired.
  feed.update([h1], [], true, 'h1', false, [], undefined, [], 'used', false);
  const unpairedSession = feed.link({ sessionCardId: 'gone/s1' });
  const unpairedBot = feed.link({ homeCard: 'bot/gone/b1' });
  assert.equal(feed.destination(unpairedSession, [h1], [], 'zh-CN').notice, sessionCardText(true).missing);
  assert.equal(feed.destination(unpairedBot, [h1], [], 'en').notice, sessionCardText(false).unavailable);

  // 2. Once paired host list IS ready (hostsReady = true) -> unpaired computer says not paired, never "may have been deleted".
  feed.update([h1], [], true, 'h1', false, [], undefined, [], 'used', true);
  const links = [
    unpairedSession,
    feed.link({ homeCard: 'session/gone/s1' }),
    unpairedBot,
    feed.link({ homeCard: 'usage/gone' }),
    feed.link({ homeCard: 'project/gone/0123456789abcdef' }),
  ];
  for (const lang of ['en', 'zh-CN']) {
    for (const link of links) {
      assert.deepEqual(feed.destination(link, [h1], [], lang), { notice: targetComputerNotPairedText(lang) });
    }
  }

  // 3. Paired live host whose session is gone still reports session missing.
  const deletedSession = feed.link({ sessionCardId: 'h1/deleted' });
  assert.deepEqual(feed.destination(deletedSession, [h1], [], 'zh-CN'), { notice: sessionCardText(true).missing });
});
