import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as settle } from 'node:timers/promises';
import { HostResponseError, parseInspectedPluginPlan } from '../../../yuyu_kit/src/main/ets/index.ts';
import { HostCallError } from '../main/ets/state/HostSessions.ts';
import * as market from '../main/ets/state/PluginInstallBatch.ts';

const source = { kind: 'kettu', id: 'example' };
const contents = {
  name: 'test', version: '1', permissions: ['yuyu.pages'], script: null,
  skills: [], events: [], tools: [], servers: [], commands: [], views: [], mentions: [], roles: [],
  themes: [], templates: [], workflows: [], allows: [], channels: [{ title: 'same', id: 'one' }],
};
const plan = (token, changes = {}) => parseInspectedPluginPlan({
  source, contents, token, blocked: null, replaces: null, ...changes,
});

function setup(ids = 'ABC') {
  const installed = [], discarded = [], refreshed = [], inspected = [];
  const store = {
    hostWriteGuard: () => () => true,
    hosts: [...ids].map(id => ({ id, name: id, connection: 'direct' })),
    verifyPluginBatch: async () => undefined,
    refreshHostPlugins: async id => { refreshed.push(id); return []; },
    inspectPluginSource: async (id, kind, value) => {
      inspected.push([id, kind, value]);
      return plan(id + inspected.length);
    },
    discardInspectedPlugin: async (id, token) => { discarded.push([id, token]); },
    installInspectedPlugin: async (id, token) => {
      installed.push([id, token]);
      await store.refreshHostPlugins(id);
    },
  };
  const batch = new market.PluginInstallBatch(store, 'A', 'kettu', source.id);
  return { batch, installed, discarded, refreshed, inspected, store };
}

test('comparison retains the whole consent, including non-display fields, with single-host fallback', () => {
  const first = plan('a');
  assert.ok(first.consent);
  assert.notEqual(first.consent, plan('b', { contents: { ...contents, channels: [{ title: 'same', id: 'two' }] } }).consent);
  assert.equal(first.consent, plan('c', { contents: { version: '1', ...contents } }).consent);
  assert.equal(plan('old', { contents: { version: '1', name: 'test' } }).consent, null);
});

test('three computers use independent tokens, with one install per selection and no duplicate submit', async () => {
  const { batch, store, installed, refreshed, inspected } = setup('ABCDE');
  store.hosts[4].connection = 'offline';
  const refresh = store.refreshHostPlugins;
  store.refreshHostPlugins = async id => id === 'D' ? [{ source }] : refresh(id);
  const accepted = await batch.prepare();
  assert.deepEqual(batch.targets.map(t => [t.id, t.selected]), [['A', true], ['B', false], ['C', false]]);
  refreshed.length = 0;
  batch.toggle('B');
  batch.toggle('C');
  await Promise.all([batch.submit(accepted), batch.submit(accepted)]);
  assert.deepEqual(installed.sort(), [['A', 'A1'], ['B', 'B2'], ['C', 'C3']]);
  assert.deepEqual(inspected, [...'ABC'].map(id => [id, 'kettu', source.id]));
  assert.deepEqual([...new Set(refreshed)].sort(), [...'ABC']);
  assert.deepEqual(batch.targets.map(t => t.status), ['done', 'done', 'done']);
});

test('different versions, permissions, blocked packages, replacements and offline computers fail separately', async () => {
  const { batch, store, installed, discarded } = setup('ABCDEFGH');
  const accepted = await batch.prepare();
  for (const id of 'BCDEFGH') batch.toggle(id);
  const changes = {
    B: { contents: { ...contents, version: '2' } },
    C: { contents: { ...contents, permissions: ['yuyu.jobs.submit'] } },
    D: { blocked: 'blocked' }, E: { replaces: 'existing' },
  };
  store.hosts[5].connection = 'offline';
  store.inspectPluginSource = async id => {
    if (id === 'G') throw new HostCallError('forbidden', '');
    return plan(id, changes[id]);
  };
  await batch.submit(accepted);
  assert.deepEqual(batch.targets.map(t => t.status),
    ['done', 'changed', 'changed', 'blocked', 'replaces', 'offline', 'denied', 'done']);
  assert.deepEqual(installed, [['A', 'A1'], ['H', 'H']]);
  assert.deepEqual(discarded.sort(), [...'BCDE'].map(id => [id, id]));
  store.inspectPluginSource = async id => plan(id + 'new');
  await batch.submit(accepted);
  assert.deepEqual(installed.slice(2).sort(), [...'BCDEG'].map(id => [id, id + 'new']));
});

