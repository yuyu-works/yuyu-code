// Personal Agent domain logic (#408): ordering, deliverables, shared content, completion
// notifications and artifact deep links.

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  BOT_MAX_DELIVERABLES,
  PERSONAL_AGENT_V1_FEATURE,
  SHARED_ATTACHMENT_MAX_BYTES,
  SHARED_ATTACHMENT_MAX_COUNT,
  botReportPlace,
  buildNotificationDeepLinkUri,
  buildPersonalAgentNotificationSpec,
  buildRoutingProfileForAutoRouteToggle,
  buildRoutingProfileForSpecialtiesSave,
  classifySharedUtd,
  composeSharedPrompt,
  defaultArtifactExportFormat,
  deliverablesOfRequest,
  deliverablesRenderKey,
  effectiveAcceptAutoRoute,
  formatDeliverableSize,
  formatDurationShort,
  hostHasPersonalAgentFeature,
  isBotPersonalAgent,
  isHostOfflineErrorCode,
  markdownPlainText,
  normalizeIncomingShareRecords,
  orderBotsWithPersonalFirst,
  orderShareCandidateBots,
  otherSourceHostId,
  parseExternalDeepLink,
  pickDefaultShareBot,
  previewableDeliverables,
  primaryArtifactDeliverable,
  primaryDeliverableOf,
  primaryFileDeliverable,
  reassignCandidates,
  recentShareSessions,
  resolveArtifactDeepLinkTarget,
  resolveEffectiveDeliverables,
  selectTurnCompletionRequest,
  shouldSetCreatedBotAsPersonal,
  shouldSuppressBotWorkCompletionNotification,
  shouldUseArtifactExportRpcForPdf,
} from '../main/ets/index.ts';

function makeBot(id, overrides = {}) {
  return {
    id,
    hostId: 'h1',
    name: id,
    handle: id,
    description: '',
    avatar: { kind: 'preset', preset: 'fox', palette: 'fox' },
    agentId: 'claude-code',
    targets: [],
    scope: { level: 'commands', web: false },
    limits: { maxConcurrent: 2, maxDaily: 20, timeLimitMinutes: 30, maxUnattendedRounds: 10 },
    paused: false,
    roleMarkdown: '',
    status: 'idle',
    unread: false,
    activeCount: 0,
    needsYouCount: 0,
    pendingHostCount: 0,
    todayCount: 0,
    memoryCount: 0,
    createdAt: 100,
    updatedAt: 200,
    ...overrides,
  };
}

test('personal-agent-v1 feature flag gates detection and list ordering', () => {
  assert.equal(hostHasPersonalAgentFeature(undefined), false);
  assert.equal(hostHasPersonalAgentFeature(['bots-v2']), false);
  assert.equal(hostHasPersonalAgentFeature(['bots-v2', PERSONAL_AGENT_V1_FEATURE]), true);

  const b1 = makeBot('bot-alpha1', { hostId: 'h1', name: 'Ops' });
  const b2 = makeBot('bot-assist', { hostId: 'h1', name: 'My Assistant' });
  const b3 = makeBot('bot-legacy', { hostId: 'h2', name: 'Legacy Bot' });
  const b4 = makeBot('bot-legpa1', { hostId: 'h2', name: 'Legacy PA' });

  assert.equal(isBotPersonalAgent(b2, 'bot-assist', true), true);
  assert.equal(isBotPersonalAgent(b2, 'bot-assist', false), false);
  assert.equal(isBotPersonalAgent(b1, 'bot-assist', true), false);

  const personalMap = new Map([
    ['h1', 'bot-assist'],
    ['h2', 'bot-legpa1'],
  ]);
  const supported = new Set(['h1']); // h2 lacks personal-agent-v1

  const ordered = orderBotsWithPersonalFirst([b1, b2, b3, b4], personalMap, supported);
  assert.deepEqual(
    ordered.map((b) => b.id),
    ['bot-assist', 'bot-alpha1', 'bot-legacy', 'bot-legpa1'],
  );

  // When no host supports personal-agent-v1, original order stays completely untouched.
  const untouched = orderBotsWithPersonalFirst([b1, b2, b3, b4], personalMap, new Set());
  assert.deepEqual(
    untouched.map((b) => b.id),
    ['bot-alpha1', 'bot-assist', 'bot-legacy', 'bot-legpa1'],
  );
});

