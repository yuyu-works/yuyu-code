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
import { transcriptHit } from '../main/ets/components/TranscriptSearch.ts';
import { ownAnswers } from '../main/ets/state/HostSessions.ts';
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

function loadHarness(enabled = kit.IOS_PARITY_UI) {
  let lastSessionProps = null;
  const parts = {
    ...kit,
    ...botHelpers, ownAnswers, LengthMetrics: { vp: n => n },
    IOS_PARITY_UI: enabled, securityLock: { lockCount: 0, isLocked: false, snapshot() { return { locked: this.isLocked }; } },
    accountSession: { sessionGeneration: 1 },
    text: { RectWidthStyle: { TIGHT: 0 }, RectHeightStyle: { MAX: 1 } },
    firstMessageDraftId,
    joinDraftText,
    ThreadPlace, transcriptHit,
    ThreadRefDirectory: class { sync() {} find() { return null; } dispose() {} },
    PendingActionTracker,
    pendingErrorMessage,
    personalAgentCopy,
    scaledFont: (size) => size,
    LengthMetrics: { vp: n => n },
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
  const openServer = () => {};
  const chatPage = open(parts.BotChatPage, {
    onOpenMcpServer: openServer,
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
  assert.equal(getLastSessionProps()?.onOpenMcpServer, openServer);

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

function searchChat(props) {
  const { parts, getLastSessionProps } = loadHarness(props.fromParitySearch === true);
  const { store } = openApp(new Map(), { ...botHelpers, ...swarmProtocol });
  const bot = makeBot();
  store.bots = [bot];
  const opened = [];
  store.openSession = id => opened.push(id);
  store.botAppear = store.refreshAgentOptions = store.refreshPendingBotAsks = store.botDisappear = noop;
  const page = open(parts.BotChatPage, {
    store, hostId: 'h1', botId: bot.id, chatId: 'side', palette, strings: { language: 'en' }, ...props,
  });
  const detail = () => { textOn(page); return getLastSessionProps(); };
  return { page, detail, opened, bot };
}

test('an embedded Bot session forwards the routine action on its own computer', (t) => {
  const opened = [];
  const { page, detail } = searchChat({ onOpenRoutine: (host, id) => opened.push([host, id]) });
  t.after(() => page.aboutToDisappear());
  const thread = detail();
  assert.equal(thread.sessionId, 'h1/sess-side');
  assert.equal(thread.hideHeader, true);
  thread.onOpenRoutine('h1', 'weekly');
  assert.deepEqual(opened, [['h1', 'weekly']]);
});

test('Bot chat menus open side questions only on the matching personal thread (#2251)', (t) => {
  const { page, detail, bot } = searchChat({ chatId: 'main', fromParitySearch: true });
  t.after(() => page.aboutToDisappear());
  bot.chats[1].title = 'Planning';
  const { store } = page;
  const sideChat = { route: 'native', entries: [] };
  const row = () => {
    page.switcherOpen = true;
    return controls(page).find(c => c.label.includes('Side chat'));
  };
  for (const chat of bot.chats.slice(0, 2)) {
    page.switchToChat(chat.id);
    const sessionId = 'h1/' + chat.sessionId;
    store.activeSessionId = sessionId;
    store.activeThread = { sessionId, entries: [], origin: 'bot_main', sideChat };
    assert.equal(detail().botSideChat, true, chat.kind);
    row().press();
    assert.equal(page.switcherOpen, false);
    assert.equal(detail().sessionId, sessionId);
    assert.match(detail().externalActionSignal, /:sideChat$/);
  }
  const stale = row();
  const previous = detail().externalActionSignal;
  store.activeSessionId = 'h1/sess-main';
  stale.press();
  assert.equal(detail().externalActionSignal, previous);
  assert.equal(detail().botSideChat, false);
  assert.equal(row(), undefined);
  store.activeSessionId = 'h1/sess-side';
  for (const change of [{ sessionId: 'h1/sess-main' }, { sideChat: undefined }, { origin: 'bot_work' }]) {
    store.activeThread = { sessionId: store.activeSessionId, entries: [], sideChat, ...change };
    assert.equal(detail().botSideChat, false);
    assert.equal(row(), undefined);
  }
  store.activeThread = { sessionId: store.activeSessionId, entries: [], sideChat };
  bot.chats[1].kind = 'channel';
  bot.chats[1].channel = { direct: true, channelKey: 'direct' };
  assert.equal(detail().botSideChat, false);
  assert.equal(row(), undefined);
  page.switchToChat('blank');
  assert.equal(row(), undefined);
});

test('searchEntryId stays with the exact Bot chat and never opens its default chat for a missing target', () => {
  const { page, detail } = searchChat({ searchEntryId: 'entry' });
  assert.equal(detail().sessionId, 'h1/sess-side');
  assert.equal(detail().searchEntryId, 'entry');
  page.switchToChat('main');
  assert.equal(detail().searchEntryId, '');
  const missing = searchChat({ chatId: 'gone', searchEntryId: 'entry' });
  assert.ok(!missing.opened.includes('h1/sess-main'));
  assert.equal(missing.detail(), null);
});

test('Bot searchPos forwards zero and a second hit without switching chats or disturbing the quote', () => {
  const { page, detail } = searchChat({ fromParitySearch: true, searchEntryId: 'entry', searchPos: 0 });
  assert.equal(detail().fromParitySearch, true);
  assert.equal(detail().searchPos, 0);
  page.searchPos = 23;
  assert.equal(detail().searchPos, 23);
  assert.equal(detail().sessionId, 'h1/sess-side');
  assert.equal(page.draftQuote, '');
  page.switchToChat('main');
  assert.equal(detail().searchPos, -1);
  assert.equal(detail().fromParitySearch, false);
});

test('onAbout belongs to the heading only, with the original switcher as the default', () => {
  const visits = [];
  const links = [];
  const { page, detail } = searchChat({ onAbout: (...args) => visits.push(args), onOpenBot: (...args) => links.push(args) });
  const title = p => controls(p).find(c => c.label.includes('Side chat'));
  title(page).press();
  assert.deepEqual(visits, [['h1', 'bot-1']]);
  assert.equal(page.switcherOpen, false);
  detail().onOpenBot('h2', 'other');
  assert.deepEqual(links, [['h2', 'other']]);
  assert.equal(visits.length, 1);
  const original = searchChat({}).page;
  title(original).press();
  assert.equal(original.switcherOpen, true);
});

function jumpFixture(enabled, fromParitySearch) {
  const { RealSessionDetailPage, parts } = loadHarness(enabled);
  const { securityLock, accountSession } = parts;
  const entry = { id: 'match', kind: 'assistant', text: 'hello' };
  const scrolls = [], notices = [], scheduled = [];
  const store = {
    activeHost: { signal: 'online' }, activeSessionId: 'h/s', activeThread: { sessionId: 'h/s', entries: [entry] },
    workflowOwner: () => 'account', workflowSuggestionsFor: () => [], isLive: () => true,
    conversation: [{ id: 'row', entries: [entry] }], showToast: message => notices.push(message),
  };
  const page = Object.assign(new RealSessionDetailPage.struct(), {
    sessionId: 'h/s', searchEntryId: entry.id, searchPos: -1, fromParitySearch, strings: { language: 'en' }, store,
    syncThreadRefs: noop, syncDockPlace: noop, cardsPause: { showCards: noop },
    scheduleSearch() { scheduled.push(this.scrollGeneration); },
    scroller: { currentOffset: () => ({ yOffset: 0 }), scrollTo: options => scrolls.push(options.yOffset) },
    getUIContext: () => ({ px2vp: px => px, getComponentUtils: () => ({
      getRectangleById: id => ({ size: { height: 100 }, windowOffset: { y: id.endsWith(':row') ? 80 : 0 } }),
    }) }),
  });
  const lock = locked => {
    if (locked) securityLock.lockCount++;
    securityLock.isLocked = locked;
    page.onStoreChanged();
  };
  const seek = () => page.seekSearchEntry(scheduled.at(-1));
  return { page, store, notices, scrolls, scheduled, seek, lock, accountSession, parts };
}

test('only a new search reports a missing entry, both offline and at the end of history', () => {
  for (const [enabled, marked] of [[false, false], [false, true], [true, false], [true, true]]) {
    const { page, store, notices, seek, parts } = jumpFixture(enabled, marked);
    for (const signal of ['offline', 'online']) {
      store.activeHost.signal = signal;
      page.searchEntryId = 'missing';
      page.searchChanged();
      seek();
      assert.equal(page.searching, false);
      assert.deepEqual(notices.splice(0), enabled && marked ? [parts.sessionStrings('en').mentionEmpty] : []);
    }
  }
});

test('a lock between layout and measurement does not invalidate a legacy jump', () => {
  for (const enabled of [false, true]) {
    const { page, seek, lock, scrolls } = jumpFixture(enabled, false);
    page.searchChanged();
    seek();
    lock(true);
    lock(false);
    seek();
    assert.deepEqual(scrolls, [64]);
  }
});

test('a new search pauses across a long lock and resumes only for the same account, session and hit', t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1000 });
  for (const change of ['none', 'account', 'owner', 'session', 'entry', 'position']) {
    const { page, store, seek, lock, scrolls, notices, scheduled, accountSession } = jumpFixture(true, true);
    page.searchChanged();
    seek();
    lock(true);
    const before = scheduled.length;
    seek();
    assert.deepEqual(scrolls, []);
    assert.equal(scheduled.length, before);
    t.mock.timers.tick(60000);
    if (change === 'account') accountSession.sessionGeneration++;
    if (change === 'owner') store.workflowOwner = () => 'another';
    if (change === 'session') store.activeSessionId = 'h/other';
    if (change === 'entry') page.searchEntryId = 'changed';
    if (change === 'position') page.searchPos = 0;
    lock(false);
    assert.equal(scheduled.length, before + Number(change === 'none'), change);
    seek();
    assert.deepEqual(scrolls, change === 'none' ? [64] : [], change);
    assert.deepEqual(notices, []);
    assert.equal(page.searching, false);
  }
});

test('Session searchPos scrolls by the laid-out line, including zero and a new hit in the same entry', () => {
  const { RealSessionDetailPage } = loadHarness(true);
  const entry = { id: 'one', kind: 'assistant', text: 'Hello **world**!' };
  const row = { id: entry.id, work: false, entries: [entry], markdown: kit.parseMarkdown(entry.text) };
  const offsets = [];
  const ranges = [];
  const page = Object.assign(new RealSessionDetailPage.struct(), {
    sessionId: 'h1/s', fromParitySearch: true, searchEntryId: 'one', searchPos: 0, strings: { language: 'en' },
    store: {
      activeSessionId: 'h1/s', activeThread: { sessionId: 'h1/s', entries: [entry] },
      workflowOwner: () => 'account', isLive: () => true, conversation: [row],
    },
    scroller: { currentOffset: () => ({ yOffset: 5 }), scrollTo: opts => offsets.push(opts.yOffset) },
    scheduleSearch: noop,
    getUIContext: () => ({
      px2vp: px => px / 2,
      getComponentUtils: () => ({
        getRectangleById: id => ({
          size: { height: 200 }, windowOffset: { y: id === 'transcript:h1%2Fs' ? 100 : id.endsWith(':hit') ? 320 : 240 },
        }),
      }),
    }),
  });
  const watch = name => RealSessionDetailPage.struct.watches.find(([key]) => key === name)?.[1];
  const seek = () => {
    page.seekSearchEntry(page.scrollGeneration);
    page.searchText = { getLayoutManager: () => ({
      getRectsForRange: range => { ranges.push(range.start); return [{ rect: { top: range.start * 10 } }]; },
    }) };
    page.seekSearchEntry(page.scrollGeneration);
  };
  page[watch('searchEntryId')]();
  seek();
  assert.equal(offsets.at(-1), 99);
  page.searchPos = 8;
  page[watch('searchPos')]();
  seek();
  assert.deepEqual(ranges, [0, 6]);
  assert.equal(offsets.at(-1), 129);
  page.searchPos = -1;
  page[watch('searchPos')]();
  seek();
  assert.equal(offsets.at(-1), 59);
});

test('a hit in a split reply attaches to just its own Markdown text or expanded code line', () => {
  const controller = {};
  const parts = {
    ...kit, ...load('theme/SessionStrings.ets'), scaledFont: n => n, themeProseFontFamily: () => '', themeUiFontFamily: () => '', themeCodeFontFamily: () => '',
    resolveMathContainerWidthVp: () => 320, maxInlineMathWidthVp: () => 300, computeEffectiveFontVp: n => n,
    appendInlineMathWidthBucket: token => token, inlineMathStore: { ensureStorageInitialized() {} },
    ThreadRefPress: class { controller = controller; },
  };
  Object.assign(parts, load('components/MarkdownText.ets', parts));
  const { ThreadEntryView } = load('components/ThreadEntryView.ets', parts);
  const code = Array.from({ length: 36 }, (_, i) => 'line ' + i).join('\n');
  const source = 'first paragraph '.repeat(320) + '\n\nA **second** paragraph.\n\n```js\n' + code + '\n```';
  const rows = new kit.ConversationRows().build([{ id: 'entry', kind: 'assistant', text: source }]);
  assert.ok(rows.length > 1);
  for (const term of ['second', 'line 32']) {
    const searchHit = transcriptHit(rows, 'entry', source.indexOf(term), 'h/s');
    assert.notEqual(searchHit.rowId, rows[0].id);
    const observed = [];
    const view = open(ThreadEntryView, {
      row: rows.find(row => row.id === searchHit.rowId), searchHit, palette: { ...palette, radii: {} },
      strings: { language: 'en' }, onSearchText: ref => observed.push(ref),
    });
    assert.equal(all(view, 'Text').filter(node => node.id?.[0] === searchHit.anchor).length, 1);
    if (term === 'second') {
      assert.equal(searchHit.column, 2);
      assert.deepEqual(observed, [controller]);
    } else {
      assert.equal(searchHit.line, 32);
      assert.equal(observed.length, 0);
    }
  }
});
