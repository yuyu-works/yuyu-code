import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  BOT_AVATAR_PRESETS,
  BOT_EXAMPLE_SPECS,
  BOT_IDLE_THRESHOLD_MS,
  BOT_SETTINGS_TABS,
  BOT_WEBHOOK_AUTH_HEADER_MAX_CHARS,
  BOT_WEBHOOK_AUTH_MODES,
  BotPermissionMode,
  BotScreenClaims,
  BotScreens,
  ConversationRows,
  KETTU_ALLOW_BOT_MCP_OPTION_ID,
  KETTU_ALLOW_SESSION_OPTION_ID,
  activeSshServers,
  allBotChats,
  botAvatarPreset,
  botChannelConnectionFor,
  botChannelEffectiveMode,
  botChatById,
  botChatCeiling,
  botChatForSessionId,
  botDeliveryAvailableActions,
  botDeliveryAwaitsAction,
  botDeliveryAwaitsChoice,
  botDeliveryCanActAfterChat,
  botDeliveryCanHold,
  botDeliveryHasPr,
  botDeliveryIsUnfinished,
  botDeliveryStoppedKind,
  botDoneTodayCount,
  botGrantDisplayName,
  botGrantId,
  botGrantIsFullAccess,
  botGrantKey,
  botGrantLevelsUpTo,
  botMemoryScope,
  botNotDoneBuckets,
  botRequestCanArchive,
  botRequestNotDoneCategory,
  botRequestOneLineError,
  botTodayCount,
  buildBotTaskSections,
  cleanBotWebhookAuthHeader,
  defaultBotChat,
  dockOpenRequests,
  effectiveBotChatLevel,
  effectiveBotGrants,
  findBotWorkRequest,
  globalMemoryScope,
  groupBotRequestAttempts,
  groupDoneBotRequestsByChat,
  groupDoneBotRequestsByDay,
  isBotChatDefaultCandidate,
  isBotChatOutsideGroup,
  isBotDefaultChat,
  isBotDeliveryPendingDecision,
  isBotIdleEligible,
  isBotMcpToolGrant,
  isBotPlaceGrant,
  isBotWebhookAuthMode,
  isBotWorkHostRestrictedRequest,
  isProposedMemoryEntry,
  isValidBotWebhookAuthHeaderInput,
  managedSshServerEndpoint,
  mcpToolGrantsOf,
  memoryEntryChangedSinceWritten,
  memoryImportScanCount,
  memoryScopeBotId,
  memoryScopeProject,
  mergeBotGrants,
  normalizeBotSettingsTab,
  openRequestFromEntry,
  parseMemoryRefusal,
  pluginSettingDescription,
  pluginSettingTitle,
  preservingMcpToolGrants,
  projectMemoryScope,
  removeBotMcpToolGrant,
  resolveBotAvatarPreset,
  resolveBotEmptyPermissionMode,
  resolveBotWorkApprovalRoute,
  resolveBotWorkExecutionLevel,
  shouldBotChatInheritAgentStartMode,
  shouldFallbackFromBotWorkDirectError,
  utcStartOfDayMs,
  waitingOpenRequests,
  withBotUnread,
} from '../main/ets/index.ts';
import { parseBotDelivery, parseBotView, encodeBotChannelBindingPatch } from '../../../entry/src/main/ets/state/BotProtocol.ts';
import {
  botDeliveryWaits as waitsOnComputer,
  isBotDeliveryPendingDecision as decidesOnComputer,
  parseBotDelivery as parseOnComputer,
} from '../../../../../src/shared/bot-delivery.ts';

function makeBot(overrides = {}) {
  return {
    id: 'b1',
    hostId: 'h1',
    name: 'Dev',
    handle: 'dev',
    description: '',
    avatar: { kind: 'preset', preset: 'fox', palette: 'fox' },
    agentId: 'claude-code',
    targets: [],
    scope: { level: 'read', web: false },
    limits: { maxConcurrent: 3, maxDaily: 50, timeLimitMinutes: 60, maxUnattendedRounds: 10 },
    paused: false,
    createdAt: 1000,
    updatedAt: 1000,
    roleMarkdown: '',
    status: 'idle',
    activeCount: 0,
    needsYouCount: 0,
    pendingHostCount: 0,
    todayCount: 0,
    memoryCount: 0,
    ...overrides,
  };
}

function makeRequest(overrides = {}) {
  const createdAt = overrides.createdAt ?? 1_700_000_000_000;
  return {
    id: overrides.id ?? 'r1',
    hostId: 'h1',
    botId: 'bot-dev',
    title: `Task ${overrides.id ?? 'r1'}`,
    prompt: '',
    source: { kind: 'main', sessionId: overrides.sourceSessionId },
    targetHostId: null,
    targetHostName: 'Mac',
    targetPlatform: 'darwin',
    projectPath: '/repo',
    projectName: 'repo',
    agentId: 'claude-code',
    scope: { level: 'commands', web: false },
    worktree: false,
    status: overrides.status ?? 'failed',
    createdAt,
    updatedAt: overrides.updatedAt ?? createdAt,
    ...overrides,
  };
}

// MARK: - BotTypesV2Tests (1:1 port from iOS)

test('12 origami avatar presets and legacy aliases resolve identically to iOS', () => {
  assert.equal(BOT_AVATAR_PRESETS.length, 12);
  assert.equal(botAvatarPreset('whale'), 'whale');
  assert.equal(botAvatarPreset('spark'), 'whale');
  assert.equal(botAvatarPreset('architect'), 'fox');
  assert.equal(botAvatarPreset('sentinel'), 'penguin');
  assert.equal(botAvatarPreset('scribe'), 'bear');
  assert.equal(botAvatarPreset('courier'), 'rabbit');
  assert.equal(botAvatarPreset('compass'), 'lion');
  assert.equal(botAvatarPreset('anvil'), 'elephant');
  assert.equal(botAvatarPreset('lamb'), 'lamb');
  assert.equal(resolveBotAvatarPreset('unknown_future'), 'fox');
  assert.equal(BOT_EXAMPLE_SPECS.length, 3);
  for (const spec of BOT_EXAMPLE_SPECS) {
    assert.deepEqual(spec.limits, {
      maxConcurrent: null,
      maxDaily: null,
      timeLimitMinutes: null,
      maxUnattendedRounds: null,
    });
  }
});

test('unified BotGrant merging, display names, ceilings, and legacy derivation', () => {
  const grants = [
    { kind: 'project', hostId: null, hostName: 'Mac', path: '/Users/me/app', name: 'app', level: 'commands' },
    { kind: 'folder', hostId: 'h-win', hostName: 'Win', path: 'C:\\work\\docs', name: 'docs', level: 'write' },
    { kind: 'computer', hostId: 'h-linux', hostName: 'BuildBox', level: 'full' },
    { kind: 'ssh', serverId: 'srv-1', name: 'prod-api', level: 'read' },
  ];
  assert.equal(botGrantId(grants[0]), 'project:__self__:/Users/me/app');
  assert.equal(botGrantDisplayName(grants[1]), 'docs');
  assert.equal(botGrantIsFullAccess(grants[2]), true);
  assert.equal(botGrantIsFullAccess(grants[3]), false);
  assert.deepEqual(botGrantLevelsUpTo('commands'), ['read', 'write', 'commands']);

  const merged = mergeBotGrants(grants, [
    { kind: 'project', hostId: null, hostName: 'Mac', path: '/Users/me/app', name: 'app', level: 'full' },
    { kind: 'ssh', serverId: 'srv-1', name: 'prod-api', level: 'exec' },
  ]);
  assert.equal(merged.length, 4);
  assert.equal(botGrantIsFullAccess(merged[0]), true);
  assert.equal(merged[3].kind, 'ssh');
  assert.equal(merged[3].level, 'exec');
  assert.equal(botGrantIsFullAccess(merged[3]), true);

  // Legacy authorizedHosts + extraFolders derivation when grants is absent.
  const legacyBot = makeBot({
    scope: { level: 'edit', web: false },
    authorizedHosts: [
      {
        hostId: null,
        hostName: 'Mac',
        projectMode: 'selected_projects',
        projects: [{ path: '/repo/a', name: 'a' }],
        extraFolders: [{ path: '/docs', name: 'docs', access: 'write' }],
      },
      {
        hostId: 'h-2',
        hostName: 'Linux',
        projectMode: 'all_projects',
        projects: [],
      },
    ],
  });
  const derived = effectiveBotGrants(legacyBot);
  assert.equal(derived.length, 3);
  assert.equal(derived[0].kind, 'project');
  assert.equal(derived[0].level, 'write');
  assert.equal(derived[1].kind, 'folder');
  assert.equal(derived[1].level, 'write');
  assert.equal(derived[2].kind, 'computer');
  assert.equal(derived[2].hostId, 'h-2');
});