test('a job can go to the Bots that take work from the one that gave it, paused ones last', () => {
  const collab = (overrides) => ({ acceptHandoffs: true, isPrivate: false, exceptions: [], ...overrides });
  const bots = [
    makeBot('bot-origin'),
    makeBot('bot-paused', { paused: true }),
    makeBot('bot-now', { collab: collab({ acceptHandoffs: false }) }),
    makeBot('bot-closed', { collab: collab({ acceptHandoffs: false }) }),
    makeBot('bot-private', { collab: collab({ isPrivate: true }) }),
    makeBot('bot-friend', { collab: collab({ isPrivate: true, acceptHandoffs: false, exceptions: ['bot-origin'] }) }),
    makeBot('bot-open'),
    makeBot('bot-away', { hostId: 'h2' }),
  ];
  const ids = (current) => reassignCandidates(bots, 'h1', 'bot-origin', current).map((bot) => bot.id);
  assert.deepEqual(ids('bot-now'), ['bot-now', 'bot-friend', 'bot-open', 'bot-paused']);
  assert.deepEqual(ids('bot-origin'), ['bot-friend', 'bot-open', 'bot-paused']);
});

test('a result is pasted without its Markdown', () => {
  const summary = '## Quote\n\n**Total**: 12,000, see [the sheet](https://example.com/q).\n\n' +
    '1. Check `B4`\n2. Send it\n   - [x] to Li\n\n| Item | Price |\n| --- | --- |\n| A | 1 |\n\n---\n\n```\na = 1\n```';
  assert.equal(markdownPlainText(summary),
    'Quote\n\nTotal: 12,000, see the sheet (https://example.com/q).\n\n' +
    '1. Check B4\n2. Send it\n  - [x] to Li\n\nItem\tPrice\nA\t1\n\na = 1');
});

test('deliverable helpers extract primary artifact/file, filter code_change, and format metadata', () => {
  const art = {
    kind: 'artifact',
    artifactId: 'art_1',
    version: 3,
    title: '客户报价单',
    artifactType: 'sheet',
    hostId: 'h1',
    projectPath: '/work',
    bytes: 153600,
  };
  const file = {
    kind: 'file',
    name: 'report.pdf',
    relativePath: 'outputs/report.pdf',
    bytes: 2 * 1024 * 1024,
    mimeType: 'application/pdf',
    hostId: 'h1',
  };
  const code = { kind: 'code_change', requestId: 'req-1' };

  const req = { id: 'req-1', deliverables: [code, art, file] };
  assert.equal(deliverablesOfRequest(req).length, 3);
  assert.equal(BOT_MAX_DELIVERABLES, 32);
  assert.equal(isHostOfflineErrorCode('host_offline'), true);
  assert.equal(isHostOfflineErrorCode('unavailable'), false);

  // A private Bot takes no job on its own unless its settings say so.
  assert.equal(effectiveAcceptAutoRoute(makeBot('bot-norm01')), true);
  assert.equal(
    effectiveAcceptAutoRoute(makeBot('bot-priv01', { collab: { acceptHandoffs: true, isPrivate: true, exceptions: [] } })),
    false,
  );
  assert.equal(
    effectiveAcceptAutoRoute(makeBot('bot-priv02', {
      collab: { acceptHandoffs: true, isPrivate: true, exceptions: [] },
      routing: { acceptAutoRoute: true, specialties: [], examples: [], defaultTarget: null },
    })),
    true,
  );

  assert.equal(primaryArtifactDeliverable(req.deliverables)?.artifactId, 'art_1');
  assert.equal(primaryFileDeliverable(req.deliverables)?.name, 'report.pdf');
  assert.equal(previewableDeliverables(req.deliverables).length, 2);

  assert.equal(defaultArtifactExportFormat('document'), 'docx');
  assert.equal(defaultArtifactExportFormat('sheet'), 'xlsx');
  assert.equal(defaultArtifactExportFormat('slides'), 'pptx');
  assert.equal(defaultArtifactExportFormat('page'), 'pdf');
  assert.equal(defaultArtifactExportFormat('canvas'), 'pdf');

  assert.equal(formatDeliverableSize(0), '');
  assert.equal(formatDeliverableSize(512), '512 B');
  assert.equal(formatDeliverableSize(153600), '150 KB');
  assert.equal(formatDeliverableSize(2 * 1024 * 1024), '2 MB');

  assert.equal(formatDurationShort(15_000, true), '15 秒');
  assert.equal(formatDurationShort(360_000, true), '6 分');
  assert.equal(formatDurationShort(3_900_000, false), '1h 5m');

  assert.deepEqual(primaryDeliverableOf(req.deliverables), {
    kind: 'artifact', title: '客户报价单', artifactId: 'art_1', artifactType: 'sheet', version: 3, hostId: 'h1',
  });
  assert.deepEqual(primaryDeliverableOf([code, file]), { kind: 'file', title: 'report.pdf', hostId: 'h1' });
  assert.equal(primaryDeliverableOf([code]), undefined);
  // A computer refuses to be asked to go through itself.
  assert.deepEqual(['h2', 'h1', null, undefined, ''].map((id) => otherSourceHostId(id, 'h1')), ['h2', null, null, null, null]);
});

