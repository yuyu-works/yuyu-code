import assert from 'node:assert/strict';
import test from 'node:test';
import { friendlyErrorWords } from '../main/ets/state/ErrorWords.ts';
import { fileExportError, hostFilesCopy } from '../main/ets/yuyu/YuyuHostFilesText.ts';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { HostDownloads } from '../../../yuyu_kit/src/main/ets/protocol/HostDownloads.ts';
import { all, load, open, textOn, controls } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { HostCallError, HostSessions } from '../main/ets/state/HostSessions.ts';
import { projectFilesText } from '../main/ets/yuyu/YuyuProjectToolsText.ts';
import { minTouchRegion } from '../main/ets/theme/TouchRegion.ts';
import * as drafts from '../main/ets/state/FileDrafts.ts';
import * as state from '../main/ets/state/HostFilesState.ts';
const { HostFilesState } = state;

const settle = () => new Promise(resolve => setImmediate(resolve));

test('only a missing fs.roots method hides Files in the computer hub', async () => {
  const source = stripTypeScriptTypes(readFileSync(new URL('../main/ets/state/AppStore.ets', import.meta.url), 'utf8')
    .replace(/^@Observed\r?\n/gm, '')).replace(/^import[\s\S]*?;\r?\n/gm, '').replace(/^export /gm, '');
  const Store = new Function('HostCallError', source + '\nreturn AppStore;')(HostCallError);
  const { HostViewPage } = load('pages/HostViewPage.ets', { emptyRelaySnapshot: () => ({}) });
  for (const code of ['unknown_method', 'method_not_found', 'timeout', 'forbidden', 'offline', 'ok']) {
    const sent = [];
    const client = new HostSessions('host', 'Host', async raw => {
      const { method, id } = JSON.parse(raw);
      sent.push(method);
      client.receive(code === 'ok' ? { type: 'response', id, result: {} } :
        { type: 'error', id, error: { code, message: code } });
    }, () => {});
    const store = Object.assign(Object.create(Store.prototype), {
      clients: new Map([['host', client]]), hostOnline: () => code !== 'offline',
      loadHostAdminCore: async () => {}, isHostLoadSupported: () => false,
    });
    const page = open(HostViewPage, { store, hostId: 'host' });
    await settle();
    assert.deepEqual(sent, code === 'offline' ? [] : ['fs.roots']);
    assert.equal(page.showFiles, !['unknown_method', 'method_not_found'].includes(code), code);
    page.aboutToDisappear();
  }
});

test('a 5000 item listing draws one window and updates the menu, breadcrumbs and truncation', async t => {
  let first = 0;
  let drawn = 0;
  const { HostFilesPage } = load('pages/HostFilesPage.ets', {
    ...kit, HostFilesState, hostFilesCopy, scaledFont: n => n, ...load('theme/GitFilesStrings.ets'), ...load('theme/HostAdminStrings.ets'),
    LazyForEach(source, draw) {
      for (let i = first; i < Math.min(source.totalCount(), first + 12); i++) {
        draw(source.getData(i));
        drawn++;
      }
    },
  });
  const entries = Array.from({ length: 5000 }, (_, i) => ({
    path: '/p/file-' + i, name: 'file-' + i, kind: 'file', readable: true, writable: true, size: i,
  }));
  const client = new HostSessions('mac', 'Mac', async raw => {
    const { id, method, params } = JSON.parse(raw);
    const result = method === 'fs.roots' ? { home: '/p', sep: '/', roots: [{ path: '/', kind: 'root', label: '/' }] } :
      { path: params.path, entries: params.path === '/p' ? entries : [], truncated: params.path === '/p' };
    client.receive({ type: 'response', id, result });
  }, () => {});
  const store = {
    requireHostClient: () => client, hostConnectionGeneration: () => 1, hostOnline: () => true,
    onHostConnectionChange: () => () => {}, hostById: () => ({ platform: 'darwin' }),
    projectsForHost: () => [{ path: '/p' }], textSizeIndex: 2,
  };
  const page = open(HostFilesPage, { hostId: 'mac', store, palette: {}, strings: { language: 'en' } });
  await settle();
  const start = performance.now();
  const top = textOn(page);
  assert.match(top, /first 5000/);
  assert.match(top, /file-11/);
  assert.doesNotMatch(top, /file-4999/);
  assert.equal(drawn, 12);
  first = 4988;
  page.strings = { language: 'zh-CN' };
  const end = textOn(page);
  assert.match(end, /只列了前 5000 项/);
  assert.match(end, /file-4999/);
  assert.equal(drawn, 24);
  t.diagnostic('two 12-row windows in ' + (performance.now() - start).toFixed(2) + ' ms, excluding native layout');
  const buttons = controls(page);
  assert.ok(buttons.some(b => b.label === '上传'));
  buttons.find(b => b.label === '/').press();
  await settle();
  assert.ok(!controls(page).some(b => b.label === '上传'));
  assert.match(textOn(page), /空的/);
  page.aboutToDisappear();
});

test('a late share failure stays out of the next folder', async () => {
  const f = transfers();
  const page = f.host();
  await settle();
  f.store.sharing = Promise.withResolvers();
  const saving = page.download(page.files.entries[0], 'share');
  await settle();
  f.reply();
  await settle();
  f.reply();
  await settle();
  assert.ok(f.ops.includes('share:file.bin'));
  await page.files.list('/p');
  f.store.sharing.resolve(false);
  await saving;
  assert.equal(page.localError, '');
  assert.equal(f.ops.filter(op => op === 'unlink').length, 1);
  page.aboutToDisappear();
});

test('local download checks the size on disk and removes a failed temporary file', async () => {
  const ops = [];
  const fileIo = {
    OpenMode: { CREATE: 1, WRITE_ONLY: 2 },
    mkdir: async () => {}, open: async () => ({ fd: 3 }),
    write: async (_, data) => { ops.push([...new Uint8Array(data)]); return data.byteLength; },
    fsync: async () => ops.push('sync'), close: async () => ops.push('close'),
    stat: async () => ({ size: 2 }), unlink: async () => ops.push('unlink'), rmdir: async () => ops.push('rmdir'),
  };
  const { openHostDownload } = load('state/HostFileTransfer.ets', { fileIo, util: { generateRandomUUID: () => 'id' } });
  const context = { tempDir: '/temp' };
  await assert.rejects(openHostDownload(context, '../other'));
  const sink = await openHostDownload(context, '鱼 #1.txt');
  assert.equal(await sink.write(Uint8Array.of(0, 1, 2, 3, 4).subarray(1, 4)), 3);
  assert.equal(await sink.finish(), 2);
  await sink.discard();
  assert.deepEqual(ops, [[1, 2, 3], 'sync', 'close', 'unlink', 'rmdir']);
});

test('upload picks one original file, rejects oversized inputs before reading and closes both', async () => {
  const ops = [];
  let size = kit.MAX_UPLOAD_BYTES + 1;
  const fileIo = {
    OpenMode: { READ_ONLY: 0 },
    open: async () => ({ fd: 2 }), stat: async () => ({ size }), close: async () => ops.push('close'),
  };
  const { pickHostUpload } = load('state/HostFileTransfer.ets', {
    fileIo, MAX_UPLOAD_BYTES: kit.MAX_UPLOAD_BYTES, attachmentName: uri => uri,
    pickAttachments: async (mode, n) => { ops.push([mode, n]); return ['鱼 #.jpg']; },
    readBytes: async (fd, length, limit) => { ops.push([fd, length, limit]); return Uint8Array.of(1, 2); },
  });
  await assert.rejects(pickHostUpload({}), /tooLarge/);
  size = 2;
  assert.deepEqual(await pickHostUpload({}), { name: '鱼 #.jpg', bytes: Uint8Array.of(1, 2) });
  assert.deepEqual(ops, [['files', 1], 'close', ['files', 1], [2, 2, kit.MAX_UPLOAD_BYTES], 'close']);
});

test('trash failure quotes the computer before offering permanent deletion', async () => {
  const { HostFilesPage } = load('pages/HostFilesPage.ets', {
    ...kit, HostFilesState, hostFilesCopy, ...load('theme/GitFilesStrings.ets'),
  });
  for (const language of ['zh-CN', 'en']) {
    const dialogs = [];
    const sent = [];
    const reason = 'Volume is read-only ($&).';
    const client = new HostSessions('mac', 'Mac', async raw => {
      const { id, method, params } = JSON.parse(raw);
      if (method === 'fs.delete') {
        sent.push(params);
        client.receive({ type: 'error', id, error: { code: 'unavailable', message: reason } });
        return;
      }
      const result = method === 'fs.roots' ? { home: '/c', sep: '/', roots: [] } :
        { path: '/c', entries: [{ path: '/c/a', name: 'a', kind: 'file', readable: true }] };
      client.receive({ type: 'response', id, result });
    }, () => {});
    const store = {
      requireHostClient: () => client, hostConnectionGeneration: () => 1, hostOnline: () => true,
      onHostConnectionChange: () => () => {}, hostById: () => ({ platform: 'darwin' }),
    };
    const page = open(HostFilesPage, { store, hostId: 'mac', palette: {}, strings: { language } });
    page.getUIContext = () => ({ getPromptAction: () => ({
      showDialog: async dialog => { dialogs.push(dialog); return { index: dialogs.length === 1 ? 1 : 0 }; },
    }) });
    await settle();
    page.menu(page.files.entries[0]).at(-1).action();
    await settle();
    assert.equal(dialogs.length, 2);
    assert.ok(dialogs[1].message.includes(reason), dialogs[1].message);
    assert.match(dialogs[1].message, language === 'zh-CN' ? /没能放进废纸篓.*找不回来/s : /move.*Trash.*get it back/is);
    assert.deepEqual(sent, [{ paths: ['/c/a'] }]);
    page.aboutToDisappear();
  }
});

