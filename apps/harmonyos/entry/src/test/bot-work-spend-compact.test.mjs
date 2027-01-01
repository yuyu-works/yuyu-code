import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { all, controls, load, open, textNodes, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { openApp } from './app-store.mjs';
import * as botProtocol from '../main/ets/state/BotProtocol.ts';
import { encodeHostSettingsPatch, parseHostSettings } from '../main/ets/state/HostAdminProtocol.ts';
import { formatBotSpendLine, formatBotSpendMissingLine, todayBotSpendRange } from '../main/ets/state/BotSpendFormat.ts';
import { UsageCalendar } from '../main/ets/state/UsageCalendar.ts';
import { HostCallError, HostSessions } from '../main/ets/state/HostSessions.ts';
import * as choiceMenu from '../main/ets/state/ChoiceMenuModel.ts';
import * as botHelpers from '../main/ets/state/BotHelpers.ts';
import { botActionFailedLead, botPauseActionKey } from '../main/ets/state/BotActionFeedback.ts';
import { formatBotCount } from '../main/ets/state/BotCountText.ts';
import { friendlyErrorWords } from '../main/ets/state/ErrorWords.ts';
import { movedBotChatsText } from '../main/ets/yuyu/YuyuBotMoveText.ts';
import { personalAgentCopy } from '../main/ets/yuyu/YuyuPersonalAgentText.ts';
import * as accessText from '../main/ets/yuyu/YuyuNewBotText.ts';
import * as aboutModel from '../main/ets/yuyu/parity/YuyuBotAboutModel.ts';
import * as aboutWords from '../main/ets/yuyu/parity/YuyuBotAboutText.ts';
import * as motion from '../main/ets/theme/PopMotion.ts';
import * as place from '../main/ets/theme/PopPlace.ts';
import { BackSteps } from '../main/ets/state/BackSteps.ts';
import { partsWords } from '../main/ets/yuyu/YuyuParityText.ts';
import { homeWaitingCount } from '../main/ets/yuyu/YuyuWaitingText.ts';
import { PendingActionTracker } from '../main/ets/yuyu/YuyuPendingActions.ts';
import { pendingErrorMessage } from '../main/ets/yuyu/YuyuPendingText.ts';
import { parseRoutineList } from '../main/ets/state/RoutineProtocol.ts';
import * as hostText from '../main/ets/yuyu/YuyuHostText.ts';
import * as routineText from '../main/ets/yuyu/YuyuRoutineText.ts';
import { yuyuAppText } from '../main/ets/yuyu/YuyuAppText.ts';
import { computersWords } from '../main/ets/yuyu/parity/YuyuComputersText.ts';
import { yuyuUiCopy } from '../main/ets/yuyu/YuyuUiCopy.ts';
import * as serverCopy from '../main/ets/yuyu/YuyuServerCopy.ts';

function fakeClock(startMs = 1_750_000_000_000) {
  let current = startMs;
  const scheduled = [];
  return {
    now: () => current,
    schedule(delayMs, run) {
      const entry = { at: current + delayMs, run, cancelled: false };
      scheduled.push(entry);
      return {
        cancel() {
          entry.cancelled = true;
        },
      };
    },
    advance(ms) {
      current += ms;
      for (const entry of scheduled.slice()) {
        if (!entry.cancelled && entry.at <= current) {
          entry.cancelled = true;
          entry.run();
        }
      }
    },
    activeTimers() {
      return scheduled.filter((entry) => !entry.cancelled).length;
    },
  };
}

test('Bot.work protocol feature check, wire encoding, decoding and legacy host stripping', async () => {
  assert.equal(kit.BOT_WORK_SPEND_FEATURE, 'bot-work-spend');
  assert.equal(kit.hostHasBotWorkSpendFeature(undefined), false);
  assert.equal(kit.hostHasBotWorkSpendFeature([]), false);
  assert.equal(kit.hostHasBotWorkSpendFeature(['bytes']), false);
  assert.equal(kit.hostHasBotWorkSpendFeature(['bytes', 'bot-work-spend']), true);
  assert.equal(kit.hostHasBotWorkSpendFeature({}), false);

  const withoutWork = botProtocol.parseBotView({ id: 'b1', name: 'Helper', agentId: 'codex' }, 'h1');
  assert.equal(withoutWork?.work, undefined);

  const withWork = botProtocol.parseBotView({
    id: 'b1',
    name: 'Helper',
    agentId: 'codex',
    work: { agentId: 'claude-code', model: 'sonnet', effort: null },
  }, 'h1');
  assert.deepEqual(withWork?.work, { agentId: 'claude-code', model: 'sonnet', effort: null });

  const invalidWork = botProtocol.parseBotView({
    id: 'b1',
    name: 'Helper',
    agentId: 'codex',
    work: { agentId: '  ', model: 'sonnet', effort: 'high' },
  }, 'h1');
  assert.equal(invalidWork?.work, undefined);

  const untouched = botProtocol.encodeBotChanges({ name: 'Renamed' });
  assert.equal(Object.prototype.hasOwnProperty.call(untouched, 'work'), false);

  const setWork = botProtocol.encodeBotChanges({
    work: { agentId: 'claude-code', model: 'haiku', effort: 'low' },
  });
  assert.deepEqual(setWork, { work: { agentId: 'claude-code', model: 'haiku', effort: 'low' } });

  const resetWork = botProtocol.encodeBotChanges({ work: null });
  assert.equal(Object.prototype.hasOwnProperty.call(resetWork, 'work'), true);
  assert.equal(resetWork.work, null);

  const draftWithWork = botProtocol.encodeBotDraft({
    name: 'Helper',
    agentId: 'codex',
    work: { agentId: 'claude-code', model: null, effort: null },
  });
  assert.deepEqual(draftWithWork.work, { agentId: 'claude-code', model: null, effort: null });

  // AppStore strips work on hosts without bot-work-spend and keeps it on hosts advertising the feature.
  const app = openApp();
  app.answers['bots.create'] = {
    botChanged: botProtocol.parseBotView({ id: 'b2', name: 'Helper', agentId: 'codex' }, 'h1'),
  };
  app.answers['bots.update'] = {
    botChanged: botProtocol.parseBotView({ id: 'b1', name: 'Helper', agentId: 'codex' }, 'h1'),
  };
  app.store.connections.set('h1', { carriesBytes: true, personalAgentSupported: true, welcomeFeatures: [] });
  await app.store.updateBot('h1', 'b1', {
    name: 'Helper',
    work: { agentId: 'claude-code', model: 'haiku', effort: null },
  });
  assert.equal(Object.prototype.hasOwnProperty.call(app.calls[0].params.changes, 'work'), false);

  await app.store.createBot('h1', {
    name: 'Helper',
    agentId: 'codex',
    work: { agentId: 'claude-code', model: 'haiku', effort: null },
  });
  assert.equal(Object.prototype.hasOwnProperty.call(app.calls[1].params, 'work'), false);

  app.store.connections.set('h1', {
    carriesBytes: true,
    personalAgentSupported: true,
    welcomeFeatures: ['bot-work-spend'],
  });
  await app.store.updateBot('h1', 'b1', {
    work: { agentId: 'claude-code', model: 'haiku', effort: null },
  });
  assert.deepEqual(app.calls[2].params.changes, {
    work: { agentId: 'claude-code', model: 'haiku', effort: null },
  });

  await app.store.updateBot('h1', 'b1', { work: null });
  assert.deepEqual(app.calls[3].params.changes, { work: null });

  await app.store.createBot('h1', {
    name: 'Helper',
    agentId: 'codex',
    work: { agentId: 'claude-code', model: 'haiku', effort: null },
  });
  assert.deepEqual(app.calls[4].params.work, { agentId: 'claude-code', model: 'haiku', effort: null });
});

test('BotSettingsPage hides dispatched work without feature and supports default, set, model, effort and reset', () => {
  const botStringsMod = load('theme/BotStrings.ets', kit);
  const botV2StringsMod = load('theme/BotV2Strings.ets', kit);
  const routineStringsMod = load('theme/RoutineStrings.ets', kit);
  const { LIGHT_PALETTE } = load('theme/Palette.ets', kit);

  const { BotSettingsPage } = load('pages/BotSettingsPage.ets', {
    ...kit,
    ...botStringsMod,
    ...botV2StringsMod,
    ...routineStringsMod,
    ...accessText,
    ModelMenuItem: (_agent, words) => ({ content: words.name }),
    ...load('components/ChoiceMenu.ets', choiceMenu),
    HostCallError,
    securityLock: { mayChooseFullAccess: async () => true, isLocked: false, snapshot: () => ({ locked: false, lockCount: 0 }) },
    accountSession: { sessionGeneration: 1 },
    botActionFailedLead,
    botPauseActionKey,
    friendlyErrorWords,
    formatBotCount,
    personalAgentCopy,
    movedBotChatsText,
    botHandoffState: botHelpers.botHandoffState,
    botHasDeliveryRules: () => false,
    saveBotExportZip: async () => 'saved',
    scaledFont: (s) => s,
    MONO_FONT_FAMILY: 'mono',
    LengthMetrics: { vp: (n) => n },
    setTimeout: () => 1,
    clearTimeout: () => {},
  });

  function mount({ features = [], work = undefined, lang = 'zh-CN' }) {
    let liveBot = {
      id: 'b1', hostId: 'h1', name: 'Helper', handle: 'helper', description: '',
      agentId: 'codex', model: 'gpt-5', effort: 'high', work,
      grants: [], chats: [], targets: [], webhooks: [], handoffs: [], grantAsks: [],
      limits: kit.standardBotLimits(),
      notify: kit.standardBotNotify(),
      collab: kit.standardBotCollab(),
      createdAt: 1, updatedAt: 2,
    };
    const patches = [];
    const store = {
      textSizeIndex: 2, reduceMotion: true,
      hosts: [{ id: 'h1', name: 'Mac', connection: 'direct', signal: 'connected' }],
      bots: [liveBot], botChannels: [], botRequests: [], routines: [], sshServers: [],
      hostAgentsByHost: { h1: [{ id: 'codex', name: 'Codex' }, { id: 'claude-code', name: 'Claude Code' }] },
      agentOptionsByHost: {
        h1: [
          {
            agentId: 'claude-code',
            config: [
              { id: 'model', category: 'model', value: 'sonnet', choices: [{ value: 'sonnet', name: 'Sonnet' }, { value: 'haiku', name: 'Haiku' }] },
              { id: 'effort', category: 'thought_level', value: 'medium', choices: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }] },
            ],
          },
        ],
      },
      personalRoutingModeByHost: {},
      sshServersForHost: () => [],
      getSshVault: () => undefined,
      hostById: () => ({ id: 'h1', name: 'Mac' }),
      botById: (_h, id) => (id === liveBot.id ? liveBot : undefined),
      botsForHost: () => [liveBot],
      isHostConnected: () => true,
      isBotActionBusy: () => false,
      botAvatarUrl: () => '',
      agentNameForHost: (_h, id) => (id === 'claude-code' ? 'Claude Code' : 'Codex'),
      selectableModelChoices: (_h, id) => (id === 'claude-code'
        ? [{ value: 'sonnet', name: 'Sonnet' }, { value: 'haiku', name: 'Haiku' }]
        : []),
      modelWordsFor: (_h, _a, m) => kit.modelNameOnly(m === 'haiku' ? 'Haiku' : 'Sonnet'),
      selectableEffortOption: (_h, id, model) => {
        if (id !== 'claude-code') return undefined;
        if (model === 'haiku') return { choices: [{ value: 'low', name: 'Low' }] };
        return { choices: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }] };
      },
      formatEffortChoiceLabel: (_h, _a, _m, v) => (v === 'low' ? 'Low' : v === 'high' ? 'High' : null),
      hostWelcomeFeatures: () => features,
      hostSupportsPersonalAgent: () => false,
      isPersonalBot: () => false,
      workflowOwner: () => 'owner-1',
      hostConnectionGeneration: () => 1,
      hasCurrentBotDefaults: () => false,
      findSession: () => undefined,
      botWriteGuard: () => () => true,
      refreshAgentOptions: async () => {},
      refreshBotTargets: async () => {},
      refreshSshServers: async () => {},
      refreshRoutines: async () => {},
      listMemory: async () => [],
      botMemoryProposals: async () => [],
      botMemoryProposalsFor: () => [],
      botSpaceList: async () => kit.emptyBotSpaceList('b1'),
      runQueuedBotAction: async (_q, _k, _lead, _lang, fn) => { await fn(); return true; },
      updateBot: async (_h, _b, changes) => {
        patches.push(botProtocol.encodeBotChanges(changes));
        if (changes.work === null) liveBot = { ...liveBot, work: undefined };
        else if (changes.work !== undefined) liveBot = { ...liveBot, work: changes.work };
        return liveBot;
      },
    };
    const page = open(BotSettingsPage, {
      store, hostId: 'h1', botId: 'b1', palette: LIGHT_PALETTE, strings: { language: lang },
    });
    page.build = () => page.ModelSection();
    return {
      page,
      patches,
      setBot(next) { liveBot = next; },
      setFeatures(next) { features = next; },
    };
  }

  // Without feature: completely hidden.
  const legacy = mount({ features: [] });
  assert.equal(textOn(legacy.page).includes('派出去的活'), false);
  legacy.page.strings = { language: 'en' };
  assert.equal(textOn(legacy.page).includes('Dispatched work'), false);
  legacy.page.aboutToDisappear();

  // With feature: default is "Same as main chat", first menu item is "Same as main chat".
  const modern = mount({ features: ['bot-work-spend'], lang: 'zh-CN' });
  const zhDefault = textOn(modern.page);
  assert.ok(zhDefault.includes('派出去的活'), zhDefault);
  assert.ok(zhDefault.includes('默认跟主对话一样，想省一点可以换个便宜的'), zhDefault);
  assert.ok(zhDefault.includes('跟主对话一样'), zhDefault);
  const workItems = modern.page.workAgentMenuItems();
  assert.equal(workItems[0].label, '跟主对话一样');
  assert.equal(workItems[0].selected, true);

  // English copy matches when language switches.
  modern.page.strings = { language: 'en' };
  const enDefault = textOn(modern.page);
  assert.ok(enDefault.includes('Dispatched work'), enDefault);
  assert.ok(enDefault.includes('Same as main chat'), enDefault);
  assert.equal(modern.page.workAgentMenuItems()[0].label, 'Same as main chat');

  // Set work agent -> full BotWorkModel payload.
  const claudeItem = modern.page.workAgentMenuItems().find((item) => item.label === 'Claude Code');
  assert.ok(claudeItem);
  claudeItem.action();
  assert.deepEqual(modern.patches.at(-1), { work: { agentId: 'claude-code', model: null, effort: null } });

  // Once work agent is set, model & effort menus become available and send full BotWorkModel objects.
  textOn(modern.page);
  const effortItems = modern.page.workEffortMenuItems();
  assert.equal(effortItems[0].selected, true);
  effortItems.find((item) => item.label === 'High').action();
  assert.deepEqual(modern.patches.at(-1), { work: { agentId: 'claude-code', model: null, effort: 'high' } });

  // Pick Haiku model which drops unsupported 'high' effort.
  const workModelPress = controls(modern.page).find((c) => c.label.includes('Haiku'));
  assert.ok(workModelPress);
  workModelPress.press();
  assert.deepEqual(modern.patches.at(-1), { work: { agentId: 'claude-code', model: 'haiku', effort: null } });

  // Pick 'Low' effort on Haiku.
  modern.page.workEffortMenuItems().find((item) => item.label === 'Low').action();
  assert.deepEqual(modern.patches.at(-1), { work: { agentId: 'claude-code', model: 'haiku', effort: 'low' } });

  // Re-tapping the already-selected work agent keeps model and effort intact without sending a patch.
  const patchesBeforeRetap = modern.patches.length;
  modern.page.workAgentMenuItems().find((item) => item.label === 'Claude Code').action();
  assert.equal(modern.patches.length, patchesBeforeRetap);
  assert.deepEqual(modern.page.bot().work, { agentId: 'claude-code', model: 'haiku', effort: 'low' });

  // Reset work model to Agent default -> clears model and effort while keeping work agentId.
  const workDefaultModelPress = controls(modern.page).find((c) => c.label.includes('Agent default'));
  assert.ok(workDefaultModelPress);
  workDefaultModelPress.press();
  assert.deepEqual(modern.patches.at(-1), { work: { agentId: 'claude-code', model: null, effort: null } });

  // Restore to same as main chat -> sends work: null.
  modern.page.workAgentMenuItems()[0].action();
  assert.deepEqual(modern.patches.at(-1), { work: null });

  // Stale menu does nothing after feature disappears or target changes.
  const staleAction = modern.page.workAgentMenuItems()[1].action;
  const countBefore = modern.patches.length;
  modern.setFeatures([]);
  staleAction();
  assert.equal(modern.patches.length, countBefore);
  modern.page.aboutToDisappear();
});

