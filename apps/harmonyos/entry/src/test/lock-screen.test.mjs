import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { setImmediate } from 'node:timers/promises';
import test from 'node:test';
import * as model from '../main/ets/state/SecurityLockModel.ts';
import * as answers from '../main/ets/state/NotificationAnswers.ts';

const url = (name) => new URL(`../main/ets/${name}.ets`, import.meta.url);
const read = (name) => readFileSync(url(name), 'utf8');
const run = (source, names, result) => {
  const code = stripTypeScriptTypes(source.replace(/^import\s+[\s\S]*?from\s+['"][^'"]+['"];\s*$/gm, '')
    .replace(/^export \{.*\};$/gm, '').replace(/^export /gm, ''));
  return new Function(...Object.keys(names), `${code}\nreturn ${result};`)(...Object.values(names));
};

async function application(enabled = true, waitForContent = async () => {}) {
  const data = new Map();
  const windows = [];
  const overlays = new Set();
  const manager = {
    addComponentContentWithOrder(content, order) { assert.equal(order, 100000); overlays.add(content); },
    removeComponentContent(content) { overlays.delete(content); },
  };
  const main = {
    touchable: true, focusable: true, pages: [],
    on() {}, getUIContext: () => ({ getOverlayManager: () => manager }),
    getWindowProperties: () => main,
    async setWindowLayoutFullScreen() {}, async setWindowPrivacyMode() {},
    async setWindowTouchable(on) { main.touchable = on; },
    async setWindowFocusable(on) { main.focusable = on; },
  };
  const stage = {
    on() {}, getMainWindow: async () => main,
    loadContent(page, done) { main.pages.push(page); done(); },
    async createSubWindowWithOptions(name, options) {
      const child = {
        name, options, on() {},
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
          start() { callback.onResult({ result: model.USER_AUTH_SUCCESS }); },
        };
      },
    },
    ComponentContent: class { dispose() {} }, LevelOrder: { clamp: (order) => order },
    wrapBuilder: (build) => build, lockBackdrop() {},
  };
  const lock = run(read('state/SecurityLockStore'), parts, 'securityLock');
  parts.securityLock = lock;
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
  return { lock, main, windows, overlays, ability };
}

const layers = [
  ['showAlertDialog', 'pages/RoutinePage'],
  ['bindSheet', 'components/AttachmentTray'],
  ['bindContentCover', 'components/AttachmentTray'],
  ['bindPopup', 'components/PlanStrip'],
  ['bindMenu', 'components/AttachmentTray'],
  ['bindContextMenu', 'components/HomeBotsStrip'],
];

for (const [index, [binding, file]] of layers.entries()) {
  test(`The lock screen covers every page (${index + 1})`, async () => {
    assert.ok(read(file).includes(`.${binding}(`));
    const { lock, main, windows, overlays } = await application();
    await lock.unlock('Unlock');
    await setImmediate();
    assert.ok(main.touchable && main.focusable);
    const before = windows.length;
    if (index % 2) {
      lock.onBackground();
      lock.onForeground();
    } else {
      lock.lockNow();
    }
    assert.equal(main.touchable, false);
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

test('The lock screen covers every page (9)', async () => {
  const app = await application(true, async () => { throw new Error('load'); });
  assert.equal(app.main.touchable, false);
  assert.equal(app.overlays.size, 1);
  assert.equal(app.windows[0].destroyed, true);
  await app.lock.unlock('Unlock');
  await setImmediate();
  assert.ok(app.main.touchable && app.main.focusable);
  assert.equal(app.overlays.size, 0);
});
