// Bot Tasks/Preview Today counts (#1250).

import test from 'node:test';
import assert from 'node:assert/strict';

import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { all, load, open, textNodes, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { usageLimitsClosest } from '../main/ets/state/UsageLimitsModel.ts';
import * as botHelpers from '../main/ets/state/BotHelpers.ts';
import { personalAgentCopy } from '../main/ets/yuyu/YuyuPersonalAgentText.ts';
import { botWorkAskedInChats } from '../main/ets/state/RequestStore.ts';

const todayMidday = new Date();
todayMidday.setHours(12, 0, 0, 0);
const NOW = todayMidday.getTime();

const palette = {
  app: '#fff', card: '#fff', subtle: '#eee', line: '#ddd', lineSubtle: '#eee',
  ink: '#111', ink2: '#444', ink3: '#666', faint: '#999',
  fox: '#f60', control: '#06f', controlTint: '#eef', attDot: '#f60', attTint: '#fee',
  attRing: '#f60', ok: '#0a0', okTint: '#efe', warning: '#c90', dangerStrong: '#d00',
  dangerTint: '#fee', dangerBorder: '#faa', switchOn: '#0a0',
};

const parts = {
  ...kit,
  personalAgentCopy,
  ...botHelpers,
  botWorkAskedInChats,
  scaledFont: (size) => size,
  MONO_FONT_FAMILY: 'monospace',
  BOTTOM_INSET_KEY: 'bottomInset',
  TEAM_STATE_KEY: 'teamState',
  teamDesk: () => null,
  teamOverviewRows: () => [],
  yuyuTeamCopy: () => ({}),
  yuyuUiCopy: () => ({}),
  showsAskedAccess: () => false,
  stringsFor: () => ({ language: 'en' }),
  loadStoredStringPref: () => '',
  writeAppearancePref: () => {},
  usageLimitsClosest,
  AppStorage: {
    get: () => undefined,
    setOrCreate: () => {},
  },
  YuyuIcon: () => {},
  TurnDots: () => {},
  AgentBubble: () => {},
  BotAvatarView: () => {},
  HostIcon: () => {},
  IdleBotsCleanupSheet: () => {},
  UsageLimitsRings: () => {},
  BotDetailEmptyStage: () => {},
  BotNotDoneSheet: () => {},
  BotMoveRequestSheet: () => {},
  BotDeliverableList: () => {},
  BotMemoryQuickAddSheet: () => {},
  BotMemoryProposalCard: () => {},
  BotChannelReplySheet: () => {},
  BotGrantAskCard: () => {},
  BotTargetAccessCard: () => {},
  BotStatusCapsuleButton: () => {},
  TeamInboxGroup: () => {},
  PageTitleBar: () => {},
  TeamWaitingCard: () => {},
  wrapBuilder: (b) => b,
  ComponentContent: class {},
};

for (const path of [
  'theme/OverviewStrings.ets',
  'theme/RequestStrings.ets',
  'theme/WorkflowStrings.ets',
  'theme/BotStrings.ets',
  'theme/BotV2Strings.ets',
  'yuyu/YuyuBotStatus.ets',
  'theme/HomeNewSessionStrings.ets',
  'theme/ProjectStrings.ets',
  'components/RequestCopy.ets',
  'components/RequestCardParts.ets',
  'components/OverviewReviewTypes.ets',
  'components/BotAVComponents.ets',
  'components/BotTasksView.ets',
  'components/HomeBotsStrip.ets',
]) {
  Object.assign(parts, load(path, parts));
}

const makeBot = (overrides = {}) => ({
  id: 'bot-1',
  hostId: 'h1',
  name: 'Helper',
  handle: 'helper',
  description: '',
  avatar: { kind: 'preset', preset: 'fox', palette: 'fox' },
  agentId: 'codex',
  scope: { level: 'commands', web: false },
  limits: { maxConcurrent: null, maxDaily: null, timeLimitMinutes: null, maxUnattendedRounds: null },
  notify: { waiting: true, done: true, failed: true },
  targets: [],
  roleMarkdown: '',
  status: 'idle',
  paused: false,
  activeCount: 0,
  needsYouCount: 0,
  pendingHostCount: 0,
  todayCount: 0,
  memoryCount: 0,
  createdAt: NOW - 3600_000,
  updatedAt: NOW,
  ...overrides,
});

const makeRequest = (overrides = {}) => ({
  id: 'req-1',
  hostId: 'h1',
  botId: 'bot-1',
  title: 'Job',
  prompt: 'Do job',
  source: { kind: 'main' },
  targetHostName: 'Mac',
  targetPlatform: 'darwin',
  projectPath: '/repo',
  projectName: 'repo',
  agentId: 'codex',
  scope: { level: 'commands', web: false },
  worktree: false,
  status: 'delivered',
  createdAt: NOW - 60_000,
  updatedAt: NOW - 10_000,
  endedAt: NOW - 10_000,
  ...overrides,
});

const makeSession = (overrides = {}) => ({
  id: 'h1/s1',
  rawId: 's1',
  hostId: 'h1',
  title: 'Session',
  projectPath: '/repo',
  projectName: 'repo',
  agentId: 'codex',
  agentName: 'Codex',
  status: 'ready',
  phase: 'idle',
  pendingRequestCount: 0,
  origin: 'user',
  updatedAt: NOW,
  startedAt: NOW - 30_000,
  ...overrides,
});

const makeStore = (overrides = {}) => ({
  hosts: [{ id: 'h1', name: 'Mac', platform: 'darwin' }],
  selectedHostId: null,
  tasks: [],
  sessions: [],
  subSessions: [],
  botSessions: [],
  bots: [],
  botRequests: [],
  botChannels: [],
  routines: [],
  artifacts: [],
  globalNeedItems: () => [],
  openAgentInboxItems: () => [],
  doneAgentInboxItems: () => [],
  overviewResolvedRecords: [],
  reduceMotion: true,
  textSizeIndex: 2,
  usageLimitsSnapshotFor: () => undefined,
  ensureOverviewUsageLimits: () => {},
  hostUsageProvidersFor: () => [],
  onPhoneClock: (_hostId, at) => at,
  taskViewFor: () => undefined,
  sessionOutputsFor: () => undefined,
  hostOnline: () => true,
  isHostConnected: () => true,
  hostLoadState: () => undefined,
  hostLoadRevision: 0,
  planLimitDisplayMode: 'used',
  usageLimits: { cards: [], unreported: [] },
  startWatchingHostLoad: () => {},
  stopWatchingHostLoad: () => {},
  agentDisplayName: (_h, id) => id,
  requestsForBot(hostId, botId) {
    return this.botRequests.filter((r) => r.hostId === hostId && r.botId === botId);
  },
  botHandoffTasks(bot) {
    return botHelpers.botHandoffTasks(bot, this.botRequests, NOW);
  },
  botPageActiveCount(bot) {
    return bot.activeCount;
  },
  waitingBotWorkCount() {
    return 0;
  },
  botMemoryEntriesFor: () => [],
  botMemoryProposalsFor: () => [],
  botSpaceFor: () => undefined,
  botMemoryStatusFor: () => undefined,
  channelsForHost: () => [],
  hasPairedHost(hostId) {
    return this.hosts.some((h) => h.id === hostId);
  },
  botById(hostId, botId) {
    return this.bots.find((b) => b.hostId === hostId && b.id === botId);
  },
  botAvatarUrl: () => '',
  pendingBotDeliveries: () => [],
  sessionById: () => undefined,
  unreadAgentInboxCount: () => 0,
  archivableAgentInboxReportsCount: () => 0,
  requestsCameUp: () => {},
  refreshSessionOutputs: async () => {},
  refreshAgentInbox: async () => {},
  markAllAgentInboxRead: async () => {},
  clearOverviewResolved: () => {},
  ...overrides,
});

test('Bot work rows separate only the project, computer and time that are present', t => {
  t.mock.method(Date, 'now', () => NOW);
  const bot = makeBot();
  const { BotWorkRecordPage } = load('pages/BotWorkRecordPage.ets', parts);
  const now = NOW - 60_000;
  for (const [projectName, targetHostName, place] of [
    ['', '', ''], ['  ', 'Mac', 'Mac'], ['repo', '', 'repo'], ['repo', 'Mac', 'repo · Mac'],
  ]) {
    const req = makeRequest({ projectName, targetHostName, status: 'running', updatedAt: now, endedAt: now });
    const store = makeStore({ bots: [bot], botRequests: [req] });
    const props = { store, hostId: bot.hostId, botId: bot.id, bot, palette, lang: 'en' };
    const tasks = open(parts.BotTasksView, props);
    const preview = open(parts.BotAVSegmentPreview, props);
    const history = open(parts.BotDoneIssuesSheet, props);
    const record = open(BotWorkRecordPage, { store, hostId: bot.hostId, botId: bot.id, palette, strings: { language: 'en' } });
    history.build = () => history.HistoryRow(req);
    record.build = () => record.WorkRowCard(req);
    const labels = page => textNodes(page).map(node => node.text);
    const timed = place ? place + ' · 1m ago' : '1m ago';
    for (const page of [tasks, record]) assert.ok(labels(page).includes(timed), textOn(page));
    const projectTime = projectName.trim() ? 'repo · 1m ago' : '1m ago';
    assert.ok(labels(history).includes(projectTime), textOn(history));
    if (place) assert.ok(labels(preview).includes(place), textOn(preview));
    assert.ok(!labels(preview).some(label => /^\s*·|·\s*$/.test(label)));
    store.botRequests = [{ ...req, status: 'waiting_user' }];
    assert.ok(labels(preview).includes(projectTime), textOn(preview));
  }
});

test('Bot Tasks updates the dock as failures arrive and the language changes on the same page', () => {
  const bot = makeBot();
  const store = makeStore({ bots: [bot] });
  const page = open(parts.BotTasksView, { store, hostId: 'h1', bot, palette, lang: 'zh-CN' });
  const hasWarning = () => all(page, 'Row').some((row) => row.border?.[0]?.color === palette.dangerBorder);
  assert.doesNotMatch(textOn(page), /项已中断|项未完成/);

  const failed = makeRequest({ id: 'failed', status: 'failed' });
  store.botRequests = [failed, makeRequest({ id: 'another', status: 'failed' })];
  assert.match(textOn(page), /2 项未完成/);
  assert.ok(hasWarning());

  page.lang = 'en';
  assert.match(textOn(page), /2 not done/);

  const interrupted = makeRequest({
    id: 'first', status: 'failed', source: { kind: 'routine', routineId: 'daily' },
    errorMessage: { key: 'bot_routine_interrupted', params: {} },
  });
  store.botRequests = [interrupted, { ...interrupted, id: 'second' }];
  assert.match(textOn(page), /2 interrupted/);
  assert.ok(!hasWarning());

  store.botRequests = [interrupted, failed];
  assert.match(textOn(page), /1 not done.*1 interrupted/);
  assert.ok(hasWarning());
});

test('Bot Tasks, Preview, and Home strip show listed Today count without cancelled jobs, keeping daily limit intact (#1250)', () => {
  const twoDoneOneCancelled = [
    makeRequest({ id: 'd1', title: 'Done 1', status: 'delivered', createdAt: NOW - 120_000, endedAt: NOW - 60_000, updatedAt: NOW - 60_000 }),
    makeRequest({ id: 'd2', title: 'Done 2', status: 'delivered', createdAt: NOW - 90_000, endedAt: NOW - 30_000, updatedAt: NOW - 30_000 }),
    makeRequest({ id: 'c1', title: 'Cancelled 1', status: 'cancelled', createdAt: NOW - 80_000, endedAt: NOW - 10_000, updatedAt: NOW - 10_000 }),
  ];

  // Host reports todayCount = 3 (includes the cancelled dispatch for daily limit accounting).
  const unlimitedBot = makeBot({ todayCount: 3 });
  const store = makeStore({ bots: [unlimitedBot], botRequests: twoDoneOneCancelled });

  const tasksView = open(parts.BotTasksView, {
    store,
    hostId: 'h1',
    bot: unlimitedBot,
    palette,
    lang: 'en',
  });
  const tasksText = textOn(tasksView).replace(/\s+/g, ' ');
  assert.ok(tasksText.includes('Today 2'), `Expected Today section header count 2 in BotTasksView, got: ${tasksText}`);
  assert.ok(tasksText.includes('Done 1') && tasksText.includes('Done 2'), `Expected both delivered jobs listed, got: ${tasksText}`);
  assert.ok(!tasksText.includes('Cancelled 1'), `Did not expect cancelled job listed, got: ${tasksText}`);
  assert.ok(tasksText.includes('2 today · 0 working'), `Expected '2 today · 0 working' in BotTasksView footer, got: ${tasksText}`);
  assert.ok(!tasksText.includes('3 today'), `Did not expect '3 today' in BotTasksView footer: ${tasksText}`);

  // Daily limit cap calculation still uses host todayCount (3/10), while the human-facing footer shows 2 today.
  const limitedBot = makeBot({
    todayCount: 3,
    limits: { maxConcurrent: null, maxDaily: 10, timeLimitMinutes: null, maxUnattendedRounds: null },
  });
  const cap = kit.botPermissionCapInfo(limitedBot);
  assert.equal(cap.todayCount, 3);
  assert.equal(cap.remainingDailyDispatches, 7);
  const limitedStore = makeStore({ bots: [limitedBot], botRequests: twoDoneOneCancelled });
  const limitedTasksView = open(parts.BotTasksView, {
    store: limitedStore,
    hostId: 'h1',
    bot: limitedBot,
    palette,
    lang: 'en',
  });
  const limitedText = textOn(limitedTasksView).replace(/\s+/g, ' ');
  assert.ok(limitedText.includes('2 today · 0 working'), `Expected '2 today · 0 working' in footer, got: ${limitedText}`);

  // BotAVSegmentPreview footer should also show 2 today, not 3.
  const preview = open(parts.BotAVSegmentPreview, {
    store,
    hostId: 'h1',
    bot: unlimitedBot,
    segment: 'tasks',
    palette,
    lang: 'en',
  });
  const previewText = textOn(preview).replace(/\s+/g, ' ');
  assert.ok(previewText.includes('2 today · 0 working'), `Expected '2 today · 0 working' in BotAVSegmentPreview, got: ${previewText}`);
  assert.ok(!previewText.includes('3 today'), `Did not expect '3 today' in BotAVSegmentPreview: ${previewText}`);

  // HomeBotsStrip peek summary should use delivered today count (2), not host todayCount (3).
  const strip = open(parts.HomeBotsStrip, {
    store,
    collapsed: false,
    several: false,
    palette,
    lang: 'en',
    textSizeIndex: 2,
    isDark: false,
  });
  assert.equal(strip.botPeekSummary(unlimitedBot), 'Done today · 2');

  // If the only dispatch today was cancelled, HomeBotsStrip should not claim "Done today · 1".
  const onlyCancelledBot = makeBot({ id: 'bot-c', todayCount: 1 });
  const cancelledStore = makeStore({
    bots: [onlyCancelledBot],
    botRequests: [makeRequest({ id: 'c-only', botId: 'bot-c', status: 'cancelled' })],
  });
  const stripCancelled = open(parts.HomeBotsStrip, {
    store: cancelledStore,
    collapsed: false,
    several: false,
    palette,
    lang: 'en',
    textSizeIndex: 2,
    isDark: false,
  });
  assert.equal(stripCancelled.botPeekSummary(onlyCancelledBot), 'Nothing to do right now');

  // Handed-off jobs created today (still running) or completed today also count in Today.
  const assistant = makeBot({
    id: 'bot-pa',
    todayCount: 1,
    handoffs: [
      { id: 'ho-run', toBotId: 'bot-dev', fromSessionId: 's1', title: 'Handoff running', chain: [], status: 'running', createdAt: NOW - 30_000 },
      { id: 'ho-done', toBotId: 'bot-dev', fromSessionId: 's1', title: 'Handoff done', chain: [], status: 'completed', createdAt: NOW - 90_000, endedAt: NOW - 20_000 },
      { id: 'ho-old', toBotId: 'bot-dev', fromSessionId: 's1', title: 'Old handoff', chain: [], status: 'running', createdAt: NOW - 48 * 3600_000 },
    ],
  });
  const paStore = makeStore({ bots: [assistant], botRequests: [] });
  const paTasksView = open(parts.BotTasksView, {
    store: paStore,
    hostId: 'h1',
    bot: assistant,
    palette,
    lang: 'en',
  });
  const paText = textOn(paTasksView).replace(/\s+/g, ' ');
  assert.ok(paText.includes('2 today · 0 working'), `Expected 2 today for 1 running today + 1 completed today handoffs (excluding old running handoff), got: ${paText}`);
});
