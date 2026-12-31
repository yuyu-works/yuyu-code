import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import * as kit from '../main/ets/index.ts';
import { load } from './ets-page.mjs';

const {
  MAX_SHORTCUT_NAME, MAX_SHORTCUTS, SHORTCUT_IDS, isShortcutCode, newShortcutId, readRemoteDesktopShortcuts,
  readShortcut, sanitizeRemoteDesktopInputEvent, shortcutEvents, shortcutKey, shortcutOS, shortcutSymbol, shortcutsFor,
} = kit;
const { desktopShortcutA11y, desktopShortcutName, desktopShortcutStrings } =
  load('yuyu/DesktopShortcutStrings.ets', { ...kit });
const vectors = JSON.parse(readFileSync(new URL('../../../../../src/shared/remote/rd-shortcut-vectors.json',
  import.meta.url), 'utf8'));

test('rd shortcuts keep the first valid item for each ID in the shared normalization vector', () => {
  const { input, expected } = vectors.normalize;
  const raw = { mac: input, windows: input };
  const before = structuredClone(raw);
  assert.deepEqual(readRemoteDesktopShortcuts(raw), { mac: expected, windows: expected });
  assert.deepEqual(raw, before);
});

test('rd shortcuts keep 24 usable items and at most 16 Unicode characters per name', () => {
  assert.equal(MAX_SHORTCUTS, 24);
  assert.equal(MAX_SHORTCUT_NAME, 16);
  const items = Array.from({ length: 25 }, (_, i) => ({
    id: 'u-' + String(i).padStart(8, '0'), key: { code: 'Key' + String.fromCharCode(65 + i), modifiers: [] },
  }));
  assert.deepEqual(readRemoteDesktopShortcuts({ mac: [null, items[0], ...items] }).mac, items.slice(0, 24));
  const id = newShortcutId();
  assert.match(id, /^u-[a-z0-9]{8}$/);
  const item = { id, name: '🎨'.repeat(16), key: { code: 'F12', modifiers: ['alt', 'ctrl'] } };
  assert.deepEqual(readShortcut({ ...item, name: '  ' + item.name + ' ' }), item);
  for (const name of [null, 23, item.name + 'x', 'a\nb', 'a\u0085b']) {
    assert.equal(readShortcut({ ...item, name }), undefined);
  }
  const clean = readShortcut({ ...item, name: '   ', extra: 5 });
  item.key.modifiers.pop();
  assert.deepEqual(clean, { id, key: { code: 'F12', modifiers: ['alt', 'ctrl'] } });
});

test('rd shortcuts distinguish missing and empty lists and follow the controlled platform', () => {
  for (const value of [null, undefined, 42, [], 'bad', { mac: 123, windows: 'copy' }]) {
    assert.deepEqual(readRemoteDesktopShortcuts(value), {});
  }
  const empty = readRemoteDesktopShortcuts({ mac: [], windows: [null, { id: 'unknown' }] });
  for (const os of ['mac', 'windows']) {
    assert.deepEqual(shortcutsFor(undefined, os), vectors.defaults);
    assert.deepEqual(shortcutsFor({}, os), vectors.defaults);
    assert.deepEqual(shortcutsFor(empty, os), []);
  }
  const defaults = shortcutsFor({ windows: [] }, 'mac');
  defaults[0].id = 'save';
  assert.deepEqual(shortcutsFor({}, 'mac'), vectors.defaults);
  for (const platform of ['darwin', 'macOS 27.0.1', 'Mac', 'Mac OS X', ' iPadOS 27 ']) {
    assert.equal(shortcutOS(platform), 'mac');
  }
  for (const platform of ['win32', 'Windows 11', 'linux', 'Ubuntu Linux', 'machine', '']) {
    assert.equal(shortcutOS(platform), 'windows');
  }
});

test('rd shortcuts restrict the main key and reject malformed or duplicate modifiers', () => {
  for (const code of ['F1', 'F24', 'NumpadEnter', 'Numpad0', 'Quote', 'Backslash', 'KeyZ', 'Digit0', 'PageDown']) {
    assert.equal(isShortcutCode(code), true);
  }
  for (const code of [null, 'MetaLeft', 'ControlRight', 'Keyz', 'Digit10', 'F0', 'F25', 'toString', '__proto__']) {
    assert.equal(isShortcutCode(code), false);
  }
  const id = 'u-11111111';
  for (const modifiers of [null, {}, ['ctrl', 'ctrl'], ['toString'], ['alt', 'ctrl', 'shift', 'meta', 'cmd']]) {
    assert.equal(readShortcut({ id, key: { code: 'KeyV', modifiers } }), undefined);
  }
  const key = { code: 'NumpadEnter', modifiers: ['meta', 'alt', 'shift', 'ctrl'] };
  const events = shortcutEvents(key);
  assert.deepEqual(events.map(e => e.code), [
    'MetaLeft', 'AltLeft', 'ShiftLeft', 'ControlLeft', 'NumpadEnter', 'NumpadEnter',
    'ControlLeft', 'ShiftLeft', 'AltLeft', 'MetaLeft',
  ]);
  assert.deepEqual(events.map(e => e.modifiers.length), [1, 2, 3, 4, 4, 4, 3, 2, 1, 0]);
  assert.deepEqual(key.modifiers, ['meta', 'alt', 'shift', 'ctrl']);
});

for (const os of ['mac', 'windows']) {
  const cases = vectors.cases.filter(c => c.os === os);
  test('rd shortcuts cover every preset and two custom keys on ' + os, () => {
    assert.deepEqual(cases.map(c => c.item.id), [...SHORTCUT_IDS, 'u-24abcd89', 'u-0az19t5k']);
  });
  for (const example of cases) {
    test('rd shortcut shared vector: ' + os + ' ' + example.item.id, () => {
      const settings = readRemoteDesktopShortcuts({ [os]: [example.item] });
      const [item] = shortcutsFor(settings, os);
      assert.deepEqual(item, example.item);
      const key = shortcutKey(item, os);
      assert.deepEqual(key, example.key);
      assert.equal(shortcutSymbol(key, os, desktopShortcutStrings('zh-CN').space), example.symbol);
      assert.equal(shortcutSymbol(key, os, desktopShortcutStrings('en').space), example.symbolEn);
      assert.equal(desktopShortcutName('zh-CN', os, item), example.name);
      assert.equal(desktopShortcutName('en', os, item), example.nameEn);
      assert.equal(desktopShortcutA11y('zh-CN', os, item), '快捷键，' + example.name);
      assert.equal(desktopShortcutA11y('en', os, item), 'Shortcut, ' + example.nameEn);
      const events = shortcutEvents(key);
      assert.deepEqual(events, example.events);
      assert.deepEqual(events.map(sanitizeRemoteDesktopInputEvent), example.events);
    });
  }
}
