import assert from 'node:assert/strict';
import test from 'node:test';
import { hostFilesCopy } from '../main/ets/yuyu/YuyuHostFilesText.ts';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { load, open } from '../../../yuyu_kit/src/test/ets-page.mjs';
import * as protocol from '../main/ets/state/GitFilesProtocol.ts';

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
  page.currentVersion = 'v1';
  await page.saveFile(false);
  assert.deepEqual(versions, ['v1']);
  assert.equal(page.isDirty(), true);
});