test('idleSessions.compactBotMain decodes strictly, encodes alone, and toggles independently on HostGeneralSettingsPage', async () => {
  // Missing key stays undefined (never defaulted).
  const legacySettings = parseHostSettings({ idleSessions: { release: 'auto', compact: true } });
  assert.equal(legacySettings?.idleSessions?.compactBotMain, undefined);

  const falseSettings = parseHostSettings({ idleSessions: { release: 'auto', compact: false, compactBotMain: false } });
  assert.equal(falseSettings?.idleSessions?.compactBotMain, false);

  const trueSettings = parseHostSettings({ idleSessions: { release: 'auto', compact: false, compactBotMain: true } });
  assert.equal(trueSettings?.idleSessions?.compactBotMain, true);

  const badSettings = parseHostSettings({ idleSessions: { release: 'auto', compactBotMain: 'yes' } });
  assert.equal(badSettings?.idleSessions?.compactBotMain, undefined);

  // Patch carries ONLY idleSessions.compactBotMain.
  const encoded = encodeHostSettingsPatch({ idleSessions: { compactBotMain: false } });
  assert.equal(JSON.stringify(encoded), '{"idleSessions":{"compactBotMain":false}}');

  const parts = {
    ...kit,
    ...hostText,
    ...routineText,
    ...serverCopy,
    yuyuAppText,
    computersWords,
    yuyuUiCopy,
    friendlyErrorWords,
    scaledFont: (s) => s,
    MONO_FONT_FAMILY: 'mono',
    showAppToast: () => {},
    toastFailure: () => {},
  };
  Object.assign(parts, load('theme/HostAdminStrings.ets', parts));
  Object.assign(parts, load('theme/ProvidersThemesStrings.ets', parts));
  Object.assign(parts, load('theme/GitFilesStrings.ets', parts));
  Object.assign(parts, load('components/SettingChoices.ets', parts));
  let capturedSwitches = [];
  parts.HostSwitch = (props) => { capturedSwitches.push(props); };
  const { HostGeneralSettingsPage } = load('pages/HostGeneralSettingsPage.ets', parts);

  async function mountGeneral(idleSessions, language = 'zh-CN') {
    const sent = [];
    const { store } = openApp();
    const hostSettings = {
      general: { promptSuggestions: true, sessionTitles: true },
      terminal: { shellPath: '/bin/zsh' },
      git: { worktreeRoot: '' },
      idleSessions,
    };
    const client = new HostSessions('h1', 'Mac', async (raw) => {
      const { id, method, params } = JSON.parse(raw);
      if (method === 'settings.update') {
        sent.push(params.patch);
        Object.assign(hostSettings.idleSessions, params.patch.idleSessions ?? {});
      }
      client.receive({ type: 'response', id, result: structuredClone(hostSettings) });
    }, (change) => store.receiveUpdate('h1', change));
    store.clients.set('h1', client);
    store.refreshHostAgents = async () => {};
    store.fetchIdleRelease = async () => undefined;
    store.fetchHostLightAgents = async () => [];
    const page = open(HostGeneralSettingsPage, {
      store, hostId: 'h1', palette: {}, strings: { language },
    });
    await settle();
    await settle();
    return {
      page,
      sent,
      render() {
        capturedSwitches = [];
        return { text: textOn(page), switches: capturedSwitches.slice() };
      },
    };
  }

  // Absent key -> switch hidden completely.
  const withoutKey = await mountGeneral({ release: 'auto', compact: true }, 'zh-CN');
  assert.equal(withoutKey.render().text.includes('Bot 主对话闲下来先压缩'), false);
  withoutKey.page.aboutToDisappear();

  // Boolean false -> switch still shown, value false.
  const withFalse = await mountGeneral({ release: 'auto', compact: false, compactBotMain: false }, 'zh-CN');
  const falseView = withFalse.render();
  assert.ok(falseView.text.includes('Bot 主对话闲下来先压缩'), falseView.text);
  assert.ok(falseView.text.includes('Claude Code'), falseView.text);
  const botMainFalseSwitch = falseView.switches.find((s) => s.label === 'Bot 主对话闲下来先压缩');
  assert.ok(botMainFalseSwitch);
  assert.equal(botMainFalseSwitch.on, false);
  withFalse.page.aboutToDisappear();

  // Boolean true (even with compact: false) -> shown independently; turning off sends exact minimal patch.
  const withTrue = await mountGeneral({ release: 'auto', compact: false, compactBotMain: true }, 'en');
  const trueView = withTrue.render();
  assert.ok(trueView.text.includes('Compact Bot main chats while idle'), trueView.text);
  assert.ok(trueView.text.includes('Claude Code only'), trueView.text);
  const botMainSwitch = trueView.switches.find((s) => s.label === 'Compact Bot main chats while idle');
  assert.ok(botMainSwitch);
  assert.equal(botMainSwitch.on, true);
  await botMainSwitch.change(false);
  assert.equal(withTrue.sent.length, 1);
  assert.equal(JSON.stringify(withTrue.sent[0]), '{"idleSessions":{"compactBotMain":false}}');
  withTrue.page.aboutToDisappear();
});