test('a completion notification leads to the result in the chat, and its button to the artifact', () => {
  assert.equal(shouldSuppressBotWorkCompletionNotification('bot_work', true, false), true);
  assert.equal(shouldSuppressBotWorkCompletionNotification('bot_work', false, false), false);
  assert.equal(shouldSuppressBotWorkCompletionNotification('bot_work', true, true), false);
  assert.equal(shouldSuppressBotWorkCompletionNotification('bot_main', true, false), false);

  const spec = buildPersonalAgentNotificationSpec(
    {
      hostId: 'h1',
      hostName: 'MacBook Pro',
      sessionId: 'h1/s-main',
      sessionTitle: 'My Assistant',
      botId: 'bot-assist',
      chatId: 'c-2',
      botName: '我的助理',
      requestId: 'req-9',
      summaryText: '报价已按旧模板算好',
      isError: false,
      deliverableCount: 2,
      primaryDeliverable: {
        kind: 'artifact',
        title: '张总报价单',
        artifactId: 'art_quote99',
        artifactType: 'sheet',
        version: 2,
        hostId: 'h1',
      },
      supportsPersonalAgent: true,
    },
    true,
    true,
    1024,
  );
  assert.equal(spec.title, '我的助理 交回了');
  assert.match(spec.body, /张总报价单/);
  const tapped = parseExternalDeepLink(buildNotificationDeepLinkUri(spec.primaryLink));
  assert.deepEqual([tapped?.kind, tapped?.hostId, tapped?.botId, tapped?.chatId, tapped?.requestId],
    ['bot', 'h1', 'bot-assist', 'c-2', 'req-9']);

  // Deep link URI round-trip for artifact preview notification (remote & local deliverables)
  const uri = buildNotificationDeepLinkUri(spec.artifactLink);
  const parsed = parseExternalDeepLink(uri);
  assert.ok(parsed);
  assert.equal(parsed.kind, 'artifact');
  assert.equal(parsed.hostId, 'h1');
  assert.equal(parsed.artifactId, 'art_quote99');
  assert.equal(parsed.artifactVersion, 2);
  assert.equal(parsed.artifactType, 'sheet');
  assert.equal(parsed.artifactTitle, '张总报价单');
  assert.equal(parsed.deliverableSourceHostId, 'h1');
  assert.equal(parsed.botId, 'bot-assist');
  assert.equal(parsed.requestId, 'req-9');

  // Local deliverable (hostId: null) round-trips deliverableSourceHostId as null
  const localSpec = buildPersonalAgentNotificationSpec(
    {
      hostId: 'h1',
      hostName: 'MacBook Pro',
      sessionId: 'h1/s-main',
      sessionTitle: 'My Assistant',
      botId: 'bot-assist',
      botName: '我的助理',
      summaryText: '已生成',
      isError: false,
      primaryDeliverable: {
        kind: 'artifact',
        title: '周报',
        artifactId: 'art_local1',
        artifactType: 'document',
        version: 1,
        hostId: null,
      },
      supportsPersonalAgent: true,
    },
    true,
    true,
  );
  const parsedLocal = parseExternalDeepLink(buildNotificationDeepLinkUri(localSpec.artifactLink));
  assert.equal(parsedLocal?.kind, 'artifact');
  assert.equal(parsedLocal?.hostId, 'h1');
  assert.equal(parsedLocal?.deliverableSourceHostId, null);

  // Remote deliverable (hostId: 'h-remote') keeps home hostId='h1' and carries deliverableSourceHostId='h-remote'
  const remoteSpec = buildPersonalAgentNotificationSpec(
    {
      hostId: 'h1',
      hostName: 'MacBook Pro',
      sessionId: 'h1/s-main',
      sessionTitle: 'My Assistant',
      botId: 'bot-assist',
      botName: '我的助理',
      summaryText: '已生成',
      isError: false,
      primaryDeliverable: {
        kind: 'artifact',
        title: '远程图表',
        artifactId: 'art_remote1',
        artifactType: 'page',
        version: 3,
        hostId: 'h-remote',
      },
      supportsPersonalAgent: true,
    },
    true,
    true,
  );
  const parsedRemote = parseExternalDeepLink(buildNotificationDeepLinkUri(remoteSpec.artifactLink));
  assert.equal(parsedRemote?.kind, 'artifact');
  assert.equal(parsedRemote?.hostId, 'h1');
  assert.equal(parsedRemote?.deliverableSourceHostId, 'h-remote');

  // Invalid artifact link missing artifactId is ignored
  assert.equal(parseExternalDeepLink('com.anzhiyu.yuyucode.harmonyos://artifact?hostId=h1'), null);

  // Privacy redaction hides title/body details while keeping navigation target
  const redacted = buildPersonalAgentNotificationSpec(
    {
      hostId: 'h1',
      hostName: 'MacBook Pro',
      sessionId: 'h1/s-main',
      sessionTitle: 'Secret',
      botId: 'bot-assist',
      botName: 'Secret Bot',
      summaryText: 'Confidential numbers',
      isError: false,
      primaryDeliverable: {
        kind: 'artifact',
        title: 'Secret Sheet',
        artifactId: 'art_secret',
        artifactType: 'sheet',
        version: 1,
      },
      supportsPersonalAgent: true,
    },
    false,
    false,
    2048,
  );
  assert.equal(redacted.title, 'MacBook Pro');
  assert.equal(redacted.body, 'Open Yuyu Code to view details');
  assert.equal(redacted.primaryLink.kind, 'bot');
  assert.equal(redacted.artifactLink?.kind, 'artifact');

  // Failure routes to Bot chat rather than artifact preview
  const errSpec = buildPersonalAgentNotificationSpec(
    {
      hostId: 'h1',
      hostName: 'MacBook Pro',
      sessionId: 'h1/s-main',
      sessionTitle: 'My Assistant',
      botId: 'bot-assist',
      botName: '我的助理',
      summaryText: '目标电脑离线超时',
      isError: true,
      primaryDeliverable: {
        kind: 'artifact',
        title: 'Ignored',
        artifactId: 'art_x',
      },
      supportsPersonalAgent: true,
    },
    true,
    true,
    3000,
  );
  assert.equal(errSpec.artifactLink, undefined);
  assert.equal(errSpec.primaryLink.kind, 'bot');
  assert.equal(errSpec.title, '我的助理 没做成');
});

