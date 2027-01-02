import assert from 'node:assert/strict';
import test from 'node:test';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { all, controls, load, mountedComponent, open, textNodes, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { computerLiveDiagnosticsLines, computerLiveUiStrings } from '../main/ets/yuyu/YuyuComputerLiveText.ts';
import * as gestures from '../main/ets/state/RemoteDesktopGestures.ts';
import * as pointer from '../main/ets/state/RemoteDesktopPointer.ts';
import * as layout from '../main/ets/state/RemoteDesktopLayout.ts';
import * as toolbar from '../main/ets/state/RemoteDesktopToolbarInput.ts';
import { BackSteps } from '../main/ets/state/BackSteps.ts';
import { DesktopMouseAxis } from '../main/ets/state/DesktopMouseAxis.ts';
import { desktopKeyModifiers } from '../main/ets/state/RemoteDesktopKeyboard.ts';
import { VoiceInputController } from '../main/ets/state/VoiceInputController.ts';
import { voiceFailure, voiceText } from '../main/ets/yuyu/YuyuVoiceText.ts';
import { DesktopChoices, DesktopReconnect, DesktopViewState, RemoteDesktopViewer } from '../main/ets/state/RemoteDesktopViewer.ts';
import { createHash } from 'node:crypto';

const rdStrings = load('yuyu/RemoteDesktopStrings.ets');
const shortcutStrings = load('yuyu/DesktopShortcutStrings.ets', { ...kit, ...rdStrings });
const parts = {
  ...kit, ...gestures, ...pointer, ...layout, ...toolbar, ...rdStrings, ...shortcutStrings,
  desktopHaptic() {}, supportsVoiceInput: () => true, $r: s => s,
};
const { RemoteDesktopCanvas } = load('components/RemoteDesktopCanvas.ets', {
  ...parts, DesktopMouseAxis, DesktopMouseCursor: class { update() { return true; } restore() {} },
});

// Opens the desktop of a computer on a phone, which finds in `kept` what it stored before.
function desktop(kept = {}, firstFrame = true, system = {}) {
  const starts = [];
  let notify;
  const drawn = {};
  const sent = [];
  let output;
  const prefs = load('state/AppearancePrefs.ets', { preferences: { getPreferencesSync: () => ({
    getSync: (key, fallback) => kept[key] ?? fallback,
    putSync: (key, value) => { kept[key] = value; },
    flush: async () => {},
  }) } });
  prefs.initializeAppearancePrefs({});
  const box = { position: () => box, width: () => box, height: () => box };
  const draws = name => props => { drawn[name] = props; return box; };
  const { DesktopStage } = load('pages/RemoteDesktopPage.ets', {
    backSteps: new BackSteps(),
    DesktopShortcutSettings: class {
      constructor(_store, _id, platform, changed) {
        this.os = kit.shortcutOS(platform);
        this.changed = changed;
      }
      update(items, done) {
        this.changed(items);
        done?.(true);
      }
      sameConnection() { return true; }
      suspend() { this.suspended = true; }
      resume() { this.suspended = false; this.start(); }
      start() { this.changed(system.initialShortcuts ?? kit.shortcutsFor(undefined, this.os)); }
      close() {}
    },
    ...load('state/DesktopCursorPictures.ets', { ...kit }),
    ...load('state/DesktopMouseDevices.ets', { canIUse: () => false }),
    emptyRelaySnapshot: () => ({ relayOn: true, rdNodes: [], preference: 'auto' }),
    relayRegions: { async refreshDesktopNodes() {} },
    ...parts, ...prefs, ...system, ...load('yuyu/RemoteDesktopStrings.ets'), ...load('theme/SessionStrings.ets'),
    DesktopChoices, DesktopViewState, desktopKeyModifiers,
    emptySecuritySnapshot: () => ({ locked: false }), resolveProtectedPalette: system.resolveProtectedPalette ?? (() => ({})),
    TransitionEffect: { translate: () => ({ animation() {} }) },
    RemoteDesktopVideoController: class {
      close() { this.closed = true; }
      holdPicture() { this.held = true; }
      resetDisplay(draw, waking) { this.draw = draw; this.waking = waking; }
    },
    RemoteDesktopViewer: class {
      constructor(to) { output = this.output = to; }
      start(binding, choices, retry) { starts.push(retry); }
      allowsNodes() { return false; }
      voiceActive() {}
      close(issue) {
        if (!this.closed) this.output.update({ ...new DesktopViewState(), phase: 'stopped', issue });
        this.closed = true;
      }
      release() {}
      blurClipboard() {}
      input(event) { sent.push(event); }
    },
    $stickyRevision: 0, RemoteDesktopKeyRow: system.RemoteDesktopKeyRow ?? draws('keys'),
    RemoteDesktopCanvas: draws('canvas'), RemoteDesktopControls: draws('controls'), RemoteDesktopPanel: draws('panel'),
    DesktopShortcutStrip: draws('strip'), DesktopShortcutSheet: system.DesktopShortcutSheet ?? draws('editor'),
  });
  const store = { hostOnline: () => true, onHostConnectionChange: () => () => {}, hostById: () => ({ platform: 'darwin' }), hostPlugins: () => [], desktopConnection: () => ({
    observe(listener) { notify = listener; return () => { notify = undefined; }; },
  }) };
  const stage = open(DesktopStage, { store, hostId: 'h1', language: 'en', palette: {}, phone: true });
  const live = more => output.update({ ...new DesktopViewState(), phase: 'live', control: true, ...more });
  if (firstFrame) live();
  const see = () => {
    textOn(stage);
    return drawn;
  };
  return {
    stage, sent, see, live, starts, output, connected: () => notify?.(false),
    ended: issue => output.update({ ...new DesktopViewState(), phase: 'stopped', issue }),
    stop: () => output.update({ ...new DesktopViewState(), phase: 'stopped', lost: true }),
    choose(way, value) {
      see().controls.onPanel();
      see().panel[way](value);
      see().controls.onPanel();
    },
    // Whether there is a pointer, and whether there are mouse buttons.
    mouse() {
      const { canvas, controls } = see();
      assert.equal(canvas.buttons, controls.buttons);
      return [gestures.showsDesktopPointer(canvas.trackpad, true, false, canvas.buttons), controls.buttons];
    },
  };
}

test('empty hand matches trunk; hand strip appears for 1/3/12 items, stays shaded when zoomed, and hides when blocked', () => {
  const resize = (stage, w, h, aspect) => {
    Object.assign(stage, { areaWidth: w, areaHeight: h, windowWidth: w, windowHeight: h });
    stage.videoSize = { width: aspect, height: 1 };
    stage.arrange();
  };

  // Empty hand: layout & displayedPlan match trunk identically.
  const empty = desktop();
  empty.live({ hasPicture: true });
  resize(empty.stage, 390, 844, 16 / 9);
  assert.equal(empty.see().controls.plan.shortcuts, undefined);
  assert.deepEqual(empty.stage.displayedPlan(), layout.desktopLayout({
    width: 390, height: 844, top: 0, bottom: 0, side: 0, aspect: 16 / 9, showsLatency: true, buttons: true,
  }));

  // 1, 3, and 12 hand items (named presets + unnamed custom symbol) on portrait, landscape, and tablet.
  const named = { id: 'switchApp', hand: true };
  const unnamed = { id: 'u-0az19t5k', key: { code: 'KeyT', modifiers: ['shift', 'meta'] }, hand: true };
  const many = [
    named, unnamed,
    { id: 'screenshot', hand: true }, { id: 'lockScreen', hand: true },
    { id: 'search', hand: true }, { id: 'copy', hand: true },
    { id: 'paste', hand: true }, { id: 'undo', hand: true },
    { id: 'allWindows', hand: true }, { id: 'showDesktop', hand: true },
    { id: 'selectAll', hand: true }, { id: 'save', hand: true },
  ];
  for (const list of [[named], [named, unnamed, { id: 'save', hand: true }], many]) {
    const f = desktop({}, true, { initialShortcuts: list });
    f.live({ hasPicture: true });
    // Portrait phone with mouse buttons on: lifted by 52
    resize(f.stage, 402, 874, 1512 / 982);
    assert.ok(f.see().controls.plan.shortcuts);
    assert.equal(f.see().strip.items.length, list.length);
    assert.equal(f.see().strip.vertical, false);
    assert.equal(f.see().controls.plan.left.y, f.stage.plan.left.y - 52);
    assert.equal(f.stage.stripShaded, false);

    // Zoomed covering the hand strip: strip STAYS visible and turns on dark backing (stripShaded)
    const strip = f.see().controls.plan.shortcuts;
    f.see().canvas.onView(2.5, { x: 0, y: 0, width: 402, height: 874 });
    assert.equal(f.stage.zoomed, true);
    assert.ok(f.stage.displayedPlan().shortcuts);
    assert.equal(f.stage.stripShaded, true);
    assert.ok(layout.overlaps({ x: 0, y: 0, width: 402, height: 874 }, strip));
    f.see().canvas.onView(1, f.stage.displayedPlan().picture);
    assert.equal(f.stage.stripShaded, false);

    // Landscape phone: vertical 64-wide strip on left
    resize(f.stage, 874, 402, 1512 / 982);
    assert.equal(f.see().strip.vertical, true);
    assert.equal(f.see().controls.plan.shortcuts.width, 64);

    // Tablet: horizontal strip above centered bottom bar
    resize(f.stage, 1024, 768, 16 / 10);
    assert.equal(f.see().strip.vertical, false);
    assert.equal(f.see().controls.plan.shortcuts.y, f.stage.plan.bar.y - 52);
  }

  // Hiding rules: typing, panel, reconnecting, voice, view-only, lockCover, screenLocked, no picture, opening.
  const f = desktop({}, true, { initialShortcuts: [named, unnamed] });
  f.live({ hasPicture: true });
  resize(f.stage, 390, 844, 16 / 9);
  assert.ok(f.stage.displayedPlan().shortcuts);
  for (const name of ['ime', 'panel', 'reconnecting', 'voiceStep', 'lockCover']) {
    f.stage[name] = name === 'voiceStep' ? 1 : true;
    assert.equal(f.stage.displayedPlan(), f.stage.plan, name);
    f.stage[name] = name === 'voiceStep' ? 0 : false;
  }
  for (const flag of [{ control: false }, { screenLocked: true }, { hasPicture: false }, { phase: 'opening' }]) {
    f.live({ hasPicture: true, ...flag });
    assert.equal(f.stage.displayedPlan(), f.stage.plan);
    assert.equal(f.stage.shortcutSettings, undefined);
  }
});

test('hand strip taps once with haptic, cancels on slide-off, omits plus/long-press, and panel opens Manage', () => {
  const haptics = [];
  const { DesktopShortcutStrip } = load('components/DesktopShortcutStrip.ets', {
    ...parts,
  });
  const unnamed = { id: 'u-0az19t5k', key: { code: 'KeyT', modifiers: ['shift', 'meta'] }, hand: true };
  const f = desktop({}, true, {
    initialShortcuts: [{ id: 'switchApp', hand: true }, unnamed],
    desktopHaptic: () => haptics.push(1),
  });
  f.stage.language = 'zh-CN';
  f.live({ hasPicture: true });
  const chords = [];
  f.stage.viewer.shortcut = events => chords.push(events);

  const strip = open(DesktopShortcutStrip, f.see().strip);
  const stacks = all(strip, 'Stack');
  // Exactly 2 items — no trailing '+' button and no LongPressGesture
  assert.equal(stacks.length, 2);
  assert.equal(stacks[0].accessibilityText[0], '快捷键，切换应用');
  assert.equal(stacks[1].accessibilityText[0], '快捷键，⇧⌘T');
  assert.ok(stacks.every(key => key.width[0] >= 44 && key.constraintSize[0].minHeight >= 44 && !key.gesture));

  // Normal tap sends once + haptic
  stacks[0].onTouch[0]({ type: 'TouchType.Down', changedTouches: [{ x: 10, y: 10 }], target: { area: { width: 80, height: 44 } } });
  stacks[0].onTouch[0]({ type: 'TouchType.Up', changedTouches: [{ x: 10, y: 10 }], target: { area: { width: 80, height: 44 } } });
  stacks[0].onClick[0]();
  assert.equal(chords.length, 1);
  assert.equal(haptics.length, 1);

  // Slide-off outside key bounds cancels send
  stacks[1].onTouch[0]({ type: 'TouchType.Down', changedTouches: [{ x: 10, y: 10 }], target: { area: { width: 80, height: 44 } } });
  stacks[1].onTouch[0]({ type: 'TouchType.Move', changedTouches: [{ x: 120, y: 10 }], target: { area: { width: 80, height: 44 } } });
  stacks[1].onTouch[0]({ type: 'TouchType.Up', changedTouches: [{ x: 120, y: 10 }], target: { area: { width: 80, height: 44 } } });
  stacks[1].onClick[0]();
  assert.equal(chords.length, 1);

  // TouchType.Cancel cancels send
  stacks[1].onTouch[0]({ type: 'TouchType.Down', changedTouches: [{ x: 10, y: 10 }], target: { area: { width: 80, height: 44 } } });
  stacks[1].onTouch[0]({ type: 'TouchType.Cancel', changedTouches: [{ x: 10, y: 10 }], target: { area: { width: 80, height: 44 } } });
  stacks[1].onClick[0]();
  assert.equal(chords.length, 1);

  // Vertical layout keeps 4-char CJK on one line, splits 5 as 2+3 and 6 as 4+2, and uses width 64
  strip.vertical = true;
  assert.ok(textOn(strip).includes('切换应用'));
  assert.ok(!textOn(strip).includes('切换\n应用'));
  assert.ok(all(strip, 'Stack').every(key => key.width[0] === 64 && key.constraintSize[0].minHeight >= 44));

  // Open Manage from Operation Panel: closes panel, opens sheet, blocks canvas control, revocation discards
  f.see().controls.onPanel();
  assert.equal(f.stage.panel, true);
  assert.equal(f.see().panel.canManageShortcuts, true);
  f.see().panel.onManageShortcuts();
  assert.equal(f.stage.panel, false);
  assert.ok(f.stage.shortcutStep);
  assert.equal(f.see().canvas.canControl, false);
  const editor = f.see().editor;
  editor.onEdit([{ id: 'undo', hand: true }]);
  editor.onClose();
  assert.deepEqual(f.see().strip.items, [{ id: 'undo', hand: true }]);

  // Losing control closes Manage and ignores stale callbacks
  f.see().controls.onPanel();
  f.see().panel.onManageShortcuts();
  const again = f.see().editor;
  f.live({ hasPicture: true, control: false });
  again.onEdit([{ id: 'paste', hand: true }]);
  assert.equal(f.stage.shortcutStep, 0);
  assert.deepEqual(f.stage.shortcutItems, []);
});

test('the quality menu has no selected row until the first Auto tap', () => {
  const f = desktop();
  const picked = [];
  f.stage.viewer.setQuality = value => picked.push(value);
  f.see().controls.onPanel();
  const { RemoteDesktopPanel } = load('components/RemoteDesktopPanel.ets', {
    ...parts, ...load('yuyu/RemoteDesktopStrings.ets'),
  });
  const panel = open(RemoteDesktopPanel, f.see().panel);
  const rows = () => all(panel, 'Column').filter(row => panel.qualities().includes(row.accessibilityText?.[0]));
  assert.match(textOn(panel), /Quality/);
  assert.deepEqual(rows().map(row => row.accessibilitySelected[0]), [false, false, false, false]);
  rows()[1].onClick[0]();
  assert.deepEqual(picked, ['auto']);
  panel.quality = picked[0];
  assert.deepEqual(rows().map(row => row.accessibilitySelected[0]), [false, true, false, false]);
  rows()[1].onClick[0]();
  assert.deepEqual(picked, ['auto']);
});

test('the resolution retry button requests Smooth without replacing a manual quality', () => {
  const f = desktop();
  const { choices } = f.stage;
  choices.quality = 'native';
  choices.saveQuality = assert.fail;
  let retried = 0;
  f.stage.onRetry = () => { choices.openedByUser(); retried++; };
  f.ended('resolution');
  controls(f.stage).find(item => item.label === 'Use Smooth quality').press();
  assert.equal(retried, 1);
  assert.equal(choices.smoothOnce, true);
  assert.equal(choices.quality, 'native');
});

test('direct touch starts without a pointer and mouse buttons, and each mode keeps its own choice', () => {
  const kept = {};
  const first = desktop(kept);
  assert.deepEqual(first.mouse(), [true, true]);
  first.choose('onPointer', false);
  assert.deepEqual(first.mouse(), [false, false]);
  first.choose('onButtons', true);
  assert.deepEqual(first.mouse(), [true, true]);
  first.choose('onPointer', true);
  first.choose('onButtons', false);
  assert.deepEqual(first.mouse(), [true, false]);
  // Back and forth, and again the next time.
  first.choose('onPointer', false);
  assert.deepEqual(first.mouse(), [true, true]);
  const next = desktop(kept);
  assert.deepEqual(next.mouse(), [true, true]);
  next.choose('onPointer', true);
  assert.deepEqual(next.mouse(), [true, false]);
});

test('what was chosen for the mouse buttons before counts for pointer mode only', () => {
  for (const chosen of [true, false]) {
    const kept = { desktopMouseButtons: chosen };
    const updated = desktop(kept);
    assert.deepEqual(updated.mouse(), [true, chosen]);
    updated.choose('onPointer', false);
    assert.deepEqual(updated.mouse(), [false, false]);
    updated.choose('onButtons', true);
    updated.choose('onButtons', false);
    updated.choose('onPointer', true);
    assert.deepEqual(updated.mouse(), [true, chosen]);
    assert.equal(kept.desktopMouseButtons, chosen);
  }
});

test('the gestures know how wide the screen of the computer is, also after it changes', () => {
  const { see, live } = desktop();
  live({ screenWidth: 1728 });
  assert.deepEqual([see().canvas.screenWidth, see().canvas.mac], [1728, true]);
  let used;
  const canvas = open(RemoteDesktopCanvas, {
    free: { x: 0, y: 0, width: 400, height: 400 }, screenWidth: 1728, onGestures: of => { used = of; },
    getUIContext: () => ({ animateTo: (_, change) => change() }),
  });
  textOn(canvas);
  assert.equal(used.screenWidth, 1728);
  canvas.screenWidth = 2560;
  textOn(canvas);
  assert.equal(used.screenWidth, 2560);
});

test('a video that gets smaller does not interrupt fingers that slide', () => {
  const { stage, see } = desktop();
  stage.video.onVideoSizeChanged(1440, 900);
  const sent = [];
  let used;
  const canvas = open(RemoteDesktopCanvas, {
    ...see().canvas, onInput: event => sent.push(event), onGestures: of => { used = of; },
    getUIContext: () => ({ animateTo: (_, change) => change() }),
  });
  all(canvas, 'Stack')[0].onAreaChange[0]({}, { width: 360, height: 600 });
  const slide = (y, down = false) => used.touch([{ x: 100, y }, { x: 200, y }], down);
  slide(400, true);
  slide(370);
  assert.equal(sent.length, 1);
  stage.video.onVideoSizeChanged(720, 450);
  const next = see().canvas;
  // As in ArkUI, one property comes after the other, and what watches it runs in between.
  for (const [name, watch] of RemoteDesktopCanvas.struct.watches) {
    if (!(name in next) || next[name] === canvas[name]) continue;
    canvas[name] = next[name];
    canvas[watch]();
  }
  slide(340);
  assert.deepEqual(sent.map(event => event.kind), ['wheel', 'wheel']);
  canvas.aboutToDisappear();
});

test('a touch beside the picture and typed text end a glide', () => {
  const { stage, see, sent } = desktop();
  let ended = 0;
  const gestures = { stopGlide: () => ++ended, finishClicks: () => gestures.stopGlide(), openKeyboard() {} };
  see().canvas.onGestures(gestures);
  const [{ onTouch }] = all(stage, 'Stack');
  onTouch[0]({ type: 'TouchType.Down' });
  assert.equal(ended, 1);
  onTouch[0]({ type: 'TouchType.Move' });
  onTouch[0]({ type: 'TouchType.Up' });
  assert.equal(ended, 1);
  // What the glide itself sends does not.
  const wheel = { kind: 'wheel', deltaX: 0, deltaY: 4, x: 0.5, y: 0.5 };
  see().canvas.onInput(wheel);
  assert.equal(ended, 1);
  const key = { kind: 'key', code: 'Tab', action: 'press', modifiers: [] };
  see().controls.onKeyboard();
  see().keys.onInput(key);
  assert.equal(ended, 2);
  assert.deepEqual(sent, [wheel, key]);
});

test('a screen lock covers the canvas until the next draw, including across a quick unlock', () => {
  const { stage, live, output, stop } = desktop();
  live({ hasPicture: true });
  live({ screenLocked: true, lockCover: true });
  assert.match(textOn(stage), /Locked/);
  assert.ok(all(stage, 'Column').some(t => t.backgroundColor?.[0] === 'Color.Black' &&
    t.width?.[0] === '100%' && t.height?.[0] === '100%'));
  assert.equal(stage.canSendInput(), false);
  live({ screenLocked: false, lockCover: true });
  assert.doesNotMatch(textOn(stage), /Locked/);
  assert.ok(controls(stage).some(c => c.label === 'Retry'));
  assert.equal(stage.canSendInput(), false);
  assert.ok(all(stage, 'Column').some(t => t.backgroundColor?.[0] === 'Color.Black'));
  live({ hasPicture: true });
  assert.doesNotMatch(textOn(stage), /Locked/);
  assert.equal(stage.canSendInput(), true);
  live({ screenLocked: true, lockCover: true });
  stop();
  stage.openViewer(true);
  const next = stage.desktopOutput;
  next.update({ ...new DesktopViewState(), phase: 'live', control: true, screenLocked: true, lockCover: true });
  output.update({ ...new DesktopViewState(), phase: 'live', hasPicture: true });
  assert.match(textOn(stage), /Locked/);
  next.update({ ...new DesktopViewState(), phase: 'live', hasPicture: true, screenLocked: true });
  assert.doesNotMatch(textOn(stage), /Locked/);
});

test('reconnecting takes priority over the lock notice without uncovering the canvas', () => {
  for (const desktopLatency of [false, true]) {
    const { stage, live } = desktop({ desktopLatency });
    live({ screenLocked: true, lockCover: true });
    stage.reconnecting = true;
    assert.equal(textNodes(stage).filter(node => node.text === 'Reconnecting…').length, 1);
    assert.doesNotMatch(textOn(stage), /Locked/);
    assert.ok(all(stage, 'Column').some(t => t.backgroundColor?.[0] === 'Color.Black' &&
      t.width?.[0] === '100%' && t.height?.[0] === '100%'));
    assert.equal(stage.canSendInput(), false);
  }
});

test('an automatic retry keeps the canvas, zoom and video surface', () => {
  const f = desktop();
  const before = f.see().canvas;
  f.stage.reconnect = { stopped: () => true, pictureCame() {} };
  f.stage.reconnecting = true;
  f.stop();
  assert.ok(before.controller.held, 'hold the picture while the next viewer dials');
  assert.ok(!before.controller.closed);
  f.stage.reopen();
  f.live();
  const next = f.see().canvas;
  assert.equal(next.controller, before.controller);
  assert.equal(next.resetId, before.resetId);
});

test('latency opens controls, can stay hidden and uses the same words in both languages', () => {
  const kept = {};
  const f = desktop(kept);
  f.live({ rtt: 45 });
  const tap = controls(f.stage).find(item => item.label === '45 ms');
  assert.ok(tap, 'the corner shows latency by default');
  tap.press();
  assert.equal(f.see().panel.showsLatency, true);
  f.see().panel.onLatency(false);
  assert.doesNotMatch(textOn(f.stage), /45 ms/);
  const next = desktop(kept);
  next.live({ rtt: 320, poor: true });
  assert.doesNotMatch(textOn(next.stage), /Poor network/);
  next.choose('onLatency', true);
  assert.match(textOn(next.stage), /Poor network, 320 ms/);
  next.stage.language = 'zh';
  assert.match(textOn(next.stage), /网络较差，320 毫秒/);
  next.live({ rtt: 45, askingHost: true });
  assert.match(textOn(next.stage), /正在重新连接/);
  assert.doesNotMatch(textOn(next.stage), /45 毫秒/);
  next.stage.windowWidth = 844;
  next.stage.areaWidth = 844;
  next.stage.areaHeight = 390;
  next.stage.windowHeight = 390;
  next.stage.arrange();
  next.live({ rtt: 320, poor: true });
  assert.match(textOn(next.stage), /网络较差，\n320 毫秒/);
});

test('both node prompts explain that future connections prepare the route and how to turn it off', () => {
  const { desktopStrings } = load('yuyu/RemoteDesktopStrings.ets');
  for (const [language, promise, stop, button] of [
    ['en', 'Once allowed, every connection prepares this route as well.',
      'To stop using sponsored nodes, turn on “Official nodes only” in Settings › Connection.', 'Use node'],
    ['zh', '允许后，每次连接都会同时准备好这条线路。', '如需停用赞助节点，请在「设置」的「连接」中打开「只用官方节点」。', '使用节点'],
  ]) {
    const desktop = desktopStrings(language);
    const live = computerLiveUiStrings(language);
    assert.equal(desktop.rdAllow, button);
    assert.equal(live.useNode, button);
    assert.ok(live.approveNodePrivacy.includes(promise));
    assert.doesNotMatch(live.approveNodePrivacy, /均不可用|are unavailable/);
    assert.equal(live.approveNodeHint, stop);
    assert.equal(desktop.rdPrivacy, live.approveNodePrivacy + '\n\n' + stop);
  }
});

function returning(t, firstFrame = true) {
  t?.mock.timers.enable({ apis: ['setTimeout'] });
  const f = desktop({}, firstFrame);
  f.resumes = 0;
  f.stage.reconnect = { stop() {}, sessionConnected() {}, stopped: () => false, resume: () => f.resumes++ };
  f.stage.choices.allowed = () => f.allowed;
  f.allowed = false;
  f.show = foreground => {
    f.stage.foreground = foreground;
    f.stage.checkVisibility();
  };
  return f;
}

function desktopPage(kept = new Map()) {
  const writes = [];
  const prefs = load('state/AppearancePrefs.ets', { preferences: { getPreferencesSync: () => ({
    getSync: (key, fallback) => kept.get(key) ?? fallback,
    putSync: (key, value) => { writes.push([key, value]); kept.set(key, value); },
    flush: async () => {},
  }) } });
  prefs.initializeAppearancePrefs({});
  const quality = load('state/DesktopQuality.ets', {
    ...kit, ...prefs,
    accountSession: { get state() {
      return store.account ? { status: 'signedIn', reading: { account: { id: store.account } } } : { status: 'loading' };
    } },
    cryptoFramework: { createMd(name) {
      const digest = createHash(name);
      return { updateSync: ({ data }) => digest.update(data), digestSync: () => ({ data: digest.digest() }) };
    } },
  });
  const { RemoteDesktopPage } = load('pages/RemoteDesktopPage.ets', {
    ...kit, ...quality, DesktopChoices, DesktopReconnect, DesktopViewState, hasPhoneScreen: () => false,
    window: { Orientation: {} }, readOrientation() {}, writeOrientation() {}, RemoteDesktopOrientation: class { leave() {} },
    RemoteDesktopStatusBar: class { hide() {} }, emptySecuritySnapshot: () => ({ locked: false }),
    systemDateTime: { getUptime: Date.now, TimeType: {} },
  });
  const listeners = new Set();
  const store = {
    host: { name: 'Studio', signal: 'offline' }, account: 'a', pairing: 'pair', hostUpdateTrackersByHost: {},
    desktopReachable() { return this.hostOnline(); },
    hostOnline() { return this.host?.signal === 'connected'; },
    hostById() { return this.host; },
    server: 'one', generation: 1,
    hostPairingKey(id) { return JSON.stringify([this.server, id, this.pairing]); },
    overviewResolutionScope(id) { return this.host && this.pairing ? JSON.stringify([this.account, this.generation, this.hostPairingKey(id)]) : ''; },
    onHostConnectionChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },
  };
  return { store, listeners, writes, enter: (hostId = 'h1') => open(RemoteDesktopPage, { store, hostId }),
    notify: (id = 'h1') => listeners.forEach(fn => fn(id)) };
}

