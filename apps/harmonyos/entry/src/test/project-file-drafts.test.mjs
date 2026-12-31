import assert from 'node:assert/strict';
import test from 'node:test';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { all, controls, load, mountedComponent, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import * as drafts from '../main/ets/state/FileDrafts.ts';
import * as protocol from '../main/ets/state/GitFilesProtocol.ts';
import { BackSteps } from '../main/ets/state/BackSteps.ts';
import { friendlyErrorWords } from '../main/ets/state/ErrorWords.ts';
import { HostCallError } from '../main/ets/state/HostSessions.ts';
import { HostFilesState } from '../main/ets/state/HostFilesState.ts';
import { projectFilesText } from '../main/ets/yuyu/YuyuProjectToolsText.ts';
import { hostFilesCopy } from '../main/ets/yuyu/YuyuHostFilesText.ts';
import { openApp } from './app-store.mjs';

const copied = [];
const pasteboard = {
  createData: (_, text) => text,
  getSystemPasteboard: () => ({ setData: async text => copied.push(text) }),
};
const parts = {
  emptySecuritySnapshot: () => ({ locked: false }), pasteboard, HostCallError, friendlyErrorWords, projectFilesText, ...load('state/AppearancePrefs.ets'),
  ...kit, ...protocol, ...drafts, hostFilesCopy, ...load('theme/GitFilesStrings.ets'),
  scaledFont: n => n, MONO_FONT_FAMILY: 'mono',
};
const { FilePreviewPage, FileEditorPage, FileDraftReview, confirmFileDrafts } = load('pages/FileEditorPage.ets', parts);
const backSteps = new BackSteps();
const { FilesPage } = load('components/FilesPage.ets', { ...parts, backSteps, FilePreviewPage, FileDraftReview, confirmFileDrafts });
const settle = () => new Promise(resolve => setImmediate(resolve));
const save = editor => controls(editor).find(b => b.label === editor.copy().save);
const press = (editor, label) => controls(editor).findLast(b => b.label === label).press();
const note = 'sub/note.txt';

async function project(edit = true) {
  const accountSession = { state: { status: 'signedOut' } };
  let instance = 'official';
  const { store, disk } = openApp(new Map(), {
    accountSession, currentHostStorageScope: () => instance,
    ...protocol, LiveHost: { async forgetHost() { if (f.forgetFails) throw new Error('locked'); } },
    removeAgentInboxHost: state => state, relayRegions: { setHostRoutePreference() {}, accountChanged() {} },
    homeHostFoldKey: id => 'host:' + id,
  });
  const f = {
    store, disk, writes: [], changes: [], dialogs: [],
    switchTo(id, server = 'official') {
      instance = server;
      accountSession.state = { status: id ? 'signedIn' : 'signedOut', reading: { account: { id: id || 'old' } } };
      store.accountChanged();
    },
    content: { kind: 'text', text: 'A', version: 'v1', editable: true },
    async mount(projectPath = '/p', hostId = 'h1') {
      f.editor?.aboutToDisappear?.();
      f.preview?.aboutToDisappear?.();
      f.page?.aboutToDisappear?.();
      f.page = open(FilesPage, { store, hostId, projectPath, palette: {}, getUIContext: () => ({
        getPromptAction: () => ({
          showDialog: async options => {
            f.dialogs.push(options);
            if (f.dialogAnswer) return f.dialogAnswer.promise;
            return { index: f.choice ?? 0 };
          },
        }),
      }) });
      await settle();
      await f.draw();
    },
    async draw() {
      f.preview = mountedComponent(f.page, FilePreviewPage);
      await settle();
      f.editor = mountedComponent(f.page, FileEditorPage);
    },
    async edit(path = note) {
      store.searchProjectFiles = async () => ({ matches: [{ path, text: 'A', line: 1 }] });
      await f.page.runContentSearch(f.page.query = '?A');
      controls(f.page).find(b => b.label === '1 A').press();
      await f.draw();
      assert.equal(f.preview.relativePath, path);
      if (!f.editor) {
        controls(f.page).find(b => b.label.endsWith(f.preview.copy().editAction)).press();
        await f.draw();
      }
      assert.ok(f.editor);
      return f.editor;
    },
    async reopen(path = note) {
      const preview = open(FilePreviewPage, {
        store, hostId: 'h1', projectPath: '/p', relativePath: path, editOnOpen: true, palette: {},
      });
      await settle();
      return mountedComponent(preview, FileEditorPage);
    },
  };
  store.botShareQueue = () => ({ accountChanged() {}, removeHost() {} });
  store.connections.get('h1').accountChanged = () => {};
  store.closePairingSheet = () => {};
  store.refreshDevices = () => {};
  store.listProjectFiles = async () => ({ paths: [note] });
  store.gitChangesDetailed = async () => [];
  store.gitFileDiff = async (_, __, path) => ({ path, oldText: 'git', newText: 'A', binary: false });
  store.readProjectFile = async (_, __, path) => {
    if (f.readError) throw new Error('offline');
    return { path, ...f.content };
  };
  store.showToast = () => {};
  store.hostOnline = () => !f.offline;
  store.clients.get('h1').call = async ({ method, params }) => {
    if (method === 'bots.list') return { result: { bots: [] } };
    if (method === 'files.watch' || method === 'files.unwatch') return {};
    if (method === 'files.write') {
      f.writes.push(params);
      if (f.pending) await f.pending.promise;
      if (f.failure) throw f.failure;
      return { result: f.receipt ?? { version: 'v2', size: params.text.length } };
    }
    f.changes.push([method, params]);
    if (f.failure) throw f.failure;
    if (f.changing) await f.changing.promise;
    return { result: {} };
  };
  await f.mount();
  if (edit) {
    await f.edit();
    f.editor.applyTextChange('B', true);
  }
  return f;
}

test('599 to 600 to 599 recreates all three pages with the original project draft and version', async () => {
  const f = await project();
  let split = kit.resolveAdaptiveLayout(599).isSplit;
  for (const width of [600, 599]) {
    const layout = kit.resolveAdaptiveLayout(width);
    assert.notEqual(layout.isSplit, split);
    split = layout.isSplit;
    const previous = [f.page, f.preview, f.editor];
    await f.mount();
    assert.equal(f.page.previewPath, note);
    assert.equal(f.preview.editing, true);
    assert.ok(previous.every(page => ![f.page, f.preview, f.editor].includes(page)));
    assert.deepEqual([f.editor.text, f.editor.savedText, f.editor.currentVersion, f.editor.baselineOldText],
      ['B', 'A', 'v1', 'git']);
  }
  await f.editor.saveFile(false);
  assert.deepEqual(f.writes, [{ projectPath: '/p', path: note, text: 'B', version: 'v1' }]);
  assert.equal(f.editor.currentVersion, 'v2');
  await f.mount();
  assert.equal(f.page.previewOpen, false);
});

test('a newer read cannot rebase a draft or grant overwrite after a rebuild', async () => {
  const f = await project();
  f.content = { ...f.content, text: 'C', version: 'v3' };
  f.failure = new HostCallError('conflict', 'changed');
  const editor = await f.reopen();
  await editor.saveFile(false);
  assert.equal(f.writes[0].version, 'v1');
  assert.equal(editor.conflictConfirmOpen, true);
  press(editor, editor.copy().cancel);
  assert.equal(editor.text, 'B');
  await editor.saveFile(false);
  const next = await f.reopen();
  await next.saveFile(true);
  await editor.saveFile(true);
  assert.deepEqual(f.writes.map(w => w.version), ['v1', 'v1']);
  await next.saveFile(false);
  assert.equal(next.conflictConfirmOpen, true);
  f.readError = true;
  await next.reloadLatestFromHost();
  assert.equal(next.text, 'B');
  f.readError = false;
  f.content.path = 'other.txt';
  await next.reloadLatestFromHost();
  assert.equal(next.text, 'B');
  delete f.content.path;
  await next.reloadLatestFromHost();
  assert.deepEqual([next.text, next.currentVersion, next.isDirty()], ['C', 'v3', false]);
  await f.mount();
  assert.equal(f.page.previewOpen, false);
});

test('only an explicit project conflict overwrite submits null, once', async () => {
  const f = await project();
  f.failure = new HostCallError('conflict', 'changed');
  await f.editor.saveFile(false);
  assert.ok(controls(f.editor).some(b => b.label === f.editor.copy().keepMine));
  f.failure = undefined;
  await f.editor.saveFile(true);
  await f.editor.saveFile(true);
  assert.deepEqual(f.writes.map(w => w.version), ['v1', null]);
  f.editor.applyTextChange('again', true);
  const next = await f.reopen();
  assert.deepEqual([next.text, next.savedText, next.currentVersion], ['again', 'B', 'v2']);
});

for (const reason of ['offline', 'timeout', 'missing version', 'missing size', 'cancelled']) {
  test('undo during a project write with ' + reason + ' still prompts and survives a rejected retry', async () => {
    const f = await project();
    f.pending = Promise.withResolvers();
    const writing = f.editor.saveFile(false);
    assert.equal(f.writes[0].text, 'B');
    f.editor.performUndo();
    if (reason === 'missing version') f.receipt = { size: 1 };
    else if (reason === 'missing size') f.receipt = { version: 'v2' };
    else f.failure = new Error(reason);
    f.pending.resolve();
    await writing;
    assert.equal(f.editor.currentVersion, 'v1');
    assert.ok(save(f.editor), 'the host may have written B');
    f.editor.handleCancelTap();
    assert.ok(f.editor.unsavedConfirmOpen);
    press(f.editor, f.editor.copy().cancel);
    await f.mount();
    assert.equal(f.editor.text, 'A');
    assert.ok(save(f.editor));
    f.failure = new HostCallError('forbidden', 'denied');
    await f.editor.saveFile(false);
    assert.ok(save(f.editor));
    f.editor.handleCancelTap();
    assert.ok(f.editor.unsavedConfirmOpen);
  });
}

for (const reason of ['forbidden', 'before send']) {
  test('a project write rejected ' + reason + ' allows a clean undo', async () => {
    const f = await project();
    if (reason === 'before send') f.offline = true;
    else f.failure = new HostCallError(reason, reason);
    await f.editor.saveFile(false);
    assert.equal(f.writes.length, f.offline ? 0 : 1);
    const editor = await f.reopen();
    assert.equal(editor.text, 'B');
    editor.applyTextChange('A', true);
    assert.equal(save(editor), undefined);
    await f.mount();
    assert.equal(f.page.previewOpen, false);
  });
}

test('a successful project write keeps later edits open against the submitted version', async () => {
  const f = await project();
  f.pending = Promise.withResolvers();
  f.editor.handleCancelTap();
  press(f.editor, f.editor.copy().save);
  f.editor.applyTextChange('', true);
  f.pending.resolve();
  await settle();
  assert.equal(f.preview.editing, true);
  const editor = await f.reopen();
  assert.deepEqual([editor.text, editor.savedText, editor.currentVersion], ['', 'B', 'v2']);
});

test('a late receipt cannot clear a restored draft or resurrect a discarded one', async () => {
  const f = await project();
  f.pending = Promise.withResolvers();
  const old = f.editor;
  const writing = old.saveFile(false);
  old.performUndo();
  await f.mount();
  assert.ok(f.editor && save(f.editor));
  f.editor.handleCancelTap();
  press(f.editor, f.editor.copy().dontSave);
  old.applyTextChange('stale', true);
  f.pending.resolve();
  await writing;
  await f.mount();
  assert.equal(f.page.previewOpen, false);
  assert.equal((await f.reopen()).text, 'A');
});

test('all four project file sheets notify a recording composer before covering it', async t => {
  const f = await project();
  const sheets = all(f.page, 'Column').map(c => c.bindSheet).filter(Boolean);
  let covered = 0;
  t.after(backSteps.watchCover(() => { covered++; }));
  for (const name of ['ReviewSheet', 'FilePreviewBuilder', 'PromptDialogSheet', 'DeleteConfirmSheet']) {
    const binding = sheets.find(([, builder]) => builder === f.page[name]);
    assert.ok(binding, name);
    const before = covered;
    binding[2].onWillAppear?.();
    assert.equal(covered, before + 1, name);
  }
});

test('dismissing a project preview asks before discarding, cancelling or saving', async () => {
  const f = await project();
  const dismiss = () => {
    const options = all(f.page, 'Column').find(c => c.bindSheet?.[0]).bindSheet[2];
    assert.equal(typeof options.onWillDismiss, 'function');
    options.onWillDismiss({ dismiss: () => { f.page.previewOpen = false; } });
    assert.equal(f.page.previewOpen, true);
    assert.equal(f.editor.unsavedConfirmOpen, true);
  };
  dismiss();
  press(f.editor, f.editor.copy().cancel);
  assert.equal(f.editor.text, 'B');
  dismiss();
  press(f.editor, f.editor.copy().save);
  await settle();
  assert.equal(f.preview.editing, false);
  assert.equal(f.writes[0].text, 'B');
});

test('read failures and unsupported content keep the draft without granting a write', async () => {
  const f = await project();
  const valid = f.content;
  for (const change of [null, { editable: false }, { kind: 'binary' }, { version: '' }, { size: 99, limit: 5 },
    { path: 'other.txt' }, { text: undefined }]) {
    f.readError = !change;
    f.content = { ...valid, ...change };
    assert.ok(!await f.reopen(), JSON.stringify(change));
  }
  assert.deepEqual(f.writes, []);
  f.content = valid;
  assert.equal((await f.reopen()).text, 'B');
});

test('indent, undo, redo and replacement update the project draft', async () => {
  const f = await project();
  const e = f.editor;
  e.performIndent(false);
  const indented = e.text;
  assert.notEqual(indented, 'B');
  e.performUndo();
  e.performRedo();
  const next = await f.reopen();
  assert.equal(next.text, indented);
  next.showFindBar = true;
  next.findQuery = 'B';
  next.replaceQuery = 'replaced';
  next.replaceAllMatches();
  assert.equal((await f.reopen()).text, indented.replace('B', 'replaced'));
});

test('projects, absolute paths and independent selections keep empty drafts separate', async () => {
  const f = await project();
  const host = new HostFilesState(f.store, 'h1', () => {});
  f.store.onHostConnectionChange = () => () => {};
  f.store.requireHostClient = () => { throw new Error('offline'); };
  await host.start();
  await host.list('/p/sub');
  const entry = { name: 'note.txt', path: '/p/' + note };
  const whole = open(FileEditorPage, {
    store: f.store, access: host.editor(entry), initialText: 'A', initialVersion: 'v7', relativePath: entry.name,
  });
  whole.applyTextChange('whole', true);
  await f.mount('/q');
  assert.equal(f.page.previewOpen, false);
  const second = await f.edit();
  assert.equal(second.text, 'A');
  second.applyTextChange('', true);
  await f.mount();
  assert.equal(f.editor?.text, 'B');
  const other = await f.reopen('different.txt');
  assert.equal(other.text, 'A');
  other.applyTextChange('other', true);
  await f.mount();
  assert.equal(f.page.previewPath, 'different.txt');
  assert.equal(f.editor.text, 'other');
  assert.equal((await f.reopen()).text, 'B');
  await f.mount('/q');
  assert.equal(f.editor.text, '');
  assert.equal(host.draft.text, 'whole');
  host.close();
});

for (const method of ['filesRename', 'filesDelete']) {
  test('project ' + method + ' invalidates only the successful source subtree', async () => {
    const f = await project();
    const sibling = 'sub2/note.txt';
    const change = () => method === 'filesRename' ? f.store.filesRename('h1', '/p', 'sub', 'moved/sub', async () => true) :
      f.store.filesDelete('h1', '/p', ['sub', 'extra.txt'], false, async () => true);
    (await f.reopen(sibling)).applyTextChange('sibling', true);
    (await f.reopen('extra.txt')).applyTextChange('extra', true);
    await f.store.filesCopy('h1', '/p', ['sub'], 'copy');
    await f.store.filesCreate('h1', '/p', 'new', 'folder');
    f.failure = new HostCallError('forbidden', 'denied');
    await assert.rejects(change(), /denied/);
    const old = await f.reopen();
    assert.equal(old.text, 'B');
    f.failure = undefined;
    await change();
    old.applyTextChange('late', true);
    await old.saveFile(false);
    assert.deepEqual(f.writes, []);
    assert.equal((await f.reopen()).text, 'A');
    assert.equal((await f.reopen(sibling)).text, 'sibling');
    assert.equal((await f.reopen('extra.txt')).text, method === 'filesDelete' ? 'A' : 'extra');
  });
}

test('forgetting a background computer clears its drafts and revokes old editors only on success', async () => {
  const f = await project();
  const store = f.store;
  store.closeClient = () => {};
  store.syncSelection = () => {};
  store.refreshDevices = () => {};
  store.botShareQueue = () => ({ removeHost() {} });
  store.connections.get('h1').disconnect = () => {};
  store.onHostConnectionChange = () => () => {};
  store.requireHostClient = () => { throw new Error('offline'); };
  const host = new HostFilesState(store, 'h1', () => {});
  await host.start();
  await host.list('/p/sub');
  const entry = { name: 'note.txt', path: '/p/' + note };
  const whole = open(FileEditorPage, {
    store, access: host.editor(entry), initialText: 'A', initialVersion: 'v1', relativePath: entry.name,
  });
  whole.applyTextChange('whole', true);
  const other = new HostFilesState(store, 'h2', () => {});
  await other.start();
  await f.mount('/p', 'h2');
  (await f.edit()).applyTextChange('stay', true);
  const removedPrefs = store.notificationChoicesKey('h1');
  const keptPrefs = store.notificationChoicesKey('h2');
  f.disk.set(removedPrefs, ['tasks']);
  f.disk.set(keptPrefs, ['routines']);
  f.forgetFails = true;
  await store.removeHost('h1');
  assert.deepEqual(f.disk.get(removedPrefs), ['tasks']);
  const old = await f.reopen();
  assert.equal(old.text, 'B');
  assert.equal(host.draft?.text, 'whole');
  f.forgetFails = false;
  await store.removeHost('h1');
  assert.equal(f.disk.has(removedPrefs), false);
  assert.deepEqual(f.disk.get(keptPrefs), ['routines']);
  old.applyTextChange('stale', true);
  whole.applyTextChange('stale', true);
  assert.equal((await f.reopen()).text, 'A');
  assert.equal(new HostFilesState(store, 'h1', () => {}).draft, undefined);
  await f.mount('/p', 'h2');
  assert.equal(f.editor.text, 'stay');
});

test('switching projects in the same files panel replaces the editor even at the same path', async () => {
  const f = await project();
  await f.mount('/q');
  (await f.edit()).applyTextChange('Q', true);
  const previous = f.editor;
  f.page.projectPath = '/p';
  all(f.page, 'Column');
  await settle();
  await f.draw();
  assert.equal(f.editor?.text, 'B');
  await previous.saveFile(false);
  assert.deepEqual(f.writes, []);
  f.page.projectPath = '/q';
  all(f.page, 'Column');
  await settle();
  await f.draw();
  assert.equal(f.editor?.text, 'Q');
});

test('an interrupted project read retries without replacing the saved baseline', async () => {
  const f = await project();
  f.readError = true;
  await f.mount();
  assert.equal(f.preview?.errorText, friendlyErrorWords(new Error('offline'), 'en'));
  assert.equal(f.editor, undefined);
  f.readError = false;
  f.content = { ...f.content, text: 'C', version: 'v3' };
  await f.preview.reload();
  await f.draw();
  assert.deepEqual([f.editor.text, f.editor.savedText, f.editor.currentVersion], ['B', 'A', 'v1']);
});

test('a project conflict cannot be overwritten after reconnecting', async () => {
  const f = await project();
  f.failure = new HostCallError('conflict', 'changed');
  await f.editor.saveFile(false);
  f.store.connections.get('h1').connectionGeneration = 2;
  await f.editor.saveFile(true);
  assert.deepEqual(f.writes.map(w => w.version), ['v1']);
  assert.equal(f.editor.conflictConfirmOpen, false);
  assert.equal((await f.reopen()).text, 'B');
});

test('a receipt from the previous connection leaves an undone write unconfirmed', async () => {
  const f = await project();
  f.pending = Promise.withResolvers();
  const writing = f.editor.saveFile(false);
  f.editor.performUndo();
  f.store.connections.get('h1').connectionGeneration = 2;
  f.pending.resolve();
  await writing;
  assert.equal(f.editor.currentVersion, 'v1');
  assert.ok(save(f.editor));
  await f.mount();
  assert.equal(f.editor.saveUnconfirmed, true);
});

test('an old project receipt cannot rebase newer typing in the rebuilt editor', async () => {
  const f = await project();
  f.pending = Promise.withResolvers();
  const writing = f.editor.saveFile(false);
  await f.mount();
  assert.equal(f.editor?.saveUnconfirmed, true);
  f.editor.applyTextChange('newer', true);
  f.pending.resolve();
  await writing;
  const editor = await f.reopen();
  assert.deepEqual([editor.text, editor.savedText, editor.currentVersion, editor.saveUnconfirmed],
    ['newer', 'A', 'v1', true]);
});

test('two prop updates never request the previous project on the next computer', async () => {
  const f = await project();
  const requested = [];
  f.store.listProjectFiles = async (host, projectPath) => {
    requested.push([host, projectPath]);
    return { paths: [] };
  };
  // ArkUI notifies a watcher as each prop changes.
  f.page.hostId = 'h2';
  all(f.page, 'Column');
  f.page.projectPath = '/q';
  all(f.page, 'Column');
  await settle();
  assert.deepEqual(requested, [['h2', '/q']]);
  assert.equal(f.page.previewOpen, false);
  await f.mount();
  assert.equal(f.editor.text, 'B');
});

test('drafts and browser locations follow the instance and account, including signed out', async () => {
  const f = await project();
  const store = f.store;
  f.failure = new Error('offline');
  const browser = async (hostId = 'h1') => {
    const files = new HostFilesState(store, hostId, () => {});
    await files.start();
    return files;
  };
  f.switchTo('alice');
  await f.mount();
  assert.equal(f.page.previewOpen, false);
  const old = await f.edit();
  old.applyTextChange('alice edits', true);
  const host = await browser();
  await host.list('/private', true);
  const entry = { path: '/private/note.txt', name: 'note.txt' };
  const whole = open(FileEditorPage, {
    store, access: host.editor(entry), initialText: 'A', initialVersion: 'v1', relativePath: entry.name,
  });
  whole.applyTextChange('personal', true);
  f.switchTo('bob');
  old.applyTextChange('wrong', true);
  whole.applyTextChange('wrong', true);
  await old.saveFile(false);
  assert.deepEqual(f.writes, []);
  await browser('h2');
  const other = await browser();
  assert.deepEqual([other.path, other.hidden, other.draft], ['', false, undefined]);
  await f.mount();
  assert.equal(f.page.previewOpen, false);
  (await f.edit()).applyTextChange('bob edits', true);
  f.switchTo('alice', 'private');
  await f.mount();
  assert.equal(f.page.previewOpen, false);
  assert.equal((await browser()).path, '');
  (await f.edit()).applyTextChange('private instance', true);
  f.switchTo('alice');
  await f.mount();
  assert.equal(f.editor.text, 'alice edits');
  const restored = await browser();
  assert.deepEqual([restored.path, restored.hidden, restored.draft?.text], ['/private', true, 'personal']);
  f.switchTo('');
  await f.mount();
  assert.equal(f.editor.text, 'B');
  f.switchTo('bob');
  await f.mount();
  assert.equal(f.editor.text, 'bob edits');
  f.switchTo('alice', 'private');
  await f.mount();
  assert.equal(f.editor.text, 'private instance');
});

test('unconfirmed saves explain local discard in both the rebuilt editor and exit sheet', async () => {
  const f = await project();
  f.failure = new Error('timeout');
  await f.editor.saveFile(false);
  f.editor.performUndo();
  const warning = hostFilesCopy('en').hostSaveUnconfirmed;
  assert.ok(textOn(f.editor).includes(warning));
  await f.mount();
  f.editor.language = 'zh-CN';
  const zh = hostFilesCopy('zh-CN').hostSaveUnconfirmed;
  assert.ok(textOn(f.editor).includes(zh));
  assert.match(textOn(f.editor), /放弃本地草稿不会撤销电脑上的写入/);
  f.editor.handleCancelTap();
  assert.equal(textOn(f.editor).split(zh).length - 1, 2);
  assert.equal(textOn(f.editor).split('放弃本地草稿不会撤销电脑上的写入').length - 1, 2);
  press(f.editor, f.editor.copy().cancel);
  f.failure = undefined;
  await f.editor.saveFile(false);
  assert.ok(!textOn(f.editor).includes(zh));
});

function changeSource(f, mode) {
  if (mode === 'rename') {
    f.page.openRenamePrompt('sub');
    f.page.promptInput = 'new';
    return f.page.submitPrompt();
  }
  if (mode === 'move') {
    f.page.clipPaths = ['sub'];
    f.page.clipMode = 'cut';
    return f.page.pasteInto('target');
  }
  f.page.askDelete(['sub']);
  return f.page.confirmDelete();
}

for (const mode of ['rename', 'move', 'delete']) {
  test('project ' + mode + ' offers to review drafts before changing a directory', async () => {
    const f = await project();
    f.readError = true;
    await f.mount();
    f.page.closePreview();
    await f.draw();
    f.page.language = 'zh-CN';
    await changeSource(f, mode);
    assert.deepEqual(f.changes, []);
    assert.deepEqual(f.dialogs[0].buttons.map(b => b.text), ['先看草稿', '放弃草稿并继续']);
    assert.ok(textOn(f.page).includes('B'));
    f.choice = 1;
    await f.mount();
    f.page.closePreview();
    await f.draw();
    f.failure = new Error('denied');
    await changeSource(f, mode);
    assert.equal(f.changes.length, 1);
    await f.mount();
    assert.equal(f.page.previewPath, note);
    f.page.closePreview();
    await f.draw();
    f.failure = undefined;
    await changeSource(f, mode);
    assert.equal(f.changes[1][0], mode === 'delete' ? 'files.delete' : 'files.rename');
    await f.mount();
    assert.equal(f.page.previewOpen, false);
  });
}

test('an unreadable project file exposes a copyable local draft without enabling writes', async () => {
  const f = await project();
  f.readError = true;
  await f.mount();
  assert.equal(f.editor, undefined);
  assert.ok(textOn(f.page).includes('B'));
  copied.length = 0;
  controls(f.page).find(b => b.label.includes('Copy draft')).press();
  assert.deepEqual(copied, ['B']);
  assert.deepEqual(f.writes, []);
  f.readError = false;
  await f.preview.reload();
  await f.draw();
  assert.equal(f.editor.text, 'B');
});

test('a draft confirmation cannot authorize another account or later edits', async () => {
  const f = await project();
  f.dialogAnswer = Promise.withResolvers();
  const job = changeSource(f, 'rename');
  f.editor.applyTextChange('after prompt', true);
  f.dialogAnswer.resolve({ index: 1 });
  await job;
  assert.equal(f.changes.length, 0);
  f.dialogAnswer = Promise.withResolvers();
  const next = changeSource(f, 'delete');
  f.switchTo('next');
  f.dialogAnswer.resolve({ index: 1 });
  await next;
  assert.equal(f.changes.length, 0);
  f.switchTo('');
  await f.mount();
  assert.equal(f.editor.text, 'after prompt');
});

test('a mounted panel stops showing the old account when the owner changes', async () => {
  const f = await project();
  f.editor.applyTextChange('only for the first account', true);
  f.page.toggleFolder('sub');
  f.page.showHidden = true;
  const search = Promise.withResolvers();
  f.store.searchProjectFiles = () => search.promise;
  const pending = f.page.runContentSearch('?note');
  f.switchTo('bob');
  await f.draw();
  search.resolve({ matches: [{ path: note, text: 'private search result', line: 1 }] });
  await pending;
  assert.equal(f.page.previewOpen, false);
  assert.deepEqual([f.page.query, f.page.expandedList, f.page.showHidden, f.page.searchGroups], ['', [], false, []]);
  assert.ok(!textOn(f.page).includes('only for the first account'));
  f.switchTo('');
  await f.draw();
  await f.draw();
  assert.equal(f.editor.text, 'only for the first account');
});

test('a late rename receipt cannot discard edits made after approval', async () => {
  const f = await project();
  f.choice = 1;
  f.changing = Promise.withResolvers();
  const pending = changeSource(f, 'rename');
  await settle();
  assert.equal(f.changes.length, 1);
  f.editor.applyTextChange('after approval', true);
  f.changing.resolve();
  await pending;
  f.readError = true;
  await f.mount();
  assert.match(textOn(f.page), /after approval/);
  assert.equal(f.editor, undefined);
});

async function watchedFiles(t, legacy = false) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { store } = openApp(new Map(), protocol);
  const client = store.clients.get('h1');
  const requests = [];
  const reads = [];
  const f = { store, requests, reads, text: 'old', version: 'v1', paths: [note] };
  store.hostOnline = () => !f.offline;
  client.call = async request => {
    requests.push([request.method, request.params.projectPath]);
    if (legacy) throw new HostCallError('unknown_method', 'not supported');
    return client.wire.receive({ type: 'response', id: request.id, result: null });
  };
  store.listProjectFiles = async (host, project) => {
    reads.push(['list', host, project]);
    return f.root?.promise ?? { paths: f.paths, truncated: false };
  };
  store.readProjectFile = async (host, project, path) => {
    reads.push(['read', host, project, path]);
    return f.file?.promise ?? { path, kind: 'text', text: f.text, version: f.version, editable: true };
  };
  store.gitFileDiff = async () => null;
  store.gitChangesDetailed = async () => [];
  const page = open(FilesPage, { hostId: 'h1', projectPath: '/p', store, palette: {}, language: 'zh-CN' });
  await settle();
  page.expandedList = ['sub'];
  page.previewPath = note;
  page.previewLine = 1;
  page.previewOpen = true;
  const preview = mountedComponent(page, FilePreviewPage);
  await settle();
  assert.match(textOn(page), /old/);
  const change = (host = 'h1', projectPath = '/p') => {
    const update = client.wire.receive({ type: 'event', event: { type: 'files.changed', projectPath } });
    if (update) store.receiveUpdate(host, update);
  };
  const tick = async ms => { t.mock.timers.tick(ms); await settle(); };
  reads.length = 0;
  return Object.assign(f, { page, preview, change, tick });
}

