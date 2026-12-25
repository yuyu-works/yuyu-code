import assert from 'node:assert/strict';
import test from 'node:test';

import {
  addModelEdit,
  addressEdit,
  addressFields,
  firstSyncPicks,
  modelEdit,
  ProviderSaveQueue,
  providerSaveQueue,
  readProviderNow,
  rebasedAddresses,
  removeProviderNow,
  saveProviderEdit,
  saveProviderKey,
  saveProviderKeyConfirmed,
  saveProviderSync,
  settingEdit,
  syncGoneModels,
  toggledPick,
  withWaitingEdits,
} from '../../../entry/src/main/ets/state/ProviderEdits.ts';

const model = (id, more = {}) => ({ id, contextWindow: 200000, price: null, enabled: true, source: 'synced', ...more });

/** A computer that replaces a provider's models and addresses as a whole, as the real one does. */
function computer(models, more = {}) {
  const host = {
    providers: [
      { id: 'other', name: 'Other', disabled: false, key: { set: false, last4: null }, endpoints: {}, models: [] },
      {
        id: 'relay', name: 'Relay', disabled: false, key: { set: true, last4: '1111' },
        endpoints: { anthropic: 'https://a.example', chat: 'https://c.example', gemini: 'https://g.example' },
        models, ...more,
      },
    ],
    writes: [],
    /** Runs before a call is answered; may change the computer or throw. */
    before: async () => {},
  };
  host.relay = () => host.providers.find((p) => p.id === 'relay');
  host.on = () => Object.fromEntries(host.relay().models.map((m) => [m.id, m.enabled]));
  host.rpc = async (method, params) => {
    await host.before(method, params);
    if (method === 'providers.list') return structuredClone(host.providers);
    host.writes.push({ method, params: structuredClone(params) });
    const relay = host.providers.find((p) => p.id === params.providerId);
    if (relay === undefined) throw new Error('not found');
    if (method === 'providers.update') {
      const { addedModelIds, ...patch } = structuredClone(params.patch);
      Object.assign(relay, patch);
    } else if (method === 'providers.setKey') {
      relay.key = { set: true, last4: params.apiKey.slice(-4) };
    } else if (method === 'providers.confirmKey') {
      assert.deepEqual(params.endpoints, relay.endpoints);
      delete relay.key.unconfirmed;
    } else if (method === 'providers.clearKey') {
      relay.key = { set: false, last4: null };
    } else if (method === 'providers.applyModelSync') {
      relay.models = relay.models.filter((m) => !params.remove.includes(m.id)).concat(params.add);
    } else if (method === 'providers.remove') {
      host.providers = host.providers.filter((p) => p !== relay);
      return null;
    }
    return structuredClone(relay);
  };
  return host;
}

test('A model switch keeps models added and changes made since the page was opened', async () => {
  const host = computer([model('a'), model('b')]);
  await saveProviderEdit(host.rpc, 'relay', addModelEdit({ id: 'new', enabled: true, contextWindow: 128000, custom: true }));
  await saveProviderEdit(host.rpc, 'relay', modelEdit('a', { enabled: false }));
  host.relay().models.push(model('from-desktop', { edits: { price: true } }));

  const outcome = await saveProviderEdit(host.rpc, 'relay', modelEdit('b', { enabled: false }));
  assert.equal(outcome.problem, undefined);
  assert.deepEqual(host.on(), { a: false, b: false, new: true, 'from-desktop': true });
  assert.deepEqual(host.relay().models[3], model('from-desktop', { edits: { price: true } }));
  assert.deepEqual(outcome.provider.models.map((m) => m.id), ['a', 'b', 'new', 'from-desktop']);
});

test('Changes asked for during a save wait for it and keep it', async () => {
  const host = computer([model('a'), model('b'), model('c')]);
  let running = 0;
  host.before = async () => {
    assert.equal(++running, 1);
    await new Promise((done) => setTimeout(done, 2));
    running--;
  };
  const queue = new ProviderSaveQueue();
  await Promise.all(['a', 'b', 'c'].map((id) =>
    queue.run(() => saveProviderEdit(host.rpc, 'relay', modelEdit(id, { enabled: false })))));
  assert.deepEqual(host.on(), { a: false, b: false, c: false });
});

test('A piece of work that fails does not hold up the queue, which pages of one computer share', async () => {
  const queue = providerSaveQueue('host-1');
  const failed = queue.run(async () => { throw new Error('No'); });
  const next = providerSaveQueue('host-1').run(async () => 'done');
  await assert.rejects(failed, /No/);
  assert.equal(await next, 'done');
  assert.notEqual(providerSaveQueue('host-2'), queue);
});