for (const language of ['zh', 'en']) for (const desktopLatency of [true, false]) {
  test('desktop reconnect explains the wait in ' + language + ', latency ' + desktopLatency, t => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1000 });
    const f = desktopPage();
    const name = f.store.host.name = 'Home $& ' + '工作室'.repeat(12);
    const [title, offline, updating, stopping] = language === 'zh' ? [
      '正在重新连接', name + ' 离线了，上线后会自动接上', name + ' 正在更新鱼鱼 Code，装好后会自动接上',
      name + ' 上的鱼鱼 Code 正在退出或重启，回来后会自动接上',
    ] : [
      'Reconnecting…', name + ' is offline. Remote Desktop will reconnect automatically when it’s back online.',
      name + ' is updating Yuyu Code. Remote Desktop will reconnect automatically when the update finishes.',
      'Yuyu Code is quitting or restarting on ' + name + '. Remote Desktop will reconnect automatically when it’s back.',
    ];
    const page = f.enter();
    const { stage, live, ended } = desktop({ desktopLatency }, false);
    Object.assign(stage, { language, areaWidth: 280, windowWidth: 280, areaHeight: 550 });
    stage.arrange();
    stage.store.hostById = () => f.store.host;
    const check = (detail, active = true) => {
      stage.reconnecting = page.reconnecting;
      stage.waitReason = page.waitReason;
      const words = textNodes(stage);
      const titles = words.filter(node => node.text === title);
      assert.equal(titles.length, Number(active));
      if (active) assert.equal(!!titles[0].set.onClick, desktopLatency);
      const reasons = words.filter(node => node.text.includes(name) && node.text !== name);
      assert.deepEqual(reasons.map(node => node.text), detail ? [detail] : []);
      if (detail) {
        assert.equal(reasons[0].set.onClick, undefined);
        assert.equal(reasons[0].set.maxLines, undefined);
        assert.ok(reasons[0].set.fontSize[0] < titles[0].set.fontSize[0]);
      }
    };
    page.reconnect.stopped({ cut: true }, true);
    check(offline);
    f.store.hostUpdateTrackersByHost.h1 = { restartSession: { startedAt: Date.now() } };
    f.notify();
    check(updating);
    t.mock.timers.tick(kit.DEFAULT_RESTART_TIMEOUT_MS - 1);
    check(updating);
    t.mock.timers.tick(1);
    check(offline);
    f.store.hostUpdateTrackersByHost.h1 = { restartSession: { startedAt: Date.now() } };
    Object.assign(f.store.host, { signal: 'reconnecting', connectionReason: 'stopping' });
    f.notify('h2');
    check(offline);
    f.notify();
    check(stopping);
    Object.assign(f.store.host, { signal: 'connecting', connectionReason: undefined });
    f.notify();
    check(stopping);
    f.store.host.signal = 'connected';
    f.notify();
    check('');
    page.reconnect.pictureCame();
    live({ hasPicture: true });
    check('', false);
    f.store.host.signal = 'offline';
    f.notify();
    live({ askingHost: true });
    check(updating);
    ended('owner');
    check('', false);
    page.aboutToDisappear();
    t.mock.timers.tick(kit.DEFAULT_RESTART_TIMEOUT_MS);
    assert.equal(f.listeners.size, 0);
    assert.equal(page.waitReason, 'updating', 'no late update after leaving');
  });
}

const corner = { zoom: 3, x: 0.72, y: 0.61 };

for (const last of ['picture', 'size', 'layout']) {
  test('desktop return waits for the first draw and geometry, last is ' + last, () => {
    const { stage, live, see, output } = desktop({}, false);
    stage.choices.view = corner;
    const canvas = open(RemoteDesktopCanvas, {
      ...see().canvas, getUIContext: () => ({ animateTo: (_, change) => change() }),
    });
    const area = all(canvas, 'Stack')[0].onAreaChange[0];
    const draw = () => {
      const props = see().canvas;
      for (const [name, watch] of RemoteDesktopCanvas.struct.watches) {
        if (!(name in props) || canvas[name] === props[name]) continue;
        canvas[name] = props[name];
        canvas[watch]();
      }
    };
    const actions = {
      picture() { live({ screen: 3, hasPicture: true }); draw(); },
      size() { stage.video.onVideoSizeChanged(1440, 1440); draw(); },
      layout() { area({}, { width: 390, height: 840 }); },
    };
    for (const action of Object.keys(actions)) if (action !== last) actions[action]();
    assert.equal(canvas.viewport.zoom, 1);
    assert.deepEqual(stage.choices.view, corner);
    actions[last]();
    assert.equal(canvas.viewport.zoom, 3);
    const before = canvas.gestures.zoomed();
    output.cursor(0, 0, true, 'arrow');
    draw();
    assert.deepEqual(canvas.gestures.zoomed(), before);
    canvas.gestures.pinch({ x: 195, y: 420 }, 0.7);
    actions.picture();
    assert.ok(Math.abs(stage.choices.view.zoom - 2.1) < 1e-6);
    assert.equal(canvas.viewport.zoom, stage.choices.view.zoom);
    see().controls.onPanel();
    see().panel.onFit();
    draw();
    assert.equal(canvas.viewport.zoom, 1);
    assert.equal(stage.choices.view.zoom, 1);
    canvas.aboutToDisappear();
  });
}

test('fit while waiting discards the saved view before the next draw', () => {
  const { stage, see, live } = desktop({}, false);
  live({ hasPicture: false });
  stage.choices.view = corner;
  stage.video.onVideoSizeChanged(1440, 900);
  const canvas = open(RemoteDesktopCanvas, {
    ...see().canvas, getUIContext: () => ({ animateTo: (_, change) => change() }),
  });
  all(canvas, 'Stack')[0].onAreaChange[0]({}, { width: 390, height: 840 });
  see().controls.onPanel();
  const before = stage.resetId;
  see().panel.onFit();
  assert.equal(stage.resetId, before + 1);
  assert.equal(stage.choices.view, undefined);
  live({ hasPicture: true });
  Object.assign(canvas, see().canvas);
  canvas.layoutVideo();
  assert.equal(canvas.viewport.zoom, 1);
  canvas.aboutToDisappear();
});

async function openQuality(t, page) {
  const calls = [];
  const viewer = new RemoteDesktopViewer({
    update() {}, resetDisplay() {}, cursor() {}, video() {}, nowMs: Date.now, depth: () => 0,
  });
  t.after(() => viewer.close('paused'));
  await viewer.start({
    allowed: () => true, dispose() {}, options: { host: { id: page.hostId } },
    link: {
      hostId: page.hostId, features: [], route: 'direct',
      async request(method, params) {
        calls.push({ method, params });
        if (method === 'remoteDesktop.status') return { supported: true, installed: true, enabled: true, permissionsReady: true };
        if (method === 'remoteDesktop.open') return { viewerId: 'test-viewer', mode: 'control', activeDisplayIndex: 0 };
        return {};
      },
    },
  }, page.choices, false);
  return {
    viewer, params: calls.find(c => c.method === 'remoteDesktop.open').params,
    sent: () => calls.filter(c => c.method === 'remoteDesktop.setQuality').map(c => c.params.quality),
  };
}

test('manual quality survives a restart and stays with the account, server and paired computer', async t => {
  const kept = new Map();
  const f = desktopPage(kept);
  const page = f.enter();
  const a = await openQuality(t, page);
  assert.equal(Object.hasOwn(a.params, 'quality'), false);
  a.viewer.setQuality('crisp');
  a.viewer.setQuality('auto');
  a.viewer.setQuality('auto');
  assert.deepEqual(a.sent(), ['crisp', 'auto']);
  const b = await openQuality(t, f.enter('h2'));
  assert.equal(Object.hasOwn(b.params, 'quality'), false, 'same display name, different computer');
  b.viewer.setQuality('native');
  a.viewer.setQuality('smooth');
  page.aboutToDisappear();
  assert.deepEqual(f.writes.map(([, value]) => value), ['crisp', 'auto', 'native']);
  assert.equal(kept.size, 2);
  const next = desktopPage(kept);
  next.store.generation++;
  const restored = await openQuality(t, next.enter());
  assert.equal(restored.params.quality, 'auto');
  assert.equal(next.enter('h2').choices.quality, 'native');
  for (const key of ['account', 'pairing', 'server']) {
    const current = await openQuality(t, next.enter());
    const old = next.store[key];
    next.store[key] = 'other';
    current.viewer.setQuality('smooth');
    assert.deepEqual(current.sent(), []);
    const other = await openQuality(t, next.enter());
    assert.equal(Object.hasOwn(other.params, 'quality'), false, key);
    next.store[key] = old;
  }
  assert.deepEqual(next.writes, []);
});

test('quality is recovered when a cold start learns the pairing before reconnecting', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const f = desktopPage();
  const first = f.enter();
  first.choices.saveQuality('crisp');
  first.aboutToDisappear();
  f.store.host = undefined;
  const page = f.enter();
  assert.equal(page.choices.quality, undefined);
  let reopened;
  page.choices.reopen = () => { reopened = openQuality(t, page); };
  page.reconnect.stopped({ issue: 'offline' }, true);
  f.store.host = { name: 'Studio', signal: 'connected' };
  f.notify();
  t.mock.timers.tick(50);
  const live = await reopened;
  assert.equal(live.params.quality, 'crisp');
  live.viewer.setQuality('auto');
  assert.deepEqual(live.sent(), ['auto']);
  assert.deepEqual(f.writes.map(([, value]) => value), ['crisp', 'auto']);
  page.aboutToDisappear();
});