test('refreshes group ceiling from channel and owner access', () => {
  const samples = JSON.parse(readFileSync(new URL(
    '../../../../ios/Packages/YuyuKit/Tests/YuyuKitTests/Resources/bot-chat-ceilings.json', import.meta.url,
  ), 'utf8'));
  assert.equal(samples.length, 6);
  const key = 'plugin:tg:bot';
  const group = { id: 'g', kind: 'channel', level: 'full', channel: { channelKey: key, chatId: 'g' } };
  const choices = ['default', 'bypassPermissions'].map(value => ({ value, name: value }));
  for (const { name, bot: wire, readOnly } of samples) {
    const bot = withBotUnread(parseBotView(wire, 'h1'), true);
    const ceiling = botChatCeiling(bot, group);
    assert.equal(ceiling, readOnly ? 'read' : 'full', name);
    assert.equal(effectiveBotChatLevel(bot, group), ceiling, name);
    assert.equal(botChatCeiling(bot, { ...group, channel: { ...group.channel, direct: true } }), 'full', name);
    assert.equal(botChatCeiling(bot, { id: 'u', kind: 'user' }), 'full', name);
    assert.equal(BotPermissionMode.isAllowed(bot.agentId, 'bypassPermissions', ceiling), !readOnly, name);
    const shown = resolveBotEmptyPermissionMode(
      bot.agentId, bot, group, choices, 'bypassPermissions', undefined, 'bypassPermissions',
    );
    assert.equal(shown, readOnly ? 'default' : 'bypassPermissions', name);
    assert.equal(bot.channels[key].maxLevel, 'full', name);
    assert.deepEqual(encodeBotChannelBindingPatch({ enabled: false }), { enabled: false });
  }
});

test('computes chat levels, ceilings, and 30-day idle eligibility', () => {
  const bot = makeBot({
    channels: { 'plugin:feishu:chat': { enabled: false, maxLevel: 'write' } },
    mainSessionId: 's-main',
    chats: [
      { id: 'main', kind: 'main', sessionId: 's-main', title: '', archived: false, createdAt: 1, updatedAt: 2 },
      {
        id: 'c-group', kind: 'channel', sessionId: 's-grp', title: 'Release Group', archived: false,
        createdAt: 1, updatedAt: 3, level: 'full',
        channel: { channelKey: 'plugin:feishu:chat', chatId: 'oc_123', chatTitle: 'Release Group' },
      },
    ],
    chatLevel: 'commands',
    lastWorkAt: 1000,
    createdAt: 1000,
  });

  const group = botChatById(bot, 'c-group');
  assert.ok(group);
  assert.equal(isBotChatOutsideGroup(group), true);
  assert.equal(botChatCeiling(bot, group), 'write');
  assert.equal(effectiveBotChatLevel(bot, group), 'write');

  const main = botChatForSessionId(bot, 's-main');
  assert.ok(main);
  assert.equal(botChatCeiling(bot, main), 'full');
  assert.equal(effectiveBotChatLevel(bot, main), 'commands');

  const fullBot = makeBot({
    id: 'b2',
    channels: { 'plugin:github-bot:github': { enabled: true, maxLevel: 'full' } },
    chats: [
      {
        id: 'c-gh', kind: 'channel', sessionId: 's-gh', title: 'KettuAI/Kettu', archived: false,
        createdAt: 1, updatedAt: 2,
        channel: { channelKey: 'plugin:github-bot:github', chatId: 'KettuAI/Kettu' },
      },
    ],
  });
  const ghChat = botChatById(fullBot, 'c-gh');
  assert.ok(ghChat);
  assert.equal(botChatCeiling(fullBot, ghChat), 'full');
  assert.equal(effectiveBotChatLevel(fullBot, ghChat), 'full');

  const after31Days = 1000 + BOT_IDLE_THRESHOLD_MS + 24 * 60 * 60 * 1000;
  assert.equal(isBotIdleEligible(bot, after31Days, false), true);
  assert.equal(isBotIdleEligible(bot, after31Days, true), false);
  assert.equal(isBotIdleEligible(bot, after31Days, false, true), false);
  assert.equal(isBotIdleEligible(makeBot({ ...bot, idleDismissedAt: 2000 }), after31Days, false), false);
});

test('resolves dynamic default chat (Model X) and excludes external channel chats', () => {
  const channelChat = {
    id: 'c-tg', kind: 'channel', sessionId: 's-tg', title: 'Telegram DM', archived: false,
    createdAt: 1, updatedAt: 99,
    channel: { channelKey: 'plugin:telegram:bot', chatId: '123', direct: true },
  };
  const userA = { id: 'c-a', kind: 'user', sessionId: 's-a', title: 'Release', archived: false, createdAt: 1, updatedAt: 10 };
  const userB = { id: 'c-b', kind: 'user', sessionId: 's-b', title: 'CI', archived: false, createdAt: 2, updatedAt: 20 };
  const archivedOld = { id: 'main', kind: 'user', sessionId: 's-old', title: 'Old', archived: true, createdAt: 0, updatedAt: 5 };

  const bot = makeBot({
    mainSessionId: 's-a',
    defaultChatId: 'c-a',
    chats: [channelChat, userB, userA, archivedOld],
  });
  assert.equal(defaultBotChat(bot)?.id, 'c-a');
  assert.equal(isBotDefaultChat(bot, userA), true);
  assert.equal(isBotDefaultChat(bot, userB), false);
  assert.equal(isBotChatDefaultCandidate(channelChat), false);
  assert.equal(allBotChats(bot)[0].id, 'c-a');

  const fallbackBot = makeBot({
    mainSessionId: undefined,
    defaultChatId: undefined,
    chats: [channelChat, userA, userB],
  });
  assert.equal(defaultBotChat(fallbackBot)?.id, 'c-b');

  const allArchivedBot = makeBot({
    mainSessionId: undefined,
    chats: [archivedOld],
  });
  const chats = allBotChats(allArchivedBot);
  assert.equal(chats.length, 2);
  assert.equal(chats[0].archived, false);
  assert.equal(chats[0].sessionId, undefined);
  assert.notEqual(chats[0].id, 'main');
});

test('validates native BotPermissionMode ceilings and defaults across harnesses', () => {
  assert.equal(BotPermissionMode.isAllowed('antigravity', 'full-access', 'full'), true);
  assert.equal(BotPermissionMode.isAllowed('antigravity', 'full-access', 'commands'), false);
  assert.equal(BotPermissionMode.isAllowed('antigravity', 'auto', 'commands'), true);
  assert.equal(BotPermissionMode.isAllowed('antigravity', 'auto', 'write'), false);
  assert.equal(BotPermissionMode.isAllowed('antigravity', 'accept-edits', 'write'), true);
  assert.equal(BotPermissionMode.isAllowed('antigravity', 'accept-edits', 'read'), false);
  assert.equal(BotPermissionMode.isAllowed('antigravity', 'default', 'read'), true);
  assert.equal(BotPermissionMode.isAllowed('claude-code~work', 'acceptEdits', 'write'), true);
  assert.equal(BotPermissionMode.isAllowed('claude-code~work', 'bypassPermissions', 'commands'), false);
  assert.equal(BotPermissionMode.isAllowed('codex', 'agent', 'commands'), true);
  assert.equal(BotPermissionMode.isAllowed('codex', 'agent-full-access', 'commands'), false);

  const choices = [
    { value: 'default', name: 'Default' },
    { value: 'accept-edits', name: 'Accept edits' },
    { value: 'auto', name: 'Auto' },
    { value: 'full-access', name: 'Full access' },
  ];
  assert.equal(BotPermissionMode.defaultMode(choices, 'commands'), 'auto');
  assert.equal(BotPermissionMode.defaultMode(choices, 'write'), 'accept-edits');
  assert.equal(BotPermissionMode.defaultMode(choices, 'read'), 'default');
  assert.equal(BotPermissionMode.defaultMode(choices, 'full'), 'full-access');
});

test('waits for the user on the deliveries the computer counts', () => {
  const samples = JSON.parse(readFileSync(new URL(
    '../../../../ios/Packages/YuyuKit/Tests/YuyuKitTests/Resources/bot-delivery-waits.json', import.meta.url,
  ), 'utf8'));
  assert.ok(samples.length > 0);
  for (const { name, waits, pendingDecision, delivery: raw, canActAfterChat } of samples) {
    const computer = parseOnComputer(raw);
    assert.equal(waitsOnComputer(computer), waits, `the computer: ${name}`);
    assert.equal(decidesOnComputer(computer), pendingDecision, `the computer: ${name}`);

    const delivery = parseBotDelivery(raw);
    assert.equal(botDeliveryCanActAfterChat(delivery), canActAfterChat === true, name);
    assert.equal(botDeliveryAwaitsAction(delivery), waits, name);
    assert.equal(isBotDeliveryPendingDecision(delivery), pendingDecision, name);
    const request = { id: 'req-1', botId: 'b1', title: '', status: 'delivered', updatedAt: 1000, delivery };
    assert.equal(botRequestCanArchive(request), !waits, name);
    const sections = buildBotTaskSections([request], 1000);
    assert.equal(sections.needsYou.length, waits ? 1 : 0, name);
    assert.equal(sections.todayDone.length, waits ? 0 : 1, name);
  }
});

test('a report handled in chat leaves the card actionable without asking again', () => {
  const failed = {
    summary: 'Push failed', rule: 'Push the branch', reportedAt: 900,
    steps: [{ kind: 'push', state: 'failed' }],
  };
  const quiet = { ...failed, passedAt: 1000, passedInChat: true };
  const actions = (raw) => botDeliveryAvailableActions(parseBotDelivery(raw));
  assert.deepEqual(actions({ ...failed, triaging: true }), []);
  assert.ok(actions(failed).includes('continue'));
  assert.deepEqual(actions(quiet), actions(failed));
  assert.deepEqual(actions({ ...quiet, steps: [] }), ['push_pr', 'merge', 'discard']);
  assert.deepEqual(actions({ ...quiet, choice: 'merge' }), ['push_pr', 'merge', 'discard']);
  for (const overrides of [
    { passedInChat: undefined }, { passedInChat: false }, { empty: true }, { choice: 'discard' },
    { triaging: true }, { cleanedAt: 1100 }, { steps: [{ kind: 'merge', state: 'done' }] },
    { steps: [...failed.steps, { kind: 'cleanup', state: 'running' }] },
  ]) {
    assert.deepEqual(actions({ ...quiet, ...overrides }), []);
  }
});