test('bots.spend decoding, today range, multi-currency, unpriced tokens, empty hiding and missingHosts formatting', () => {
  // Local midnight [from, to) range matches UsageCalendar.
  const sampleNow = new Date(2027, 0, 1, 15, 30, 0).getTime();
  const cal = new UsageCalendar();
  const span = todayBotSpendRange(sampleNow);
  assert.equal(span.from, cal.day(sampleNow));
  assert.equal(span.to, cal.add(1, span.from));
  assert.ok(span.to > span.from && span.to - span.from <= 25 * 3_600_000);
  assert.deepEqual(botProtocol.buildBotSpendParams('bot-1', span.from, span.to), {
    botId: 'bot-1',
    from: span.from,
    to: span.to,
  });

  // Malformed payloads are rejected instead of turning into 0.
  assert.equal(botProtocol.parseBotSpend(null), undefined);
  assert.equal(botProtocol.parseBotSpend({ chat: { costs: {}, tokens: -1, unpricedTokens: 0 }, work: { costs: {}, tokens: 0, unpricedTokens: 0 }, missingHosts: [] }), undefined);
  assert.equal(botProtocol.parseBotSpend({ chat: { costs: {}, tokens: 0, unpricedTokens: 0 }, work: { costs: {}, tokens: 0, unpricedTokens: 0 }, missingHosts: 'bad' }), undefined);

  // Standard USD chat + work example.
  const usdSpend = botProtocol.parseBotSpend({
    chat: { costs: { USD: 8.1 }, tokens: 12000, unpricedTokens: 0 },
    work: { costs: { USD: 4.2 }, tokens: 6000, unpricedTokens: 0 },
    missingHosts: [],
  });
  assert.equal(formatBotSpendLine(usdSpend, 'zh-CN'), '今天 $12.30 · 对话 $8.10 · 派出去的活 $4.20');
  assert.equal(formatBotSpendLine(usdSpend, 'en'), 'Today $12.30 · Chat $8.10 · Work $4.20');

  // Multiple currencies join with ' + ', put USD first, and qualify colliding symbols.
  const multiCurrency = botProtocol.parseBotSpend({
    chat: { costs: { USD: 8.1 }, tokens: 5000, unpricedTokens: 0 },
    work: { costs: { CNY: 12.5 }, tokens: 3000, unpricedTokens: 0 },
    missingHosts: [],
  });
  assert.equal(formatBotSpendLine(multiCurrency, 'zh-CN'), '今天 $8.10 + ¥12.50 · 对话 $8.10 · 派出去的活 ¥12.50');
  const multiReverse = botProtocol.parseBotSpend({
    chat: { costs: { CNY: 12.5 }, tokens: 3000, unpricedTokens: 0 },
    work: { costs: { USD: 8.1, EUR: 2.5 }, tokens: 5000, unpricedTokens: 0 },
    missingHosts: [],
  });
  assert.equal(
    formatBotSpendLine(multiReverse, 'zh-CN'),
    '今天 $8.10 + ¥12.50 + €2.50 · 对话 ¥12.50 · 派出去的活 $8.10 + €2.50',
  );
  const colliding = botProtocol.parseBotSpend({
    chat: { costs: { CAD: 3 }, tokens: 100, unpricedTokens: 0 },
    work: { costs: { USD: 2 }, tokens: 100, unpricedTokens: 0 },
    missingHosts: [],
  });
  assert.equal(formatBotSpendLine(colliding, 'en'), 'Today US$2.00 + CA$3.00 · Chat CA$3.00 · Work US$2.00');

  // Unpriced tokens show token counts, never $0.00 or 0 yuan.
  const unpriced = botProtocol.parseBotSpend({
    chat: { costs: {}, tokens: 24500, unpricedTokens: 24500 },
    work: { costs: {}, tokens: 0, unpricedTokens: 0 },
    missingHosts: [],
  });
  const unpricedZh = formatBotSpendLine(unpriced, 'zh-CN');
  const unpricedEn = formatBotSpendLine(unpriced, 'en');
  assert.equal(unpricedZh, '今天 2.5万 token · 对话 2.5万 token');
  assert.equal(unpricedEn, 'Today 24.5K tokens · Chat 24.5K tokens');
  assert.doesNotMatch(unpricedZh, /\$0|¥0|0\s*元/);
  assert.doesNotMatch(unpricedEn, /\$0|0\.00/);

  // Priced + unpriced combined.
  const mixed = botProtocol.parseBotSpend({
    chat: { costs: { USD: 1.5 }, tokens: 5000, unpricedTokens: 1200 },
    work: { costs: {}, tokens: 0, unpricedTokens: 0 },
    missingHosts: [],
  });
  assert.equal(formatBotSpendLine(mixed, 'en'), 'Today $1.50 + 1.2K tokens · Chat $1.50 + 1.2K tokens');

  // Unused today with no missing hosts -> empty strings (hide entire block).
  const empty = botProtocol.parseBotSpend({
    chat: { costs: {}, tokens: 0, unpricedTokens: 0 },
    work: { costs: {}, tokens: 0, unpricedTokens: 0 },
    missingHosts: [],
  });
  assert.equal(formatBotSpendLine(empty, 'zh-CN'), '');
  assert.equal(formatBotSpendLine(empty, 'en'), '');
  assert.equal(formatBotSpendMissingLine(empty, 'zh-CN'), '');
  assert.equal(formatBotSpendMissingLine(empty, 'en'), '');

  // Single missing host alongside spend -> amount line has no missing text; note goes on a separate line.
  const spendWithOneMissing = botProtocol.parseBotSpend({
    chat: { costs: { USD: 8.1 }, tokens: 1000, unpricedTokens: 0 },
    work: { costs: {}, tokens: 0, unpricedTokens: 0 },
    missingHosts: ['Studio Mac'],
  });
  assert.equal(formatBotSpendLine(spendWithOneMissing, 'zh-CN'), '今天 $8.10 · 对话 $8.10');
  assert.equal(formatBotSpendLine(spendWithOneMissing, 'en'), 'Today $8.10 · Chat $8.10');
  assert.equal(formatBotSpendMissingLine(spendWithOneMissing, 'zh-CN'), 'Studio Mac 那边花的没算进来');
  assert.equal(formatBotSpendMissingLine(spendWithOneMissing, 'en'), 'Spend on Studio Mac isn\u2019t included');

  // Multiple missing hosts alongside spend -> first computer name plus total count.
  const spendWithManyMissing = botProtocol.parseBotSpend({
    chat: { costs: { USD: 8.1 }, tokens: 1000, unpricedTokens: 0 },
    work: { costs: { USD: 4.2 }, tokens: 500, unpricedTokens: 0 },
    missingHosts: ['Studio Mac', 'Build Linux', 'Mini'],
  });
  assert.equal(formatBotSpendLine(spendWithManyMissing, 'zh-CN'), '今天 $12.30 · 对话 $8.10 · 派出去的活 $4.20');
  assert.equal(formatBotSpendLine(spendWithManyMissing, 'en'), 'Today $12.30 · Chat $8.10 · Work $4.20');
  assert.equal(formatBotSpendMissingLine(spendWithManyMissing, 'zh-CN'), 'Studio Mac 等 3 台电脑那边花的没算进来');
  assert.equal(
    formatBotSpendMissingLine(spendWithManyMissing, 'en'),
    'Spend on 3 computers, including Studio Mac, isn\u2019t included',
  );

  // Missing hosts only (no amounts) -> amount line stays empty; only the missing note is shown, NEVER 0.
  const missingOnlyOne = botProtocol.parseBotSpend({
    chat: { costs: {}, tokens: 0, unpricedTokens: 0 },
    work: { costs: {}, tokens: 0, unpricedTokens: 0 },
    missingHosts: ['Studio Mac'],
  });
  assert.equal(formatBotSpendLine(missingOnlyOne, 'zh-CN'), '');
  assert.equal(formatBotSpendLine(missingOnlyOne, 'en'), '');
  assert.equal(formatBotSpendMissingLine(missingOnlyOne, 'zh-CN'), 'Studio Mac 那边花的没算进来');
  assert.equal(formatBotSpendMissingLine(missingOnlyOne, 'en'), 'Spend on Studio Mac isn\u2019t included');
  assert.doesNotMatch(formatBotSpendMissingLine(missingOnlyOne, 'zh-CN'), /0/);

  const missingOnlyMany = botProtocol.parseBotSpend({
    chat: { costs: {}, tokens: 0, unpricedTokens: 0 },
    work: { costs: {}, tokens: 0, unpricedTokens: 0 },
    missingHosts: ['Studio Mac', 'Build Linux'],
  });
  assert.equal(formatBotSpendLine(missingOnlyMany, 'zh-CN'), '');
  assert.equal(formatBotSpendLine(missingOnlyMany, 'en'), '');
  assert.equal(formatBotSpendMissingLine(missingOnlyMany, 'zh-CN'), 'Studio Mac 等 2 台电脑那边花的没算进来');
  assert.equal(
    formatBotSpendMissingLine(missingOnlyMany, 'en'),
    'Spend on 2 computers, including Studio Mac, isn\u2019t included',
  );
  assert.doesNotMatch(formatBotSpendMissingLine(missingOnlyMany, 'zh-CN'), /0/);

  // Raw host IDs resolve to computer names when known and fall back to "另一台电脑" / "another computer".
  const knownId = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';
  const unknownId = 'fedcba9876543210fedcba9876543210';
  const unknownUuid = '550e8400-e29b-41d4-a716-446655440000';
  const resolve = (raw) => kit.resolveBotSpendHostName(
    raw,
    [{ id: knownId, name: 'Studio Mac' }],
    { other: { deviceId: '00112233445566778899aabbccddeeff', name: 'Office Mini' } },
    [{ hostId: 'eh7ddx5bksrgcytl7bkai36se4', name: 'Relay Mac' }],
    [{ hostId: '11223344-5566-7788-99aa-bbccddeeff00', hostName: 'Build Linux' }],
  );
  const resolvedSpend = botProtocol.parseBotSpend({
    chat: { costs: { USD: 2 }, tokens: 100, unpricedTokens: 0 },
    work: { costs: {}, tokens: 0, unpricedTokens: 0 },
    missingHosts: [knownId],
  });
  assert.equal(formatBotSpendMissingLine(resolvedSpend, 'zh-CN', resolve), 'Studio Mac 那边花的没算进来');
  assert.equal(formatBotSpendMissingLine(resolvedSpend, 'en', resolve), 'Spend on Studio Mac isn\u2019t included');

  const resolvedRelay = botProtocol.parseBotSpend({
    chat: { costs: {}, tokens: 0, unpricedTokens: 0 },
    work: { costs: {}, tokens: 0, unpricedTokens: 0 },
    missingHosts: ['eh7ddx5bksrgcytl7bkai36se4'],
  });
  assert.equal(formatBotSpendMissingLine(resolvedRelay, 'zh-CN', resolve), 'Relay Mac 那边花的没算进来');

  const unresolvedSingle = botProtocol.parseBotSpend({
    chat: { costs: {}, tokens: 0, unpricedTokens: 0 },
    work: { costs: {}, tokens: 0, unpricedTokens: 0 },
    missingHosts: [unknownId],
  });
  assert.equal(formatBotSpendMissingLine(unresolvedSingle, 'zh-CN', resolve), '另一台电脑 那边花的没算进来');
  assert.equal(formatBotSpendMissingLine(unresolvedSingle, 'en', resolve), 'Spend on another computer isn\u2019t included');

  const unresolvedMixed = botProtocol.parseBotSpend({
    chat: { costs: {}, tokens: 0, unpricedTokens: 0 },
    work: { costs: {}, tokens: 0, unpricedTokens: 0 },
    missingHosts: [unknownId, 'Build Mac'],
  });
  assert.equal(formatBotSpendMissingLine(unresolvedMixed, 'zh-CN', resolve), 'Build Mac 等 2 台电脑那边花的没算进来');
  assert.equal(
    formatBotSpendMissingLine(unresolvedMixed, 'en', resolve),
    'Spend on 2 computers, including Build Mac, isn\u2019t included',
  );

  const unresolvedTwo = botProtocol.parseBotSpend({
    chat: { costs: {}, tokens: 0, unpricedTokens: 0 },
    work: { costs: {}, tokens: 0, unpricedTokens: 0 },
    missingHosts: [unknownId, unknownUuid],
  });
  assert.equal(formatBotSpendMissingLine(unresolvedTwo, 'zh-CN', resolve), '另一台电脑 等 2 台电脑那边花的没算进来');
  assert.equal(
    formatBotSpendMissingLine(unresolvedTwo, 'en', resolve),
    'Spend on 2 computers, including another computer, isn\u2019t included',
  );
});

