import { notificationPermissionOption } from '../main/ets/state/NotificationActions.ts';
import { personalAgentCopy } from '../main/ets/yuyu/YuyuPersonalAgentText.ts';
import { SessionSendCoordinator } from '../main/ets/state/SessionSendCoordinator.ts';
import { normalizeLoadedDraft } from '../main/ets/state/DraftTypes.ts';
import * as sends from '../main/ets/state/PendingSend.ts';
import * as swarm from '../main/ets/state/SwarmProtocol.ts';
import { shouldRepublishNotificationForLanguage } from '../main/ets/state/LanguagePreferenceSync.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import * as drafts from '../main/ets/state/ComposerDrafts.ts';
import { HostCallError, HostSessions } from '../main/ets/state/HostSessions.ts';
import { AttachmentDraft, restoredTile } from '../main/ets/state/AttachmentDraft.ts';
import { withSessionChanges, withThread } from '../main/ets/state/SessionUpdates.ts';
import { buildGlobalNeedItems, isSessionPending, pendingAskReadKey } from '../main/ets/state/RequestStore.ts';
import { PublishedNotices } from '../main/ets/state/PublishedNotices.ts';
import * as subscriptionAlerts from '../main/ets/state/SubscriptionNotices.ts';
import { noticeActionOf, noticedRequest, NoticeSubjects, typedReply } from '../main/ets/state/NotificationAnswers.ts';

const read = (path) => readFileSync(new URL(`../main/ets/${path}`, import.meta.url), 'utf8');
const body = (path) => stripTypeScriptTypes(read(path).replace(/^@Observed\r?\n/gm, ''))
  .replace(/^import[\s\S]*?;\r?\n/gm, '').replace(/^export /gm, '');

/** A phone: its shade and its storage stay when the app is closed. */
function phone() {
  const shade = new Map();
  const stored = new Map();
  const log = { published: [], cancelled: [] };
  const manager = {
    SlotType: {}, ContentType: {},
    isNotificationEnabledSync: () => true,
    addSlot: async () => {},
    setBadgeNumber: async () => {},
    publish: async (request) => { shade.set(request.id, request); log.published.push(request.id); },
    cancel: async (id) => { shade.delete(id); log.cancelled.push(id); },
    cancelAll: async () => shade.clear(),
    getActiveNotifications: async () => [...shade.values()],
  };
  const preferences = {
    getPreferencesSync: () => ({
      getSync: (key, fallback) => stored.get(key) ?? fallback,
      putSync: (key, value) => stored.set(key, value),
      flush: async () => {},
    }),
  };
  const start = () => {
    const names = {
      ...kit, personalAgentCopy, notificationPermissionOption, shouldRepublishNotificationForLanguage, preferences, notificationManager: manager,
      ...subscriptionAlerts, PublishedNotices,
      noticeActionOf, NoticeSubjects, typedReply, util: { generateRandomUUID: () => randomUUID() },
      hilog: { info() {}, warn() {} },
      wantAgent: { getWantAgent: async (info) => info, OperationType: {}, WantAgentFlags: {} },
      systemTabletStrings: () => new Proxy({}, { get: (_t, name) => String(name) }),
      themeSoundPlayer: { hasSound: () => false, playScenario() {}, playAppTone() {} },
      canIUse: () => true,
      AppStorage: { setOrCreate() {} },
    };
    const controller = new Function(...Object.keys(names),
      body('state/NotificationController.ets') + '\nreturn notificationController;')(...Object.values(names));
    controller.initialize({});
    return controller;
  };
  return { shade, stored, log, start };
}

const need = (hostId, session, request, more = {}) => ({
  id: request === undefined ? `${hostId}/${session}` : `${hostId}/${session}::${request}`,
  kind: 'session', hostId, hostName: hostId, hostPlatform: 'darwin', hostOnline: true, askedAt: 1, title: session,
  sessionId: `${hostId}/${session}`, folder: '', projectName: '', agentIds: [], ...more,
});
const sync = (controller, items, known, foreground = false) =>
  controller.syncWaitingItems(items, 0, foreground, 'en', null, known,
    item => NoticeSubjects.content(item, 'person', id => id));