test('a late inspection after cancel goes back to its own computer, including on GitHub', async () => {
  const { store, discarded, installed } = setup();
  const git = { kind: 'github', url: 'https://github.com/example/example' };
  const batch = new market.PluginInstallBatch(store, 'A', git.kind, git.url);
  const pending = Promise.withResolvers();
  store.inspectPluginSource = async (id, kind, value) => {
    assert.deepEqual([kind, value], [git.kind, git.url]);
    return id === 'A' ? plan('a', { source: git }) : pending.promise;
  };
  const accepted = await batch.prepare();
  batch.toggle('B');
  const running = batch.submit(accepted);
  await settle();
  batch.cancel();
  pending.resolve(plan('b', { source: git }));
  await running;
  assert.deepEqual(discarded, [['B', 'b']]);
  assert.deepEqual(installed, [['A', 'a']]);
  const next = new market.PluginInstallBatch(store, 'C', git.kind, git.url);
  const loading = next.prepare();
  next.cancel();
  await loading;
  assert.deepEqual(discarded.at(-1), ['C', 'b']);
});

test('replacement needs consent and a failed install retries with a fresh, matching token', async () => {
  const { store, batch, installed, discarded } = setup();
  let attempt = 0;
  store.inspectPluginSource = async () => plan(String(++attempt), { replaces: 'existing' });
  const accepted = await batch.prepare();
  await batch.submit(accepted);
  assert.equal(installed.length, 0);
  batch.toggle('A');
  const install = store.installInspectedPlugin;
  store.installInspectedPlugin = async () => { throw new Error('rejected'); };
  await batch.submit(accepted);
  assert.equal(batch.targets[0].status, 'failed');
  assert.deepEqual(discarded, [['A', '1']]);
  store.installInspectedPlugin = install;
  await batch.submit(accepted);
  assert.deepEqual(installed, [['A', '2']]);
});

test('one verification covers selected computers and cancellation preserves the plan', async () => {
  const { store, batch, installed, discarded } = setup('AB');
  const accepted = await batch.prepare();
  batch.toggle('B');
  const prompts = [];
  store.verifyPluginBatch = async ids => {
    prompts.push(ids);
    if (prompts.length === 1) throw new Error('Verification required');
    return id => ids.includes(id);
  };
  await assert.rejects(batch.submit(accepted), /Verification required/);
  assert.deepEqual(installed, []);
  assert.deepEqual(discarded, []);
  assert.deepEqual(batch.targets.map(t => t.status), ['', '']);
  await batch.submit(accepted);
  assert.deepEqual(prompts, [['A', 'B'], ['A', 'B']]);
  assert.deepEqual(installed, [['A', 'A1'], ['B', 'B2']]);
});

