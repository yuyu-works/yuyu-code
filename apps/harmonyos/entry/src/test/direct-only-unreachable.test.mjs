import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { controls, load, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { openApp } from './app-store.mjs';
import * as homeModel from '../main/ets/yuyu/parity/YuyuHomeModel.ts';
import * as homeText from '../main/ets/yuyu/parity/YuyuHomeText.ts';
import * as homeListText from '../main/ets/yuyu/parity/YuyuHomeListText.ts';
import * as computersModelMod from '../main/ets/yuyu/parity/YuyuComputersModel.ts';
import { AgentUpdates } from '../main/ets/yuyu/parity/YuyuAgentUpdates.ts';
import * as deviceNameModel from '../main/ets/state/DeviceNameModel.ts';
import { computersWords } from '../main/ets/yuyu/parity/YuyuComputersText.ts';
import { accountUnreachableText } from '../main/ets/yuyu/YuyuRemoteText.ts';
import { yuyuInstanceCopy } from '../main/ets/yuyu/YuyuInstanceText.ts';
import { yuyuAppText } from '../main/ets/yuyu/YuyuAppText.ts';
import { computerWaitingCount } from '../main/ets/yuyu/YuyuWaitingText.ts';
import { hostFilesCopy } from '../main/ets/yuyu/YuyuHostFilesText.ts';
import { devicePreviewText } from '../main/ets/yuyu/YuyuDeviceText.ts';
import { terminalPageText } from '../main/ets/yuyu/YuyuProjectToolsText.ts';
const { desktopStrings } = load('yuyu/RemoteDesktopStrings.ets');
import { roleText } from '../main/ets/yuyu/YuyuRoleText.ts';
import { pairingText } from '../main/ets/yuyu/YuyuPairingText.ts';
import { partsWords } from '../main/ets/yuyu/YuyuParityText.ts';
import { personalAgentCopy } from '../main/ets/yuyu/YuyuPersonalAgentText.ts';
import { movedNotice, RECORD_SINCE_KEY } from '../main/ets/yuyu/YuyuWorkflowRecord.ts';
import { sourceRowLine } from '../main/ets/yuyu/YuyuWorkflowWords.ts';
import { withSessionChanges } from '../main/ets/state/SessionUpdates.ts';
import { asksToStart } from '../main/ets/yuyu/YuyuWorkflowSuggestion.ts';
const { workNode } = load('yuyu/parity/YuyuListActions.ets', kit);
import { projectWork } from '../main/ets/yuyu/parity/YuyuProjectListModel.ts';
const sessionReasonText = () => '';

const { LIGHT_PALETTE } = load('theme/Palette.ets', kit);
const { stringsFor } = load('theme/Strings.ets');
const hostAdmin = load('theme/HostAdminStrings.ets', kit);
const providersThemes = load('theme/ProvidersThemesStrings.ets', kit);
const relayCombo = load('theme/RelayComboStrings.ets', kit);
const sessionStr = load('theme/SessionStrings.ets', kit);
const connectionSponsor = load('yuyu/ConnectionStrings.ets', kit);
const mcpStr = load('theme/McpStrings.ets', kit);
const projectStr = load('theme/ProjectStrings.ets', kit);
const homeNewSession = load('theme/HomeNewSessionStrings.ets', kit);
const botV2Str = load('theme/BotV2Strings.ets', kit);
const damagedStr = load('theme/DamagedPairingsStrings.ets', kit);
const hostStorage = load('yuyu/HostStorageStrings.ets', kit);
const typography = load('theme/Typography.ets');
const metrics = load('theme/Metrics.ets', { LengthMetrics: { vp: n => n } });

const RELAY_REGION_SOURCE = stripTypeScriptTypes(
  readFileSync(new URL('../main/ets/state/RelayRegionStore.ets', import.meta.url), 'utf8')
    .replace(/^import[\s\S]*?;\r?\n/gm, '').replace(/^export /gm, ''),
);
const relayRegionFactory = new Function(
  ...Object.keys(kit),
  'http', 'fileIo', 'preferences', 'accountSession', 'accountScopeKey',
  'AppStorage', 'setTimeout', 'clearTimeout', 'pinnedPing', 'pinnedHttpGet', 'systemDateTime',
  `${RELAY_REGION_SOURCE}\nreturn relayRegions;`,
);

function createRealRelayRegionStore() {
  const snapshots = [];
  const timers = [];
  const noopHttp = {
    RequestMethod: { GET: 'GET' },
    HttpDataType: { STRING: 'STRING' },
    createHttp: () => ({ request: async () => ({ responseCode: 204 }), destroy() {} }),
  };
  const noopFileIo = {
    OpenMode: { CREATE: 1, TRUNC: 2, READ_WRITE: 4 },
    accessSync: () => false,
    readTextSync: () => '',
    openSync: () => ({ fd: 0 }),
    closeSync() {},
    fsyncSync() {},
    writeSync: () => 0,
    renameSync() {},
  };
  const noopPrefs = {
    getPreferencesSync: () => ({ getSync: (_k, f) => f, putSync() {}, flush: async () => {} }),
  };
  const account = {
    state: { status: 'signedOut' },
    sessionGeneration: 1,
    hasRelayToken: false,
    discardRelayToken() {},
    relayToken: async () => null,
  };
  const store = relayRegionFactory(
    ...Object.values(kit),
    noopHttp, noopFileIo, noopPrefs, account, () => '',
    { setOrCreate: (_k, s) => snapshots.push(s) },
    (fn, ms) => { const t = { fn, ms }; timers.push(t); return t; },
    t => { const i = timers.indexOf(t); if (i >= 0) timers.splice(i, 1); },
    async () => null, async () => null,
    { getUptime: () => Date.now(), TimeType: { STARTUP: 0 } },
  );
  return { store, snapshots, timers };
}

const flushTurns = async (count = 6) => {
  for (let i = 0; i < count; i++) {
    await new Promise(resolve => setImmediate(resolve));
  }
};

const waitForHostRelayStatus = async (relayRegions, hostId, timeoutMs = 2000) => {
  const deadline = Date.now() + timeoutMs;
  let status = relayRegions.hostRelayStatus(hostId);
  while (status === null && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 0));
    status = relayRegions.hostRelayStatus(hostId);
  }
  return status;
};