test('keyboard Done submits only a single valid folder name once, just like the create button', () => {
  const { HostFilesPage } = load('pages/HostFilesPage.ets', {
    isValidNewFolderName: kit.isValidNewFolderName, ...load('theme/GitFilesStrings.ets'),
  });
  const calls = [];
  const page = Object.assign(new HostFilesPage.struct(), {
    palette: {}, strings: { language: 'en' }, naming: true,
    model: () => ({ name: (entry, name) => calls.push([entry, name]) }),
  });
  page.build = () => page.NameSheet();
  const [input] = all(page, 'TextInput');
  assert.deepEqual(input.enterKeyType, ['EnterKeyType.Done']);
  for (const name of ['  ', 'a/b', 'a\\b', '..', ' . . ']) {
    input.onChange[0](name);
    input.onSubmit[0]();
    assert.equal(page.naming, true);
    assert.deepEqual(calls, []);
  }
  input.onChange[0]('a..b');
  input.onSubmit[0]();
  input.onSubmit[0]();
  assert.equal(page.naming, false);
  assert.deepEqual(calls, [[null, 'a..b']]);
});

test('the folder name sheet makes room for the keyboard and keeps the action row outside the scroller', () => {
  const { HostFilesPage } = load('pages/HostFilesPage.ets', {
    isValidNewFolderName: kit.isValidNewFolderName,
    hostFilesCopy, ...load('theme/GitFilesStrings.ets'), ...load('theme/HostAdminStrings.ets'),
  });
  const page = Object.assign(new HostFilesPage.struct(), {
    palette: {}, strings: { language: 'en' }, store: { hostById: () => ({ name: 'Studio' }) },
    model: () => ({ roots: [], parent() {}, crumbs: () => [], canUpload: () => false }),
  });
  page.openName(null);
  const sheet = all(page, 'Column').find(node => node.bindSheet?.[0]).bindSheet;
  assert.equal(sheet[2].keyboardAvoidMode, 'SheetKeyboardAvoidMode.TRANSLATE_AND_RESIZE');
  page.build = () => page.NameSheet();
  assert.deepEqual(all(page, 'Scroll')[0].flexShrink, [1]);
  assert.deepEqual(all(page, 'Row')[0].flexShrink, [0]);
  const [input] = all(page, 'TextInput');
  for (const name of ['a/b', 'a\\b', '..', ' . . ']) {
    input.onChange[0](name);
    assert.deepEqual(all(page, 'Button').at(-1).enabled, [false]);
  }
  for (const name of ['Archive', 'a..b', '2026-01..2026-03']) {
    input.onChange[0](name);
    assert.deepEqual(all(page, 'Button').at(-1).enabled, [true]);
  }
});

async function folderPage(total) {
  const calls = [], copied = [];
  const { HostFilesPage } = load('pages/HostFilesPage.ets', {
    ...kit, HostFilesState, hostFilesCopy, scaledFont: n => n, ...load('theme/GitFilesStrings.ets'),
    ...load('theme/HostAdminStrings.ets'), copyPlainText: value => copied.push(value),
    LazyForEach(source, draw) {
      for (let i = 0; i < source.totalCount(); ++i) draw(source.getData(i));
    },
  });
  const entries = [{ name: 'Note.md', kind: 'file' }, { name: 'docs', kind: 'dir' }]
    .map(entry => ({ ...entry, path: '/p/' + entry.name, readable: true, writable: true, size: 2 }));
  const client = new HostSessions('mac', 'Mac', async raw => {
    const { id, method, params } = JSON.parse(raw);
    calls.push(method);
    const result = method === 'fs.roots' ? { home: '/p', sep: '/', roots: [{ path: '/', kind: 'root', label: '/' }] } :
      { path: params.path, entries: params.path === '/p' ? entries : [], truncated: params.path === '/p', total };
    client.receive({ type: 'response', id, result });
  }, () => {});
  const store = {
    requireHostClient: () => client, hostConnectionGeneration: () => 1, hostOnline: () => true,
    onHostConnectionChange: () => () => {}, hostById: () => ({ platform: 'darwin' }),
    projectsForHost: () => [], textSizeIndex: 2,
  };
  const page = open(HostFilesPage, { hostId: 'mac', store, palette: {}, strings: { language: 'en' } });
  await settle();
  return { page, calls, copied };
}

test('a partial folder ends with the number listed and the host total in both languages', async () => {
  const { page } = await folderPage(2100);
  assert.match(textOn(page), /docs[\s\S]*Only the first 2 of 2100 items are shown/);
  page.strings = { language: 'zh-CN' };
  assert.match(textOn(page), /docs[\s\S]*只显示前 2 项，共 2100 项/);
  page.aboutToDisappear();
});

test('the folder filter is local, case insensitive and reset by navigation, retaining the real listing count', async () => {
  const { page, calls } = await folderPage();
  const filter = text => all(page, 'TextInput')[0].onChange[0](text);
  filter('nOtE');
  assert.match(textOn(page), /Note.md/);
  assert.doesNotMatch(textOn(page), /docs/);
  assert.match(textOn(page), /first 2/);
  filter('missing');
  assert.match(textOn(page), /Nothing here has that name/);
  assert.doesNotMatch(textOn(page), /folder is empty/);
  assert.deepEqual(calls, ['fs.roots', 'fs.listDir']);
  filter('doc');
  controls(page).find(c => c.label.includes('docs')).press();
  await settle();
  assert.match(textOn(page), /This folder is empty/);
  assert.doesNotMatch(textOn(page), /Nothing here has/);
  assert.equal(page.filter, '');
  page.aboutToDisappear();
});

test('copying a folder or a file uses its exact path and a retired menu cannot copy', async () => {
  const { page, copied } = await folderPage();
  const label = page.copy().copyPath;
  const item = page.menu(page.model().entries.find(e => e.name === 'Note.md')).find(i => i.value === label);
  controls(page).find(c => c.label === label).press();
  item.action();
  assert.deepEqual(copied, ['/p', '/p/Note.md']);
  await page.model().list('/p/docs');
  item.action();
  assert.equal(copied.length, 2);
  page.aboutToDisappear();
});

function folderSession() {
  const opened = [];
  const writes = [];
  const { HostFilesPage } = load('pages/HostFilesPage.ets', {
    ...kit, HostFilesState, hostFilesCopy, scaledFont: n => n, ...load('theme/GitFilesStrings.ets'),
    ...load('theme/HostAdminStrings.ets'), LazyForEach() {},
  });
  const client = new HostSessions('mac', 'Mac', async (raw, bytes, sequence, canSend, mode) => {
    const { id, method, params } = JSON.parse(raw);
    if (method === 'projects.add') {
      writes.push({ id, params, canSend, mode });
      return;
    }
    const result = method === 'fs.roots' ? { home: '/p', sep: '/', roots: [] } :
      { path: params.path, entries: [{ path: params.path + '/note', name: 'note', kind: 'file', readable: true }] };
    client.receive({ type: 'response', id, result });
  }, () => {});
  const store = {
    requireHostClient: () => client, hostConnectionGeneration: () => 1, hostOnline: () => true,
    onHostConnectionChange: () => () => {}, hostById: () => ({ platform: 'darwin' }),
    projectsForHost: () => [{ path: '/p' }], textSizeIndex: 2, allowed: true,
    hostWriteGuard: id => () => id === 'mac' && store.allowed,
  };
  const show = () => open(HostFilesPage, {
    hostId: 'mac', store, palette: {}, strings: { language: 'en' },
    onNewSession: (...args) => opened.push(args),
  });
  const page = show();
  const start = () => controls(page).find(b => b.label === 'New session here').press();
  return { show, page, store, client, opened, writes, start };
}

test('new session uses this folder, adds it once if needed and returns to the same listing', async () => {
  const { show, page, opened, client, writes, start } = folderSession();
  await settle();
  start();
  await settle();
  assert.deepEqual(opened, [['mac', '/p']]);
  assert.equal(writes.length, 0);
  const path = '/p/子 #2';
  await page.files.list(path, true);
  page.filter = 'note';
  page.firstIndex = 3;
  const button = controls(page).find(b => b.label === 'New session here');
  button.press();
  button.press();
  assert.equal(writes.length, 1);
  assert.deepEqual(writes[0].params, { path });
  assert.equal(writes[0].mode, 'noReplay');
  assert.equal(writes[0].canSend(), true);
  client.receive({ type: 'response', id: writes[0].id, result: { path } });
  await settle();
  assert.deepEqual(opened.at(1), ['mac', path]);
  page.aboutToDisappear();
  const returned = show();
  await settle();
  assert.equal(returned.files.path, path);
  assert.equal(returned.files.hidden, true);
  assert.equal(returned.filter, 'note');
  assert.equal(returned.firstIndex, 3);
  returned.aboutToDisappear();
});

