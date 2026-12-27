import assert from 'node:assert/strict';
import test from 'node:test';
import { fileDrafts } from '../main/ets/state/FileDrafts.ts';
import { DeviceCache } from '../main/ets/state/DeviceCache.ts';
import { projectFilesText } from '../main/ets/yuyu/YuyuProjectToolsText.ts';
import { hostFilesCopy } from '../main/ets/yuyu/YuyuHostFilesText.ts';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { all, controls, load, mountedComponent, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';

const tick = () => new Promise(resolve => setImmediate(resolve));
function browser(listing, read, kept = {}, extra = {}) {
  const calls = [];
  const prefs = load('state/AppearancePrefs.ets', { preferences: { getPreferencesSync: () => ({
    getSync: (key, fallback) => kept[key] ?? fallback,
    putSync: (key, value) => { kept[key] = value; },
    flush: async () => {},
  }) } });
  prefs.initializeAppearancePrefs({});
  const { FilesPage } = load('components/FilesPage.ets', {
    emptySecuritySnapshot: () => ({ locked: false }), ...kit, ...prefs, fileDrafts, projectFilesText, hostFilesCopy, ...load('theme/GitFilesStrings.ets'), scaledFont: n => n,
  });
  const page = open(FilesPage, { hostId: 'h', projectPath: '/p', palette: {}, language: 'en', store: {
    hostOnline: () => true, hostConnectionGeneration: () => 0,
    hostById: () => ({ terminalAllowed: false }),
    canReadProjectFiles(id) { return this.hostOnline(id); }, watchProjectFiles: () => () => {},
    listProjectFiles: async (h, p) => { calls.push(['files.list', h, p]); return listing(h, p); },
    gitChangesDetailed: async () => { calls.push(['changes']); return []; },
    listProjectFolder: async (h, p, path) => { calls.push(['files.listFolder', h, p, path]); return read(h, p, path); },
    ...extra,
  } });
  const menu = () => all(page, 'Row').find(row => row.bindMenu).bindMenu[0];
  const choose = label => {
    const item = menu().find(item => item.value.includes(label));
    assert.ok(item, 'missing menu item: ' + label);
    item.action();
  };
  return { page, menu, choose, calls, FilesPage, paths: () => page.visibleRows().map(row => row.path) };
}

function treeCache(files = new Map()) {
  return new DeviceCache('/cache', {
    read: path => files.get(path),
    write: (path, content) => files.set(path, content),
    list: folder => [...files.keys()].filter(key => key.startsWith(folder + '/')),
    remove: path => {
      for (const key of files.keys()) if (key === path || key.startsWith(path + '/')) files.delete(key);
    },
  });
}

test('offline reopening restores only this project and its previously read folders through both panels', async () => {
  const disk = new Map();
  const kept = {};
  const deviceCache = treeCache(disk);
  const view = browser(() => ({ paths: ['readme', '.env'], ignoredFolders: ['out', 'unread'], truncated: true }),
    () => ({ files: ['out/compiled.js'], folders: [], truncated: false }), kept,
    { deviceCache, workflowOwner: () => 'alice' });
  await tick();
  view.choose('Show ignored');
  view.page.toggleFolder('out');
  await tick();
  view.page.aboutToDisappear();
  deviceCache.flush();
  deviceCache.close();
  const offline = browser(undefined, undefined, kept,
    { deviceCache: treeCache(disk), workflowOwner: () => 'alice', hostOnline: () => false });
  await tick();
  assert.match(textOn(offline.page), /Computer offline.*out of date/);
  assert.match(textOn(offline.page), /Only the first entries/);
  assert.doesNotMatch(textOn(offline.page), /Changes|\.env/);
  offline.page.toggleFolder('unread');
  offline.page.query = 'cmp';
  assert.deepEqual(offline.paths(), ['out/compiled.js']);
  offline.choose('Show ignored');
  assert.deepEqual(offline.paths(), []);
  offline.choose('Show ignored');
  assert.deepEqual(offline.paths(), ['out/compiled.js']);
  const { SessionPanelSheet } = load('components/SessionPanelSheets.ets', { FilesPage: offline.FilesPage });
  const panel = open(SessionPanelSheet, { panel: 'files', embedded: true, store: offline.page.store,
    strings: { language: 'zh-CN' }, palette: {}, hostIdOverride: 'h', projectPathOverride: '/p' });
  await tick();
  const child = mountedComponent(panel, offline.FilesPage);
  assert.ok(child);
  assert.match(textOn(child), /离线.*过期/);
  assert.ok(child.visibleRows().some(row => row.name === 'readme'));
  assert.deepEqual(offline.calls, []);
  offline.page.projectPath = '/not-cached';
  textOn(offline.page);
  await tick();
  assert.match(textOn(offline.page), /hasn.t loaded/);
  assert.deepEqual(offline.paths(), []);
});

test('disconnect keeps the last tree during refresh and rejects late folder and text replies', async () => {
  const folder = Promise.withResolvers();
  const hits = Promise.withResolvers();
  const root = Promise.withResolvers();
  let list = { paths: ['before'], ignoredFolders: ['out'] };
  const view = browser(() => list, () => folder.promise, {}, { searchProjectFiles: () => hits.promise });
  const { page } = view;
  await tick();
  view.choose('Show ignored');
  page.toggleFolder('out');
  const search = page.runContentSearch(page.query = '?abc');
  list = root.promise;
  const refresh = page.reload();
  page.store.hostOnline = () => false;
  assert.match(textOn(page), /Searching contents needs the computer/);
  folder.resolve({ files: ['out/stale'], folders: [] });
  hits.resolve({ matches: [{ path: 'stale', line: 1, text: 'abc' }] });
  root.resolve({ paths: ['stale'] });
  await Promise.all([search, refresh]);
  assert.deepEqual(page.searchGroups, []);
  page.query = 'before';
  assert.match(textOn(page), /before/);
  assert.doesNotMatch(textOn(page), /stale/);
  list = { paths: ['current'] };
  page.store.hostOnline = () => true;
  textOn(page);
  await tick();
  page.query = '';
  assert.deepEqual(view.paths(), ['current']);
  assert.doesNotMatch(textOn(page), /offline/);
});

test('the session panel refreshes its mounted file tree once and keeps the filter', async () => {
  const view = browser(() => ({ paths: ['old.ts'] }));
  await tick();
  view.page.aboutToDisappear();
  view.calls.length = 0;
  const { SessionPanelSheet } = load('components/SessionPanelSheets.ets', {
    FilesPage: view.FilesPage, sessionStrings: () => ({ panelFiles: 'Files' }), scaledFont: n => n,
  });
  const panel = open(SessionPanelSheet, { store: view.page.store, panel: 'files', sessionId: 'h/session',
    hostIdOverride: 'h', projectPathOverride: '/p', strings: { language: 'en' }, palette: {} });
  const child = mountedComponent(panel, view.FilesPage);
  await tick();
  child.query = 'ts';
  controls(panel).find(c => c.label === 'refresh').press();
  assert.equal(mountedComponent(panel, view.FilesPage), child);
  await tick();
  assert.equal(child.query, 'ts');
  assert.deepEqual(view.calls, [['files.list', 'h', '/p'], ['changes'], ['files.list', 'h', '/p'], ['changes']]);
});

test('a reply cannot refill the file cache after clearing it or removing the computer', async () => {
  for (const invalidate of [cache => cache.remove('h'), cache => cache.removeAll()]) {
    const root = Promise.withResolvers();
    const deviceCache = treeCache();
    const view = browser(() => root.promise, undefined, {}, { deviceCache, workflowOwner: () => 'alice' });
    invalidate(deviceCache);
    root.resolve({ paths: ['stale'] });
    await tick();
    assert.deepEqual(view.paths(), []);
    assert.equal(deviceCache.projectTree('h', 'alice', '/p'), undefined);
    deviceCache.close();
  }
});

test('fresh listings replace cached ignored descendants and offline searches send no requests', async () => {
  const deviceCache = treeCache();
  const kept = {};
  let list = { paths: ['first'], ignoredFolders: ['out'] };
  const extra = { deviceCache, workflowOwner: () => 'alice' };
  const view = browser(() => list, () => ({ files: ['out/stale'], folders: [] }), kept, extra);
  await tick();
  view.choose('Show ignored');
  view.page.toggleFolder('out');
  await tick();
  list = { paths: ['fresh'], ignoredFolders: [] };
  await view.page.reload();
  view.page.aboutToDisappear();
  const offline = browser(undefined, undefined, kept, { ...extra, hostOnline: () => false });
  await tick();
  assert.deepEqual(offline.paths(), ['fresh']);
  await offline.page.runContentSearch(offline.page.query = '?fresh');
  assert.match(textOn(offline.page), /Searching contents needs the computer/);
  assert.deepEqual(offline.calls, []);
  deviceCache.close();
});

test('cached names cannot cross computers, accounts, server instances or a cleared cache', async () => {
  const deviceCache = treeCache();
  let owner = 'server/one';
  const view = browser(() => ({ paths: ['private'] }), undefined, {}, {
    deviceCache, workflowOwner: () => owner, fileDraftRevision: 0,
  });
  await tick();
  const { page } = view;
  textOn(page);
  page.store.hostOnline = () => false;
  textOn(page);
  const change = async (host, next) => {
    owner = next;
    page.hostId = host;
    page.store.fileDraftRevision++;
    textOn(page);
    await tick();
    return view.paths();
  };
  assert.deepEqual(await change('other', 'server/one'), []);
  assert.deepEqual(await change('h', 'server/two'), []);
  assert.deepEqual(await change('h', 'other/one'), []);
  assert.deepEqual(await change('h', 'server/one'), ['private']);
  deviceCache.removeAll();
  assert.deepEqual(await change('h', 'server/one'), []);
  deviceCache.close();
});

test('large lists make just two requests by default and old hosts never offer ignored entries', async () => {
  const paths = Array.from({ length: 30000 }, (_, i) => 'src/' + i);
  const large = browser(() => ({ paths, ignoredFolders: ['node_modules'] }));
  await tick();
  assert.deepEqual(large.paths(), ['src']);
  assert.deepEqual(large.calls, [['files.list', 'h', '/p'], ['changes']]);
  assert.ok(large.menu().some(item => item.value === 'Show ignored'));
  const old = browser(() => ({ paths: [] }));
  await tick();
  assert.ok(!old.menu().some(item => item.value.includes('ignored')));
});

test('ignored folders load one level per tap, refresh open children and drop obsolete reads', async () => {
  let list = { paths: [], ignoredFolders: ['out', 'other'] };
  const view = browser(() => list, (_host, _project, path) => path === 'out'
    ? { folders: ['out/lib'], files: [], truncated: true }
    : { folders: [], files: ['out/lib/a'], truncated: false });
  await tick();
  view.choose('Show ignored');
  assert.deepEqual(view.paths(), ['other', 'out']);
  assert.equal(view.calls.length, 2);
  view.page.toggleFolder('out');
  await tick();
  assert.deepEqual(view.paths(), ['other', 'out', 'out/lib']);
  assert.ok(textOn(view.page).includes('Only the first entries are shown.'));
  assert.equal(view.calls.length, 3);
  view.page.toggleFolder('out/lib');
  await tick();
  await view.page.reload();
  await tick();
  assert.deepEqual(view.paths(), ['other', 'out', 'out/lib', 'out/lib/a']);
  assert.deepEqual(view.calls.filter(c => c[0] === 'files.listFolder').map(c => c.at(-1)),
    ['out', 'out/lib', 'out', 'out/lib']);
  list = { paths: ['out/main'], ignored: [] };
  await view.page.reload();
  await tick();
  assert.deepEqual(view.paths(), ['out', 'out/main']);
  assert.equal(view.calls.length, 10);
});

test('file visibility preferences survive a new page and reads arriving from another project are ignored', async () => {
  const kept = {};
  const wait = Promise.withResolvers();
  const view = browser(() => ({ paths: ['.env'], ignoredFolders: ['out'] }), () => wait.promise, kept);
  await tick();
  view.choose('Show hidden');
  view.choose('Show ignored');
  view.page.toggleFolder('out');
  await tick();
  assert.equal(view.calls.length, 3);
  view.page.projectPath = '/next';
  textOn(view.page);
  await tick();
  wait.resolve({ folders: [], files: ['out/stale'], truncated: false });
  await tick();
  assert.deepEqual(view.paths(), ['out', '.env']);
  assert.equal(view.calls.length, 5);
  const other = browser(() => ({ paths: ['.dot'], ignored: ['ignored'] }), undefined, kept);
  await tick();
  assert.deepEqual(other.paths(), ['.dot', 'ignored']);
});

test('one failed folder reports a retry locally and repeated taps share the pending read', async () => {
  let fail = true;
  const view = browser(() => ({ paths: ['src'], ignoredFolders: ['out'] }), () => {
    if (fail) throw new Error('access denied');
    return { folders: [], files: ['out/a'], truncated: false };
  });
  await tick();
  view.choose('Show ignored');
  view.page.toggleFolder('out');
  view.page.toggleFolder('out');
  view.page.toggleFolder('out');
  await tick();
  assert.equal(view.calls.length, 3);
  assert.ok(textOn(view.page).includes('access denied'));
  assert.ok(textOn(view.page).includes('src'));
  fail = false;
  controls(view.page).find(item => item.label.includes('Retry')).press();
  await tick();
  assert.deepEqual(view.paths(), ['out', 'out/a', 'src']);
  assert.ok(!textOn(view.page).includes('access denied'));
});

test('a tracked directory that becomes ignored must be opened again before a read', async () => {
  let list = { paths: ['lib/normal'], ignoredFolders: [] };
  const view = browser(() => list, () => ({ folders: [], files: ['lib/new'], truncated: false }));
  await tick();
  view.choose('Show ignored');
  view.page.toggleFolder('lib');
  list = { paths: [], ignoredFolders: ['lib'] };
  await view.page.reload();
  await tick();
  assert.equal(view.calls.length, 4);
  assert.deepEqual(view.paths(), ['lib']);
  view.page.toggleFolder('lib');
  await tick();
  assert.deepEqual(view.paths(), ['lib', 'lib/new']);
});

test('a late root listing cannot replace the tree on another computer', async () => {
  const late = Promise.withResolvers();
  const view = browser(host => host === 'h' ? late.promise : { paths: ['current'] });
  textOn(view.page);
  view.page.hostId = 'new';
  textOn(view.page);
  await tick();
  late.resolve({ paths: ['stale'] });
  await tick();
  assert.deepEqual(view.paths(), ['current']);
});

test('tablet session changes send one file list and one changes request for the final pair only', async () => {
  for (const order of [['hostId', 'projectPath'], ['projectPath', 'hostId']]) {
    const view = browser(() => ({ paths: ['before'] }));
    await tick();
    textOn(view.page);
    const sent = [];
    view.page.store.listProjectFiles = async (host, project, current) => {
      assert.ok(current());
      sent.push(['files.list', host, project]);
      return { paths: ['after'] };
    };
    view.page.store.gitChangesDetailed = async (host, project, current) => {
      assert.ok(current());
      sent.push(['git.changes', host, project]);
      return [];
    };
    const next = { hostId: 'B', projectPath: '/B' };
    for (const key of order) {
      view.page[key] = next[key];
      textOn(view.page);
    }
    await tick();
    assert.deepEqual(sent, [['files.list', 'B', '/B'], ['git.changes', 'B', '/B']]);
    assert.deepEqual(view.paths(), ['after']);
    view.page.hostId = 'C';
    textOn(view.page);
    view.page.aboutToDisappear();
    await tick();
    assert.equal(sent.length, 2);
  }
});

test('the same row updates the marked name and folder characters as the filter changes', async () => {
  const { page } = browser(() => ({ paths: ['src/FooBar.ts'] }));
  page.palette = { searchMark: 'mark' };
  await tick();
  const marks = () => all(page, 'Span').map(s => s.textBackgroundStyle[0].color === 'mark');
  page.query = 'fb';
  assert.deepEqual(marks(), [true, false, true, false, false]);
  page.query = 'src/fo';
  assert.deepEqual(marks(), [true, false, true]);
  page.query = '';
  assert.deepEqual(marks(), []);
});

test('content hits group by path, highlight literal text and open the correct file and line', async () => {
  const { page } = browser(() => ({ paths: [] }));
  page.palette = { searchMark: 'mark' };
  await tick();
  page.store.searchProjectFiles = async (host, project, query) => {
    assert.deepEqual([host, project, query], ['h', '/p', 'a.']);
    return { matches: [
      { path: 'src/main.ts', line: 7, text: '  A. ab a.  ' },
      { path: 'test/main.ts', line: 7, text: 'a.' },
      { path: 'src/main.ts', line: 28, text: 'İ a.' },
    ] };
  };
  await page.runContentSearch(page.query = '？ a. ');
  assert.equal(all(page, 'ListItemGroup').length, 2);
  assert.equal(all(page, 'Span').filter(s => s.textBackgroundStyle[0].color === 'mark').length, 4);
  assert.match(textOn(page), /main\.ts src 2 7 A\. .*ab.*a\. 28 İ .*a\. file main\.ts test 1 7 a\./);
  controls(page).find(c => c.label.startsWith('28 ')).press();
  assert.deepEqual([page.previewOpen, page.previewPath, page.previewLine], [true, 'src/main.ts', 28]);
});

test('typing a new query skips the superseded search and marks a single Chinese character', async () => {
  const { page } = browser(() => ({ paths: [] }));
  await tick();
  const sent = [];
  page.store.searchProjectFiles = async (_host, _project, query) => {
    sent.push(query);
    return { matches: [{ path: '中文.md', line: 3, text: '搜索' }] };
  };
  const typing = query => page.runContentSearch(page.query = query, true);
  await Promise.all([typing('?obsolete'), typing('？搜')]);
  assert.deepEqual(sent, ['搜']);
  assert.deepEqual(page.searchGroups[0].hits[0].spans,
    [{ text: '搜', matched: true }, { text: '索', matched: false }]);
});

test('content search only finishes the newest request, even for repeated text', async () => {
  const { page } = browser(() => ({ paths: [] }));
  await tick();
  page.store.hostOnline = () => true;
  const search = query => page.runContentSearch(page.query = query);
  const result = path => ({ matches: [{ path, line: 3, text: path }], truncated: true });
  page.store.searchProjectFiles = async () => result('first');
  await search('?aa');
  const older = Promise.withResolvers();
  const newer = Promise.withResolvers();
  page.store.searchProjectFiles = () => older.promise;
  const first = search('?aab');
  page.store.searchProjectFiles = () => newer.promise;
  const second = search('?aa');
  older.resolve(null);
  await first;
  assert.equal(page.searchingText, true);
  assert.deepEqual(page.searchGroups, []);
  newer.resolve(result('latest'));
  await second;
  assert.ok(textOn(page).includes('latest 1 3 latest'));
  assert.ok(textOn(page).includes('Only the first matches are shown.'));
  const late = Promise.withResolvers();
  page.store.searchProjectFiles = () => late.promise;
  const before = search('?aa');
  page.store.searchProjectFiles = async () => result('current');
  await search('?aa');
  late.resolve(result('obsolete'));
  await before;
  assert.ok(textOn(page).includes('current 1 3 current'));
});

test('short, offline, failed and empty content searches have distinct outcomes', async () => {
  const { page } = browser(() => ({ paths: [] }));
  await tick();
  const search = query => page.runContentSearch(page.query = query);
  page.store.searchProjectFiles = async () => null;
  await search('?');
  assert.ok(textOn(page).includes('Type after ? to search inside the files.'));
  page.store.hostOnline = () => false;
  await search('?aa');
  assert.match(textOn(page), /Computer offline.*Searching contents needs the computer/);
  assert.ok(!controls(page).some(item => item.label === 'Retry'));
  page.store.hostOnline = () => true;
  textOn(page);
  await search('?aa');
  assert.ok(textOn(page).includes('Could not search files.'));
  page.store.searchProjectFiles = async () => ({ matches: [], truncated: false });
  controls(page).find(item => item.label === 'Retry').press();
  await tick();
  assert.ok(textOn(page).includes('No matches.'));
});

test('empty file trees distinguish filters, no changes and no matching names', async () => {
  let list = { paths: [], truncated: false };
  const { page } = browser(() => list);
  await tick();
  assert.match(textOn(page), /No files in this project/);
  list = { paths: ['.env'], ignoredFolders: ['out'], truncated: false };
  await page.reload();
  assert.doesNotMatch(textOn(page), /No files in this project/);
  controls(page).find(c => c.label === 'Show hidden files').press();
  assert.match(textOn(page), /\.env/);
  page.query = 'missing';
  assert.match(textOn(page), /No matching files/);
  page.query = '';
  page.changesOnly = true;
  assert.match(textOn(page), /No uncommitted changes/);
  page.store.gitChangesDetailed = async () => { throw new Error('offline'); };
  await page.reload();
  assert.doesNotMatch(textOn(page), /No uncommitted changes/);
  assert.match(textOn(page), /Could not load changes/);
  page.changesOnly = false;
  list = { paths: [], ignoredFolders: ['out'] };
  await page.reload();
  controls(page).find(c => c.label === 'Show ignored files').press();
  assert.match(textOn(page), /out/);
  assert.ok(page.showIgnored);
});

test('new items next to a file start in its parent and retain the root and folder cases', async () => {
  const { page } = browser(() => ({ paths: ['src/lib/item.ts'] }));
  await tick();
  const cases = [['src/lib/item.ts', false, 'src/lib/'], ['main', false, ''], ['src', true, 'src/']];
  for (const [path, folder, expected] of cases) {
    for (const [label, mode] of [['New file', 'createFile'], ['New folder', 'createFolder']]) {
      page.rowMenu({ path, folder }).find(item => item.value === label).action();
      assert.equal(page.promptInput, expected);
      assert.equal(page.promptMode, mode);
      assert.equal(page.promptOpen, true);
    }
  }
});

test('offline project menus keep local actions and refresh reuses the list reads', async () => {
  const { page, menu, calls } = browser(() => ({ paths: ['src.ts'] }));
  await tick();
  const entry = page.visibleRows()[0];
  page.store.hostOnline = () => false;
  assert.ok(!menu().some(item => item.value === 'New file'));
  assert.deepEqual(page.rowMenu(entry).map(item => item.value), [page.copy().copyPath, page.copy().copyRelativePath]);
  assert.match(textOn(page), /Computer offline/);
  page.store.hostOnline = () => true;
  assert.ok(menu().some(item => item.value === 'New folder'));
  menu().find(item => item.value === 'Refresh').action();
  await tick();
  assert.equal(calls.filter(call => call[0] === 'files.list').length, 2);
});