test('folder workflows select YAML on the paired computer and add only the chosen file', async () => {
  const { load, controls, textOn } = await import('../../../yuyu_kit/src/test/ets-page.mjs');
  const kit = await import('../../../yuyu_kit/src/main/ets/index.ts');
  const { MarketplaceAddFolderSheet } = load('components/MarketplaceAddSheets.ets', {
    ...market, ...kit, HostCallError, ...load('theme/MarketplaceStrings.ets', kit), scaledFont: n => n, MONO_FONT_FAMILY: 'mono',
  });
  const { store } = setup();
  const added = [];
  const reads = [];
  let names = ['b.YML', 'a.yaml', 'other.txt', '../outside.yml'];
  const folder = 'C:\\flows';
  store.requestHost = async (host, method, params, _, current) => {
    assert.equal(host, 'A');
    assert.ok(current());
    if (method === 'fs.listDir') {
      assert.equal(params.path, folder);
      assert.equal(params.includeHidden, false);
      assert.equal(params.limit, 5000);
      return {
        path: folder,
        entries: [
          ...names.map(name => ({ name, path: folder + '\\' + name, kind: 'file' })),
          { name: 'dir.yml', path: folder + '\\dir.yml', kind: 'dir' },
        ],
        truncated: false,
      };
    }
    assert.equal(method, 'fs.read');
    assert.equal(params.asText, true);
    reads.push(params.path);
    return { kind: 'text', path: params.path, text: 'format: 2\n' };
  };
  store.showToast = () => {};
  store.addWorkflowFile = async (host, name, text, current) => {
    assert.ok(current());
    added.push([host, name, text]);
    return { name: 'Flow' };
  };
  const make = () => Object.assign(new MarketplaceAddFolderSheet.struct(), {
    hostId: 'A', folderPath: folder, store, windows: true, strings: { language: 'en' }, palette: {},
  });
  const page = make();
  controls(page).find(c => c.label.includes('Workflows')).press();
  await page.handleContinue();
  assert.match(textOn(page), /a.yaml.*b.YML/);
  assert.doesNotMatch(textOn(page), /outside.yml|dir.yml/);
  assert.deepEqual(reads, []);
  controls(page).find(c => c.label.includes('b.YML')).press();
  await Promise.all([page.handleContinue(), page.handleContinue()]);
  assert.deepEqual(added, [['A', 'b.YML', 'format: 2\n']]);
  assert.deepEqual(reads, [folder + '\\b.YML']);
  names = ['other.yaml', 'workflow.yaml'];
  const preferred = Object.assign(make(), { kind: 'workflow' });
  await preferred.handleContinue();
  assert.match(textOn(preferred), /workflow.yaml/);
  assert.doesNotMatch(textOn(preferred), /other.yaml/);
  await preferred.handleContinue();
  assert.equal(added[1][1], 'workflow.yaml');
});

test('folder workflows reject unreadable content and changes of computer during a direct read', async () => {
  const { load } = await import('../../../yuyu_kit/src/test/ets-page.mjs');
  const kit = await import('../../../yuyu_kit/src/main/ets/index.ts');
  const { MarketplaceAddFolderSheet } = load('components/MarketplaceAddSheets.ets', { ...market, ...kit });
  for (const kind of ['binary', 'too-large', 'switched', 'closed', 'locked']) {
    let current = true;
    const added = [];
    const page = Object.assign(new MarketplaceAddFolderSheet.struct(), {
      hostId: 'A', folderPath: '/test/flow.yaml', kind: 'workflow', strings: { language: 'zh-CN' },
      store: {
        hostWriteGuard: () => () => current,
        addWorkflowFile: async () => added.push(true),
        requestHost: async (_, method, params) => {
          assert.equal(method, 'fs.read');
          if (kind === 'switched') page.hostId = 'B';
          if (kind === 'closed') page.aboutToDisappear();
          if (kind === 'locked') current = false;
          const unreadable = kind === 'binary' || kind === 'too-large';
          return { kind: unreadable ? kind : 'text', path: params.path, text: 'format: 2' };
        },
      },
    });
    await page.handleContinue();
    await page.handleContinue();
    assert.deepEqual(added, []);
    if (kind === 'too-large' || kind === 'binary') assert.match(page.errorText, /过大|无法读取/);
    else assert.equal(page.errorText, '');
  }
});

test('a cancelled folder installation keeps its exact plan for another tap', async () => {
  const { load } = await import('../../../yuyu_kit/src/test/ets-page.mjs');
  const { MarketplaceAddFolderSheet } = load('components/MarketplaceAddSheets.ets', market);
  const { store, installed, discarded } = setup();
  const page = Object.assign(new MarketplaceAddFolderSheet.struct(), {
    kind: 'plugin', hostId: 'A', planHost: 'A', store, pluginPlan: plan('local'), strings: { language: 'en' },
  });
  store.verifyPluginBatch = async () => { throw new Error('Verification required'); };
  await page.confirmInstall();
  assert.equal(page.pluginPlan?.token, 'local');
  assert.equal(page.errorText, 'Verification required');
  assert.deepEqual(installed, []);
  assert.deepEqual(discarded, []);
  store.verifyPluginBatch = async () => () => true;
  await page.confirmInstall();
  assert.deepEqual(installed, [['A', 'local']]);
});

