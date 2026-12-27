import assert from 'node:assert/strict';
import test from 'node:test';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { all, controls, load, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { ConversationLookup } from '../main/ets/state/ConversationLookup.ts';
import * as catalog from '../main/ets/state/SearchCatalog.ts';

const { GlobalSearchPage } = load('pages/GlobalSearchPage.ets', {
  ...kit, ...catalog, ConversationLookup, scaledFont: n => n, PersistentStorage: { persistProp() {} },
});
const { stringsFor } = load('theme/Strings.ets');
const hit = id => ({ sessionId: id + '/s', entryId: 'entry', snippet: 'needle', pos: 1, matches: 1 });

function search(t, ids, read) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const store = {
    hosts: ids.map(id => ({ id, name: 'Computer ' + id, signal: 'connected' })),
    selectedHostId: null, artifacts: [], artifactFailures: [],
    sessions: ids.map(hostId => ({ hostId, id: hostId + '/s', title: 'Chat ' + hostId,
      projectName: '', projectPath: '', updatedAt: 1 })),
    refreshArtifacts() {}, searchRoutines: async () => [], searchConversations: read,
  };
  const page = open(GlobalSearchPage, {
    store, palette: {}, strings: stringsFor('en'),
    getUIContext: () => ({ getFocusController: () => ({ requestFocus() {} }) }),
  });
  t.after(() => page.aboutToDisappear());
  const type = query => all(page, 'Search')[0].onChange[0](query);
  const press = label => controls(page).find(c => c.label.includes(label)).press();
  const settle = () => {
    t.mock.timers.tick(120);
    return new Promise(resolve => setImmediate(resolve));
  };
  type('needle');
  return { page, press, settle, type };
}

test('a failed body search is not a miss until a retry succeeds with no hits', async t => {
  let fail = true;
  const { page, press, settle } = search(t, ['a'], async () => {
    if (fail) throw new Error('unavailable');
    return { hits: [], indexing: false };
  });
  assert.match(textOn(page), /Searching conversations/);
  await settle();
  for (const scope of ['All', 'Conversations']) {
    press(scope);
    assert.match(textOn(page), /Computer a .*Search failed, retry/);
    assert.doesNotMatch(textOn(page), /No matches/);
  }
  press('Sessions');
  assert.match(textOn(page), /No matches/);
  press('Conversations');
  fail = false;
  press('Search failed');
  assert.doesNotMatch(textOn(page), /No matches/);
  await settle();
  assert.match(textOn(page), /No matches/);
  assert.doesNotMatch(textOn(page), /Search failed/);
});

test('retry keeps hits from other computers and adds the recovered results once', async t => {
  const calls = [];
  const late = Promise.withResolvers();
  let recovered = false;
  const { page, press, settle, type } = search(t, ['a', 'b'], async (id, query) => {
    calls.push(id);
    if (query === 'new') return { hits: [], indexing: false };
    if (id === 'b' && !recovered) throw new Error('unavailable');
    if (id === 'a') await late.promise;
    return { hits: [hit(id)], indexing: false };
  });
  press('Conversations');
  await settle();
  assert.doesNotMatch(textOn(page), /No matches/);
  late.resolve();
  await new Promise(resolve => setImmediate(resolve));
  assert.match(textOn(page), /Chat a.*Computer b .*Search failed/);
  recovered = true;
  press('Search failed');
  assert.match(textOn(page), /Chat a/);
  await settle();
  assert.deepEqual(calls, ['a', 'b', 'b']);
  assert.match(textOn(page), /Chat a.*Chat b/);
  assert.doesNotMatch(textOn(page), /Search failed|No matches/);
  type('new');
  await settle();
  assert.doesNotMatch(textOn(page), /Chat [ab]|Search failed/);
  assert.match(textOn(page), /No matches/);
});

test('an incomplete conversation search never claims there are no matches', async t => {
  const { page, press, settle, type } = search(t, ['a'], async () => ({ hits: [], indexing: true }));
  press('Conversations');
  await settle();
  assert.match(textOn(page), /Indexing on computer/);
  assert.doesNotMatch(textOn(page), /No matches/);
  type('x');
  assert.match(textOn(page), /Enter two characters/);
  assert.doesNotMatch(textOn(page), /No matches/);
  page.store.hosts = [{ id: 'a', name: 'Computer a', signal: 'offline' }];
  type('query');
  await settle();
  assert.match(textOn(page), /Computer a is offline/);
  assert.doesNotMatch(textOn(page), /No matches|Search failed/);
});
