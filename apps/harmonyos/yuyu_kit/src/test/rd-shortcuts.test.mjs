import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import * as kit from '../main/ets/index.ts';
import { load } from './ets-page.mjs';

const {
  MAX_SHORTCUT_NAME, MAX_SHORTCUTS, REMOTE_DESKTOP_LITERAL_CAPABILITY, RemoteDesktopKeyTracker,
  SHORTCUT_IDS, isPresetFor, isShortcutCode, isValidCustomKey, needsLiteralControl, newShortcutId,
  presetIdsFor, readRemoteDesktopShortcuts, readShortcut, sanitizeRemoteDesktopInputEvent,
  shortcutCanSend, shortcutEvents, shortcutKey, shortcutOS, shortcutSymbol, shortcutsFor,
} = kit;
const rdStrings = load('yuyu/RemoteDesktopStrings.ets');
const { desktopShortcutA11y, desktopShortcutName, desktopShortcutStrings } =
  load('yuyu/DesktopShortcutStrings.ets', { ...kit, ...rdStrings });
const vectors = JSON.parse(readFileSync(
  new URL('../../../../../src/shared/remote/rd-shortcut-vectors.json', import.meta.url),
  'utf8',
));

test('rd shortcuts match the shared normalization vector for mac and windows without mutating input', () => {
  const { input, expected, expectedWindows } = vectors.normalize;
  const raw = { mac: structuredClone(input), windows: structuredClone(input) };
  const before = structuredClone(raw);
  const clean = readRemoteDesktopShortcuts(raw);
  assert.deepEqual(raw, before);
  assert.deepEqual(clean.mac, expected);
  assert.deepEqual(clean.windows, expectedWindows);
});

test('rd shortcuts match the shared systems preset/menu tables and platform detection', () => {
  for (const [os, info] of Object.entries(vectors.systems)) {
    assert.deepEqual(presetIdsFor(os), info.presets);
    assert.deepEqual(kit.desktopMenuShortcuts([], os).map(item => item.id), info.menu);
  }
  for (const platform of ['darwin', 'macOS 27.0.1', 'Mac', 'Mac OS X', ' iPadOS 27 ']) {
    assert.equal(shortcutOS(platform), 'mac', platform);
  }
  for (const platform of ['win32', 'Windows 11', 'linux', 'Ubuntu Linux', 'machine', '']) {
    assert.equal(shortcutOS(platform), 'windows', platform);
  }
});

test('rd shortcuts cap custom items at 50 and enforce 24 Unicode characters per name', () => {
  assert.equal(MAX_SHORTCUTS, 50);
  assert.equal(MAX_SHORTCUT_NAME, 24);
  const items = Array.from({ length: 55 }, (_, i) => ({
    id: 'u-' + String(i).padStart(8, '0'),
    key: { code: 'F' + ((i % 24) + 1), modifiers: i >= 24 ? ['shift'] : [] },
  }));
  const clean = readRemoteDesktopShortcuts({ mac: [null, items[0], { id: 'copy', off: true }, ...items] }).mac;
  assert.equal(clean.filter(i => i.key).length, 50);
  assert.deepEqual(clean.find(i => i.id === 'copy'), { id: 'copy', off: true });

  const id = newShortcutId();
  assert.match(id, /^u-[a-z0-9]{8}$/);
  for (const validName of ['Switch input source', 'Capture a selection', '🎨'.repeat(24)]) {
    const item = { id, name: validName, key: { code: 'F12', modifiers: ['alt', 'ctrl'] } };
    assert.deepEqual(readShortcut({ ...item, name: '  ' + validName + ' ' }), item);
  }
  const base = { id, key: { code: 'F12', modifiers: ['alt', 'ctrl'] } };
  for (const name of [null, 23, 'x'.repeat(25), '🎨'.repeat(25), 'a\nb', 'a\u0000b', 'a\u0085b', 'a\u007fb']) {
    assert.equal(readShortcut({ ...base, name }), undefined);
  }
  const trimmed = readShortcut({ ...base, name: '   ', extra: 5 });
  assert.deepEqual(trimmed, base);
});

test('rd shortcuts default to an empty hand list and isolate per-OS presets', () => {
  for (const value of [null, undefined, 42, [], 'bad', { mac: 123, windows: 'copy' }]) {
    assert.deepEqual(readRemoteDesktopShortcuts(value), {});
  }
  const empty = readRemoteDesktopShortcuts({ mac: [], windows: [null, { id: 'unknown', hand: true }] });
  for (const os of ['mac', 'windows']) {
    assert.deepEqual(shortcutsFor(undefined, os), []);
    assert.deepEqual(shortcutsFor({}, os), []);
    assert.deepEqual(shortcutsFor(empty, os), []);
  }
  assert.deepEqual(SHORTCUT_IDS, [
    'copy', 'paste', 'undo', 'switchApp', 'search', 'startMenu', 'allWindows',
    'taskView', 'showDesktop', 'screenshot', 'forceQuit', 'taskManager', 'lockScreen', 'selectAll', 'save',
  ]);
  assert.equal(isPresetFor('startMenu', 'mac'), false);
  assert.equal(isPresetFor('search', 'windows'), false);
  assert.equal(readShortcut({ id: 'startMenu', hand: true }, 'mac'), undefined);
  assert.equal(readShortcut({ id: 'search', hand: true }, 'windows'), undefined);
  assert.deepEqual(presetIdsFor('mac').length, 12);
  assert.deepEqual(presetIdsFor('windows').length, 11);
});