// Real 32-byte Ed25519 public key encoded as base64url (same shape as real paired computers).
const REAL_PUBLIC_KEY = Uint8Array.from({ length: 32 }, (_, i) => (i * 7 + 13) & 0xff);
const REAL_HOST_ID = kit.encodeBase64Url(REAL_PUBLIC_KEY);
const HOST_ID = 'aaaaaaaaaaaaaaaaaaaaaaaaaa';

const baseHost = (overrides = {}) => ({
  id: REAL_HOST_ID,
  name: 'Studio Mac',
  platform: 'darwin',
  version: '0.2.21',
  connection: 'offline',
  signal: 'unreachable',
  latencyMs: null,
  addresses: ['192.168.1.20'],
  activeSessions: 0,
  needsYouCount: 0,
  pairedAt: 1000,
  ...overrides,
});

const ZH_HOME_PHONE = '它没开中继，手机要和它在同一个 Wi-Fi。';
const ZH_LONG_PHONE = '它没开中继，手机要和它在同一个 Wi-Fi。已经在同一个 Wi-Fi 的话，看看那台电脑的防火墙有没有放行鱼鱼 Code。';
const EN_LONG_DEVICE = 'Its relay is off, so this device needs to be on the same Wi-Fi. If it already is, check that the computer’s firewall allows Yuyu Code.';

