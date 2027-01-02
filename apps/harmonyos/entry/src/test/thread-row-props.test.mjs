import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { all, load, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import * as inlineMath from '../main/ets/state/InlineMathCache.ts';
import { PendingActionTracker } from '../main/ets/yuyu/YuyuPendingActions.ts';
import { pendingErrorMessage } from '../main/ets/yuyu/YuyuPendingText.ts';
import { ThreadPlace } from '../main/ets/state/ThreadPlace.ts';

const ETS_ROOT = new URL('../main/ets/', import.meta.url);

function readEts(rel) {
  return readFileSync(new URL(rel, ETS_ROOT), 'utf8');
}

function extractStructBody(src, structName) {
  const marker = `struct ${structName}`;
  const idx = src.indexOf(marker);
  assert.ok(idx >= 0, `struct ${structName} not found`);
  const start = src.indexOf('{', idx);
  let depth = 0;
  for (let i = start; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') {
      depth--;
      if (depth === 0) return src.slice(start + 1, i);
    }
  }
  throw new Error(`Unclosed struct ${structName}`);
}

function deepFreeze(value) {
  if (value === null || typeof value !== 'object' || Object.isFrozen(value)) return value;
  Object.freeze(value);
  for (const key of Object.keys(value)) {
    deepFreeze(value[key]);
  }
  return value;
}

const paletteMod = load('theme/Palette.ets', kit);
const stringsMod = load('theme/Strings.ets', kit);
const sessionStringsMod = load('theme/SessionStrings.ets', kit);
const requestStringsMod = load('theme/RequestStrings.ets', kit);
const typographyMod = load('theme/Typography.ets', kit);

const LIGHT = deepFreeze(paletteMod.LIGHT_PALETTE);
const DARK = deepFreeze(paletteMod.DARK_PALETTE);
const EN = deepFreeze(stringsMod.stringsFor('en'));
const ZH = deepFreeze(stringsMod.stringsFor('zh-CN'));

test('thread row structs do not declare @Prop on immutable content or large shared tables', () => {
  const tevSrc = readEts('components/ThreadEntryView.ets');
  const workSrc = readEts('components/WorkLine.ets');
  const mdSrc = readEts('components/MarkdownText.ets');

  const threadEntryBody = extractStructBody(tevSrc, 'ThreadEntryView');
  const storeEntryBody = extractStructBody(tevSrc, 'StoreThreadEntryView');
  const workLineBody = extractStructBody(workSrc, 'WorkLine');
  const mdBody = extractStructBody(mdSrc, 'MarkdownText');
  const mdCodeBody = extractStructBody(mdSrc, 'MarkdownCode');

  // ThreadEntryView: row, strings, blobUrls, agentOptions, providers, hostAgents are plain reference fields.
  for (const field of ['row', 'strings', 'blobUrls', 'agentOptions', 'providers', 'hostAgents']) {
    assert.doesNotMatch(
      threadEntryBody,
      new RegExp(`@Prop\\b[^;\\n]*\\b${field}\\s*[?:]`),
      `ThreadEntryView.${field} must not be @Prop`,
    );
  }
  assert.match(threadEntryBody, /\bpaletteBox\?\s*:\s*ThreadPaletteBox\b/);
  assert.match(threadEntryBody, /\bstringsBox\?\s*:\s*ThreadStringsBox\b/);
  assert.match(threadEntryBody, /\breadBlobUrl\?\s*:/);

  // StoreThreadEntryView: row and strings are plain reference fields; paletteBox is supported.
  for (const field of ['row', 'strings']) {
    assert.doesNotMatch(
      storeEntryBody,
      new RegExp(`@Prop\\b[^;\\n]*\\b${field}\\s*[?:]`),
      `StoreThreadEntryView.${field} must not be @Prop`,
    );
  }
  assert.match(storeEntryBody, /\bpaletteBox\?\s*:\s*ThreadPaletteBox\b/);
  assert.match(storeEntryBody, /\bstringsBox\?\s*:\s*ThreadStringsBox\b/);

  // WorkLine: entries and blobUrls are plain reference fields; paletteBox is supported.
  for (const field of ['entries', 'blobUrls']) {
    assert.doesNotMatch(
      workLineBody,
      new RegExp(`@Prop\\b[^;\\n]*\\b${field}\\s*[?:]`),
      `WorkLine.${field} must not be @Prop`,
    );
  }
  assert.match(workLineBody, /\bpaletteBox\?\s*:\s*ThreadPaletteBox\b/);

  // MarkdownText & MarkdownCode: staticBlocks and paletteBox are plain reference fields.
  assert.match(mdBody, /\bstaticBlocks\?\s*:/);
  assert.doesNotMatch(mdBody, /@Prop\b[^;\n]*\bstaticBlocks\s*[?:]/);
  assert.match(mdBody, /\bpaletteBox\?\s*:\s*ThreadPaletteBox\b/);
  assert.match(mdCodeBody, /\bpaletteBox\?\s*:\s*ThreadPaletteBox\b/);

  // Reactive primitives and dynamic props remain @Prop so updates without key changes still repaint.
  for (const field of [
    'textSizeIndex', 'isDark', 'language', 'online', 'canEdit', 'canFork',
    'noticeActions', 'noticeActionBusy', 'noticeCanSwitchAgent', 'noticeBackupName',
    'searchTarget', 'searchHit', 'blobsRevision', 'paletteVersion', 'hostMetaVersion',
    'hostName', 'agentName', 'takeoverAgentName', 'parentAgentName', 'pickNames',
  ]) {
    assert.match(
      threadEntryBody,
      new RegExp(`@Prop\\b[^;\\n]*\\b${field}\\s*[?:]`),
      `ThreadEntryView.${field} must stay @Prop`,
    );
  }
});