test('a chat handoff stays quiet on new and transitional hosts, even with a stale running step', () => {
  const report = {
    summary: 'Waiting for CI', rule: 'Merge after CI', reportedAt: 900,
    steps: [{ kind: 'pr', state: 'done', pr: 42 }, { kind: 'ci', state: 'running' }],
  };
  for (const marker of [{ passedInChat: true }, { passedAt: 950, passedInChat: true }]) {
    for (const changes of [
      { steps: [] }, { steps: [{ kind: 'ci', state: 'failed' }] }, { stoppedAt: 940 },
      { stoppedAt: 940, held: true },
    ]) {
      const delivery = parseBotDelivery({ ...report, ...changes, ...marker });
      assert.equal(botDeliveryCanActAfterChat(delivery), true);
      assert.equal(botDeliveryAwaitsAction(delivery), false);
      assert.equal(isBotDeliveryPendingDecision(delivery), false);
      assert.ok(botDeliveryAvailableActions(delivery).includes('push_pr'));
      const request = { id: 'req', botId: 'bot', title: '', status: 'delivered', updatedAt: 1000, delivery };
      assert.equal(botRequestCanArchive(request), true);
      assert.deepEqual(buildBotTaskSections([request], 1000).needsYou, []);
    }
    for (const changes of [{}, { held: true }, { stoppedAt: 940, triaging: true }]) {
      const delivery = parseBotDelivery({ ...report, ...changes, ...marker });
      assert.equal(isBotDeliveryPendingDecision(delivery), false);
      assert.equal(botDeliveryAwaitsAction(delivery), false);
      assert.deepEqual(botDeliveryAvailableActions(delivery), []);
    }
  }
  const legacy = parseBotDelivery({ ...report, passedAt: 950, stoppedAt: 940 });
  assert.deepEqual(botDeliveryAvailableActions(legacy), []);
});

test('an old PR stays eligible for push without merge on any actionable delivery', () => {
  const steps = [
    { kind: 'push', state: 'done' },
    { kind: 'pr', state: 'done', pr: 42 },
    { kind: 'merge', state: 'failed' },
  ];
  const failed = { summary: 'Merge failed', choice: 'merge', steps, reportedAt: 900 };
  const actions = (changes) => botDeliveryAvailableActions(parseBotDelivery({ ...failed, ...changes }));
  assert.deepEqual(actions({}), ['push_pr', 'merge', 'discard']);
  assert.deepEqual(actions({ passedAt: 950, passedInChat: true }), ['push_pr', 'merge', 'discard']);
  // yuyu: the desktop accepts push_pr on any waiting card, even when an old PR was recorded.
  assert.deepEqual(actions({ choice: undefined }), ['continue', 'push_pr', 'merge', 'discard']);
  assert.ok(actions({ held: true }).includes('push_pr'));
  assert.ok(actions({ steps: [...steps, { kind: 'ci', state: 'running' }] }).includes('push_pr'));
  assert.ok(actions({ choice: 'push_pr', steps: [{ kind: 'pr', state: 'failed', pr: 42 }] }).includes('push_pr'));
  for (const state of ['done', 'running', 'todo']) {
    assert.ok(!actions({ steps: [...steps.slice(0, 2), { kind: 'merge', state }] }).includes('push_pr'));
  }
  for (const changes of [{ triaging: true }, { passedAt: 950 }, { cleanedAt: 950 }, { choice: 'discard' }]) {
    assert.deepEqual(actions(changes), []);
  }
});

test('evaluates 3-state BotDelivery, SSH servers, channel modes, and Memory models', () => {
  const unfinished = {
    summary: 'Halfway',
    checks: [],
    rule: 'Push and open PR',
    steps: [{ kind: 'push', state: 'todo' }],
    stoppedAt: 1000,
    reportedAt: 900,
  };
  assert.equal(botDeliveryIsUnfinished(unfinished), true);
  assert.equal(botDeliveryAwaitsChoice(unfinished), false);
  assert.equal(botDeliveryAwaitsAction(unfinished), true);
  assert.deepEqual(botDeliveryAvailableActions(unfinished), ['continue', 'push_pr', 'merge', 'discard']);

  const needsPick = { summary: 'Ready', checks: [], steps: [], reportedAt: 900 };
  assert.equal(botDeliveryAwaitsChoice(needsPick), true);
  assert.equal(botDeliveryIsUnfinished(needsPick), false);
  assert.deepEqual(botDeliveryAvailableActions(needsPick), ['push_pr', 'merge', 'discard']);

  const runningRule = {
    summary: 'Running CI',
    checks: [],
    rule: 'Auto merge',
    steps: [{ kind: 'push', state: 'done' }, { kind: 'ci', state: 'running' }],
    reportedAt: 900,
  };
  assert.equal(botDeliveryCanHold(runningRule), true);
  assert.equal(botDeliveryAwaitsAction(runningRule), false);
  assert.deepEqual(botDeliveryAvailableActions(runningRule), ['hold']);

  // What the computer keeps once the user chose to merge and the agent's turn ended without it.
  const mergeStopped = {
    summary: 'Ready', checks: [], choice: 'merge', base: 'main', stoppedAt: 1000, reportedAt: 900,
    steps: [{ kind: 'push', state: 'done' }, { kind: 'merge', state: 'todo', into: 'main' }, { kind: 'cleanup', state: 'todo' }],
  };
  const prStopped = { ...mergeStopped, choice: 'push_pr', steps: [{ kind: 'push', state: 'failed' }, { kind: 'pr', state: 'todo' }] };
  const merging = { ...mergeStopped, stoppedAt: undefined };
  const held = {
    summary: 'Held', checks: [], rule: 'push then merge', held: true, stoppedAt: 1000, reportedAt: 900,
    steps: [{ kind: 'push', state: 'done' }, { kind: 'merge', state: 'todo' }],
  };
  const passed = { ...needsPick, passedAt: 950 };
  assert.equal(botDeliveryStoppedKind(mergeStopped), 'merge');
  assert.equal(botDeliveryStoppedKind(prStopped), 'pr');
  assert.equal(botDeliveryStoppedKind(unfinished), 'steps');
  assert.equal(botDeliveryStoppedKind(needsPick), null);
  assert.deepEqual(botDeliveryAvailableActions(mergeStopped), ['push_pr', 'merge', 'discard']);
  assert.deepEqual(botDeliveryAvailableActions(prStopped), ['push_pr', 'merge', 'discard']);
  assert.deepEqual(botDeliveryAvailableActions(merging), []);
  // The computer refuses another way to deliver a held change.
  assert.deepEqual(botDeliveryAvailableActions(held), ['continue', 'discard']);

  // yuyu: an earlier PR may be closed without merging. A CI failure must still allow push_pr.
  const stuckPr = {
    summary: 'CI failed on PR',
    checks: [],
    rule: 'Open PR and merge when CI passes',
    steps: [
      { kind: 'push', state: 'done' },
      { kind: 'pr', state: 'done', pr: 13067 },
      { kind: 'ci', state: 'failed' },
      { kind: 'merge', state: 'todo', into: 'dev' },
    ],
    stoppedAt: 1000,
    reportedAt: 900,
  };
  assert.equal(botDeliveryHasPr(stuckPr), true);
  assert.deepEqual(botDeliveryAvailableActions(stuckPr), ['continue', 'push_pr', 'merge', 'discard']);

  const triagingPr = { ...stuckPr, triaging: true };
  assert.equal(botDeliveryIsUnfinished(triagingPr), false);
  assert.equal(botDeliveryAwaitsAction(triagingPr), false);
  assert.equal(isBotDeliveryPendingDecision(triagingPr), false);
  assert.deepEqual(botDeliveryAvailableActions(triagingPr), []);

  // A delivery listed as waiting always has a way on, and one that is not has none.
  for (const delivery of [unfinished, needsPick, runningRule, mergeStopped, prStopped, merging, held, passed, stuckPr, triagingPr]) {
    const ways = botDeliveryAvailableActions(delivery).filter((action) => action !== 'hold');
    assert.equal(isBotDeliveryPendingDecision(delivery), ways.length > 0, delivery.summary);
    if (delivery !== held) assert.equal(isBotDeliveryPendingDecision(delivery), botDeliveryAwaitsAction(delivery));
  }

  const vault = {
    enabled: true,
    servers: [
      { id: 's1', alias: 'prod', host: '10.0.0.1', port: 22, username: 'deploy', groups: [], tier: 'production', note: '' },
      { id: 's2', alias: 'old', host: '10.0.0.2', port: 2222, username: 'ops', groups: [], tier: 'standard', note: '', deletedAt: 50 },
    ],
  };
  assert.equal(managedSshServerEndpoint(vault.servers[0]), 'deploy@10.0.0.1');
  assert.equal(managedSshServerEndpoint(vault.servers[1]), 'ops@10.0.0.2:2222');
  assert.equal(activeSshServers(vault).length, 1);

  const ch = {
    hostId: 'h1',
    channelKey: 'plugin:tg:bot',
    pluginId: 'tg',
    pluginName: 'Telegram',
    pluginTitle: 'Telegram',
    channelId: 'bot',
    title: { en: 'Telegram' },
    shortLabel: 'TG',
    capabilities: {},
    howToAsk: '',
    missingRequiredSettings: [],
    config: { enabled: true, defaultBotId: null, ownerIds: [], allowGroupMention: false, allowedChatIds: [] },
    state: 'connected',
    connection: { fields: [{ key: 'token', type: 'secret', title: 'Token', titles: { 'zh-CN': '密钥' }, descriptions: { 'zh-CN': '机器人密钥' } }], ownerIdentity: 'connection' },
    connections: [{ id: 'conn1', botId: 'b1', fields: {}, set: ['token'], active: true, state: 'connected', conflict: false, owners: [] }],
  };
  assert.equal(botChannelEffectiveMode(ch), 'connections');
  assert.equal(botChannelConnectionFor(ch, 'b1')?.id, 'conn1');
  assert.equal(pluginSettingTitle(ch.connection.fields[0], 'zh-CN'), '密钥');
  assert.equal(pluginSettingDescription(ch.connection.fields[0], 'zh-CN'), '机器人密钥');

  assert.equal(memoryScopeBotId(botMemoryScope('bot-42')), 'bot-42');
  assert.equal(memoryScopeProject(projectMemoryScope('/repo')), '/repo');
  assert.equal(memoryScopeBotId(globalMemoryScope()), undefined);
  assert.equal(parseMemoryRefusal('memory_secret'), 'memory_secret');
  assert.equal(parseMemoryRefusal('unknown_reason'), undefined);
  assert.equal(memoryEntryChangedSinceWritten({ id: 'm1', title: 't', description: '', body: '', createdAt: 1000, updatedAt: 62_000, source: {} }), true);
  assert.equal(memoryImportScanCount({ sources: [{ id: 'a', agentId: 'codex', agentName: 'Codex', project: '/p', projectName: 'p', entries: [{ key: 'k1', title: 't', description: '', aboutUser: false }] }] }), 1);

  const cleared = withBotUnread(makeBot({ unread: true }), false);
  assert.equal(cleared.unread, false);
});