test('folder inspection and cleanup stay on the original computer after a switch', async () => {
  const { load } = await import('../../../yuyu_kit/src/test/ets-page.mjs');
  const { MarketplaceAddFolderSheet } = load('components/MarketplaceAddSheets.ets', market);
  const { store, installed, discarded } = setup();
  const pending = Promise.withResolvers();
  const inspections = [];
  store.inspectPluginSource = (...args) => { inspections.push(args); return pending.promise; };
  const page = Object.assign(new MarketplaceAddFolderSheet.struct(), {
    kind: 'plugin', folderPath: '/test', hostId: 'A', store,
  });
  const loading = page.handleContinue();
  page.hostId = 'B';
  pending.resolve(plan('local', { source: { kind: 'local', path: '/test' } }));
  await loading;
  assert.equal(page.pluginPlan?.token, undefined);
  assert.deepEqual(inspections, [['A', 'local', '/test']]);
  assert.deepEqual(discarded, [['A', 'local']]);
  assert.deepEqual(installed, []);
});

test('a lost replacement reply is checked on its own computer and never replayed on retry', async () => {
  for (const error of ['host_restarted', 'Request cancelled', 'offline']) {
    const { store, installed } = setup('AB');
    const git = { kind: 'github', url: 'https://github.com/example/example' };
    const batch = new market.PluginInstallBatch(store, 'A', git.kind, git.url);
    const before = { source: git, id: 'existing', updatedAt: 10, contents };
    let current = before;
    let readable = true;
    store.refreshHostPlugins = async id => {
      if (id !== 'A') return [];
      if (!readable) throw new Error('offline');
      return [current];
    };
    store.inspectPluginSource = async id => plan(id, { source: git, replaces: id === 'A' ? 'existing' : null });
    store.installInspectedPlugin = async id => {
      installed.push(id);
      if (id === 'A') {
        readable = false;
        throw new Error(error);
      }
    };
    const accepted = await batch.prepare();
    batch.toggle('A');
    batch.toggle('B');
    await batch.submit(accepted);
    assert.deepEqual(batch.targets.map(t => t.status), ['unconfirmed', 'done']);
    assert.equal(market.pendingTargets(batch.targets), false);
    await batch.submit(accepted);
    readable = true;
    await batch.submit(accepted);
    assert.equal(batch.targets[0].status, 'unconfirmed', 'the old copy has the same id and version');
    current = { ...before, updatedAt: 20 };
    await batch.submit(accepted);
    assert.deepEqual(batch.targets.map(t => t.status), ['done', 'done']);
    assert.deepEqual(installed.sort(), ['A', 'B']);
  }
});

test('lost or unreadable install replies require a fresh check before any retry', async () => {
  for (const code of ['transport', 'invalid_message']) {
    const { batch, store, installed, refreshed } = setup('A');
    const accepted = await batch.prepare();
    store.installInspectedPlugin = async id => {
      installed.push(id);
      throw new HostResponseError(code);
    };
    store.refreshHostPlugins = async (id, fresh) => {
      refreshed.push([id, fresh]);
      if (refreshed.length === 1) throw new Error('offline');
      return [{ id: 'installed', source, contents }];
    };
    await batch.submit(accepted);
    assert.equal(batch.targets[0].status, 'unconfirmed');
    assert.equal(market.pendingTargets(batch.targets), false);
    await batch.submit(accepted);
    assert.equal(batch.targets[0].status, 'done');
    assert.deepEqual(refreshed, [['A', true], ['A', true]]);
    assert.deepEqual(installed, ['A']);
  }
});

