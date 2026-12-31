import test from 'node:test';
import assert from 'node:assert/strict';
import {
  authorizedBotTargets,
  BOT_AVATAR_PALETTES,
  BOT_AVATAR_PRESETS,
  BOT_AVATAR_SETS,
  botActiveChannels,
  botAvatarAnimalName,
  botAvatarPreset,
  botChannelBadgeLabel,
  botChannelDescription,
  botChannelTakesPrivateChats,
  botChannelTitle,
  botHomePriority,
  botManagedProjectsSummary,
  botPermissionCapInfo,
  botProjectBasename,
  botSortTimestamp,
  derivedBotTaskTitle,
  formatBotHowToAsk,
  hostBotsShowOrigamiSupport,
  hostSupportsOrigamiBotAvatars,
  isBotSessionDetachEligible,
  isInvalidBotAvatarError,
  LEGACY_COMPATIBLE_BOT_AVATAR_PRESETS,
  normalizeBotProjectPath,
  resolveBotAvatarPreset,
  isValidBotHandle,
  sanitizeBotHandleInput,
  slugifyBotHandle,
  uniqueBotHandle,
  sortBotsHomeOrder,
  standardBotLimits,
  standardPermissionScope,
  toLegacyBotAvatarPreset,
  wireBotAvatarForHost,
} from '../main/ets/model/BotModels.ts';
import {
  botAvatarCharacterLabel,
  botAvatarPaletteLabel,
  botAvatarSwatchColor,
  botAvatarSwatchTint,
  botAvatarTileBg,
  botAvatarTileFg,
  botStatusToFigureState,
  yuyuMonsterLabel,
} from '../main/ets/yuyu/YuyuMonsters.ts';
import { orderHomeBots } from '../main/ets/model/ProjectSessionOrder.ts';

const makeBot = (overrides = {}) => ({
  hostId: 'h1',
  id: 'bot-1',
  name: 'Atlas',
  handle: 'atlas',
  description: 'Release bot',
  avatar: { kind: 'preset', preset: 'fox', palette: 'amber' },
  agentId: 'codex',
  targets: [],
  scope: standardPermissionScope(),
  limits: standardBotLimits(),
  channels: {},
  paused: false,
  status: 'idle',
  activeCount: 0,
  needsYouCount: 0,
  todayCount: 0,
  createdAt: 1000,
  updatedAt: 2000,
  ...overrides,
});

test('sortBotsHomeOrder ranks needs_you before active before quiet, and idle paused last', () => {
  const quiet = makeBot({ id: 'quiet', name: 'Quiet', updatedAt: 5000 });
  const running = makeBot({ id: 'running', name: 'Running', status: 'running', activeCount: 1, updatedAt: 3000 });
  const needs = makeBot({ id: 'needs', name: 'Needs', status: 'needs_you', needsYouCount: 2, updatedAt: 1000 });
  const paused = makeBot({ id: 'paused', name: 'Paused', paused: true, status: 'idle', needsYouCount: 0, activeCount: 0, updatedAt: 9999 });
  const ordered = sortBotsHomeOrder([quiet, paused, running, needs]);
  assert.deepEqual(ordered.map(b => b.id), ['needs', 'running', 'quiet', 'paused']);
  assert.equal(botHomePriority(needs), 0);
  assert.equal(botHomePriority(running), 1);
  assert.equal(botHomePriority(quiet), 2);
  assert.equal(botHomePriority(paused), 3);
  assert.equal(botSortTimestamp(makeBot({ updatedAt: 2000, lastActivityAt: 8000 })), 8000);
});