test('ThreadEntryView reads blobs, palette, strings, host metadata, and dynamic props without mutating frozen inputs', () => {
  const captured = {
    markdownProps: [],
    noticeProps: [],
    stepProps: [],
    turnFooterProps: [],
    takeoverProps: [],
    unknownProps: [],
  };
  const parts = {
    ...kit,
    ...inlineMath,
    ...typographyMod,
    ...paletteMod,
    ...stringsMod,
    ...sessionStringsMod,
    ...requestStringsMod,
    inlineMathStore: { ensureStorageInitialized() {}, release() {} },
    artifactTitles: { show() {}, hide() {}, name: (id) => id },
    scaledFont: (n, idx = 2) => n + (idx - 2),
    showAppToast: () => {},
    TurnDots: () => {},
    YuyuIcon: () => {},
    MarkdownText: (props) => { captured.markdownProps.push(props); },
    NoticeCard: (props) => { captured.noticeProps.push(props); },
    StepCheckCard: (props) => { captured.stepProps.push(props); },
    TurnFooter: (props) => { captured.turnFooterProps.push(props); },
    TakeoverLine: (props) => { captured.takeoverProps.push(props); },
    UnknownEntryCard: (props) => { captured.unknownProps.push(props); },
  };
  const { ThreadEntryView } = load('components/ThreadEntryView.ets', parts);

  // 1. Live blob resolution via readBlobUrl + blobsRevision (replaced store map reference)
  let blobMap = deepFreeze({});
  const readBlobUrl = (key) => blobMap[key];
  const paletteBox = { current: LIGHT };
  const stringsBox = { current: EN };
  const assistantEntry = deepFreeze({
    id: 'a1',
    kind: 'assistant',
    createdAt: 100,
    text: 'Hello **world**',
    imageBlobs: [{ hash: 'h123', mimeType: 'image/png' }],
  });
  const assistantRow = deepFreeze({
    id: 'a1',
    revision: 1,
    work: false,
    entries: [assistantEntry],
    markdown: kit.parseMarkdown('Hello **world**'),
  });
  const requestedBlobs = [];
  const view = open(ThreadEntryView, {
    row: assistantRow,
    sessionId: 'h1/s1',
    hostId: 'h1',
    paletteBox,
    paletteVersion: 1,
    stringsBox,
    language: 'en',
    textSizeIndex: 2,
    isDark: false,
    online: true,
    readBlobUrl,
    blobsRevision: 0,
    onEnsureBlob: (hash) => requestedBlobs.push(hash),
  });

  assert.deepEqual(requestedBlobs, ['h123']);
  assert.match(textOn(view), /Loading image/);
  assert.equal(all(view, 'Image').length, 0);
  assert.equal(captured.markdownProps.at(-1).staticBlocks, assistantRow.markdown);
  assert.equal(captured.markdownProps.at(-1).blocks, undefined);
  assert.equal(captured.markdownProps.at(-1).paletteBox, paletteBox);
  assert.equal(captured.markdownProps.at(-1).palette, undefined);

  // Switch language + dark palette + font size + online + blob arrives in a brand-new map object
  stringsBox.current = ZH;
  paletteBox.current = DARK;
  blobMap = deepFreeze({ 'h1/s1:h123': 'file:///cache/h123.png' });
  view.language = 'zh-CN';
  view.paletteVersion = 2;
  view.isDark = true;
  view.textSizeIndex = 4;
  view.online = false;
  view.blobsRevision = 1;

  const afterBlobText = textOn(view);
  assert.doesNotMatch(afterBlobText, /正在加载图片/);
  const imgs = all(view, 'Image');
  assert.equal(imgs.length, 1);
  assert.equal(captured.markdownProps.at(-1).language, 'zh-CN');
  assert.equal(captured.markdownProps.at(-1).paletteVersion, 2);
  assert.equal(captured.markdownProps.at(-1).isDark, true);
  assert.equal(captured.markdownProps.at(-1).textSizeIndex, 4);
  assert.equal(captured.markdownProps.at(-1).galleryOnline, false);

  // 2. Search target expands user bubble and forwards searchHit
  const userRow = deepFreeze({
    id: 'u1',
    revision: 2,
    work: false,
    entries: [{ id: 'u1', kind: 'user', createdAt: 101, text: 'Long prompt' }],
    markdown: kit.parseMarkdown('Long prompt'),
  });
  const userView = open(ThreadEntryView, {
    row: userRow,
    sessionId: 'h1/s1',
    hostId: 'h1',
    paletteBox,
    paletteVersion: 2,
    stringsBox,
    language: 'zh-CN',
    canEdit: false,
    searchTarget: false,
    searchHit: null,
  });
  textOn(userView);
  assert.equal(userView.expanded, false);
  userView.searchTarget = true;
  userView.searchHit = { rowId: 'u1', block: 0, cell: '', line: -1, column: 0, anchor: 'hit:0' };
  userView.canEdit = true;
  textOn(userView);
  assert.equal(userView.expanded, true);
  assert.equal(captured.markdownProps.at(-1).searchHit.anchor, 'hit:0');

  // 3. Notice card dynamic actions, busy, switch capability, backup name
  const noticeRow = deepFreeze({
    id: 'n1',
    revision: 3,
    work: false,
    entries: [{ id: 'n1', kind: 'notice', createdAt: 102, text: 'Failed' }],
  });
  const noticeView = open(ThreadEntryView, {
    row: noticeRow,
    sessionId: 'h1/s1',
    hostId: 'h1',
    paletteBox,
    paletteVersion: 2,
    stringsBox,
    language: 'en',
    noticeActions: { retry: true, resume: false },
    noticeActionBusy: false,
    noticeCanSwitchAgent: false,
    noticeBackupName: '',
  });
  textOn(noticeView);
  assert.equal(captured.noticeProps.at(-1).actionBusy, false);
  assert.equal(captured.noticeProps.at(-1).canSwitchAgent, false);
  assert.equal(captured.noticeProps.at(-1).palette, DARK);

  noticeView.noticeActions = { retry: true, resume: true };
  noticeView.noticeActionBusy = true;
  noticeView.noticeCanSwitchAgent = true;
  noticeView.noticeBackupName = 'Codex';
  paletteBox.current = LIGHT;
  noticeView.paletteVersion = 3;
  textOn(noticeView);
  assert.equal(captured.noticeProps.at(-1).actionBusy, true);
  assert.equal(captured.noticeProps.at(-1).canSwitchAgent, true);
  assert.equal(captured.noticeProps.at(-1).backupName, 'Codex');
  assert.equal(captured.noticeProps.at(-1).actions.resume, true);
  assert.equal(captured.noticeProps.at(-1).palette, LIGHT);

  // 4. StepCheckCard receives updated host metadata via hostMetaBox + hostMetaVersion
  const stepEntry = deepFreeze({
    id: 'st-prop-1',
    kind: 'tool',
    createdAt: 103,
    tool: { id: 'st-prop-1', name: 'report_step', status: 'done', category: 'other' },
  });
  kit.registerStepCheckData('st-prop-1', { stepId: 's1', state: 'done', picks: [] });
  const stepRow = deepFreeze({ id: 'st-prop-1', revision: 4, work: false, entries: [stepEntry] });
  const opts1 = deepFreeze([{ agentId: 'claude-code', config: [], remembered: {} }]);
  const opts2 = deepFreeze([{ agentId: 'codex', config: [], remembered: {} }]);
  const hostMetaBox = { agentOptions: opts1, providers: [], hostAgents: [], providersRevision: 1 };
  const stepView = open(ThreadEntryView, {
    row: stepRow,
    sessionId: 'h1/s1',
    hostId: 'h1',
    paletteBox,
    paletteVersion: 3,
    stringsBox,
    language: 'en',
    hostMetaBox,
    hostMetaVersion: 1,
    pickNames: [{ agent: 'Claude', model: undefined }],
  });
  textOn(stepView);
  assert.strictEqual(captured.stepProps.at(-1).agentOptions, opts1);
  assert.equal(captured.stepProps.at(-1).pickNames[0].agent, 'Claude');

  hostMetaBox.agentOptions = opts2;
  stepView.hostMetaVersion = 2;
  stepView.pickNames = [{ agent: 'Codex', model: undefined }];
  textOn(stepView);
  assert.strictEqual(captured.stepProps.at(-1).agentOptions, opts2);
  assert.equal(captured.stepProps.at(-1).pickNames[0].agent, 'Codex');

  // 5. TurnFooter canFork & online, TakeoverLine takeoverAgentName, UnknownEntryCard hostName
  const endRow = deepFreeze({
    id: 'end1', revision: 5, work: false,
    entries: [{ id: 'end1', kind: 'turn_end', createdAt: 104, stopReason: 'end_turn', durationMs: 1200 }],
    replyMarkdown: 'ok',
    replyEntryId: 'a1',
  });
  const endView = open(ThreadEntryView, {
    row: endRow, sessionId: 'h1/s1', hostId: 'h1',
    paletteBox, paletteVersion: 3, stringsBox, language: 'en', canFork: false, online: false,
  });
  textOn(endView);
  assert.equal(captured.turnFooterProps.at(-1).canFork, false);
  assert.equal(captured.turnFooterProps.at(-1).online, false);
  endView.canFork = true;
  endView.online = true;
  textOn(endView);
  assert.equal(captured.turnFooterProps.at(-1).canFork, true);
  assert.equal(captured.turnFooterProps.at(-1).online, true);
});