test('cold start rebinds quality once account and host scope settle, without allowing later account switches', async t => {
  // 1. Account resolves from loading to signedIn while viewer is already open.
  for (const order of ['accountThenScope', 'scopeWithAccount', 'hostReady']) {
    const kept = new Map();
    const f = desktopPage(kept);
    const seed = f.enter();
    seed.choices.saveQuality('crisp');
    seed.aboutToDisappear();
    f.writes.length = 0;

    let scopeAccount = '';
    f.store.account = '';
    f.store.overviewResolutionScope = function (id) {
      return this.host && this.pairing ? JSON.stringify([scopeAccount, this.generation, this.hostPairingKey(id)]) : '';
    };
    const page = f.enter();
    page.build = () => {};
    textOn(page); // establish initial @Watch baseline
    const live = await openQuality(t, page);
    assert.equal(Object.hasOwn(live.params, 'quality'), false, order);

    if (order === 'accountThenScope') {
      // Account storage prop updates before AppStore finishes updating overviewResolutionScope.
      f.store.account = 'a';
      page.accountState = { status: 'signedIn', reading: { account: { id: 'a' } } };
      textOn(page);
      scopeAccount = 'a';
      f.notify();
    } else if (order === 'scopeWithAccount') {
      f.store.account = 'a';
      scopeAccount = 'a';
      page.accountState = { status: 'signedIn', reading: { account: { id: 'a' } } };
      textOn(page);
    } else {
      f.store.account = 'a';
      scopeAccount = 'a';
      let hostReadyCalls = 0;
      const stageFixture = desktop({}, false);
      stageFixture.stage.onHostReady = () => { hostReadyCalls++; page.syncQuality(); };
      stageFixture.live({ sessionReady: true });
      stageFixture.live({ sessionReady: true });
      assert.equal(hostReadyCalls, 1);
    }

    assert.equal(page.choices.quality, 'crisp', order);
    live.viewer.setQuality('smooth');
    assert.deepEqual(live.sent(), ['smooth'], order);
    assert.deepEqual(f.writes.map(([, value]) => value), ['smooth'], order);

    // Once bound to a known account, switching accounts must still block further quality writes.
    f.store.account = 'other';
    scopeAccount = 'other';
    page.accountState = { status: 'signedIn', reading: { account: { id: 'other' } } };
    textOn(page);
    f.notify();
    live.viewer.setQuality('native');
    assert.deepEqual(live.sent(), ['smooth'], order);
    assert.deepEqual(f.writes.map(([, value]) => value), ['smooth'], order);
    page.aboutToDisappear();
  }

  // 2. A manual choice made before the account resolves stays intact after rebinding.
  const kept = new Map();
  const f = desktopPage(kept);
  const seed = f.enter();
  seed.choices.saveQuality('crisp');
  seed.aboutToDisappear();
  f.writes.length = 0;
  f.store.account = '';
  const page = f.enter();
  page.build = () => {};
  textOn(page);
  const live = await openQuality(t, page);
  live.viewer.setQuality('smooth');
  assert.deepEqual(live.sent(), ['smooth']);
  f.store.account = 'a';
  page.accountState = { status: 'signedIn', reading: { account: { id: 'a' } } };
  textOn(page);
  assert.equal(page.choices.quality, 'smooth');
  live.viewer.setQuality('native');
  assert.deepEqual(live.sent(), ['smooth', 'native']);
  assert.deepEqual(f.writes.map(([, value]) => value), ['native']);
  page.aboutToDisappear();
});

test('bad quality data, unavailable storage and unknown identity still allow a visit choice', async t => {
  for (const problem of ['invalid', 'storage', 'account', 'pairing']) {
    const kept = new Map();
    const f = desktopPage(kept);
    if (problem === 'storage') kept.get = kept.set = () => { throw new Error('unavailable'); };
    if (problem === 'invalid') kept.get = () => 'future';
    if (problem === 'account' || problem === 'pairing') f.store[problem] = '';
    const page = f.enter();
    const live = await openQuality(t, page);
    assert.equal(Object.hasOwn(live.params, 'quality'), false, problem);
    live.viewer.setQuality('smooth');
    assert.deepEqual(live.sent(), ['smooth']);
    live.viewer.close('paused');
    assert.equal((await openQuality(t, page)).params.quality, 'smooth');
    if (problem !== 'invalid') assert.equal(kept.size, 0);
  }
});

function visitSide(f) {
  const page = f.enter();
  Object.assign(page.choices, {
    screen: 2, listed: true, displayId: 12, view: corner, lastRoute: 'direct',
    lostId: 'previous', replaces: 'previous', viewOnly: true,
  });
  return page;
}

for (const seconds of [299, 300, 301]) {
  test('desktop return expires from exit at ' + seconds + ' seconds and cannot retain authority', t => {
    t.mock.timers.enable({ apis: ['Date'], now: 1000 });
    const f = desktopPage();
    const first = visitSide(f);
    first.choices.saveQuality('smooth');
    t.mock.timers.tick(600000);
    first.aboutToDisappear();
    t.mock.timers.tick(100000);
    const failed = f.enter();
    assert.deepEqual(failed.choices.view, corner);
    failed.aboutToDisappear(); // no draw, so do not extend the deadline
    t.mock.timers.tick((seconds - 100) * 1000);
    const next = f.enter().choices;
    assert.equal(next.listed, seconds < 300);
    assert.deepEqual([next.screen, next.displayId, next.view], seconds < 300 ?
      [2, 12, corner] : [undefined, undefined, undefined]);
    assert.equal(next.quality, 'smooth');
    assert.deepEqual([next.viewOnly, next.lostId, next.replaces, next.lastRoute], [false, '', undefined, undefined]);
    assert.equal(desktopPage().enter().choices.view, undefined, 'a new process starts fresh');
  });
}

test('desktop return ignores an older page that disappears after the next desktop opens', () => {
  const f = desktopPage();
  const earlier = visitSide(f);
  const next = f.enter('h2');
  Object.assign(next.choices, { screen: 1, displayId: 11, lastRoute: 'direct' });
  next.aboutToDisappear();
  earlier.aboutToDisappear();
  assert.equal(f.enter('h2').choices.screen, 1);
});

test('desktop return cannot cross an account, pairing or computer, even on the way back', () => {
  for (const change of ['account', 'pairing', 'host', 'unpair']) {
    const f = desktopPage();
    visitSide(f).aboutToDisappear();
    if (change === 'account') f.store.account = 'b';
    if (change === 'pairing') f.store.pairing = 'new';
    if (change === 'unpair') f.store.pairing = '';
    const other = f.enter(change === 'host' ? 'h2' : 'h1');
    assert.deepEqual([other.choices.screen, other.choices.view], [undefined, undefined]);
    other.aboutToDisappear();
    Object.assign(f.store, { account: 'a', pairing: 'pair' });
    assert.equal(f.enter().choices.view, undefined, change);
  }
});

test('a desktop without a binding wakes once on its own welcome and never after exit or a host ending', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const f = desktopPage();
  const page = f.enter();
  let opens = 0;
  page.choices.reopen = () => opens++;
  const lost = () => page.reconnect.stopped({ issue: 'offline' }, true);
  lost();
  t.mock.timers.tick(301000);
  f.store.host.signal = 'connected';
  f.notify('another');
  t.mock.timers.tick(1);
  assert.equal(opens, 0);
  f.notify();
  f.notify();
  t.mock.timers.tick(50);
  assert.equal(opens, 1);
  page.reconnect.pictureCame();
  f.notify();
  t.mock.timers.tick(2000);
  assert.equal(opens, 1);
  for (const issue of ['owner', 'permission', 'enable', 'install', 'unsupported']) {
    lost();
    page.reconnect.stopped({ issue }, true);
    f.notify();
    t.mock.timers.tick(2000);
    assert.equal(opens, 1, issue);
  }
  lost();
  f.notify();
  page.aboutToDisappear();
  t.mock.timers.tick(2000);
  assert.equal(opens, 1);
  assert.equal(f.listeners.size, 0);
});

test('an early welcome while the path is not ready keeps the original retry deadline', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const f = desktopPage();
  const page = f.enter();
  let opens = 0;
  page.choices.reopen = () => opens++;
  page.reconnect.stopped({ cut: true }, true);
  t.mock.timers.tick(1200);
  page.reconnect.sessionConnected();
  t.mock.timers.tick(299);
  f.store.host.signal = 'connected';
  t.mock.timers.tick(1);
  assert.equal(opens, 1);
  page.aboutToDisappear();
});

function lockedReturn(t) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const host = desktopPage();
  const page = host.enter();
  const { stage, starts } = desktop();
  page.choices.reopen = () => stage.reopen();
  stage.choices = page.choices;
  stage.reconnect = page.reconnect;
  stage.store = Object.assign(stage.store, host.store);
  stage.store.desktopConnection = () => host.store.hostOnline() ? { allowed: () => true, observe() {} } : undefined;
  const lock = locked => {
    page.security = stage.security = { locked, loaded: true };
    stage.checkVisibility();
    t.mock.timers.tick(0);
  };
  const notify = reason => {
    Object.assign(host.store.host, { signal: reason ? 'unreachable' : 'connected', connectionReason: reason });
    host.notify();
    t.mock.timers.tick(0);
  };
  t.after(() => { stage.aboutToDisappear(); page.aboutToDisappear(); });
  return { page, stage, starts, lock, notify };
}

for (const when of ['before lock', 'while locked', 'after unlock']) {
  for (const reason of ['update_host', 'update_client', 'invalid']) {
    test('unbound return stops on ' + reason + ' ' + when, t => {
      const { page, stage, lock, starts, notify } = lockedReturn(t);
      if (when === 'before lock') notify(reason);
      lock(true);
      if (when === 'while locked') notify(reason);
      lock(false);
      if (when === 'after unlock') notify(reason);
      t.mock.timers.tick(301000);
      notify();
      t.mock.timers.tick(5000);
      assert.deepEqual(starts, [false]);
      assert.equal(page.reconnecting, false);
      const copy = load('theme/SessionStrings.ets').sessionStrings('en');
      assert.equal(stage.statusText(), reason === 'update_host' ? copy.updateHost :
        reason === 'update_client' ? copy.updateClient : copy.unreachable + ' Studio');
    });
  }
}

test('unbound return survives stopping and a brief welcome during lock', t => {
  const { lock, starts, notify } = lockedReturn(t);
  notify('stopping');
  lock(true);
  notify();
  notify('offline');
  lock(false);
  t.mock.timers.tick(301000);
  assert.deepEqual(starts, [false]);
  notify();
  notify();
  t.mock.timers.tick(5000);
  assert.deepEqual(starts, [false, true]);
});

test('unlock obtains a new binding only in the foreground of the original account and pairing', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const change of ['none', 'account', 'pairing', 'removed', 'leave', 'owner']) {
    const f = returning();
    const { stage } = f;
    const { store } = desktopPage();
    stage.choices.scope = store.overviewResolutionScope('h1');
    stage.store.overviewResolutionScope = id => store.overviewResolutionScope(id);
    const allowed = () => true;
    stage.store.desktopConnection = () => ({ allowed, observe: () => () => {} });
    stage.reconnect.resume = () => stage.reopen();
    if (change === 'owner') f.ended('owner');
    f.show(false);
    stage.security.locked = true;
    f.show(true);
    t.mock.timers.tick(0);
    if (change === 'account' || change === 'pairing') store[change] = 'other';
    if (change === 'removed') store.pairing = '';
    if (change === 'leave') stage.leave();
    stage.inactive = true;
    stage.security.locked = false;
    f.show(true);
    t.mock.timers.tick(0);
    assert.deepEqual(f.starts, [false]);
    stage.inactive = false;
    stage.security.loaded = true;
    stage.security.authenticating = true;
    f.show(true);
    t.mock.timers.tick(0);
    assert.deepEqual(f.starts, [false]);
    stage.security.authenticating = false;
    f.show(true);
    f.connected();
    t.mock.timers.tick(0);
    assert.deepEqual(f.starts, change === 'none' ? [false, true] : [false], change);
    if (change === 'none') assert.equal(stage.choices.allowed, allowed);
    stage.aboutToDisappear();
  }
});

test('a declined node on reconnect shows the reason and Retry', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { stage, output } = desktop({}, false);
  stage.reconnect = new DesktopReconnect(assert.fail, assert.fail, active => { stage.reconnecting = active; }, () => 0);
  stage.reconnect.pictureCame();
  let retries = 0;
  stage.onRetry = () => { retries++; };
  output.update({ ...new DesktopViewState(), phase: 'stopped', issue: 'restricted',
    failure: new kit.DataLaneFailure('unreachable', { kind: 'unsupported' }, 'declined') });
  assert.match(textOn(stage), /You declined the sponsor route/);
  controls(stage).find(action => action.label === 'Retry').press();
  assert.equal(retries, 1);
});

test('a switch interrupted in the background cannot resume on a different route', t => {
  const f = returning(t, false);
  f.stage.choices.lastRoute = 'rdRelay';
  f.stage.viewer.close = issue => f.output.update({
    ...new DesktopViewState(), phase: 'stopped', issue, previousNode: { id: 'old' },
  });
  f.allowed = true;
  f.show(false);
  f.show(true);
  t.mock.timers.tick(0);
  assert.equal(f.resumes, 0, 'a failed switch must wait for a decision');
  assert.equal(f.stage.info.previousNode.id, 'old');
});

test('the foreground watch can run before the node store is in the foreground', t => {
  const f = returning(t);
  const old = f.stage.video;
  f.show(false);
  f.show(false);
  f.show(true);
  assert.equal(f.resumes, 0);
  f.allowed = true;
  t.mock.timers.tick(0);
  assert.equal(f.resumes, 1, 'resume after the store enters the foreground');
  assert.notEqual(f.stage.video, old);
  f.connected();
  f.show(true);
  t.mock.timers.tick(0);
  assert.equal(f.resumes, 1);
});

test('a later session change can resume a paused desktop once it is allowed', t => {
  const f = returning(t);
  f.show(false);
  f.show(true);
  t.mock.timers.tick(10);
  assert.equal(f.resumes, 0);
  f.allowed = true;
  f.connected();
  t.mock.timers.tick(0);
  assert.equal(f.resumes, 1, 'retry when permission becomes available');
});

test('a background interruption before the first frame redials immediately without claiming a picture', t => {
  const f = returning(t, false);
  f.show(false);
  f.allowed = true;
  f.stage.inactive = true;
  f.show(true);
  t.mock.timers.tick(0);
  assert.deepEqual(f.starts, [false]);
  f.stage.inactive = false;
  f.show(true);
  t.mock.timers.tick(0);
  assert.deepEqual(f.starts, [false, true], 'redial the interrupted first open');
  assert.equal(f.resumes, 0);
  assert.equal(f.stage.info.phase, 'checking');
});

test('denial, lock, leaving and unmounting cancel automatic foreground recovery', t => {
  const f = returning(t);
  f.ended('permission');
  f.show(false);
  f.allowed = true;
  f.show(true);
  t.mock.timers.tick(0);
  assert.equal(f.resumes, 0);
  for (const finish of ['lock', 'leave', 'aboutToDisappear']) {
    const f = returning();
    f.show(false);
    f.allowed = false;
    f.show(true);
    if (finish === 'lock') {
      f.stage.security.locked = true;
      f.show(true);
      f.stage.security.locked = false;
    } else f.stage[finish]();
    f.allowed = true;
    f.connected();
    t.mock.timers.tick(0);
    assert.equal(f.resumes, 0);
  }
});

test('the desktop only writes plain text and waits for the system pasteboard result', async () => {
  const writes = [], notices = [];
  const pending = Promise.withResolvers();
  const f = desktop({}, true, {
    pasteboard: {
      MIMETYPE_TEXT_PLAIN: 'text/plain',
      createData: (type, text) => ({ type, text }),
      getSystemPasteboard: () => ({ setData(data) { writes.push(data); return pending.promise; } }),
    },
    showAppToast: message => notices.push(message),
  });
  const result = f.output.writeClipboard('from desktop');
  pending.reject(new Error('unavailable'));
  await assert.rejects(result, /unavailable/);
  assert.deepEqual(writes, [{ type: 'text/plain', text: 'from desktop' }]);
  f.output.clipboardNotice('writeFailed');
  f.stage.language = 'zh-CN';
  f.output.clipboardNotice('tooLong');
  assert.match(notices[0], /clipboard/i);
  assert.match(notices[1], /太长|过长/);
});

function switching(route = 'rdRelay', system = {}) {
  const old = { id: 'a', name: 'North', names: {}, ordinary: 'n', pin: 'p' };
  const next = { id: 'b', name: 'South', names: {}, ordinary: 's', pin: 'q' };
  const notices = [], starts = [], saved = [];
  const relayRegions = {
    nodes: [next, old],
    desktopNodes() { return this.nodes; },
    async refreshDesktopNodes() {},
    preference: { kind: 'auto' },
    setPreference(choice) { saved.push(choice); this.preference = choice; },
    rttForOrigin(origin) { return origin === 'n' ? 52 : null; },
    async confirmDesktopSwitch(node, allowed, ask) {
      if (allowed() && await ask() && allowed()) return { node, authorization: {} };
    },
  };
  const f = desktop({}, true, { ...system, relayRegions, showAppToast: text => notices.push(text) });
  const stage = f.stage;
  stage.store.desktopReachable = () => true;
  stage.store.hostConnectionGeneration = () => 1;
  stage.viewer.allowsNodes = () => true;
  stage.viewer.switchNode = (target, save, sameSession) => { starts.push({ target, save, sameSession }); return true; };
  stage.choices.node = route === 'rdRelay' ? old : undefined;
  stage.regions = { relayOn: true, officialOnly: false, rdNodes: relayRegions.nodes, preference: 'auto' };
  stage.onRetry = user => { assert.equal(user, false); };
  f.live({ route });
  f.see().controls.onPanel();
  const { RemoteDesktopPanel } = load('components/RemoteDesktopPanel.ets', {
    ...parts, ...load('yuyu/RemoteDesktopStrings.ets'),
  });
  const panel = open(RemoteDesktopPanel, f.see().panel);
  const press = (page, label) => {
    const action = controls(page).find(item => item.label.includes(label));
    assert.ok(action, 'missing action ' + label);
    action.press();
  };
  return { ...f, old, next, relayRegions, saved, starts, notices, panel, press };
}

test('the voice tile is only available on a supported, live, controlled picture', () => {
  const { panel, live, see, stage } = switching();
  assert.match(textOn(panel), /Voice input/);
  stage.language = 'zh-CN';
  Object.assign(panel, see().panel);
  assert.match(textOn(panel), /说话/);
  for (const next of [{ control: false }, { phase: 'opening' }, { askingHost: true }, { screenLocked: true }]) {
    live(next);
    Object.assign(panel, see().panel);
    assert.doesNotMatch(textOn(panel), /说话/);
  }
  assert.doesNotMatch(textOn(switching('direct', { supportsVoiceInput: () => false }).panel), /Voice input/);
});

test('view-only and locked pictures allow switching nodes without enabling voice input', async () => {
  for (const state of [{ control: false }, { screenLocked: true }]) {
    const { live, see, panel, press, stage, starts, next } = switching();
    live({ route: 'rdRelay', ...state });
    Object.assign(panel, see().panel);
    assert.doesNotMatch(textOn(panel), /Voice input/);
    press(panel, 'Switch node');
    press(panel, 'South');
    press(stage, 'Use node');
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(starts[0].target.node, next);
  }
});