function loadUiPages(relayRegions) {
  const { HomeSource } = load('yuyu/parity/YuyuHomeSource.ets', {
    ...kit, ...homeModel, withSessionChanges, asksToStart, workNode, projectWork,
    openRequestHeadline: () => '',
    accountScopeKey: () => 'official',
    accountSession: { state: { status: 'signedIn', error: '' }, sessionGeneration: 1 },
  });
  const { YuyuHomePage } = load('yuyu/parity/YuyuHomePage.ets', {
    ...kit, ...homeModel, ...homeText, ...homeListText, ...projectStr, ...homeNewSession, ...botV2Str, ...typography,
    partsWords, personalAgentCopy, sessionReasonText, movedNotice, RECORD_SINCE_KEY, sourceRowLine,
    SYSTEM_REDUCE_MOTION_KEY: 'reduceMotion', backSteps: { claim() { return () => {}; } },
    curves: { springMotion: () => ({}) },
    PopEntry: { row: () => ({}) }, homeCardLine: () => ({}), workflowCard: () => ({}),
  });
  const { YuyuComputersPage } = load('yuyu/parity/YuyuComputersPage.ets', {
    ...kit, ...hostAdmin, ...providersThemes, ...connectionSponsor, ...mcpStr, ...damagedStr,
    ...sessionStr, ...typography, ...metrics,
    ...computersModelMod, computersWords, yuyuInstanceCopy, yuyuAppText, computerWaitingCount,
    Scroller: class {}, $pulledUp: false,
    hostFilesCopy, devicePreviewText, terminalPageText, desktopStrings, pairingText, partsWords,
    stringsFor, PRO_RELAY: false, IOS_PARITY_UI: true,
    accountSession: { state: { status: 'signedIn' } },
    instanceStore: { state: { activeId: 'official', policy: {} } },
    securityLock: { lockCount: 0 },
    relayRegions,
    emptyRelaySnapshot: () => ({ rows: [], ownRows: [], sponsorRows: [] }),
    emptyInstanceSnapshot: () => ({ activeId: 'official', policy: {} }),
    emptyAccountComputers: () => ({ status: 'signedOut', computers: [] }),
    emptyOwnRelayComputers: () => ({ status: 'idle', computers: [] }),
    emptySecuritySnapshot: () => ({ locked: false }),
    hostMemoryPercent: () => 0, formatLoadPercent: n => String(n), formatDiskBytes: n => String(n),
    formatSponsorRouteLabel: () => '', sanitizeOfficialRegionLabel: () => '',
    computerFigure: () => undefined,
    pairingScope: () => 'scope', MAX_COMPUTER_PICKS: 10,
    refreshAccountComputers: async () => {}, refreshOwnRelayComputers: async () => {},
  });
  const { HostViewPage } = load('pages/HostViewPage.ets', {
    ...kit, ...hostAdmin, ...providersThemes, ...relayCombo, ...projectStr, ...hostStorage, ...typography,
    hostFilesCopy, devicePreviewText, terminalPageText, desktopStrings, roleText,
    PRO_RELAY: false, MONO_FONT_FAMILY: 'mono', $r: x => x,
    minTouchRegion: () => ({}),
    RolesProtocol: class { async editable() { return false; } },
    rolesUnsupported: () => true,
    Scroller: class {},
    emptyRelaySnapshot: () => ({ rows: [], ownRows: [], sponsorRows: [], rdNodes: [] }),
    relayRegions,
    sanitizeOfficialRegionLabel: () => '', platformDisplayName: () => 'macOS',
    updateTargetVersion: () => undefined, storageDestination: () => undefined, ownRelayDisplayName: s => s,
  });
  const { HostsView } = load('pages/HostsView.ets', {
    ...kit, ...relayCombo, ...sessionStr, ...connectionSponsor, ...typography,
    accountUnreachableText, yuyuInstanceCopy, desktopStrings, pairingText,
    PRO_RELAY: false, IOS_PARITY_UI: false, MONO_FONT_FAMILY: 'mono',
    YuyuType: { section: { size: 12.5 } }, Scroller: class {},
    emptyRelaySnapshot: () => ({ rows: [], ownRows: [], sponsorRows: [], rdNodes: [] }),
    relayRegions,
    computeHostStats: () => ({ running: 0, needsYou: 0, projects: 0, totalSessions: 0 }),
    computerRemoval: () => null, formatRelayName: () => '', formatSystemLine: () => 'macOS', platformDisplayName: () => 'macOS',
    ownRelayDisplayName: s => s,
  });
  return { HomeSource, YuyuHomePage, YuyuComputersPage, HostViewPage, HostsView };
}