test('WorkLine resolves late-arriving blobs from store and updates palette via paletteBox', () => {
  const parts = {
    ...kit,
    ...paletteMod,
    ...sessionStringsMod,
    ...requestStringsMod,
    MONO_FONT_FAMILY: 'monospace',
    scaledFont: (n) => n,
    showAppToast: () => {},
    PendingActionTracker,
    pendingErrorMessage,
    DiffBlock: () => {},
    YuyuIcon: () => {},
    MarkdownText: () => {},
    ThreadCarriedRefsView: () => {},
    TurnDots: () => {},
  };
  const { WorkLine } = load('components/WorkLine.ets', parts);

  const entry = deepFreeze({
    id: 't-blob',
    kind: 'tool',
    createdAt: 1,
    tool: {
      name: 'screenshot',
      status: 'completed',
      category: 'other',
      imageBlobs: [{ hash: 'img99', mimeType: 'image/png' }],
    },
  });
  const entries = deepFreeze([entry]);
  const store = {
    textSizeIndex: 2,
    reduceMotion: true,
    sessionBlobsByKey: deepFreeze({}),
  };
  const paletteBox = { current: LIGHT };
  const line = open(WorkLine, {
    store,
    keyId: 'work:t-blob',
    entries,
    expandedKeys: ['work:t-blob'],
    paletteBox,
    paletteVersion: 1,
    language: 'en',
    textSizeIndex: 2,
    online: true,
    sessionId: 'h1/s1',
    blobsRevision: 0,
  });

  assert.equal(all(line, 'Image').length, 0);
  assert.match(textOn(line), /Loading image/);

  // Store replaces sessionBlobsByKey object reference and bumps blobsRevision
  store.sessionBlobsByKey = deepFreeze({ 'h1/s1:img99': 'file:///cache/img99.png' });
  line.blobsRevision = 1;
  paletteBox.current = DARK;
  line.paletteVersion = 2;
  line.language = 'zh-CN';

  assert.equal(all(line, 'Image').length, 1);
  assert.doesNotMatch(textOn(line), /正在加载图片/);
});

