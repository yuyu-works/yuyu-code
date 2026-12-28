import test from 'node:test';
import assert from 'node:assert/strict';
import { LiveSessions } from '../main/ets/state/LiveSessions.ts';
import {
  encodeBotChanges,
  encodeBotChannelBindingPatch,
  encodeBotChannelConfigPatch,
  encodeBotDispatchParams,
  encodeBotDraft,
  parseAgentStartOptions,
  parseBotAvatar,
  parseBotHostTargets,
  parseBotLimits,
  parseBotList,
  parseBotRequest,
  parseBotWorkspaceFileContent,
  parseBotWorkspaceList,
} from '../main/ets/state/BotProtocol.ts';
import {
  botAvatarDrawnOutfit,
  botAvatarDrawnSet,
  wireBotAvatarForHost,
} from '../../../yuyu_kit/src/main/ets/model/BotModels.ts';
import {
  allDiscoveredBotTargets,
  collectWaitingBotWork,
  extractPendingAsk,
  waitingBotWorkCountForBot,
} from '../main/ets/state/BotHelpers.ts';

const respond = (wire, req, result) => wire.receive({ type: 'response', id: req.id, result });
const emit = (wire, event) => wire.receive({ type: 'event', event });

test('BotProtocol encodes create/update/dispatch/channelConfig payloads faithfully', () => {
  const created = encodeBotDraft({
    name: 'Atlas',
    handle: 'atlas',
    description: 'Ops coordinator',
    avatar: { kind: 'preset', preset: 'owl', palette: 'indigo' },
    agentId: 'codex',
    model: 'gpt-5',
    effort: 'high',
    scope: { level: 'edit', web: true },
    targets: [{ projectPath: '/repo/app', projectName: 'app' }],
  });
  assert.equal(created.name, 'Atlas');
  assert.equal(created.handle, 'atlas');
  assert.equal(created.agentId, 'codex');
  assert.equal(created.model, 'gpt-5');
  assert.equal(created.effort, 'high');
  assert.equal(created.targets.length, 1);

  const updated = encodeBotChanges({
    agentId: 'claude',
    clearModel: true,
    clearEffort: true,
  });
  assert.equal(updated.agentId, 'claude');
  assert.equal(updated.model, null);
  assert.equal(updated.effort, null);

  const dispatched = encodeBotDispatchParams({
    botId: 'bot-1',
    targetHostId: null,
    projectPath: '/repo/app',
    title: 'Fix tests',
    prompt: 'Fix tests',
    agentId: 'codex',
    model: null,
    hasModel: true,
  });
  assert.equal(dispatched.botId, 'bot-1');
  assert.equal(dispatched.targetHostId, null);
  assert.equal(dispatched.model, null);

  const channelCfg = encodeBotChannelConfigPatch({
    enabled: true,
    defaultBotId: null,
    hasDefaultBotId: true,
    ownerIds: ['u1'],
    allowGroupMention: true,
  });
  assert.equal(channelCfg.enabled, true);
  assert.equal(channelCfg.defaultBotId, null);
  assert.deepEqual(channelCfg.ownerIds, ['u1']);

  const binding = encodeBotChannelBindingPatch({ enabled: true, replyMode: 'thread' });
  assert.deepEqual(binding, { enabled: true, replyMode: 'thread' });

  assert.deepEqual(parseBotLimits(undefined), {
    maxConcurrent: null,
    maxDaily: null,
    timeLimitMinutes: null,
    maxUnattendedRounds: null,
  });
  assert.deepEqual(parseBotLimits({}), {
    maxConcurrent: null,
    maxDaily: null,
    timeLimitMinutes: null,
    maxUnattendedRounds: null,
  });
  assert.deepEqual(parseBotLimits({
    maxConcurrent: null,
    maxDaily: 'invalid',
    timeLimitMinutes: Number.NaN,
    maxUnattendedRounds: undefined,
  }), {
    maxConcurrent: null,
    maxDaily: null,
    timeLimitMinutes: null,
    maxUnattendedRounds: null,
  });
  assert.deepEqual(parseBotLimits({
    maxConcurrent: 3.6,
    maxDaily: null,
    timeLimitMinutes: 30,
    maxUnattendedRounds: null,
  }), {
    maxConcurrent: 4,
    maxDaily: null,
    timeLimitMinutes: 30,
    maxUnattendedRounds: null,
  });

  const clearedLimits = encodeBotChanges({
    limits: {
      maxConcurrent: null,
      maxDaily: 50,
      timeLimitMinutes: null,
      maxUnattendedRounds: null,
    },
  });
  assert.equal(Object.prototype.hasOwnProperty.call(clearedLimits.limits, 'maxConcurrent'), true);
  assert.equal(Object.prototype.hasOwnProperty.call(clearedLimits.limits, 'timeLimitMinutes'), true);
  assert.equal(Object.prototype.hasOwnProperty.call(clearedLimits.limits, 'maxUnattendedRounds'), true);
  assert.deepEqual(clearedLimits.limits, {
    maxConcurrent: null,
    maxDaily: 50,
    timeLimitMinutes: null,
    maxUnattendedRounds: null,
  });
  assert.equal(
    JSON.stringify(clearedLimits.limits),
    '{"maxConcurrent":null,"maxDaily":50,"timeLimitMinutes":null,"maxUnattendedRounds":null}',
  );

  const createdUnlimited = encodeBotDraft({
    name: 'OpenBot',
    agentId: 'codex',
    limits: {
      maxConcurrent: null,
      maxDaily: null,
      timeLimitMinutes: null,
      maxUnattendedRounds: null,
    },
  });
  assert.equal(
    JSON.stringify(createdUnlimited.limits),
    '{"maxConcurrent":null,"maxDaily":null,"timeLimitMinutes":null,"maxUnattendedRounds":null}',
  );
});