// MARK: - BotScreensTests (PR #134 1:1 port from iOS)

test('BotScreenClaims preserves active target across push/pop race and in-place updates', () => {
  const claims = new BotScreenClaims();
  assert.deepEqual(claims.appear('page', 'b-1'), { botId: 'b-1' });
  assert.deepEqual(claims.appear('chat', 'b-1', 's-1'), { botId: 'b-1', chatSessionId: 's-1' });
  assert.deepEqual(claims.disappear('page'), { botId: 'b-1', chatSessionId: 's-1' });
  assert.equal(claims.isShowing('b-1'), true);
  assert.equal(claims.disappear('chat'), null);
  assert.equal(claims.isShowing('b-1'), false);

  // Pop back race: page appears before chat disappears
  claims.appear('chat', 'b-1', 's-1');
  assert.deepEqual(claims.appear('page', 'b-1'), { botId: 'b-1' });
  assert.deepEqual(claims.disappear('chat'), { botId: 'b-1' });
  assert.equal(claims.isShowing('b-1'), true);

  // In-place update without nil gap
  const claims2 = new BotScreenClaims();
  assert.deepEqual(claims2.appear('chat', 'b-1'), { botId: 'b-1' });
  assert.deepEqual(claims2.appear('chat', 'b-1', 's-2'), { botId: 'b-1', chatSessionId: 's-2' });
  assert.deepEqual(Array.from(claims2.shownBotIds()), ['b-1']);
});

test('BotScreens prevents push-race nil overwrite, handles reconnect/resumed, and serializes calls', async () => {
  const calls = [];
  let failNext = false;
  let holdNext = false;
  let releaseGate = null;
  let onHeld = null;

  const screens = new BotScreens({
    showBot: async (botId, chatSessionId) => {
      calls.push({ botId, chatSessionId });
      if (holdNext) {
        holdNext = false;
        await new Promise((resolve) => {
          releaseGate = resolve;
          if (onHeld) {
            const notify = onHeld;
            onHeld = null;
            notify();
          }
        });
      }
      if (failNext) {
        failNext = false;
        throw new Error('connection lost');
      }
    },
  });

  // Offline open then reconnect resends active Bot
  screens.appear('page', 'b-1');
  await screens.flush();
  assert.equal(calls.length, 0);

  screens.reconnected();
  await screens.flush();
  assert.deepEqual(calls, [{ botId: 'b-1', chatSessionId: undefined }]);

  // Navigation push race: chat appears, then page disappears -> no nil call!
  screens.appear('chat', 'b-1', 's-1');
  screens.disappear('page');
  await screens.flush();
  assert.deepEqual(calls, [
    { botId: 'b-1', chatSessionId: undefined },
    { botId: 'b-1', chatSessionId: 's-1' },
  ]);

  // Disconnect & fresh reconnect resends active chat
  screens.disconnected();
  screens.reconnected();
  await screens.flush();
  assert.equal(calls.length, 3);
  assert.deepEqual(calls[2], { botId: 'b-1', chatSessionId: 's-1' });

  // Leave screen -> nil sent
  screens.disappear('chat');
  await screens.flush();
  assert.deepEqual(calls[3], { botId: null, chatSessionId: undefined });

  // Idle reconnect / resumed sends NO redundant nil
  screens.disconnected();
  screens.reconnected();
  await screens.flush();
  assert.equal(calls.length, 4);
  screens.disconnected();
  screens.resumed();
  await screens.flush();
  assert.equal(calls.length, 4);

  // Failed send retried on resumed, and offline leave synced on resumed
  failNext = true;
  screens.appear('page', 'b-2');
  await screens.flush();
  assert.equal(calls.length, 5);

  screens.disconnected();
  screens.resumed();
  await screens.flush();
  assert.equal(calls.length, 6);
  assert.deepEqual(calls[5], { botId: 'b-2', chatSessionId: undefined });

  screens.disconnected();
  screens.disappear('page');
  screens.resumed();
  await screens.flush();
  assert.equal(calls.length, 7);
  assert.deepEqual(calls[6], { botId: null, chatSessionId: undefined });

  // Serialized queue preserves strict order under slow network
  calls.length = 0;
  holdNext = true;
  const heldPromise = new Promise((resolve) => { onHeld = resolve; });
  screens.appear('page', 'b-1');
  await heldPromise;
  screens.appear('chat', 'b-1', 's-1');
  screens.disappear('page');
  screens.disappear('chat');
  screens.appear('page', 'b-2');
  releaseGate();
  await screens.flush();
  assert.deepEqual(calls, [
    { botId: 'b-1', chatSessionId: undefined },
    { botId: 'b-1', chatSessionId: 's-1' },
    { botId: null, chatSessionId: undefined },
    { botId: 'b-2', chatSessionId: undefined },
  ]);
});

test('BotScreens drops old queued bots.show after reconnected(), while resumed() delivers queued calls in order', async () => {
  const runCase = async (mode) => {
    const calls = [];
    let holdFirst = true;
    let releaseFirst = null;
    let rejectFirst = null;
    let firstStarted = null;
    const firstHeld = new Promise((resolve) => { firstStarted = resolve; });

    const screens = new BotScreens({
      showBot: async (botId, chatSessionId) => {
        calls.push({ botId, chatSessionId });
        if (holdFirst) {
          holdFirst = false;
          await new Promise((resolve, reject) => {
            releaseFirst = resolve;
            rejectFirst = reject;
            firstStarted();
          });
        }
      },
    });

    screens.reconnected();
    screens.appear('s1', 'b-1');
    await firstHeld;
    screens.appear('s2', 'b-2');
    screens.appear('s3', 'b-3', 'chat-3');
    screens.disconnected();
    if (mode === 'reconnected') {
      screens.reconnected();
    } else {
      screens.resumed();
    }
    rejectFirst(new Error('host_restarted'));
    await screens.flush();
    await new Promise((resolve) => setTimeout(resolve, 0));
    return { calls, screens };
  };

  const reconnected = await runCase('reconnected');
  assert.deepEqual(reconnected.calls, [
    { botId: 'b-1', chatSessionId: undefined },
    { botId: 'b-3', chatSessionId: 'chat-3' },
  ]);

  const resumed = await runCase('resumed');
  assert.deepEqual(resumed.calls, [
    { botId: 'b-1', chatSessionId: undefined },
    { botId: 'b-2', chatSessionId: undefined },
    { botId: 'b-3', chatSessionId: 'chat-3' },
    { botId: 'b-3', chatSessionId: 'chat-3' },
  ]);

  // Late error from an old connection must not mark a fresh idle connection unknown.
  const idleCalls = [];
  let rejectOld = null;
  let started = null;
  const oldHeld = new Promise((resolve) => { started = resolve; });
  const idle = new BotScreens({
    showBot: async (botId, chatSessionId) => {
      idleCalls.push({ botId, chatSessionId });
      if (idleCalls.length === 1) {
        await new Promise((_, reject) => {
          rejectOld = reject;
          started();
        });
      }
    },
  });
  idle.reconnected();
  idle.appear('s1', 'b-1');
  await oldHeld;
  idle.disappear('s1');
  idle.disconnected();
  idle.reconnected();
  rejectOld(new Error('host_restarted'));
  await idle.flush();
  await new Promise((resolve) => setTimeout(resolve, 0));
  idle.disconnected();
  idle.resumed();
  await idle.flush();
  assert.deepEqual(idleCalls, [{ botId: 'b-1', chatSessionId: undefined }]);
});

