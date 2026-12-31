import test from 'node:test';
import assert from 'node:assert/strict';
import { openApp } from './app-store.mjs';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { LiveSessions } from '../main/ets/state/LiveSessions.ts';
import * as drafts from '../main/ets/state/ComposerDrafts.ts';
import { HostCallError, HostRequestNotStarted, HostSessions, isUnsentHostRequest } from '../main/ets/state/HostSessions.ts';
import { normalizeLoadedDraft } from '../main/ets/state/DraftTypes.ts';
import { SessionSendCoordinator } from '../main/ets/state/SessionSendCoordinator.ts';
import {
  encodeBotChanges,
  encodeBotChannelBindingPatch,
  encodeBotDraft,
  encodeBotWebhookInput,
  parseBotChannelView,
  parseBotTargetAccessEntry,
  parseBotView,
} from '../main/ets/state/BotProtocol.ts';
import { collectWaitingBotWork, extractPendingAsk } from '../main/ets/state/BotHelpers.ts';
import { buildGlobalNeedItems } from '../main/ets/state/RequestStore.ts';
import { AttachmentDraft, restoredTile } from '../main/ets/state/AttachmentDraft.ts';
import { withSessionChanges, withThread } from '../main/ets/state/SessionUpdates.ts';
import { isSessionPending, pendingAskReadKey } from '../main/ets/state/RequestStore.ts';

const sampleBotWire = (overrides = {}) => ({
  id: 'bot-dev',
  name: 'Dev Manager',
  handle: 'dev',
  description: 'Manages PRs',
  avatar: { kind: 'preset', preset: 'fox', palette: 'fox' },
  agentId: 'claude-code',
  grants: [
    { kind: 'project', hostId: null, hostName: 'Mac', path: '/repo', name: 'repo', level: 'commands' },
    { kind: 'ssh', serverId: 'srv-1', name: 'prod', level: 'read' },
  ],
  ownerPermissionMode: 'auto',
  targets: [],
  scope: { level: 'commands', web: false },
  limits: { maxConcurrent: 4, maxDaily: 50, timeLimitMinutes: 60, maxUnattendedRounds: 10 },
  paused: false,
  mainSessionId: 's-main',
  defaultChatId: 'c-main',
  chats: [
    { id: 'c-main', kind: 'main', sessionId: 's-main', title: 'Main', archived: false, createdAt: 1, updatedAt: 10 },
    { id: 'c-2', kind: 'user', sessionId: 's-2', title: 'Release', archived: false, createdAt: 2, updatedAt: 20, level: 'write' },
  ],
  chatLevel: 'commands',
  notify: { waiting: true, done: false, failed: true },
  collab: { acceptHandoffs: true, private: true, exceptions: ['bot-qa'] },
  createdBy: { kind: 'user', at: 100 },
  lastWorkAt: 500,
  lastFinishedAt: 450,
  idleDismissedAt: 400,
  createdAt: 100,
  updatedAt: 500,
  roleMarkdown: '# Dev',
  status: 'idle',
  unread: true,
  activeCount: 0,
  needsYouCount: 0,
  pendingHostCount: 0,
  todayCount: 1,
  memoryCount: 3,
  webhookBaseUrl: 'https://hooks.kettu.sh/u/dev',
  webhooks: [
    { id: 'wh-1', name: 'Sentry', instruction: 'Triage', maxLevel: 'full', enabled: true, createdAt: 10, secretAt: 10 },
  ],
  webhookDeliveries: [
    { id: 'wd-1', webhookId: 'wh-1', at: 20, status: 'accepted', outcome: 'opened', requestId: 'req-1' },
  ],
  channelReplies: [
    { id: 'cr-1', chatId: 'c-grp', sessionId: 's-grp', entryId: 'e-1', channelKey: 'plugin:fs:chat', chatTitle: 'Ops', createdAt: 30 },
  ],
  handoffs: [
    { id: 'ho-1', fromBotId: 'bot-qa', toBotId: 'bot-dev', fromSessionId: 's-qa', title: 'Fix test', chain: ['bot-qa', 'bot-dev'], status: 'running', createdAt: 40 },
  ],
  grantAsks: [
    { sessionId: 's-2', entryId: 'e-ta', projectName: 'repo', hostName: 'Mac', level: 'write', expiresAt: 9999, ssh: { alias: 'prod', level: 'exec' } },
  ],
  pausedCalls: [
    { id: 'pc-1', at: 50, source: 'webhook', title: 'Sentry', text: 'Spike' },
  ],
  ...overrides,
});

const sampleReqWire = (overrides = {}) => ({
  id: 'req-1',
  botId: 'bot-dev',
  title: 'Fix CI',
  prompt: 'Investigate red check',
  source: { kind: 'webhook', webhookId: 'wh-1', webhookKey: 'sentry', asked: 'Crash spike' },
  targetHostId: null,
  targetHostName: 'Mac',
  targetPlatform: 'darwin',
  projectPath: '/repo',
  projectName: 'repo',
  agentId: 'claude-code',
  effort: 'high',
  scope: { level: 'commands', web: false },
  permissionMode: 'auto',
  level: 'commands',
  worktree: true,
  branch: 'fix/ci',
  sessionId: 's-work',
  status: 'delivered',
  createdAt: 1000,
  updatedAt: 2000,
  endedAt: 1900,
  taskId: 'task-1',
  attempt: 2,
  queueAt: 950,
  delivery: {
    summary: 'Fixed flaky check',
    checks: [{ name: 'test', ok: true, count: 12 }],
    steps: [{ kind: 'push', state: 'done' }],
    base: 'dev',
    added: 10,
    removed: 2,
    files: 1,
    reportedAt: 1900,
  },
  ...overrides,
});

test('LiveSessions decodes all 8 new bot_* thread entries and bot-layer memory entries', () => {
  const wire = new LiveSessions('h1', 'Mac');
  const [watchReq, openReq] = wire.openSession('s-main');
  wire.receive({ type: 'response', id: watchReq.id, result: null });
  const update = wire.receive({
    type: 'response',
    id: openReq.id,
    result: {
      session: { id: 's-main', agentId: 'claude-code', status: 'ready', updatedAt: 10 },
      seq: 1,
      entries: [
        {
          kind: 'bot_target_access', id: 'e1', botId: 'b1', botName: 'Dev', botHandle: 'dev',
          hostId: null, hostName: 'Mac', platform: 'darwin', online: true, alreadyAuthorizedHost: false,
          requestedProjectPath: '/repo', requestedProjectName: 'repo', requestedFolder: false,
          availableProjects: [{ path: '/repo', name: 'repo' }], existingProjects: [], reason: 'Run tests',
          level: 'commands', expiresAt: 999,
          outcome: { decision: 'allow_permanent', projectMode: 'selected_projects', projectPaths: ['/repo'], level: 'commands' },
          device: { id: 'd1', name: 'Phone' },
        },
        {
          kind: 'bot_ssh_access', id: 'e2', botId: 'b1', botName: 'Dev', serverId: 's1', alias: 'prod-1',
          endpoint: 'root@10.0.0.1', production: true, current: 'read', level: 'exec',
          reason: 'Restart daemon', expiresAt: 999,
          outcome: { decision: 'allow_once', level: 'exec' },
        },
        {
          kind: 'bot_work_request', id: 'e3', workSessionId: 'ws1', workSessionTitle: 'Fix auth',
          workAgentId: 'claude-code', workHostId: null, workHostName: 'Mac', toolTitle: 'Bash',
          toolKind: 'execute', locations: [{ path: '/repo/a.ts', line: 12 }], rawInput: 'npm test',
          permission: { requestId: 'p1', options: [{ id: 'once', name: 'Allow once', kind: 'allow_once' }, { id: 'deny', name: 'Deny', kind: 'reject_once' }] },
          permissionResult: null, reason: 'Run unit tests',
        },
        {
          kind: 'bot_channel_reply', id: 'e4', botId: 'b1', replyId: 'r1', channelKey: 'plugin:feishu:chat',
          channelTitle: 'Feishu', chatTitle: 'Dev Group', sendAs: 'Dev Bot',
          ask: { senderLabel: 'Alice', text: 'Is release green?' }, body: 'Fixed it.', state: 'waiting',
        },
        {
          kind: 'bot_receipt', id: 'e5', botId: 'b1',
          jobs: [{
            requestId: 'req1', title: 'Fix bug', agentId: 'claude-code', targetHostId: null,
            targetHostName: 'Mac', projectPath: '/repo', projectName: 'repo', branch: 'fix/a',
            level: 'commands', sessionId: 's1', status: 'running',
          }],
        },
        {
          kind: 'bot_notice', id: 'e6', botId: 'b1', requestId: 'req2', sourceKind: 'webhook',
          sourceLabel: 'Sentry', senderLabel: 'sentry-bot', asked: 'Crash spike',
          job: {
            requestId: 'req2', title: 'Investigate crash', agentId: 'claude-code', targetHostId: null,
            targetHostName: 'Mac', projectPath: '/repo', projectName: 'repo', sessionId: 's2', status: 'queued',
          },
        },
        { kind: 'bot_event', id: 'e7', botId: 'b1', botName: 'Dev', event: 'paused', at: 12345 },
        {
          kind: 'bot_delivery', id: 'e8', botId: 'b1', requestId: 'req1', title: 'Fix bug',
          projectName: 'repo', projectPath: '/repo', targetHostId: null, branch: 'fix/a', sessionId: 's1',
          delivery: {
            summary: 'Added guard', checks: [{ name: 'test', ok: true, count: 42 }], checksMs: 1200,
            rule: 'push & PR', steps: [{ kind: 'push', state: 'done' }, { kind: 'pr', state: 'running', pr: 12 }],
            base: 'dev', added: 18, removed: 4, files: 2, reportedAt: 5000,
          },
        },
        {
          kind: 'memory', id: 'e9', layer: 'bot', action: 'remember', title: 'Always run swift test',
          status: 'written', undo: 'u-bot',
        },
      ],
    },
  });

  const byId = Object.fromEntries(update.thread.entries.map(e => [e.id, e]));
  assert.equal(byId.e1.kind, 'bot_target_access');
  assert.equal(byId.e1.botTargetAccess.outcome.kind, 'allowed');
  assert.equal(byId.e1.botTargetAccess.outcome.permanent, true);
  assert.deepEqual(byId.e1.botTargetAccess.outcome.projectPaths, ['/repo']);

  assert.equal(byId.e2.kind, 'bot_ssh_access');
  assert.equal(byId.e2.botSshAccess.production, true);
  assert.equal(byId.e2.botSshAccess.outcome.kind, 'allowed');
  assert.equal(byId.e2.botSshAccess.outcome.permanent, false);
  assert.equal(byId.e2.botSshAccess.outcome.level, 'exec');

  assert.equal(byId.e3.kind, 'bot_work_request');
  assert.equal(byId.e3.botWorkRequest.permission.options.length, 2);
  assert.equal(kit.botWorkRequestWaits(byId.e3.botWorkRequest), true);

  assert.equal(byId.e4.kind, 'bot_channel_reply');
  assert.equal(byId.e4.botChannelReply.ask.senderLabel, 'Alice');
  assert.equal(byId.e4.botChannelReply.state, 'waiting');

  assert.equal(byId.e5.kind, 'bot_receipt');
  assert.equal(byId.e5.botReceipt.jobs[0].branch, 'fix/a');

  assert.equal(byId.e6.kind, 'bot_notice');
  assert.equal(byId.e6.botNotice.sourceKind, 'webhook');
  assert.equal(byId.e6.botNotice.job.requestId, 'req2');

  assert.equal(byId.e7.kind, 'bot_event');
  assert.equal(byId.e7.botEvent.event, 'paused');

  assert.equal(byId.e8.kind, 'bot_delivery');
  assert.equal(byId.e8.botDelivery.delivery.steps[1].pr, 12);

  assert.equal(byId.e9.kind, 'memory');
  assert.equal(byId.e9.memoryWrite.layer, 'bot');
  assert.equal(byId.e9.memoryWrite.status, 'written');
});

test('Bot changes distinguish following the agent from an untouched chat level', () => {
  assert.deepEqual(encodeBotChanges({ chatLevel: null }), { chatLevel: null });
  assert.deepEqual(encodeBotChanges({ name: 'Renamed' }), { name: 'Renamed' });
  assert.equal(parseBotView({ ...sampleBotWire(), chatLevel: null }, 'h1').chatLevel, undefined);
});