test('hasUsableHostRelay and isDirectOnlyUnreachableHost handle legacy/implicit cloud, explicit empty groups, own relays, restarting, and terminal reasons', () => {
  assert.equal(typeof kit.isDirectOnlyUnreachableHost, 'function');
  assert.equal(typeof kit.hasUsableHostRelay, 'function');
  assert.equal(typeof kit.isPhoneDeviceType, 'function');
  assert.equal(typeof kit.directOnlyUnreachableDetailText, 'function');
  // liveStatus parameter was removed from hasUsableHostRelay.
  assert.equal(kit.hasUsableHostRelay.length, 1);

  // 1. All relays off (undefined or explicit empty groups without own relays) -> direct-only unreachable is true.
  assert.equal(kit.hasUsableHostRelay(undefined), false);
  assert.equal(kit.hasUsableHostRelay({ id: HOST_ID, urls: [], groups: [] }), false);
  assert.equal(kit.isDirectOnlyUnreachableHost({
    host: baseHost(),
    recordKnown: true,
    relay: undefined,
    hasDirectAddress: true,
  }), true);
  assert.equal(kit.isDirectOnlyUnreachableHost({
    host: baseHost(),
    recordKnown: true,
    relay: { id: HOST_ID, urls: [], groups: [] },
    hasDirectAddress: true,
  }), true);

  // 2. Implicit cloud relay (`{ id, urls: [] }` with omitted `groups`) -> has relay, never flagged as relay off.
  assert.equal(kit.hasUsableHostRelay({ id: HOST_ID, urls: [] }), true);
  assert.equal(kit.isDirectOnlyUnreachableHost({
    host: baseHost(),
    recordKnown: true,
    relay: { id: HOST_ID, urls: [] },
    hasDirectAddress: true,
  }), false);

  // 3. Explicit cloud relay (`urls` or `groups` including `official` with empty `urls`) -> false.
  assert.equal(kit.isDirectOnlyUnreachableHost({
    host: baseHost(),
    recordKnown: true,
    relay: { id: HOST_ID, urls: ['https://relay.yuyucode.com'] },
    hasDirectAddress: true,
  }), false);
  assert.equal(kit.isDirectOnlyUnreachableHost({
    host: baseHost(),
    recordKnown: true,
    relay: { id: HOST_ID, urls: [], groups: ['official'] },
    hasDirectAddress: true,
  }), false);
  assert.equal(kit.isDirectOnlyUnreachableHost({
    host: baseHost(),
    recordKnown: true,
    relay: { id: HOST_ID, urls: [], groups: ['community'] },
    hasDirectAddress: true,
  }), false);

  // 4. Self-hosted (own) relay only (own, owns, or legacy own URL with empty groups) -> false.
  assert.equal(kit.isDirectOnlyUnreachableHost({
    host: baseHost(),
    recordKnown: true,
    relay: { id: HOST_ID, urls: ['https://relay.example.com'], groups: [] },
    hasDirectAddress: true,
  }), false);
  assert.equal(kit.isDirectOnlyUnreachableHost({
    host: baseHost(),
    recordKnown: true,
    relay: { id: HOST_ID, urls: [], own: { url: 'https://relay.example.com' }, groups: [] },
    hasDirectAddress: true,
  }), false);
  assert.equal(kit.isDirectOnlyUnreachableHost({
    host: baseHost(),
    recordKnown: true,
    relay: { id: HOST_ID, urls: [], owns: [{ url: 'https://relay.example.com' }], groups: [] },
    hasDirectAddress: true,
  }), false);

  // 5. Restarting for update -> false; not restarting -> true.
  assert.equal(kit.isDirectOnlyUnreachableHost({
    host: baseHost(),
    recordKnown: true,
    relay: undefined,
    hasDirectAddress: true,
    restarting: true,
  }), false);
  assert.equal(kit.isDirectOnlyUnreachableHost({
    host: baseHost(),
    recordKnown: true,
    relay: undefined,
    hasDirectAddress: true,
    restarting: false,
  }), true);

  // 6. Missing / unread / unknown record or missing direct address -> false.
  assert.equal(kit.isDirectOnlyUnreachableHost({
    host: baseHost(),
    recordKnown: false,
    relay: undefined,
    hasDirectAddress: true,
  }), false);
  assert.equal(kit.isDirectOnlyUnreachableHost({
    host: undefined,
    recordKnown: true,
    relay: undefined,
    hasDirectAddress: true,
  }), false);
  assert.equal(kit.isDirectOnlyUnreachableHost({
    host: baseHost({ addresses: [] }),
    recordKnown: true,
    relay: undefined,
    hasDirectAddress: false,
  }), false);

  // 7. Connecting, reconnecting, connected, or plain offline -> false.
  for (const patch of [
    { signal: 'connecting' },
    { signal: 'reconnecting' },
    { signal: 'offline' },
    { connection: 'direct', signal: 'connected' },
    { connection: 'relay', signal: 'connected' },
  ]) {
    assert.equal(kit.isDirectOnlyUnreachableHost({
      host: baseHost(patch),
      recordKnown: true,
      relay: undefined,
      hasDirectAddress: true,
    }), false, JSON.stringify(patch));
  }

  // 8. Removed / rejected / other_account / version / policy / account reasons -> false.
  for (const connectionReason of ['removed', 'rejected', 'other_account', 'update_host', 'update_client', 'company_relay', 'account_unreachable']) {
    assert.equal(kit.isDirectOnlyUnreachableHost({
      host: baseHost({ connectionReason }),
      recordKnown: true,
      relay: undefined,
      hasDirectAddress: true,
    }), false, connectionReason);
  }

  // 9. Device type & exact bilingual copy checks.
  assert.equal(kit.isPhoneDeviceType('phone'), true);
  assert.equal(kit.isPhoneDeviceType('Phone'), true);
  assert.equal(kit.isPhoneDeviceType('tablet'), false);
  assert.equal(kit.isPhoneDeviceType('2in1'), false);
  assert.equal(kit.isPhoneDeviceType(undefined), false);

  assert.equal(kit.directOnlyUnreachableDetailText('zh-CN', true), ZH_LONG_PHONE);
  assert.equal(
    kit.directOnlyUnreachableDetailText('zh-CN', false),
    '它没开中继，这台设备要和它在同一个 Wi-Fi。已经在同一个 Wi-Fi 的话，看看那台电脑的防火墙有没有放行鱼鱼 Code。',
  );
  assert.equal(
    kit.directOnlyUnreachableDetailText('en', true),
    'Its relay is off, so your phone needs to be on the same Wi-Fi. If it already is, check that the computer’s firewall allows Yuyu Code.',
  );
  assert.equal(kit.directOnlyUnreachableDetailText('en', false), EN_LONG_DEVICE);
});

