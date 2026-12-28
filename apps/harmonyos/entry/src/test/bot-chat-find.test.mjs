import { ownAnswers } from '../main/ets/state/HostSessions.ts';
// Find in session inside a Bot chat: opens from the existing chat switcher menu,
// reuses SessionDetailPage's find bar and search/jump logic on this chat's session (#1279).

import test from 'node:test';
import assert from 'node:assert/strict';

import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { all, controls, load, mountedComponent, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { mergeComposerCommands } from '../main/ets/state/ComposerInput.ts';
import * as botHelpers from '../main/ets/state/BotHelpers.ts';
import * as swarmProtocol from '../main/ets/state/SwarmProtocol.ts';
import { firstMessageDraftId } from '../main/ets/state/ComposerDrafts.ts';
import { joinDraftText } from '../main/ets/state/DraftTypes.ts';
import { ThreadPlace } from '../main/ets/state/ThreadPlace.ts';
import { PendingActionTracker } from '../main/ets/yuyu/YuyuPendingActions.ts';
import { pendingErrorMessage } from '../main/ets/yuyu/YuyuPendingText.ts';
import { personalAgentCopy } from '../main/ets/yuyu/YuyuPersonalAgentText.ts';
import { openApp } from './app-store.mjs';

const palette = {
  app: '#fff', card: '#fff', raised: '#fff', subtle: '#eee', line: '#ddd', lineSubtle: '#eee',
  ink: '#111', ink2: '#444', ink3: '#666', faint: '#999',
  fox: '#f60', control: '#06f', controlTint: '#eef', attDot: '#f60', attTint: '#fee',
  attRing: '#f60', ok: '#0a0', online: '#0a0', warning: '#c90', danger: '#d00', dangerStrong: '#d00',
  primaryBg: '#06f', primaryInk: '#fff', composerCard: '#fff',
};

const noop = () => {};

function loadHarness() {
  let lastSessionProps = null;
  const parts = {
    ...kit,
    ...botHelpers, ownAnswers, LengthMetrics: { vp: n => n },
    firstMessageDraftId,
    joinDraftText,
    ThreadPlace,
    ThreadRefDirectory: class { sync() {} find() { return null; } dispose() {} },
    PendingActionTracker,
    pendingErrorMessage,
    personalAgentCopy,
    scaledFont: (size) => size,
    MONO_FONT_FAMILY: 'monospace',
    BOTTOM_INSET_KEY: 'bottomInset',
    ATTACHMENT_COUNT: 10,
    BlurStyle: { COMPONENT_ULTRA_THICK: 1, COMPONENT_REGULAR: 2 },
    BlurStyleActivePolicy: { ALWAYS_ACTIVE: 1 },
    ThemeColorMode: { DARK: 1, LIGHT: 2 },
    AdaptiveColor: { DEFAULT: 1 },
    EnterKeyType: { Search: 1 },
    HitTestMode: { Transparent: 1 },
    ButtonType: { Normal: 1 },
    BarState: { Off: 1 },
    common: {},
    pasteboard: { MIMETYPE_TEXT_PLAIN: 'text/plain', createData: () => ({}), getSystemPasteboard: () => ({ setData: async () => {} }) },
    loadStoredStringPref: () => '',
    writeAppearancePref: noop,
    botStarterSuggestions: () => [],
    isFullAccessMode: () => false,
    modeIconOf: () => 'mode',
    usageLimitsBarName: () => '',
    resolveLimitBackupAccount: () => null,
    isBackupAccountAvailable: () => false,
    resolveComposerTightestLimit: () => null,
    resolveSessionLimitNotice: () => null,
    botWorkStartFailedTitleText: () => '',
    legacyPausedQueueRetryBlockedText: () => '',
    noticeContinuePromptText: () => '',
    noticeRetryWithBackupText: () => '',
    noticeSwitchAgentText: () => '',
    connectionDroppedUnansweredText: () => '',
    agentAccountLabel: () => '',
    flattenPluginSources: () => [],
    planStripVisible: () => false,
    prStateColor: () => '#666',
    signalColor: () => '#0a0',
    codexSignInText: () => ({}),
    TurnDots: noop,
    BotAvatarView: noop,
    BotSourceBadge: noop,
    BotLiveWorkStrip: noop,
    BotWorkApprovalDock: noop,
    BotWorkHeaderPill: noop,
    AlsoOpenOnCapsule: noop,
    BotArchivedChatsView: noop,
    BotColumnSheet: noop,
    BotQuickDispatchSheet: noop,
    BotPausedCallsSheet: noop,
    ConnectionMark: noop,
    ProjectIconMark: noop,
    SlowConnectionBanner: noop,
    SwarmHeaderChip: noop,
    ThemeBackgroundLayer: noop,
    ArchivedBar: noop,
    BotWorkReadOnlyBar: noop,
    CodexDeviceSignInSheet: noop,
    ComposerBar: noop,
    ContextSheet: noop,
    DecisionCompareSheet: noop,
    EditFromHereSheet: noop,
    NoticeCard: noop,
    SwitchAgentRetrySheet: noop,
    WorktreeGoneBar: noop,
    WorktreeGoneNote: noop,
    OutlineScrubber: noop,
    BotJobSheet: noop,
    RoutineRunBanner: noop,
    ComposerMenuLayer: noop,
    PlanStrip: noop,
    RemoveWorktreeSheet: noop,
    RequestDock: noop,
    RunStatusLine: noop,
    SessionBarMenuLayer: noop,
    PullRequestPreviewSheet: noop,
    SessionPanelSheet: noop,
    ForkChoiceSheet: noop,
    RateLimitCard: noop,
    SessionBranchesSheet: noop,
    SessionDelegateSheet: noop,
    SessionExportSheet: noop,
    SessionInfoSheet: noop,
    SideChatSheet: noop,
    SessionViewersSheet: noop,
    WorktreeSheet: noop,
    MediaViewerModal: noop,
    AudioPreviewModal: noop,
    LocalFilePreviewModal: noop,
    ArtifactViewerModal: noop,
    TranscriptRowCard: noop,
    QueuedMessagesStrip: noop,
    SwarmPanelSheet: noop,
    ThreadRefDetailsSheet: noop,
    SessionDetailPage: (props) => { lastSessionProps = props; },
  };
  for (const path of [
    'theme/BotStrings.ets',
    'theme/BotV2Strings.ets',
    'theme/SessionStrings.ets',
    'theme/ProjectStrings.ets',
    'theme/RequestStrings.ets',
    'theme/WorkbenchSwarmStrings.ets',
    'components/SessionHeader.ets',
    'components/BotAVComponents.ets',
    'pages/BotChatPage.ets',
  ]) {
    Object.assign(parts, load(path, parts));
  }
  parts.SessionOutlineSheet = load('components/SessionSheets.ets', parts).SessionOutlineSheet;
  const detailParts = { ...parts, mergeComposerCommands };
  const { SessionDetailPage: RealSessionDetailPage } = load('pages/SessionDetailPage.ets', detailParts);
  return { parts, RealSessionDetailPage, getLastSessionProps: () => lastSessionProps };
}

const makeBot = () => ({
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
  mainSessionId: 'sess-main',
  defaultChatId: 'main',
  chats: [
    { id: 'main', kind: 'main', sessionId: 'sess-main', title: 'Main chat', archived: false, createdAt: 1, updatedAt: 200 },
    { id: 'side', kind: 'user', sessionId: 'sess-side', title: 'Side chat', archived: false, createdAt: 2, updatedAt: 100 },
    { id: 'blank', kind: 'user', sessionId: '', title: '', archived: false, createdAt: 3, updatedAt: 50 },
  ],
  createdAt: 1,
  updatedAt: 200,
});

const makeEntries = (pairs) => pairs.map(([id, text], idx) => ({
  id,
  kind: idx % 2 === 0 ? 'user' : 'agent',
  text,
  markdown: text,
  content: [{ type: 'text', text }],
  timestamp: 1000 + idx * 100,
}));

test('Session outline keeps its content until dismissal on close, jump and system back', (t) => {
  const { parts, RealSessionDetailPage } = loadHarness();
  const { store } = openApp(new Map(), { ...botHelpers, ...swarmProtocol });
  const sessionId = 'h1/sess-main';
  store.activeSessionId = sessionId;
  store.activeThread = { sessionId, entries: makeEntries([['prompt', 'Check the build']]) };
  store.isLive = () => false;
  store.openSession = noop;
  store.ensureSessionLimits = noop;
  store.refreshSwarmMemberAsks = noop;
  store.refreshAgentOptions = async () => {};
  const page = open(RealSessionDetailPage, {
    store, sessionId, palette, strings: { language: 'en' }, hideHeader: true,
    getUIContext: () => ({ getFocusController: () => ({ clearFocus: noop }) }),
  });
  t.after(() => page.aboutToDisappear());
  const jumps = [];
  page.searchChanged = () => jumps.push(page.findTargetEntryId);
  for (const action of ['close', 'back', 'jump', 'close']) {
    page.openSheet('outline');
    const sheet = mountedComponent(page, parts.SessionOutlineSheet);
    const binding = all(page, 'Stack').find(set => set.bindSheet)?.bindSheet;
    assert.equal(binding[0], true);
    assert.ok(textOn(sheet).includes('Check the build'));
    if (action === 'close') all(sheet, 'Stack').find(set => set.onClick).onClick[0]();
    if (action === 'jump') controls(sheet).find(c => c.label.includes('Check the build')).press();
    if (action !== 'back') assert.equal(page.sheetOpen, false);
    assert.equal(page.activeSheetKind, 'outline', action);
    binding[2].onDisappear();
    assert.equal(page.sheetOpen, false);
    assert.equal(page.activeSheetKind, 'none');
    assert.equal(mountedComponent(page, parts.SessionOutlineSheet), undefined);
  }
  assert.deepEqual(jumps, ['prompt']);
});

test('Bot chat lists keep the main chat first and group working and waiting sessions by recency', () => {
  const { parts } = loadHarness();
  const bot = makeBot();
  const sessions = new Map();
  const add = (id, kind, updatedAt, state, archived = false) => {
    bot.chats.push({ id, kind, updatedAt, createdAt: 1, sessionId: id, title: id, archived });
    sessions.set('h1/' + id, { updatedAt, ...state });
  };
  add('busy', 'user', 10, { phase: 'running' });
  add('ask', 'user', 20, { pendingRequestCount: 1 });
  add('closed', 'user', 400, { phase: 'running' }, true);
  add('recent', 'channel', 300, { phase: 'idle' });
  add('waiting', 'channel', 30, { phase: 'needs_you' });
  const props = { bot, hostId: 'h1', store: { findSession: id => sessions.get(id) } };
  const sheet = Object.assign(new parts.BotChatSwitcherSheet.struct(), props);
  const { BotPage } = load('pages/BotPage.ets', parts);
  const page = Object.assign(new BotPage.struct(), props);
  const ids = list => list.map(chat => chat.id);
  assert.deepEqual(ids(sheet.directChats()), ['main', 'ask', 'busy', 'side', 'blank']);
  assert.deepEqual(ids(page.yourChats(bot)), ['ask', 'busy', 'side', 'blank']);
  assert.deepEqual(ids(sheet.channelChats()), ['waiting', 'recent']);
  assert.deepEqual(ids(page.channelChats(bot)), ['waiting', 'recent']);
  sessions.clear();
  assert.deepEqual(ids(sheet.directChats()), ['main', 'side', 'blank', 'ask', 'busy']);
});

test('BotChatPage opens Find in session from the chat switcher menu, searches this chat, and jumps between matches (#1279)', async () => {
  const { parts, RealSessionDetailPage, getLastSessionProps } = loadHarness();
  const app = openApp(new Map(), {
    ...botHelpers,
    writeAppearancePref: noop,
    writeStoredStringListPref: noop,
    APPEARANCE_KEY_HOME_BOT_ORDER_UNSENT: 'unsent',
    APPEARANCE_KEY_STAR_RECORD: 'stars',
    relayRegions: { officialPinOf: () => null },
    ...swarmProtocol,
  });
  const { store } = app;
  const bot = makeBot();
  store.bots = [bot];
  store.botSessions = [
    { id: 'h1/sess-main', rawId: 'sess-main', hostId: 'h1', hostName: 'Mac', title: 'Main chat', agentId: 'codex', agentName: 'Codex', origin: 'bot_main', status: 'ready', phase: 'idle', pendingRequestCount: 0, updatedAt: 200, projectPath: '', projectName: '' },
    { id: 'h1/sess-side', rawId: 'sess-side', hostId: 'h1', hostName: 'Mac', title: 'Side chat', agentId: 'codex', agentName: 'Codex', origin: 'bot_main', status: 'ready', phase: 'idle', pendingRequestCount: 0, updatedAt: 100, projectPath: '', projectName: '' },
  ];
  const mainEntries = makeEntries([
    ['e-old', 'Please deploy release v1'],
    ['e-mid', 'Checking build logs'],
    ['e-new', 'Finished deploy release v2'],
  ]);
  const sideEntries = makeEntries([
    ['e-side', 'Side chat deploy note'],
  ]);

  const setActiveChatThread = (fullId, entries) => {
    store.activeSessionId = fullId;
    store.activeSummary = store.botSessions.find((s) => s.id === fullId);
    store.activeHost = store.hosts[0];
    store.activeThread = { sessionId: fullId, title: store.activeSummary?.title ?? '', entries, older: undefined, projectPath: '' };
    store.conversation = entries.map((entry) => ({ id: `row:${entry.id}`, entries: [entry], work: false }));
    store.isLive = (id) => id === fullId;
  };
  setActiveChatThread('h1/sess-main', mainEntries);
  store.openSession = noop;
  store.botAppear = noop;
  store.botDisappear = noop;
  store.refreshAgentOptions = async () => {};
  store.refreshPendingBotAsks = async () => {};
  store.ensureSessionLimits = noop;
  store.refreshSwarmMemberAsks = noop;

  const findCalls = [];
  const client = store.clients.get('h1');
  const origCall = client.call.bind(client);
  client.call = async (req) => {
    if (req.method === 'sessions.find') {
      findCalls.push({ sessionId: req.params.sessionId, query: req.params.query });
      if (req.params.sessionId === 'sess-main' && req.params.query === 'deploy') {
        return {
          sessionFind: {
            matches: [
              { pos: 0, entryId: 'e-old', role: 'user' },
              { pos: 2, entryId: 'e-new', role: 'user' },
            ],
            capped: false,
          },
        };
      }
      if (req.params.sessionId === 'sess-side' && req.params.query === 'deploy') {
        return {
          sessionFind: {
            matches: [{ pos: 0, entryId: 'e-side', role: 'user' }],
            capped: false,
          },
        };
      }
      return { sessionFind: { matches: [], capped: false } };
    }
    return origCall(req);
  };

  // 1. Open BotChatPage on main chat, open switcher sheet, click "Find in session".
  const chatPage = open(parts.BotChatPage, {
    store,
    hostId: 'h1',
    botId: 'bot-1',
    chatId: 'main',
    palette,
    strings: { language: 'en' },
    isDark: false,
  });
  textOn(chatPage);
  assert.equal(getLastSessionProps()?.sessionId, 'h1/sess-main');
  assert.equal(getLastSessionProps()?.hideHeader, true);

  chatPage.switcherOpen = true;
  const switcherRendered = textOn(chatPage);
  assert.ok(switcherRendered.includes('Find in session'), `Expected 'Find in session' in BotChatSwitcherSheet, got: ${switcherRendered}`);

  const findControl = controls(chatPage).find((c) => c.label.includes('Find in session'));
  assert.ok(findControl, 'Find in session menu row should be clickable');
  findControl.press();
  assert.equal(chatPage.switcherOpen, false, 'Switcher sheet should close after tapping Find in session');

  textOn(chatPage);
  const signal = getLastSessionProps()?.externalActionSignal ?? '';
  assert.ok(signal.endsWith(':findInSession'), `Expected externalActionSignal ending with :findInSession, got: ${signal}`);

  // 2. Drive the real SessionDetailPage embedded with hideHeader: true and verify find bar + search + jump.
  const scrolledTo = [];
  const detailPage = open(RealSessionDetailPage, {
    store,
    sessionId: 'h1/sess-main',
    palette,
    strings: { language: 'en' },
    hideHeader: true,
    isDark: false,
    externalActionSignal: '',
  });
  detailPage.scroller = {
    currentOffset: () => ({ xOffset: 0, yOffset: 0 }),
    scrollTo: (opts) => { scrolledTo.push(opts.yOffset); },
  };
  detailPage.getUIContext = () => ({
    px2vp: (px) => px,
    getComponentUtils: () => ({
      getRectangleById: (id) => {
        if (id === `transcript:${encodeURIComponent('h1/sess-main')}`) {
          return { size: { width: 360, height: 600 }, windowOffset: { x: 0, y: 100 } };
        }
        if (id.includes(encodeURIComponent('row:e-old'))) {
          return { size: { width: 340, height: 60 }, windowOffset: { x: 0, y: 180 } };
        }
        if (id.includes(encodeURIComponent('row:e-new'))) {
          return { size: { width: 340, height: 60 }, windowOffset: { x: 0, y: 520 } };
        }
        return { size: { width: 0, height: 0 }, windowOffset: { x: 0, y: 0 } };
      },
    }),
  });

  // Trigger externalActionSignal from BotChatPage -> opens SessionFindBar even when hideHeader is true.
  detailPage.externalActionSignal = signal;
  detailPage.onExternalActionChanged();
  assert.equal(detailPage.finding, true);
  assert.equal(all(detailPage, 'SessionFindBar').length, 1, 'SessionFindBar must render when hideHeader is true and finding is active');

  // Run find for "deploy" on this Bot chat's session.
  detailPage.findQuery = 'deploy';
  await detailPage.runSessionFind('h1/sess-main', 'deploy');
  assert.deepEqual(findCalls, [{ sessionId: 'sess-main', query: 'deploy' }]);
  assert.deepEqual(detailPage.findMatches, ['e-old', 'e-new']);
  assert.equal(detailPage.findTargetEntryId, 'e-new', 'Starts on the newest match');

  // Let seekSearchEntry resolve and jump to e-new (y = 520 - 100 - 16 = 404).
  detailPage.seekSearchEntry(detailPage.scrollGeneration);
  detailPage.seekSearchEntry(detailPage.scrollGeneration);
  assert.equal(scrolledTo.at(-1), 404);

  // Step earlier -> jumps to e-old (y = 180 - 100 - 16 = 64).
  detailPage.stepFind(1);
  assert.equal(detailPage.findTargetEntryId, 'e-old');
  detailPage.seekSearchEntry(detailPage.scrollGeneration);
  detailPage.seekSearchEntry(detailPage.scrollGeneration);
  assert.equal(scrolledTo.at(-1), 64);

  // Step later -> jumps back to e-new (y = 404).
  detailPage.stepFind(-1);
  assert.equal(detailPage.findTargetEntryId, 'e-new');
  detailPage.seekSearchEntry(detailPage.scrollGeneration);
  detailPage.seekSearchEntry(detailPage.scrollGeneration);
  assert.equal(scrolledTo.at(-1), 404);

  // Close find bar -> hides SessionFindBar cleanly.
  detailPage.closeFinding();
  assert.equal(detailPage.finding, false);
  assert.equal(all(detailPage, 'SessionFindBar').length, 0);

  // Switching to side chat searches side chat's session, and blank chat hides "Find in session".
  setActiveChatThread('h1/sess-side', sideEntries);
  detailPage.sessionId = 'h1/sess-side';
  detailPage.resetScroll();
  detailPage.findQuery = 'deploy';
  await detailPage.runSessionFind('h1/sess-side', 'deploy');
  assert.deepEqual(findCalls.at(-1), { sessionId: 'sess-side', query: 'deploy' });
  assert.equal(detailPage.findTargetEntryId, 'e-side');

  // Offline fallback when sessions.find is unavailable still searches loaded entries of this chat.
  const origFindInSession = store.findInSession.bind(store);
  store.findInSession = async () => null;
  detailPage.findQuery = 'Side chat';
  await detailPage.runSessionFind('h1/sess-side', 'Side chat');
  assert.deepEqual(detailPage.findMatches, ['e-side']);
  assert.equal(detailPage.findTargetEntryId, 'e-side');
  store.findInSession = origFindInSession;

  chatPage.switchToChat('blank');
  chatPage.switcherOpen = true;
  assert.ok(!textOn(chatPage).includes('Find in session'), 'Blank chat with no session should not offer Find in session');

  detailPage.aboutToDisappear();
  chatPage.aboutToDisappear();
});