test('system share normalization classifies UTDs, rejects >20MB files, enforces 20-file cap, and composes prompts', () => {
  assert.equal(classifySharedUtd('general.plain-text', undefined, undefined, 'hello'), 'text');
  assert.equal(classifySharedUtd('general.hyperlink', undefined, undefined, 'https://example.com'), 'link');
  assert.equal(classifySharedUtd('general.png', undefined, 'file:///a.png', undefined), 'image');
  assert.equal(classifySharedUtd('com.adobe.pdf', undefined, 'file:///doc.pdf', undefined), 'file');

  const records = [
    { utd: 'general.plain-text', content: '张总：下周三前要报价' },
    { utd: 'general.hyperlink', content: 'https://example.com/spec', title: '需求文档' },
    { utd: 'general.jpeg', uri: 'file:///cache/a.jpg', title: '现场图.jpg', sizeBytes: 120_000 },
    // Duplicate URI should be deduplicated
    { utd: 'general.jpeg', uri: 'file:///cache/a.jpg', title: '现场图.jpg', sizeBytes: 120_000 },
    // Oversized file should be skipped and listed in oversizedNames
    { utd: 'general.file', uri: 'file:///cache/huge.zip', title: 'huge.zip', sizeBytes: SHARED_ATTACHMENT_MAX_BYTES + 1 },
  ];

  const payload = normalizeIncomingShareRecords('sh-1', 1000, records);
  assert.ok(payload);
  assert.equal(payload.textCount, 2);
  assert.equal(payload.imageCount, 1);
  assert.equal(payload.fileCount, 0);
  assert.deepEqual(payload.oversizedNames, ['huge.zip']);
  assert.equal(payload.droppedCount, 0);

  const prompt = composeSharedPrompt(payload, '按上次的模板做');
  assert.match(prompt, /按上次的模板做/);
  assert.match(prompt, /张总：下周三前要报价/);
  assert.match(prompt, /https:\/\/example\.com\/spec/);

  // Cap at SHARED_ATTACHMENT_MAX_COUNT (20)
  const manyFiles = Array.from({ length: SHARED_ATTACHMENT_MAX_COUNT + 4 }, (_, i) => ({
    utd: 'general.file',
    uri: `file:///cache/f-${i}.pdf`,
    title: `f-${i}.pdf`,
    sizeBytes: 1024,
  }));
  const capped = normalizeIncomingShareRecords('sh-2', 2000, manyFiles);
  assert.ok(capped);
  assert.equal(capped.fileItems.length, SHARED_ATTACHMENT_MAX_COUNT);
  assert.equal(capped.droppedCount, 4);

  // Empty records return null
  assert.equal(normalizeIncomingShareRecords('sh-3', 3000, []), null);
});