async function dictating(t, { cloud = false, offline = true, pause } = {}) {
  const backSteps = new BackSteps();
  const events = [], heard = [], writes = [], logs = [], engines = [];
  const storage = { foreground: true, inactive: false, security: { locked: false }, cloud };
  const watchers = new Set();
  const accountWatchers = new Set();
  const voiceVault = {
    revision: 1, load: () => ({ selected: storage.cloud }),
    watch(stop) { watchers.add(stop); return () => watchers.delete(stop); },
    watchAccount(stop) { accountWatchers.add(stop); return () => accountWatchers.delete(stop); },
    switchCompany() { accountWatchers.forEach(stop => stop(kit.newSessionDraftKey('inst_a', 'alice'))); },
    invalidate() { this.revision++; watchers.forEach(stop => stop()); storage.cloud = false; },
  };
  class Engine {
    start(listener) { engines.push(this.constructor.name); heard.push(listener); listener.started(); }
    finish() { events.push('finish'); }
    cancel() { events.push('cancel'); }
    shutdown() { events.push('shutdown'); }
  }
  class Volcengine extends Engine {}
  class System extends Engine {}
  let callChanged;
  const system = {
    backSteps, VoiceInputController, voiceText, voiceFailure, supportsVoiceInput: () => offline,
    holdDesktopPlayback: () => ({ ready: Promise.resolve(), release() {} }),
    VOLCENGINE_SELECTED: 'cloud', voiceVault, VolcengineVoiceInput: Volcengine,
    emptySecuritySnapshot: () => ({ locked: false }), requestMicrophone: async () => true,
    HOST_FOREGROUND_KEY: 'foreground', APP_INACTIVE_PRIVACY_KEY: 'inactive', SECURITY_LOCK_STATE_KEY: 'security',
    AppStorage: { get: key => storage[key] },
    commonEventManager: { Support: {}, createSubscriberSync: () => ({}), subscribe() {}, unsubscribe() {} },
    canIUse: () => true, call: { TelCallState: { TEL_CALL_STATE_IDLE: 0 }, hasCallSync: () => false },
    observer: {
      on(name, cb) { assert.equal(name, 'callStateChangeEx'); callChanged = cb; },
      off(name, cb) { assert.equal(cb, callChanged); callChanged = undefined; },
    },
    hilog: { info: (...args) => logs.push(args) },
    showAppToast: message => f.notices.push(message),
    createVoiceEngine: async () => new System(),
  };
  const f = switching('rdRelay', { ...system, ...load('components/VoiceRecordingBar.ets', system) });
  const { stage, press, panel } = f;
  if (pause) stage.viewer.voiceActive = active => {
    events.push(active ? 'quiet' : 'resume');
    if (active) return pause.promise;
  };
  stage.cloudVoice = cloud;
  Object.assign(panel, f.see().panel);
  stage.getUIContext = () => ({ getHostContext: () => ({}) });
  stage.viewer.sendLiteralText = async (text, current) => {
    assert.equal(current(), true);
    writes.push(text);
    return f.write ?? true;
  };
  const settle = () => new Promise(resolve => setImmediate(resolve));
  const preview = () => {
    heard.at(-1).result('private words', cloud);
    heard.at(-1).complete();
    assert.match(textOn(stage), /Preview before sending to computer/);
  };
  t.after(() => {
    stage.aboutToDisappear();
    assert.doesNotMatch(JSON.stringify([logs, f.notices, stage.info]), /private words/);
    assert.equal(callChanged, undefined);
    assert.equal(watchers.size, 0);
    assert.equal(accountWatchers.size, 0);
    assert.equal(backSteps.back(), false);
  });
  press(panel, 'Voice input');
  textOn(stage);
  if (pause) {
    await settle();
    assert.deepEqual(heard, []);
    assert.deepEqual(events, ['quiet']);
    pause.resolve();
    await settle();
    textOn(stage);
  }
  await settle();
  assert.equal(heard.length, 1);
  assert.deepEqual(engines, [cloud ? 'Volcengine' : 'System']);
  return Object.assign(f, { events, heard, writes, preview, settle, backSteps, ring: () => callChanged(1),
    voiceVault, engines, storage });
}

test('desktop voice input waits for silence and resumes sound when the recording reaches preview', async t => {
  const f = await dictating(t, { pause: Promise.withResolvers() });
  f.preview();
  assert.deepEqual(f.events.slice(-2), ['shutdown', 'resume']);
});

test('desktop dictation uses the selected cloud engine even without offline recognition', async t => {
  const f = await dictating(t, { cloud: true, offline: false });
  f.heard[0].result('first guess', true);
  f.preview();
  assert.equal(f.stage.preview, 'private words');
  assert.deepEqual(f.writes, []);
});

test('a company switch closes desktop dictation or its unsent preview with one warning and no write', async t => {
  for (const phase of ['recording', 'preview', 'cancelled']) {
    const f = await dictating(t);
    if (phase === 'recording') f.heard[0].result('partial');
    else f.preview();
    if (phase === 'cancelled') f.stage.closeVoice();
    f.voiceVault.switchCompany();
    f.voiceVault.invalidate();
    assert.equal(f.stage.voiceStep, 0);
    assert.equal(f.stage.preview, null);
    assert.deepEqual(f.notices, phase === 'cancelled' ? [] : [voiceText('en').interrupted]);
    assert.deepEqual(f.writes, []);
  }
});

test('switching recognition or revoking the grant stops desktop dictation and discards previews', async t => {
  for (const cloud of [false, true]) {
    for (const revoke of [false, true]) {
      const f = await dictating(t, { cloud });
      const g = await dictating(t, { cloud });
      f.heard[0].result('partial');
      g.preview();
      const send = controls(g.stage).find(item => item.label === 'Send').press;
      for (const page of [f, g]) {
        if (revoke) page.voiceVault.invalidate();
        else {
          page.storage.cloud = page.stage.cloudVoice = !cloud;
          textOn(page.stage);
        }
      }
      assert.deepEqual(f.events, ['cancel', 'shutdown']);
      f.heard[0].complete();
      send();
      assert.equal(f.stage.voiceStep, 0);
      assert.equal(g.stage.voiceStep, 0);
      assert.deepEqual([...f.writes, ...g.writes], []);
    }
  }
});

test('a desktop cloud error stays visible with retry, with or without partial words', async t => {
  const f = await dictating(t, { cloud: true });
  f.heard[0].failed('quota');
  assert.match(textOn(f.stage), /Volcengine quota/);
  assert.ok(!controls(f.stage).some(item => item.label === 'Send'));
  f.press(f.stage, 'Retry');
  assert.doesNotMatch(textOn(f.stage), /Volcengine quota/);
  await f.settle();
  assert.deepEqual(f.engines, ['Volcengine', 'Volcengine']);
  f.heard[1].result('private words', true);
  f.heard[1].failed('network');
  assert.match(textOn(f.stage), /reach Volcengine/);
  assert.equal(f.stage.preview, 'private words');
  assert.equal(all(f.stage, 'TextArea').length, 1);
  assert.deepEqual(f.writes, []);
  f.press(f.stage, 'Cancel');
  assert.equal(f.stage.voiceStep, 0);
});

test('unavailable cloud credentials allow retry without silently starting system recognition', async t => {
  const f = await dictating(t, { cloud: true });
  f.preview();
  const load = f.voiceVault.load;
  for (const unavailable of [() => { throw new Error('locked'); }, () => null]) {
    f.voiceVault.load = unavailable;
    f.press(f.stage, 'Retry');
    textOn(f.stage);
    assert.match(textOn(f.stage), /read voice credentials/);
    assert.deepEqual(f.engines, ['Volcengine']);
    assert.equal(f.stage.preview, null);
  }
  f.voiceVault.load = load;
  f.press(f.stage, 'Retry');
  textOn(f.stage);
  await f.settle();
  assert.deepEqual(f.engines, ['Volcengine', 'Volcengine']);
  assert.deepEqual(f.writes, []);
});

test('recording, editing and retry are local, and a double tap sends just the reviewed text', async t => {
  const { stage, press, see, preview, writes, settle, heard, events, sent } = await dictating(t);
  assert.equal(see().canvas.canControl, false);
  press(stage, 'Done');
  preview();
  assert.deepEqual(events, ['finish', 'shutdown']);
  press(stage, 'Retry');
  textOn(stage);
  await settle();
  assert.equal(heard.length, 2);
  preview();
  const edit = all(stage, 'TextArea')[0].onChange[0];
  edit('   ');
  assert.ok(!controls(stage).some(item => item.label === 'Send'));
  edit('  x\n字  ');
  assert.deepEqual([...sent, ...writes], []);
  const send = controls(stage).find(item => item.label === 'Send').press;
  send();
  send();
  await settle();
  assert.deepEqual(writes, ['x\n字']);
  assert.equal(all(stage, 'TextArea').length, 0);
  assert.equal(see().canvas.canControl, true);
});

test('an unconfirmed write leaves the preview editable and never retries by itself', async t => {
  const f = await dictating(t);
  f.preview();
  f.write = false;
  f.press(f.stage, 'Send');
  await f.settle();
  assert.match(textOn(f.stage), /Check the computer/);
  assert.equal(all(f.stage, 'TextArea').length, 1);
  f.stage.language = 'zh';
  assert.match(textOn(f.stage), /请先查看电脑/);
  f.press(f.stage, '取消');
  assert.equal(all(f.stage, 'TextArea').length, 0);
  assert.deepEqual(f.writes, ['private words']);
});

test('a replaced host, session, viewer or revoked account cannot accept a preview before redraw', async t => {
  for (const change of [s => { s.viewer = { ...s.viewer, close() {} }; }, s => { s.choices.allowed = () => false; },
    s => { s.hostId = 'h2'; }, s => { s.store.hostConnectionGeneration = () => 2; }]) {
    const f = await dictating(t);
    f.preview();
    const send = controls(f.stage).find(item => item.label === 'Send').press;
    change(f.stage);
    await send();
    assert.equal(f.stage.voiceStep, 0);
    assert.deepEqual(f.writes, []);
  }
});

test('a late write cannot close a new recording or revive its old send button', async t => {
  const f = await dictating(t);
  f.preview();
  const gate = Promise.withResolvers();
  f.write = gate.promise;
  const send = controls(f.stage).find(item => item.label === 'Send').press;
  send();
  assert.ok(!controls(f.stage).some(item => ['Retry', 'Send'].includes(item.label)));
  f.backSteps.back();
  f.see().controls.onPanel();
  f.see().panel.onVoice();
  textOn(f.stage);
  await f.settle();
  f.preview();
  gate.resolve(true);
  await f.settle();
  send();
  assert.deepEqual(f.writes, ['private words']);
  assert.equal(all(f.stage, 'TextArea').length, 1);
});

for (const [name, interrupt] of [
  ['control loss', f => f.live({ route: 'rdRelay', control: false })],
  ['computer lock', f => f.live({ route: 'rdRelay', screenLocked: true })],
  ['permission loss', f => f.ended('permission')],
  ['display switch', f => f.live({ route: 'rdRelay', screen: 1 })],
  ['opening controls', f => f.see().controls.onPanel()],
  ['opening controls from latency', f => {
    f.live({ route: 'rdRelay', rtt: 45 });
    f.press(f.stage, '45 ms');
  }],
  ['node switch', f => f.stage.selectNode(f.next)],
  ['reconnect', f => { f.stop(); f.stage.reopen(); f.live({ route: 'rdRelay' }); }],
  ['other host', f => { f.stage.hostId = 'h2'; textOn(f.stage); }],
  ['call', f => f.ring()],
  ['cover', f => f.backSteps.notifyCover()],
  ['app lock', f => { f.stage.security.locked = true; f.stage.checkVisibility(); }],
  ['background', f => { f.stage.foreground = false; f.stage.checkVisibility(); }],
  ['back', f => assert.equal(f.backSteps.back(), true)],
  ['leave', f => f.stage.aboutToDisappear()],
]) {
  for (const cloud of [false, true]) {
    test(name + ' stops ' + (cloud ? 'cloud' : 'system') + ' capture and invalidates late words and send', async t => {
      const f = await dictating(t, { cloud });
      const g = await dictating(t, { cloud });
      f.heard[0].result('partial');
      g.preview();
      const send = controls(g.stage).find(item => item.label === 'Send').press;
      interrupt(f);
      interrupt(g);
      assert.deepEqual(f.events, ['cancel', 'shutdown']);
      f.heard[0].complete();
      send();
      assert.deepEqual([...f.sent, ...g.sent, ...f.writes, ...g.writes], []);
      assert.equal(f.stage.voiceStep, 0);
      assert.equal(g.stage.voiceStep, 0);
    });
  }
}

test('switching, failure and return leave no voice overlay or back step', async t => {
  const { stage, preview, backSteps, panel, press, next, old, output, writes, settle } = await dictating(t);
  preview();
  const send = controls(stage).find(item => item.label === 'Send').press;
  const check = expected => {
    panel.onVoice();
    send();
    assert.match(textOn(stage), expected);
    assert.equal(stage.voiceStep, 0);
    assert.equal(backSteps.back(), false);
    assert.deepEqual(writes, []);
  };
  const pending = stage.selectNode(next);
  check(/Use South for Remote Desktop/);
  press(stage, 'Use node');
  await pending;
  output.update({ ...new DesktopViewState(), phase: 'opening' });
  check(/Connecting/);
  output.update({ ...new DesktopViewState(), phase: 'stopped', issue: 'timeout', previousNode: old });
  check(/Return to North/);
  press(stage, 'Return to North');
  check(/Use North for Remote Desktop/);
  press(stage, 'Cancel');
  await settle();
  check(/Return to North/);
});

test('the voice card leaves the toolbar and safe edges clear with and without a keyboard', async t => {
  const { stage, preview } = await dictating(t);
  preview();
  for (const [width, height, side] of [[320, 640, 0], [844, 390, 38], [1024, 768, 0]]) {
    for (const areaHeight of [height, height - 220]) {
      Object.assign(stage, { windowWidth: width, areaWidth: width, windowHeight: height, areaHeight, side, bottom: 24 });
      stage.arrange();
      const card = all(stage, 'Scroll').find(node => node.markAnchor);
      const { x, y } = card.position[0];
      const w = card.width[0], h = card.constraintSize[0].maxHeight;
      assert.ok(w <= 480 && x >= side && x + w <= width - side && y <= areaHeight && y >= h);
      assert.ok(!layout.overlaps({ x, y: y - h, width: w, height: h }, stage.plan.bar));
    }
  }
});

test('the node tile lists ranked nodes, latency and the actual route and follows eligibility', () => {
  const { stage, panel, see, relayRegions, press } = switching();
  press(panel, 'Switch node');
  assert.match(textOn(panel), /Automatic.*South.*—.*North.*52 ms · In use/s);
  stage.language = 'zh-CN';
  stage.choices.node = relayRegions.nodes[0];
  Object.assign(panel, see().panel);
  assert.match(textOn(panel), /切换节点.*自动.*South.*— · 使用中.*North.*52 ms/s);
  for (const settings of [{ officialOnly: true }, { relayOn: false }, { rdNodes: [] }]) {
    const original = stage.regions;
    stage.regions = { ...original, ...settings };
    Object.assign(panel, see().panel);
    assert.doesNotMatch(textOn(panel), /切换节点|South/);
    stage.regions = original;
  }
  stage.viewer.allowsNodes = () => false;
  Object.assign(panel, see().panel);
  assert.doesNotMatch(textOn(panel), /切换节点|South/);
});

test('direct and P2P pictures keep running when choosing a preference', () => {
  for (const route of ['direct', 'p2p']) {
    const { panel, press, notices, saved, starts, stage } = switching(route);
    press(panel, 'Switch node');
    press(panel, 'South');
    assert.deepEqual(saved, [{ kind: 'official', id: 'b' }]);
    assert.deepEqual(notices, ['Connected directly. No node is needed.']);
    assert.deepEqual(starts, []);
    assert.equal(stage.info.phase, 'live');
  }
});

test('a direct picture refreshes node grants on opening controls and rejects a stale row', () => {
  const { stage, relayRegions, panel, press, see, saved } = switching('direct');
  let refreshes = 0;
  relayRegions.refreshDesktopNodes = async () => { refreshes++; };
  relayRegions.nodes = [];
  press(panel, 'Switch node');
  press(panel, 'South');
  assert.deepEqual(saved, []);
  assert.equal(stage.info.phase, 'live');
  see().controls.onPanel();
  assert.equal(refreshes, 1, 'a fast direct connection may never have requested a grant');
  assert.deepEqual(see().panel.nodes, []);
});

test('foreground refreshes the previous node before offering a switch back', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const renewed of [true, false]) {
    const { stage, relayRegions, output, old, next, starts, press, saved } = switching();
    const requests = [];
    const wait = Promise.withResolvers();
    relayRegions.refreshDesktopNodes = async previous => {
      requests.push(previous);
      await wait.promise;
      relayRegions.nodes = renewed ? [old, next] : [{ ...old, pin: 'changed' }, next];
    };
    stage.viewer.close = issue => output.update({
      ...new DesktopViewState(), phase: 'stopped', issue, previousNode: old,
    });
    stage.foreground = false;
    stage.checkVisibility();
    relayRegions.nodes = [];
    stage.foreground = true;
    stage.checkVisibility();
    assert.deepEqual(requests, [], 'wait for the store to return to the foreground');
    t.mock.timers.tick(0);
    assert.deepEqual(requests, [old], 'refresh the interrupted desktop without dialing');
    assert.doesNotMatch(textOn(stage), /Return to/);
    wait.resolve();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(starts, []);
    if (renewed) {
      press(stage, 'Return to North');
      assert.deepEqual(starts, []);
      press(stage, 'Use node');
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(starts[0].target.node.id, old.id);
      assert.deepEqual(saved, []);
    } else assert.doesNotMatch(textOn(stage), /Return to/);
  }
});

test('a switch keeps the old picture until consent and return does not overwrite the preference', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { stage, panel, press, saved, starts, old, next, ended } = switching();
  press(panel, 'Switch node');
  press(panel, 'Automatic');
  assert.match(textOn(stage), /Use South for Remote Desktop/);
  assert.equal(stage.canSendInput(), false, 'the consent prompt blocks input to the old picture');
  assert.deepEqual(starts, []);
  assert.equal(stage.info.phase, 'live');
  press(stage, 'Cancel');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(stage.info.phase, 'live');
  assert.deepEqual(starts, []);
  assert.equal(stage.canSendInput(), true);
  const switchNow = stage.selectNode(next);
  press(stage, 'Use node');
  await switchNow;
  assert.equal(starts[0].target.node.id, 'b');
  assert.deepEqual(saved, []);
  ended('timeout');
  stage.info.previousNode = old;
  assert.match(textOn(stage), /Couldn’t switch nodes\./);
  press(stage, 'Return to North');
  assert.equal(starts.length, 1);
  press(stage, 'Use node');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(starts[1].target.node.id, 'a');
  starts[1].save();
  assert.deepEqual(saved, []);
});

test('shared failure details omit routes without a diagnosis', () => {
  const failure = new kit.DataLaneFailure(undefined, undefined, 'busy', 'South');
  const lines = computerLiveDiagnosticsLines(failure, 'en');
  assert.equal(lines.length, 1);
  assert.match(lines[0], /South is at capacity/);
});

test('a busy switch shows only the node failure and the way back', () => {
  const { stage, old, output } = switching();
  const failure = new kit.DataLaneFailure('cellular', { kind: 'unsupported' }, 'busy', 'South');
  const stopped = { ...new DesktopViewState(), phase: 'stopped', issue: 'restricted', failure };
  output.update({ ...stopped, previousNode: old });
  const page = textOn(stage);
  assert.match(page, /South has no video bandwidth/);
  assert.match(page, /Return to North/);
  assert.doesNotMatch(page, /cellular|Peer to peer|Update|same Wi-Fi|Direct/);
  stage.language = 'zh-CN';
  assert.match(textOn(stage), /South 的画面带宽已满/);
  assert.doesNotMatch(textOn(stage), /蜂窝|更新电脑|同一无线局域网/);
  stage.language = 'en';
  output.update(stopped);
  assert.match(textOn(stage), /cellular.*Peer to peer.*South has no video bandwidth/s);
});

