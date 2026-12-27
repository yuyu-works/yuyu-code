import assert from 'node:assert/strict';
import test from 'node:test';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { all, load, textNodes, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';

const prefix = 'yuyu://marketplace/';
const parse = path => kit.parseExternalDeepLink(prefix + path);

test('public links decode each name once and fold only ASCII case', () => {
  for (const path of ['@Alex/Weekly-1', '%40%41lex/%57eekly%2D1']) {
    assert.deepEqual(parse(path), { kind: 'marketplace', marketplaceAddress: '@alex/weekly-1' });
  }
  assert.equal(parse('@0/Z').marketplaceAddress, '@0/z');
  assert.equal(parse('@a--b/a--b').marketplaceAddress, '@a--b/a--b');
  const name = '%41'.repeat(32);
  assert.equal(parse('%40' + name + '/' + name).marketplaceAddress, '@' + 'a'.repeat(32) + '/' + 'a'.repeat(32));
});

test('invalid links retain no input and cannot fall through to pairing or session routes', () => {
  for (const path of [
    '', 'report', '@a', '@a/', '@/b', 'a/b', 's/abcdefgh23', '@a/b/c', '/@a/b', '@a//b',
    '@a/b/', '@a/../b', '@a/%2e%2E', '@a/b?install=true', '@a/b?', '@a/b#', '@a/b#x',
    '@a/pair#secret', '@a/callback?code=secret&sessionId=s', '@a/b ', '@a/b\n', '@a/%00',
    '%2540a/b', '@a%2Fb', '@a/b%2Fc', '@a/%ff', '@a/%', '@K/b', '@a/%E2%84%AA',
    '@-a/b', '@a-/b', '@a/-b', '@a/b-', '@a_b/c', '@a/b.c', '@a/b+c', '@a/b\\c',
    '@' + 'a'.repeat(33) + '/b', '@a/' + 'b'.repeat(33), '@a/' + 'b'.repeat(5000),
  ]) assert.deepEqual(parse(path), { kind: 'marketplace' }, path.slice(0, 40));
  for (const authority of ['YUYU://marketplace', 'yuyu://MARKETPLACE', 'yuyu://marketplace:80', 'yuyu://user@marketplace']) {
    assert.deepEqual(kit.parseExternalDeepLink(authority + '/@a/b'), { kind: 'marketplace' });
  }
  assert.equal(kit.parseExternalDeepLink('https://marketplace/@a/b'), null);
  assert.equal(kit.parseExternalDeepLink('yuyu://marketplace.example/@a/b'), null);
});

test('item and publisher pages only share a canonical web address', () => {
  const { MarketplaceItemPage } = load('pages/MarketplaceItemPage.ets', kit);
  const { MarketplaceListingManagePage } = load('pages/MarketplaceListingManagePage.ets', kit);
  const item = new MarketplaceItemPage.struct();
  const manage = new MarketplaceListingManagePage.struct();
  const listing = { id: 'abcdefgh23', name: 'Report', handle: 'Alex', slug: 'Week-1' };
  const expected = 'https://code.anzhiyu.com/marketplace/@alex/week-1';
  for (const slug of [listing.slug, undefined, '../report', 'name?x', 'K']) {
    const row = { ...listing, slug };
    item.item = kit.parseMarketplaceCommunityDirectory({ items: [row] }).items[0];
    manage.listing = kit.parseMarketplacePublished({ listings: [row] }).items[0];
    assert.equal(manage.listingShareUrl(), slug === listing.slug ? expected : '');
    assert.equal(item.shareLinkUrl(), slug === listing.slug ? expected : '');
  }
  item.detail = { handle: '@Alex', slug: 'Week-1' };
  assert.equal(item.shareLinkUrl(), expected);
  item.detail = null;
  item.item = { ...item.item, source: 'skills', websiteUrl: 'https://example.org' };
  assert.equal(item.shareLinkUrl(), '');
});

test('a missing slug in the detail does not turn its id into a page address', () => {
  const { MarketplaceItemPage } = load('pages/MarketplaceItemPage.ets', kit);
  const item = new MarketplaceItemPage.struct();
  item.item = { source: 'community', publisher: 'alex', slug: 'report' };
  item.detail = kit.parseCommunityListingDetail({ state: 'listed', listing: {
    name: 'Report', id: 'abcdefgh23', handle: 'alex',
  } });
  assert.equal(item.shareLinkUrl(), 'https://code.anzhiyu.com/marketplace/@alex/report');
});

function registryItem(lang, overrides = {}) {
  const { MarketplaceItemPage } = load('pages/MarketplaceItemPage.ets', {
    ...kit, ...load('theme/MarketplaceStrings.ets'), scaledFont: size => size, resolveProtectedPalette: () => ({}),
  });
  return Object.assign(new MarketplaceItemPage.struct(), {
    lang, palette: {}, store: { hosts: [] },
    item: {
      id: 'workspace', name: 'Workspace', kind: 'mcp', source: 'mcp-registry', official: false, publisher: '', slug: '',
      version: null, updatedAt: '', installs: null, description: '', locales: {}, steps: [], waits: [], license: null,
      ...overrides,
    },
  });
}

test('marketplace facts list a missing version and date as one source and omit blank publishers', () => {
  for (const lang of ['en', 'zh-CN']) {
    const page = registryItem(lang);
    const copy = page.ms();
    const labels = page.factsRow().map(cell => cell.label);
    assert.deepEqual(labels, [copy.itemFactSource, copy.itemFactSetup]);
    assert.ok(!textNodes(page).some(node => node.text === copy.itemPublisherCard));
    assert.ok(!textOn(page).includes('chevron-right'));
    const linked = registryItem(lang, { websiteUrl: 'https://example.org' });
    assert.ok(textOn(linked).includes(copy.itemWebsite));
    assert.ok(!textOn(linked).includes('chevron-right'));
    const full = registryItem(lang, { publisher: 'Example', version: '1.2', updatedAt: '2026-01-02' });
    assert.deepEqual(full.factsRow().map(cell => cell.label), [copy.itemFactVersion, copy.itemFactSetup, copy.itemFactUpdated]);
    assert.ok(textOn(full).includes('Example chevron-right'));
  }
});

test('marketplace more button appears only for available actions', () => {
  const hasMenu = page => all(page, 'Button').some(button => button.bindMenu);
  assert.equal(hasMenu(registryItem('en')), false);
  assert.equal(hasMenu(registryItem('en', { websiteUrl: 'https://example.org' })), false);
  assert.equal(hasMenu(registryItem('en', { repositoryUrl: 'https://example.org/source' })), true);
  assert.equal(hasMenu(registryItem('en', { source: 'community', publisher: 'alex' })), true);
  assert.equal(hasMenu(registryItem('en', { source: 'community', publisher: 'alex', slug: 'example', official: true })), true);
  const workflow = registryItem('en', { kind: 'workflow' });
  assert.equal(hasMenu(workflow), true);
  workflow.installed = true;
  assert.equal(hasMenu(workflow), false);
});