test('opening a project checks the owner at dispatch and ignores stale or failed replies', async () => {
  for (const end of ['locked', 'changed', 'back', 'forbidden', 'timeout']) {
    const { page, store, client, opened, writes, start } = folderSession();
    await settle();
    await page.files.list('/new');
    if (end === 'locked') store.allowed = false;
    start();
    if (end === 'locked') {
      assert.equal(writes.length, 0);
    } else {
      const { id, canSend } = writes[0];
      if (end === 'changed' || end === 'back') {
        if (end === 'changed') store.allowed = false;
        else page.aboutToDisappear();
        assert.equal(canSend(), false);
        client.receive({ type: 'response', id, result: { path: '/new' } });
      } else {
        client.receive({ type: 'error', id, error: { code: end, message: end } });
      }
    }
    await settle();
    assert.deepEqual(opened, [], end);
    if (end === 'timeout') assert.equal(page.files.uncertain, true);
    if (end === 'forbidden') assert.equal(page.errorText(), hostFilesCopy('en').hostForbidden);
    page.aboutToDisappear();
  }
});

function transfers() {
  const ops = [];
  const writes = [];
  const pending = [];
  const cancelled = [];
  let diskSize = 0;
  const fileIo = {
    OpenMode: { CREATE: 1, WRITE_ONLY: 2 },
    mkdir: async () => {}, open: async () => { diskSize = 0; return { fd: 3 }; },
    write: async (_, data) => { writes.push(new Uint8Array(data)); diskSize += data.byteLength; return data.byteLength; },
    fsync: async () => {}, close: async () => ops.push('close'), stat: async () => ({ size: diskSize }),
    unlink: async () => ops.push('unlink'), rmdir: async () => ops.push('rmdir'),
  };
  const client = new HostSessions('mac', 'Mac', async (raw, upload, response, guard, mode, gate, chunk) => {
    const { id, method, params } = JSON.parse(raw);
    if (method === 'file.read' || method === 'file.archive') {
      pending.push({ id, method, params, guard, mode, chunk });
      return;
    }
    const result = method === 'fs.roots' ? { home: '/p', sep: '/', roots: [] } :
      { path: '/p', entries: [{ path: '/p/file.bin', name: 'file.bin', kind: 'file', size: 5, readable: true },
        { path: '/p/文 #1', name: '文 #1', kind: 'dir', readable: true }] };
    client.receive({ type: 'response', id, result });
  }, () => {}, id => cancelled.push(id));
  const store = {
    requireHostClient: () => client, hostConnectionGeneration: () => 1, hostOnline: () => true,
    onHostConnectionChange: () => () => {}, hostById: () => ({ platform: 'darwin' }), projectsForHost: () => [],
    hostWriteGuard: () => () => store.allowed, allowed: true, textSizeIndex: 2,
    listProjectFiles: async () => ({ paths: ['sub/file.bin'], truncated: false }),
    gitChangesDetailed: async () => [], canReadProjectFiles: () => true, watchProjectFiles: () => () => {},
    readProjectFile: async (_, __, path) => ({ path, kind: 'media', mediaSize: 5 }),
    gitFileDiff: async () => null,
  };
  const platform = {
    fileIo, util: { generateRandomUUID: () => 'id' },
    shareLocalDeliverables: async (_, files) => {
      ops.push('share:' + files[0].name);
      return store.sharing?.promise ?? !store.fail;
    },
    saveLocalDeliverables: async (_, files, current) => {
      if (store.fail) throw new Error('write');
      if (store.saving) {
        const wait = store.saving;
        store.saving = undefined;
        await wait.promise;
        if (current && !current()) return false;
      }
      ops.push('save:' + files[0].name);
      return true;
    },
    openLocalDeliverable: async (_, file) => { ops.push('preview:' + file.name); },
  };
  const parts = {
    ...kit, ...state, ...drafts, friendlyErrorWords, fileExportError, hostFilesCopy, projectFilesText, ...load('theme/GitFilesStrings.ets'), ...load('theme/HostAdminStrings.ets'),
    ...load('state/HostFileTransfer.ets', { ...kit, ...state, ...platform, hostFilesCopy }),
    scaledFont: n => n, minTouchRegion, LazyForEach() {}, MONO_FONT_FAMILY: 'mono', emptySecuritySnapshot: () => ({ locked: false }),
  };
  const { HostFilesPage } = load('pages/HostFilesPage.ets', parts);
  const { FilePreviewPage } = load('pages/FileEditorPage.ets', parts);
  const { FilesPage } = load('components/FilesPage.ets', { ...parts, ...load('state/AppearancePrefs.ets') });
  const props = { hostId: 'mac', store, palette: {}, strings: { language: 'en' }, language: 'en',
    getUIContext: () => ({ getHostContext: () => ({ tempDir: '/temp' }) }) };
  const host = () => open(HostFilesPage, props);
  const rows = () => open(FilesPage, { ...props, projectPath: '/p' });
  const project = () => {
    const { FilesPage } = load('components/FilesPage.ets', {
      ...parts, ...load('state/AppearancePrefs.ets'), backSteps: {},
    });
    store.listProjectFiles = async () => ({ paths: ['sub/文 #1/notes.txt'] });
    store.gitChangesDetailed = async () => [];
    return open(FilesPage, { ...props, projectPath: '/p' });
  };
  const preview = () => open(FilePreviewPage, { ...props, projectPath: '/p', relativePath: 'sub/file.bin' });
  const reply = (result = {}) => {
    const { id, params } = pending.at(-1);
    const length = params.offset === 0 ? 3 : 2;
    client.receive({ type: 'response', id, result: { kind: 'granted', size: 5, mtimeMs: 1,
      offset: params.offset, length, bytes: Buffer.alloc(length, 7).toString('base64url'), ...result } });
  };
  return { host, rows, project, preview, ops, writes, pending, client, cancelled, store, reply, fileIo };
}

for (const action of ['share', 'save']) {
  test('project row ' + action + ' streams the original without opening a preview', async () => {
    const f = transfers();
    const page = f.rows();
    await settle();
    const words = hostFilesCopy('en');
    const item = () => controls(page).find(b => b.label === (action === 'save' ? words.hostDownload : words.hostShare + '…'));
    assert.equal(item(), undefined, 'no single-file export on a folder');
    page.toggleFolder('sub');
    const button = item();
    button.press();
    button.press();
    await settle();
    assert.equal(page.previewOpen, false);
    assert.equal(f.pending.length, 1);
    assert.equal(f.pending[0].params.projectPath, '/p');
    assert.equal(f.pending[0].params.path, 'sub/file.bin');
    f.reply();
    await settle();
    assert.match(textOn(page), /60%/);
    f.reply();
    await settle();
    assert.ok(f.ops.includes(action + ':file.bin'));
    page.aboutToDisappear();
    await settle();
    assert.deepEqual(f.ops.slice(-2), ['unlink', 'rmdir']);
  });
}

test('only valid, present project files offer localized single-file exports', async () => {
  const f = transfers();
  const page = f.rows();
  await settle();
  page.language = 'zh-CN';
  page.toggleFolder('sub');
  const file = page.visibleRows().find(row => row.path === 'sub/file.bin');
  const exports = row => page.rowMenu(row).map(item => item.value).filter(word => ['分享…', '保存到本机'].includes(word));
  assert.deepEqual(exports(file), ['分享…', '保存到本机']);
  assert.deepEqual(exports({ ...file, gitStatus: 'deleted' }), []);
  for (const path of ['../secret', '/etc/file', '~/file', 'C:/file']) assert.deepEqual(exports({ ...file, path }), []);
  page.aboutToDisappear();
});

const retryButton = page => controls(page).find(b => b.label === 'Retry');

for (const action of ['share', 'save']) {
  test('a project row that changed on the way offers Retry, which starts the same ' + action + ' at zero', async () => {
    const f = transfers();
    const page = f.rows();
    await settle();
    const words = hostFilesCopy('en');
    page.toggleFolder('sub');
    controls(page).find(b => b.label === (action === 'save' ? words.hostDownload : words.hostShare + '…')).press();
    await settle();
    f.reply();
    await settle();
    assert.equal(retryButton(page), undefined, 'not while it downloads');
    f.reply({ mtimeMs: 2 });
    await settle();
    assert.ok(textOn(page).includes(fileExportError('en', 'fileChanged')));
    page.toggleFolder('sub');
    page.query = 'other';
    const retry = retryButton(page);
    retry.press();
    retry.press();
    await settle();
    assert.equal(retryButton(page), undefined);
    assert.ok(!textOn(page).includes(fileExportError('en', 'fileChanged')));
    assert.equal(f.pending.length, 3);
    assert.equal(f.pending[2].params.path, 'sub/file.bin');
    assert.equal(f.pending[2].params.projectPath, '/p');
    assert.equal(f.pending[2].params.offset, 0);
    f.reply({ mtimeMs: 2 });
    await settle();
    f.reply({ mtimeMs: 2 });
    await settle();
    assert.deepEqual(f.ops.filter(op => /^(share|save):/.test(op)), [action + ':file.bin']);
    assert.equal(retryButton(page), undefined);
    page.aboutToDisappear();
  });
}