test('file preview shows text before Git and ignores a late baseline from a previous read', async () => {
  const f = await project(false);
  const pending = Promise.withResolvers();
  f.store.gitFileDiff = () => pending.promise;
  const preview = open(FilePreviewPage, {
    store: f.store, hostId: 'h1', projectPath: '/p', relativePath: note, palette: {},
  });
  await settle();
  assert.equal(preview.loading, false);
  assert.equal(preview.content.text, 'A');
  assert.equal(preview.diffResult, null);
  f.content = { ...f.content, text: 'B', version: 'v2' };
  f.store.gitFileDiff = async () => ({ path: note, oldText: 'new baseline', newText: 'B' });
  await preview.reload();
  pending.resolve({ path: note, oldText: 'late', newText: 'A' });
  await settle();
  assert.equal(preview.content.text, 'B');
  assert.equal(preview.diffResult.oldText, 'new baseline');
  preview.aboutToDisappear();
});

test('a delayed diff cannot replace an edit saved while the file preview is open', async () => {
  const f = await project(false);
  const pending = Promise.withResolvers();
  f.store.gitFileDiff = () => pending.promise;
  await f.mount();
  const editor = await f.edit();
  editor.onSaved('saved', 'v2', 5);
  pending.resolve({ path: note, oldText: 'old', newText: 'A' });
  await settle();
  assert.equal(f.preview.content.text, 'saved');
  assert.equal(f.preview.diffResult?.oldText, 'old');
  assert.equal(f.preview.diffResult?.newText, 'saved');
  f.preview.aboutToDisappear();
  f.page.aboutToDisappear();
});

