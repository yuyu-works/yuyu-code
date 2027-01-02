import { formatAppActionFailure } from '../main/ets/state/ActionFeedback.ts';
import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import { setImmediate as tick } from 'node:timers/promises';
import { offeredNotificationKinds } from '../../../yuyu_kit/src/main/ets/index.ts';
import { load, open } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { HostSessions } from '../main/ets/state/HostSessions.ts';
import { SUBSCRIPTION_DATES } from '../main/ets/state/UsageSubscriptions.ts';
import { tabComputers } from '../main/ets/yuyu/parity/YuyuComputersModel.ts';
import { openApp } from './app-store.mjs';

// The direct link stays up while the account changes. Deliver replies through the
// real session reader, which publishes preferences before an awaited call resumes.
function directLink() {
  const accountSession = { state: { status: 'signedIn', reading: { account: { id: 'a' } } } };
  const { store } = openApp(new Map(), { accountSession, relayRegions: { accountChanged() {} } });
  store.signedInAccount = 'a';
  store.botShareQueue = () => ({ accountChanged() {} });
  // This fixture drives only the notification requests by their position.
  store.refreshBots = async () => {};
  store.closePairingSheet = store.refreshDevices = () => {};
  Object.assign(store.connections.get('h1'), { accountChanged() {}, pushSupported: true });
  const requests = [];
  const client = new HostSessions('h1', 'Mac', async (raw, upload, timeout, current) => {
    assert.ok(current());
    requests.push(JSON.parse(raw));
  }, update => store.receiveUpdate('h1', update));
  client.writeGuard = () => store.hostWriteGuard('h1');
  after(() => client.close());
  store.clients.set('h1', client);
  store.mutedSessionsByHost.h1 = ['before'];
  store.hostNotificationsByHost.h1 = { choices: { permission: false, muted: ['before'] } };
  const waiting = [{ id: 'ask', hostId: 'h1', kind: 'session', request: { kind: 'permission' } }];
  store.globalNeedItems = () => waiting;
  const alerts = [];
  store.onNotificationStateChanged = items => alerts.push(items.map(item => item.id));
  const change = account => {
    accountSession.state = account ? { status: 'signedIn', reading: { account: { id: account } } } : { status: 'signedOut' };
    store.accountChanged();
  };
  const reply = (request, permission, muted) =>
    client.receive({ type: 'response', id: request.id, result: { choices: { permission, muted } } });
  return { store, client, requests, alerts, change, reply };
}

test('a retained direct link stays quiet until the current account confirms its choices', async () => {
  const { store, client, requests, alerts, change, reply } = directLink();
  store.syncNotificationsNow();
  change();
  store.syncNotificationsNow();
  assert.ok(alerts.every(items => items.length === 0));
  assert.equal(store.allowsLocalNotification('h1', 'permission'), false);
  assert.equal(store.globalNeedItems().length, 1);
  assert.deepEqual(requests.map(r => r.method), ['notifications.get']);
  client.receive({ type: 'error', id: requests[0].id, error: { code: 'internal', message: 'Try again' } });
  await tick();
  store.syncNotificationsNow();
  assert.deepEqual(alerts.at(-1), []);
  const retry = store.refreshHostNotifications('h1');
  reply(requests[1], false, ['still-muted']);
  await retry;
  store.syncNotificationsNow();
  assert.deepEqual(alerts.at(-1), []);
  change('b');
  reply(requests[2], true, []);
  await tick();
  assert.deepEqual(alerts.at(-1), ['ask']);
});

test('a partial notification reply cannot enable alerts, and older computers keep their fallback', async () => {
  const { store, requests, change, reply } = directLink();
  store.hosts.push({ id: 'legacy', name: 'Legacy', signal: 'connected', connection: 'direct' });
  store.clients.set('legacy', new HostSessions('legacy', 'Legacy', async () => {}, () => {}));
  change();
  const read = store.refreshHostNotifications('h1');
  reply(requests.at(-1), undefined, []);
  await read;
  assert.equal(store.allowsLocalNotification('h1', 'permission'), false);
  assert.equal(store.allowsLocalNotification('h1', 'errors'), false);
  assert.equal(store.allowsLocalNotification('legacy', 'permission'), true);
});

