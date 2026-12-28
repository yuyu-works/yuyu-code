import { ThreadPlace } from '../main/ets/state/ThreadPlace.ts';
import { PendingActionTracker } from '../main/ets/yuyu/YuyuPendingActions.ts';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { setImmediate } from 'node:timers/promises';
import test from 'node:test';
import { COMPACT_HEIGHT_MAX_VP } from '../../../yuyu_kit/src/main/ets/index.ts';
import { all, controls, load, offered, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { openTeam } from './team-pages.mjs';
import * as model from '../main/ets/state/SecurityLockModel.ts';
import { ownAnswers } from '../main/ets/state/HostSessions.ts';
import * as answers from '../main/ets/state/NotificationAnswers.ts';

const url = (name) => new URL(`../main/ets/${name}.ets`, import.meta.url);
const read = (name) => readFileSync(url(name), 'utf8');
const run = (source, names, result) => {
  const code = stripTypeScriptTypes(source.replace(/^import\s+[\s\S]*?from\s+['"][^'"]+['"];\s*$/gm, '')
    .replace(/^export \{.*\};$/gm, '').replace(/^export /gm, ''));
  return new Function(...Object.keys(names), `${code}\nreturn ${result};`)(...Object.values(names));
};

async function application(enabled = true, waitForContent = async () => {}, delayMain = false, freeform = true) {
  const data = new Map();
  const auth = { calls: 0, result: model.USER_AUTH_SUCCESS };
  const windows = [];
  const overlays = new Set();
  const manager = {
    addComponentContentWithOrder(content, order) { assert.equal(order, 100000); overlays.add(content); },
    removeComponentContent(content) { overlays.delete(content); },
  };
  const main = {
    touchable: true, focusable: true, pages: [], menu: false,
    on() {}, getUIContext: () => ({
      getOverlayManager: () => manager,
      getContextMenuController: () => ({ close() { main.menu = false; } }),
    }),
    getWindowProperties: () => main,
    async setWindowLayoutFullScreen() {}, async setWindowPrivacyMode() {},
    async setWindowTouchable(on) { main.touchable = on; },
    async setWindowFocusable(on) { main.focusable = on; },
  };
  const stage = {
    on() {}, getMainWindowSync: () => main,
    getMainWindow: async () => delayMain ? new Promise(() => {}) : main,
    loadContent(page, done) { main.pages.push(page); done(); },
    async createSubWindowWithOptions(name, options) {
      if (!freeform && options.modalityType === 1) throw Object.assign(new Error('Unsupported'), { code: 801 });
      const child = {
        name, options,
        on(event, callback) { child[event] = callback; },
        async setFollowParentWindowLayoutEnabled(on) { child.follow = on; },
        async setWindowPrivacyMode() {}, async setWindowLayoutFullScreen() {},
        setWindowBackgroundColor() {},
        async setUIContent(page) { await waitForContent(); child.page = page; },
        async showWindow() { child.visible = true; },
        async destroyWindow() { child.visible = false; child.destroyed = true; },
      };
      windows.push(child);
      return child;
    },
  };
  const parts = {
    KEYBOARD_UP_KEY: 'keyboardUp', systemColorMode: { attach() {} },
    window: { WindowEventType: { WINDOW_DESTROYED: 7 }, ModalityType: { WINDOW_MODALITY: 0, APPLICATION_MODALITY: 1 } },
    ...model, ...answers, MAIN_WINDOW_KEY: 'main', hilog: { info() {}, warn() {}, error() {} },
    AppStorage: { get: (key) => data.get(key), setOrCreate: (key, value) => data.set(key, value) },
    preferences: { getPreferencesSync: () => ({ getSync: (key, fallback) => key === 'lockEnabled' ? enabled : fallback }) },
    systemDateTime: { getUptime: () => 1000, TimeType: {} },
    cryptoFramework: { createRandom: () => ({ generateRandomSync: () => ({ data: new Uint8Array(16) }) }) },
    userAuth: {
      AuthTrustLevel: { ATL1: 1, ATL2: 2 }, UserAuthType: { PIN: 1, FACE: 2, FINGERPRINT: 4 },
      getAvailableStatus() {},
      getUserAuthInstance() {
        let callback;
        return {
          on(_event, next) { callback = next; }, off() {},
          start() { auth.calls++; callback.onResult({ result: auth.result }); },
        };
      },
    },
    ComponentContent: class { constructor(_context, build) { this.build = build; } dispose() {} }, LevelOrder: { clamp: (order) => order },
    wrapBuilder: (build) => build,
  };
  const lock = run(read('state/SecurityLockStore'), parts, 'securityLock');
  parts.securityLock = lock;
  const strings = { language: 'en', secPromptUnlock: 'Unlock', secLockedTitle: 'Locked' };
  const stored = { get security() { return lock.snapshot(); } };
  Object.assign(parts, {
    COMPACT_HEIGHT_MAX_VP,
    stringsFor: () => strings, resolveProtectedPalette: () => ({}), scaledFont: (n) => n,
    systemTabletStrings: () => ({ lockTapBiometric: 'Verify' }),
  });
  Object.assign(parts, load('components/AppLockOverlay.ets', parts, stored));
  Object.assign(parts, load('components/LockBackdrop.ets', parts, stored));
  if (existsSync(url('state/AppLockWindow'))) {
    parts.AppLockWindow = run(read('state/AppLockWindow'), parts, 'AppLockWindow');
  }
  const source = read('entryability/EntryAbility');
  const methods = source.slice(source.indexOf('  onWindowStageCreate('), source.indexOf('  private pxToVp('));
  const Ability = run(`class Ability { syncInsets() {} syncWindowMetrics() {} ${methods} }`, parts, 'Ability');
  const ability = new Ability();
  lock.initialize({});
  ability.onWindowStageCreate(stage);
  await setImmediate();
  function primary() {
    return open(parts.AppLockOverlay, {
      primary: true, security: lock.snapshot(), strings, palette: {}, canAutoPrompt: true,
    });
  }
  function modal() {
    const { AppLock } = load('pages/AppLock.ets', parts, stored);
    return open(AppLock, {});
  }
  return { lock, main, windows, overlays, ability, primary, auth, modal };
}

// Open the actual page bindings. Only the window manager and system services are simulated.
async function openLayer(binding, lock, main) {
  const props = { palette: {}, strings: { language: 'en' } };
  const parts = { scaledFont: (n) => n, currentPlanStep: () => 0, isPreviewableDraftImage: () => false,
    sessionStrings: () => ({ pastedLine: 'One', removeAttachment: 'Remove', previewAttachment: 'Preview' }) };
  if (binding === 'showAlertDialog') {
    let dialog;
    const { confirmBotDiscard } = load('yuyu/YuyuBotDiscard.ets', {
      securityLock: lock, botV2Strings: () => ({}), yuyuUiCopy: () => ({}),
    });
    confirmBotDiscard({ showAlertDialog(options) { dialog = options; } }, {}, 'en', () => {});
    assert.equal(typeof dialog.secondaryButton.action, 'function');
    return;
  }
  if (binding === 'bindContextMenu') {
    const { pages } = await openTeam();
    main.menu = offered(pages.open('ComputerScopeCapsule')).length > 0;
    assert.equal(main.menu, true);
    return;
  }
  if (binding === 'bindPopup') {
    const { PlanStrip } = load('components/PlanStrip.ets', parts);
    const page = open(PlanStrip, { ...props, steps: [{ title: 'One', status: 'in_progress' }], running: true });
    const popup = () => all(page, 'Stack').find((node) => node.bindPopup);
    popup().onClick[0]();
    assert.equal(popup().bindPopup[0], true);
    return;
  }
  const { AttachmentTray, AttachmentTile } = load('components/AttachmentTray.ets', parts);
  if (binding === 'bindContentCover') {
    const page = open(AttachmentTray, { ...props, viewerOpen: true });
    assert.equal(all(page, 'Column')[0].bindContentCover[0], true);
    return;
  }
  const item = { name: 'Note', pasted: 'Work in progress', record: {} };
  const tile = open(AttachmentTile, { ...props, item });
  const openMenu = () => {
    const trigger = all(tile, 'Row').find((row) => row.bindMenu);
    assert.ok(trigger);
    const menu = Object.create(tile);
    menu.build = trigger.bindMenu[0].bind(tile);
    main.menu = controls(menu);
    const preview = main.menu.find(({ label }) => label === 'Preview');
    assert.ok(preview);
    return preview;
  };
  const preview = openMenu();
  if (binding === 'bindSheet') {
    preview.press();
    main.menu = false;
    assert.ok(textOn(tile).includes(item.pasted));
  } else {
    assert.equal(binding, 'bindMenu');
    assert.ok(main.menu.length > 0);
    assert.equal(tile.previewing, false);
  }
  return () => {
    if (!tile.previewing) openMenu().press();
    assert.ok(textOn(tile).includes(item.pasted));
  };
}

const layers = ['showAlertDialog', 'bindSheet', 'bindContentCover', 'bindPopup', 'bindMenu', 'bindContextMenu'];
for (const [index, binding] of layers.entries()) {
  test(`The lock screen covers every page (${index + 1})`, async () => {
    const { lock, main, windows, overlays } = await application();
    await lock.unlock('Unlock');
    await setImmediate();
    assert.ok(main.touchable && main.focusable);
    const before = windows.length;
    const checkDraft = await openLayer(binding, lock, main);
    if (index % 2) {
      lock.onBackground();
      lock.onForeground();
    } else {
      lock.lockNow();
    }
    assert.equal(main.touchable, false);
    assert.equal(main.menu, false);
    assert.equal(main.focusable, false);
    assert.equal(overlays.size, 1);
    await setImmediate();
    const child = windows[before];
    assert.equal(child.options.isModal, true);
    assert.equal(child.options.decorEnabled, false);
    assert.equal(child.follow, true);
    assert.equal(child.visible, true);
    assert.equal(child.page, 'pages/AppLock');
    await lock.unlock('Unlock');
    await setImmediate();
    assert.ok(main.touchable && main.focusable);
    assert.equal(child.visible, false);
    assert.equal(overlays.size, 0);
    assert.deepEqual(main.pages, ['pages/Index']);
    checkDraft?.();
  });
}

test('The lock screen covers every page (7)', async () => {
  const { lock, windows, overlays, main } = await application(false);
  lock.onBackground();
  lock.onForeground();
  lock.lockNow();
  await setImmediate();
  assert.ok(main.touchable && main.focusable);
  assert.equal(windows.length + overlays.size, 0);
});

test('The lock screen covers every page (8)', async () => {
  const loading = Promise.withResolvers();
  const { lock, windows, overlays, main } = await application(true, () => loading.promise);
  assert.equal(main.touchable, false);
  assert.equal(overlays.size, 1);
  await lock.unlock('Unlock');
  loading.resolve();
  await setImmediate();
  assert.equal(windows[0].destroyed, true);
  assert.ok(main.touchable && main.focusable);
  assert.equal(overlays.size, 0);
});

test('cancelled automatic verification leaves a tappable unlock button if the modal keeps failing', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const app = await application(true, async () => { throw new Error('load'); });
  app.auth.result = model.USER_AUTH_CANCELED;
  app.primary();
  t.mock.timers.tick(120);
  await setImmediate();
  assert.equal(app.auth.calls, 1);
  t.mock.timers.tick(250);
  await setImmediate();
  assert.ok(app.windows.length >= 2 && app.windows.every((child) => child.destroyed));
  const tapUnlock = () => {
    assert.equal(app.lock.isLocked, true);
    assert.equal(app.main.touchable, true);
    assert.equal(app.main.focusable, false);
    assert.equal(app.overlays.size, 1);
    const [cover] = app.overlays;
    const page = { build: cover.build, constructor: { watches: [] } };
    assert.ok(textOn(page).includes('Locked'));
    assert.ok(all(page, 'Stack').every((node) => node.hitTestBehavior?.[0] !== 'HitTestMode.Block'));
    const button = controls(page).find(({ label }) => label === 'lock');
    assert.ok(button);
    button.press();
  };
  tapUnlock();
  await setImmediate();
  assert.equal(app.auth.calls, 2);
  app.auth.result = model.USER_AUTH_SUCCESS;
  tapUnlock();
  await setImmediate();
  assert.equal(app.auth.calls, 3);
  assert.equal(app.lock.isLocked, false);
  assert.ok(app.main.touchable && app.main.focusable);
  assert.equal(app.overlays.size, 0);
});

