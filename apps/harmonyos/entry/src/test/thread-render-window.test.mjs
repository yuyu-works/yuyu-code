import assert from 'node:assert/strict';
import test from 'node:test';

import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { load, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { ThreadPlace } from '../main/ets/state/ThreadPlace.ts';
import { PendingActionTracker } from '../main/ets/yuyu/YuyuPendingActions.ts';

const {
  THREAD_WINDOW_INITIAL_ROWS,
  THREAD_WINDOW_STEP_ROWS,
  computeThreadWindow,
  preservedOffsetAfterPrepend,
} = kit;

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeRows(count) {
  const entries = [];
  const rows = [];
  for (let i = 0; i < count; i++) {
    const kind = i % 2 === 0 ? 'user' : 'assistant';
    const entry = {
      id: `e-${i}`,
      kind,
      createdAt: 1000 + i * 10,
      text: `Message ${i} keyword-${i}`,
    };
    entries.push(entry);
    rows.push({
      id: entry.id,
      revision: i + 1,
      work: false,
      entries: [entry],
      markdown: kit.parseMarkdown(entry.text),
    });
  }
  return { entries, rows };
}

function createHarness(rowCount = 200, options = {}) {
  const { entries, rows } = makeRows(rowCount);
  const capturedRows = [];
  const scrollCalls = [];
  const loadOlderCalls = [];
  const rowHeight = options.rowHeight ?? 80;
  let scrollY = options.initialScrollY ?? 0;
  let viewportHeight = options.viewportHeight ?? 700;
  let atEnd = options.initialAtEnd ?? true;
  let lastExportProps = null;
  let lastComposerProps = null;

  const paletteMod = load('theme/Palette.ets', kit);
  const stringsMod = load('theme/Strings.ets', kit);
  const sessionStringsMod = load('theme/SessionStrings.ets', kit);
  const noop = () => {};

  const scope = {
    ...kit,
    ...stringsMod,
    ...sessionStringsMod,
    ...load('theme/Metrics.ets', { LengthMetrics: { vp: (n) => n } }),
    ownAnswers: new kit.OwnAnswers(),
    ATTACHMENT_COUNT: 10,
    ThreadPlace,
    ThreadRefDirectory: class { sync() {} find() { return null; } dispose() {} },
    PendingActionTracker,
    computeThreadWindow,
    preservedOffsetAfterPrepend,
    THREAD_WINDOW_INITIAL_ROWS,
    THREAD_WINDOW_STEP_ROWS,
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
    RequestDock: noop,
    PlanStrip: noop,
    TurnDots: noop,
    EmptyReplyNotice: noop,
    ThreadCarriedRefsView: noop,
    OutlineScrubber: noop,
    SessionOutlineSheet: noop,
    SessionExportSheet: (props) => { lastExportProps = props; },
    ComposerBar: (props) => { lastComposerProps = props; },
    WorkLine: (props) => { capturedRows.push(props.keyId); },
    StoreThreadEntryView: (props) => { capturedRows.push(props.row.id); },
    ThreadEntryView: (props) => { capturedRows.push(props.row.id); },
    Scroller: class {
      scrollTo(arg) {
        scrollY = arg.yOffset;
        scrollCalls.push(arg.yOffset);
      }
      currentOffset() { return { xOffset: 0, yOffset: scrollY }; }
      isAtEnd() { return atEnd; }
    },
    ScrollState: { Idle: 0, Scroll: 1, Fling: 2 },
    ScrollSource: { DRAG: 0, FLING: 1, OTHER_USER_INPUT: 3, SCROLL_BAR: 4, SCROLL_BAR_FLING: 5 },
    TouchType: { Down: 0, Up: 1, Move: 2, Cancel: 3 },
  };
  const { SessionDetailPage } = load('pages/SessionDetailPage.ets', scope);

  const store = {
    providersRevision: 1,
    textSizeIndex: 2,
    reduceMotion: true,
    readySession: 'h1/s1',
    activeSessionId: 'h1/s1',
    threadError: null,
    pageLoading: false,
    sessionBlobsByKey: {},
    sessionBlobsRevision: 0,
    activeHost: { id: 'h1', name: 'Mac', connection: 'direct', signal: 'connected' },
    activeSummary: { id: 'h1/s1', hostId: 'h1', hostName: 'Mac', agentId: 'claude-code', agentName: 'Claude', projectPath: '/p', title: 'Long Thread' },
    activeThread: {
      sessionId: 'h1/s1',
      agentId: 'claude-code',
      status: options.status ?? 'ready',
      entries,
      older: options.older,
      queuedMessages: [],
    },
    activeDraft: { text: '', held: [], switchAgentId: '', switchSummarize: false, handingOver: false, switchTaken: false, switched: false, refs: [] },
    conversation: rows,
    toolTimes: new kit.ToolTimes(),
    botRequests: options.botRequests ?? [],
    allAgentsByHost: {},
    hostAgentsByHost: {},
    agentOptionsByHost: {},
    agentProvidersByHost: {},
    usageLimitHosts: [],
    tasks: [],
    bots: [],
    hosts: [{ id: 'h1', name: 'Mac', connection: 'direct' }],
    sessions: [],
    subSessions: [],
    botSessions: [],
    taskSessions: [],
    archivedSessions: [],
    sessionIssues: new Map(),
    pendingAsksBySession: {},
    workflowSuggestionsBySession: {},
    browserTabsBySession: {},
    commandsByHost: {},
    projectsByHost: {},
    hostProvidersByHost: {},
    hostDetailsByHost: {},
    draftImageUnsupported: {},
    sessionTerminalsByHost: {},
    sessionDevicesByHost: {},
    artifacts: [],
    appIssues: {},
    sessionIssue: '',
    queuedSend: '',
    activeTiles: [],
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
    allHostSessions: () => [],
    refreshSwarmMemberAsks: () => {},
    hostRichAgents: () => [],
    refreshHostAgents: async () => {},
    agentAccount: () => undefined,
    hostById: () => ({ id: 'h1', name: 'Mac', connection: 'direct' }),
    agentProviderConfig: () => undefined,
    modelWordsFor: () => undefined,
    chosenModelWords: () => undefined,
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
    canUpload: () => false,
    isHostSlow: () => false,
    hostPromptSuggestionsEnabled: () => false,
    browserTabsForSession: () => [],
    planLimitDisplayMode: 'auto',
    returnToSend: false,
    runningSendMode: 'queue',
    dismissedExtensionChangesFor: () => [],
    hasQueuedMessages: () => false,
    isWorktreeRemovalPending: () => false,
    dropArtifactLink: () => {},
    findInSession: async (_sid, q) => options.findMatches
      ? { matches: options.findMatches.map((entryId) => ({ entryId })) }
      : null,
    loadOlder: async (sid) => {
      loadOlderCalls.push(sid);
      if (options.onLoadOlder) options.onLoadOlder(store);
    },
    showToast: () => {},
  };

  let renderedIds = [];
  const page = open(SessionDetailPage, {
    store,
    sessionId: 'h1/s1',
    palette: paletteMod.LIGHT_PALETTE,
    strings: stringsMod.stringsFor('en'),
    hideHeader: true,
    hideComposer: options.hideComposer ?? true,
    searchEntryId: options.searchEntryId ?? '',
    searchPos: options.searchPos ?? -1,
    revealRequestId: options.revealRequestId ?? '',
    threadVisit: options.threadVisit,
    takePlace: options.takePlace ?? (() => undefined),
    getUIContext: () => ({
      px2vp: (px) => px,
      getComponentUtils: () => ({
        getRectangleById: (id) => {
          const listId = `transcript:${encodeURIComponent(page.sessionId)}`;
          if (id === listId) {
            return { windowOffset: { x: 0, y: 100 }, size: { width: 390, height: viewportHeight } };
          }
          const prefix = `${listId}:`;
          if (id.startsWith(prefix)) {
            const rowId = decodeURIComponent(id.slice(prefix.length));
            const idx = renderedIds.indexOf(rowId);
            if (idx >= 0) {
              return {
                windowOffset: { x: 0, y: 100 + idx * rowHeight - scrollY },
                size: { width: 358, height: rowHeight },
              };
            }
          }
          return { windowOffset: { x: 0, y: 0 }, size: { width: 0, height: 0 } };
        },
      }),
    }),
  });
  page.viewportHeight = viewportHeight;

  function render() {
    capturedRows.length = 0;
    const text = textOn(page);
    renderedIds = capturedRows.slice();
    return { text, renderedIds };
  }

  function layoutContent(height) {
    const old = { width: 390, height: page.contentHeight };
    page.contentLaidOut(old, { width: 390, height });
  }

  return {
    page,
    store,
    render,
    layoutContent,
    scrollCalls,
    loadOlderCalls,
    getScrollY: () => scrollY,
    setScrollY: (y, endFlag = false) => { scrollY = y; atEnd = endFlag; },
    getRenderedIds: () => renderedIds,
    getLastExportProps: () => lastExportProps,
    getLastComposerProps: () => lastComposerProps,
    cleanup: () => page.aboutToDisappear(),
  };
}

test('computeThreadWindow: 300 seeded random sequences keep invariants (monotone growth, tail always in, target always in, visible anchor stationary)', () => {
  for (let seed = 1; seed <= 300; seed++) {
    const rng = mulberry32(seed * 2654435761);
    const initialCount = Math.floor(rng() * 600);
    // Assign each row a unique stable id and positive height
    let nextId = 1;
    let rows = Array.from({ length: initialCount }, () => ({
      id: nextId++,
      height: 24 + Math.floor(rng() * 140),
    }));
    const viewportHeight = 400 + Math.floor(rng() * 700);
    let range = computeThreadWindow({
      totalRows: rows.length,
      currentStart: undefined,
      scrollOffsetVp: 0,
      viewportHeightVp: viewportHeight,
      allowNearTopExpand: false,
    });

    const contentHeightOf = (r) => {
      let h = 0;
      for (let i = r.start; i < r.end; i++) h += rows[i].height;
      return h;
    };
    const rowTopInWindow = (r, rowIdx) => {
      let top = 0;
      for (let i = r.start; i < rowIdx; i++) top += rows[i].height;
      return top;
    };

    if (rows.length > 0) {
      assert.equal(range.end, rows.length, `seed ${seed}: end must equal totalRows`);
      assert.ok(range.start >= 0 && range.start < rows.length, `seed ${seed}: tail must be included`);
      assert.equal(range.start, Math.max(0, rows.length - THREAD_WINDOW_INITIAL_ROWS));
    } else {
      assert.deepEqual(range, { start: 0, end: 0 });
    }

    let contentH = contentHeightOf(range);
    let scrollY = Math.max(0, contentH - viewportHeight);

    for (let step = 0; step < 40; step++) {
      const action = Math.floor(rng() * 6);
      const prevStart = range.start;
      const prevEnd = range.end;
      const prevEarliestId = rows.length > 0 && prevStart < rows.length ? rows[prevStart].id : null;
      let prependedRows = 0;
      let targetIndex = undefined;
      let expandStep = false;
      let allowNearTopExpand = false;

      if (action === 0) {
        // Append new streaming/reply rows at tail
        const add = 1 + Math.floor(rng() * 10);
        for (let k = 0; k < add; k++) rows.push({ id: nextId++, height: 24 + Math.floor(rng() * 140) });
      } else if (action === 1 && rows.length > 0) {
        // User scrolls to a random position; may fall within one viewport of top
        const maxScroll = Math.max(0, contentH - viewportHeight);
        scrollY = rng() < 0.5
          ? Math.floor(rng() * Math.min(viewportHeight, maxScroll + 1))
          : Math.floor(rng() * (maxScroll + 1));
        allowNearTopExpand = true;
      } else if (action === 2 && rows.length > 0) {
        // Jump to an arbitrary target row (search/outline/reveal/deep link)
        targetIndex = Math.floor(rng() * rows.length);
      } else if (action === 3) {
        // Host loadOlder prepends older rows at head
        prependedRows = 1 + Math.floor(rng() * 60);
        const older = Array.from({ length: prependedRows }, () => ({
          id: nextId++,
          height: 24 + Math.floor(rng() * 140),
        }));
        rows = older.concat(rows);
      } else if (action === 4) {
        // Fill two viewports check
        allowNearTopExpand = false;
      } else {
        // Explicit "load earlier" step
        expandStep = true;
      }

      // Pick a currently visible anchor row in the viewport before expanding
      const shiftedPrevStart = prevStart === 0 && prependedRows > 0 ? 0 : Math.min(rows.length, prevStart + prependedRows);
      const anchorRowIdx = rows.length > 0 && shiftedPrevStart < rows.length
        ? Math.min(rows.length - 1, shiftedPrevStart + Math.floor(rng() * Math.max(1, rows.length - shiftedPrevStart)))
        : -1;
      const oldAnchorVisualY = anchorRowIdx >= 0 && prevEnd > prevStart
        ? rowTopInWindow({ start: prevStart, end: prevEnd }, anchorRowIdx - prependedRows) - scrollY
        : null;
      const oldContentH = contentH;

      const next = computeThreadWindow({
        totalRows: rows.length,
        currentStart: rows.length > 0 && prevEnd === 0 ? undefined : prevStart,
        scrollOffsetVp: scrollY,
        viewportHeightVp: viewportHeight,
        contentHeightVp: oldContentH,
        targetIndex,
        prependedRows,
        expandStep,
        allowNearTopExpand,
      });

      // Invariant 1: tail is always in range
      assert.equal(next.end, rows.length, `seed ${seed} step ${step}: end must be totalRows`);
      if (rows.length > 0) {
        assert.ok(next.start >= 0 && next.start < rows.length, `seed ${seed} step ${step}: last row must be rendered`);
      }

      // Invariant 2: rendered range only grows (previously rendered earliest row stays inside)
      if (prevEarliestId !== null) {
        const earliestNowIdx = rows.findIndex((r) => r.id === prevEarliestId);
        assert.ok(earliestNowIdx >= next.start, `seed ${seed} step ${step}: window shrank past earliest rendered row`);
        assert.ok(next.end - next.start >= prevEnd - prevStart, `seed ${seed} step ${step}: rendered row count shrank`);
      }

      // Invariant 3: target row is always included
      if (targetIndex !== undefined && rows.length > 0) {
        assert.ok(next.start <= targetIndex && targetIndex < next.end, `seed ${seed} step ${step}: target ${targetIndex} not in [${next.start}, ${next.end})`);
      }

      // Invariant 4: when prepending rows at top without jumping, the row in view stays at the exact same viewport Y
      const nextContentH = contentHeightOf(next);
      if (targetIndex === undefined && oldAnchorVisualY !== null && anchorRowIdx >= shiftedPrevStart && next.start < shiftedPrevStart) {
        // Only rows above shiftedPrevStart were added in this step (plus any tail additions below anchorRowIdx)
        let addedAbove = 0;
        for (let i = next.start; i < shiftedPrevStart; i++) addedAbove += rows[i].height;
        const nextOffset = preservedOffsetAfterPrepend(scrollY, oldContentH, oldContentH + addedAbove);
        const newAnchorVisualY = rowTopInWindow(next, anchorRowIdx) - nextOffset;
        assert.equal(newAnchorVisualY, oldAnchorVisualY, `seed ${seed} step ${step}: visible anchor moved`);
        scrollY = nextOffset;
      }

      range = next;
      contentH = nextContentH;
    }
  }
});

test('opening a 200-row thread renders only the last 40 rows while keeping full counts, export, and a11y order', () => {
  const h = createHarness(200, { older: 10, hideComposer: false });
  try {
    const { renderedIds } = h.render();
    assert.equal(renderedIds.length, 40);
    assert.equal(renderedIds[0], 'e-160');
    assert.equal(renderedIds[39], 'e-199');
    // Strict ascending order for screen readers
    for (let i = 1; i < renderedIds.length; i++) {
      assert.equal(Number(renderedIds[i].slice(2)), Number(renderedIds[i - 1].slice(2)) + 1);
    }
    // Full count, thread.older, composer thread, and export stay computed over the entire conversation
    assert.equal(h.store.activeThread.entries.length, 200);
    assert.equal(h.getLastComposerProps().thread.entries.length, 200);
    assert.equal(h.getLastComposerProps().thread.older, 10);
    assert.equal(h.page.hasHiddenOlderRows(), true);
    h.page.activeSheetKind = 'export';
    h.page.sheetOpen = true;
    h.page.ActiveSheet();
    assert.equal(h.getLastExportProps().entries.length, 200);
  } finally {
    h.cleanup();
  }
});

test('scrolling within one viewport of top expands 40 rows upward and preserves viewport position using the shared prepend anchor', () => {
  const h = createHarness(200, { older: 10, rowHeight: 80, viewportHeight: 700 });
  try {
    assert.equal(h.render().renderedIds.length, 40);
    // Initial layout of 40 rows = 3200 vp (>= 2 * 700)
    h.layoutContent(3200);
    assert.equal(h.page.followReplies, true);

    // User scrolls up to yOffset = 300 (< viewportHeight 700)
    h.setScrollY(300, false);
    h.page.didScroll(-120, 1); // ScrollState.Scroll
    assert.equal(h.page.followReplies, false);

    // Window immediately expands 40 rows upward (160 -> 120, now 80 rows rendered)
    const { renderedIds } = h.render();
    assert.equal(renderedIds.length, 80);
    assert.equal(renderedIds[0], 'e-120');
    assert.equal(renderedIds[79], 'e-199');
    assert.equal(h.loadOlderCalls.length, 0, 'must expand local rows before hitting network loadOlder');

    // Layout completes with +3200 vp prepended height -> offset shifts 300 -> 3500 so visible row stays stationary
    h.layoutContent(6400);
    assert.equal(h.getScrollY(), 3500);
    assert.equal(h.page.hasNewBelow, false, 'upward prepend must not light up hasNewBelow');
  } finally {
    h.cleanup();
  }
});

test('jump path 1a (global search result): renders target row before scrolling to it', () => {
  const h = createHarness(200, { searchEntryId: 'e-5' });
  try {
    const first = h.render().renderedIds;
    assert.ok(first.includes('e-5'), 'target row e-5 must be rendered for search jump');
    assert.equal(first.at(-1), 'e-199');
    h.page.seekSearchEntry(h.page.scrollGeneration);
    h.render();
    h.page.seekSearchEntry(h.page.scrollGeneration);
    assert.equal(h.page.searching, false);
    assert.ok(h.scrollCalls.length > 0);
  } finally {
    h.cleanup();
  }
});

test('jump path 1b (in-session find): renders matched row before jumping', async () => {
  const h = createHarness(200, { findMatches: ['e-8'] });
  try {
    assert.equal(h.render().renderedIds.length, 40);
    h.page.findQuery = 'keyword-8';
    await h.page.runSessionFind('h1/s1', 'keyword-8');
    const ids = h.render().renderedIds;
    assert.ok(ids.includes('e-8'), 'find match e-8 must be rendered');
    assert.equal(ids.at(-1), 'e-199');
    h.page.seekSearchEntry(h.page.scrollGeneration);
    h.render();
    h.page.seekSearchEntry(h.page.scrollGeneration);
    assert.equal(h.page.searching, false);
  } finally {
    h.cleanup();
  }
});

test('jump path 2 (outline scrubber / sheet): jumpToOutlineEntry renders target row before scrolling', () => {
  const h = createHarness(200);
  try {
    assert.equal(h.render().renderedIds.length, 40);
    h.page.jumpToOutlineEntry('e-12');
    const ids = h.render().renderedIds;
    assert.ok(ids.includes('e-12'), 'outline target e-12 must be rendered');
    assert.equal(ids.at(-1), 'e-199');
    h.page.seekSearchEntry(h.page.scrollGeneration);
    h.render();
    h.page.seekSearchEntry(h.page.scrollGeneration);
    assert.equal(h.page.searching, false);
  } finally {
    h.cleanup();
  }
});

test('jump path 3 (revealEntry): renders target row, scrolls to it, and flashes highlight', () => {
  const h = createHarness(200);
  try {
    assert.equal(h.render().renderedIds.length, 40);
    h.page.revealEntry('e-15');
    const ids = h.render().renderedIds;
    assert.ok(ids.includes('e-15'));
    h.page.seekSearchEntry(h.page.scrollGeneration);
    h.render();
    h.page.seekSearchEntry(h.page.scrollGeneration);
    assert.equal(h.page.flashEntryId, 'e-15');
  } finally {
    h.cleanup();
  }
});

test('jump path 4 (revealJob): expands window to include job result entry before flashing', () => {
  const botRequests = [{ id: 'req-42', source: {} }];
  const h = createHarness(200, { revealRequestId: 'req-42', botRequests });
  try {
    h.store.activeThread.entries[18].botDelivery = { requestId: 'req-42' };
    h.page.revealJob();
    const ids = h.render().renderedIds;
    assert.ok(ids.includes('e-18'), 'job result e-18 must be rendered');
    h.page.seekSearchEntry(h.page.scrollGeneration);
    h.render();
    h.page.seekSearchEntry(h.page.scrollGeneration);
    assert.equal(h.page.flashEntryId, 'e-18');
  } finally {
    h.cleanup();
  }
});

test('jump path 5 (deep link via entryId): renders deep-linked row at top of long thread', () => {
  const h = createHarness(200, { searchEntryId: 'e-3' });
  try {
    const ids = h.render().renderedIds;
    assert.ok(ids.includes('e-3'), 'deep-linked row e-3 must be rendered');
    assert.equal(ids[0], 'e-0');
    assert.equal(ids.at(-1), 'e-199');
  } finally {
    h.cleanup();
  }
});

test('jump path 6a (restore ReadingPlace from takePlace): renders saved entry before restoring offset', () => {
  const h = createHarness(200, {
    takePlace: () => ({ sessionId: 'h1/s1', entryId: 'e-25', above: 12, expandedKeys: [] }),
  });
  try {
    const ids = h.render().renderedIds;
    assert.ok(ids.includes('e-25'), 'saved ReadingPlace entry e-25 must be rendered');
    h.page.seekSearchEntry(h.page.scrollGeneration);
    h.render();
    h.page.seekSearchEntry(h.page.scrollGeneration);
    assert.equal(h.page.searching, false);
    assert.equal(h.page.followReplies, false);
  } finally {
    h.cleanup();
  }
});

test('jump path 6b (restore ThreadReading offset on revisit): restores saved rendered window so offset aligns', () => {
  let saved = undefined;
  const visit = {
    get reading() { return saved; },
    save(r) { saved = r; },
    consume() {},
  };
  const first = createHarness(200, { threadVisit: visit, rowHeight: 80, viewportHeight: 700 });
  try {
    first.render();
    first.layoutContent(3200);
    first.setScrollY(200, false);
    first.page.didScroll(-100, 1); // expands to e-120..e-199
    first.render();
    first.layoutContent(6400);
    assert.equal(first.getScrollY(), 3400);
    first.page.didScroll(-50, 1);
  } finally {
    first.cleanup();
  }
  assert.ok(saved !== undefined && saved.followReplies === false);
  assert.equal(saved.anchorRowId, 'e-120');

  const second = createHarness(200, { threadVisit: visit, rowHeight: 80, viewportHeight: 700 });
  try {
    const ids = second.render().renderedIds;
    assert.equal(ids[0], 'e-120', 'revisit must restore at least down to saved anchorRowId');
    assert.equal(ids.at(-1), 'e-199');
    assert.equal(second.page.followReplies, false);
  } finally {
    second.cleanup();
  }
});

test('jump path 7 & 8 (back to latest & following live replies at bottom): keeps tail rendered and sticks to bottom without premature top expansion', async () => {
  const h = createHarness(200, { status: 'running', rowHeight: 80, viewportHeight: 700 });
  try {
    // Open at yOffset=0 while following bottom -> must NOT prematurely expand all 200 rows
    assert.equal(h.render().renderedIds.length, 40);
    h.layoutContent(3200);
    assert.equal(h.render().renderedIds.length, 40);

    // Append new streaming reply rows -> tail always stays rendered
    const nextEntry = { id: 'e-200', kind: 'assistant', createdAt: 99999, text: 'Live streaming reply' };
    h.store.activeThread.entries = h.store.activeThread.entries.concat([nextEntry]);
    h.store.conversation = h.store.conversation.concat([{
      id: 'e-200', revision: 201, work: false, entries: [nextEntry], markdown: kit.parseMarkdown(nextEntry.text),
    }]);
    h.page.onStoreChanged();
    const afterStream = h.render().renderedIds;
    assert.equal(afterStream.at(-1), 'e-200');
    assert.equal(afterStream[0], 'e-160');

    // Scroll away, then tap "back to latest" (followToEnd)
    h.setScrollY(400, false);
    h.page.didScroll(-100, 1);
    assert.equal(h.page.followReplies, false);
    h.page.followToEnd();
    assert.equal(h.page.followReplies, true);
    assert.equal(h.page.hasNewBelow, false);
    await new Promise((r) => setTimeout(r, 30));
    assert.ok(h.scrollCalls.at(-1) >= h.page.contentHeight);
  } finally {
    h.cleanup();
  }
});

test('short initial 40 rows under tall viewport expands automatically until at least 2 viewports are filled', () => {
  // 40 rows * 20 vp = 800 vp < 2 * 700 vp = 1400 vp -> must expand by 40 rows
  const h = createHarness(200, { rowHeight: 20, viewportHeight: 700 });
  try {
    assert.equal(h.render().renderedIds.length, 40);
    h.layoutContent(800);
    assert.equal(h.render().renderedIds.length, 80);
    h.layoutContent(1600);
    // Now 1600 >= 1400 -> stops expanding
    assert.equal(h.render().renderedIds.length, 80);
  } finally {
    h.cleanup();
  }
});

test('older() expands hidden local rows first without network, then uses the same prepend anchor for loadOlder', async () => {
  const h = createHarness(65, {
    older: 100,
    onLoadOlder: (store) => {
      const olderEntries = [];
      const olderRows = [];
      for (let i = 0; i < 20; i++) {
        const id = `old-${i}`;
        const entry = { id, kind: 'assistant', text: `Older ${i}`, at: 1000 + i };
        olderEntries.push(entry);
        olderRows.push({
          id,
          work: false,
          revision: 1,
          entries: [entry],
          markdown: [{ kind: 'paragraph', text: entry.text }],
        });
      }
      store.activeThread.entries = olderEntries.concat(store.activeThread.entries);
      store.conversation = olderRows.concat(store.conversation);
      store.activeThread.older = undefined;
    },
  });
  try {
    // Initial 65-row thread renders the last 40 rows (e-25..e-64)
    assert.equal(h.render().renderedIds.length, 40);
    h.layoutContent(40 * 120);
    h.setScrollY(150, false);

    // First older() reveals the remaining 25 local rows without hitting store.loadOlder
    await h.page.older();
    assert.equal(h.loadOlderCalls.length, 0);
    assert.equal(h.page.renderStart, 0);
    const localIds = h.render().renderedIds;
    assert.equal(localIds.length, 65);
    assert.equal(localIds[0], 'e-0');
    h.layoutContent(65 * 120);
    assert.equal(h.getScrollY(), 150 + 25 * 120, 'local older() must preserve viewport offset');
    assert.equal(h.page.hasNewBelow, false);

    // Second older() now calls store.loadOlder and uses the exact same prependAnchor preservation
    h.setScrollY(90, false);
    const loadPromise = h.page.older();
    h.page.onStoreChanged();
    await loadPromise;
    assert.deepEqual(h.loadOlderCalls, ['h1/s1']);
    const afterRemote = h.render().renderedIds;
    assert.equal(afterRemote.length, 85);
    assert.equal(afterRemote[0], 'old-0');
    h.layoutContent(85 * 120);
    assert.equal(h.getScrollY(), 90 + 20 * 120, 'remote loadOlder() must preserve viewport offset via shared prependAnchor');
    assert.equal(h.page.hasNewBelow, false);
  } finally {
    h.cleanup();
  }
});

test('readingPlace() still captures top visible row when renderStart > 0 and window resets cleanly on session change', () => {
  const h = createHarness(200);
  try {
    assert.equal(h.render().renderedIds.length, 40);
    h.page.followReplies = false;
    h.setScrollY(-10, false);
    const place = h.page.readingPlace();
    assert.ok(place !== undefined, 'readingPlace must capture the first rendered row even when slightly below top');
    assert.equal(place.entryId, 'e-160');

    // Expand window, then switch session -> window must reset cleanly
    h.page.ensureEntryRendered('e-10');
    assert.ok(h.page.renderStart <= 10);
    h.store.activeSessionId = 'h1/s2';
    h.store.activeThread.sessionId = 'h1/s2';
    h.page.sessionId = 'h1/s2';
    h.page.resetScroll();
    assert.equal(h.page.renderStart, 160, 'switching sessions must reset window to last 40 rows');
  } finally {
    h.cleanup();
  }
});
