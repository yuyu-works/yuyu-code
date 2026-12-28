import test from 'node:test';
import assert from 'node:assert/strict';
import { RoutinePromptEdit } from '../main/ets/index.ts';

test('untouched prompt adopts remote change without saving', () => {
  const edit = new RoutinePromptEdit('old');
  assert.equal(edit.commit('new', true), null);
  assert.equal(edit.text, 'new');
  assert.equal(edit.base, 'new');
});

test('sync updates remote when unfocused and untouched, preserves text while focused', () => {
  const edit = new RoutinePromptEdit('old');
  assert.equal(edit.sync('new', false), true);
  assert.equal(edit.text, 'new');
  assert.equal(edit.base, 'new');

  assert.equal(edit.sync('newer', true), false);
  assert.equal(edit.text, 'new');
  assert.equal(edit.base, 'new');

  // Leaving focus without editing adopts newer remote prompt without saving.
  assert.equal(edit.commit('newer', true), null);
  assert.equal(edit.text, 'newer');
  assert.equal(edit.base, 'newer');
});

test('unsaved user edits are preserved across remote changes and save over remote', () => {
  const edit = new RoutinePromptEdit('old');
  edit.text = 'mine';
  assert.equal(edit.sync('remote', false), false);
  assert.equal(edit.text, 'mine');
  assert.equal(edit.base, 'old');

  const attempt = edit.commit('remote', true);
  assert.equal(attempt?.prompt, 'mine');
  assert.equal(edit.base, 'mine');
});

test('blank prompt restores remote without saving', () => {
  const edit = new RoutinePromptEdit('old');
  edit.text = '   \n\t ';
  assert.equal(edit.commit('remote', true), null);
  assert.equal(edit.text, 'remote');
  assert.equal(edit.base, 'remote');
});

test('in-flight save deduplicates back-to-back commit calls', () => {
  const edit = new RoutinePromptEdit('old');
  edit.text = 'edited';
  const first = edit.commit('old', true);
  assert.equal(first?.prompt, 'edited');
  assert.equal(edit.base, 'edited');

  // Leaving while the first save is still in flight does not send again or roll back.
  assert.equal(edit.commit('old', false), null);
  assert.equal(edit.text, 'edited');
  assert.equal(edit.base, 'edited');
});

test('failed save keeps unsaved state across remote updates and retries on next commit', () => {
  const edit = new RoutinePromptEdit('old');
  edit.text = 'edited';
  const first = edit.commit('old', true);
  assert.ok(first !== null);

  edit.failed(first.id);
  assert.equal(edit.text, 'edited');
  assert.equal(edit.base, 'old');

  assert.equal(edit.sync('remote', false), false);
  assert.equal(edit.text, 'edited');
  assert.equal(edit.base, 'old');

  const retry = edit.commit('remote', true);
  assert.equal(retry?.prompt, 'edited');
  assert.notEqual(retry?.id, first.id);
});

test('overlapping attempts handle out-of-order failures and successes safely', () => {
  // Late failure of an earlier attempt does not disturb a newer save.
  {
    const edit = new RoutinePromptEdit('old');
    edit.text = 'first';
    const first = edit.commit('old', true);
    edit.text = 'second';
    const second = edit.commit('old', false);
    assert.ok(first !== null && second !== null);

    edit.failed(first.id);
    assert.equal(edit.base, 'second');
    assert.equal(edit.commit('old', false), null);

    assert.equal(edit.succeeded(second.id, 'second'), true);
    assert.equal(edit.commit('second', true), null);
  }

  // Second save failing after first succeeds restores base to the first confirmed prompt.
  {
    const edit = new RoutinePromptEdit('old');
    edit.text = 'first';
    const first = edit.commit('old', true);
    edit.text = 'second';
    const second = edit.commit('old', false);
    assert.ok(first !== null && second !== null);

    assert.equal(edit.succeeded(first.id, 'first'), true);
    edit.failed(second.id);
    assert.equal(edit.base, 'first');
    assert.equal(edit.text, 'second');
    assert.equal(edit.sync('first', false), false);
    assert.equal(edit.commit('first', true)?.prompt, 'second');
  }

  // Second save failing before first fails keeps original confirmed base.
  {
    const edit = new RoutinePromptEdit('old');
    edit.text = 'first';
    const first = edit.commit('old', true);
    edit.text = 'second';
    const second = edit.commit('old', false);
    assert.ok(first !== null && second !== null);

    edit.failed(second.id);
    edit.failed(first.id);
    assert.equal(edit.base, 'old');
    edit.text = 'first';
    assert.equal(edit.commit('old', true)?.prompt, 'first');
  }

  // Late success or failure after a newer save already succeeded is ignored.
  {
    const edit = new RoutinePromptEdit('old');
    edit.text = 'first';
    const first = edit.commit('old', true);
    edit.text = 'second';
    const second = edit.commit('old', false);
    assert.ok(first !== null && second !== null);

    assert.equal(edit.succeeded(second.id, 'second'), true);
    assert.equal(edit.succeeded(first.id, 'first'), false);
    edit.failed(first.id);
    assert.equal(edit.base, 'second');
    assert.equal(edit.text, 'second');
    assert.equal(edit.commit('second', true), null);
  }
});
