import assert from 'node:assert/strict';
import test from 'node:test';
import { HostCallError } from '../main/ets/state/HostSessions.ts';
import { resolveMarketplaceLink } from '../main/ets/state/MarketplaceLookup.ts';

const listing = {
  handle: 'alex', slug: 'report', name: 'Weekly report', id: 'abcdefgh23',
  kind: 'agent-plugin', visibility: 'public', version: '2.0.0',
};
const address = '@alex/report';
const shared = ['market.sharedListing', { address }];
const getListing = ['market.communityListing', { id: listing.id }];
const found = { state: 'found', id: listing.id };
const detail = { state: 'listed', listing };
const missing = new HostCallError('unknown_method', 'Unavailable');

async function resolve(replies, expected, current = () => true) {
  const calls = [];
  const result = await resolveMarketplaceLink(address, async (method, params) => {
    calls.push([method, params]);
    const reply = replies.shift();
    if (reply instanceof Error) throw reply;
    return reply;
  }, current);
  assert.deepEqual(calls, expected);
  return result;
}

test('lookup only reads a validated listing and prepares the normal item page without a cached row', async () => {
  const result = await resolve([found, detail], [shared, getListing]);
  assert.equal(result.state, 'listed');
  assert.equal(result.item.id, listing.id);
  assert.equal(result.item.publisher, 'alex');
  assert.equal(result.item.kind, 'plugin');
  assert.equal(result.detail.name, listing.name);
  assert.equal(result.detail.version, listing.version);
});

test('old computers can find an exact public match on a later page', async () => {
  for (const initial of [missing, new HostCallError('method_not_found', ''), { state: 'gone' }]) {
    const items = [
      { ...listing, handle: 'other' }, { ...listing, slug: 'different' },
      { ...listing, visibility: 'link' }, { ...listing, visibility: 'private' },
    ];
    const result = await resolve([initial, { items, next: 'more' }, { items: [listing] }, detail], [
      shared, ['market.community', { publisher: 'alex', refresh: true }],
      ['market.community', { publisher: 'alex', cursor: 'more' }], getListing,
    ]);
    assert.equal(result.state, 'listed');
    assert.equal(result.item.id, listing.id);
  }
});

test('host errors, missing listings and repeated cursors terminate with a specific result', async () => {
  const first = ['market.community', { publisher: 'alex', refresh: true }];
  for (const [reply, state] of [
    [{ state: 'newer' }, 'newer'], [{ state: 'taken-down' }, 'taken-down'],
    [{ state: 'found', id: '../bad' }, 'failed'], [null, 'failed'], [new Error('offline'), 'failed'],
  ]) assert.equal((await resolve([reply], [shared])).state, state);
  for (const [reply, state] of [
    [{ state: 'gone' }, 'gone'], [{ state: 'taken-down' }, 'taken-down'], [missing, 'newer'],
    [{ ...detail, listing: { ...listing, slug: 'other' } }, 'gone'],
    [{ ...detail, listing: { ...listing, id: 'abcdefgh24' } }, 'failed'],
    [{ ...detail, listing: { ...listing, visibility: 'private' } }, 'gone'],
    [null, 'failed'],
  ]) assert.equal((await resolve([found, reply], [shared, getListing])).state, state);
  for (const [reply, state] of [
    [{ items: [] }, 'gone'], [missing, 'newer'], [{ items: [], error: 'failed' }, 'failed'],
    [{ items: [], next: '' }, 'failed'],
  ]) assert.equal((await resolve([missing, reply], [shared, first])).state, state);
  const loop = { items: [], next: 'loop' };
  assert.equal((await resolve([missing, loop, loop],
    [shared, first, ['market.community', { publisher: 'alex', cursor: 'loop' }]])).state, 'failed');
});

test('a cancelled lookup never continues onto another page or requests details', async () => {
  for (const reply of [found, missing, { state: 'gone' }]) {
    let active = true;
    const calls = [];
    await resolveMarketplaceLink(address, async method => {
      calls.push(method);
      active = false;
      if (reply instanceof Error) throw reply;
      return reply;
    }, () => active);
    assert.deepEqual(calls, ['market.sharedListing']);
  }
});

test('only a canonical name can reach the computer', async () => {
  const calls = [];
  for (const name of ['@alex/bad?install', '@Alex/report', 'alex/report', 's/abcdefgh23', '@alex/../other']) {
    await resolveMarketplaceLink(name, async method => { calls.push(method); return null; }, () => true);
  }
  assert.deepEqual(calls, []);
});