test('BotProtocol encodes and decodes v2 BotView, BotCollab private key, 1:1 Channels, and Webhooks', () => {
  const bot = parseBotView(sampleBotWire(), 'h1');
  assert.equal(bot.collab.isPrivate, true);
  assert.deepEqual(bot.collab.exceptions, ['bot-qa']);
  assert.equal(bot.unread, true);
  assert.equal(bot.webhooks[0].maxLevel, 'full');
  assert.equal(bot.grantAsks[0].ssh.level, 'exec');
  assert.equal(bot.handoffs[0].status, 'running');
  assert.equal(bot.pausedCalls[0].source, 'webhook');

  const encodedDraft = encodeBotDraft({
    name: 'Dev',
    agentId: 'antigravity',
    grants: [{ kind: 'computer', hostId: null, level: 'commands' }],
    ownerPermissionMode: 'auto',
    chatLevel: 'write',
    createdBy: { kind: 'bot', at: 100, botId: 'b0' },
  });
  assert.equal(encodedDraft.ownerPermissionMode, 'auto');
  assert.equal(encodedDraft.chatLevel, 'write');
  assert.equal(encodedDraft.grants[0].kind, 'computer');
  assert.equal(encodedDraft.createdBy.botId, 'b0');

  const encodedChanges = encodeBotChanges({
    collab: { acceptHandoffs: false, isPrivate: true, exceptions: ['b2'] },
    notify: { waiting: true, done: false, failed: true },
    chatLevel: 'full',
  });
  assert.equal(encodedChanges.collab.private, true);
  assert.equal(encodedChanges.notify.done, false);
  assert.equal(encodedChanges.chatLevel, 'full');

  const bindPatch = encodeBotChannelBindingPatch({
    enabled: true,
    replyMode: 'review_first',
    replyLength: 'summary',
    maxLevel: 'full',
    hasStart: true,
    start: null,
    hasProject: true,
    project: { hostId: null, path: '/repo', name: 'repo' },
  });
  assert.equal(bindPatch.maxLevel, 'full');
  assert.equal(bindPatch.start, null);
  assert.equal(bindPatch.project.path, '/repo');

  const whInput = encodeBotWebhookInput({
    name: 'CI',
    maxLevel: 'full',
    hasCallbackUrl: true,
    callbackUrl: null,
    hasProject: true,
    project: null,
  });
  assert.equal(whInput.maxLevel, 'full');
  assert.equal(whInput.callbackUrl, null);
  assert.equal(whInput.project, null);

  const ch = parseBotChannelView({
    channelKey: 'plugin:feishu:chat',
    pluginId: 'feishu',
    pluginTitle: 'Feishu',
    channelId: 'chat',
    shortLabel: 'FS',
    capabilities: { direct: true, group: true, sharedApp: false },
    mode: 'connections',
    connection: {
      noun: { en: 'Feishu Bot', 'zh-CN': '飞书机器人' },
      fields: [
        { key: 'appId', type: 'string', title: 'App ID', required: true, default: 'cli_' },
        { key: 'webhook', type: 'url', title: 'URL', descriptions: { en: 'Callback URL' } },
      ],
      ownerIdentity: 'platform',
    },
    connections: [
      {
        id: 'conn-1', botId: 'bot-dev', identity: { id: 'ou_1', label: 'Dev Bot' },
        fields: { appId: 'cli_123' }, set: ['appId', 'appSecret'], active: true, state: 'connected',
        conflict: false, owners: [{ id: 'u1', label: 'Owner', pairedAt: 100 }],
        groups: [{ chatId: 'oc_1', title: 'Release', state: 'asking', at: 200, ask: { senderLabel: 'Bob', text: 'Hi', at: 200 } }],
      },
    ],
  }, 'h1');
  assert.equal(ch.mode, 'connections');
  assert.equal(ch.connection.fields[0].required, true);
  assert.equal(ch.connection.fields[0].defaultText, 'cli_');
  assert.equal(ch.connection.fields[1].type, 'url');
  assert.equal(ch.connections[0].groups[0].ask.senderLabel, 'Bob');
});

test('LiveSessions encodes and decodes all 38+ Bots v2, Managed SSH, and Memory RPCs', () => {
  const wire = new LiveSessions('h1', 'Mac');
  const botJson = sampleBotWire();
  const reqJson = sampleReqWire();

  const roundTrip = (req, expectedMethod, result, checkParams) => {
    assert.equal(req.method, expectedMethod);
    if (checkParams) checkParams(req.params);
    return wire.receive({ type: 'response', id: req.id, result });
  };

  // Lifecycle & Visibility & SSH
  assert.equal(roundTrip(wire.getBot('bot-dev'), 'bots.get', botJson, p => assert.equal(p.botId, 'bot-dev')).botChanged.id, 'bot-dev');
  roundTrip(wire.showBot('bot-dev', 's-main'), 'bots.show', null, p => {
    assert.equal(p.botId, 'bot-dev');
    assert.equal(p.chatSessionId, 's-main');
  });
  roundTrip(wire.showBot(null), 'bots.show', null, p => assert.equal(p.botId, null));
  assert.equal(roundTrip(wire.exportBot('bot-dev'), 'bots.export', { fileName: 'dev.zip', bytes: 'UEsDBAo=' }).botExport.fileName, 'dev.zip');
  roundTrip(wire.moveBotHome('bot-dev', 'h2'), 'bots.moveHome', null, p => assert.equal(p.hostId, 'h2'));
  assert.equal(roundTrip(wire.dismissIdleBots(['b1', 'b2']), 'bots.dismissIdle', { dismissed: 2 }).botDismissedIdleCount, 2);
  assert.equal(roundTrip(wire.uploadBotAvatar('bot-dev', 'image/png', 'AAAA', { x: 0.1, y: 0.2, scale: 1.5 }), 'bots.uploadAvatar', botJson, p => {
    assert.equal(p.mimeType, 'image/png');
    assert.deepEqual(p.crop, { x: 0.1, y: 0.2, scale: 1.5 });
  }).botChanged.id, 'bot-dev');
  assert.deepEqual(roundTrip(wire.checkBotFolder(null, '/tmp/work'), 'bots.checkFolder', { ok: true, path: '/tmp/work', name: 'work' }).botCheckFolder, { ok: true, path: '/tmp/work', name: 'work' });
  assert.equal(roundTrip(wire.checkBotFolder('h2', '/etc'), 'bots.checkFolder', { ok: false, code: 'forbidden', reason: 'System dir' }).botCheckFolder.ok, false);
  assert.equal(roundTrip(wire.getSshVault(), 'sshVault.get', {
    enabled: true,
    servers: [{ id: 's1', alias: 'prod', host: '1.2.3.4', port: 22, username: 'ops', tier: 'production' }],
  }).sshVaultSnapshot.servers[0].alias, 'prod');

  // Multi-chat
  assert.equal(roundTrip(wire.newBotChat('bot-dev'), 'bots.newChat', { chatId: 'c-new', bot: botJson }).botNewChat.chatId, 'c-new');
  assert.equal(roundTrip(wire.sendBotChat('bot-dev', 'c-new', 'Hello', [], { agentId: 'codex', mode: 'agent' }), 'bots.sendChat', { sessionId: 's-new', bot: botJson }, p => {
    assert.equal(p.chatId, 'c-new');
    assert.deepEqual(p.start, { agentId: 'codex', mode: 'agent' });
  }).botSendMain.sessionId, 's-new');
  assert.equal(roundTrip(wire.archiveBotChat('bot-dev', 'c-2'), 'bots.archiveChat', botJson).botChanged.id, 'bot-dev');
  assert.equal(roundTrip(wire.restoreBotChat('bot-dev', 'c-2'), 'bots.restoreChat', botJson).botChanged.id, 'bot-dev');
  assert.equal(roundTrip(wire.deleteBotChat('bot-dev', 'c-2'), 'bots.deleteChat', botJson).botChanged.id, 'bot-dev');
  assert.equal(roundTrip(wire.renameBotChat('bot-dev', 'c-2', 'Sprint'), 'bots.renameChat', botJson, p => assert.equal(p.title, 'Sprint')).botChanged.id, 'bot-dev');
  assert.equal(roundTrip(wire.setBotDefaultChat('bot-dev', 'c-2'), 'bots.setDefaultChat', botJson).botChanged.id, 'bot-dev');
  assert.equal(roundTrip(wire.setBotChatLevel('bot-dev', 'c-2', 'write'), 'bots.setChatLevel', botJson, p => assert.equal(p.level, 'write')).botChanged.id, 'bot-dev');

  // Tasks, Delivery, Copy
  assert.equal(roundTrip(wire.botDeliveryAction('req-1', 'push_pr'), 'bots.deliveryAction', reqJson, p => assert.equal(p.action, 'push_pr')).botRequest.id, 'req-1');
  assert.equal(roundTrip(wire.moveBotRequest('req-1', 'h2'), 'bots.moveRequest', reqJson, p => assert.equal(p.hostId, 'h2')).botRequest.id, 'req-1');
  assert.equal(roundTrip(wire.moveBotRequestToFront('req-1'), 'bots.moveToFront', reqJson).botRequest.id, 'req-1');
  assert.equal(roundTrip(wire.archiveBotRequests(['req-1']), 'bots.archiveRequests', { requests: [sampleReqWire({ archivedAt: 3000 })] }).botRequests[0].archivedAt, 3000);
  assert.equal(roundTrip(wire.unarchiveBotRequests(['req-1']), 'bots.unarchiveRequests', { requests: [reqJson] }).botRequests[0].archivedAt, undefined);
  const copied = roundTrip(wire.copyBotWorkAsMySession('s-work'), 'bots.copyAsMySession', {
    session: { id: 's-copy', agentId: 'claude-code', projectPath: '/repo', title: 'Copied', updatedAt: 10 },
    hostId: 'h2',
  });
  assert.equal(copied.botCopiedSession.session.id, 's-copy');
  assert.equal(copied.botCopiedSession.session.hostId, 'h2');
  roundTrip(wire.answerBotChange('s1', 'e1', 'confirm', true, 'bot-new'), 'bots.answerChange', null, p => {
    assert.equal(p.createdBotId, 'bot-new');
  });

  // Space & External Memory Proposals
  const space = roundTrip(wire.botSpaceList('bot-dev'), 'bots.spaceList', {
    botId: 'bot-dev', displayPath: '~/bots/dev', totalBytes: 512,
    notes: [{ name: 'plan.md', path: 'notes/plan.md', kind: 'file', size: 120, updatedAt: 10 }],
    inbox: [], temp: [],
  });
  assert.equal(space.botSpaceList.notes[0].name, 'plan.md');
  assert.equal(roundTrip(wire.botSpaceAdd('bot-dev', 'spec.txt'), 'bots.spaceAdd', {
    name: 'spec.txt', path: 'inbox/spec.txt', kind: 'file', size: 10, updatedAt: 10,
  }, p => assert.equal(p.bytes, null)).botSpaceEntry.path, 'inbox/spec.txt');
  const props = roundTrip(wire.botMemoryProposals('bot-dev'), 'bots.memoryProposals', [
    { sessionId: 's-grp', entryId: 'e-m1', title: 'Deploy rule', action: 'update', targetTitle: 'Original', digest: 'v1', body: 'Friday\nSaturday' },
    { sessionId: 's-grp', entryId: 'e-m2', title: 'Partial', body: 'Friday', bodyIncomplete: true },
    { sessionId: 's-grp', entryId: 'e-m3', title: 'Legacy' },
  ]);
  const proposals = props.botMemoryProposals.proposals;
  assert.equal(proposals[0].id, 's-grp:e-m1');
  assert.equal(proposals[0].body, 'Friday\nSaturday');
  assert.equal(proposals[0].action, 'update');
  assert.equal(proposals[0].targetTitle, 'Original');
  assert.equal(proposals[0].digest, 'v1');
  assert.equal(proposals[1].bodyIncomplete, true);
  assert.equal(proposals[2].body, undefined);
  roundTrip(wire.answerBotMemoryProposal('bot-dev', 's-grp', 'e-m1', true, proposals[0].digest), 'bots.answerMemoryProposal', null, p => {
    assert.equal(p.decision, 'remember');
    assert.equal(p.digest, 'v1');
  });

  // All 8 Memory RPCs
  const ov = roundTrip(wire.memoryOverview(), 'memory.overview', {
    enabled: true,
    global: [{ id: 'g1', title: 'Concise', description: 'Short replies', body: 'Keep brief', createdAt: 10, updatedAt: 20 }],
    projects: [{ path: '/repo/app', count: 2 }],
    importable: 3,
  });
  assert.equal(ov.memoryOverview.enabled, true);
  assert.equal(ov.memoryOverview.projects[0].name, 'app');
  assert.equal(roundTrip(wire.listMemory(kit.botMemoryScope('bot-dev')), 'memory.list', [
    { id: 'bm1', title: 'CI', description: 'Run fast', body: 'pnpm test', updatedAt: 50 },
  ], p => assert.deepEqual(p.scope, { layer: 'bot', botId: 'bot-dev' })).memoryEntries[0].createdAt, 50);
  assert.equal(roundTrip(wire.saveMemory(kit.projectMemoryScope('/repo'), null, { title: 'T', description: 'D', body: 'B' }), 'memory.save', {
    id: 'm2', title: 'T', description: 'D', body: 'B', createdAt: 1, updatedAt: 1,
  }, p => {
    assert.deepEqual(p.scope, { layer: 'project', project: '/repo' });
    assert.equal(p.id, null);
  }).memoryEntry.id, 'm2');
  roundTrip(wire.removeMemory(kit.globalMemoryScope(), 'g1'), 'memory.remove', null, p => assert.equal(p.scope.layer, 'global'));
  assert.equal(roundTrip(wire.moveMemoryToGlobal('/repo', 'm2'), 'memory.moveToGlobal', {
    id: 'g2', title: 'T', description: 'D', body: 'B', createdAt: 1, updatedAt: 2,
  }).memoryEntry.id, 'g2');
  roundTrip(wire.setMemoryEnabled(false), 'memory.setEnabled', null, p => assert.equal(p.enabled, false));
  const scan = roundTrip(wire.memoryImportScan(), 'memory.importScan', {
    sources: [{ agentId: 'claude-code', project: '/repo/x', entries: [{ key: 'k1', title: 'Pref', aboutUser: true }] }],
  });
  assert.equal(scan.memoryImportScan.sources[0].projectName, 'x');
  assert.equal(roundTrip(wire.importMemory(scan.memoryImportScan.sources, ['k1']), 'memory.import', {
    imported: 1, skipped: 0, global: 1,
  }, p => {
    assert.deepEqual(p.sources, [{ agentId: 'claude-code', project: '/repo/x' }]);
    assert.deepEqual(p.global, ['k1']);
  }).memoryImportResult.global, 1);

  // 1:1 Channels & Webhooks
  assert.equal(roundTrip(wire.connectBotChannel('bot-dev', 'plugin:tg:bot', { token: 'secret' }), 'bots.channelConnect', botJson, p => {
    assert.deepEqual(p.credentials, { token: 'secret' });
  }).botChanged.id, 'bot-dev');
  assert.equal(roundTrip(wire.disconnectBotChannel('bot-dev', 'plugin:tg:bot'), 'bots.channelDisconnect', botJson).botChanged.id, 'bot-dev');
  roundTrip(wire.unbindBotChannelOwner('bot-dev', 'plugin:tg:bot', 'u1'), 'bots.channelOwnerUnbind', null, p => assert.equal(p.ownerId, 'u1'));
  roundTrip(wire.answerBotChannelGroup('bot-dev', 'plugin:fs:chat', 'oc_1', true), 'bots.channelGroupAnswer', null, p => assert.equal(p.join, true));
  roundTrip(wire.removeBotChannelGroup('bot-dev', 'plugin:fs:chat', 'oc_1'), 'bots.channelGroupRemove', null, p => assert.equal(p.chatId, 'oc_1'));
  assert.equal(roundTrip(wire.answerBotChannelReply('bot-dev', 'r1', true, 'Edited'), 'bots.channelReplyAnswer', botJson, p => {
    assert.equal(p.action, 'send');
    assert.equal(p.text, 'Edited');
  }).botChanged.id, 'bot-dev');
  assert.equal(roundTrip(wire.testBotChannel('plugin:tg:bot', 'bot-dev'), 'bots.channelTest', { ok: true, label: '@dev', conflict: true }, p => {
    assert.equal(p.botId, 'bot-dev');
  }).botChannelTest.conflict, true);
  assert.equal(roundTrip(wire.startBotChannelPairing('plugin:tg:bot', 'bot-dev'), 'bots.channelPairStart', { code: '123456', expiresAt: 999 }, p => {
    assert.equal(p.botId, 'bot-dev');
  }).botPairingCode.code, '123456');

  assert.equal(roundTrip(wire.createBotWebhook('bot-dev', { name: 'CI', instruction: 'Check', maxLevel: 'write' }), 'bots.webhookCreate', {
    bot: botJson, webhookId: 'wh-2', url: 'https://hooks.kettu.sh/wh-2', secret: 'sec_123',
  }).botWebhookSecret.secret, 'sec_123');
  assert.equal(roundTrip(wire.updateBotWebhook('bot-dev', 'wh-2', { enabled: false }), 'bots.webhookUpdate', botJson).botChanged.id, 'bot-dev');
  assert.equal(roundTrip(wire.rotateBotWebhook('bot-dev', 'wh-2'), 'bots.webhookRotate', {
    bot: botJson, webhookId: 'wh-2', url: 'https://hooks.kettu.sh/wh-2', secret: 'sec_456',
  }).botWebhookSecret.secret, 'sec_456');
  assert.equal(roundTrip(wire.removeBotWebhook('bot-dev', 'wh-2'), 'bots.webhookRemove', botJson).botChanged.id, 'bot-dev');

  // In-session Bot approvals
  roundTrip(wire.answerBotTargetAccess('s-1', 'e-1', 'allow_permanent', 'selected_projects', ['/repo'], 'write'), 'sessions.answerBotTargetAccess', null, p => {
    assert.equal(p.decision, 'allow_permanent');
    assert.deepEqual(p.projectPaths, ['/repo']);
    assert.equal(p.level, 'write');
  });
  roundTrip(wire.answerBotSshAccess('s-1', 'e-2', 'allow_once', 'exec'), 'sessions.answerBotSshAccess', null, p => {
    assert.equal(p.decision, 'allow_once');
    assert.equal(p.level, 'exec');
  });
});