test('other project row failures and a cancelled download offer no Retry', async () => {
  for (const end of ['hostChanged', 'not_found', 'forbidden', 'offline', 'localWrite', 'cancel']) {
    const f = transfers();
    const page = f.rows();
    await settle();
    page.toggleFolder('sub');
    controls(page).find(b => b.label === hostFilesCopy('en').hostDownload).press();
    await settle();
    if (end === 'hostChanged') f.store.allowed = false;
    if (end === 'localWrite') f.fileIo.write = async () => { throw new Error('full'); };
    if (end === 'cancel') controls(page).find(b => b.label === page.copy().cancel).press();
    else if (end === 'offline') f.client.receive({ type: 'error', id: f.pending[0].id, error: { code: 'offline', message: '' } });
    else f.reply(['not_found', 'forbidden'].includes(end) ? { kind: end } : {});
    await settle();
    assert.equal(page.exportError, end === 'cancel' ? '' : end);
    assert.equal(retryButton(page), undefined, end);
    page.aboutToDisappear();
  }
});

test('a project row Retry goes with its project, page, connection and listed file', async () => {
  for (const end of ['project', 'computer', 'left', 'offline', 'unlisted', 'deleted']) {
    const f = transfers();
    const page = f.rows();
    await settle();
    page.toggleFolder('sub');
    controls(page).find(b => b.label === hostFilesCopy('en').hostDownload).press();
    await settle();
    f.reply();
    await settle();
    f.reply({ mtimeMs: 2 });
    await settle();
    const retry = retryButton(page);
    if (end === 'project') page.projectPath = '/other';
    if (end === 'computer') page.hostId = 'pc';
    if (end === 'project' || end === 'computer') page.projectChanged();
    if (end === 'left') page.aboutToDisappear();
    if (end === 'offline') f.store.hostOnline = () => false;
    if (end === 'unlisted') f.store.listProjectFiles = async () => ({ paths: ['sub/new.bin'], truncated: false });
    if (end === 'deleted') f.store.gitChangesDetailed = async () => [{ path: 'sub/file.bin', status: 'deleted' }];
    if (end === 'unlisted' || end === 'deleted') await page.reload(true);
    await settle();
    assert.equal(retryButton(page), undefined, end);
    retry.press();
    await settle();
    assert.equal(f.pending.length, 2, end);
    page.aboutToDisappear();
  }
});

test('project row exports stop on cancel, project switch or permission loss', async () => {
  for (const end of ['cancel', 'switch', 'revoked']) {
    const f = transfers();
    const page = f.rows();
    await settle();
    page.toggleFolder('sub');
    const share = () => controls(page).find(b => b.label === hostFilesCopy('en').hostShare + '…');
    const item = share();
    item.press();
    await settle();
    if (end === 'cancel') controls(page).find(b => b.label === page.copy().cancel).press();
    if (end === 'switch') {
      page.projectPath = '/other';
      page.projectChanged();
      await settle();
      item.press();
    }
    if (end === 'revoked') f.store.allowed = false;
    f.reply();
    await settle();
    assert.equal(f.pending.length, 1);
    assert.deepEqual(f.ops, ['close', 'unlink', 'rmdir']);
    if (end === 'revoked') assert.ok(textOn(page).includes(fileExportError('en', 'hostChanged')));
    else assert.deepEqual(f.cancelled, [f.pending[0].id]);
    f.store.hostOnline = () => false;
    assert.equal(share(), undefined);
    page.aboutToDisappear();
  }
});

for (const action of ['share', 'save', 'preview']) {
  test('host file ' + action + ' shows progress and removes the temp file at the right time', async () => {
    const f = transfers();
    const page = f.host();
    await settle();
    const task = page.download(page.files.entries[0], action);
    await settle();
    f.reply();
    await settle();
    assert.match(textOn(page), /60%/);
    assert.equal(f.pending[1].params.offset, 3);
    f.reply();
    await task;
    assert.deepEqual(f.writes.map(b => b.length), [3, 2]);
    assert.ok(f.ops.includes(action + ':file.bin'));
    assert.equal(f.ops.includes('unlink'), action === 'save');
    page.aboutToDisappear();
    await settle();
    assert.deepEqual(f.ops.slice(-2), ['unlink', 'rmdir']);
    assert.equal(f.ops.filter(op => op === 'close').length, 1);
  });
}

test('growth checks the received bytes before exporting, with and without a file ID', async () => {
  for (const fileId of ['stable', undefined]) {
    for (const rewrite of [true, false]) {
      const f = transfers();
      const page = f.host();
      await settle();
      const send = (text, size) => f.reply({
        size, fileId, length: text.length, bytes: Buffer.from(text).toString('base64url'),
      });
      const task = page.download(page.files.entries[0], 'save');
      await settle();
      send('abc', 6);
      await settle();
      send(rewrite ? 'DEF' : 'def', 7);
      await settle();
      assert.deepEqual(f.pending.map(p => p.params.offset), [0, 3, 0]);
      assert.equal(f.pending[2].params.length, 3);
      send(rewrite ? 'ABC' : 'abc', 7);
      await task;
      if (rewrite) {
        assert.deepEqual(f.ops, ['close', 'unlink', 'rmdir']);
        assert.equal(page.errorText(), fileExportError('en', 'fileChanged'));
        controls(page).find(b => b.label === 'Retry').press();
        await settle();
        assert.equal(f.pending[3].params.offset, 0);
        send('ABCDEFG', 7);
        await settle();
        assert.equal(Buffer.from(f.writes.at(-1)).toString(), 'ABCDEFG');
      } else {
        assert.equal(Buffer.concat(f.writes).toString(), 'abcdef');
      }
      assert.ok(f.ops.includes('save:file.bin'));
      page.aboutToDisappear();
    }
  }
});

test('project download takes its length from the first read even after an empty preview', async () => {
  for (const stale of [5, 0]) {
    const f = transfers();
    f.store.readProjectFile = async (_, __, path) => ({ path, kind: 'media', mediaSize: stale });
    const page = f.preview();
    await settle();
    const task = page.exportFile('save');
    await settle();
    assert.equal(f.pending[0].params.length, 2 * 1024 * 1024);
    f.reply({ size: 8, length: 8, bytes: Buffer.from('abcdefgh').toString('base64url') });
    await task;
    assert.equal(Buffer.concat(f.writes).toString(), 'abcdefgh');
    assert.ok(f.ops.includes('save:file.bin'));
    page.aboutToDisappear();
  }
});

test('a file conflict discards the partial download and Retry starts the same action at zero', async () => {
  const f = transfers();
  const page = f.host();
  await settle();
  const task = page.download(page.files.entries[0], 'save');
  await settle();
  f.reply();
  await settle();
  const downloads = new HostDownloads(raw => f.client.receive(JSON.parse(raw)), () => {});
  downloads.begin(f.pending.at(-1).id, 2, 2, { kind: 'granted', offset: 3, length: 2, size: 5 });
  await downloads.append(2, Uint8Array.of(7));
  await downloads.end(2, false, { code: 'conflict', message: 'changed' });
  await task;
  assert.deepEqual(f.ops, ['close', 'unlink', 'rmdir']);
  assert.equal(page.errorText(), fileExportError('en', 'fileChanged'));
  controls(page).find(b => b.label === 'Retry').press();
  await settle();
  assert.equal(f.pending.at(-1).params.offset, 0);
  f.reply({ size: 3 });
  await settle();
  assert.ok(f.ops.includes('save:file.bin'));
  page.aboutToDisappear();
});

test('cancel stops the pending request and removes the partial file without handing it off', async () => {
  const f = transfers();
  const page = f.host();
  await settle();
  const task = page.download(page.files.entries[0], 'share');
  await settle();
  f.reply();
  await settle();
  controls(page).find(b => b.label === 'Cancel').press();
  await task;
  assert.deepEqual(f.cancelled, [f.pending[1].id]);
  f.reply();
  assert.deepEqual(f.ops, ['close', 'unlink', 'rmdir']);
  assert.equal(page.errorText(), '');
  assert.equal(page.reading, false);
  page.aboutToDisappear();
});

for (const action of ['share', 'save']) {
  test('project preview ' + action + ' streams the original with the project scope', async () => {
    const f = transfers();
    const page = f.preview();
    await settle();
    const words = hostFilesCopy('en');
    const item = controls(page).find(b => b.label === (action === 'save' ? words.hostDownload : words.hostShare));
    item.press();
    await settle();
    assert.equal(f.pending[0].params.projectPath, '/p');
    assert.equal(f.pending[0].params.path, 'sub/file.bin');
    f.reply();
    await settle();
    assert.match(textOn(page), /60%/);
    f.reply();
    await settle();
    assert.ok(f.ops.includes(action + ':file.bin'));
    page.aboutToDisappear();
    await settle();
    assert.deepEqual(f.ops.slice(-2), ['unlink', 'rmdir']);
  });
}

