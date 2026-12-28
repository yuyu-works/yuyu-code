import { SessionSendCoordinator } from '../main/ets/state/SessionSendCoordinator.ts';
import { normalizeLoadedDraft } from '../main/ets/state/DraftTypes.ts';
import * as sends from '../main/ets/state/PendingSend.ts';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';

import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import * as drafts from '../main/ets/state/ComposerDrafts.ts';
import { HostCallError, HostSessions } from '../main/ets/state/HostSessions.ts';
import { AttachmentDraft, restoredTile } from '../main/ets/state/AttachmentDraft.ts';
import * as swarm from '../main/ets/state/SwarmProtocol.ts';
import { withSessionChanges, withThread } from '../main/ets/state/SessionUpdates.ts';
import { listAllAgentProviders, listModelProviders } from '../main/ets/state/ProvidersProtocol.ts';
import { buildGlobalNeedItems, isSessionPending, pendingAskReadKey } from '../main/ets/state/RequestStore.ts';

function host(id, name = id) {
  return {
    id,
    name,
    platform: 'darwin',
    signal: 'lan',
    sessionCount: 0,
    runningCount: 0,
    needsYouCount: 0,
  };
}

function botView(id, name, hostId, mainSessionId, chatArchived = false) {
  return {
    id,
    hostId,
    handle: id,
    name,
    description: '',
    status: 'idle',
    paused: false,
    agentId: 'claude-code',
    defaultChatId: 'main',
    chats: [
      {
        id: 'main',
        kind: 'main',
        sessionId: mainSessionId,
        title: name,
        archived: chatArchived,
        createdAt: 1000,
        updatedAt: 9000,
      },
    ],
    grants: [],
    activeCount: 1,
    waitingCount: 1,
  };
}

function botMainSession(hostId, rawId, botId, botName, updatedAt = 9000) {
  return {
    id: `${hostId}/${rawId}`,
    hostId,
    hostName: hostId,
    title: botName,
    projectName: '',
    projectPath: '',
    agentId: 'claude-code',
    agentName: 'Claude Code',
    model: '',
    effort: 'medium',
    permissionMode: 'default',
    phase: 'needs_you',
    attention: 'permission',
    pendingRequestCount: 1,
    contextPercent: 0,
    updatedAt,
    unread: false,
    origin: 'bot_main',
    bot: { botId, botName, role: 'main', homeHostId: hostId },
  };
}

function botWorkSession(hostId, rawId, botId, botName, homeHostId, updatedAt = 9000) {
  return {
    id: `${hostId}/${rawId}`,
    hostId,
    hostName: hostId,
    title: 'Run tests',
    projectName: 'shop-app',
    projectPath: '/work/shop-app',
    agentId: 'claude-code',
    agentName: 'Claude Code',
    model: '',
    effort: 'medium',
    permissionMode: 'default',
    phase: 'needs_you',
    attention: 'permission',
    pendingRequestCount: 1,
    contextPercent: 0,
    updatedAt,
    unread: false,
    origin: 'bot_work',
    bot: { botId, botName, role: 'work', homeHostId, requestId: 'req-1' },
  };
}

function botWorkRequest(homeHostId, botId, targetHostId, rawSessionId) {
  return {
    id: 'req-1',
    hostId: homeHostId,
    botId,
    title: 'Run tests',
    prompt: 'Run npm test',
    source: { kind: 'main' },
    targetHostId: targetHostId === homeHostId ? null : targetHostId,
    targetHostName: targetHostId,
    targetPlatform: 'darwin',
    projectPath: '/work/shop-app',
    projectName: 'shop-app',
    agentId: 'claude-code',
    sessionId: rawSessionId,
    status: 'waiting_user',
    createdAt: 8000,
    updatedAt: 9000,
  };
}