test('BotSpendPoller enforces feature gate, 1-minute cadence, failure retention, target isolation and stop on close', async () => {
  const clock = fakeClock(new Date(2027, 0, 1, 10, 0, 0).getTime());
  let connected = { h1: true, h2: true };
  let supported = { h1: false, h2: true };
  let foreground = true;
  let accountGen = 1;
  const calls = [];
  const emitted = [];
  let nextReply = async () => undefined;

  const poller = new kit.BotSpendPoller({
    isConnected: (id) => connected[id] === true,
    supportsSpend: (id) => supported[id] === true,
    inForeground: () => foreground,
    scopeKey: () => String(accountGen),
    daySpan: (nowMs) => todayBotSpendRange(nowMs),
    fetchSpend: async (hostId, botId, from, to, onCancel, valid) => {
      calls.push({ hostId, botId, from, to });
      return nextReply({ hostId, botId, from, to, onCancel, valid });
    },
    onSpendChange: (spend) => emitted.push(spend),
  }, clock, 60_000);

  // Older host without capability sends zero requests.
  poller.start('h1', 'b1');
  await settle();
  assert.equal(calls.length, 0);
  assert.equal(poller.current(), undefined);

  // Supported host fetches immediately once.
  const firstSpend = botProtocol.parseBotSpend({
    chat: { costs: { USD: 5 }, tokens: 1000, unpricedTokens: 0 },
    work: { costs: { USD: 2 }, tokens: 500, unpricedTokens: 0 },
    missingHosts: [],
  });
  nextReply = async () => firstSpend;
  poller.start('h2', 'b1');
  await settle();
  assert.equal(calls.length, 1);
  assert.deepEqual(poller.current(), firstSpend);

  // Does not poll again before 60s.
  clock.advance(59_000);
  await settle();
  assert.equal(calls.length, 1);

  // At 60s, fails transiently -> keeps last reading without throwing.
  nextReply = async () => { throw new Error('network down'); };
  clock.advance(1_000);
  await settle();
  assert.equal(calls.length, 2);
  assert.deepEqual(poller.current(), firstSpend);

  // Disconnect on same target keeps previous reading and pauses timer.
  connected.h2 = false;
  poller.onConnectionChange();
  assert.deepEqual(poller.current(), firstSpend);
  assert.equal(clock.activeTimers(), 0);

  // Reconnect while still supported resumes without leaking another bot's value.
  connected.h2 = true;
  const secondSpend = botProtocol.parseBotSpend({
    chat: { costs: { USD: 6 }, tokens: 1200, unpricedTokens: 0 },
    work: { costs: { USD: 2 }, tokens: 500, unpricedTokens: 0 },
    missingHosts: [],
  });
  nextReply = async () => secondSpend;
  poller.onConnectionChange();
  clock.advance(60_000);
  await settle();
  assert.deepEqual(poller.current(), secondSpend);

  // Background skips polling without spinning.
  foreground = false;
  const callsBeforeBg = calls.length;
  clock.advance(60_000);
  await settle();
  assert.equal(calls.length, callsBeforeBg);
  assert.equal(clock.activeTimers(), 1);
  foreground = true;

  // Switching Bot immediately clears spend and drops late replies from the old Bot.
  const slowOld = Promise.withResolvers();
  let cancelledOld = false;
  nextReply = ({ onCancel }) => {
    onCancel(() => { cancelledOld = true; });
    return slowOld.promise;
  };
  clock.advance(60_000);
  await settle();
  nextReply = async () => botProtocol.parseBotSpend({
    chat: { costs: { USD: 1 }, tokens: 200, unpricedTokens: 0 },
    work: { costs: {}, tokens: 0, unpricedTokens: 0 },
    missingHosts: [],
  });
  poller.start('h2', 'b2');
  assert.equal(cancelledOld, true);
  assert.equal(emitted.at(-1), undefined);
  await settle();
  assert.equal(poller.current()?.chat.costs[0].amount, 1);

  // Late response for b1 must not overwrite b2.
  slowOld.resolve(firstSpend);
  await settle();
  assert.equal(poller.current()?.chat.costs[0].amount, 1);

  // Account switch clears immediately.
  accountGen += 1;
  poller.onConnectionChange();
  assert.equal(emitted.includes(undefined), true);
  await settle();

  // Reconnecting to an older host clears spend immediately.
  supported.h2 = false;
  poller.onConnectionChange();
  assert.equal(poller.current(), undefined);

  // Stop cancels timer and stops all future polling.
  supported.h2 = true;
  poller.start('h2', 'b2');
  await settle();
  const callsBeforeStop = calls.length;
  poller.stop();
  assert.equal(clock.activeTimers(), 0);
  clock.advance(180_000);
  await settle();
  assert.equal(calls.length, callsBeforeStop);
});