test('share targets list the assistant first and leave out computers without the feature', () => {
  const bOnlineSpecialist = makeBot('bot-spec01', { hostId: 'h1', name: 'Ops' });
  const bOnlinePersonal = makeBot('bot-pa0001', { hostId: 'h1', name: 'My Assistant' });
  const bOfflinePersonal = makeBot('bot-pa0002', { hostId: 'h2', name: 'Office Assistant' });
  const bPaused = makeBot('bot-paus01', { hostId: 'h1', name: 'Paused', paused: true });
  const bLegacy = makeBot('bot-leg001', { hostId: 'h3', name: 'Legacy' });

  const personalMap = new Map([
    ['h1', 'bot-pa0001'],
    ['h2', 'bot-pa0002'],
  ]);
  const supported = new Set(['h1', 'h2']); // h3 unsupported -> excluded from bot chips
  const online = new Set(['h1']);

  const ordered = orderShareCandidateBots(
    [bOnlineSpecialist, bPaused, bOfflinePersonal, bOnlinePersonal, bLegacy],
    personalMap,
    supported,
    online,
  );
  assert.deepEqual(
    ordered.map((b) => b.id),
    ['bot-pa0001', 'bot-pa0002', 'bot-spec01', 'bot-paus01'],
  );
  assert.equal(pickDefaultShareBot(ordered, personalMap, supported, online)?.id, 'bot-pa0001');
});