test('file search preserves the rename source for large patches without another status read', async () => {
  const f = await project(false);
  const calls = [];
  f.store.gitChangesDetailed = async () => [{ path: note, status: 'renamed', oldPath: 'before.txt' }];
  f.store.gitFileDiff = async (_, __, path, oldPath) => {
    calls.push([path, oldPath]);
    return { path, tooLarge: true, patch: '@@ -1 +1 @@\n-old\n+A\n' };
  };
  await f.mount();
  await f.edit();
  assert.deepEqual(calls, [[note, 'before.txt']]);
  assert.equal(f.preview.diffView.kind, 'patch');
  f.page.aboutToDisappear();
});

test('a missing Git baseline resolves a nested Windows project, but never retries a terminal diff limit', async () => {
  const f = await project(false);
  const calls = [];
  let reason = 'file-too-large';
  const projectPath = 'C:\\repo\\docs\\';
  let statusAllowed;
  f.store.gitFullStatus = async (_, __, guard) => {
    statusAllowed = guard;
    assert.ok(guard());
    return { projectPath, repo: { root: 'C:\\repo' } };
  };
  f.store.gitChangesDetailed = async () => [{ path: 'docs/' + note, oldPath: 'docs/before.txt' }];
  f.store.gitFileDiff = async (_, __, path, oldPath) => {
    calls.push([path, oldPath]);
    return oldPath ? { path, oldText: 'before', newText: 'A' } : { path, tooLarge: true, tooLargeReason: reason };
  };
  const preview = open(FilePreviewPage, {
    store: f.store, hostId: 'h1', projectPath, relativePath: note, palette: {},
  });
  await settle();
  assert.deepEqual(calls, [[note, null], ['docs/' + note, 'docs/before.txt']]);
  assert.equal(preview.diffResult.oldText, 'before');
  reason = 'long-lines';
  calls.length = 0;
  await preview.reload();
  assert.deepEqual(calls, [[note, null]]);
  preview.aboutToDisappear();
  assert.equal(statusAllowed(), false);
  f.page.aboutToDisappear();
});