test('a missing installation must be confirmed before a separate retry', async () => {
  const { batch, store } = setup('AB');
  const accepted = await batch.prepare();
  batch.toggle('B');
  const writes = [];
  store.installInspectedPlugin = async id => {
    writes.push(id);
    if (id === 'B' && writes.length === 2) {
      store.hosts[1].connection = 'offline';
      throw new Error('Request cancelled');
    }
  };
  await batch.submit(accepted);
  assert.equal(batch.targets[1].status, 'unconfirmed');
  store.hosts[1].connection = 'direct';
  await batch.submit(accepted);
  assert.equal(batch.targets[1].status, 'failed');
  assert.deepEqual(writes, ['A', 'B']);
  await batch.submit(accepted);
  assert.deepEqual(writes, ['A', 'B', 'B']);
});

test('incomplete MCP destinations limit a plan to the inspecting computer', async () => {
  for (const server of [
    { name: 'named' }, { name: 'demo', type: 'stdio', runs: '  ' },
    { name: 'remote', type: 'sse', runs: 'https://bad host/path' },
    { name: 'remote', type: 'streamable-http', runs: 'https://user@host.example/path' },
    { name: 'remote', type: 'unknown', runs: 'missing' }, null,
  ]) {
    const { batch, store } = setup();
    store.inspectPluginSource = async id => plan(id, { contents: { ...contents, servers: [server] } });
    const inspected = await batch.prepare();
    assert.equal(inspected.consent, null);
    assert.deepEqual(batch.targets.map(t => t.id), ['A']);
  }
});

test('the GitHub consent screen displays MCP commands and hosts before computer selection', async () => {
  const { load, textOn } = await import('../../../yuyu_kit/src/test/ets-page.mjs');
  const kit = await import('../../../yuyu_kit/src/main/ets/index.ts');
  const copy = await import('../main/ets/yuyu/YuyuMarketText.ts');
  const parts = {
    ...market, ...kit, ...copy, scaledFont: n => n,
    marketplaceStrings: () => new Proxy({}, { get: (_, name) => name }),
  };
  const { PluginInstallTargets } = load('components/PluginInstallTargets.ets', parts);
  const { MarketplaceAddGitHubSheet } = load('components/MarketplaceAddSheets.ets', { ...parts, PluginInstallTargets });
  const pluginPlan = plan('sample', { contents: { ...contents, permissions: [], servers: [
    { name: 'files', type: 'stdio', runs: 'node server.js --tools' },
    { name: 'docs', type: 'streamable-http', runs: 'https://docs.example:8443/path?secret' },
  ] } });
  const page = Object.assign(new MarketplaceAddGitHubSheet.struct(), {
    strings: { language: 'en' }, kind: 'plugin', pluginPlan, palette: {},
    pluginTargets: [{ id: 'A', name: 'Office', status: '', selected: true }],
  });
  const shown = textOn(page);
  assert.match(shown, /files.*Runs.*node server.js --tools.*docs.*Connects to.*docs.example:8443.*Install on/);
  assert.doesNotMatch(shown, /secret|installSheetPluginNoScript/);
});

test('installing from a listing marks only the computer and item that succeeded', async () => {
  const { load } = await import('../../../yuyu_kit/src/test/ets-page.mjs');
  const kit = await import('../../../yuyu_kit/src/main/ets/index.ts');
  let sheet;
  const { MarketplaceItemPage } = load('pages/MarketplaceItemPage.ets', {
    ...kit, MarketplaceInstallSheet: props => { sheet = props; },
  });
  const changed = [];
  const page = Object.assign(new MarketplaceItemPage.struct(), {
    hostId: 'A', item: { kind: 'plugin', source: 'community', id: 'example' },
    onInstalledChanged: id => changed.push(id),
  });
  page.InstallSheetBuilder();
  sheet.onInstalled('B');
  assert.equal(page.isInstalledNow(), false);
  await page.handlePrimaryInstallTap();
  assert.equal(page.installSheetOpen, true);
  page.hostId = 'B';
  assert.equal(page.isInstalledNow(), true);
  page.item = { ...page.item, id: 'different' };
  assert.equal(page.isInstalledNow(), false);
  assert.deepEqual(changed, ['B']);
});