test('a save keeps the avatar set and outfit, also ones only a newer app draws', () => {
  // What the host receives when the editor saves an avatar the host sent, as AppStore sends it.
  const saved = (raw, origami = true) => JSON.parse(JSON.stringify(
    encodeBotChanges({ avatar: wireBotAvatarForHost(parseBotAvatar(raw), origami) }).avatar,
  ));
  const plush = saved({ kind: 'preset', preset: 'owl', palette: 'indigo', set: 'blob', outfit: 'glasses' });
  assert.equal(plush.set, 'blob');
  assert.equal(plush.outfit, 'glasses');
  // A set or outfit only a newer app draws goes back as it came, to an older host as well.
  const newer = saved({ kind: 'preset', preset: 'fox', palette: 'fox', set: 'robot', outfit: 'cape' });
  assert.equal(newer.set, 'robot');
  assert.equal(newer.outfit, 'cape');
  assert.deepEqual(
    saved({ kind: 'preset', preset: 'penguin', palette: 'amber', set: 'blob', outfit: 'none' }, false),
    { kind: 'preset', preset: 'sentinel', palette: 'amber', set: 'blob', outfit: 'none' },
  );
  // Saved before sets: none is added, so the host keeps the look it stores.
  assert.deepEqual(
    saved({ kind: 'preset', preset: 'owl', palette: 'indigo' }),
    { kind: 'preset', preset: 'owl', palette: 'indigo' },
  );
  // One that is not an id is dropped, not the whole avatar.
  assert.deepEqual(
    saved({ kind: 'preset', preset: 'fox', palette: 'fox', set: 42, outfit: '<b>' }),
    { kind: 'preset', preset: 'fox', palette: 'fox' },
  );
  // A new Bot sends them too.
  const created = encodeBotDraft({
    name: 'Atlas',
    agentId: 'codex',
    avatar: wireBotAvatarForHost(parseBotAvatar({ kind: 'preset', preset: 'owl', palette: 'indigo', set: 'geo', outfit: 'crown' }), true),
  });
  assert.equal(created.avatar.set, 'geo');
  assert.equal(created.avatar.outfit, 'crown');
});

test('an unknown set draws as a monster, and plush wears nothing', () => {
  const look = (raw) => {
    const avatar = parseBotAvatar({ kind: 'preset', preset: 'owl', palette: 'indigo', ...raw });
    return [botAvatarDrawnSet(avatar), botAvatarDrawnOutfit(avatar)];
  };
  assert.deepEqual(look({}), ['geo', 'none']);
  assert.deepEqual(look({ outfit: 'crown' }), ['geo', 'crown']);
  assert.deepEqual(look({ set: 'blob', outfit: 'crown' }), ['blob', 'none']);
  assert.deepEqual(look({ set: 'robot', outfit: 'cape' }), ['geo', 'none']);
});

