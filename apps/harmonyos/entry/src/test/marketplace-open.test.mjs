import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { load, controls, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { resolveMarketplaceLink } from '../main/ets/state/MarketplaceLookup.ts';
import * as mcp from '../main/ets/state/McpProtocol.ts';
import * as copy from '../main/ets/yuyu/YuyuMarketText.ts';

const listing = { id: 'abcdefgh23', name: 'Report', kind: 'skill', handle: 'alex', slug: 'report', visibility: 'public' };
const found = { state: 'found', id: listing.id };

function open(hostId, request, hosts = ['A', 'B'].map(id => ({ id, connection: 'direct' }))) {
  const timers = new Map();
  const calls = [];
  const messages = [];
  const states = [];
  const { SearchMarketplace } = load('pages/SearchMarketplace.ets', {
    ...kit, ...mcp, ...copy, resolveMarketplaceLink, scaledFont: n => n, resolveProtectedPalette: () => ({}),
    marketplaceStrings: () => ({ chooseHostTitle: 'Choose computer', hostOnline: 'Online' }),
    themeStore: { initialize() {} },
    emptyInstanceSnapshot: () => ({ policy: { allowPublicMarketplace: true } }),
    setTimeout: fn => { timers.set(1, fn); return 1; }, clearTimeout: id => timers.delete(id),
  });
  const page = Object.assign(new SearchMarketplace.struct(), {
    initialAddress: '@alex/report', hostId, palette: {}, strings: { language: 'en' },
    onLinkState: (...state) => states.push(state),
    store: {
      hosts, onHostEvent: () => () => {}, showToast: text => messages.push(text),
      requestHost: async (id, method, params) => {
        calls.push([id, method, params]);
        if (method === 'market.community') return { items: [] };
        if (method === 'market.communityListing') return { state: 'listed', listing };
        return request(id);
      },
    },
    loadInstalled() {}, loadPublished() {}, loadDiscover() {},
  });
  page.aboutToAppear();
  return { page, calls, messages, states, timers };
}

test('no computer is selected implicitly, even if only one is online', async () => {
  const { page, calls, states } = open('', () => found, [{ id: 'B', name: 'Office', connection: 'direct' }]);
  assert.equal(page.effectiveHostId(), '');
  assert.deepEqual(calls, []);
  assert.match(textOn(page), /Choose a computer to open this Marketplace listing/);
  controls(page).find(button => button.label === 'Choose computer').press();
  controls(page).find(button => button.label.includes('Office')).press();
  await settle();
  assert.deepEqual(calls, [
    ['B', 'market.sharedListing', { address: '@alex/report' }],
    ['B', 'market.communityListing', { id: listing.id }],
  ]);
  assert.equal(page.selectedDiscoverItem.id, listing.id);
  assert.equal(page.linkedDetail.name, 'Report');
  page.closeDiscoverItem();
  assert.equal(page.linkedDetail, null);
  assert.deepEqual(states.at(-1), ['', 'B']);
});

test('an offline computer can reconnect and an old reply cannot win after switching', async () => {
  const delayed = Promise.withResolvers();
  const hosts = [{ id: 'A', connection: 'offline' }, { id: 'B', connection: 'direct' }];
  const { page, calls, messages } = open('A', id => id === 'A' ? delayed.promise : found, hosts);
  assert.deepEqual(calls, []);
  assert.equal(page.discoverLoading, false);
  assert.match(textOn(page), /Connect a computer to open/);
  hosts[0].connection = 'direct';
  page.hostChanged();
  assert.equal(calls.length, 1);
  page.selectHost('B');
  await settle();
  delayed.resolve({ state: 'taken-down' });
  await settle();
  assert.equal(page.selectedDiscoverItem.id, listing.id);
  assert.equal(page.effectiveHostId(), 'B');
  assert.deepEqual(messages, []);
  assert.deepEqual(calls.map(([id]) => id), ['A', 'B', 'B']);
});

test('a pending link waits again if the app locks and respects the server policy', async () => {
  const delayed = Promise.withResolvers();
  const { page, calls } = open('A', () => delayed.promise);
  page.locked = true;
  page.linkContextChanged();
  delayed.resolve(found);
  await settle();
  assert.equal(page.selectedDiscoverItem, null);
  assert.equal(calls.length, 1);
  page.instanceState.policy.allowPublicMarketplace = false;
  page.locked = false;
  page.linkContextChanged();
  assert.equal(calls.length, 1);
  page.instanceState.policy.allowPublicMarketplace = true;
  page.linkContextChanged();
  await settle();
  assert.equal(page.selectedDiscoverItem.id, listing.id);
});

test('a missing response times out and leaving the page discards late replies', async () => {
  for (const leave of [true, false]) {
    const delayed = Promise.withResolvers();
    const { page, calls, messages, timers } = open('A', () => delayed.promise);
    if (leave) page.aboutToDisappear();
    else timers.get(1)();
    delayed.resolve(found);
    await settle();
    assert.equal(calls.length, 1);
    if (!leave) assert.equal(page.discoverLoading, false, 'a stalled directory cannot leave a spinner after timeout');
    assert.deepEqual(messages, leave ? [] : ['Couldn’t read this listing.']);
    assert.equal(page.selectedDiscoverItem, null);
    assert.equal(timers.size, 0);
  }
});

test('unavailable listings leave the market open and end the pending link', async () => {
  for (const [state, text] of [
    ['gone', 'Marketplace listing not found.'], ['taken-down', 'Taken down'], ['newer', 'Update on your computer'],
  ]) {
    const { page, states, messages, timers } = open('A', () => ({ state }));
    await settle();
    assert.deepEqual(messages, [text]);
    assert.equal(page.discoverLoading, false);
    assert.deepEqual(states.at(-1), ['', 'A']);
    assert.equal(page.selectedDiscoverItem, null);
    assert.equal(timers.size, 0);
  }
});

test('the item page reuses the validated detail and does not start an installation', async () => {
  const calls = [];
  const { MarketplaceItemPage } = load('pages/MarketplaceItemPage.ets', kit);
  const page = Object.assign(new MarketplaceItemPage.struct(), {
    hostId: 'A', item: { ...listing, source: 'community' }, initialDetail: { ...listing, state: 'listed' },
    store: { fetchCommunityListing: async () => { calls.push('read'); return null; } },
  });
  page.aboutToAppear();
  await settle();
  assert.deepEqual(calls, []);
  assert.equal(page.detail.id, listing.id);
  assert.equal(page.installSheetOpen, false);
});
