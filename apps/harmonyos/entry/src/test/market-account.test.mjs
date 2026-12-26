import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as settle } from 'node:timers/promises';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { load } from '../../../yuyu_kit/src/test/ets-page.mjs';
import * as mcp from '../main/ets/state/McpProtocol.ts';
import { HostCallError } from '../main/ets/state/HostSessions.ts';

const account = name => ({ name, email: name + '@example.org', publishing: true });
const parts = {
  ...kit, ...mcp, HostCallError,
  emptyInstanceSnapshot: () => ({ policy: {} }), themeStore: { initialize() {} },
  accountSession: { state: { reading: { account: account('Phone') } } },
};
const { SearchMarketplace } = load('pages/SearchMarketplace.ets', parts);
const { MarketplaceYouPage } = load('pages/MarketplaceYouPage.ets', parts);

function pageWith(requestHost) {
  const page = new SearchMarketplace.struct();
  page.store = {
    hosts: ['A', 'B'].map(id => ({ id, connection: 'direct' })),
    requestHost,
    onHostEvent: handler => { page.receive = handler; },
  };
  page.hostId = page.activeHostId = 'A';
  return page;
}

test('only a publishing computer can supply the profile, even with zero listings', async () => {
  for (const [reply, state] of [
    [{ account: null }, 'signedOut'], [{ account: {} }, 'denied'],
    [{ account: { ...account('A'), publishing: 1 } }, 'denied'],
    [{ account: { email: 'a', name: null } }, 'denied'],
    [{ account: { publishing: true } }, 'denied'],
    [new HostCallError('forbidden', ''), 'denied'],
    [new HostCallError('unknown_method', ''), 'failed'], [null, 'failed'],
  ]) {
    const calls = [];
    const page = pageWith(async (...args) => {
      calls.push(args);
      if (reply instanceof Error) throw reply;
      return reply;
    });
    await page.loadPublished();
    assert.deepEqual(calls, [['A', 'market.account', null]]);
    assert.equal(page.publishingState, state);
    assert.equal(page.avatarDisplayName(), '');
    assert.equal(page.publishedResult, null);
  }
  const page = pageWith(async (_, method) => method === 'market.account'
    ? { account: account('Ada') } : { account: { name: null, email: ' ADA@example.org ' }, drafts: [] });
  await page.loadPublished();
  assert.equal(page.avatarDisplayName(), 'Ada');
  const you = Object.assign(new MarketplaceYouPage.struct(), { publishedResult: page.publishedResult });
  assert.equal(you.displayName(), 'Ada');
  assert.equal(you.avatarInitial(), 'A');
  you.selectedListing = {};
  you.publishSheetOpen = true;
  you.publishDraftId = 'old';
  you.clearPublisher();
  assert.equal(you.selectedListing, null);
  assert.equal(you.publishSheetOpen, false);
  assert.equal(you.publishDraftId, '');
});

test('late lists cannot cross computers, same-computer account changes or disconnects', async () => {
  let user = 'first';
  const lists = [];
  const page = pageWith(async (id, method) => method === 'market.account'
    ? { account: account(user) } : new Promise(resolve => lists.push(resolve)));
  page.loadDiscover = page.loadInstalled = async () => {};
  page.aboutToAppear();
  await settle();
  user = 'second';
  page.selectHost('B');
  await settle();
  lists[1]({ account: account(user) });
  await settle();
  assert.equal(page.avatarDisplayName(), 'second');
  user = 'third';
  page.selectHost('A');
  await settle();
  user = 'fourth';
  page.receive('A', { type: 'market.publishedChanged', raw: { accountChanged: true } });
  assert.equal(page.publishedResult, null);
  await settle();
  lists[3]({ account: account(user) });
  lists[0]({ account: account('first') });
  lists[2]({ account: account('third') });
  await settle();
  assert.equal(page.avatarDisplayName(), 'fourth');
  page.store.hosts[0].connection = 'offline';
  page.hostChanged();
  assert.equal(page.publishedResult, null);
});

test('mismatched lists trigger a fresh account read and publishing checks ownership again', async () => {
  let reads = 0;
  const page = pageWith(async (_, method) => method === 'market.account'
    ? { account: account(++reads === 1 ? 'old' : 'new') } : { account: account('new') });
  await page.loadPublished();
  assert.equal(reads, 2);
  assert.equal(page.avatarDisplayName(), 'new');
  const you = Object.assign(new MarketplaceYouPage.struct(), {
    publishedResult: page.publishedResult, publisherRevision: page.publisherRevision,
    verifyPublisher: revision => page.verifyPublisher(revision),
  });
  page.store.requestHost = async () => ({ account: null });
  await you.openPublishFlow('/old', 'draft');
  assert.equal(you.publishSheetOpen, false);
  assert.equal(page.publishedResult, null);
});

test('only the latest installed load on the current computer may update the list', async () => {
  const answers = [];
  const page = pageWith(async (_, method) => method === 'market.ownPlugins'
    ? new Promise(resolve => answers.push(resolve)) : null);
  const first = page.loadInstalled();
  const second = page.loadInstalled();
  answers[1]({ plugins: [{ id: 'new' }] });
  await second;
  answers[0]({ plugins: [{ id: 'old' }] });
  await first;
  assert.equal(page.agentOwnPlugins[0].id, 'new');
  const third = page.loadInstalled();
  page.activeHostId = 'B';
  answers[2]({ plugins: [{ id: 'other' }] });
  await third;
  assert.equal(page.agentOwnPlugins[0].id, 'new');
});

test('initial publishing never promotes an unlisted or private choice to public', async () => {
  const { MarketplacePublishSheet } = load('components/MarketplacePublishSheet.ets', parts);
  const sent = [];
  const sheet = Object.assign(new MarketplacePublishSheet.struct(), {
    hostId: 'A', existingHandle: 'tester', verifyPublisher: async () => true,
    store: {
      checkFolderForPublish: async () => ({
        visibility: 'unlisted', listingId: null, folder: 'demo', notes: '', suggestedHandle: null, hasAsk: true, problems: [],
      }),
      publishFolderToMarket: async (_, __, visibility) => { sent.push(visibility); return { id: 'example' }; },
      updateMarketListing: async () => { sent.push('update'); },
    },
  });
  await sheet.runCheckFolder('demo');
  assert.equal(sheet.publishVisibility, 'private');
  await sheet.handlePublish();
  assert.deepEqual(sent, ['private']);
  sheet.publishVisibility = 'unlisted';
  await sheet.handlePublish();
  assert.ok(!sent.includes('public') && !sent.includes('update'));
  sheet.publishVisibility = 'public';
  await sheet.handlePublish();
  assert.equal(sent.at(-1), 'public');
});

test('missing and unsupported publishing visibility stay private', () => {
  for (const visibility of [null, undefined, 'link', 'other', 'private']) {
    assert.equal(kit.parsePublishPlan({ ask: { visibility } }).visibility, 'private');
  }
  assert.equal(kit.parsePublishPlan({ ask: { visibility: 'public' } }).visibility, 'public');
});