test('replacement shows the installed version on the chosen computer or omits it', async () => {
  const { load } = await import('../../../yuyu_kit/src/test/ets-page.mjs');
  const { MarketplaceAddFolderSheet } = load('components/MarketplaceAddSheets.ets', market);
  for (const version of ['0.8', '', null]) {
    const { store, batch } = setup('AB');
    store.inspectPluginSource = async () => plan('a', { replaces: 'existing' });
    store.refreshHostPlugins = async host => {
      if (version === null) throw new Error('offline');
      return [{ id: 'another', contents }, { id: 'existing', contents: { version: host === 'A' ? version : 'wrong' } }];
    };
    await batch.prepare();
    assert.equal(batch.targets[0].installedVersion, version || '');
    const page = Object.assign(new MarketplaceAddFolderSheet.struct(), {
      kind: 'plugin', folderPath: '/test', hostId: 'A', store,
    });
    await page.handleContinue();
    assert.equal(page.installedVersion, version || '');
  }
});

test('deselecting a failed replacement asks for a computer and keeps the retry available', async () => {
  const { load } = await import('../../../yuyu_kit/src/test/ets-page.mjs');
  const copy = await import('../main/ets/yuyu/YuyuMarketText.ts');
  const { MarketplaceInstallSheet } = load('components/MarketplaceInstallSheet.ets', {
    ...market, ...copy, marketplaceStrings: () => ({ actionInstalled: 'Installed', installSheetPluginInstallCta: 'Install' }),
  });
  const { store, batch } = setup('A');
  store.inspectPluginSource = async () => plan('a', { replaces: 'existing' });
  const accepted = await batch.prepare();
  const page = Object.assign(new MarketplaceInstallSheet.struct(), { mode: 'plugin_consent', pluginPlan: accepted, pluginTargets: batch.targets });
  batch.toggle('A');
  const install = store.installInspectedPlugin;
  store.installInspectedPlugin = async () => { throw new Error('failed'); };
  await batch.submit(accepted);
  batch.toggle('A');
  assert.equal(page.primaryButtonLabel(), 'Select a computer');
  assert.equal(page.canSubmitForm(), false);
  assert.equal(batch.targets[0].status, 'failed');
  batch.toggle('A');
  assert.equal(page.primaryButtonLabel(), copy.marketControls('en').installRetry);
  store.installInspectedPlugin = install;
  await batch.submit(accepted);
  assert.equal(page.primaryButtonLabel(), 'Installed');
});

test('plugin plans stop before the next host after a connection changes mid-install', async () => {
  const { batch, store } = setup('ABC');
  let connection = 1;
  store.hostWriteGuard = id => {
    const captured = connection;
    return () => id !== 'C' && captured === connection;
  };
  const accepted = await batch.prepare();
  assert.deepEqual(batch.targets.map(row => row.id), ['A', 'B']);
  batch.toggle('B');
  const pending = Promise.withResolvers();
  const sent = [];
  store.installInspectedPlugin = async id => {
    sent.push(id);
    await pending.promise;
  };
  const running = batch.submit(accepted);
  await settle();
  assert.deepEqual(sent, ['A']);
  connection++;
  pending.resolve();
  await running;
  assert.deepEqual(sent, ['A']);
});


