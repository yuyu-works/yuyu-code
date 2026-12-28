import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';

const index = readFileSync(new URL('../main/ets/pages/Index.ets', import.meta.url), 'utf8');
const bar = index.slice(index.indexOf('  // Light status-bar glyphs'), index.indexOf('  onBackPress():'));
const createPage = new Function('systemColorMode', 'resolveThemeColorModePolicy', 'AppStorage', 'MAIN_WINDOW_KEY',
  stripTypeScriptTypes('class Page { store = { themePreference: "system" }; pinnedMode() { return null; }\n' + bar + '\n}') + '\nreturn new Page();').bind(null, { show() {} }, () => ({ effectiveOverride: null }));

test('store bursts do not flood the window service during a desktop stream', async () => {
  const colors = [];
  let dark = false;
  let win = { setWindowSystemBarProperties(props) {
    colors.push(props.statusBarContentColor);
    return Promise.resolve();
  }};
  const page = createPage({ get: () => win }, 'window');
  page.isDark = () => dark;
  for (let i = 0; i < 10000; i++) page.syncStatusBar();
  assert.equal(colors.length, 1);
  dark = true;
  page.syncStatusBar();
  await setImmediate();
  page.syncStatusBar();
  assert.deepEqual(colors, ['#000000', '#FFFFFF']);
  win = { ...win };
  page.syncStatusBar();
  await setImmediate();
  assert.deepEqual(colors, ['#000000', '#FFFFFF', '#FFFFFF']);
});

test('a failed system bar update can be retried without a retry loop', async () => {
  let attempts = 0;
  const win = { async setWindowSystemBarProperties() {
    if (++attempts === 1) throw new Error('window unavailable');
  }};
  const page = createPage({ get: () => win }, 'window');
  page.isDark = () => false;
  page.syncStatusBar();
  await setImmediate();
  assert.equal(attempts, 1);
  page.syncStatusBar();
  await setImmediate();
  page.syncStatusBar();
  assert.equal(attempts, 2);
});

test('a late failure cannot invalidate a newer system bar color', async () => {
  const first = Promise.withResolvers();
  const colors = [];
  const win = { setWindowSystemBarProperties(props) {
    colors.push(props.statusBarContentColor);
    return colors.length === 1 ? first.promise : Promise.resolve();
  }};
  const page = createPage({ get: () => win }, 'window');
  let dark = false;
  page.isDark = () => dark;
  page.syncStatusBar();
  dark = true;
  page.syncStatusBar();
  first.reject(new Error('previous update failed'));
  await setImmediate();
  page.syncStatusBar();
  assert.deepEqual(colors, ['#000000', '#FFFFFF']);
});