test('BotProtocol parses bots.list, targets, and workspace responses', () => {
  const list = parseBotList({
    bots: [
      {
        id: 'b1',
        name: 'Fox',
        handle: 'fox',
        description: 'Helper',
        avatar: { kind: 'preset', preset: 'fox', palette: 'amber' },
        agentId: 'codex',
        scope: { level: 'commands', web: true },
        limits: { maxConcurrent: 2, maxDaily: 20, timeLimitMinutes: 30, maxUnattendedRounds: 6 },
        paused: false,
        status: 'running',
        activeCount: 1,
        needsYouCount: 0,
        todayCount: 2,
        mainSessionId: 'sess-main',
        targets: [{ projectPath: '/repo', projectName: 'repo' }],
        channels: {},
        createdAt: 100,
        updatedAt: 200,
      },
      { invalid: true },
    ],
    requests: [
      {
        id: 'req-1',
        botId: 'b1',
        title: 'Run CI',
        source: { kind: 'channel', channelKey: 'feishu' },
        status: 'running',
        targetHostId: null,
        targetHostName: 'Desk',
        projectName: 'repo',
        sessionId: 'sess-w1',
        createdAt: 150,
        updatedAt: 250,
      },
    ],
    channels: [
      {
        channelKey: 'feishu',
        pluginId: 'feishu',
        pluginTitle: 'Feishu',
        channelId: 'feishu',
        shortLabel: 'FS',
        status: 'connected',
        configured: true,
        enabled: true,
        config: { enabled: true, defaultBotId: 'b1', ownerIds: [], allowGroupMention: true, allowedChatIds: [] },
      },
    ],
  }, 'h1');
  assert.equal(list.bots.length, 1);
  assert.equal(list.bots[0].hostId, 'h1');
  assert.equal(list.bots[0].mainSessionId, 'sess-main');
  assert.equal(list.requests.length, 1);
  assert.equal(list.requests[0].hostId, 'h1');
  assert.equal(list.channels.length, 1);
  assert.equal(list.channels[0].hostId, 'h1');

  const targets = parseBotHostTargets({
    targets: [
      {
        hostId: null,
        name: 'Desk',
        platform: 'win32',
        self: true,
        online: true,
        projects: [{ name: 'App', path: '/app' }],
        agents: [{ id: 'codex', name: 'Codex', ready: true, mcp: true }],
      },
    ],
  });
  assert.equal(targets.length, 1);
  assert.equal(targets[0].projects[0].path, '/app');

  const files = parseBotWorkspaceList({
    botId: 'b1',
    displayPath: '~/bots/b1',
    currentPath: '',
    totalBytes: 120,
    entries: [{ name: 'ROLE.md', path: 'ROLE.md', kind: 'file', size: 120, updatedAt: 500 }],
  });
  assert.equal(files.entries.length, 1);
  assert.equal(files.entries[0].path, 'ROLE.md');

  const read = parseBotWorkspaceFileContent({ path: 'ROLE.md', content: '# Role', size: 6, updatedAt: 500, truncated: false });
  assert.equal(read.content, '# Role');
});

