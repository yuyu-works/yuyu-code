import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { setImmediate as settle } from 'node:timers/promises';
import { utf8Encode } from '@yuyu/kit';
import { controls, load, open } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { SessionCardFeed } from '../main/ets/form/SessionCardFeed.ts';
import { readSnapshot } from '../main/ets/form/SessionSnapshot.ts';
import * as copy from '../main/ets/yuyu/YuyuSessionCardText.ts';
import { launch } from './external-arrival.mjs';
import { openApp } from './app-store.mjs';

const host = { id: 'h1', connection: 'direct', signal: 'connected' };
const session = { id: 'h1/s', hostId: 'h1', phase: 'running', updatedAt: 5, title: 'Private build' };
const signedIn = id => ({ status: 'signedIn', reading: { account: { id } } });

function launcher(files = new Map(), user = 'one', locked = false) {
  const fileIo = {
    accessSync: path => files.has(path), readTextSync: path => files.get(path), OpenMode: {},
    openSync: path => ({ fd: path }), closeSync() {}, unlinkSync: path => files.delete(path),
    writeSync(path, bytes) { files.set(path, Buffer.from(bytes).toString()); return bytes.byteLength; },
    renameSync(from, to) { files.set(to, files.get(from)); files.delete(from); },
  };
  const data = load('form/SessionCardData.ets', {
    ...copy, fileIo, readSnapshot, formBindingData: { createFormBindingData: value => value },
    i18n: { System: { getAppPreferredLanguage: () => 'zh-CN' } },
  });
  const shown = [];
  const api = load('form/SessionWidget.ets', {
    ...data, fileIo, utf8Encode, SessionCardFeed,
    formProvider: {
      getPublishedRunningFormInfos: async () => [{ formId: '7', formName: 'Sessions' }],
      updateForm: async (_, value) => shown.push(value),
    },
    securityLock: { snapshot: () => ({ enabled: locked, loaded: true }) },
    notificationController: { snapshot: () => ({ prefs: { showDetails: true } }) },
  });
  api.observeCardAccount('app', 'official', signedIn(user));
  const store = { sessionCardHosts: () => [host], sessions: [session], failedListHosts: [] };
  const update = fresh => api.updateSessionCard(store, fresh);
  const card = () => data.storedSessionCard('app');
  return { files, shown, api, store, update, card };
}

test('an online host is reading until a successful empty list, including the last of two hosts', () => {
  const { store, update, card } = launcher();
  store.sessionCardHosts = () => [host, { ...host, id: 'h2' }];
  store.sessions = [];
  update();
  assert.equal(card().hint, '正在读取');
  update('h1');
  assert.equal(card().hint, '正在读取');
  update('h2');
  assert.equal(card().hint, '还没有会话');
});

test('a cold start keeps only the same owner’s last session rows until the list arrives', async () => {
  const first = launcher();
  first.update('h1');
  const files = new Map(first.files);
  const lastUpdate = first.card().updated;
  const { api, store, update, card, shown } = launcher(first.files);
  assert.equal(card().rows[0]?.title, session.title);
  store.sessions = [];
  update();
  await settle();
  assert.equal(shown.at(-1).rows[0]?.title, session.title);
  assert.equal(shown.at(-1).updated, lastUpdate);
  const feed = api.sessionCardFeed;
  const link = feed.link({ sessionCardId: session.id });
  assert.equal(feed.destination(link, [host], [session], 'en'), null);
  store.sessionCardHosts = () => [{ ...host, connection: 'offline', signal: 'offline' }];
  update();
  assert.equal(card().hint, '电脑已离线');
  assert.equal(card().rows[0]?.title, session.title);
  store.sessionCardHosts = () => [host];
  store.failedListHosts = ['h1'];
  update();
  assert.equal(card().rows[0]?.title, session.title);
  assert.match(card().updated, /没读到.*重试/);
  assert.equal(card().retry, true);
  store.failedListHosts = [];
  update('h1');
  assert.equal(card().hint, '还没有会话');
  assert.deepEqual(card().rows, []);
  const changed = launcher(new Map(files), 'two');
  assert.deepEqual(changed.card().rows, []);
  const hidden = launcher(new Map(files), 'one', true);
  assert.equal(hidden.card().rows.length, 1);
  assert.doesNotMatch(JSON.stringify([...hidden.files.values()]), /Private/);
});

test('two failures end a pending row tap and offer a retry only on that computer', async () => {
  const { api, card } = launcher();
  const { store } = openApp();
  const client = store.clients.get(host.id);
  let calls = 0;
  let retry;
  const messages = [];
  const first = Promise.withResolvers();
  client.wire = { listSessions: () => ({ id: ++calls }) };
  client.call = async request => {
    if (request.id === 1) await first.promise;
    if (request.id < 3) throw new Error('unavailable');
    store.sessions = [];
    store.onSessionCardChange(host.id);
  };
  store.hostOnline = id => id === host.id;
  const feed = api.sessionCardFeed;
  const { ability, page, restored } = launch({ ...api, ...copy, securityLock: { isLocked: false } }, { sessionCardFeed: feed });
  Object.assign(page.store, {
    sessions: [], closeSession() {}, sessionCardHosts: () => [host],
    showToast(message, label, action) { messages.push([message, label]); retry = action; },
    retryCardList(id) { return store.retryCardList(id); },
  });
  Object.defineProperty(page.store, 'failedListHosts', { get: () => store.failedListHosts });
  page.switchToTab = tab => { page.currentTab = tab; };
  page.account.status = 'signedOut';
  ability.onNewWant({ parameters: { sessionCardId: session.id } });
  page.aboutToAppear();
  restored.resolve();
  await settle();
  store.onSessionCardChange = page.store.onSessionCardChange;
  const run = store.loadHostList(host.id, client);
  assert.ok(page.pendingDeepLink);
  assert.equal(calls, 1);
  first.resolve();
  await run;
  assert.equal(calls, 2);
  assert.equal(page.pendingDeepLink, '');
  assert.match(messages[0][0], /couldn.t read|couldn.t load/i);
  assert.equal(messages[0][1], 'Retry');
  assert.match(card().hint, /没读到.*重试/);
  assert.equal(card().retry, true);
  await store.retryCardList('removed');
  assert.equal(calls, 2);
  retry();
  await settle();
  assert.equal(calls, 3);
  assert.equal(card().hint, '还没有会话');
  assert.equal(card().retry, false);
  retry();
  assert.equal(calls, 3);
});