test('a share offers the latest sessions of every computer and keeps the picked one', () => {
  const session = (id, updatedAt, overrides = {}) => ({ id, hostId: id.split('/')[0], updatedAt, ...overrides });
  // The store lists one computer after the other.
  const sessions = [
    ...Array.from({ length: 10 }, (_, i) => session(`h1/s${i}`, 100 + i)),
    session('h2/busy', 300),
    session('h2/old', 1),
    session('h2/archived', 400, { archivedAt: 500 }),
    session('h2/bot-work', 400, { origin: 'bot_work' }),
  ];
  const ids = (pickedId) => recentShareSessions(sessions, pickedId).map((s) => s.id);

  assert.deepEqual(ids(''), ['h2/busy', 'h1/s9', 'h1/s8', 'h1/s7', 'h1/s6', 'h1/s5', 'h1/s4', 'h1/s3']);
  assert.deepEqual(ids('h2/old'), ['h2/busy', 'h1/s9', 'h1/s8', 'h1/s7', 'h1/s6', 'h1/s5', 'h1/s4', 'h2/old']);
  assert.deepEqual(ids('h2/archived'), ids(''));
});

test('typed artifacts use artifacts.export for PDF and sheet defaults to xlsx', () => {
  assert.equal(shouldUseArtifactExportRpcForPdf('document'), true);
  assert.equal(shouldUseArtifactExportRpcForPdf('slides'), true);
  assert.equal(shouldUseArtifactExportRpcForPdf('sheet'), true);
  assert.equal(shouldUseArtifactExportRpcForPdf('page'), false);
  assert.equal(shouldUseArtifactExportRpcForPdf('canvas'), false);
  assert.equal(defaultArtifactExportFormat('sheet'), 'xlsx');
  assert.equal(defaultArtifactExportFormat('document'), 'docx');
  assert.equal(defaultArtifactExportFormat('slides'), 'pptx');
  assert.equal(defaultArtifactExportFormat('page'), 'pdf');
});

test('saving specialties on a private Bot preserves acceptAutoRoute=false', () => {
  const privateBot = makeBot('bot-priv01', {
    collab: { isPrivate: true, acceptHandoffs: false, exceptions: [] },
    routing: undefined,
  });
  assert.equal(effectiveAcceptAutoRoute(privateBot), false);
  const nextPrivate = buildRoutingProfileForSpecialtiesSave(privateBot, ['财务', '合同']);
  assert.equal(nextPrivate.acceptAutoRoute, false);
  assert.deepEqual(nextPrivate.specialties, ['财务', '合同']);

  const toggledOn = buildRoutingProfileForAutoRouteToggle(privateBot, true);
  assert.equal(toggledOn.acceptAutoRoute, true);

  const normalBot = makeBot('bot-pub001', { routing: undefined });
  assert.equal(buildRoutingProfileForSpecialtiesSave(normalBot, ['周报']).acceptAutoRoute, true);
});

test('an emptied list of files is not filled from an older one', () => {
  const old = {
    kind: 'artifact',
    artifactId: 'art_1',
    version: 1,
    title: 'Old',
    artifactType: 'document',
    hostId: null,
    projectPath: '/p',
  };
  assert.deepEqual(resolveEffectiveDeliverables([], [old]), []);
  assert.equal(resolveEffectiveDeliverables(undefined, [old]).length, 1);
  assert.notEqual(deliverablesRenderKey([old]), deliverablesRenderKey([{ ...old, version: 2 }]));
});

test('only onboarding on a computer with the feature makes a new Bot the assistant', () => {
  assert.equal(shouldSetCreatedBotAsPersonal(true, true), true);
  assert.equal(shouldSetCreatedBotAsPersonal(true, false), false);
  assert.equal(shouldSetCreatedBotAsPersonal(false, true), false);
  assert.equal(shouldSetCreatedBotAsPersonal(undefined, true), false);
});