test('folder workflows list large directories via fs.listDir, explain truncation, and fall back on old hosts', async () => {
  const { load, textOn } = await import('../../../yuyu_kit/src/test/ets-page.mjs');
  const kit = await import('../../../yuyu_kit/src/main/ets/index.ts');
  const { MarketplaceAddFolderSheet } = load('components/MarketplaceAddSheets.ets', {
    ...market, ...kit, HostCallError, ...load('theme/MarketplaceStrings.ets', kit), scaledFont: n => n, MONO_FONT_FAMILY: 'mono',
  });

  // 1. 250 files with workflow.yaml at position 230 -> found and added via fs.listDir.
  {
    const { store } = setup();
    const folder = '/flows/large';
    const entries = Array.from({ length: 250 }, (_, i) => {
      const name = i === 229 ? 'workflow.yaml' : `note-${String(i + 1).padStart(3, '0')}.txt`;
      return { name, path: `${folder}/${name}`, kind: 'file' };
    });
    const added = [];
    store.showToast = () => {};
    store.addWorkflowFile = async (host, name, text) => {
      added.push([host, name, text]);
      return { name: 'LargeFlow' };
    };
    store.requestHost = async (_host, method, params) => {
      if (method === 'fs.listDir') {
        assert.deepEqual(params, { path: folder, includeHidden: false, limit: 5000 });
        return { path: folder, entries, truncated: false };
      }
      assert.equal(method, 'fs.read');
      assert.equal(params.path, `${folder}/workflow.yaml`);
      return { kind: 'text', path: params.path, text: 'format: 2\n' };
    };
    const page = Object.assign(new MarketplaceAddFolderSheet.struct(), {
      hostId: 'A', folderPath: folder, kind: 'workflow', store, strings: { language: 'en' }, palette: {},
    });
    await page.handleContinue();
    assert.equal(page.errorText, '');
    assert.match(textOn(page), /workflow\.yaml/);
    await page.handleContinue();
    assert.deepEqual(added, [['A', 'workflow.yaml', 'format: 2\n']]);
  }

  // 2. Truncated listing without workflow.yaml explains why and suggests entering the full path (zh-CN and en).
  for (const [language, expected] of [
    ['zh-CN', '文件夹里的文件太多，没有全部列出来；可以直接填文件的完整路径'],
    ['en', 'This folder has too many files to list them all. Enter the full path of the file instead.'],
  ]) {
    // 2a. Truncated with no YAML files found -> error banner shows the exact message.
    {
      const { store } = setup();
      store.requestHost = async (_host, method) => {
        assert.equal(method, 'fs.listDir');
        return { path: '/flows/huge', entries: [{ name: 'a.txt', path: '/flows/huge/a.txt', kind: 'file' }], truncated: true };
      };
      const page = Object.assign(new MarketplaceAddFolderSheet.struct(), {
        hostId: 'A', folderPath: '/flows/huge', kind: 'workflow', store, strings: { language }, palette: {},
      });
      await page.handleContinue();
      assert.equal(page.errorText, expected);
      assert.ok(textOn(page).includes(expected));
    }

    // 2b. Truncated with another YAML file (still no workflow.yaml) -> lists found YAML and shows the notice.
    {
      const { store } = setup();
      store.requestHost = async (_host, method) => {
        assert.equal(method, 'fs.listDir');
        return {
          path: '/flows/huge',
          entries: [{ name: 'other.yaml', path: '/flows/huge/other.yaml', kind: 'file' }],
          truncated: true,
        };
      };
      const page = Object.assign(new MarketplaceAddFolderSheet.struct(), {
        hostId: 'A', folderPath: '/flows/huge', kind: 'workflow', store, strings: { language }, palette: {},
      });
      await page.handleContinue();
      assert.equal(page.errorText, '');
      assert.ok(textOn(page).includes('other.yaml'));
      assert.ok(textOn(page).includes(expected));
    }
  }

  // 2c. Truncated listing that DID find workflow.yaml selects it cleanly without the truncation notice.
  {
    const { store } = setup();
    store.requestHost = async (_host, method) => {
      assert.equal(method, 'fs.listDir');
      return {
        path: '/flows/huge',
        entries: [{ name: 'workflow.yaml', path: '/flows/huge/workflow.yaml', kind: 'file' }],
        truncated: true,
      };
    };
    const page = Object.assign(new MarketplaceAddFolderSheet.struct(), {
      hostId: 'A', folderPath: '/flows/huge', kind: 'workflow', store, strings: { language: 'en' }, palette: {},
    });
    await page.handleContinue();
    assert.equal(page.errorText, '');
    assert.ok(textOn(page).includes('workflow.yaml'));
    assert.ok(!textOn(page).includes('too many files'));
  }

  // 3. Legacy host without fs.listDir falls back to paths.complete, while real errors do not fall back.
  for (const code of ['unknown_method', 'method_not_found']) {
    const { store } = setup();
    const methods = [];
    store.requestHost = async (_host, method, params) => {
      methods.push(method);
      if (method === 'fs.listDir') throw new HostCallError(code, 'Unsupported');
      assert.equal(method, 'paths.complete');
      assert.equal(params.path, '/flows/old/');
      return { folder: '/flows/old', entries: [{ name: 'legacy.yaml', kind: 'file' }] };
    };
    const page = Object.assign(new MarketplaceAddFolderSheet.struct(), {
      hostId: 'A', folderPath: '/flows/old', kind: 'workflow', store, strings: { language: 'en' }, palette: {},
    });
    await page.handleContinue();
    assert.deepEqual(methods, ['fs.listDir', 'paths.complete']);
    assert.equal(page.errorText, '');
    assert.ok(textOn(page).includes('legacy.yaml'));
  }

  {
    const { store } = setup();
    const methods = [];
    store.requestHost = async (_host, method) => {
      methods.push(method);
      throw new HostCallError('forbidden', 'Permission denied');
    };
    const page = Object.assign(new MarketplaceAddFolderSheet.struct(), {
      hostId: 'A', folderPath: '/flows/private', kind: 'workflow', store, strings: { language: 'en' }, palette: {},
    });
    await page.handleContinue();
    assert.deepEqual(methods, ['fs.listDir']);
    assert.equal(page.errorText, 'Permission denied');
  }
});


