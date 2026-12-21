import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

import {
  appStoreFallbackError,
  builtinThemeDisplayName,
  effectiveAppLanguageTag,
  effectiveLocaleTag,
  formatCountForLanguage,
  preferredSystemLanguageTag,
  shouldRepublishNotificationForLanguage,
} from '../main/ets/state/LanguagePreferenceSync.ts';
import { STRINGS as HARMONYOS_UPSTREAM_STRINGS } from '../../../../../tools/yuyu/harmonyos-strings.mjs';

const testDir = dirname(fileURLToPath(import.meta.url));
const harmonyRoot = resolve(testDir, '../../..');
const repoRoot = resolve(harmonyRoot, '../..');

function readHarmony(relPath) {
  return readFileSync(resolve(harmonyRoot, relPath), 'utf8');
}

function readJsonStrings(relPath) {
  const parsed = JSON.parse(readHarmony(relPath));
  assert.ok(Array.isArray(parsed.string), `${relPath} must have a string array`);
  return parsed.string;
}

test('preferredSystemLanguageTag maps in-app language preferences to HarmonyOS preferred language tags', () => {
  assert.equal(preferredSystemLanguageTag('system'), 'default');
  assert.equal(preferredSystemLanguageTag(''), 'default');
  assert.equal(preferredSystemLanguageTag('  '), 'default');
  assert.equal(preferredSystemLanguageTag('zh-CN'), 'zh-CN');
  assert.equal(preferredSystemLanguageTag('zh-Hans'), 'zh-CN');
  assert.equal(preferredSystemLanguageTag('en'), 'en-US');
  assert.equal(preferredSystemLanguageTag('en-US'), 'en-US');
  assert.equal(preferredSystemLanguageTag('fr-FR'), 'default');
});

test('effectiveAppLanguageTag and effectiveLocaleTag honor explicit preferences and follow OS under system', () => {
  assert.equal(effectiveAppLanguageTag('zh-CN', 'en-US'), 'zh-CN');
  assert.equal(effectiveAppLanguageTag('en', 'zh-Hans-CN'), 'en');
  assert.equal(effectiveAppLanguageTag('system', 'zh-Hans-CN'), 'zh-CN');
  assert.equal(effectiveAppLanguageTag('system', 'en-GB'), 'en');
  assert.equal(effectiveAppLanguageTag('system', 'ja-JP'), 'en');

  assert.equal(effectiveLocaleTag('zh-CN', 'en-GB'), 'zh-CN');
  assert.equal(effectiveLocaleTag('en', 'zh-Hans-CN'), 'en-US');
  assert.equal(effectiveLocaleTag('system', 'en-GB'), 'en-GB');
  assert.equal(effectiveLocaleTag('system', 'zh-Hant-TW'), 'zh-Hant-TW');
  assert.equal(effectiveLocaleTag('system', '  '), 'zh-CN');
});

test('formatCountForLanguage and builtinThemeDisplayName localize without ambient OS dependency', () => {
  assert.equal(formatCountForLanguage(0, 'en'), '0');
  assert.equal(formatCountForLanguage(12345, 'en'), '12,345');
  assert.equal(formatCountForLanguage(12345, 'zh-CN'), '12,345');
  assert.equal(builtinThemeDisplayName('zh-CN'), '鱼鱼 Code');
  assert.equal(builtinThemeDisplayName('zh-Hans'), '鱼鱼 Code');
  assert.equal(builtinThemeDisplayName('en'), 'Yuyu Code');
  assert.equal(builtinThemeDisplayName('en-US'), 'Yuyu Code');
});

test('shouldRepublishNotificationForLanguage triggers silent republish only when language changes', () => {
  assert.equal(shouldRepublishNotificationForLanguage(null, 'en'), false);
  assert.equal(shouldRepublishNotificationForLanguage(null, 'zh-CN'), false);
  assert.equal(shouldRepublishNotificationForLanguage('en', 'en'), false);
  assert.equal(shouldRepublishNotificationForLanguage('zh-CN', 'zh-CN'), false);
  assert.equal(shouldRepublishNotificationForLanguage('en', 'zh-CN'), true);
  assert.equal(shouldRepublishNotificationForLanguage('zh-CN', 'en'), true);
});