test('BotSpendPoller clears yesterday spend across midnight when the first fetch fails or disconnects', async () => {
  const beforeMidnight = new Date(2027, 0, 1, 23, 59, 30).getTime();
  const clock = fakeClock(beforeMidnight);
  let connected = true;
  const calls = [];
  const emitted = [];
  const yesterdaySpend = botProtocol.parseBotSpend({
    chat: { costs: { USD: 8.1 }, tokens: 1000, unpricedTokens: 0 },
    work: { costs: {}, tokens: 0, unpricedTokens: 0 },
    missingHosts: [],
  });
  let nextReply = async () => yesterdaySpend;

  const poller = new kit.BotSpendPoller({
    isConnected: () => connected,
    supportsSpend: () => true,
    inForeground: () => true,
    scopeKey: () => '1',
    daySpan: (nowMs) => todayBotSpendRange(nowMs),
    fetchSpend: async (hostId, botId, from, to) => {
      calls.push({ hostId, botId, from, to });
      return nextReply();
    },
    onSpendChange: (spend) => emitted.push(spend),
  }, clock, 60_000);

  poller.start('h1', 'b1');
  await settle();
  assert.deepEqual(poller.current(), yesterdaySpend);

  // Cross midnight to 00:00:30 and fail the first fetch -> yesterday's spend MUST be cleared.
  nextReply = async () => { throw new Error('network down'); };
  clock.advance(60_000);
  await settle();
  assert.equal(calls.length, 2);
  assert.equal(poller.current(), undefined);
  assert.equal(emitted.at(-1), undefined);

  // Once the new day's fetch succeeds, show the new day's spend.
  const todaySpend = botProtocol.parseBotSpend({
    chat: { costs: { USD: 1.25 }, tokens: 200, unpricedTokens: 0 },
    work: { costs: {}, tokens: 0, unpricedTokens: 0 },
    missingHosts: [],
  });
  nextReply = async () => todaySpend;
  clock.advance(60_000);
  await settle();
  assert.deepEqual(poller.current(), todaySpend);
  poller.stop();

  // Offline across midnight: onConnectionChange clears yesterday's spend instead of keeping it.
  const offlineClock = fakeClock(beforeMidnight);
  let online = true;
  const offlinePoller = new kit.BotSpendPoller({
    isConnected: () => online,
    supportsSpend: () => true,
    inForeground: () => true,
    scopeKey: () => '1',
    daySpan: (nowMs) => todayBotSpendRange(nowMs),
    fetchSpend: async () => yesterdaySpend,
    onSpendChange: () => {},
  }, offlineClock, 60_000);
  offlinePoller.start('h1', 'b1');
  await settle();
  assert.deepEqual(offlinePoller.current(), yesterdaySpend);
  online = false;
  offlineClock.advance(40_000); // 00:00:10 on Day 2
  offlinePoller.onConnectionChange();
  assert.equal(offlinePoller.current(), undefined);
  offlinePoller.stop();
});