test('pressing the failed widget retries a current failed host, never an arbitrary host or an old account', async () => {
  const { api, store, update, card } = launcher();
  store.failedListHosts = ['unpaired', 'h1'];
  store.sessions = [];
  update();
  const feed = api.sessionCardFeed;
  const { ability, page, restored } = launch({ ...api, ...copy, securityLock: { isLocked: false } }, { sessionCardFeed: feed });
  const retries = [];
  Object.assign(page.store, store, { closeSession() {}, retryCardList: id => retries.push(id) });
  page.switchToTab = tab => { page.currentTab = tab; };
  page.account.status = 'signedOut';
  page.aboutToAppear();
  restored.resolve();
  await settle();
  const { SessionCard } = load('form/SessionCard.ets', {
    LocalStorage: class {}, $r: key => key,
    postCardAction(_, action) { ability.onNewWant({ parameters: action.params }); },
  });
  const press = controls(open(SessionCard, card())).at(-1).press;
  press();
  page.consumeDeepLink();
  assert.deepEqual(retries, ['h1']);
  press();
  api.observeCardAccount('app', 'official', signedIn('two'));
  page.consumeDeepLink();
  assert.deepEqual(retries, ['h1']);
});

test('Sessions asks the launcher for scheduled redraws', () => {
  const config = JSON.parse(readFileSync(new URL('../main/resources/base/profile/form_config.json', import.meta.url)));
  const card = config.forms.find(form => form.name === 'Sessions');
  assert.equal(card.updateEnabled, true);
  assert.equal(card.updateDuration, 1);
});

test('a redraw from disk ages an empty reading but keeps the last successful time beside saved rows', t => {
  const then = new Date(2026, 6, 15, 10, 30).getTime();
  t.mock.timers.enable({ apis: ['Date'], now: then });
  const empty = launcher();
  empty.store.sessions = [];
  empty.update();
  const live = launcher();
  live.update('h1');
  const cached = launcher(live.files);
  const key = 'app/session-card.json';
  const stored = [empty, cached].map(item => item.files.get(key));
  assert.ok(stored.every(raw => readSnapshot(raw).status === 'reading'));
  assert.equal(empty.card().hint, '正在读取');
  t.mock.timers.tick(5 * 60000 - 1);
  assert.equal(empty.card().hint, '正在读取');
  t.mock.timers.tick(1);
  assert.equal(empty.card().hint, '打开鱼鱼 Code 更新');
  assert.equal(copy.cardHint(copy.sessionCardText(false), readSnapshot(stored[0])), 'Open Yuyu Code to update');
  assert.equal(cached.card().rows[0].title, session.title);
  assert.equal(cached.card().updated, copy.cardUpdated(then, true));
  assert.doesNotMatch(JSON.stringify(cached.card()), /正在读取/);
  assert.deepEqual([empty, cached].map(item => item.files.get(key)), stored);
});

test('a retry starts its own reading clock and unrelated updates do not postpone its expiry', t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1000000000 });
  const { store, update, card, files } = launcher();
  const saved = () => readSnapshot(files.get('app/session-card.json'));
  store.sessions = [];
  store.failedListHosts = ['h1'];
  update();
  assert.equal(saved().status, 'failed');
  t.mock.timers.tick(10 * 60000);
  store.failedListHosts = [];
  update();
  assert.equal(saved().status, 'reading');
  assert.equal(saved().updatedAt, Date.now());
  assert.equal(card().hint, '正在读取');
  t.mock.timers.tick(4 * 60000);
  update();
  t.mock.timers.tick(60000);
  assert.equal(card().hint, '打开鱼鱼 Code 更新');
  update('h1');
  assert.equal(card().hint, '还没有会话');
});

test('a fresh list replaces the retained time once even with another host still reading', t => {
  const then = 1000000000;
  t.mock.timers.enable({ apis: ['Date'], now: then });
  const first = launcher();
  first.update('h1');
  t.mock.timers.tick(60000);
  const { store, update, files } = launcher(first.files);
  store.sessionCardHosts = () => [host, { ...host, id: 'h2' }];
  const saved = () => readSnapshot(files.get('app/session-card.json'));
  update();
  assert.equal(saved().updatedAt, then);
  update('h1');
  assert.equal(saved().status, 'reading');
  assert.equal(saved().updatedAt, Date.now());
  const received = saved().updatedAt;
  t.mock.timers.tick(60000);
  store.sessions = [{ ...session, updatedAt: session.updatedAt + 1 }];
  update('h1');
  assert.equal(saved().updatedAt, received);
  update('h2');
  assert.equal(saved().status, 'sessions');
});
