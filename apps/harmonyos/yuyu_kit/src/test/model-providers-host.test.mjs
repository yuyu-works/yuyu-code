// The model providers page, sent to the host's own code: each request here is read by the validator the
// computer reads it with, and what this client shows comes from the library that answers it there.

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hostModule } from './host-source.mjs';
import { formatProviderBalance } from '../main/ets/model/HostAdminModels.ts';
import {
  applyModelProviderSync,
  createModelProvider,
  discoverConfigProviders,
  importDiscoveredProvider,
  listModelProviders,
  listProviderPresets,
  refreshModelProviderBalance,
  setModelProviderKey,
  syncModelProviderModels,
  testModelProvider,
  updateModelProvider,
  withModelContext,
  withModelEnabled,
} from '../../../entry/src/main/ets/state/ProvidersProtocol.ts';

const { ProviderLibrary } = await hostModule('agent-host/providers/library.ts');
const { AgentProviderManager } = await hostModule('agent-host/providers/manager.ts');
const { createHostProviderLibraryPort } = await hostModule('agent-host/providers/port.ts');
const validate = await hostModule('agent-host/providers/validate.ts');
const { validateAgentProviderImport, validateProvidersDiscover } = await hostModule('agent-host/providers/agent-validate.ts');

/** A computer with its providers in a folder of its own; `upstream` is what every address lists. */
async function computer(t) {
  const home = await mkdtemp(join(tmpdir(), 'model-providers-'));
  t.after(() => rm(home, { recursive: true, force: true, maxRetries: 5 }));
  const upstream = { status: 200, models: ['kept', 'fresh', 'extra'] };
  const library = new ProviderLibrary({
    userDataPath: home,
    saveSecretKey: async () => {},
    fetch: async (url) => (String(url).endsWith('/credits')
      ? Response.json({ data: { total_credits: 100, total_usage: 75.5 } })
      : Response.json({ data: upstream.models.map((id) => ({ id })) }, { status: upstream.status })),
  });
  await library.load();
  t.after(() => library.stop());
  const configs = {};
  const manager = new AgentProviderManager({
    home,
    platform: 'darwin',
    port: createHostProviderLibraryPort(library),
    agents: {
      harnessOf: (id) => id,
      nameOf: (id) => id,
      envOf: () => ({}),
      configDirOf: () => null,
      listAgentIds: () => ['claude-code'],
    },
    persistence: {
      read: (id) => configs[id] ?? { bindings: [] },
      write: async (id, config) => { configs[id] = config; },
      readAll: () => configs,
    },
    backups: {},
  });
  const answers = {
    'providers.list': () => library.listForHost(),
    'providers.presets': () => library.presets(),
    'providers.create': (params) => library.create(validate.validateProviderCreate(params)),
    'providers.update': (params) => {
      const { providerId, patch } = validate.validateProviderUpdate(params);
      return library.update(providerId, patch);
    },
    'providers.setKey': (params) =>
      library.setKey(validate.validateProviderId(params.providerId), validate.validateApiKeyValue(params.apiKey)),
    'providers.test': (params) => library.test(validate.validateProviderTest(params)),
    'providers.refreshBalance': (params) => library.refreshBalance(validate.validateProviderId(params.providerId)),
    'providers.syncModels': (params) => library.syncModels(validate.validateProviderId(params.providerId)),
    'providers.applyModelSync': (params) => library.applyModelSync(validate.validateProviderSyncApply(params)),
    'providers.discover': (params) => {
      validateProvidersDiscover(params);
      return manager.discoverAll();
    },
    'providers.import': (params) => manager.importDiscoveredProvider(validateAgentProviderImport(params)),
  };
  // Both ways it crosses the connection as JSON.
  const json = (value) => (value === undefined ? null : JSON.parse(JSON.stringify(value)));
  const rpc = async (method, params) => json(await answers[method](json(params)));
  return { home, library, configs, upstream, rpc };
}