test('LiveSessions handles bots.* RPCs, live bot events, botSessions separation, and bot thread cards', () => {
  const wire = new LiveSessions('h1', 'Desk');

  // sessions.list separates bot-origin sessions from normal inbox sessions
  const listReq = wire.listSessions();
  const listUpdate = respond(wire, listReq, [
    { id: 'u1', agentId: 'codex', projectPath: '/app', title: 'User chat', status: 'ready', attention: 'none', updatedAt: 10 },
    { id: 'bm1', agentId: 'codex', projectPath: '/app', title: 'Bot main', status: 'ready', attention: 'none', updatedAt: 20, origin: 'bot_main', bot: { botId: 'b1', role: 'main' } },
    { id: 'bw1', agentId: 'codex', projectPath: '/app', title: 'Worker', status: 'awaiting_permission', attention: 'needs_you', updatedAt: 30, origin: 'bot_work', bot: { botId: 'b1', role: 'work', requestId: 'req-1' } },
  ]);
  assert.deepEqual(listUpdate.sessions.map(s => s.id), ['u1']);
  assert.deepEqual(listUpdate.botSessions.map(s => [s.id, s.origin]), [
    ['bm1', 'bot_main'],
    ['bw1', 'bot_work'],
  ]);

  // Live bot events
  const botChanged = emit(wire, {
    type: 'bot.changed',
    bot: {
      id: 'b1', name: 'Atlas', handle: 'atlas', description: '', avatar: { kind: 'preset', preset: 'fox', palette: 'amber' },
      agentId: 'codex', scope: { level: 'edit', web: false }, limits: { maxConcurrent: 2, maxDaily: 20, timeLimitMinutes: 30, maxUnattendedRounds: 6 },
      targets: [], channels: {}, paused: false, status: 'needs_you',
      activeCount: 1, needsYouCount: 1, todayCount: 1, createdAt: 1, updatedAt: 50,
    },
  });
  assert.equal(botChanged.botChanged?.id, 'b1');
  assert.equal(botChanged.botChanged?.hostId, 'h1');

  const botRemoved = emit(wire, { type: 'bot.removed', botId: 'b1' });
  assert.equal(botRemoved.botRemovedId, 'b1');

  const botReqEvt = emit(wire, {
    type: 'bot.request',
    request: { id: 'req-1', botId: 'b1', title: 'Deploy', source: { kind: 'app' }, status: 'waiting_user', projectName: 'App', targetHostName: 'Desk', createdAt: 1, updatedAt: 2 },
  });
  assert.equal(botReqEvt.botRequest?.status, 'waiting_user');

  const channelsEvt = emit(wire, {
    type: 'bot.channelsChanged',
    channels: [{ channelKey: 'feishu', pluginId: 'feishu', pluginTitle: 'Feishu', channelId: 'feishu', shortLabel: 'FS', status: 'connected', configured: true, enabled: true, config: { enabled: true, ownerIds: [], allowGroupMention: true, allowedChatIds: [] } }],
  });
  assert.equal(channelsEvt.botChannels?.length, 1);

  const onlineEvt = emit(wire, { type: 'bot.hostOnline', hostId: 'h2' });
  assert.deepEqual(onlineEvt, {});

  // Thread entries: bot_dispatch, bot_handoff, bot_change
  const sub = wire.snapshotSession('bm1');
  const snap = respond(wire, sub, {
    session: { id: 'bm1', agentId: 'codex', projectPath: '/app', title: 'Bot main', status: 'ready', attention: 'none', updatedAt: 20, origin: 'bot_main' },
    entries: [
      { id: 'e1', kind: 'bot_dispatch', timestamp: 1, requestId: 'req-1', botId: 'b1', sessionId: 'bw1', title: 'Fix tests', projectPath: '/app', projectName: 'App', targetHostName: 'Desk', agentId: 'codex', status: 'running' },
      { id: 'e2', kind: 'bot_handoff', timestamp: 2, botId: 'b2', botName: 'Scout', botHandle: 'scout', prompt: 'Needs review', status: 'sent', botSessionId: 'bw2' },
      { id: 'e3', kind: 'bot_change', timestamp: 3, action: 'role_edit', botId: 'b1', botName: 'Atlas', target: 'role', summary: 'Updated ROLE.md', outcome: { kind: 'done', botId: 'b1' } },
    ],
    seq: 1,
  });
  assert.equal(snap.thread.entries.length, 3);
  assert.equal(snap.thread.entries[0].kind, 'bot_dispatch');
  assert.equal(snap.thread.entries[0].botDispatch?.sessionId, 'bw1');
  assert.equal(snap.thread.entries[1].kind, 'bot_handoff');
  assert.equal(snap.thread.entries[1].botHandoff?.botName, 'Scout');
  assert.equal(snap.thread.entries[2].kind, 'bot_change');
  assert.equal(snap.thread.entries[2].botChange?.action, 'role_edit');
});

