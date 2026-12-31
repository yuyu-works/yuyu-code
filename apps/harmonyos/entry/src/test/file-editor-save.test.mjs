import { rejectedFileWrite } from '../main/ets/state/FileDrafts.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import { hostFilesCopy } from '../main/ets/yuyu/YuyuHostFilesText.ts';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { load, open } from '../../../yuyu_kit/src/test/ets-page.mjs';
import * as protocol from '../main/ets/state/GitFilesProtocol.ts';

import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { friendlyErrorWords } from '../main/ets/state/ErrorWords.ts';
import {
  buildFilesWriteParams,
  isFileConflictError,
  parseFileWrittenResult,
} from '../main/ets/state/GitFilesProtocol.ts';

test('edits made during a write stay unsaved and keep the editor open', async () => {
  const { FileEditorPage } = load('pages/FileEditorPage.ets', {
    ...kit, ...protocol, hostFilesCopy, ...load('theme/GitFilesStrings.ets'),
  });
  const events = [];
  const page = open(FileEditorPage, {
    relativePath: 'note.txt', initialVersion: 'v1',
    store: {
      async requestHost(host, method, params) {
        events.push([method, params.text, params.version]);
        return { version: 'v2', size: params.text.length };
      },
      showToast: () => events.push('toast'),
    },
    onSaved: (text, version) => events.push(['saved', text, version]),
    onClose: () => events.push('close'),
  });
  page.applyTextChange('first', true);
  page.closeAfterSave = true;
  const saving = page.saveFile(false);
  page.applyTextChange('second', true);
  await saving;
  assert.equal(page.savedText, 'first');
  assert.equal(page.text, 'second');
  assert.ok(page.isDirty());
  assert.deepEqual(events, [['files.write', 'first', 'v1'], ['saved', 'first', 'v2']]);
  await page.saveFile(false);
  assert.deepEqual(events.slice(2), [['files.write', 'second', 'v2'], 'toast', ['saved', 'second', 'v2']]);
  assert.equal(page.isDirty(), false);
});

test('the host editor uses its own read and write, and overwrites only from the conflict sheet', async () => {
  const { FileEditorPage } = load('pages/FileEditorPage.ets', {
    ...kit, ...protocol, hostFilesCopy, ...load('theme/GitFilesStrings.ets'),
  });
  const sent = [];
  const page = open(FileEditorPage, {
    relativePath: 'note.txt', initialVersion: 'v1', initialText: 'old',
    store: { showToast() {} },
    access: {
      read: async () => ({ kind: 'text', text: 'other', version: 'v3', size: 5 }),
      write: async (text, version) => {
        sent.push([text, version]);
        if (version !== null) throw Object.assign(new Error('changed'), { code: 'conflict' });
        return { version: 'v2', size: 4 };
      },
    },
  });
  page.applyTextChange('mine', true);
  await page.saveFile(true);
  assert.deepEqual(sent, []);
  await page.saveFile(false);
  assert.deepEqual(sent, [['mine', 'v1']]);
  assert.equal(page.conflictConfirmOpen, true);
  assert.equal(page.isDirty(), true);
  await page.saveFile(true);
  assert.equal(page.conflictConfirmOpen, false);
  assert.equal(page.currentVersion, 'v2');
  assert.equal(page.isDirty(), false);
  assert.deepEqual(sent.at(-1), ['mine', null]);
  await page.reloadLatestFromHost();
  assert.equal(page.savedText, 'other');
  assert.equal(page.currentVersion, 'v3');
});

test('a missing version or receipt never silently overwrites or marks an edit saved', async () => {
  const { FileEditorPage } = load('pages/FileEditorPage.ets', {
    ...kit, ...protocol, hostFilesCopy, ...load('theme/GitFilesStrings.ets'),
  });
  const versions = [];
  const page = open(FileEditorPage, {
    relativePath: 'a.txt',
    store: {
      requestHost: async (_, __, params) => { versions.push(params.version); return null; },
      showToast: () => assert.fail('missing receipt'),
    },
  });
  page.applyTextChange('draft', true);
  await page.saveFile(false);
  assert.deepEqual(versions, []);
  page.editorState.currentVersion = 'v1';
  page.syncEditorDraft();
  await page.saveFile(false);
  assert.deepEqual(versions, ['v1']);
  assert.equal(page.isDirty(), true);
});