test('HostSessions publishes bot.memoryProposals, bot.targetsChanged, and sshVault.changed live events', () => {
  const published = [];
  const hs = new HostSessions('h1', 'Mac', async () => {}, (u) => published.push(u));
  hs.receive({ type: 'event', event: { type: 'bot.memoryProposals', botId: 'b1', proposals: [{ sessionId: 's1', entryId: 'e1', title: 'Rule' }] } });
  hs.receive({ type: 'event', event: { type: 'bot.targetsChanged' } });
  hs.receive({
    type: 'event',
    event: {
      type: 'sshVault.changed',
      snapshot: { enabled: true, servers: [{ id: 'srv-1', alias: 'prod', host: '10.0.0.1', port: 22, username: 'root', tier: 'production' }] },
    },
  });
  assert.equal(published.length, 3);
  assert.equal(published[0].botMemoryProposals.botId, 'b1');
  assert.equal(published[0].botMemoryProposals.proposals[0].title, 'Rule');
  assert.equal(published[1].botTargetsChanged, true);
  assert.equal(published[2].sshVaultSnapshot.servers[0].alias, 'prod');
});

test('HostConnection allows binary upload stream for bots.spaceAdd with params.bytes=null', async () => {
  const sentFrames = [];
  const conn = new kit.HostConnection(
    { dial: async () => { throw new Error('unused'); } },
    { appVersion: '0.1.0', osVersion: 'HarmonyOS', device: { name: 'Test', model: 'Phone' } },
    { onReceive: () => {}, onClose: () => {}, onState: () => {} },
  );
  // Inject connected state & mock channel to test upload framing directly.
  conn.online = true;
  conn.bytesSupported = true;
  conn.channel = { send: async (frame) => { sentFrames.push(frame); } };

  const payload = new Uint8Array([1, 2, 3, 4]);
  await conn.send(JSON.stringify({ type: 'request', id: 7, method: 'bots.spaceAdd', params: { botId: 'b1', name: 'a.bin', bytes: null } }), payload);

  assert.equal(sentFrames[0].kind, 'json');
  assert.equal(sentFrames[0].value.type, 'stream.open');
  assert.equal(sentFrames[0].value.stream, 1);
  assert.equal(sentFrames[0].value.size, 4);
  assert.equal(sentFrames[1].kind, 'bytes');
  assert.equal(sentFrames[2].value.type, 'stream.end');
  assert.equal(sentFrames[3].value.method, 'bots.spaceAdd');
  assert.deepEqual(sentFrames[3].value.params.bytes, { $stream: 1 });

  await assert.rejects(
    conn.send(JSON.stringify({ type: 'request', id: 8, method: 'bots.spaceAdd', params: { botId: 'b1', name: 'a.bin', bytes: 'nope' } }), payload),
    /bots\.spaceAdd/,
  );
});

test('BotHelpers and RequestStore surface v2 pending asks and delivery-awaiting Bot work', () => {
  const targetAsk = extractPendingAsk('h1', 's1', {
    sessionId: 's1',
    entries: [{
      id: 'e1', kind: 'bot_target_access', createdAt: 1,
      botTargetAccess: {
        id: 'e1', botId: 'b1', botName: 'Dev', botHandle: 'dev', hostName: 'Mac',
        platform: 'darwin', online: true, alreadyAuthorizedHost: false, requestedProjectName: 'api',
        availableProjects: [], existingProjects: [], reason: 'Run tests', level: 'commands', expiresAt: 999,
      },
    }],
    queuedMessages: [],
  });
  assert.equal(targetAsk.kind, 'bot_target_access');
  assert.match(targetAsk.headline, /api/);

  const sshAsk = extractPendingAsk('h1', 's1', {
    sessionId: 's1',
    entries: [{
      id: 'e2', kind: 'bot_ssh_access', createdAt: 2,
      botSshAccess: {
        id: 'e2', botId: 'b1', botName: 'Dev', serverId: 'srv-1', alias: 'prod-1',
        endpoint: 'root@prod', production: true, current: 'none', level: 'exec', reason: 'Deploy', expiresAt: 999,
      },
    }],
    queuedMessages: [],
  });
  assert.equal(sshAsk.kind, 'bot_ssh_access');
  assert.match(sshAsk.headline, /prod-1/);

  const bot = parseBotView(sampleBotWire(), 'h1');
  const deliveryReq = {
    id: 'req-del', hostId: 'h1', botId: 'bot-dev', title: 'Ship patch', prompt: '',
    source: { kind: 'main' }, targetHostId: null, targetHostName: 'Mac', targetPlatform: 'darwin',
    projectPath: '/repo', projectName: 'repo', agentId: 'claude-code', scope: { level: 'commands', web: false },
    worktree: true, sessionId: 's-del', status: 'delivered', createdAt: 100, updatedAt: 200,
    delivery: { summary: 'Ready', checks: [], steps: [], reportedAt: 200 },
  };
  const hosts = [{ id: 'h1', name: 'Mac', platform: 'darwin', version: '0.1.51', connection: 'direct', latencyMs: 1, addresses: [], activeSessions: 0, needsYouCount: 0, pairedAt: 1 }];
  const waiting = collectWaitingBotWork([bot], [deliveryReq], [], hosts);
  assert.equal(waiting.length, 1);
  assert.equal(waiting[0].fullSessionId, 'h1/s-del');

  const needsOf = (request, botSessions = [], pendingAsks = {}) => buildGlobalNeedItems({
    hosts,
    hostOnline: () => true,
    sessions: [],
    subSessions: [],
    tasks: [],
    taskSessions: [],
    bots: [bot],
    botRequests: [request],
    botSessions,
    pendingAsks,
  });
  const work = {
    id: 'h1/s-del', hostId: 'h1', hostName: 'Mac', title: 'Ship patch', agentId: 'claude-code', agentName: 'Claude Code',
    projectPath: '/repo', projectName: 'repo', status: 'idle', phase: 'idle', pendingRequestCount: 0, updatedAt: 200,
    origin: 'bot_work', bot: { botId: 'bot-dev', requestId: 'req-del' },
  };

  // The delivery is an item of its own in Overview, so it is no request beside that.
  assert.equal(kit.isPendingBotWorktreeDelivery(deliveryReq), true);
  assert.deepEqual(needsOf(deliveryReq), []);
  assert.deepEqual(needsOf(deliveryReq, [work]), []);
  assert.deepEqual(needsOf({ ...deliveryReq, supersededBy: 'req-next' }), []);

  // Work that asks something is still listed, delivered or not.
  const asks = needsOf(deliveryReq, [{ ...work, phase: 'needs_you', pendingRequestCount: 1 }]);
  assert.deepEqual(asks.map((item) => [item.kind, item.sessionId]), [['bot_work', 'h1/s-del']]);
  const read = needsOf(deliveryReq, [], {
    'h1/s-del': { requests: [{ id: 'r1', entryId: 'e1', kind: 'permission' }], answeredHere: false, loading: false, readKey: '' },
  });
  assert.deepEqual(read.map((item) => item.id), ['h1/s-del::r1']);
  const waits = needsOf({ ...deliveryReq, status: 'waiting_user', delivery: undefined });
  assert.deepEqual(waits.map((item) => [item.kind, item.sessionId]), [['bot_work', 'h1/s-del']]);
});

test('AppStore coordinates BotScreens visibility, optimistic unread clearing, and stale unread suppression', async () => {
  const source = stripTypeScriptTypes(readFileSync(new URL('../main/ets/state/AppStore.ets', import.meta.url), 'utf8')
    .replace(/^@Observed\r?\n/gm, ''))
    .replace(/^import[\s\S]*?;\r?\n/gm, '').replace(/^export /gm, '');
  const factory = new Function(...Object.keys(kit), 'HostSessions', 'AttachmentDraft', 'restoredTile', 'withSessionChanges', 'withThread',
    'buildGlobalNeedItems', 'isSessionPending', 'pendingAskReadKey', 'showAppToast', 'askLinkConfirmation', 'writeAppearancePref',
    'APPEARANCE_KEY_HOST_FILTER', 'APPEARANCE_KEY_HOME_BOT_ORDER',
    'util', ...Object.keys(drafts), 'PreferencesDraftStorage', 'normalizeLoadedDraft', 'SessionSendCoordinator', source + '\nreturn AppStore;');
  const Store = factory(...Object.values(kit), HostSessions, AttachmentDraft, restoredTile, withSessionChanges, withThread,
    buildGlobalNeedItems, isSessionPending, pendingAskReadKey, () => {}, () => true, () => {},
    'hostFilter', 'homeBotOrder',
    { generateRandomUUID: randomUUID }, ...Object.values(drafts), class { read() { return ''; } async write() {} }, normalizeLoadedDraft, SessionSendCoordinator);
  const store = new Store();
  const wire = new LiveSessions('h1', 'Mac');
  const calls = [];
  store.hosts = [{ id: 'h1', name: 'Mac', connection: 'direct', signal: 'connected' }];
  store.clients.set('h1', {
    wire,
    close() { wire.reset(); },
    async call(req) {
      calls.push(req);
      return wire.receive({ type: 'response', id: req.id, result: null });
    },
  });
  store.bots = [parseBotView(sampleBotWire({ unread: true }), 'h1')];

  // Opening Bot clears unread optimistically and sends bots.show
  store.botAppear('h1', 'page-1', 'bot-dev');
  assert.equal(store.bots[0].unread, false);
  await store.flushBotScreens('h1');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, 'bots.show');
  assert.equal(calls[0].params.botId, 'bot-dev');

  // Stale bot.changed event with unread:true while Bot is visible is suppressed
  store.upsertBot(parseBotView(sampleBotWire({ unread: true }), 'h1'));
  assert.equal(store.bots[0].unread, false);

  // Pushing chat before page disappears does NOT send nil
  store.botAppear('h1', 'chat-1', 'bot-dev', 's-main');
  store.botDisappear('h1', 'page-1');
  await store.flushBotScreens('h1');
  assert.equal(calls.length, 2);
  assert.equal(calls[1].params.chatSessionId, 's-main');

  // Leaving chat sends bots.show(null)
  store.botDisappear('h1', 'chat-1');
  await store.flushBotScreens('h1');
  assert.equal(calls.length, 3);
  assert.equal(calls[2].params.botId, null);

  // After leaving, a new bot.changed with unread:true IS preserved
  store.upsertBot(parseBotView(sampleBotWire({ unread: true }), 'h1'));
  assert.equal(store.bots[0].unread, true);
});