test('real AppStore + real RelayRegionStore with 32-byte public-key host id stays direct-only across ticks and distinguishes relay shapes', async () => {
  const realRelayId = await kit.relayHostId(REAL_PUBLIC_KEY);
  const { store: realRelayRegions } = createRealRelayRegionStore();
  let deviceType = 'phone';
  const { store } = openApp(new Map(), {
    AgentUpdates,
    ...deviceNameModel,
    refreshAccountComputers: async () => null,
    refreshOwnRelayComputers: async () => null,
    relayRegions: realRelayRegions,
    deviceInfo: { get deviceType() { return deviceType; }, marketName: 'Mate', productModel: 'M1', osFullName: 'HarmonyOS' },
  });
  store.hostsRead = false;
  store.hostsUnread = false;
  store.unreadableHostIds = [];
  store.hosts = [baseHost()];
  store.savedHosts.set(REAL_HOST_ID, {
    id: REAL_HOST_ID, hostKey: REAL_HOST_ID, name: 'Studio Mac', platform: 'darwin', version: '0.2.21',
    route: 'direct', addresses: [{ host: '192.168.1.20', port: 4433 }], relay: undefined,
  });

  // Before paired records finish loading -> false.
  assert.equal(store.isDirectOnlyUnreachableHost(REAL_HOST_ID), false);

  // Loaded + real RelayRegionStore (unregistered host defaults hostRelayStatus to usesOfficial: true after async id resolution).
  store.hostsRead = true;
  await realRelayRegions.registerOwnRelays([]);
  assert.equal(store.isDirectOnlyUnreachableHost(REAL_HOST_ID), true);
  // Trigger the real async relayHostId lookup (as HostViewPage / hostRelayCapabilities does) and wait for it to resolve.
  const initialRelayStatus = await waitForHostRelayStatus(realRelayRegions, REAL_HOST_ID);
  // Confirm the real RelayRegionStore indeed falls back to usesOfficial: true for this unregistered 32-byte host id.
  assert.deepEqual(initialRelayStatus, { ownOrigin: null, usesOfficial: true });
  // Even after several ticks, direct-only unreachable MUST remain true.
  assert.equal(store.isDirectOnlyUnreachableHost(REAL_HOST_ID), true);

  assert.equal(store.isPhoneDevice(), true);
  deviceType = 'tablet';
  assert.equal(store.isPhoneDevice(), false);
  deviceType = 'phone';

  // Storage unreadable / damaged record -> false.
  store.hostsUnread = true;
  assert.equal(store.isDirectOnlyUnreachableHost(REAL_HOST_ID), false);
  store.hostsUnread = false;
  store.unreadableHostIds = [REAL_HOST_ID];
  assert.equal(store.isDirectOnlyUnreachableHost(REAL_HOST_ID), false);
  store.unreadableHostIds = [];
  assert.equal(store.isDirectOnlyUnreachableHost(REAL_HOST_ID), true);

  // `{ id, urls: [] }` with omitted `groups` -> cloud relay enabled -> false.
  store.savedHosts.get(REAL_HOST_ID).relay = { id: realRelayId, urls: [] };
  await realRelayRegions.registerOwnRelays([store.savedHosts.get(REAL_HOST_ID).relay]);
  await flushTurns(2);
  assert.equal(store.isDirectOnlyUnreachableHost(REAL_HOST_ID), false);

  // `{ id, urls: [], groups: [] }` with no own relay -> relay off -> true.
  store.savedHosts.get(REAL_HOST_ID).relay = { id: realRelayId, urls: [], groups: [] };
  await realRelayRegions.registerOwnRelays([store.savedHosts.get(REAL_HOST_ID).relay]);
  await flushTurns(2);
  assert.equal(store.isDirectOnlyUnreachableHost(REAL_HOST_ID), true);

  // `{ id, urls: [], groups: ['official'] }` -> cloud relay enabled -> false.
  store.savedHosts.get(REAL_HOST_ID).relay = { id: realRelayId, urls: [], groups: ['official'] };
  await realRelayRegions.registerOwnRelays([store.savedHosts.get(REAL_HOST_ID).relay]);
  await flushTurns(2);
  assert.equal(store.isDirectOnlyUnreachableHost(REAL_HOST_ID), false);

  // Own relay only (`groups: []` + own / owns) -> false.
  store.savedHosts.get(REAL_HOST_ID).relay = { id: realRelayId, urls: [], groups: [], own: { url: 'https://my.relay.example' } };
  await realRelayRegions.registerOwnRelays([store.savedHosts.get(REAL_HOST_ID).relay]);
  await flushTurns(2);
  assert.equal(store.isDirectOnlyUnreachableHost(REAL_HOST_ID), false);

  store.savedHosts.get(REAL_HOST_ID).relay = { id: realRelayId, urls: [], groups: [], owns: [{ url: 'https://my.relay.example' }] };
  await realRelayRegions.registerOwnRelays([store.savedHosts.get(REAL_HOST_ID).relay]);
  await flushTurns(2);
  assert.equal(store.isDirectOnlyUnreachableHost(REAL_HOST_ID), false);

  // All relays turned off again -> true; then reconnects -> false.
  store.savedHosts.get(REAL_HOST_ID).relay = undefined;
  await realRelayRegions.registerOwnRelays([]);
  await flushTurns(2);
  assert.equal(store.isDirectOnlyUnreachableHost(REAL_HOST_ID), true);
  store.hosts = [baseHost({ connection: 'direct', signal: 'connected' })];
  assert.equal(store.isDirectOnlyUnreachableHost(REAL_HOST_ID), false);

  // Demo host is never flagged.
  store.hosts = [baseHost()];
  store.demoHosts.add(REAL_HOST_ID);
  assert.equal(store.isDirectOnlyUnreachableHost(REAL_HOST_ID), false);
});

