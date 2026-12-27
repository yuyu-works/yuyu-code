import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import { SessionCardFeed } from '../main/ets/form/SessionCardFeed.ts';
import { launch } from './external-arrival.mjs';

test('a cold link waits for both the restored computers and the account in either order', async () => {
  for (const accountFirst of [true, false]) {
    const { page, restored, want } = launch();
    want('@Alex/Report', true);
    page.aboutToAppear();
    const account = () => {
      page.account = { status: 'signedOut' };
      page.syncHostAccount();
    };
    const computers = async () => {
      page.store.hosts = [{ id: 'A' }];
      page.store.selectedHostId = 'A';
      restored.resolve();
      await settle();
    };
    if (accountFirst) account();
    else await computers();
    assert.equal(page.navStack.length, 0);
    assert.ok(page.pendingDeepLink);
    if (accountFirst) await computers();
    else account();
    assert.equal(page.pendingDeepLink, '');
    assert.equal(page.navStack.length, 1);
    assert.equal(page.topRoute().kind, 'market');
    assert.equal(page.topRoute().marketplaceAddress, '@alex/report');
    assert.equal(page.topRoute().hostId, 'A');
  }
});

test('unlock consumes the latest link once without guessing which computer to use', async () => {
  const { page, messages, restored, want } = launch();
  page.account.status = 'signedIn';
  page.security.locked = true;
  page.store.hosts = [{ id: 'A' }, { id: 'B' }];
  page.aboutToAppear();
  restored.resolve();
  await settle();
  for (const path of ['@alex/old', '%40Alex/Report']) {
    want(path);
    page.consumeDeepLink();
  }
  assert.deepEqual(messages, []);
  assert.deepEqual(page.navStack, []);
  page.security.locked = false;
  page.onSecurityChange();
  const route = page.topRoute();
  assert.equal(route.marketplaceAddress, '@alex/report');
  assert.equal(route.hostId, '');
  want('@alex/report');
  page.consumeDeepLink();
  assert.equal(page.topRoute().id, route.id);
  want('@alex/other');
  page.consumeDeepLink();
  assert.equal(page.navStack.length, 1);
  assert.equal(page.topRoute().marketplaceAddress, '@alex/other');
  assert.notEqual(page.topRoute().id, route.id);
});

test('a malformed warm link is only a notice after unlocking', async () => {
  const { page, messages, restored, want } = launch();
  page.account.status = 'signedOut';
  page.aboutToAppear();
  restored.resolve();
  await settle();
  page.security.locked = true;
  want('@alex/report?install=true');
  page.consumeDeepLink();
  assert.deepEqual(messages, []);
  page.security.locked = false;
  page.onSecurityChange();
  assert.deepEqual(messages, ['Invalid Marketplace link. Check the author and listing name.']);
  assert.deepEqual(page.navStack, []);
});

function cardLaunch() {
  const saved = [];
  const sessionCardFeed = new SessionCardFeed({
    save(snapshot) { saved.push(snapshot); return true; }, async refresh() {},
  });
  let onAccount;
  let scope = 'official';
  const app = launch({
    sessionCardFeed,
    updateSessionCard(store, id) { sessionCardFeed.update(store.hosts, store.sessions, true, id); },
  }, {
    sessionCardFeed, voiceVault: { bind() {} }, accountScopeKey: () => scope, accountAvatarStore: { ensureStorageInitialized() {}, onAccountState() {} },
    observeAccountState(fn) { onAccount = fn; onAccount({ status: 'signedOut' }); },
    observeCardAccount(dir, server, state) { sessionCardFeed.observe(server, state); },
  });
  const { page } = app;
  const opened = [];
  Object.assign(page.store, {
    hosts: [{ id: 'h', connection: 'direct' }], sessions: [], sessionCardHosts() { return this.hosts; },
    closeSession() {},
  });
  Object.assign(page, {
    switchToTab(index) { this.currentTab = index; },
    openSessionWithExternalPlan(id) { opened.push(id); },
  });
  page.account.status = 'signedOut';
  return {
    ...app, opened, saved,
    receive() {
      page.store.sessions = [{ id: 'h/one', hostId: 'h', title: 'One', phase: 'running', updatedAt: 1 }];
      page.store.onSessionCardChange('h');
    },
    change(user, server = scope) {
      scope = server;
      onAccount(user ? { status: 'signedIn', reading: { account: { id: user } } } : { status: 'signedOut' });
    },
  };
}