test('BotProtocol & LiveSessions support webhook auth modes, MCP tool grants, registerProject, and sendMain start', () => {
  // Webhook auth mode decoding (defaults to signature for older hosts / unknown values) and explicit header clearing
  const bot = parseBotView(sampleBotWire({
    grants: [
      { kind: 'project', hostId: null, hostName: 'Mac', path: '/repo', name: 'repo', level: 'commands' },
      { kind: 'mcp_tool', server: 'github', tool: 'create_issue', grantedAt: 4200 },
    ],
    webhooks: [
      { id: 'wh-legacy', name: 'Legacy', instruction: 'Run', maxLevel: 'read', enabled: true, createdAt: 1, secretAt: 1 },
      { id: 'wh-unknown', name: 'Future', instruction: 'Run', maxLevel: 'read', enabled: true, authMode: 'mtls', createdAt: 2, secretAt: 2 },
      { id: 'wh-token', name: 'CI', instruction: 'Build', maxLevel: 'write', enabled: true, authMode: 'token', authHeader: 'X-Custom-Token', createdAt: 3, secretAt: 3 },
      { id: 'wh-none', name: 'Public', instruction: 'Ping', maxLevel: 'read', enabled: true, authMode: 'none', createdAt: 4, secretAt: 4 },
    ],
    grantAsks: [
      { sessionId: 's-main', entryId: 'e-reg', projectName: 'docs', hostName: 'Mac', level: 'write', expiresAt: 9999, registerProjectOnly: true },
    ],
  }), 'h1');

  assert.equal(bot.webhooks[0].authMode, 'signature');
  assert.equal(bot.webhooks[0].authHeader, undefined);
  assert.equal(bot.webhooks[1].authMode, 'signature');
  assert.equal(bot.webhooks[2].authMode, 'token');
  assert.equal(bot.webhooks[2].authHeader, 'x-custom-token');
  assert.equal(bot.webhooks[3].authMode, 'none');

  assert.equal(bot.grants.length, 2);
  assert.equal(bot.grants[1].kind, 'mcp_tool');
  assert.equal(bot.grants[1].server, 'github');
  assert.equal(bot.grants[1].tool, 'create_issue');
  assert.equal(bot.grants[1].grantedAt, 4200);
  assert.equal(bot.grantAsks[0].registerProjectOnly, true);

  const encodedGrants = encodeBotChanges({ grants: bot.grants });
  assert.equal(encodedGrants.grants.length, 2);
  assert.deepEqual(encodedGrants.grants[1], {
    kind: 'mcp_tool',
    server: 'github',
    tool: 'create_issue',
    grantedAt: 4200,
  });

  const whTokenEncoded = encodeBotWebhookInput({
    name: 'CI',
    authMode: 'token',
    hasAuthHeader: true,
    authHeader: '  X-Deploy-Key ',
  });
  assert.equal(whTokenEncoded.authMode, 'token');
  assert.equal(whTokenEncoded.authHeader, 'x-deploy-key');

  const whClearHeader = encodeBotWebhookInput({
    authMode: 'token',
    hasAuthHeader: true,
    authHeader: null,
  });
  assert.equal(whClearHeader.authMode, 'token');
  assert.equal(whClearHeader.authHeader, null);

  // LiveSessions: bot_target_access registerProjectOnly & outcome.promotedProject + registerProject RPC param (#4405)
  const wire = new LiveSessions('h1', 'Mac');
  const [watchReq, openReq] = wire.openSession('s-main');
  wire.receive({ type: 'response', id: watchReq.id, result: null });
  const openUpdate = wire.receive({
    type: 'response',
    id: openReq.id,
    result: {
      session: { id: 's-main', agentId: 'claude-code', status: 'ready', updatedAt: 10 },
      seq: 1,
      entries: [
        {
          kind: 'bot_target_access', id: 'e-reg', botId: 'bot-dev', botName: 'Dev', botHandle: 'dev',
          hostId: null, hostName: 'Mac', platform: 'darwin', online: true, alreadyAuthorizedHost: true,
          requestedProjectPath: '/Users/me/notes', requestedProjectName: 'notes', requestedFolder: true,
          registerProjectOnly: true,
          availableProjects: [], existingProjects: [], reason: 'Register notes as a project',
          level: 'write', expiresAt: 99999,
        },
        {
          kind: 'bot_target_access', id: 'e-done', botId: 'bot-dev', botName: 'Dev', botHandle: 'dev',
          hostId: null, hostName: 'Mac', platform: 'darwin', online: true, alreadyAuthorizedHost: true,
          requestedProjectPath: '/Users/me/notes', requestedProjectName: 'notes', requestedFolder: true,
          availableProjects: [], existingProjects: [], reason: 'Promote folder',
          level: 'write', expiresAt: 99999,
          outcome: { decision: 'allow_permanent', promotedProject: true, level: 'write' },
        },
      ],
    },
  });
  const regEntry = openUpdate.thread.entries[0].botTargetAccess;
  const doneEntry = openUpdate.thread.entries[1].botTargetAccess;
  assert.equal(regEntry.registerProjectOnly, true);
  assert.equal(doneEntry.outcome.promotedProject, true);

  const reqWithRegister = wire.answerBotTargetAccess('s-main', 'e-reg', 'allow_permanent', 'selected_projects', ['/Users/me/notes'], 'write', true);
  assert.equal(reqWithRegister.method, 'sessions.answerBotTargetAccess');
  assert.equal(reqWithRegister.params.registerProject, true);

  const reqWithoutRegister = wire.answerBotTargetAccess('s-main', 'e-reg', 'allow_once');
  assert.equal(reqWithoutRegister.params.registerProject, undefined);

  // LiveSessions: bots.sendMain with optional start (#4807)
  const mainWithStart = wire.sendBotMain('bot-dev', 'Start task', undefined, undefined, [], [], {
    agentId: 'antigravity',
    model: 'gemini-4-neon',
    effort: 'xhigh',
    mode: 'auto',
  });
  assert.equal(mainWithStart.method, 'bots.sendMain');
  assert.deepEqual(mainWithStart.params.start, {
    agentId: 'antigravity',
    model: 'gemini-4-neon',
    effort: 'xhigh',
    mode: 'auto',
  });

  const mainNoStart = wire.sendBotMain('bot-dev', 'Hello');
  assert.equal(mainNoStart.params.start, undefined);

  // extractPendingAsk detects Bot MCP option & registerProjectOnly headline
  const mcpAsk = extractPendingAsk('h1', 's-work', {
    sessionId: 's-work',
    hostId: 'h1',
    fullSessionId: 'h1/s-work',
    seq: 1,
    hasOlder: false,
    entries: [
      {
        id: 'p-1',
        kind: 'permission',
        createdAt: 1,
        permission: {
          requestId: 'req-mcp',
          sessionId: 's-work',
          actionKind: 'mcp',
          title: 'github / create_issue',
          summary: 'Create issue',
          options: [
            { optionId: kit.KETTU_ALLOW_BOT_MCP_OPTION_ID, label: 'Always allow for this Bot', kind: 'allow_always', tone: 'primary' },
            { optionId: 'once', label: 'Allow once', kind: 'allow_once', tone: 'primary' },
            { optionId: 'deny', label: 'Deny', kind: 'reject_once', tone: 'danger' },
          ],
        },
      },
    ],
  });
  assert.equal(mcpAsk?.approveOptionId, 'once');
  assert.equal(mcpAsk?.botMcpOptionId, kit.KETTU_ALLOW_BOT_MCP_OPTION_ID);
  assert.equal(mcpAsk?.declineOptionId, 'deny');

  const regAsk = extractPendingAsk('h1', 's-main', openUpdate.thread);
  assert.equal(regAsk?.kind, 'bot_target_access');
  assert.equal(regAsk?.botTargetAccess?.registerProjectOnly, true);
  assert.match(regAsk?.headline ?? '', /Register/i);
});

test('a message longer than the host takes as text goes whole as content', () => {
  const host = readFileSync(new URL('../../../../../src/agent-host/validate/fields.ts', import.meta.url), 'utf8');
  const limit = Number(/const TEXT_CHARS = ([\d_]+)/.exec(host)[1].replaceAll('_', ''));
  const wire = new LiveSessions();
  const file = { id: 'att-1', name: 'quote.pdf', type: 'application/pdf' };
  const sends = [
    (text, files) => wire.sendBotMain('bot-dev', text, undefined, undefined, files).params,
    (text, files) => wire.sendBotChat('bot-dev', 'main', text, files).params,
  ];
  for (const send of sends) {
    const fits = send('a'.repeat(limit), []);
    assert.equal(fits.text.length, limit);
    assert.equal(fits.content, undefined);

    // The cut falls inside the emoji, so all of it is left out of the shortened text.
    const long = `${'a'.repeat(limit - 1)}\u{1F600} and the rest`;
    assert.equal(send(long, []).text, 'a'.repeat(limit - 1));
    assert.deepEqual(send(long, []).content, [{ type: 'text', text: long }]);
    assert.deepEqual(send(long, [file]).content.map((part) => part.text ?? part.ref.attachment.id), [long, 'att-1']);
  }
});

test('AppStore handles bot_work direct approval and transparent restricted fallback (#4795)', async () => {
  const source = stripTypeScriptTypes(readFileSync(new URL('../main/ets/state/AppStore.ets', import.meta.url), 'utf8')
    .replace(/^@Observed\r?\n/gm, ''))
    .replace(/^import[\s\S]*?;\r?\n/gm, '').replace(/^export /gm, '');
  const factory = new Function('securityLock', 'notificationController', ...Object.keys(kit),
    'HostRequestNotStarted', 'isUnsentHostRequest', 'HostSessions', 'AttachmentDraft', 'restoredTile', 'withSessionChanges', 'withThread',
    'buildGlobalNeedItems', 'isSessionPending', 'pendingAskReadKey', 'showAppToast', 'askLinkConfirmation', 'writeAppearancePref',
    'APPEARANCE_KEY_HOST_FILTER', 'APPEARANCE_KEY_HOME_BOT_ORDER',
    'util', ...Object.keys(drafts), 'PreferencesDraftStorage', 'normalizeLoadedDraft', 'SessionSendCoordinator', source + '\nreturn AppStore;');
  const Store = factory({ isLocked: false }, { snapshot: () => ({ prefs: { requireAuthBeforeAllow: false } }) },
    ...Object.values(kit), HostRequestNotStarted, isUnsentHostRequest, HostSessions, AttachmentDraft, restoredTile, withSessionChanges, withThread,
    buildGlobalNeedItems, isSessionPending, pendingAskReadKey, () => {}, () => true, () => {},
    'hostFilter', 'homeBotOrder',
    { generateRandomUUID: randomUUID }, ...Object.values(drafts), class { read() { return ''; } async write() {} }, normalizeLoadedDraft, SessionSendCoordinator);
  const store = new Store();
  const wire = new LiveSessions('h1', 'Mac');
  const calls = [];
  let rejectFallback = false;
  store.hosts = [{ id: 'h1', name: 'Mac', connection: 'direct', signal: 'connected' }];
  store.clients.set('h1', {
    wire,
    close() { wire.reset(); },
    async call(req) {
      calls.push(req);
      if (req.method === 'permissions.respond' && req.params.sessionId === 's-work') {
        const err = new Error('restricted');
        err.code = 'restricted';
        throw err;
      }
      if (rejectFallback && req.method === 'permissions.respond' && req.params.sessionId === 's-main') {
        const err = new Error('restricted');
        err.code = 'restricted';
        throw err;
      }
      return wire.receive({ type: 'response', id: req.id, result: null });
    },
  });
  store.bots = [parseBotView(sampleBotWire({ id: 'bot-dev', mainSessionId: 's-main' }), 'h1')];
  store.botRequests = [
    {
      id: 'req-1', hostId: 'h1', botId: 'bot-dev', title: 'Fix CI', prompt: '',
      source: { kind: 'main', sessionId: 's-main' },
      targetHostId: null, targetHostName: 'Mac', targetPlatform: 'darwin',
      projectPath: '/repo', projectName: 'repo', agentId: 'claude-code',
      scope: { level: 'commands', web: false }, worktree: false,
      sessionId: 's-work', status: 'waiting_user', createdAt: 1, updatedAt: 2,
    },
  ];
  store.sessions = [
    {
      id: 'h1/s-work', hostId: 'h1', agentId: 'claude-code', agentName: 'Claude',
      title: 'Fix CI', projectPath: '/repo', projectName: 'repo', origin: 'bot_work',
      bot: { botId: 'bot-dev', role: 'work', homeHostId: 'h1', requestId: 'req-1' },
      phase: 'needs_you', status: 'running', updatedAt: 2, unread: false, pendingRequestCount: 1,
    },
  ];
  store.threads['h1/s-work'] = {
    sessionId: 's-work',
    hostId: 'h1',
    fullSessionId: 'h1/s-work',
    seq: 1,
    hasOlder: false,
    entries: [
      {
        id: 'perm-1',
        kind: 'permission',
        createdAt: 1,
        permission: {
          requestId: 'p-1',
          sessionId: 's-work',
          actionKind: 'execute',
          title: 'Run tests',
          summary: 'npm test',
          options: [{ optionId: 'allow', label: 'Allow', kind: 'allow_once', tone: 'primary' }],
        },
      },
    ],
  };

  // Scenario A: older host rejects direct on bot_work with code='restricted' -> transparently retries on Bot main chat
  await store.resolvePermission('h1/s-work', 'p-1', 'allow');
  assert.equal(calls.length, 2);
  assert.equal(calls[0].method, 'permissions.respond');
  assert.equal(calls[0].params.sessionId, 's-work');
  assert.equal(calls[1].method, 'permissions.respond');
  assert.equal(calls[1].params.sessionId, 's-main');

  // Scenario B: fallback also restricted -> marks session restricted so UI renders fallback banner
  rejectFallback = true;
  await store.resolvePermission('h1/s-work', 'p-1', 'allow');
  assert.equal(store.isBotWorkDirectRestricted('h1/s-work'), true);
});