test('project file events debounce by host and project and keep the mounted tree and preview', async t => {
  const f = await watchedFiles(t);
  const { page, preview, change, tick, reads, requests } = f;
  assert.deepEqual(requests, [['files.watch', '/p']]);
  change('other');
  change('h1', '/p2');
  await tick(1000);
  assert.deepEqual(reads, []);
  change();
  await tick(750);
  change();
  await tick(999);
  assert.deepEqual(reads, []);
  f.root = Promise.withResolvers();
  f.file = Promise.withResolvers();
  await tick(1);
  assert.equal(page.loading, false);
  assert.equal(preview.loading, false);
  assert.match(textOn(page), /old/);
  f.root.resolve({ paths: [note, 'sub/new.ts'], truncated: false });
  f.file.resolve({ kind: 'text', text: 'new', path: note, version: 'v2', editable: true });
  await settle();
  assert.deepEqual(reads, [['list', 'h1', '/p'], ['read', 'h1', '/p', note]]);
  assert.deepEqual(page.expandedList, ['sub']);
  assert.ok(page.visibleRows().some(row => row.path === 'sub/new.ts'));
  assert.equal(mountedComponent(page, FilePreviewPage), preview);
  assert.deepEqual([page.previewPath, preview.focusLine, preview.content.version], [note, 1, 'v2']);
  assert.match(textOn(preview), /new/);
  assert.doesNotMatch(textOn(preview), /old/);
  change();
  page.aboutToDisappear();
  await tick(1500);
  assert.deepEqual(requests.at(-1), ['files.unwatch', '/p']);
  assert.equal(reads.length, 2);
});