test('a URL takes precedence over a shortcut, and neither is redirected by a widget ID', () => {
  const { page, ability } = cardLaunch();
  const parameters = { yuyuShortcut: 'usage', sessionCardId: 'h/one' };
  ability.onNewWant({ uri: 'yuyu://overview', parameters });
  assert.deepEqual(JSON.parse(page.pendingDeepLink).link, { kind: 'overview', rawUri: 'yuyu://overview' });
  ability.onNewWant({ parameters });
  assert.deepEqual(JSON.parse(page.pendingDeepLink).link, { kind: 'usage', fromShortcut: true });
  ability.onNewWant({ parameters: { sessionCardId: 'h/one' } });
  assert.equal(JSON.parse(page.pendingDeepLink).link.sessionId, 'h/one');
});

test('a session widget tap waits for unlock, restored hosts and the first live list, then opens only once', async () => {
  const { page, opened, messages, restored, ability, receive } = cardLaunch();
  page.security.locked = true;
  ability.onCreate({ parameters: { sessionCardId: 'h/one' } });
  page.aboutToAppear();
  restored.resolve();
  await settle();
  assert.deepEqual(opened, []);
  page.security.locked = false;
  page.onSecurityChange();
  assert.ok(page.pendingDeepLink);
  assert.deepEqual(messages, []);
  receive();
  receive();
  assert.deepEqual(opened, ['h/one']);
  assert.equal(page.pendingDeepLink, '');
  page.store.sessions = [];
  page.currentTab = 2;
  page.navStack = [{ kind: 'settings' }];
  ability.onNewWant({ parameters: { params: JSON.stringify({ sessionCardId: 'h/one' }) } });
  page.consumeDeepLink();
  assert.deepEqual(opened, ['h/one']);
  assert.deepEqual(page.navStack, []);
  assert.equal(page.currentTab, 0);
  assert.match(messages[0], /no longer available/);
});

test('account and server changes discard the widget and a tap queued behind the lock', async () => {
  const { page, opened, restored, ability, receive, change, saved } = cardLaunch();
  ability.onCreate({});
  page.aboutToAppear();
  restored.resolve();
  await settle();
  change('first');
  for (const [user, server] of [['second'], ['second', 'private'], [null, 'private']]) {
    receive();
    assert.equal(saved.at(-1).rows[0].title, 'One');
    page.security.locked = true;
    ability.onNewWant({ parameters: { sessionCardId: 'h/one' } });
    page.consumeDeepLink();
    change(user, server);
    assert.equal(saved.at(-1), null);
    receive();
    page.security.locked = false;
    page.onSecurityChange();
    assert.deepEqual(opened, []);
    assert.equal(page.pendingDeepLink, '');
  }
});

test('moving to another page or tab drops a widget tap waiting for the computer', async () => {
  for (const field of ['navStack', 'currentTab']) {
    const { page, opened, messages, restored, ability, receive } = cardLaunch();
    ability.onCreate({});
    page.aboutToAppear();
    restored.resolve();
    await settle();
    page.store.hosts[0].signal = 'connecting';
    ability.onNewWant({ parameters: { sessionCardId: 'h/one' } });
    page.consumeDeepLink();
    assert.ok(page.pendingDeepLink);
    if (field === 'navStack') page.pushRoute({ kind: 'session', sessionId: 'h/other' });
    else page.switchToTab(2);
    for (const [name, watch] of page.constructor.watches) {
      if (name === field) page[watch]();
    }
    page.store.hosts[0].signal = 'connected';
    receive();
    assert.deepEqual(opened, []);
    assert.equal(page.pendingDeepLink, '');
    assert.deepEqual(messages, []);
    if (field === 'navStack') assert.equal(page.topRoute().sessionId, 'h/other');
    else assert.equal(page.currentTab, 2);
  }
});

test('overview widget links wait for unlock and cannot open a removed computer', async () => {
  const { page, ability, restored, messages } = cardLaunch();
  page.security.locked = true;
  ability.onCreate({ parameters: { homeCard: 'usage/h' } });
  page.aboutToAppear();
  const picks = [];
  page.store.pickComputer = id => picks.push(id);
  restored.resolve();
  await settle();
  assert.deepEqual(picks, []);
  page.security.locked = false;
  page.onSecurityChange();
  assert.deepEqual(picks, ['h']);
  assert.equal(page.currentTab, 3);
  ability.onNewWant({ parameters: { homeCard: 'usage/gone' } });
  page.consumeDeepLink();
  assert.deepEqual(picks, ['h']);
  assert.match(messages.at(-1), /no longer available/);
});