test('Returning from background refreshes Bot spend immediately without waiting 60s when still connected', async (t) => {
  // 1. AppStore notifies foreground listeners on state transitions.
  const app = openApp(new Map(), {
    relayRegions: { companyRelays: undefined, registerOwnRelays() {} },
  });
  app.store.refreshDevices = async () => {};
  app.store.connections.set('h1', { carriesBytes: true, personalAgentSupported: true, setForeground() {} });
  const seenForeground = [];
  const stopFg = app.store.onForegroundChange((fg) => seenForeground.push(fg));
  app.store.setForeground(true); // already foreground -> no duplicate event
  app.store.setForeground(false);
  app.store.setForeground(false); // duplicate -> ignored
  app.store.setForeground(true);
  stopFg();
  app.store.setForeground(false);
  assert.deepEqual(seenForeground, [false, true]);

  // 2. BotSpendPoller fetches immediately on foreground return (< 60s elapsed, connection uninterrupted).
  const clock = fakeClock(new Date(2027, 0, 2, 10, 0, 0).getTime());
  let foreground = true;
  const pollCalls = [];
  let amount = 3;
  const poller = new kit.BotSpendPoller({
    isConnected: () => true,
    supportsSpend: () => true,
    inForeground: () => foreground,
    scopeKey: () => '1',
    daySpan: (nowMs) => todayBotSpendRange(nowMs),
    fetchSpend: async () => {
      pollCalls.push(clock.now());
      return botProtocol.parseBotSpend({
        chat: { costs: { USD: amount }, tokens: 100, unpricedTokens: 0 },
        work: { costs: {}, tokens: 0, unpricedTokens: 0 },
        missingHosts: [],
      });
    },
    onSpendChange: () => {},
  }, clock, 60_000);
  t.after(() => poller.stop());

  poller.start('h1', 'b1');
  await settle();
  assert.equal(pollCalls.length, 1);
  assert.equal(poller.current()?.chat.costs[0].amount, 3);

  foreground = false;
  poller.onForegroundChange(false);
  assert.equal(clock.activeTimers(), 0);
  clock.advance(5_000); // only 5s elapsed, well under 60s

  amount = 7.5;
  foreground = true;
  poller.onForegroundChange(true);
  await settle();
  assert.equal(pollCalls.length, 2);
  assert.equal(poller.current()?.chat.costs[0].amount, 7.5);

  // 3. YuyuBotAboutRoute refreshes immediately when returning to foreground while still connected.
  const accountSession = { sessionGeneration: 1 };
  const fgListeners = new Set();
  const connListeners = new Set();
  const eventListeners = new Set();
  const listen = (group) => (fn) => { group.add(fn); return () => group.delete(fn); };
  let spendValue = 4.5;
  let spendCount = 0;
  let childProps;
  const bot = botProtocol.parseBotView({ id: 'bot', name: 'Maple', handle: 'maps' }, 'a');
  const store = {
    hosts: [{ id: 'a', name: 'Desk' }],
    bots: [bot],
    routines: [],
    routinesLoadedByHost: { a: true },
    routinesErrorByHost: {},
    inForeground: true,
    botById: () => bot,
    isHostConnected: () => true,
    hostConnectionGeneration: () => 1,
    hostWelcomeFeatures: () => ['bot-work-spend'],
    showToast: () => {},
    onHostConnectionChange: listen(connListeners),
    onHostEvent: listen(eventListeners),
    onForegroundChange: listen(fgListeners),
    async requestHost(_h, method) {
      if (method === 'bots.spend') {
        spendCount += 1;
        return {
          chat: { costs: { USD: spendValue }, tokens: 100, unpricedTokens: 0 },
          work: { costs: {}, tokens: 0, unpricedTokens: 0 },
          missingHosts: [],
        };
      }
      if (method === 'bots.memoryProposals') return [];
      if (method === 'bots.spaceList') return { botId: 'bot', notes: [], inbox: [], temp: [], totalBytes: 0 };
      return null;
    },
  };
  const actionParts = {
    PendingActionTracker, pendingErrorMessage,
    ...load('theme/Strings.ets'), ...load('theme/BotStrings.ets'), ...load('theme/BotV2Strings.ets'),
  };
  const { YuyuBotAboutRoute } = load('yuyu/parity/YuyuBotAboutRoute.ets', {
    ...load('yuyu/parity/YuyuBotAboutActions.ets', actionParts),
    ...botProtocol,
    ...aboutModel,
    parseRoutineList,
    accountSession,
    initialAccountState: () => ({}),
    YuyuBotAboutPage: (props) => { childProps = props; },
  });
  const route = open(YuyuBotAboutRoute, { store, hostId: 'a', botId: 'bot', palette: {} });
  t.after(() => route.aboutToDisappear());
  textOn(route);
  await settle();
  await settle();
  textOn(route);
  assert.equal(spendCount, 1);
  assert.equal(childProps.spend?.chat.costs[0].amount, 4.5);

  // Go background then return foreground without dropping connection -> immediate refresh.
  store.inForeground = false;
  fgListeners.forEach((fn) => fn(false));
  spendValue = 9.25;
  store.inForeground = true;
  fgListeners.forEach((fn) => fn(true));
  await settle();
  textOn(route);
  assert.equal(spendCount, 2);
  assert.equal(childProps.spend?.chat.costs[0].amount, 9.25);
});