const source = readFileSync(new URL('../main/ets/pages/FileEditorPage.ets', import.meta.url), 'utf8');
const structBody = source.slice(source.indexOf('export struct FileEditorPage {'), source.indexOf('@Component\nexport struct FilePreviewPage'));

function extractMethod(name) {
  const re = new RegExp(`  (?:private )?(?:async )?${name}\\(`);
  const match = re.exec(structBody);
  if (match === null) return null;
  let depth = 0;
  for (let i = structBody.indexOf('{', match.index); i < structBody.length; i++) {
    if (structBody[i] === '{') depth++;
    if (structBody[i] === '}' && --depth === 0) {
      return structBody.slice(match.index, i + 1);
    }
  }
  throw new Error(`unterminated method: ${name}`);
}

function createEditorPage(options = {}) {
  const names = [
    'aboutToAppear',
    'aboutToDisappear',
    'isDirty',
    'findOptions',
    'currentMatches',
    'clampedMatchIndex',
    'applyTextChange',
    'performUndo',
    'performRedo',
    'performIndent',
    'replaceCurrentMatch',
    'replaceAllMatches',
    'handleCancelTap',
    'closeEditor',
    'cancelConflict',
    'session', 'current', 'rememberDraft', 'fileAccess', 'projectGeneration', 'fileError',
    'syncEditorDraft',
    'saveFile',
    'reloadLatestFromHost',
  ];
  const methods = names.map((n) => extractMethod(n)).filter((m) => m !== null);
  const copy = {
    tooLargeSaveError: 'Too large',
    fileSaved: 'Saved',
    fileReloaded: 'Reloaded latest version',
  };
  const toasts = [];
  const savedCalls = [];
  const closeCalls = [];
  const writeCalls = [];
  const readCalls = [];

  const deps = {
    rejectedFileWrite, hostFilesCopy, MAX_UNDO_STACK: 60,
    fileWriteLimitFor: kit.fileWriteLimitFor,
    utf8ByteLength: kit.utf8ByteLength,
    findEditorMatches: kit.findEditorMatches,
    replaceEditorMatch: kit.replaceEditorMatch,
    replaceAllEditorMatches: kit.replaceAllEditorMatches,
    adjustEditorIndent: kit.adjustEditorIndent,
    FileEditorState: kit.FileEditorState,
    buildFilesWriteParams,
    parseFileWrittenResult,
    isFileConflictError,
    friendlyErrorWords,
  };
  const depNames = Object.keys(deps);
  const depValues = depNames.map((k) => deps[k]);

  const clsSrc = stripTypeScriptTypes(`class EditorPage {\n${methods.join('\n\n')}\n}`);
  const Page = new Function(...depNames, `${clsSrc}\nreturn EditorPage;`)(...depValues);
  const page = new Page();

  const initialText = options.initialText ?? 'A';
  const initialVersion = options.initialVersion ?? 'v1';

  Object.assign(page, {
    hostId: 'h1',
    projectPath: '/proj',
    relativePath: 'notes.txt',
    initialText,
    initialVersion,
    language: 'en',
    text: '',
    savedText: '',
    currentVersion: '',
    saving: false,
    errorText: '',
    selStart: 0,
    selEnd: 0,
    undoStack: [],
    redoStack: [],
    showFindBar: false,
    findQuery: '',
    replaceQuery: '',
    matchCase: false,
    wholeWord: false,
    useRegex: false,
    activeMatchIndex: 0,
    unsavedConfirmOpen: false,
    conflictConfirmOpen: false,
    closeAfterSave: false,
    suppressUndoPush: false,
    closed: false, attempt: 0, saveUnconfirmed: false,
    editorState: kit.FileEditorState ? new kit.FileEditorState(initialText, initialVersion) : undefined,
    copy: () => copy,
    onClose: () => {
      closeCalls.push(true);
    },
    onSaved: (nextText, nextVersion, nextSize) => {
      savedCalls.push({ text: nextText, version: nextVersion, size: nextSize });
    },
    store: {
      showToast: (msg) => {
        toasts.push(msg);
      },
      requestHost: async (_hostId, method, params, onStart) => {
        onStart?.();
        writeCalls.push({ method, params });
        if (options.onWrite) return await options.onWrite(params);
        return { version: 'v2', size: kit.utf8ByteLength(params.text) };
      },
      readProjectFile: async (_hostId, projectPath, relativePath) => {
        readCalls.push({ projectPath, relativePath });
        if (options.onRead) return await options.onRead();
        return { kind: 'text', path: relativePath, text: 'HOST', version: 'v2', size: 4 };
      },
    },
  });

  page.aboutToAppear();
  return { page, toasts, savedCalls, closeCalls, writeCalls, readCalls };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

test('#382 typing during save keeps new text unsaved and does not close', async () => {
  const gate = deferred();
  const { page, savedCalls, closeCalls, writeCalls } = createEditorPage({
    initialText: 'orig',
    initialVersion: 'v1',
    onWrite: () => gate.promise,
  });

  page.applyTextChange('A', true);
  page.closeAfterSave = true;
  const firstSave = page.saveFile(false);

  // User keeps typing while files.write is in flight.
  page.applyTextChange('AB', true);
  gate.resolve({ version: 'v2', size: 1 });
  await firstSave;

  assert.equal(page.savedText, 'A');
  assert.equal(page.text, 'AB');
  assert.equal(page.isDirty(), true);
  assert.equal(page.closeAfterSave, false);
  assert.equal(closeCalls.length, 0);
  assert.deepEqual(savedCalls, [{ text: 'A', version: 'v2', size: 1 }]);

  // Closing now asks the normal unsaved-changes confirmation instead of silently dropping "B".
  page.handleCancelTap();
  assert.equal(page.unsavedConfirmOpen, true);
  assert.equal(closeCalls.length, 0);

  // Next save sends the newer text "AB" against v2.
  page.store.requestHost = async (_h, method, params) => {
    writeCalls.push({ method, params });
    return { version: 'v3', size: 2 };
  };
  await page.saveFile(false);
  assert.equal(writeCalls[1].params.text, 'AB');
  assert.equal(writeCalls[1].params.version, 'v2');
  assert.equal(page.savedText, 'AB');
  assert.equal(page.isDirty(), false);
});

test('#382 undo, redo, and find-replace during save count as edits', async () => {
  // Undo during save
  {
    const gate = deferred();
    const { page, closeCalls } = createEditorPage({
      initialText: 'A',
      initialVersion: 'v1',
      onWrite: () => gate.promise,
    });
    page.applyTextChange('AB', true);
    page.closeAfterSave = true;
    const p = page.saveFile(false);
    page.performUndo();
    assert.equal(page.text, 'A');
    gate.resolve({ version: 'v2', size: 2 });
    await p;
    assert.equal(page.savedText, 'AB');
    assert.equal(page.text, 'A');
    assert.equal(page.isDirty(), true);
    assert.equal(closeCalls.length, 0);
  }

  // Redo during save
  {
    const gate = deferred();
    const { page } = createEditorPage({
      initialText: 'A',
      initialVersion: 'v1',
      onWrite: () => gate.promise,
    });
    page.applyTextChange('AB', true);
    page.performUndo();
    const p = page.saveFile(false);
    page.performRedo();
    assert.equal(page.text, 'AB');
    gate.resolve({ version: 'v2', size: 1 });
    await p;
    assert.equal(page.savedText, 'A');
    assert.equal(page.text, 'AB');
    assert.equal(page.isDirty(), true);
  }

  // Replace current and replace all during save
  {
    const gate = deferred();
    const { page } = createEditorPage({
      initialText: 'foo foo',
      initialVersion: 'v1',
      onWrite: () => gate.promise,
    });
    page.showFindBar = true;
    page.findQuery = 'foo';
    page.replaceQuery = 'bar';
    const p = page.saveFile(false);
    page.replaceCurrentMatch();
    assert.equal(page.text, 'bar foo');
    gate.resolve({ version: 'v2', size: 7 });
    await p;
    assert.equal(page.savedText, 'foo foo');
    assert.equal(page.isDirty(), true);

    const gate2 = deferred();
    page.store.requestHost = () => gate2.promise;
    const p2 = page.saveFile(false);
    page.replaceAllMatches();
    assert.equal(page.text, 'bar bar');
    gate2.resolve({ version: 'v3', size: 7 });
    await p2;
    assert.equal(page.savedText, 'bar foo');
    assert.equal(page.text, 'bar bar');
    assert.equal(page.isDirty(), true);
  }
});

test('#382 typing during reload keeps user text, preserves old version, and reopens conflict', async () => {
  const gate = deferred();
  const { page, toasts, savedCalls, writeCalls } = createEditorPage({
    initialText: 'orig',
    initialVersion: 'v1',
    onRead: () => gate.promise,
  });

  page.applyTextChange('A', true);
  page.conflictConfirmOpen = false;
  const reload = page.reloadLatestFromHost();

  // User edits while reload is in flight.
  page.applyTextChange('AB', true);
  gate.resolve({ kind: 'text', path: 'notes.txt', text: 'host-v2', version: 'v2', size: 7 });
  await reload;

  assert.equal(page.text, 'AB');
  assert.equal(page.savedText, 'orig');
  assert.equal(page.currentVersion, 'v1');
  assert.equal(page.conflictConfirmOpen, true);
  assert.equal(page.undoStack.length, 2);
  assert.equal(toasts.length, 0);
  assert.equal(savedCalls.length, 0);

  // A subsequent normal save must still send v1 so it cannot silently overwrite host-v2.
  await page.saveFile(false);
  assert.equal(writeCalls[0].params.version, 'v1');
  assert.equal(writeCalls[0].params.text, 'AB');

  // Reloading without further edits applies host content and clears conflict.
  page.store.readProjectFile = async () => ({
    kind: 'text',
    path: 'notes.txt',
    text: 'host-v3',
    version: 'v3',
    size: 7,
  });
  await page.reloadLatestFromHost();
  assert.equal(page.text, 'host-v3');
  assert.equal(page.savedText, 'host-v3');
  assert.equal(page.currentVersion, 'v3');
  assert.equal(page.conflictConfirmOpen, false);
  assert.equal(page.undoStack.length, 0);
  assert.equal(toasts.at(-1), 'Reloaded latest version');
});

test('#382 late save or reload result after page disappears does not toast or mutate state', async () => {
  // Late save result
  {
    const gate = deferred();
    const { page, toasts, savedCalls, closeCalls } = createEditorPage({
      initialText: 'orig',
      initialVersion: 'v1',
      onWrite: () => gate.promise,
    });
    page.applyTextChange('edited', true);
    page.closeAfterSave = true;
    const save = page.saveFile(false);
    assert.equal(typeof page.aboutToDisappear, 'function', 'FileEditorPage must implement aboutToDisappear');
    page.aboutToDisappear();
    gate.resolve({ version: 'v2', size: 6 });
    await save;

    assert.equal(page.savedText, 'orig');
    assert.equal(page.currentVersion, 'v1');
    assert.equal(toasts.length, 0);
    assert.equal(savedCalls.length, 0);
    assert.equal(closeCalls.length, 0);
  }

  // Late reload result
  {
    const gate = deferred();
    const { page, toasts, savedCalls } = createEditorPage({
      initialText: 'orig',
      initialVersion: 'v1',
      onRead: () => gate.promise,
    });
    page.applyTextChange('edited', true);
    const reload = page.reloadLatestFromHost();
    assert.equal(typeof page.aboutToDisappear, 'function', 'FileEditorPage must implement aboutToDisappear');
    page.aboutToDisappear();
    gate.resolve({ kind: 'text', path: 'notes.txt', text: 'host-v2', version: 'v2', size: 7 });
    await reload;

    assert.equal(page.text, 'edited');
    assert.equal(page.savedText, 'orig');
    assert.equal(page.currentVersion, 'v1');
    assert.equal(toasts.length, 0);
    assert.equal(savedCalls.length, 0);
  }
});
