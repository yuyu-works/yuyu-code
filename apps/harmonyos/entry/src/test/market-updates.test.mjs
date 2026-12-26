import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { load } from '../../../yuyu_kit/src/test/ets-page.mjs';
import * as plugin from '../main/ets/state/HostAdminProtocol.ts';
import * as mcp from '../main/ets/state/McpProtocol.ts';
import * as market from '../main/ets/state/MarketplaceProtocol.ts';
import * as copy from '../main/ets/yuyu/YuyuMarketText.ts';

const parts = {
  ...kit, ...market, ...plugin, ...mcp, ...copy,
  marketplaceStrings: () => ({
    installedUpdatesCountOne: '1 update', installedUpdatesCountMany: '{n} updates',
    installedUpdatedToast: 'Updated', installedUpToDateToast: 'Up to date',
    installedUpdateFoundToast: 'Found {version}', installedUpdateCheckFailedToast: 'Check failed',
    installedStatusUpdateAvailable: 'Available', installedStatusReady: 'Ready',
  }),
  themeStore: { applyHostThemes() {} }, parseHostThemes: raw => raw,
  emptyInstanceSnapshot: () => ({ policy: {} }),
};
const { SearchMarketplace } = load('pages/SearchMarketplace.ets', parts);
const offer = { id: 'auto', name: 'Auto', revision: 'r1', availableUpdate: { revision: 'r2', version: '2' } };
const skill = { id: 'kettu:skill', name: 'Example', source: 'kettu', version: '1', on: false };
function listing(plugins = []) {
  const messages = [];
  const store = {
    marketInstalledByHost: new Map(),
    hosts: ['A', 'B'].map(id => ({ id, name: id, connection: 'direct' })),
    hostPlugins: () => plugins.map(plugin.parseInstalledPlugin),
    showToast: text => messages.push(text),
  };
  const page = Object.assign(new SearchMarketplace.struct(), {
    installedLoading: false, activeHostId: 'A', hostId: 'A', strings: { language: 'en' }, store,
  });
  return { store, messages, page };
}

test('Update All excludes reviews and counts only verified offers, even after one fails', async () => {
  const plugins = [offer, { ...offer, id: 'held', held: { revision: 'r3' } }];
  const { store, messages, page } = listing(plugins);
  const newer = { state: 'listed', current: '2' };
  page.installedSummary = kit.buildInstalledSummary({
    settings: { marketplace: { skills: [skill], mcp: [{ ...skill, id: 'kettu:server', name: 'MCP' }] } },
    workflows: [{ id: 'flow', name: 'Flow', approval: 'approved', origin: { listingId: 'flow', version: '1' } }],
    communityInstalled: { standings: { skill: newer, server: newer, flow: newer } }, plugins,
  });
  assert.deepEqual(page.updatableItems().map(item => item.id).sort(), ['auto', 'kettu:skill']);
  assert.equal(page.updatesSummaryHeadline(), '2 updates');
  assert.match(page.updatesSummaryNames(), /Auto/);
  assert.doesNotMatch(page.updatesSummaryNames(), /MCP|Flow/);
  assert.deepEqual(page.problemItems().map(item => item.id).sort(), ['flow', 'held', 'kettu:server']);
  page.loadInstalled = async () => {};
  const calls = [];
  store.applyHostPluginUpdate = async () => { calls.push('plugin'); throw new Error('failed'); };
  store.requestHost = async (host, name, params) => {
    calls.push([host, name, params]);
    return { ...skill, version: '2' };
  };
  await page.runUpdateAll();
  assert.equal(calls.length, 2);
  assert.ok(calls.includes('plugin'));
  assert.deepEqual(calls.find(Array.isArray), ['A', 'market.addSkill', { source: { kind: 'kettu', id: 'skill' } }]);
  assert.match(messages[0], /1 of 2/);
});

test('an unchanged plugin or a missing skill receipt never reports a completed batch', async () => {
  const { store, messages, page } = listing([offer]);
  page.installedSummary = kit.buildInstalledSummary({ plugins: [offer], settings: { marketplace: { skills: [skill] } } });
  page.skillUpdates = { [skill.id]: { hasUpdate: true, current: '1', latest: '2' } };
  store.requestHost = store.reloadKeptSkill = async () => null;
  store.applyHostPluginUpdate = async () => {};
  page.loadInstalled = async () => {};
  await page.runUpdateAll();
  assert.match(messages[0], /No items were updated/);
  assert.equal(page.updatingAll, false);
});

test('a computer change stops the remaining updates and the old result message', async () => {
  const second = { ...offer, id: 'second', name: 'Second' };
  const { store, messages, page } = listing([offer, second]);
  page.installedSummary = kit.buildInstalledSummary({ plugins: [offer, second] });
  const calls = [];
  store.applyHostPluginUpdate = async (host, item) => {
    calls.push(item.id);
    page.activeHostId = 'B';
    page.hostGeneration++;
  };
  page.loadInstalled = async () => {};
  await page.runUpdateAll();
  assert.deepEqual(calls, ['auto']);
  assert.deepEqual(messages, []);
});

test('verified plugin updates count and GitHub skills keep their subfolder', async () => {
  const plugins = [offer];
  const { page, store, messages } = listing(plugins);
  page.installedSummary = kit.buildInstalledSummary({ plugins });
  page.loadInstalled = async () => {};
  store.applyHostPluginUpdate = async () => {
    plugins[0] = { ...offer, revision: 'r2', availableUpdate: undefined };
  };
  await page.runUpdateAll();
  assert.match(messages[0], /1 of 1/);
  assert.deepEqual(market.skillUpdateParams({
    id: 'github:user/repo/examples/test', origin: 'https://github.com/user/repo', sourceLabel: 'github',
  }), { source: { kind: 'github', url: 'https://github.com/user/repo/tree/HEAD/examples/test' } });
});

