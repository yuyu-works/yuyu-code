import assert from 'node:assert/strict';
import test from 'node:test';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { load, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import * as protocol from '../main/ets/state/McpProtocol.ts';
import { marketControls } from '../main/ets/yuyu/YuyuMarketText.ts';
import { yuyuUiCopy } from '../main/ets/yuyu/YuyuUiCopy.ts';

const settle = () => new Promise(resolve => setImmediate(resolve));
const connected = { state: 'connected', startMs: 0, initializeMs: 99.6, toolsMs: 1243, tools: 2 };
const insight = name => [{ serverId: 'example', tools: [{ name, summary: '' }], agents: [] }];
const instance = id => [{ id, running: true, folder: 'Work', sharing: 'folder' }];

function inspector(t, overrides = {}) {
  const timers = new Map(), events = new Set(), connections = new Set();
  let serial = 0;
  const listen = set => fn => { set.add(fn); return () => set.delete(fn); };
  const { McpServerPage } = load('pages/McpServerPage.ets', {
    ...kit, ...protocol, marketControls, yuyuUiCopy, ...load('theme/McpStrings.ets'),
    ...load('theme/MarketplaceStrings.ets'), DARK_PALETTE: { app: 'dark' }, scaledFont: n => n,
    setTimeout: (fn, ms) => { timers.set(++serial, { fn, ms }); return serial; },
    clearTimeout: id => timers.delete(id),
  });
  const server = { id: 'example', name: 'Inspector', on: true, spec: { type: 'stdio', command: 'example' } };
  const store = {
    hostById: () => ({ name: 'Computer' }), hostAgentsByHost: {}, hostOnline: () => true,
    onHostConnectionChange: listen(connections), onHostEvent: listen(events), hostConnectionGeneration: () => 1,
    requestHost: async () => ({ marketplace: { mcp: [server] } }),
    fetchMcpChecks: async () => protocol.parseMcpChecksMap({ example: connected }),
    fetchMcpConnections: async () => ({}), fetchMcpInsights: async () => insight('original'),
    fetchMcpInstances: async () => instance('first'), fetchMcpToolChanges: async () => [],
    fetchMcpKeys: async () => ({}), fetchMcpTerminalRows: async () => [], fetchMcpCalls: async () => [],
    fetchMcpHeldKeys: async () => ({}), ...overrides,
  };
  const page = open(McpServerPage, { hostId: 'A', serverId: server.id, store, palette: {}, strings: { language: 'en' } });
  t.after(() => page.aboutToDisappear());
  function tick() {
    assert.equal(timers.size, 1);
    const [[id, { ms, fn }]] = timers;
    assert.equal(ms, 5000);
    timers.delete(id);
    fn();
  }
  return { page, store, timers, events, connections, tick };
}

test('an open inspector matches live requirements to current keys in either event order', async t => {
  const { page, store, events } = inspector(t, { fetchMcpInstances: async () => [] });
  await settle();
  const row = (name, on = true) => ({
    id: 'example', name: 'Inspector', on,
    spec: { type: 'stdio', command: 'node', env: [{ name, input: true, required: true }] },
  });
  const settings = (...mcp) => events.forEach(send => send('A', {
    type: 'settings.changed', raw: { settings: { marketplace: { mcp } } },
  }));
  const keys = () => events.forEach(send => send('A', { type: 'market.keysChanged', raw: {} }));
  const label = () => page.summaryStatusLabel(page.server);
  assert.equal(label(), page.mks().installedStatusReady);
  const late = Promise.withResolvers();
  store.fetchMcpKeys = () => late.promise;
  settings(row('OLD'));
  assert.equal(label(), marketControls('en').notCheckedYet);
  store.fetchMcpKeys = async () => ({});
  keys();
  await settle();
  assert.equal(label(), page.mks().installedStatusNeedsSetup);
  store.fetchMcpKeys = async () => ({ example: ['NEW'] });
  keys();
  await settle();
  settings(row('NEW'));
  await settle();
  late.resolve({ example: ['OLD'] });
  await settle();
  assert.equal(label(), page.mks().installedStatusReady);
  settings(row('NEW', false));
  assert.equal(label(), page.mks().installedStatusOff);
  settings();
  assert.equal(page.server, null);
});

for (const command of ['example', 'updated']) {
  test(`an initial inspector read keeps runtime details when settings arrive with ${command} command`, async t => {
    const late = Promise.withResolvers();
    const calls = t.mock.fn(() => late.promise);
    const { page, events } = inspector(t, {
      fetchMcpCalls: calls,
      fetchMcpConnections: async () => ({ example: { state: 'connected', account: 'demo' } }),
      fetchMcpToolChanges: async () => protocol.parseMcpToolChangesList([{ serverId: 'example', added: ['lookup'] }]),
    });
    await settle();
    assert.equal(page.loading, true);
    const server = { id: 'example', name: 'Inspector', on: true, spec: { type: 'stdio', command } };
    events.forEach(send => send('A', { type: 'settings.changed', raw: { settings: { marketplace: { mcp: [server] } } } }));
    const at = Date.UTC(2026, 11, 31);
    late.resolve([{ at }]);
    await settle();
    assert.equal(page.loading, false);
    assert.equal(calls.mock.callCount(), 1);
    assert.equal(page.server.spec.command, command);
    assert.equal(page.editCommand, command);
    assert.equal(page.check?.state, 'connected');
    assert.equal(page.connection?.account, 'demo');
    assert.deepEqual(page.toolChanges?.added, ['lookup']);
    assert.equal(page.lastCallAt, at);
  });
}

for (const [tab, mcp, reads] of [
  ['calls', [{ id: 'example', name: 'Renamed', on: true, spec: { type: 'stdio', command: 'example' } }], 1],
  ['overview', [{ id: 'example', name: 'Renamed', on: true, spec: { type: 'stdio', command: 'example' } }], 0],
  ['calls', [], 0],
]) {
  test(`new settings read filtered calls ${reads} times on ${tab} with ${mcp.length} servers`, async t => {
    const late = Promise.withResolvers();
    const at = Date.UTC(2026, 11, 31);
    const calls = t.mock.fn(async (_host, _id, failed, _since, query) =>
      failed && query === 'read' ? [{ serverId: 'example', tool: 'read_file', at }] : []);
    const { page, events } = inspector(t, { requestHost: () => late.promise, fetchMcpCalls: calls });
    page.tab = tab;
    page.callsFailedOnly = true;
    page.callsQuery = 'read';
    events.forEach(send => send('A', { type: 'settings.changed', raw: { settings: { marketplace: { mcp } } } }));
    await settle();
    late.resolve({ marketplace: { mcp: [{ id: 'example', name: 'Old', on: true, spec: { type: 'stdio', command: 'old' } }] } });
    await settle();
    assert.equal(page.server?.name, mcp[0]?.name);
    const filtered = calls.mock.calls.filter(call => call.arguments[2] === true && call.arguments[4] === 'read');
    assert.equal(filtered.length, reads);
    assert.deepEqual(page.calls.map(call => call.tool), reads ? ['read_file'] : []);
    assert.equal(page.callsLoading, false);
  });
}

test('removing a server invalidates an unfinished initial inspector read', async t => {
  const late = Promise.withResolvers();
  const { page, events } = inspector(t, { requestHost: () => late.promise });
  events.forEach(send => send('A', { type: 'settings.changed', raw: { settings: { marketplace: { mcp: [] } } } }));
  late.resolve({ marketplace: { mcp: [{ id: 'example', name: 'Old', spec: { type: 'stdio', command: 'old' } }] } });
  await settle();
  assert.equal(page.server, null);
});

test('a late initial key read cannot undo a newer change event', async t => {
  const late = Promise.withResolvers();
  const { page, store, events } = inspector(t, { fetchMcpKeys: () => late.promise });
  store.fetchMcpKeys = async () => ({});
  events.forEach(send => send('A', { type: 'market.keysChanged', raw: {} }));
  await settle();
  late.resolve({ example: ['KEY'] });
  await settle();
  assert.deepEqual(page.configuredKeys, []);
});

test('MCP check steps follow the latest event, including zero, missing and sub-second timings', async t => {
  const late = Promise.withResolvers();
  const { page, events } = inspector(t, { fetchMcpChecks: () => late.promise });
  const change = (check, serverId = 'example') => events.forEach(send =>
    send('A', { type: 'market.mcpCheckChanged', raw: { serverId, check } }));
  change(connected);
  late.resolve({ example: { state: 'checking' } });
  await settle();
  assert.match(textOn(page), /Start or connect 0 ms Initialize 100 ms List tools 1.2 s · 2 tools/);
  change({ state: 'error' }, 'other');
  page.strings = { language: 'zh-CN' };
  assert.match(textOn(page), /启动或连接 0 ms initialize 100 ms 工具列表 1.2 秒 · 2 个工具/);
  change({ state: 'connected', initializeMs: 105, toolsMs: -1 });
  assert.match(textOn(page), /initialize 0.1 秒/);
  assert.doesNotMatch(textOn(page), /启动或连接|工具列表 -?[0-9.]+ (ms|秒)/);
  change({ state: 'checking' });
  assert.doesNotMatch(textOn(page), /initialize 0.1 秒/);
});

test('MCP refreshes tools and processes without overlapping, touching edits or following an old connection', async t => {
  let online = true, generation = 1;
  const { page, store, tick, timers, connections, events } = inspector(t, {
    hostOnline: () => online, hostConnectionGeneration: () => generation,
  });
  await settle();
  assert.match(textOn(page), /first.*original/);
  page.editCommand = 'unsaved';
  const late = Promise.withResolvers();
  const old = Promise.withResolvers();
  store.fetchMcpInsights = () => late.promise;
  store.fetchMcpInstances = () => old.promise;
  tick();
  assert.equal(timers.size, 0);
  connections.forEach(changed => changed('B'));
  assert.equal(timers.size, 0);
  online = false;
  connections.forEach(changed => changed('A'));
  assert.equal(timers.size, 0);
  generation++;
  online = true;
  store.fetchMcpInsights = async () => insight('current');
  store.fetchMcpInstances = async () => instance('second');
  connections.forEach(changed => changed('A'));
  await settle();
  late.resolve(insight('obsolete'));
  old.resolve(instance('stale'));
  await settle();
  assert.match(textOn(page), /second.*current/);
  assert.equal(page.editCommand, 'unsaved');
  store.fetchMcpInstances = async () => { throw new Error('offline'); };
  store.fetchMcpInsights = async () => [{ ...insight('unrelated')[0], serverId: 'other' }];
  tick();
  await settle();
  assert.doesNotMatch(textOn(page), /unrelated|No running instances/);
  store.fetchMcpInstances = async () => [];
  store.fetchMcpInsights = async () => insight('updated');
  tick();
  await settle();
  assert.match(textOn(page), /No running instances.*updated/);
  const last = Promise.withResolvers();
  store.fetchMcpInstances = () => last.promise;
  tick();
  page.aboutToDisappear();
  last.resolve(instance('after leaving'));
  await settle();
  assert.equal(timers.size + events.size + connections.size, 0);
  assert.deepEqual(page.instances, []);
});

test('MCP polling pauses while hidden or locked and resumes after a foreground reconnect', async t => {
  const { page, tick, timers, store } = inspector(t);
  await settle();
  textOn(page);
  page.foreground = false;
  textOn(page);
  assert.equal(timers.size, 0);
  page.locked = true;
  page.foreground = true;
  textOn(page);
  await settle();
  assert.equal(timers.size, 0);
  page.locked = false;
  textOn(page);
  await settle();
  store.fetchMcpInsights = async () => insight('resumed');
  tick();
  await settle();
  assert.match(textOn(page), /resumed/);
});

test('a slow instance poll cannot restore a stopped process', async t => {
  const { page, tick, store } = inspector(t);
  await settle();
  const late = Promise.withResolvers();
  store.fetchMcpInstances = () => late.promise;
  tick();
  store.hostWriteGuard = () => () => true;
  store.fetchMcpInstances = async () => [];
  await page.stopInstance(page.instances[0]);
  late.resolve(instance('first'));
  await settle();
  assert.deepEqual(page.instances, []);
});

test('a reused inspector does not read an intermediate host and server pair', async t => {
  const { page, store, timers } = inspector(t);
  await settle();
  textOn(page);
  const reads = [];
  store.fetchMcpInsights = async (host, server) => { reads.push([host, server]); return []; };
  store.requestHost = async () => ({ marketplace: { mcp: [{ id: 'next', name: 'New', spec: { type: 'http' } }] } });
  page.hostId = 'B';
  textOn(page);
  page.serverId = 'next';
  textOn(page);
  await settle();
  assert.deepEqual(reads, [['B', 'next']]);
  assert.equal(timers.size, 1);
  page.aboutToDisappear();
  assert.equal(timers.size, 0);
});

test('an acknowledgement does not finish an MCP check before its final event', async t => {
  const { page, store, events } = inspector(t);
  await settle();
  const change = check => events.forEach(send =>
    send('A', { type: 'market.mcpCheckChanged', raw: { serverId: 'example', check } }));
  store.checkMcp = async () => { change({ state: 'checking' }); return null; };
  await page.runCheck();
  assert.equal(page.checking, true);
  assert.doesNotMatch(textOn(page), /Start or connect/);
  change(connected);
  assert.equal(page.checking, false);
  assert.match(textOn(page), /List tools 1.2 s/);
});
