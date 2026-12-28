import test from 'node:test';
import assert from 'node:assert/strict';
import {
  FileEditorState,
  fileWriteLimitFor,
  findEditorMatches,
  utf8ByteLength,
} from '../main/ets/index.ts';

test('save snapshots outgoing text and keeps later typing, undo, redo, indent, and replace dirty', () => {
  const editor = new FileEditorState('initial', 'v1');
  editor.applyChange('A', true);
  editor.closeAfterSave = true;

  const begin = editor.beginSave(false, fileWriteLimitFor('notes.txt'));
  assert.equal(begin.started, true);
  assert.equal(begin.snapshot?.sentText, 'A');
  assert.equal(begin.snapshot?.sentBytes, 1);
  assert.equal(begin.snapshot?.versionToSend, 'v1');

  // Typing during save
  editor.applyChange('AB', true);
  const done = editor.finishSaveSuccess(begin.snapshot, { version: 'v2', size: 1 });
  assert.equal(done.ignored, false);
  assert.equal(done.savedText, 'A');
  assert.equal(done.nextVersion, 'v2');
  assert.equal(done.nextSize, 1);
  assert.equal(done.dirtyAfter, true);
  assert.equal(done.shouldClose, false);
  assert.equal(editor.savedText, 'A');
  assert.equal(editor.text, 'AB');
  assert.equal(editor.isDirty(), true);
  assert.equal(editor.closeAfterSave, false);

  // Clean save closes when closeAfterSave is set and no edits occurred during save
  editor.closeAfterSave = true;
  const begin2 = editor.beginSave(false, fileWriteLimitFor('notes.txt'));
  assert.equal(begin2.snapshot?.sentText, 'AB');
  assert.equal(begin2.snapshot?.versionToSend, 'v2');
  const done2 = editor.finishSaveSuccess(begin2.snapshot, null);
  assert.equal(done2.nextSize, utf8ByteLength('AB'));
  assert.equal(done2.dirtyAfter, false);
  assert.equal(done2.shouldClose, true);
  assert.equal(editor.alive, false);
});

test('undo, redo, indent, and find-replace during save leave the editor dirty', () => {
  // Undo + Redo
  const editor = new FileEditorState('one', 'v1');
  editor.applyChange('two', true);
  const s1 = editor.beginSave(false, fileWriteLimitFor('a.txt'));
  assert.equal(editor.undo(), true);
  assert.equal(editor.text, 'one');
  const r1 = editor.finishSaveSuccess(s1.snapshot, { version: 'v2', size: 3 });
  assert.equal(r1.dirtyAfter, true);
  assert.equal(editor.savedText, 'two');
  assert.equal(editor.text, 'one');

  const s2 = editor.beginSave(false, fileWriteLimitFor('a.txt'));
  assert.equal(editor.redo(), true);
  assert.equal(editor.text, 'two');
  const r2 = editor.finishSaveSuccess(s2.snapshot, { version: 'v3', size: 3 });
  assert.equal(r2.dirtyAfter, true);
  assert.equal(editor.savedText, 'one');
  assert.equal(editor.text, 'two');

  // Indent
  const s3 = editor.beginSave(false, fileWriteLimitFor('a.txt'));
  editor.indent(0, 0, false);
  assert.equal(editor.text, '  two');
  const r3 = editor.finishSaveSuccess(s3.snapshot, { version: 'v4', size: 3 });
  assert.equal(r3.dirtyAfter, true);
  assert.equal(editor.savedText, 'two');

  // Find & Replace (single and all)
  const replacer = new FileEditorState('cat cat', 'v1');
  const opts = { matchCase: false, wholeWord: false, useRegex: false };
  const s4 = replacer.beginSave(false, fileWriteLimitFor('a.txt'));
  const matches = findEditorMatches(replacer.text, 'cat', opts);
  assert.equal(replacer.replaceMatch(matches[0], 'dog'), true);
  const r4 = replacer.finishSaveSuccess(s4.snapshot, { version: 'v2', size: 7 });
  assert.equal(r4.dirtyAfter, true);
  assert.equal(replacer.savedText, 'cat cat');
  assert.equal(replacer.text, 'dog cat');

  const s5 = replacer.beginSave(false, fileWriteLimitFor('a.txt'));
  assert.equal(replacer.replaceAll('cat', 'fox', opts), true);
  const r5 = replacer.finishSaveSuccess(s5.snapshot, { version: 'v3', size: 7 });
  assert.equal(r5.dirtyAfter, true);
  assert.equal(replacer.savedText, 'dog cat');
  assert.equal(replacer.text, 'dog fox');
});