test('AppStore resolves cross-host bot_work homeHostId without confusing duplicate Bot IDs or forwarding unknown approvals', async () => {
  const source = stripTypeScriptTypes(readFileSync(new URL('../main/ets/state/AppStore.ets', import.meta.url), 'utf8')
    .replace(/^@Observed\r?\n/gm, ''))
    .replace(/^import[\s\S]*?;\r?\n/gm, '').replace(/^export /gm, '');
  const factory = new Function('securityLock', 'notificationController', ...Object.keys(kit),
    'HostRequestNotStarted', 'isUnsentHostRequest', 'HostSessions', 'AttachmentDraft', 'restoredTile', 'withSessionChanges', 'withThread',
    'buildGlobalNeedItems', 'collectWaitingBotWork', 'isSessionPending', 'pendingAskReadKey', 'showAppToast', 'askLinkConfirmation', 'writeAppearancePref',
    'APPEARANCE_KEY_HOST_FILTER', 'APPEARANCE_KEY_HOME_BOT_ORDER', 'effectiveAppLanguageTag', 'relayRegions',
    'util', ...Object.keys(drafts), 'PreferencesDraftStorage', 'normalizeLoadedDraft', 'SessionSendCoordinator', source + '\nreturn AppStore;');
  const Store = factory({ isLocked: false }, { snapshot: () => ({ prefs: { requireAuthBeforeAllow: false } }) },
    ...Object.values(kit), HostRequestNotStarted, isUnsentHostRequest, HostSessions, AttachmentDraft, restoredTile, withSessionChanges, withThread,
    buildGlobalNeedItems, collectWaitingBotWork, isSessionPending, pendingAskReadKey, () => {}, () => true, () => {},
    'hostFilter', 'homeBotOrder', () => 'en', { knownRegionRows: () => [] },
    { generateRandomUUID: randomUUID }, ...Object.values(drafts), class { read() { return ''; } async write() {} }, normalizeLoadedDraft, SessionSendCoordinator);

  const HOST_A = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
  const HOST_B = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
  const DEVICE_A = '11111111111111111111111111111111';
  const DEVICE_UNKNOWN = '99999999999999999999999999999999';

  const store = new Store();
  const calls = [];
  const wireA = new LiveSessions(HOST_A, 'Studio A');
  const wireB = new LiveSessions(HOST_B, 'Laptop B');
  store.hosts = [
    { id: HOST_A, name: 'Studio A', connection: 'direct', signal: 'connected' },
    { id: HOST_B, name: 'Laptop B', connection: 'direct', signal: 'connected' },
  ];
  store.clients.set(HOST_A, {
    wire: wireA,
    close() { wireA.reset(); },
    async call(req) {
      calls.push({ hostId: HOST_A, req });
      return wireA.receive({ type: 'response', id: req.id, result: null });
    },
  });
  store.clients.set(HOST_B, {
    wire: wireB,
    close() { wireB.reset(); },
    async call(req) {
      calls.push({ hostId: HOST_B, req });
      if (req.method === 'permissions.respond') {
        const err = new Error('restricted');
        err.code = 'restricted';
        throw err;
      }
      return wireB.receive({ type: 'response', id: req.id, result: null });
    },
  });

  // Both computers have a synced Bot with the same raw ID 'bot-dev'.
  store.bots = [
    parseBotView(sampleBotWire({ id: 'bot-dev', name: 'Alpha Bot', mainSessionId: 's-main-a', chats: [] }), HOST_A),
    parseBotView(sampleBotWire({ id: 'bot-dev', name: 'Beta Bot', mainSessionId: 's-main-b', chats: [] }), HOST_B),
  ];
  store.botRequests = [
    {
      id: 'req-from-a', hostId: HOST_A, botId: 'bot-dev', title: 'Fix CI', prompt: '',
      source: { kind: 'main', sessionId: 's-main-a' },
      targetHostId: HOST_B, targetHostName: 'Laptop B', targetPlatform: 'darwin',
      projectPath: '/repo', projectName: 'repo', agentId: 'claude-code',
      scope: { level: 'commands', web: false }, worktree: false,
      sessionId: 's-work-from-a', status: 'waiting_user', escalatedEntryId: 'review', createdAt: 1, updatedAt: 2,
    },
  ];
  const crossFromA = {
    id: `${HOST_B}/s-work-from-a`, hostId: HOST_B, agentId: 'claude-code', agentName: 'Claude',
    title: 'Fix CI', projectPath: '/repo', projectName: 'repo', origin: 'bot_work',
    bot: { botId: 'bot-dev', role: 'work', homeHostId: DEVICE_A, requestId: 'req-from-a', botName: 'Snapshot A' },
    phase: 'needs_you', status: 'running', updatedAt: 2, unread: false, pendingRequestCount: 1,
  };
  const crossNoReq = {
    id: `${HOST_B}/s-work-old`, hostId: HOST_B, agentId: 'claude-code', agentName: 'Claude',
    title: 'Old work', projectPath: '/repo', projectName: 'repo', origin: 'bot_work',
    bot: { botId: 'bot-dev', role: 'work', homeHostId: DEVICE_A, botName: 'Snapshot A' },
    phase: 'idle', status: 'idle', updatedAt: 1, unread: false, pendingRequestCount: 0,
  };
  const crossUnknown = {
    id: `${HOST_B}/s-work-unknown`, hostId: HOST_B, agentId: 'claude-code', agentName: 'Claude',
    title: 'Mystery work', projectPath: '/repo', projectName: 'repo', origin: 'bot_work',
    bot: { botId: 'bot-dev', role: 'work', homeHostId: DEVICE_UNKNOWN, requestId: 'req-unknown', botName: 'Third Bot' },
    phase: 'needs_you', status: 'running', updatedAt: 3, unread: false, pendingRequestCount: 1,
  };
  store.sessions = [crossFromA, crossNoReq, crossUnknown];
  store.botSessions = [crossFromA, crossNoReq, crossUnknown];
  const makeThread = (sid) => ({
    sessionId: sid, hostId: HOST_B, fullSessionId: `${HOST_B}/${sid}`, seq: 1, hasOlder: false,
    origin: 'bot_work',
    entries: [{
      id: `perm-${sid}`, kind: 'permission', createdAt: 1,
      permission: {
        requestId: `p-${sid}`, sessionId: sid, actionKind: 'execute', title: 'Run tests', summary: 'npm test',
        options: [{ optionId: 'allow', label: 'Allow', kind: 'allow_once', tone: 'primary' }],
      },
    }],
  });
  store.threads[`${HOST_B}/s-work-from-a`] = makeThread('s-work-from-a');
  store.threads[`${HOST_B}/s-work-unknown`] = makeThread('s-work-unknown');
  const permission = { ...store.threads[crossFromA.id].entries[0].permission, requestId: 'home-permission' };
  const card = { id: 'review', workHostId: HOST_B, workSessionId: 's-work-from-a', permission,
    step: { id: 'review', kind: 'permission', permission: { ...permission, sessionId: 's-main-a' } } };
  store.threads[`${HOST_A}/s-main-a`] = {
    sessionId: 's-main-a', entries: [{ id: card.id, kind: 'bot_work_request', botWorkRequest: card }],
  };

  // 1. Resolves DEVICE_A -> HOST_A via A's Bot + request (and sibling session without requestId).
  assert.equal(store.resolveBotHomeHost(HOST_B, crossFromA.bot), HOST_A);
  assert.equal(store.resolveBotHomeHost(HOST_B, crossNoReq.bot), HOST_A);
  assert.equal(store.botById(store.resolveBotHomeHost(HOST_B, crossFromA.bot), 'bot-dev')?.name, 'Alpha Bot');

  // Restricted direct approval on s-work-from-a falls back to HOST_A/s-main-a, NEVER HOST_B/s-main-b.
  await store.resolvePermission(`${HOST_B}/s-work-from-a`, 'p-s-work-from-a', 'allow');
  assert.equal(calls.length, 2);
  assert.equal(calls[0].hostId, HOST_B);
  assert.equal(calls[0].req.params.sessionId, 's-work-from-a');
  assert.equal(calls[1].hostId, HOST_A);
  assert.equal(calls[1].req.params.sessionId, 's-main-a');
  assert.equal(calls[1].req.params.requestId, 'home-permission');

  // 2. When requests are gone, twoWayHostId from remote.changed still resolves DEVICE_A -> HOST_A.
  store.botRequests = [];
  assert.equal(store.resolveBotHomeHost(HOST_B, crossNoReq.bot), DEVICE_A);
  store.receiveUpdate(HOST_B, {
    remoteChanged: {
      state: 'on', hostName: 'Laptop B', online: [DEVICE_A],
      devices: [{ id: DEVICE_A, name: 'Studio A', platform: 'macOS', kind: 'desktop', twoWayHostId: HOST_A }],
      relay: { state: 'off' },
    },
  });
  assert.equal(store.resolveBotHomeHost(HOST_B, crossNoReq.bot), HOST_A);

  // 3. Unrecognized DEVICE_UNKNOWN stays as-is, never hijacks HOST_B's same-ID Beta Bot,
  //    and restricted approval does NOT forward to HOST_B/s-main-b or HOST_A/s-main-a.
  assert.equal(store.resolveBotHomeHost(HOST_B, crossUnknown.bot), DEVICE_UNKNOWN);
  assert.equal(store.hasPairedHost(DEVICE_UNKNOWN), false);
  assert.equal(store.botById(DEVICE_UNKNOWN, 'bot-dev'), undefined);
  calls.length = 0;
  await store.resolvePermission(`${HOST_B}/s-work-unknown`, 'p-s-work-unknown', 'allow');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].hostId, HOST_B);
  assert.equal(calls[0].req.params.sessionId, 's-work-unknown');
  assert.equal(store.isBotWorkDirectRestricted(`${HOST_B}/s-work-unknown`), true);

  // 4. collectWaitingBotWork & buildGlobalNeedItems keep duplicate Bot IDs and unknown senders distinct.
  const waiting = store.waitingBotWorkItems(store.bots);
  const forA = waiting.find((w) => w.fullSessionId === `${HOST_B}/s-work-from-a`);
  assert.ok(forA);
  assert.equal(forA.homeHostId, HOST_A);
  assert.equal(forA.botName, 'Alpha Bot');
  assert.equal(waiting.find((w) => w.fullSessionId === `${HOST_B}/s-work-unknown`), undefined);

  const needs = store.globalNeedItems();
  const needFromA = needs.find((n) => n.sessionId === `${HOST_B}/s-work-from-a`);
  const needUnknown = needs.find((n) => n.sessionId === `${HOST_B}/s-work-unknown`);
  assert.ok(needFromA);
  assert.equal(needFromA.botHomeHostId, HOST_A);
  assert.equal(needFromA.botName, 'Alpha Bot');
  assert.ok(needUnknown);
  assert.equal(needUnknown.botHomeHostId, DEVICE_UNKNOWN);
  assert.equal(needUnknown.botName, 'Third Bot');

  // 5. Same-host refs (absent/blank homeHostId) never build host snapshots, and batch callers
  //    (waitingBotWorkItems / globalNeedItems) build snapshots at most once per pass.
  const origSnapshots = store.botHomeHostSnapshots.bind(store);
  let snapshotBuilds = 0;
  store.botHomeHostSnapshots = () => {
    snapshotBuilds++;
    return origSnapshots();
  };
  assert.equal(store.resolveBotHomeHost(HOST_B, undefined), HOST_B);
  assert.equal(store.resolveBotHomeHost(HOST_B, { botId: 'bot-dev', role: 'work' }), HOST_B);
  assert.equal(store.resolveBotHomeHost(HOST_B, { botId: 'bot-dev', role: 'work', homeHostId: '  ' }), HOST_B);
  assert.equal(store.resolveBotForSession(HOST_B, { botId: 'bot-dev', role: 'work' })?.name, 'Beta Bot');
  assert.equal(snapshotBuilds, 0, 'empty homeHostId must skip botHomeHostSnapshots');

  // Batch helpers skip building completely when all sessions are same-host.
  const sameHostWork = {
    id: `${HOST_B}/s-work-local`, hostId: HOST_B, agentId: 'claude-code', agentName: 'Claude',
    title: 'Local work', projectPath: '/repo', projectName: 'repo', origin: 'bot_work',
    bot: { botId: 'bot-dev', role: 'work', botName: 'Beta Bot' },
    phase: 'needs_you', status: 'running', updatedAt: 4, unread: false, pendingRequestCount: 1,
  };
  store.sessions = [sameHostWork];
  store.botSessions = [sameHostWork];
  store.waitingBotWorkItems(store.bots);
  store.globalNeedItems();
  assert.equal(snapshotBuilds, 0, 'same-host batch aggregation must not build host snapshots');

  // Batch helpers build snapshots only once when multiple cross-host sessions are resolved in one pass.
  store.sessions = [crossFromA, crossNoReq, crossUnknown];
  store.botSessions = [crossFromA, crossNoReq, crossUnknown];
  store.globalNeedItems();
  assert.equal(snapshotBuilds, 1, 'globalNeedItems should build host snapshots at most once per pass');
});

