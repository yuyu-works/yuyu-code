import assert from 'node:assert/strict';
import test from 'node:test';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { controls, load, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { openApp } from './app-store.mjs';
import * as homeModel from '../main/ets/yuyu/parity/YuyuHomeModel.ts';
import * as homeText from '../main/ets/yuyu/parity/YuyuHomeText.ts';
import * as computersModelMod from '../main/ets/yuyu/parity/YuyuComputersModel.ts';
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

const HOST_ID = 'aaaaaaaaaaaaaaaaaaaaaaaaaa';
const baseHost = (overrides = {}) => ({
  id: 'h1',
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

test('isDirectOnlyUnreachableHost distinguishes all-off from official/own relays, missing records, connecting, and terminal reasons', () => {
  assert.equal(typeof kit.isDirectOnlyUnreachableHost, 'function');
  assert.equal(typeof kit.hasUsableHostRelay, 'function');
  assert.equal(typeof kit.isPhoneDeviceType, 'function');
  assert.equal(typeof kit.directOnlyUnreachableDetailText, 'function');

  // 1. All relays off + direct address + unreachable + no reason -> true.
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

  // 2. Official / community relay enabled (0.2.14-0.2.19 legacy urls-only and modern groups-only) -> false.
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

  // 3. Self-hosted (own) relay enabled (legacy url, own, owns, or liveStatus) -> false.
  assert.equal(kit.isDirectOnlyUnreachableHost({
    host: baseHost(),
    recordKnown: true,
    relay: { id: HOST_ID, urls: ['https://relay.example.com'] },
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
  assert.equal(kit.isDirectOnlyUnreachableHost({
    host: baseHost(),
    recordKnown: true,
    relay: undefined,
    liveStatus: { ownOrigin: 'https://relay.example.com', usesOfficial: false },
    hasDirectAddress: true,
  }), false);

  // 4. Missing / unread / unknown record or missing direct address -> false (never treat unknown as off).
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

  // 5. Connecting, reconnecting, connected, or plain offline -> false.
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

  // 6. Removed / rejected / other_account / version / policy / account reasons -> false.
  for (const connectionReason of ['removed', 'rejected', 'other_account', 'update_host', 'update_client', 'company_relay', 'account_unreachable']) {
    assert.equal(kit.isDirectOnlyUnreachableHost({
      host: baseHost({ connectionReason }),
      recordKnown: true,
      relay: undefined,
      hasDirectAddress: true,
    }), false, connectionReason);
  }

  // 7. Device type & exact bilingual copy checks.
  assert.equal(kit.isPhoneDeviceType('phone'), true);
  assert.equal(kit.isPhoneDeviceType('Phone'), true);
  assert.equal(kit.isPhoneDeviceType('tablet'), false);
  assert.equal(kit.isPhoneDeviceType('2in1'), false);
  assert.equal(kit.isPhoneDeviceType(undefined), false);

  assert.equal(
    kit.directOnlyUnreachableDetailText('zh-CN', true),
    '它没开中继，手机要和它在同一个 Wi-Fi。已经在同一个 Wi-Fi 的话，看看那台电脑的防火墙有没有放行鱼鱼 Code。',
  );
  assert.equal(
    kit.directOnlyUnreachableDetailText('zh-CN', false),
    '它没开中继，这台设备要和它在同一个 Wi-Fi。已经在同一个 Wi-Fi 的话，看看那台电脑的防火墙有没有放行鱼鱼 Code。',
  );
  assert.equal(
    kit.directOnlyUnreachableDetailText('en', true),
    'Its relay is off, so your phone needs to be on the same Wi-Fi. If it already is, check that the computer’s firewall allows Yuyu Code.',
  );
  assert.equal(
    kit.directOnlyUnreachableDetailText('en', false),
    'Its relay is off, so this device needs to be on the same Wi-Fi. If it already is, check that the computer’s firewall allows Yuyu Code.',
  );
});

test('YuyuHomePage shows the short direct-only hint below unreachable without affecting Retry and hides it when relay returns or host connects', () => {
  const { YuyuHomePage } = load('yuyu/parity/YuyuHomePage.ets', {
    ...kit, ...homeModel, ...homeText, ...projectStr, ...homeNewSession, ...botV2Str, ...typography,
    partsWords, personalAgentCopy, sessionReasonText, movedNotice, RECORD_SINCE_KEY, sourceRowLine,
    SYSTEM_REDUCE_MOTION_KEY: 'reduceMotion', backSteps: { claim() { return () => {}; } },
    curves: { springMotion: () => ({}) },
    PopEntry: { row: () => ({}) }, homeCardLine: () => ({}), workflowCard: () => ({}),
  });

  const retried = [];
  const makeInput = (hostOverrides, readingOverrides, isPhone = true) => ({
    hosts: [baseHost(hostOverrides)],
    readings: [{ hostId: 'h1', phase: 'ready', ...readingOverrides }],
    sessions: [],
    projectsByHost: { h1: [] },
    bots: [],
    isPhone,
  });

  // Phone + zh-CN + direct-only unreachable -> shows short phone line, Retry still works.
  const page = open(YuyuHomePage, {
    input: makeInput({}, { directOnlyUnreachable: true }, true),
    language: 'zh-CN',
    palette: LIGHT_PALETTE,
    textSizeIndex: 5,
    onRetry: id => retried.push(id),
  });
  let words = textOn(page);
  assert.ok(words.includes('连不上这台电脑'), words);
  assert.ok(words.includes('它没开中继，手机要和它在同一个 Wi-Fi。'), words);
  assert.ok(words.includes('重试'), words);
  const retryControl = controls(page).find(c => c.label.includes('连不上这台电脑'));
  assert.ok(retryControl);
  retryControl.press();
  assert.deepEqual(retried.splice(0), ['h1']);

  // Tablet + en -> uses "this device".
  page.language = 'en';
  page.input = makeInput({}, { directOnlyUnreachable: true }, false);
  page.update();
  words = textOn(page);
  assert.ok(words.includes('Its relay is off, so this device needs to be on the same Wi-Fi.'), words);

  // Relay re-enabled (directOnlyUnreachable: false) -> hint disappears, Retry remains.
  page.language = 'zh-CN';
  page.input = makeInput({}, { directOnlyUnreachable: false }, true);
  page.update();
  words = textOn(page);
  assert.ok(words.includes('连不上这台电脑'), words);
  assert.equal(words.includes('它没开中继'), false, words);
  assert.ok(words.includes('重试'), words);

  // Reconnected -> neither unreachable nor hint appears.
  page.input = makeInput({ connection: 'direct', signal: 'connected' }, { directOnlyUnreachable: false }, true);
  page.update();
  words = textOn(page);
  assert.equal(words.includes('它没开中继'), false, words);
});

test('YuyuComputersPage, HostViewPage, and HostsView show the long direct-only message only when direct-only unreachable', () => {
  const host = baseHost();
  let directOnly = true;
  let phoneDevice = true;
  const store = {
    hosts: [host],
    hostById: id => store.hosts.find(h => h.id === id),
    hostSignal: h => h.signal ?? (h.connection === 'offline' ? 'offline' : 'connected'),
    hostOnline: id => {
      const h = store.hostById(id);
      return !!h && h.connection !== 'offline' && h.signal !== 'unreachable';
    },
    isHostConnected: id => store.hostOnline(id),
    hostConnectionGeneration: () => 1,
    hostOfflineSince: { h1: Date.now() - 60000 },
    hostUpdateTrackersByHost: {},
    hostDetailsByHost: {},
    hostDetails: () => undefined,
    hostLoadState: () => undefined,
    isHostLoadSupported: () => false,
    hostRelayCapabilities: () => ({ hasOfficial: false, hasCommunity: false, hasOwn: false, ownPinned: false, ownOrigin: null, ownRelays: [] }),
    savedHostRelay: () => undefined,
    isDirectOnlyUnreachableHost: id => id === 'h1' && directOnly,
    isPhoneDevice: () => phoneDevice,
    hostProjectsByHost: { h1: [] },
    sessions: [],
    subSessions: [],
    taskSessions: [],
    botSessions: [],
    tasks: [],
    bots: [],
    deviceJoins: [],
    frontPairingRequest: null,
    pendingAsksBySession: {},
    hostAdminRevision: 0,
    hostsUnread: false, unreadableHostIds: [], removableHostIds: [], hostCopyProblem: '',
    failedListHosts: [], sessionListReads: {}, homeListReads: {}, sessionCardListReady: () => true,
    textSizeIndex: 4,
    planLimitDisplayMode: 'used',
    effectiveDeviceName: () => 'Mate',
    hostClockNow: () => Date.now(),
    globalNeedItems: () => [],
    hostRichAgents: () => [],
    hostRichAgentsByHost: {},
    hostAgentsByHost: {},
    sessionsForHost: () => [],
    reconnect() {},
    probeHostFiles: async () => false,
    loadHostAdminCore: async () => {},
    startWatchingHostLoad() {},
    stopWatchingHostLoad() {},
    refreshDevices() {},
    onHostEvent: () => () => {},
    setDeviceJoinsViewing() {},
    hostRecordings: () => [],
    activeHostUpdate: () => undefined,
    hostPairingKey: () => 'pair-1',
    fleetUpdateSummary: () => kit.summarizeFleetUpdates([]),
    agentUpdates: () => ({ groups: () => [], running: () => false, summary: () => ({ available: 0, running: 0, failed: 0, hosts: [] }) }),
    hostUpdateBusy: () => false, hostUpdateErrorByHost: {}, fleetSkippedHosts: {}, hostUpdateSupportedByHost: {},
  };

  // 1. YuyuComputersPage (parity Computer detail)
  const { YuyuComputersPage } = load('yuyu/parity/YuyuComputersPage.ets', {
    ...kit, ...hostAdmin, ...providersThemes, ...connectionSponsor, ...mcpStr, ...damagedStr,
    ...sessionStr, ...typography, ...metrics,
    ...computersModelMod, computersWords, yuyuInstanceCopy, yuyuAppText, computerWaitingCount, Scroller: class {}, $pulledUp: false,
    hostFilesCopy, devicePreviewText, terminalPageText, desktopStrings, pairingText, partsWords,
    stringsFor, PRO_RELAY: false, IOS_PARITY_UI: true,
    accountSession: { state: { status: 'signedIn' } },
    instanceStore: { state: { activeId: 'official', policy: {} } },
    securityLock: { lockCount: 0 },
    relayRegions: { snapshot: () => ({ rows: [], ownRows: [], sponsorRows: [] }) },
    emptyRelaySnapshot: () => ({ rows: [], ownRows: [], sponsorRows: [] }),
    emptyInstanceSnapshot: () => ({ activeId: 'official', policy: {} }),
    emptyAccountComputers: () => ({ status: 'signedOut', computers: [] }),
    emptyOwnRelayComputers: () => ({ status: 'idle', computers: [] }),
    emptySecuritySnapshot: () => ({ locked: false }),
    trackerIsRestarting: () => false, trackerIsRestartTimedOut: () => false,
    hostMemoryPercent: () => 0, formatLoadPercent: n => String(n), formatDiskBytes: n => String(n),
    formatSponsorRouteLabel: () => '', sanitizeOfficialRegionLabel: () => '',
    computerFigure: () => undefined,
    pairingScope: () => 'scope', MAX_COMPUTER_PICKS: 10,

  });
  const compPage = open(YuyuComputersPage, {
    store,
    palette: LIGHT_PALETTE,
    strings: stringsFor('zh-CN'),
    choice: 'h1',
    pairingsRead: true,
    facts: [],
    devices: { status: 'signedOut', computers: [] },
    own: { status: 'idle', computers: [] },
    instance: { activeId: 'official', policy: {} },
    account: { status: 'signedIn' },
    regions: { rows: [], ownRows: [], sponsorRows: [] },
    adding: false,
  });
  let compText = textOn(compPage);
  assert.ok(compText.includes('它没开中继，手机要和它在同一个 Wi-Fi。已经在同一个 Wi-Fi 的话，看看那台电脑的防火墙有没有放行鱼鱼 Code。'), compText);
  assert.equal(compText.includes(computersWords('zh-CN').away), false, compText);

  phoneDevice = false;
  compPage.strings = stringsFor('en');
  compText = textOn(compPage);
  assert.ok(compText.includes('Its relay is off, so this device needs to be on the same Wi-Fi. If it already is, check that the computer’s firewall allows Yuyu Code.'), compText);

  directOnly = false;
  compPage.strings = stringsFor('zh-CN');
  compText = textOn(compPage);
  assert.equal(compText.includes('它没开中继'), false, compText);
  assert.ok(compText.includes(computersWords('zh-CN').away), compText);

  // 2. HostViewPage (classic Computer detail)
  directOnly = true;
  phoneDevice = true;
  const { HostViewPage } = load('pages/HostViewPage.ets', {
    ...kit, ...hostAdmin, ...providersThemes, ...relayCombo, ...projectStr, ...hostStorage, ...typography,
    hostFilesCopy, devicePreviewText, terminalPageText, desktopStrings, roleText,
    PRO_RELAY: false, MONO_FONT_FAMILY: 'mono', $r: x => x,
    minTouchRegion: () => ({}),
    RolesProtocol: class { async editable() { return false; } },
    rolesUnsupported: () => true,
    Scroller: class {},
    emptyRelaySnapshot: () => ({ rows: [], ownRows: [], sponsorRows: [], rdNodes: [] }),
    relayRegions: { snapshot: () => ({ rows: [], ownRows: [], sponsorRows: [], rdNodes: [] }), hostRelayStatus: () => null, allowsRdRelay: () => false },
    sanitizeOfficialRegionLabel: () => '', platformDisplayName: () => 'macOS',
    updateTargetVersion: () => undefined, storageDestination: () => undefined, ownRelayDisplayName: s => s,

  });
  const viewPage = open(HostViewPage, {
    store,
    hostId: 'h1',
    palette: LIGHT_PALETTE,
    strings: stringsFor('zh-CN'),
    scroll: { offsetOf: () => 0, moved() {} },
    routeId: 1,
  });
  let viewText = textOn(viewPage);
  assert.ok(viewText.includes('它没开中继，手机要和它在同一个 Wi-Fi。已经在同一个 Wi-Fi 的话，看看那台电脑的防火墙有没有放行鱼鱼 Code。'), viewText);
  directOnly = false;
  viewText = textOn(viewPage);
  assert.equal(viewText.includes('它没开中继'), false, viewText);

  // 3. HostsView HostDetailSheet (classic Computers detail sheet)
  directOnly = true;
  phoneDevice = true;
  const { HostsView } = load('pages/HostsView.ets', {
    ...kit, ...relayCombo, ...sessionStr, ...connectionSponsor, ...typography,
    accountUnreachableText, yuyuInstanceCopy, desktopStrings, pairingText,
    PRO_RELAY: false, IOS_PARITY_UI: false, MONO_FONT_FAMILY: 'mono',
    YuyuType: { section: { size: 12.5 } }, Scroller: class {},
    emptyRelaySnapshot: () => ({ rows: [], ownRows: [], sponsorRows: [], rdNodes: [] }),
    relayRegions: { snapshot: () => ({ rows: [], ownRows: [], sponsorRows: [], rdNodes: [] }), hostRelayStatus: () => null, allowsRdRelay: () => false },
    computeHostStats: () => ({ running: 0, needsYou: 0, projects: 0, totalSessions: 0 }),
    computerRemoval: () => null, formatRelayName: () => '', formatSystemLine: () => 'macOS', platformDisplayName: () => 'macOS',
    ownRelayDisplayName: s => s,

  });
  const hostsView = open(HostsView, {
    store,
    palette: LIGHT_PALETTE,
    strings: stringsFor('zh-CN'),
  });
  hostsView.detailHostId = 'h1';
  hostsView.detailOpen = true;
  // Render HostDetailSheet directly through a tiny wrapper build to inspect the detail sheet text.
  hostsView.build = () => hostsView.HostDetailSheet();
  let detailText = textOn(hostsView);
  assert.ok(detailText.includes('它没开中继，手机要和它在同一个 Wi-Fi。已经在同一个 Wi-Fi 的话，看看那台电脑的防火墙有没有放行鱼鱼 Code。'), detailText);
  directOnly = false;
  detailText = textOn(hostsView);
  assert.equal(detailText.includes('它没开中继'), false, detailText);
});


test('AppStore.isDirectOnlyUnreachableHost respects hostsRead, hostsUnread, unreadableHostIds, saved relay changes, and reconnect', () => {
  let deviceType = 'phone';
  const { store } = openApp(new Map(), {
    deviceInfo: { get deviceType() { return deviceType; }, marketName: 'Mate', productModel: 'M1', osFullName: 'HarmonyOS' },
  });
  store.hostsRead = false;
  store.hostsUnread = false;
  store.unreadableHostIds = [];
  store.hosts = [baseHost()];
  store.savedHosts.set('h1', {
    id: 'h1', hostKey: 'h1', name: 'Studio Mac', platform: 'darwin', version: '0.2.21',
    route: 'direct', addresses: [{ host: '192.168.1.20', port: 4433 }], relay: undefined,
  });

  // 1. Before paired records finish loading -> false (never treat unknown as relay off).
  assert.equal(store.isDirectOnlyUnreachableHost('h1'), false);

  // 2. Loaded + readable + direct address + no relay + unreachable -> true.
  store.hostsRead = true;
  assert.equal(store.isDirectOnlyUnreachableHost('h1'), true);
  assert.equal(store.isPhoneDevice(), true);
  deviceType = 'tablet';
  assert.equal(store.isPhoneDevice(), false);

  // 3. Storage unreadable or host record damaged -> false.
  store.hostsUnread = true;
  assert.equal(store.isDirectOnlyUnreachableHost('h1'), false);
  store.hostsUnread = false;
  store.unreadableHostIds = ['h1'];
  assert.equal(store.isDirectOnlyUnreachableHost('h1'), false);
  store.unreadableHostIds = [];
  assert.equal(store.isDirectOnlyUnreachableHost('h1'), true);

  // 4. Computer enables official/community or own relay -> immediately becomes false.
  store.savedHosts.get('h1').relay = { id: HOST_ID, urls: ['https://relay.yuyucode.com'] };
  assert.equal(store.isDirectOnlyUnreachableHost('h1'), false);
  store.savedHosts.get('h1').relay = { id: HOST_ID, urls: [], own: { url: 'https://my.relay' }, groups: [] };
  assert.equal(store.isDirectOnlyUnreachableHost('h1'), false);

  // 5. Computer turns off last relay again -> true; then reconnects -> false.
  store.savedHosts.get('h1').relay = undefined;
  assert.equal(store.isDirectOnlyUnreachableHost('h1'), true);
  store.hosts = [baseHost({ connection: 'direct', signal: 'connected' })];
  assert.equal(store.isDirectOnlyUnreachableHost('h1'), false);

  // 6. Demo host is never flagged.
  store.hosts = [baseHost()];
  store.demoHosts.add('h1');
  assert.equal(store.isDirectOnlyUnreachableHost('h1'), false);
});