test('orderHomeBots puts each computer\'s Bots in the order it keeps, mixed as this device has them', () => {
  const bots = [
    makeBot({ id: 'a1', hostId: 'a', createdAt: 1 }),
    makeBot({ id: 'b1', hostId: 'b', createdAt: 2 }),
    makeBot({ id: 'a2', hostId: 'a', createdAt: 3 }),
    makeBot({ id: 'b2', hostId: 'b', createdAt: 4 }),
    makeBot({ id: 'a3', hostId: 'a', createdAt: 5 }),
  ];
  const ids = (saved, kept) => orderHomeBots(bots, saved, kept).map((bot) => bot.id);
  const saved = 'b/b2\na/a1\nb/b1\na/a2\na/a3';
  assert.deepEqual(ids(saved), ['b2', 'a1', 'b1', 'a2', 'a3']);
  // The computer's own Bots change places among the slots they hold; a Bot its order lacks comes last.
  assert.deepEqual(ids(saved, new Map([['a', ['a3', 'a1']]])), ['b2', 'a3', 'b1', 'a1', 'a2']);
  // An order not set yet leaves them as this device has them.
  assert.deepEqual(ids(saved, new Map([['a', []]])), ['b2', 'a1', 'b1', 'a2', 'a3']);
});

test('channel localization, active channel matching, and how-to-ask formatting', () => {
  const feishu = {
    hostId: 'h1',
    channelKey: 'feishu',
    pluginId: 'feishu',
    pluginTitle: 'Feishu',
    channelId: 'feishu',
    title: { en: 'Feishu', zh: '飞书' },
    description: { en: 'Team chat', zh: '团队聊天' },
    shortLabel: 'FS',
    howToAsk: '@{handle} <message>',
    status: 'connected',
    configured: true,
    enabled: true,
    config: { enabled: true, ownerIds: [], allowGroupMention: true, allowedChatIds: [], defaultBotId: 'bot-a' },
  };
  const telegram = {
    hostId: 'h1',
    channelKey: 'telegram',
    pluginId: 'telegram',
    pluginTitle: 'Telegram',
    channelId: 'telegram',
    shortLabel: 'TG',
    status: 'disconnected',
    configured: true,
    enabled: false,
    config: { enabled: false, ownerIds: [], allowGroupMention: false, allowedChatIds: [], defaultBotId: 'bot-a' },
  };
  const slack = {
    hostId: 'h1',
    channelKey: 'slack',
    pluginId: 'slack',
    pluginTitle: 'Slack',
    channelId: 'slack',
    shortLabel: 'Slack',
    status: 'connected',
    configured: true,
    enabled: true,
    config: { enabled: true, ownerIds: [], allowGroupMention: true, allowedChatIds: [], defaultBotId: 'bot-b' },
  };

  assert.equal(botChannelTitle(feishu, 'zh-CN'), '飞书');
  assert.equal(botChannelTitle(feishu, 'en'), 'Feishu');
  assert.equal(botChannelDescription(feishu, 'zh-CN'), '团队聊天');
  assert.equal(botChannelBadgeLabel(feishu, 'en'), 'FS');
  assert.equal(formatBotHowToAsk('@{{handle}} <message>', 'atlas'), '@atlas <message>');

  const bot = makeBot({
    id: 'bot-a',
    handle: 'atlas',
    channels: {
      feishu: { enabled: true, replyMode: 'reply' },
      telegram: { enabled: false, replyMode: 'reply' },
    },
  });
  const active = botActiveChannels(bot, [feishu, telegram, slack]);
  assert.deepEqual(active.map(c => c.channelKey), ['feishu']);
});

test('path normalization handles Windows backslashes, drive casing, and POSIX paths', () => {
  assert.equal(normalizeBotProjectPath('E:\\Code\\Kettu\\', 'win32'), 'e:\\code\\kettu');
  assert.equal(normalizeBotProjectPath('e:/code/kettu/', 'win32'), 'e:\\code\\kettu');
  assert.equal(normalizeBotProjectPath('/Users/alice/app///', 'darwin'), '/Users/alice/app');
  assert.equal(normalizeBotProjectPath('/', 'linux'), '/');
  assert.equal(botProjectBasename('E:\\code\\kettu\\', 'win32'), 'kettu');
  assert.equal(botProjectBasename('/Users/alice/my-repo', 'darwin'), 'my-repo');
});