test('Nothing is written when the provider cannot be read', async () => {
  const answers = [
    async () => { throw new Error('offline'); },
    async () => null,
    async () => [{ id: 'relay', name: 'Relay' }],
    async () => [{ id: 'relay', name: 'Relay', models: [model('a'), { enabled: true }] }],
  ];
  for (const answer of answers) {
    const writes = [];
    const rpc = async (method) => {
      if (method === 'providers.list') return answer();
      writes.push(method);
      return null;
    };
    for (const save of [
      () => saveProviderEdit(rpc, 'relay', modelEdit('a', { enabled: false })),
      () => saveProviderEdit(rpc, 'relay', settingEdit({ enabled: false })),
      () => saveProviderKey(rpc, 'relay', 'k-2222'),
      () => saveProviderSync(
        rpc, 'relay', { added: [], removed: ['a'], updated: [], unchangedCount: 0 }, { add: [], remove: ['a'] },
      ),
      () => saveProviderKeyConfirmed(rpc, 'relay', {}),
      () => removeProviderNow(rpc, 'relay'),
    ]) {
      const outcome = await save();
      assert.equal(outcome.problem, 'unread');
      assert.ok(outcome.error.length > 0);
    }
    assert.deepEqual(writes, []);
  }
});

test('A model or a provider removed meanwhile is not written back', async () => {
  const host = computer([model('a'), model('b')]);
  host.relay().models[0].id = 'a-renamed';
  const gone = await saveProviderEdit(host.rpc, 'relay', modelEdit('a', { enabled: false }));
  assert.equal(gone.problem, 'model-gone');
  assert.deepEqual(gone.provider.models.map((m) => m.id), ['a-renamed', 'b']);

  const twice = await saveProviderEdit(host.rpc, 'relay', addModelEdit({ id: 'b', enabled: true }));
  assert.equal(twice.problem, 'model-exists');
  assert.deepEqual(host.writes, []);

  // Removed between the read and the write.
  host.before = async (method) => {
    if (method === 'providers.update') host.providers = host.providers.filter((p) => p.id !== 'relay');
  };
  assert.equal((await saveProviderEdit(host.rpc, 'relay', modelEdit('b', { enabled: false }))).problem, 'provider-gone');
  host.writes.length = 0;
  assert.equal((await saveProviderEdit(host.rpc, 'relay', modelEdit('b', { enabled: false }))).problem, 'provider-gone');
  assert.deepEqual(host.writes, []);
  assert.equal(await readProviderNow(host.rpc, 'relay'), undefined);
});

test('A refused change answers with what the computer still has', async () => {
  const host = computer([model('a')]);
  host.before = async (method) => { if (method === 'providers.update') throw new Error('Not allowed'); };
  const outcome = await saveProviderEdit(host.rpc, 'relay', modelEdit('a', { enabled: false }));
  assert.equal(outcome.problem, 'failed');
  assert.equal(outcome.error, 'Not allowed');
  assert.equal(outcome.provider.models[0].enabled, true);
});

test('Only the address typed over is changed', async () => {
  const host = computer([model('a')]);
  const shown = addressFields((await readProviderNow(host.rpc, 'relay')).endpoints);
  host.relay().endpoints.anthropic = 'https://a2.example';

  await saveProviderEdit(host.rpc, 'relay', addressEdit({ ...shown, openaiChat: ' https://c2.example ' }, shown));
  assert.deepEqual(host.relay().endpoints, {
    anthropic: 'https://a2.example', chat: 'https://c2.example', gemini: 'https://g.example',
  });
  await saveProviderEdit(host.rpc, 'relay', addressEdit({ ...shown, anthropic: '' }, shown));
  assert.deepEqual(host.relay().endpoints, { chat: 'https://c2.example', gemini: 'https://g.example' });

  host.writes.length = 0;
  assert.equal((await saveProviderEdit(host.rpc, 'relay', addressEdit(shown, shown))).problem, undefined);
  assert.deepEqual(host.writes, []);

  // An address being typed stays when the page shows what the computer has.
  assert.deepEqual(
    rebasedAddresses({ ...shown, openaiResponses: 'https://r' }, shown, { ...shown, anthropic: 'https://a2.example' }),
    { anthropic: 'https://a2.example', openaiChat: 'https://c.example', openaiResponses: 'https://r' },
  );
});

test('A context length the user picks is not marked as public data', async () => {
  const host = computer([model('a', { contextFilled: true }), model('b', { contextFilled: true })]);
  await saveProviderEdit(host.rpc, 'relay', modelEdit('a', { contextWindow: 1000000 }));
  assert.deepEqual(host.relay().models, [
    model('a', { contextWindow: 1000000, userModified: true }), model('b', { contextFilled: true }),
  ]);
});

