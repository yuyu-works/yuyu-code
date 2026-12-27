import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { all, controls, load, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import * as market from '../main/ets/state/MarketplaceProtocol.ts';
import * as copy from '../main/ets/yuyu/YuyuMarketText.ts';
import { yuyuUiCopy } from '../main/ets/yuyu/YuyuUiCopy.ts';

const { SearchMarketplace } = load('pages/SearchMarketplace.ets', {
  ...kit, ...market, ...copy, ...load('theme/MarketplaceStrings.ets'), yuyuUiCopy,
  themeStore: { initialize() {}, installed: [], activeTheme: () => null, selectedId: 'other', selectedName: 'Cloud' },
  emptyInstanceSnapshot: () => ({ policy: { allowPublicMarketplace: true } }),
  providersThemesStrings: () => ({ themeBuiltinName: 'Default' }),
  kettuThemePreview: () => ({}), scaledFont: n => n, DARK_PALETTE: { app: 'dark' },
});

function shelf(build = 'InstalledSpaceBody') {
  const page = Object.assign(new SearchMarketplace.struct(), {
    store: { hosts: [{ id: 'A', name: 'Work', connection: 'direct' }], hostPlugins: () => [] },
    hostId: 'A', activeHostId: 'A', palette: {}, strings: { language: 'en' },
    installedLoading: false, discoverLoading: false, installedSummary: kit.buildInstalledSummary({}),
  });
  page.build = page[build];
  return page;
}

test('installed search counts only visible tools and matching native plugins', () => {
  const page = shelf();
  const ms = page.ms();
  page.agentOwnPlugins = [{ id: 'Weather', harness: 'Agent', scope: 'local', version: null }];
  page.installedQuery = '  WEATHER ';
  assert.equal(page.installedCountForCategory('plugin'), 1);
  assert.equal(page.installedCountForCategory('all'), 1);
  assert.ok(textOn(page).includes('Weather'));
  assert.ok(!textOn(page).includes(ms.installedBuiltInTitle));
  assert.ok(!textOn(page).includes('Cloud'));
  page.installedQuery = ms.installedBuiltInTitle;
  assert.equal(page.installedCountForCategory('mcp'), 1);
  assert.ok(textOn(page).includes(ms.installedBuiltInTitle));
  assert.ok(!textOn(page).includes(ms.installedNoMatches));
  assert.ok(!textOn(page).includes('Weather'));
  page.installedQuery = 'no-match';
  assert.ok(textOn(page).includes(ms.installedNoMatches));
  assert.ok(!textOn(page).includes(ms.installedBuiltInTitle));
});

test('installed tools follow MCP servers before skills and workflows', () => {
  const page = shelf();
  page.installedSummary.items = ['skill', 'plugin', 'mcp', 'workflow'].map(kind => ({
    id: kind, kind, name: 'Sample ' + kind, enabled: true, status: 'ready',
  }));
  const words = textOn(page);
  const positions = ['Sample plugin', 'Sample mcp', page.ms().installedBuiltInTitle, 'Sample skill',
    'Sample workflow', 'Cloud'].map(name => words.indexOf(name));
  assert.ok(positions.every((at, i) => at >= 0 && (!i || at > positions[i - 1])), words);
});

test('Discover offers the same host additions and disables them offline', () => {
  const page = shelf('TopBar');
  const ms = page.ms();
  for (const [label, key] of [[ms.installedAddMcp, 'addMcpOpen'], [ms.installedAddGitHub, 'addGitHubOpen'],
    [ms.installedAddFolder.replace('{host}', 'Work'), 'addFolderOpen'], [ms.installedAddImport, 'importAllOpen']]) {
    controls(page).find(c => c.label === label).press();
    assert.equal(page[key], true);
    page[key] = false;
  }
  page.store.hosts[0].connection = 'offline';
  assert.ok(!controls(page).some(c => c.label === ms.installedAddMcp));
  page.primarySpace = 'installed';
  assert.ok(controls(page).some(c => c.label === ms.themeImportAction));
  assert.ok(!controls(page).some(c => c.label === ms.installedAddMcp));
});

test('manual additions from a search offer address, repository and directory', () => {
  const page = shelf('DiscoverSpaceBody');
  page.query = 'missing';
  const ms = page.ms();
  for (const [label, key] of [[ms.installedAddMcp, 'addMcpOpen'], [ms.installedAddGitHub, 'addGitHubOpen'],
    [ms.installedAddFolder.replace('{host}', 'Work'), 'addFolderOpen']]) {
    controls(page).find(c => c.label === label).press();
    assert.equal(page[key], true);
    page[key] = false;
  }
  assert.ok(!controls(page).some(c => c.label === ms.installedAddImport));
});

test('each pull indicator has its own two-way binding separate from load progress', () => {
  for (const [file, keys] of [
    ['PluginPanelPage', ['refreshing']], ['MarketplaceYouPage', ['refreshing']],
    ['SearchMarketplace', ['refreshingDiscover', 'refreshingInstalled']],
  ]) {
    const source = readFileSync(new URL('../main/ets/pages/' + file + '.ets', import.meta.url), 'utf8');
    const fields = [...source.matchAll(/Refresh\(\{\s*refreshing:\s*\$\$this\.(\w+)/g)].map(m => m[1]);
    assert.deepEqual(fields, keys, file);
  }
});

test('pulling a busy or locked shelf stops only its own indicator', async () => {
  const page = shelf('DiscoverSpaceBody');
  const { promise, resolve } = Promise.withResolvers();
  let reads = 0;
  page.loadDiscover = () => promise;
  page.retryInstalled = () => reads++;
  page.refreshingDiscover = true;
  all(page, 'Refresh')[0].onRefreshing[0]();
  page.build = page.InstalledSpaceBody;
  const pull = all(page, 'Refresh')[0].onRefreshing[0];
  page.refreshingInstalled = true;
  pull();
  assert.equal(page.refreshingInstalled, false);
  assert.equal(page.refreshingDiscover, true);
  assert.equal(page.refreshingSpace, 'discover');
  resolve();
  await new Promise(done => setImmediate(done));
  assert.equal(page.refreshingDiscover, false);
  page.locked = true;
  page.refreshingInstalled = true;
  pull();
  assert.equal(page.refreshingInstalled, false);
  assert.equal(reads, 0);
});

test('pulling either shelf refreshes its data without changing the search', async () => {
  for (const build of ['DiscoverSpaceBody', 'InstalledSpaceBody']) {
    const page = shelf(build);
    page.query = 'find';
    page.installedQuery = 'kept';
    const calls = [];
    page.loadDiscover = async () => calls.push('browse');
    page.loadInstalled = async () => calls.push('installed');
    page.scheduleRemoteSearch = q => calls.push(q);
    all(page, 'Refresh')[0].onRefreshing[0]();
    await new Promise(resolve => setImmediate(resolve));
    assert.ok(calls.includes(build === 'DiscoverSpaceBody' ? 'find' : 'installed'));
    assert.equal(page.query, 'find');
    assert.equal(page.installedQuery, 'kept');
  }
});

function importServers(mcpRows) {
  const parts = { ...kit, ...copy, ...load('theme/McpStrings.ets'), ...load('theme/MarketplaceStrings.ets'),
    scaledFont: n => n, DARK_PALETTE: {}, yuyuUiCopy };
  const { McpImportSheet } = load('components/McpImportSheet.ets', parts);
  const { MarketplaceImportAllSheet } = load('components/MarketplaceAddSheets.ets', { ...parts, McpImportSheet });
  const calls = [];
  const page = open(MarketplaceImportAllSheet, {
    store: { importMcp: async (...args) => calls.push(args), hostWriteGuard: () => () => true, showToast() {} },
    hostId: 'A', hostName: 'Work', mcpRows, strings: { language: 'en' }, palette: {},
  });
  const press = label => controls(page).find(c => c.label.includes(label)).press();
  return { page, calls, press };
}

function server(id) {
  return { id, name: id, existing: [], spec: { type: 'stdio', command: 'example', args: [] },
    differentKeys: [], sources: [{ id: 'a', app: 'First' }, { id: 'b', app: 'Second' }] };
}

test('customizing an import keeps unchecked servers out of the request', () => {
  const { page, calls, press } = importServers([server('docs'), server('private')]);
  press('private');
  assert.equal(page.totalSelected(), 1);
  press('Customize');
  press('Second');
  press('Import selected');
  assert.deepEqual(calls, [['A', [{ id: 'docs', name: 'docs', sourceId: 'b', agents: 'all', another: undefined }]]]);
});

test('custom import uses the selected MCP source and edited server name', () => {
  const { page, calls, press } = importServers([{ ...server('one'), name: 'local' }]);
  press('Customize');
  press('Second');
  all(page, 'TextInput')[0].onChange[0]('renamed');
  assert.deepEqual(calls, []);
  controls(page).find(c => c.label.startsWith('Import selected')).press();
  assert.deepEqual(calls, [['A', [{ id: 'one', name: 'renamed', sourceId: 'b', agents: 'all', another: undefined }]]]);
});

test('a restricted marketplace opens Installed without running a public search or redirecting links', () => {
  const page = shelf();
  const searches = [];
  page.initialQuery = 'sample';
  page.store.onHostEvent = () => () => {};
  page.reloadAllSpaces = async () => {};
  page.scheduleRemoteSearch = query => searches.push(query);
  page.instanceState.policy.allowPublicMarketplace = false;
  page.aboutToAppear();
  assert.equal(page.primarySpace, 'installed');
  assert.deepEqual(searches, []);
  page.primarySpace = 'discover';
  page.linkContextChanged();
  assert.equal(page.primarySpace, 'installed');
  page.initialAddress = '@owner/listing';
  page.aboutToAppear();
  assert.equal(page.primarySpace, 'discover');
  assert.equal(page.pendingAddress, page.initialAddress);
  assert.deepEqual(searches, []);
});

test('the publisher page stops the indicator on skipped and completed pulls', async () => {
  const { MarketplaceYouPage } = load('pages/MarketplaceYouPage.ets', {
    ...kit, ...copy, ...load('theme/MarketplaceStrings.ets'), scaledFont: n => n, DARK_PALETTE: {},
  });
  let reads = 0;
  const { promise, resolve } = Promise.withResolvers();
  const page = Object.assign(new MarketplaceYouPage.struct(), {
    palette: {}, strings: { language: 'en' }, publishingState: 'signedOut',
    onReload() { reads++; return promise; },
  });
  const pull = all(page, 'Refresh')[0].onRefreshing[0];
  page.loading = true;
  page.refreshing = true;
  pull();
  assert.equal(page.refreshing, false);
  assert.equal(page.loading, true);
  page.loading = false;
  page.refreshing = true;
  pull();
  await new Promise(done => setImmediate(done));
  assert.equal(page.refreshing, true);
  resolve();
  await new Promise(done => setImmediate(done));
  assert.equal(page.refreshing, false);
  assert.equal(reads, 1);
});

test('installed attention puts MCP sign-in ahead of tools, plugins and workflows', () => {
  const page = shelf();
  page.installedSummary.items = [
    { kind: 'workflow', id: 'approve' }, { kind: 'plugin', id: 'setup' },
    { kind: 'mcp', id: 'tools' }, { kind: 'mcp', id: 'login', status: 'needs_sign_in' },
  ].map(item => ({ ...item, isProblem: true }));
  assert.deepEqual(page.problemItems().map(item => item.id), ['login', 'tools', 'setup', 'approve']);
  assert.equal(page.installedSummary.items[0].id, 'approve');
});

test('quick import skips servers with different keys and keeps ordinary servers selected', async () => {
  const { page, calls } = importServers([{ ...server('docs'), differentKeys: ['KEY'] }, server('other')]);
  await page.submitImportAll();
  assert.deepEqual(calls, [['A', [{ id: 'other', name: 'other', sourceId: 'a', agents: 'all', another: undefined }]]]);
});

test('different keys require a source even after checking a server in the custom sheet', () => {
  const { page, calls, press } = importServers([{ ...server('docs'), differentKeys: ['KEY'] }]);
  assert.match(textOn(page), /Keys differ/);
  assert.equal(page.canSubmit(), false);
  press('docs');
  assert.match(textOn(page), /Choose a source/);
  all(page, 'Stack').find(node => node.onClick).onClick[0]();
  assert.ok(!controls(page).some(c => c.label.startsWith('Import selected')));
  press('Second');
  press('Import selected');
  assert.deepEqual(calls, [['A', [{ id: 'docs', name: 'docs', sourceId: 'b', agents: 'all', another: undefined }]]]);
});

test('choosing a key source selects just that server and preserves legacy discoveries', () => {
  const legacy = server('older');
  delete legacy.differentKeys;
  const { page, calls, press } = importServers([{ ...server('docs'), differentKeys: ['KEY'] }, legacy]);
  assert.equal(page.totalSelected(), 1);
  press('older');
  press('Customize');
  assert.ok(!controls(page).some(c => c.label.startsWith('Import selected')));
  press('Second');
  press('Import selected');
  assert.deepEqual(calls, [['A', [{ id: 'docs', name: 'docs', sourceId: 'b', agents: 'all', another: undefined }]]]);
});

function projectServer() {
  const shared = { agentId: 'codex', name: 'docs', path: '/config/shared.json', keys: ['hidden-key'] };
  return {
    ...server('docs'), differentKeys: ['hidden-key'],
    spec: { type: 'http', url: 'https://example.invalid/hidden-path?key=hidden-query' },
    sources: [
      { ...shared, id: 'source-a', project: '/east/docs' },
      { ...shared, id: 'source-b', project: '/west/docs' },
    ],
  };
}

test('MCP import distinguishes projects sharing an agent, file, name and endpoint', () => {
  const { page, calls, press } = importServers([projectServer()]);
  press('Customize');
  assert.match(textOn(page), /codex.*east\/docs/);
  assert.match(textOn(page), /codex.*west\/docs/);
  assert.doesNotMatch(textOn(page), /hidden-|source-[ab]/);
  press('/east/docs');
  press('/west/docs');
  assert.deepEqual(calls, []);
  press('Import selected');
  assert.deepEqual(calls, [['A', [{ id: 'docs', name: 'docs', sourceId: 'source-b', agents: 'all', another: undefined }]]]);
});

test('MCP import refuses missing, duplicate or indistinguishable sources', () => {
  for (const change of [{ id: '' }, { id: ' ' }, { id: 'source-a' }, { project: '/east/docs' },
    { project: 'https://hidden-user@example.invalid' }]) {
    const row = projectServer();
    Object.assign(row.sources[1], change);
    const { page, calls, press } = importServers([row]);
    press('Customize');
    assert.doesNotMatch(textOn(page), /hidden-user/);
    all(page, 'Stack').find(node => node.onClick).onClick[0]();
    all(page, 'Text').filter(node => node.onClick).at(-1).onClick[0]();
    assert.ok(!controls(page).some(c => c.label.startsWith('Import selected')));
    all(page, 'Button').at(-1).onClick[0]();
    assert.deepEqual(calls, []);
  }
});

test('losing a chosen MCP source blocks the whole batch instead of using another project', () => {
  const row = { ...projectServer(), differentKeys: [] };
  const { page, calls, press } = importServers([server('other'), row]);
  press('Customize');
  const projects = controls(page).filter(c => c.label.startsWith('codex'));
  assert.equal(projects.length, 2);
  projects[1].press();
  const confirm = controls(page).find(c => c.label.startsWith('Import selected')).press;
  page.mcpRows = [server('other'), { ...row, sources: [row.sources[0]] }];
  assert.doesNotMatch(textOn(page), /west\/docs/);
  confirm();
  assert.deepEqual(calls, []);
});

test('MCP import checks the chosen project again on confirmation even with matching keys', () => {
  const row = { ...projectServer(), differentKeys: [] };
  const { page, calls, press } = importServers([row]);
  press('Customize');
  assert.ok(!controls(page).some(c => c.label.startsWith('Import selected')));
  press('/west/docs');
  const confirm = controls(page).find(c => c.label.startsWith('Import selected')).press;
  page.mcpRows = [{ ...row, sources: [row.sources[0], { ...row.sources[1], project: '/north/docs' }] }];
  assert.match(textOn(page), /north\/docs/);
  confirm();
  assert.deepEqual(calls, []);
  press('/north/docs');
  press('Import selected');
  assert.equal(calls[0][1][0].sourceId, 'source-b');
});

test('MCP source selection keeps command arguments and import errors private', async () => {
  const row = projectServer();
  row.spec = { type: 'stdio', command: 'example', args: ['--key', 'hidden-argument'] };
  const { page, press } = importServers([row]);
  page.store.importMcp = async () => { throw new Error('hidden-error'); };
  press('Customize');
  assert.doesNotMatch(textOn(page), /hidden-/);
  press('/west/docs');
  press('Import selected');
  await new Promise(resolve => setImmediate(resolve));
  assert.match(textOn(page), /Import failed/);
  assert.doesNotMatch(textOn(page), /hidden-/);
});
