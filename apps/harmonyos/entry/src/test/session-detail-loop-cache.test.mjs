import assert from 'node:assert/strict';
import test from 'node:test';

import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { load, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { isBackupAccountAvailable } from '../main/ets/state/SessionLimitRecovery.ts';

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick(rng, list) {
  return list[Math.floor(rng() * list.length)];
}

// Verbatim legacy oracles for the three cached SessionDetailPage helpers.
function legacyEditableEntryIdSet(page) {
  if (!page.store.isLive(page.sessionId)) return new Set();
  const caps = page.store.agentCapabilitiesFor(page.resolvedHostId(), page.resolvedAgentId());
  const archived = page.store.activeSummary?.archivedAt !== undefined;
  return kit.editableEntryIds(page.store.activeThread.entries, page.store.activeThread, caps, archived);
}

function legacySwitchAgentChoices(page) {
  const hId = page.resolvedHostId();
  const rawAll = page.store.allAgentsByHost[hId] ?? [];
  const allAgents = rawAll.map((a) => ({
    id: a.id, name: a.name, state: a.state, registered: a.registered,
    uninstalled: a.uninstalled, disabled: a.disabled, hidden: a.hidden,
    signIn: a.signIn, credentialExpired: a.credentialExpired,
    subscriptionStopped: a.subscriptionStopped, cliTooOld: a.cliTooOld,
    accountEmail: a.accountEmail,
  }));
  const rawLive = page.store.hostAgentsByHost[hId] ?? [];
  const liveAgents = rawLive.map((a) => ({ id: a.id, name: a.name, accountEmail: a.accountEmail }));
  const rawOpts = page.store.agentOptionsByHost[hId] ?? [];
  const agentOptions = rawOpts.map((o) => ({ agentId: o.agentId, config: o.config, remembered: o.remembered }));
  const choices = kit.resolveSwitchAgentTargets({
    summary: page.store.activeSummary,
    currentAgentId: page.resolvedAgentId(),
    allAgents,
    liveAgents,
    agentOptions,
    providers: page.store.providersForHost(hId),
    agentProviders: page.store.agentProvidersByHost[hId] ?? {},
    language: page.strings.language,
  });
  if (choices.backup !== null && !isBackupAccountAvailable(
    page.store.usageLimitHosts, hId, choices.backup, rawOpts, Date.now(),
  )) {
    return { targets: choices.targets, backup: null };
  }
  return choices;
}

function legacyNonDuplicateCarriedRefs(entry) {
  if (entry === undefined || entry.carriedRefs === undefined || entry.carriedRefs.length === 0) return [];
  const hasImages = (entry.images?.length ?? 0) > 0 || (entry.imageBlobs?.length ?? 0) > 0;
  const out = [];
  for (let i = 0; i < entry.carriedRefs.length; i++) {
    const ref = entry.carriedRefs[i];
    if (ref.kind === 'image' && hasImages) continue;
    out.push(ref);
  }
  return out;
}

let editableCalls = 0;
const capturedThreadEntryProps = [];

import { ThreadPlace } from '../main/ets/state/ThreadPlace.ts';
import { PendingActionTracker } from '../main/ets/yuyu/YuyuPendingActions.ts';

function loadDetailPage(captureRows = false) {
  const noop = () => {};
  const scope = {
    ...kit,
    editableEntryIds: (...args) => {
      editableCalls++;
      return kit.editableEntryIds(...args);
    },
    ownAnswers: new kit.OwnAnswers(),
    ThreadPlace,
    ThreadRefDirectory: class { sync() {} find() { return null; } dispose() {} },
    PendingActionTracker,
    mergeComposerCommands: () => [],
    isBackupAccountAvailable,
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
    ...load('theme/Strings.ets'),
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
    ThreadEntryView: captureRows
      ? (props) => { capturedThreadEntryProps.push(props); }
      : noop,
  };
  return load('pages/SessionDetailPage.ets', scope).SessionDetailPage;
}

test('editableEntryIdSet, switchAgentChoices, and nonDuplicateCarriedRefs match legacy across 500 seeded random states', (t) => {
  let fakeNow = 1798000000000;
  t.mock.method(Date, 'now', () => fakeNow);

  const SessionDetailPage = loadDetailPage(false);
  const rng = mulberry32(0x5eed0005);

  const page = Object.assign(Object.create(SessionDetailPage.struct.prototype), {
    sessionId: 'h1/s1',
    strings: { language: 'en' },
    store: null,
  });

  const allAgentsPool = [
    [
      { id: 'claude-code', name: 'Claude Code', state: 'ready', registered: true, accountEmail: 'a@test.com' },
      { id: 'codex', name: 'Codex', state: 'ready', registered: true, accountEmail: 'b@test.com' },
      { id: 'gemini', name: 'Gemini', state: 'available', registered: true, accountEmail: 'c@test.com' },
    ],
    [
      { id: 'claude-code', name: 'Claude Code', state: 'ready', registered: true, signIn: 'required' },
      { id: 'codex', name: 'Codex', state: 'ready', registered: true, subscriptionStopped: true },
      { id: 'gemini', name: 'Gemini', state: 'ready', registered: true, accountEmail: 'g@test.com' },
    ],
    [],
  ];

  const liveAgentsPool = [
    [
      { id: 'claude-code', name: 'Claude Code', capabilities: { rewind: true } },
      { id: 'codex', name: 'Codex', capabilities: { rewind: false } },
      { id: 'gemini', name: 'Gemini', capabilities: { rewind: true } },
    ],
    [
      { id: 'claude-code', name: 'Claude Code', capabilities: { rewind: false } },
      { id: 'codex', name: 'Codex', capabilities: { rewind: true } },
    ],
  ];

  const optsPool = [
    [{ agentId: 'codex', config: [{ id: 'model', category: 'model', value: 'gpt-5', choices: [{ value: 'gpt-5', name: 'GPT-5' }] }], remembered: {} }],
    [{ agentId: 'gemini', config: [{ id: 'model', category: 'model', value: 'gemini-2.5', choices: [{ value: 'gemini-2.5', name: 'Gemini 2.5' }] }], remembered: {} }],
    undefined,
  ];

  const providersPool = [
    [],
    [{
      id: 'p1', name: 'Custom', category: 'custom', enabled: true, hasKey: true,
      endpoints: { openai: 'https://api.example.com/v1' },
      models: [{ id: 'm1', name: 'M1' }],
    }],
  ];

  const agentProvidersPool = [
    undefined,
    { codex: { officialEnabled: true, defaultProviderId: 'p1', bindings: [{ providerId: 'p1', enabled: true, defaultModel: 'm1', models: ['m1'] }] } },
    { 'claude-code': { officialEnabled: false, bindings: [] } },
  ];

  let providersRev = 0;
  let cacheHitsEditable = 0;
  let cacheHitsSwitch = 0;
  let cacheHitsRefs = 0;

  for (let trial = 0; trial < 500; trial++) {
    const hostId = pick(rng, ['h1', 'h2']);
    const agentId = pick(rng, ['claude-code', 'codex', 'gemini']);
    const live = rng() < 0.8;
    const archived = rng() < 0.2;
    const hasBackup = rng() < 0.45;
    const backupAgent = agentId === 'codex' ? 'gemini' : 'codex';
    const backup = hasBackup ? { agentId: backupAgent, name: `Backup ${backupAgent}`, options: { model: 'gpt-5' } } : undefined;
    const origin = pick(rng, ['user', 'subagent', 'bot_work', undefined]);
    const status = pick(rng, ['ready', 'starting', 'running', 'failed']);
    const noRewind = rng() < 0.2;
    const entries = [
      { id: 'u1', kind: 'user', text: 'first', createdAt: 1 },
      { id: 'a1', kind: 'assistant', text: 'reply', createdAt: 2 },
      { id: 'u2', kind: 'user', text: 'second', createdAt: 3, steered: rng() < 0.3 },
      ...(rng() < 0.3 ? [{ id: 't1', kind: 'user', text: 'takeover', createdAt: 4, takeover: { agentId: 'codex' } }] : []),
      { id: 'u3', kind: 'user', text: 'third', createdAt: 5 },
    ];
    const allForHost = pick(rng, allAgentsPool);
    const liveForHost = pick(rng, liveAgentsPool);
    const optsForHost = pick(rng, optsPool);
    const provsForHost = pick(rng, providersPool);
    const agentProvsForHost = pick(rng, agentProvidersPool);
    if (rng() < 0.3) providersRev++;
    if (rng() < 0.25) fakeNow += 60_000;

    const resetAt = rng() < 0.5 ? fakeNow + 30_000 : fakeNow - 10_000;
    const usageLimitHosts = rng() < 0.5 ? [{
      hostId,
      agents: [{
        agentId: backupAgent,
        limits: [{ id: 'w1', label: '5h', state: 'reached', usedPercent: 100, resetsAt: resetAt }],
      }],
    }] : [];

    const summary = {
      id: `${hostId}/s1`,
      hostId,
      agentId,
      archivedAt: archived ? 1700000000000 : undefined,
      botWorkBackup: backup,
    };
    const thread = {
      sessionId: `${hostId}/s1`,
      agentId,
      origin,
      status,
      noRewind,
      entries,
    };

    page.sessionId = `${hostId}/s1`;
    page.strings = { language: pick(rng, ['en', 'zh-CN']) };
    page.store = {
      providersRevision: providersRev,
      activeSummary: summary,
      activeThread: thread,
      allAgentsByHost: { [hostId]: allForHost },
      hostAgentsByHost: { [hostId]: liveForHost },
      agentOptionsByHost: optsForHost === undefined ? {} : { [hostId]: optsForHost },
      agentProvidersByHost: agentProvsForHost === undefined ? {} : { [hostId]: agentProvsForHost },
      usageLimitHosts,
      isLive: () => live,
      agentCapabilitiesFor: (_h, aId) => liveForHost.find((x) => x.id === aId)?.capabilities,
      providersForHost: () => provsForHost.length > 0 ? provsForHost : [],
    };

    // 1. editableEntryIdSet
    const e1 = page.editableEntryIdSet();
    const e2 = page.editableEntryIdSet();
    const eOracle = legacyEditableEntryIdSet(page);
    assert.deepStrictEqual(Array.from(e1).sort(), Array.from(eOracle).sort(), `trial ${trial}: editableEntryIdSet mismatch`);
    assert.equal(e2, e1, `trial ${trial}: editableEntryIdSet should return cached Set on second call`);
    cacheHitsEditable++;

    // 2. switchAgentChoices
    const s1 = page.switchAgentChoices();
    const s2 = page.switchAgentChoices();
    const sOracle = legacySwitchAgentChoices(page);
    assert.deepStrictEqual(s1, sOracle, `trial ${trial}: switchAgentChoices mismatch`);
    assert.equal(s2, s1, `trial ${trial}: switchAgentChoices should return cached object on second call`);
    cacheHitsSwitch++;

    // Check clock tick across backup resetAt invalidates backup availability accurately!
    if (s1.backup === null && hasBackup && usageLimitHosts.length > 0 && resetAt > fakeNow) {
      fakeNow = resetAt + 1000;
      const sAfterReset = page.switchAgentChoices();
      const sAfterOracle = legacySwitchAgentChoices(page);
      assert.deepStrictEqual(sAfterReset, sAfterOracle, `trial ${trial}: switchAgentChoices stale after limit reset`);
    }

    // 3. nonDuplicateCarriedRefs
    const carriedRefs = rng() < 0.2 ? undefined : [
      { kind: 'image', id: 'r1', label: 'pic.png' },
      { kind: 'file', id: 'r2', label: 'main.ts' },
      ...(rng() < 0.4 ? [{ kind: 'image', id: 'r3', label: 'pic2.png' }] : []),
    ];
    const refEntry = {
      id: `re-${trial}`,
      kind: 'user',
      text: 'hi',
      carriedRefs,
      images: rng() < 0.5 ? ['img://1'] : undefined,
      imageBlobs: rng() < 0.3 ? [{ hash: 'abc' }] : undefined,
    };
    const r1 = page.nonDuplicateCarriedRefs(refEntry);
    const r2 = page.nonDuplicateCarriedRefs(refEntry);
    const rOracle = legacyNonDuplicateCarriedRefs(refEntry);
    assert.deepStrictEqual(r1, rOracle, `trial ${trial}: nonDuplicateCarriedRefs mismatch`);
    assert.equal(r2, r1, `trial ${trial}: nonDuplicateCarriedRefs should return cached array`);
    cacheHitsRefs++;
  }

  assert.equal(cacheHitsEditable, 500);
  assert.equal(cacheHitsSwitch, 500);
  assert.equal(cacheHitsRefs, 500);
});

test('SessionDetailPage loop computes editableEntryIds once across 80 user rows and passes shared empty constants to non-notice rows', () => {
  editableCalls = 0;
  capturedThreadEntryProps.length = 0;
  const SessionDetailPage = loadDetailPage(true);

  const entries = [];
  const rows = [];
  for (let i = 0; i < 80; i++) {
    const u = { id: `u-${i}`, kind: 'user', text: `prompt ${i}`, createdAt: i * 10 };
    const a = { id: `a-${i}`, kind: 'assistant', text: `reply ${i}`, createdAt: i * 10 + 1 };
    entries.push(u, a);
    rows.push({ id: u.id, revision: i * 2 + 1, work: false, entries: [u] });
    rows.push({ id: a.id, revision: i * 2 + 2, work: false, entries: [a] });
  }
  const noticeEntry = { id: 'n-1', kind: 'notice', text: 'Failed', createdAt: 900, failure: { kind: 'turn', retryable: true } };
  const stepToolEntry = {
    id: 'step-1', kind: 'tool', createdAt: 901,
    tool: { id: 'step-1', name: 'report_step', status: 'done', category: 'other' },
  };
  kit.registerStepCheckData('step-1', { stepId: 's1', state: 'done', picks: [] });
  entries.push(noticeEntry, stepToolEntry);
  rows.push({ id: noticeEntry.id, revision: 900, work: false, entries: [noticeEntry] });
  rows.push({ id: stepToolEntry.id, revision: 901, work: false, entries: [stepToolEntry] });

  const realAgentOptions = [{ agentId: 'codex', config: [], remembered: {} }];
  const realProviders = [{ id: 'p1', name: 'Provider 1', baseUrl: 'https://example.com', models: [], enabled: true }];
  const realHostAgents = [
    { id: 'claude-code', name: 'Claude Code', capabilities: { rewind: true } },
    { id: 'codex', name: 'Codex', capabilities: { rewind: true } },
  ];

  const store = {
    providersRevision: 1,
    textSizeIndex: 2,
    reduceMotion: false,
    readySession: 'h1/s1',
    threadError: null,
    pageLoading: false,
    sessionBlobsByKey: {},
    sessionBlobsRevision: 0,
    activeHost: { id: 'h1', name: 'Mac', connection: 'direct' },
    activeSummary: { id: 'h1/s1', hostId: 'h1', hostName: 'Mac', agentId: 'claude-code', agentName: 'Claude Code', projectPath: '/p', title: 'S1' },
    activeThread: { sessionId: 'h1/s1', agentId: 'claude-code', status: 'ready', entries, queuedMessages: [] },
    activeDraft: { text: '', held: [], switchAgentId: '', switchSummarize: false, handingOver: false, switchTaken: false, switched: false, refs: [] },
    conversation: rows,
    toolTimes: new kit.ToolTimes(),
    allAgentsByHost: {
      h1: [
        { id: 'claude-code', name: 'Claude Code', state: 'ready', registered: true },
        { id: 'codex', name: 'Codex', state: 'ready', registered: true },
      ],
    },
    hostAgentsByHost: { h1: realHostAgents },
    agentOptionsByHost: { h1: realAgentOptions },
    agentProvidersByHost: {},
    usageLimitHosts: [],
    isLive: () => true,
    hostOnline: () => true,
    isHostCutOff: () => false,
    agentCapabilitiesFor: (_h, id) => realHostAgents.find((a) => a.id === id)?.capabilities,
    providersForHost: () => realProviders,
    canForkSession: () => false,
    agentDisplayName: (_h, id) => id,
    agentNameForHost: (_h, id) => id,
    projectIconFor: () => undefined,
    projectIsRepo: () => false,
    waitingElsewhereCount: () => 0,
    swarmPendingApprovalsFor: () => [],
    swarmSessionActivityFor: () => ({}),
    pendingAskFor: () => undefined,
    subSessionsOf: () => [],
    directSubagentsOf: () => [],
    sessionSwarmInfo: () => undefined,
    sessionComputerState: () => null,
    workflowSuggestionsFor: () => [],
    effectiveSessionProvider: () => null,
    galleryLoaderFor: () => undefined,
    isHostQueueReorderSupported: () => false,
    canSend: () => true,
    hasQueuedMessages: () => false,
    sessionIssues: new Map(),
    pendingAsksBySession: {},
    tasks: [],
    bots: [],
    sessions: [],
    subSessions: [],
    botSessions: [],
    taskSessions: [],
    archivedSessions: [],
    hosts: [{ id: 'h1', name: 'Mac', connection: 'direct' }],
    findSession: () => undefined,
    hasSwarmFor: () => false,
    swarmMemberApprovalsFor: () => [],
    isWorktreeRemovalPending: () => false,
    workflowSuggestionsBySession: {},
    browserTabsBySession: {},
    appIssues: {},
    sessionIssue: '',
    queuedSend: '',
    activeTiles: [],
    commandsByHost: {},
    projectsByHost: {},
    hostProvidersByHost: {},
    hostDetailsByHost: {},
    agentAccount: () => undefined,
    isHostConnected: () => true,
    onPhoneClock: (_h, t) => t,
    hostById: () => ({ id: 'h1', name: 'Mac', connection: 'direct' }),
    agentProviderConfig: () => undefined,
    modelWordsFor: () => undefined,
    allHostSessions: () => [],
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
  };

  const page = Object.assign(new SessionDetailPage.struct(), {
    store,
    sessionId: 'h1/s1',
    palette: { ink: '#000', ink2: '#555', ink3: '#888', control: '#00f', desk: '#fff', card: '#fff', subtle: '#eee', line: '#ddd', app: '#fff', danger: '#f00' },
    strings: { language: 'en', retry: 'Retry', chatFailed: 'Failed' },
    hideHeader: true,
    hideComposer: true,
  });

  textOn(page);

  assert.equal(editableCalls, 1, `editableEntryIds must be computed once per render pass, got ${editableCalls}`);
  assert.equal(capturedThreadEntryProps.length, 40, 'initial long thread renders only the last 40 rows');

  // Last 40 rows of the 162-row thread end with user-79, assistant-79, notice, step-1
  const tailUserProps = capturedThreadEntryProps[0];
  const tailAssistantProps = capturedThreadEntryProps[1];
  const userProps79 = capturedThreadEntryProps[36];
  const noticeProps = capturedThreadEntryProps[38];
  const stepProps = capturedThreadEntryProps[39];

  // Ordinary rows receive the exact same shared empty constants and no notice metadata
  assert.equal(tailUserProps.canEdit, true);
  assert.equal(userProps79.canEdit, true);
  assert.equal(tailUserProps.agentOptions.length, 0);
  assert.equal(tailUserProps.providers.length, 0);
  assert.equal(tailUserProps.hostAgents.length, 0);
  assert.strictEqual(tailUserProps.agentOptions, tailAssistantProps.agentOptions);
  assert.strictEqual(tailUserProps.agentOptions, userProps79.agentOptions);
  assert.strictEqual(tailUserProps.providers, tailAssistantProps.providers);
  assert.strictEqual(tailUserProps.hostAgents, tailAssistantProps.hostAgents);
  assert.equal(tailUserProps.noticeActions, undefined);
  assert.equal(tailUserProps.noticeCanSwitchAgent, false);
  assert.equal(tailUserProps.noticeBackupName, '');

  // Notice card receives real switch choices and agent metadata
  assert.equal(noticeProps.noticeCanSwitchAgent, true);
  assert.strictEqual(noticeProps.agentOptions, realAgentOptions);
  assert.strictEqual(noticeProps.providers, realProviders);
  assert.strictEqual(noticeProps.hostAgents, realHostAgents);

  // StepCheckCard continues to receive real agent metadata
  assert.strictEqual(stepProps.agentOptions, realAgentOptions);
  assert.strictEqual(stepProps.providers, realProviders);
  assert.strictEqual(stepProps.hostAgents, realHostAgents);

  // Expanding to the full 162-row thread reuses the cached editableEntryIds set and renders all 162 rows
  capturedThreadEntryProps.length = 0;
  page.ensureRowIndexRendered(0);
  textOn(page);
  assert.equal(editableCalls, 1, `editableEntryIds must stay cached across window expansion, got ${editableCalls}`);
  assert.equal(capturedThreadEntryProps.length, 162);
  assert.equal(capturedThreadEntryProps[0].canEdit, true);
  assert.strictEqual(capturedThreadEntryProps[0].agentOptions, capturedThreadEntryProps[158].agentOptions);
});