test('A new key, a sync and a removal answer with what the computer has after them', async () => {
  const host = computer([model('a'), model('old')]);
  assert.equal((await saveProviderKey(host.rpc, 'relay', 'k-2222')).provider.keyHint, '••••2222');
  assert.equal((await saveProviderKey(host.rpc, 'relay', null)).provider.hasKey, false);
  const added = { id: 'new', enabled: true, source: 'synced' };
  const synced = await saveProviderSync(host.rpc, 'relay', { added: [added], removed: ['old'], updated: [], unchangedCount: 1 }, { add: ['new'], remove: ['old'] });
  assert.deepEqual(synced.provider.models.map((m) => m.id), ['a', 'new']);
  assert.equal((await removeProviderNow(host.rpc, 'relay')).problem, 'provider-gone');
  assert.deepEqual(host.providers.map((p) => p.id), ['other']);
});

test('The page shows waiting changes on top of what the computer has', async () => {
  const host = computer([model('a'), model('b')]);
  const known = [await readProviderNow(host.rpc, 'relay')];
  const waiting = [
    { providerId: 'relay', edit: modelEdit('a', { enabled: false }) },
    { providerId: 'relay', edit: modelEdit('gone', { enabled: false }) },
    { providerId: 'relay', edit: settingEdit({ enabled: false }) },
    { providerId: 'other', edit: modelEdit('b', { enabled: false }) },
  ];
  const [shown] = withWaitingEdits(known, waiting);
  assert.equal(shown.enabled, false);
  assert.deepEqual(shown.models.map((m) => m.enabled), [false, true]);
  assert.deepEqual(known[0].models.map((m) => m.enabled), [true, true]);
  assert.equal(withWaitingEdits(known, [])[0], known[0]);
});

test('A sync removes a model only when it is picked, one added by hand included', async () => {
  const host = computer([model('a'), model('mine', { source: 'custom', name: 'Mine' }), model('old')]);
  const added = [{ id: 'n1', enabled: true, source: 'synced' }, { id: 'n2', enabled: true, source: 'synced' }];
  const diff = { added, removed: ['mine', 'old'], updated: [], unchangedCount: 1 };
  const picks = firstSyncPicks(diff);
  assert.deepEqual(picks, { add: ['n1', 'n2'], remove: [] });

  const shown = await readProviderNow(host.rpc, 'relay');
  assert.deepEqual(syncGoneModels(diff, shown.models), [
    { id: 'mine', name: 'Mine', byHand: true }, { id: 'old', name: 'old', byHand: false },
  ]);

  await saveProviderSync(host.rpc, 'relay', diff, { add: toggledPick(picks.add, 'n2'), remove: toggledPick(picks.remove, 'old') });
  assert.deepEqual(host.writes[0].params.add.map((m) => m.id), ['n1']);
  assert.deepEqual(host.writes[0].params.remove, ['old']);
  assert.deepEqual(host.relay().models.map((m) => m.id), ['a', 'mine', 'n1']);

  // With the first picks nothing is removed, and with none nothing is sent.
  host.writes.length = 0;
  await saveProviderSync(host.rpc, 'relay', { ...diff, added: [] }, picks);
  assert.deepEqual(host.writes, []);
  assert.deepEqual(toggledPick(toggledPick([], 'x'), 'x'), []);
});

test('A saved key held back after an address change is used again only at the addresses shown', async () => {
  const host = computer([model('a')], { key: { set: true, last4: '1111', unconfirmed: true } });
  const shown = await readProviderNow(host.rpc, 'relay');
  assert.equal(shown.hasKey, true);
  assert.equal(shown.keyUnconfirmed, true);

  host.relay().endpoints.chat = 'https://elsewhere.example';
  const refused = await saveProviderKeyConfirmed(host.rpc, 'relay', shown.endpoints);
  assert.equal(refused.problem, 'addresses-changed');
  assert.equal(refused.provider.endpoints.openaiChat, 'https://elsewhere.example');
  assert.deepEqual(host.writes, []);

  const used = await saveProviderKeyConfirmed(host.rpc, 'relay', refused.provider.endpoints);
  assert.equal(used.problem, undefined);
  assert.equal(used.provider.keyUnconfirmed, false);
  assert.deepEqual(host.writes, [{
    method: 'providers.confirmKey',
    params: {
      providerId: 'relay',
      endpoints: { anthropic: 'https://a.example', chat: 'https://elsewhere.example', gemini: 'https://g.example' },
    },
  }]);

  // Entering the key again settles it too.
  host.relay().key.unconfirmed = true;
  assert.equal((await saveProviderKey(host.rpc, 'relay', 'k-3333')).provider.keyUnconfirmed, false);
});