test('leaving a project preview cancels the request and ignores its late bytes', async () => {
  const f = transfers();
  const page = f.preview();
  await settle();
  const download = page.exportFile('save');
  await settle();
  page.aboutToDisappear();
  await download;
  assert.deepEqual(f.cancelled, [f.pending[0].id]);
  f.reply();
  assert.deepEqual(f.ops, ['close', 'unlink', 'rmdir']);
  assert.equal(f.writes.length, 0);
});

test('a permission change or a changed file stops a project export before handoff', async () => {
  for (const end of ['hostChanged', 'fileChanged', 'not_found', 'forbidden']) {
    const f = transfers();
    const page = f.preview();
    await settle();
    const download = page.exportFile('share');
    await settle();
    f.reply();
    await settle();
    if (end === 'hostChanged') f.store.allowed = false;
    f.reply(end === 'fileChanged' ? { mtimeMs: 2 } : { kind: end });
    await download;
    if (end === 'fileChanged') assert.equal(f.pending.length, 2);
    assert.equal(page.exportError, end);
    assert.ok(textOn(page).includes(fileExportError('en', end)));
    page.language = 'zh-CN';
    assert.ok(textOn(page).includes(fileExportError('zh-CN', end)));
    assert.deepEqual(f.ops, ['close', 'unlink', 'rmdir']);
    page.aboutToDisappear();
  }
});

for (const action of ['share', 'save']) {
  test('a project preview that changed on the way offers Retry, which starts the same ' + action + ' at zero', async () => {
    const f = transfers();
    const page = f.preview();
    await settle();
    const words = hostFilesCopy('en');
    controls(page).find(b => b.label === (action === 'save' ? words.hostDownload : words.hostShare)).press();
    await settle();
    f.reply();
    await settle();
    assert.equal(retryButton(page), undefined, 'not while it downloads');
    f.reply({ mtimeMs: 2 });
    await settle();
    assert.ok(textOn(page).includes(fileExportError('en', 'fileChanged')));
    await page.reload(() => true, true);
    const retry = retryButton(page);
    retry.press();
    retry.press();
    await settle();
    assert.equal(retryButton(page), undefined);
    assert.ok(!textOn(page).includes(fileExportError('en', 'fileChanged')));
    assert.equal(f.pending.length, 3);
    assert.equal(f.pending[2].params.path, 'sub/file.bin');
    assert.equal(f.pending[2].params.projectPath, '/p');
    assert.equal(f.pending[2].params.offset, 0);
    f.reply({ mtimeMs: 2 });
    await settle();
    f.reply({ mtimeMs: 2 });
    await settle();
    assert.deepEqual(f.ops.filter(op => /^(share|save):/.test(op)), [action + ':file.bin']);
    assert.equal(retryButton(page), undefined);
    page.aboutToDisappear();
  });
}

test('other project preview failures and a cancelled download offer no Retry', async () => {
  for (const end of ['hostChanged', 'not_found', 'forbidden', 'offline', 'localWrite', 'cancel']) {
    const f = transfers();
    const page = f.preview();
    await settle();
    const download = page.exportFile('save');
    await settle();
    if (end === 'hostChanged') f.store.allowed = false;
    if (end === 'localWrite') f.fileIo.write = async () => { throw new Error('full'); };
    if (end === 'cancel') controls(page).find(b => b.label === 'Cancel').press();
    else if (end === 'offline') f.client.receive({ type: 'error', id: f.pending[0].id, error: { code: 'offline', message: '' } });
    else f.reply(['not_found', 'forbidden'].includes(end) ? { kind: end } : {});
    await download;
    assert.equal(page.exportError, end === 'cancel' ? '' : end);
    assert.equal(retryButton(page), undefined, end);
    page.aboutToDisappear();
  }
});

test('a project preview Retry goes with its project, page, connection and file', async () => {
  for (const end of ['project', 'computer', 'path', 'left', 'offline', 'missing']) {
    const f = transfers();
    const page = f.preview();
    await settle();
    const download = page.exportFile('save');
    await settle();
    f.reply();
    await settle();
    f.reply({ mtimeMs: 2 });
    await download;
    const retry = retryButton(page);
    if (end === 'project') page.projectPath = '/other';
    if (end === 'computer') page.hostId = 'pc';
    if (end === 'path') page.relativePath = 'sub/other.bin';
    if (end === 'left') page.aboutToDisappear();
    if (end === 'offline') f.store.hostOnline = () => false;
    if (end === 'missing') {
      f.store.readProjectFile = async (_, __, path) => ({ path, kind: 'missing' });
      await page.reload();
    }
    assert.equal(retryButton(page), undefined, end);
    retry.press();
    await settle();
    assert.equal(f.pending.length, 2, end);
    page.aboutToDisappear();
  }
});

test('share and save failures name the failed step and clean up immediately', async () => {
  for (const action of ['share', 'save']) {
    const f = transfers();
    const page = f.host();
    await settle();
    f.store.fail = true;
    const download = page.download(page.files.entries[0], action);
    await settle();
    f.reply();
    await settle();
    f.reply();
    await download;
    assert.equal(page.errorText(), fileExportError('en', action + 'Failed'));
    assert.deepEqual(f.ops.slice(-2), ['unlink', 'rmdir']);
    page.aboutToDisappear();
  }
});

test('returning from the save picker after leaving cannot truncate the destination', async () => {
  const picked = Promise.withResolvers();
  let active = true;
  const picker = {
    DocumentSaveOptions: class {},
    DocumentViewPicker: class { save() { return picked.promise; } },
  };
  const { saveLocalDeliverables } = load('components/ArtifactExportHelper.ets', {
    picker, fileIo: { open: assert.fail, OpenMode: { WRITE_ONLY: 1, TRUNC: 2 } },
  });
  const saving = saveLocalDeliverables({}, [{ name: 'report', path: '/tmp/report' }], () => active);
  active = false;
  picked.resolve(['file://report']);
  assert.equal(await saving, false);
});

test('text sharing uses the preview snapshot and never fetches a newer file or sends a draft', async () => {
  const f = transfers();
  f.store.readProjectFile = async (_, __, path) => ({ path, kind: 'text', text: '鱼', version: 'v1' });
  const page = f.preview();
  await settle();
  await page.exportFile('share');
  assert.equal(f.pending.length, 0);
  assert.equal(new TextDecoder().decode(f.writes[0]), '鱼');
  assert.ok(f.ops.includes('share:file.bin'));
  page.aboutToDisappear();
  await settle();
  assert.deepEqual(f.ops.slice(-2), ['unlink', 'rmdir']);
});

test('saving checks the open source and page before replacing an existing destination', async () => {
  for (const scenario of ['source gone', 'page closed', 'ready']) {
    const ops = [];
    let active = true;
    const picker = {
      DocumentSaveOptions: class {},
      DocumentViewPicker: class { async save() { return ['file://report']; } },
    };
    const fileIo = {
      OpenMode: { READ_ONLY: 0, WRITE_ONLY: 1, TRUNC: 2 },
      async open(path, mode) {
        if (mode === 0) {
          ops.push('source');
          if (scenario === 'source gone') throw new Error('missing');
          if (scenario === 'page closed') active = false;
        } else {
          ops.push('replace');
        }
        return { fd: path };
      },
      async copyFile(from, to) { ops.push([from, to]); },
      async close(file) { ops.push('close ' + file.fd); },
    };
    const { saveLocalDeliverables } = load('components/ArtifactExportHelper.ets', { picker, fileIo });
    const result = saveLocalDeliverables({}, [{ name: 'report', path: '/tmp/report' }], () => active);
    if (scenario === 'source gone') {
      await assert.rejects(result, /missing/);
      assert.deepEqual(ops, ['source']);
    } else if (scenario === 'page closed') {
      assert.equal(await result, false);
      assert.deepEqual(ops, ['source', 'close /tmp/report']);
    } else {
      assert.equal(await result, true);
      assert.deepEqual(ops, ['source', 'replace', ['/tmp/report', 'file://report'],
        'close file://report', 'close /tmp/report']);
    }
  }
});

for (const source of ['current', 'child', 'project']) {
  test('save a ZIP from the ' + source + ' folder with a scoped request and live byte count', async () => {
    const f = transfers();
    const page = source === 'project' ? f.project() : f.host();
    await settle();
    if (source === 'current') controls(page).find(b => b.label === 'Save folder as ZIP').press();
    if (source === 'child') page.menu(page.files.entries[1]).find(i => i.value === 'Save as ZIP…').action();
    if (source === 'project') {
      const folder = { path: 'sub/文 #1', folder: true };
      page.rowMenu(folder).find(i => i.value === 'Download as ZIP…').action();
    }
    await settle();
    assert.equal(f.pending.length, 1);
    const { id, method, params, chunk, mode } = f.pending[0];
    const archiveName = source === 'current' ? 'p.zip' : '文 #1.zip';
    assert.equal(method, 'file.archive');
    assert.equal(mode, 'noReplay');
    assert.deepEqual(params, source === 'project' ?
      { projectPath: '/p', paths: ['sub/文 #1'], archiveName } :
      { paths: [source === 'current' ? '/p' : '/p/文 #1'], archiveName });
    await chunk(Uint8Array.of(80, 75, 3, 4));
    assert.match(textOn(page), /4 B/);
    assert.deepEqual(f.ops, []);
    await chunk(Uint8Array.of(1, 2));
    f.client.receive({ type: 'response', id, result: { kind: 'granted', archiveName, entryCount: 1 } });
    await settle();
    assert.deepEqual(f.writes.map(b => b.length), [4, 2]);
    assert.deepEqual(f.ops, ['close', 'save:' + archiveName, 'unlink', 'rmdir']);
    page.aboutToDisappear();
  });
}