test('a finished turn takes only its own request, and its link opens the latest version where it is', () => {
  const oldReq = {
    id: 'req-yesterday',
    hostId: 'h1',
    botId: 'bot-pa0001',
    title: 'Yesterday quote',
    prompt: 'Draft quote',
    source: { kind: 'main' },
    targetHostId: 'h-remote',
    targetHostName: 'Studio',
    targetPlatform: 'darwin',
    projectPath: '/sales',
    projectName: 'sales',
    agentId: 'claude-code',
    scope: { level: 'commands', web: false },
    worktree: false,
    status: 'delivered',
    createdAt: 1000,
    updatedAt: 2000,
    endedAt: 2000,
    deliverables: [
      {
        kind: 'artifact',
        artifactId: 'art_v3',
        version: 3,
        title: 'Q3 Quote',
        artifactType: 'sheet',
        hostId: 'h-remote',
        projectPath: '/sales',
      },
    ],
  };

  const assistant = makeBot('bot-pa0001', {
    mainSessionId: 's-main',
    handoffs: [{
      id: 'ho-1', fromBotId: 'bot-pa0001', toBotId: 'bot-writer', fromSessionId: 's-main', title: 'Quote', chain: [],
      status: 'completed', createdAt: 1000,
    }],
  });
  const writer = makeBot('bot-writer', { mainSessionId: 's-writer' });
  const bots = [writer, assistant];
  const notified = new Set();
  const finished = (sessionId, ...requests) =>
    selectTurnCompletionRequest(sessionId, undefined, requests, bots, 'h1', 5000, notified);

  // Unrelated follow-up bot_main turn started at 5000 must NOT re-attach yesterday's request (endedAt 2000)
  assert.equal(finished('s-main', oldReq), undefined);

  // Freshly delivered request (endedAt 6000 > prevTurnUpdatedAt 5000) IS attached once, never repeated
  const freshReq = { ...oldReq, id: 'req-fresh', endedAt: 6000, updatedAt: 6000 };
  const picked = finished('s-main', oldReq, freshReq);
  assert.equal(picked?.id, 'req-fresh');
  notified.add(picked.id);
  assert.equal(finished('s-main', oldReq, freshReq), undefined);

  // What another Bot did for the assistant comes back to the assistant's chat, not to that Bot's own.
  const handedOff = {
    ...freshReq, id: 'req-writer', botId: 'bot-writer', source: { kind: 'handoff', handoffId: 'ho-1', sessionId: 's-writer' },
  };
  assert.deepEqual(botReportPlace(handedOff, bots), { botId: 'bot-pa0001', chatId: 'main', sessionId: 's-main' });
  assert.equal(finished('s-writer', handedOff), undefined);
  assert.equal(finished('s-main', handedOff)?.id, 'req-writer');
  // A session of the user's own that handed a job over has no Bot.
  const fromSession = [{ ...writer, handoffs: [{ ...assistant.handoffs[0], fromBotId: undefined, fromSessionId: 's-own' }] }];
  assert.deepEqual(botReportPlace(handedOff, fromSession), { botId: '', chatId: '', sessionId: 's-own' });

  // A computer may leave out the version, the type and where the artifact is.
  const pushSpec = buildPersonalAgentNotificationSpec(
    {
      hostId: 'h1',
      hostName: 'MacBook Pro',
      sessionId: 'h1/s-main',
      sessionTitle: 'My Assistant',
      botId: 'bot-pa0001',
      botName: '我的助理',
      requestId: 'req-fresh',
      summaryText: '已完成',
      isError: false,
      deliverableCount: 1,
      primaryDeliverable: {
        kind: 'artifact',
        title: 'Q3 Quote',
        artifactId: 'art_v3',
      },
      supportsPersonalAgent: true,
    },
    true,
    true,
  );
  // Must NOT coerce omitted hostId to null
  assert.equal(pushSpec.artifactLink.deliverableSourceHostId, undefined);
  assert.equal(pushSpec.artifactLink.artifactVersion, undefined);

  const parsedPushLink = parseExternalDeepLink(buildNotificationDeepLinkUri(pushSpec.artifactLink));
  assert.ok(parsedPushLink);
  assert.equal(parsedPushLink.deliverableSourceHostId, undefined);
  assert.equal(parsedPushLink.artifactVersion, undefined);

  // Resolving with cached botRequests recovers remote sourceHostId + sheet kind AND opens latest version!
  const resolvedWithMeta = resolveArtifactDeepLinkTarget(
    parsedPushLink,
    [],
    [freshReq],
    [],
    (id) => (id === 'h-remote' ? 'Studio' : 'MacBook Pro'),
  );
  assert.ok(resolvedWithMeta);
  assert.equal(resolvedWithMeta.openLatest, true);
  assert.equal(resolvedWithMeta.foundDeliverableMetadata, true);
  assert.equal(resolvedWithMeta.summary.deliverableSourceHostId, 'h-remote');
  assert.equal(resolvedWithMeta.summary.kind, 'sheet');
  assert.equal(resolvedWithMeta.summary.hostName, 'Studio');

  // Resolving before botRequests arrive keeps deliverableSourceHostId=undefined (never null) and openLatest=true
  const resolvedCold = resolveArtifactDeepLinkTarget(
    parsedPushLink,
    [],
    [],
    [],
    (id) => id,
  );
  assert.ok(resolvedCold);
  assert.equal(resolvedCold.openLatest, true);
  assert.equal(resolvedCold.foundDeliverableMetadata, false);
  assert.equal(resolvedCold.summary.deliverableSourceHostId, undefined);
  assert.equal(resolvedCold.summary.version, 0);
});

