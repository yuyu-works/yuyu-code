// Overview Panorama running count and Bot Tasks/Preview Today counts (#1250).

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
  OverviewAlertStrip: () => {},
  OverviewResolvedView: () => {},
  OverviewDetailPage: () => {},
  OverviewContextSheet: () => {},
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
  'components/OverviewPanoramaView.ets',
  'components/BotAVComponents.ets',
  'components/BotTasksView.ets',
  'components/HomeBotsStrip.ets',
  'pages/OverviewPage.ets',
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

test('Overview Panorama running count counts only jobs actually running (#1250)', () => {
  const bot = makeBot({ id: 'bot-q', name: 'QueueBot' });
  const store = makeStore({
    bots: [bot],
    sessions: [
      makeSession({ id: 'h1/s-run', rawId: 's-run', title: 'Working job', status: 'running', phase: 'running' }),
      makeSession({ id: 'h1/s-paused', rawId: 's-paused', title: 'Cut off job', status: 'ready', phase: 'idle', lastTurnReason: 'interrupted' }),
      makeSession({ id: 'h1/s-wait', rawId: 's-wait', title: 'Waiting job', status: 'awaiting_permission', phase: 'needs_you', pendingRequestCount: 1 }),
    ],
    botRequests: [
      makeRequest({ id: 'req-q', botId: 'bot-q', title: 'Queued job', status: 'queued', endedAt: undefined }),
    ],
  });

  const jobs = parts.buildPanoramaLiveJobs(store, null, 'en');
  assert.equal(jobs.length, 4, 'Panorama lists all four live jobs');
  assert.equal(jobs.find((j) => j.botRequestId === 'req-q')?.state, 'queued');
  assert.equal(parts.runningPanoramaLiveJobs(jobs).length, 1);

  const panorama = open(parts.OverviewPanoramaView, {
    store,
    hostScope: null,
    reviewCounts: { blocking: 1, delivery: 0, failure: 0, total: 1 },
    palette,
    lang: 'en',
    textSizeIndex: 2,
    isDark: false,
  });
  let rendered;
  try {
    rendered = textOn(panorama).replace(/\s+/g, ' ');
  } finally {
    panorama.aboutToDisappear();
  }
  assert.ok(rendered.includes('Running 1 jobs 1 session'), `Expected Running pulse card to show 1 job / 1 session, got: ${rendered}`);

  // OverviewPage header/footer runningCount also counts only actually running jobs (1, not 4).
  const overviewPage = open(parts.OverviewPage, {
    store,
    palette,
    strings: { language: 'en' },
    isWide: false,
  });
  try {
    overviewPage.refreshReview();
    assert.equal(overviewPage.runningCount, 1);
  } finally {
    overviewPage.aboutToDisappear?.();
  }

  // A stuck workflow with both needsYou and error is needs-you (not running), and a queued routine is queued (not running).
  const stuckStore = makeStore({
    tasks: [{
      id: 't-stuck',
      hostId: 'h1',
      title: 'Stuck flow',
      workflowName: 'Release',
      projectName: 'repo',
      status: 'running',
      needsYou: true,
      error: true,
      steps: [
        { id: 's1', name: 'Build', state: 'done' },
        { id: 's2', name: 'Docs', state: 'running' },
        { id: 's3', name: 'Merge', state: 'error' },
      ],
      createdAt: NOW - 60_000,
      updatedAt: NOW,
    }],
    routines: [{
      id: 'rt-q',
      hostId: 'h1',
      name: 'Nightly',
      agentId: 'codex',
      updatedAt: NOW,
      activeRun: { id: 'run-q', status: 'queued', startedAt: NOW - 10_000 },
    }],
  });
  const stuckJobs = parts.buildPanoramaLiveJobs(stuckStore, null, 'en');
  assert.equal(stuckJobs.find((j) => j.taskId === 't-stuck')?.state, 'needs-you');
  assert.equal(stuckJobs.find((j) => j.taskId === 't-stuck')?.stepText, 'Merge');
  assert.equal(stuckJobs.find((j) => j.routineId === 'rt-q')?.state, 'queued');
  assert.equal(parts.runningPanoramaLiveJobs(stuckJobs).length, 0);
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

test('cross-host Bot dispatch from host A to host B counts once, respects host scope, and detects remote waiting', () => {
  const bot = makeBot({ id: 'bot-a', hostId: 'hA', name: 'Deployer' });
  const runningRemoteSession = makeSession({
    id: 'hB/s-remote',
    rawId: 's-remote',
    hostId: 'hB',
    hostName: 'Linux',
    title: 'Deploy on Linux',
    origin: 'bot_work',
    status: 'running',
    phase: 'running',
    bot: { botId: 'bot-a', botName: 'Deployer', homeHostId: 'hA' },
  });
  const remoteDispatch = makeRequest({
    id: 'req-x',
    hostId: 'hA',
    botId: 'bot-a',
    targetHostId: 'hB',
    sessionId: 's-remote',
    title: 'Deploy on Linux',
    status: 'running',
    endedAt: undefined,
  });
  const store = makeStore({
    hosts: [
      { id: 'hA', name: 'Mac', signal: 'connected', connection: 'direct' },
      { id: 'hB', name: 'Linux', signal: 'connected', connection: 'direct' },
    ],
    bots: [bot],
    botRequests: [remoteDispatch],
    botSessions: [runningRemoteSession],
  });

  // All computers view deduplicates home A dispatch + target B session into one running job on B.
  const allJobs = parts.buildPanoramaLiveJobs(store, null, 'en');
  assert.equal(allJobs.length, 1, `Expected 1 deduplicated cross-host job, got ${allJobs.length}`);
  assert.equal(parts.runningPanoramaLiveJobs(allJobs).length, 1);
  assert.equal(allJobs[0].hostId, 'hB');
  assert.equal(allJobs[0].botHostId, 'hA');
  assert.equal(allJobs[0].sessionId, 'hB/s-remote');
  assert.equal(allJobs[0].canStop, true);

  // Host filter scopes by target host B, not home host A.
  assert.equal(parts.buildPanoramaLiveJobs(store, 'hB', 'en').length, 1);
  assert.equal(parts.buildPanoramaLiveJobs(store, 'hA', 'en').length, 0);

  // Remote session waiting for permission downgrades the dispatch to needs-you (0 running).
  const waitingStore = makeStore({
    hosts: store.hosts,
    bots: [bot],
    botRequests: [remoteDispatch],
    botSessions: [{
      ...runningRemoteSession,
      status: 'awaiting_permission',
      phase: 'needs_you',
      pendingRequestCount: 1,
    }],
  });
  const waitingJobs = parts.buildPanoramaLiveJobs(waitingStore, null, 'en');
  assert.equal(waitingJobs.length, 1);
  assert.equal(waitingJobs[0].state, 'needs-you');
  assert.equal(parts.runningPanoramaLiveJobs(waitingJobs).length, 0);
  assert.equal(waitingJobs[0].canStop, false);

  // A queued cross-host dispatch without sessionId keeps botHostId = home host A so opening the Bot targets hA.
  const queuedStore = makeStore({
    hosts: store.hosts,
    bots: [bot],
    botRequests: [makeRequest({
      id: 'req-q',
      hostId: 'hA',
      botId: 'bot-a',
      targetHostId: 'hB',
      sessionId: undefined,
      title: 'Queued on Linux',
      status: 'queued',
      endedAt: undefined,
    })],
  });
  const queuedJobs = parts.buildPanoramaLiveJobs(queuedStore, 'hB', 'en');
  assert.equal(queuedJobs.length, 1);
  assert.equal(queuedJobs[0].hostId, 'hB');
  assert.equal(queuedJobs[0].botHostId, 'hA');
});


test('live jobs use the dispatch clock for Bot times and compare all hosts on the phone clock', () => {
  const dispatch = makeRequest({
    status: 'running', hostId: 'home', targetHostId: 'work',
    startedAt: NOW + 240_000, updatedAt: NOW + 250_000,
  });
  const store = makeStore({
    botRequests: [dispatch, makeRequest({
      id: 'fallback', hostId: 'unknown', status: 'running', updatedAt: NOW - 90_000,
    })],
    sessions: [makeSession({ status: 'running', phase: 'running', hostId: 'work',
      id: 'work/s1', updatedAt: NOW - 310_000 })],
    tasks: [{ id: 't', hostId: 'home', title: 'Task', steps: [], status: 'running',
      createdAt: NOW, updatedAt: NOW + 270_000 }],
    routines: [{ id: 'r', hostId: 'work', name: 'Run', updatedAt: NOW - 340_000,
      activeRun: { id: 'r1', status: 'running', startedAt: NOW - 370_000 } }],
    onPhoneClock: (host, at) => at + ({ home: -300_000, work: 300_000 }[host] ?? 0),
  });
  const jobs = parts.buildPanoramaLiveJobs(store, null, 'en');
  assert.deepEqual(jobs.map((j) => j.id), [
    'session:work/s1', 'task:home/t', 'routine:work/r:r1', 'botreq:home/req-1', 'botreq:unknown/fallback',
  ]);
  assert.equal(jobs[3].hostId, 'work');
  assert.equal(jobs[3].startedAt, NOW - 60_000);
  assert.equal(jobs[4].startedAt, NOW - 90_000);
  assert.equal(dispatch.updatedAt, NOW + 250_000);
});