test('conflict flow: keep mine while typing keeps later text unsaved; reload while editing preserves version and reopens conflict', () => {
  const editor = new FileEditorState('orig', 'v1');
  editor.applyChange('local1', true);

  // First save hits conflict
  const s1 = editor.beginSave(false, fileWriteLimitFor('a.txt'));
  const f1 = editor.finishSaveFailure(s1.snapshot, true);
  assert.equal(f1.ignored, false);
  assert.equal(f1.conflict, true);
  assert.equal(editor.currentVersion, 'v1');

  // Reload starts, user types while reload is in flight
  const rel1 = editor.beginReload();
  assert.ok(rel1 !== null);
  editor.applyChange('local2', true);
  const res1 = editor.finishReloadSuccess(rel1, 'host-v2', 'v2', 7);
  assert.equal(res1.ignored, false);
  assert.equal(res1.applied, false);
  assert.equal(res1.conflictReopened, true);
  assert.equal(res1.showReloadedToast, false);
  assert.equal(res1.notifySaved, false);
  // Text, savedText, currentVersion, and undo stack must remain intact.
  assert.equal(editor.text, 'local2');
  assert.equal(editor.savedText, 'orig');
  assert.equal(editor.currentVersion, 'v1');
  assert.deepEqual(editor.undoStack, ['orig', 'local1']);

  // Reload starts, user edits and undoes back to same text -> revision still changed, so conflict reopens
  const relRev = editor.beginReload();
  editor.applyChange('local3', true);
  editor.undo();
  const resRev = editor.finishReloadSuccess(relRev, 'host-v2', 'v2', 7);
  assert.equal(resRev.applied, false);
  assert.equal(resRev.conflictReopened, true);
  assert.equal(editor.currentVersion, 'v1');

  // Force overwrite ("Keep mine") while typing keeps new edits dirty
  const force = editor.beginSave(true, fileWriteLimitFor('a.txt'));
  assert.equal(force.snapshot?.versionToSend, null);
  assert.equal(force.snapshot?.sentText, 'local2');
  editor.applyChange('local2+more', true);
  const forceDone = editor.finishSaveSuccess(force.snapshot, { version: 'v3', size: 6 });
  assert.equal(forceDone.savedText, 'local2');
  assert.equal(forceDone.dirtyAfter, true);
  assert.equal(editor.text, 'local2+more');
  assert.equal(editor.savedText, 'local2');
  assert.equal(editor.currentVersion, 'v3');

  // Clean reload without edits replaces text, version, and clears undo/redo
  const rel2 = editor.beginReload();
  const res2 = editor.finishReloadSuccess(rel2, 'host-v4', 'v4', undefined);
  assert.equal(res2.applied, true);
  assert.equal(res2.conflictReopened, false);
  assert.equal(res2.showReloadedToast, true);
  assert.equal(res2.nextSize, utf8ByteLength('host-v4'));
  assert.equal(editor.text, 'host-v4');
  assert.equal(editor.savedText, 'host-v4');
  assert.equal(editor.currentVersion, 'v4');
  assert.equal(editor.undoStack.length, 0);
  assert.equal(editor.redoStack.length, 0);
});

test('disposing the editor ignores late save and reload completions and failures', () => {
  const editor = new FileEditorState('orig', 'v1');
  editor.applyChange('edited', true);
  editor.closeAfterSave = true;

  const s1 = editor.beginSave(false, fileWriteLimitFor('a.txt'));
  editor.dispose();
  const done = editor.finishSaveSuccess(s1.snapshot, { version: 'v2', size: 6 });
  assert.equal(done.ignored, true);
  assert.equal(done.showSavedToast, false);
  assert.equal(done.notifySaved, false);
  assert.equal(done.shouldClose, false);
  assert.equal(editor.savedText, 'orig');
  assert.equal(editor.currentVersion, 'v1');

  const fail = editor.finishSaveFailure(s1.snapshot, true);
  assert.equal(fail.ignored, true);
  assert.equal(fail.conflict, false);

  const editor2 = new FileEditorState('orig', 'v1');
  const rel = editor2.beginReload();
  editor2.dispose();
  const relRes = editor2.finishReloadSuccess(rel, 'host-v2', 'v2', 7);
  assert.equal(relRes.ignored, true);
  assert.equal(relRes.applied, false);
  assert.equal(relRes.showReloadedToast, false);
  assert.equal(editor2.text, 'orig');
  assert.equal(editor2.finishReloadFailure(), false);
});