test('Windows bare drive letter in workflow folder input lists drive root while other paths stay unchanged', async () => {
  const { load } = await import('../../../yuyu_kit/src/test/ets-page.mjs');
  const kit = await import('../../../yuyu_kit/src/main/ets/index.ts');
  const { MarketplaceAddFolderSheet } = load('components/MarketplaceAddSheets.ets', {
    ...market, ...kit, HostCallError, ...load('theme/MarketplaceStrings.ets', kit), scaledFont: n => n, MONO_FONT_FAMILY: 'mono',
  });

  // 1. Windows host with bare drive letter "C:" or "d:" queries "C:\" / "d:\" and joins root path.
  for (const [input, expected] of [['C:', 'C:\\'], ['d:', 'd:\\']]) {
    const { store } = setup();
    const seen = [];
    store.requestHost = async (_host, method, params) => {
      seen.push([method, params.path]);
      if (method === 'fs.listDir') {
        return { path: '', entries: [{ name: 'workflow.yaml', kind: 'file' }], truncated: false };
      }
      return { kind: 'text', path: params.path, text: 'format: 2\n' };
    };
    const page = Object.assign(new MarketplaceAddFolderSheet.struct(), {
      hostId: 'A', windows: true, folderPath: input, kind: 'workflow', store, strings: { language: 'en' }, palette: {},
    });
    await page.handleContinue();
    assert.deepEqual(seen, [['fs.listDir', expected]], input);
    assert.equal(page.workflowPath, expected + 'workflow.yaml', input);
  }

  // 2. Other Windows paths and non-Windows "C:" stay as entered.
  for (const [windows, input] of [
    [true, 'C:\\'],
    [true, 'C:/'],
    [true, 'C:\\flows'],
    [true, 'C:sub'],
    [false, 'C:'],
  ]) {
    const { store } = setup();
    const seen = [];
    store.requestHost = async (_host, method, params) => {
      seen.push([method, params.path]);
      return { path: params.path, entries: [{ name: 'workflow.yaml', kind: 'file' }], truncated: false };
    };
    const page = Object.assign(new MarketplaceAddFolderSheet.struct(), {
      hostId: 'A', windows, folderPath: input, kind: 'workflow', store, strings: { language: 'en' }, palette: {},
    });
    await page.handleContinue();
    assert.deepEqual(seen, [['fs.listDir', input]], `${windows}:${input}`);
  }
});