test('a new computer session invalidates both the switch and return prompts', async () => {
  for (const returning of [true, false]) {
    const { stage, next, old, starts, saved, press, ended } = switching();
    let generation = 1;
    stage.store.hostConnectionGeneration = id => {
      assert.equal(id, 'h1');
      return generation;
    };
    if (returning) {
      ended('restricted');
      stage.info.previousNode = old;
    }
    const choose = () => stage.selectNode(returning ? old : next, returning);
    const pending = choose();
    generation++;
    press(stage, 'Use node');
    await pending;
    assert.equal(starts.length, 0, 'a previous session cannot approve this connection');
    assert.deepEqual(saved, []);
    const fresh = choose();
    assert.match(textOn(stage), /Use (North|South) for Remote Desktop/);
    press(stage, 'Use node');
    await fresh;
    assert.equal(starts.length, 1);
    assert.equal(starts[0].sameSession(), true);
    generation++;
    assert.equal(starts[0].sameSession(), false);
  }
});

test('the same node saves immediately and withdrawal during a switch leaves the old picture', async () => {
  const { stage, next, old, starts, saved, relayRegions, press, notices } = switching();
  await stage.selectNode(old);
  assert.deepEqual(saved, [{ kind: 'official', id: 'a' }]);
  const pending = stage.selectNode(next);
  relayRegions.nodes = [old];
  press(stage, 'Use node');
  await pending;
  assert.equal(stage.info.phase, 'live');
  assert.deepEqual(starts, []);
  assert.deepEqual(notices, ['Couldn’t switch nodes.']);
  assert.equal(saved.length, 1);
  await stage.selectNode();
  assert.deepEqual(saved.at(-1), { kind: 'auto' });
});

test('a late answer or frame never changes a newer choice', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { stage, next, notices, starts, saved, relayRegions, press } = switching();
  const prompt = stage.selectNode(next);
  t.mock.timers.tick(120000);
  await prompt;
  assert.deepEqual(starts, []);
  assert.deepEqual(notices, ['Couldn’t switch nodes.']);
  const again = stage.selectNode(next);
  press(stage, 'Use node');
  await again;
  relayRegions.preference = { kind: 'official', id: 'a' };
  starts[0].save();
  assert.deepEqual(saved, []);
});

function pastePanel(images = false) {
  const pastes = [], notices = [];
  const phone = { reads: 0, shareOption: 2, text: 'one\ntwo' };
  const system = {
    PasteButtonOnClickResult: { SUCCESS: 1 },
    KeyType: { Down: 0, Up: 1 },
    pasteboard: {
      MIMETYPE_TEXT_PLAIN: 'text/plain',
      ShareOption: { INAPP: 0, LOCALDEVICE: 1, CROSSDEVICE: 2 },
      getSystemPasteboard: () => ({
        getChangeCount: () => 12,
        async getData() {
          phone.reads++;
          if (phone.blocked) throw new Error('unavailable');
          return {
            hasType: type => type === 'text/plain' && !!phone.text,
            getPrimaryText: () => phone.text, getRecordCount: () => 0,
            getProperty: () => ({ shareOption: phone.shareOption }),
          };
        },
      }),
    },
    showAppToast: message => notices.push(message),
  };
  Object.assign(system, load('state/DesktopPasteboard.ets', {
    ...system, readDesktopImage: async (_, active) => active() ? 'sample' : undefined,
  }));
  const f = desktop({}, true, system);
  if (images) f.live({ canPasteImage: true });
  f.stage.viewer.paste = (platform, read) => pastes.push({ platform, held: read(() => true) });
  const { RemoteDesktopPanel } = load('components/RemoteDesktopPanel.ets', {
    ...parts, ...system, ...load('yuyu/RemoteDesktopStrings.ets'),
  });
  f.see().controls.onPanel();
  const panel = open(RemoteDesktopPanel, f.see().panel);
  const tap = result => all(panel, 'PasteButton')[0].onClick[0]({}, result);
  return { f, panel, phone, pastes, notices, tap };
}

test('system paste prefers text, respects the private scope and defers reading the photo', async () => {
  const { panel, phone, pastes } = pastePanel(true);
  const buttons = all(panel, 'PasteButton');
  assert.equal(buttons.length, 2);
  for (const button of buttons) {
    button.onClick[0]({}, 0);
    assert.equal(phone.reads, pastes.length);
    button.onClick[0]({}, 1);
    assert.deepEqual(await pastes.at(-1).held, { text: phone.text, shareable: true });
    phone.text = '';
    button.onClick[0]({}, 1);
    const image = await pastes.at(-1).held;
    assert.equal(image.change, 12);
    assert.equal(await image.image(() => true), 'sample');
    phone.shareOption = 1;
    button.onClick[0]({}, 1);
    assert.deepEqual(await pastes.at(-1).held, { text: '', shareable: false, notice: 'localOnly' });
    phone.shareOption = 2;
    phone.text = 'next';
  }
});

test('external Ctrl or Command V starts one paste per press and reports a missing grant to the viewer', async () => {
  const { f, phone, pastes } = pastePanel(true);
  const pasteKey = f.see().canvas.onPasteKey;
  phone.text = '';
  for (const meta of [0, 1]) {
    const down = { keyCode: 2038, type: 0, metaKey: meta, getModifierKeyState: ([key]) => !meta && key === 'Ctrl' };
    const count = phone.reads;
    assert.equal(pasteKey(down), true);
    assert.equal(pasteKey(down), true);
    assert.equal(pasteKey({ ...down, type: 1 }), true);
    assert.equal(phone.reads, count + 1);
    const data = await pastes.at(-1).held;
    if (!meta) assert.equal(data.change, 12);
    else assert.equal(data.keyboardDenied, true);
    phone.blocked = true;
  }
  f.live({ canPasteImage: false });
  assert.equal(pasteKey({ keyCode: 2038, type: 0, metaKey: 1 }), false);
});

test('the desktop transfer toast cancels only the current image and clears on completion', () => {
  const shown = [], cleared = [];
  const f = desktop({}, true, {
    voiceText, showAppToast(...args) { return shown.push(args); },
    dismissAppToast(id) { cleared.push(id); },
  });
  let cancelled = 0;
  f.stage.viewer.cancelImage = () => cancelled++;
  f.live({ imagePercent: 37 });
  assert.equal(shown[0][0], 'Transferring image · 37%');
  shown[0][2]();
  assert.equal(cancelled, 1);
  f.live();
  assert.deepEqual(cleared, [1]);
  f.stage.language = 'zh-CN';
  f.live({ imagePercent: 72 });
  assert.equal(shown[1][0], '正在送图片 · 72%');
  f.stage.aboutToDisappear();
  assert.deepEqual(cleared, [1, 2]);
});

test('only an authorized PasteButton tap reads text and passes the device sharing policy to the viewer', async () => {
  const { f, panel, phone, pastes, tap } = pastePanel();
  textOn(panel);
  tap(0);
  assert.equal(phone.reads, 0);
  for (const option of [2, 1, 0, undefined]) {
    phone.shareOption = option;
    tap(1);
    assert.equal(pastes.length, phone.reads);
    const paste = pastes.at(-1);
    assert.equal(paste.platform, 'darwin');
    assert.deepEqual(await paste.held, { text: 'one\ntwo', shareable: option === 2 });
  }
  assert.equal(phone.reads, 4);
  assert.deepEqual(f.sent, []);
  f.live({ control: false });
  tap(1);
  assert.equal(phone.reads, 4);
});

test('an empty, failed or dismissed paste never hands text to the desktop', async () => {
  const { panel, phone, pastes, notices, tap } = pastePanel();
  phone.text = '';
  tap(1);
  assert.equal(pastes.length, 1);
  assert.equal(await pastes[0].held, undefined);
  phone.blocked = true;
  tap(1);
  assert.equal(await pastes[1].held, undefined);
  assert.equal(notices.length, 2);
  phone.blocked = false;
  phone.text = 'late';
  tap(1);
  panel.aboutToDisappear();
  assert.equal(await pastes[2].held, undefined);
});

test('local-only paste notice uses localized copy in English and Chinese', () => {
  const notices = [];
  const f = desktop({}, true, { showAppToast: message => notices.push(message) });
  f.live({ canPasteImage: true });
  f.output.clipboardNotice('localOnly');
  f.output.clipboardNotice('readFailed');
  f.stage.language = 'zh-CN';
  f.output.clipboardNotice('localOnly');
  f.output.clipboardNotice('readFailed');
  const { desktopControlsStrings } = load('yuyu/RemoteDesktopStrings.ets');
  assert.equal(desktopControlsStrings('zh-CN').pasteLocalOnly, '这段内容只能在手机上用，没粘过去');
  assert.deepEqual(notices, [
    desktopControlsStrings('en').pasteLocalOnly,
    desktopControlsStrings('en').pasteUnavailable,
    desktopControlsStrings('zh-CN').pasteLocalOnly,
    desktopControlsStrings('zh-CN').pasteUnavailable,
  ]);
});

test('input-dropped paste notice uses localized copy in English and Chinese', () => {
  const notices = [];
  const f = desktop({}, true, { showAppToast: message => notices.push(message) });
  f.output.clipboardNotice('inputDropped');
  f.stage.language = 'zh-CN';
  f.output.clipboardNotice('inputDropped');
  const { desktopControlsStrings } = load('yuyu/RemoteDesktopStrings.ets');
  assert.equal(desktopControlsStrings('zh-CN').pasteInputDropped, '刚才的操作没发出去');
  assert.equal(desktopControlsStrings('en').pasteInputDropped, 'Some recent input wasn’t sent.');
  assert.deepEqual(notices, [
    desktopControlsStrings('en').pasteInputDropped,
    desktopControlsStrings('zh-CN').pasteInputDropped,
  ]);
});

test('a timed-out paste uses the existing paste failure message in the current language', () => {
  const notices = [];
  const f = desktop({}, true, { showAppToast: message => notices.push(message) });
  f.output.clipboardNotice('readFailed');
  f.stage.language = 'zh-CN';
  f.output.clipboardNotice('readFailed');
  const { desktopControlsStrings } = load('yuyu/RemoteDesktopStrings.ets');
  assert.deepEqual(notices, ['en', 'zh-CN'].map(lang => desktopControlsStrings(lang).pasteFailed));
});

test('desktop stage forwards cursor shape to the canvas and resets it on display switch', () => {
  const f = desktop();
  assert.equal(f.see().canvas.cursorShape, 'arrow');
  f.output.cursor(0.4, 0.6, true, 'ibeam');
  assert.equal(f.see().canvas.cursorShape, 'ibeam');
  f.output.cursor(0.4, 0.6, true, 'pointingHand');
  assert.equal(f.see().canvas.cursorShape, 'pointingHand');
  f.live({ screen: 1 });
  assert.equal(f.see().canvas.cursorShape, 'arrow');
});

test('pointer canvas draws all six shapes in black and white with aligned hotspots and falls back to arrow', () => {
  const draws = [];
  class FakeCtx {
    constructor() {
      this.ops = [];
      this.fillStyle = '';
      this.strokeStyle = '';
      this.lineWidth = 1;
      this.lineJoin = '';
      this.lineCap = '';
      this.tx = 0;
      this.ty = 0;
      this.stack = [];
      draws.push(this);
    }
    clearRect(x, y, w, h) { this.ops = [{ op: 'clear', x, y, w, h }]; }
    save() { this.stack.push([this.tx, this.ty]); this.ops.push({ op: 'save' }); }
    restore() {
      const top = this.stack.pop() ?? [0, 0];
      this.tx = top[0];
      this.ty = top[1];
      this.ops.push({ op: 'restore' });
    }
    translate(x, y) { this.tx += x; this.ty += y; this.ops.push({ op: 'translate', x, y }); }
    rotate(a) { this.ops.push({ op: 'rotate', a }); }
    beginPath() { this.ops.push({ op: 'beginPath' }); }
    moveTo(x, y) { this.ops.push({ op: 'moveTo', x, y }); }
    lineTo(x, y) { this.ops.push({ op: 'lineTo', x, y }); }
    quadraticCurveTo(cx, cy, x, y) { this.ops.push({ op: 'quad', cx, cy, x, y }); }
    arc(x, y, r, s, e) { this.ops.push({ op: 'arc', x, y, r, s, e }); }
    closePath() { this.ops.push({ op: 'closePath' }); }
    stroke() { this.ops.push({ op: 'stroke', style: this.strokeStyle, width: this.lineWidth }); }
    fill() { this.ops.push({ op: 'fill', style: this.fillStyle }); }
  }
  const { RemoteDesktopCanvas: PaintedCanvas } = load('components/RemoteDesktopCanvas.ets', {
    ...parts, CanvasRenderingContext2D: FakeCtx,
  });
  const canvas = open(PaintedCanvas, {
    videoSize: { width: 1920, height: 1080 },
    free: { x: 0, y: 0, width: 400, height: 400 },
    trackpad: true,
    canControl: true,
    controlling: true,
    cursorX: 0.5,
    cursorY: 0.5,
    cursorVisible: true,
    cursorShape: 'arrow',
    getUIContext: () => ({ animateTo: (_, change) => change() }),
  });
  all(canvas, 'Stack')[0].onAreaChange[0]({}, { width: 400, height: 400 });
  const node = all(canvas, 'Canvas')[0];
  node.onReady[0]();
  const ctx = draws.at(-1);

  const expectedHotspots = {
    arrow: [6, 5],
    pointingHand: [13, 4],
    ibeam: [16, 16],
    crosshair: [16, 16],
    resizeHorizontal: [16, 16],
    resizeVertical: [16, 16],
  };
  const canvasWidth = node.width[0];
  const pos = node.position[0];
  const anchorX = 200 - pos.x;
  const anchorY = 200 - pos.y;
  assert.ok(canvasWidth >= 44);

  const rendered = {};
  for (const shape of Object.keys(expectedHotspots)) {
    canvas.cursorShape = shape;
    canvas.paintPointer();
    const firstTranslate = ctx.ops.find(op => op.op === 'translate');
    assert.ok(firstTranslate, `${shape} translates to align hotspot`);
    const [hx, hy] = expectedHotspots[shape];
    assert.equal(Math.round((firstTranslate.x + hx) * 100) / 100, anchorX, `${shape} hotspot X`);
    assert.equal(Math.round((firstTranslate.y + hy) * 100) / 100, anchorY, `${shape} hotspot Y`);
    const paints = ctx.ops.filter(op => op.op === 'stroke' || op.op === 'fill');
    assert.ok(paints.some(op => op.style === '#FFFFFF'), `${shape} has white contrast`);
    assert.ok(paints.some(op => op.style === '#11151C'), `${shape} has dark ink`);
    rendered[shape] = ctx.ops;
  }
  // Distinct shapes draw distinct geometry, and unknown shapes fall back to arrow.
  assert.notEqual(JSON.stringify(rendered.arrow), JSON.stringify(rendered.pointingHand));
  assert.notEqual(JSON.stringify(rendered.ibeam), JSON.stringify(rendered.crosshair));
  assert.notEqual(JSON.stringify(rendered.resizeHorizontal), JSON.stringify(rendered.resizeVertical));
  canvas.cursorShape = 'unknownCursor';
  canvas.paintPointer();
  assert.deepEqual(ctx.ops, rendered.arrow);
  canvas.aboutToDisappear();
});

test('only the controller can tap Wake, once per five seconds, including over a locked display', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = desktop();
  const wake = () => controls(f.stage).find(c => c.label === 'Wake');
  const asleep = { notice: 'display_asleep', awaitingWake: true, screenLocked: true, lockCover: true };
  f.live(asleep);
  assert.equal(f.stage.canSendInput(), false);
  assert.equal(f.see().canvas.acceptsMouse(true), true);
  assert.ok(textOn(f.stage).includes('The display is asleep. Tap Wake to continue.'));
  const tap = wake().press;
  const covered = () => all(f.stage, 'Column').some(node => node.backgroundColor?.[0] === 'Color.Black');
  assert.ok(covered());
  tap();
  tap();
  assert.deepEqual(f.sent, [{ kind: 'key', action: 'press', code: 'ShiftLeft' }]);
  t.mock.timers.tick(4999);
  assert.equal(wake(), undefined);
  t.mock.timers.tick(1);
  wake().press();
  assert.equal(f.sent.length, 2);
  f.live({ ...asleep, control: false });
  assert.equal(f.see().canvas.acceptsMouse(true), false);
  t.mock.timers.tick(5000);
  assert.equal(wake(), undefined);
  tap();
  assert.equal(f.sent.length, 2);
  assert.match(textOn(f.stage), /The display is asleep. The picture returns when it wakes./);
  f.stage.language = 'zh-CN';
  assert.match(textOn(f.stage), /显示器睡着了，要等那台电脑亮屏。/);
  f.live(asleep);
  assert.ok(controls(f.stage).some(c => c.label === '唤醒'));
  f.live({ notice: 'screen_locked', screenLocked: true, lockCover: true, hasPicture: false, awaitingWake: true });
  assert.equal(f.see().canvas.acceptsMouse(true), true);
  assert.ok(!controls(f.stage).some(c => c.label === '唤醒'));
  tap();
  assert.equal(f.sent.length, 2, 'a stale Wake tap cannot send a key through a lock notice');
  assert.ok(covered());
  f.live({ screenLocked: false, hasPicture: false });
  assert.ok(covered(), 'unlock can precede the first new picture');
  f.live({ hasPicture: true });
  assert.ok(!covered());
  f.stage.aboutToDisappear();
});

test('a lock and sleep pair two seconds after Wake keeps the original cooldown', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = desktop();
  const asleep = { notice: 'display_asleep', awaitingWake: true, lockCover: true, screenLocked: true };
  const button = label => controls(f.stage).find(c => c.label === label);
  f.live(asleep);
  button('Wake').press();
  t.mock.timers.tick(2000);
  f.live({ notice: 'screen_locked', screenLocked: true, lockCover: true, numberedLock: true });
  assert.equal(button('Wake'), undefined);
  f.live(asleep);
  t.mock.timers.tick(2999);
  assert.equal(button('Wake'), undefined);
  assert.equal(button('Retry'), undefined);
  t.mock.timers.tick(1);
  assert.ok(button('Retry'));
  button('Wake').press();
  assert.equal(f.sent.length, 2);
  f.stage.aboutToDisappear();
});

test('numbered and legacy locks name the host, then offer Retry behind the cover after unlock', () => {
  const f = desktop();
  f.stage.store = { ...f.stage.store, hostById: () => ({ name: 'Studio', platform: 'darwin' }) };
  let retries = 0;
  f.stage.onRetry = () => { retries++; };
  for (const [language, short, legacy, retry] of [
    ['en', 'Studio is locked', 'Studio is locked. Unlock it at the computer itself.', 'Retry'],
    ['zh-CN', 'Studio 已锁屏', 'Studio 已锁屏，请到那台电脑前解锁。', '重试'],
  ]) {
    f.stage.language = language;
    const lock = { screenLocked: true, notice: 'screen_locked', lockCover: true };
    f.live({ ...lock, numberedLock: true });
    assert.ok(textNodes(f.stage).some(node => node.text === short));
    f.live(lock);
    assert.ok(textNodes(f.stage).some(node => node.text === legacy));
    f.live({ lockCover: true, screenLocked: false, control: false });
    assert.ok(!textOn(f.stage).includes(short));
    const press = controls(f.stage).find(c => c.label === retry).press;
    f.live({ lockCover: true, screenLocked: false, control: false, phase: 'opening', notice: 'display_waiting' });
    assert.ok(controls(f.stage).some(c => c.label === retry), 'a late display wait must not hide Retry');
    press();
    f.live({ hasPicture: true });
    press();
    assert.ok(!controls(f.stage).some(c => c.label === retry));
  }
  assert.equal(retries, 2);
  f.stage.aboutToDisappear();
});