test('late notification reads and mute receipts cannot refill either cache on the same link', async () => {
  const { store, requests, change, reply } = directLink();
  const read = store.refreshHostNotifications('h1');
  const write = store.setSessionMuted('h1/work', true);
  assert.deepEqual(requests.map(r => r.method), ['notifications.get', 'notifications.set']);
  change();
  reply(requests[0], true, ['old-read']);
  reply(requests[1], true, ['old-write']);
  await read;
  assert.equal(await write, false);
  assert.deepEqual(store.mutedSessionsByHost, {});
  assert.deepEqual(store.hostNotificationsByHost, {});
  assert.equal(store.sessionIssues.size, 0);
  change('b');
  reply(requests[2], true, ['signed-out']);
  assert.deepEqual(store.mutedSessionsByHost, {});
  reply(requests[3], false, ['new']);
  await tick();
  assert.deepEqual(store.mutedSessionsByHost.h1, ['new']);
  assert.equal(store.hostNotificationsByHost.h1.choices.permission, false);
});

test('a mute receipt overtaken by a later read cannot replace its list', async () => {
  const { store, requests, reply } = directLink();
  const writing = store.setSessionMuted('h1/work', true);
  const reading = store.refreshHostNotifications('h1');
  reply(requests[1], false, ['new']);
  reply(requests[0], true, ['before', 'work']);
  await reading;
  assert.equal(await writing, false);
  assert.deepEqual(store.mutedSessionsByHost.h1, ['new']);
  assert.deepEqual(store.hostNotificationsByHost.h1.choices.muted, ['new']);
});

function holdNotificationWrite(client) {
  const gate = Promise.withResolvers();
  const send = client.send;
  client.send = async (raw, upload, timeout, current) => {
    const request = JSON.parse(raw);
    if (request.method !== 'notifications.set') return send(raw, upload, timeout, current);
    await gate.promise;
    if (!current()) throw new Error('offline');
    await send(raw, upload, timeout, current);
    const choices = { permission: true, ...request.params.choices };
    client.receive({ type: 'response', id: request.id, result: { choices } });
  };
  return gate;
}

test('a queued mute does not replace a list refreshed before the first write', async () => {
  const { store, client, requests, reply } = directLink();
  const gate = holdNotificationWrite(client);
  const writing = store.setSessionMuted('h1/work', true);
  const reading = store.refreshHostNotifications('h1');
  reply(requests[0], true, ['other']);
  await reading;
  gate.resolve();
  await tick();
  assert.deepEqual(requests.map(r => r.method), ['notifications.get']);
  assert.equal(await writing, false);
  assert.deepEqual(store.mutedSessionsByHost.h1, ['other']);
});

test('unmuting in settings preserves sessions added before the first write', async () => {
  const { store, client, requests, reply } = directLink();
  const gate = holdNotificationWrite(client);
  const failures = [];
  store.showToast = message => failures.push(message);
  const { HostNotificationsSettingsPage } = load('pages/HostNotificationsSettingsPage.ets', {
    tabComputers, offeredNotificationKinds, SUBSCRIPTION_DATES,
    formatAppActionFailure,
  });
  const page = open(HostNotificationsSettingsPage, { store, hostId: 'h1', strings: { language: 'en' } });
  reply(requests[0], true, ['before']);
  await tick();
  page.unmuteSession('before');
  const refresh = store.refreshHostNotifications('h1');
  reply(requests[1], true, ['before', 'added']);
  await refresh;
  gate.resolve();
  await tick();
  assert.deepEqual(requests.map(r => r.method), ['notifications.get', 'notifications.get']);
  assert.match(failures[0], /not sent/i);
  assert.deepEqual(store.mutedSessionsByHost.h1, ['before', 'added']);

  page.unmuteSession('before');
  await tick();
  assert.deepEqual(requests[2].params.choices.muted, ['added']);
  assert.equal(failures.length, 1);
  assert.deepEqual(page.notifState().choices.muted, ['added']);
  page.aboutToDisappear();
});

test('a cancelled notification write cannot block the next account after a failed read', async () => {
  const { store, client, requests, change, reply } = directLink();
  const old = store.updateHostNotifications('h1', { permission: true })
    .catch(error => assert.match(error.message, /did not confirm/i));
  assert.equal(requests[0].method, 'notifications.set');
  change('b');
  await tick();
  for (const request of requests.slice(1)) {
    client.receive({ type: 'error', id: request.id, error: { code: 'internal', message: 'Try again' } });
  }
  await old;
  assert.equal(store.hostSwitchStatus('h1', 'notifications'), '');
  assert.deepEqual(requests.map(r => r.method), ['notifications.set', 'notifications.get']);
  const write = store.updateHostNotifications('h1', { permission: false });
  assert.equal(requests[2].method, 'notifications.set');
  reply(requests[2], false, []);
  assert.equal((await write).choices.permission, false);
});
