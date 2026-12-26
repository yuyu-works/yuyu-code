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
