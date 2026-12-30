import assert from 'node:assert/strict';
import test from 'node:test';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { all, load, open, textNodes, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { botActionFailedLead, botPauseActionKey } from '../main/ets/state/BotActionFeedback.ts';
import { friendlyErrorWords } from '../main/ets/state/ErrorWords.ts';
import * as botHelpers from '../main/ets/state/BotHelpers.ts';
import { parseBotChannelView } from '../main/ets/state/BotProtocol.ts';
import { formatBotCount } from '../main/ets/state/BotCountText.ts';
import { personalAgentCopy } from '../main/ets/yuyu/YuyuPersonalAgentText.ts';
import { movedBotChatsText } from '../main/ets/yuyu/YuyuBotMoveText.ts';
import { HostCallError } from '../main/ets/state/HostSessions.ts';
import * as accessText from '../main/ets/yuyu/YuyuNewBotText.ts';

const palette = {
  app: '#fff', desk: '#fafafa', card: '#fff', raised: '#fff', subtle: '#f5f5f5',
  ink: '#111', ink2: '#444', ink3: '#777', faint: '#999',
  line: '#ccc', lineSubtle: '#ddd', lineStrong: '#aaa',
  primaryBg: '#111', primaryInk: '#fff', control: '#2563eb', controlTint: '#eff6ff',
  success: '#15803d', successTint: '#ecfdf5', warning: '#b45309', warningTint: '#fef3c7',
  danger: '#c00', dangerStrong: '#a00', dangerTint: '#fee', dangerBorder: '#faa',
  info: '#48525f', infoTint: '#f1f2f4', disabled: '#aaa',
};

const botStringsMod = load('theme/BotStrings.ets', kit);
const botV2StringsMod = load('theme/BotV2Strings.ets', kit);
const routineStringsMod = load('theme/RoutineStrings.ets', kit);

test('BotV2Strings removes retired replyModeSilent and collabBlockExceptions keys', () => {
  for (const lang of ['en', 'zh-CN']) {
    const s = botV2StringsMod.botV2Strings(lang);
    assert.equal('replyModeSilent' in s, false, `${lang}: replyModeSilent should be removed`);
    assert.equal('collabBlockExceptions' in s, false, `${lang}: collabBlockExceptions should be removed`);
  }
});

test('BotChannelEntryPage reply mode order, labels, defaults by replyReview, and sent patches', async () => {
  const optionPickers = [];
  const { BotChannelEntryPage } = load('pages/BotChannelEntryPage.ets', {
    ...kit,
    ...botStringsMod,
    ...botV2StringsMod,
    botActionFailedLead,
    friendlyErrorWords,
    scaledFont: (s) => s,
    MONO_FONT_FAMILY: 'mono',
    BOTTOM_INSET_KEY: 'bottom',
    SYSTEM_FONT_SCALE_KEY: 'scale',
    copyPlainText: () => {},
    BotOptionPicker: (props) => optionPickers.push(props),
  });

  const sent = [];
  function render({ replyReview, bindingReplyMode, lang = 'zh-CN' }) {
    optionPickers.length = 0;
    const rawChannel = {
      channelKey: 'plugin:tg:bot',
      pluginId: 'tg',
      pluginTitle: 'Telegram',
      channelId: 'bot',
      shortLabel: 'TG',
      capabilities: { group: true, pairing: true },
      mode: 'connections',
      state: 'connected',
      connections: [{ id: 'c1', botId: 'b1', state: 'connected', groups: [], owners: [] }],
      ...(replyReview !== undefined ? { replyReview } : {}),
    };
    const channel = parseBotChannelView(rawChannel, 'h1');
    const bot = {
      id: 'b1', hostId: 'h1', name: 'Dev', handle: 'dev', agentId: 'codex',
      chats: [], targets: [],
      channels: {
        'plugin:tg:bot': {
          enabled: true,
          ...(bindingReplyMode !== undefined ? { replyMode: bindingReplyMode } : {}),
        },
      },
    };
    const store = {
      textSizeIndex: 2,
      reduceMotion: true,
      botTargetsByHost: {},
      isHostConnected: () => true,
      isBotActionBusy: () => false,
      hostConnectionGeneration: () => 1,
      runBotAction: async (_k, _l, _lang, fn) => { await fn(); return true; },
      runQueuedBotAction: async (_q, _k, _l, _lang, fn) => { await fn(); return true; },
      botById: () => bot,
      botChannels: [channel],
      hostById: () => ({ id: 'h1', name: 'Mac' }),
      discoveredTargetsForHost: () => [],
      refreshBotTargets: async () => {},
      bindBotChannel: async (hostId, botId, channelKey, patch) => {
        sent.push({ hostId, botId, channelKey, patch });
        return bot;
      },
      showToast: () => {},
    };
    const page = open(BotChannelEntryPage, {
      store, hostId: 'h1', botId: 'b1', channelKey: 'plugin:tg:bot', palette,
      strings: { language: lang },
    });
    textOn(page);
    // First BotOptionPicker is replyMode, second is replyLength.
    const replyPicker = optionPickers[0];
    assert.ok(replyPicker, 'BotOptionPicker for replyMode not rendered');
    return { page, replyPicker };
  }

  // 1. Order matches iPhone (review_first, auto, kettu_only) and third label uses botReplyModeText('kettu_only')
  const zh = render({ replyReview: undefined, bindingReplyMode: undefined, lang: 'zh-CN' });
  assert.deepEqual(
    zh.replyPicker.options.map((o) => o.key),
    ['review_first', 'auto', 'kettu_only'],
  );
  assert.deepEqual(
    zh.replyPicker.options.map((o) => o.label),
    ['先审核再发送', '自动回复', botStringsMod.botReplyModeText('kettu_only', 'zh-CN')],
  );
  assert.ok(!zh.replyPicker.options.some((o) => o.label.includes('静默')));

  const en = render({ replyReview: undefined, bindingReplyMode: undefined, lang: 'en' });
  assert.deepEqual(
    en.replyPicker.options.map((o) => o.label),
    ['Review first', 'Auto', botStringsMod.botReplyModeText('kettu_only', 'en')],
  );

  // 2. Selecting each option sends exact host wire values
  for (const key of ['review_first', 'auto', 'kettu_only']) {
    zh.replyPicker.onSelect(key);
  }
  await Promise.resolve();
  assert.deepEqual(
    sent.map((c) => c.patch),
    [{ replyMode: 'review_first' }, { replyMode: 'auto' }, { replyMode: 'kettu_only' }],
  );

  // 3. Stored binding.replyMode highlights the matching option regardless of channel.replyReview
  for (const mode of ['review_first', 'auto', 'kettu_only']) {
    assert.equal(render({ replyReview: false, bindingReplyMode: mode }).replyPicker.selectedKey, mode);
    assert.equal(render({ replyReview: true, bindingReplyMode: mode }).replyPicker.selectedKey, mode);
  }

  // 4. Unset binding.replyMode follows channel.replyReview (false -> auto; true/missing/wrong -> review_first)
  assert.equal(render({ replyReview: false, bindingReplyMode: undefined }).replyPicker.selectedKey, 'auto');
  assert.equal(render({ replyReview: true, bindingReplyMode: undefined }).replyPicker.selectedKey, 'review_first');
  assert.equal(render({ replyReview: undefined, bindingReplyMode: undefined }).replyPicker.selectedKey, 'review_first');
  for (const bad of [null, 'false', 0, 1, {}, []]) {
    assert.equal(
      render({ replyReview: bad, bindingReplyMode: undefined }).replyPicker.selectedKey,
      'review_first',
      `wrong replyReview ${JSON.stringify(bad)} must default to review_first`,
    );
  }
});

test('BotSettingsPage collaboration card matches host private/non-private rules and keeps others anchor', () => {
  const { BotSettingsPage } = load('pages/BotSettingsPage.ets', {
    ...kit,
    ...botStringsMod,
    ...botV2StringsMod,
    ...routineStringsMod,
    ...accessText,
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

  function openCollab({ isPrivate, lang = 'zh-CN' }) {
    const bot = {
      id: 'b1', hostId: 'h1', name: 'Main', handle: 'main', agentId: 'codex',
      grants: [], chats: [], targets: [], webhooks: [], handoffs: [], grantAsks: [],
      limits: { maxConcurrent: null, maxDaily: null, timeLimitMinutes: null },
      notify: { waiting: true, done: true, failed: true },
      collab: { acceptHandoffs: true, isPrivate, exceptions: ['b2'] },
      createdAt: 1, updatedAt: 2,
    };
    const peer = {
      id: 'b2', hostId: 'h1', name: 'PeerBot', handle: 'peer', agentId: 'codex',
      grants: [], chats: [], targets: [], createdAt: 1, updatedAt: 2,
    };
    const store = {
      textSizeIndex: 2,
      reduceMotion: true,
      hosts: [{ id: 'h1', name: 'Mac', connection: 'direct', signal: 'connected' }],
      bots: [bot, peer],
      botChannels: [],
      botRequests: [],
      routines: [],
      sshServers: [],
      hostAgentsByHost: { h1: [{ id: 'codex', name: 'Codex' }] },
      agentOptionsByHost: { h1: [] },
      personalRoutingModeByHost: {},
      sshServersForHost: () => [],
      getSshVault: () => undefined,
      runBotAction: async (_k, _l, _lang, fn) => { await fn(); return true; },
      runQueuedBotAction: async (_q, _k, _l, _lang, fn) => { await fn(); return true; },
      hostById: () => ({ id: 'h1', name: 'Mac' }),
      botById: (_h, id) => (id === 'b1' ? bot : id === 'b2' ? peer : undefined),
      botsForHost: () => [bot, peer],
      isHostConnected: () => true,
      isBotActionBusy: () => false,
      botAvatarUrl: () => '',
      agentNameForHost: () => 'Codex',
      agentOptionsFor: () => ({ agentId: 'codex', config: [] }),
      selectableModelChoices: () => [],
      agentAccount: () => undefined,
      modelWordsFor: (_h, _a, m) => kit.modelNameOnly(m),
      personalBotIdForHost: () => undefined,
      routingModeForHost: () => 'auto',
      workflowOwner: () => 'owner-1',
      hostConnectionGeneration: () => 1,
      refreshAgentOptions: async () => {},
      refreshBotTargets: async () => {},
      refreshSshServers: async () => {},
      refreshRoutines: async () => {},
      listMemory: async () => [],
      botMemoryProposals: async () => [],
      botMemoryProposalsFor: () => [],
      hostSupportsPersonalAgent: () => false,
      hostWelcomeFeatures: () => ({}),
      isPersonalBot: () => false,
      selectableEffortOption: () => undefined,
      formatEffortChoiceLabel: (_a, v) => v,
      findSession: () => undefined,
      botWriteGuard: () => () => true,
      botSpaceList: async () => ({ files: [], totalBytes: 0 }),
    };
    const page = open(BotSettingsPage, {
      store, hostId: 'h1', botId: 'b1', palette, strings: { language: lang },
    });
    const text = textOn(page);
    const ids = [
      ...textNodes(page).map((n) => n.set.id?.[0]).filter(Boolean),
      ...all(page, 'Row').map((s) => s.id?.[0]).filter(Boolean),
    ];
    page.aboutToDisappear?.();
    return { page, text, ids };
  }

  const expectedOthersId = 'bot-settings:h1:b1:others';
  const expectedGuardrailsId = 'bot-settings:h1:b1:guardrails';

  // Non-private: shows Accept handoffs + Private Bot, hides exceptions list and PeerBot chips
  const pubZh = openCollab({ isPrivate: false, lang: 'zh-CN' });
  assert.ok(pubZh.text.includes('接受协作交接'), pubZh.text);
  assert.ok(pubZh.text.includes('私有 Bot'), pubZh.text);
  assert.ok(!pubZh.text.includes('仅允许以下 Bot 交接任务'), pubZh.text);
  assert.ok(!pubZh.text.includes('屏蔽以下 Bot 交接任务'), pubZh.text);
  assert.ok(!pubZh.text.includes('PeerBot'), pubZh.text);
  assert.ok(pubZh.ids.includes(expectedOthersId), `missing others anchor: ${JSON.stringify(pubZh.ids)}`);
  assert.ok(pubZh.ids.includes(expectedGuardrailsId), `missing guardrails anchor: ${JSON.stringify(pubZh.ids)}`);

  // Private: hides Accept handoffs, shows Private Bot + allow exceptions list + PeerBot, keeps both anchors
  const privZh = openCollab({ isPrivate: true, lang: 'zh-CN' });
  assert.ok(!privZh.text.includes('接受协作交接'), privZh.text);
  assert.ok(privZh.text.includes('私有 Bot'), privZh.text);
  assert.ok(privZh.text.includes('仅允许以下 Bot 交接任务'), privZh.text);
  assert.ok(privZh.text.includes('PeerBot'), privZh.text);
  assert.ok(privZh.ids.includes(expectedOthersId), `missing others anchor when private: ${JSON.stringify(privZh.ids)}`);
  assert.ok(privZh.ids.includes(expectedGuardrailsId), `missing guardrails anchor when private: ${JSON.stringify(privZh.ids)}`);

  // English sanity check
  const pubEn = openCollab({ isPrivate: false, lang: 'en' });
  assert.ok(pubEn.text.includes('Accept handoffs'));
  assert.ok(!pubEn.text.includes('Allow handoffs only from these Bots'));
  const privEn = openCollab({ isPrivate: true, lang: 'en' });
  assert.ok(!privEn.text.includes('Accept handoffs'));
  assert.ok(privEn.text.includes('Private Bot'));
  assert.ok(privEn.text.includes('Allow handoffs only from these Bots'));
});
