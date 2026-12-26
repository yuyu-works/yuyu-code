import assert from 'node:assert/strict';
import test from 'node:test';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { controls, load, mountedComponent, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { hostFilesCopy } from '../main/ets/yuyu/YuyuHostFilesText.ts';
import * as protocol from '../main/ets/state/GitFilesProtocol.ts';
import { HostSessions } from '../main/ets/state/HostSessions.ts';
import { HostFilesState } from '../main/ets/state/HostFilesState.ts';

const settle = () => new Promise(resolve => setImmediate(resolve));
const path = '/home/sub/notes.txt';

async function editFile() {
  const copied = [];
  const parts = {
    pasteboard: { createData: (_, text) => text, getSystemPasteboard: () => ({ setData: async text => copied.push(text) }) },
    ...kit, ...protocol, hostFilesCopy, HostFilesState, ...load('theme/GitFilesStrings.ets'),
    ...load('theme/HostAdminStrings.ets'), scaledFont: size => size, LazyForEach() {}, MONO_FONT_FAMILY: 'mono',
  };
  const { FileEditorPage, FileDraftReview, confirmFileDrafts } = load('pages/FileEditorPage.ets', parts);
  let editorProps;
  const { HostFilesPage } = load('pages/HostFilesPage.ets', {
    ...parts, FileDraftReview, confirmFileDrafts, FileEditorPage: props => { editorProps = props; },
  });
  let listener;
  let online = true;
  let generation = 1;
  const f = {
    copied, writes: [], reads: 0, listing: 'normal', conflict: false, rejectSend: false,
    async connect(value) {
      online = value;
      generation++;
      listener?.('mac');
      await settle();
    },
    async mount(hostId = 'mac') {
      f.page?.aboutToDisappear();
      f.hostId = hostId;
      f.page = open(HostFilesPage, { hostId, store, palette: {}, strings: { language: 'zh-CN' } });
      await settle();
    },
    editor() {
      editorProps = undefined;
      textOn(f.page);
      assert.ok(editorProps, 'editor is still open');
      return open(FileEditorPage, editorProps);
    },
  };
  const client = new HostSessions('mac', 'Mac', async raw => {
    const { id, method, params } = JSON.parse(raw);
    const reply = result => client.receive({ type: 'response', id, result });
    const error = (code, message = code) => client.receive({ type: 'error', id, error: { code, message } });
    if (method === 'fs.roots') return reply({ home: '/home', sep: '/', roots: [{ path: '/', kind: 'root' }] });
    if (method === 'fs.listDir') {
      if (f.listing === 'failed') return error('forbidden');
      const truncated = f.listing === 'truncated';
      const entries = truncated ? Array.from({ length: 5000 }, (_, i) => ({
        path: params.path + '/a' + i, name: 'a' + i, kind: 'file', readable: true,
      })) : params.path === '/home' ? ['sub', 'sub2'].map(name => ({
        name, path: '/home/' + name, kind: 'dir', readable: true, writable: true,
      })) : [{ name: 'notes.txt', path: params.path + '/notes.txt', kind: 'file', readable: true, writable: true }];
      return reply({ path: params.path, entries, truncated });
    }
    if (method === 'fs.read') {
      f.reads++;
      if (f.denyRead) return error('forbidden');
      return reply({ kind: 'text', path: params.path, text: 'old', version: f.hostId === 'other' ? 'v9' : 'v1', editable: true });
    }
    if (method === 'fs.stat') return error('not_found');
    if (['fs.rename', 'fs.delete', 'fs.mkdir'].includes(method)) {
      return f.rejectChange ? error('forbidden') : reply(null);
    }
    if (method === 'fs.write') {
      if (f.rejectSend) throw new Error('offline');
      f.writes.push(params);
      if (f.lostReply) throw new Error('Request cancelled');
      if (f.holdWrite) await f.holdWrite.promise;
      if (f.writeError) return error(f.writeError, f.reason);
      if (f.conflict && params.version !== null) return error('conflict');
      return reply({ version: 'v2', size: params.text.length });
    }
    throw new Error(method);
  }, () => {});
  const store = {
    requireHostClient() { if (!online) throw new Error('offline'); return client; },
    hostOnline: () => online, hostConnectionGeneration: () => generation,
    onHostConnectionChange(fn) { listener = fn; return () => { listener = undefined; }; },
    projectsForHost: () => [], hostById: () => ({ name: 'Mac', platform: 'darwin' }), showToast() {},
  };
  f.livePage = () => {
    const { HostFilesPage } = load('pages/HostFilesPage.ets', { ...parts, FileEditorPage });
    return open(HostFilesPage, { hostId: 'mac', store, palette: {}, strings: { language: 'zh-CN' } });
  };
  f.liveEditor = page => mountedComponent(page, FileEditorPage);
  await f.mount();
  await f.page.files.list('/home/sub', true);
  await f.page.edit(f.page.files.entries[0]);
  f.active = f.editor();
  f.active.applyTextChange('mine', true);
  return f;
}

for (const listing of ['failed', 'truncated']) {
  test('a versioned save survives a ' + listing + ' listing on reconnect', async () => {
    const f = await editFile();
    await f.connect(false);
    f.listing = listing;
    await f.connect(true);
    assert.equal(f.page.files.entries.length, listing === 'failed' ? 0 : 5000);
    await f.active.saveFile(false);
    assert.deepEqual(f.writes, [{ path, text: 'mine', version: 'v1' }]);
    assert.equal(f.active.currentVersion, 'v2');
    assert.equal(f.active.isDirty(), false);
  });
}

for (const stage of ['offline', 'link']) {
  test('an unsent save keeps the text and reports no connection at the ' + stage + ' check', async () => {
    const f = await editFile();
    if (stage === 'offline') await f.connect(false);
    else f.rejectSend = true;
    await f.active.saveFile(false);
    assert.deepEqual(f.writes, []);
    assert.equal(f.active.text, 'mine');
    assert.equal(f.active.isDirty(), true);
    assert.match(f.active.errorText, /没连上.*还没存/);
    assert.equal(f.page.files.uncertain, false);
  });
}

test('a cancelled save keeps the edits and reports an unknown outcome', async () => {
  const f = await editFile();
  f.lostReply = true;
  await f.active.saveFile(false);
  assert.equal(f.writes.length, 1);
  assert.equal(f.active.text, 'mine');
  assert.equal(f.active.isDirty(), true);
  assert.match(f.active.errorText, /不知道.*存/);
  assert.equal(f.page.files.uncertain, true);
});

test('a stale overwrite returns to a versioned save without telling the user to reload', async () => {
  const f = await editFile();
  f.conflict = true;
  await f.active.saveFile(false);
  assert.equal(f.active.conflictConfirmOpen, true);
  await f.connect(false);
  await f.connect(true);
  await f.active.saveFile(true);
  assert.equal(f.active.conflictConfirmOpen, false);
  assert.equal(f.active.text, 'mine');
  assert.deepEqual(f.writes.map(w => w.version), ['v1']);
  assert.doesNotMatch(f.active.errorText, /重新载入|不知道/);
  await f.active.saveFile(false);
  assert.deepEqual(f.writes.map(w => w.version), ['v1', 'v1']);
  assert.equal(f.active.conflictConfirmOpen, true);
  await f.active.saveFile(true);
  assert.deepEqual(f.writes.map(w => w.version), ['v1', 'v1', null]);
});

test('rebuilding the files page keeps the folder, draft and original version', async () => {
  const f = await editFile();
  await f.mount();
  const restored = f.editor();
  assert.equal(f.page.files.path, '/home/sub');
  assert.equal(f.page.files.hidden, true);
  assert.equal(restored.text, 'mine');
  assert.equal(restored.savedText, 'old');
  assert.equal(restored.currentVersion, 'v1');
  assert.equal(f.reads, 1);
  await restored.saveFile(false);
  assert.deepEqual(f.writes, [{ path, text: 'mine', version: 'v1' }]);
  assert.equal(restored.isDirty(), false);
});

test('a saved draft stays cleared when the folder is rebuilt', async () => {
  const f = await editFile();
  await f.active.saveFile(false);
  assert.equal(f.active.isDirty(), false);
  await f.mount();
  assert.equal(f.page.files.path, '/home/sub');
  assert.equal(f.page.editing, false);
  assert.equal(f.reads, 1);
});

test('undo and discard clear edits while switching computers keeps separate drafts', async () => {
  const f = await editFile();
  f.active.performUndo();
  await f.mount();
  assert.equal(f.page.editing, false);
  await f.page.edit(f.page.files.entries[0]);
  const editor = f.editor();
  editor.applyTextChange('discard', true);
  editor.handleCancelTap();
  controls(editor).find(button => button.label === editor.copy().dontSave).press();
  await f.mount();
  assert.equal(f.page.editing, false);
  await f.page.edit(f.page.files.entries[0]);
  f.editor().applyTextChange('private', true);
  await f.mount('other');
  assert.equal(f.page.editing, false);
  assert.equal(f.page.files.path, '/home');
  await f.page.files.list('/home/sub');
  await f.page.edit(f.page.files.entries[0]);
  const other = f.editor();
  assert.equal(other.text, 'old');
  other.applyTextChange('other draft', true);
  await f.mount();
  const first = f.editor();
  assert.deepEqual([first.text, first.currentVersion, f.page.files.hidden], ['private', 'v1', true]);
  await f.mount('other');
  const second = f.editor();
  assert.deepEqual([second.text, second.currentVersion, f.page.files.hidden], ['other draft', 'v9', false]);
});

for (const change of ['rename', 'delete']) {
  test('whole-computer ' + change + ' clears only the old subtree on success', async () => {
    const f = await editFile();
    const files = f.page.files;
    await files.list('/home/sub2');
    await f.page.edit(files.entries[0]);
    const second = f.editor();
    assert.equal(second.text, 'old');
    second.applyTextChange('', true);
    await files.list('/home/sub');
    await f.page.edit(files.entries[0]);
    const first = f.editor();
    assert.equal(first.text, 'mine');
    await files.list('/home');
    const apply = () => change === 'rename' ? files.name(files.entries[0], 'moved', async () => true) :
      files.remove(files.entries[0], async () => true);
    await files.remove(files.entries[0], async () => false);
    await files.name(null, 'folder');
    f.rejectChange = true;
    await apply();
    assert.equal(files.error, 'forbidden');
    await files.list('/home/sub');
    await f.page.edit(files.entries[0]);
    assert.equal(f.editor().text, 'mine');
    await files.list('/home');
    f.rejectChange = false;
    await apply();
    assert.equal(files.error, '');
    await files.list('/home/sub');
    first.applyTextChange('late', true);
    await f.page.edit(files.entries[0]);
    assert.equal(f.editor().text, 'old');
    await files.list('/home/sub2');
    await f.page.edit(files.entries[0]);
    assert.equal(f.editor().text, '');
  });
}

test('a draft edited during a save restores against the returned version', async () => {
  const f = await editFile();
  const saving = f.active.saveFile(false);
  f.active.applyTextChange('', true);
  await saving;
  await f.mount();
  const restored = f.editor();
  assert.equal(restored.text, '');
  assert.equal(restored.savedText, 'mine');
  assert.equal(restored.currentVersion, 'v2');
  await restored.saveFile(false);
  assert.deepEqual(f.writes.at(-1), { path, text: '', version: 'v2' });
});

test('offline rebuild keeps the draft but not a previous overwrite approval', async () => {
  const f = await editFile();
  f.conflict = true;
  await f.active.saveFile(false);
  await f.connect(false);
  await f.mount();
  const restored = f.editor();
  assert.equal(restored.text, 'mine');
  assert.equal(restored.conflictConfirmOpen, false);
  await f.connect(true);
  await restored.saveFile(true);
  assert.deepEqual(f.writes.map(w => w.version), ['v1']);
  await restored.saveFile(false);
  assert.deepEqual(f.writes.map(w => w.version), ['v1', 'v1']);
  assert.equal(restored.conflictConfirmOpen, true);
  await restored.reloadLatestFromHost();
  await f.mount();
  assert.equal(f.page.editing, false);
});

const saveButton = editor => controls(editor).find(button => button.label === editor.copy().save);

async function retryOriginal(f, editor, result = 'conflict') {
  editor.applyTextChange('old', true);
  const save = saveButton(editor);
  assert.ok(save, 'Save must stay enabled when the previous write is unconfirmed');
  assert.equal(f.page.files.draft?.text, 'old');
  editor.handleCancelTap();
  assert.equal(editor.unsavedConfirmOpen, true);
  editor.unsavedConfirmOpen = false;
  f.rejectSend = result === 'offline';
  f.conflict = result === 'conflict';
  if (result === 'forbidden') f.writeError = result;
  save.press();
  await settle();
  assert.deepEqual(f.writes, [
    { path, text: 'mine', version: 'v1' },
    { path, text: 'old', version: 'v1' },
  ].slice(0, f.rejectSend ? 1 : 2));
  assert.equal(editor.conflictConfirmOpen, f.conflict);
  if (f.conflict) {
    controls(editor).findLast(button => button.label === editor.copy().cancel).press();
    assert.equal(editor.conflictConfirmOpen, false);
  }
  assert.ok(saveButton(editor), 'a failed retry must keep the previous write unconfirmed');
  editor.handleCancelTap();
  assert.equal(editor.unsavedConfirmOpen, true);
  await f.mount();
  const restored = f.editor();
  assert.equal(restored.text, 'old');
  assert.equal(restored.currentVersion, 'v1');
  assert.ok(saveButton(restored));
}

for (const result of ['conflict', 'forbidden', 'offline']) {
  test('a lost write receipt survives a failed retry with ' + result, async () => {
    const f = await editFile();
    f.holdWrite = Promise.withResolvers();
    const saving = f.active.saveFile(false);
    assert.equal(f.writes.length, 1);
    await f.connect(false);
    f.holdWrite.reject(new Error('Request cancelled'));
    await saving;
    f.holdWrite = undefined;
    await f.connect(true);
    await retryOriginal(f, f.active, result);
  });
}

test('a rebuilt editor retains the pending write even if its old page receives a receipt', async () => {
  const f = await editFile();
  f.holdWrite = Promise.withResolvers();
  const saving = f.active.saveFile(false);
  assert.equal(f.writes.length, 1);
  await f.mount();
  const restored = f.editor();
  f.holdWrite.resolve();
  await saving;
  f.holdWrite = undefined;
  await retryOriginal(f, restored);
});

for (const result of ['conflict', 'forbidden', 'offline', 'not_found', 'invalid_params', 'unknown_method']) {
  test('a rejected or unsent write lets the original text clear the draft: ' + result, async () => {
    const f = await editFile();
    f.conflict = result === 'conflict';
    f.rejectSend = result === 'offline';
    if (!f.conflict && !f.rejectSend) f.writeError = result;
    await f.active.saveFile(false);
    assert.equal(f.writes.length, f.rejectSend ? 0 : 1);
    assert.equal(f.active.conflictConfirmOpen, f.conflict);
    f.active.conflictConfirmOpen = false;
    f.active.applyTextChange('old', true);
    assert.equal(saveButton(f.active), undefined);
    assert.equal(f.active.isDirty(), false);
    assert.equal(f.page.files.draft, undefined);
    await f.mount();
    assert.equal(f.page.editing, false);
  });
}

for (const result of ['internal', 'unexpected_error']) {
  test('a possible partial write keeps the draft and shows the host reason for ' + result, async () => {
    const f = await editFile();
    f.writeError = result;
    f.reason = 'Disk is full';
    await f.active.saveFile(false);
    assert.equal(f.active.errorText, f.reason);
    f.active.applyTextChange('old', true);
    assert.ok(saveButton(f.active), 'the host may have written part of the file');
    await f.mount();
    assert.ok(saveButton(f.editor()));
  });
}

test('a local transport error with a code is not a rejection from the computer', async () => {
  const f = await editFile();
  f.holdWrite = Promise.withResolvers();
  const saving = f.active.saveFile(false);
  f.holdWrite.reject(Object.assign(new Error('socket closed'), { code: 'ECONNRESET' }));
  await saving;
  f.active.performUndo();
  assert.ok(saveButton(f.active));
  await f.active.reloadLatestFromHost();
  assert.equal(f.active.isDirty(), false);
  assert.equal(f.page.files.draft, undefined);
});

test('undo during a write keeps the draft across a rebuild until explicitly discarded', async () => {
  const f = await editFile();
  f.holdWrite = Promise.withResolvers();
  const saving = f.active.saveFile(false);
  f.active.performUndo();
  assert.equal(f.page.files.draft?.text, 'old');
  await f.mount();
  const restored = f.editor();
  assert.ok(saveButton(restored));
  restored.handleCancelTap();
  controls(restored).find(button => button.label === restored.copy().dontSave).press();
  f.holdWrite.resolve();
  await saving;
  await f.mount();
  assert.equal(f.page.editing, false);
});

test('changing computers in the same browser replaces the mounted editor', async () => {
  const f = await editFile();
  await f.mount('other');
  await f.page.files.list('/home/sub');
  await f.page.edit(f.page.files.entries[0]);
  f.editor().applyTextChange('theirs', true);
  f.page.aboutToDisappear();
  const page = f.livePage();
  const first = f.liveEditor(page);
  assert.equal(first.text, 'mine');
  page.hostId = 'other';
  const second = f.liveEditor(page);
  assert.equal(second.text, 'theirs');
  assert.equal(second.currentVersion, 'v9');
  await first.saveFile(false);
  assert.deepEqual(f.writes, []);
});

for (const method of ['name', 'remove']) {
  test('whole-computer ' + method + ' needs explicit discard before changing a draft subtree', async () => {
    const f = await editFile();
    const files = f.page.files;
    await files.list('/home');
    const prompts = [];
    const confirm = async (kind, target) => {
      prompts.push([kind, target]);
      return kind !== 'draft';
    };
    if (method === 'name') await files.name(files.entries[0], 'new', confirm);
    else await files.remove(files.entries[0], confirm);
    assert.ok(prompts.some(([kind]) => kind === 'draft'));
    await files.list('/home/sub');
    await f.page.edit(files.entries[0]);
    assert.equal(f.editor().text, 'mine');
  });
}

test('a failed whole-computer read keeps a copyable draft read-only across a rebuild', async () => {
  const f = await editFile();
  f.page.editing = false;
  await f.page.files.list('/home');
  await f.page.files.list('/home/sub');
  f.denyRead = true;
  await f.page.edit(f.page.files.entries[0]);
  assert.match(textOn(f.page), /mine/);
  assert.equal(f.page.editing, false);
  await f.mount();
  assert.equal(f.page.editing, false);
  controls(f.page).find(b => b.label === '复制草稿').press();
  assert.deepEqual(f.copied, ['mine']);
  assert.deepEqual(f.writes, []);
  controls(f.page).find(b => b.label === '完成').press();
  f.denyRead = false;
  await f.page.edit(f.page.files.entries[0]);
  assert.equal(f.editor().text, 'mine');
});

test('the whole-computer rename sheet can show drafts before sending a change', async () => {
  const f = await editFile();
  f.page.editing = false;
  await f.page.files.list('/home');
  const dialogs = [];
  f.page.getUIContext = () => ({ getPromptAction: () => ({
    showDialog: async options => { dialogs.push(options); return { index: 0 }; },
  }) });
  f.page.openName(f.page.files.entries[0]);
  f.page.draft = 'new';
  controls(f.page).find(b => b.label === f.page.copy().rename).press();
  await settle();
  assert.equal(dialogs.length, 1);
  assert.ok(dialogs[0].message.includes(path));
  assert.match(textOn(f.page), /mine/);
  controls(f.page).find(b => b.label === '复制草稿').press();
  assert.deepEqual(f.copied, ['mine']);
});