test('restarting for update hides direct-only hint across Home, Computers, HostViewPage, and HostsView until timeout, and invalidates HomeSource cache', async () => {
  const { store: realRelayRegions } = createRealRelayRegionStore();
  let deviceType = 'phone';
  const { store } = openApp(new Map(), {
    AgentUpdates,
    ...deviceNameModel,
    refreshAccountComputers: async () => null,
    refreshOwnRelayComputers: async () => null,
    relayRegions: realRelayRegions,
    deviceInfo: { get deviceType() { return deviceType; }, marketName: 'Mate', productModel: 'M1', osFullName: 'HarmonyOS' },
  });
  store.hostsRead = true;
  store.hostsUnread = false;
  store.unreadableHostIds = [];
  store.hosts = [baseHost()];
  store.hostOfflineSince = { [REAL_HOST_ID]: Date.now() - 60000 };
  store.hostProjectsByHost = { [REAL_HOST_ID]: [] };
  store.savedHosts.set(REAL_HOST_ID, {
    id: REAL_HOST_ID, hostKey: REAL_HOST_ID, name: 'Studio Mac', platform: 'darwin', version: '0.2.21',
    route: 'direct', addresses: [{ host: '192.168.1.20', port: 4433 }], relay: undefined,
  });
  // Resolve real 32-byte host id inside real RelayRegionStore so hostRelayStatus returns usesOfficial: true.
  await realRelayRegions.registerOwnRelays([]);
  assert.deepEqual(
    await waitForHostRelayStatus(realRelayRegions, REAL_HOST_ID),
    { ownOrigin: null, usesOfficial: true },
  );

  const { HomeSource, YuyuHomePage, YuyuComputersPage, HostViewPage, HostsView } = loadUiPages(realRelayRegions);
  const homeSource = new HomeSource();
  const retried = [];

  const homeBox = new homeModel.HomeInputBox(homeSource.read(store, '', 'zh-CN'));
  const homePage = open(YuyuHomePage, {
    inputBox: homeBox,
    inputVersion: 1,
    language: 'zh-CN',
    palette: LIGHT_PALETTE,
    textSizeIndex: 5,
    onRetry: id => retried.push(id),
  });
  const compPage = open(YuyuComputersPage, {
    store,
    palette: LIGHT_PALETTE,
    strings: stringsFor('zh-CN'),
    choice: REAL_HOST_ID,
    pairingsRead: true,
    facts: [],
    devices: { status: 'signedOut', computers: [] },
    own: { status: 'idle', computers: [] },
    instance: { activeId: 'official', policy: {} },
    account: { status: 'signedIn' },
    regions: { rows: [], ownRows: [], sponsorRows: [] },
    adding: false,
  });
  const viewPage = open(HostViewPage, {
    store,
    hostId: REAL_HOST_ID,
    palette: LIGHT_PALETTE,
    strings: stringsFor('zh-CN'),
    scroll: { offsetOf: () => 0, moved() {} },
    routeId: 1,
  });
  const hostsView = open(HostsView, {
    store,
    palette: LIGHT_PALETTE,
    strings: stringsFor('zh-CN'),
  });
  hostsView.detailHostId = REAL_HOST_ID;
  hostsView.detailOpen = true;
  hostsView.build = () => hostsView.HostDetailSheet();

  // 1. Direct-only unreachable (not restarting, after RelayRegionStore async ticks) -> all four views show the hint.
  let homeTextOut = textOn(homePage);
  assert.ok(homeTextOut.includes('连不上这台电脑'), homeTextOut);
  assert.ok(homeTextOut.includes(ZH_HOME_PHONE), homeTextOut);
  assert.ok(homeTextOut.includes('重试'), homeTextOut);
  const retryControl = controls(homePage).find(c => c.label.includes('连不上这台电脑'));
  assert.ok(retryControl);
  retryControl.press();
  assert.deepEqual(retried.splice(0), [REAL_HOST_ID]);

  assert.ok(textOn(compPage).includes(ZH_LONG_PHONE));
  assert.equal(textOn(compPage).includes(computersWords('zh-CN').away), false);
  assert.ok(textOn(viewPage).includes(ZH_LONG_PHONE));
  assert.ok(textOn(hostsView).includes(ZH_LONG_PHONE));

  // 2. Host starts restarting for an update (mutating only tracker + hostUpdatesRevision, NOT store.hosts).
  const startedAt = Date.now();
  store.hostUpdateTrackersByHost = {
    [REAL_HOST_ID]: {
      restartSession: { fromVersion: '0.2.21', targetVersion: '0.2.22', startedAt, sawDisconnect: true },
    },
  };
  store.hostUpdatesRevision++;

  assert.equal(store.isDirectOnlyUnreachableHost(REAL_HOST_ID), false);
  const restartingInput = homeSource.read(store, '', 'zh-CN');
  assert.equal(restartingInput.readings[0].directOnlyUnreachable, false);
  homeBox.current = restartingInput;
  homePage.inputVersion++;
  homePage.syncInput();
  assert.equal(textOn(homePage).includes('它没开中继'), false);
  assert.equal(textOn(compPage).includes('它没开中继'), false);
  assert.ok(textOn(compPage).includes(computersWords('zh-CN').restarting));
  assert.equal(textOn(viewPage).includes('它没开中继'), false);
  assert.equal(textOn(hostsView).includes('它没开中继'), false);

  // Also test phase === 'restarting' without restartSession.
  store.hostUpdateTrackersByHost = {
    [REAL_HOST_ID]: { status: { phase: 'restarting', currentVersion: '0.2.21' } },
  };
  store.hostUpdatesRevision++;
  assert.equal(store.isDirectOnlyUnreachableHost(REAL_HOST_ID), false);
  assert.equal(homeSource.read(store, '', 'zh-CN').readings[0].directOnlyUnreachable, false);

  // 3. Restart times out -> hostUpdatesRevision bumps (still without changing store.hosts) -> HomeSource recomputes and all four show the hint again.
  store.hostUpdateTrackersByHost = {
    [REAL_HOST_ID]: {
      restartSession: {
        fromVersion: '0.2.21',
        targetVersion: '0.2.22',
        startedAt: Date.now() - kit.DEFAULT_RESTART_TIMEOUT_MS - 1000,
        sawDisconnect: true,
      },
    },
  };
  store.hostUpdatesRevision++;

  assert.equal(store.isDirectOnlyUnreachableHost(REAL_HOST_ID), true);
  const timedOutInput = homeSource.read(store, '', 'zh-CN');
  assert.equal(timedOutInput.readings[0].directOnlyUnreachable, true);
  homeBox.current = timedOutInput;
  homePage.inputVersion++;
  homePage.syncInput();
  assert.ok(textOn(homePage).includes(ZH_HOME_PHONE));
  assert.ok(textOn(compPage).includes(ZH_LONG_PHONE));
  assert.ok(textOn(viewPage).includes(ZH_LONG_PHONE));
  assert.ok(textOn(hostsView).includes(ZH_LONG_PHONE));

  // Tablet + en wording still uses "this device".
  deviceType = 'tablet';
  homePage.language = 'en';
  homeBox.current = homeSource.read(store, '', 'en');
  homePage.inputVersion++;
  homePage.syncInput();
  assert.ok(textOn(homePage).includes('Its relay is off, so this device needs to be on the same Wi-Fi.'));
  compPage.strings = stringsFor('en');
  assert.ok(textOn(compPage).includes(EN_LONG_DEVICE));

  // Relay re-enabled with implicit `{ id, urls: [] }` -> all four hide the hint.
  deviceType = 'phone';
  store.savedHosts.get(REAL_HOST_ID).relay = { id: await kit.relayHostId(REAL_PUBLIC_KEY), urls: [] };
  store.hosts = store.hosts.slice();
  homePage.language = 'zh-CN';
  homeBox.current = homeSource.read(store, '', 'zh-CN');
  homePage.inputVersion++;
  homePage.syncInput();
  compPage.strings = stringsFor('zh-CN');
  assert.equal(textOn(homePage).includes('它没开中继'), false);
  assert.equal(textOn(compPage).includes('它没开中继'), false);
  assert.ok(textOn(compPage).includes(computersWords('zh-CN').away));
  assert.equal(textOn(viewPage).includes('它没开中继'), false);
  assert.equal(textOn(hostsView).includes('它没开中继'), false);
  homePage.aboutToDisappear?.();
  compPage.aboutToDisappear?.();
  viewPage.aboutToDisappear?.();
  hostsView.aboutToDisappear?.();
});