test('project file events protect clean editors, unsaved drafts and a late preview response', async t => {
  const f = await watchedFiles(t);
  f.file = Promise.withResolvers();
  f.change();
  await f.tick(1000);
  f.preview.editing = true;
  const editor = mountedComponent(f.page, FileEditorPage);
  f.file.resolve({ kind: 'text', path: note, text: 'late', version: 'v2' });
  await settle();
  assert.equal(f.preview.content.text, 'old');
  assert.match(textOn(f.page), /电脑上的文件变了/);
  for (const text of ['old', 'mine']) {
    editor.applyTextChange(text, true);
    f.reads.length = 0;
    f.change();
    await f.tick(1000);
    assert.equal(f.reads.some(([kind]) => kind === 'read'), false);
    assert.equal(mountedComponent(f.page, FileEditorPage), editor);
    assert.deepEqual([editor.text, editor.currentVersion], [text, 'v1']);
    assert.match(textOn(f.page), /电脑上的文件变了/);
  }
  f.preview.editing = false;
  f.change();
  await f.tick(1000);
  assert.equal(f.reads.some(([kind]) => kind === 'read'), false);
  assert.equal(f.preview.draft.snapshot().text, 'mine');
  f.page.aboutToDisappear();
});

test('project file events wait for the active unlocked connection and catch up once', async t => {
  const f = await watchedFiles(t);
  for (const toggle of [
    paused => { f.store.desktopLocked = paused; },
    paused => { f.store.foreground = !paused; },
    paused => { f.offline = paused; },
  ]) {
    f.reads.length = 0;
    f.change();
    toggle(true);
    f.page.storeChanged();
    f.change();
    await f.tick(2000);
    assert.deepEqual(f.reads, []);
    toggle(false);
    f.page.storeChanged();
    f.page.storeChanged();
    await f.tick(2000);
    assert.deepEqual(f.reads.map(row => row[0]), ['list', 'read']);
  }
  f.page.aboutToDisappear();
});