test('AppStore excludes computer-unpaired hosts from Bot home resolution and clears remoteAccessStatusByHost', () => {
  const HOST_A = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
  const HOST_B = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
  const DEVICE_A = '11111111111111111111111111111111';
  const { store } = openApp(new Map(), {
    collectWaitingBotWork, buildGlobalNeedItems, isSessionPending, pendingAskReadKey,
    writeAppearancePref: () => {}, writeStoredStringListPref: () => {},
    APPEARANCE_KEY_HOME_BOT_ORDER_UNSENT: 'unsent', APPEARANCE_KEY_STAR_RECORD: 'stars',
    relayRegions: { officialPinOf: () => null, knownRegionRows: () => [] },
    shownHostName: (h) => h.name,
  });

  const savedA = { id: HOST_A, name: 'Studio A', version: '0.2.6', platform: 'darwin', route: 'direct', addresses: [] };
  const savedB = { id: HOST_B, name: 'Laptop B', version: '0.2.6', platform: 'darwin', route: 'direct', addresses: [] };
  store.showHost(savedA, 'connected');
  store.showHost(savedB, 'connected');
  store.bots = [
    parseBotView(sampleBotWire({ id: 'bot-dev', name: 'Alpha Bot', mainSessionId: 's-main-a', chats: [] }), HOST_A),
    parseBotView(sampleBotWire({ id: 'bot-dev', name: 'Beta Bot', mainSessionId: 's-main-b', chats: [] }), HOST_B),
  ];
  store.receiveUpdate(HOST_B, {
    remoteChanged: {
      state: 'on', hostName: 'Laptop B', online: [DEVICE_A],
      devices: [{ id: DEVICE_A, name: 'Studio A', platform: 'macOS', kind: 'desktop', twoWayHostId: HOST_A }],
      relay: { state: 'off' },
    },
  });
  const crossRef = { botId: 'bot-dev', role: 'work', homeHostId: DEVICE_A, botName: 'Snapshot A' };
  const directHostARef = { botId: 'bot-dev', role: 'work', homeHostId: HOST_A, botName: 'Snapshot A' };

  // Ordinary disconnect keeps A recognized as paired Bot home host.
  store.showHost(savedA, 'offline', 'stopping');
  assert.equal(store.hasPairedHost(HOST_A), true);
  assert.equal(store.resolveBotHomeHost(HOST_B, crossRef), HOST_A);
  assert.equal(store.resolveBotForSession(HOST_B, crossRef)?.name, 'Alpha Bot');

  // Unpaired by computer (removed / rejected / other_account) excludes A even while A stays in hosts list.
  for (const reason of ['removed', 'rejected', 'other_account']) {
    store.showHost(savedA, 'offline', reason);
    assert.equal(store.hasPairedHost(HOST_A), false, reason);
    assert.equal(store.resolveBotHomeHost(HOST_B, crossRef), DEVICE_A, reason);
    assert.equal(store.resolveBotForSession(HOST_B, crossRef), undefined, reason);
    assert.equal(store.resolveBotForSession(HOST_B, directHostARef), undefined, reason);
  }

  // When B itself is unpaired by the computer, its cached remoteAccessStatusByHost is cleared.
  assert.ok(store.remoteAccessStatusByHost[HOST_B]);
  store.showHost(savedB, 'offline', 'removed');
  assert.equal(store.remoteAccessStatusByHost[HOST_B], undefined);
});

test('AppStore emitTurnCompletions targets home host for paired Bot links and session host when home host is unpaired', () => {
  const HOST_A = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
  const HOST_B = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
  const DEVICE_A = '11111111111111111111111111111111';
  const DEVICE_UNKNOWN = '99999999999999999999999999999999';
  const { store } = openApp(new Map(), {
    collectWaitingBotWork, buildGlobalNeedItems, isSessionPending, pendingAskReadKey,
    writeAppearancePref: () => {}, writeStoredStringListPref: () => {},
    APPEARANCE_KEY_HOME_BOT_ORDER_UNSENT: 'unsent', APPEARANCE_KEY_STAR_RECORD: 'stars',
    relayRegions: { officialPinOf: () => null, knownRegionRows: () => [] },
    shownHostName: (h) => h.name,
  });

  const savedA = { id: HOST_A, name: 'Studio A', version: '0.2.6', platform: 'darwin', route: 'direct', addresses: [] };
  const savedB = { id: HOST_B, name: 'Laptop B', version: '0.2.6', platform: 'darwin', route: 'direct', addresses: [] };
  store.showHost(savedA, 'connected');
  store.showHost(savedB, 'connected');
  store.personalAgentSupportedByHost = { [HOST_A]: true, [HOST_B]: true };
  store.bots = [
    parseBotView(sampleBotWire({
      id: 'bot-dev', name: 'Alpha Bot', mainSessionId: 's-main-a',
      chats: [{ id: 'c-a', kind: 'user', sessionId: 's-chat-a', title: 'Alpha Chat', archived: false, createdAt: 1, updatedAt: 1 }],
    }), HOST_A),
    parseBotView(sampleBotWire({
      id: 'bot-dev', name: 'Beta Bot', mainSessionId: 's-main-b',
      chats: [{ id: 'c-b', kind: 'user', sessionId: 's-chat-b', title: 'Beta Chat', archived: false, createdAt: 1, updatedAt: 1 }],
    }), HOST_B),
  ];
  store.botRequests = [
    {
      id: 'req-a1', hostId: HOST_A, botId: 'bot-dev', title: 'Deploy', prompt: '',
      source: { kind: 'main', sessionId: 's-chat-a' },
      targetHostId: HOST_B, targetHostName: 'Laptop B', targetPlatform: 'darwin',
      projectPath: '/repo', projectName: 'repo', agentId: 'claude-code',
      scope: { level: 'commands', web: false }, worktree: false,
      sessionId: 's-work-a', status: 'running', createdAt: 1, updatedAt: 2,
    },
  ];
  store.receiveUpdate(HOST_B, {
    remoteChanged: {
      state: 'on', hostName: 'Laptop B', online: [DEVICE_A],
      devices: [{ id: DEVICE_A, name: 'Studio A', platform: 'macOS', kind: 'desktop', twoWayHostId: HOST_A }],
      relay: { state: 'off' },
    },
  });

  const emitted = [];
  store.onTurnCompleted = (ev) => emitted.push(ev);

  const runningFromA = {
    id: `${HOST_B}/s-work-a`, hostId: HOST_B, agentId: 'claude-code', agentName: 'Claude',
    title: 'Deploy', projectPath: '/repo', projectName: 'repo', origin: 'bot_work',
    bot: { botId: 'bot-dev', role: 'work', homeHostId: DEVICE_A, requestId: 'req-a1', botName: 'Snapshot A' },
    phase: 'running', status: 'running', updatedAt: 10, unread: false, pendingRequestCount: 0,
  };
  const runningFromUnknown = {
    id: `${HOST_B}/s-work-unknown`, hostId: HOST_B, agentId: 'claude-code', agentName: 'Claude',
    title: 'Other job', projectPath: '/repo', projectName: 'repo', origin: 'bot_work',
    bot: { botId: 'bot-dev', role: 'work', homeHostId: DEVICE_UNKNOWN, requestId: 'req-u1', botName: 'Unknown Bot' },
    phase: 'running', status: 'running', updatedAt: 10, unread: false, pendingRequestCount: 0,
  };

  // Modern hosts use attention events. Exercise the summary fallback on a legacy host.
  store.hostById(HOST_B).version = '0.0.9';
  store.emitTurnCompletions(
    HOST_B,
    [runningFromA, runningFromUnknown],
    [
      { ...runningFromA, phase: 'error', lastTurnReason: 'error', updatedAt: 20 },
      { ...runningFromUnknown, phase: 'error', lastTurnReason: 'error', updatedAt: 20 },
    ],
  );

  assert.equal(emitted.length, 2);

  // 1. Paired home host A: session stays on HOST_B, Bot deep link targets HOST_A.
  const evA = emitted.find((e) => e.sessionId === `${HOST_B}/s-work-a`);
  assert.ok(evA);
  assert.equal(evA.hostId, HOST_B);
  assert.equal(evA.botHomeHostId, HOST_A);
  assert.equal(evA.botId, 'bot-dev');
  assert.equal(evA.chatId, 'c-a');
  const specA = kit.buildPersonalAgentNotificationSpec(
    { ...evA, supportsPersonalAgent: true },
    true,
    false,
    3001,
  );
  assert.equal(specA.primaryLink.kind, 'bot');
  assert.equal(specA.primaryLink.hostId, HOST_A);

  // 2. Unpaired sender: session stays on HOST_B, NO Bot link to HOST_B is generated.
  const evUnknown = emitted.find((e) => e.sessionId === `${HOST_B}/s-work-unknown`);
  assert.ok(evUnknown);
  assert.equal(evUnknown.hostId, HOST_B);
  assert.equal(evUnknown.botHomeHostId, null);
  assert.equal(evUnknown.botId, undefined);
  const specUnknown = kit.buildPersonalAgentNotificationSpec(
    { ...evUnknown, supportsPersonalAgent: true },
    true,
    false,
    3002,
  );
  assert.equal(specUnknown.primaryLink.kind, 'session');
  assert.equal(specUnknown.primaryLink.hostId, HOST_B);
  assert.equal(specUnknown.primaryLink.sessionId, `${HOST_B}/s-work-unknown`);
});

