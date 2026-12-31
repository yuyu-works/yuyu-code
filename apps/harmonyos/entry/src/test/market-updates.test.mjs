import assert from 'node:assert/strict';
import test from 'node:test';
import { openApp } from './app-store.mjs';
import { HostCallError } from '../main/ets/state/HostSessions.ts';
import { setImmediate as settle } from 'node:timers/promises';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { load } from '../../../yuyu_kit/src/test/ets-page.mjs';
import * as plugin from '../main/ets/state/HostAdminProtocol.ts';
import * as mcp from '../main/ets/state/McpProtocol.ts';
import * as market from '../main/ets/state/MarketplaceProtocol.ts';
import * as copy from '../main/ets/yuyu/YuyuMarketText.ts';

const parts = {
  ...kit, ...market, ...plugin, ...mcp, ...copy, ...load('theme/MarketplaceStrings.ets'),
  marketplaceStrings: () => ({
    catSkills: 'Skills', catPlugins: 'Plugins', harnessPluginsSection: 'From your agents', secCommunityTitle: 'Community',
    installedUpdatesCountOne: '1 update', installedUpdatesCountMany: '{n} updates',
    installedUpdatedToast: 'Updated', installedUpToDateToast: 'Up to date',
    installedUpdateFoundToast: 'Found {version}', installedUpdateCheckFailedToast: 'Check failed',
    installedStatusUpdateAvailable: 'Available', installedStatusReady: 'Ready',
  }),
  themeStore: { initialize() {}, applyHostThemes() {} }, parseHostThemes: raw => raw,
  emptyInstanceSnapshot: () => ({ policy: {} }),
};
const { SearchMarketplace } = load('pages/SearchMarketplace.ets', parts);
const offer = { id: 'auto', name: 'Auto', revision: 'r1', availableUpdate: { revision: 'r2', version: '2' } };
const skill = { id: 'kettu:skill', name: 'Example', source: 'kettu', version: '1', on: false };
function listing(plugins = []) {
  const messages = [];
  const store = {
    marketInstalledByHost: new Map(),
    verifyPluginBatch: async () => undefined,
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

test('Update All verifies once per click and stops the whole batch on cancellation', async () => {
  const plugins = [offer, { ...offer, id: 'other' }];
  const { store, page } = listing(plugins);
  page.installedSummary = kit.buildInstalledSummary({ plugins });
  page.loadInstalled = async () => {};
  let prompts = 0;
  store.verifyPluginBatch = async () => {
    if (++prompts === 1) throw new Error('Verification required');
    return host => host === 'A';
  };
  const sent = [];
  store.applyHostPluginUpdate = async (host, item, current, verified) => {
    if (verified(host) && current()) sent.push(item.id);
  };
  await page.runUpdateAll();
  assert.deepEqual(sent, []);
  assert.equal(page.updatingAll, false);
  await page.runUpdateAll();
  assert.equal(prompts, 2);
  assert.deepEqual(sent.sort(), ['auto', 'other']);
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

function installedReplies(plugins, extra = {}) {
  const replies = {
    'settings.get': { marketplace: { skills: [skill], mcp: [] } },
    'mcp.status': { servers: [] }, 'market.discoverMcp': { servers: [] },
    'plugins.list': plugins, 'market.skills': { own: [] }, 'workflows.list': [],
    'market.ownPlugins': { plugins: [] }, 'themes.get': { installed: [] },
    'market.communityInstalled': { standings: {} }, 'market.checkSkillUpdates': { updates: {} }, ...extra,
  };
  return async (_, method) => replies[method] ?? null;
}

for (const refresh of ['available', 'changed', 'unreadable']) {
  test('Update All waits for the plugin event refresh when the next offer is ' + refresh, async () => {
    const plugins = [offer, { ...offer, id: 'second', name: 'Second' }];
    const { store, page, messages } = listing(plugins);
    const calls = [];
    const check = Promise.withResolvers();
    let receive;
    store.onHostEvent = handler => { receive = handler; return () => {}; };
    page.reloadAllSpaces = async () => {};
    page.aboutToAppear();
    store.requestHost = installedReplies(plugins);
    await page.loadInstalled();
    store.applyHostPluginUpdate = async (host, item) => {
      calls.push([host, item.id]);
      const index = plugins.findIndex(p => p.id === item.id);
      plugins[index] = { ...plugins[index], revision: 'r2', availableUpdate: undefined };
      if (item.id === 'auto') {
        if (refresh === 'changed') plugins[1] = { ...plugins[1], availableUpdate: { revision: 'r3', version: '3' } };
        store.requestHost = installedReplies(refresh === 'unreadable' ? null : plugins,
          { 'market.checkSkillUpdates': check.promise });
        receive(host, { type: 'plugins.changed' });
        store.requestHost = installedReplies(plugins);
      }
    };
    const batch = page.runUpdateAll();
    await settle();
    assert.deepEqual(calls, [['A', 'auto']]);
    check.resolve({ updates: {} });
    await batch;
    const expected = refresh === 'available' ? [['A', 'auto'], ['A', 'second']] : [['A', 'auto']];
    assert.deepEqual(calls, expected);
    assert.deepEqual(messages, ['Updated ' + expected.length + ' of 2 items.']);
    page.aboutToDisappear();
  });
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

test('agent plugins can fail independently of verified plugin offers in both lists', async () => {
  const { page, store } = listing([offer]);
  store.requestHost = installedReplies([offer], { 'market.ownPlugins': null });
  await page.loadInstalled();
  const ids = () => page.updatableItems().map(item => item.id);
  const shared = () => market.marketBatchUpdates(page.installedSummary, store.hostPlugins(), page.skillUpdates)
    .map(item => item.id);
  assert.deepEqual(ids(), ['auto']);
  assert.deepEqual(shared(), ids());
  assert.match(page.installedNotice(), /From your agents/);
  const hostPlugins = store.hostPlugins;
  store.hostPlugins = () => [plugin.parseInstalledPlugin({ ...offer, availableUpdate: { revision: 'r3' } })];
  assert.deepEqual(ids(), []);
  store.hostPlugins = hostPlugins;
  store.requestHost = installedReplies(null);
  await page.retryInstalled();
  assert.deepEqual(ids(), []);
  assert.deepEqual(shared(), []);
  assert.doesNotMatch(page.installedNotice(), /From your agents/);
});

const catalog = { ...skill, id: 'repo:example', source: 'catalog', on: true };
const updated = { current: '1', latest: '2', hasUpdate: true };
const checked = { updates: { [catalog.id]: updated } };
const community = { standings: { skill: { state: 'listed', current: '2' } } };

test('a failed skill check retains the last offer for display only until retry', async () => {
  const { page, store } = listing();
  const load = async check => {
    store.requestHost = installedReplies([], {
      'settings.get': { marketplace: { skills: [catalog], mcp: [] } },
      'market.checkSkillUpdates': check,
    });
    await page.retryInstalled();
  };
  await load(checked);
  assert.deepEqual(page.updatableItems().map(item => item.id), [catalog.id]);
  for (const failure of [null, { updates: [] }, { updates: { [catalog.id]: { hasUpdate: false, error: 'timeout' } } }]) {
    await load(failure);
    assert.equal(page.skillUpdates[catalog.id]?.latest, '2');
    assert.equal(page.installedStatusLabel(page.installedSummary.items[0]), 'Available');
    assert.match(page.installedNotice(), /Skills.*Check failed/);
    assert.deepEqual(page.updatableItems(), []);
    store.requestHost = async () => assert.fail('must recheck before updating');
    await page.runUpdateAll();
  }
  await load(checked);
  assert.equal(page.updatableItems().length, 1);
  await load({ updates: {} });
  assert.deepEqual(page.skillUpdates, {});
  assert.equal(page.installedState('all'), 'ready');
  assert.deepEqual(page.updatableItems(), []);
});

test('unread community standings keep the last version without offering it for installation', async () => {
  const { page, store } = listing();
  const load = async result => {
    store.requestHost = installedReplies([], { 'market.communityInstalled': result });
    await page.retryInstalled();
  };
  await load(community);
  assert.equal(page.updatableItems().length, 1);
  for (const result of [null, { standings: { skill: { state: 'unknown', error: 'offline' } } }]) {
    await load(result);
    assert.equal(page.installedSummary.items[0].updateVersion, '2');
    assert.match(page.installedNotice(), /Community.*Check failed/);
    assert.deepEqual(page.updatableItems(), []);
  }
  await load(community);
  assert.equal(page.updatableItems().length, 1);
  await load({ standings: {} });
  assert.equal(page.installedSummary.items[0].updateVersion, null);
  assert.equal(page.installedState('all'), 'ready');
});

for (const kind of ['mcp', 'skill']) {
  test('the installed ' + kind + ' switch changes only the latest entry and never restores a removed one', async () => {
    const { page, store, messages } = listing();
    const server = { id: 'server', name: 'test', spec: { type: 'http', url: 'https://example.org/old' } };
    const item = kind === 'mcp' ? server : skill;
    const latest = { ...item, version: '3', agents: ['new'], on: true, future: 'retained' };
    if (kind === 'mcp') latest.spec = { type: 'http', url: 'https://example.org/new' };
    const settings = entry => ({ marketplace: { mcp: kind === 'mcp' ? [entry] : [], skills: kind === 'skill' ? [entry] : [] } });
    store.requestHost = installedReplies([], { 'settings.get': settings(item) });
    await page.loadInstalled();
    const saved = [];
    store.putMcpLibraryServers = store.putKeptMarketSkills = async (host, [value]) => saved.push([host, value]);
    let refreshes = 0;
    page.loadInstalled = async () => { refreshes++; };
    const toggle = () => page.toggleInstalledItem({ ...item, kind }, false);
    store.requestHost = installedReplies([], { 'settings.get': settings(latest) });
    await toggle();
    assert.equal(saved.length, 1);
    const [host, next] = saved[0];
    assert.equal(host, 'A');
    assert.equal(next.on, false);
    assert.deepEqual(next.agents, ['new']);
    assert.equal(next.version, '3');
    assert.equal(next.raw.future, 'retained');
    if (kind === 'mcp') assert.equal(next.spec.url, latest.spec.url);
    store.requestHost = installedReplies([], { 'settings.get': { marketplace: { mcp: [], skills: [] } } });
    await toggle();
    assert.equal(saved.length, 1);
    assert.equal(refreshes, 2);
    assert.match(messages.at(-1), /not found/i);
    store.requestHost = installedReplies([], { 'settings.get': null });
    await toggle();
    assert.equal(saved.length, 1);
    assert.doesNotMatch(messages.at(-1), /not found/i);
    const gate = Promise.withResolvers();
    store.requestHost = () => gate.promise;
    const pending = toggle();
    page.activeHostId = 'B';
    page.hostGeneration++;
    gate.resolve(settings(latest));
    await pending;
    assert.equal(saved.length, 1);
  });
}

test('a failed recheck during repository refresh blocks the pending skill install', async () => {
  const { page, store } = listing();
  const answers = check => installedReplies([], {
    'settings.get': { marketplace: { skills: [catalog], mcp: [] } },
    'market.checkSkillUpdates': check,
  });
  let installs = 0;
  const gate = Promise.withResolvers();
  let check = checked;
  store.requestHost = async (host, method) => {
    if (method === 'market.skillRepository') return gate.promise;
    if (method === 'market.addSkill') installs++;
    return answers(check)(host, method);
  };
  await page.loadInstalled();
  const pending = page.runUpdateAll();
  check = null;
  await page.loadInstalled();
  gate.resolve({});
  await pending;
  assert.equal(installs, 0);
});

function incoming(overrides = {}) {
  const settings = Promise.withResolvers();
  const opened = [];
  const { store, messages } = listing();
  const account = { sessionGeneration: 1 };
  const lock = { lockCount: 0, snapshot: () => ({ locked: false }) };
  const { SearchMarketplace: Market } = load('pages/SearchMarketplace.ets', {
    ...parts, securityLock: lock, accountSession: account,
    themeStore: { ...parts.themeStore, initialize() {} },
  });
  const settingsResult = { marketplace: {
    mcp: [{ id: 'same', name: 'Server', on: true }, { id: 'other', name: 'Other', on: true }],
    skills: [{ ...skill, id: 'same' }],
  } };
  const replies = {
    'settings.get': settings.promise, 'mcp.status': { servers: [] }, 'market.mcpToolChanges': [{ serverId: 'same' }],
    'market.discoverMcp': { servers: [] }, 'market.skills': { own: [] },
    'plugins.list': [], 'market.ownPlugins': { plugins: [] }, 'workflows.list': [], 'themes.get': [],
  };
  const calls = [];
  Object.assign(store, {
    onHostEvent: () => () => {}, workflowOwner: () => 'first', hostConnectionGeneration: () => 1,
    requestHost: async (host, method) => {
      calls.push(method);
      return replies[method] ?? {};
    },
  });
  const page = Object.assign(new Market.struct(), {
    hostId: 'A', initialSpace: 'installed', initialItemKind: 'mcp', initialItemId: 'same',
    strings: { language: 'en' }, store, loadDiscover() {}, loadPublished() {},
    onOpenMcpServer: (...args) => opened.push(args), ...overrides,
  });
  page.aboutToAppear();
  const finish = async () => { settings.resolve(settingsResult); await settle(); };
  return { page, opened, messages, account, lock, calls, finish, settings };
}

test('initialItemId waits for the current list, chooses the exact id once and never repeats on reload', async () => {
  const { page, opened, finish } = incoming({ initialItemId: 'other' });
  assert.deepEqual(opened, []);
  await finish();
  assert.deepEqual(opened, [['A', 'other']]);
  await page.loadInstalled();
  page.aboutToDisappear();
  page.aboutToAppear();
  await settle();
  assert.deepEqual(opened, [['A', 'other']]);
});

test('initialItemKind distinguishes a skill and a server with the same id', async () => {
  const { page, opened, finish } = incoming({ initialItemKind: 'skill' });
  await finish();
  assert.equal(page.selectedInstalledSkillId, 'same');
  assert.deepEqual(opened, []);
  const missing = incoming({ initialItemKind: 'plugin' });
  await missing.finish();
  assert.deepEqual(missing.opened, []);
  assert.match(missing.messages[0], /not found/i);
});

test('initialAnswer only opens the waiting review without replying or installing', async () => {
  const { page, opened, calls, finish } = incoming({ initialAnswer: true });
  await finish();
  assert.equal(page.reviewMcpOpen, true);
  assert.equal(page.reviewServerId, 'same');
  assert.deepEqual(opened, []);
  // Only read installed state, including saved key names. Opening a review must not reply or install.
  assert.equal(calls.length, 14);
  assert.deepEqual(new Set(calls), new Set([
    'settings.get', 'mcp.status', 'market.mcpChecks', 'market.connections',
    'market.mcpToolChanges', 'market.discoverMcp', 'plugins.list', 'market.skills',
    'workflows.list', 'market.communityInstalled', 'market.ownPlugins',
    'market.checkSkillUpdates', 'themes.get', 'market.keys',
  ]));
  page.reviewMcpOpen = false;
  await page.loadInstalled();
  assert.equal(page.reviewMcpOpen, false);
});

test('an installed target cannot follow a different account, server, computer or locked visit', async () => {
  for (const change of ['host', 'connection', 'account', 'server', 'lock', 'closed', 'away']) {
    const { page, opened, finish, account } = incoming();
    if (change === 'host') page.selectHost('B');
    if (change === 'connection') page.store.hostConnectionGeneration = () => 2;
    if (change === 'account') account.sessionGeneration++;
    if (change === 'server') page.store.workflowOwner = () => 'next';
    if (change === 'lock') {
      page.locked = true;
      page.linkContextChanged();
      page.locked = false;
      page.linkContextChanged();
    }
    if (change === 'closed') page.aboutToDisappear();
    if (change === 'away') page.selectPrimarySpace('discover');
    await finish();
    await page.loadInstalled();
    assert.deepEqual(opened, [], change);
  }
});

test('a cached server cannot open when the fresh installed list failed, even on a later retry', async () => {
  const { page, opened, settings, messages } = incoming();
  page.store.marketInstalledByHost.set('A', { settings: { marketplace: { mcp: [{ id: 'same', name: 'Old' }] } } });
  settings.resolve(null);
  await settle();
  assert.ok(page.installedSummary.items.some(item => item.id === 'same'));
  assert.deepEqual(opened, []);
  assert.equal(messages.length, 1);
  await page.loadInstalled();
  assert.deepEqual(opened, []);
  assert.equal(messages.length, 1);
});

test('an open initial review cannot move to another host, survive locking or reopen on return', async () => {
  for (const change of ['host', 'lock', 'account', 'back']) {
    const { page, finish, account } = incoming({ initialAnswer: true });
    await finish();
    assert.equal(page.reviewMcpOpen, true);
    if (change === 'host') page.selectHost('B');
    if (change === 'lock') {
      page.locked = true;
      page.linkContextChanged();
      page.locked = false;
    }
    if (change === 'account') {
      account.sessionGeneration++;
      page.hostChanged();
    }
    if (change === 'back') {
      page.aboutToDisappear();
      page.aboutToAppear();
    }
    await settle();
    assert.equal(page.reviewMcpOpen, false, change);
  }
});

function legacySettings(kind, rows) {
  const { store } = openApp(new Map(), parts);
  const writes = [];
  const field = kind === 'mcp' ? 'mcp' : 'skills';
  const edit = field + 'Edit';
  store.effectiveAppLanguage = () => 'en';
  store.requestHost = async (host, method, params) => {
    assert.equal(host, 'h1');
    if (method === 'settings.get') return { marketplace: { [field]: structuredClone(rows) } };
    if (method === 'market.addSkill') return skill;
    assert.equal(method, 'settings.update');
    const market = params.patch.marketplace;
    if (market[edit]) throw new HostCallError('invalid_params', 'marketplace.' + edit);
    writes.push(market[field]);
  };
  const put = items => kind === 'mcp' ? store.putMcpLibraryServers('h1', items) : store.putKeptMarketSkills('h1', items);
  const remove = id => kind === 'mcp' ? store.removeMcpLibraryServer('h1', id) : store.removeKeptMarketSkill('h1', id);
  return { store, writes, put, remove };
}

for (const kind of ['mcp', 'skill']) {
  const before = kind === 'mcp' ? { id: 'server', name: 'Example', spec: { type: 'http', url: 'https://example.org/a' } }
    : { ...skill, on: true };
  const latest = { ...before, version: '3', agents: ['new'], future: 'keep', on: true };
  if (kind === 'mcp') latest.spec = { type: 'http', url: 'https://example.org/b', extra: true };
  const other = { ...latest, id: 'other', on: false };
  const toggle = () => {
    const row = kind === 'mcp' ? mcp.parseMcpLibraryServer(before) : kit.parseKeptMarketSkill(before);
    row.on = false;
    return row;
  };

  test('legacy ' + kind + ' edits require the target on a complete fresh list', async () => {
    for (const rows of [[other], [latest, latest], [latest, {}], null]) {
      const { writes, put } = legacySettings(kind, rows);
      await assert.rejects(put([toggle()]), /not found|read|verify/i);
      assert.deepEqual(writes, []);
    }
  });

  test('legacy ' + kind + ' edits only change the selected switch on the latest list', async () => {
    const { writes, put } = legacySettings(kind, [other, latest]);
    await put([toggle()]);
    assert.deepEqual(writes, [[other, { ...latest, on: false }]]);
  });

  test('legacy ' + kind + ' removal leaves other rows intact and requires a complete list', async () => {
    const { remove, writes } = legacySettings(kind, [other, latest]);
    await remove(latest.id);
    assert.deepEqual(writes, [[other]]);
    const broken = legacySettings(kind, [other, {}]);
    await assert.rejects(broken.remove(latest.id), /read|verify/i);
    assert.deepEqual(broken.writes, []);
  });
}

test('explicit skill installation can still add a new entry on a legacy computer', async () => {
  const { store, writes } = legacySettings('skill', []);
  const installed = await store.installMarketSkill('h1', 'kettu', 'skill', ['one']);
  assert.deepEqual(writes, [[market.encodeKeptSkillForPut(installed)]]);
});

test('legacy mcp detail edits rerun against current tools and honor a conflicting change', async () => {
  const row = { id: 'server', name: 'Example', spec: { type: 'http', url: 'https://example.org/b' },
    toolsOff: ['added'], future: true };
  const { store, writes } = legacySettings('mcp', [row]);
  const older = mcp.parseMcpLibraryServer({ ...row, toolsOff: ['other'] });
  await store.putMcpLibraryServers('h1', [older], fresh => {
    fresh.toolsOff.push('other');
    return true;
  });
  assert.deepEqual(writes, [[{ ...row, toolsOff: ['added', 'other'] }]]);
  await assert.rejects(store.putMcpLibraryServers('h1', [older], () => false));
  assert.equal(writes.length, 1);
});

test('legacy skill agent edits preserve the current enabled state', async () => {
  const row = { ...skill, on: true, version: '4', future: true };
  const { store, writes } = legacySettings('skill', [row]);
  const older = kit.parseKeptMarketSkill({ ...skill, agents: ['old'] });
  older.agents = ['one'];
  await store.putKeptMarketSkills('h1', [older], 'agents');
  assert.deepEqual(writes, [[{ ...row, agents: ['one'] }]]);
});