test('MarkdownText renders frozen staticBlocks + paletteBox and keeps legacy blocks + palette compatible', () => {
  const capturedCode = [];
  const parts = {
    ...kit,
    ...inlineMath,
    ...typographyMod,
    ...paletteMod,
    ...sessionStringsMod,
    inlineMathStore: { ensureStorageInitialized() {}, release() {} },
    artifactTitles: { show() {}, hide() {}, name: (id) => id },
    scaledFont: (n) => n,
    YuyuIcon: () => {},
    ReplyGalleryCard: () => {},
    RichBlockWebView: () => {},
    RunningThreadRefs: () => {},
    GitHubReferenceChip: () => {},
    runningMarkPlaceholder: () => '',
    threadRefMarkImage: () => '',
    NO_THREAD_REF_PRESS: {},
    ThreadRefPress: class { constructor() { this.controller = {}; } },
  };
  const { MarkdownText } = load('components/MarkdownText.ets', parts);

  const blocks = deepFreeze(kit.parseMarkdown('Hello **frozen**\n\n```ts\nconst x = 1;\n```\n'));
  const paletteBox = { current: LIGHT };
  const md = open(MarkdownText, {
    staticBlocks: blocks,
    paletteBox,
    paletteVersion: 1,
    language: 'en',
    textSizeIndex: 2,
    isDark: false,
  });
  assert.match(textOn(md), /Hello/);
  assert.match(textOn(md), /const/);

  // Update palette through paletteBox + paletteVersion
  paletteBox.current = DARK;
  md.paletteVersion = 2;
  md.isDark = true;
  assert.match(textOn(md), /Hello/);

  // Legacy caller: blocks + palette without paletteBox still works identically
  const legacyMd = open(MarkdownText, {
    blocks,
    palette: LIGHT,
    language: 'en',
    textSizeIndex: 2,
  });
  assert.match(textOn(legacyMd), /Hello/);
  const updatedBlocks = deepFreeze(kit.parseMarkdown('Updated **content**'));
  legacyMd.blocks = updatedBlocks;
  assert.match(textOn(legacyMd), /Updated/);
  void capturedCode;
});

