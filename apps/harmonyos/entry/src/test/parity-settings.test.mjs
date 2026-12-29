import assert from 'node:assert/strict';
import test from 'node:test';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { controls, load, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { searchWords } from '../main/ets/yuyu/parity/YuyuSearchText.ts';
import * as sounds from '../main/ets/yuyu/YuyuSoundText.ts';

const settle = () => new Promise(resolve => setImmediate(resolve));
function press(page, label) {
  const control = controls(page).find(c => c.label === label) ?? controls(page).find(c => c.label.includes(label));
  assert.ok(control, label + ' missing in ' + textOn(page));
  control.press();
}

function permissions() {
  const calls = [];
  const env = { enabled: false, requested: false, push: true };
  const { YuyuNotificationAccess } = load('yuyu/parity/YuyuNotificationAccess.ets', {
    ...sounds, scaledFont: n => n, canIUse: () => true,
    notificationManager: {
      isNotificationEnabled: async () => {
        if (env.error) throw new Error();
        return env.enabled;
      },
      openNotificationSettings: async () => {
        calls.push('settings');
        if (env.openSettings) return env.openSettings();
        env.enabled = true;
      },
    },
    notificationController: {
      requestPermission: async () => { calls.push('ask'); env.requested = true; },
      refreshPermission: async () => env.enabled,
      snapshot: () => ({ permissionRequested: env.requested }),
    },
    emptyNotificationSnapshot: () => ({}),
    instanceStore: { activePolicy: () => ({ allowVendorPush: env.push }) },
    securityLock: { isLocked: false },
  });
  const page = open(YuyuNotificationAccess, {
    palette: {}, language: 'en', push: true, guard: () => () => !env.retired,
    getUIContext: () => ({ getHostContext: () => ({}) }),
  });
  return { calls, page, env };
}

test('notification permission is only requested by a tap, then opens system settings after refusal', async () => {
  const { page, calls } = permissions();
  await settle();
  assert.deepEqual(calls, []);
  press(page, 'Turn on');
  await settle();
  assert.deepEqual(calls, ['ask']);
  press(page, 'Open system settings');
  await settle();
  assert.deepEqual(calls, ['ask', 'settings']);
  assert.doesNotMatch(textOn(page), /Turn on|notifications are off/i);
});

test('system settings are available before the first prompt and returning refreshes a pending visit', async () => {
  const { page, calls, env } = permissions();
  const visit = Promise.withResolvers();
  env.openSettings = () => visit.promise;
  page.language = 'zh-CN';
  await settle();
  assert.match(textOn(page), /系统通知已关闭/);
  press(page, '打开系统设置');
  assert.deepEqual(calls, ['settings']);
  page.foreground = false;
  textOn(page);
  env.enabled = true;
  page.foreground = true;
  textOn(page);
  await settle();
  assert.doesNotMatch(textOn(page), /系统通知已关闭|开启通知|打开系统设置/);
  visit.resolve();
  await settle();
  assert.deepEqual(calls, ['settings']);
});

test('permission read failures, disabled vendor push and a retired page cannot prompt', async () => {
  const { page, env, calls } = permissions();
  await settle();
  env.error = true;
  await page.read();
  assert.match(textOn(page), /Try again/);
  env.error = false;
  press(page, 'Try again');
  await settle();
  const stale = controls(page).find(c => c.label.includes('Turn on'));
  env.push = page.push = false;
  assert.doesNotMatch(textOn(page), /Turn on/);
  env.retired = true;
  page.aboutToDisappear();
  stale.press();
  assert.deepEqual(calls, []);
});

test('settings confirmation pins the account, server, pairings, connections and lock cycle', () => {
  const accountSession = { sessionGeneration: 1 };
  const securityLock = { isLocked: false, lockCount: 1 };
  let scope = 'official', pairing = 'p1', connection = 1;
  const store = {
    hosts: [{ id: 'a' }], hostPairingKey: () => pairing, hostConnectionGeneration: () => connection,
  };
  const { settingsGuard } = load('yuyu/parity/YuyuSettingsGuard.ets', {
    accountSession, accountScopeKey: () => scope, securityLock,
  });
  for (const change of [() => accountSession.sessionGeneration++, () => scope = 'other',
    () => pairing = 'p2', () => connection++, () => securityLock.lockCount++, () => securityLock.isLocked = true]) {
    const active = settingsGuard(store);
    assert.ok(active());
    change();
    assert.equal(active(), false);
  }
});

// The page harness opens sheets on its root, so use each editor as its own page.
function localSettings(parity = true, components = {}) {
  const env = { generation: 1, sessionGeneration: 1, isLocked: false, lockCount: 0 };
  const store = {
    hosts: [{ id: 'a' }], hostPairingKey: id => id, hostConnectionGeneration: () => env.generation,
    textSizeIndex: 2,
  };
  const { SettingsPage } = load('pages/SettingsPage.ets', {
    ...kit, ...sounds, ...load('theme/Typography.ets'), IOS_PARITY_UI: parity, TEAM_INSTANCES: false,
    ...load('yuyu/parity/YuyuSettingsGuard.ets', {
      accountSession: env, securityLock: env, accountScopeKey: () => 'official',
    }),
    getAppVersionName: () => '1.2.3', getAppVersionCode: () => 1, deviceInfo: {},
    themeStore: { activeTheme: () => null }, providersThemesStrings: () => ({}), kettuThemePreview: () => ({}),
    READING_FONT_CHOICES: [], readingFontFamily: () => '',
    YuyuThemeAdjustment: props => { env.themeProps = props; },
    NotificationSoundRows: props => { env.soundProps = props; },
    ...components,
  });
  const page = Object.assign(Object.create(SettingsPage.struct.prototype), {
    store, security: { locked: false }, strings: { language: 'en' }, livePalette: () => ({}),
    themeRev: 0, themeBrokenName: '', themePinnedMode: '', resolvedSelectedThemeName: () => 'Paper',
    ModeThumb() {}, TextSizeHeader() {}, TextSizeSample() {}, TextSizeSlider() {}, TextSizeFooter() {},
    PlanLimitDisplayRow() {}, RowDivider() {}, ReduceMotionRow() {}, AppIconRow() {}, LanguageRow() {},
    build() { this.AppearanceContent(); this.SoundPreferences(); },
  });
  textOn(page);
  env.page = page;
  return env;
}

function soundRows(props) {
  const calls = [];
  const { NotificationSoundRows } = load('components/NotificationSoundRows.ets', {
    ...kit, ...sounds, scaledFont: n => n, LengthMetrics: { vp: n => n },
    themeSoundPlayer: { hasSound: () => false },
    notificationController: { soundChoice: () => 'glass', resetSoundChoices() { calls.push('reset'); return true; } },
  });
  return { page: open(NotificationSoundRows, props), calls };
}

test('resetting all sounds asks first and immediately shows each default, including theme sounds', () => {
  const { NotificationSoundRows } = load('components/NotificationSoundRows.ets', {
    ...kit, ...sounds, scaledFont: n => n, LengthMetrics: { vp: n => n },
    themeSoundPlayer: { hasSound: scenario => scenario === 'approval' },
    notificationController: {
      soundChoice: () => resets ? 'auto' : 'glass',
      resetSoundChoices() { resets++; return true; },
    },
  });
  let resets = 0;
  const page = open(NotificationSoundRows, { ...localSettings().soundProps, language: 'zh-CN' });
  press(page, '全部声音恢复默认');
  assert.match(textOn(page), /全部.*声音.*默认.*？/);
  press(page, '取消');
  assert.equal(resets, 0);
  assert.match(textOn(page), /玻璃/);
  press(page, '全部声音恢复默认');
  assert.equal(resets, 0);
  press(page, '重置全部声音');
  assert.equal(resets, 1);
  const displayed = textOn(page);
  assert.doesNotMatch(displayed, /玻璃|全部声音恢复默认/);
  assert.match(displayed, /跟随主题/);
  assert.equal(displayed.match(/系统默认/g)?.length, kit.NOTIFICATION_SOUND_SCENARIOS.length - 1);
});

test('a sound reset confirmed after a disconnect still takes effect', () => {
  const settings = localSettings();
  const { page, calls } = soundRows(settings.soundProps);
  press(page, 'Reset to defaults');
  settings.generation++;
  press(page, 'Reset all sounds');
  assert.deepEqual(calls, ['reset']);
});

test('a sound reset from a previous account explains why it did not run', () => {
  const settings = localSettings();
  const { page, calls } = soundRows(settings.soundProps);
  press(page, 'Reset to defaults');
  settings.sessionGeneration++;
  press(page, 'Reset all sounds');
  assert.deepEqual(calls, []);
  assert.match(textOn(page), /expired/);
  press(page, 'Reset to defaults');
  assert.doesNotMatch(textOn(page), /expired/);
  press(page, 'Reset all sounds');
  assert.deepEqual(calls, ['reset']);
});

test('classic settings still offer neither the adjustment sheet nor a sound reset', () => {
  const settings = localSettings(false);
  assert.equal(settings.themeProps, undefined);
  assert.doesNotMatch(textOn(soundRows(settings.soundProps).page), /Reset to defaults/);
});

function adjustment(props = {}) {
  const options = [
    { id: 'accent', type: 'choice', label: { en: 'Accent', zh: '强调色' }, default: 'blue',
      choices: [{ value: 'blue', label: 'Blue' }, { value: 'red', label: 'Red' }] },
    { id: 'blur', type: 'range', label: 'Desktop only', target: 'window.opacity' },
  ];
  const env = { theme: { id: 'test', name: 'Paper', manifest: { options } }, active: true };
  const values = {};
  const themeStore = {
    activeTheme: () => env.theme, optionValuesFor: () => values, resolvedOptionValuesFor: () => values,
    setThemeOption(id, key, value) { assert.equal(id, 'test'); values[key] = value; },
    resetThemeOptions(id) { assert.equal(id, 'test'); delete values.accent; },
  };
  const parts = {
    ...kit, themeStore, scaledFont: n => n, securityLock: { isLocked: false }, backSteps: { notifyCover() {} },
    marketplaceStrings: () => ({ themeOptionsReset: 'Reset', themeOptionsSection: 'Options' }),
  };
  const { ThemeOptionsCard } = load('components/MarketplaceThemesView.ets', parts);
  const { YuyuThemeAdjustment } = load('yuyu/parity/YuyuThemeAdjustment.ets', { ...parts, ThemeOptionsCard });
  const page = open(YuyuThemeAdjustment, { palette: {}, language: 'en', guard: () => () => env.active, ...props });
  return { page, env, values, themeStore };
}

test('the Appearance card previews both modes after editing and resetting a theme in place', () => {
  const { page: editor, themeStore } = adjustment();
  let preview;
  const components = {
    themeStore,
    resolveInstalledThemePreview: (_theme, dark, values) => ({ dark, color: values?.accent ?? 'blue' }),
    ThemeSwatchPreview: props => { preview = props; },
  };
  const { page } = localSettings(true, components);
  const colors = () => {
    textOn(page);
    return [preview.light.color, preview.dark.color];
  };
  assert.deepEqual(colors(), ['blue', 'blue']);
  press(editor, 'Adjust this theme');
  press(editor, 'Red');
  assert.deepEqual(colors(), ['red', 'red']);
  const classic = localSettings(false, components);
  assert.equal(classic.themeProps, undefined);
  assert.deepEqual([preview.light.color, preview.dark.color], ['blue', 'blue']);
  press(editor, 'Reset');
  assert.deepEqual(colors(), ['blue', 'blue']);
  assert.doesNotMatch(textOn(editor), /Reset/);
});

test('the open theme sheet still edits and resets after a disconnect', () => {
  const settings = localSettings();
  const { page, values } = adjustment(settings.themeProps);
  press(page, 'Adjust this theme');
  press(page, 'Red');
  settings.generation++;
  press(page, 'Blue');
  assert.equal(values.accent, 'blue');
  press(page, 'Red');
  press(page, 'Reset');
  assert.deepEqual(values, {});
  press(page, 'Blue');
  assert.equal(values.accent, 'blue');
});

test('a lock cycle invalidates the open theme sheet with an explanation', () => {
  const settings = localSettings();
  const { page, values } = adjustment(settings.themeProps);
  press(page, 'Adjust this theme');
  press(page, 'Red');
  settings.lockCount++;
  press(page, 'Reset');
  assert.equal(values.accent, 'red');
  assert.match(textOn(page), /expired/);
});

test('Appearance adjusts and resets the active theme in place and hides desktop options', () => {
  const { page, values, env } = adjustment();
  assert.match(textOn(page), /Accent/);
  assert.doesNotMatch(textOn(page), /Desktop only/);
  press(page, 'Adjust this theme');
  press(page, 'Red');
  assert.equal(values.accent, 'red');
  press(page, 'Reset');
  assert.deepEqual(values, {});
  page.aboutToDisappear();
  env.theme = null;
  assert.doesNotMatch(textOn(page), /Adjust this theme/);
});

test('a replaced theme or a retired device context invalidates the open adjustment', () => {
  for (const change of ['theme', 'context']) {
    const { page, env, values } = adjustment();
    press(page, 'Adjust this theme');
    press(page, 'Red');
    const reset = controls(page).find(c => c.label === 'Reset').press;
    if (change === 'theme') env.theme = { ...env.theme, id: 'other' };
    else env.active = false;
    reset();
    assert.equal(values.accent, 'red');
  }
});

test('direct results render only the requested settings, including third-party notices and sound reset', () => {
  const { stringsFor } = load('theme/Strings.ets');
  const calls = [];
  const { SettingsPage } = load('pages/SettingsPage.ets', {
    ...kit, ...sounds, searchWords, ...load('theme/Typography.ets'), IOS_PARITY_UI: true, TEAM_INSTANCES: false,
    getAppVersionName: () => '1.2.3', getAppVersionCode: () => 1, deviceInfo: {}, settingsGuard: () => () => true,
    yuyuUiCopy: () => ({ thirdPartyNotices: 'Notices' }), MONO_FONT_FAMILY: 'mono',
    NotificationSoundRows: props => calls.push(props.allowReset),
    HostNotificationSources: () => assert.fail('unexpected computer preferences'),
  });
  const page = Object.assign(Object.create(SettingsPage.struct.prototype), {
    store: { textSizeIndex: 2 }, subPage: 'notificationSounds', security: { locked: false }, palette: {},
    isDark: false, splitRole: 'full', strings: stringsFor('en'), scrollerOf: () => ({}), scroll: { offsetOf: () => 0 },
  });
  textOn(page);
  assert.deepEqual(calls, [true]);
  assert.equal(page.title(), 'Notification sounds');
  page.subPage = 'licenses';
  assert.match(textOn(page), /OpenHarmony SDK[\s\S]*Notices/);
  assert.equal(page.title(), 'Open source licenses');
  assert.deepEqual(calls, [true]);
});