test('YuyuBotAboutRoute and YuyuBotAboutPage gate bots.spend on capability, isolate targets and wrap without truncation', async (t) => {
  const accountSession = { sessionGeneration: 1 };
  const requests = [];
  const events = new Set();
  const connections = new Set();
  const listen = (group) => (fn) => { group.add(fn); return () => group.delete(fn); };
  let featuresByHost = { a: ['bot-work-spend'], old: [] };
  let spendReplyByKey = {
    'a/bot': {
      chat: { costs: { USD: 8.1 }, tokens: 12000, unpricedTokens: 0 },
      work: { costs: { USD: 4.2 }, tokens: 6000, unpricedTokens: 0 },
      missingHosts: ['Build Mac'],
    },
  };
  let childProps;
  const botA = botProtocol.parseBotView({ id: 'bot', name: 'Maple', handle: 'maps', roleMarkdown: 'Plan routes.' }, 'a');
  const botOld = botProtocol.parseBotView({ id: 'bot', name: 'OldBot', handle: 'old', roleMarkdown: 'Legacy.' }, 'old');
  const store = {
    hosts: [{ id: 'a', name: 'Desk' }, { id: 'old', name: 'OldMac' }],
    bots: [botA, botOld],
    routines: [],
    routinesLoadedByHost: { a: true, old: true },
    routinesErrorByHost: {},
    inForeground: true,
    botById: (h, id) => store.bots.find((b) => b.hostId === h && b.id === id),
    isHostConnected: () => true,
    hostConnectionGeneration: () => 1,
    hostWelcomeFeatures: (h) => featuresByHost[h] ?? [],
    showToast: () => {},
    onHostConnectionChange: listen(connections),
    onHostEvent: listen(events),
    async requestHost(h, method, params) {
      requests.push([h, method, params]);
      if (method === 'bots.spend') {
        const reply = spendReplyByKey[`${h}/${params.botId}`];
        if (reply instanceof Promise) return reply;
        return reply;
      }
      if (method === 'bots.memoryProposals') return [];
      if (method === 'bots.spaceList') return { botId: params.botId, notes: [], inbox: [], temp: [], totalBytes: 0 };
      return null;
    },
  };

  const actionParts = {
    PendingActionTracker, pendingErrorMessage,
    ...load('theme/Strings.ets'), ...load('theme/BotStrings.ets'), ...load('theme/BotV2Strings.ets'),
  };
  const { YuyuBotAboutRoute } = load('yuyu/parity/YuyuBotAboutRoute.ets', {
    ...load('yuyu/parity/YuyuBotAboutActions.ets', actionParts),
    ...botProtocol,
    ...aboutModel,
    parseRoutineList,
    accountSession,
    initialAccountState: () => ({}),
    YuyuBotAboutPage: (props) => { childProps = props; },
  });

  const route = open(YuyuBotAboutRoute, { store, hostId: 'old', botId: 'bot', palette: {} });
  t.after(() => route.aboutToDisappear());
  textOn(route);
  await settle();
  assert.equal(requests.some(([, m]) => m === 'bots.spend'), false);
  assert.equal(childProps.spend, undefined);

  // Switch to capable host -> calls bots.spend and passes spend to YuyuBotAboutPage.
  route.hostId = 'a';
  textOn(route);
  await settle();
  await settle();
  textOn(route);
  const spendCall = requests.find(([, m]) => m === 'bots.spend');
  assert.ok(spendCall);
  assert.equal(spendCall[0], 'a');
  assert.equal(spendCall[2].botId, 'bot');
  assert.ok(spendCall[2].to > spendCall[2].from);
  assert.ok(childProps.spend);

  // Render YuyuBotAboutPage in Chinese & English and verify spend text wraps without maxLines truncation.
  const pageScope = {
    ...kit, ...aboutModel, ...aboutWords, ...motion, ...place, partsWords, personalAgentCopy, homeWaitingCount,
    backSteps: new BackSteps(),
    scaledFont: (n) => n,
    ...load('theme/Metrics.ets', { LengthMetrics: { vp: (n) => n } }),
  };
  for (const rel of ['theme/Strings', 'theme/BotStrings', 'theme/BotV2Strings', 'theme/ProjectStrings', 'components/BotBadges', 'components/PopMenu']) {
    Object.assign(pageScope, load(rel + '.ets', pageScope));
  }
  const { LIGHT_PALETTE } = load('theme/Palette.ets', pageScope);
  const { YuyuBotAboutPage } = load('yuyu/parity/YuyuBotAboutPage.ets', pageScope);
  const aboutPage = open(YuyuBotAboutPage, {
    store: {
      ...store,
      channelsForHost: () => [],
      isPersonalBot: () => false,
      botAvatarUrl: () => '',
      botPageWaitingCount: () => 0,
      botPageActiveCount: () => 0,
      formatModelChoiceLabel: () => 'Claude',
      formatEffortChoiceLabel: () => null,
      botMemoryProposalsFor: () => [],
      requestsForBot: () => [],
      botHandoffTasks: () => ({ needsYou: [], running: [], queued: [], waitingHost: [], todayDone: [] }),
    },
    hostId: 'a',
    botId: 'bot',
    readings: [{ hostId: 'a', botId: 'bot', phase: 'ready' }],
    spend: childProps.spend,
    palette: LIGHT_PALETTE,
    language: 'zh-CN',
  });
  // Single missing host + spend: two separate wrapping lines (amount line + smaller secondary note).
  const zhNodes = textNodes(aboutPage);
  const spendNode = zhNodes.find((n) => n.text === '今天 $12.30 · 对话 $8.10 · 派出去的活 $4.20');
  const missingNode = zhNodes.find((n) => n.text === 'Build Mac 那边花的没算进来');
  assert.ok(spendNode, textOn(aboutPage));
  assert.ok(missingNode, textOn(aboutPage));
  assert.equal(spendNode.set.maxLines, undefined);
  assert.equal(spendNode.set.textOverflow, undefined);
  assert.equal(missingNode.set.maxLines, undefined);
  assert.equal(missingNode.set.textOverflow, undefined);
  assert.equal(missingNode.set.fontColor[0], LIGHT_PALETTE.ink3);
  assert.ok(missingNode.set.fontSize[0] < spendNode.set.fontSize[0]);

  aboutPage.language = 'en';
  const enNodes = textNodes(aboutPage);
  assert.ok(enNodes.some((n) => n.text === 'Today $12.30 · Chat $8.10 · Work $4.20'), textOn(aboutPage));
  assert.ok(enNodes.some((n) => n.text === 'Spend on Build Mac isn\u2019t included'), textOn(aboutPage));

  // Multiple missing hosts + spend.
  aboutPage.spend = botProtocol.parseBotSpend({
    chat: { costs: { USD: 8.1 }, tokens: 12000, unpricedTokens: 0 },
    work: { costs: { USD: 4.2 }, tokens: 6000, unpricedTokens: 0 },
    missingHosts: ['Build Mac', 'Office PC'],
  });
  aboutPage.language = 'zh-CN';
  assert.ok(textNodes(aboutPage).some((n) => n.text === 'Build Mac 等 2 台电脑那边花的没算进来'), textOn(aboutPage));
  aboutPage.language = 'en';
  assert.ok(
    textNodes(aboutPage).some((n) => n.text === 'Spend on 2 computers, including Build Mac, isn\u2019t included'),
    textOn(aboutPage),
  );

  // Missing hosts only (no amounts): only the small note renders directly under role, with no amount line.
  aboutPage.spend = botProtocol.parseBotSpend({
    chat: { costs: {}, tokens: 0, unpricedTokens: 0 },
    work: { costs: {}, tokens: 0, unpricedTokens: 0 },
    missingHosts: ['Build Mac'],
  });
  aboutPage.language = 'zh-CN';
  assert.equal(aboutPage.spendLine(), '');
  const zhMissingTexts = textNodes(aboutPage).map((n) => n.text);
  assert.equal(zhMissingTexts[zhMissingTexts.indexOf('Plan routes.') + 1], 'Build Mac 那边花的没算进来');
  assert.equal(zhMissingTexts.some((t) => t.includes('今天 $') || t.includes('对话 ')), false);

  aboutPage.language = 'en';
  assert.equal(aboutPage.spendLine(), '');
  const enMissingTexts = textNodes(aboutPage).map((n) => n.text);
  assert.equal(enMissingTexts[enMissingTexts.indexOf('Plan routes.') + 1], 'Spend on Build Mac isn\u2019t included');
  assert.equal(enMissingTexts.some((t) => t.includes('Today $') || t.includes('Chat ')), false);

  aboutPage.spend = botProtocol.parseBotSpend({
    chat: { costs: {}, tokens: 0, unpricedTokens: 0 },
    work: { costs: {}, tokens: 0, unpricedTokens: 0 },
    missingHosts: ['Build Mac', 'Office PC'],
  });
  aboutPage.language = 'zh-CN';
  assert.equal(aboutPage.spendLine(), '');
  const zhManyMissingOnly = textNodes(aboutPage).map((n) => n.text);
  assert.equal(zhManyMissingOnly[zhManyMissingOnly.indexOf('Plan routes.') + 1], 'Build Mac 等 2 台电脑那边花的没算进来');
  aboutPage.language = 'en';
  const enManyMissingOnly = textNodes(aboutPage).map((n) => n.text);
  assert.equal(
    enManyMissingOnly[enManyMissingOnly.indexOf('Plan routes.') + 1],
    'Spend on 2 computers, including Build Mac, isn\u2019t included',
  );

  // Raw host ID in missingHosts resolves via store hosts/targets or falls back to "另一台电脑" / "another computer".
  aboutPage.store.botTargetsByHost = {
    a: [{ hostId: 'a1b2c3d4e5f60718293a4b5c6d7e8f90', name: 'Studio Mac', platform: 'darwin', online: false, isSelf: false, projects: [], agents: [] }],
  };
  aboutPage.spend = botProtocol.parseBotSpend({
    chat: { costs: {}, tokens: 0, unpricedTokens: 0 },
    work: { costs: {}, tokens: 0, unpricedTokens: 0 },
    missingHosts: ['a1b2c3d4e5f60718293a4b5c6d7e8f90'],
  });
  aboutPage.language = 'zh-CN';
  assert.ok(textNodes(aboutPage).some((n) => n.text === 'Studio Mac 那边花的没算进来'), textOn(aboutPage));

  aboutPage.spend = botProtocol.parseBotSpend({
    chat: { costs: {}, tokens: 0, unpricedTokens: 0 },
    work: { costs: {}, tokens: 0, unpricedTokens: 0 },
    missingHosts: ['fedcba9876543210fedcba9876543210'],
  });
  assert.ok(textNodes(aboutPage).some((n) => n.text === '另一台电脑 那边花的没算进来'), textOn(aboutPage));
  aboutPage.language = 'en';
  assert.ok(textNodes(aboutPage).some((n) => n.text === 'Spend on another computer isn\u2019t included'), textOn(aboutPage));

  // Switching back to old host immediately clears spend.
  route.hostId = 'old';
  textOn(route);
  await settle();
  textOn(route);
  assert.equal(childProps.spend, undefined);
});

