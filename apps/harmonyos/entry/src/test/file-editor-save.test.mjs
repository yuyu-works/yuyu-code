import assert from 'node:assert/strict';
import test from 'node:test';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { load, open } from '../../../yuyu_kit/src/test/ets-page.mjs';
import * as protocol from '../main/ets/state/GitFilesProtocol.ts';

test('edits made during a write stay unsaved and keep the editor open', async () => {
  const { FileEditorPage } = load('pages/FileEditorPage.ets', {
    ...kit, ...protocol, ...load('theme/GitFilesStrings.ets'),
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
