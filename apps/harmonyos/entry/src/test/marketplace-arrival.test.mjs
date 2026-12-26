import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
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