test('cancelling an archive releases the stream and discards its partial file', async () => {
  const f = transfers();
  const page = f.host();
  await settle();
  controls(page).find(b => b.label === 'Save folder as ZIP').press();
  await settle();
  const { id, chunk } = f.pending[0];
  await chunk(Uint8Array.of(1, 2));
  controls(page).find(b => b.label === 'Cancel').press();
  await settle();
  assert.deepEqual(f.cancelled, [id]);
  assert.deepEqual(f.ops, ['close', 'unlink', 'rmdir']);
  assert.equal(page.errorText(), '');
  page.aboutToDisappear();
});

test('cancelling while a ZIP write is in flight closes the file only after the write', async () => {
  const f = transfers();
  const page = f.host();
  const disk = Promise.withResolvers();
  f.fileIo.write = () => disk.promise;
  await settle();
  controls(page).find(b => b.label === 'Save folder as ZIP').press();
  await settle();
  const { id, chunk } = f.pending[0];
  const writing = assert.rejects(chunk(Uint8Array.of(1, 2)), /hostChanged/);
  controls(page).find(b => b.label === 'Cancel').press();
  await settle();
  assert.deepEqual(f.cancelled, [id]);
  assert.deepEqual(f.ops, []);
  disk.resolve(2);
  await writing;
  await settle();
  assert.deepEqual(f.ops, ['close', 'unlink', 'rmdir']);
  assert.equal(page.errorText(), '');
  page.aboutToDisappear();
});

test('empty or refused ZIPs never open the save picker', async () => {
  const f = transfers();
  const page = f.host();
  await settle();
  for (const kind of ['granted', 'not_found']) {
    controls(page).find(b => b.label === 'Save folder as ZIP').press();
    await settle();
    f.client.receive({ type: 'response', id: f.pending.at(-1).id, result: { kind } });
    await settle();
    assert.equal(page.errorText(), fileExportError('en', kind === 'granted' ? 'archiveFailed' : kind));
    assert.deepEqual(f.ops.splice(0), ['close', 'unlink', 'rmdir']);
  }
  page.aboutToDisappear();
});

test('project ZIP action requires a current online folder and cancels when leaving', async () => {
  const f = transfers();
  const page = f.project();
  await settle();
  const folder = { path: 'sub', folder: true };
  const action = row => page.rowMenu(row).find(i => i.value === 'Download as ZIP…');
  assert.equal(action({ path: 'sub/file', folder: false }), undefined);
  const saved = action(folder);
  f.store.hostOnline = () => false;
  assert.equal(action(folder), undefined);
  saved.action();
  await settle();
  assert.equal(f.pending.length, 0);
  f.store.hostOnline = () => true;
  action(folder).action();
  await settle();
  page.aboutToDisappear();
  await settle();
  assert.deepEqual(f.cancelled, [f.pending[0].id]);
  assert.deepEqual(f.ops, ['close', 'unlink', 'rmdir']);
});

test('auto-refresh with unchanged text (with or without version) does not interrupt an active save', async () => {
  for (const version of ['v1', undefined]) {
    const f = transfers();
    f.store.readProjectFile = async (_, __, path) => ({ path, kind: 'text', text: 'hello', size: 5, version });
    const page = f.preview();
    await settle();
    const download = page.exportFile('save');
    await settle();
    f.reply();
    await settle();
    // Quiet auto-refresh arrives mid-save with identical content -> must not disturb the save.
    await page.reload(() => true, true);
    f.reply();
    await download;
    assert.equal(page.exportError, '');
    assert.ok(f.ops.includes('save:file.bin'));
    page.aboutToDisappear();
  }
});

test('auto-refresh with changed text during save stops cleanly, explains fileChanged, and allows Retry', async () => {
  for (const phase of ['downloading', 'picker']) {
    const f = transfers();
    let currentContent = { path: 'sub/file.bin', kind: 'text', text: 'v1', size: 2, version: 'v1' };
    f.store.readProjectFile = async () => ({ ...currentContent });
    const page = f.preview();
    await settle();
    const pickerGate = phase === 'picker' ? Promise.withResolvers() : undefined;
    if (pickerGate) f.store.saving = pickerGate;
    const download = page.exportFile('save');
    await settle();
    f.reply();
    await settle();
    if (phase === 'picker') {
      f.reply();
      await settle();
    }
    // File changes on the computer and auto-refresh updates preview content mid-save.
    currentContent = { path: 'sub/file.bin', kind: 'text', text: 'v2-updated', size: 10, version: 'v2' };
    await page.reload(() => true, true);
    if (phase === 'picker') pickerGate.resolve();
    else f.reply();
    await download;
    assert.equal(page.exportError, 'fileChanged');
    assert.ok(textOn(page).includes(fileExportError('en', 'fileChanged')));
    assert.ok(!f.ops.includes('save:file.bin'));
    const retry = retryButton(page);
    assert.ok(retry, `Retry button must appear for phase=${phase}`);
    retry.press();
    await settle();
    f.reply({ mtimeMs: 2 });
    await settle();
    f.reply({ mtimeMs: 2 });
    await settle();
    assert.equal(page.exportError, '');
    assert.ok(f.ops.includes('save:file.bin'));
    page.aboutToDisappear();
  }
});

test('leaving preview page during an active text save stops quietly with no error message', async () => {
  const f = transfers();
  f.store.readProjectFile = async (_, __, path) => ({ path, kind: 'text', text: 'hello', size: 5, version: 'v1' });
  const page = f.preview();
  await settle();
  const download = page.exportFile('save');
  await settle();
  page.aboutToDisappear();
  await download;
  assert.equal(page.exportError, '');
  assert.deepEqual(f.ops, ['close', 'unlink', 'rmdir']);
});

test('project file list failure offers Retry on initial load and keeps existing list when a refresh fails', async () => {
  const f = transfers();
  let reads = 0;
  let shouldFail = true;
  f.store.listProjectFiles = async () => {
    reads++;
    if (shouldFail) throw new Error('offline');
    return { paths: ['sub/file.bin', 'README.md'], truncated: false };
  };
  const page = f.rows();
  await settle();
  assert.equal(reads, 1);
  assert.equal(page.hasListing, false);
  assert.ok(textOn(page).includes(page.errorText) && page.errorText.length > 0);
  const initialRetry = retryButton(page);
  assert.ok(initialRetry, 'initial error must offer Retry button');

  // Tapping Retry reloads the current project directory and displays the list.
  shouldFail = false;
  initialRetry.press();
  await settle();
  assert.equal(reads, 2);
  assert.equal(page.hasListing, true);
  assert.equal(page.errorText, '');
  assert.ok(textOn(page).includes('README.md'));

  // A subsequent manual refresh failure keeps the existing list visible alongside an inline Retry banner.
  shouldFail = true;
  await page.reload();
  await settle();
  assert.equal(reads, 3);
  assert.equal(page.hasListing, true);
  assert.ok(page.errorText.length > 0);
  const shown = textOn(page);
  assert.ok(shown.includes('README.md'), 'existing file list must remain visible on refresh failure');
  assert.ok(shown.includes(page.errorText), 'refresh error must still be shown');
  const refreshRetry = retryButton(page);
  assert.ok(refreshRetry, 'inline refresh error must offer Retry');

  // Tapping inline Retry recovers and clears the error.
  shouldFail = false;
  refreshRetry.press();
  await settle();
  assert.equal(reads, 4);
  assert.equal(page.errorText, '');
  assert.ok(textOn(page).includes('README.md'));
  page.aboutToDisappear();
});