test('the lock backdrop accepts touches only while it replaces a failed modal', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let fail = true;
  const app = await application(true, async () => { if (fail) throw new Error('load'); });
  assert.equal(app.lock.isLocked, true);
  assert.equal(app.overlays.size, 1);
  assert.equal(app.main.focusable, false);
  assert.equal(app.main.touchable, true);
  fail = false;
  t.mock.timers.tick(250);
  await setImmediate();
  assert.equal(app.windows.at(-1).visible, true);
  assert.equal(app.main.touchable, false);
  assert.equal(app.overlays.size, 1);
  assert.equal(app.lock.isLocked, true);
  const modal = app.modal();
  assert.ok(all(modal, 'Stack').length > 0);
  const button = controls(modal).find(({ label }) => label === 'lock');
  assert.ok(button);
  button.press();
  await setImmediate();
  assert.equal(app.auth.calls, 1);
  assert.equal(app.lock.isLocked, false);
  assert.equal(app.windows.at(-1).visible, false);
});

test('unlock retries restoring input and closing the modal after a transient failure', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { lock, main, windows } = await application();
  const child = windows[0];
  for (const [target, method] of [[main, 'setWindowTouchable'], [main, 'setWindowFocusable'], [child, 'destroyWindow']]) {
    const original = target[method];
    target[method] = async (...args) => {
      target[method] = original;
      throw new Error('busy');
    };
  }
  await lock.unlock('Unlock');
  await setImmediate();
  t.mock.timers.tick(250);
  await setImmediate();
  assert.deepEqual([main.touchable, main.focusable, child.destroyed], [true, true, true]);
});