function detail(check) {
  const messages = [];
  const before = plugin.parseInstalledPlugin({ id: 'p', revision: 'r1', contents: { version: '1' } });
  const { MarketplacePluginPage } = load('pages/MarketplacePluginPage.ets', {
    ...parts, marketplaceStrings: () => ({ ...parts.marketplaceStrings(), pluginHeldUpdateTitle: 'Needs approval' }),
  });
  const page = Object.assign(new MarketplacePluginPage.struct(), {
    store: {
      hostPluginsByHost: { A: [before] }, checkHostPluginUpdates: check,
      showToast: message => messages.push(message),
    },
    hostId: 'A', pluginId: 'p', strings: { language: 'en' },
  });
  return { page, messages, before };
}

test('the check reply distinguishes errors, review, manual updates and same-version revisions', async () => {
  for (const [change, message] of [
    [{ availableUpdate: { version: '2', revision: 'r2' } }, 'Found 2'],
    [{ availableUpdate: { revision: 'r2' } }, 'Available'],
    [{ held: { updateToken: 'review' } }, 'Needs approval'],
    [{ updateError: 'Could not download', availableUpdate: { version: '2' } }, 'Could not download'],
    [{ revision: 'r2' }, 'Updated'], [{}, 'Up to date'], [null, 'Check failed'],
  ]) {
    const { page, messages, before } = detail(async () => change ? [plugin.parseInstalledPlugin({
      id: 'p', revision: 'r1', contents: { version: '1' }, ...change,
    })] : []);
    await page.runCheckUpdates();
    assert.deepEqual(messages, [message]);
    if (change?.availableUpdate && !change.updateError) {
      assert.equal(page.statusLabel({ ...before, ...change }), 'Available');
    }
  }
});

test('a plugin result arriving after switching computers is ignored', async () => {
  const pending = Promise.withResolvers();
  const { page, messages, before } = detail(() => pending.promise);
  const checking = page.runCheckUpdates();
  page.hostId = 'B';
  pending.resolve([before]);
  await checking;
  assert.deepEqual(messages, []);
});

test('a missing check reply requires a fresh plugin list and propagates read failure', async () => {
  const { openApp } = await import('./app-store.mjs');
  const { store } = openApp();
  const list = [plugin.parseInstalledPlugin(offer)];
  const client = store.clients.get('h1');
  client.call = async () => ({ installedPlugins: list });
  store.refreshHostPlugins = async (_host, fresh) => {
    assert.equal(fresh, true);
    throw new Error('offline');
  };
  assert.deepEqual(await store.checkHostPluginUpdates('h1'), list);
  client.call = async () => ({});
  await assert.rejects(store.checkHostPluginUpdates('h1'), /offline/);
});

function installedReplies(plugins) {
  const replies = {
    'settings.get': { marketplace: { skills: [skill], mcp: [] } },
    'mcp.status': { servers: [] }, 'market.discoverMcp': { servers: [] },
    'plugins.list': plugins, 'market.skills': { own: [] }, 'workflows.list': [],
    'market.ownPlugins': { plugins: [] }, 'themes.get': { installed: [] },
  };
  return async (_, method) => replies[method] ?? null;
}

test('a failed plugin read keeps the current list until a successful empty retry', async () => {
  const { store, page } = listing([offer]);
  store.requestHost = installedReplies([offer]);
  await page.loadInstalled();
  assert.equal(page.installedCountForCategory('plugin'), 1);
  store.requestHost = installedReplies(null);
  await page.loadInstalled();
  assert.equal(page.installedCountForCategory('plugin'), 1);
  assert.equal(page.installedState('plugin'), 'failed');
  assert.equal(page.installedState('skill'), 'ready');
  assert.equal(page.installedState('all'), 'failed');
  assert.deepEqual(page.updatableItems(), []);
  store.requestHost = installedReplies({ plugins: [] });
  await page.retryInstalled();
  assert.equal(page.installedState('all'), 'ready');
  assert.equal(page.installedCountForCategory('plugin'), 0);
});

test('offline re-entry restores only the selected computer and retries that computer', async () => {
  const { store, page } = listing([offer]);
  store.requestHost = installedReplies([offer]);
  await page.loadInstalled();
  store.hosts.forEach(host => { host.connection = 'offline'; });
  const reopened = Object.assign(listing().page, { store, activeHostId: 'B', hostId: 'B' });
  await reopened.reloadAllSpaces();
  assert.equal(reopened.installedCountForCategory('plugin'), 0);
  reopened.activeHostId = reopened.hostId = 'A';
  await reopened.reloadAllSpaces();
  assert.equal(reopened.installedCountForCategory('plugin'), 1);
  assert.equal(reopened.installedState('plugin'), 'offline');
  assert.deepEqual(reopened.updatableItems(), []);
  const calls = [];
  store.reconnect = async id => calls.push(id);
  await reopened.retryInstalled();
  assert.deepEqual(calls, ['A']);
});

test('an older installed reply cannot replace a newer list in the cache', async () => {
  const { store, page } = listing();
  let finish;
  store.requestHost = installedReplies(new Promise(resolve => { finish = resolve; }));
  const first = page.loadInstalled();
  await settle();
  store.requestHost = installedReplies([offer]);
  await page.loadInstalled();
  finish([]);
  await first;
  store.requestHost = installedReplies({});
  await page.loadInstalled();
  assert.equal(page.installedCountForCategory('plugin'), 1);
  assert.equal(page.installedState('plugin'), 'failed');
});