test('authorizedBotTargets restricts to authorized hosts/projects and falls back when unrestricted', () => {
  const discovered = [
    {
      hostId: null,
      name: 'Workstation',
      platform: 'win32',
      online: true,
      isSelf: true,
      projects: [
        { name: 'Kettu', path: 'E:\\code\\kettu' },
        { name: 'Docs', path: 'E:\\code\\docs' },
      ],
      agents: [{ id: 'codex', name: 'Codex', ready: true, mcp: true }],
    },
    {
      hostId: 'remote-1',
      name: 'Mac Mini',
      platform: 'darwin',
      online: false,
      isSelf: false,
      projects: [{ name: 'iOS', path: '/Users/dev/ios' }],
      agents: [{ id: 'claude', name: 'Claude', ready: true, mcp: true }],
    },
  ];

  // Unrestricted bot => all projects across all discovered hosts
  const openBot = makeBot({ targets: [] });
  const openTargets = authorizedBotTargets(openBot, discovered, 'h1');
  assert.equal(openTargets.length, 2);
  assert.equal(openTargets[0].projects.length, 2);
  assert.equal(openTargets[1].projects.length, 1);

  // Scoped authorizedHosts => only matching host/path pairs, normalizing Windows separators & case
  const scopedBot = makeBot({
    authorizedHosts: [
      { hostId: null, projectMode: 'selected_projects', projects: [{ path: 'e:/code/kettu/', name: 'Kettu' }] },
    ],
  });
  const scopedTargets = authorizedBotTargets(scopedBot, discovered, 'h1');
  assert.equal(scopedTargets.length, 1);
  assert.equal(scopedTargets[0].isSelf, true);
  assert.deepEqual(scopedTargets[0].projects.map(p => p.name), ['Kettu']);
});

