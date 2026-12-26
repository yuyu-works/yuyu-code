import assert from 'node:assert/strict';
import test from 'node:test';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { load } from '../../../yuyu_kit/src/test/ets-page.mjs';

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
