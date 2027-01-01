import assert from 'node:assert/strict';
import test from 'node:test';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { all, controls, load, mountedComponent, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';

const rdStrings = load('yuyu/RemoteDesktopStrings.ets');
const words = load('yuyu/DesktopShortcutStrings.ets', { ...kit, ...rdStrings });
const paletteMod = load('theme/Palette.ets', { ...kit });
const LIGHT = paletteMod.LIGHT_PALETTE;
const DARK = paletteMod.DARK_PALETTE;

function fixture(props = {}) {
  const edits = [];
  const closed = [];
  let serial = 0;
  const KeyType = { Down: 0, Up: 1, CANCEL: 3 };
  const shared = {
    ...kit, ...words, KeyType,
    LengthMetrics: { vp: value => value },
    newShortcutId: () => 'u-' + (++serial).toString(36).padStart(8, '0'),
  };
  const { DesktopShortcutEditor } = load('components/DesktopShortcutEditor.ets', shared);
  const { DesktopShortcutSheet } = load('components/DesktopShortcutSheet.ets', {
    ...shared, DesktopShortcutEditor,
  });
  const sheet = open(DesktopShortcutSheet, {
    palette: DARK, language: 'zh-CN', os: 'mac', sheetHeight: 874, bottom: 34,
    items: [],
    onEdit: items => {
      edits.push(items);
      sheet.items = items;
    },
    onClose: () => closed.push(true),
    ...props,
  });
  const press = label => {
    const button = controls(sheet).find(button => button.label === label);
    assert.ok(button, 'missing control ' + label + ' in ' + textOn(sheet));
    button.press();
  };
  const disabled = label => !controls(sheet).some(button => button.label === label);
  const tagged = (kind, label) => all(sheet, kind).find(node => node.accessibilityText?.[0] === label);
  const editor = () => mountedComponent(sheet, DesktopShortcutEditor);
  return { sheet, editor, edits, closed, press, disabled, tagged, KeyType };
}

test('manage list splits At hand and Others, pins/unpins/reorders cleanly, and keeps >= 44x44 targets', () => {
  const { sheet, edits, closed, press, tagged } = fixture({
    items: [{ id: 'switchApp', hand: true }, { id: 'screenshot', hand: true }],
  });
  const screen = textOn(sheet);
  assert.ok(screen.includes('放在手边'));
  assert.ok(screen.includes('其他'));
  assert.ok(screen.includes('切换应用 ⌘⇥'));
  assert.ok(screen.includes('截取选定区域 ⇧⌘4'));
  assert.ok(screen.includes('复制 ⌘C'));

  // Pin Copy from Others -> appended to end of At hand
  const pinCopy = tagged('Stack', '放到手边，复制');
  assert.ok(pinCopy.width[0] >= 44 && pinCopy.height[0] >= 44);
  pinCopy.onClick[0]();
  assert.deepEqual(edits[0], [
    { id: 'switchApp', hand: true },
    { id: 'screenshot', hand: true },
    { id: 'copy', hand: true },
  ]);

  // Reorder via drag handle menu and onMove
  const grip = tagged('Stack', '调整顺序，复制');
  assert.ok(grip.width[0] >= 44 && grip.height[0] >= 44);
  const [up, down] = grip.bindMenu[0];
  assert.equal(up.enabled, true);
  assert.equal(down.enabled, false);
  up.action();
  assert.deepEqual(edits[1].map(i => i.id), ['switchApp', 'copy', 'screenshot']);

  sheet.move(2, 0);
  assert.deepEqual(edits[2].map(i => i.id), ['screenshot', 'switchApp', 'copy']);

  // Unpin screenshot -> preset disappears from delta (returns to Others)
  const unpin = tagged('Stack', '移到其他，截取选定区域');
  assert.ok(unpin.width[0] >= 44 && unpin.height[0] >= 44);
  unpin.onClick[0]();
  assert.deepEqual(edits[3], [{ id: 'switchApp', hand: true }, { id: 'copy', hand: true }]);

  press('完成');
  assert.deepEqual(closed, [true]);
});

test('add sub-page covers all three tabs, Mac/Windows modifiers, auto-fill recognized names, duplicates, and Keep at hand', () => {
  const { sheet, editor, edits, press, disabled, tagged } = fixture({ language: 'zh-CN', os: 'mac', items: [] });
  press('加一个');
  assert.ok(textOn(sheet).includes('加一个快捷键'));
  assert.ok(disabled('存好'));

  // Select Command + Shift + T -> auto-fills recognized name '重开关掉的标签页'
  tagged('Column', 'Command').onClick[0]();
  tagged('Column', 'Shift').onClick[0]();
  tagged('Text', 'T').onClick[0]();
  assert.ok(!disabled('存好'));
  const [nameInput] = all(sheet, 'TextInput');
  assert.equal(nameInput.maxLength[0], 24);
  // Picking Cmd+C with Keep at hand OFF (already in Others) triggers duplicate warning
  tagged('Column', 'Shift').onClick[0]();
  tagged('Text', 'C').onClick[0]();
  tagged('Row', '放在手边').onClick[0]();
  assert.ok(textOn(sheet).includes('已经有这一个了'));
  assert.ok(disabled('存好'));
  tagged('Row', '放在手边').onClick[0]();

  // Switch to Function keys tab (F1-F24)
  press('功能键');
  assert.ok(textOn(sheet).includes('F1'));
  assert.ok(textOn(sheet).includes('F24'));
  tagged('Text', 'F12').onClick[0]();
  assert.ok(!textOn(sheet).includes('已经有这一个了'));
  assert.ok(!disabled('存好'));

  // Switch to Other tab (arrows, Space, Tab, Esc, Enter, Delete, Home, End, PgUp, PgDn, punctuation)
  press('其他');
  for (const cap of ['↑', '空格', 'Tab', 'Esc', '回车', '删除', 'Home', 'End', 'PgUp', 'PgDn', '/']) {
    assert.ok(textOn(sheet).includes(cap), 'missing other key ' + cap);
  }
  const arrow = tagged('Text', '上方向键');
  assert.ok(arrow.constraintSize[0].minWidth >= 44 && arrow.constraintSize[0].minHeight >= 44);

  // Return to letters tab, pick Cmd+Shift+T, verify auto-fill stops once user edits name
  press('字母和数字');
  tagged('Column', 'Shift').onClick[0]();
  tagged('Text', 'T').onClick[0]();
  assert.equal(editor().label, '重开关掉的标签页');
  const [inputBeforeEdit] = all(sheet, 'TextInput');
  inputBeforeEdit.onChange[0]('恢复页面');
  // Changing key after manual edit keeps user's custom name
  tagged('Text', 'B').onClick[0]();
  assert.equal(editor().label, '恢复页面');
  // Save with Keep at hand ON (default)
  press('存好');
  assert.deepEqual(edits[0], [{
    id: 'u-00000001',
    name: '恢复页面',
    key: { code: 'KeyB', modifiers: ['shift', 'meta'] },
    hand: true,
  }]);
  assert.ok(textOn(sheet).includes('恢复页面 ⇧⌘B'));
});

test('edit sub-page updates custom in place, converts edited preset to custom + off, and deletes both', () => {
  const { sheet, editor, edits, press, tagged } = fixture({
    language: 'en', os: 'windows',
    items: [
      { id: 'taskView', hand: true },
      { id: 'u-12345678', name: 'Build', key: { code: 'KeyB', modifiers: ['ctrl', 'shift'] }, hand: true },
    ],
  });
  assert.ok(textOn(sheet).includes('At hand'));
  assert.ok(textOn(sheet).includes('Others'));
  assert.ok(textOn(sheet).includes('Task view Win+Tab'));
  assert.ok(textOn(sheet).includes('Start menu Win'));

  // Tap custom item -> edit name and turn off Keep at hand
  tagged('Row', 'Shortcut, Build').onClick[0]();
  const [nameInput] = all(sheet, 'TextInput');
  nameInput.onChange[0]('Compile');
  tagged('Row', 'Keep at hand').onClick[0]();
  press('Save');
  assert.deepEqual(edits[0], [
    { id: 'taskView', hand: true },
    { id: 'u-12345678', name: 'Compile', key: { code: 'KeyB', modifiers: ['ctrl', 'shift'] } },
  ]);

  // Tap preset Task view -> edit key to Ctrl+Alt+T -> becomes custom in hand + off: true
  tagged('Row', 'Shortcut, Task view').onClick[0]();
  tagged('Column', 'Win').onClick[0]();
  tagged('Column', 'Ctrl').onClick[0]();
  tagged('Column', 'Alt').onClick[0]();
  press('Letters and numbers');
  tagged('Text', 'T').onClick[0]();
  press('Save');
  assert.equal(edits[1].some(i => i.id === 'taskView' && i.off === true), true);
  assert.equal(edits[1].some(i => i.id.startsWith('u-') && i.key.code === 'KeyT' && i.hand === true), true);

  // Tap Copy preset and Delete -> marked off: true; re-adding Ctrl+C restores it
  tagged('Row', 'Shortcut, Copy').onClick[0]();
  press('Delete');
  assert.equal(edits[2].some(i => i.id === 'copy' && i.off === true), true);
  assert.equal(tagged('Row', 'Shortcut, Copy'), undefined);

  press('Add');
  tagged('Column', 'Ctrl').onClick[0]();
  tagged('Text', 'C').onClick[0]();
  assert.equal(editor().label, 'Copy');
  press('Save');
  assert.equal(edits[3].some(i => i.id === 'copy' && i.hand === true), true);
  assert.equal(edits[3].some(i => i.id === 'copy' && i.off === true), false);
});

test('external keyboard records shortcuts directly unless Name input is focused', () => {
  const { sheet, editor, edits, press, KeyType } = fixture({ language: 'en', os: 'mac', items: [] });
  press('Add');
  const editorRoot = all(sheet, 'Column').find(node => node.onKeyEvent);
  assert.ok(editorRoot);
  const [nameInput] = all(sheet, 'TextInput');

  // While Name input is focused, hardware keys do not hijack typing
  nameInput.onFocus[0]();
  const ignored = editorRoot.onKeyEvent[0]({
    keyCode: 2022, type: KeyType.Down, metaKey: 1, getModifierKeyState: () => false,
  });
  assert.equal(ignored, false);
  nameInput.onBlur[0]();

  // Outside Name input, Cmd+F (keyCode 2022 = KeyF) records and auto-fills 'Find'
  const handled = editorRoot.onKeyEvent[0]({
    keyCode: 2022, type: KeyType.Down, metaKey: 1, getModifierKeyState: () => false,
  });
  assert.equal(handled, true);
  assert.equal(editor().label, 'Find');
  press('Save');
  assert.deepEqual(edits[0], [{
    id: 'u-00000001', name: 'Find', key: { code: 'KeyF', modifiers: ['meta'] }, hand: true,
  }]);
});

test('50-row cap disables Add and shows localized limit copy in light and dark palettes', () => {
  const needed = kit.MAX_SHORTCUTS - kit.presetIdsFor('mac').length;
  const full = Array.from({ length: needed }, (_, i) => ({
    id: 'u-' + String(i).padStart(8, '0'),
    name: 'Key' + i,
    key: { code: 'F' + ((i % 24) + 1), modifiers: i < 24 ? ['ctrl'] : ['alt', 'ctrl'] },
    hand: i < 3,
  }));
  for (const [language, palette, limitCopy] of [
    ['zh-CN', LIGHT, '最多 50 个'],
    ['en', DARK, '50 at most'],
  ]) {
    const { sheet, disabled } = fixture({ language, palette, os: 'mac', items: full });
    assert.ok(textOn(sheet).includes(limitCopy));
    assert.ok(disabled(limitCopy));
    assert.equal(all(sheet, 'Column')[0].backgroundColor[0], palette.tray);
  }
});

test('reading, failed retry, and saving states follow host settings contract', () => {
  let retries = 0;
  const f = fixture({
    items: [{ id: 'save', hand: true }],
    onRetry: () => retries++,
  });
  const unpin = f.tagged('Stack', '移到其他，保存').onClick[0];
  const pin = f.tagged('Stack', '放到手边，复制').onClick[0];

  f.sheet.status = 'reading';
  assert.equal(all(f.sheet, 'List').length, 0);
  assert.equal(all(f.sheet, 'TurnDots').length, 1);

  f.sheet.status = 'failed';
  assert.equal(all(f.sheet, 'List').length, 0);
  f.press('读不到，再试一次');
  assert.equal(retries, 1);

  f.sheet.status = 'saving';
  const [list] = all(f.sheet, 'List');
  assert.equal(list.enabled[0], false);
  assert.ok(list.opacity[0] < 1);
  assert.equal(all(f.sheet, 'TurnDots').length, 1);
  unpin();
  pin();
  f.sheet.move(0, 0);
  f.sheet.openAdd();
  assert.equal(f.sheet.editing, false);
  assert.deepEqual(f.edits, []);

  f.press('完成');
  assert.equal(f.closed.length, 1);
});

test('add sub-page accepts 24-char names including long English names and still saves Mac Ctrl shortcuts', () => {
  const { sheet, editor, edits, press, disabled, tagged } = fixture({ language: 'en', os: 'mac', items: [] });
  press('Add');
  tagged('Column', 'Control').onClick[0]();
  press('Other');
  tagged('Text', 'Space').onClick[0]();
  assert.equal(editor().label, 'Switch input source');
  assert.equal(editor().label.length, 19);
  assert.ok(!disabled('Save'));
  const [nameInput] = all(sheet, 'TextInput');
  nameInput.onChange[0]('x'.repeat(25));
  assert.ok(disabled('Save'));
  nameInput.onChange[0]('Switch input source');
  assert.ok(!disabled('Save'));
  press('Save');
  assert.deepEqual(edits[0], [{
    id: 'u-00000001',
    name: 'Switch input source',
    key: { code: 'Space', modifiers: ['ctrl'] },
    hand: true,
  }]);
});