test('derivedBotTaskTitle, permission cap info, detach eligibility, handle slugging, and managed summary', () => {
  assert.equal(derivedBotTaskTitle('', '   \n  Fix login redirect\nMore details here'), 'Fix login redirect');
  assert.equal(derivedBotTaskTitle('Explicit title', 'Ignored prompt'), 'Explicit title');
  const clipped = derivedBotTaskTitle('', 'A'.repeat(90), 60);
  assert.ok(clipped.length <= 60 && clipped.endsWith('...'));

  assert.deepEqual(standardBotLimits(), {
    maxConcurrent: null,
    maxDaily: null,
    timeLimitMinutes: null,
    maxUnattendedRounds: null,
  });

  const readCap = botPermissionCapInfo(makeBot({ scope: { level: 'read', web: false }, todayCount: 999 }));
  assert.equal(readCap.canEditFiles, false);
  assert.equal(readCap.canRunCommands, false);
  assert.equal(readCap.maxConcurrent, null);
  assert.equal(readCap.maxDaily, null);
  assert.equal(readCap.timeLimitMinutes, null);
  assert.equal(readCap.remainingDailyDispatches, null);
  assert.equal(readCap.isDailyLimitReached, false);
  assert.equal(readCap.dispatchBlocker, null);
  assert.equal(readCap.canDispatch, true);

  const pausedCap = botPermissionCapInfo(makeBot({ paused: true }));
  assert.equal(pausedCap.canDispatch, false);
  assert.equal(pausedCap.dispatchBlocker?.kind, 'paused');

  const limitCap = botPermissionCapInfo(makeBot({ todayCount: 20, limits: { ...standardBotLimits(), maxDaily: 20 } }));
  assert.equal(limitCap.isDailyLimitReached, true);
  assert.equal(limitCap.remainingDailyDispatches, 0);
  assert.equal(limitCap.canDispatch, true);
  assert.equal(limitCap.dispatchBlocker, null);

  const underCap = botPermissionCapInfo(makeBot({ todayCount: 5, limits: { ...standardBotLimits(), maxDaily: 20 } }));
  assert.equal(underCap.isDailyLimitReached, false);
  assert.equal(underCap.remainingDailyDispatches, 15);
  assert.equal(underCap.canDispatch, true);

  assert.equal(isBotSessionDetachEligible('s1', null, 'h1', { origin: 'bot_work' }), true);
  assert.equal(isBotSessionDetachEligible('s1', 'remote-2', 'h1', { origin: 'bot_work' }), false);
  assert.equal(isBotSessionDetachEligible('s1', 'h1', 'h1', { origin: 'bot_main' }), false);
  assert.equal(isBotSessionDetachEligible('s1', 'h1', 'h1', undefined, 12345), false);
  assert.equal(isBotSessionDetachEligible('s1', 'h1', 'h1', undefined, undefined), true);

  assert.equal(slugifyBotHandle('Release Bot #1!'), 'release-bot-1');
  assert.equal(slugifyBotHandle('小助手'), 'bot');
  assert.equal(sanitizeBotHandleInput('@My_Bot!! 2'), 'my_bot2');
  assert.equal(isValidBotHandle('bot'), true);
  assert.equal(isValidBotHandle('bot-2'), true);
  assert.equal(isValidBotHandle(''), false);
  assert.equal(isValidBotHandle('-bot'), false);
  assert.equal(isValidBotHandle('_bot'), false);
  assert.equal(uniqueBotHandle(slugifyBotHandle('小助手'), []), 'bot');
  assert.equal(uniqueBotHandle(slugifyBotHandle('小助手'), ['bot']), 'bot-2');
  assert.equal(uniqueBotHandle(slugifyBotHandle('小助手'), ['BOT', 'bot-2']), 'bot-3');
  assert.equal(uniqueBotHandle('a'.repeat(32), ['a'.repeat(32)]).length, 32);

  assert.equal(botManagedProjectsSummary(makeBot(), 'Desk', 'All projects').projectsText, 'All projects');
  assert.equal(
    botManagedProjectsSummary(
      makeBot({
        targets: [
          { projectPath: '/a/one', projectName: 'One' },
          { projectPath: '/a/two', projectName: 'Two' },
          { projectPath: '/a/three', projectName: 'Three' },
          { projectPath: '/a/four', projectName: 'Four' },
        ],
      }),
      'Desk',
      'All projects',
    ).projectsText,
    'One, Two, Three +1',
  );
});