test('SessionDetailPage passes reference boxes and omits large @Prop tables on rows', () => {
  const captured = { thread: [], store: [], work: [] };
  const noop = () => {};
  const scope = {
    ...kit,
    ownAnswers: new kit.OwnAnswers(),
    ThreadPlace,
    ThreadRefDirectory: class { sync() {} find() { return null; } dispose() {} },
    PendingActionTracker,
    mergeComposerCommands: () => [],
    resolveComposerTightestLimit: () => null,
    resolveSessionLimitNotice: () => null,
    resolveLimitBackupAccount: () => null,
    planStripVisible: () => false,
    botWorkStartFailedTitleText: () => '',
    sessionCouldNotContinueText: () => '',
    sessionStoppedTitleText: () => '',
    legacyPausedQueueRetryBlockedText: () => '',
    noticeContinuePromptText: () => '',
    noticeRetryWithBackupText: () => '',
    noticeSwitchAgentText: () => '',
    connectionDroppedUnansweredText: () => '',
    denyBlockedText: () => '',
    hostAppIssueText: () => '',
    sideAnswerReadyText: () => '',
    scaledFont: (n) => n,
    sessionStrings: () => ({ loading: 'Loading', history: 'History' }),
    ...stringsMod,
    ...load('theme/Metrics.ets', { LengthMetrics: { vp: (n) => n } }),
    PanelCover: noop,
    ThemeBackgroundLayer: noop,
    YuyuSessionHeader: noop,
    SessionHeader: noop,
    SessionFindBar: noop,
    RunStatusLine: noop,
    WorktreeSetupCard: noop,
    SwarmThreadApprovalRows: noop,
    NoticeCard: noop,
    RateLimitCard: noop,
    WorktreeGoneBar: noop,
    WorktreeGoneNote: noop,
    BotWorkReadOnlyBar: noop,
    ReadOnlyBar: noop,
    ArchivedBar: noop,
    ComposerBar: noop,
    RequestDock: noop,
    PlanStrip: noop,
    TurnDots: noop,
    EmptyReplyNotice: noop,
    ThreadCarriedRefsView: noop,
    ThreadEntryView: (props) => { captured.thread.push(props); },
    StoreThreadEntryView: (props) => { captured.store.push(props); },
    WorkLine: (props) => { captured.work.push(props); },
    Scroller: class { scrollTo() {} currentOffset() { return { yOffset: 0 }; } isAtEnd() { return true; } },
  };
  const { SessionDetailPage } = load('pages/SessionDetailPage.ets', scope);

  const entries = [
    { id: 'u1', kind: 'user', text: 'hi', createdAt: 1 },
    { id: 't1', kind: 'tool', createdAt: 2, tool: { id: 't1', name: 'read_file', status: 'done', category: 'read' } },
    { id: 'p1', kind: 'permission', createdAt: 3, permission: { requestId: 'r1', title: 'Allow', options: [] } },
  ];
  const rows = [
    { id: 'u1', revision: 1, work: false, entries: [entries[0]] },
    { id: 'work:t1', revision: 2, work: true, entries: [entries[1]] },
    { id: 'p1', revision: 3, work: false, entries: [entries[2]] },
  ];
  const store = {
    providersRevision: 1,
    textSizeIndex: 2,
    reduceMotion: false,
    readySession: 'h1/s1',
    threadError: null,
    pageLoading: false,
    sessionBlobsByKey: { 'h1/s1:b1': 'file:///b1.png' },
    sessionBlobsRevision: 3,
    activeHost: { id: 'h1', name: 'Mac', connection: 'direct' },
    activeSummary: { id: 'h1/s1', hostId: 'h1', hostName: 'Mac', agentId: 'claude-code', agentName: 'Claude', projectPath: '/p', title: 'S1' },
    activeThread: { sessionId: 'h1/s1', agentId: 'claude-code', status: 'ready', entries, queuedMessages: [] },
    activeDraft: { text: '', held: [], switchAgentId: '', switchSummarize: false, handingOver: false, switchTaken: false, switched: false, refs: [] },
    conversation: rows,
    toolTimes: new kit.ToolTimes(),
    allAgentsByHost: {},
    hostAgentsByHost: {},
    agentOptionsByHost: {},
    agentProvidersByHost: {},
    usageLimitHosts: [],
    isLive: () => true,
    hostOnline: () => true,
    isHostCutOff: () => false,
    agentCapabilitiesFor: () => undefined,
    providersForHost: () => [],
    canForkSession: () => false,
    agentDisplayName: (_h, id) => id,
    agentNameForHost: (_h, id) => id,
    workflowSuggestionsFor: () => [],
    galleryLoaderFor: () => undefined,
    swarmMemberApprovalsFor: () => [],
    pendingAskFor: () => undefined,
    directSubagentsOf: () => [],
    sessionSwarmInfo: () => undefined,
    sessionComputerState: () => null,
    hasSwarmFor: () => false,
    findSession: () => undefined,
    onPhoneClock: (_h, t) => t,
    isHostConnected: () => true,
    tasks: [],
    bots: [],
    hosts: [{ id: 'h1', name: 'Mac', connection: 'direct' }],
    sessions: [],
    subSessions: [],
    botSessions: [],
    taskSessions: [],
    archivedSessions: [],
    allHostSessions: () => [],
    refreshSwarmMemberAsks: () => {},
    hostRichAgents: () => [],
    refreshHostAgents: async () => {},
    sessionIssues: new Map(),
    pendingAsksBySession: {},
    workflowSuggestionsBySession: {},
    browserTabsBySession: {},
    commandsByHost: {},
    projectsByHost: {},
    hostProvidersByHost: {},
    hostDetailsByHost: {},
    appIssues: {},
    sessionIssue: '',
    queuedSend: '',
    activeTiles: [],
    agentAccount: () => undefined,
    hostById: () => ({ id: 'h1', name: 'Mac', connection: 'direct' }),
    agentProviderConfig: () => undefined,
    modelWordsFor: () => undefined,
    boardWork: () => undefined,
    viewersForSession: () => [],
    surfaceNamesForSession: () => [],
    canMuteHost: () => false,
    isSessionMuted: () => false,
    hostSupportsSidebarPins: () => false,
    showsComputerPinPlace: () => false,
    botById: () => undefined,
    boundProviders: () => [],
    isOfficialDisabled: () => false,
    supportsOfficialAccountFor: () => true,
    baseSessionProvider: () => null,
    isOfficialDisabledFor: () => false,
    commandsForHost: () => [],
    projectIconFor: () => undefined,
    projectIsRepo: () => false,
    waitingElsewhereCount: () => 0,
    swarmPendingApprovalsFor: () => [],
    swarmSessionActivityFor: () => ({}),
    subSessionsOf: () => [],
    effectiveSessionProvider: () => null,
    isHostQueueReorderSupported: () => false,
    canSend: () => true,
    hasQueuedMessages: () => false,
    isWorktreeRemovalPending: () => false,
    dropArtifactLink: () => {},
  };
  const page = open(SessionDetailPage, {
    store,
    sessionId: 'h1/s1',
    palette: LIGHT,
    strings: EN,
    hideHeader: true,
    hideComposer: true,
  });
  textOn(page);

  assert.equal(captured.thread.length, 1);
  assert.equal(captured.work.length, 1);
  assert.equal(captured.store.length, 1);

  const tp = captured.thread[0];
  assert.equal(tp.palette, undefined);
  assert.equal(tp.paletteBox.current, LIGHT);
  assert.equal(tp.strings, undefined);
  assert.equal(tp.stringsBox.current, EN);
  assert.equal(tp.language, 'en');
  assert.equal(tp.blobUrls, undefined);
  assert.equal(tp.readBlobUrl('h1/s1:b1'), 'file:///b1.png');
  assert.equal(tp.blobsRevision, 3);
  assert.equal(tp.pickNames, undefined);

  const wp = captured.work[0];
  assert.equal(wp.palette, undefined);
  assert.equal(wp.paletteBox.current, LIGHT);
  assert.equal(wp.blobUrls, undefined);
  assert.equal(wp.blobsRevision, 3);

  const sp = captured.store[0];
  assert.equal(sp.palette, undefined);
  assert.equal(sp.paletteBox.current, LIGHT);
  assert.equal(sp.strings, undefined);
  assert.equal(sp.stringsBox.current, EN);
  assert.equal(sp.language, 'en');

  // Changing palette and strings on SessionDetailPage updates boxes and bumps versions
  const prevPaletteVer = tp.paletteVersion;
  page.palette = DARK;
  page.strings = ZH;
  textOn(page);
  assert.equal(captured.thread.at(-1).paletteBox.current, DARK);
  assert.ok(captured.thread.at(-1).paletteVersion > prevPaletteVer);
  assert.equal(captured.thread.at(-1).stringsBox.current, ZH);
  assert.equal(captured.thread.at(-1).language, 'zh-CN');
  page.aboutToDisappear();
});