const waiting = (at) => [...at.shade.values()].filter((it) => it.id !== 900001).length;
const settle = () => new Promise((done) => setTimeout(done, 0));

test('a waiting summary and its Open button go to the session until a specific request arrives', async () => {
  const at = phone();
  const app = at.start();
  await sync(app, [need('h1', 's1')], () => true, true);
  const summary = [...at.shade.values()][0];
  const expected = kit.buildNotificationDeepLinkUri({ kind: 'session', hostId: 'h1', sessionId: 'h1/s1' });
  for (const agent of [summary.wantAgent, summary.actionButtons[0].wantAgent]) {
    const want = agent.wants[0];
    assert.equal(want.uri, expected);
    assert.equal(want.parameters.kettuEntryId, undefined);
  }
  const request = { id: 'q', kind: 'questions', entryId: 'e',
    entry: { question: { requestId: 'q', prompt: 'Choose', secret: true, choices: [] } } };
  await sync(app, [need('h1', 's1', 'q', { request })], () => true, true);
  assert.equal(at.shade.size, 1);
  const rawUri = [...at.shade.values()][0].wantAgent.wants[0].uri;
  assert.deepEqual(kit.parseExternalDeepLink(rawUri), {
    kind: 'overview', inbox: true, hostId: 'h1', sessionId: 'h1/s1', itemId: 'h1/s1::q', entryId: 'e', rawUri,
  });
});

test('after a restart the notification of a request that is gone is taken away, once that is known', async () => {
  const at = phone();
  await sync(at.start(), [need('h1', 's1', 'old')], () => true);
  assert.equal(waiting(at), 1);

  const app = at.start();
  await settle();
  await sync(app, [], () => false);
  assert.equal(waiting(at), 1, 'nothing is read yet');
  await sync(app, [need('h1', 's1', 'new')], () => true);
  assert.equal(waiting(at), 1, 'only the new one is left');
  assert.equal(at.log.cancelled.filter((id) => id !== 900001).length, 1);
  assert.equal(at.log.published.filter((id) => id !== 900001).at(-1), [...at.shade.keys()].find((id) => id !== 900001));
});

test('queued notification cleanup uses the known requests from the same snapshot as the waiting list', async () => {
  const at = phone();
  await sync(at.start(), [need('h1', 's1', 'old')], () => true);
  const app = at.start();
  await settle();
  let known = false;
  const pending = sync(app, [], () => known);
  known = true;
  await pending;
  assert.equal(waiting(at), 1);
  const resolved = sync(app, [], () => known);
  known = false;
  await resolved;
  assert.equal(waiting(at), 0);
});

test('what still waits and what a computer that is not connected asked stay', async () => {
  const at = phone();
  await sync(at.start(), [need('h1', 's1', 'a'), need('h1', 's2', 'gone'), need('h2', 's1', 'b')], () => true);
  const app = at.start();
  await settle();
  // The user looks at h1/s1, so nothing is posted for it now, and its old notification is not withdrawn.
  const item = need('h1', 's1', 'a');
  await app.syncWaitingItems([item], 0, true, 'en', item.sessionId, (notice) => !notice.hostIds.includes('h2'));
  assert.equal(waiting(at), 2);
  await sync(app, [item], () => true);
  assert.equal(waiting(at), 1);
});

test('notifications that are not of a request are never touched', async () => {
  const at = phone();
  await sync(at.start(), [need('h1', 's1', 'a')], () => true);
  at.shade.set(123456, { id: 123456 });
  const app = at.start();
  await settle();
  await sync(app, [], () => true, true);
  assert.deepEqual([...at.shade.keys()], [123456]);
});

