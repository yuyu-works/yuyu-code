import assert from 'node:assert/strict';
import test from 'node:test';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { all, controls, load, open, textNodes, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';

const words = load('yuyu/DesktopShortcutStrings.ets', kit);

function fixture(props = {}) {
  const edits = [];
  const sent = [];
  const focused = [];
  const closed = [];
  let serial = 0;
  const { DesktopShortcutSheet } = load('components/DesktopShortcutSheet.ets', {
    ...kit, ...words,
    LengthMetrics: { vp: value => value },
    newShortcutId: () => 'u-' + (++serial).toString(36).padStart(8, '0'),
  });
  const sheet = open(DesktopShortcutSheet, {
    palette: {}, language: 'zh-CN', os: 'mac', sheetHeight: 874, bottom: 34,
    items: kit.shortcutsFor(undefined, 'mac'),
    getUIContext: () => ({ getFocusController: () => ({ requestFocus: id => focused.push(id) }) }),
    onEdit: items => {
      edits.push(items);
      sheet.items = items;
    },
    onTry: item => sent.push(item),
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
  return { sheet, edits, sent, focused, closed, press, disabled, tagged };
}

test('remove, reorder and add submit complete lists without mutating previous snapshots', () => {
  const { sheet, edits, sent, closed, press, tagged } = fixture();
  const initial = sheet.items;
  assert.equal(all(sheet, 'Column')[0].height[0], 752);
  assert.ok(tagged('Row', '快捷键，复制'));
  const removeCopy = tagged('Stack', '去掉复制');
  assert.ok(removeCopy.width[0] >= 44 && removeCopy.height[0] >= 44);
  removeCopy.onClick[0]();
  assert.deepEqual(edits[0], initial.slice(1));
  assert.equal(initial.length, 5);
  const addCopy = tagged('Row', '快捷键，复制');
  assert.ok(addCopy.constraintSize[0].minHeight >= 44);
  addCopy.onClick[0]();
  addCopy.onClick[0]();
  assert.equal(edits.length, 2);
  assert.equal(edits[1].at(-1).id, 'copy');
  const grip = tagged('Stack', '调整顺序，复制');
  assert.ok(grip.width[0] >= 44 && grip.height[0] >= 44);
  const [up, down] = grip.bindMenu[0];
  assert.equal(down.enabled, false);
  up.action();
  assert.equal(edits[2].at(-2).id, 'copy');
  // The page harness discards ForEach.onMove. Dispatch the same move used by the list and its menu.
  sheet.move(3, 0);
  assert.deepEqual(edits[3].map(item => item.id), ['copy', 'paste', 'undo', 'switchApp', 'screenshot']);
  assert.equal(edits[2].at(-2).id, 'copy');
  up.action();
  assert.equal(edits.length, 4);
  press('plus 保存 ⌘S');
  assert.deepEqual(edits[4].at(-1), { id: 'save' });
  press('完成');
  assert.deepEqual(closed, [true]);
  assert.equal(edits.length, 5);
  assert.deepEqual(sent, []);
});

test('the system keyboard replaces the main key and only Try sends the draft', () => {
  const { sheet, press, focused, disabled, edits, sent, tagged } = fixture();
  press('自己拼一个');
  assert.equal(all(sheet, 'Column')[0].height[0], 800);
  const [key, name] = all(sheet, 'TextInput');
  key.onAppear[0]();
  assert.equal(focused.at(-1), key.id[0]);
  assert.equal(name.maxLength[0], 16);
  assert.ok(disabled('加上') && disabled('在电脑上试一下'));
  press('⌘ Command');
  press('⇧ Shift');
  press('⌃ Control');
  press('⌃ Control');
  assert.equal(tagged('Column', 'Control').accessibilitySelected[0], false);
  assert.equal(tagged('Column', 'Shift').accessibilitySelected[0], true);
  const toggle = tagged('Column', 'Command').constraintSize[0];
  assert.ok(toggle.minWidth >= 44 && toggle.minHeight >= 44);
  const arrow = tagged('Text', '上方向键').constraintSize[0];
  assert.ok(arrow.minWidth >= 44 && arrow.minHeight >= 44);
  assert.ok(disabled('加上'));
  key.onChange[0]('7');
  assert.ok(!disabled('加上'));
  assert.equal(key.onWillDelete[0](), false);
  assert.ok(disabled('加上'));
  assert.equal(key.onWillInsert[0]({ insertValue: 'Kettle' }), false);
  assert.ok(disabled('加上'));
  assert.equal(key.onWillInsert[0]({ insertValue: 'k' }), false);
  key.onChange[0]('');
  name.onChange[0]('  提交代码  ');
  assert.deepEqual([edits, sent], [[], []]);
  press('在电脑上试一下');
  assert.deepEqual(sent, [{
    id: 'u-00000001', name: '提交代码', key: { code: 'KeyK', modifiers: ['shift', 'meta'] },
  }]);
  assert.deepEqual(edits, []);
  press('加上');
  assert.deepEqual(edits[0].at(-1), sent[0]);
  assert.ok(textOn(sheet).includes('提交代码 ⇧⌘K'));
  assert.equal(all(sheet, 'TextInput').length, 0);
  assert.equal(sent.length, 1);
});

test('the maker handles special keys, unnamed Windows shortcuts and cancelled drafts', () => {
  const { sheet, press, disabled, sent, edits, tagged } = fixture({
    language: 'en', os: 'windows', sheetHeight: 320, items: [],
  });
  press('Create a shortcut');
  assert.equal(all(sheet, 'Column')[0].height[0], 320);
  press('Win');
  press('Space');
  press('arrow-left');
  assert.deepEqual([edits, sent], [[], []]);
  press('Create a shortcut');
  assert.ok(disabled('Add'));
  assert.equal(tagged('Column', 'Win').accessibilitySelected[0], false);
  press('Ctrl');
  press('Alt');
  press('↑');
  assert.equal(tagged('Text', 'Up arrow').accessibilitySelected[0], true);
  press('↑');
  assert.ok(disabled('Try on computer'));
  press('F12');
  press('Try on computer');
  assert.deepEqual(sent[0].key, { code: 'F12', modifiers: ['ctrl', 'alt'] });
  press('Delete');
  press('Add');
  assert.deepEqual(edits[0], [{ id: 'u-00000002', key: { code: 'Delete', modifiers: ['ctrl', 'alt'] } }]);
  assert.equal(textNodes(sheet).filter(node => node.text === 'Ctrl+Alt+Del').length, 1);
  assert.ok(tagged('Row', 'Shortcut, Ctrl+Alt+Del'));
  assert.equal(sent.length, 1);
});

test('a live language, OS or settings change refreshes labels without stale rows or exceeding 24 items', () => {
  const { sheet, press, edits, disabled, tagged } = fixture();
  assert.ok(textOn(sheet).includes('聚焦搜索 ⌘空格'));
  sheet.os = 'windows';
  assert.ok(textOn(sheet).includes('任务管理器 Ctrl+Shift+Esc'));
  sheet.language = 'en-US';
  assert.ok(tagged('Row', 'Shortcut, Copy'));
  assert.ok(textOn(sheet).includes('Search Win+S'));
  assert.ok(textOn(sheet).includes('Task Manager Ctrl+Shift+Esc'));
  const save = tagged('Row', 'Shortcut, Save').onClick[0];
  press('Create a shortcut');
  const [key, name] = all(sheet, 'TextInput');
  key.onWillInsert[0]({ insertValue: '9' });
  name.onChange[0]('x'.repeat(17));
  assert.ok(disabled('Add'));
  name.onChange[0]('x'.repeat(16));
  assert.ok(!disabled('Add'));
  sheet.items = Array.from({ length: 24 }, (_, i) => ({
    id: 'u-' + String(i + 100).padStart(8, '0'), key: { code: 'KeyA', modifiers: [] },
  }));
  assert.ok(disabled('Add'));
  press('arrow-left');
  assert.ok(disabled('Create a shortcut'));
  save();
  assert.deepEqual(edits, []);
  sheet.items = [{ ...sheet.items[0], name: 'Revised' }];
  assert.ok(tagged('Row', 'Shortcut, Revised'));
  const revised = textNodes(sheet).find(node => node.text === 'Revised');
  assert.deepEqual(revised.set.wordBreak, ['WordBreak.BREAK_ALL']);
  assert.equal(revised.set.maxLines, undefined);
  tagged('Stack', 'Remove Revised').onClick[0]();
  assert.deepEqual(edits, [[]]);
  assert.ok(!disabled('Create a shortcut'));
});

test('recording symbols replaces the whole key and keeps only manually selected Shift across edits', () => {
  for (const manual of [false, true]) {
    const { sheet, press, sent, edits, disabled, tagged } = fixture();
    press('自己拼一个');
    press('⌘ Command');
    if (manual) press('⇧ Shift');
    const [key] = all(sheet, 'TextInput');
    function record(value) {
      assert.equal(key.onWillInsert[0]({ insertValue: value }), false);
      key.onChange[0]('');
    }
    function check(code, automatic = false) {
      const shift = manual || automatic;
      press('在电脑上试一下');
      assert.deepEqual(sent.at(-1).key, { code, modifiers: shift ? ['shift', 'meta'] : ['meta'] });
      assert.equal(tagged('Column', 'Shift').accessibilitySelected[0], shift);
      assert.deepEqual(edits, []);
    }
    record('W');
    record('?');
    check('Slash', true);
    assert.equal(tagged('TextInput', '按一个键').accessibilityDescription[0], '/');
    record('/');
    check('Slash');
    record('+');
    check('Equal', true);
    record('=');
    check('Equal');
    record('?');
    record('k');
    check('KeyK');
    record('!');
    check('Digit1', true);
    if (!manual) {
      press('⇧ Shift');
      check('Digit1');
      record('!');
      check('Digit1', true);
    }
    record('1');
    check('Digit1');
    record('?');
    press('Tab');
    check('Tab');
    record('+');
    key.onWillDelete[0]();
    assert.ok(disabled('加上') && disabled('在电脑上试一下'));
    assert.equal(tagged('Column', 'Shift').accessibilitySelected[0], manual);
    record('?');
    check('Slash', true);
    press('加上');
    assert.equal(edits.length, 1);
    const saved = edits[0].at(-1);
    assert.deepEqual(saved, sent.at(-1));
    assert.deepEqual(kit.shortcutEvents(saved.key).map(event => event.code + ':' + event.action), [
      'ShiftLeft:down', 'MetaLeft:down', 'Slash:down', 'Slash:up', 'MetaLeft:up', 'ShiftLeft:up',
    ]);
  }
});

test('invalid replacement clears Try and Add while a keyboard empty echo keeps the accepted key', () => {
  const { sheet, press, sent, edits, disabled, tagged } = fixture({ language: 'en', os: 'windows' });
  press('Create a shortcut');
  const [key] = all(sheet, 'TextInput');
  press('Ctrl');
  key.onWillInsert[0]({ insertValue: 'W' });
  const staleTry = controls(sheet).find(item => item.label === 'Try on computer');
  const staleAdd = controls(sheet).find(item => item.label === 'Add');
  for (const value of ['中', 'ab']) {
    key.onWillInsert[0]({ insertValue: value });
    key.onChange[0]('');
    assert.ok(disabled('Try on computer') && disabled('Add'));
    assert.match(textOn(sheet), /Choose another key/);
    staleTry.press();
    staleAdd.press();
    assert.deepEqual([edits, sent], [[], []]);
    key.onWillInsert[0]({ insertValue: '+' });
    key.onChange[0]('');
    assert.doesNotMatch(textOn(sheet), /Choose another key/);
    assert.equal(tagged('Column', 'Shift').accessibilitySelected[0], true);
  }
  key.onChange[0]('=');
  press('Try on computer');
  assert.deepEqual(sent[0].key, { code: 'Equal', modifiers: ['ctrl'] });
  key.onChange[0]('=?');
  press('Try on computer');
  assert.deepEqual(sent[1].key, { code: 'Slash', modifiers: ['ctrl', 'shift'] });
  key.onChange[0]('/');
  press('Try on computer');
  assert.deepEqual(sent[2].key, { code: 'Slash', modifiers: ['ctrl'] });
  key.onChange[0]('不');
  assert.ok(disabled('Try on computer') && disabled('Add'));
  assert.deepEqual(edits, []);
});

test('reading and retry replace the list, and a save dims it and blocks every edit', () => {
  let retries = 0;
  const f = fixture({ onRetry: () => retries++ });
  const remove = f.tagged('Stack', '去掉复制').onClick[0];
  const add = f.tagged('Row', '快捷键，保存').onClick[0];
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
  remove();
  add();
  f.sheet.move(0, 2);
  f.sheet.begin();
  assert.equal(f.sheet.making, false);
  assert.deepEqual(f.edits, []);
  f.press('完成');
  assert.equal(f.closed.length, 1);
});