test('origami Bot avatar presets map legacy ids, detect host support, and wire legacy fallbacks', () => {
  assert.deepEqual(BOT_AVATAR_PRESETS, [
    'whale', 'fox', 'elephant', 'penguin', 'rabbit', 'bear',
    'owl', 'lion', 'turtle', 'snail', 'bat', 'lamb',
  ]);
  assert.equal(LEGACY_COMPATIBLE_BOT_AVATAR_PRESETS.length, 8);

  // Legacy -> new mapping from KettuAI/Kettu#3913
  const legacyPairs = [
    ['architect', 'fox'],
    ['sentinel', 'penguin'],
    ['scribe', 'bear'],
    ['courier', 'rabbit'],
    ['compass', 'lion'],
    ['anvil', 'elephant'],
    ['spark', 'whale'],
    ['owl', 'owl'],
  ];
  for (const [legacy, animal] of legacyPairs) {
    assert.equal(botAvatarPreset(legacy), animal);
    assert.equal(botAvatarAnimalName(legacy), animal);
    assert.equal(botAvatarPreset(animal), animal);
    assert.equal(toLegacyBotAvatarPreset(animal), legacy);
    assert.equal(toLegacyBotAvatarPreset(legacy), legacy);
  }
  assert.equal(botAvatarPreset('unknown'), null);
  assert.equal(resolveBotAvatarPreset('unknown'), 'fox');
  assert.equal(toLegacyBotAvatarPreset('turtle'), 'architect');

  // Host capability detection
  assert.equal(hostSupportsOrigamiBotAvatars('0.1.46', []), false);
  assert.equal(hostSupportsOrigamiBotAvatars('v0.1.46', []), false);
  assert.equal(hostSupportsOrigamiBotAvatars('0.1.47', []), true);
  assert.equal(hostSupportsOrigamiBotAvatars('v0.1.48', []), true);
  assert.equal(hostSupportsOrigamiBotAvatars('0.2.0', []), true);
  assert.equal(hostSupportsOrigamiBotAvatars('0.0.0', []), true);
  assert.equal(hostSupportsOrigamiBotAvatars('', []), false);
  // Observed bots override version heuristics (independent of bot ordering)
  const legacyBot = makeBot({ id: 'b-legacy', avatar: { kind: 'preset', preset: 'architect', palette: 'fox' } });
  const origamiBot = makeBot({ id: 'b-turtle', avatar: { kind: 'preset', preset: 'turtle', palette: 'sage' } });
  const whaleBot = makeBot({ id: 'b-whale', avatar: { kind: 'preset', preset: 'whale', palette: 'cyan' } });
  const owlBot = makeBot({ id: 'b-owl', avatar: { kind: 'preset', preset: 'owl', palette: 'indigo' } });
  assert.equal(hostBotsShowOrigamiSupport([legacyBot, owlBot]), false);
  assert.equal(hostBotsShowOrigamiSupport([legacyBot, origamiBot]), true);
  assert.equal(hostBotsShowOrigamiSupport([origamiBot, legacyBot]), true);
  assert.equal(hostSupportsOrigamiBotAvatars('0.0.0', [legacyBot]), false);
  assert.equal(hostSupportsOrigamiBotAvatars('0.1.46', [whaleBot]), true);
  assert.equal(hostSupportsOrigamiBotAvatars('0.1.47', [legacyBot, origamiBot]), true);
  assert.equal(hostSupportsOrigamiBotAvatars('0.1.47', [origamiBot, legacyBot]), true);
  assert.equal(hostSupportsOrigamiBotAvatars('0.0.0', [legacyBot, origamiBot]), true);
  assert.equal(hostSupportsOrigamiBotAvatars('0.0.0', [origamiBot, legacyBot]), true);
  assert.equal(hostSupportsOrigamiBotAvatars('0.1.46', [legacyBot, whaleBot]), true);
  assert.equal(hostSupportsOrigamiBotAvatars('0.1.47', [legacyBot]), true);

  // Wire avatar conversion for legacy vs origami hosts
  assert.deepEqual(
    wireBotAvatarForHost({ kind: 'preset', preset: 'penguin', palette: 'amber' }, false),
    { kind: 'preset', preset: 'sentinel', palette: 'amber' },
  );
  assert.deepEqual(
    wireBotAvatarForHost({ kind: 'preset', preset: 'sentinel', palette: 'amber' }, true),
    { kind: 'preset', preset: 'penguin', palette: 'amber' },
  );
  assert.deepEqual(
    wireBotAvatarForHost({ kind: 'preset', preset: 'turtle', palette: 'sage' }, true),
    { kind: 'preset', preset: 'turtle', palette: 'sage' },
  );
  assert.equal(isInvalidBotAvatarError('Invalid params: avatar is invalid'), true);
  assert.equal(isInvalidBotAvatarError('Invalid Bot avatar.'), true);
  assert.equal(isInvalidBotAvatarError('Network timeout'), false);
});

