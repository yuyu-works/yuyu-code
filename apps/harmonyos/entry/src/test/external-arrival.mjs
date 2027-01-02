import { settingsRouteIndex } from '../main/ets/state/SettingsTrail.ts';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { load } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { SettingsScroll } from '../main/ets/state/SettingsScroll.ts';
import * as copy from '../main/ets/yuyu/YuyuMarketText.ts';
import { targetComputerNotPairedText } from '../main/ets/yuyu/YuyuWorkflowText.ts';
import { RECORD_SINCE_KEY, RECORD_SINCE_UNSET } from '../main/ets/yuyu/YuyuWorkflowRecord.ts';
import { routineCardsEnabled } from '../main/ets/yuyu/parity/YuyuRoutineCards.ts';

// Run both system entry points and their real Want parser. Stub only platform initialization.
function abilityFor(page, parts) {
  const source = readFileSync(new URL('../main/ets/entryability/EntryAbility.ets', import.meta.url), 'utf8');
  const code = stripTypeScriptTypes(source.replace(/^import\b[\s\S]*?;$/gm, '')
    .replace(/^export (?:default )?/gm, ''));
  const noop = () => {};
  const startup = { initialize: noop, ensureStorageInitialized: noop };
  const names = {
    ...kit, NOTIFICATION_INLINE_REPLY_KEY: 'kettuReplyText', UIAbility: class {}, PENDING_NOTIFICATION_ACTION_STORAGE_KEY: 'notice', BuildProfile: { DEBUG: false },
    PersistentStorage: { persistProp: noop }, RECORD_SINCE_KEY, RECORD_SINCE_UNSET,
    AppStorage: { get: () => 1, setOrCreate: (_key, value) => { page.pendingDeepLink = value; } },
    securityLock: { ...startup, lockIfDue() {} }, notificationController: { ...startup, takePress: () => null },
    registerHarmonyCrypto: noop, initializeAppearancePrefs: noop, initializeDeviceCache: noop,
    accountSession: {}, accountScopeKey: () => 'official', relayVault: () => ({}),
    initializeOwnRelayDiscovery: noop, initializeInstanceStore: noop, readManagedDevicePolicy: noop,
    accountAvatarStore: startup, botAvatarImageStore: startup, observeAccountState: noop, initializeDrafts: noop,
    initializeOfflineShares: noop, appUpdateStore: startup, themeStore: startup, initializeAccount: noop,
    crashReports: { start: noop }, initializeTeams: noop, relayRegions: startup, ...parts,
  };
  const ability = new Function(...Object.keys(names), code + '\nreturn new EntryAbility();')(...Object.values(names));
  return Object.assign(ability, {
    context: {}, applyAppPreferredLanguage: noop, observeNetwork: noop, observeFoldStatus: noop,
    observeSystemReduceMotion: noop, completeSignInFrom: noop, syncColorMode: noop, syncFontScale: noop, syncLanguage: noop,
  });
}

export function launch(parts = {}, abilityParts = {}) {
  let seq = 0;
  const restored = Promise.withResolvers();
  const messages = [];
  const store = {
    selectedHostId: null, hosts: [], hostsUnread: false, unreadableHostIds: [],
    hostById: id => store.hosts.find(h => h.id === id),
    hasPairedHost: id => store.hosts.some(h => h.id === id),
    accountChanged() {}, dropArtifactLink() {}, setForeground() {},
    restoreHosts: () => restored.promise, showToast: message => messages.push(message),
    setDesktopLocked() {}, attachBotAvatarImages() {}, attachArtifactTitles() {},
    onHostEvent() {}, loadAppearance() {}, loadOfflineBotShares() {}, syncNotificationsNow() {},
  };
  const { Index } = load('pages/Index.ets', {
    // This harness mounts the classic tab controller unless a shell is supplied.
    ...kit, ...copy, targetComputerNotPairedText, routineCardsEnabled, IOS_PARITY_UI: false, SettingsScroll, settingsRouteIndex, accountSession: { state: {} }, backSteps: { tick: () => ++seq },
    emptyInstanceSnapshot: () => ({}), emptySecuritySnapshot: () => ({ locked: false }),
    notificationController: {}, updateSessionCard() {},
    closedShareSheet: () => ({}), deviceCache: () => null, botAvatarImageStore: {}, artifactTitles: {},
    themeStore: { attachUIContext() {}, initialize() {} }, instanceStore: { activePolicy: () => ({}) },
    securityLock: { isLocked: false },
    appUpdateStore: { checkForUpdates() {} }, $rawfile: () => '', ...parts,
  });
  const page = Object.assign(new Index.struct(), {
    store, strings: () => ({ language: 'en' }), getUIContext: () => ({
      setKeyboardAvoidMode() {}, getFont: () => ({ registerFont() {} }),
    }),
    syncStatusBar() {}, syncHostNetwork() {}, syncActiveMainTab() {},
    applyDemoLaunch() {}, consumePairingLink() {}, consumeTeamInvite() {}, consumeNotificationAction() {},
    consumeSystemShare() {}, onTeamsChanged() {}, splashActive: false,
  });
  const ability = abilityFor(page, abilityParts);
  const want = (path, cold = false) => {
    const input = { uri: 'yuyu://marketplace/' + path };
    if (cold) ability.onCreate(input);
    else ability.onNewWant(input);
  };
  return { page, messages, restored, want, ability };
}
