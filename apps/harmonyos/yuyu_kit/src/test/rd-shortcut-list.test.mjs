import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import * as kit from '../main/ets/index.ts';
import { load } from './ets-page.mjs';

const {
  MAX_SHORTCUTS, addShortcut, applyShortcutEdit, canonicalModifiers, deleteShortcut,
  desktopMenuShortcuts, editShortcut, hasDuplicateShortcutKey, matchingPresetId,
  moveHandShortcut, panelShortcuts, pinShortcut, presetIdsFor, recognizedShortcut,
  sameShortcutKey, shortcutGroups, unpinShortcut,
} = kit;
const rdStrings = load('yuyu/RemoteDesktopStrings.ets');
const { desktopShortcutRecognizedName } = load('yuyu/DesktopShortcutStrings.ets', { ...kit, ...rdStrings });
const vectors = JSON.parse(readFileSync(
  new URL('../../../../../src/shared/remote/rd-shortcut-vectors.json', import.meta.url),
  'utf8',
));

for (let i = 0; i < vectors.groups.length; i++) {
  const example = vectors.groups[i];
  test(`shared group vector [${i}]: ${example.os}`, () => {
    const groups = shortcutGroups(example.input, example.os);
    assert.deepEqual(groups.hand.map(item => item.id), example.hand);
    assert.deepEqual(groups.others.map(item => item.id), example.others);
    assert.deepEqual(desktopMenuShortcuts(example.input, example.os).map(item => item.id), example.menu);
  });
}

for (let i = 0; i < vectors.edits.length; i++) {
  const example = vectors.edits[i];
  test(`shared edit vector [${i}]: ${example.os} ${example.edit.kind}`, () => {
    const before = structuredClone(example.input);
    const result = applyShortcutEdit(example.input, example.os, example.edit);
    assert.deepEqual(example.input, before);
    if (example.error) {
      assert.deepEqual(result, { error: example.error });
    } else {
      assert.deepEqual(result, { items: example.expected });
      if (example.noWrite) assert.equal(result.items, example.input);
    }
  });
}

for (const example of vectors.recognized) {
  test(`shared recognized vector: ${example.os} ${example.id}`, () => {
    assert.equal(recognizedShortcut(example.key, example.os), example.id);
    // Modifier order does not matter when matching
    const reversed = { code: example.key.code, modifiers: [...example.key.modifiers].reverse() };
    assert.equal(recognizedShortcut(reversed, example.os), example.id);
    assert.equal(desktopShortcutRecognizedName('zh-CN', example.os, example.key), example.name);
    assert.equal(desktopShortcutRecognizedName('en', example.os, example.key), example.nameEn);
  });
}

test('panelShortcuts lists fixed four, then hand items, then unpinned custom items without duplicates', () => {
  const stored = [
    { id: 'copy', off: true },
    { id: 'switchApp', hand: true },
    { id: 'screenshot', hand: true },
    { id: 'u-aaaaaaaa', name: 'Build', key: { code: 'KeyB', modifiers: ['shift', 'meta'] }, hand: true },
    { id: 'u-bbbbbbbb', name: 'Run', key: { code: 'KeyR', modifiers: ['shift', 'meta'] } },
  ];
  const row = panelShortcuts(stored, 'mac');
  assert.deepEqual(row.map(i => i.id), ['copy', 'paste', 'undo', 'switchApp', 'screenshot', 'u-aaaaaaaa', 'u-bbbbbbbb']);

  const emptyRow = panelShortcuts([], 'windows');
  assert.deepEqual(emptyRow.map(i => i.id), ['copy', 'paste', 'undo', 'switchApp']);
});