// MARK: - BotTaskHelpersTests (PR #138 1:1 port from iOS)

test('only a coded routine interruption leaves the failure bucket', () => {
  const run = makeRequest({
    source: { kind: 'routine', routineId: 'daily' },
    error: 'Routine interrupted',
    errorMessage: { key: 'bot_routine_interrupted', params: {} },
  });
  assert.equal(botRequestNotDoneCategory(run), 'interrupted');
  assert.equal(botRequestNotDoneCategory({ ...run, errorMessage: undefined }), 'failed');
  assert.equal(botRequestNotDoneCategory({ ...run, status: 'cancelled' }), 'failed');
});

test('BotTaskHelpers classifies not-done buckets, guards archiving, folds retries, and groups 7-day history', () => {
  const r1 = makeRequest({ id: 'f1', error: "You've hit your usage limit. Upgrade to Pro." });
  const r2 = makeRequest({ id: 'f2', error: 'Codex: The usage limit has been reached.' });
  const r3 = makeRequest({ id: 'f3', error: 'git worktree add: Preparing worktree (new branch)' });
  const r4 = makeRequest({ id: 'f4', error: 'git worktree add: already checked out' });
  const r5 = makeRequest({ id: 'f5', status: 'approval_timeout' });
  const r6 = makeRequest({ id: 'f6', error: 'litellm.BadRequestError: OpenAIException' });
  const r7 = makeRequest({ id: 'f7', status: 'expired' });
  const r8 = makeRequest({ id: 'f8', error: '401 Unauthorized: invalid API key' });

  assert.equal(botRequestNotDoneCategory(r1), 'usageLimit');
  assert.equal(botRequestNotDoneCategory(r3), 'worktree');
  assert.equal(botRequestNotDoneCategory(r5), 'timeout');
  assert.equal(botRequestNotDoneCategory(r6), 'api');
  assert.equal(botRequestNotDoneCategory(r7), 'expired');
  assert.equal(botRequestNotDoneCategory(r8), 'auth');

  assert.deepEqual(botNotDoneBuckets([r1, r2, r3, r4, r5], 3), [
    { category: 'usageLimit', count: 2 },
    { category: 'worktree', count: 2 },
    { category: 'timeout', count: 1 },
  ]);

  assert.equal(botRequestOneLineError(makeRequest({ error: '  line one\n\tline   two  ' })), 'line one line two');
  assert.equal(botRequestOneLineError(makeRequest({ error: '   \n ' })), undefined);

  const waitingDelivery = { summary: 'Ready', checks: [], steps: [], reportedAt: 100 };
  assert.equal(botRequestCanArchive(makeRequest({ status: 'failed' })), true);
  assert.equal(botRequestCanArchive(makeRequest({ status: 'approval_timeout' })), true);
  assert.equal(botRequestCanArchive(makeRequest({ status: 'expired' })), true);
  assert.equal(botRequestCanArchive(makeRequest({ status: 'delivered' })), true);
  assert.equal(botRequestCanArchive(makeRequest({ status: 'delivered', archivedAt: 200 })), false);
  assert.equal(botRequestCanArchive(makeRequest({ status: 'delivered', delivery: waitingDelivery })), false);
  assert.equal(botRequestCanArchive(makeRequest({ status: 'running' })), false);
  assert.equal(botRequestCanArchive(makeRequest({ status: 'waiting_user' })), false);

  const nowMs = 1_765_022_400_000; // 2025-12-06 12:00:00 UTC
  const dayMs = 24 * 60 * 60 * 1000;
  const oldFailed = makeRequest({
    id: 't1-old', status: 'failed', error: '429', createdAt: nowMs - 120_000,
    endedAt: nowMs - 110_000, taskId: 't1', attempt: 1, supersededBy: 't1-new',
  });
  const retriedDone = makeRequest({
    id: 't1-new', status: 'delivered', createdAt: nowMs - 60_000,
    endedAt: nowMs - 10_000, taskId: 't1', attempt: 2,
  });
  const timedOut = makeRequest({
    id: 'timeout-1', status: 'approval_timeout', createdAt: nowMs - 2 * dayMs, updatedAt: nowMs - 30_000,
  });
  const failedToday = makeRequest({
    id: 'fail-today', status: 'failed', error: 'worktree locked', createdAt: nowMs - 50_000, endedAt: nowMs - 20_000,
  });
  const failedYesterday = makeRequest({
    id: 'fail-old', status: 'failed', error: 'old', createdAt: nowMs - dayMs - 50_000, endedAt: nowMs - dayMs - 10_000,
  });
  const dismissedToday = makeRequest({
    id: 'dismissed', status: 'failed', error: 'gone', createdAt: nowMs - 40_000, endedAt: nowMs - 15_000, archivedAt: nowMs - 5_000,
  });
  const waiting = makeRequest({ id: 'wait-1', status: 'waiting_user', createdAt: nowMs - 10_000 });
  const deliveryPending = makeRequest({
    id: 'del-1', status: 'delivered', createdAt: nowMs - 5_000, endedAt: nowMs - 2_000, delivery: waitingDelivery,
  });

  const grouped = groupBotRequestAttempts([oldFailed, retriedDone]);
  assert.deepEqual(grouped.rows.map(r => r.id), ['t1-new']);
  assert.deepEqual(grouped.earlier['t1-new'].map(r => r.id), ['t1-old']);

  const sections = buildBotTaskSections(
    [oldFailed, retriedDone, timedOut, failedToday, failedYesterday, dismissedToday, waiting, deliveryPending],
    nowMs,
    utcStartOfDayMs,
  );
  assert.deepEqual(sections.needsYou.map(r => r.id), ['wait-1', 'del-1']);
  assert.deepEqual(sections.notDone.map(r => r.id), ['fail-today', 'timeout-1']);
  assert.deepEqual(sections.todayDone.map(r => r.id), ['t1-new']);
  assert.equal(sections.weekCount, 6);

  const d1 = nowMs;
  const d0 = nowMs - dayMs;
  const h1 = makeRequest({ id: 'r1', status: 'delivered', endedAt: d1 + 60_000, sourceSessionId: 's-main' });
  const h2 = makeRequest({ id: 'r2', status: 'delivered', endedAt: d1, sourceSessionId: 's-opt' });
  const h3 = makeRequest({ id: 'r3', status: 'delivered', endedAt: d0, sourceSessionId: 's-main' });

  const byDay = groupDoneBotRequestsByDay([h3, h2, h1], utcStartOfDayMs);
  assert.equal(byDay.length, 2);
  assert.deepEqual(byDay[0].requests.map(r => r.id), ['r1', 'r2']);
  assert.deepEqual(byDay[1].requests.map(r => r.id), ['r3']);

  const byChat = groupDoneBotRequestsByChat([h3, h2, h1], (req) =>
    req.source.sessionId === 's-opt'
      ? { id: 'c-opt', title: 'Bot polish' }
      : { id: 'c-main', title: 'Main chat' },
  );
  assert.deepEqual(byChat.map(s => s.id), ['c-main', 'c-opt']);
  assert.deepEqual(byChat[0].requests.map(r => r.id), ['r1', 'r3']);
  assert.deepEqual(byChat[1].requests.map(r => r.id), ['r2']);
});

// MARK: - OpenRequests & Conversation PR #132 Memory Folding

test('OpenRequests recognizes Bots v2 interactive cards and bot-layer memory proposals', () => {
  const entries = [
    {
      id: 'ta1', kind: 'bot_target_access', createdAt: 1,
      botTargetAccess: {
        id: 'ta1', botId: 'b1', botName: 'Dev', botHandle: 'dev', hostName: 'Mac',
        platform: 'darwin', online: true, alreadyAuthorizedHost: false, availableProjects: [],
        existingProjects: [], reason: 'Run tests', level: 'commands', expiresAt: 5000,
      },
    },
    {
      id: 'ssh1', kind: 'bot_ssh_access', createdAt: 2,
      botSshAccess: {
        id: 'ssh1', botId: 'b1', botName: 'Dev', serverId: 's1', alias: 'prod',
        endpoint: 'root@prod', production: true, current: 'none', level: 'read',
        reason: 'Tail logs', expiresAt: 6000,
      },
    },
    {
      id: 'rep1', kind: 'bot_channel_reply', createdAt: 3,
      botChannelReply: {
        id: 'rep1', botId: 'b1', replyId: 'r1', channelKey: 'plugin:fs:chat',
        channelTitle: 'Feishu', body: 'Done', state: 'waiting',
      },
    },
    {
      id: 'wr1', kind: 'bot_work_request', createdAt: 4,
      botWorkRequest: {
        id: 'wr1', workSessionId: 'ws1', workSessionTitle: 'Fix', workAgentId: 'codex',
        toolTitle: 'Bash', toolKind: 'execute', locations: [],
        permission: {
          requestId: 'p1', sessionId: 'ws1', actionKind: 'execute', title: 'Bash',
          summary: 'Run tests', options: [{ optionId: 'allow', label: 'Allow', tone: 'primary' }],
        },
      },
    },
    {
      id: 'del1', kind: 'bot_delivery', createdAt: 5,
      botDelivery: {
        id: 'del1', botId: 'b1', requestId: 'req1', title: 'Fix bug', projectName: 'repo',
        projectPath: '/repo', delivery: { summary: 'Done', checks: [], steps: [], reportedAt: 5 },
      },
    },
    {
      id: 'mem-bot-prop', kind: 'memory', createdAt: 6,
      memoryWrite: { id: 'mem-bot-prop', layer: 'bot', action: 'remember', title: 'Deploy window', status: 'proposed' },
    },
    {
      id: 'mem-bot-direct', kind: 'memory', createdAt: 7,
      memoryWrite: { id: 'mem-bot-direct', layer: 'bot', action: 'remember', title: 'Repo layout', status: 'written', undo: 'u1' },
    },
  ];

  const waiting = waitingOpenRequests(entries);
  assert.deepEqual(waiting.map(r => r.kind), [
    'bot_target_access', 'bot_ssh_access', 'bot_channel_reply', 'bot_work_request', 'bot_delivery', 'memory',
  ]);
  const dock = dockOpenRequests(entries);
  assert.deepEqual(dock.map(r => r.kind), ['bot_target_access', 'bot_ssh_access', 'memory']);
  assert.equal(isProposedMemoryEntry(entries[5]), true);
  assert.equal(isProposedMemoryEntry(entries[6]), false);
  assert.equal(openRequestFromEntry(entries[6]), undefined);
});