test('webhook and external channel grant pickers cap selectable levels at commands', () => {
  assert.deepEqual(kit.BOT_EXTERNAL_GRANT_LEVELS, ['read', 'write', 'commands']);
  assert.equal(kit.BOT_EXTERNAL_GRANT_LEVELS.includes('full'), false);
  assert.deepEqual(kit.botExternalGrantLevels(), ['read', 'write', 'commands']);
  assert.deepEqual(kit.botExternalGrantLevels('read'), ['read', 'write', 'commands']);
  assert.deepEqual(kit.botExternalGrantLevels('write'), ['read', 'write', 'commands']);
  assert.deepEqual(kit.botExternalGrantLevels('commands'), ['read', 'write', 'commands']);
  // Legacy full selection stays visible only while still set to full; switching away removes it.
  assert.deepEqual(kit.botExternalGrantLevels('full'), ['read', 'write', 'commands', 'full']);
  assert.equal(kit.botExternalGrantLevels('commands').includes('full'), false);

  const webhookPage = readFileSync(new URL('../main/ets/pages/BotWebhookDetailPage.ets', import.meta.url), 'utf8');
  assert.doesNotMatch(webhookPage, /\bBOT_GRANT_LEVELS\b/);
  assert.match(webhookPage, /levels: BOT_EXTERNAL_GRANT_LEVELS,/);
  assert.match(webhookPage, /if \(lvl !== 'full'\) this\.maxLevel = lvl;/);
  assert.match(webhookPage, /levels: botExternalGrantLevels\(this\.maxLevelDraft\),/);
  assert.match(webhookPage, /if \(lvl !== 'full'\) this\.maxLevelDraft = lvl;/);

  const channelPage = readFileSync(new URL('../main/ets/pages/BotChannelEntryPage.ets', import.meta.url), 'utf8');
  assert.doesNotMatch(channelPage, /\bBOT_GRANT_LEVELS\b/);
  assert.match(channelPage, /levels: botExternalGrantLevels\(this\.binding\(\)\?\.maxLevel\),/);
  assert.match(channelPage, /if \(lvl !== 'full'\) void this\.patchBinding\(\{ maxLevel: lvl \},/);
});

test('extractPendingAsk requires clean allow_once and blocks destructive, incomplete, takesNote, and plan requests', () => {
  const askOf = (permission) => extractPendingAsk('h1', 's-work', {
    sessionId: 's-work',
    hostId: 'h1',
    fullSessionId: 'h1/s-work',
    seq: 1,
    hasOlder: false,
    entries: [{
      id: 'p-1',
      kind: 'permission',
      createdAt: 1,
      permission: {
        requestId: 'req-1',
        sessionId: 's-work',
        actionKind: 'execute',
        toolKind: 'execute',
        title: 'Run command',
        command: 'npm test',
        summary: '',
        options: [
          { optionId: 'once', label: 'Allow once', kind: 'allow_once', tone: 'primary' },
          { optionId: 'deny', label: 'Deny', kind: 'reject_once', tone: 'danger' },
        ],
        ...permission,
      },
    }],
  });

  // Only allow_always with tone primary -> must NOT return approveOptionId.
  const alwaysOnly = askOf({
    options: [
      { optionId: 'always', label: 'Always allow', kind: 'allow_always', tone: 'primary' },
      { optionId: 'deny', label: 'Deny', kind: 'reject_once', tone: 'danger' },
    ],
  });
  assert.equal(alwaysOnly?.approveOptionId, undefined);

  // Only non-danger reject option -> must NOT fall back via tone !== 'danger'.
  const rejectNonDanger = askOf({
    options: [{ optionId: 'cancel', label: 'Cancel', kind: 'reject_once', tone: 'secondary' }],
  });
  assert.equal(rejectNonDanger?.approveOptionId, undefined);

  // allow_once with takesNote -> must NOT return approveOptionId.
  const noteOpt = askOf({
    options: [
      { optionId: 'once-note', label: 'Allow with note', kind: 'allow_once', takesNote: true, tone: 'primary' },
      { optionId: 'deny', label: 'Deny', kind: 'reject_once', tone: 'danger' },
    ],
  });
  assert.equal(noteOpt?.approveOptionId, undefined);

  // Destructive permission -> must block BOTH approveOptionId and botMcpOptionId.
  const destructive = askOf({
    risk: 'destructive',
    command: 'rm -rf /tmp/demo',
    options: [
      { optionId: kit.KETTU_ALLOW_BOT_MCP_OPTION_ID, label: 'Always allow for this Bot', kind: 'allow_always', tone: 'primary' },
      { optionId: 'once', label: 'Allow once', kind: 'allow_once', tone: 'primary' },
      { optionId: 'deny', label: 'Deny', kind: 'reject_once', tone: 'danger' },
    ],
  });
  assert.equal(destructive?.approveOptionId, undefined);
  assert.equal(destructive?.botMcpOptionId, undefined);
  assert.equal(destructive?.declineOptionId, 'deny');

  // Incomplete permission (cut short by host) -> must block quick approval.
  const cutShort = askOf({
    command: undefined,
    rawInput: undefined,
    rawInputDigest: { kind: 'cut', bytes: 80000, sha256: 'abc', preview: 'echo ...' },
  });
  assert.equal(cutShort?.approveOptionId, undefined);

  // Plan permission -> must block quick approval.
  const planAsk = askOf({
    plan: { markdown: '# Plan' },
  });
  assert.equal(planAsk?.approveOptionId, undefined);
});

test('AppStore botWorkApprovalRouteFor ignores stale Bot and running request on other_account home host', () => {
  const HOST_A = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
  const HOST_B = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
  const { store } = openApp(new Map(), {
    collectWaitingBotWork, buildGlobalNeedItems, isSessionPending, pendingAskReadKey,
    writeAppearancePref: () => {}, writeStoredStringListPref: () => {},
    APPEARANCE_KEY_HOME_BOT_ORDER_UNSENT: 'unsent', APPEARANCE_KEY_STAR_RECORD: 'stars',
    relayRegions: { officialPinOf: () => null, knownRegionRows: () => [] },
    shownHostName: (h) => h.name,
  });

  const savedA = { id: HOST_A, name: 'Studio A', version: '0.2.6', platform: 'darwin', route: 'direct', addresses: [] };
  const savedB = { id: HOST_B, name: 'Laptop B', version: '0.2.6', platform: 'darwin', route: 'direct', addresses: [] };
  store.showHost(savedA, 'offline', 'other_account');
  store.showHost(savedB, 'connected');

  // Stale Bot and running request remain cached from before HOST_A switched accounts.
  store.bots = [
    parseBotView(sampleBotWire({ id: 'bot-dev', name: 'Alpha Bot', mainSessionId: 's-main-a', chats: [] }), HOST_A),
  ];
  store.botRequests = [
    {
      id: 'req-from-a', hostId: HOST_A, botId: 'bot-dev', title: 'Fix CI', prompt: '',
      source: { kind: 'main', sessionId: 's-main-a' },
      targetHostId: HOST_B, targetHostName: 'Laptop B', targetPlatform: 'darwin',
      projectPath: '/repo', projectName: 'repo', agentId: 'claude-code',
      scope: { level: 'commands', web: false }, worktree: false,
      sessionId: 's-work-1', status: 'running',
      escalatedSessionId: 's-main-a', createdAt: 1, updatedAt: 2,
    },
  ];
  const workOnB = {
    id: `${HOST_B}/s-work-1`, hostId: HOST_B, agentId: 'claude-code', agentName: 'Claude',
    title: 'Fix CI', projectPath: '/repo', projectName: 'repo', origin: 'bot_work',
    bot: { botId: 'bot-dev', role: 'work', homeHostId: HOST_A, requestId: 'req-from-a', botName: 'Alpha Bot' },
    phase: 'needs_you', status: 'awaiting_permission', updatedAt: 3, unread: false, pendingRequestCount: 1,
  };
  store.sessions = [workOnB];
  store.botSessions = [workOnB];

  // Offline other_account home host: direct to session host B with no fallback target.
  const offlineRoute = store.botWorkApprovalRouteFor(`${HOST_B}/s-work-1`, 'permission');
  assert.deepEqual(offlineRoute, {
    kind: 'direct',
    targetHostId: HOST_B,
    targetSessionId: 's-work-1',
    fallbackHostId: undefined,
    fallbackSessionId: undefined,
  });

  // Even after direct approval is restricted, stale Bot/request on other_account host must not supply targetSessionId.
  store.botWorkRestrictedSessions = { [`${HOST_B}/s-work-1`]: true };
  const restrictedRoute = store.botWorkApprovalRouteFor(`${HOST_B}/s-work-1`, 'permission');
  assert.equal(restrictedRoute?.kind, 'fallback_banner');
  assert.equal(restrictedRoute?.targetSessionId, '');
  store.botWorkRestrictedSessions = {};

});

test('checking a Bot proposal reads the requested entry without replacing a newer thread', () => {
  const wire = new LiveSessions('h1', 'Mac');
  const current = { kind: 'bot_change', id: 'card', at: 1000, action: 'create', bot: { name: 'Draft' }, outcome: { kind: 'done' } };
  const [, openReq] = wire.openSession('s');
  const thread = { session: { id: 's', agentId: 'codex', status: 'ready', projectPath: '/repo' }, entries: [current], seq: 1 };
  wire.receive({ type: 'response', id: openReq.id, result: thread });
  const req = wire.getSessionEntry('s', 'card', true);
  assert.deepEqual(req.params, { sessionId: 's', entryId: 'card' });
  const fresh = wire.receive({ type: 'response', id: req.id, result: { ...current, outcome: undefined } });
  assert.equal(fresh.hydratedEntry.botChange.action, 'create');
  assert.equal(fresh.thread, undefined);
  assert.equal(wire.threads.get('s').entries[0], current);
});

test('Bot creation never replays and only retries an explicit unsupported avatar', async () => {
  for (const code of ['internal', 'timeout', 'invalid_params']) {
    const { store } = openApp();
    const client = store.clients.get('h1');
    const attempts = [];
    store.hostSupportsOrigamiAvatars = () => true;
    store.upsertBot = () => {};
    client.call = async (request, _upload, current, mode) => {
      attempts.push({ method: request.method, current, mode });
      if (attempts.length === 1) throw new HostCallError(code, 'Invalid Bot avatar.');
      return { botChanged: { id: 'new' } };
    };
    const current = () => true;
    const result = store.createBot('h1', {
      name: 'Helper', agentId: 'codex', avatar: kit.defaultBotAvatar(), grants: [],
    }, current);
    if (code === 'invalid_params') {
      assert.equal((await result).id, 'new');
      assert.equal(attempts.length, 2);
    } else {
      await assert.rejects(result, /Invalid Bot avatar/);
      assert.equal(attempts.length, 1);
    }
    for (const call of attempts) {
      assert.equal(call.method, 'bots.create');
      assert.equal(call.mode, 'noReplay');
      assert.equal(call.current(), true);
    }
  }
});

test('a late vault response cannot replace a newer SSH address or authorize the old one', async () => {
  for (const change of ['event', 'read', 'connection']) {
    const { store } = openApp();
    const snapshot = host => ({ enabled: true, servers: [{ id: 'ops', alias: 'box', host, port: 22, username: 'bot' }] });
    const requests = [];
    const client = new HostSessions('h1', 'Home', async raw => requests.push(JSON.parse(raw)),
      update => store.receiveUpdate('h1', update));
    store.clients.set('h1', client);
    store.hostOnline = () => true;
    const old = store.getSshVault('h1');
    const reply = (index, host) => client.receive({ type: 'response', id: requests[index].id, result: snapshot(host) });
    if (change === 'event') {
      client.receive({ type: 'event', event: { type: 'sshVault.changed', snapshot: snapshot('new.test') } });
    } else if (change === 'read') {
      const recent = store.getSshVault('h1');
      reply(1, 'new.test');
      await recent;
    } else {
      store.connections.get('h1').connectionGeneration = 2;
    }
    reply(0, 'old.test');
    assert.deepEqual((await old).servers, [], change);
    assert.equal(store.sshServersForHost('h1')[0]?.host, change === 'connection' ? undefined : 'new.test', change);
    client.close();
  }
});

test('personal setup checks the captured owner at the first send and cannot replay', async () => {
  const { store } = openApp();
  let valid = true;
  let sent;
  store.clients.get('h1').call = async (request, _upload, current, mode) => {
    sent = { request, current, mode };
    return { botPersonalState: { personalBotId: 'made', routingMode: 'auto' } };
  };
  await store.setPersonalBot('h1', 'made', undefined, () => valid);
  assert.equal(sent.mode, 'noReplay');
  assert.equal(sent.current(), true);
  valid = false;
  assert.equal(sent.current(), false);
});

test('session snapshots and opens calibrate only this computer and connection', () => {
  const { store } = openApp(new Map(), { collectWaitingBotWork, buildGlobalNeedItems, isSessionPending, pendingAskReadKey });
  const wire = store.clients.get('h1').wire;
  wire.connectionGeneration = () => store.hostConnectionGeneration('h1');
  const session = { id: 's', agentId: 'codex', title: 'Chat', status: 'ready', updatedAt: 10 };
  const read = (request, skew) => {
    const result = { session, entries: [], seq: 1, hostNow: Date.now() + skew };
    const update = wire.receive({ type: 'response', id: request.id, result });
    store.receiveUpdate('h1', update);
  };
  const check = (skew) => {
    const now = Date.now();
    assert.ok(Math.abs(store.onPhoneClock('h1', now + skew) - now) < 1000);
    assert.equal(store.onPhoneClock('h2', now), now);
  };
  read(wire.openSession('s')[1], -120000);
  check(-120000);
  const old = wire.snapshotSession('s');
  store.connections.get('h1').connectionGeneration = 2;
  check(0);
  read(old, -120000);
  check(0);
  const delayed = wire.snapshotSession('s');
  const earlierClock = wire.readClock('s');
  read(wire.snapshotSession('s'), 120000);
  check(120000);
  read(earlierClock, -120000);
  check(120000);
  read(delayed, -120000);
  check(120000);
  read(wire.snapshotSession('s'), 100);
  check(0);
});

test('legacy unchecked project access receipts stay unknown while checked and covered receipts resolve exact levels', () => {
  const outcome = {
    decision: 'allow_permanent',
    projectMode: 'selected_projects',
    projectPaths: ['/project'],
    level: 'read',
  };
  const decode = (overrides = {}, outcomeOverrides = {}) =>
    parseBotTargetAccessEntry({
      id: 'ta-legacy',
      botId: 'b1',
      botName: 'Dev',
      botHandle: 'dev',
      hostId: null,
      hostName: 'Mac',
      requestedProjectPath: '/project',
      requestedProjectName: 'project',
      level: 'read',
      ...overrides,
      outcome: { ...outcome, ...outcomeOverrides },
    });

  for (const register of [true, false]) {
    const base = register
      ? { registerProjectOnly: true, existingFolderGrantLevel: 'write' }
      : { existingFolderGrantLevel: 'write' };

    const unchecked = decode(base);
    assert.equal(unchecked.grantsChecked, undefined);
    assert.equal(unchecked.existingFolderGrantLevel, 'write');
    assert.equal(unchecked.existingComputerGrantLevel, undefined);
    assert.deepEqual(kit.botTargetAccessReceipt(unchecked, unchecked.outcome), {
      registered: register,
      migrated: !register,
      level: undefined,
    });

    const checked = decode({ ...base, grantsChecked: true });
    assert.equal(checked.grantsChecked, true);
    assert.deepEqual(kit.botTargetAccessReceipt(checked, checked.outcome), {
      registered: register,
      migrated: !register,
      level: 'read',
    });

    const full = decode({ ...base, existingFolderGrantLevel: 'full' });
    assert.equal(kit.botTargetAccessReceipt(full, full.outcome).level, 'full');

    const withComputer = decode({ ...base, existingComputerGrantLevel: 'commands' });
    assert.equal(withComputer.existingComputerGrantLevel, 'commands');
    assert.equal(kit.botTargetAccessReceipt(withComputer, withComputer.outcome).level, 'commands');
  }

  // Plain folder allow that was not promoted keeps the recorded level; promoting makes an unchecked receipt unknown.
  const folderOnly = decode({ requestedFolder: true, existingFolderGrantLevel: 'write' });
  assert.equal(kit.botTargetAccessReceipt(folderOnly, folderOnly.outcome).level, 'read');
  const promoted = decode(
    { requestedFolder: true, existingFolderGrantLevel: 'write' },
    { promotedProject: true },
  );
  assert.deepEqual(kit.botTargetAccessReceipt(promoted, promoted.outcome), {
    registered: true,
    migrated: false,
    level: undefined,
  });

  // Missing outcome.level stays unknown when known existing grant is below the card's requested level.
  const missingOutcomeLower = decode(
    { registerProjectOnly: true, level: 'commands', existingComputerGrantLevel: 'write' },
    { level: undefined },
  );
  assert.equal(kit.botTargetAccessReceipt(missingOutcomeLower, missingOutcomeLower.outcome).level, undefined);
  const missingOutcomeCovered = decode(
    { registerProjectOnly: true, level: 'commands', existingComputerGrantLevel: 'commands' },
    { level: undefined },
  );
  assert.equal(kit.botTargetAccessReceipt(missingOutcomeCovered, missingOutcomeCovered.outcome).level, 'commands');

  // Invalid wire values are ignored rather than coerced to checked or read.
  const malformed = decode({
    registerProjectOnly: true,
    grantsChecked: 'true',
    existingFolderGrantLevel: 'admin',
    existingComputerGrantLevel: 'admin',
  });
  assert.equal(malformed.grantsChecked, undefined);
  assert.equal(malformed.existingFolderGrantLevel, undefined);
  assert.equal(malformed.existingComputerGrantLevel, undefined);
  assert.equal(kit.botTargetAccessReceipt(malformed, malformed.outcome).level, undefined);

  // Unknown-level receipt copy only says allowed without claiming read-only or edit access.
  const zhUnknown = kit.botTargetAccessAllowedUnknownText('project', 'zh-CN');
  assert.match(zhUnknown, /已允许/);
  assert.doesNotMatch(zhUnknown, /只读|读写|修改|命令|完全/);
  const enUnknown = kit.botTargetAccessAllowedUnknownText('project', 'en');
  assert.match(enUnknown, /Allowed/);
  assert.doesNotMatch(enUnknown, /Read|Edit|Write|Commands|Full/i);

  // BotThreadCardsV2 settledText uses botTargetAccessReceipt instead of reading outcome.level directly.
  const cardSrc = readFileSync(new URL('../main/ets/components/BotThreadCardsV2.ets', import.meta.url), 'utf8');
  assert.match(cardSrc, /botTargetAccessReceipt\(this\.entry,\s*out\)/);
  assert.match(cardSrc, /botTargetAccessAllowedUnknownText/);
});

test('HarmonyOS Bot chat mode footer separates personal chats from uncapped outside group chats', () => {
  const stringsSrc = readFileSync(new URL('../main/ets/theme/BotV2Strings.ets', import.meta.url), 'utf8');
  assert.ok(stringsSrc.includes("botChatModeFooter: 'Applies to this chat. Work you send from here to a project you granted runs at the higher of this level and the project’s grant.'"));
  assert.ok(stringsSrc.includes("botChatModeFooter: '只管当前对话。你从这里派到已授权项目的活，按这个权限和项目授权中较高的一个执行。'"));
  assert.equal(
    kit.botOutsideUncappedModeFooter('en'),
    'Applies to this Bot’s chat in its own space; work sessions dispatched to projects stay within Settings › Access.',
  );
  assert.equal(
    kit.botOutsideUncappedModeFooter('zh-CN'),
    '作用于 Bot 在其空间内的当前对话；派发到项目的工作会话仍受「设置 › 授权」约束。',
  );
  const chatPage = readFileSync(new URL('../main/ets/pages/BotChatPage.ets', import.meta.url), 'utf8');
  assert.match(chatPage, /if \(this\.isOutsideGroup\(\)\)\s*\{\s*return botOutsideUncappedModeFooter\(this\.lang\(\)\);/);
});

test('HarmonyOS bot_target_access incomplete registration receipts cover all four desktop cases and tolerate bad fields', () => {
  const decode = (outcomeOverrides, entryOverrides = {}) =>
    parseBotTargetAccessEntry({
      id: 'ta-inc',
      botId: 'b1',
      botName: 'Dev',
      botHandle: 'dev',
      hostId: null,
      hostName: 'Mac',
      platform: 'darwin',
      requestedProjectPath: '/work/demo',
      requestedProjectName: 'demo',
      registerProjectOnly: true,
      grantsChecked: true,
      level: 'write',
      ...entryOverrides,
      outcome: {
        decision: 'allow_permanent',
        projectMode: 'selected_projects',
        projectPaths: ['/work/demo'],
        level: 'write',
        ...outcomeOverrides,
      },
    });

  // 1. registrationStatus.archived
  const archived = decode({
    registrationIncomplete: true,
    registrationStatus: { availableLevel: null, archived: true },
  });
  assert.equal(archived.outcome.registrationIncomplete, true);
  assert.deepEqual(archived.outcome.registrationStatus, { availableLevel: null, archived: true });
  assert.deepEqual(kit.botTargetAccessReceipt(archived, archived.outcome), {
    registered: false,
    migrated: false,
    level: 'write',
  });
  assert.equal(
    kit.botTargetAccessRegistrationReceiptText(archived, archived.outcome, 'en'),
    '“demo” is archived. To show it in the sidebar, restore it from Archived projects in Settings.',
  );
  assert.equal(
    kit.botTargetAccessRegistrationReceiptText(archived, archived.outcome, 'zh-CN'),
    '“demo”已归档。如需在侧边栏显示，请到设置的“已归档项目”中恢复。',
  );

  // 2. registrationStatus.availableLevel
  const available = decode({
    registrationIncomplete: true,
    registrationStatus: { availableLevel: 'commands' },
  });
  assert.deepEqual(available.outcome.registrationStatus, { availableLevel: 'commands' });
  assert.equal(kit.botTargetAccessReceipt(available, available.outcome).registered, false);
  assert.equal(
    kit.botTargetAccessRegistrationReceiptText(available, available.outcome, 'en'),
    'Couldn’t confirm project registration. The Bot can still access demo (Read-write + commands). Try adding the project again.',
  );
  assert.equal(
    kit.botTargetAccessRegistrationReceiptText(available, available.outcome, 'zh-CN'),
    '未能确认项目已添加。Bot 仍可访问“demo”（读写 + 命令），请重试添加项目。',
  );

  // 3. registrationStatus with availableLevel: null
  const unavailable = decode({
    registrationIncomplete: true,
    registrationStatus: { availableLevel: null },
  });
  assert.deepEqual(unavailable.outcome.registrationStatus, { availableLevel: null });
  assert.equal(
    kit.botTargetAccessRegistrationReceiptText(unavailable, unavailable.outcome, 'en'),
    'Couldn’t confirm project registration. The Bot can’t access demo yet. Try adding the project again.',
  );
  assert.equal(
    kit.botTargetAccessRegistrationReceiptText(unavailable, unavailable.outcome, 'zh-CN'),
    '未能确认项目已添加。Bot 暂时无法访问“demo”，请重试添加项目。',
  );

  // 4. registrationIncomplete only (hidden char + multi-path comma join)
  const incomplete = decode(
    {
      projectPaths: ['/work/a', '/work/b'],
      registrationIncomplete: true,
    },
    {
      availableProjects: [
        { path: '/work/a', name: 'Alpha\u202E' },
        { path: '/work/b', name: 'Beta' },
      ],
    },
  );
  assert.equal(incomplete.outcome.registrationIncomplete, true);
  assert.equal(incomplete.outcome.registrationStatus, undefined);
  assert.equal(
    kit.botTargetAccessRegistrationReceiptText(incomplete, incomplete.outcome, 'en'),
    'The grant for Alpha[U+202E], Beta (Read-write files) was saved. Project registration and current folder access are unconfirmed.',
  );
  assert.equal(
    kit.botTargetAccessRegistrationReceiptText(incomplete, incomplete.outcome, 'zh-CN'),
    '已保存“Alpha[U+202E], Beta”的授权记录（读写文件）。暂时无法确认项目是否已添加、Bot 能否访问文件夹。',
  );

  // 4b. registrationIncomplete without saved level uses unknown-level wording
  const unknownLevel = decode({ level: undefined, registrationIncomplete: true }, { level: undefined });
  assert.equal(
    kit.botTargetAccessRegistrationReceiptText(unknownLevel, unknownLevel.outcome, 'en'),
    'The grant for demo (Access level unknown. Check on that computer.) was saved. Project registration and current folder access are unconfirmed.',
  );
  assert.equal(
    kit.botTargetAccessRegistrationReceiptText(unknownLevel, unknownLevel.outcome, 'zh-CN'),
    '已保存“demo”的授权记录（档位未知，请到那台电脑上看）。暂时无法确认项目是否已添加、Bot 能否访问文件夹。',
  );

  // 5. Missing registrationIncomplete keeps normal receipt intact
  const normal = decode({});
  assert.equal(normal.outcome.registrationIncomplete, undefined);
  assert.equal(normal.outcome.registrationStatus, undefined);
  assert.equal(kit.botTargetAccessRegistrationReceiptText(normal, normal.outcome, 'en'), undefined);
  assert.deepEqual(kit.botTargetAccessReceipt(normal, normal.outcome), {
    registered: true,
    migrated: false,
    level: 'write',
  });

  // 6. Malformed field types never drop the card and fall back safely
  for (const badFlag of ['true', 1, null, {}, [], false]) {
    const entry = decode({
      registrationIncomplete: badFlag,
      registrationStatus: { availableLevel: 'read' },
    });
    assert.ok(entry !== undefined);
    assert.equal(entry.outcome.registrationIncomplete, undefined);
    assert.equal(entry.outcome.registrationStatus, undefined);
    assert.equal(kit.botTargetAccessRegistrationReceiptText(entry, entry.outcome, 'en'), undefined);
  }
  for (const badStatus of [
    'bad',
    123,
    null,
    [],
    {},
    { availableLevel: 'admin' },
    { availableLevel: 123 },
    { availableLevel: null, archived: 'true' },
    { availableLevel: null, archived: 1 },
  ]) {
    const entry = decode({
      registrationIncomplete: true,
      registrationStatus: badStatus,
    });
    assert.ok(entry !== undefined);
    assert.equal(entry.outcome.registrationIncomplete, true);
    assert.equal(entry.outcome.registrationStatus, undefined);
    assert.equal(
      kit.botTargetAccessRegistrationReceiptText(entry, entry.outcome, 'en'),
      'The grant for demo (Read-write files) was saved. Project registration and current folder access are unconfirmed.',
    );
  }

  // 7. BotThreadCardsV2 wires incomplete registration receipt with error icon, danger tint, and top alignment
  const cardSrc = readFileSync(new URL('../main/ets/components/BotThreadCardsV2.ets', import.meta.url), 'utf8');
  assert.match(cardSrc, /botTargetAccessRegistrationReceiptText\(this\.entry,\s*out,\s*this\.lang\)/);
  assert.match(cardSrc, /icon:\s*this\.isRegistrationIncomplete\(\)\s*\?\s*'x-circle'\s*:\s*'shield'/);
  assert.match(cardSrc, /this\.isRegistrationIncomplete\(\)\s*\?\s*this\.palette\.danger\s*:\s*this\.palette\.ink3/);
  assert.match(cardSrc, /this\.isRegistrationIncomplete\(\)\s*\?\s*VerticalAlign\.Top\s*:\s*VerticalAlign\.Center/);
});


test('parseBotChannelView decodes strict boolean replyReview and computes default replyMode', () => {
  const base = { channelKey: 'plugin:demo:main', pluginId: 'demo', channelId: 'main' };
  const autoCh = parseBotChannelView({ ...base, replyReview: false }, 'h1');
  assert.equal(autoCh?.replyReview, false);
  assert.equal(kit.botChannelDefaultReplyMode(autoCh), 'auto');

  const reviewCh = parseBotChannelView({ ...base, replyReview: true }, 'h1');
  assert.equal(reviewCh?.replyReview, true);
  assert.equal(kit.botChannelDefaultReplyMode(reviewCh), 'review_first');

  const omittedCh = parseBotChannelView(base, 'h1');
  assert.equal(omittedCh?.replyReview, undefined);
  assert.equal(kit.botChannelDefaultReplyMode(omittedCh), 'review_first');
  assert.equal(kit.botChannelDefaultReplyMode(undefined), 'review_first');

  for (const bad of [null, 'false', 'true', 0, 1, {}, []]) {
    const ch = parseBotChannelView({ ...base, replyReview: bad }, 'h1');
    assert.equal(ch?.replyReview, undefined, `replyReview should ignore ${JSON.stringify(bad)}`);
    assert.equal(kit.botChannelDefaultReplyMode(ch), 'review_first');
  }
});

test('Bot chat level clears with explicit null and stays omitted on unrelated edits', () => {
  const wire = sampleBotWire({ chatLevel: 'read' });
  const clear = encodeBotChanges({ chatLevel: null });
  assert.deepEqual(clear, { chatLevel: null });
  assert.equal(parseBotView({ ...wire, ...clear }, 'h1').chatLevel, undefined);
  assert.deepEqual(encodeBotChanges({ name: 'Renamed' }), { name: 'Renamed' });
});