test('appStoreFallbackError provides distinct localized Chinese and English messages for every kind', () => {
  const kinds = [
    'load_routines',
    'load_workflows',
    'load_ssh_vault',
    'load_remote_access',
    'computer_offline',
    'request_failed',
    'check_failed',
    'check_update',
    'download_update',
    'restart_update',
    'no_connected_computer',
    'theme_json_empty',
    'theme_json_too_large',
    'theme_zip_empty',
    'theme_zip_too_large',
  ];
  for (const kind of kinds) {
    const zh = appStoreFallbackError(kind, 'zh-CN');
    const en = appStoreFallbackError(kind, 'en');
    assert.ok(zh.length > 0, `zh message missing for ${kind}`);
    assert.ok(en.length > 0, `en message missing for ${kind}`);
    assert.notEqual(zh, en, `zh and en should differ for ${kind}`);
    assert.match(zh, /[\u4e00-\u9fff]/, `zh message for ${kind} should contain Chinese`);
    assert.doesNotMatch(en, /[\u4e00-\u9fff]/, `en message for ${kind} should be English`);
  }
});

test('AppScope and entry provide en_US string.json matching base and zh_CN keys', () => {
  const scopes = [
    [
      'AppScope/resources/base/element/string.json',
      'AppScope/resources/en_US/element/string.json',
      'AppScope/resources/zh_CN/element/string.json',
    ],
    [
      'entry/src/main/resources/base/element/string.json',
      'entry/src/main/resources/en_US/element/string.json',
      'entry/src/main/resources/zh_CN/element/string.json',
    ],
  ];
  for (const [basePath, enPath, zhPath] of scopes) {
    const baseEntries = readJsonStrings(basePath);
    const enEntries = readJsonStrings(enPath);
    const zhEntries = readJsonStrings(zhPath);
    const baseKeys = baseEntries.map((entry) => entry.name);
    assert.deepEqual(enEntries.map((entry) => entry.name), baseKeys, `${enPath} keys should match ${basePath}`);
    assert.deepEqual(zhEntries.map((entry) => entry.name), baseKeys, `${zhPath} keys should match ${basePath}`);
    for (const entry of enEntries) {
      assert.doesNotMatch(entry.value, /kettu/i, `${enPath} must not mention Kettu`);
      assert.doesNotMatch(entry.value, /[\u4e00-\u9fff]/, `${enPath} must stay English`);
    }
  }
  const toolSource = readFileSync(resolve(repoRoot, 'tools/yuyu/harmonyos-strings.mjs'), 'utf8');
  assert.ok(toolSource.includes("'AppScope/resources/en_US/element/string.json'"));
  assert.ok(toolSource.includes("'entry/src/main/resources/en_US/element/string.json'"));
  assert.ok(
    !HARMONYOS_UPSTREAM_STRINGS.includes('AppScope/resources/en_US/element/string.json'),
    'local en_US AppScope string.json must stay out of upstream sync STRINGS',
  );
  assert.ok(
    !HARMONYOS_UPSTREAM_STRINGS.includes('entry/src/main/resources/en_US/element/string.json'),
    'local en_US entry string.json must stay out of upstream sync STRINGS',
  );
});