test('ConversationRows folds direct bot/project memory writes into WorkLine while keeping global/bot proposals standalone (PR #132)', () => {
  const entries = [
    { id: 'u1', kind: 'user', createdAt: 1, text: 'Save notes' },
    { id: 'm-bot-written', kind: 'memory', createdAt: 2, memoryWrite: { id: 'm-bot-written', layer: 'bot', action: 'remember', title: 'Bot fact', status: 'written', undo: 'u1' } },
    { id: 'm-proj-undone', kind: 'memory', createdAt: 3, memoryWrite: { id: 'm-proj-undone', layer: 'project', action: 'remember', title: 'Proj fact', status: 'undone' } },
    { id: 'm-glob-prop', kind: 'memory', createdAt: 4, memoryWrite: { id: 'm-glob-prop', layer: 'global', action: 'remember', title: 'Global pref', status: 'proposed' } },
    { id: 'm-bot-prop', kind: 'memory', createdAt: 5, memoryWrite: { id: 'm-bot-prop', layer: 'bot', action: 'remember', title: 'Channel proposal', status: 'proposed' } },
    { id: 'm-glob-accepted', kind: 'memory', createdAt: 6, memoryWrite: { id: 'm-glob-accepted', layer: 'global', action: 'remember', title: 'Approved global', status: 'accepted' } },
  ];

  const rows = new ConversationRows().build(entries, 'idle');
  const workRow = rows.find(r => r.work);
  assert.ok(workRow, 'direct bot and project memory entries fold into one WorkLine');
  assert.deepEqual(workRow.entries.map(e => e.id), ['m-bot-written', 'm-proj-undone']);
  assert.ok(rows.find(r => !r.work && r.id === 'm-glob-prop'), 'global memory proposal stays standalone');
  assert.ok(rows.find(r => !r.work && r.id === 'm-bot-prop'), 'external-channel bot memory proposal stays standalone');
  assert.ok(rows.find(r => !r.work && r.id === 'm-glob-accepted'), 'accepted global proposal stays standalone');
});

// MARK: - Bot v3 Parity Tests (tabs, webhook auth, MCP tool grants, bot_work direct approval)

test('normalizes Bot v3 and legacy 5-tab settings ids cleanly', () => {
  assert.deepEqual(BOT_SETTINGS_TABS, ['brain', 'access', 'triggers', 'system']);
  assert.equal(normalizeBotSettingsTab('brain'), 'brain');
  assert.equal(normalizeBotSettingsTab('access'), 'access');
  assert.equal(normalizeBotSettingsTab('triggers'), 'triggers');
  assert.equal(normalizeBotSettingsTab('system'), 'system');
  // Legacy 5-tab mappings
  assert.equal(normalizeBotSettingsTab('role'), 'brain');
  assert.equal(normalizeBotSettingsTab('resources'), 'access');
  assert.equal(normalizeBotSettingsTab('collab'), 'triggers');
  assert.equal(normalizeBotSettingsTab('entries'), 'triggers');
  assert.equal(normalizeBotSettingsTab('advanced'), 'system');
  // Case/whitespace tolerance and unknown fallback
  assert.equal(normalizeBotSettingsTab('  RESOURCES '), 'access');
  assert.equal(normalizeBotSettingsTab(undefined), 'brain');
  assert.equal(normalizeBotSettingsTab('unknown'), 'brain');
});

test('validates and normalizes webhook auth modes and custom header names (#4808)', () => {
  assert.deepEqual(BOT_WEBHOOK_AUTH_MODES, ['signature', 'token', 'none']);
  assert.equal(isBotWebhookAuthMode('signature'), true);
  assert.equal(isBotWebhookAuthMode('token'), true);
  assert.equal(isBotWebhookAuthMode('none'), true);
  assert.equal(isBotWebhookAuthMode('oauth'), false);

  assert.equal(cleanBotWebhookAuthHeader('  X-Webhook-Token  '), 'x-webhook-token');
  assert.equal(cleanBotWebhookAuthHeader(''), undefined);
  assert.equal(cleanBotWebhookAuthHeader('   '), undefined);
  assert.equal(cleanBotWebhookAuthHeader('X_Invalid_Underscore'), undefined);
  assert.equal(cleanBotWebhookAuthHeader('X-Bad:Header'), undefined);
  assert.equal(cleanBotWebhookAuthHeader('X-Has Space'), undefined);

  const maxLenHeader = 'X-' + 'a'.repeat(BOT_WEBHOOK_AUTH_HEADER_MAX_CHARS - 2);
  assert.equal(cleanBotWebhookAuthHeader(maxLenHeader), maxLenHeader.toLowerCase());
  assert.equal(cleanBotWebhookAuthHeader(maxLenHeader + 'b'), undefined);

  assert.equal(isValidBotWebhookAuthHeaderInput(''), true);
  assert.equal(isValidBotWebhookAuthHeaderInput('   '), true);
  assert.equal(isValidBotWebhookAuthHeaderInput('X-Api-Key-1'), true);
  assert.equal(isValidBotWebhookAuthHeaderInput('bad header'), false);
  assert.equal(isValidBotWebhookAuthHeaderInput(maxLenHeader + 'b'), false);
});

test('preserves and revokes Bot-scoped MCP tool grants across place grant edits (#4605)', () => {
  assert.equal(KETTU_ALLOW_BOT_MCP_OPTION_ID, '__kettu_allow_bot_mcp__');
  assert.equal(KETTU_ALLOW_SESSION_OPTION_ID, '__kettu_allow_session__');

  const projectGrant = { kind: 'project', hostId: null, hostName: 'Mac', path: '/repo', name: 'repo', level: 'commands' };
  const sshGrant = { kind: 'ssh', serverId: 'srv-1', name: 'prod', level: 'read' };
  const mcpA = { kind: 'mcp_tool', server: 'github', tool: 'create_issue', grantedAt: 100 };
  const mcpB = { kind: 'mcp_tool', server: 'linear', tool: 'list_issues', grantedAt: 200 };
  const existing = [projectGrant, mcpA, sshGrant, mcpB];

  assert.equal(isBotPlaceGrant(projectGrant), true);
  assert.equal(isBotPlaceGrant(sshGrant), false);
  assert.equal(isBotPlaceGrant(mcpA), false);
  assert.equal(isBotMcpToolGrant(mcpA), true);
  assert.equal(isBotMcpToolGrant(projectGrant), false);
  assert.equal(botGrantIsFullAccess(mcpA), false);
  assert.equal(botGrantId(mcpA), 'mcp_tool:github\0create_issue');
  assert.equal(botGrantKey(mcpA), 'mcp_tool:github\0create_issue-100');
  assert.equal(botGrantDisplayName(mcpA), 'github / create_issue');
  assert.deepEqual(mcpToolGrantsOf(existing), [mcpA, mcpB]);

  // Editing only place/SSH grants must preserve all existing mcp_tool grants without duplicates.
  const editedPlaces = [{ ...projectGrant, level: 'write' }];
  const preserved = preservingMcpToolGrants(editedPlaces, existing);
  assert.equal(preserved.length, 3);
  assert.equal(preserved[0].level, 'write');
  assert.deepEqual(mcpToolGrantsOf(preserved), [mcpA, mcpB]);

  // Merging new place grants must not drop mcp_tool grants.
  const merged = mergeBotGrants(existing, [{ kind: 'folder', hostId: null, path: '/docs', name: 'docs', level: 'read' }]);
  assert.deepEqual(mcpToolGrantsOf(merged), [mcpA, mcpB]);

  // Revoking one MCP tool grant leaves the other intact.
  const afterRevoke = removeBotMcpToolGrant(existing, 'github', 'create_issue');
  assert.equal(afterRevoke.length, 3);
  assert.deepEqual(mcpToolGrantsOf(afterRevoke), [mcpB]);
});