test('HostFilesPage offers Retry on failed directory read and failed file read, re-reads same target, and disables Retry offline', async () => {
  // 1. Directory read fails -> shows Retry, disabled offline, re-reads same directory online.
  {
    const dirCalls = [];
    let failSub = true;
    let online = true;
    const { HostFilesPage } = load('pages/HostFilesPage.ets', {
      ...kit, HostFilesState, hostFilesCopy, fileExportError, scaledFont: n => n,
      ...load('theme/GitFilesStrings.ets'), ...load('theme/HostAdminStrings.ets'),
      LazyForEach(source, draw) { for (let i = 0; i < source.totalCount(); i++) draw(source.getData(i)); },
    });
    const client = new HostSessions('mac', 'Mac', async raw => {
      const { id, method, params } = JSON.parse(raw);
      if (method === 'fs.roots') {
        client.receive({ type: 'response', id, result: { home: '/p', sep: '/', roots: [] } });
        return;
      }
      if (method === 'fs.listDir') {
        dirCalls.push(params.path);
        if (params.path === '/p/sub' && failSub) {
          client.receive({ type: 'error', id, error: { code: 'timeout', message: 'timeout' } });
          return;
        }
        const entries = params.path === '/p'
          ? [{ path: '/p/sub', name: 'sub', kind: 'dir', readable: true }]
          : [{ path: '/p/sub/readme.md', name: 'readme.md', kind: 'file', readable: true, size: 10 }];
        client.receive({ type: 'response', id, result: { path: params.path, entries, truncated: false } });
      }
    }, () => {});
    const store = {
      requireHostClient: () => client, hostConnectionGeneration: () => 1, hostOnline: () => online,
      onHostConnectionChange: () => () => {}, hostById: () => ({ platform: 'darwin' }),
      projectsForHost: () => [], textSizeIndex: 2,
    };
    const page = open(HostFilesPage, { hostId: 'mac', store, palette: {}, strings: { language: 'en' } });
    await settle();
    await page.files.list('/p/sub');
    await settle();
    assert.ok(page.errorText().length > 0);
    assert.ok(retryButton(page), 'directory read failure must offer Retry');

    online = false;
    assert.equal(retryButton(page), undefined, 'Retry must be disabled when offline');

    online = true;
    failSub = false;
    retryButton(page).press();
    await settle();
    assert.deepEqual(dirCalls, ['/p', '/p/sub', '/p/sub']);
    assert.equal(page.errorText(), '');
    assert.match(textOn(page), /readme.md/);
    page.aboutToDisappear();
  }

  // 2. File read (edit) fails with timeout -> shows Retry, disabled offline, re-reads same file online.
  {
    const readPaths = [];
    let failRead = true;
    let online = true;
    const { HostFilesPage } = load('pages/HostFilesPage.ets', {
      ...kit, HostFilesState, hostFilesCopy, fileExportError, scaledFont: n => n,
      ...load('theme/GitFilesStrings.ets'), ...load('theme/HostAdminStrings.ets'),
      LazyForEach(source, draw) { for (let i = 0; i < source.totalCount(); i++) draw(source.getData(i)); },
    });
    const client = new HostSessions('mac', 'Mac', async raw => {
      const { id, method, params } = JSON.parse(raw);
      if (method === 'fs.roots') {
        client.receive({ type: 'response', id, result: { home: '/p', sep: '/', roots: [] } });
        return;
      }
      if (method === 'fs.listDir') {
        client.receive({ type: 'response', id, result: { path: '/p', entries: [
          { path: '/p/notes.txt', name: 'notes.txt', kind: 'file', readable: true, writable: true, size: 5 },
        ], truncated: false } });
        return;
      }
      if (method === 'fs.read') {
        readPaths.push(params.path);
        if (failRead) {
          client.receive({ type: 'error', id, error: { code: 'timeout', message: 'timeout' } });
          return;
        }
        client.receive({ type: 'response', id, result: {
          path: '/p/notes.txt', kind: 'text', text: 'hello', version: 'v1', editable: true,
        } });
      }
    }, () => {});
    const store = {
      requireHostClient: () => client, hostConnectionGeneration: () => 1, hostOnline: () => online,
      onHostConnectionChange: () => () => {}, hostById: () => ({ platform: 'darwin' }),
      projectsForHost: () => [], textSizeIndex: 2,
    };
    const page = open(HostFilesPage, { hostId: 'mac', store, palette: {}, strings: { language: 'en' } });
    await settle();
    await page.edit(page.files.entries[0]);
    await settle();
    assert.ok(page.errorText().length > 0);
    assert.ok(retryButton(page), 'file read failure must offer Retry');

    online = false;
    assert.equal(retryButton(page), undefined, 'file Retry must be disabled when offline');

    online = true;
    failRead = false;
    retryButton(page).press();
    await settle();
    assert.deepEqual(readPaths, ['/p/notes.txt', '/p/notes.txt']);
    assert.equal(page.editing, true);
    page.aboutToDisappear();
  }

  // 3. Host file download/preview timeout -> shows Retry, disabled offline, re-reads same file at offset 0.
  {
    const f = transfers();
    const page = f.host();
    await settle();
    const task = page.download(page.files.entries[0], 'preview');
    await settle();
    f.client.receive({ type: 'error', id: f.pending[0].id, error: { code: 'timeout', message: 'timeout' } });
    await task;
    assert.equal(page.errorText(), fileExportError('en', 'timeout'));
    assert.ok(retryButton(page), 'timeout download failure must offer Retry');

    f.store.hostOnline = () => false;
    assert.equal(retryButton(page), undefined, 'download Retry must be disabled offline');

    f.store.hostOnline = () => true;
    retryButton(page).press();
    await settle();
    assert.equal(f.pending.length, 2);
    assert.equal(f.pending[1].params.path, '/p/file.bin');
    assert.equal(f.pending[1].params.offset, 0);
    f.reply({ size: 3 });
    await settle();
    assert.ok(f.ops.includes('preview:file.bin'));
    page.aboutToDisappear();
  }
});

test('FilesPage Changes-only Retry matches nearby styling and disables while offline', async () => {
  const f = transfers();
  let online = true;
  let changesCalls = 0;
  let failChanges = true;
  f.store.hostOnline = () => online;
  f.store.gitChangesDetailed = async () => {
    changesCalls++;
    if (failChanges) throw new Error('timeout');
    return [{ path: 'sub/file.bin', status: 'modified' }];
  };
  const page = f.rows();
  page.palette = { control: '#0a6', controlTint: '#e6f' };
  await settle();
  assert.equal(page.hasListing, true);
  assert.equal(page.changesMap, null);

  // Switch to Changes-only view while changes failed to load.
  page.changesOnly = true;
  assert.ok(textOn(page).includes(projectFilesText('en').changesFailed));
  const onlineRetry = retryButton(page);
  assert.ok(onlineRetry, 'Changes-only error offers Retry while online');
  const onlineBtn = all(page, 'Button').at(-1);
  assert.deepEqual(onlineBtn.enabled, [true]);
  assert.deepEqual(onlineBtn.constraintSize, [{ minHeight: 36 }]);
  assert.deepEqual(onlineBtn.padding, [{ left: 12, right: 12, top: 6, bottom: 6 }]);
  assert.deepEqual(onlineBtn.responseRegion, [minTouchRegion(36)]);
  assert.deepEqual(onlineBtn.fontSize, [14]);
  assert.deepEqual(onlineBtn.fontColor, ['#0a6']);
  assert.deepEqual(onlineBtn.backgroundColor, ['#e6f']);

  // While offline with cached listing and Changes-only empty state, Retry is rendered disabled.
  online = false;
  assert.ok(textOn(page).includes(projectFilesText('en').changesFailed));
  assert.equal(retryButton(page), undefined, 'Changes-only Retry must be disabled while offline');
  assert.deepEqual(all(page, 'Button').at(-1).enabled, [false]);

  // Back online, tapping Retry reloads git changes and shows the changed file.
  online = true;
  failChanges = false;
  retryButton(page).press();
  await settle();
  assert.equal(changesCalls, 2);
  assert.equal(page.changesMap?.size, 1);
  assert.ok(textOn(page).includes('file.bin'));
  page.aboutToDisappear();
});

test('FilesPage and FilePreviewPage disable Retry buttons while offline', async () => {
  // FilesPage inline refresh failure Retry disabled offline.
  {
    const f = transfers();
    const page = f.rows();
    await settle();
    f.store.listProjectFiles = async () => { throw new Error('timeout'); };
    await page.reload();
    await settle();
    assert.ok(retryButton(page), 'inline refresh error offers Retry while online');
    f.store.hostOnline = () => false;
    assert.equal(retryButton(page), undefined, 'inline refresh Retry disabled while offline');
    page.aboutToDisappear();
  }

  // FilePreviewPage read failure Retry disabled offline.
  {
    const f = transfers();
    f.store.readProjectFile = async () => { throw new Error('timeout'); };
    const page = f.preview();
    await settle();
    assert.ok(retryButton(page), 'file preview read error offers Retry while online');
    f.store.hostOnline = () => false;
    assert.equal(retryButton(page), undefined, 'file preview Retry disabled while offline');
    page.aboutToDisappear();
  }
});