test('every set names all twelve presets, legacy ids included, and palettes have names and light and dark tiles', () => {
  assert.equal(BOT_AVATAR_PRESETS.length, 12);
  for (const set of BOT_AVATAR_SETS) {
    for (const chinese of [true, false]) {
      const labels = BOT_AVATAR_PRESETS.map(id => botAvatarCharacterLabel(set, id, chinese));
      assert.equal(new Set(labels).size, 12);
      for (const label of labels) assert.ok(label.trim().length > 0);
      for (const preset of LEGACY_COMPATIBLE_BOT_AVATAR_PRESETS) {
        assert.equal(
          botAvatarCharacterLabel(set, toLegacyBotAvatarPreset(preset), chinese),
          botAvatarCharacterLabel(set, preset, chinese),
        );
      }
    }
  }
  for (const preset of BOT_AVATAR_PRESETS) {
    assert.equal(yuyuMonsterLabel(preset, true), botAvatarCharacterLabel('geo', preset, true));
    // A set this app does not draw is named as the monsters it draws instead.
    assert.equal(botAvatarCharacterLabel('robot', preset, false), botAvatarCharacterLabel('geo', preset, false));
  }
  for (const chinese of [true, false]) {
    const names = BOT_AVATAR_PALETTES.map(pal => botAvatarPaletteLabel(pal, chinese));
    assert.equal(new Set(names).size, BOT_AVATAR_PALETTES.length);
    BOT_AVATAR_PALETTES.forEach((pal, i) => assert.notEqual(names[i], pal));
  }
  for (const pal of BOT_AVATAR_PALETTES) {
    assert.match(botAvatarSwatchColor(pal), /^#[0-9A-F]{6}$/i);
    assert.match(botAvatarSwatchTint(pal, 0.2), /^rgba\(\d+, \d+, \d+, 0\.2\)$/);
    for (const dark of [true, false]) {
      assert.match(botAvatarTileBg(pal, dark), /^#[0-9A-F]{6}$/i);
      assert.match(botAvatarTileFg(pal, dark), /^#[0-9A-F]{6}$/i);
      assert.notEqual(botAvatarTileBg(pal, dark), botAvatarTileFg(pal, dark));
    }
  }
});

test('a figure shows the status its Bot has', () => {
  assert.equal(botStatusToFigureState('running'), 'working');
  assert.equal(botStatusToFigureState('needs_you'), 'needs');
  assert.equal(botStatusToFigureState('paused'), 'paused');
  assert.equal(botStatusToFigureState('idle'), 'idle');
});


test('botChannelTakesPrivateChats requires 1:1 connections mode, explicit direct=true, and this Bot connection', () => {
  const baseConn = {
    id: 'c1', botId: 'b1', fields: {}, set: ['token'], active: true, state: 'connected',
    conflict: false, owners: [],
  };
  const ch = (overrides = {}) => ({
    hostId: 'h1', channelKey: 'plugin:tg:bot', pluginId: 'tg', pluginName: 'tg', pluginTitle: 'Telegram',
    channelId: 'bot', title: { en: 'Telegram' }, shortLabel: 'TG',
    capabilities: { direct: true, group: true }, howToAsk: '', missingRequiredSettings: [],
    config: { enabled: true, ownerIds: [], allowGroupMention: false, allowedChatIds: [] }, state: 'connected', mode: 'connections',
    connections: [baseConn],
    ...overrides,
  });

  // 1. 1:1 + direct:true + connection for b1 -> true
  assert.equal(botChannelTakesPrivateChats(ch(), 'b1'), true);
  // Inferred connections mode via connection spec when mode omitted
  assert.equal(botChannelTakesPrivateChats(ch({ mode: undefined, connection: { fields: [] } }), 'b1'), true);
  // 2. direct false or omitted -> false
  assert.equal(botChannelTakesPrivateChats(ch({ capabilities: { direct: false, group: true } }), 'b1'), false);
  assert.equal(botChannelTakesPrivateChats(ch({ capabilities: { group: true } }), 'b1'), false);
  // 3. No connection for this Bot -> false
  assert.equal(botChannelTakesPrivateChats(ch({ connections: [] }), 'b1'), false);
  assert.equal(botChannelTakesPrivateChats(ch({ connections: [{ ...baseConn, botId: 'other' }] }), 'b1'), false);
  assert.equal(botChannelTakesPrivateChats(ch({ connections: undefined }), 'b1'), false);
  // 4. Shared / legacy mode -> false
  assert.equal(botChannelTakesPrivateChats(ch({ mode: 'shared' }), 'b1'), false);
  assert.equal(botChannelTakesPrivateChats(ch({ mode: 'legacy' }), 'b1'), false);
});