test('resolves bot_work direct approval routing, restricted fallback, and execution level (#4795, #4023)', () => {
  assert.equal(isBotWorkHostRestrictedRequest('permission'), true);
  assert.equal(isBotWorkHostRestrictedRequest('questions'), true);
  assert.equal(isBotWorkHostRestrictedRequest('plan'), true);
  assert.equal(isBotWorkHostRestrictedRequest('mcp_ask'), true);
  assert.equal(isBotWorkHostRestrictedRequest('bot_target_access'), false);

  assert.equal(shouldFallbackFromBotWorkDirectError('restricted'), true);
  assert.equal(shouldFallbackFromBotWorkDirectError('not_found'), false);
  assert.equal(shouldFallbackFromBotWorkDirectError(undefined), false);

  const req = makeRequest({
    id: 'req-1',
    botId: 'bot-dev',
    hostId: 'h1',
    targetHostId: null,
    waitingTitle: 'Review change',
    sessionId: 's-work',
    status: 'waiting_user',
    level: 'commands',
    source: { kind: 'main', sessionId: 's-chat' },
  });

  const found = findBotWorkRequest([req], 's-work');
  assert.equal(found?.id, 'req-1');
  assert.equal(resolveBotWorkExecutionLevel('claude-code', req), 'commands');
  assert.equal(resolveBotWorkExecutionLevel('claude-code', makeRequest({ level: undefined, scope: { level: 'edit', web: false } })), 'write');
  assert.equal(resolveBotWorkExecutionLevel('claude-code', undefined, [{ id: 'mode', name: 'Mode', category: 'mode', value: 'bypassPermissions', choices: [] }]), 'full');

  // Default route tries direct in-place response first with transparent fallback (#4795)
  const direct = resolveBotWorkApprovalRoute({
    isBotWorkSession: true,
    requestKind: 'permission',
    workHostId: 'h1',
    workSessionId: 's-work',
    workRequest: req,
    botHomeHostId: 'h1',
    botHomeHostOnline: true,
    botMainSessionId: 's-main',
    directRestrictedByHost: false,
  });
  assert.equal(direct.kind, 'direct');
  assert.equal(direct.targetHostId, 'h1');
  assert.equal(direct.targetSessionId, 's-work');
  assert.equal(direct.fallbackHostId, 'h1');
  assert.equal(direct.fallbackSessionId, 's-main');

  // Cross-host escalated request routes directly to the escalated session on home host
  const crossHost = resolveBotWorkApprovalRoute({
    isBotWorkSession: true,
    requestKind: 'permission',
    workHostId: 'h2',
    workSessionId: 's-work',
    workRequest: makeRequest({ ...req, targetHostId: 'h2', escalatedSessionId: 's-esc' }),
    botHomeHostId: 'h1',
    botHomeHostOnline: true,
    botMainSessionId: 's-main',
    directRestrictedByHost: false,
  });
  assert.equal(crossHost.kind, 'direct');
  assert.equal(crossHost.targetHostId, 'h1');
  assert.equal(crossHost.targetSessionId, 's-esc');

  // When an older host refuses direct approval with restricted, route shows fallback banner
  const banner = resolveBotWorkApprovalRoute({
    isBotWorkSession: true,
    requestKind: 'permission',
    workHostId: 'h1',
    workSessionId: 's-work',
    workRequest: req,
    botHomeHostId: 'h1',
    botHomeHostOnline: true,
    botMainSessionId: 's-main',
    directRestrictedByHost: true,
  });
  assert.equal(banner.kind, 'fallback_banner');
  assert.equal(banner.targetHostId, 'h1');
  assert.equal(banner.targetSessionId, 's-main');
});

test('botTodayCount leaves cancelled and repeated work out, matching the Tasks list (#1250)', () => {
  const now = new Date(2026, 11, 23, 15, 0, 0).getTime();
  const yesterday = now - 24 * 60 * 60 * 1000;

  // Desktop #1237 example: one running, one delivered, one cancelled -> 2.
  const desktopExample = [
    makeRequest({ id: 'works', status: 'running', createdAt: now - 60_000, startedAt: now - 50_000, updatedAt: now }),
    makeRequest({ id: 'done', status: 'delivered', createdAt: now - 60_000, endedAt: now, updatedAt: now }),
    makeRequest({ id: 'cancelled', status: 'cancelled', createdAt: now - 60_000, endedAt: now, updatedAt: now }),
  ];
  assert.equal(botTodayCount(buildBotTaskSections(desktopExample, now), now), 2);

  // Two delivered and one cancelled today -> Today is 2, matching the two listed below.
  const twoDoneOneCancelled = [
    makeRequest({ id: 'd1', status: 'delivered', createdAt: now - 120_000, endedAt: now - 60_000, updatedAt: now - 60_000 }),
    makeRequest({ id: 'd2', status: 'delivered', createdAt: now - 90_000, endedAt: now - 30_000, updatedAt: now - 30_000 }),
    makeRequest({ id: 'c1', status: 'cancelled', createdAt: now - 80_000, endedAt: now - 10_000, updatedAt: now - 10_000 }),
  ];
  const sections = buildBotTaskSections(twoDoneOneCancelled, now);
  assert.equal(sections.todayDone.length, 2);
  assert.equal(botTodayCount(sections, now), 2);
  assert.equal(botDoneTodayCount(twoDoneOneCancelled, now), 2);

  // Yesterday's still-running work is not counted in Today; yesterday's work delivered today is;
  // retried attempts count once; archived delivered work is out of Tasks' Today count but in doneToday.
  const mixed = [
    makeRequest({ id: 'old-running', status: 'running', createdAt: yesterday, startedAt: yesterday, updatedAt: now }),
    makeRequest({ id: 'old-done-today', status: 'delivered', createdAt: yesterday, endedAt: now - 5_000, updatedAt: now - 5_000 }),
    makeRequest({
      id: 'retry-1', taskId: 'task-retry', attempt: 1, supersededBy: 'retry-2',
      status: 'failed', createdAt: now - 40_000, endedAt: now - 35_000, updatedAt: now - 35_000,
    }),
    makeRequest({
      id: 'retry-2', taskId: 'task-retry', attempt: 2,
      status: 'delivered', createdAt: now - 30_000, endedAt: now - 20_000, updatedAt: now - 20_000,
    }),
    makeRequest({
      id: 'archived-done', status: 'delivered',
      createdAt: now - 50_000, endedAt: now - 45_000, updatedAt: now - 45_000, archivedAt: now - 1_000,
    }),
  ];
  assert.equal(botTodayCount(buildBotTaskSections(mixed, now), now), 2);
  assert.equal(botDoneTodayCount(mixed, now), 3);
});