test('release notes are user-facing and stale upstream/Android references are cleaned', () => {
  const settings = readHarmony('entry/src/main/ets/pages/SettingsPage.ets');
  const start = settings.indexOf('const HARMONY_RELEASES: ReleaseNoteEntry[] = [');
  const end = settings.indexOf('\n];\n', start);
  assert.ok(start >= 0 && end > start, 'HARMONY_RELEASES block should exist');
  const releasesBlock = settings.slice(start, end);

  assert.doesNotMatch(releasesBlock, /#\d+/, 'release notes must not expose PR or issue numbers');
  for (const forbidden of [
    'agentInbox',
    'AssetStoreKit',
    'AgentProvidersConfig',
    'officialDisabled',
    'SessionConfig',
    'defaultValue',
    'maxDevices = null',
    'memoryBackend',
    'RequestBar',
    'HostsView',
    'ComputerPicker',
    'ProjectPage',
    'TabTopBar',
    'Replicated the iOS',
    '复刻 iOS',
    'parity with Desktop',
    '全面对齐桌面端',
  ]) {
    assert.ok(!releasesBlock.includes(forbidden), `release notes must not include internal term "${forbidden}"`);
  }

  assert.ok(!settings.includes('download.kettu.sh'));
  assert.ok(!settings.includes('KettuAI/harmonyos'));

  const appUpdate = readHarmony('entry/src/main/ets/state/AppUpdateStore.ets');
  assert.ok(!appUpdate.includes('KettuAI/harmonyos'));

  const hugeicons = readHarmony('entry/src/main/resources/rawfile/licenses/Hugeicons-LICENSE.txt');
  assert.ok(!hugeicons.includes('YuyuIcons.kt'));
  assert.ok(!hugeicons.includes('generate-android-assets.mjs'));
  assert.ok(hugeicons.includes('https://github.com/hugeicons/hugeicons/blob/main/LICENSE.md'));
});

test('language synchronization wiring stays intact across HarmonyOS entry files', () => {
  const entryAbility = readHarmony('entry/src/main/ets/entryability/EntryAbility.ets');
  assert.ok(entryAbility.includes('i18n.System.setAppPreferredLanguage(preferredSystemLanguageTag(pref))'));
  assert.ok(entryAbility.includes('themeStore.refreshLanguage(effectiveAppLanguageTag(pref, sysLang))'));

  const appStore = readHarmony('entry/src/main/ets/state/AppStore.ets');
  assert.ok(appStore.includes('i18n.System.setAppPreferredLanguage(preferredSystemLanguageTag(pref))'));
  assert.ok(appStore.includes('accountSession.setLanguage(effectiveLang)'));
  assert.ok(appStore.includes('void refreshAccount(effectiveLang)'));
  assert.ok(appStore.includes('themeStore.refreshLanguage(effectiveLang)'));
  assert.ok(appStore.includes('this.refreshRemoteStatusLabels()'));
  assert.ok(appStore.includes('this.refreshLocalizedFallbackErrors()'));
  assert.ok(appStore.includes('this.syncNotificationsNow()'));
  assert.ok(appStore.includes('this.usageFeed?.tick()'));
  assert.ok(appStore.includes('this.remoteStatusRawByHost.set(hostId, raw)'));
  assert.ok(appStore.includes('i18n.getCalendar(this.effectiveUsageLocale())'));
  for (const hardcoded of [
    "'Failed to load routines'",
    "'Failed to load workflows'",
    "'Failed to load SSH vault'",
    "'Failed to load remote access'",
    "'Computer is offline'",
    "'Check failed'",
    "'Download failed'",
    "'Restart failed'",
  ]) {
    assert.ok(!appStore.includes(hardcoded), `AppStore.ets must not fall back to hardcoded ${hardcoded}`);
  }

  const indexPage = readHarmony('entry/src/main/ets/pages/Index.ets');
  assert.ok(indexPage.includes("@StorageLink(SYSTEM_LANGUAGE_KEY) @Watch('syncSystemLanguage') systemLanguage"));
  assert.ok(indexPage.includes('this.store.onSystemLanguageChanged()'));

  const themeStore = readHarmony('entry/src/main/ets/state/ThemeStore.ets');
  assert.ok(themeStore.includes('builtinThemeDisplayName(this.language)'));
  assert.ok(themeStore.includes('refreshLanguage(language: string): void'));
  assert.ok(!themeStore.includes("'No connected computer.'"));
  assert.ok(!themeStore.includes("'Theme JSON is empty.'"));
  assert.ok(!themeStore.includes("'Theme zip archive is empty.'"));

  const notif = readHarmony('entry/src/main/ets/state/NotificationController.ets');
  assert.ok(notif.includes('shouldRepublishNotificationForLanguage(this.lastPublishedLanguage, language)'));
  assert.ok(notif.includes('shouldRepublishNotificationForLanguage(this.lastPairingLanguage, language)'));
  assert.ok(notif.includes('isAlertOnce: silent'));
  assert.ok(notif.includes('isAlertOnce: sameCard'));

  const usageLimits = readHarmony('entry/src/main/ets/components/UsageLimitsAccountPage.ets');
  assert.ok(usageLimits.includes('formatCountForLanguage(this.today, this.language)'));
  assert.ok(!usageLimits.includes('this.today.toLocaleString()'));

  const remoteAccess = readHarmony('entry/src/main/ets/pages/RemoteAccessPage.ets');
  assert.ok(remoteAccess.includes("placeholder: this.strings.language === 'zh-CN' ? '0（自动）' : '0 (auto)'"));

  const remoteDesktop = readHarmony('entry/src/main/ets/pages/RemoteDesktopPage.ets');
  assert.ok(remoteDesktop.includes('this.desktopOutput.language = this.language'));
  const stageIdx = remoteDesktop.indexOf('struct DesktopStage');
  assert.ok(stageIdx > 0);
  const pageHeader = remoteDesktop.slice(0, stageIdx);
  const stageBody = remoteDesktop.slice(stageIdx);
  assert.ok(!pageHeader.includes("@Watch('onLanguageChanged')"), 'RemoteDesktopPage must not attach @Watch without a handler');
  assert.ok(stageBody.includes("@Prop @Watch('onLanguageChanged') language: string;"));
});