function permissionAsk(requestId, command = 'npm test') {
  return {
    id: `entry-${requestId}`,
    kind: 'permission',
    entryId: `entry-${requestId}`,
    calm: false,
    answeredInline: false,
    closesOnExpire: false,
    entry: {
      id: `entry-${requestId}`,
      kind: 'permission',
      createdAt: 9000,
      permission: {
        requestId,
        toolName: 'Bash',
        toolKind: 'execute',
        command,
        options: [],
      },
    },
  };
}

function passedOnAsk(requestId, workSessionId = 's-work', workHostId = undefined, command = 'npm test') {
  return {
    id: `card-${requestId}`,
    kind: 'bot_work_request',
    entryId: `card-${requestId}`,
    calm: false,
    answeredInline: true,
    closesOnExpire: false,
    entry: {
      id: `card-${requestId}`,
      kind: 'bot_work_request',
      createdAt: 9000,
      botWorkRequest: {
        id: `bwr-${requestId}`,
        workSessionId,
        workSessionTitle: 'Run tests',
        workAgentId: 'claude-code',
        workHostId,
        toolTitle: command,
        toolKind: 'execute',
        locations: [],
        permission: {
          requestId,
          toolName: 'Bash',
          toolKind: 'execute',
          command,
          options: [],
        },
      },
    },
  };
}

function botAtWork({
  pendingAsks,
  workHost = 'h1',
  chatArchived = false,
  withWorkSummary = true,
  hostIds = undefined,
}) {
  const main = botMainSession('h1', 's-main', 'bot-ops', 'Ops Assistant', 9000);
  const work = botWorkSession(workHost, 's-work', 'bot-ops', 'Ops Assistant', 'h1', 9000);
  const bot = botView('bot-ops', 'Ops Assistant', 'h1', 's-main', chatArchived);
  const req = botWorkRequest('h1', 'bot-ops', workHost, 's-work');
  const botSessions = withWorkSummary ? [work, main] : [main];
  return buildGlobalNeedItems({
    hosts: [host('h2', 'Studio'), host('h1', 'Mac')],
    hostOnline: () => true,
    sessions: [],
    subSessions: [],
    tasks: [],
    taskSessions: [],
    bots: [bot],
    botRequests: [req],
    botSessions,
    pendingAsks,
    hostIds,
  });
}

test('#329: a request of a Bot work passed on to its chat has one row, the Bot chat', () => {
  const sameHost = botAtWork({
    pendingAsks: {
      'h1/s-main': { requests: [passedOnAsk('p1')], answeredHere: false, loading: false, readKey: 'k1' },
      'h1/s-work': { requests: [permissionAsk('p1')], answeredHere: false, loading: false, readKey: 'k2' },
    },
  });
  assert.equal(sameHost.length, 1);
  assert.equal(sameHost[0].sessionId, 'h1/s-main');
  assert.equal(sameHost[0].session?.origin, 'bot_main');

  const crossHost = botAtWork({
    workHost: 'h2',
    pendingAsks: {
      'h1/s-main': {
        requests: [passedOnAsk('p1', 's-work', 'h2')],
        answeredHere: false,
        loading: false,
        readKey: 'k1',
      },
      'h2/s-work': { requests: [permissionAsk('p1')], answeredHere: false, loading: false, readKey: 'k2' },
    },
  });
  assert.equal(crossHost.length, 1);
  assert.equal(crossHost[0].sessionId, 'h1/s-main');
  assert.equal(crossHost[0].session?.origin, 'bot_main');

  // Works even when the Bot work item has no SessionSummary yet (only BotRequest + fullSessionId).
  const withoutSummary = botAtWork({
    withWorkSummary: false,
    pendingAsks: {
      'h1/s-main': { requests: [passedOnAsk('p1')], answeredHere: false, loading: false, readKey: 'k1' },
      'h1/s-work': { requests: [permissionAsk('p1')], answeredHere: false, loading: false, readKey: 'k2' },
    },
  });
  assert.equal(withoutSummary.length, 1);
  assert.equal(withoutSummary[0].sessionId, 'h1/s-main');
});