test('resolveBotEmptyPermissionMode follows agent startMode only for unpinned personal chats', () => {
  const claudeChoices = [
    { value: 'default', name: 'Ask' },
    { value: 'acceptEdits', name: 'Accept edits' },
    { value: 'auto', name: 'Auto' },
    { value: 'bypassPermissions', name: 'Full access' },
  ];
  const claudeNoFullChoices = claudeChoices.filter((c) => c.value !== 'bypassPermissions');
  const codexChoices = [
    { value: 'read-only', name: 'Read only' },
    { value: 'workspace-write', name: 'Workspace write' },
    { value: 'agent', name: 'Agent' },
    { value: 'agent-full-access', name: 'Full access' },
  ];
  const kimiChoices = [
    { value: 'default', name: 'Default' },
    { value: 'auto', name: 'Auto' },
    { value: 'yolo', name: 'YOLO' },
  ];

  const mainChat = { id: 'main', kind: 'main', title: '', archived: false, createdAt: 1, updatedAt: 1 };
  const userChat = { id: 'u1', kind: 'user', title: '', archived: false, createdAt: 1, updatedAt: 1 };
  const pinnedChat = { id: 'u2', kind: 'user', title: '', archived: false, createdAt: 1, updatedAt: 1, level: 'write' };
  const channelDm = {
    id: 'c-dm', kind: 'channel', title: '', archived: false, createdAt: 1, updatedAt: 1,
    channel: { channelKey: 'plugin:tg:bot', chatId: 'dm-1', direct: true },
  };
  const outsideGroup = {
    id: 'c-grp', kind: 'channel', title: '', archived: false, createdAt: 1, updatedAt: 1,
    channel: { channelKey: 'plugin:tg:bot', chatId: 'grp-1' },
  };

  const unpinnedBot = makeBot({
    agentId: 'claude-code',
    chatLevel: undefined,
    channels: { 'plugin:tg:bot': { enabled: true, maxLevel: 'write' } },
  });
  const readBot = makeBot({ agentId: 'claude-code', chatLevel: 'read' });

  assert.equal(shouldBotChatInheritAgentStartMode(unpinnedBot, mainChat), true);
  assert.equal(shouldBotChatInheritAgentStartMode(unpinnedBot, userChat), true);
  assert.equal(shouldBotChatInheritAgentStartMode(unpinnedBot, undefined), true);
  assert.equal(shouldBotChatInheritAgentStartMode(readBot, mainChat), false);
  assert.equal(shouldBotChatInheritAgentStartMode(unpinnedBot, pinnedChat), false);
  assert.equal(shouldBotChatInheritAgentStartMode(unpinnedBot, channelDm), false);
  assert.equal(shouldBotChatInheritAgentStartMode(unpinnedBot, outsideGroup), false);

  // Both unset + agent startMode Full access / Ask / cross-agent alias.
  assert.equal(
    resolveBotEmptyPermissionMode('claude-code', unpinnedBot, mainChat, claudeChoices, undefined, 'bypassPermissions', 'default'),
    'bypassPermissions',
  );
  assert.equal(
    resolveBotEmptyPermissionMode('claude-code', unpinnedBot, userChat, claudeChoices, undefined, 'default', 'auto'),
    'default',
  );
  assert.equal(
    resolveBotEmptyPermissionMode('claude-code', unpinnedBot, mainChat, claudeChoices, undefined, 'full-access', 'default'),
    'bypassPermissions',
  );

  // Pinned Bot level or pinned chat level overrides startMode.
  assert.equal(
    resolveBotEmptyPermissionMode('claude-code', readBot, mainChat, claudeChoices, undefined, 'bypassPermissions', 'auto'),
    'default',
  );
  assert.equal(
    resolveBotEmptyPermissionMode('claude-code', unpinnedBot, pinnedChat, claudeChoices, undefined, 'bypassPermissions', 'default'),
    'default',
  );

  // Outside groups and channel DMs do not inherit startMode; outside groups enforce ceiling.
  assert.equal(
    resolveBotEmptyPermissionMode('claude-code', unpinnedBot, outsideGroup, claudeChoices, undefined, 'bypassPermissions', 'default'),
    'default',
  );
  assert.equal(
    resolveBotEmptyPermissionMode('claude-code', unpinnedBot, outsideGroup, claudeChoices, 'bypassPermissions', 'bypassPermissions', 'default'),
    'default',
  );
  assert.equal(
    resolveBotEmptyPermissionMode('claude-code', unpinnedBot, channelDm, claudeChoices, undefined, 'bypassPermissions', 'default'),
    'default',
  );

  // Switched agent uses that agent's startMode.
  assert.equal(
    resolveBotEmptyPermissionMode('codex', unpinnedBot, mainChat, codexChoices, undefined, 'agent-full-access', 'workspace-write'),
    'agent-full-access',
  );
  assert.equal(
    resolveBotEmptyPermissionMode('codex', unpinnedBot, mainChat, codexChoices, undefined, 'read-only', 'agent'),
    'read-only',
  );

  // Explicit composer pick wins over startMode and Bot pin.
  assert.equal(
    resolveBotEmptyPermissionMode('claude-code', readBot, mainChat, claudeChoices, 'acceptEdits', 'bypassPermissions', 'default'),
    'acceptEdits',
  );

  // Unlisted, empty, or absent startMode falls back to level mapping as before.
  assert.equal(
    resolveBotEmptyPermissionMode('claude-code', unpinnedBot, mainChat, claudeNoFullChoices, undefined, 'bypassPermissions', 'default'),
    'auto',
  );
  assert.equal(
    resolveBotEmptyPermissionMode('claude-code', unpinnedBot, mainChat, claudeChoices, undefined, 'unknown-mode', 'auto'),
    'default',
  );
  assert.equal(
    resolveBotEmptyPermissionMode('claude-code', unpinnedBot, mainChat, claudeChoices, undefined, '   ', 'auto'),
    'default',
  );
  assert.equal(
    resolveBotEmptyPermissionMode('claude-code', unpinnedBot, mainChat, claudeChoices, undefined, undefined, 'auto'),
    'default',
  );

  // Kimi preserves host-reported mode until explicitly picked.
  assert.equal(
    resolveBotEmptyPermissionMode('kimi~work', unpinnedBot, mainChat, kimiChoices, undefined, undefined, 'default'),
    'default',
  );
  assert.equal(
    resolveBotEmptyPermissionMode('kimi~work', unpinnedBot, mainChat, kimiChoices, 'auto', undefined, 'default'),
    'auto',
  );
});

test('resolveBotEmptyPermissionMode matches every row in shared bot-empty-modes.json fixture', () => {
  const fixture = JSON.parse(
    readFileSync(new URL('../../../../../src/shared/yuyu/bot-empty-modes.json', import.meta.url), 'utf8'),
  );
  assert.ok(fixture.cases.length > 150);
  for (const row of fixture.cases) {
    const bot = makeBot({
      agentId: row.agentId,
      chatLevel: row.botChatLevel ?? undefined,
      channels: row.channelMaxLevel
        ? { 'plugin:tg:bot': { enabled: true, maxLevel: row.channelMaxLevel } }
        : undefined,
    });
    const chat = row.chatKind === 'none'
      ? undefined
      : {
          id: 'c1',
          kind: row.chatKind,
          title: '',
          archived: false,
          createdAt: 1,
          updatedAt: 1,
          level: row.chatLevel ?? undefined,
          channel: row.chatKind === 'channel'
            ? {
                channelKey: 'plugin:tg:bot',
                chatId: 'chat-1',
                direct: row.channelDirect === true ? true : undefined,
              }
            : undefined,
        };
    const choices = row.choices.map((value) => ({ value, name: value }));
    const checks = [
      [undefined, row.expected],
      ['0.2.19', row.expected],
      ['0.2.17', row.olderHost ?? row.expected],
      ['0.2.18', row.olderHost ?? row.expected],
    ];
    for (const [version, want] of checks) {
      const actual = resolveBotEmptyPermissionMode(
        row.agentId,
        bot,
        chat,
        choices,
        row.explicitMode ?? undefined,
        row.startMode ?? undefined,
        row.fallbackValue,
        version,
      );
      assert.equal(actual, want, `${row.name} (host=${version ?? 'none'})`);
    }
  }
});

test('droid ceilings and non-full auto-high match host across old and 0.2.19 hosts', () => {
  assert.equal(BotPermissionMode.isFullAccess('auto-high', 'droid'), false);
  assert.equal(BotPermissionMode.isAllowed('droid', 'spec', 'read'), true);
  assert.equal(BotPermissionMode.isAllowed('droid', 'normal', 'read'), true);
  assert.equal(BotPermissionMode.isAllowed('droid', 'auto-low', 'read'), false);
  assert.equal(BotPermissionMode.isAllowed('droid', 'auto-low', 'write'), true);
  assert.equal(BotPermissionMode.isAllowed('droid', 'auto-medium', 'write'), true);
  assert.equal(BotPermissionMode.isAllowed('droid', 'auto-high', 'write'), false);
  assert.equal(BotPermissionMode.isAllowed('droid', 'auto-high', 'commands'), true);
  assert.equal(BotPermissionMode.isAllowed('droid', 'full-access', 'commands'), false);

  // Hosts before 0.2.19 do not rank droid, so only their unranked rule applies.
  for (const oldVersion of ['0.2.17', '0.2.18']) {
    assert.equal(BotPermissionMode.isAllowed('droid', 'spec', 'read', oldVersion), false, `spec@${oldVersion}`);
    assert.equal(BotPermissionMode.isAllowed('droid', 'normal', 'read', oldVersion), false, `normal@${oldVersion}`);
    assert.equal(BotPermissionMode.isAllowed('droid', 'auto-low', 'read', oldVersion), false, `auto-low@${oldVersion}`);
    assert.equal(BotPermissionMode.isAllowed('droid', 'auto-low', 'write', oldVersion), true, `auto-low-w@${oldVersion}`);
    assert.equal(BotPermissionMode.isAllowed('droid', 'auto-medium', 'write', oldVersion), true, `auto-med-w@${oldVersion}`);
    assert.equal(BotPermissionMode.isAllowed('droid', 'auto-high', 'write', oldVersion), true, `auto-high-w@${oldVersion}`);
    assert.equal(BotPermissionMode.isAllowed('droid', 'auto-high', 'commands', oldVersion), true, `auto-high-c@${oldVersion}`);
    assert.equal(BotPermissionMode.isAllowed('doubao', 'default', 'read', oldVersion), true, `doubao-def@${oldVersion}`);
    assert.equal(BotPermissionMode.isAllowed('doubao', 'plan', 'read', oldVersion), true, `doubao-plan@${oldVersion}`);
    assert.equal(BotPermissionMode.isAllowed('doubao', 'auto', 'read', oldVersion), false, `doubao-auto@${oldVersion}`);
    assert.equal(BotPermissionMode.isAllowed('grok', 'plan', 'read', oldVersion), true, `grok-plan@${oldVersion}`);
  }
  assert.equal(BotPermissionMode.isAllowed('droid', 'spec', 'read', '0.2.19'), true);
  assert.equal(BotPermissionMode.isAllowed('droid', 'normal', 'read', '0.2.19'), true);
  assert.equal(BotPermissionMode.isAllowed('droid', 'auto-low', 'read', '0.2.19'), false);
  assert.equal(BotPermissionMode.isAllowed('droid', 'auto-low', 'write', '0.2.19'), true);
  assert.equal(BotPermissionMode.isAllowed('droid', 'auto-medium', 'write', '0.2.19'), true);
  assert.equal(BotPermissionMode.isAllowed('droid', 'auto-high', 'write', '0.2.19'), false);
  assert.equal(BotPermissionMode.isAllowed('droid', 'auto-high', 'commands', '0.2.19'), true);
  assert.equal(BotPermissionMode.isAllowed('doubao', 'default', 'read', '0.2.19'), true);
  assert.equal(BotPermissionMode.isAllowed('doubao', 'plan', 'read', '0.2.19'), true);
  assert.equal(BotPermissionMode.isAllowed('doubao', 'auto', 'read', '0.2.19'), false);
  assert.equal(BotPermissionMode.isAllowed('grok', 'plan', 'read', '0.2.19'), true);
});