test('project file events do not poll an older host', async t => {
  const f = await watchedFiles(t, true);
  f.store.foreground = false;
  f.page.storeChanged();
  f.store.foreground = true;
  f.page.storeChanged();
  await f.tick(60000);
  assert.deepEqual(f.reads, []);
  assert.equal(f.page.errorText, '');
  f.page.aboutToDisappear();
});

test('project file events cannot update another project, a closed file or a binary preview', async t => {
  const f = await watchedFiles(t);
  f.preview.content = { kind: 'binary', path: note };
  f.change();
  await f.tick(1000);
  assert.deepEqual(f.reads, [['list', 'h1', '/p']]);
  f.change();
  f.page.projectPath = '/next';
  textOn(f.page);
  await settle();
  textOn(f.page);
  f.change();
  await f.tick(2000);
  assert.deepEqual(f.reads.slice(1), [['list', 'h1', '/next']]);
  assert.deepEqual(f.requests.slice(-2), [['files.unwatch', '/p'], ['files.watch', '/next']]);
  f.page.aboutToDisappear();
});

test('project file events resume once without a new event and suppress late replies across locks', async t => {
  const f = await watchedFiles(t);
  f.root = Promise.withResolvers();
  f.file = Promise.withResolvers();
  f.change();
  await f.tick(1000);
  f.page.security = { locked: true };
  f.page.storeChanged();
  f.root.resolve({ paths: ['stale.ts'], truncated: false });
  f.file.resolve({ kind: 'text', text: 'stale', version: 'v2', path: note });
  await settle();
  assert.deepEqual(f.page.list.paths, [note]);
  assert.equal(f.preview.content.version, 'v1');
  f.reads.length = 0;
  f.root = f.file = undefined;
  f.text = 'now';
  f.version = 'v3';
  f.page.inactive = true;
  f.page.security = { locked: false };
  f.page.storeChanged();
  await f.tick(2000);
  assert.deepEqual(f.reads, []);
  f.page.inactive = false;
  f.page.storeChanged();
  f.page.storeChanged();
  await f.tick(2000);
  assert.deepEqual(f.reads.map(row => row[0]), ['list', 'read']);
  assert.equal(f.preview.content.text, 'now');
  f.page.aboutToDisappear();
});

