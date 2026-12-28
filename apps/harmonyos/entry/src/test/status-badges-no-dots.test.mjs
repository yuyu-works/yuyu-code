import assert from 'node:assert/strict';
import test from 'node:test';
import { SettingsScroll } from '../main/ets/state/SettingsScroll.ts';
import { ownRelayProblemText, yuyuAppText } from '../main/ets/yuyu/YuyuAppText.ts';
import { devicePreviewText } from '../main/ets/yuyu/YuyuDeviceText.ts';
import { terminalPageText } from '../main/ets/yuyu/YuyuProjectToolsText.ts';
import { hostFilesCopy } from '../main/ets/yuyu/YuyuHostFilesText.ts';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import * as sessionInfo from '../main/ets/state/SessionInfoModel.ts';
import * as promptCache from '../main/ets/state/PromptCacheModel.ts';
import * as usageFormat from '../main/ets/state/UsageLimitsFormat.ts';
import * as usageModel from '../main/ets/state/UsageLimitsModel.ts';
import { botWorkAskedInChats } from '../main/ets/state/RequestStore.ts';
import { yuyuUiCopy } from '../main/ets/yuyu/YuyuUiCopy.ts';
import * as yuyuRemoteAccess from '../main/ets/yuyu/YuyuRemoteAccess.ts';
import * as yuyuRemoteText from '../main/ets/yuyu/YuyuRemoteText.ts';
import { hostRenamedText } from '../main/ets/yuyu/YuyuHostText.ts';
import { rpcFailureWords } from '../main/ets/yuyu/YuyuServerCopy.ts';
import * as botHelpers from '../main/ets/state/BotHelpers.ts';
import { botAsksText, personalAgentCopy } from '../main/ets/yuyu/YuyuPersonalAgentText.ts';
import { PendingActionTracker } from '../main/ets/yuyu/YuyuPendingActions.ts';
import { pendingErrorMessage } from '../main/ets/yuyu/YuyuPendingText.ts';
import * as teamText from '../main/ets/yuyu/YuyuTeamViewText.ts';
import { usageLimitsText } from '../main/ets/state/UsageLimitsFormat.ts';
import { all, load, open, textNodes, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { waiting } from '../../../yuyu_kit/src/test/asking-store.mjs';

const palette = {
  app: '#ffffff', desk: '#fafafa', card: '#ffffff', raised: '#ffffff', subtle: '#f5f5f5',
  codeBlock: '#f0f0f0', ink: '#111111', ink2: '#444444', ink3: '#777777', faint: '#999999',
  line: '#cccccc', lineSubtle: '#dddddd', lineStrong: '#aaaaaa',
  primaryBg: '#111111', primaryInk: '#ffffff', onFill: '#ffffff', inkFill: '#111111',
  control: '#2563eb', controlTint: '#eff6ff',
  online: '#16a34a', ok: '#15803d', success: '#15803d', successTint: '#ecfdf5',
  warning: '#b45309', warningTint: '#fef3c7',
  danger: '#cc0000', dangerStrong: '#aa0000', dangerTint: '#ffeeee', dangerBorder: '#ffaaaa',
  att: '#b45309', attDot: '#d97706', attTint: '#fff7ed', attRing: '#f59e0b',
  info: '#48525f', infoTint: '#f1f2f4', violet: '#7c3aed', violetTint: '#f5f3ff',
  disabled: '#aaaaaa', limitWarn: '#b45309', limitBad: '#cc0000',
  fox: '#ea580c',
};

/** Finds any rendered small dot (Circle or rounded <= 10x10 Row/Column with fill/backgroundColor). */
function findStatusDots(page) {
  const dots = [];
  for (const kind of ['Circle', 'Row', 'Column']) {
    for (const set of all(page, kind)) {
      const w = set.width?.[0];
      const h = set.height?.[0];
      if (typeof w !== 'number' || typeof h !== 'number') continue;
      if (w > 10 || h > 10 || Math.abs(w - h) > 0.5) continue;
      if (kind === 'Circle') {
        if (set.fill?.[0]) dots.push({ kind, w, h, color: set.fill[0] });
      } else {
        const r = set.borderRadius?.[0];
        const bg = set.backgroundColor?.[0];
        if (typeof r === 'number' && r >= w / 2 - 0.5 && bg && bg !== 'Color.Transparent') {
          dots.push({ kind, w, h, r, color: bg });
        }
      }
    }
  }
  return dots;
}

function makeParts(extra = {}) {
  const base = {
    ...kit,
    ...sessionInfo,
    ...promptCache,
    ...usageFormat,
    ...usageModel,
    usageLimitsForAgent: () => ({ agent: null, limits: null }),
    usageLimitsWindows: () => [],
    ...botHelpers,
    botWorkAskedInChats,
    devicePreviewText, hostFilesCopy, terminalPageText, yuyuUiCopy,
    ...teamText,
    usageLimitsText,
    $r: (name) => name,
    LengthMetrics: { vp: (n) => n },
    MONO_FONT_FAMILY: 'monospace',
    BOTTOM_INSET_KEY: 'bottom_inset',
    PRO_RELAY: false,
    scaledFont: (size) => size,
    resolveProtectedPalette: () => palette,
    showAppToast: () => {},
    copyPlainText: () => {},
    relativeTimeText: () => '1m ago',
    platformDisplayName: (p) => p || 'macOS',
    agentMarkMedia: () => null,
    parseMarketWireEvent: () => null,
    UsageFormat: { tokens: (n) => String(n), cost: (n) => `$${n}` },
    usageText: (lang, en, zh) => (lang === 'zh-CN' ? zh : en),
    usageFilterStrings: () => ({ hosts: '电脑', agents: '智能体', scope: '范围', metric: '指标', done: '完成', allHosts: '全部', allAgents: '全部', reset: '重置', title: '筛选', computer: '电脑', agent: '智能体' }),
    usageFilterCount: () => 0,
    usageOptionTitle: (opt) => opt.name,
    relayRegions: { snapshot: () => ({ rows: [] }), hostRelayChain: () => [], getPreferredRegion: () => null },
    desktopTileWidth: () => 80,
    setTimeout: () => 1,
    clearTimeout: () => {},
    setInterval: () => 1,
    clearInterval: () => {},
    ...extra,
  };
  for (const rel of [
    'theme/HostAdminStrings.ets',
    'theme/ProvidersThemesStrings.ets',
    'theme/BotStrings.ets',
    'theme/BotV2Strings.ets',
    'yuyu/YuyuBotStatus.ets',
    'theme/OverviewStrings.ets',
    'theme/RelayComboStrings.ets',
    'yuyu/RemoteDesktopStrings.ets',
    'theme/TerminalDevicesStrings.ets',
    'theme/GitFilesStrings.ets',
    'theme/ProjectStrings.ets',
    'theme/RequestStrings.ets',
    'theme/WorkflowStrings.ets',
    'yuyu/YuyuBotDiscard.ets',
    'components/RequestCopy.ets',
    'components/ReviewItemTitle.ets',
    'components/OverviewReviewTypes.ets',
    'components/BotBadges.ets',
  ]) {
    Object.assign(base, load(rel, base));
  }
  return new Proxy(base, {
    get(target, prop) {
      if (prop in target) return target[prop];
      if (typeof prop === 'string' && /^[A-Z]/.test(prop)) return () => {};
      return undefined;
    },
  });
}

test('ContextSheet MCP server status renders tinted label without leading colored dot', () => {
  const { ContextSheet } = load('components/ContextSheet.ets', makeParts());
  const store = {
    onPhoneClock: (_, at) => at,
    textSizeIndex: 2,
    reduceMotion: true,
    activeSummary: { hostId: 'mac', agentId: 'claude', agentName: 'Claude', model: 'Opus', modelName: 'Opus' },
    activeThread: { sessionId: 'mac/s1', entries: [] },
    activeHost: { id: 'mac', name: 'Mac', signal: 'online' },
    activeConfig: { options: [], commands: [] },
    activeSessionCost: null,
    activeUsage: null,
    usageLimits: { cards: [] },
    usageLimitHosts: {},
    hostById: () => ({ id: 'mac', name: 'Mac', signal: 'online' }),
    isHostConnected: () => true,
    isLive: () => true,
    onHostEvent: () => () => {},
    hostSignal: () => 'connected',
    isHostLoadSupported: () => false,
    loadHostAdminCore: async () => {},
    savedHostRelay: () => 'auto',
    startWatchingHostLoad: () => {},
    stopWatchingHostLoad: () => {},
    hostAdminRevision: 0,
    hostAgentsByHost: {},
    hostRichAgentsByHost: {},
    hostProjectsByHost: {},
    hostLoadByHost: {},
    hostUpdateTrackersByHost: {},
    hostRemoteAccessByHost: {},
    sessions: [],
    formatModelChoiceLabel: (_hostId, _agentId, model) => model ?? null,
    formatEffortChoiceLabel: (_hostId, _agentId, _model, effort) => effort ?? null,
    requestHost: async () => null,
    hostAdminCall: async () => null,
    sessionMcpAction: async () => {},
  };
  const sheet = open(ContextSheet, {
    store,
    sessionId: 'mac/s1',
    palette,
    strings: { language: 'zh-CN' },
  });
  sheet.mcpServers = [
    {
      serverId: 'srv-1',
      name: 'GitHub',
      title: 'GitHub',
      project: false,
      off: false,
      heldChangeCount: 0,
      toolCount: 12,
      state: { kind: 'running' },
    },
    {
      serverId: 'srv-2',
      name: 'Linear',
      title: 'Linear',
      project: false,
      off: false,
      heldChangeCount: 0,
      toolCount: 4,
      state: { kind: 'needs-sign-in' },
    },
    {
      serverId: 'srv-3',
      name: 'Broken',
      title: 'Broken',
      project: false,
      off: false,
      heldChangeCount: 0,
      toolCount: 0,
      state: { kind: 'error', reason: 'Auth failed' },
    },
  ];
  const shown = textOn(sheet);
  assert.ok(shown.includes('已连接'), `expected 已连接 in: ${shown}`);
  assert.ok(shown.includes('需要登录'), `expected 需要登录 in: ${shown}`);
  assert.ok(shown.includes('Auth failed'), `expected Auth failed in: ${shown}`);
  assert.deepEqual(findStatusDots(sheet), [], 'ContextSheet must not draw status dots beside MCP state labels');
  // Status label itself carries tinted pill background
  const tintedTexts = all(sheet, 'Text').filter((t) => t.backgroundColor?.[0] === palette.successTint);
  assert.ok(tintedTexts.length >= 1, 'Connected status label should render with successTint pill background');
  sheet.aboutToDisappear?.();
});

test('TeamGroupTitle, RemoteDesktopPanel, UsageLimitsAccountPage, and BotStatusCapsuleButton render status text without dots', () => {
  const parts = makeParts();

  // 1. TeamGroupTitle
  const { TeamGroupTitle } = load('components/TeamParts.ets', parts);
  const group = open(TeamGroupTitle, { title: 'Waiting', count: 2, hasDot: true, palette, textSizeIndex: 2 });
  assert.ok(textOn(group).includes('Waiting'));
  assert.deepEqual(findStatusDots(group), [], 'TeamGroupTitle must not draw leading dot');

  // 2. RemoteDesktopPanel
  const { RemoteDesktopPanel } = load('components/RemoteDesktopPanel.ets', parts);
  const rd = open(RemoteDesktopPanel, {
    computer: 'Mac Studio', holder: '', connection: 'Direct · 12 ms', live: true,
    facts: [], palette, language: 'zh-CN',
  });
  assert.ok(textOn(rd).includes('Direct · 12 ms'));
  assert.deepEqual(findStatusDots(rd), [], 'RemoteDesktopPanel status must not draw leading dot');

  // 3. UsageLimitsAccountPage
  const { UsageLimitsAccountPage } = load('components/UsageLimitsAccountPage.ets', parts);
  const usagePage = open(UsageLimitsAccountPage, {
    card: {
      id: 'c1', provider: false, title: 'Pro', subtitle: '', accountLabel: 'Pro', planName: 'Pro',
      note: '', statusLine: '', state: 'ok', windows: [], balances: [], resets: null, hostLines: [],
      places: [
        { hostId: 'mac', hostName: 'MacBook', harnessName: 'Claude', agentName: 'Claude', connected: true },
        { hostId: 'box', hostName: 'Build Box', harnessName: 'Claude', agentName: 'Claude', connected: false },
      ],
    },
    palette, language: 'zh-CN', textSizeIndex: 2,
  });
  const usageTextOut = textOn(usagePage);
  assert.ok(usageTextOut.includes('已连接'), `UsageLimitsAccountPage should show text status: ${usageTextOut}`);
  assert.ok(usageTextOut.includes('离线'), `UsageLimitsAccountPage should show offline text status: ${usageTextOut}`);
  assert.deepEqual(findStatusDots(usagePage), [], 'UsageLimitsAccountPage must not draw connection dots');

  // 4. BotStatusCapsuleButton
  const { BotStatusCapsuleButton } = load('components/BotAVComponents.ets', parts);
  const cap = open(BotStatusCapsuleButton, {
    paused: false, waitingCount: 3, activeCount: 0, palette, lang: 'zh-CN', textSizeIndex: 2, reduceMotion: true,
  });
  assert.ok(textOn(cap).includes('3'));
  assert.deepEqual(findStatusDots(cap), [], 'BotStatusCapsuleButton must not draw dot beside waiting count');

  // 5. UsageFilterSheet (UsageFilters.ets host option online/offline)
  const { UsageFilterSheet } = load('components/UsageFilters.ets', parts);
  const uf = open(UsageFilterSheet, {
    hosts: [
      { id: 'mac', name: 'MacBook', value: '$1', online: true },
      { id: 'box', name: 'Build Box', value: '$2', online: false },
    ],
    agents: [],
    hostId: 'mac',
    agentId: '',
    scope: 'all',
    metric: 'cost',
    palette,
    language: 'zh-CN',
    textSizeIndex: 2,
  });
  assert.ok(textOn(uf).includes('离线'), 'UsageFilterSheet should show text offline pill');
  assert.deepEqual(findStatusDots(uf), [], 'UsageFilterSheet must not draw host online/offline dots');
});

test('OverviewPage tier headers, HostViewPage/HostsView route status, and FileEditorPage dirty state render without dots', () => {
  const parts = makeParts({
    OverviewDetailPage: () => {},
    TeamWaitingCard: () => {},
    ReviewItemTitle: () => {},
    OverviewAlertStrip: () => {},
    OverviewPanoramaView: () => {},
    OverviewResolvedView: () => {},
    wrapBuilder: (b) => b,
    ComponentContent: class {},
  });

  // 1. OverviewPage TierSectionHeader
  const { OverviewPage } = load('pages/OverviewPage.ets', parts);
  const ovStore = waiting();
  const ov = open(OverviewPage, {
    store: ovStore, palette, strings: { language: 'zh-CN' },
    getUIContext: () => ({ getPromptAction: () => ({ async openMenu() {} }) }),
  });
  assert.ok(textOn(ov).includes('卡住了') || textOn(ov).includes('Blocking') || textOn(ov).length > 0);
  assert.deepEqual(findStatusDots(ov), [], 'OverviewPage TierSectionHeader must not draw colored dots');

  // 2. HostViewPage header online status
  const { HostViewPage } = load('pages/HostViewPage.ets', makeParts({
    SettingsScroll,
    buildHostRelayChain: () => [],
    computeHostActiveRoute: () => ({ isFailover: false, activeRank: 1, primarySlot: null }),
    emptyRelaySnapshot: () => ({ rows: [], regions: [], activeRegionId: null }),
    RELAY_REGION_STATE_KEY: 'relay_regions',
    isRelayRegionState: () => false,
    formatLoadHeadline: () => '',
    hostSettingsLoadFailedTitle: () => '',
  }));
  const hvStore = {
    probeHostFiles: async () => true,
    textSizeIndex: 2,
    reduceMotion: true,
    hosts: [{ id: 'mac', name: 'MacBook', platform: 'darwin', version: '0.2.0', connection: 'direct', signal: 'connected', latencyMs: 12, relayUrl: '', ownRelays: [] }],
    hostById: () => ({ id: 'mac', name: 'MacBook', platform: 'darwin', version: '0.2.0', connection: 'direct', signal: 'connected', latencyMs: 12, relayUrl: '', ownRelays: [] }),
    isHostConnected: () => true,
    sessionsForHost: () => [],
    projectsForHost: () => [],
    hostRichAgents: () => [],
    hostLoadFor: () => null,
    hostUpdateTrackerFor: () => null,
    hostRelayChainFor: () => [],
    fetchHostAgents: async () => {},
    refreshHostProjects: async () => {},
    onHostEvent: () => () => {},
    hostSignal: () => 'connected',
    isHostLoadSupported: () => false,
    loadHostAdminCore: async () => {},
    savedHostRelay: () => 'auto',
    startWatchingHostLoad: () => {},
    stopWatchingHostLoad: () => {},
    hostAdminRevision: 0,
    hostAgentsByHost: {},
    hostRichAgentsByHost: {},
    hostProjectsByHost: {},
    hostLoadByHost: {},
    hostUpdateTrackersByHost: {},
    hostRemoteAccessByHost: {},
    sessions: [],
  };
  const hv = open(HostViewPage, { store: hvStore, hostId: 'mac', palette, strings: { language: 'zh-CN' } });
  assert.ok(textOn(hv).includes('终端'));
  assert.deepEqual(findStatusDots(hv), [], 'HostViewPage must not draw status dots beside online/route labels');

  // 3. FileEditorPage dirty indicator
  const { FileEditorPage } = load('pages/FileEditorPage.ets', makeParts({
    fileBasename: (p) => p.split('/').pop() || p,
    fileDirname: () => 'src',
  }));
  const fe = open(FileEditorPage, {
    store: { textSizeIndex: 2, isHostConnected: () => true, readFile: async () => ({ content: 'a' }) },
    hostId: 'mac', relativePath: 'src/app.ts', palette, strings: { language: 'zh-CN' },
  });
  fe.loading = false;
  fe.savedText = 'old';
  fe.text = 'new';
  assert.ok(textOn(fe).includes(fe.copy().unsavedChanges));
  assert.deepEqual(findStatusDots(fe), [], 'FileEditorPage dirty indicator must not draw leading dot');

  // 4. BotWorkbenchSheet computer row online status
  const { BotWorkbenchSheet } = load('components/BotWorkbenchSheet.ets', makeParts({
    botPlural: (n, one, many, lang, zh) => (lang === 'zh-CN' ? `${n} ${zh}` : `${n} ${n === 1 ? one : many}`),
  }));
  const wbStore = {
    textSizeIndex: 2,
    reduceMotion: true,
    hosts: [{ id: 'mac', name: 'MacBook', platform: 'darwin', signal: 'connected', connection: 'direct' }],
    botRequests: [],
    botsForHost: () => [],
    hostById: () => ({ id: 'mac', name: 'MacBook', platform: 'darwin', signal: 'connected', connection: 'direct' }),
    isHostConnected: () => true,
    botById: () => ({
      id: 'b1', hostId: 'mac', name: 'Helper', handle: 'helper', agentId: 'claude',
      targets: [], chats: [], status: 'idle',
    }),
    botTargetsForHost: () => [],
    botTargetsByHost: {},
    botChannels: [],
    botRoutines: [],
    refreshBotTargets: async () => {},
    refreshBotWorkspace: async () => {},
    refreshBotChannels: async () => {},
    botWorkspaceFor: () => null,
    sessionsForBot: () => [],
    hostSignal: () => 'connected',
    sessions: [],
    botAvatarUrl: () => '',
    agentNameForHost: () => 'Claude',
    channelsForHost: () => [],
    discoveredTargetsForHost: () => [],
    requestsForBot: () => [],
    findSession: () => undefined,
    listBotRoutines: async () => [],
    botWorkspaceList: async () => [],
  };
  const wb = open(BotWorkbenchSheet, {
    store: wbStore, hostId: 'mac', bot: {
      id: 'b1', hostId: 'mac', name: 'Helper', handle: 'helper', agentId: 'claude',
      targets: [], chats: [], status: 'idle',
    },
    palette, strings: { language: 'zh-CN' },
  });
  wb.activeTab = 'details';
  textOn(wb);
  assert.deepEqual(findStatusDots(wb), [], 'BotWorkbenchSheet managed computer rows must not draw online/offline dots');
});

test('BotChannelEntryPage connection card, BotWebhookDetailPage deliveries, and RemoteAccessPage rows render without status dots', () => {
  // 1. BotChannelEntryPage
  const { BotChannelEntryPage } = load('pages/BotChannelEntryPage.ets', makeParts());
  const chStore = {
    isBotActionBusy: () => false,
    textSizeIndex: 2,
    reduceMotion: true,
    isHostConnected: () => true,
    botById: () => ({ id: 'b1', hostId: 'mac', name: 'Bot', chats: [], targets: [] }),
    botChannels: [{
      hostId: 'mac', channelKey: 'tg', pluginTitle: 'Telegram', shortLabel: 'TG', channelTitle: 'Telegram', title: 'Telegram', mode: 'connections', state: 'connected',
      missingRequiredSettings: [],
      capabilities: { pairing: false, groups: false },
      connection: { pairing: false, fields: [] },
      connections: [{ botId: 'b1', state: 'connected', identity: { label: '@mybot' }, detail: 'Ready', conflict: false }],
    }],
    refreshBotChannels: async () => {},
    refreshBotTargets: async () => {},
    refreshHostProjects: async () => {},
    hostById: () => ({ id: 'mac', name: 'Mac' }),
  };
  const ch = open(BotChannelEntryPage, {
    store: chStore, hostId: 'mac', botId: 'b1', channelKey: 'tg', palette, strings: { language: 'zh-CN' },
  });
  textOn(ch);
  assert.deepEqual(findStatusDots(ch), [], 'BotChannelEntryPage connection card must not draw status dot');

  // 2. BotWebhookDetailPage
  const { BotWebhookDetailPage } = load('pages/BotWebhookDetailPage.ets', makeParts({
    webhookCauseText: (_c, r) => r || 'rejected',
  }));
  const whStore = {
    isBotActionBusy: () => false,
    textSizeIndex: 2,
    reduceMotion: true,
    isHostConnected: () => true,
    botById: () => ({
      id: 'b1', hostId: 'mac', name: 'Bot', chats: [], targets: [],
      webhooks: [{
        id: 'wh1', name: 'CI Hook', enabled: true, authMode: 'hmac', url: 'https://example.com/hook',
        deliveries: [
          { id: 'd1', status: 'accepted', outcome: 'Queued', at: 1000 },
          { id: 'd2', status: 'rejected', cause: 'bad_sig', reason: 'Bad signature', at: 2000 },
        ],
      }],
    }),
    refreshBotTargets: async () => {},
    hostById: () => ({ id: 'mac', name: 'Mac' }),
    webhookDeliveriesFor: () => [
      { id: 'd1', status: 'accepted', outcome: 'Queued', at: 1000 },
      { id: 'd2', status: 'rejected', cause: 'bad_sig', reason: 'Bad signature', at: 2000 },
    ],
  };
  const wh = open(BotWebhookDetailPage, {
    store: whStore, hostId: 'mac', botId: 'b1', webhookId: 'wh1', palette, strings: { language: 'zh-CN' },
  });
  textOn(wh);
  assert.deepEqual(findStatusDots(wh), [], 'BotWebhookDetailPage deliveries must not draw status dots');
});
function openRemoteAccessPage({ multiRelay, relayMode = 'auto', officialState = 'connected', communityState = 'failed', ownState = 'connected', ownError = '', language = 'zh-CN' }) {
  const { stringsFor } = load('theme/Strings.ets', makeParts());
  const parts = makeParts({
    ...yuyuRemoteAccess,
    ...yuyuRemoteText,
    hostRenamedText,
    rpcFailureWords,
    formatBytes: (n) => `${n} B`,
    HostCallError: class extends Error {},
    parseDiscoveredPorts: () => [],
    parseForwardsChangedEvent: () => null,
    parseHostInboxStatus: () => null,
    parseInboxChangedEvent: () => null,
    parseUserForwardsStatus: () => null,
    showAppToast: () => {},
    isPolicyReadOnlyError: () => false,
    ownRelayProblemText, yuyuAppText,
    stringsFor,
  });
  const { RemoteAccessPage } = load('pages/RemoteAccessPage.ets', parts);
  const status = {
    enabled: true,
    isDaemon: false,
    officialState,
    officialRegions: multiRelay
      ? [
        { id: 'c1', label: 'Community US', group: 'community', active: communityState === 'connected', state: communityState, rtt: null },
      ]
      : [],
    communityRelays: multiRelay
      ? [
        { id: 'c1', label: 'Community US', group: 'community', active: communityState === 'connected', state: communityState, rtt: null },
      ]
      : undefined,
    officialRelays: multiRelay ? [] : undefined,
    ownRelay: {
      configured: true,
      enabled: true,
      url: 'wss://relay.example.com',
      label: 'relay.example.com',
      state: ownState,
      rtt: null,
      pinned: false,
      keyTail: '',
      error: ownError,
    },
    ownRelays: multiRelay ? [] : undefined,
    direct: { enabled: true, port: 9000 },
    directAddresses: [],
    lan: { enabled: false },
    devices: [],
    onlineIds: [],
    multiRelay,
    accountSignedIn: true,
    officialEnabled: true,
    communityEnabled: true,
    cloudOff: false,
  };
  const settings = {
    enabled: true,
    officialRelay: true,
    communityRelay: true,
    officialRelayPool: true,
    communityRelayPool: true,
    ownRelayEnabled: true,
    relayMode,
    relayOrder: ['community'],
    ownRelays: [],
  };
  const hostSettings = {
    remote: {
      enabled: true,
      officialRelay: true,
      communityRelay: true,
      ownRelayEnabled: true,
      direct: true,
      lan: false,
      terminal: true,
      preventSleep: false,
      relayMode,
      relayOrder: ['community'],
      ownRelays: [],
    },
  };
  const store = {
    textSizeIndex: 2,
    reduceMotion: true,
    hosts: [{ id: 'mac', name: 'MacBook', signal: 'connected', connection: 'direct' }],
    hostSettingsByHost: { mac: hostSettings },
    hostAdminRevision: 0,
    remoteAccessRevision: 0,
    accountRelayGroups: () => ['official', 'community'],
    hostMultiRelaySupported: () => multiRelay,
    remoteStatusForHost: () => status,
    remoteSettingsForHost: () => settings,
    hostForwardsStatus: async () => null,
    hostInboxStatus: async () => null,
    loadHostAdminCore: async () => {},
    loadHostRemoteAccess: async () => {},
    measureHostRemoteRelays: async () => {},
    onHostEvent: () => () => {},
    requestHost: async () => null,
    addHostOwnRelay: async () => ({ ok: true }),
    updateHostOwnRelay: async () => ({ ok: true }),
    removeHostOwnRelay: async () => {},
    removeHost: async () => {},
    removeHostPairedDevice: async () => {},
    renameHost: async () => {},
    reorderHostRelays: async () => {},
    retryHostRemoteRelay: async () => {},
    setHostRelayMode: async () => {},
    updateHostRemoteSettings: async () => {},
    updateHostSettingsPatch: async () => {},
  };
  const page = open(RemoteAccessPage, {
    store,
    hostId: 'mac',
    palette,
    strings: stringsFor(language),
  });
  return page;
}

test('RemoteAccessPage multi-relay auto mode shows offline or connecting status text when community relay cannot connect', () => {
  const offlinePage = openRemoteAccessPage({ multiRelay: true, relayMode: 'auto', communityState: 'failed', language: 'zh-CN' });
  const offlineText = textOn(offlinePage);
  assert.ok(offlineText.includes('用于会话和工具调用'), `expected community relay row in: ${offlineText}`);
  assert.ok(offlineText.includes('离线'), `auto mode disconnected community relay must show status text (离线): ${offlineText}`);
  assert.deepEqual(findStatusDots(offlinePage), [], 'RemoteAccessPage multi-relay auto mode must not draw status dots');
  offlinePage.aboutToDisappear?.();

  const connectingPage = openRemoteAccessPage({ multiRelay: true, relayMode: 'auto', communityState: 'connecting', language: 'en' });
  const connectingText = textOn(connectingPage);
  assert.ok(connectingText.includes('Connecting…'), `auto mode connecting community relay must show Connecting…: ${connectingText}`);
  connectingPage.aboutToDisappear?.();
});
test('RemoteAccessPage dual-relay layout labels relay pills with connection state instead of Enabled', () => {
  const failedPage = openRemoteAccessPage({
    multiRelay: false,
    officialState: 'failed',
    ownState: 'failed',
    language: 'zh-CN',
  });
  const dangerPills = textNodes(failedPage)
    .filter((t) => t.set.backgroundColor?.[0] === palette.dangerTint)
    .map((t) => t.text);
  assert.ok(dangerPills.length >= 2, `expected 2 red status pills for failed official and own relays, got: ${JSON.stringify(dangerPills)}`);
  for (const label of dangerPills) {
    assert.notEqual(label, '已开启', `failed relay status pill must not say 已开启: ${label}`);
    assert.ok(label.includes('无法连接') || label.includes('出错') || label.includes('离线'), `expected error/offline connection state label, got: ${label}`);
  }
  failedPage.aboutToDisappear?.();

  const mixedPage = openRemoteAccessPage({
    multiRelay: false,
    officialState: 'connecting',
    ownState: 'connected',
    language: 'en',
  });
  const warnPills = textNodes(mixedPage)
    .filter((t) => t.set.backgroundColor?.[0] === palette.warningTint)
    .map((t) => t.text);
  const okPills = textNodes(mixedPage)
    .filter((t) => t.set.backgroundColor?.[0] === palette.successTint)
    .map((t) => t.text);
  assert.ok(warnPills.includes('Connecting…'), `expected Connecting… warning pill, got: ${JSON.stringify(warnPills)}`);
  assert.ok(okPills.includes('Connected'), `expected Connected success pill, got: ${JSON.stringify(okPills)}`);
  mixedPage.aboutToDisappear?.();
});
test('BotChannelEntryPage follows connection state when account label is absent and shows connecting while reconnecting', () => {
  const { BotChannelEntryPage } = load('pages/BotChannelEntryPage.ets', makeParts());
  const openChannel = (connection, language = 'zh-CN') => {
    const chStore = {
      isBotActionBusy: () => false,
      textSizeIndex: 2,
      reduceMotion: true,
      isHostConnected: () => true,
      botById: () => ({ id: 'b1', hostId: 'mac', name: 'Bot', chats: [], targets: [] }),
      botChannels: [{
        hostId: 'mac', channelKey: 'tg', pluginTitle: 'Telegram', shortLabel: 'TG', channelTitle: 'Telegram', title: 'Telegram', mode: 'connections', state: connection.state,
        missingRequiredSettings: [],
        capabilities: { pairing: false, groups: false },
        connection: { pairing: false, fields: [] },
        connections: [connection],
      }],
      refreshBotChannels: async () => {},
      refreshBotTargets: async () => {},
      refreshHostProjects: async () => {},
      hostById: () => ({ id: 'mac', name: 'Mac' }),
    };
    return open(BotChannelEntryPage, {
      store: chStore, hostId: 'mac', botId: 'b1', channelKey: 'tg', palette, strings: { language },
    });
  };

  // Error with no account identity label: must NOT show "已连接" anywhere on the page.
  const errPage = openChannel({ botId: 'b1', state: 'error', detail: 'Token expired', conflict: false }, 'zh-CN');
  const errText = textOn(errPage);
  assert.ok(!errText.includes('已连接'), `error state without identity must not display 已连接: ${errText}`);
  assert.ok(errText.includes('异常'), `error state must display error label: ${errText}`);
  assert.deepEqual(findStatusDots(errPage), []);

  // Reconnecting with no account identity label: shows connecting state, not "已连接" or "未连接".
  const reconnZh = openChannel({ botId: 'b1', state: 'reconnecting', detail: '', conflict: false }, 'zh-CN');
  const reconnZhText = textOn(reconnZh);
  assert.ok(!reconnZhText.includes('已连接'), `reconnecting state must not display 已连接: ${reconnZhText}`);
  assert.ok(!reconnZhText.includes('未连接'), `reconnecting state must not display 未连接: ${reconnZhText}`);
  assert.ok(reconnZhText.includes('连接中'), `reconnecting state must display 连接中: ${reconnZhText}`);

  const reconnEn = openChannel({ botId: 'b1', state: 'reconnecting', detail: '', conflict: false }, 'en');
  const reconnEnText = textOn(reconnEn);
  assert.ok(!reconnEnText.includes('Connected'), `reconnecting state (en) must not display Connected: ${reconnEnText}`);
  assert.ok(reconnEnText.includes('Connecting'), `reconnecting state (en) must display Connecting: ${reconnEnText}`);
});
test('an interrupted routine has the same localized status on its badge and in the dock', () => {
  const parts = makeParts({ personalAgentCopy });
  const { botWorkStatusBadge } = load('yuyu/YuyuBotStatus.ets', parts);
  const run = {
    title: 'Daily', status: 'failed', source: { kind: 'routine', routineId: 'daily' },
    error: 'Routine interrupted', errorMessage: { key: 'bot_routine_interrupted', params: {} },
  };
  for (const [lang, label] of [['zh-CN', '已中断'], ['en', 'Interrupted']]) {
    assert.equal(parts.botContactSubtitle({}, [run], lang).prefix, label);
    assert.equal(parts.botNotDoneSubtitle(run, lang), label);
    assert.equal(parts.botNotDoneMetaLine(run, lang), label);
    assert.equal(botWorkStatusBadge(run.status, palette, lang, run).text, label);
  }
});

test('BotTasksView, BotAVComponents, ProjectBotsAtWorkSheet, and BotReceiptCard render waiting and failed rows without dots', () => {
  const { homeNewSessionStrings } = load('theme/HomeNewSessionStrings.ets', makeParts());
  const { botWorkStatusBadge } = load('yuyu/YuyuBotStatus.ets', makeParts({ personalAgentCopy }));
  const { sessionStrings } = load('theme/SessionStrings.ets', makeParts());
  const { stringsFor } = load('theme/Strings.ets', makeParts());
  const extraParts = makeParts({
    ...botHelpers,
    botWorkStatusBadge,
    botAsksText,
    personalAgentCopy,
    PendingActionTracker,
    pendingErrorMessage,
    homeNewSessionStrings,
    sessionStrings,
    stringsFor,
    loadStoredStringPref: () => '',
    writeAppearancePref: () => {},
    agentMarkMedia: () => null,
    showsAskedAccess: () => false,
    confirmAllowUnseen: () => false,
    resolveProtectedPalette: () => palette,
    showAppToast: () => {},
    askWorktreeRemoval: () => {},
    discardQuestion: () => null,
    memoryStateSuffix: () => '',
    BOTTOM_INSET_KEY: 'bottom_inset',
  });

  const grantAsk = {
    id: 'ga-1',
    sessionId: 's-chat-1',
    hostName: 'Build Box',
    projectName: 'api',
    level: 'write',
  };
  const channelReply = {
    id: 'cr-1',
    chatId: 'c1',
    chatTitle: 'Ops Group',
  };
  const bot = {
    id: 'bot-1',
    hostId: 'mac',
    name: 'Ops Bot',
    handle: 'ops',
    agentId: 'claude-code',
    paused: false,
    todayCount: 1,
    activeCount: 1,
    chats: [
      { id: 'c1', sessionId: 's-chat-1', title: 'Main chat', kind: 'main', default: true },
    ],
    targets: [],
    grants: [],
    grantAsks: [grantAsk],
    channelReplies: [channelReply],
  };
  const waitingReq = {
    id: 'req-wait',
    hostId: 'mac',
    botId: 'bot-1',
    title: 'Deploy release',
    projectName: 'api',
    targetHostName: 'Build Box',
    status: 'waiting_user',
    updatedAt: Date.now() - 3000,
    source: { kind: 'main' },
  };
  const failedReq1 = {
    id: 'req-fail-1',
    hostId: 'mac',
    botId: 'bot-1',
    title: 'Build job 1',
    projectName: 'api',
    targetHostName: 'Build Box',
    status: 'failed',
    updatedAt: Date.now() - 4000,
    source: { kind: 'main' },
  };
  const failedReq2 = {
    id: 'req-fail-2',
    hostId: 'mac',
    botId: 'bot-1',
    title: 'Build job 2',
    projectName: 'api',
    targetHostName: 'Build Box',
    status: 'failed',
    updatedAt: Date.now() - 5000,
    source: { kind: 'main' },
  };
  const handoffWait = {
    id: 'ho-wait',
    requestId: 'req-ho-wait',
    botId: 'bot-2',
    botName: 'Helper',
    title: 'Check migrations',
    status: 'running',
    createdAt: Date.now() - 2000,
    fromSessionId: 's-chat-1',
  };
  const linkedHandoffReq = {
    id: 'req-ho-wait',
    hostId: 'mac',
    botId: 'bot-2',
    title: 'Check migrations',
    projectName: 'api',
    targetHostName: 'Build Box',
    status: 'waiting_user',
    updatedAt: Date.now() - 2000,
    source: { kind: 'main' },
  };
  const chatSession = { id: 'mac/s-chat-1', hostId: 'mac', title: 'Main chat', phase: 'needs_you', pendingRequestCount: 1, updatedAt: Date.now() };
  const botStore = {
    textSizeIndex: 2,
    reduceMotion: true,
    isHostConnected: () => true,
    hostById: () => ({ id: 'mac', name: 'MacBook', signal: 'connected' }),
    botById: () => bot,
    botHomeHostSnapshots: () => [],
    resolveBotHomeHost: (sessionHostId, botRef) => botRef?.homeHostId || sessionHostId,
    hasPairedHost: () => true,
    bots: [bot],
    botRequests: [waitingReq, failedReq1, failedReq2, linkedHandoffReq],
    requestsForBot: () => [waitingReq, failedReq1, failedReq2],
    botHandoffTasks: () => ({ needsYou: [handoffWait], running: [], queued: [], waitingHost: [], todayDone: [] }),
    botChannels: [],
    botTargetsByHost: {},
    botMemoryProposals: [],
    botMemoryProposalsFor: () => [],
    botPageActiveCount: () => 1,
    botPageWaitingCount: () => 4,
    botAvatarUrl: () => '',
    agentNameForHost: () => 'Claude Code',
    hostSupportsPersonalAgent: () => true,
    sessions: [chatSession],
    findSession: () => chatSession,
    showToast: () => {},
  };

  // 1. BotTasksView (covers lines 1637, 1744, 1888, 1940, 1986)
  const { BotTasksView } = load('components/BotTasksView.ets', extraParts);
  const tv = open(BotTasksView, {
    store: botStore, hostId: 'mac', bot, palette, lang: 'zh-CN', isDark: false,
  });
  const tvText = textOn(tv);
  assert.ok(tvText.includes('Deploy release'), `expected waiting request in BotTasksView: ${tvText}`);
  assert.ok(tvText.includes('Check migrations'), `expected waiting handoff in BotTasksView: ${tvText}`);
  assert.ok(tvText.includes('alert-circle') && tvText.includes('folder-open') && tvText.includes('reply'), `expected replacement icons in BotTasksView: ${tvText}`);
  assert.deepEqual(findStatusDots(tv), [], 'BotTasksView must not draw status dots on waiting or not-done rows');

  // 2. BotAVSegmentPreview & BotChatSwitcherSheet (covers lines 473, 541, 562, 581, 1330)
  const { BotAVSegmentPreview, BotChatSwitcherSheet } = load('components/BotAVComponents.ets', extraParts);
  const preview = open(BotAVSegmentPreview, {
    store: botStore, hostId: 'mac', bot, selectedTab: 'tasks', palette, lang: 'zh-CN', isDark: false,
  });
  const previewText = textOn(preview);
  assert.ok(previewText.includes('Deploy release'), `expected waiting request in BotAVSegmentPreview: ${previewText}`);
  assert.ok(previewText.includes('Check migrations'), `expected waiting handoff in BotAVSegmentPreview: ${previewText}`);
  assert.ok(previewText.includes('alert-circle') && previewText.includes('shield') && previewText.includes('reply'), `expected replacement icons in BotAVSegmentPreview: ${previewText}`);
  assert.deepEqual(findStatusDots(preview), [], 'BotAVSegmentPreview must not draw status dots on waiting rows');

  const switcher = open(BotChatSwitcherSheet, {
    store: botStore, hostId: 'mac', bot, currentChatId: 'c1', palette, lang: 'zh-CN', isDark: false,
  });
  const swText = textOn(switcher);
  assert.ok(swText.includes('alert-circle'), `expected alert-circle icon in BotChatSwitcherSheet: ${swText}`);
  assert.deepEqual(findStatusDots(switcher), [], 'BotChatSwitcherSheet must not draw status dot for needs_you chat');

  for (const [lang, label] of [['zh-CN', '等你处理'], ['en', 'Waiting for you']]) {
    switcher.lang = lang;
    assert.ok(all(switcher, 'Stack').some((stack) => stack.accessibilityText?.[0] === label),
      `chat switcher must announce ${label}`);
  }

  // 3. ProjectBotsAtWorkSheet (covers line 117)
  const { ProjectBotsAtWorkSheet } = load('components/ProjectBotsAtWorkSheet.ets', extraParts);
  const pbw = open(ProjectBotsAtWorkSheet, {
    store: botStore,
    projectName: 'api',
    workSessions: [{
      id: 'mac/s-work-1', hostId: 'mac', title: 'Fix tests', phase: 'needs_you', updatedAt: Date.now() - 1000,
      bot: { botId: 'bot-1', botName: 'Ops Bot', homeHostId: 'mac' },
    }],
    palette, lang: 'zh-CN', isDark: false,
  });
  const pbwText = textOn(pbw);
  assert.ok(pbwText.includes('Ops Bot'), `expected Bot row in ProjectBotsAtWorkSheet: ${pbwText}`);
  assert.ok(pbwText.includes('等你处理'), `expected tinted status pill in ProjectBotsAtWorkSheet: ${pbwText}`);
  assert.deepEqual(findStatusDots(pbw), [], 'ProjectBotsAtWorkSheet must not draw status dot for needs_you work session');

  // 4. BotReceiptCard in BotThreadCardsV2.ets (covers line 176)
  const { BotReceiptCard } = load('components/BotThreadCardsV2.ets', extraParts);
  const receipt = open(BotReceiptCard, {
    store: botStore,
    hostId: 'mac',
    entry: {
      id: 'rec-1',
      botId: 'bot-1',
      botName: 'Ops Bot',
      jobs: [{
        requestId: 'req-wait',
        title: 'Deploy release',
        projectName: 'api',
        targetHostName: 'Build Box',
        agentId: 'claude-code',
        status: 'waiting_user',
      }],
    },
    palette, lang: 'zh-CN', isDark: false,
  });
  const recText = textOn(receipt);
  assert.ok(recText.includes('Deploy release'), `expected job row in BotReceiptCard: ${recText}`);
  assert.ok(recText.includes('alert-circle'), `expected alert-circle icon in BotReceiptCard: ${recText}`);
  assert.deepEqual(findStatusDots(receipt), [], 'BotReceiptCard must not draw status dot for waiting_user job');
});

test('relay rows update connection state and node counts on the same page', () => {
  const page = openRemoteAccessPage({ multiRelay: true, communityState: 'connecting', language: 'en' });
  const status = page.store.remoteStatusForHost();
  const node = status.communityRelays[0];
  assert.match(textOn(page), /Connecting…/);
  for (const state of ['failed', 'connected']) {
    status.communityRelays = [{ ...node, state, active: state === 'connected' }];
    page.store.remoteAccessRevision++;
    const text = textOn(page);
    assert.doesNotMatch(text, /Connecting…/);
    assert.match(text, state === 'failed' ? /Offline/ : /1 nodes online/);
  }
  status.communityRelays.push({ ...status.communityRelays[0], id: 'c2' });
  page.store.remoteAccessRevision++;
  assert.match(textOn(page), /2 nodes online/);
  page.aboutToDisappear?.();
});

test('missing relay status with settings shows a dash until a report arrives', () => {
  for (const multiRelay of [true, false]) {
    const page = openRemoteAccessPage({ multiRelay });
    const report = page.store.remoteStatusForHost;
    page.store.remoteStatusForHost = () => undefined;
    const text = textOn(page);
    assert.doesNotMatch(text, /离线/);
    assert.match(text, /—/);
    assert.equal(page.ownStatusLabel(), '—');
    page.store.remoteStatusForHost = () => kit.parseRemoteStatus({}, '', 'zh-CN', '', '');
    assert.doesNotMatch(textOn(page), /离线/);
    page.store.remoteStatusForHost = report;
    if (multiRelay) assert.match(textOn(page), /离线/);
    page.aboutToDisappear?.();
  }
});

for (const multiRelay of [true, false]) {
  test('enabled own relay waits for a report before showing offline, multiRelay=' + multiRelay, () => {
    const page = openRemoteAccessPage({ multiRelay });
    const settings = page.store.remoteSettingsForHost();
    settings.ownRelayConfigured = true;
    settings.ownRelayEnabled = true;
    const own = { id: 'local', name: 'Home', url: 'https://relay.example.com', enabled: true, pin: null };
    settings.ownRelays = [own];
    settings.relayOrder = ['own:local', 'community'];
    const label = () => multiRelay
      ? page.entryStateLabel(page.relayChainEntries().find((item) => item.slot === 'own:local'))
      : page.ownStatusLabel();
    page.store.remoteStatusForHost = () => undefined;
    assert.equal(label(), '—');
    const empty = kit.parseRemoteStatus({}, '', 'zh-CN', '', '');
    page.store.remoteStatusForHost = () => empty;
    assert.equal(label(), '—');
    assert.equal(empty.ownRelay.configured, false);
    assert.doesNotMatch(textOn(page), /离线/);
    const failed = { ...own, state: 'failed', rtt: null, keyTail: '', error: '' };
    page.store.remoteStatusForHost = () => ({ ...empty, ownRelay: failed, ownRelays: [failed] });
    page.store.remoteAccessRevision++;
    assert.notEqual(label(), '—');
    page.aboutToDisappear?.();
  });
}

test('RemoteAccessPage distinguishes account failure from a failed owner relay and clears it on recovery', () => {
  for (const [language, account, relay] of [['en', "Can't reach the account service", "Can't reach the relay"],
    ['zh-CN', '连不上账号服务', '无法连接中继']]) {
    const page = openRemoteAccessPage({ multiRelay: false, officialState: 'failed', ownState: 'failed', language });
    const host = page.store.hosts[0];
    Object.assign(host, { connection: 'offline', signal: 'unreachable', connectionReason: 'account_unreachable' });
    const region = { state: 'failed', active: false, rtt: null };
    assert.equal(page.officialStatusLabel(), account);
    assert.equal(page.ownStatusLabel(), relay);
    assert.equal(page.regionStatusLabel(region), account);
    assert.equal(page.entryStateLabel({ kind: 'community', failed: true }), account);
    host.connectionReason = undefined;
    assert.equal(page.officialStatusLabel(), relay);
    assert.equal(page.regionStatusLabel(region), relay);
    page.aboutToDisappear?.();
  }
});