const PRICED = {
  id: 'kept',
  name: 'Kept',
  contextWindow: 200000,
  maxOutputTokens: 32000,
  reasoning: true,
  reasoningLevels: ['low', 'high'],
  protocols: ['chat'],
  price: { currency: 'USD', input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
  enabled: true,
  source: 'preset',
  recommended: true,
};
const GONE = { id: 'gone', contextWindow: null, price: null, enabled: true, source: 'synced' };

async function withProvider(t) {
  const host = await computer(t);
  await host.library.create({
    name: 'Relay', endpoints: { chat: 'https://relay.example.com/v1' }, apiKey: 'sk-test-abcd', models: [PRICED, GONE],
  });
  const read = async () => (await listModelProviders(host.rpc))[0];
  const stored = (id) => host.library.listForHost()[0].models.find((model) => model.id === id);
  return { ...host, read, stored };
}

test('changing a model keeps the rest of it and the other models', async (t) => {
  const { rpc, read, stored } = await withProvider(t);
  let provider = await read();
  await updateModelProvider(rpc, provider.id, { models: withModelEnabled(provider.models, 'gone', false) });
  assert.deepEqual(stored('kept'), PRICED);
  assert.deepEqual(stored('gone'), { ...GONE, enabled: false, userModified: true, onlyTicked: true });

  provider = await read();
  await updateModelProvider(rpc, provider.id, { models: withModelContext(provider.models, 'kept', 1000000) });
  assert.deepEqual(stored('kept'), { ...PRICED, contextWindow: 1000000, userModified: true, edits: { contextWindow: true }, reported: { contextWindow: 200000 } });

  provider = await read();
  await updateModelProvider(rpc, provider.id, { models: provider.models.concat([{ id: 'mine', name: 'Mine', enabled: true }]) });
  assert.deepEqual(stored('mine'), { id: 'mine', name: 'Mine', contextWindow: null, price: null, enabled: true, source: 'custom' });
  assert.deepEqual(stored('gone'), { ...GONE, enabled: false, userModified: true, onlyTicked: true });
});

test('a sync adds and removes only the models picked', async (t) => {
  const { rpc, read, stored } = await withProvider(t);
  const provider = await read();
  const diff = await syncModelProviderModels(rpc, provider.id);
  assert.deepEqual(diff.added.map((model) => model.id).sort(), ['extra', 'fresh']);
  assert.deepEqual(diff.missing, ['gone']);
  assert.equal(diff.unchangedCount, 1);

  await applyModelProviderSync(rpc, provider.id, diff.added.filter((model) => model.id === 'fresh'), []);
  assert.deepEqual((await read()).models.map((model) => model.id).sort(), ['fresh', 'gone', 'kept']);
  assert.equal(stored('fresh').source, 'synced');
  assert.equal(stored('fresh').enabled, true);

  await applyModelProviderSync(rpc, provider.id, [], ['gone']);
  assert.deepEqual((await read()).models.map((model) => model.id).sort(), ['fresh', 'kept']);
});

test('a provider made from a preset is accepted with the models the preset recommends on', async (t) => {
  const { rpc, library } = await computer(t);
  const presets = await listProviderPresets(rpc);
  const raw = (await library.presets()).presets;
  let recommending = 0;
  for (const preset of presets) {
    const models = raw.find((entry) => entry.id === preset.id).models;
    const on = models.filter((model) => model.recommended);
    if (on.length > 0 && on.length < models.length) recommending++;
    await createModelProvider(rpc, {
      name: preset.name, presetId: preset.id, endpoints: preset.endpoints, models: preset.defaultModels, followPresetUpdates: true,
    });
    const made = library.listForHost().find((entry) => entry.presetId === preset.id);
    assert.deepEqual(
      made.models.filter((model) => model.enabled).map((model) => model.id),
      (on.length > 0 ? on : models).map((model) => model.id), preset.id);
    assert.ok(made.models.every((model) => model.source === 'preset'), preset.id);
  }
  assert.ok(recommending > 0);
});

test('the key and a connection test read as the host sends them', async (t) => {
  const { rpc, read, upstream } = await withProvider(t);
  const provider = await read();
  assert.equal(provider.hasKey, true);
  assert.equal(provider.keyHint, '••••abcd');
  assert.deepEqual(provider.models[0].pricing, { currency: 'USD', input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 });
  await setModelProviderKey(rpc, provider.id, 'sk-test-wxyz');
  assert.equal((await read()).keyHint, '••••wxyz');

  assert.equal((await testModelProvider(rpc, provider.id, 'kept')).ok, true);
  upstream.status = 401;
  const refused = await testModelProvider(rpc, provider.id, 'kept');
  assert.equal(refused.ok, false);
  assert.equal(refused.statusCode, 401);
  assert.ok(refused.error);
});

test('the balance shows what is left', async (t) => {
  const { rpc } = await computer(t);
  const preset = (await listProviderPresets(rpc)).find((entry) => entry.id === 'openrouter');
  const made = await createModelProvider(rpc, {
    name: preset.name, presetId: preset.id, endpoints: preset.endpoints, apiKey: 'sk-test-abcd', models: [],
  });
  const balance = await refreshModelProviderBalance(rpc, made.id);
  assert.equal(formatProviderBalance(balance), '$24.50');
  assert.ok(balance.updatedAt > 0);
  assert.equal(formatProviderBalance((await listModelProviders(rpc))[0].balance), '$24.50');
});

test('a provider found in an agent is imported for that agent, once', async (t) => {
  const { home, rpc, configs } = await computer(t);
  await mkdir(join(home, '.claude'));
  await writeFile(join(home, '.claude', 'settings.json'), JSON.stringify({
    env: { ANTHROPIC_BASE_URL: 'https://relay.example.com', ANTHROPIC_AUTH_TOKEN: 'sk-found-wxyz' },
  }));
  const [found] = await discoverConfigProviders(rpc);
  assert.equal(found.agentId, 'claude-code');
  assert.equal(found.endpoint, 'https://relay.example.com');
  assert.equal(found.keyHint, '••••wxyz');
  assert.equal(found.alreadyImported, false);

  const imported = await importDiscoveredProvider(rpc, found);
  assert.equal(imported.name, found.name);
  assert.equal(imported.endpoints.anthropic, 'https://relay.example.com');
  assert.equal(configs['claude-code'].bindings[0].providerId, imported.id);
  // The host stops listing it for an agent that uses it, and marks it once the agent no longer does.
  assert.deepEqual(await discoverConfigProviders(rpc), []);
  delete configs['claude-code'];
  assert.equal((await discoverConfigProviders(rpc))[0].alreadyImported, true);
});