test('The lock screen covers every page (29)', async () => {
  const app = await application();
  await app.lock.unlock('Unlock');
  await setImmediate();
  app.main.getWindowProperties = () => { throw new Error('no properties'); };
  app.lock.lockNow();
  await setImmediate();
  assert.equal(app.main.touchable, false);
  assert.equal(app.windows.at(-1).visible, true);
});

test('The lock screen covers every page (30)', async () => {
  const app = await application();
  await app.lock.unlock('Unlock');
  await setImmediate();
  const pending = Promise.withResolvers();
  app.main.setWindowTouchable = async (on) => {
    if (!on) await pending.promise;
    app.main.touchable = on;
  };
  app.lock.lockNow();
  await app.lock.unlock('Unlock');
  pending.resolve();
  await setImmediate();
  assert.equal(app.main.touchable, true);
});

test('The lock screen covers every page (31)', async () => {
  const { windows, main } = await application(true, undefined, true);
  assert.equal(main.touchable, false);
  assert.equal(windows[0].visible, true);
});

test('The lock screen covers every page (32)', async () => {
  const { lock, windows, main } = await application();
  const first = windows[0];
  assert.ok(first?.visible);
  first.windowEvent?.(7);
  await setImmediate();
  assert.equal(windows.length, 2);
  assert.equal(windows[1].visible, true);
  assert.equal(main.touchable, false);
  await lock.unlock('Unlock');
  windows[1].windowEvent?.(7);
  await setImmediate();
  assert.equal(windows.length, 2);
});

