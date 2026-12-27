import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import {
  loadPersistedDeviceName,
  MAX_DEVICE_NAME_LENGTH,
  normalizeChosenDeviceName,
  persistChosenDeviceName,
  resolveDefaultDeviceName,
  resolveEffectiveDeviceName,
} from '../main/ets/state/DeviceNameModel.ts';

function memoryStorage(initial = '') {
  let stored = initial;
  let writes = 0;
  let removes = 0;
  return {
    storage: {
      read: () => stored,
      write: (value) => {
        stored = value;
        writes += 1;
      },
      remove: () => {
        stored = '';
        removes += 1;
      },
    },
    get value() { return stored; },
    get writes() { return writes; },
    get removes() { return removes; },
  };
}

test('device name normalization handles trimming, length limit, blank input, and factory default', () => {
  assert.equal(resolveDefaultDeviceName('HUAWEI Mate 70 Pro', 'ALN-AL00'), 'HUAWEI Mate 70 Pro');
  assert.equal(resolveDefaultDeviceName('   ', 'ALN-AL00'), 'ALN-AL00');
  assert.equal(resolveDefaultDeviceName('', ''), 'HarmonyOS');

  assert.equal(normalizeChosenDeviceName('  My Mate 70  ', 'HUAWEI Mate 70 Pro'), 'My Mate 70');
  assert.equal(normalizeChosenDeviceName('', 'HUAWEI Mate 70 Pro'), null);
  assert.equal(normalizeChosenDeviceName('   \t\n  ', 'HUAWEI Mate 70 Pro'), null);
  assert.equal(normalizeChosenDeviceName(null, 'HUAWEI Mate 70 Pro'), null);
  assert.equal(normalizeChosenDeviceName('HUAWEI Mate 70 Pro', 'HUAWEI Mate 70 Pro'), null);
  assert.equal(normalizeChosenDeviceName('  HUAWEI Mate 70 Pro  ', 'HUAWEI Mate 70 Pro'), null);

  const oversized = 'A'.repeat(MAX_DEVICE_NAME_LENGTH + 20);
  const normalizedOversized = normalizeChosenDeviceName(oversized, 'Default');
  assert.equal(normalizedOversized?.length, MAX_DEVICE_NAME_LENGTH);

  assert.equal(resolveEffectiveDeviceName('Work Phone', 'HUAWEI Mate 70 Pro'), 'Work Phone');
  assert.equal(resolveEffectiveDeviceName(null, 'HUAWEI Mate 70 Pro'), 'HUAWEI Mate 70 Pro');
  assert.equal(resolveEffectiveDeviceName('  ', ''), 'HarmonyOS');
});

test('device name persistence writes custom names, restores on cold start, and deletes key on reset', () => {
  const mem = memoryStorage();
  const factoryDefault = 'HUAWEI Mate 70 Pro';

  // Save custom name -> persisted and restored on restart.
  const saved = persistChosenDeviceName(mem.storage, '  Office Mate 70  ', factoryDefault);
  assert.equal(saved, 'Office Mate 70');
  assert.equal(mem.value, 'Office Mate 70');
  assert.equal(mem.writes, 1);
  assert.equal(mem.removes, 0);
  assert.equal(loadPersistedDeviceName(mem.storage, factoryDefault), 'Office Mate 70');

  // Restoring to factory default clears persisted key.
  const resetByDefault = persistChosenDeviceName(mem.storage, factoryDefault, factoryDefault);
  assert.equal(resetByDefault, null);
  assert.equal(mem.value, '');
  assert.equal(mem.removes, 1);
  assert.equal(loadPersistedDeviceName(mem.storage, factoryDefault), null);

  // Saving custom name again, then clearing input -> deletes persisted key.
  persistChosenDeviceName(mem.storage, 'Travel Phone', factoryDefault);
  assert.equal(mem.value, 'Travel Phone');
  const cleared = persistChosenDeviceName(mem.storage, '   ', factoryDefault);
  assert.equal(cleared, null);
  assert.equal(mem.value, '');
  assert.equal(mem.removes, 2);
});

test('Settings, AppStore, AppearancePrefs, EntryAbility, and Index wire device name and app update fixes', () => {
  const read = (rel) => readFileSync(new URL(`../main/${rel}`, import.meta.url), 'utf8');

  const prefs = read('ets/state/AppearancePrefs.ets');
  assert.match(prefs, /APPEARANCE_KEY_DEVICE_NAME/);
  assert.match(prefs, /APPEARANCE_KEY_UPDATE_LAST_CHECK_MS/);
  assert.match(prefs, /export function deleteAppearancePref/);
  assert.match(prefs, /export function loadStoredNumberPref/);

  const store = read('ets/state/AppStore.ets');
  assert.match(store, /loadAppearance\(\)[\s\S]*?loadPersistedDeviceName/);
  assert.match(store, /setChosenDeviceName\(/);
  assert.match(store, /deleteAppearancePref\(APPEARANCE_KEY_DEVICE_NAME\)/);

  const settings = read('ets/pages/SettingsPage.ets');
  // #5869: HarmonyOS release URL must point to KettuAI/harmonyos, never KettuAI/Kettu/releases.
  assert.doesNotMatch(settings, /https:\/\/github\.com\/KettuAI\/Kettu\/releases/);
  assert.match(settings, /HARMONY_GITHUB_RELEASES_URL/);
  assert.match(settings, /@StorageLink\(APP_UPDATE_STATE_KEY\)/);
  assert.match(settings, /appUpdateStore\.checkForUpdates/);
  assert.match(settings, /SoftwareUpdateCard/);
  assert.doesNotMatch(settings, /There is no update service on HarmonyOS yet/);

  // #5868: Device name row uses reactive @Component SettingsCardRow instead of pass-by-value @Builder,
  // and Dialog persists via store.setChosenDeviceName.
  assert.match(settings, /struct SettingsCardRow/);
  assert.doesNotMatch(settings, /private ItemRow\(/);
  assert.doesNotMatch(settings, /private CardRow\(/);
  assert.match(settings, /DeviceNameDialog\(\{/);
  assert.match(read('ets/yuyu/parity/YuyuYouRoute.ets'), /DeviceNameDialog\(\{/);
  assert.match(read('ets/components/DeviceNameDialog.ets'), /this\.store\.setChosenDeviceName\(this\.deviceNameDraft\)/);

  const ability = read('ets/entryability/EntryAbility.ets');
  assert.match(ability, /appUpdateStore\.initialize\(\)/);

  const index = read('ets/pages/Index.ets');
  assert.match(index, /appUpdateStore\.checkForUpdates\(false, false\)/);

  const updateStore = read('ets/state/AppUpdateStore.ets');
  assert.match(updateStore, /request\.destroy\(\)/);
});