test('#329: answering it in the chat does not bring the work row back', () => {
  // Optimistically answered via markRequestAnsweredOptimistically (removed from requests, kept in answeredRequests).
  const optimistic = botAtWork({
    pendingAsks: {
      'h1/s-main': {
        requests: [],
        answeredHere: true,
        answeredRequestIds: [JSON.stringify(['h1/s-main', 'p1'])],
        answeredRequests: [passedOnAsk('p1')],
        loading: false,
        readKey: 'k1',
      },
      'h1/s-work': { requests: [permissionAsk('p1')], answeredHere: false, loading: false, readKey: 'k2' },
    },
  });
  assert.deepEqual(optimistic, []);

  // Also when still in requests alongside answeredRequestIds.
  const flagged = botAtWork({
    pendingAsks: {
      'h1/s-main': {
        requests: [passedOnAsk('p1')],
        answeredHere: true,
        answeredRequestIds: [JSON.stringify(['h1/s-main', 'p1'])],
        loading: false,
        readKey: 'k1',
      },
      'h1/s-work': { requests: [permissionAsk('p1')], answeredHere: false, loading: false, readKey: 'k2' },
    },
  });
  assert.deepEqual(flagged, []);
});

test('#329: a chat and a work session waiting on different things both stay', () => {
  const cases = [
    // Chat waits on its own permission p1 (not forwarded), work waits on p1.
    {
      'h1/s-main': { requests: [permissionAsk('p1')], answeredHere: false, loading: false, readKey: 'k1' },
      'h1/s-work': { requests: [permissionAsk('p1')], answeredHere: false, loading: false, readKey: 'k2' },
    },
    // Different permission request ids.
    {
      'h1/s-main': { requests: [passedOnAsk('p1')], answeredHere: false, loading: false, readKey: 'k1' },
      'h1/s-work': { requests: [permissionAsk('p2')], answeredHere: false, loading: false, readKey: 'k2' },
    },
    // Forwarded from a different work session.
    {
      'h1/s-main': { requests: [passedOnAsk('p1', 's-other')], answeredHere: false, loading: false, readKey: 'k1' },
      'h1/s-work': { requests: [permissionAsk('p1')], answeredHere: false, loading: false, readKey: 'k2' },
    },
    // Forwarded from a different host than the work session.
    {
      'h1/s-main': {
        requests: [passedOnAsk('p1', 's-work', 'h2')],
        answeredHere: false,
        loading: false,
        readKey: 'k1',
      },
      'h1/s-work': { requests: [permissionAsk('p1')], answeredHere: false, loading: false, readKey: 'k2' },
    },
    // Work session requests not read yet.
    {
      'h1/s-main': { requests: [passedOnAsk('p1')], answeredHere: false, loading: false, readKey: 'k1' },
    },
  ];
  for (const pendingAsks of cases) {
    const items = botAtWork({ pendingAsks });
    assert.equal(items.length, 2, JSON.stringify(pendingAsks));
  }
});

test('#329: a work session waiting on more than the chat shows keeps only what is left', () => {
  const items = botAtWork({
    pendingAsks: {
      'h1/s-main': { requests: [passedOnAsk('p1', 's-work', undefined, 'npm test')], answeredHere: false, loading: false, readKey: 'k1' },
      'h1/s-work': {
        requests: [permissionAsk('p1', 'npm test'), permissionAsk('p2', 'npm publish')],
        answeredHere: false,
        loading: false,
        readKey: 'k2',
      },
    },
  });
  assert.equal(items.length, 2);
  const workItem = items.find((it) => it.sessionId === 'h1/s-work');
  const chatItem = items.find((it) => it.sessionId === 'h1/s-main');
  assert.ok(chatItem, 'chat item present');
  assert.ok(workItem, 'work item present for unforwarded request');
  assert.equal(workItem.request?.entry?.permission?.command, 'npm publish');
});

