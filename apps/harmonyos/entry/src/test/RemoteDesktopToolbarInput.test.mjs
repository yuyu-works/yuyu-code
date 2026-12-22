import assert from 'node:assert/strict';
import test from 'node:test';
import {
  RemoteDesktopStickyModifiers,
  sanitizeRemoteDesktopInputEvent,
} from '../../../yuyu_kit/src/main/ets/index.ts';
import {
  toolbarCommit, toolbarKey, toolbarMacro, toolbarText, toolbarView,
} from '../main/ets/state/RemoteDesktopToolbarInput.ts';

test('desktop toolbar macros use host shortcuts independent of the phone clipboard', () => {
  for (const platform of ['darwin', 'macOS 15.5', 'win32', 'linux']) {
    for (const code of ['KeyC', 'KeyV', 'KeyZ', 'Tab']) {
      const modifier = platform === 'darwin' || platform === 'macOS 15.5' ? 'meta' : code === 'Tab' ? 'alt' : 'ctrl';
      assert.deepEqual(toolbarMacro(platform, code), { kind: 'key', action: 'press', code, modifiers: [modifier] });
    }
  }
});

test('desktop toolbar waits for IME completion and consumes only one-shot modifiers', () => {
  const sticky = new RemoteDesktopStickyModifiers();
  sticky.tap('ctrl', 10);
  sticky.tap('shift', 20, true);
  assert.deepEqual(toolbarCommit('zh', true, sticky), []);
  assert.deepEqual(toolbarCommit('', true, sticky), []);
  assert.deepEqual(toolbarCommit('中文', false, sticky), [{ kind: 'text', text: '中文' }]);
  assert.deepEqual(toolbarText('c'), [{ kind: 'text', text: 'c' }]);
  assert.deepEqual(toolbarCommit('c', false, sticky), [
    { kind: 'key', code: 'KeyC', action: 'press', modifiers: ['ctrl', 'shift'] },
  ]);
  assert.deepEqual(toolbarCommit('', false, sticky), [
    { kind: 'key', code: 'Enter', action: 'press', modifiers: ['shift'] },
  ]);
  assert.deepEqual(toolbarKey('Backspace', sticky), {
    kind: 'key', code: 'Backspace', action: 'press', modifiers: ['shift'],
  });
  assert.deepEqual(toolbarCommit(',', false, sticky)[0].code, 'Comma');
  assert.deepEqual(toolbarCommit('\\', false, sticky)[0].code, 'Backslash');
  sticky.clearAll();
  assert.deepEqual(toolbarCommit('c', false, sticky), [{ kind: 'text', text: 'c' }]);
  assert.deepEqual(toolbarCommit(',', false, sticky), [{ kind: 'text', text: ',' }]);
});

test('desktop text fits each UTF-8 packet without splitting code points', () => {
  const full = '界'.repeat(1364) + '🐟';
  assert.deepEqual(toolbarText(full), [{ kind: 'text', text: full }]);
  for (const text of ['a'.repeat(4095) + '🐟', '粘贴\n'.repeat(2300), full + full + ' ']) {
    const events = toolbarText(text);
    assert.equal(events.map(event => event.text).join(''), text);
    for (const event of events) {
      assert.deepEqual(sanitizeRemoteDesktopInputEvent(event), event);
      assert.equal(Buffer.from(event.text, 'utf8').toString('utf8'), event.text);
    }
  }
  assert.deepEqual(toolbarText(''), []);
  assert.deepEqual(toolbarText('\ud800'), []);
});

test('the two window buttons use the shortcuts of the computer', () => {
  const press = (code, ...modifiers) => ({ kind: 'key', code, action: 'press', modifiers });
  assert.deepEqual(toolbarView('darwin', 'windows'), press('ArrowUp', 'ctrl'));
  assert.deepEqual(toolbarView('darwin', 'desktop'), press('F11'));
  assert.deepEqual(toolbarView('win32', 'windows'), press('Tab', 'meta'));
  assert.deepEqual(toolbarView('win32', 'desktop'), press('KeyD', 'meta'));
});