const permissionEn = 'That computer hasn’t allowed Screen Recording or Accessibility. In its System Settings, allow Yuyu Code under Screen & System Audio Recording and Accessibility (macOS 27: Device Control and Data Access; 27.3 and later: System & App Protection Override), then retry.';
const permissionZh = '那台电脑没有给录屏或辅助功能权限。请在它的系统设置里，为 鱼鱼 Code 打开录屏与系统录音和辅助功能（macOS 27 叫设备控制和数据访问，27.3 起叫系统与App保护覆盖），再重试。';

test('permission text scrolls above the action on a 360-wide phone at large text sizes', () => {
  for (const [language, message, retry, close] of [['en', permissionEn, 'Retry', 'Close'], ['zh-CN', permissionZh, '重试', '关闭']]) {
    const f = desktop();
    const { stage } = f;
    Object.assign(stage, { language, windowWidth: 360, areaWidth: 360, windowHeight: 640, areaHeight: 640, top: 28, bottom: 24 });
    stage.arrange();
    let retries = 0;
    stage.onRetry = () => { retries++; };
    for (const hasPicture of [false, true]) {
      f.live({ notice: 'permission_lost', checkingPermission: true, hasPicture });
      const body = textNodes(stage).find(node => node.text === message);
      assert.ok(body);
      assert.equal(body.set.accessibilityText?.[0] ?? body.text, message);
      assert.equal(body.set.maxLines, undefined);
      assert.ok(body.set.maxFontScale[0] >= 1.45);
      const scroll = all(stage, 'Scroll').find(node => node.constraintSize);
      const height = scroll.constraintSize[0].maxHeight;
      // Allow for latency, padding, the gap and the action below the scroll area.
      assert.ok(height > 0 && stage.top + 48 + 22 + height + 8 + 44 <= stage.plan.bar.y);
      const action = controls(stage).find(c => c.label === (hasPicture ? close : retry));
      assert.ok(action);
      if (!hasPicture) action.press();
    }
    assert.equal(retries, 1);
    f.ended('permission');
    assert.ok(all(stage, 'Scroll').some(node => node.height?.[0] === '100%'));
    assert.ok(controls(stage).some(c => c.label === retry));
    assert.ok(textNodes(stage).some(node => node.text === message));
    stage.aboutToDisappear();
  }
});

test('a live permission banner closes without leaving the desktop or offering a retry card', () => {
  const f = desktop();
  let dismissed = 0;
  f.stage.viewer.dismissPermission = () => { dismissed++; f.live({ hasPicture: true }); };
  for (const [language, close, message, prefix] of [['en', 'Close', permissionEn, 'That computer hasn’t allowed'],
    ['zh-CN', '关闭', permissionZh, '那台电脑没有给录屏或辅助功能权限']]) {
    f.stage.language = language;
    f.live({ notice: 'permission_lost', hasPicture: true });
    assert.ok(textOn(f.stage).includes(message));
    assert.equal(controls(f.stage).some(c => ['Retry', '重试'].includes(c.label)), false);
    controls(f.stage).find(c => c.label === close).press();
    assert.ok(!textOn(f.stage).includes(prefix));
    assert.equal(f.stage.info.phase, 'live');
  }
  assert.equal(dismissed, 2);
  f.stage.aboutToDisappear();
});

test('an unanswered wake offers Retry after five seconds only for the current sleep', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = desktop();
  const asleep = { notice: 'display_asleep', awaitingWake: true };
  let retries = 0;
  f.stage.onRetry = () => { retries++; };
  const button = label => controls(f.stage).find(c => c.label === label);
  f.live(asleep);
  t.mock.timers.tick(6000);
  assert.equal(button('Retry'), undefined);
  button('Wake').press();
  t.mock.timers.tick(4999);
  assert.equal(button('Retry'), undefined);
  t.mock.timers.tick(1);
  assert.ok(button('Wake'));
  const retry = button('Retry').press;
  retry();
  assert.equal(retries, 1);
  f.live({ hasPicture: true });
  retry();
  assert.equal(retries, 1);
  f.live(asleep);
  assert.equal(button('Retry'), undefined);
  button('Wake').press();
  t.mock.timers.tick(3000);
  f.live({ hasPicture: true });
  f.live(asleep);
  t.mock.timers.tick(2000);
  assert.equal(button('Retry'), undefined, 'the previous timer must not enable Retry');
  f.stage.aboutToDisappear();
});

test('retry is available for capture failure, missing displays and permissions, without Wake', () => {
  const f = desktop();
  let retries = 0;
  f.stage.onRetry = () => { retries++; };
  for (const notice of ['capture_failed', 'no_active_display']) {
    f.live({ notice, hasPicture: true });
    const actions = controls(f.stage);
    assert.ok(!actions.some(c => c.label === 'Wake'));
    actions.find(c => c.label === 'Retry').press();
  }
  f.ended('permission');
  assert.ok(textOn(f.stage).includes(permissionEn));
  controls(f.stage).find(c => c.label === 'Retry').press();
  assert.equal(retries, 3);
  f.stage.language = 'zh-CN';
  assert.ok(textOn(f.stage).includes(permissionZh));
});

test('desktop notices distinguish display sleep, no active display, screen lock and screen savers in both languages', () => {
  const f = desktop();
  f.stage.store = { ...f.stage.store, hostById: () => ({ name: 'Studio Mac', platform: 'darwin' }) };

  for (const [language, expected] of [
    ['en', {
      display_asleep: 'The display is asleep. Tap Wake to continue.',
      no_active_display: 'No display is on at that computer. Connect one or open the lid, and the picture will appear.',
      capture_failed: 'That computer can’t capture its screen right now. Retrying automatically.',
      screen_locked: 'Studio Mac is locked. Unlock it at the computer itself.',
      screen_saver_view_only:
        'The screen saver on Studio Mac is on. This phone only watches, so Yuyu Code leaves it on. The picture appears by itself when it ends.',
      screen_saver_protected:
        'The screen saver on Studio Mac is on and asks for a sign-in there, so Yuyu Code can’t close it. The picture appears by itself once someone signs in.',
      screen_saver_active:
        'The screen saver on Studio Mac is on and Yuyu Code couldn’t close it. The picture appears by itself when it ends.',
      display_waiting: 'Waiting for a picture from this display…',
    }],
    ['zh-CN', {
      display_asleep: '显示器睡着了，点「唤醒」就能接着看。',
      no_active_display: '那台电脑没有亮着的显示器。接上显示器或打开盖子，画面会自动出现。',
      capture_failed: '那台电脑暂时抓不到画面，正在自动重试。',
      screen_locked: 'Studio Mac 已锁屏，请到那台电脑前解锁。',
      screen_saver_view_only:
        'Studio Mac 正在运行屏幕保护程序。这部手机只是观看，所以鱼鱼 Code 不会关掉它。它结束后，画面会自动出现。',
      screen_saver_protected:
        'Studio Mac 正在运行屏幕保护程序，退出它需要在那边登录，所以鱼鱼 Code 关不掉它。有人登录后，画面会自动出现。',
      screen_saver_active:
        'Studio Mac 正在运行屏幕保护程序，鱼鱼 Code 没能关掉它。它结束后，画面会自动出现。',
      display_waiting: '正在等待这块显示器的画面…',
    }],
  ]) {
    f.stage.language = language;
    for (const [code, text] of Object.entries(expected)) {
      f.live({ notice: code, awaitingWake: code === 'display_asleep' });
      const shown = textOn(f.stage);
      assert.ok(shown.includes(text), `${language} ${code}: ${shown}`);
      assert.doesNotMatch(shown, /Kettu/i);
      if (code === 'no_active_display') {
        assert.ok(!shown.includes(expected.display_asleep), `${language} no_active_display must not tell user to wake display`);
      }
    }
    // Clearing notice removes the banner.
    f.live({ notice: '' });
    assert.ok(!textOn(f.stage).includes(expected.screen_locked));
  }
});

test('a listed display that the computer has not confirmed is not described as asleep or missing', () => {
  const f = desktop();
  for (const [language, text] of [
    ['en', 'Waiting for that computer to confirm which display to show…'], ['zh-CN', '正在等那台电脑确认用哪块显示器…'],
  ]) {
    f.stage.language = language;
    for (const control of [true, false]) for (const notice of ['display_asleep', 'no_active_display']) {
      const awaitingWake = control && notice === 'display_asleep';
      f.live({ phase: 'opening', control, notice, awaitingWake, confirmingDisplay: true });
      const shown = textOn(f.stage);
      assert.ok(shown.includes(text), shown);
      assert.doesNotMatch(shown, /asleep|No display is on|睡着|没有亮着/);
      assert.equal(controls(f.stage).some(c => c.label === f.stage.copy().wake), awaitingWake);
      f.live({ phase: 'opening', control, notice, awaitingWake, confirmingDisplay: false });
      assert.ok(!textOn(f.stage).includes(text));
    }
  }
});

test('connection details show an em dash instead of 0 ms when latency has not been measured', () => {
  const f = desktop();
  f.live({ route: 'direct', rtt: 0, fps: 60 });
  f.see().controls.onPanel();
  const initial = f.see().panel;
  assert.equal(initial.connection, 'Direct  ·  60 FPS');
  assert.deepEqual(initial.facts.find(item => item.label === 'Latency'), { label: 'Latency', value: '—' });
  assert.doesNotMatch(textOn(f.stage), /0 ms/);

  f.stage.language = 'zh-CN';
  assert.deepEqual(f.see().panel.facts.find(item => item.label === '延迟'), { label: '延迟', value: '—' });

  f.live({ route: 'direct', rtt: 38, fps: 60 });
  f.stage.language = 'en';
  const measured = f.see().panel;
  assert.equal(measured.connection, 'Direct  ·  38 ms  ·  60 FPS');
  assert.deepEqual(measured.facts.find(item => item.label === 'Latency'), { label: 'Latency', value: '38 ms' });
});

test('strip and panel shortcut taps send each chord as one group and panel orders shortcuts without duplicates', () => {
  const { RemoteDesktopPanel } = load('components/RemoteDesktopPanel.ets', { ...parts });
  const customHand = { id: 'u-11111111', name: 'Build', key: { code: 'KeyB', modifiers: ['shift', 'meta'] }, hand: true };
  const customOther = { id: 'u-22222222', name: 'Run', key: { code: 'KeyR', modifiers: ['shift', 'meta'] } };
  const f = desktop({}, true, {
    initialShortcuts: [{ id: 'switchApp', hand: true }, { id: 'screenshot', hand: true }, customHand, customOther],
  });
  f.live({ hasPicture: true });
  const chords = [];
  f.stage.viewer.shortcut = events => chords.push(events);

  // Hand strip tap sends chord
  f.see().strip.onPress({ id: 'screenshot', hand: true });
  assert.deepEqual(chords, [kit.shortcutEvents(kit.shortcutKey({ id: 'screenshot' }, 'mac'))]);

  // Panel Shortcuts section sits below Touch/Pointer, orders fixed 4 + hand + unpinned custom without duplicates
  f.see().controls.onPanel();
  const panelProps = f.see().panel;
  assert.equal(panelProps.canManageShortcuts, true);
  const panel = open(RemoteDesktopPanel, panelProps);
  assert.deepEqual(panel.shortcutRowItems().map(i => i.id), [
    'copy', 'paste', 'undo', 'switchApp', 'screenshot', 'u-11111111', 'u-22222222',
  ]);
  const text = textOn(panel);
  assert.ok(text.indexOf('Pointer') < text.indexOf('Shortcuts'));
  assert.ok(text.includes('Manage'));
  assert.ok(!text.includes('Show shortcuts'));

  // Panel shortcut tap sends chord
  f.see().panel.onShortcut(customOther);
  assert.equal(chords.length, 2);
  assert.deepEqual(chords[1], kit.shortcutEvents(customOther.key));

  // Offline / view-only hides Manage; view-only hides whole Shortcuts section
  f.stage.store.hostOnline = () => false;
  assert.equal(f.see().panel.canManageShortcuts, false);
  const offlinePanel = open(RemoteDesktopPanel, f.see().panel);
  assert.ok(!textOn(offlinePanel).includes('Manage'));

  f.stage.store.hostOnline = () => true;
  f.live({ hasPicture: true, control: false });
  const viewPanel = open(RemoteDesktopPanel, f.see().panel);
  assert.ok(!textOn(viewPanel).includes('Shortcuts'));
  assert.ok(!textOn(viewPanel).includes('Manage'));
  assert.deepEqual(f.sent, []);
});

test('strip and panel grey out Mac Ctrl shortcuts without input.literal and enable them once supported', () => {
  const { DesktopShortcutStrip } = load('components/DesktopShortcutStrip.ets', { ...parts });
  const { RemoteDesktopPanel } = load('components/RemoteDesktopPanel.ets', { ...parts });
  const ctrlCustom = { id: 'u-0az19t5k', key: { code: 'ArrowUp', modifiers: ['ctrl', 'alt'] }, hand: true };
  const f = desktop({}, true, {
    initialShortcuts: [{ id: 'allWindows', hand: true }, { id: 'lockScreen', hand: true }, ctrlCustom, { id: 'screenshot', hand: true }],
  });
  const chords = [];
  f.stage.viewer.shortcut = events => chords.push(events);

  // Without input.literal: all three Mac Ctrl shortcuts are disabled & dimmed in strip and panel, and clicks do nothing.
  f.live({ hasPicture: true, literalKeys: false });
  const stripOff = open(DesktopShortcutStrip, f.see().strip);
  const stacksOff = all(stripOff, 'Stack');
  assert.deepEqual(stacksOff.map(s => s.enabled[0]), [false, false, false, true]);
  assert.deepEqual(stacksOff.map(s => s.opacity[0]), [0.4, 0.4, 0.4, 1]);
  stacksOff[0].onClick[0]();
  stacksOff[1].onClick[0]();
  stacksOff[2].onClick[0]();
  assert.equal(chords.length, 0);
  stacksOff[3].onClick[0]();
  assert.equal(chords.length, 1);
  assert.equal(chords[0].some(ev => 'literal' in ev), false);

  f.see().controls.onPanel();
  const panelOff = open(RemoteDesktopPanel, f.see().panel);
  const lockChipOff = all(panelOff, 'Text').find(t => t.accessibilityText?.[0] === 'Shortcut, Lock screen');
  const copyChipOff = all(panelOff, 'Text').find(t => t.accessibilityText?.[0] === 'Shortcut, Copy');
  assert.equal(lockChipOff.enabled[0], false);
  assert.equal(lockChipOff.opacity[0], 0.4);
  assert.equal(copyChipOff.enabled[0], true);
  lockChipOff.onClick[0]();
  assert.equal(chords.length, 1);

  // With input.literal: all shortcuts enable and Mac Ctrl shortcuts emit literal: true on every event.
  f.see().controls.onPanel();
  f.live({ hasPicture: true, literalKeys: true });
  const stripOn = open(DesktopShortcutStrip, f.see().strip);
  const stacksOn = all(stripOn, 'Stack');
  assert.deepEqual(stacksOn.map(s => s.enabled[0]), [true, true, true, true]);
  assert.deepEqual(stacksOn.map(s => s.opacity[0]), [1, 1, 1, 1]);
  stacksOn[0].onClick[0]();
  assert.equal(chords.length, 2);
  assert.equal(chords[1].every(ev => ev.literal === true), true);

  f.see().controls.onPanel();
  const panelOn = open(RemoteDesktopPanel, f.see().panel);
  const lockChipOn = all(panelOn, 'Text').find(t => t.accessibilityText?.[0] === 'Shortcut, Lock screen');
  assert.equal(lockChipOn.enabled[0], true);
  lockChipOn.onClick[0]();
  assert.equal(chords.length, 3);
  assert.equal(chords[2].every(ev => ev.literal === true), true);
});

test('opening Controls keeps all four toolbar hit targets on phones, folds, tablets and square windows', () => {
  const { RemoteDesktopControls } = load('components/RemoteDesktopControls.ets', {
    ...parts, resolveProtectedPalette: () => ({}),
  });
  for (const [width, height] of [[640, 700], [600, 700], [683, 768], [744, 1024], [640, 640], [874, 402]]) {
    for (const initialShortcuts of [[], [{ id: 'save', hand: true }]]) {
      const f = desktop({}, true, { initialShortcuts });
      Object.assign(f.stage, { areaWidth: width, windowWidth: width, areaHeight: height, windowHeight: height,
        videoSize: { width: 1920, height: 1080 } });
      f.stage.arrange();
      f.live({ hasPicture: true });
      const keys = () => all(open(RemoteDesktopControls, { ...f.see().controls, buttons: false }), 'Column')
        .filter(key => key.onClick).map(key => ({
          ...key.position[0], width: key.width[0], height: key.height[0],
          name: key.accessibilityText[0], tap: key.onClick[0],
        }));
      const initial = keys();
      assert.equal(initial.length, 4);
      const { x, y, width: w, height: h } = initial[3];
      const hit = (keys, x, y) => keys.find(k => x >= k.x && y >= k.y && x < k.x + k.width && y < k.y + k.height);
      for (const isOpen of [true, false, true, false]) {
        hit(keys(), x + w / 2, y + h / 2).tap();
        assert.equal(f.stage.panel, isOpen);
        assert.equal(f.stage.ime, false);
        const now = keys();
        for (const key of initial) {
          for (const dx of [0, key.width / 2, key.width - 0.01]) {
            for (const dy of [0, key.height / 2, key.height - 0.01]) {
              assert.equal(hit(now, key.x + dx, key.y + dy)?.name, key.name, width + 'x' + height);
            }
          }
        }
      }
    }
  }
});

test('each editor reads again, retries inline, and ignores callbacks while saving or after close', () => {
  let reads = 0;
  let writes = 0;
  let settings;
  const errors = [];
  class Settings {
    constructor(store, host, platform, changed, failed) {
      settings = this;
      this.changed = changed;
      this.failed = failed;
    }
    sameConnection() { return true; }
    start() {
      if (++reads === 1) this.changed([{ id: 'copy', hand: true }]);
      else this.onBusy?.(false);
    }
    update() { writes++; this.onBusy(true); }
    close() {}
  }
  const f = desktop({}, false, { DesktopShortcutSettings: Settings, showAppToast: text => errors.push(text) });
  f.stage.language = 'zh-CN';
  f.live({ hasPicture: true });
  const openManage = () => {
    f.see().controls.onPanel();
    f.see().panel.onManageShortcuts();
  };
  openManage();
  assert.equal(reads, 2);
  assert.equal(f.see().editor.status, 'reading');
  f.see().editor.onEdit([]);
  assert.equal(writes, 0);
  settings.failed('read');
  assert.ok(f.stage.shortcutStep);
  assert.equal(f.see().editor.status, 'failed');
  assert.deepEqual(errors, []);
  f.see().editor.onRetry();
  assert.equal(reads, 3);
  assert.equal(f.see().editor.status, 'reading');
  settings.changed([{ id: 'paste', hand: true }]);
  const editor = f.see().editor;
  assert.equal(editor.status, 'ready');
  assert.deepEqual(editor.items, [{ id: 'paste', hand: true }]);
  editor.onEdit([]);
  assert.equal(f.see().editor.status, 'saving');
  editor.onEdit([]);
  assert.equal(writes, 1);
  settings.failed('write');
  assert.deepEqual(errors, ['没存上，再试一次']);
  settings.changed([{ id: 'paste', hand: true }]);
  editor.onClose();
  openManage();
  assert.equal(reads, 4);
  editor.onRetry();
  assert.equal(reads, 4);
  settings.changed([]);
  f.see().editor.onEdit([{ id: 'copy', hand: true }]);
  f.see().editor.onClose();
  openManage();
  settings.failed('write');
  assert.deepEqual(errors, ['没存上，再试一次']);
});

