import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { all, controls, load, mountedComponent, open, textNodes, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { HostSessions } from '../main/ets/state/HostSessions.ts';
import * as layout from '../main/ets/state/RemoteDesktopLayout.ts';
import { openApp } from './app-store.mjs';

const rdStrings = load('yuyu/RemoteDesktopStrings.ets');
const words = load('yuyu/DesktopShortcutStrings.ets', { ...kit, ...rdStrings });
const paletteMod = load('theme/Palette.ets', { ...kit });
const DARK = paletteMod.DARK_PALETTE;

function fixture(props = {}) {
  const edits = [];
  const closed = [];
  let serial = 0;
  const KeyType = { Down: 0, Up: 1, CANCEL: 3 };
  const shared = {
    ...kit, ...layout, ...words, KeyType,
    LengthMetrics: { vp: value => value },
    newShortcutId: () => 'u-' + (++serial).toString(36).padStart(8, '0'),
  };
  const { DesktopShortcutFace } = load('components/DesktopShortcutFace.ets', shared);
  const { DesktopShortcutEditor } = load('components/DesktopShortcutEditor.ets', shared);
  const { DesktopShortcutSheet } = load('components/DesktopShortcutSheet.ets', {
    ...shared, DesktopShortcutEditor, DesktopShortcutFace,
  });
  const sheet = open(DesktopShortcutSheet, {
    palette: DARK, language: 'zh-CN', os: 'mac', sheetHeight: 874, bottom: 34,
    items: [],
    onEdit: (items, done) => {
      edits.push(items);
      sheet.items = items;
      done?.(true);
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
  assert.ok(screen.includes('切换应用 mac-meta Tab'));
  assert.ok(screen.includes('截取选定区域 mac-shift mac-meta 4'));
  assert.ok(screen.includes('复制 mac-meta C'));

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
  assert.equal(nameInput.maxLength, undefined);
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
  assert.ok(textOn(sheet).includes('恢复页面 mac-shift mac-meta B'));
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

test('external keyboard focuses a leaf node with no focusable children, and refocuses on submit, blur, and key taps', () => {
  // Capture the real parent-child UI tree of DesktopShortcutEditor so we can verify the focus target is a true leaf.
  const KeyType = { Down: 0, Up: 1, CANCEL: 3 };
  const focused = [];
  const stack = [];
  const makeNode = name => (...args) => {
    const node = { name, args, set: {}, children: [] };
    if (stack.length > 0) stack[stack.length - 1].children.push(node);
    const chain = new Proxy({}, {
      get: (_, key) => (...values) => {
        if (key === '$') {
          stack.push(node);
          try { values[0](); } finally { stack.pop(); }
        } else {
          node.set[key] = values;
        }
        return chain;
      },
    });
    return chain;
  };
  const treeParts = {
    ...kit, ...words, KeyType,
    LengthMetrics: { vp: value => value },
    newShortcutId: () => 'u-00000001',
    ForEach: (list, render) => list.forEach((item, index) => render(item, index)),
    Column: makeNode('Column'), Row: makeNode('Row'), Stack: makeNode('Stack'),
    Flex: makeNode('Flex'), Scroll: makeNode('Scroll'), Text: makeNode('Text'),
    TextInput: makeNode('TextInput'), Toggle: makeNode('Toggle'),
    YuyuIcon: makeNode('YuyuIcon'), TurnDots: makeNode('TurnDots'),
  };
  const { DesktopShortcutEditor: TreeEditor } = load('components/DesktopShortcutEditor.ets', treeParts);
  const rootHolder = { name: 'Root', set: {}, children: [] };
  const treeInst = open(TreeEditor, {
    language: 'en', os: 'mac', stored: [], bottom: 34, palette: DARK, status: 'ready',
    getUIContext: () => ({ getFocusController: () => ({ requestFocus: id => focused.push(id) }) }),
  });
  stack.push(rootHolder);
  treeInst.build();
  stack.pop();
  const walk = node => [node, ...node.children.flatMap(walk)];
  const treeNodes = walk(rootHolder);
  const rootCol = treeNodes.find(n => n.name === 'Column' && n.set.onKeyEvent);
  assert.ok(rootCol, 'root Column must own onKeyEvent for bubbled keys');
  assert.equal(rootCol.set.id, undefined, 'root Column wrapping TextInput must not hold EDITOR_FOCUS_ID');
  assert.equal(rootCol.set.focusable, undefined, 'root Column must not be focusable');
  const focusNode = treeNodes.find(n => n.set.id?.[0]);
  assert.ok(focusNode && focusNode !== rootCol);
  const focusId = focusNode.set.id[0];
  assert.equal(focusNode.set.focusable?.[0], true);
  assert.equal(focusNode.set.onClick, undefined);
  const descendants = walk(focusNode).slice(1);
  assert.equal(descendants.some(n =>
    n.name === 'TextInput' || n.name === 'Toggle' || n.set.focusable?.[0] === true || n.set.onClick), false,
    'focus target must have zero focusable or clickable descendants');

  // Now exercise full sheet interactions: appear, submit, blur, modifier tap, keycap tap, and hardware recording
  focused.length = 0;
  const { sheet, editor, edits, press, tagged } = fixture({
    language: 'en', os: 'mac', items: [],
    getUIContext: () => ({ getFocusController: () => ({ requestFocus: id => focused.push(id) }) }),
  });
  press('Add');
  const editorRoot = all(sheet, 'Column').find(node => node.onKeyEvent);
  const focusLeaf = all(sheet, 'Column').find(node => node.id?.[0] === focusId);
  assert.ok(editorRoot && focusLeaf);
  assert.equal(editorRoot.id, undefined);
  assert.ok(focusLeaf.onAppear?.[0]);
  focusLeaf.onAppear[0]();
  assert.deepEqual(focused, [focusId]);
  const [nameInput] = all(sheet, 'TextInput');

  // While Name input is focused, hardware keys do not hijack typing
  nameInput.onFocus[0]();
  const ignored = editorRoot.onKeyEvent[0]({
    keyCode: 2022, type: KeyType.Down, metaKey: 1, getModifierKeyState: () => false,
  });
  assert.equal(ignored, false);

  // Submitting Name input requests focus on the dedicated leaf node
  assert.ok(nameInput.onSubmit?.[0], 'Name TextInput must wire onSubmit');
  nameInput.onSubmit[0]();
  assert.deepEqual(focused, [focusId, focusId]);

  // Tapping a modifier or key cap while Name input is focused also returns focus to the leaf node
  tagged('Column', 'Command').onClick[0]();
  assert.deepEqual(focused, [focusId, focusId, focusId]);
  tagged('Text', 'F').onClick[0]();
  assert.deepEqual(focused, [focusId, focusId, focusId, focusId]);

  // Blur clears nameFocused and focuses the leaf node (never a parent container)
  nameInput.onBlur[0]();
  assert.deepEqual(focused, [focusId, focusId, focusId, focusId, focusId]);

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

test('50-row cap disables Add and shows localized limit copy on the always-dark sheet', () => {
  const needed = kit.MAX_SHORTCUTS - kit.presetIdsFor('mac').length;
  const full = Array.from({ length: needed }, (_, i) => ({
    id: 'u-' + String(i).padStart(8, '0'),
    name: 'Key' + i,
    key: { code: 'F' + ((i % 24) + 1), modifiers: i < 24 ? ['ctrl'] : ['alt', 'ctrl'] },
    hand: i < 3,
  }));
  for (const [language, limitCopy] of [
    ['zh-CN', '最多 50 个'],
    ['en', '50 at most'],
  ]) {
    const { sheet, disabled } = fixture({ language, palette: DARK, os: 'mac', items: full });
    assert.ok(textOn(sheet).includes(limitCopy));
    assert.ok(disabled(limitCopy));
    assert.equal(all(sheet, 'Column')[0].backgroundColor[0], DARK.tray);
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
  assert.equal(editor().label, 'x'.repeat(24));
  assert.ok(!disabled('Save'));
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

test('Add and Edit drafts survive real DesktopShortcutSettings reading -> failed -> retry -> ready cycles', async t => {
  const hostShortcuts = { mac: [{ id: 'copy', hand: true }] };
  let readGate;
  let denyRead = false;
  const disk = new Map();
  const prefs = load('state/AppearancePrefs.ets', {
    preferences: { getPreferencesSync: () => ({
      getAllSync: () => Object.fromEntries(disk),
      getSync: (key, fallback) => disk.get(key) ?? fallback,
      hasSync: key => disk.has(key),
      putSync: (key, value) => disk.set(key, value),
      deleteSync: key => disk.delete(key),
      flush: async () => {},
    }) },
  });
  prefs.initializeAppearancePrefs({});
  const currentHostStorageScope = () => 'official';
  const LiveHost = { pairingKey: hostId => JSON.stringify(['official', hostId, 1]) };
  const { store } = openApp(new Map(), { currentHostStorageScope, LiveHost });
  store.hosts[0].id = 'h1';
  store.connections.set('h1', { carriesBytes: true, connectionGeneration: 1 });
  const client = new HostSessions('h1', 'Desktop', async raw => {
    const request = JSON.parse(raw);
    const reply = result => client.receive({ type: 'response', id: request.id, result });
    const reject = () => client.receive({
      type: 'error', id: request.id, error: { code: 'forbidden', message: 'Unavailable' },
    });
    if (request.method === 'settings.get') {
      if (readGate) await readGate.promise;
      if (denyRead) return reject();
      return reply({ remoteDesktop: { shortcuts: structuredClone(hostShortcuts) } });
    }
    if (request.method === 'settings.update') {
      Object.assign(hostShortcuts, request.params.patch.remoteDesktop.shortcuts);
      return reply({ remoteDesktop: { shortcuts: structuredClone(hostShortcuts) } });
    }
    throw new Error(request.method);
  }, update => store.receiveUpdate('h1', update));
  store.clients.set('h1', client);
  const { DesktopShortcutSettings } = load('state/DesktopShortcutSettings.ets', {
    ...kit, ...prefs, currentHostStorageScope, accountSession: { state: { status: 'signedOut', error: '' } },
  });

  let settings;
  const f = fixture({
    language: 'zh-CN', os: 'mac', items: [], status: 'reading',
    onRetry: () => settings.start(),
    onEdit: (items, done) => settings.update(items, done),
  });
  settings = new DesktopShortcutSettings(store, 'h1', 'darwin', items => {
    f.sheet.items = items;
    f.sheet.status = 'ready';
  }, kind => {
    if (kind === 'read') f.sheet.status = 'failed';
  });
  settings.onBusy = saving => { f.sheet.status = saving ? 'saving' : 'reading'; };
  t.after(() => { readGate?.resolve(); settings.close(); });
  settings.start();
  await setImmediate();
  assert.equal(f.sheet.status, 'ready');

  // 1. Add draft survives reading -> ready and reading -> failed -> retry -> ready
  f.press('加一个');
  f.tagged('Column', 'Command').onClick[0]();
  f.tagged('Column', 'Shift').onClick[0]();
  f.tagged('Text', 'K').onClick[0]();
  all(f.sheet, 'TextInput')[0].onChange[0]('提交代码');
  f.tagged('Row', '放在手边').onClick[0](); // toggle atHand OFF
  const editorBefore = f.editor();
  assert.equal(editorBefore.code, 'KeyK');
  assert.deepEqual(editorBefore.modifiers, ['shift', 'meta']);
  assert.equal(editorBefore.label, '提交代码');
  assert.equal(editorBefore.atHand, false);
  assert.equal(editorBefore.nameEdited, true);

  // Trigger real settings.changed re-read (status: reading)
  readGate = Promise.withResolvers();
  client.receive({ type: 'settings.changed', settings: {} });
  assert.equal(f.sheet.status, 'reading');
  assert.equal(f.editor(), editorBefore, 'editor must remain mounted during re-read');
  assert.equal(all(f.sheet, 'TurnDots').length, 1);
  assert.ok(f.disabled('存好'));

  // Let re-read fail -> inline retry banner appears above editor while draft stays intact
  denyRead = true;
  readGate.resolve();
  await setImmediate();
  assert.equal(f.sheet.status, 'failed');
  assert.equal(f.editor(), editorBefore);
  assert.ok(textOn(f.sheet).includes('读不到，再试一次'));
  assert.ok(f.disabled('存好'));

  // Tap inline retry while another device updated the host list -> recovers with draft intact
  denyRead = false;
  hostShortcuts.mac = [{ id: 'copy', hand: true }, { id: 'save', hand: true }];
  readGate = Promise.withResolvers();
  f.press('读不到，再试一次');
  assert.equal(f.sheet.status, 'reading');
  assert.equal(f.editor(), editorBefore);
  readGate.resolve();
  readGate = undefined;
  await setImmediate();
  assert.equal(f.sheet.status, 'ready');
  const editorAfter = f.editor();
  assert.equal(editorAfter, editorBefore);
  assert.equal(editorAfter.code, 'KeyK');
  assert.deepEqual(editorAfter.modifiers, ['shift', 'meta']);
  assert.equal(editorAfter.label, '提交代码');
  assert.equal(editorAfter.atHand, false);
  assert.equal(editorAfter.nameEdited, true);
  // Changing key must still respect preserved nameEdited === true
  f.tagged('Text', 'F').onClick[0]();
  assert.equal(editorAfter.label, '提交代码');
  f.tagged('Text', 'K').onClick[0]();
  assert.ok(!f.disabled('存好'));
  f.press('存好');
  await setImmediate();
  assert.equal(f.sheet.status, 'ready');
  assert.equal(hostShortcuts.mac.some(i => i.id === 'save' && i.hand === true), true);
  const created = hostShortcuts.mac.find(i => i.name === '提交代码');
  assert.ok(created && created.key.code === 'KeyK' && created.hand === undefined);

  // 2. Edit draft also survives suspend -> resume re-read
  f.tagged('Row', '快捷键，提交代码').onClick[0]();
  all(f.sheet, 'TextInput')[0].onChange[0]('提交改动');
  f.tagged('Row', '放在手边').onClick[0](); // toggle atHand ON
  const editBefore = f.editor();
  readGate = Promise.withResolvers();
  settings.suspend();
  settings.resume();
  assert.equal(f.sheet.status, 'reading');
  assert.equal(f.editor(), editBefore);
  readGate.resolve();
  readGate = undefined;
  await setImmediate();
  assert.equal(f.sheet.status, 'ready');
  assert.equal(f.editor(), editBefore);
  assert.equal(editBefore.code, 'KeyK');
  assert.equal(editBefore.label, '提交改动');
  assert.equal(editBefore.atHand, true);
  assert.equal(editBefore.nameEdited, true);
});

test('back callback leaves Add/Edit back to Manage list before closing sheet', () => {
  let back;
  const f = fixture({
    language: 'zh-CN', os: 'mac', items: [{ id: 'save', hand: true }],
    onRegisterBack: fn => { back = fn; },
  });
  assert.equal(typeof back, 'function');
  assert.equal(back(), false, 'on Manage list, back delegates to closing the sheet');

  f.press('加一个');
  assert.equal(all(f.sheet, 'TextInput').length, 1);
  assert.equal(back(), true, 'in Add, back returns to Manage list');
  assert.equal(all(f.sheet, 'TextInput').length, 0);
  assert.equal(all(f.sheet, 'List').length, 1);
  assert.equal(back(), false, 'second back closes the sheet');

  f.tagged('Row', '快捷键，保存').onClick[0]();
  assert.equal(all(f.sheet, 'TextInput').length, 1);
  assert.equal(back(), true, 'in Edit, back returns to Manage list');
  assert.equal(all(f.sheet, 'List').length, 1);
});

test('English Letters and numbers key tab uses adaptive minFontSize/maxFontSize so it fits at 390 vp', () => {
  const f = fixture({ language: 'en', os: 'mac', items: [] });
  f.press('Add');
  const tabText = textNodes(f.sheet).find(node => node.text === 'Letters and numbers');
  assert.ok(tabText);
  assert.ok(tabText.set.minFontSize?.[0] <= 10, 'minFontSize must allow shrinking to fit');
  assert.equal(tabText.set.maxFontSize?.[0], 13.5);
  assert.equal(tabText.set.maxLines?.[0], 1);
});

test('Windows standalone Win restores deleted startMenu via touch or keyboard without double Win, while Mac rejects bare Command', () => {
  // 1. Deleted startMenu on Windows can be re-added by tapping Win alone (single Win in preview)
  const deleted = fixture({ language: 'zh-CN', os: 'windows', items: [{ id: 'startMenu', off: true }] });
  deleted.press('加一个');
  deleted.tagged('Column', 'Win').onClick[0]();
  assert.equal(deleted.editor().code, '');
  assert.deepEqual(deleted.editor().modifiers, ['meta']);
  assert.equal(deleted.editor().label, '开始菜单');
  assert.equal(textNodes(deleted.sheet).filter(n => n.text === 'Win').length, 2, '1 Win cap in Preview + 1 in Hold row');
  assert.equal(deleted.disabled('存好'), false);
  deleted.press('存好');
  assert.deepEqual(deleted.edits[0], [{ id: 'startMenu', hand: true }]);

  // 2. Opening existing startMenu shows Win highlighted in Hold, single Win in preview, and toggling Win clears cleanly
  const editStart = fixture({ language: 'zh-CN', os: 'windows', items: [] });
  editStart.tagged('Row', '快捷键，开始菜单').onClick[0]();
  assert.equal(editStart.editor().code, '');
  assert.deepEqual(editStart.editor().modifiers, ['meta']);
  assert.equal(textNodes(editStart.sheet).filter(n => n.text === 'Win').length, 2);
  assert.equal(editStart.disabled('存好'), false);
  editStart.tagged('Column', 'Win').onClick[0]();
  assert.equal(editStart.editor().code, '');
  assert.deepEqual(editStart.editor().modifiers, []);
  assert.equal(editStart.disabled('存好'), true);
  editStart.tagged('Column', 'Win').onClick[0]();
  assert.equal(textNodes(editStart.sheet).filter(n => n.text === 'Win').length, 2);
  assert.equal(editStart.disabled('存好'), false);

  // 3. External keyboard on Windows records standalone Left Win, then upgrades to Win+E if E follows
  const hwWin = fixture({ language: 'zh-CN', os: 'windows', items: [{ id: 'startMenu', off: true }] });
  hwWin.press('加一个');
  const winRoot = all(hwWin.sheet, 'Column').find(n => n.onKeyEvent);
  // Ctrl+Left Win is NOT a standalone Win
  assert.equal(winRoot.onKeyEvent[0]({
    keyCode: 2076, type: hwWin.KeyType.Down, metaKey: 1, getModifierKeyState: ([name]) => name === 'Ctrl',
  }), false);
  // Bare Left Win records standalone Win
  assert.equal(winRoot.onKeyEvent[0]({
    keyCode: 2076, type: hwWin.KeyType.Down, metaKey: 1, getModifierKeyState: () => false,
  }), true);
  assert.equal(hwWin.editor().code, '');
  assert.deepEqual(hwWin.editor().modifiers, ['meta']);
  assert.equal(hwWin.editor().label, '开始菜单');
  assert.equal(hwWin.disabled('存好'), false);
  // Pressing E while holding Win turns it into Win+E (File Explorer)
  assert.equal(winRoot.onKeyEvent[0]({
    keyCode: 2021, type: hwWin.KeyType.Down, metaKey: 1, getModifierKeyState: () => false,
  }), true);
  assert.equal(hwWin.editor().code, 'KeyE');
  assert.deepEqual(hwWin.editor().modifiers, ['meta']);
  assert.equal(hwWin.editor().label, '文件资源管理器');
  // Pressing bare Left Win again and saving restores startMenu
  assert.equal(winRoot.onKeyEvent[0]({
    keyCode: 2076, type: hwWin.KeyType.Down, metaKey: 0, getModifierKeyState: () => false,
  }), true);
  hwWin.press('存好');
  assert.deepEqual(hwWin.edits[0], [{ id: 'startMenu', hand: true }]);

  // 4. Mac still rejects bare Command via both touch and external keyboard
  const hwMac = fixture({ language: 'en', os: 'mac', items: [] });
  hwMac.press('Add');
  hwMac.tagged('Column', 'Command').onClick[0]();
  assert.equal(hwMac.disabled('Save'), true);
  const macRoot = all(hwMac.sheet, 'Column').find(n => n.onKeyEvent);
  assert.equal(macRoot.onKeyEvent[0]({
    keyCode: 2076, type: hwMac.KeyType.Down, metaKey: 1, getModifierKeyState: () => false,
  }), false);
});

test('saving an untouched preset or custom shortcut does not invoke onEdit and returns to the Manage list', () => {
  const initial = [
    { id: 'copy', hand: true },
    { id: 'u-12345678', name: '构建', key: { code: 'KeyB', modifiers: ['shift', 'meta'] }, hand: true },
    { id: 'u-87654321', key: { code: 'KeyT', modifiers: ['shift', 'meta'] }, hand: true },
  ];
  const f = fixture({ language: 'zh-CN', os: 'mac', items: initial });
  for (const label of ['快捷键，复制', '快捷键，保存', '快捷键，构建', '快捷键，⇧⌘T']) {
    f.tagged('Row', label).onClick[0]();
    assert.equal(all(f.sheet, 'TextInput').length, 1);
    f.press('存好');
    assert.equal(all(f.sheet, 'TextInput').length, 0);
    assert.equal(all(f.sheet, 'List').length, 1);
  }
  assert.deepEqual(f.edits, [], 'untouched presets and custom items must trigger zero writes');

  // Also verify untouched Windows startMenu skips write
  const win = fixture({ language: 'zh-CN', os: 'windows', items: [] });
  win.tagged('Row', '快捷键，开始菜单').onClick[0]();
  win.press('存好');
  assert.deepEqual(win.edits, []);
});

test('Manage list renders Mac icon faces and grabber, while Add/Edit hides grabber and centers preview box', () => {
  const unnamed = { id: 'u-0az19t5k', key: { code: 'KeyT', modifiers: ['shift', 'meta'] }, hand: true };
  const f = fixture({ language: 'zh-CN', os: 'mac', items: [{ id: 'switchApp', hand: true }, unnamed] });
  const listText = textOn(f.sheet);
  assert.ok(listText.includes('切换应用 mac-meta Tab'));
  assert.ok(listText.includes('mac-shift mac-meta T'));
  // Grabber bar is visible on Manage list
  const grabberOnList = all(f.sheet, 'Column').find(c => c.width?.[0] === 36 && c.height?.[0] === 5);
  assert.ok(grabberOnList);
  assert.equal(grabberOnList.visibility?.[0], 'Visibility.Visible');
  assert.equal(grabberOnList.backgroundColor?.[0], DARK.lineStrong);

  // Open Add: grabber keeps its 36x5 slot (header doesn't jump) but is hidden & transparent
  f.press('加一个');
  const grabberInAdd = all(f.sheet, 'Column').find(c => c.width?.[0] === 36 && c.height?.[0] === 5);
  assert.ok(grabberInAdd);
  assert.equal(grabberInAdd.visibility?.[0], 'Visibility.Hidden');
  assert.equal(grabberInAdd.backgroundColor?.[0], 'Color.Transparent');

  // Empty preview box centers prompt vertically and horizontally at minHeight 104
  const previewBox = all(f.sheet, 'Column').find(c => c.constraintSize?.[0]?.minHeight === 104);
  assert.ok(previewBox);
  assert.equal(previewBox.justifyContent?.[0], 'FlexAlign.Center');
  assert.equal(previewBox.alignItems?.[0], 'HorizontalAlign.Center');

  // Return to Manage and open Edit: grabber is hidden during Edit too
  f.press('取消');
  f.tagged('Row', '快捷键，切换应用').onClick[0]();
  const grabberInEdit = all(f.sheet, 'Column').find(c => c.width?.[0] === 36 && c.height?.[0] === 5);
  assert.equal(grabberInEdit.visibility?.[0], 'Visibility.Hidden');

  // Windows Manage list uses plain text (no Mac icons) and wraps long combos on '+' across 2 lines without ellipsis
  const winSheet = fixture({
    language: 'zh-CN', os: 'windows',
    items: [
      { id: 'taskManager', hand: true },
      { id: 'u-11111111', name: '删除到行首', key: { code: 'Backspace', modifiers: ['ctrl', 'shift'] }, hand: true },
      { id: 'u-22222222', name: '全局调试', key: { code: 'F12', modifiers: ['meta', 'ctrl', 'alt', 'shift'] }, hand: true },
      { id: 'u-33333333', key: { code: 'F12', modifiers: ['meta', 'ctrl', 'alt', 'shift'] }, hand: true },
    ],
  });
  const winText = textOn(winSheet.sheet);
  assert.ok(winText.includes('任务管理器 Ctrl+Shift+Esc'));
  assert.ok(!winText.includes('mac-'));
  const winNodes = textNodes(winSheet.sheet);
  const f12Parts = winNodes.filter(n => n.text.startsWith('Win+Ctrl+') || n.text.endsWith('F12'));
  assert.ok(f12Parts.some(n => n.text.endsWith('+')), `expected '+'-broken right-column combo in ${JSON.stringify(winNodes.map(n => n.text))}`);
  assert.ok(f12Parts.some(n => n.text === 'Shift+F12' || n.text === 'Alt+Shift+F12'), JSON.stringify(f12Parts.map(n => n.text)));
  // Unnamed custom row on left also allows two lines and wraps cleanly on narrow sheets
  winSheet.sheet.sheetWidth = 260;
  const narrowNodes = textNodes(winSheet.sheet).map(n => n.text);
  assert.ok(narrowNodes.filter(t => t.endsWith('F12')).length >= 2, JSON.stringify(narrowNodes));
});

test('save and delete wait for host confirmation, stay with error on failure, skip spinner for local old hosts, and ignore late replies', async t => {
  const hostShortcuts = { mac: [{ id: 'copy', hand: true }] };
  let writeGate;
  let denyWrite = false;
  const writes = [];
  const statuses = [];
  const disk = new Map();
  const prefs = load('state/AppearancePrefs.ets', {
    preferences: { getPreferencesSync: () => ({
      getAllSync: () => Object.fromEntries(disk),
      getSync: (key, fallback) => disk.get(key) ?? fallback,
      hasSync: key => disk.has(key),
      putSync: (key, value) => disk.set(key, value),
      deleteSync: key => disk.delete(key),
      flush: async () => {},
    }) },
  });
  prefs.initializeAppearancePrefs({});
  const currentHostStorageScope = () => 'official';
  const LiveHost = { pairingKey: hostId => JSON.stringify(['official', hostId, 1]) };
  const { store } = openApp(new Map(), { currentHostStorageScope, LiveHost });
  store.hosts[0].id = 'h1';
  store.connections.set('h1', { carriesBytes: true, connectionGeneration: 1 });
  let remoteDesktopPayload = () => ({ shortcuts: structuredClone(hostShortcuts) });
  const client = new HostSessions('h1', 'Desktop', async raw => {
    const request = JSON.parse(raw);
    const reply = result => client.receive({ type: 'response', id: request.id, result });
    const reject = () => client.receive({
      type: 'error', id: request.id, error: { code: 'forbidden', message: 'Unavailable' },
    });
    if (request.method === 'settings.get') {
      return reply({ remoteDesktop: remoteDesktopPayload() });
    }
    if (request.method === 'settings.update') {
      writes.push(request.params);
      if (writeGate) await writeGate.promise;
      if (denyWrite) return reject();
      Object.assign(hostShortcuts, request.params.patch.remoteDesktop.shortcuts);
      return reply({ remoteDesktop: remoteDesktopPayload() });
    }
    throw new Error(request.method);
  }, update => store.receiveUpdate('h1', update));
  store.clients.set('h1', client);
  const { DesktopShortcutSettings } = load('state/DesktopShortcutSettings.ets', {
    ...kit, ...prefs, currentHostStorageScope, accountSession: { state: { status: 'signedOut', error: '' } },
  });

  let settings;
  const f = fixture({
    language: 'zh-CN', os: 'mac', items: [], status: 'reading',
    onRetry: () => settings.start(),
    onEdit: (items, done) => settings.update(items, done),
  });
  settings = new DesktopShortcutSettings(store, 'h1', 'darwin', items => {
    f.sheet.items = items;
    f.sheet.status = 'ready';
    statuses.push('ready');
  }, kind => {
    if (kind === 'read') {
      f.sheet.status = 'failed';
      statuses.push('failed');
    }
  });
  settings.onBusy = saving => {
    const next = saving ? 'saving' : 'reading';
    f.sheet.status = next;
    statuses.push(next);
  };
  t.after(() => { writeGate?.resolve(); settings.close(); });
  settings.start();
  await setImmediate();
  assert.equal(f.sheet.status, 'ready');

  // 1. Save waits on editor with spinner & locked controls; double-tap sends one write; failure stays with notSaved.
  f.press('加一个');
  f.tagged('Column', 'Command').onClick[0]();
  f.tagged('Text', 'B').onClick[0]();
  all(f.sheet, 'TextInput')[0].onChange[0]('构建');
  denyWrite = true;
  writeGate = Promise.withResolvers();
  f.press('存好');
  assert.equal(f.sheet.status, 'saving');
  assert.equal(f.sheet.editing, true, 'must stay in editor while waiting for host');
  assert.equal(all(f.sheet, 'TurnDots').length, 1);
  assert.ok(f.disabled('存好'));
  // Second save attempt while in flight does nothing.
  f.sheet.saveDraft({ id: 'u-dup', key: { code: 'KeyB', modifiers: ['meta'] }, name: '构建', hand: true, nameEdited: true });
  assert.equal(writes.length, 1);
  // Keys/toggles cannot mutate draft while saving.
  f.tagged('Text', 'K').onClick[0]();
  assert.equal(f.editor().code, 'KeyB');

  writeGate.resolve();
  writeGate = undefined;
  await setImmediate();
  await setImmediate();
  assert.equal(f.sheet.status, 'ready');
  assert.equal(f.sheet.editing, true, 'failed save must keep editor open');
  assert.equal(f.editor().label, '构建');
  assert.equal(f.editor().code, 'KeyB');
  assert.ok(textOn(f.sheet).includes('没存上，再试一次'));

  // Retry succeeds -> waits until host replies, then returns to Manage list.
  denyWrite = false;
  writeGate = Promise.withResolvers();
  f.press('存好');
  assert.equal(f.sheet.status, 'saving');
  assert.equal(f.sheet.editing, true);
  assert.equal(writes.length, 2);
  writeGate.resolve();
  writeGate = undefined;
  await setImmediate();
  await setImmediate();
  assert.equal(f.sheet.editing, false);
  assert.equal(f.sheet.status, 'ready');
  assert.ok(hostShortcuts.mac.some(i => i.name === '构建'));

  // 2. Delete also waits for host reply and stays with notSaved on failure.
  f.tagged('Row', '快捷键，构建').onClick[0]();
  denyWrite = true;
  writeGate = Promise.withResolvers();
  f.press('删掉');
  assert.equal(f.sheet.status, 'saving');
  assert.equal(f.sheet.editing, true);
  writeGate.resolve();
  writeGate = undefined;
  await setImmediate();
  await setImmediate();
  assert.equal(f.sheet.editing, true);
  assert.ok(textOn(f.sheet).includes('没存上，再试一次'));

  // 3. Cancel and open another item while delete is in flight: late reply must not close or mark error on the new edit.
  denyWrite = false;
  writeGate = Promise.withResolvers();
  f.press('删掉');
  assert.equal(f.sheet.status, 'saving');
  f.press('取消');
  f.sheet.status = 'ready';
  f.tagged('Row', '快捷键，复制').onClick[0]();
  assert.equal(f.sheet.targetId, 'copy');
  writeGate.resolve();
  writeGate = undefined;
  await setImmediate();
  await setImmediate();
  assert.equal(f.sheet.editing, true);
  assert.equal(f.sheet.targetId, 'copy');
  assert.ok(!textOn(f.sheet).includes('没存上，再试一次'));
  f.press('取消');

  // 4. Old computer (local phone storage): completes without flashing 'saving' or 'reading' spinner.
  remoteDesktopPayload = () => ({ enabled: true });
  settings.start();
  await setImmediate();
  assert.equal(f.sheet.status, 'ready');
  statuses.length = 0;
  f.press('加一个');
  f.tagged('Column', 'Command').onClick[0]();
  f.tagged('Text', 'G').onClick[0]();
  all(f.sheet, 'TextInput')[0].onChange[0]('本地构建');
  f.press('存好');
  await setImmediate();
  assert.equal(f.sheet.editing, false);
  assert.ok(!statuses.includes('saving'), 'local old host must not flash saving spinner: ' + JSON.stringify(statuses));
  assert.ok(!statuses.includes('reading'), 'local old host must not flash reading spinner: ' + JSON.stringify(statuses));
  assert.ok(f.sheet.items.some(i => i.name === '本地构建'));
});

test('saving a shortcut deleted elsewhere warns while keeping draft, then follows Add path with duplicate and 50-item checks', () => {
  const original = { id: 'u-1234abcd', name: '构建', key: { code: 'KeyB', modifiers: ['meta'] }, hand: true };
  const f = fixture({ language: 'zh-CN', os: 'mac', items: [original] });
  const deletedNotice = '这个快捷键已经删掉了。再点「存好」，会当新的加上。';

  // 1. Deleted elsewhere -> first Save warns and keeps draft, second Save adds as new.
  f.tagged('Row', '快捷键，构建').onClick[0]();
  all(f.sheet, 'TextInput')[0].onChange[0]('构建应用');
  f.sheet.items = [];
  assert.equal(f.disabled('存好'), false);
  f.press('存好');
  assert.equal(f.sheet.editing, true);
  assert.equal(f.editor().label, '构建应用');
  assert.equal(f.editor().code, 'KeyB');
  assert.ok(textOn(f.sheet).includes(deletedNotice));
  assert.equal(f.edits.length, 0);
  assert.equal(f.disabled('存好'), false);

  f.press('存好');
  assert.equal(f.sheet.editing, false);
  assert.equal(f.edits.length, 1);
  assert.ok(f.sheet.items.some(i => i.name === '构建应用' && i.key.code === 'KeyB' && i.hand === true));

  // 2. Deleted elsewhere + another shortcut uses the same combo -> second Save shows duplicate copy.
  f.tagged('Row', '快捷键，构建应用').onClick[0]();
  f.sheet.items = [{ id: 'u-9999aaaa', name: '别的', key: { code: 'KeyB', modifiers: ['meta'] }, hand: true }];
  f.press('存好');
  assert.ok(textOn(f.sheet).includes(deletedNotice));
  f.press('存好');
  assert.equal(f.sheet.editing, true);
  assert.ok(textOn(f.sheet).includes('已经有这一个了'));
  assert.equal(f.editor().label, '构建应用');
  f.press('取消');

  // 3. Deleted elsewhere + list filled to 50 -> second Save shows 50-item limit copy (English checked too).
  const target = { id: 'u-8888bbbb', name: 'Target', key: { code: 'KeyG', modifiers: ['meta'] }, hand: true };
  const en = fixture({ language: 'en', os: 'mac', items: [target] });
  en.tagged('Row', 'Shortcut, Target').onClick[0]();
  const needed = kit.MAX_SHORTCUTS - kit.presetIdsFor('mac').length;
  en.sheet.items = Array.from({ length: needed }, (_, i) => ({
    id: 'u-' + String(i).padStart(8, '0'),
    name: 'Key' + i,
    key: { code: 'F' + ((i % 24) + 1), modifiers: i < 24 ? ['ctrl'] : ['alt', 'ctrl'] },
    hand: false,
  }));
  en.press('Save');
  assert.ok(textOn(en.sheet).includes('This shortcut was deleted. Save again to add it as a new one.'));
  assert.equal(en.edits.length, 0);
  en.press('Save');
  assert.equal(en.sheet.editing, true);
  assert.ok(textOn(en.sheet).includes('50 at most'));
  assert.equal(en.editor().label, 'Target');
});

test('name input defers 24-char clipping during IME previewText and clips on commit', () => {
  const f = fixture({ language: 'zh-CN', os: 'mac', items: [] });
  f.press('加一个');
  f.tagged('Column', 'Command').onClick[0]();
  f.tagged('Text', 'B').onClick[0]();
  const [nameInput] = all(f.sheet, 'TextInput');
  assert.equal(nameInput.maxLength, undefined, 'hard maxLength must not truncate uncommitted IME preview text');

  // While IME previewText is active past 24 chars, keep full text intact.
  const composing = '汉'.repeat(22) + 'zhongwen';
  nameInput.onChange[0](composing, { offset: 22, value: 'zhongwen' });
  assert.equal(f.editor().label, composing);

  // Once committed (no previewText), clip to 24 Unicode code points and keep emojis whole.
  nameInput.onChange[0]('汉'.repeat(25), { offset: 0, value: '' });
  assert.equal(f.editor().label, '汉'.repeat(24));
  nameInput.onChange[0]('🎨'.repeat(25));
  assert.equal(f.editor().label, '🎨'.repeat(24));
  nameInput.onChange[0]('ab\nc\u0007d');
  assert.equal(f.editor().label, 'abcd');

  // Saving directly from an uncommitted >24-char state still clips cleanly to 24 chars.
  nameInput.onChange[0]('字'.repeat(23) + 'pinyin', { offset: 23, value: 'pinyin' });
  assert.equal(f.disabled('存好'), false);
  f.press('存好');
  assert.equal(f.edits[0][0].name, '字'.repeat(23) + 'p');
});

test('clipped text writes back to TextInput when already at 24 chars on typing and paste, while leaving IME preview intact', () => {
  const f = fixture({ language: 'zh-CN', os: 'mac', items: [] });
  f.press('加一个');
  f.tagged('Column', 'Command').onClick[0]();
  f.tagged('Text', 'B').onClick[0]();
  const ed = f.editor();
  const [nameInput] = all(f.sheet, 'TextInput');

  // Model ArkUI TextInput + @State: native field updates from state only when @State label changes value.
  let stateLabel = ed.label;
  let fieldText = ed.label;
  Object.defineProperty(ed, 'label', {
    configurable: true,
    get: () => stateLabel,
    set: value => {
      if (value === stateLabel) return;
      stateLabel = value;
      if (fieldText !== value) {
        fieldText = value;
        nameInput.onChange[0](fieldText);
      }
    },
  });
  const nativeEdit = (raw, previewText) => {
    fieldText = raw;
    nameInput.onChange[0](raw, previewText);
  };

  // Fill to 24 chars.
  const base24 = '汉'.repeat(24);
  nativeEdit(base24);
  assert.equal(fieldText, base24);
  assert.equal(ed.label, base24);

  // Typing a 25th char at the end must write the clipped 24 chars back to the field.
  nativeEdit(base24 + '多');
  assert.equal(fieldText, base24, 'TextInput must write back the clipped 24-char name after typing a 25th char');
  assert.equal(ed.label, base24);

  // Pasting 30 chars starting with the same 24 chars must also write back the first 24 chars.
  nativeEdit(base24 + '粘贴六个字啊');
  assert.equal(fieldText, base24, 'TextInput must write back the clipped 24-char name after pasting 30 chars');
  assert.equal(ed.label, base24);

  // Pasting a different 30-char string clips both the field and state to its first 24 chars.
  const next24 = '新'.repeat(24);
  nativeEdit('新'.repeat(30));
  assert.equal(fieldText, next24);
  assert.equal(ed.label, next24);

  // Uncommitted IME preview text past 24 chars is left untouched until commit.
  const composing = next24 + 'pinyin';
  nativeEdit(composing, { offset: 24, value: 'pinyin' });
  assert.equal(fieldText, composing);
  assert.equal(ed.label, composing);

  // Once IME commits, field and state clip back to 24 chars, and Save persists the first 24 chars.
  nativeEdit(next24 + '拼音', { offset: 0, value: '' });
  assert.equal(fieldText, next24);
  assert.equal(ed.label, next24);

  f.press('存好');
  assert.equal(f.edits[0][0].name, next24);
});