test('BotPage and BotAVProfileHeader show daily spend under header without truncation and hide on legacy hosts', async (t) => {
  const scope = {
    ...kit,
    ...load('theme/BotV2Strings.ets', kit),
    ...load('theme/BotStrings.ets', kit),
    ...load('theme/SessionStrings.ets', kit),
    ...load('theme/PinStrings.ets', kit),
    ...load('theme/HostAdminStrings.ets', kit),
    prioritizeBotChats: (list) => list,
    formatBotCount,
    formatBotSpendLine,
    formatBotSpendMissingLine,
    todayBotSpendRange,
    yuyuUiCopy,
    scaledFont: (n) => n,
    MONO_FONT_FAMILY: 'mono',
    accountSession: { sessionGeneration: 1 },
    securityLock: { snapshot: () => ({ locked: false }), isLocked: false },
    PendingActionTracker: class {
      dispose() {}
      isGroupPending() { return false; }
      isShowingSpinner() { return false; }
    },
  };
  Object.assign(scope, load('components/BotBadges.ets', scope));
  const { BotAVProfileHeader } = load('components/BotAVComponents.ets', scope);
  scope.BotAVProfileHeader = BotAVProfileHeader;
  const { BotPage } = load('pages/BotPage.ets', scope);
  const { LIGHT_PALETTE } = load('theme/Palette.ets', scope);

  const bot = botProtocol.parseBotView({ id: 'b1', name: 'Fox', handle: 'fox', roleMarkdown: 'Ship fixes.' }, 'h1');
  const spendCalls = [];
  let features = [];
  const store = {
    textSizeIndex: 2,
    reduceMotion: true,
    inForeground: true,
    hosts: [{ id: 'h1', name: 'Mac' }],
    bots: [bot],
    botChannels: [],
    botById: (_h, id) => (id === 'b1' ? bot : undefined),
    hostById: () => ({ id: 'h1', name: 'Mac' }),
    isHostConnected: () => true,
    isHostSlow: () => false,
    hostWelcomeFeatures: () => features,
    hostConnectionGeneration: () => 1,
    hasCurrentBotList: () => true,
    homeListReads: {},
    botAppear: () => {},
    botDisappear: () => {},
    botAvatarUrl: () => '',
    botPageWaitingCount: () => 0,
    botPageActiveCount: () => 0,
    botMemoryProposalsFor: () => [],
    refreshAgentOptions: async () => {},
    memoryOverview: async () => null,
    listMemory: async () => [],
    botMemoryProposals: async () => [],
    botSpaceList: async () => kit.emptyBotSpaceList('b1'),
    findSession: () => undefined,
    formatModelChoiceLabel: () => 'Sonnet',
    agentNameForHost: () => 'Claude Code',
    modelWordsFor: () => kit.modelNameOnly('Sonnet'),
    isBotActionBusy: () => false,
    onHostConnectionChange: () => () => {},
    async fetchBotSpend(hostId, botId, from, to) {
      spendCalls.push({ hostId, botId, from, to });
      return botProtocol.parseBotSpend({
        chat: { costs: { USD: 8.1 }, tokens: 1000, unpricedTokens: 0 },
        work: { costs: { USD: 4.2 }, tokens: 500, unpricedTokens: 0 },
        missingHosts: [],
      });
    },
  };

  // Legacy host: no bots.spend call, no spend text.
  const page = open(BotPage, {
    store, hostId: 'h1', botId: 'b1', palette: LIGHT_PALETTE, strings: { language: 'zh-CN' },
  });
  t.after(() => page.aboutToDisappear());
  await settle();
  assert.equal(spendCalls.length, 0);
  assert.equal(textOn(page).includes('今天 $12.30'), false);

  // Capable host: fetches once and renders spend text in BotAVProfileHeader without maxLines truncation.
  features = ['bot-work-spend'];
  page.syncSpendPolling();
  await settle();
  assert.equal(spendCalls.length, 1);
  const rendered = textOn(page);
  assert.ok(rendered.includes('今天 $12.30 · 对话 $8.10 · 派出去的活 $4.20'), rendered);
  const node = textNodes(page).find((n) => n.text === '今天 $12.30 · 对话 $8.10 · 派出去的活 $4.20');
  assert.ok(node);
  assert.equal(node.set.maxLines, undefined);
  assert.equal(node.set.textOverflow, undefined);

  // Single missing host + spend -> separate small wrapping note below amounts.
  page.botSpend = botProtocol.parseBotSpend({
    chat: { costs: { USD: 8.1 }, tokens: 1000, unpricedTokens: 0 },
    work: { costs: { USD: 4.2 }, tokens: 500, unpricedTokens: 0 },
    missingHosts: ['Build Mac'],
  });
  const withOneNodes = textNodes(page);
  const amountOne = withOneNodes.find((n) => n.text === '今天 $12.30 · 对话 $8.10 · 派出去的活 $4.20');
  const noteOne = withOneNodes.find((n) => n.text === 'Build Mac 那边花的没算进来');
  assert.ok(amountOne);
  assert.ok(noteOne);
  assert.equal(noteOne.set.maxLines, undefined);
  assert.equal(noteOne.set.textOverflow, undefined);
  assert.equal(noteOne.set.fontColor[0], LIGHT_PALETTE.ink3);
  assert.ok(noteOne.set.fontSize[0] < amountOne.set.fontSize[0]);

  // Multiple missing hosts + spend (en).
  page.strings = { language: 'en' };
  page.botSpend = botProtocol.parseBotSpend({
    chat: { costs: { USD: 8.1 }, tokens: 1000, unpricedTokens: 0 },
    work: { costs: { USD: 4.2 }, tokens: 500, unpricedTokens: 0 },
    missingHosts: ['Build Mac', 'Office PC'],
  });
  const withManyEn = textNodes(page);
  assert.ok(withManyEn.some((n) => n.text === 'Today $12.30 · Chat $8.10 · Work $4.20'));
  assert.ok(withManyEn.some((n) => n.text === 'Spend on 2 computers, including Build Mac, isn\u2019t included'));

  // Missing hosts only without amounts -> renders only the small missing note line.
  page.strings = { language: 'zh-CN' };
  page.botSpend = botProtocol.parseBotSpend({
    chat: { costs: {}, tokens: 0, unpricedTokens: 0 },
    work: { costs: {}, tokens: 0, unpricedTokens: 0 },
    missingHosts: ['Build Mac', 'Office PC'],
  });
  const missingOnlyNodes = textNodes(page);
  assert.equal(missingOnlyNodes.some((n) => n.text.startsWith('今天 ')), false);
  assert.ok(missingOnlyNodes.some((n) => n.text === 'Build Mac 等 2 台电脑那边花的没算进来'));

  // Leaving page stops polling cleanly.
  page.aboutToDisappear();
});