test('a notification taken away while the app was closed is forgotten, and so is one the user opened', async () => {
  const at = phone();
  const first = at.start();
  const permission = { permission: { requestId: 'p1', title: 'npm test', toolKind: 'execute', rawInput: 'npm test',
    options: [{ optionId: 'yes', label: 'Allow', kind: 'allow_once' },
      { optionId: 'no', label: 'Deny', kind: 'reject_once' }] } };
  await sync(first, [need('h1', 's1', 'a', { request: { id: 'a', kind: 'permission', entry: permission } }), need('h1', 's2', 'b')], () => true);
  const { key } = JSON.parse(at.stored.get('notifSubjects'))[0];
  assert.notEqual(first.takePress({ kettuNotice: key, kettuNotifAction: 'deny' }), null);
  assert.equal(JSON.parse(at.stored.get('notifPublished')).length, 1, 'the one that was opened');
  at.shade.clear();
  const app = at.start();
  await settle();
  at.log.cancelled.length = 0;
  await sync(app, [], () => true);
  assert.deepEqual(at.log.cancelled.filter((id) => id !== 900001), []);
});

test('one put up again after a restart is no longer taken for one of the earlier run', () => {
  let saved = '';
  const first = new PublishedNotices((text) => { saved = text; });
  first.add({ key: 'a', id: 1, hostIds: ['h1'], sessionId: 'h1/s1' });
  const next = new PublishedNotices((text) => { saved = text; });
  next.restore(saved);
  next.add({ key: 'a', id: 1, hostIds: ['h1'], sessionId: 'h1/s1' });
  next.keepShown([]);
  assert.equal(JSON.parse(saved).length, 1, 'what the system showed was read before it was put up');
  next.restore('no list');
  assert.deepEqual(next.gone(new Set(), () => true), []);
});

test('the count of what waits, left by an earlier run, goes when the app is opened', async () => {
  const at = phone();
  await sync(at.start(), [need('h1', 's1', 'a')], () => true);
  assert.equal(at.shade.has(900001), true);
  await sync(at.start(), [need('h1', 's1', 'a')], () => false, true);
  assert.equal(at.shade.has(900001), false);
});

function appStore() {
  const names = {
    ...kit, ...sends, normalizeLoadedDraft, SessionSendCoordinator, currentHostStorageScope: () => 'official', ...swarm, HostCallError, HostSessions, AttachmentDraft, restoredTile, withSessionChanges, withThread,
    buildGlobalNeedItems, isSessionPending, pendingAskReadKey, showAppToast() {}, askLinkConfirmation: () => true,
    writeAppearancePref() {}, APPEARANCE_KEY_HOST_FILTER: 'hostFilter', APPEARANCE_KEY_HOME_BOT_ORDER: 'homeBotOrder',
    util: { generateRandomUUID: () => randomUUID() }, ...drafts,
    PreferencesDraftStorage: class { read() { return ''; } async write() {} },
    accountSession: { state: { status: 'signedOut' } }, relayRegions: { officialPinOf: () => null },
  };
  const Store = new Function(...Object.keys(names), body('state/AppStore.ets') + '\nreturn AppStore;')(...Object.values(names));
  const store = new Store();
  for (const id of ['h1', 'h2']) {
    store.savedHosts.set(id, { id });
    store.hosts = store.hosts.concat({ id, name: id, platform: 'darwin', signal: 'connected' });
    store.listRequests.set(id, 0);
    for (const list of ['tasks', 'routines', 'bots']) store.markListRead(id, list);
  }
  store.pairedHostsRead = true;
  return store;
}
const place = (sessionId, ...hostIds) => ({ hostIds: hostIds.length > 0 ? hostIds : ['h1'], sessionId });

test('what waits on a computer is known once it is connected and all its lists are read', () => {
  const store = appStore();
  assert.equal(store.waitsKnown(place('h1/s1'), []), true);

  store.hosts[0].signal = 'unreachable';
  assert.equal(store.waitsKnown(place('h1/s1'), []), false, 'not connected');
  assert.equal(store.waitsKnown(place('h2/s1', 'h2'), []), true, 'the other one is');
  assert.equal(store.waitsKnown(place('h2/s1', 'h2', 'h1'), []), false, 'its Bot is at home there');
  store.hosts[0].signal = 'connected';

  store.listRequests.set('h1', 'request-1');
  assert.equal(store.waitsKnown(place('h1/s1'), []), false, 'the sessions are being read again');
  store.listRequests.set('h1', 0);
  for (const list of ['tasks', 'routines', 'bots']) {
    store.listsRead.delete(`h1/${list}`);
    assert.equal(store.waitsKnown(place('h1/s1'), []), false, list);
    store.markListRead('h1', list);
  }

  store.pairedHostsRead = false;
  assert.equal(store.waitsKnown(place('h1/s1'), []), false);
  store.savedHosts.delete('h1');
  store.hosts = store.hosts.filter((host) => host.id !== 'h1');
  assert.equal(store.waitsKnown(place('h1/s1'), []), false, 'the paired computers are not read yet');
  store.pairedHostsRead = true;
  assert.equal(store.waitsKnown(place('h1/s1'), []), true, 'no longer paired');
  store.unreadableHostIds = ['h1'];
  assert.equal(store.waitsKnown(place('h1/s1'), []), false, 'still paired, but it cannot be read');
});