test('project file events share one host watch and keep it until the last panel closes', async t => {
  const f = await watchedFiles(t);
  const other = open(FilesPage, { hostId: 'h1', projectPath: '/p', store: f.store, palette: {} });
  await settle();
  f.page.aboutToDisappear();
  assert.deepEqual(f.requests, [['files.watch', '/p']]);
  f.reads.length = 0;
  f.change();
  await f.tick(1000);
  assert.deepEqual(f.reads, [['list', 'h1', '/p']]);
  other.aboutToDisappear();
  await settle();
  assert.deepEqual(f.requests.at(-1), ['files.unwatch', '/p']);
});

test('project file events cannot send queued reads after the user starts editing or leaves', async t => {
  const f = await watchedFiles(t);
  const guards = new Map();
  for (const name of ['listProjectFiles', 'gitChangesDetailed', 'readProjectFile', 'gitFileDiff']) {
    delete f.store[name];
  }
  const queued = Promise.withResolvers();
  f.store.clients.get('h1').call = async (req, _, current) => {
    guards.set(req.method, current);
    return queued.promise;
  };
  f.change();
  await f.tick(1000);
  const read = guards.get('files.read');
  assert.ok(read());
  f.preview.editing = true;
  assert.equal(read(), false);
  assert.equal(guards.get('git.fileDiff')(), false);
  assert.ok(guards.get('files.list')());
  f.page.aboutToDisappear();
  assert.equal(guards.get('files.list')(), false);
  assert.equal(guards.get('git.changes')(), false);
  queued.resolve({});
  await settle();
});