test('tapping an unreadable host file after a failed download shows only forbidden with no Retry', async () => {
  const pending = [];
  let failOpen = false;
  const fileIo = {
    OpenMode: { CREATE: 1, WRITE_ONLY: 2 },
    mkdir: async () => { if (failOpen) throw new Error('disk full'); },
    open: async () => ({ fd: 3 }),
    write: async (_, data) => data.byteLength,
    fsync: async () => {},
    close: async () => {},
    stat: async () => ({ size: 0 }),
    unlink: async () => {},
    rmdir: async () => {},
  };
  const client = new HostSessions('mac', 'Mac', async (raw, upload, response, guard, mode, gate, chunk) => {
    const { id, method } = JSON.parse(raw);
    if (method === 'file.read') {
      pending.push({ id, method, guard, mode, chunk });
      return;
    }
    const result = method === 'fs.roots'
      ? { home: '/p', sep: '/', roots: [] }
      : {
          path: '/p',
          entries: [
            { path: '/p/a.bin', name: 'a.bin', kind: 'file', size: 5, readable: true },
            { path: '/p/secret.bin', name: 'secret.bin', kind: 'file', size: 5, readable: false },
          ],
        };
    client.receive({ type: 'response', id, result });
  }, () => {});
  const store = {
    requireHostClient: () => client,
    hostConnectionGeneration: () => 1,
    hostOnline: () => true,
    onHostConnectionChange: () => () => {},
    hostById: () => ({ platform: 'darwin' }),
    projectsForHost: () => [],
    hostWriteGuard: () => () => true,
    textSizeIndex: 2,
    fileDraftRevision: 1,
  };
  const platform = {
    fileIo,
    util: { generateRandomUUID: () => 'id' },
    shareLocalDeliverables: async () => true,
    saveLocalDeliverables: async () => true,
    openLocalDeliverable: async () => {},
  };
  const { HostFilesPage } = load('pages/HostFilesPage.ets', {
    ...kit, ...state, ...drafts, friendlyErrorWords, fileExportError, hostFilesCopy,
    ...load('theme/GitFilesStrings.ets'), ...load('theme/HostAdminStrings.ets'),
    ...load('state/HostFileTransfer.ets', { ...kit, ...state, ...platform, hostFilesCopy }),
    scaledFont: n => n,
    LazyForEach(source, draw) {
      for (let i = 0; i < source.totalCount(); i++) draw(source.getData(i));
    },
  });
  const page = open(HostFilesPage, {
    hostId: 'mac', store, palette: {}, strings: { language: 'en' },
    getUIContext: () => ({ getHostContext: () => ({ tempDir: '/temp' }) }),
  });
  await settle();

  // 1. Download a.bin fails with timeout -> shows timeout error and Retry button.
  controls(page).find(c => c.label.includes('a.bin')).press();
  await settle();
  assert.equal(pending.length, 1);
  client.receive({ type: 'error', id: pending[0].id, error: { code: 'timeout', message: 'timeout' } });
  await settle();
  assert.equal(page.errorText(), fileExportError('en', 'timeout'));
  assert.ok(retryButton(page), 'failed download must show Retry');

  // 2. Tap unreadable secret.bin -> shows only forbidden, no Retry button.
  controls(page).find(c => c.label.includes('secret.bin')).press();
  await settle();
  assert.equal(page.errorText(), hostFilesCopy('en').hostForbidden);
  assert.ok(textOn(page).includes(hostFilesCopy('en').hostForbidden));
  assert.equal(retryButton(page), undefined, 'forbidden error must not keep prior download Retry');
  page.strings = { language: 'zh-CN' };
  assert.ok(textOn(page).includes(hostFilesCopy('zh-CN').hostForbidden));
  assert.equal(controls(page).find(b => b.label === '重试'), undefined);
  page.strings = { language: 'en' };

  // 3. A subsequent pre-download failure (localWrite) must not inherit stale files.error into Retry.
  failOpen = true;
  await page.download(page.files.entries[0], 'preview');
  await settle();
  assert.equal(page.errorText(), fileExportError('en', 'localWrite'));
  assert.equal(retryButton(page), undefined, 'localWrite must not inherit stale timeout Retry');

  // 4. download() catch fallback clears retryAction and shows offline without Retry.
  failOpen = false;
  const second = page.download(page.files.entries[0], 'preview');
  await settle();
  assert.equal(pending.length, 2);
  client.receive({ type: 'error', id: pending[1].id, error: { code: 'timeout', message: 'timeout' } });
  await second;
  assert.ok(retryButton(page));
  const savedUiContext = page.getUIContext;
  page.getUIContext = () => { throw new Error('no context'); };
  await page.download(page.files.entries[0], 'preview');
  page.getUIContext = savedUiContext;
  assert.equal(page.errorText(), load('theme/HostAdminStrings.ets').hostAdminStrings('en').hostOfflineNotice);
  assert.equal(retryButton(page), undefined, 'download catch must not keep Retry');

  // 5. draftOwnerChanged() -> openHost() clears localError and retryAction immediately.
  page.localError = 'forbidden';
  page.retryAction = () => {};
  store.fileDraftRevision = 2;
  page.draftOwnerChanged();
  assert.equal(page.localError, '');
  assert.equal(page.retryAction, undefined);

  page.aboutToDisappear();
});

test('saving a folder as ZIP clears prior files.error and pre-download cancel never resurfaces stale error or Retry', async () => {
  const f = transfers();
  let statFail = '';
  let openGate = null;
  const origOpen = f.fileIo.open;
  f.fileIo.open = async (...args) => {
    if (openGate) {
      const gate = openGate;
      openGate = null;
      await gate.promise;
    }
    return origOpen(...args);
  };
  // Intercept fs.stat / fs.rename so we can leave real HostFilesState errors like mkdir timeout or rename busy.
  const client = new HostSessions('mac', 'Mac', async (raw, upload, response, guard, mode, gate, chunk) => {
    const { id, method, params } = JSON.parse(raw);
    if (method === 'file.read' || method === 'file.archive') {
      f.pending.push({ id, method, params, guard, mode, chunk });
      return;
    }
    if (method === 'fs.stat' && statFail) {
      client.receive({ type: 'error', id, error: { code: statFail, message: statFail } });
      return;
    }
    if (method === 'fs.rename' && statFail) {
      client.receive({ type: 'error', id, error: { code: statFail, message: statFail } });
      return;
    }
    const result = method === 'fs.roots' ? { home: '/p', sep: '/', roots: [] } :
      { path: '/p', entries: [
        { path: '/p/file.bin', name: 'file.bin', kind: 'file', size: 5, readable: true },
        { path: '/p/sub', name: 'sub', kind: 'dir', readable: true },
      ] };
    client.receive({ type: 'response', id, result });
  }, () => {}, id => f.cancelled.push(id));
  f.store.requireHostClient = () => client;
  const page = f.host();
  await settle();

  // 1. New folder fs.stat times out -> leaves files.error = 'timeout' with no Retry button.
  statFail = 'timeout';
  await page.files.name(null, 'newdir');
  await settle();
  assert.equal(page.files.error, 'timeout');
  assert.equal(page.errorText(), fileExportError('en', 'timeout'));
  assert.equal(retryButton(page), undefined);

  // 2. Tap file download and cancel while openHostDownload is still running (before files.download starts).
  const gate = Promise.withResolvers();
  openGate = gate;
  const cancelledDownload = page.download(page.files.entries[0], 'preview');
  await settle();
  assert.equal(f.pending.length, 0, 'files.download has not started yet');
  const cancelBtn = controls(page).find(b => b.label === 'Cancel');
  assert.ok(cancelBtn, 'Cancel button is shown during openHostDownload');
  cancelBtn.press();
  gate.resolve();
  await cancelledDownload;
  await settle();
  assert.equal(f.pending.length, 0, 'cancelled before file.read is sent');
  assert.equal(page.files.error, '', 'stale prior files.error must not linger after pre-download cancel');
  assert.equal(page.errorText(), '', 'stale prior error text must not reappear');
  assert.equal(retryButton(page), undefined, 'pre-download cancel must never pair stale error with Retry');
  assert.deepEqual(f.ops.splice(0), ['close', 'unlink', 'rmdir']);

  // 3. Leave files.error = 'busy' (e.g. failed rename), then Save folder as ZIP succeeds -> clears files.error.
  statFail = 'busy';
  await page.files.name(page.files.entries[0], 'renamed.bin');
  await settle();
  assert.equal(page.files.error, 'busy');
  assert.equal(page.errorText(), fileExportError('en', 'busy'));

  controls(page).find(b => b.label === 'Save folder as ZIP').press();
  await settle();
  assert.equal(f.pending.length, 1);
  assert.equal(f.pending[0].method, 'file.archive');
  client.receive({ type: 'response', id: f.pending[0].id, result: { kind: 'granted', bytes: Buffer.from('PK').toString('base64') } });
  await settle();
  assert.ok(f.ops.includes('save:p.zip'));
  assert.equal(page.files.error, '', 'successful Save folder as ZIP must clear prior files.error');
  assert.equal(page.errorText(), '', 'successful Save folder as ZIP must leave no stale error banner');
  assert.equal(retryButton(page), undefined);

  // 4. Failed single-file download leaves files.error + Retry; saving a subfolder as ZIP clears both.
  const failedDownload = page.download(page.files.entries[0], 'preview');
  await settle();
  assert.equal(f.pending.length, 2);
  assert.equal(f.pending[1].method, 'file.read');
  client.receive({ type: 'error', id: f.pending[1].id, error: { code: 'timeout', message: 'timeout' } });
  await failedDownload;
  await settle();
  assert.equal(page.files.error, 'timeout');
  assert.ok(retryButton(page), 'real download timeout still offers Retry');

  page.menu(page.files.entries[1]).find(i => i.value === hostFilesCopy('en').hostSaveZip).action();
  await settle();
  assert.equal(f.pending.length, 3);
  assert.equal(f.pending[2].method, 'file.archive');
  client.receive({ type: 'response', id: f.pending[2].id, result: { kind: 'granted', bytes: Buffer.from('PK').toString('base64') } });
  await settle();
  assert.ok(f.ops.includes('save:sub.zip'));
  assert.equal(page.files.error, '', 'successful subfolder Save as ZIP must clear prior download error');
  assert.equal(page.errorText(), '');
  assert.equal(retryButton(page), undefined);
  page.aboutToDisappear();
});