test('The lock screen covers every page (33)', async () => {
  const { windows } = await application();
  assert.equal(windows[0]?.options.modalityType, 1);
});

test('The lock screen covers every page (35)', async () => {
  const { lock, main, windows } = await application(true, undefined, false, false);
  try {
    assert.equal(main.touchable, false);
    assert.equal(windows[0]?.visible, true);
    assert.equal(windows[0].follow, true);
    assert.equal(windows[0].options.isModal, true);
    assert.equal(windows[0].options.modalityType, 0);
  } finally {
    await lock.unlock('Unlock');
  }
});

test('Confirm the session and computer shown in the current dialog', async () => {
  const { lock } = await application();
  await lock.unlock('Unlock');
  const dialogs = [];
  const calls = [];
  const { SessionDetailPage } = load('pages/SessionDetailPage.ets', {
    ownAnswers, ThreadPlace, PendingActionTracker, ThreadRefDirectory: class {},
    securityLock: lock, allocTargetSightViewportOwner: () => 1,
    sessionStrings: () => ({ deleteConfirmBody: '{title} on {host}' }),
  });
  const first = { id: 'one/s', hostId: 'one', title: 'First', hostName: 'One' };
  const second = { id: 'two/s', hostId: 'two', title: 'Second', hostName: 'Two' };
  const sessions = new Map([[first.id, first], [second.id, second]]);
  const store = {
    activeSummary: first, findSession: (id) => sessions.get(id),
    hostById: (id) => ({ id, name: id === 'one' ? 'One' : 'Two' }),
    async deleteSession(id) { calls.push(id); return false; },
  };
  const page = Object.assign(new SessionDetailPage.struct(), {
    store, sessionId: first.id, strings: { language: 'en' }, palette: {},
    getUIContext: () => ({ showAlertDialog: (options) => dialogs.push(options) }),
  });
  page.confirmDeleteSession();
  assert.equal(dialogs[0].message, 'First on One');
  lock.lockNow();
  store.activeSummary = second;
  page.sessionId = second.id;
  await lock.unlock('Unlock');
  dialogs[0].secondaryButton.action();
  assert.deepEqual(calls, []);
  assert.equal(dialogs[1].message, 'Second on Two');
  dialogs[1].secondaryButton.action();
  assert.deepEqual(calls, [second.id]);
  page.confirmDeleteSession();
  page.sessionId = first.id;
  store.activeSummary = first;
  dialogs[2].secondaryButton.action();
  assert.deepEqual(calls, [second.id]);
  const count = calls.length;
  page.confirmDeleteSession();
  const original = dialogs.at(-1);
  lock.onBackground();
  lock.onForeground();
  await lock.unlock('Unlock');
  sessions.delete(first.id);
  original.secondaryButton.action();
  assert.equal(dialogs.at(-1), original);
  assert.equal(calls.length, count);
});
