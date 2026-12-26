import assert from 'node:assert/strict';
import test from 'node:test';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { all, controls, load, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import * as protocol from '../main/ets/state/McpProtocol.ts';
import * as market from '../main/ets/yuyu/YuyuMarketText.ts';
import { yuyuUiCopy } from '../main/ets/yuyu/YuyuUiCopy.ts';

const { McpServerPage } = load('pages/McpServerPage.ets', {
  ...kit, ...protocol, ...market, yuyuUiCopy, ...load('theme/McpStrings.ets'),
  ...load('theme/MarketplaceStrings.ets'), DARK_PALETTE: { app: 'dark' }, scaledFont: n => n,
});
const settle = () => new Promise(resolve => setImmediate(resolve));

function detail(overrides = {}) {
  const writes = [], messages = [];
  const server = protocol.parseMcpLibraryServer({ id: 'test', name: 'Example', on: true,
    spec: { type: 'stdio', command: 'example' }, ...overrides });
  const store = {
    hostById: () => ({ name: 'Computer' }), hostOnline: () => true,
    hostAgentsByHost: { A: [{ id: 'one', name: 'First agent' }] },
    async putMcpLibraryServers(host, [updated]) { writes.push(updated); },
    showToast: text => messages.push(text),
  };
  const page = Object.assign(new McpServerPage.struct(), {
    hostId: 'A', serverId: server.id, palette: {}, strings: { language: 'en' },
    alive: true, server, store, loading: false,
  });
  return { page, store, server, writes, messages };
}

test('the same MCP overview callbacks can disable and re-enable a server and tool', async () => {
  const { page, writes } = detail();
  page.insight = { tools: [{ name: 'read', summary: 'Read' }] };
  const [, tool, server] = all(page, 'Toggle').map(item => item.onChange[0]);
  for (const change of [server, tool]) {
    change(false);
    await settle();
    change(true);
    await settle();
  }
  assert.deepEqual(writes.map(s => [s.on, s.toolsOff]), [
    [false, []], [true, []], [true, ['read']], [true, []],
  ]);
  tool(true);
  await settle();
  assert.equal(writes.length, 4);
  page.setAgentsMode(false);
  await settle();
  assert.match(textOn(page), /First agent/);
});

test('MCP switches stay disabled during a write and show the saved value on failure', async () => {
  const { page, store } = detail();
  const pending = Promise.withResolvers();
  store.putMcpLibraryServers = () => pending.promise;
  const toggle = () => all(page, 'Toggle').at(-1);
  toggle().onChange[0](false);
  assert.equal(toggle().enabled[0], false);
  pending.reject(new Error('not saved'));
  await settle();
  assert.equal(toggle().enabled[0], true);
  assert.equal(page.server.on, true);
  assert.match(textOn(page), /not saved/);
});

function library(store, read) {
  Object.assign(store, {
    fetchMcpLibraryServers: async () => protocol.parseMcpLibraryServersFromSettings(await read()),
    requestHost: async (_host, method) => {
      assert.equal(method, 'settings.get');
      return read();
    },
    fetchMcpChecks: async () => ({}), fetchMcpConnections: async () => ({}),
    fetchMcpInsights: async () => [], fetchMcpInstances: async () => [],
    fetchMcpToolChanges: async () => [], fetchMcpKeys: async () => ({}),
    fetchMcpTerminalRows: async () => [], fetchMcpCalls: async () => [], fetchMcpHeldKeys: async () => ({}),
  });
}

test('MCP details retry failed reads and report removal only for a complete list', async () => {
  const { page, store, server } = detail();
  page.server = null;
  library(store, async () => { throw new Error('timeout'); });
  await page.loadAll();
  assert.match(textOn(page), /Retry/);
  store.hostOnline = () => false;
  assert.match(textOn(page), /Computer disconnected/);
  store.hostOnline = () => true;
  library(store, () => ({ marketplace: { mcp: [server.raw] } }));
  controls(page).find(c => c.label === 'Retry').press();
  await settle();
  assert.equal(page.server?.id, 'test');
  library(store, () => ({}));
  await page.loadAll();
  assert.equal(page.server?.id, 'test');
  assert.match(textOn(page), /Retry/);
  library(store, () => ({ marketplace: { mcp: [] } }));
  await page.loadAll();
  assert.match(textOn(page), /Server removed/);
  assert.doesNotMatch(textOn(page), /Retry/);
});

test('late MCP detail errors do not replace another computer', async () => {
  const { page, store, server } = detail();
  const late = Promise.withResolvers();
  library(store, () => late.promise);
  const pending = page.loadAll();
  library(store, () => ({ marketplace: { mcp: [server.raw] } }));
  page.hostId = 'B';
  page.targetChanged();
  await settle();
  late.reject(new Error('timeout'));
  await pending;
  assert.equal(page.server?.id, 'test');
  assert.doesNotMatch(textOn(page), /Retry|timeout/);
});

test('registry MCP updates use fresh comparable versions and never report a failed catalog as current', async () => {
  const { page, store, server, messages } = detail({ source: 'registry', version: '1.9.0' });
  library(store, () => ({ marketplace: { mcp: [server.raw] } }));
  const requests = [];
  let catalog;
  store.requestHost = async (_host, method, params) => {
    if (method === 'settings.get') return { marketplace: { mcp: [server.raw] } };
    requests.push([method, params]);
    return catalog;
  };
  for (const [version, expected] of [
    ['1.10.0', 'Update available: v1.10.0'], ['1.2.0', 'Already up to date'],
    ['v1.9.0', 'Already up to date'], ['latest', 'No comparable version'], ['', 'No comparable version'],
  ]) {
    catalog = { sections: [{ items: [{ id: server.id, title: 'Example', version }] }] };
    await page.handleCheckUpdates();
    assert.ok(messages.at(-1).includes(expected), messages.at(-1));
    assert.deepEqual(requests.at(-1), ['market.catalog', { refresh: true }]);
  }
  catalog.error = 'timeout';
  await page.handleCheckUpdates();
  assert.equal(messages.at(-1), 'Could not check for updates');
});

test('community MCP updates distinguish removal, failed reads and older versions', async () => {
  const { page, store, server, messages } = detail({ id: 'kettu:example', source: 'kettu', version: '2.0.0' });
  let standing = null;
  store.requestHost = async (_host, method) => method === 'settings.get'
    ? { marketplace: { mcp: [server.raw] } } : standing;
  store.fetchMcpLibraryServers = async () => [server];
  store.fetchCommunityListing = async () => ({ state: 'listed', id: 'example', version: '1.2.0' });
  await page.handleCheckUpdates();
  assert.equal(messages.at(-1), 'Already up to date');
  store.fetchCommunityListing = async () => ({ state: 'taken-down' });
  await page.handleCheckUpdates();
  assert.match(messages.at(-1), /taken down/);
  store.fetchCommunityListing = async () => { throw new Error('offline'); };
  await page.handleCheckUpdates();
  assert.equal(messages.at(-1), 'Could not check for updates');
  standing = { standings: { example: { state: 'listed', current: '3.0.0' } } };
  await page.handleCheckUpdates();
  assert.equal(messages.at(-1), 'Update available: v3.0.0');
});

test('a late MCP update check cannot restore the previous target', async () => {
  const { page, store, server, messages } = detail({ source: 'registry', version: '1.0.0' });
  const late = Promise.withResolvers();
  library(store, () => late.promise);
  const check = page.handleCheckUpdates();
  page.hostId = 'B';
  page.server = null;
  page.resetSignIn();
  late.resolve({ marketplace: { mcp: [server.raw] } });
  await check;
  assert.equal(page.server, null);
  assert.deepEqual(messages, []);
});

test('only the newest MCP call filters can finish loading, fail or publish rows', async () => {
  const { page, store } = detail();
  page.tab = 'calls';
  const pending = [];
  store.fetchMcpCalls = (...args) => {
    const read = Promise.withResolvers();
    pending.push({ ...read, args });
    return read.promise;
  };
  const allCalls = page.loadCalls();
  page.callsFailedOnly = true;
  const failed = page.loadCalls();
  pending[1].resolve([{ tool: 'failure' }]);
  await failed;
  pending[0].resolve([{ tool: 'success' }]);
  await allCalls;
  assert.deepEqual(page.calls, [{ tool: 'failure' }]);
  page.callsQuery = 'first';
  const search = page.loadCalls();
  page.callsRange = '1h';
  page.callsQuery = 'last';
  const latest = page.loadCalls();
  assert.equal(pending[3].args[2], true);
  assert.equal(pending[3].args[4], 'last');
  pending[2].reject(new Error('old error'));
  await search;
  assert.equal(page.callsLoading, true);
  assert.equal(page.errorText, '');
  pending[3].reject(new Error('timeout'));
  await latest;
  assert.equal(page.callsLoading, false);
  assert.deepEqual(page.calls, []);
  assert.doesNotMatch(textOn(page), /No tool calls/);
  controls(page).find(c => c.label === 'Retry').press();
  pending[4].resolve([]);
  await settle();
  assert.match(textOn(page), /No tool calls/);
});

test('a call list cannot cross computers even when the filters are identical', async () => {
  const { page, store, server } = detail();
  const late = Promise.withResolvers();
  page.tab = 'calls';
  store.fetchMcpCalls = () => late.promise;
  const first = page.loadCalls();
  library(store, () => ({ marketplace: { mcp: [server.raw] } }));
  page.hostId = 'B';
  page.targetChanged();
  await settle();
  late.resolve([{ tool: 'previous' }]);
  await first;
  assert.deepEqual(page.calls, []);
  assert.equal(page.callsLoading, false);
});
