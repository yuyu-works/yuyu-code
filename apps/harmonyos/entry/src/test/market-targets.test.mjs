import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { all, controls, load, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import * as market from '../main/ets/state/MarketplaceProtocol.ts';
import * as targets from '../main/ets/state/MarketTargets.ts';
import * as plugins from '../main/ets/state/PluginInstallBatch.ts';
import * as mcp from '../main/ets/state/McpProtocol.ts';
import * as sessions from '../main/ets/state/HostSessions.ts';
import * as copy from '../main/ets/yuyu/YuyuMarketText.ts';
import { openApp } from './app-store.mjs';

const parts = {
  ...kit, ...market, ...targets, ...plugins, ...mcp, ...sessions, ...copy, ...load('theme/MarketplaceStrings.ets'),
  emptyInstanceSnapshot: () => ({ policy: { allowPublicMarketplace: true } }),
  themeStore: { installed: [], initialize() {} }, scaledFont: n => n, DARK_PALETTE: { app: 'dark' },
  setInterval: () => 1, clearInterval() {},
};
Object.assign(parts, load('components/PluginInstallTargets.ets', parts));
const listing = kind => ({
  id: 'calendar', name: 'Calendar', description: '', kind, source: 'community', version: '1',
  specRaw: { type: 'http', url: 'https://example.org/calendar' }, oauthFlow: null,
});

test('skill and theme installs from both discovery and details open the computer picker before writing', async () => {
  const { SearchMarketplace } = load('pages/SearchMarketplace.ets', parts);
  const { MarketplaceItemPage } = load('pages/MarketplaceItemPage.ets', parts);
  for (const kind of ['skill', 'theme']) {
    const item = listing(kind);
    const writes = [];
    const store = { hosts: ['A', 'B'].map(id => ({ id, name: id, connection: 'direct' })),
      installMarketSkill: async host => writes.push(host), showToast() {} };
    const detail = Object.assign(new MarketplaceItemPage.struct(), { item, store, hostId: 'A' });
    const search = Object.assign(new SearchMarketplace.struct(), {
      store, hostId: 'A', activeHostId: 'A', strings: { language: 'en' }, loadInstalled() {},
    });
    await detail.handlePrimaryInstallTap();
    await search.handleRowQuickInstall(item);
    assert.deepEqual(writes, []);
    assert.equal(detail.installSheetOpen, true);
    assert.equal(search.quickInstallOpen, true);
    assert.equal(search.quickInstallItem, item);
  }
});

function marketStore(options) {
  const { store } = openApp(new Map(), parts);
  const state = { keys: [], writes: [], done: [], reads: [], owner: 1, denied: new Set(['D']), revisions: {},
    rows: { A: [], B: [], C: [], D: [], E: [] }, ...options };
  store.hosts = [...'ABCDE'].map(id => ({ id, name: 'Desk ' + id, connection: id === 'E' ? 'offline' : 'direct' }));
  store.hostWriteGuard = id => {
    const owner = state.owner;
    const revision = state.revisions[id];
    return () => owner === state.owner && revision === state.revisions[id] && !state.denied.has(id) &&
      store.hosts.some(h => h.id === id && h.connection === 'direct');
  };
  store.onHostEvent = fn => { state.event = fn; return () => {}; };
  store.hostAgentsByHost = { A: [{ id: 'one', name: 'One' }], B: [{ id: 'two', name: 'Two' }] };
  store.requestHost = async (host, method, params, onStart, current, mode) => {
    const rows = state.rows[host];
    if (method === 'settings.get' || method === 'themes.get') {
      state.reads.push(host);
      if (state.unreadable === host) throw new Error('offline');
      return structuredClone({ marketplace: { skills: rows, mcp: rows }, installed: rows });
    }
    if (method === 'market.bundlePrepare') {
      return { name: 'Calendar', version: '1', token: 'plan-' + host, runs: host === 'C' ? 'different' : 'run',
        inputs: [{ key: 'path', args: true }, { key: 'token', secret: true, env: 'TOKEN' }],
        previous: { path: '/private/' + host } };
    }
    state.writes.push([host, method, params, current?.(), mode]);
    if (method === 'market.bundleCancel') return null;
    if (method === 'market.bundleCommit') return { id: 'kettu:calendar', version: '1', spec: {
      type: 'stdio', command: 'node', args: [host], env: [{ name: 'TOKEN', input: true }],
    } };
    if (state.action) await state.action(host, method);
    if (method === 'market.addSkill') return { id: 'kettu:calendar', name: 'Calendar', source: 'kettu' };
    if (method === 'settings.update') {
      const edit = params.patch.marketplace;
      const changes = edit.skillsEdit ?? edit.mcpEdit;
      for (const id of changes.remove ?? []) state.rows[host] = rows.filter(row => row.id !== id);
      for (const entry of changes.put ?? []) rows.push(structuredClone(entry));
      return { marketplace: { skills: state.rows[host], mcp: state.rows[host] } };
    }
    if (method === 'themes.installMarketplace' && state.conflict === host) {
      return { status: 'conflict', token: 'replace-' + host, installedName: 'Former' };
    }
    if (method === 'themes.replace') return { status: 'installed', id: 'new-' + host };
    if (method === 'themes.installMarketplace') {
      rows.push({ id: 'local-' + host, marketplace: { listingId: params.listingId, version: '1' } });
      return { status: 'installed', id: 'local-' + host };
    }
    if (method === 'themes.remove' || method === 'plugins.uninstall') {
      state.rows[host] = rows.filter(item => item.id !== (params.id ?? params.pluginId));
      return null;
    }
    if (method === 'marketplace.setKeys') { state.keys.push(host); return null; }
    if (method === 'market.connect') return { kind: 'device', loginId: 'login-' + host };
    throw new Error('Unexpected write ' + method);
  };
  return { store, state };
}

async function sheet(kind = 'skill', options = {}) {
  const { store, state } = marketStore(options);
  const { MarketplaceInstallSheet } = load('components/MarketplaceInstallSheet.ets', parts);
  const item = { ...listing(kind), ...options.item };
  const page = open(MarketplaceInstallSheet, {
    store, initialHostId: 'A', item, mode: options.mode ?? kit.classifyMarketplaceInstallMode(item, null),
    getUIContext: () => ({ showAlertDialog: alert => { state.dialog = alert; } }),
    lang: options.lang ?? 'en', palette: {}, onInstalled: id => state.done.push(id),
    onClose: () => { state.closed = true; page.aboutToDisappear(); },
  });
  await settle();
  function box(id) {
    const row = all(page, 'Checkbox').find(node => node.accessibilityText[0] === 'Desk ' + id);
    assert.ok(row, 'missing computer ' + id);
    return row;
  }
  return { state, store, page, box, pick: id => box(id).onChange[0](true) };
}

test('only eligible computers are selectable, and an installation stops at a lost connection', async () => {
  const { state, page, box, pick } = await sheet();
  assert.equal(box('A').select[0], true);
  for (const id of ['D', 'E']) {
    assert.equal(box(id).enabled[0], false);
    pick(id);
    assert.equal(box(id).select[0], false);
    assert.ok(!state.reads.includes(id));
  }
  pick('B');
  pick('C');
  state.action = async (id, method) => {
    if (id === 'B' && method === 'market.addSkill') state.revisions.B = 1;
  };
  await page.submitInstall();
  assert.deepEqual(state.done, ['A']);
  assert.deepEqual(state.writes.map(([h, m]) => [h, m]),
    [['A', 'market.addSkill'], ['A', 'settings.update'], ['B', 'market.addSkill']]);
  assert.equal(box('A').enabled[0], false);
});

test('themes install serially on the named computers, with retry for just one failed computer', async () => {
  const { state, page, pick } = await sheet('theme');
  pick('B');
  pick('C');
  const held = Promise.withResolvers();
  state.action = async id => {
    if (id === 'A') await held.promise;
    else throw new sessions.HostCallError('forbidden', 'Denied');
  };
  const pending = page.submitInstall();
  await settle();
  await page.submitInstall();
  assert.deepEqual(state.writes.map(row => row[0]), ['A']);
  held.resolve();
  await pending;
  assert.deepEqual(state.done, ['A']);
  assert.match(textOn(page), /Desk A.*Installed.*Desk B.*permission/i);
  state.action = undefined;
  controls(page).find(button => button.label.includes('Retry') && button.label.includes('Desk C')).press();
  await settle();
  assert.deepEqual(state.done, ['A', 'C']);
  assert.deepEqual(state.writes.map(row => row[0]), ['A', 'B', 'C', 'C']);
  for (const [, method, params, allowed, mode] of state.writes) {
    assert.equal(method, 'themes.installMarketplace');
    assert.deepEqual(params, { listingId: 'calendar', update: false, use: false });
    assert.equal(allowed, true);
    assert.equal(mode, 'noReplay');
  }
});

test('MCP signs in one computer at a time and cancelling the second keeps both servers', async () => {
  const { page, state, pick } = await sheet('mcp', { item: { oauthFlow: 'device' } });
  pick('B');
  pick('C');
  page.inputValues = { user: 'current' };
  const pending = page.submitInstall();
  await settle();
  assert.equal(page.stage, 'device', page.errorText);
  assert.deepEqual(state.keys, ['A']);
  function signedIn(host, login) {
    state.event(host, { type: 'market.connectionChanged', raw: {
      serverId: 'kettu:calendar', loginId: login, connection: { state: 'connected' },
    } });
  }
  signedIn('B', 'login-A');
  await settle();
  assert.deepEqual(state.done, []);
  signedIn('A', 'login-A');
  await settle();
  assert.deepEqual(state.done, ['A']);
  assert.equal(page.selectedHostId, 'B');
  assert.equal(page.stage, 'device', page.errorText);
  assert.deepEqual(state.keys, ['A', 'B']);
  await page.cancelAndRollback();
  await pending;
  assert.equal(state.closed, true);
  assert.deepEqual(state.rows.A.map(x => x.id), ['kettu:calendar']);
  assert.deepEqual(state.rows.B.map(x => x.id), ['kettu:calendar']);
  assert.ok(!state.writes.some(([id]) => id === 'C'));
});

test('installed computers are locked, agent choices are combined and stale account guards stop the next write', async () => {
  const { page, state, pick, box } = await sheet('skill', {
    rows: { A: [], B: [], C: [{ id: 'kettu:calendar', name: 'Calendar' }] },
  });
  assert.equal(box('C').enabled[0], false);
  pick('B');
  assert.deepEqual(page.hostAgentIds(), ['one', 'two']);
  state.action = async (_, method) => { if (method === 'settings.update') state.owner++; };
  await page.submitInstall();
  assert.deepEqual(state.writes.map(row => row[0]), ['A', 'A']);
  assert.deepEqual(state.done, []);
  assert.ok(state.writes.every(row => row[3] && row[4] === 'noReplay'));
  await page.submitInstall();
  assert.equal(state.writes.length, 2);
});

test('an uncertain write only offers a read and a confirmed copy cannot be installed twice', async () => {
  const { page, state, pick } = await sheet('skill');
  pick('B');
  state.action = async (host, method) => {
    if (host === 'B' && method === 'settings.update') {
      state.rows.B.push({ id: 'kettu:calendar', name: 'Calendar' });
      throw new Error('Request timed out');
    }
  };
  await page.submitInstall();
  assert.deepEqual(state.done, ['A']);
  assert.match(textOn(page), /Installation not confirmed/);
  const before = state.writes.length;
  await page.submitInstall();
  controls(page).find(item => item.label.includes('Check Desk B')).press();
  await settle();
  assert.deepEqual(state.done, ['A', 'B']);
  await page.submitInstall();
  assert.equal(state.writes.length, before);
});

test('MCP bundles keep each computer’s token, arguments, server and key store separate', async () => {
  const { page, state, pick } = await sheet('mcp', { mode: 'mcp_bundle' });
  assert.deepEqual(page.inputValues, {});
  pick('B');
  pick('C');
  page.inputValues = { path: '/work', token: 'sample' };
  await page.submitInstall();
  const commits = state.writes.filter(row => row[1] === 'market.bundleCommit');
  assert.deepEqual(commits.map(row => row[2]), [
    { token: 'plan-A', values: { path: '/work' } }, { token: 'plan-B', values: { path: '/work' } },
  ]);
  assert.deepEqual(state.done, ['A', 'B']);
  assert.deepEqual(state.keys, ['A', 'B']);
  for (const host of ['A', 'B']) assert.deepEqual(state.rows[host][0].spec.args, [host]);
  assert.match(textOn(page), /Desk C.*changed/i);
});

test('a failed status read does not authorize a write and a check is read-only', async () => {
  const { state, page, box } = await sheet('skill', { unreadable: 'A' });
  assert.equal(box('A').enabled[0], false);
  assert.equal(box('B').select[0], true);
  state.unreadable = '';
  controls(page).find(button => button.label.includes('Check Desk A')).press();
  await settle();
  assert.deepEqual(state.writes, []);
  assert.equal(box('A').enabled[0], true);
});

test('a bundle can be prepared after the only eligible computer recovers from a failed status read', async () => {
  const { page, state, pick, box } = await sheet('mcp', {
    mode: 'mcp_bundle', unreadable: 'B', denied: new Set(['A', 'C', 'D']),
  });
  assert.equal(box('B').enabled[0], false);
  state.unreadable = '';
  controls(page).find(item => item.label.includes('Check Desk B')).press();
  await settle();
  assert.equal(box('B').enabled[0], true);
  assert.equal(box('B').select[0], false);
  assert.deepEqual(state.writes, []);
  pick('B');
  await settle();
  assert.equal(page.bundlePlan?.token, 'plan-B');
  assert.deepEqual(state.writes, []);
  page.inputValues = { path: '/work', token: 'sample' };
  await page.submitInstall();
  assert.deepEqual(state.done, ['B']);
  assert.ok(state.writes.every(([id]) => id === 'B'));
});

test('a lost connection on a queued computer stops later installs even after it reconnects', async () => {
  const { state, page, pick } = await sheet('theme');
  pick('B');
  pick('C');
  state.action = async id => { if (id === 'A') state.revisions.B = 2; };
  await page.submitInstall();
  assert.deepEqual(state.done, ['A']);
  assert.equal(state.writes.length, 1);
  assert.match(textOn(page), /Desk B.*unavailable.*Desk C.*Not started/i);
});

test('an offline reply stops the queue before the connection observer catches up', async () => {
  for (const error of [new Error('offline'), new sessions.HostRequestNotStarted('offline'),
    new sessions.HostCallError('offline', 'Connection lost')]) {
    const { page, state, pick } = await sheet('theme');
    pick('B');
    pick('C');
    state.action = async id => { if (id === 'B') throw error; };
    await page.submitInstall();
    assert.deepEqual(state.done, ['A']);
    assert.deepEqual(state.writes.map(row => row[0]), ['A', 'B']);
    assert.match(textOn(page), /Desk C.*Not started/);
  }
});

test('a target guard follows the real lock, scope, account, foreground and pairing checks', () => {
  for (const reason of ['lock', 'account', 'scope', 'client', 'background', 'pairing']) {
    let scope = 'official';
    const securityLock = { lockCount: 0, isLocked: false };
    const accountSession = { sessionGeneration: 1, state: { status: 'signedIn', reading: { account: { id: 'one' } } } };
    const { store } = openApp(new Map(), { accountSession, securityLock, currentHostStorageScope: () => scope });
    store.savedHosts.set('h1', { account: 'one' });
    const current = targets.marketHostGuard(store, 'h1');
    assert.equal(current(), true);
    if (reason === 'lock') securityLock.lockCount++;
    if (reason === 'background') store.foreground = false;
    if (reason === 'account') accountSession.sessionGeneration++;
    if (reason === 'scope') scope = 'other';
    if (reason === 'client') store.clients.set('h1', {});
    if (reason === 'pairing') store.savedHosts.set('h1', { account: 'two' });
    assert.equal(current(), false, reason);
  }
});

test('a theme conflict names the exact computer and its confirmation cannot follow an account change', async () => {
  for (const switched of [false, true]) {
    const { state, page, pick } = await sheet('theme', { conflict: 'B', lang: 'zh-CN' });
    pick('B');
    assert.match(textOn(page), /安装到 2 台电脑/);
    const result = page.submitInstall();
    await settle();
    assert.match(state.dialog.message, /Desk B.*Former/);
    if (switched) state.owner++;
    state.dialog.secondaryButton.action();
    await result;
    assert.deepEqual(state.done, switched ? ['A'] : ['A', 'B']);
    const replacements = state.writes.filter(row => row[1] === 'themes.replace');
    assert.deepEqual(replacements.map(row => [row[0], row[2]]), switched ? [] : [['B', { token: 'replace-B' }]]);
  }
});

test('closing a sheet retires a queued send and never starts the following computer', async () => {
  const { state, page, pick, store } = await sheet('skill');
  pick('B');
  const wait = Promise.withResolvers();
  const started = Promise.withResolvers();
  const send = store.requestHost;
  store.requestHost = async (...args) => {
    if (args[1] === 'market.addSkill') {
      started.resolve(args[4]);
      await wait.promise;
      if (!args[4]()) throw new sessions.HostRequestNotStarted('offline');
    }
    return send(...args);
  };
  const running = page.submitInstall();
  const allowed = await started.promise;
  assert.ok(allowed());
  page.requestClose();
  assert.equal(allowed(), false);
  wait.resolve();
  await running;
  assert.deepEqual(state.writes, []);
  assert.deepEqual(state.done, []);
});

function installedCopy(kind, host) {
  if (kind === 'theme') return { id: 'theme-' + host, marketplace: { listingId: 'calendar', version: '1' } };
  if (kind === 'plugin') return { id: 'plugin-' + host, source: { kind: 'kettu', id: 'calendar' },
    revision: 'v1', activeMemoryLayers: ['project'] };
  return { id: 'kettu:calendar', name: 'Calendar', source: 'kettu' };
}

async function itemPage(kind, options = {}) {
  const { store, state } = marketStore(options);
  if (!options.rows) for (const id of 'ABDE') state.rows[id] = [installedCopy(kind, id)];
  store.fetchCommunityListing = async () => null;
  store.showToast = message => { state.notice = message; };
  store.refreshHostPlugins = async (host, fresh) => {
    assert.ok(fresh);
    state.reads.push(host);
    return structuredClone(state.rows[host]);
  };
  const { MarketplaceItemPage } = load('pages/MarketplaceItemPage.ets', {
    ...parts, MarketplaceInstallSheet: props => { state.sheet = props; },
  });
  const page = open(MarketplaceItemPage, {
    store, hostId: 'A', item: { ...listing(kind), ...options.item }, installed: true, palette: {},
    lang: options.lang ?? 'en', getUIContext: () => ({ showAlertDialog: alert => { state.dialog = alert; } }),
    onInstalledChanged: id => state.done.push(id),
  });
  await settle();
  page.build = page.InstalledComputers;
  function press(text) {
    const button = controls(page).find(button => button.label.includes(text));
    assert.ok(button, 'Missing ' + text + ' in ' + textOn(page));
    button.press();
  }
  return { page, state, store, press };
}

test('item details remove only the confirmed copy and can install on the remaining computers', async () => {
  for (const [kind, method, params] of [
    ['skill', 'settings.update', { patch: { marketplace: { skillsEdit: { remove: ['kettu:calendar'] } } } }],
    ['mcp', 'settings.update', { patch: { marketplace: { mcpEdit: { remove: ['kettu:calendar'] } } } }],
    ['theme', 'themes.remove', { id: 'theme-B' }],
    ['plugin', 'plugins.uninstall', { pluginId: 'plugin-B' }],
  ]) {
    const { page, state, press } = await itemPage(kind);
    assert.deepEqual(state.reads.sort(), ['A', 'B', 'C']);
    assert.match(textOn(page), /Remove from Desk A…/);
    assert.doesNotMatch(textOn(page), /Desk [CDE]/);
    press('Remove from Desk B');
    assert.match(state.dialog.title, /Remove Calendar from Desk B/);
    if (kind === 'plugin') assert.match(state.dialog.message, /memory/i);
    state.dialog.primaryButton.action();
    assert.deepEqual(state.writes, []);
    press('Remove from Desk B');
    state.dialog.secondaryButton.action();
    state.dialog.secondaryButton.action();
    await settle();
    assert.deepEqual(state.writes, [['B', method, params, true, 'noReplay']]);
    assert.deepEqual(state.done, ['B']);
    assert.match(textOn(page), /Desk A/);
    assert.doesNotMatch(textOn(page), /Desk B/);
    assert.equal(page.isInstalledNow(), true);
    press('Install on more');
    assert.equal(page.installSheetOpen, true);
    assert.equal(page.installHostId(), 'B');
  }
});

test('removing the current copy clears a stale installed flag and a fresh install brings it back', async () => {
  const { page, state, press } = await itemPage('skill', { lang: 'zh-CN' });
  press('从 Desk A 移除');
  assert.match(state.dialog.title, /Desk A.*Calendar/);
  state.dialog.secondaryButton.action();
  await settle();
  assert.equal(page.isInstalledNow(), false);
  assert.doesNotMatch(textOn(page), /Desk A/);
  assert.match(textOn(page), /Desk B/);
  state.rows.A = [installedCopy('skill', 'A')];
  page.installCallback(page.item)('A');
  await settle();
  assert.match(textOn(page), /Desk A/);
  assert.equal(page.isInstalledNow(), true);
});

test('removal confirmations expire on a changed listing, pairing, account, connection or page', async () => {
  for (const change of ['account', 'pairing', 'offline', 'page', 'listing', 'replacement', 'read']) {
    const { page, state, press } = await itemPage('theme');
    press('Remove from Desk B');
    if (change === 'account') state.owner++;
    if (change === 'pairing') state.revisions.B = 2;
    if (change === 'offline') state.denied.add('B');
    if (change === 'page') page.aboutToDisappear();
    if (change === 'listing') page.item = { ...page.item, id: 'other' };
    if (change === 'replacement') state.rows.B[0].id = 'new';
    if (change === 'read') state.unreadable = 'B';
    state.dialog.secondaryButton.action();
    await settle();
    assert.deepEqual(state.writes, [], change);
    assert.deepEqual(state.done, [], change);
  }
});

test('a lost removal reply can only be checked before a new confirmation', async () => {
  const { page, state, press } = await itemPage('mcp', { action: () => { throw new Error('Request timed out'); } });
  press('Remove from Desk B');
  state.dialog.secondaryButton.action();
  await settle();
  assert.equal(state.writes.length, 1);
  assert.doesNotMatch(textOn(page), /Remove from Desk B/);
  assert.match(textOn(page), /Remove from Desk A/);
  state.rows.B = [];
  press('Check Desk B');
  await settle();
  assert.equal(state.writes.length, 1);
  assert.doesNotMatch(textOn(page), /Desk B/);
  assert.deepEqual(state.done, ['B']);
});

test('an item from another source or bundled in a plugin cannot be removed as a standalone copy', async () => {
  for (const kind of ['skill', 'mcp', 'theme', 'plugin']) {
    const row = installedCopy(kind, 'A');
    if (kind === 'theme') row.builtin = true;
    else if (kind === 'plugin') row.source.kind = 'github';
    else row.source = 'plugin';
    const { page, state } = await itemPage(kind, { rows: { A: [row], B: [], C: [] } });
    assert.doesNotMatch(textOn(page), /Remove from/);
    assert.deepEqual(state.writes, []);
  }
});

test('refreshing the first success does not change the open sheet’s initial computer mid-batch', async () => {
  const { page, state, press } = await itemPage('skill', {
    rows: { A: [installedCopy('skill', 'A')], B: [], C: [] },
  });
  press('Install on more');
  page.InstallSheetBuilder();
  assert.equal(state.sheet.initialHostId, 'B');
  state.rows.B = [installedCopy('skill', 'B')];
  state.sheet.onInstalled('B');
  await settle();
  page.InstallSheetBuilder();
  assert.equal(state.sheet.initialHostId, 'B');
  state.sheet.onClose();
  press('Install on more');
  page.InstallSheetBuilder();
  assert.equal(state.sheet.initialHostId, 'C');
});

test('catalog skills and registry servers match their own id and source before removal', async () => {
  for (const kind of ['skill', 'mcp']) {
    const entry = { id: 'calendar', name: 'Calendar', source: kind === 'skill' ? 'catalog' : 'registry' };
    const { page, state, press } = await itemPage(kind, {
      item: { source: kind === 'skill' ? 'skills-catalog' : 'mcp-registry' },
      rows: { A: [entry], B: [{ ...entry, source: 'manual' }], C: [installedCopy(kind, 'C')] },
    });
    assert.doesNotMatch(textOn(page), /Remove from Desk [BC]/);
    press('Remove from Desk A');
    state.rows.A[0].source = 'manual';
    state.dialog.secondaryButton.action();
    await settle();
    assert.deepEqual(state.writes, []);
    assert.match(state.notice, /changed/);
  }
});

test('an account change during the final read blocks the write even with the same local id', async () => {
  const { press, state, store } = await itemPage('mcp');
  const request = store.requestHost;
  store.requestHost = async (...args) => {
    const result = await request(...args);
    if (args[1] === 'settings.get') state.owner++;
    return result;
  };
  press('Remove from Desk B');
  state.dialog.secondaryButton.action();
  await settle();
  assert.deepEqual(state.writes, []);
  assert.deepEqual(state.done, []);
});