test('switching computers closes the open shortcut editor immediately', () => {
  const f = desktop();
  f.live({ hasPicture: true });
  f.see().controls.onPanel();
  f.see().panel.onManageShortcuts();
  assert.ok(f.stage.shortcutStep);
  f.stage.hostId = 'other';
  f.see();
  assert.equal(f.stage.shortcutStep, 0);
  assert.equal(f.stage.shortcutSettings, undefined);
});

for (const [width, height, side] of [[874, 402, 0], [844, 390, 38], [640, 700, 0],
  [744, 1024, 0], [640, 640, 0], [1152, 800, 0]]) {
  test('toolbar cells never shift when hand shortcuts appear or disappear ' + width + 'x' + height, () => {
    const f = desktop({ desktopLatency: false }, true, { initialShortcuts: [{ id: 'save', hand: true }] });
    Object.assign(f.stage, { areaWidth: width, windowWidth: width, areaHeight: height, windowHeight: height,
      videoSize: { width: 0, height: 0 }, showsLatency: false, side, bottom: 14 });
    f.stage.arrange();
    const cells = () => f.see().controls.plan.cells;
    f.live({ hasPicture: true, poor: true, rtt: 320 });
    for (const aspect of [4 / 3, 21 / 9, 16 / 9]) {
      f.stage.video.onVideoSizeChanged(aspect, 1);
      const plain = layout.desktopLayout({ width, height, side, aspect, top: 0, bottom: 14, showsLatency: false });
      assert.deepEqual(cells(), plain.cells);
      f.see().controls.onPanel();
      assert.deepEqual(cells(), plain.cells);
      f.see().controls.onPanel();
      assert.deepEqual(cells(), plain.cells);
    }
  });
}

for (const transition of ['window', 'app']) {
  for (const outcome of ['idle', 'saved', 'denied', 'both failed', 'denied while away']) {
    test('shortcut refresh on ' + transition + ' foreground waits for the write: ' + outcome, async t => {
      const { DesktopShortcutSettings } = load('state/DesktopShortcutSettings.ets', {
        ...kit, currentHostStorageScope: () => 'official', desktopShortcutKey: () => 'keys',
        accountSession: { state: { status: 'signedOut' } },
      });
      const warnings = [];
      const calls = [];
      const reply = Promise.withResolvers();
      const settle = () => new Promise(resolve => setImmediate(resolve));
      const f = desktop({}, false, { DesktopShortcutSettings, showAppToast: message => warnings.push(message) });
      const { stage } = f;
      stage.language = 'zh-CN';
      let notice;
      let items = [{ id: 'copy', hand: true }];
      let readable = true;
      Object.assign(stage.store, {
        hostPairingKey: () => 'pair', hostConnectionGeneration: () => 1,
        onHostEvent: listener => { notice = listener; return () => { notice = undefined; }; },
        async requestHost(id, method, params) {
          calls.push(method);
          if (method === 'settings.update') {
            await reply.promise;
            if (outcome !== 'saved') throw new Error('Denied');
            items = params.patch.remoteDesktop.shortcuts.mac;
          }
          if (!readable) throw new Error('Read unavailable');
          return { remoteDesktop: { shortcuts: { mac: items } } };
        },
      });
      stage.reconnect = { stop() {}, pictureCame() {}, stopped: () => false,
        resume() { stage.choices.reopen(); f.live({ hasPicture: true }); } };
      t.after(() => { reply.resolve(); stage.aboutToDisappear(); });
      f.live({ hasPicture: true });
      await settle();
      f.see().controls.onPanel();
      f.see().panel.onManageShortcuts();
      await settle();
      assert.equal(stage.shortcutStatus, 'ready');
      calls.length = 0;
      const writing = outcome !== 'idle';
      if (writing) f.see().editor.onEdit([{ id: 'undo', hand: true }]);
      if (transition === 'app') stage.foreground = false;
      stage.inactive = true;
      stage.checkVisibility();
      items = [{ id: 'save', hand: true }];
      notice?.('h1', { type: 'settings.changed', raw: { settings: {} } });
      if (outcome === 'denied while away') reply.resolve();
      await settle();
      assert.deepEqual(warnings, []);
      assert.deepEqual(calls, writing ? ['settings.update'] : []);
      stage.foreground = true;
      stage.inactive = false;
      stage.checkVisibility();
      await new Promise(resolve => setTimeout(resolve, 5));
      if (writing && outcome !== 'denied while away') {
        assert.deepEqual(calls, ['settings.update']);
        if (outcome === 'both failed') readable = false;
        reply.resolve();
      }
      await settle();
      assert.deepEqual(calls, writing ? ['settings.update', 'settings.get'] : ['settings.get']);
      assert.deepEqual(warnings, outcome.startsWith('denied') ? ['没存上，再试一次'] : []);
      assert.ok(stage.shortcutStep);
      assert.equal(stage.shortcutStatus, readable ? 'ready' : 'failed');
      if (readable) assert.deepEqual(stage.shortcutItems, items);
      else assert.equal(stage.shortcutSettings.ready, false);
    });
  }
}

test('a window that receives its first picture while inactive starts the strip on focus', () => {
  const f = desktop({}, true, { initialShortcuts: [{ id: 'save', hand: true }] });
  f.stage.inactive = true;
  f.stage.checkVisibility();
  f.live({ hasPicture: true });
  assert.equal(f.stage.shortcutSettings, undefined);
  f.stage.inactive = false;
  f.stage.checkVisibility();
  assert.ok(f.stage.displayedPlan().shortcuts);
});

test('the same editor keeps a named chord through focus and surface changes and discards it on close', () => {
  const paletteMod = load('theme/Palette.ets', { ...kit });
  const shared = {
    ...parts, LengthMetrics: { vp: value => value }, newShortcutId: () => 'u-12345678',
  };
  const { DesktopShortcutEditor } = load('components/DesktopShortcutEditor.ets', shared);
  const { DesktopShortcutSheet } = load('components/DesktopShortcutSheet.ets', {
    ...shared, DesktopShortcutEditor,
  });
  const f = desktop({}, true, {
    DesktopShortcutSheet,
    resolveProtectedPalette: paletteMod.resolveProtectedPalette,
  });
  const stage = f.stage;
  stage.palette = paletteMod.LIGHT_PALETTE;
  stage.language = 'zh-CN';
  const press = label => controls(stage).find(c => c.label === label).press();
  const tagged = (kind, label) => all(stage, kind).find(node => node.accessibilityText?.[0] === label);
  f.live({ hasPicture: true });
  f.see().controls.onPanel();
  f.see().panel.onManageShortcuts();
  const step = stage.shortcutStep;
  assert.ok(all(stage, 'Column').some(c => c.backgroundColor?.[0] === paletteMod.DARK_PALETTE.tray));
  assert.ok(!all(stage, 'Column').some(c => c.backgroundColor?.[0] === paletteMod.LIGHT_PALETTE.tray));
  press('加一个');
  tagged('Column', 'Command').onClick[0]();
  tagged('Column', 'Shift').onClick[0]();
  tagged('Text', 'K').onClick[0]();
  const [name] = all(stage, 'TextInput');
  name.onChange[0]('提交代码');
  stage.inactive = true;
  f.see();
  assert.equal(all(stage, 'TextInput').length, 1, 'the hidden editor must stay mounted');
  assert.ok(all(stage, 'Stack').some(s => s.visibility?.[0] === 'Visibility.Hidden' && s.enabled?.[0] === false));
  assert.ok(!controls(stage).some(c => c.label === '存好'));
  f.live({ hasPicture: false, waitingForSurface: true });
  stage.inactive = false;
  f.see();
  assert.equal(stage.shortcutStep, step);
  assert.ok(!controls(stage).some(c => c.label === '存好'));
  f.live({ hasPicture: true });
  press('存好');
  assert.equal(stage.shortcutItems.at(-1).name, '提交代码');
  press('加一个');
  stage.closeShortcuts();
  f.see().controls.onPanel();
  f.see().panel.onManageShortcuts();
  assert.equal(all(stage, 'TextInput').length, 0);
});

test('DesktopStage keeps Add draft across real re-read on resume and Back returns to Manage list first', async t => {
  const paletteMod = load('theme/Palette.ets', { ...kit });
  const shared = {
    ...parts, LengthMetrics: { vp: value => value }, newShortcutId: () => 'u-98765432',
  };
  const { DesktopShortcutEditor } = load('components/DesktopShortcutEditor.ets', shared);
  const { DesktopShortcutSheet } = load('components/DesktopShortcutSheet.ets', {
    ...shared, DesktopShortcutEditor,
  });
  const { DesktopShortcutSettings } = load('state/DesktopShortcutSettings.ets', {
    ...kit, currentHostStorageScope: () => 'official', desktopShortcutKey: () => 'keys',
    accountSession: { state: { status: 'signedOut', error: '' } },
  });
  const steps = new BackSteps();
  let readGate;
  const hostItems = [{ id: 'copy', hand: true }];
  const settle = () => new Promise(resolve => setImmediate(resolve));
  const f = desktop({}, false, {
    backSteps: steps, DesktopShortcutSettings, DesktopShortcutSheet,
    resolveProtectedPalette: paletteMod.resolveProtectedPalette,
  });
  const { stage } = f;
  stage.language = 'zh-CN';
  Object.assign(stage.store, {
    hostPairingKey: () => 'pair', hostConnectionGeneration: () => 1,
    onHostEvent: () => () => {},
    async requestHost(_id, method, params) {
      if (method === 'settings.get') {
        if (readGate) await readGate.promise;
        return { remoteDesktop: { shortcuts: { mac: structuredClone(hostItems) } } };
      }
      if (method === 'settings.update') {
        hostItems.splice(0, hostItems.length, ...params.patch.remoteDesktop.shortcuts.mac);
        return { remoteDesktop: { shortcuts: { mac: structuredClone(hostItems) } } };
      }
      throw new Error(method);
    },
  });
  t.after(() => { readGate?.resolve(); stage.aboutToDisappear(); });
  const press = label => controls(stage).find(c => c.label === label).press();
  const tagged = (kind, label) => all(stage, kind).find(node => node.accessibilityText?.[0] === label);

  f.live({ hasPicture: true });
  await settle();
  f.see().controls.onPanel();
  f.see().panel.onManageShortcuts();
  await settle();
  assert.equal(stage.shortcutStatus, 'ready');

  press('加一个');
  tagged('Column', 'Command').onClick[0]();
  tagged('Column', 'Shift').onClick[0]();
  tagged('Text', 'T').onClick[0]();
  all(stage, 'TextInput')[0].onChange[0]('恢复页面');
  tagged('Row', '放在手边').onClick[0]();
  const editorBefore = mountedComponent(stage, DesktopShortcutEditor);
  assert.ok(editorBefore);

  // Pull down notification shade -> resume triggers real DesktopShortcutSettings reading -> ready
  readGate = Promise.withResolvers();
  stage.inactive = true;
  stage.checkVisibility();
  stage.inactive = false;
  stage.checkVisibility();
  assert.equal(stage.shortcutStatus, 'reading');
  assert.equal(mountedComponent(stage, DesktopShortcutEditor), editorBefore);
  assert.equal(all(stage, 'TextInput').length, 1);
  assert.equal(all(stage, 'TurnDots').length, 1);
  assert.ok(!controls(stage).some(c => c.label === '存好'));
  readGate.resolve();
  readGate = undefined;
  await settle();
  assert.equal(stage.shortcutStatus, 'ready');
  const editorInst = mountedComponent(stage, DesktopShortcutEditor);
  assert.equal(editorInst, editorBefore);
  assert.equal(editorInst.code, 'KeyT');
  assert.deepEqual(editorInst.modifiers, ['shift', 'meta']);
  assert.equal(editorInst.label, '恢复页面');
  assert.equal(editorInst.atHand, false);
  assert.equal(editorInst.nameEdited, true);
  assert.equal(tagged('Row', '放在手边').accessibilityChecked[0], false);

  // System Back in Add returns to Manage list without closing the sheet; second Back closes it
  assert.equal(steps.back(), true);
  f.see();
  assert.ok(stage.shortcutStep > 0);
  assert.equal(all(stage, 'TextInput').length, 0);
  assert.equal(all(stage, 'List').length, 1);
  assert.equal(steps.back(), true);
  assert.equal(stage.shortcutStep, 0);
});

test('backdrop tap ignores dismissal while adding or editing a shortcut draft, and closes on the Manage list', () => {
  const { canDismissShortcutSheet } = load('pages/RemoteDesktopPage.ets', { ...kit });
  assert.equal(canDismissShortcutSheet(false), true);
  assert.equal(canDismissShortcutSheet(true), false);

  const paletteMod = load('theme/Palette.ets', { ...kit });
  const shared = {
    ...parts, LengthMetrics: { vp: value => value }, newShortcutId: () => 'u-11223344',
  };
  const { DesktopShortcutEditor } = load('components/DesktopShortcutEditor.ets', shared);
  const { DesktopShortcutSheet } = load('components/DesktopShortcutSheet.ets', {
    ...shared, DesktopShortcutEditor,
  });
  const steps = new BackSteps();
  const f = desktop({}, true, {
    backSteps: steps, DesktopShortcutSheet,
    initialShortcuts: [{ id: 'copy', hand: true }],
    resolveProtectedPalette: paletteMod.resolveProtectedPalette,
  });
  const { stage } = f;
  stage.language = 'zh-CN';
  const press = label => controls(stage).find(c => c.label === label).press();
  const tagged = (kind, label) => all(stage, kind).find(node => node.accessibilityText?.[0] === label);
  const backdrop = () => all(stage, 'Column').find(node => node.backgroundColor?.[0] === '#66000000');

  f.live({ hasPicture: true });
  f.see().controls.onPanel();
  f.see().panel.onManageShortcuts();
  assert.ok(stage.shortcutStep > 0);

  // While adding a draft: tapping dim backdrop must NOT close the sheet or discard the draft
  press('加一个');
  tagged('Column', 'Command').onClick[0]();
  tagged('Text', 'K').onClick[0]();
  all(stage, 'TextInput')[0].onChange[0]('保留草稿');
  backdrop().onClick[0]();
  assert.ok(stage.shortcutStep > 0, 'sheet must remain open when backdrop is tapped during Add');
  const addEditor = mountedComponent(stage, DesktopShortcutEditor);
  assert.ok(addEditor);
  assert.equal(addEditor.code, 'KeyK');
  assert.equal(addEditor.label, '保留草稿');

  // Cancel returns to Manage list, after which tapping backdrop closes the sheet
  press('取消');
  assert.equal(all(stage, 'TextInput').length, 0);
  assert.ok(stage.shortcutStep > 0);

  // While editing an existing row: tapping dim backdrop must NOT close the sheet either
  tagged('Row', '快捷键，复制').onClick[0]();
  assert.equal(all(stage, 'TextInput').length, 1);
  backdrop().onClick[0]();
  assert.ok(stage.shortcutStep > 0, 'sheet must remain open when backdrop is tapped during Edit');
  assert.equal(all(stage, 'TextInput').length, 1);

  // Back returns to Manage list, then backdrop tap closes the sheet cleanly
  assert.equal(steps.back(), true);
  assert.equal(all(stage, 'TextInput').length, 0);
  assert.ok(stage.shortcutStep > 0);
  backdrop().onClick[0]();
  assert.equal(stage.shortcutStep, 0, 'backdrop tap must close the sheet when on the Manage list');
});

test('side panel only pulls closed on right swipe when both tiles and shortcuts rows are at offset 0', () => {
  const { RemoteDesktopPanel } = load('components/RemoteDesktopPanel.ets', { ...parts });
  let closed = 0;
  const panel = open(RemoteDesktopPanel, {
    palette: {}, language: 'zh-CN', shortcutOS: 'mac', shortcuts: [{ id: 'save', hand: true }],
    canManageShortcuts: true, supportsLiteral: true, aside: true, room: 320, bottom: 0, motion: 0,
    computer: 'Mac', connection: 'Direct', facts: [], live: true, holder: '', control: true,
    pointer: true, pointerSpeed: 1, buttons: false, showsLatency: false, poor: false, quality: 'auto',
    zoomed: false, canRotate: false, canSwitch: false,
    onClose: () => { closed++; },
    getUIContext: () => ({ animateTo: (_opts, fn) => fn() }),
  });
  let tilesX = 0;
  let shortcutsX = 0;
  panel.tiles = { currentOffset: () => ({ xOffset: tilesX }) };
  panel.shortcutScroller = { currentOffset: () => ({ xOffset: shortcutsX }) };
  const pan = () => all(panel, 'Column')[0].parallelGesture[0].set;
  const swipeRight = () => {
    const g = pan();
    g.onActionStart[0]();
    g.onActionUpdate[0]({ offsetX: 80, offsetY: 0 });
    g.onActionEnd[0]({ velocityX: 800, velocityY: 0 });
  };

  // Shortcuts row scrolled right -> swiping right back must NOT pull or close the side panel
  shortcutsX = 48;
  swipeRight();
  assert.equal(panel.pull, 0);
  assert.equal(closed, 0);

  // Tiles row scrolled right -> swiping right back must NOT pull or close the side panel
  shortcutsX = 0;
  tilesX = 24;
  swipeRight();
  assert.equal(panel.pull, 0);
  assert.equal(closed, 0);

  // Both rows at 0 -> swiping right closes the side panel
  tilesX = 0;
  shortcutsX = 0;
  swipeRight();
  assert.equal(closed, 1);

  // View-only mode (shortcuts row omitted) with undefined or throwing currentOffset treats offset as 0
  panel.pull = 0;
  panel.control = false;
  panel.shortcutScroller = { currentOffset: () => undefined };
  swipeRight();
  assert.equal(closed, 2);

  panel.pull = 0;
  panel.control = true;
  panel.shortcutScroller = { currentOffset: () => { throw new Error('unattached'); } };
  swipeRight();
  assert.equal(closed, 3);
});