test('buildPersonalAgentNotificationSpec routes cross-host Bot links to botHomeHostId and falls back to session host when unpaired', () => {
  // Cross-host with paired home host A: Bot & artifact links point to A while sessionId stays on B.
  const crossPaired = buildPersonalAgentNotificationSpec(
    {
      hostId: 'host-b',
      botHomeHostId: 'host-a',
      hostName: 'Laptop B',
      sessionId: 'host-b/s-work-1',
      sessionTitle: 'Cross-host build',
      botId: 'bot-dev',
      chatId: 'c-a',
      botName: 'Alpha Bot',
      requestId: 'req-a1',
      summaryText: 'Failed on step 2',
      isError: true,
      supportsPersonalAgent: true,
    },
    true,
    false,
    2048,
  );
  const pairedTap = parseExternalDeepLink(buildNotificationDeepLinkUri(crossPaired.primaryLink));
  assert.deepEqual(
    [pairedTap?.kind, pairedTap?.hostId, pairedTap?.botId, pairedTap?.chatId, pairedTap?.requestId],
    ['bot', 'host-a', 'bot-dev', 'c-a', 'req-a1'],
  );

  // Cross-host deliverable artifact link also uses botHomeHostId ('host-a') while keeping source host.
  const crossDeliverable = buildPersonalAgentNotificationSpec(
    {
      hostId: 'host-b',
      botHomeHostId: 'host-a',
      hostName: 'Laptop B',
      sessionId: 'host-b/s-work-2',
      sessionTitle: 'Report',
      botId: 'bot-dev',
      chatId: 'c-a',
      botName: 'Alpha Bot',
      requestId: 'req-a2',
      summaryText: 'Done',
      isError: false,
      primaryDeliverable: {
        kind: 'artifact',
        title: 'Summary',
        artifactId: 'art_cross',
        artifactType: 'document',
        version: 1,
        hostId: 'host-b',
      },
      supportsPersonalAgent: true,
    },
    true,
    false,
    2049,
  );
  const artifactTap = parseExternalDeepLink(buildNotificationDeepLinkUri(crossDeliverable.artifactLink));
  assert.equal(artifactTap?.kind, 'artifact');
  assert.equal(artifactTap?.hostId, 'host-a');
  assert.equal(artifactTap?.deliverableSourceHostId, 'host-b');

  // Cross-host with unpaired home host (botHomeHostId: null): NEVER emits a Bot link to session host B;
  // falls back to opening the session itself on host-b.
  const crossUnpaired = buildPersonalAgentNotificationSpec(
    {
      hostId: 'host-b',
      botHomeHostId: null,
      hostName: 'Laptop B',
      sessionId: 'host-b/s-work-unpaired',
      sessionTitle: 'Cross-host build',
      botId: 'bot-dev',
      chatId: 'c-a',
      botName: 'Snapshot Bot',
      requestId: 'req-unknown',
      summaryText: 'Failed on step 2',
      isError: true,
      supportsPersonalAgent: true,
    },
    true,
    false,
    2050,
  );
  const unpairedTap = parseExternalDeepLink(buildNotificationDeepLinkUri(crossUnpaired.primaryLink));
  assert.equal(unpairedTap?.kind, 'session');
  assert.equal(unpairedTap?.hostId, 'host-b');
  assert.equal(unpairedTap?.sessionId, 'host-b/s-work-unpaired');
});