test('BotHelpers collects waiting worker items, extracts pending asks, and merges discovered targets', () => {
  const bot = {
    hostId: 'h1', id: 'b1', name: 'Atlas', handle: 'atlas', description: '',
    avatar: { kind: 'preset', preset: 'fox', palette: 'amber' }, agentId: 'codex',
    scope: { level: 'edit', web: false }, limits: { maxConcurrent: 2, maxDaily: 20, timeLimitMinutes: 30, maxUnattendedRounds: 6 },
    targets: [], channels: {}, paused: false, status: 'needs_you',
    activeCount: 1, needsYouCount: 1, todayCount: 1, createdAt: 1, updatedAt: 100,
  };
  const requests = [{
    hostId: 'h1', id: 'req-1', botId: 'b1', title: 'Run migration',
    source: { kind: 'app' }, status: 'waiting_user', targetHostId: null,
    targetHostName: 'Desk', projectName: 'App',
    sessionId: 'bw1', createdAt: 10, updatedAt: 200,
  }];
  const botSessions = [{
    id: 'h1/bw1', hostId: 'h1', hostName: 'Desk', title: 'Run migration',
    agentId: 'codex', agentName: 'Codex', projectName: 'App',
    phase: 'needs_you', unread: false, pendingRequestCount: 1, updatedAt: 200,
    origin: 'bot_work', bot: { botId: 'b1', role: 'work', requestId: 'req-1' },
  }];
  const hosts = [{
    id: 'h1', hostKey: 'hk1', name: 'Desk', platform: 'win32',
    connection: 'connected', route: 'relay', sessionCount: 1, needsYouCount: 0, runningCount: 0,
  }];

  assert.equal(waitingBotWorkCountForBot('b1', botSessions), 1);
  const waiting = collectWaitingBotWork([bot], requests, botSessions, hosts);
  assert.equal(waiting.length, 1);
  assert.equal(waiting[0].fullSessionId, 'h1/bw1');
  assert.equal(waiting[0].title, 'Run migration');

  const ask = extractPendingAsk('h1', 'bw1', {
    sessionId: 'h1/bw1',
    status: 'awaiting_permission',
    entries: [
      {
        id: 'p1',
        kind: 'permission',
        createdAt: 100,
        permission: {
          requestId: 'perm-1',
          sessionId: 'h1/bw1',
          title: 'Run npm test',
          summary: 'Runs unit tests',
          actionKind: 'execute',
          options: [
            { optionId: 'allow', label: 'Allow', kind: 'allow_once', tone: 'primary' },
            { optionId: 'deny', label: 'Deny', kind: 'reject_once', tone: 'danger' },
          ],
        },
      },
    ],
  });
  assert.equal(ask?.kind, 'permission');
  assert.equal(ask?.requestId, 'perm-1');
  assert.equal(ask?.approveOptionId, 'allow');
  assert.equal(ask?.declineOptionId, 'deny');

  const targets = allDiscoveredBotTargets(
    hosts[0],
    hosts,
    () => true,
    {},
    { h1: [{ id: 'p1', name: 'App', path: '/app' }] },
    { h1: [{ id: 'codex', name: 'Codex' }] },
  );
  assert.equal(targets.length, 1);
  assert.equal(targets[0].isSelf, true);
  assert.equal(targets[0].projects[0].path, '/app');
});

test('parseAgentStartOptions preserves boolean defaultValue (true, false, null, undefined)', () => {
  const parsed = parseAgentStartOptions([
    {
      agentId: 'claude-code',
      config: [
        { id: '__ultracode', category: 'other', name: 'Ultracode', type: 'boolean', value: 'default', defaultValue: true },
        { id: 'fast', category: 'other', name: 'Fast mode', type: 'boolean', value: 'default', defaultValue: false },
        { id: 'pending_ultra', category: 'other', name: 'Pending', type: 'boolean', value: 'default', defaultValue: null },
        { id: 'plain', category: 'other', name: 'Plain', type: 'boolean', value: false },
      ],
    },
  ]);
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].config[0].defaultValue, true);
  assert.equal(parsed[0].config[1].defaultValue, false);
  assert.equal(parsed[0].config[2].defaultValue, null);
  assert.equal(parsed[0].config[3].defaultValue, undefined);
});

test('BotProtocol keeps a pack avatar, and never sends an animal in its place', () => {
  const wire = {
    kind: 'pack',
    packId: 'plush-blobs',
    avatarId: 'moss',
    mode: 'tinted',
    palette: 'sage',
    file: 'pack-idle-1.svg',
    stateFiles: { idle: 'pack-idle-1.svg', working: 'pack-working-1.svg' },
  };
  const avatar = parseBotAvatar(wire);
  assert.deepEqual(avatar, {
    kind: 'pack',
    file: 'pack-idle-1.svg',
    palette: 'sage',
    pack: {
      packId: 'plush-blobs',
      avatarId: 'moss',
      mode: 'tinted',
      stateFiles: { idle: 'pack-idle-1.svg', working: 'pack-working-1.svg' },
    },
  });
  assert.deepEqual(encodeBotChanges({ avatar }).avatar, wire);
  assert.equal(parseBotAvatar({ kind: 'pack', packId: 'p', avatarId: 'a', stateFiles: { idle: 'still.png' } }).file, 'still.png');
  assert.equal(parseBotAvatar({ kind: 'pack', packId: 'p', avatarId: 'a', file: 'a.png' }).pack?.mode, 'fullBleed');
});

test('parseBotRequest decodes failureSeen (false, true, and absent for older hosts)', () => {
  const unseen = parseBotRequest({ id: 'r1', botId: 'b1', status: 'failed', error: 'Boom', failureSeen: false }, 'h1');
  assert.equal(unseen?.failureSeen, false);
  const seen = parseBotRequest({ id: 'r2', botId: 'b1', status: 'failed', error: 'Boom', failureSeen: true }, 'h1');
  assert.equal(seen?.failureSeen, true);
  const legacy = parseBotRequest({ id: 'r3', botId: 'b1', status: 'failed', error: 'Boom' }, 'h1');
  assert.equal(legacy?.failureSeen, undefined);
});
