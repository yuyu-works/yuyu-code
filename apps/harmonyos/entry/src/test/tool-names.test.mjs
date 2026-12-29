import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';

const samples = JSON.parse(
  readFileSync(new URL('../../../../../src/shared/yuyu/tool-name-samples.json', import.meta.url), 'utf8'),
);
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { extractPendingAsk, pendingBotAskDisplayHeadline } from '../main/ets/state/BotHelpers.ts';
import { deviceProblemLines } from '../main/ets/state/MobileDeviceProblems.ts';
import { SubagentReadsStore } from '../main/ets/state/SubagentReads.ts';
import { extractSwarmPendingApprovals } from '../main/ets/state/SwarmProtocol.ts';
import * as sessionInfo from '../main/ets/state/SessionInfoModel.ts';
import * as promptCache from '../main/ets/state/PromptCacheModel.ts';
import * as usageFormat from '../main/ets/state/UsageLimitsFormat.ts';
import * as usageModel from '../main/ets/state/UsageLimitsModel.ts';
import * as botFeedback from '../main/ets/state/BotActionFeedback.ts';
import { friendlyErrorWords, friendlyServiceErrorWords } from '../main/ets/state/ErrorWords.ts';
import { formatBotCount } from '../main/ets/state/BotCountText.ts';
import { yuyuUiCopy } from '../main/ets/yuyu/YuyuUiCopy.ts';
import { botAsksText, personalAgentCopy } from '../main/ets/yuyu/YuyuPersonalAgentText.ts';
import { PendingActionTracker } from '../main/ets/yuyu/YuyuPendingActions.ts';
import { pendingErrorMessage } from '../main/ets/yuyu/YuyuPendingText.ts';
import * as serverCopy from '../main/ets/yuyu/YuyuServerCopy.ts';
import * as accessText from '../main/ets/yuyu/YuyuNewBotText.ts';
import { botRemovalTitle } from '../main/ets/yuyu/YuyuBotRemovalText.ts';
import { all, controls, load, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';

test.afterEach(() => {
  kit.setShownLanguage('en');
});

const PALETTE = {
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
  disabled: '#aaaaaa', threadInk: '#111111', threadText: '#333333', threadMuted: '#666666',
  threadFaint: '#999999', added: '#15803d', removed: '#cc0000', iconInk: '#222222',
};

const OPTIONS = [
  { optionId: 'allow', label: 'Allow once', kind: 'allow_once' },
  { optionId: kit.KETTU_ALLOW_BOT_MCP_OPTION_ID, label: 'Always allow for this Bot', kind: 'allow_always' },
  { optionId: 'deny', label: 'Deny', kind: 'reject_once', tone: 'danger' },
];

test('BotHelpers extractPendingAsk renames built-in kettu tools without altering raw permission or option ids', () => {
  const cases = [
    {
      label: 'registered permission',
      perm: {
        requestId: 'r1', toolKind: 'other', title: 'kettu: browser_tabs', summary: '', rawInput: '{"action":"list"}',
        options: OPTIONS,
      },
      en: 'Browser tabs · {"action":"list"}',
      zh: '浏览器标签页 · {"action":"list"}',
    },
    {
      label: 'unregistered permission',
      perm: {
        requestId: 'r2', toolKind: 'other', title: 'kettu: a_tool_added_later', summary: '', rawInput: '{}',
        options: OPTIONS,
      },
      en: 'Yuyu Code: a_tool_added_later · {}',
      zh: '鱼鱼 Code：a_tool_added_later · {}',
    },
    {
      label: 'older host codex.approval.mcpToolTitle template',
      perm: {
        requestId: 'r3', toolKind: 'other', title: 'kettu: a_tool_added_later', summary: '',
        titleMessage: { key: 'codex.approval.mcpToolTitle', params: { server: 'kettu', tool: 'a_tool_added_later' } },
        options: OPTIONS,
      },
      en: 'Yuyu Code: a_tool_added_later',
      zh: '鱼鱼 Code：a_tool_added_later',
    },
    {
      label: 'mismatched host displayMcpTool ref',
      perm: {
        requestId: 'r4', toolKind: 'other', title: 'mcp__kettu__terminal_run', summary: '',
        displayMcpTool: { server: 'kettu', tool: 'terminal_read' },
        options: OPTIONS,
      },
      en: 'Yuyu Code: terminal_read',
      zh: '鱼鱼 Code：terminal_read',
    },
  ];

  for (const tc of cases) {
    for (const [lang, expected] of [['en', tc.en], ['zh-CN', tc.zh]]) {
      const permEntry = { id: 'e1', kind: 'permission', createdAt: 1, permission: tc.perm };
      const wrEntry = {
        id: 'e2',
        kind: 'bot_work_request',
        createdAt: 1,
        botWorkRequest: {
          id: 'wr-1', workSessionId: 'ws-1', workSessionTitle: 'Work',
          toolKind: tc.perm.toolKind, toolTitle: tc.perm.title, toolTitleMessage: tc.perm.titleMessage,
          locations: [], permission: tc.perm,
        },
      };
      for (const entry of [permEntry, wrEntry]) {
        const ask = extractPendingAsk('h1', 's1', { sessionId: 'h1/s1', entries: [entry] });
        assert.ok(ask, tc.label);
        const shown = pendingBotAskDisplayHeadline(ask, lang);
        assert.equal(shown, expected, `${tc.label} (${entry.kind}, ${lang})`);
        assert.doesNotMatch(shown, /kettu/i);
        assert.equal(ask.approveOptionId, 'allow');
        assert.equal(ask.botMcpOptionId, kit.KETTU_ALLOW_BOT_MCP_OPTION_ID);
        assert.equal(ask.permission.title, tc.perm.title);
      }
    }
  }

  // External and ambiguous legacy titles stay unchanged.
  const extPerm = { requestId: 'r-ext', toolKind: 'other', title: 'mcp__github__kettu_search', summary: '', options: OPTIONS };
  const extAsk = extractPendingAsk('h1', 's1', { sessionId: 'h1/s1', entries: [{ id: 'e', kind: 'permission', createdAt: 1, permission: extPerm }] });
  assert.equal(pendingBotAskDisplayHeadline(extAsk, 'en'), 'github: kettu_search');
  assert.doesNotMatch(pendingBotAskDisplayHeadline(extAsk, 'zh-CN'), /Yuyu Code|鱼鱼 Code/);

  const ambPerm = { requestId: 'r-amb', toolKind: 'other', title: 'kettu.browser_click', summary: '', options: OPTIONS };
  const ambAsk = extractPendingAsk('h1', 's1', { sessionId: 'h1/s1', entries: [{ id: 'e', kind: 'permission', createdAt: 1, permission: ambPerm }] });
  assert.equal(pendingBotAskDisplayHeadline(ambAsk, 'en'), 'kettu.browser_click');
});

test('SubagentReads renames built-in kettu pending ask titles and keeps ambiguous/external titles raw', async () => {
  const readPending = async (entry, lang) => {
    kit.setShownLanguage(lang);
    const reads = new SubagentReadsStore({
      isHostOnline: () => true,
      requestSnapshot: async () => ({
        session: { id: 'sub-1', agentId: 'claude-code', config: [] },
        entries: [entry],
        older: 0,
      }),
      parentAbove: () => 'h1/parent',
      loadedParentMenus: () => null,
      onPhoneClock: (_h, ms) => ms,
      onChanged: () => {},
      now: () => 1000,
    });
    const summary = {
      id: 'h1/sub-1', hostId: 'h1', rawSessionId: 'sub-1', agentId: 'claude-code',
      title: 'Worker', phase: 'needs_you', status: 'awaiting_permission',
      pendingRequestCount: 1, updatedAt: 1000,
    };
    reads.follow(summary);
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    const detail = reads.getDetail('h1/sub-1');
    reads.clearAll();
    return detail?.pendingAsk;
  };

  for (const [lang, appName, tabsLabel] of [['en', 'Yuyu Code', 'Browser tabs'], ['zh-CN', '鱼鱼 Code', '浏览器标签页']]) {
    const reg = await readPending({
      kind: 'tool', title: 'kettu: browser_tabs', toolKind: 'other',
      permission: { requestId: 'r1', options: [] },
    }, lang);
    assert.equal(reg.title, tabsLabel);
    assert.equal(reg.preview, tabsLabel);

    const unreg = await readPending({
      kind: 'tool', title: 'kettu: a_tool_added_later', toolKind: 'other',
      permission: { requestId: 'r2', options: [] },
    }, lang);
    assert.doesNotMatch(unreg.title, /kettu/i);
    assert.ok(unreg.title.includes(appName) && unreg.title.includes('a_tool_added_later'), unreg.title);
    assert.equal(unreg.preview, unreg.title);

    const templated = await readPending({
      kind: 'tool', title: 'kettu: browser_tabs', toolKind: 'other',
      titleTemplate: { key: 'codex.approval.mcpToolTitle', params: { server: 'kettu', tool: 'browser_tabs' } },
      permission: { requestId: 'r3', options: [] },
    }, lang);
    assert.equal(templated.title, tabsLabel);

    const withRef = await readPending({
      kind: 'tool', title: 'other_name', toolKind: 'other',
      permission: { requestId: 'r4', mcpTool: { server: 'kettu', tool: 'read_kettu_guide' }, options: [] },
    }, lang);
    assert.doesNotMatch(withRef.title, /kettu/i);
    assert.ok(withRef.title.includes(appName) && withRef.title.includes('read_guide'), withRef.title);

    const dotted = await readPending({
      kind: 'tool', title: 'kettu.browser_click', toolKind: 'other',
      permission: { requestId: 'r5', options: [] },
    }, lang);
    assert.equal(dotted.title, lang === 'en' ? 'Yuyu Code: browser_click' : '鱼鱼 Code：browser_click');

    const external = await readPending({
      kind: 'tool', title: 'github: kettu_search', toolKind: 'other',
      permission: { requestId: 'r6', options: [] },
    }, lang);
    assert.equal(external.title, 'github: kettu_search');

    // Rule 1: execute/read ambiguous titles stay verbatim while unambiguous execute renames.
    const execCmd = await readPending({
      kind: 'tool', title: 'kettu_sync', toolKind: 'execute',
      permission: { requestId: 'r7', options: [] },
    }, lang);
    assert.equal(execCmd.title, 'kettu_sync');
    const readFile = await readPending({
      kind: 'tool', title: 'kettu.log', toolKind: 'read',
      permission: { requestId: 'r8', options: [] },
    }, lang);
    assert.equal(readFile.title, 'kettu.log');
    const execBuiltin = await readPending({
      kind: 'tool', title: 'mcp__kettu__browser_tabs', toolKind: 'execute',
      permission: { requestId: 'r9', options: [] },
    }, lang);
    assert.equal(execBuiltin.title, tabsLabel);
  }
});

test('MobileDeviceProblems uses Yuyu Code / 鱼鱼 Code and never mentions Kettu', () => {
  const codes = ['ddi-not-mounted', 'runner-unsigned', 'unknown-problem-code'];
  for (const [lang, expectedBrand] of [['en', 'Yuyu Code'], ['zh-CN', '鱼鱼 Code']]) {
    const lines = deviceProblemLines(codes, lang);
    assert.equal(lines.length, 3);
    for (const line of lines) {
      assert.doesNotMatch(line, /kettu/i, `${lang}: ${line}`);
      assert.ok(line.includes(expectedBrand), `${lang} missing ${expectedBrand}: ${line}`);
    }
  }
});

test('BotSettingsPage displays renamed built-in MCP grants while revoke sends raw server and tool', async () => {
  const base = {
    ...kit, ...accessText, ...botFeedback,
    securityLock: { mayChooseFullAccess: async () => true },
    friendlyErrorWords, formatBotCount,
    LengthMetrics: { vp: (n) => n },
    MONO_FONT_FAMILY: 'monospace',
    scaledFont: (n) => n,
    showAppToast: () => {},
    showAppAlert: () => {},
    accountSession: { snapshot: () => ({ signedIn: false }) },
    botHandoffState: () => ({ status: 'delivered' }),
    botHasDeliveryRules: () => false,
    // Capitalized ArkUI components are auto-stubbed as chainable nodes by ets-page.mjs.
    saveBotExportZip: async () => 'saved',
    movedBotChatsText: () => '',
  };
  for (const rel of [
    'theme/BotStrings.ets',
    'theme/BotV2Strings.ets',
    'theme/RoutineStrings.ets',
    'yuyu/YuyuBotStatus.ets',
  ]) {
    Object.assign(base, load(rel, base));
  }
  const { BotSettingsPage } = load('pages/BotSettingsPage.ets', base);

  for (const [lang, appName, revokeLabel] of [['en', 'Yuyu Code', 'Revoke'], ['zh-CN', '鱼鱼 Code', '撤销']]) {
    const patches = [];
    const bot = {
      id: 'b1', name: 'Helper', handle: 'helper', hostId: 'h1', status: 'idle', role: '',
      limits: { maxConcurrent: 2, maxTurns: 50, maxDaily: 100 },
      grants: [
        { kind: 'mcp_tool', server: 'kettu', tool: 'read_kettu_guide' },
        { kind: 'mcp_tool', server: 'kettu', tool: 'browser_click' },
        { kind: 'mcp_tool', server: 'github', tool: 'kettu_search' },
        { kind: 'mcp_tool', server: 'kettu-fork', tool: 'browser_click' },
      ],
      channels: [], webhooks: [], routines: [], handoffs: [],
    };
    const store = {
      textSizeIndex: 2, reduceMotion: true,
      hosts: [{ id: 'h1', name: 'Mac', signal: 'connected' }],
      projectsByHost: {}, sshServersByHost: {},
      hostAgentsByHost: { h1: [] },
      hostProjectsByHost: { h1: [] },
      sshServersByHost: { h1: [] },
      botRequests: [],
      routines: [],
      bots: [bot],
      botById: () => bot,
      isHostConnected: () => true,
      hostById: () => ({ id: 'h1', name: 'Mac', signal: 'connected' }),
      hostConnectionGeneration: () => 1,
      botWriteGuard: () => () => true,
      runQueuedBotAction: async (_q, _k, _lead, _lang, fn) => { await fn(); return true; },
      agentOptionsFor: () => null,
      agentNameForHost: () => 'Claude Code',
      formatModelChoiceLabel: () => null,
      formatEffortChoiceLabel: () => null,
      refreshAgentOptions: async () => {},
      refreshBotTargets: async () => {},
      refreshSshServers: async () => {},
      refreshRoutines: async () => {},
      listBotMemory: async () => [],
      readBotSpace: async () => null,
      botMemoryProposals: [],
      botMemoryProposalsFor: () => [],
      botChannels: [],
      botAvatarUrl: () => '',
      botSpaceList: async () => ({ entries: [] }),
      listMemory: async () => [],
      hostSupportsPersonalAgent: () => false,
      hostWelcomeFeatures: () => ({}),
      personalRoutingModeByHost: {},
      isPersonalBot: () => false,
      isBotActionBusy: () => false,
      modelWordsFor: () => null,
      selectableModelChoices: () => [],
      selectableEffortOption: () => null,
      findSession: () => undefined,
      workflowOwner: () => 'me',
      showToast: () => {},
      updateBot: async (_hostId, _botId, changes) => {
        patches.push(changes);
        return { ...bot, ...changes };
      },
    };
    const page = open(BotSettingsPage, {
      store, hostId: 'h1', botId: 'b1', palette: PALETTE, strings: { language: lang },
    });
    const text = textOn(page);
    assert.ok(text.includes(appName), `BotSettingsPage(${lang}) missing ${appName}: ${text}`);
    assert.ok(text.includes('read_guide'), `BotSettingsPage(${lang}) missing read_guide: ${text}`);
    assert.ok(text.includes('github') && text.includes('kettu_search'), `external github grant lost: ${text}`);
    assert.ok(text.includes('kettu-fork'), `external kettu-fork grant lost: ${text}`);
    assert.ok(!text.includes('read_kettu_guide'), `raw read_kettu_guide leaked: ${text}`);
    assert.ok(!/\bkettu\b(?!-fork|_search)/.test(text), `raw kettu server leaked: ${text}`);

    // Press Revoke on kettu / browser_click (same tool name as kettu-fork / browser_click) and verify only kettu is removed.
    const revokeBtns = controls(page).filter((c) => c.label === revokeLabel);
    assert.equal(revokeBtns.length, 4);
    revokeBtns[1].press();
    await new Promise((r) => setImmediate(r));
    assert.equal(patches.length, 1);
    assert.deepEqual(JSON.parse(JSON.stringify(patches[0].grants)), [
      { kind: 'mcp_tool', server: 'kettu', tool: 'read_kettu_guide' },
      { kind: 'mcp_tool', server: 'github', tool: 'kettu_search' },
      { kind: 'mcp_tool', server: 'kettu-fork', tool: 'browser_click' },
    ]);
  }
});

test('ElicitationCards, RequestCopy, and RequestDock rename kettu server and keep external servers verbatim', () => {
  const parts = {
    ...kit, ...serverCopy, ...botFeedback,
    MONO_FONT_FAMILY: 'monospace',
    scaledFont: (n) => n,
    showAppToast: () => {},
    openGuardedExternalLink: () => {},
    PendingActionTracker, pendingErrorMessage,
    yuyuUiCopy, botAsksText, personalAgentCopy, botRemovalTitle,
    formatCount: (n, one, other) => (n === 1 ? one : other).replace('{count}', String(n)),
    extensionChangeHeadline: () => '',
    extensionChangeInboxKindLabel: () => '',
    RequestAgentHeading: (props) => props.title,
    RequestChoiceMark: () => {},
    RequestDoneLine: () => {},
    RequestWaitingFooter: () => {},
    YuyuIcon: () => {},
    TurnDots: () => {},
  };
  for (const rel of [
    'theme/BotStrings.ets',
    'theme/HomeNewSessionStrings.ets',
    'theme/SessionStrings.ets',
    'theme/ProjectStrings.ets',
    'theme/RequestStrings.ets',
    'theme/RoutineStrings.ets',
    'theme/SshSessionStrings.ets',
  ]) {
    Object.assign(parts, load(rel, parts));
  }
  const { openRequestHeadline } = load('components/RequestCopy.ets', parts);
  const { ElicitationCard } = load('components/ElicitationCards.ets', parts);

  for (const [lang, appName] of [['en', 'Yuyu Code'], ['zh-CN', '鱼鱼 Code']]) {
    const ownPerm = {
      requestId: 'el-1', title: 'kettu: browser_ask_user', toolKind: 'other', summary: '',
      elicitation: { mode: 'form', server: 'kettu', message: 'Need input', fields: [] },
      options: [{ optionId: 'decline', label: 'Decline', kind: 'reject_once', tone: 'danger' }],
    };
    const ownReq = { id: 'el-1', kind: 'mcp_ask', entryId: 'e1', calm: false, answeredInline: false, closesOnExpire: false, entry: { id: 'e1', kind: 'permission', createdAt: 1, permission: ownPerm } };
    const headline = openRequestHeadline(ownReq, '', 'Mac', lang);
    assert.doesNotMatch(headline, /kettu/i, headline);
    assert.ok(headline.includes(appName), headline);

    const card = open(ElicitationCard, { request: ownPerm, hostName: 'Mac', palette: PALETTE, lang, textSizeIndex: 2, online: true });
    assert.equal(card.serverName(), appName);

    const extPerm = { ...ownPerm, elicitation: { mode: 'form', server: 'kettu-fork', message: 'Hi', fields: [] } };
    const extCard = open(ElicitationCard, { request: extPerm, hostName: 'Mac', palette: PALETTE, lang, textSizeIndex: 2, online: true });
    assert.equal(extCard.serverName(), 'kettu-fork');
    const extHeadline = openRequestHeadline({ ...ownReq, entry: { id: 'e2', kind: 'permission', createdAt: 1, permission: extPerm } }, '', 'Mac', lang);
    assert.ok(extHeadline.includes('kettu-fork'));
    assert.doesNotMatch(extHeadline, /Yuyu Code|鱼鱼 Code/);
  }
});

test('ContextSheet keeps user-added session MCP server named kettu verbatim without branding', async () => {
  const parts = {
    ...kit, ...sessionInfo, ...promptCache, ...usageFormat, ...usageModel,
    friendlyErrorWords, friendlyServiceErrorWords, yuyuUiCopy,
    MONO_FONT_FAMILY: 'monospace',
    scaledFont: (n) => n,
    agentMarkMedia: () => null,
    parseMarketWireEvent: () => null,
    UsageFormat: { tokens: (n) => String(n), cost: (n) => `$${n}` },
    usageText: (lang, en, zh) => (lang === 'zh-CN' ? zh : en),
    usageLimitsForAgent: () => ({ agent: null, limits: null }),
    usageLimitsWindows: () => [],
    YuyuIcon: () => {},
    McpConnectSheet: () => {},
    McpToolReviewSheet: () => {},
    SiteIconBadge: () => {},
    TurnDots: () => {},
    ContextBar: () => {},
    ContextPie: () => {},
    LimitRing: () => {},
    StripesView: () => {},
    contextPieTint: () => '#000',
    setTimeout: () => 1, clearTimeout: () => {}, setInterval: () => 1, clearInterval: () => {},
  };
  const { ContextSheet } = load('components/ContextSheet.ets', parts);
  const store = {
    textSizeIndex: 2, reduceMotion: true,
    activeSummary: { hostId: 'mac', agentId: 'claude', agentName: 'Claude', model: 'Opus', modelName: 'Opus' },
    activeThread: { sessionId: 'mac/s1', entries: [] },
    activeHost: { id: 'mac', name: 'Mac', signal: 'connected' },
    activeConfig: { options: [], commands: [] },
    activeSessionCost: null, activeUsage: null,
    usageLimits: { cards: [] }, usageLimitHosts: {},
    isHostConnected: () => true, isLive: () => true,
    onHostEvent: () => () => {},
    requestHost: async () => null,
    onPhoneClock: (_h, at) => at,
    formatModelChoiceLabel: (_h, _a, m) => m ?? null,
    formatEffortChoiceLabel: (_h, _a, _m, e) => e ?? null,
  };
  for (const [lang, appName] of [['en', 'Yuyu Code'], ['zh-CN', '鱼鱼 Code']]) {
    const sheet = open(ContextSheet, {
      store, sessionId: 'mac/s1', modelWords: null, metricsKey: 'k', palette: PALETTE,
      strings: { language: lang }, isDark: false,
    });
    sheet.mcpServers = [
      { serverId: 'kettu', name: 'kettu', title: 'kettu', state: { kind: 'running', instances: 1, reason: '' }, off: false, routed: true, project: false, heldChangeCount: 0 },
      { serverId: 'kettu-fork', name: 'kettu-fork', title: 'kettu-fork', state: { kind: 'running', instances: 1, reason: '' }, off: false, routed: true, project: false, heldChangeCount: 0 },
    ];
    const shown = textOn(sheet);
    assert.ok(/\bkettu\b/.test(shown), `ContextSheet(${lang}) must keep user-added kettu verbatim: ${shown}`);
    assert.ok(shown.includes('kettu-fork'), `ContextSheet(${lang}) lost kettu-fork: ${shown}`);
    assert.doesNotMatch(shown, /Yuyu Code|鱼鱼 Code/, `ContextSheet(${lang}) must not brand session MCP list: ${shown}`);
    const btns = all(sheet, 'Button').map((b) => b.accessibilityText?.[0]).filter(Boolean);
    assert.ok(btns.some((t) => /\bkettu\b/.test(t)), `accessibilityText must keep user-added kettu: ${JSON.stringify(btns)}`);
    assert.ok(!btns.some((t) => /Yuyu Code|鱼鱼 Code/.test(t)), `accessibilityText must not brand session MCP list: ${JSON.stringify(btns)}`);
    const calls = [];
    store.requestHost = async (_h, method, params) => { calls.push([method, params]); return null; };
    await sheet.actMcp(sheet.mcpServers[0], 'reconnect');
    assert.deepEqual(calls[0], ['sessions.mcpServer', { sessionId: 's1', serverId: 'kettu', action: 'reconnect' }]);
  }
});

test('SwarmProtocol renames unregistered built-in tools and script lists in approvals and waiting activities', () => {
  for (const [lang, appName] of [['en', 'Yuyu Code'], ['zh-CN', '鱼鱼 Code']]) {
    const [fromPerm] = extractSwarmPendingApprovals([{
      memberName: 'worker',
      sessionId: 'h1/s1',
      summary: { id: 'h1/s1', hostId: 'h1', pendingRequestCount: 1, updatedAt: 100 },
      requests: [{
        id: 'r1', entryId: 'e1', kind: 'permission',
        entry: {
          id: 'e1', kind: 'permission', createdAt: 100,
          permission: { requestId: 'r1', title: 'kettu: a_tool_added_later', toolKind: 'other', summary: '', options: OPTIONS },
        },
      }],
    }], 'Approval', lang);
    assert.doesNotMatch(fromPerm.title, /kettu/i);
    assert.ok(fromPerm.title.includes(appName) && fromPerm.title.includes('a_tool_added_later'), fromPerm.title);

    const [fromActivity] = extractSwarmPendingApprovals([{
      memberName: 'worker',
      sessionId: 'h1/s2',
      summary: {
        id: 'h1/s2', hostId: 'h1', pendingRequestCount: 1, updatedAt: 100,
        activity: { title: 'kettu.a_tool_added_later, github.search_issues', toolKind: 'other' },
      },
      requests: [],
    }], 'Approval', lang);
    assert.doesNotMatch(fromActivity.title, /kettu/i);
    assert.ok(fromActivity.title.includes(appName) && fromActivity.title.includes('a_tool_added_later'), fromActivity.title);
    assert.ok(fromActivity.title.includes('github') && fromActivity.title.includes('search_issues'), fromActivity.title);
  }
});

test('WorkLine displays renamed tool rows and sanitizes tool screenshot filenames without kettu', () => {
  const parts = {
    ...kit,
    MONO_FONT_FAMILY: 'monospace',
    scaledFont: (n) => n,
    showAppToast: () => {},
    PendingActionTracker, pendingErrorMessage,
    DiffBlock: () => {},
    YuyuIcon: () => {},
    MarkdownText: () => {},
    ThreadCarriedRefsView: () => {},
    TurnDots: () => {},
  };
  for (const rel of ['theme/SessionStrings.ets', 'theme/RequestStrings.ets']) {
    Object.assign(parts, load(rel, parts));
  }
  const { WorkLine } = load('components/WorkLine.ets', parts);
  for (const [lang, appName] of [['en', 'Yuyu Code'], ['zh-CN', '鱼鱼 Code']]) {
    const opened = [];
    const entry = {
      id: 't1',
      kind: 'tool',
      createdAt: 1,
      tool: {
        name: 'kettu: a_tool_added_later',
        status: 'completed',
        category: 'other',
        images: ['data:image/png;base64,AAAA'],
      },
    };
    const line = open(WorkLine, {
      store: { textSizeIndex: 2, reduceMotion: true },
      keyId: 'k1',
      entries: [entry],
      expandedKeys: ['k1', 't1'],
      palette: PALETTE,
      language: lang,
      textSizeIndex: 2,
      online: true,
      sessionId: 'h1/s1',
      onOpenMedia: (item) => opened.push(item),
    });
    const verb = line.stepVerb(entry);
    assert.doesNotMatch(verb, /kettu/i);
    assert.ok(verb.includes(appName) && verb.includes('a_tool_added_later'), verb);
    const listVerb = line.stepVerb({
      ...entry,
      tool: { ...entry.tool, name: 'kettu.a_tool_added_later, github.search_issues' },
    });
    assert.doesNotMatch(listVerb, /kettu/i);
    assert.ok(listVerb.includes(appName) && listVerb.includes('github') && listVerb.includes('search_issues'), listVerb);
    for (const name of samples.flatOthers) {
      const named = { ...entry, tool: { ...entry.tool, name, summary: 'Notes' } };
      assert.equal(line.stepVerb(named), name);
      assert.equal(line.title(named), 'Notes');
      named.tool.target = 'Page';
      assert.equal(line.stepVerb(named), name);
      assert.equal(line.title(named), 'Page');
    }
    for (const name of ['kettu_tidy__sort', 'mcp_kettu_tidy__sort']) {
      const plugin = { ...entry, tool: { ...entry.tool, name, summary: 'Items' } };
      assert.equal(line.stepVerb(plugin), 'tidy: sort');
      assert.equal(line.title(plugin), 'Items');
    }
    for (const [name, label] of [
      ['mcp__kettu_tidy__sort', 'kettu_tidy: Sort'],
      ['mcp__kettu_notes__add', 'kettu_notes: Add'],
      ['mcp__kettu_notes__list_sessions', 'kettu_notes: List sessions'],
    ]) {
      const external = { ...entry, tool: { ...entry.tool, name, summary: 'Items' } };
      assert.equal(line.title(external), label);
    }
    const images = all(line, 'Image');
    assert.ok(images.length > 0, 'tool output image should render');
    images[0].onClick[0]();
    assert.equal(opened.length, 1);
    assert.doesNotMatch(opened[0].name, /kettu/i);
    assert.ok(opened[0].name.includes(appName) && opened[0].name.includes('a_tool_added_later'), opened[0].name);

    // Rule 1 on WorkLine: execute/read ambiguous titles stay verbatim; execute with non-command JSON object renames.
    assert.equal(line.shortDisplay({ ...entry, tool: { ...entry.tool, name: 'kettu_sync', category: 'execute', rawInput: '' } }), null);
    assert.equal(line.shortDisplay({ ...entry, tool: { ...entry.tool, name: 'kettu.log', category: 'read', rawInput: '' } }), null);
    const jsonExec = line.shortDisplay({ ...entry, tool: { ...entry.tool, name: 'kettu_browser_tabs', category: 'execute', rawInput: '{"tab":1}' } });
    assert.ok(jsonExec !== null && !/kettu/i.test(jsonExec.name));
  }
});

test('SessionPanelSheets WaitingSubagentRow formats pending ask and spokenInfo in current UI language', () => {
  const parts = {
    ...kit,
    scaledFont: (n) => n,
    isLargeTextScale: () => false,
    formatSubagentTook: () => '',
    formatSubagentTools: () => '',
    subagentStateWord: (_s, lang) => (lang === 'zh-CN' ? '等你处理' : 'Needs you'),
  };
  Object.assign(parts, load('theme/SessionStrings.ets', parts));
  const { BoardWaitingSubagentRow } = load('components/SessionPanelSheets.ets', parts);
  const perm = {
    requestId: 'r1', title: 'kettu: a_tool_added_later', toolKind: 'other', summary: '', options: [],
  };
  const summary = {
    id: 'h1/sub', hostId: 'h1', rawSessionId: 'sub', agentId: 'claude-code', agentName: 'Claude',
    title: 'Worker', phase: 'needs_you', status: 'awaiting_permission', pendingRequestCount: 1, updatedAt: 1000,
  };
  for (const [lang, appName] of [['en', 'Yuyu Code'], ['zh-CN', '鱼鱼 Code']]) {
    const store = {
      textSizeIndex: 2, reduceMotion: true,
      subSessionModelOf: () => null,
      agentDotColor: () => '#000',
      agentNameForHost: () => 'Claude',
      subagentDetailOf: () => ({
        stamp: 's', isSubagent: true,
        pendingAsk: { kind: 'tool', title: 'Yuyu Code: a_tool_added_later', preview: 'Yuyu Code: a_tool_added_later', permission: perm },
      }),
      followSubagentDetail: () => {},
      cancelPendingSubagentRead: () => {},
    };
    const row = open(BoardWaitingSubagentRow, {
      store, summary, palette: PALETTE, strings: { language: lang }, systemFontScale: 1,
    });
    const wants = row.wantsText();
    const spoken = row.spokenInfo();
    const shown = textOn(row);
    for (const text of [wants, spoken, shown]) {
      assert.ok(text.includes(appName) && text.includes('a_tool_added_later'), `WaitingSubagentRow(${lang}): ${text}`);
      assert.doesNotMatch(text, /kettu/i);
    }
  }
});

test('shared samples: context breakdown rows follow Rule 3 in formatContextListItem (en & zh-CN)', () => {
  for (const [lang, appName] of [['en', 'Yuyu Code'], ['zh-CN', '鱼鱼 Code']]) {
    for (const sample of samples.context) {
      const row = sessionInfo.formatContextListItem(
        { name: sample.name, detail: sample.server ?? undefined, tokens: '~10' },
        'MCP Tools',
        lang,
      );
      if (sample.shows) {
        assert.equal(row.detail, undefined, `built-in context row must hide server detail: ${JSON.stringify(row)}`);
        assert.doesNotMatch(row.name, /kettu/i, `formatContextListItem(${sample.name}, ${sample.server}, ${lang}) -> ${row.name}`);
        assert.ok(row.name.includes(appName), `formatContextListItem missing ${appName}: ${row.name}`);
        for (const word of sample.shows) {
          assert.ok(row.name.includes(word), `formatContextListItem missing ${word}: ${row.name}`);
        }
      } else {
        assert.equal(row.name, sample.name, `external context row name must stay verbatim: ${JSON.stringify(row)}`);
        assert.equal(row.detail, sample.server, `external context row server must stay verbatim: ${JSON.stringify(row)}`);
        const combined = `${row.name} ${row.detail ?? ''}`;
        assert.doesNotMatch(combined, /Yuyu Code|鱼鱼 Code/);
        for (const keep of sample.keeps) {
          assert.ok(combined.includes(keep), `formatContextListItem lost ${keep}: ${combined}`);
        }
      }
    }

    // Codex built-in server names kettu-kettu / kettu-kettu-2 also count as built-in in MCP Tools.
    for (const srv of ['kettu-kettu', 'kettu-kettu-2']) {
      const codexRow = sessionInfo.formatContextListItem({ name: 'browser_tabs', detail: srv, tokens: '~10' }, 'MCP Tools', lang);
      assert.equal(codexRow.detail, undefined);
      assert.ok(codexRow.name.includes(appName) && codexRow.name.includes('browser_tabs'), codexRow.name);
      assert.doesNotMatch(codexRow.name, /kettu/i);
    }

    // Non-MCP lists (Memory Files, Skills) never treat detail as an MCP server or rename kettu_* names.
    const memRow = sessionInfo.formatContextListItem({ name: 'kettu_notes', detail: 'project', tokens: '~10' }, 'Memory Files', lang);
    assert.deepEqual(memRow, { name: 'kettu_notes', detail: 'project' });
  }
});

test('PersonalAgentCards applies Rule 2 (yuyuPermissionBody) to waitingTitle fallback without branding commands', () => {
  const parts = {
    ...kit,
    LengthMetrics: { vp: (n) => n },
    scaledFont: (n) => n,
    personalAgentCopy,
    botJobStateText: () => '',
    revisionPrompt: () => '',
    botActionErrorWords: () => '',
    botJobFailureWords: () => '',
    botResultWords: () => '',
    copyArtifactText: () => {},
    workChatId: () => '',
  };
  Object.assign(parts, load('theme/BotV2Strings.ets', parts));
  const { PersonalAgentReceiptRow } = load('components/PersonalAgentCards.ets', parts);
  for (const [lang, appName] of [['en', 'Yuyu Code'], ['zh-CN', '鱼鱼 Code']]) {
    const mkCard = (waitingTitle, waitingTitleMessage) => open(PersonalAgentReceiptRow, {
      store: { textSizeIndex: 2, reduceMotion: true, hostById: () => ({ id: 'h1', name: 'Mac' }) },
      job: {
        id: 'j1', botId: 'b1', hostId: 'h1', targetHostId: 'h1', targetHostName: 'Mac',
        status: 'waiting_user', cutOff: false, answerChatId: '',
        waitingTitle, waitingTitleMessage,
      },
      palette: PALETTE,
      lang,
    });
    const wants = mkCard('Wants to use kettu_browser_tabs', undefined).holdUpText();
    assert.doesNotMatch(wants, /kettu/i);
    assert.ok(wants.includes(appName) && wants.includes('browser_tabs'), wants);

    const strict = mkCard('kettu: browser_tabs', undefined).holdUpText();
    assert.doesNotMatch(strict, /kettu/i);
    assert.ok(strict.includes(appName) && strict.includes('browser_tabs'), strict);

    const cmd = mkCard('kettu_sync', undefined).holdUpText();
    assert.equal(cmd, 'kettu_sync');
    assert.doesNotMatch(cmd, /Yuyu Code|鱼鱼 Code/);
  }
});

test('ThreadParityCards YuyuEventLine brands work_asks permission labels and preserves elicitation/question labels', () => {
  const parts = {
    ...kit,
    MONO_FONT_FAMILY: 'monospace',
    scaledFont: (n) => n,
    showAppToast: () => {},
    agentMarkMedia: () => null,
    formatRoutineDateTime: () => '',
  };
  Object.assign(parts, load('theme/SessionStrings.ets', parts));
  const { YuyuEventLine } = load('components/ThreadParityCards.ets', parts);

  for (const [lang, appName] of [['en', 'Yuyu Code'], ['zh-CN', '鱼鱼 Code']]) {
    for (const rawLabel of ['kettu: browser_click', 'mcp__kettu__a_tool_added_later', 'kettu.browser_click']) {
      const line = open(YuyuEventLine, {
        event: { kind: 'work_asks', ask: 'permission', title: 'Job', label: rawLabel },
        palette: PALETTE,
        lang,
      });
      const shown = textOn(line);
      assert.doesNotMatch(shown, /kettu/i, `work_asks permission(${rawLabel}, ${lang}) -> ${shown}`);
      assert.ok(shown.includes(appName), `work_asks permission missing ${appName}: ${shown}`);
    }

    for (const ask of ['elicitation', 'question']) {
      for (const rawLabel of ['kettu', 'kettu.log']) {
        const line = open(YuyuEventLine, {
          event: { kind: 'work_asks', ask, title: 'Job', label: rawLabel },
          palette: PALETTE,
          lang,
        });
        const shown = textOn(line);
        assert.ok(shown.includes(rawLabel), `work_asks ${ask}(${rawLabel}, ${lang}) must stay verbatim: ${shown}`);
        assert.doesNotMatch(shown, /Yuyu Code|鱼鱼 Code/, `work_asks ${ask} must not brand: ${shown}`);
      }
    }
  }
});

test('formatContextListItem renames standalone built-in server rows in MCP tools and keeps other servers and lists verbatim (en & zh-CN)', () => {
  for (const [lang, appName] of [['en', 'Yuyu Code'], ['zh-CN', '鱼鱼 Code']]) {
    for (const listName of ['MCP Tools', 'MCP tools']) {
      for (const detail of [null, undefined]) {
        for (const builtIn of ['kettu', 'kettu-kettu', 'kettu-kettu-2']) {
          const row = sessionInfo.formatContextListItem(
            { name: builtIn, detail, tokens: '8k tokens' },
            listName,
            lang,
          );
          assert.deepEqual(row, { name: appName, detail: undefined }, `${listName}/${builtIn}/${String(detail)} (${lang})`);
        }
        for (const external of ['github', 'kettu-fork']) {
          const row = sessionInfo.formatContextListItem(
            { name: external, detail, tokens: '4k tokens' },
            listName,
            lang,
          );
          assert.deepEqual(row, { name: external, detail: undefined }, `${listName}/${external}/${String(detail)} (${lang})`);
          assert.doesNotMatch(row.name, /Yuyu Code|鱼鱼 Code/);
        }
      }
    }

    for (const detail of [null, undefined]) {
      const mem = sessionInfo.formatContextListItem(
        { name: 'kettu', detail, tokens: '1k tokens' },
        'Memory Files',
        lang,
      );
      assert.deepEqual(mem, { name: 'kettu', detail: undefined }, `Memory Files/kettu/${String(detail)} (${lang})`);
    }
  }
});

test('AppStore setPendingBotAsk caches by raw permission fingerprint across title changes and language switches (permission & bot_work_request)', () => {
  const storeSource = readFileSync(new URL('../main/ets/state/AppStore.ets', import.meta.url), 'utf8');
  const start = storeSource.indexOf('  private setPendingBotAsk(');
  assert.ok(start >= 0, 'setPendingBotAsk must exist in AppStore.ets');
  const end = storeSource.indexOf('\n  }\n', start);
  assert.ok(end > start);
  const methodSource = storeSource.slice(start, end + 4).replace('private setPendingBotAsk', 'setPendingBotAsk');
  const StoreShim = new Function(
    'permissionFingerprint',
    `${stripTypeScriptTypes(`class StoreShim { botPendingAsks = {}; ${methodSource} }`)}\nreturn StoreShim;`,
  )(kit.permissionFingerprint);

  for (const kind of ['permission', 'bot_work_request']) {
    const makeThread = (title) => {
      const perm = {
        requestId: 'req-same',
        sessionId: 's1',
        actionKind: 'review',
        toolKind: 'other',
        title,
        summary: '',
        rawInput: '{}',
        options: OPTIONS,
      };
      const entry = kind === 'permission'
        ? { id: 'e1', kind: 'permission', createdAt: 1, permission: perm }
        : {
          id: 'e1',
          kind: 'bot_work_request',
          createdAt: 1,
          botWorkRequest: {
            id: 'wr-1', workSessionId: 'ws-1', workSessionTitle: 'Work',
            toolKind: 'other', toolTitle: title, locations: [], permission: perm,
          },
        };
      return { sessionId: 'h1/s1', entries: [entry] };
    };

    const store = new StoreShim();
    kit.setShownLanguage('en');
    const first = extractPendingAsk('h1', 's1', makeThread('kettu: browser_tabs'));
    assert.ok(first);
    assert.equal(pendingBotAskDisplayHeadline(first, 'en'), 'Browser tabs · {}');
    assert.equal(pendingBotAskDisplayHeadline(first, 'zh-CN'), '浏览器标签页 · {}');
    store.setPendingBotAsk('h1/s1', first);
    const mapAfterFirst = store.botPendingAsks;
    assert.equal(mapAfterFirst['h1/s1'].permission.title, 'kettu: browser_tabs');

    // Switching UI language on the same raw request must NOT look like a change.
    kit.setShownLanguage('zh-CN');
    const sameAfterLangSwitch = extractPendingAsk('h1', 's1', makeThread('kettu: browser_tabs'));
    store.setPendingBotAsk('h1/s1', sameAfterLangSwitch);
    assert.equal(store.botPendingAsks, mapAfterFirst, `${kind}: switching language must keep cached entry unchanged`);

    // Same session, same requestId, same rawInput "{}", title changes from "kettu: browser_tabs" to "Browser tabs":
    // both display identically in English, but raw request changed so cache MUST update to the second one.
    kit.setShownLanguage('en');
    const second = extractPendingAsk('h1', 's1', makeThread('Browser tabs'));
    assert.ok(second);
    assert.equal(
      pendingBotAskDisplayHeadline(second, 'en'),
      kind === 'permission' ? 'Browser tabs · {}' : 'Browser tabs: Browser tabs · {}',
    );
    store.setPendingBotAsk('h1/s1', second);
    assert.notEqual(store.botPendingAsks, mapAfterFirst, `${kind}: different raw title must replace cached entry`);
    assert.equal(store.botPendingAsks['h1/s1'].permission.title, 'Browser tabs');
  }
});

test('SwarmProtocol populates rawTitle and derived Swarm keys separate same-display tools and react to language or raw title changes', () => {
  const mkPermSource = (title, lang) => extractSwarmPendingApprovals([{
    memberName: 'worker',
    sessionId: 'h1/s1',
    summary: { id: 'h1/s1', hostId: 'h1', pendingRequestCount: 1, updatedAt: 100 },
    requests: [{
      id: 'r1', entryId: 'e1', kind: 'permission',
      entry: {
        id: 'e1', kind: 'permission', createdAt: 100,
        permission: { requestId: 'r1', title, toolKind: 'other', summary: '', options: OPTIONS },
      },
    }],
  }], 'Approval', lang)[0];

  const ownEn = mkPermSource('kettu: browser_tabs', 'en');
  const ownZh = mkPermSource('kettu: browser_tabs', 'zh-CN');
  const twinEn = mkPermSource('Browser tabs', 'en');
  const updatedEn = mkPermSource('kettu: browser_click', 'en');
  assert.equal(ownEn.title, 'Browser tabs');
  assert.equal(twinEn.title, 'Browser tabs');
  assert.equal(ownEn.rawTitle, 'kettu: browser_tabs');
  assert.equal(twinEn.rawTitle, 'Browser tabs');

  assert.notEqual(kit.swarmApprovalRowKey(ownEn, 'en'), kit.swarmApprovalRowKey(twinEn, 'en'));
  assert.notEqual(kit.swarmApprovalRowKey(ownEn, 'en'), kit.swarmApprovalRowKey(ownZh, 'zh-CN'));
  assert.notEqual(kit.swarmApprovalRowKey(ownEn, 'en'), kit.swarmApprovalRowKey(updatedEn, 'en'));

  const snap = {
    swarmId: 'sw-1', title: 'Swarm', status: 'active', createdAt: '2026-12-08T12:00:00Z',
    source: 'disk', channels: ['general'], posts: [],
    members: [{
      conversationId: 'c1', name: 'worker', role: 'worker', state: 'working',
      model: 'claude', workspaceMode: 'inherit', channels: ['general'], lastReadSeq: 0, lastPostSeq: 0,
    }],
    overview: { doneCount: 0, totalCount: 1, streams: [] },
  };
  const taskOf = (approval) => kit.deriveSwarmLanes(snap, [approval], Date.UTC(2026, 11, 8, 12, 5)).tasks[0];
  const tOwnEn = taskOf(ownEn);
  const tOwnZh = taskOf(ownZh);
  const tTwinEn = taskOf(twinEn);
  const tUpdatedEn = taskOf(updatedEn);
  assert.equal(tOwnEn.rawTitle, 'kettu: browser_tabs');
  assert.notEqual(
    kit.swarmLanePopoverKey(tOwnEn, 'same-ask', false, 'en'),
    kit.swarmLanePopoverKey(tTwinEn, 'same-ask', false, 'en'),
  );
  assert.notEqual(
    kit.swarmLanePopoverKey(tOwnEn, 'same-ask', false, 'en'),
    kit.swarmLanePopoverKey(tOwnZh, 'same-ask', false, 'zh-CN'),
  );
  assert.notEqual(
    kit.swarmLanePopoverKey(tOwnEn, 'same-ask', false, 'en'),
    kit.swarmLanePopoverKey(tUpdatedEn, 'same-ask', false, 'en'),
  );

  // Activity fallback keeps raw activity title / detail in rawTitle.
  const [actFromTitle] = extractSwarmPendingApprovals([{
    memberName: 'worker', sessionId: 'h1/s2',
    summary: { id: 'h1/s2', hostId: 'h1', pendingRequestCount: 1, updatedAt: 100, activity: { title: 'kettu: browser_tabs', detail: '', toolKind: 'other' } },
    requests: [],
  }], 'Approval', 'en');
  const [actFromDetail] = extractSwarmPendingApprovals([{
    memberName: 'worker', sessionId: 'h1/s2',
    summary: { id: 'h1/s2', hostId: 'h1', pendingRequestCount: 1, updatedAt: 100, activity: { title: 'kettu: browser_tabs', detail: 'tab-2', toolKind: 'other' } },
    requests: [],
  }], 'Approval', 'en');
  assert.equal(actFromTitle.rawTitle, 'kettu: browser_tabs');
  assert.equal(actFromDetail.rawTitle, 'tab-2');
  assert.notEqual(kit.swarmApprovalRowKey(actFromTitle, 'en'), kit.swarmApprovalRowKey(actFromDetail, 'en'));
});
