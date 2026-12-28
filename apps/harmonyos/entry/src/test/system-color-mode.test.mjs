// The system is told the mode the app shows, and what it then says back is not taken for the phone's (#295).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { FOLLOW_SETTLE_MS, SystemColorMode } from '../main/ets/state/SystemColorMode.ts';

function system(t) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const phone = { dark: false, told: [], published: [] };
  const mode = new SystemColorMode();
  const port = {
    tell: (value) => phone.told.push(value),
    phoneIsDark: () => phone.dark,
    publishPhoneIsDark: (dark) => phone.published.push(dark),
  };
  return { mode, port, phone, settle: () => t.mock.timers.tick(FOLLOW_SETTLE_MS) };
}

test('the setting read at start is told once the page is loaded, and each change once', (t) => {
  const { mode, port, phone } = system(t);
  mode.show('dark');
  assert.deepEqual(phone.told, []);
  assert.equal(mode.saysPhoneMode(), true);
  mode.attach(port);
  mode.show('dark');
  mode.show('light');
  assert.deepEqual(phone.told, ['dark', 'light']);
});

test('an app that follows the phone tells nothing', (t) => {
  const { mode, port, phone } = system(t);
  mode.show(null);
  mode.attach(port);
  assert.deepEqual(phone.told, []);
  assert.equal(mode.saysPhoneMode(), true);
});

test('what the system says while it was told a mode is not the phone\'s, and System reads the phone again', (t) => {
  const { mode, port, phone, settle } = system(t);
  mode.attach(port);
  mode.show('dark');
  assert.equal(mode.saysPhoneMode(), false);
  phone.dark = true;
  settle();
  assert.deepEqual(phone.published, []);
  mode.show(null);
  assert.equal(mode.saysPhoneMode(), true);
  settle();
  assert.deepEqual(phone.told, ['dark', null]);
  assert.deepEqual(phone.published, [true]);
});

test('a mode chosen right after System is not overwritten', (t) => {
  const { mode, port, phone, settle } = system(t);
  mode.attach(port);
  mode.show('dark');
  mode.show(null);
  mode.show('light');
  settle();
  assert.deepEqual(phone.published, []);
});

test('the app tells its mode when the setting or the theme changes, and takes the phone\'s only then', () => {
  const read = (path) => readFileSync(new URL(`../main/ets/${path}`, import.meta.url), 'utf8');
  const sync = read('pages/Index.ets').match(/\n  syncStatusBar\(\): void \{[\s\S]*?\n  \}/)[0];
  assert.match(sync, /^[^;]*systemColorMode\.show\(resolveThemeColorModePolicy\(/);
  const ability = read('entryability/EntryAbility.ets');
  assert.match(ability.slice(ability.indexOf('loadContent(')), /systemColorMode\.attach\(/);
  assert.match(ability, /private syncColorMode\([^)]*\): void \{\s*if \(!systemColorMode\.saysPhoneMode\(\)\) return;/);
});
