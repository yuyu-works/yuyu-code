import assert from 'node:assert/strict';
import test from 'node:test';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { load, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { hostFilesCopy } from '../main/ets/yuyu/YuyuHostFilesText.ts';
import * as protocol from '../main/ets/state/GitFilesProtocol.ts';
import { HostSessions } from '../main/ets/state/HostSessions.ts';
import { HostFilesState } from '../main/ets/state/HostFilesState.ts';

const settle = () => new Promise(resolve => setImmediate(resolve));
const path = '/home/sub/notes.txt';

async function editFile() {
  const parts = {
    ...kit, ...protocol, hostFilesCopy, HostFilesState, ...load('theme/GitFilesStrings.ets'),
    ...load('theme/HostAdminStrings.ets'), scaledFont: size => size, LazyForEach() {},
  };
  const { FileEditorPage } = load('pages/FileEditorPage.ets', parts);
  let editorProps;
  const { HostFilesPage } = load('pages/HostFilesPage.ets', {
    ...parts, FileEditorPage: props => { editorProps = props; },
  });
  let listener;
  let online = true;
  let generation = 1;
  const f = {
    writes: [], reads: 0, listing: 'normal', conflict: false, rejectSend: false,
    async connect(value) {
      online = value;
      generation++;
      listener?.('mac');
      await settle();
    },
    async mount(hostId = 'mac') {
      f.page?.aboutToDisappear();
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
    const error = code => client.receive({ type: 'error', id, error: { code, message: code } });
    if (method === 'fs.roots') return reply({ home: '/home', sep: '/', roots: [{ path: '/', kind: 'root' }] });
    if (method === 'fs.listDir') {
      if (f.listing === 'failed') return error('forbidden');
      const truncated = f.listing === 'truncated';
      const entries = truncated ? Array.from({ length: 5000 }, (_, i) => ({
        path: params.path + '/a' + i, name: 'a' + i, kind: 'file', readable: true,
      })) : params.path === '/home/sub' ? [{ name: 'notes.txt', path, kind: 'file', readable: true, writable: true }] : [];
      return reply({ path: params.path, entries, truncated });
    }
    if (method === 'fs.read') {
      f.reads++;
      return reply({ kind: 'text', path, text: 'old', version: 'v1', editable: true });
    }
    if (method === 'fs.write') {
      if (f.rejectSend) throw new Error('offline');
      f.writes.push(params);
      if (f.lostReply) throw new Error('Request cancelled');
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

test('discarding, undoing and switching computers cannot bring back old edits', async () => {
  const f = await editFile();
  f.active.performUndo();
  await f.mount();
  assert.equal(f.page.editing, false);
  await f.page.edit(f.page.files.entries[0]);
  const editor = f.editor();
  editor.applyTextChange('discard', true);
  editor.onClose();
  await f.mount();
  assert.equal(f.page.editing, false);
  await f.page.edit(f.page.files.entries[0]);
  f.editor().applyTextChange('private', true);
  await f.mount('other');
  assert.equal(f.page.editing, false);
  assert.equal(f.page.files.path, '/home');
  await f.mount();
  assert.equal(f.page.editing, false);
});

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