test('#329: an archived Bot chat does not hide an active waiting work session', () => {
  const items = botAtWork({
    chatArchived: true,
    pendingAsks: {
      'h1/s-main': { requests: [passedOnAsk('p1')], answeredHere: false, loading: false, readKey: 'k1' },
      'h1/s-work': { requests: [permissionAsk('p1')], answeredHere: false, loading: false, readKey: 'k2' },
    },
  });
  assert.equal(items.length, 1);
  assert.equal(items[0].sessionId, 'h1/s-work');
});

test('#329: AppStore keeps counts aligned across greeting, badge, bar, and list, and does not revive work row after optimistic chat answer', () => {
  const appSource = stripTypeScriptTypes(readFileSync(new URL('../main/ets/state/AppStore.ets', import.meta.url), 'utf8')
    .replace(/^@Observed\r?\n/gm, '')).replace(/^import[\s\S]*?;\r?\n/gm, '').replace(/^export /gm, '');
  const deps = {
    ...kit, ...sends, normalizeLoadedDraft, SessionSendCoordinator, currentHostStorageScope: () => 'official', ...swarm, HostCallError, HostSessions, AttachmentDraft, restoredTile, withSessionChanges, withThread,
    buildGlobalNeedItems, isSessionPending, pendingAskReadKey, listAllAgentProviders, listModelProviders,
    requestStrings: () => ({ requestGone: 'gone', requestsGone: '{n} gone' }),
    writeAppearancePref: () => {}, APPEARANCE_KEY_STAR_RECORD: 'star', util: { generateRandomUUID: randomUUID },
    ...drafts, PreferencesDraftStorage: class { read() { return ''; } async write() {} },
  };
  const Store = new Function(...Object.keys(deps), appSource + '\nreturn AppStore;')(...Object.values(deps));
  const store = new Store();
  store.hosts = [host('h1', 'Mac')];
  store.bots = [botView('bot-ops', 'Ops Assistant', 'h1', 's-main')];
  store.botRequests = [botWorkRequest('h1', 'bot-ops', 'h1', 's-work')];
  store.botSessions = [
    botWorkSession('h1', 's-work', 'bot-ops', 'Ops Assistant', 'h1', 9000),
    botMainSession('h1', 's-main', 'bot-ops', 'Ops Assistant', 9000),
  ];
  store.overviewResolutionScope = id => id;
  store.pendingAsksBySession = {
    'h1/s-main': { resolutionScope: 'h1', requests: [passedOnAsk('p1')], answeredHere: false, loading: false, readKey: 'k1' },
    'h1/s-work': { resolutionScope: 'h1', requests: [permissionAsk('p1')], answeredHere: false, loading: false, readKey: 'k2' },
  };

  assert.equal(store.globalNeedItems().length, 1);
  assert.equal(store.overviewBlockingBadgeCount(), 1);
  assert.equal(store.globalNeedItems()[0].sessionId, 'h1/s-main');

  // Optimistically answering in Bot chat keeps the work row suppressed until the host settles it.
  store.markRequestAnsweredOptimistically('h1/s-main', 'card-p1');
  assert.equal(store.globalNeedItems().length, 0);
  assert.equal(store.overviewBlockingBadgeCount(), 0);

  // Greeting, bar, sheet, and Overview all read globalNeedItems().
  const read = (path) => readFileSync(new URL(`../main/ets/${path}`, import.meta.url), 'utf8');
  assert.match(read('pages/HomeSessionsTab.ets'), /this\.store\.globalNeedItems\(hostIds\)\.length/);
  assert.match(read('components/RequestBar.ets'), /this\.store\.globalNeedItems\(\)/);
  assert.match(read('components/RequestSheet.ets'), /this\.store\.globalNeedItems\(/);
  assert.match(read('components/OverviewReviewTypes.ets'), /store\.globalNeedItems\(/);
});
