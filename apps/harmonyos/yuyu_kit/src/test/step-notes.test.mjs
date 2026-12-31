import assert from 'node:assert/strict';
import test from 'node:test';
import { saveStepNote, stepNoteKey, stepNoteSent } from '../main/ets/index.ts';

test('stepNoteKey matches Overview key format character-for-character', () => {
  assert.equal(
    stepNoteKey('h1', 'scope-a', 'task-1', 1700000000000, 'review/plan/r-1'),
    'h1/task/["scope-a","task-1",1700000000000,"review/plan/r-1"]',
  );
  assert.equal(
    stepNoteKey('h1', 'scope-a', 'task-1', undefined, 'blocked/build/'),
    'h1/task/["scope-a","task-1",null,"blocked/build/"]',
  );
});

test('saveStepNote keeps the same draft object on identical text and drops empty text or empty keys', () => {
  const notes = new Map();
  const key = stepNoteKey('h1', 'scope-a', 'task-1', 1, 'review/plan/r-1');

  saveStepNote(notes, '', 'ignored');
  assert.equal(notes.size, 0);

  saveStepNote(notes, key, 'please revise');
  const first = notes.get(key);
  assert.deepEqual(first, { text: 'please revise' });

  // Writing the exact same text must not replace the stored object.
  saveStepNote(notes, key, 'please revise');
  assert.strictEqual(notes.get(key), first);

  // Writing different text updates it.
  saveStepNote(notes, key, 'please revise section 2');
  assert.notStrictEqual(notes.get(key), first);
  assert.deepEqual(notes.get(key), { text: 'please revise section 2' });

  // Clearing text removes the entry.
  saveStepNote(notes, key, '');
  assert.equal(notes.has(key), false);
});

test('stepNoteSent removes only an unchanged note and keeps newer edits', () => {
  const notes = new Map();
  const key = stepNoteKey('h1', 'scope-a', 'task-1', 1, 'review/plan/r-1');

  saveStepNote(notes, key, 'ship it');
  stepNoteSent(notes, '', 'ship it');
  assert.equal(notes.get(key)?.text, 'ship it');

  stepNoteSent(notes, key, 'different');
  assert.equal(notes.get(key)?.text, 'ship it');

  stepNoteSent(notes, key, 'ship it');
  assert.equal(notes.has(key), false);

  saveStepNote(notes, key, 'first');
  saveStepNote(notes, key, 'edited while sending');
  stepNoteSent(notes, key, 'first');
  assert.equal(notes.get(key)?.text, 'edited while sending');
});