test('a session that waits is known once its requests are read', () => {
  const store = appStore();
  const items = [need('h1', 's1')];
  assert.equal(store.waitsKnown(place('h1/s1'), items), false);
  const asks = (more) => { store.pendingAsksBySession = { 'h1/s1': { requests: [], answeredHere: false, loading: false, readKey: '', ...more } }; };
  asks({ loading: true });
  assert.equal(store.waitsKnown(place('h1/s1'), items), false);
  asks({ failure: 'timeout' });
  assert.equal(store.waitsKnown(place('h1/s1'), items), false);
  asks({});
  assert.equal(store.waitsKnown(place('h1/s1'), items), true);
  store.pendingAskNeedsDrain = true;
  assert.equal(store.waitsKnown(place('h1/s1'), items), false, 'more sessions are to be read');
});

test('a session of a task is known once the task told its sessions', () => {
  const store = appStore();
  store.tasks = [{ id: 't1', hostId: 'h1', steps: [{ id: 'a', sessionId: 's1' }] }];
  assert.equal(store.waitsKnown(place('h1/s1'), []), false);
  assert.equal(store.waitsKnown(place('h1/s2'), []), true);
  store.taskSessions = [{ id: 'h1/s1', hostId: 'h1' }];
  assert.equal(store.waitsKnown(place('h1/s1'), []), true);
});

test('a button of a notification answers its own request and no other', () => {
  const permission = { ...need('h1', 's1', 'e1'), request: { id: 'e1', kind: 'permission', entry: { permission: { requestId: 'p1' } } } };
  const question = { ...need('h1', 's1', 'e2'), request: { id: 'e2', kind: 'questions', entry: { question: { requestId: 'q1' } } } };
  const items = [permission, question];
  assert.equal(noticedRequest(items, 'h1/s1', 'p1'), permission);
  assert.equal(noticedRequest(items, 'h1/s1', 'q1'), question);
  assert.equal(noticedRequest(items, 'h1/s1', 'q0'), undefined, 'an earlier question of the same session');
  assert.equal(noticedRequest(items, 'h1/s2', 'q1'), undefined);
  assert.equal(noticedRequest(items, 'h1/s1', ''), undefined, 'a button that names none answers none');
});

test('the page answers from a notification by its request, and says when that is gone', () => {
  const page = read('pages/Index.ets');
  const handler = page.slice(page.indexOf('handleNoticePress(press: NoticePress)'), page.indexOf('private stepAdjacentSession'));
  assert.match(handler, /const items = this\.store\.globalNeedItems\(\);/);
  assert.equal([...handler.matchAll(/noticedRequest\(items, sessionId, press\.requestId\)/g)].length, 1);
  assert.doesNotMatch(handler, /items\.find\(/);
  assert.match(handler, /if \(target === undefined && \(press\.action === 'allow' \|\| press\.action === 'deny' \|\| press\.action === 'reply'\)\) \{\s*this\.tellIfGone\(sessionId, press\.requestId\);/);
  assert.match(page, /activeSessionId,\s*\(notice: PublishedNotice\): boolean => this\.store\.waitsKnown\(notice, items\),/);
  assert.match(page, /NoticeSubjects\.content\(item, this\.store\.workflowOwner\(\), id => this\.store\.hostPairingKey\(id\)\)/);
});