test('rd shortcuts restrict custom main keys, reject bad modifiers, and support standalone Win only for startMenu', () => {
  for (const code of ['F1', 'F24', 'NumpadEnter', 'Numpad0', 'Quote', 'Backslash', 'KeyZ', 'Digit0', 'PageDown', 'Space']) {
    assert.equal(isShortcutCode(code), true);
  }
  for (const code of [null, 'MetaLeft', 'ControlRight', 'Keyz', 'Digit10', 'F0', 'F25', 'toString', '__proto__']) {
    assert.equal(isShortcutCode(code), false);
  }
  assert.equal(isValidCustomKey({ code: 'MetaLeft', modifiers: [] }, 'mac'), false);
  assert.equal(isValidCustomKey({ code: 'MetaLeft', modifiers: [] }, 'windows'), true);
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
});

for (const example of vectors.cases) {
  test(`rd shortcut shared vector case: ${example.os} ${example.item.id}`, () => {
    const { os } = example;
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

    // Literal Ctrl rule (spec section 3.8): only Mac shortcuts containing ctrl need input.literal.
    const needsLiteral = example.literal === true;
    assert.equal(needsLiteralControl(os, key), needsLiteral);
    assert.equal(shortcutCanSend(item, os, true), true);
    assert.equal(shortcutCanSend(item, os, false), !needsLiteral);
    if (needsLiteral) {
      const literalEvents = shortcutEvents(key, true);
      assert.deepEqual(literalEvents, example.events.map(ev => ({ ...ev, literal: true })));
      assert.deepEqual(literalEvents.map(sanitizeRemoteDesktopInputEvent), literalEvents);
    }
  });
}

test('input.literal capability constant, sanitizer, and mid-chord key tracker release preserve literal: true', () => {
  assert.equal(REMOTE_DESKTOP_LITERAL_CAPABILITY, 'input.literal');
  // Sanitizer keeps literal: true and strips non-true values
  assert.deepEqual(
    sanitizeRemoteDesktopInputEvent({ kind: 'key', code: 'ControlLeft', action: 'down', modifiers: ['ctrl'], literal: true }),
    { kind: 'key', code: 'ControlLeft', action: 'down', modifiers: ['ctrl'], literal: true },
  );
  for (const bad of [false, 1, 'true', null]) {
    const clean = sanitizeRemoteDesktopInputEvent({
      kind: 'key', code: 'ControlLeft', action: 'down', modifiers: ['ctrl'], literal: bad,
    });
    assert.equal('literal' in clean, false);
  }
  // Mid-chord abort of Mac Ctrl shortcut releases held ControlLeft with literal: true so Mac does not leave Ctrl stuck
  const macCtrlCases = vectors.cases.filter(c => c.os === 'mac' && c.key.modifiers.includes('ctrl'));
  assert.ok(macCtrlCases.length >= 3, 'vector file includes Mac ctrl shortcuts');
  for (const example of macCtrlCases) {
    const events = shortcutEvents(example.key, true);
    const tracker = new RemoteDesktopKeyTracker();
    tracker.recordEvent(events[0]);
    const released = tracker.releaseAll();
    assert.deepEqual(released, [{ kind: 'key', code: events[0].code, action: 'up', modifiers: [], literal: true }]);
    assert.deepEqual(released.map(sanitizeRemoteDesktopInputEvent), released);
  }
  // Ordinary non-literal key release never sets literal
  const plainTracker = new RemoteDesktopKeyTracker();
  plainTracker.recordEvent({ kind: 'key', code: 'ControlLeft', action: 'down', modifiers: ['ctrl'] });
  assert.deepEqual(plainTracker.releaseAll(), [{ kind: 'key', code: 'ControlLeft', action: 'up', modifiers: [] }]);
  // Bottom toolbar English labels stay unchanged even though shortcut list uses spec English names
  assert.equal(rdStrings.desktopControlsStrings('en').windows, 'All windows');
  assert.equal(rdStrings.desktopControlsStrings('en').desktop, 'Desktop');
  assert.equal(desktopShortcutName('en', 'mac', { id: 'allWindows' }), 'Mission Control');
  assert.equal(desktopShortcutName('en', 'mac', { id: 'showDesktop' }), 'Show desktop');
});