test('StoreThreadEntryView uses paletteBox/stringsBox while keeping protected approval palette and live store names', () => {
  const captured = { approval: [], artifact: [] };
  const parts = {
    ...kit,
    ...paletteMod,
    ...stringsMod,
    ANSWER_WAIT_OPACITY: 0.5,
    ApprovalCard: (props) => { captured.approval.push(props); },
    ThreadArtifactCard: (props) => { captured.artifact.push(props); },
  };
  const { StoreThreadEntryView } = load('components/ThreadEntryView.ets', parts);

  const customLight = deepFreeze({ ...LIGHT, app: '#fafafa' });
  const customDark = deepFreeze({ ...DARK, app: '#101010' });
  const paletteBox = { current: customLight };
  const stringsBox = { current: EN };
  const store = {
    tasks: [],
    activeThread: { entries: [] },
    workflowSuggestionsFor: () => [],
    hostSupportsPersonalAgent: () => false,
    onPhoneClock: (_h, t) => t,
  };

  // Pending approval must still use resolveProtectedPalette(isDark), never custom theme palette
  const permRow = deepFreeze({
    id: 'p1', revision: 1, work: false,
    entries: [{ id: 'p1', kind: 'permission', createdAt: 1, permission: { requestId: 'req1', title: 'Run', options: [] } }],
  });
  const permView = open(StoreThreadEntryView, {
    store,
    sessionId: 'h1/s1',
    hostId: 'h1',
    hostName: 'Mac',
    agentId: 'claude-code',
    agentName: 'Claude',
    row: permRow,
    paletteBox,
    paletteVersion: 1,
    stringsBox,
    language: 'en',
    isDark: false,
    online: true,
  });
  textOn(permView);
  assert.deepEqual(captured.approval.at(-1).palette, paletteMod.resolveProtectedPalette(false));
  assert.strictEqual(captured.approval.at(-1).strings, EN);
  assert.equal(captured.approval.at(-1).agentName, 'Claude');

  // Switch dark mode, language, and agentName
  stringsBox.current = ZH;
  permView.isDark = true;
  permView.language = 'zh-CN';
  permView.agentName = 'Claude Pro';
  textOn(permView);
  assert.deepEqual(captured.approval.at(-1).palette, paletteMod.resolveProtectedPalette(true));
  assert.strictEqual(captured.approval.at(-1).strings, ZH);
  assert.equal(captured.approval.at(-1).agentName, 'Claude Pro');

  // Non-approval store card follows paletteBox + paletteVersion
  const artRow = deepFreeze({
    id: 'art1', revision: 2, work: false,
    entries: [{ id: 'art1', kind: 'artifact', createdAt: 2, artifactEntry: { artifactId: 'a1', title: 'Doc', action: 'create', version: 1 } }],
  });
  const artView = open(StoreThreadEntryView, {
    store,
    sessionId: 'h1/s1',
    hostId: 'h1',
    row: artRow,
    paletteBox,
    paletteVersion: 1,
    stringsBox,
    language: 'zh-CN',
    isDark: false,
  });
  textOn(artView);
  assert.strictEqual(captured.artifact.at(-1).palette, customLight);
  paletteBox.current = customDark;
  artView.paletteVersion = 2;
  artView.isDark = true;
  textOn(artView);
  assert.strictEqual(captured.artifact.at(-1).palette, customDark);
});