test('DesktopShortcutStrip measures real text widths without marquee and renders Mac icon faces vs Windows text', () => {
  const drawnIcons = [];
  const YuyuIcon = props => { drawnIcons.push(props); };
  const { DesktopShortcutFace } = load('components/DesktopShortcutFace.ets', { ...parts, YuyuIcon });
  const { DesktopShortcutStrip } = load('components/DesktopShortcutStrip.ets', { ...parts, DesktopShortcutFace });
  const measured = [];
  const makeMeasureUi = extra => ({
    px2vp: px => px,
    getMeasureUtils: () => ({
      measureTextSize: opts => {
        measured.push(opts);
        const pxSize = parseFloat(String(opts.fontSize));
        let ems = 0;
        for (const ch of String(opts.textContent)) ems += /[a-z0-9 ]/.test(ch) ? 0.66 : 1;
        return { width: Math.ceil(ems * pxSize) + extra, height: pxSize };
      },
    }),
  });
  const unnamedMac = { id: 'u-0az19t5k', key: { code: 'KeyT', modifiers: ['shift', 'meta'] }, hand: true };
  const strip = open(DesktopShortcutStrip, {
    language: 'zh-CN', os: 'mac', vertical: false, room: 390, supportsLiteral: true,
    items: [{ id: 'switchApp', hand: true }, { id: 'screenshot', hand: true }, unnamedMac],
    getUIContext: () => makeMeasureUi(2),
  });
  const text = textOn(strip);
  assert.ok(text.includes('切换应用'));
  assert.ok(text.includes('T'));
  assert.deepEqual(drawnIcons.map(i => [i.icon, i.iconSize]), [['mac-shift', 17], ['mac-meta', 17]]);
  const stacks = all(strip, 'Stack');
  // Natural width for '切换应用' with +2 measured width must be at least (4*14 + 2) + 26 + 1.5 + 1 = 87
  assert.ok(stacks[0].width[0] >= 87, 'cap width must include measured +2, padding, borders and 1vp slack');
  assert.ok(measured.length > 0 && measured.every(m => m.fontWeight === 'FontWeight.Medium'));
  // Marquee is gone: all texts use Ellipsis
  for (const node of all(strip, 'Text')) {
    assert.notEqual(node.textOverflow?.[0]?.overflow, 'TextOverflow.MARQUEE');
  }
  // Vertical mode: 5-char and 6-char split per rule, Mac unnamed face uses iconSize 15
  drawnIcons.length = 0;
  strip.items = [{ id: 'switchApp', hand: true }, { id: 'screenshot', hand: true }, unnamedMac];
  strip.vertical = true;
  const vText = textOn(strip);
  assert.ok(vText.includes('切换应用'));
  assert.ok(vText.includes('截取选定\n区域'));
  assert.deepEqual(drawnIcons.map(i => [i.icon, i.iconSize]), [['mac-shift', 15], ['mac-meta', 15]]);

  // Windows unnamed shortcut renders text face without mac icons
  const unnamedWin = { id: 'u-11111111', key: { code: 'Escape', modifiers: ['ctrl', 'shift'] }, hand: true };
  const winStrip = open(DesktopShortcutStrip, {
    language: 'zh-CN', os: 'windows', vertical: false, room: 390, supportsLiteral: true,
    items: [{ id: 'taskManager', hand: true }, unnamedWin],
    getUIContext: () => makeMeasureUi(2),
  });
  const winText = textOn(winStrip);
  assert.ok(winText.includes('任务管理器'));
  assert.ok(winText.includes('Ctrl+Shift+Esc'));
  assert.ok(!winText.includes('mac-'));
  winStrip.vertical = true;
  assert.ok(textOn(winStrip).includes('任务\n管理器'));

  // Operation panel also renders Mac icon face for unnamed custom shortcuts and text for Windows
  const { RemoteDesktopPanel } = load('components/RemoteDesktopPanel.ets', { ...parts, DesktopShortcutFace });
  const basePanel = {
    palette: { ink: '#FFFFFF', ink2: '#CCCCCC', ink3: '#999999', raised: '#222222', card: '#111111', line: '#333333',
      lineStrong: '#444444', control: '#4D8DFF', primaryBg: '#4D8DFF', primaryInk: '#FFFFFF',
      danger: '#FF453A', dangerTint: '#331111', success: '#30D158', successTint: '#113311',
      warning: '#FFD60A', warningTint: '#333311', switchOn: '#4D8DFF' },
    language: 'zh-CN', canManageShortcuts: true, supportsLiteral: true, aside: false, room: 390, bottom: 0, motion: 0,
    computer: 'Mac', connection: 'Direct', facts: [], live: true, holder: '', control: true,
    pointer: true, pointerSpeed: 1, buttons: false, showsLatency: false, poor: false, quality: 'auto',
    zoomed: false, canRotate: false, canSwitch: false,
  };
  drawnIcons.length = 0;
  const macPanel = open(RemoteDesktopPanel, { ...basePanel, shortcutOS: 'mac', shortcuts: [unnamedMac] });
  assert.ok(textOn(macPanel).includes('T'));
  assert.deepEqual(drawnIcons.map(i => [i.icon, i.iconSize]), [['mac-shift', 16], ['mac-meta', 16]]);
  drawnIcons.length = 0;
  const winPanel = open(RemoteDesktopPanel, { ...basePanel, shortcutOS: 'windows', shortcuts: [unnamedWin] });
  assert.ok(textOn(winPanel).includes('Ctrl+Shift+Esc'));
  assert.deepEqual(drawnIcons, []);
});

test('DesktopShortcutStrip caches widths and sideFitsFour so 12 keys measure <=12 times on first draw and 0 on redraw', () => {
  const { DesktopShortcutFace } = load('components/DesktopShortcutFace.ets', { ...parts });
  const { DesktopShortcutStrip } = load('components/DesktopShortcutStrip.ets', { ...parts, DesktopShortcutFace });
  let calls = 0;
  const ui = {
    px2vp: px => px,
    getMeasureUtils: () => ({
      measureTextSize: opts => {
        calls++;
        const pxSize = parseFloat(String(opts.fontSize));
        let ems = 0;
        for (const ch of String(opts.textContent)) ems += /[a-z0-9 ]/.test(ch) ? 0.66 : 1;
        return { width: Math.ceil(ems * pxSize), height: pxSize };
      },
    }),
  };
  const twelve = [
    { id: 'switchApp', hand: true }, { id: 'screenshot', hand: true },
    { id: 'u-0az19t5k', key: { code: 'KeyT', modifiers: ['shift', 'meta'] }, hand: true },
    { id: 'lockScreen', hand: true }, { id: 'search', hand: true },
    { id: 'selectAll', hand: true }, { id: 'save', hand: true },
    { id: 'copy', hand: true }, { id: 'paste', hand: true },
    { id: 'undo', hand: true }, { id: 'allWindows', hand: true },
    { id: 'showDesktop', hand: true },
  ];
  const strip = open(DesktopShortcutStrip, {
    language: 'zh-CN', os: 'mac', vertical: false, room: 390, supportsLiteral: true,
    items: twelve, getUIContext: () => ui,
  });
  // First draw of 12 keys: at most 12 measurements
  textOn(strip);
  assert.ok(calls > 0 && calls <= 12, `first draw measured ${calls} times`);

  // Second draw with unchanged inputs (and even a shallow-cloned items array): 0 measurements
  calls = 0;
  textOn(strip);
  assert.equal(calls, 0, 'redraw with identical props must do 0 measurements');
  strip.items = twelve.map(item => ({ ...item }));
  textOn(strip);
  assert.equal(calls, 0, 'redraw with equivalent cloned items must do 0 measurements');

  // Changing room invalidates width cache once, then next redraw does 0
  strip.room = 430;
  textOn(strip);
  assert.ok(calls > 0 && calls <= 12, `resize measured ${calls} times`);
  calls = 0;
  textOn(strip);
  assert.equal(calls, 0);

  // Vertical mode: sideFitsFour caches by textScale only (1 measurement on first draw, 0 on redraw/non-scale changes)
  const namedTwelve = twelve.filter(item => !item.key);
  strip.items = namedTwelve;
  strip.vertical = true;
  calls = 0;
  textOn(strip);
  assert.equal(calls, 1, 'vertical named strip measures sideFitsFour once');
  calls = 0;
  textOn(strip);
  assert.equal(calls, 0, 'vertical redraw does 0 measurements');
  strip.room = 844;
  strip.language = 'en';
  textOn(strip);
  assert.equal(calls, 0, 'sideFitsFour does not re-measure when textScale is unchanged');
  strip.textScale = 1.3;
  textOn(strip);
  assert.equal(calls, 1, 'sideFitsFour re-measures once when textScale changes');
});

test('sideways DesktopShortcutStrip stacks long Mac keys with shrunk icons and wraps long Windows keys on plus without ellipsis', () => {
  const drawnIcons = [];
  const YuyuIcon = props => { drawnIcons.push(props); };
  const { DesktopShortcutFace } = load('components/DesktopShortcutFace.ets', { ...parts, YuyuIcon });
  const { DesktopShortcutStrip } = load('components/DesktopShortcutStrip.ets', { ...parts, DesktopShortcutFace });
  const measureUi = {
    px2vp: px => px,
    getMeasureUtils: () => ({
      measureTextSize: opts => {
        const pxSize = parseFloat(String(opts.fontSize));
        let ems = 0;
        for (const ch of String(opts.textContent)) ems += /[a-z0-9]/.test(ch) ? 0.6 : (/[A-Z+]/.test(ch) ? 0.78 : 1);
        return { width: Math.ceil(ems * pxSize), height: pxSize };
      },
    }),
  };
  const macLong = [
    { id: 'u-11111111', key: { code: 'KeyT', modifiers: ['shift', 'meta'] }, hand: true },
    { id: 'u-22222222', key: { code: 'KeyT', modifiers: ['ctrl', 'alt', 'meta'] }, hand: true },
    { id: 'u-33333333', key: { code: 'Space', modifiers: ['shift', 'meta'] }, hand: true },
    { id: 'u-44444444', key: { code: 'KeyK', modifiers: ['ctrl', 'alt', 'shift', 'meta'] }, hand: true },
    { id: 'u-55555555', key: { code: 'PageDown', modifiers: ['meta'] }, hand: true },
  ];
  const macStrip = open(DesktopShortcutStrip, {
    language: 'zh-CN', os: 'mac', vertical: true, room: 390, supportsLiteral: true,
    items: macLong, getUIContext: () => measureUi,
  });
  const macText = textOn(macStrip);
  assert.ok(macText.includes('T') && macText.includes('空格') && macText.includes('K') && macText.includes('PgDn'));
  // ⌃⌥⇧⌘K shrinks its 4 icons below 15 (down to 13, >= 11) while ⇧⌘T keeps 15
  const iconSizes = drawnIcons.map(i => i.iconSize);
  assert.ok(iconSizes.includes(15));
  assert.ok(iconSizes.some(s => s < 15 && s >= 11), `expected shrunk icon sizes in ${JSON.stringify(iconSizes)}`);
  for (const node of all(macStrip, 'Text')) {
    assert.equal(node.textOverflow?.[0]?.overflow, 'TextOverflow.Clip');
  }

  // Windows sideways long combos break on '+' with '+' on line 1 and no ellipsis
  const winLong = [
    { id: 'u-66666666', key: { code: 'Backspace', modifiers: ['ctrl', 'shift'] }, hand: true },
    { id: 'u-77777777', key: { code: 'F12', modifiers: ['meta', 'ctrl', 'alt', 'shift'] }, hand: true },
  ];
  const winStrip = open(DesktopShortcutStrip, {
    language: 'zh-CN', os: 'windows', vertical: true, room: 390, supportsLiteral: true,
    items: winLong, getUIContext: () => measureUi,
  });
  const winTexts = textNodes(winStrip).map(n => n.text);
  assert.ok(winTexts.includes('Ctrl+Shift+') && winTexts.includes('Backspace'), JSON.stringify(winTexts));
  const f12Pair = winTexts.filter(t => t.includes('Win') || t.includes('F12'));
  assert.equal(f12Pair.length, 2, JSON.stringify(winTexts));
  assert.ok(f12Pair[0].endsWith('+'));
  assert.equal(f12Pair.join(''), 'Win+Ctrl+Alt+Shift+F12');
  for (const node of all(winStrip, 'Text')) {
    assert.equal(node.textOverflow?.[0]?.overflow, 'TextOverflow.Clip');
    assert.ok(node.fontSize[0] < 12.5, 'long Windows lines shrink to fit 56.5 vp');
  }
});

test('explicit release, losing control or losing image support clears a held paste key', async () => {
  const down = { keyCode: 2038, type: 0, metaKey: 1 };
  for (const change of [{ control: false }, { canPasteImage: false }, { screen: 1 }, { phase: 'opening' }, 'release']) {
    const { f, phone } = pastePanel(true);
    const pasteKey = f.see().canvas.onPasteKey;
    assert.equal(pasteKey(down), true);
    if (change === 'release') f.stage.release();
    else f.live({ canPasteImage: true, ...change });
    // The previous target may never receive key-up.
    f.live({ canPasteImage: true });
    assert.equal(pasteKey(down), true);
    assert.equal(phone.reads, 2);
  }
});

test('both image buttons report a denied grant without reading or typing', () => {
  const { panel, phone, pastes, notices } = pastePanel(true);
  const buttons = all(panel, 'PasteButton');
  assert.equal(buttons.length, 2);
  for (const button of buttons) button.onClick[0]({}, 0);
  assert.equal(phone.reads, 0);
  assert.equal(pastes.length, 0);
  assert.equal(notices.length, 2);
});

test('image progress and its cancel action return after normal toasts unless finished or gone', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const percent of [0, 37, 99]) {
    const data = new Map();
    const toast = load('components/ToastOverlay.ets', {
      AppStorage: { get: k => data.get(k), setOrCreate: (k, v) => data.set(k, v) },
      friendlyToastErrorWords: text => text,
    });
    const visible = () => data.get('kettu.appToast');
    const f = desktop({}, true, { voiceText, ...toast });
    let cancelled = 0;
    f.stage.viewer.cancelImage = () => { cancelled++; f.live(); };
    f.live({ imagePercent: percent, imageRevision: 1 });
    assert.equal(visible().actionLabel, 'Cancel');
    f.stage.chrome = true;
    f.stage.toggleChrome();
    assert.equal(visible().actionLabel, '');
    t.mock.timers.tick(4000);
    assert.equal(visible().message, 'Transferring image · ' + percent + '%');
    assert.equal(visible().actionLabel, 'Cancel');
    t.mock.timers.tick(3600001);
    toast.runAppToastAction();
    assert.equal(cancelled, 1);
    f.live({ imagePercent: 0, imageRevision: 2 });
    toast.showAppToast('ordinary');
    f.live({ imagePercent: 36, imageRevision: 2 });
    assert.equal(visible().message, 'ordinary');
    t.mock.timers.tick(4000);
    assert.equal(visible().message, 'Transferring image · 36%');
    toast.showAppToast('finished');
    f.live();
    assert.equal(visible().message, 'finished');
    t.mock.timers.tick(4000);
    assert.equal(visible().id, 0);
    f.live({ imagePercent: 0, imageRevision: 3 });
    toast.showAppToast('leaving');
    f.stage.aboutToDisappear();
    t.mock.timers.tick(4000);
    assert.equal(visible().id, 0);
    toast.runAppToastAction();
    assert.equal(cancelled, 1);
  }
});

test('a stale cancel callback cannot cancel the next transfer at the same percentage', () => {
  const actions = [], calls = [];
  const f = desktop({}, true, {
    voiceText, showAppToast(_message, _title, action) { return actions.push(action); }, dismissAppToast() {},
  });
  f.stage.viewer.cancelImage = revision => calls.push(revision);
  f.live({ imagePercent: 0, imageRevision: 1 });
  f.live({ imagePercent: 0, imageRevision: 2 });
  actions[0]();
  assert.deepEqual(calls, []);
  actions[1]();
  assert.deepEqual(calls, [2]);
});

test('a panel image read can finish during a screen switch while its viewer still allows sharing', async () => {
  const { panel, phone, pastes, tap } = pastePanel(true);
  phone.text = '';
  textOn(panel);
  tap(1);
  panel.live = false;
  assert.equal((await pastes[0].held)?.change, 12);
});

test('holding Backspace on the key row keeps a double tap intact, while pressing a new key still settles a prior click first', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 10000 });
  const kb = await import('../main/ets/state/RemoteDesktopKeyboard.ts');
  const toolbar = await import('../main/ets/state/RemoteDesktopToolbarInput.ts');
  const typing = await import('../main/ets/state/RemoteDesktopTyping.ts');
  const { RemoteDesktopGestures } = await import('../main/ets/state/RemoteDesktopGestures.ts');
  const { RemoteDesktopKeyRow } = load('components/RemoteDesktopKeyRow.ets', {
    ...kit, ...kb, ...layout, ...toolbar, ...typing, ...load('yuyu/RemoteDesktopStrings.ets'),
  });

  for (const trackpad of [true, false]) {
    let keyProps;
    const { stage, see, sent } = desktop({}, true, {
      $stickyRevision: 0,
      RemoteDesktopKeyRow: props => { keyProps = props; },
    });
    const g = new RemoteDesktopGestures({
      input: e => see().canvas.onInput(e),
      release: () => {},
      toggleChrome: () => {},
      changed: () => {},
    });
    g.layout(400, 400, 1920, 1080);
    g.mode(trackpad, true, false, false, false);
    see().canvas.onGestures(g);
    see().controls.onKeyboard();
    see();
    const row = open(RemoteDesktopKeyRow, {
      ...keyProps,
      language: 'en', platform: keyProps.platform || 'darwin', palette: {}, wide: 390, side: 0, bottom: 0,
      getUIContext: () => ({ getFocusController: () => ({ requestFocus() {} }) }),
    });
    t.after(() => row.aboutToDisappear());

    const key = label => controls(row).find(c => c.label === label);
    const tap = () => { g.touch([{ x: 200, y: 200 }], true); g.touch([], false); };

    // 1. Hold Backspace while double-tapping -> repeats must NOT split the double tap into two single clicks.
    sent.length = 0;
    key('⌫').hold();
    tap();
    t.mock.timers.tick(140); // Two Backspace repeats fire at 70 ms and 140 ms inside the double-tap window.
    tap();
    t.mock.timers.tick(400);
    key('⌫').letGo();

    const clicksDuringHold = sent.filter(e => e.kind === 'mouseButton').map(e => e.action);
    const keysDuringHold = sent.filter(e => e.kind === 'key').map(e => e.code);
    assert.deepEqual(clicksDuringHold, ['doubleClick'], `trackpad=${trackpad}`);
    assert.ok(keysDuringHold.filter(code => code === 'Backspace').length >= 3, `trackpad=${trackpad}`);

    // 2. Single tap followed immediately by pressing a new key -> the click still settles BEFORE the new key.
    sent.length = 0;
    tap();
    t.mock.timers.tick(30);
    row.longPressed = false;
    key('↵').press();
    t.mock.timers.tick(400);

    const actions = sent.filter(e => e.kind === 'mouseButton' || e.kind === 'key')
      .map(e => e.kind === 'mouseButton' ? e.action : e.code);
    assert.deepEqual(actions, ['click', 'Enter'], `new key settles prior click, trackpad=${trackpad}`);

    // 3. Single tap followed immediately by starting a new Backspace hold -> click settles BEFORE Backspace.
    sent.length = 0;
    tap();
    t.mock.timers.tick(30);
    key('⌫').hold();
    key('⌫').letGo();
    t.mock.timers.tick(400);

    const holdActions = sent.filter(e => e.kind === 'mouseButton' || e.kind === 'key')
      .map(e => e.kind === 'mouseButton' ? e.action : e.code);
    assert.deepEqual(holdActions, ['click', 'Backspace'], `new hold settles prior click, trackpad=${trackpad}`);
  }
});
