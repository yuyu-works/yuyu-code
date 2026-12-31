import assert from 'node:assert/strict';
import test from 'node:test';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { all, controls, load, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { friendlyErrorWords, friendlyServiceErrorWords } from '../main/ets/state/ErrorWords.ts';
import { HostCallError } from '../main/ets/state/HostSessions.ts';
import * as protocol from '../main/ets/state/McpProtocol.ts';
import * as market from '../main/ets/yuyu/YuyuMarketText.ts';
import { yuyuUiCopy } from '../main/ets/yuyu/YuyuUiCopy.ts';

const { McpServerPage } = load('pages/McpServerPage.ets', {
  ...kit, friendlyServiceErrorWords, ...protocol, ...market, yuyuUiCopy, ...load('theme/McpStrings.ets'),
  ...load('theme/MarketplaceStrings.ets'), DARK_PALETTE: { app: 'dark' }, scaledFont: n => n,
});
const settle = () => new Promise(resolve => setImmediate(resolve));

function detail(overrides = {}) {
  const writes = [], messages = [];
  const server = protocol.parseMcpLibraryServer({ id: 'test', name: 'Example', on: true,
    spec: { type: 'stdio', command: 'example' }, ...overrides });
  const store = {
    hostById: () => ({ name: 'Computer' }), hostOnline: () => true, hostConnectionGeneration: () => 1,
    hostAgentsByHost: { A: [{ id: 'one', name: 'First agent' }] },
    async putMcpLibraryServers(host, [updated]) { writes.push(updated); },
    showToast: text => messages.push(text),
  };
  const page = Object.assign(new McpServerPage.struct(), {
    hostId: 'A', serverId: server.id, palette: {}, strings: { language: 'en' },
    alive: true, server, store, loading: false,
  });
  page.syncSettingsDraft(server);
  library(store, () => ({ marketplace: { mcp: [writes.length
    ? protocol.encodeMcpLibraryServerForPut(writes.at(-1)) : server.raw] } }));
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

test('removing the server while editing keys dismisses the sheet and shows the removed page', async () => {
  const { page, store } = detail();
  page.keysSheetOpen = true;
  library(store, () => ({ marketplace: { mcp: [] } }));
  await page.loadAll();
  assert.equal(page.keysSheetOpen, false);
  assert.match(textOn(page), /Server removed/);
});

test('MCP check failures follow the open detail page language', () => {
  const stdio = { type: 'stdio', command: 'example' };
  const http = { type: 'http', url: 'https://example.org/mcp' };
  for (const [spec, check, en, zh] of [
    [stdio, { reason: 'command-not-found' }, 'Command not found: example', '找不到命令：example'],
    [stdio, { reason: 'exited', detail: 'code 1' }, /^Exited after start.*code 1/, /^启动后退出.*code 1/],
    [stdio, { reason: 'timeout', step: 'initialize', seconds: 5 }, 'No answer to initialize in 5 s', 'initialize 5 秒没有回答'],
    [http, { reason: 'http', status: 403 }, 'example.org returned HTTP 403', 'example.org 返回 HTTP 403'],
    [http, { reason: 'cannot-connect' }, 'Can’t connect to example.org', '连不上 example.org'],
    [stdio, { reason: 'missing-variable', detail: 'WORKSPACE' }, 'WORKSPACE is not set', '没设 WORKSPACE'],
    [http, { reason: 'future-failure', detail: 'DNS' }, /^Check failed.*DNS/, /^检查失败.*DNS/],
  ]) {
    const { page } = detail({ spec });
    page.check = protocol.parseMcpCheck({ state: 'error', ...check });
    for (const [language, expected] of [['en', en], ['zh-CN', zh]]) {
      page.strings = { language };
      const text = page.checkStatusText();
      if (typeof expected === 'string') assert.equal(text, expected);
      else assert.match(text, expected);
      assert.ok(!text.includes(check.reason));
    }
  }
});

test('missing MCP check parameters leave a readable message in both languages', () => {
  const { page } = detail({ spec: { type: 'stdio' } });
  for (const reason of ['command-not-found', 'exited', 'timeout', 'http', 'cannot-connect', 'missing-variable', 'future-failure']) {
    page.check = { state: 'error', reason };
    for (const language of ['en', 'zh-CN']) {
      page.strings = { language };
      const text = page.checkStatusText();
      assert.match(text, language === 'en' ? /[a-z]/i : /[一-龥]/);
      assert.ok(!text.includes(reason));
      assert.doesNotMatch(text, /{{|undefined|null|NaN|[（(]\s*[)）]|[:：]\s*$/);
    }
  }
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

test('an update check refreshes the server and each switch merges into a new read', async () => {
  const { page, store, server, writes } = detail({ agents: ['one', 'two'] });
  const current = { ...server.raw, spec: { type: 'stdio', command: 'second', vendor: true } };
  library(store, () => ({ marketplace: { mcp: [current] } }));
  await page.handleCheckUpdates();
  assert.equal(page.server.spec.command, 'second');
  assert.equal(page.editCommand, 'second');
  current.spec = { ...current.spec, command: 'third' };
  current.run = { idleMinutes: 17, extension: 42 };
  current.projects = { mode: 'only', paths: ['/work'], extra: true };
  current.future = 'kept';
  page.toggleServerOn(false);
  await settle();
  const saved = protocol.encodeMcpLibraryServerForPut(writes[0]);
  assert.equal(saved.on, false);
  assert.equal(saved.spec.command, 'third');
  assert.equal(saved.spec.vendor, true);
  assert.deepEqual(saved.run, current.run);
  assert.deepEqual(saved.projects, current.projects);
  assert.equal(saved.future, 'kept');
  current.toolsOff = ['other'];
  page.toggleTool('read', false);
  await settle();
  assert.deepEqual(writes.at(-1).toolsOff, ['other', 'read']);
  assert.equal(writes.at(-1).on, true);
  current.agents = ['one', 'two', 'three'];
  page.toggleAgent('two');
  await settle();
  assert.deepEqual(writes.at(-1).agents, ['one', 'three']);
  current.spec = { type: 'stdio', command: 'last' };
  page.hasTerminalTakeover = () => true;
  await page.toggleAlsoInTerminal(false);
  assert.equal(writes.at(-1).spec.command, 'last');
  assert.equal(writes.at(-1).terminal, false);
});

test('missing, unreadable and late MCP reads never write a cached entry', async () => {
  const { page, store, server, writes } = detail();
  for (const read of [() => ({}), () => { throw new Error('offline'); }]) {
    library(store, read);
    page.toggleServerOn(false);
    await settle();
    assert.equal(writes.length, 0);
    assert.match(page.errorText, /verify|save/i);
    assert.equal(page.server.on, true);
  }
  const late = Promise.withResolvers();
  library(store, () => late.promise);
  page.toggleServerOn(false);
  page.hostId = 'B';
  library(store, () => ({ marketplace: { mcp: [server.raw] } }));
  page.targetChanged();
  late.resolve({ marketplace: { mcp: [server.raw] } });
  await settle();
  assert.equal(writes.length, 0);
  library(store, () => ({ marketplace: { mcp: [] } }));
  page.toggleServerOn(false);
  await settle();
  assert.equal(writes.length, 0);
  assert.match(textOn(page), /Server removed/);
  page.toggleServerOn(false);
  await settle();
  assert.equal(writes.length, 0);
});

test('an update check confirming removal retires the old switches', async () => {
  const { page, store, writes } = detail();
  library(store, () => ({ marketplace: { mcp: [] } }));
  await page.handleCheckUpdates();
  assert.match(textOn(page), /Server removed/);
  page.toggleTool('read', false);
  await settle();
  assert.equal(writes.length, 0);
});

test('a local command and run settings are saved together and checked on readback', async () => {
  for (const dropped of [true, false]) {
    const { page, store, server, writes, messages } = detail({
      id: 'local-mcpb:echo', source: 'manual', run: { mode: 'all', startSeconds: 30 },
    });
    library(store, () => {
      const saved = writes.length ? protocol.encodeMcpLibraryServerForPut(writes[0]) : server.raw;
      if (dropped && writes.length) saved.run = server.raw.run;
      return { marketplace: { mcp: [saved] }, mcpKeyTargetVersions: { [server.id]: 'version' } };
    });
    page.editCommand = 'example --quiet';
    page.editRunMode = 'session';
    page.editStartSeconds = '60';
    page.saveSettingsForm();
    await settle();
    const wire = protocol.encodeMcpLibraryServerForPut(writes[0]);
    assert.equal(wire.source, 'manual');
    assert.deepEqual(wire.spec.args, ['--quiet']);
    assert.deepEqual(wire.run, { startSeconds: 60 });
    if (dropped) {
      assert.ok(page.errorText);
      assert.deepEqual(messages, []);
    } else {
      assert.equal(page.server.run.mode, 'session');
      assert.equal(page.server.run.startSeconds, 60);
      assert.equal(messages.length, 1);
    }
  }
});

test('a slow refresh updates clean fields and a conflicting command needs another Save', async () => {
  const { page, store, server, writes } = detail();
  const late = Promise.withResolvers();
  library(store, () => late.promise);
  const refresh = page.loadAll();
  page.tab = 'settings';
  const command = all(page, 'TextInput')[0].onChange[0];
  command('mine --test');
  const latest = { ...server.raw, spec: { type: 'stdio', command: 'theirs' }, run: { idleMinutes: 20 } };
  late.resolve({ marketplace: { mcp: [latest] } });
  await refresh;
  assert.equal(page.editCommand, 'mine --test');
  assert.equal(page.editIdleMinutes, '20');
  page.saveSettingsForm();
  await settle();
  assert.equal(writes.length, 0);
  assert.match(page.errorText, /changed/i);
  assert.equal(page.editCommand, 'mine --test');
  latest.run = { idleMinutes: 32, startSeconds: 44, mode: 'folder' };
  page.saveSettingsForm();
  await settle();
  assert.equal(writes.length, 1);
  assert.equal(writes[0].spec.command, 'mine');
  assert.deepEqual(writes[0].spec.args, ['--test']);
  assert.deepEqual(writes[0].run, latest.run);
  assert.equal(page.editRunMode, 'folder');
});

test('input typed during an MCP save stays dirty and saved fields follow the next refresh', async () => {
  const { page, store, server, writes } = detail({ spec: { type: 'http', url: 'https://example.org/a' } });
  const late = Promise.withResolvers();
  store.putMcpLibraryServers = async (_host, [updated]) => { writes.push(updated); await late.promise; };
  page.tab = 'settings';
  const [url, idle, start] = all(page, 'TextInput').map(field => field.onChange[0]);
  url('https://example.org/b');
  idle('25');
  page.saveSettingsForm();
  await settle();
  url('https://example.org/c');
  start('75');
  late.resolve();
  await settle();
  assert.equal(writes[0].spec.url, 'https://example.org/b');
  const next = { ...server.raw, spec: { type: 'http', url: 'https://example.org/b' }, run: { idleMinutes: 30 } };
  library(store, () => ({ marketplace: { mcp: [next] } }));
  await page.loadAll();
  assert.equal(page.editUrl, 'https://example.org/c');
  assert.equal(page.editIdleMinutes, '30');
  assert.equal(page.editStartSeconds, '75');
  page.saveSettingsForm();
  await settle();
  assert.equal(writes.at(-1).spec.url, 'https://example.org/c');
  assert.equal(writes.at(-1).run.startSeconds, 75);
});

test('MCP checks compare prerelease numbers, names and release versions in both directions', async () => {
  for (const [older, newer] of [
    ['1.0.0-rc.2', '1.0.0-rc.10'], ['1.0.0-beta', '1.0.0-rc'],
    ['1.0.0-rc.1', '1.0.0'], ['1.0.0-1', '1.0.0-alpha'],
    ['1.0.0-rc', '1.0.0-rc.1'], ['1.0.0-rc.9007199254740992', '1.0.0-rc.9007199254740993'],
  ]) {
    for (const [version, latest, upgrade] of [[older, newer, true], [newer, older, false]]) {
      const { page, store, server, messages } = detail({ source: 'registry', version });
      store.requestHost = async (_host, method) => method === 'settings.get'
        ? { marketplace: { mcp: [server.raw] } }
        : { items: [{ id: server.id, title: 'Example', version: latest }] };
      await page.handleCheckUpdates();
      assert.equal(messages.at(-1), upgrade ? 'Update available: v' + latest : 'Already up to date');
    }
  }
  assert.equal(kit.compareMarketplaceVersions('v1.0.0-rc.1+build.2', '1.0.0-rc.1+other'), 0);
  assert.equal(kit.compareMarketplaceVersions('1.0.0+build-1', '1.0.0'), 0);
});

test('editing a different field during Save still compares with the value the user saw', async () => {
  const { page, store, server, writes } = detail();
  const read = Promise.withResolvers();
  library(store, () => read.promise);
  page.editIdleMinutes = '25';
  page.saveSettingsForm();
  page.editCommand = 'typed-during-save';
  const latest = { ...server.raw, spec: { type: 'stdio', command: 'new-on-computer' } };
  read.resolve({ marketplace: { mcp: [latest] } });
  await settle();
  assert.equal(writes.length, 1);
  assert.equal(writes[0].spec.command, 'new-on-computer');
  assert.equal(page.editCommand, 'typed-during-save');
  latest.run = writes[0].run;
  page.saveSettingsForm();
  await settle();
  assert.equal(writes.length, 1);
  assert.match(page.errorText, /changed/i);
  assert.equal(page.editCommand, 'typed-during-save');
});

test('MCP calls can read the last thirty days while keeping the tool and failure filters', async () => {
  const { page, store } = detail();
  page.tab = 'calls';
  page.callsQuery = 'search';
  page.callsFailedOnly = true;
  const reads = [];
  store.fetchMcpCalls = async (...args) => { reads.push(args); return []; };
  const before = Date.now();
  controls(page).find(c => c.label === '30d').press();
  await settle();
  const span = 30 * 86400000;
  assert.equal(reads.length, 1);
  assert.deepEqual(reads[0].slice(0, 3), ['A', 'test', true]);
  assert.equal(reads[0][4], 'search');
  assert.ok(reads[0][3] >= before - span && reads[0][3] <= Date.now() - span);
});

test('MCP call history groups days and counts failures even without error text', async () => {
  const { page, store } = detail();
  const now = new Date(2026, 5, 2, 12).getTime();
  store.fetchMcpCalls = async () => [
    { at: now - 86400000, tool: 'older', result: 'ok', ms: 1 },
    { at: now, tool: 'recent', result: 'refused', agentId: 'one', ms: 2 },
    { at: now - 5000, tool: 'second', result: 'tool-error', app: 'Editor', error: 'Stopped', ms: 3 },
  ];
  page.tab = 'calls';
  await page.loadCalls();
  const words = textOn(page);
  assert.match(words, /Failed.*2.*recent.*First agent.*second.*Editor.*Stopped.*older/);
  assert.equal(words.split(new Date(now).toLocaleDateString()).length, 2);
  assert.ok(words.includes(new Date(now - 86400000).toLocaleDateString()));
});

test('only command servers offer a process log', () => {
  const { page } = detail();
  const hasLogs = () => controls(page).some(c => c.label === 'Server logs');
  assert.ok(hasLogs());
  page.tab = 'logs';
  page.displayServer(detail({ spec: { type: 'http', url: 'https://example.test' } }).server);
  assert.ok(!hasLogs());
  assert.equal(page.tab, 'overview');
});

test('the sixth tool opens the searchable MCP tools list', () => {
  const { page } = detail();
  page.insight = { tools: Array.from({ length: 6 }, (_, n) => ({ name: 'Tool' + n, summary: '' })) };
  assert.match(textOn(page), /Tool4/);
  assert.doesNotMatch(textOn(page), /Tool5/);
  const more = page.mks().installedShowMoreTools.replace('{n}', '1');
  controls(page).find(c => c.label === more).press();
  assert.equal(page.tab, 'tools');
  assert.match(textOn(page), /Tool5/);
  all(page, 'TextInput')[0].onChange[0]('Tool5');
  assert.doesNotMatch(textOn(page), /Tool4/);
});

test('MCP agent costs distinguish full tools, names and the gateway', () => {
  const { page } = detail();
  page.insight = { tools: [], agents: [
    { agentId: 'one', tokens: 320, carry: 'full' },
    { agentId: 'two', tokens: 26, carry: 'names' },
    { agentId: 'three', tokens: 999, carry: 'gateway' },
  ] };
  const words = textOn(page);
  assert.match(words, /First agent.*320 tok.*two.*Names only.*26 tok.*three.*Gateway/);
  assert.doesNotMatch(words, /999/);
});

test('MCP instances stop only the displayed running process on the original connection', async () => {
  const { page, store } = detail();
  const running = { id: 'p1', folder: 'Working', running: true, startedAt: 1000, lastCallAt: 2000, stopsAt: 5000 };
  const stopped = { id: 'p2', folder: 'Finished', running: false };
  let generation = 1;
  store.hostConnectionGeneration = () => generation;
  let allowed = true;
  store.hostWriteGuard = host => () => allowed && host === 'A';
  store.fetchMcpInstances = async () => [running, stopped];
  await page.loadAll();
  assert.match(textOn(page), /Working.*Started.*Last call.*Stops/);
  assert.doesNotMatch(textOn(page), /Finished/);
  const stale = controls(page).find(c => c.label === 'Stop').press;
  generation++;
  stale();
  await settle();
  await page.loadAll();
  const writes = [];
  const pending = Promise.withResolvers();
  store.requestHost = (...args) => { writes.push(args); return pending.promise; };
  store.fetchMcpInstances = async () => writes.length === 0 ? [running, stopped] : [stopped];
  const stop = controls(page).find(c => c.label === 'Stop').press;
  allowed = false;
  stop();
  assert.equal(writes.length, 0);
  allowed = true;
  stop();
  stop();
  await settle();
  assert.equal(writes.length, 1);
  assert.deepEqual(writes[0].slice(0, 3), ['A', 'market.mcpStop', { serverId: 'test', instance: 'p1', startedAt: 1000 }]);
  assert.equal(writes[0][5], 'noReplay');
  allowed = false;
  assert.equal(writes[0][4](), false);
  allowed = true;
  pending.resolve({});
  await settle();
  assert.ok(!controls(page).some(c => c.label === 'Stop'));
  assert.match(textOn(page), /No running instances/);
});

test('MCP shortcuts reuse the overview switches, access controls and uninstall confirmation', async () => {
  const { page, writes } = detail();
  const menu = () => controls(page).map(c => c.label);
  const ms = page.mks();
  const press = label => controls(page).find(c => c.label === label).press();
  assert.ok(menu().indexOf(ms.mcpCheckConnection) < menu().indexOf(ms.installedCheckUpdates));
  press('Turn off');
  await settle();
  assert.equal(writes.length, 1);
  assert.equal(writes[0].on, false);
  assert.ok(menu().includes('Turn on'));
  press(ms.installSheetWhoCanUse);
  assert.equal(page.tab, 'agents');
  assert.match(textOn(page), /All agents/);
  press(ms.installedUninstall);
  assert.equal(page.uninstallConfirmOpen, true);
  assert.equal(writes.length, 1);
});

test('MCP project scope shows only the owner’s projects and preserves unlisted paths', () => {
  const { page, store, writes } = detail();
  store.projectsForHost = host => {
    assert.equal(host, 'A');
    return [{ path: '/work/alpha', name: 'Alpha' }, { path: '/work/beta', name: 'Beta' }];
  };
  const expand = () => controls(page).find(c => c.label.includes('Projects')).press();
  assert.match(textOn(page), /Projects.*All projects/);
  expand();
  assert.match(textOn(page), /Alpha.*\/work\/alpha.*Beta.*\/work\/beta/);
  for (const mode of ['only', 'except']) {
    page.tab = mode === 'only' ? 'agents' : 'overview';
    page.displayServer(detail({ projects: { mode, paths: ['/work/beta', '/unlisted'] } }).server);
    const words = textOn(page);
    assert.match(words, mode === 'only' ? /Only selected projects/ : /All except selected projects/);
    assert.match(words, /Beta.*\/work\/beta.*\/unlisted/);
    assert.doesNotMatch(words, /Alpha/);
  }
  page.strings = { language: 'zh-CN' };
  assert.match(textOn(page), /适用项目.*除所选项目外全部.*请在电脑上/);
  assert.deepEqual(writes, []);
});

test('an empty MCP project selection and unreadable scope are distinct from all projects', () => {
  const { page, store } = detail({ projects: { mode: 'only', paths: [] } });
  store.projectsForHost = () => [];
  controls(page).find(c => c.label.includes('Projects')).press();
  assert.match(textOn(page), /Only selected projects.*No projects selected/);
  for (const projects of [{ mode: 'other', paths: [] }, { mode: 'only' }, { mode: 'except', paths: [2] }]) {
    page.displayServer(detail({ projects }).server);
    assert.doesNotMatch(textOn(page), /All projects|No projects selected/);
    assert.match(textOn(page), /Couldn’t read project scope/);
  }
  page.alive = false;
  page.targetChanged();
  page.displayServer(detail().server);
  assert.doesNotMatch(textOn(page), /No projects on this computer/);
});

test('MCP history and running processes open only sessions still known on the owning computer', async () => {
  const { page, store } = detail();
  const opened = [];
  const sessions = new Map(['A/a', 'B/a', 'B/b'].map(id => [id, { id, hostId: id[0], title: 'Review on ' + id }]));
  store.findSession = id => sessions.get(id);
  page.onOpenSession = id => opened.push(id);
  const row = { id: 'p', sessionId: 'a', sharing: 'session', folder: 'Work', running: true };
  store.fetchMcpInstances = async () => [row, { ...row, id: 'q', sessionId: 'b' }];
  const call = { serverId: 'test', sessionId: 'a', at: 100, tool: 'run', ms: 2, result: 'error', error: 'Unavailable' };
  store.fetchMcpCalls = async () => [
    call, { ...call, sessionId: 'b' }, { ...call, sessionId: 'B/a' },
    { ...call, sessionId: undefined, app: 'Terminal' }, { ...call, serverId: 'other', tool: 'unrelated' },
  ];
  await page.loadAll();
  const links = () => controls(page).filter(c => c.label.includes('Review on '));
  assert.equal(links().length, 1);
  const instance = links()[0].press;
  instance();
  assert.deepEqual(opened, ['A/a']);
  page.tab = 'calls';
  await page.loadCalls();
  assert.match(textOn(page), /Review on A\/a.*A session.*Terminal/);
  assert.doesNotMatch(textOn(page), /Review on B|unrelated/);
  const source = links().find(c => !c.label.includes('Unavailable')).press;
  source();
  controls(page).find(c => c.label.includes('Unavailable')).press();
  const errorLink = controls(page).find(c => c.label === 'Open in session').press;
  errorLink();
  assert.deepEqual(opened, ['A/a', 'A/a', 'A/a']);
  sessions.delete('A/a');
  source();
  assert.equal(links().length, 0);
  page.hostId = 'B';
  page.targetChanged();
  await settle();
  source();
  instance();
  errorLink();
  assert.equal(opened.length, 3);
});

test('a conflicting MCP save only acknowledges the fields it submitted', async () => {
  const { page, store, server, writes } = detail();
  const read = Promise.withResolvers();
  library(store, () => read.promise);
  page.editIdleMinutes = '25';
  page.saveSettingsForm();
  page.editCommand = 'draft';
  const latest = { ...server.raw, spec: { type: 'stdio', command: 'updated' }, run: { idleMinutes: 20 } };
  read.resolve({ marketplace: { mcp: [latest] } });
  await settle();
  assert.equal(writes.length, 0);
  assert.match(page.errorText, /changed/i);
  assert.equal(page.editCommand, 'draft');
  assert.equal(page.editIdleMinutes, '25');
  page.saveSettingsForm();
  await settle();
  assert.equal(writes.length, 0);
  assert.match(page.errorText, /changed/i);
  page.saveSettingsForm();
  await settle();
  assert.equal(writes.length, 1);
  assert.equal(writes[0].spec.command, 'draft');
  assert.equal(writes[0].run.idleMinutes, 25);
});

test('MCP stop refreshes the instance and leaves a new process with the same id running', async () => {
  const { page, store } = detail();
  const instance = { id: 'i1', folder: 'Project', running: true, startedAt: 1000 };
  store.hostWriteGuard = () => () => true;
  store.fetchMcpInstances = async () => [instance];
  await page.loadAll();
  const writes = [];
  store.requestHost = async (...args) => { writes.push(args); };
  store.fetchMcpInstances = async () => [{ ...instance, startedAt: 2000 }];
  await page.stopInstance(page.instances[0]);
  assert.equal(writes.length, 0);
  assert.equal(page.instances[0].startedAt, 2000);
  assert.equal(page.stopping, false);
});

test('MCP stop rechecks the connection and permission after reading the process', async () => {
  for (const change of ['connection', 'permission', 'removed', 'failed']) {
    const { page, store } = detail();
    const instance = { id: 'i1', folder: 'Project', running: true, startedAt: 1000 };
    let allowed = true;
    let generation = 1;
    store.hostWriteGuard = () => () => allowed;
    store.hostConnectionGeneration = () => generation;
    store.fetchMcpInstances = async () => [instance];
    await page.loadAll();
    const writes = [];
    store.requestHost = async (...args) => { writes.push(args); };
    const read = Promise.withResolvers();
    store.fetchMcpInstances = () => read.promise;
    const pending = page.stopInstance(page.instances[0]);
    if (change === 'connection') generation++;
    if (change === 'permission') allowed = false;
    if (change === 'failed') read.reject(new Error('offline'));
    else read.resolve(change === 'removed' ? [] : [instance]);
    await pending;
    assert.equal(writes.length, 0, change);
    assert.equal(page.stopping, false);
  }
});

test('MCP key edits keep the target shown when the sheet opened and refresh after refusal', async () => {
  const { McpKeysSheet } = load('components/McpImportSheet.ets', {
    ...kit, ...protocol, ...market, friendlyErrorWords, HostCallError,
    ...load('theme/McpStrings.ets'), scaledFont: n => n, yuyuUiCopy,
  });
  const from = (url, version) => protocol.mcpInstallServers({
    marketplace: { mcp: [{ id: 'test', name: 'Example', spec: { type: 'http', url,
      headers: [{ name: 'Authorization', input: true }] } }] },
    ...(version ? { mcpKeyTargetVersions: { test: version } } : {}),
  })[0];
  const before = from('https://first.example/mcp', 'a'.repeat(64));
  const after = from('https://second.example/mcp?hidden=1', 'b'.repeat(64));
  const sent = [];
  let saved = 0, refreshed = 0, closed = 0;
  const requestHost = async (host, method, params) => {
    sent.push([host, method, params.patch.serverId, params.expectedTargetVersion]);
    if (params.expectedTargetVersion === 'a'.repeat(64)) {
      throw new HostCallError('invalid_params', 'Server changed. Check it again.');
    }
  };
  const store = {
    requestHost, hostPairingKey: () => 'first', hostWriteGuard: () => () => true,
    setMcpKeys: (host, id, values) => requestHost(host, 'marketplace.setKeys',
      protocol.buildMarketplaceSetKeysParams(id, values)),
  };
  const openKeys = server => {
    const sheet = Object.assign(new McpKeysSheet.struct(), {
      store, hostId: 'A', server, lang: 'en', palette: {}, onSaved: () => saved++, onClose: () => closed++,
      onRefresh: () => { refreshed++; sheet.server = after; },
    });
    sheet.aboutToAppear();
    sheet.fields[0].value = 'fixture';
    return sheet;
  };
  const sheet = openKeys(before);
  await sheet.saveKeys();
  const clear = openKeys(before);
  clear.server = after;
  await clear.clearKey('Authorization');
  assert.deepEqual(sent, Array(2).fill(['A', 'marketplace.setKeys', 'test', 'a'.repeat(64)]));
  assert.equal(saved, 0);
  assert.equal(closed, 0);
  assert.equal(sheet.fields[0].value === 'fixture', true);
  assert.match(textOn(sheet), /https:\/\/second\.example/);
  assert.doesNotMatch(textOn(sheet), /hidden/);
  assert.equal(controls(sheet).some(c => c.label === 'Save'), false);
  assert.equal(refreshed, 2);
  assert.equal('keyTargetVersion' in protocol.encodeMcpLibraryServerForPut(before), false);
  assert.equal('keyTargetVersion' in before.raw, false);

  const review = controls(sheet).find(c => c.label === "I've checked");
  assert.ok(review);
  sheet.server = from('https://third.example', 'c'.repeat(64));
  review.press();
  assert.equal(controls(sheet).some(c => c.label === 'Save'), false);
  sheet.server.spec.headers[0].name = 'Another';
  assert.equal(controls(sheet).some(c => c.label === "I've checked"), false);
  sheet.server = from('https://private@example.org', 'd'.repeat(64));
  assert.equal(controls(sheet).some(c => c.label === "I've checked"), false);
  assert.doesNotMatch(textOn(sheet), /private/);
  sheet.server = after;
  controls(sheet).find(c => c.label === "I've checked").press();
  await settle();
  assert.equal(sent.length, 2);
  assert.equal(sheet.fields[0].value === 'fixture', true);
  controls(sheet).find(c => c.label === 'Save').press();
  await settle();
  assert.equal(closed, 1);
  await openKeys(from('https://legacy.example/mcp')).saveKeys();
  assert.deepEqual(sent.slice(2).map(x => x[3]), ['b'.repeat(64), undefined]);
  assert.equal(saved, 2);
  const moved = openKeys(before);
  moved.hostId = 'B';
  await moved.saveKeys();
  assert.equal(sent.length, 4);
  assert.equal(saved, 2);
  assert.deepEqual(protocol.buildMarketplaceSetKeysParams('test', {}), { patch: { serverId: 'test', values: {} } });
});

for (const type of ['http', 'stdio']) {
  test('MCP ' + type + ' drafts can be reviewed on the computer when the new destination is hidden', async () => {
    const { McpKeysSheet } = load('components/McpImportSheet.ets', {
      ...kit, ...protocol, ...market, friendlyErrorWords, HostCallError,
      ...load('theme/McpStrings.ets'), scaledFont: n => n, yuyuUiCopy,
    });
    const inputs = [{ name: 'TOKEN', input: true, secret: true }, { name: 'HOST', input: true }];
    const spec = type === 'http'
      ? { type, url: 'https://same.example/mcp?hidden=1', headers: inputs }
      : { type, command: 'C:\\Program Files\\工具\\server.exe', args: ['--hidden'], env: inputs };
    const server = version => protocol.mcpInstallServers({
      marketplace: { mcp: [{ id: 'test', name: 'Example', spec }] },
      mcpKeyTargetVersions: { test: version.repeat(64) },
    })[0];
    const sent = [];
    let pairing = 'original';
    const store = {
      hostPairingKey: () => pairing, hostWriteGuard: () => () => true,
      async requestHost(host, method, params) {
        sent.push([params.expectedTargetVersion, params.patch.values.TOKEN === 'sample']);
        if (sent.length === 1) throw new HostCallError('invalid_params', 'Changed');
      },
    };
    const sheet = Object.assign(new McpKeysSheet.struct(), {
      store, hostId: 'A', server: server('a'), lang: 'en', palette: {},
      onRefresh: () => { sheet.server = server('b'); },
    });
    sheet.aboutToAppear();
    sheet.fields[0].value = 'sample';
    await sheet.saveKeys();
    assert.match(textOn(sheet), /Check it on your computer/);
    assert.doesNotMatch(textOn(sheet), /hidden|Program Files|工具|server\.exe/);
    const review = controls(sheet).find(c => c.label === "I've checked");
    assert.ok(review);
    pairing = 'changed';
    review.press();
    assert.equal(controls(sheet).some(c => c.label === 'Save'), false);
    pairing = 'original';
    review.press();
    await settle();
    assert.equal(sent.length, 1);
    controls(sheet).find(c => c.label === 'Save').press();
    await settle();
    assert.deepEqual(sent, [['a'.repeat(64), true], ['b'.repeat(64), true]]);
  });
}

test('MCP details use the saved address and its key target version together', async () => {
  const { page, store, server, writes } = detail({ spec: { type: 'http', url: 'https://first.example' } });
  library(store, () => ({
    marketplace: { mcp: [writes.length ? protocol.encodeMcpLibraryServerForPut(writes[0]) : server.raw] },
    mcpKeyTargetVersions: { test: (writes.length ? 'b' : 'a').repeat(64) },
  }));
  await page.loadAll();
  page.editUrl = 'https://second.example';
  page.saveSettingsForm();
  await settle();
  assert.equal(page.server.spec.url, 'https://second.example');
  assert.equal(page.server.keyTargetVersion, 'b'.repeat(64));
});

test('a local MCP with missing or unreadable keys is never ready after reopening', async () => {
  const { page, store, server } = detail({ id: 'local-mcpb:echo', source: 'manual',
    spec: { type: 'stdio', command: 'example', env: [{ name: 'KEY', input: true, required: true }] } });
  await page.loadAll();
  assert.equal(page.summaryStatusLabel(page.server), page.mks().installedStatusNeedsSetup);
  store.fetchMcpKeys = async () => ({ [server.id]: ['KEY'] });
  await page.refreshKeys();
  assert.equal(page.summaryStatusLabel(page.server), page.mks().installedStatusReady);
  store.fetchMcpKeys = async () => { throw new Error('offline'); };
  await page.refreshKeys();
  assert.equal(page.summaryStatusLabel(page.server), 'Not checked yet');
});