test('phone helpers (pin, unpin, move, add, edit, delete) delegate cleanly to applyShortcutEdit', () => {
  let stored = [];
  stored = pinShortcut(stored, 'mac', 'screenshot').items;
  stored = pinShortcut(stored, 'mac', 'switchApp').items;
  stored = addShortcut(stored, 'mac', {
    id: 'u-11111111', key: { code: 'KeyT', modifiers: ['meta', 'shift'] },
    name: '重开关掉的标签页', hand: true, nameEdited: false,
  }).items;
  assert.deepEqual(shortcutGroups(stored, 'mac').hand.map(i => i.id), ['screenshot', 'switchApp', 'u-11111111']);
  assert.deepEqual(stored.find(i => i.id === 'u-11111111').key.modifiers, ['shift', 'meta']);

  stored = moveHandShortcut(stored, 'mac', 2, 0).items;
  assert.deepEqual(shortcutGroups(stored, 'mac').hand.map(i => i.id), ['u-11111111', 'screenshot', 'switchApp']);

  stored = unpinShortcut(stored, 'mac', 'screenshot').items;
  assert.equal(stored.some(i => i.id === 'screenshot'), false);

  // Untouched preset edit (pinned or unpinned) returns the exact original stored array
  const untouchedPinned = editShortcut(stored, 'mac', 'switchApp', {
    id: 'u-00000000', key: { code: 'Tab', modifiers: ['meta'] }, name: '切换应用', hand: true, nameEdited: false,
  });
  assert.equal(untouchedPinned.ok, true);
  assert.equal(untouchedPinned.items, stored);
  const untouchedOther = editShortcut(stored, 'mac', 'save', {
    id: 'u-00000000', key: { code: 'KeyS', modifiers: ['meta'] }, name: '保存', hand: false, nameEdited: false,
  });
  assert.equal(untouchedOther.ok, true);
  assert.equal(untouchedOther.items, stored);

  // Edit preset keeping hand & position
  const edited = editShortcut(stored, 'mac', 'switchApp', {
    id: 'u-22222222', key: { code: 'Tab', modifiers: ['ctrl'] }, name: '切窗口', hand: true, nameEdited: true,
  });
  assert.equal(edited.ok, true);
  stored = edited.items;
  assert.deepEqual(shortcutGroups(stored, 'mac').hand.map(i => i.id), ['u-11111111', 'u-22222222']);
  assert.equal(stored.some(i => i.id === 'switchApp' && i.off === true), true);

  // Edit custom toggling At hand OFF moves it to Others
  const unpinnedEdit = editShortcut(stored, 'mac', 'u-22222222', {
    id: 'u-22222222', key: { code: 'Tab', modifiers: ['ctrl'] }, name: '切窗口', hand: false, nameEdited: true,
  });
  assert.equal(unpinnedEdit.ok, true);
  stored = unpinnedEdit.items;
  assert.equal(shortcutGroups(stored, 'mac').hand.map(i => i.id).includes('u-22222222'), false);
  assert.equal(shortcutGroups(stored, 'mac').others[0].id, 'u-22222222');

  // Delete custom removes it; delete preset adds off: true
  stored = deleteShortcut(stored, 'mac', 'u-22222222').items;
  assert.equal(stored.some(i => i.id === 'u-22222222'), false);
  stored = deleteShortcut(stored, 'mac', 'save').items;
  assert.equal(stored.some(i => i.id === 'save' && i.off === true), true);

  // Presets match before recognized; duplicate helper matches applyShortcutEdit
  assert.equal(matchingPresetId({ code: 'Digit4', modifiers: ['meta', 'shift'] }, 'mac'), 'screenshot');
  assert.equal(hasDuplicateShortcutKey([], 'mac', { code: 'KeyC', modifiers: ['meta'] }), true);
  assert.equal(hasDuplicateShortcutKey([], 'mac', { code: 'KeyC', modifiers: ['meta'] }, undefined, true), false);
  assert.equal(hasDuplicateShortcutKey([{ id: 'copy', hand: true }], 'mac', { code: 'KeyC', modifiers: ['meta'] }, undefined, true), true);
  assert.deepEqual(canonicalModifiers(['meta', 'shift', 'ctrl', 'alt'], 'mac'), ['ctrl', 'alt', 'shift', 'meta']);
  assert.deepEqual(canonicalModifiers(['shift', 'alt', 'ctrl', 'meta'], 'windows'), ['meta', 'ctrl', 'alt', 'shift']);
  assert.equal(sameShortcutKey({ code: 'KeyT', modifiers: ['meta', 'shift'] }, { code: 'KeyT', modifiers: ['shift', 'meta'] }), true);

  // 50-row limit
  let filled = [];
  const needed = MAX_SHORTCUTS - presetIdsFor('mac').length;
  for (let i = 0; i < needed; i++) {
    filled = addShortcut(filled, 'mac', {
      id: 'u-' + String(i).padStart(8, '0'),
      key: { code: 'F' + ((i % 24) + 1), modifiers: i < 24 ? ['ctrl'] : ['alt', 'ctrl'] },
      hand: i % 2 === 0,
      nameEdited: false,
    }).items;
  }
  const overflow = addShortcut(filled, 'mac', {
    id: 'u-overflow', key: { code: 'KeyJ', modifiers: ['alt', 'meta'] }, hand: true, nameEdited: false,
  });
  assert.equal(overflow.ok, false);
  assert.equal(overflow.error, 'limit');
});
