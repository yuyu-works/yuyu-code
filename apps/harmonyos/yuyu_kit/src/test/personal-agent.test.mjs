// Unit tests for Personal Agent domain logic (#408 PR 1E), System Share normalization &
// offline queue transitions, completion notification specs, and artifact deep links.

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  BOT_MAX_DELIVERABLES,
  OFFLINE_SHARE_QUEUE_MAX,
  PERSONAL_AGENT_V1_FEATURE,
  SHARED_ATTACHMENT_MAX_BYTES,
  SHARED_ATTACHMENT_MAX_COUNT,
  buildNotificationDeepLinkUri,
  buildPersonalAgentNotificationSpec,
  buildRevisionPromptForDeliverable,
  buildRoutingProfileForAutoRouteToggle,
  buildRoutingProfileForSpecialtiesSave,
  classifySharedUtd,
  composeSharedPrompt,
  defaultArtifactExportFormat,
  deliverablesOfHandoff,
  deliverablesOfRequest,
  deliverablesRenderKey,
  effectiveAcceptAutoRoute,
  eligibleReassignTargets,
  enqueueOfflineShare,
  formatDeliverableSize,
  formatDurationShort,
  hostHasPersonalAgentFeature,
  isBotPersonalAgent,
  isHostOfflineErrorCode,
  normalizeIncomingShareRecords,
  orderBotsWithPersonalFirst,
  orderShareCandidateBots,
  parseExternalDeepLink,
  pendingOfflineSharesForHost,
  pickDefaultShareBot,
  planSaveSharedDraft,
  previewableDeliverables,
  primaryArtifactDeliverable,
  primaryFileDeliverable,
  pruneExpiredOfflineShares,
  removeOfflineShare,
  resolveArtifactDeepLinkTarget,
  resolveEffectiveDeliverables,
  resolveHandoffRowState,
  selectTurnCompletionRequest,
  shouldSetCreatedBotAsPersonal,
  shouldSuppressBotWorkCompletionNotification,
  shouldUseArtifactExportRpcForPdf,
  updateOfflineShareStatus,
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

test('eligibleReassignTargets filters private bots, annotates paused/no-handoff, and appends self', () => {
  const assistant = makeBot('bot-assist', { name: '小鱼助理' });
  const quoteBot = makeBot('bot-quote1', {
    name: '报价专员',
    description: '做客户报价单',
  });
  const opsBot = makeBot('bot-ops001', {
    name: '运维',
    description: '',
    routing: { acceptAutoRoute: true, specialties: ['线上排错', '日志分析'], examples: [], defaultTarget: null },
  });
  const pausedBot = makeBot('bot-pause1', { name: '周报', paused: true });
  const noHandoffBot = makeBot('bot-noho01', {
    name: '审核',
    collab: { acceptHandoffs: false, isPrivate: false, exceptions: [] },
  });
  const privateHidden = makeBot('bot-priv01', {
    name: '私密',
    collab: { acceptHandoffs: true, isPrivate: true, exceptions: [] },
  });
  const privateAllowed = makeBot('bot-priv02', {
    name: '财务',
    collab: { acceptHandoffs: true, isPrivate: true, exceptions: ['bot-assist'] },
  });
  const otherHostBot = makeBot('bot-other1', { hostId: 'h2', name: 'Other' });

  const opts = eligibleReassignTargets(
    [assistant, quoteBot, opsBot, pausedBot, noHandoffBot, privateHidden, privateAllowed, otherHostBot],
    'h1',
    'bot-assist',
    'bot-quote1',
    false,
    true,
  );

  assert.deepEqual(
    opts.map((o) => `${o.kind}:${o.botId}`),
    [
      'bot:bot-quote1',
      'bot:bot-ops001',
      'bot:bot-pause1',
      'bot:bot-noho01',
      'bot:bot-priv02',
      'self:bot-assist',
    ],
  );
  assert.equal(opts[0].isCurrent, true);
  assert.equal(opts[1].description, '线上排错、日志分析');
  assert.equal(opts[2].disabledReason, '已暂停');
  assert.equal(opts[3].disabledReason, '暂不接收转交');
  assert.equal(opts[5].kind, 'self');
  assert.equal(opts[5].name, '小鱼助理自己做');
  assert.equal(opts[5].isCurrent, false);

  // Self-assigned marks self option as current (English check)
  const selfOpts = eligibleReassignTargets([assistant, quoteBot], 'h1', 'bot-assist', null, true, false);
  const selfOpt = selfOpts.find((o) => o.kind === 'self');
  assert.equal(selfOpt?.isCurrent, true);
  assert.equal(selfOpt?.name, '小鱼助理 handles it');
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
  assert.equal(deliverablesOfHandoff({ deliverables: undefined }, req).length, 3);
  assert.equal(deliverablesOfHandoff({ deliverables: [file] }, req).length, 1);
  // Explicit empty array from #607 clears previously attached deliverables.
  assert.deepEqual(deliverablesOfHandoff({ deliverables: [] }, req), []);
  assert.equal(BOT_MAX_DELIVERABLES, 32);
  assert.equal(isHostOfflineErrorCode('host_offline'), true);
  assert.equal(isHostOfflineErrorCode('unavailable'), false);

  // §4.1 private Bot auto-route default is false when routing is omitted.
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

  assert.equal(buildRevisionPromptForDeliverable('Q3 报价单', true), '基于「Q3 报价单」继续修改：');
  assert.equal(buildRevisionPromptForDeliverable('Q3 Quote', false), 'Revise "Q3 Quote": ');
});

test('completion notifications route directly to artifact preview, redact when locked, and suppress bot_work noise', () => {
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
  assert.equal(spec.primaryLink.kind, 'artifact');
  assert.equal(spec.primaryLink.artifactId, 'art_quote99');
  assert.equal(spec.primaryLink.artifactVersion, 2);
  assert.equal(spec.primaryLink.artifactType, 'sheet');
  assert.equal(spec.primaryLink.botId, 'bot-assist');
  assert.equal(spec.botChatLink?.kind, 'bot');

  // Deep link URI round-trip for artifact preview notification (remote & local deliverables)
  const uri = buildNotificationDeepLinkUri(spec.primaryLink);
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
  const parsedLocal = parseExternalDeepLink(buildNotificationDeepLinkUri(localSpec.primaryLink));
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
  const parsedRemote = parseExternalDeepLink(buildNotificationDeepLinkUri(remoteSpec.primaryLink));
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
  assert.equal(redacted.primaryLink.kind, 'artifact');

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

test('share target ordering and offline share queue transitions work cleanly', () => {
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

  // Offline queue transitions
  let queue = [];
  for (let i = 0; i < OFFLINE_SHARE_QUEUE_MAX + 2; i++) {
    queue = enqueueOfflineShare(
      queue,
      {
        id: `q-${i}`,
        hostId: i % 2 === 0 ? 'h1' : 'h2',
        botId: 'bot-pa0001',
        botName: 'My Assistant',
        promptText: `msg ${i}`,
        previewTitle: `item ${i}`,
        fileUris: [`file:///cache/${i}.png`],
        fileNames: [`${i}.png`],
        fileKinds: ['image'],
        createdAt: 1000 + i,
        expiresAt: i === OFFLINE_SHARE_QUEUE_MAX ? 1500 : 10_000,
        status: 'waiting_host',
      },
      1000,
    );
  }
  assert.equal(queue.length, OFFLINE_SHARE_QUEUE_MAX);

  const pruned = pruneExpiredOfflineShares(queue, 2000);
  assert.equal(pruned.length, OFFLINE_SHARE_QUEUE_MAX - 1);

  const forH1 = pendingOfflineSharesForHost(pruned, 'h1', 2000);
  assert.ok(forH1.length > 0);
  assert.ok(forH1.every((item) => item.hostId === 'h1'));

  const updated = updateOfflineShareStatus(pruned, forH1[0].id, 'failed', 'timeout');
  assert.equal(updated.find((item) => item.id === forH1[0].id)?.status, 'failed');
  assert.equal(updated.find((item) => item.id === forH1[0].id)?.error, 'timeout');

  const afterRemove = removeOfflineShare(updated, forH1[0].id);
  assert.equal(afterRemove.length, updated.length - 1);
  assert.equal(afterRemove.some((item) => item.id === forH1[0].id), false);
});

// MARK: - Review #621 Regression Tests (Items 3, 4, 5, 6, 7, 8)

test('[#621 Item 3] typed artifacts use artifacts.export for PDF and sheet defaults to xlsx', () => {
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

test('[#621 Item 4] saving specialties on a private Bot preserves acceptAutoRoute=false', () => {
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

test('[#621 Item 5] handoff row correlates ended handoff reassignedTo, never substitutes entry.id or target botId, and honors explicit deliverables: []', () => {
  const targetBot = makeBot('bot-quote1', {
    hostId: 'h1',
    name: 'Quote Bot',
    handoffs: [
      {
        id: 'ho-ended-1',
        fromBotId: 'bot-ops001',
        toBotId: 'bot-quote1',
        fromSessionId: 's-ops',
        entryId: 'ent-thread-99',
        title: 'Prepare quote',
        chain: ['bot-ops001', 'bot-quote1'],
        status: 'completed',
        routingReason: 'Handles customer quotes',
        targetHostId: 'h-remote',
        targetHostName: 'Studio Mac',
        projectPath: '/work/sales',
        projectName: 'sales',
        workspace: false,
        originalPromptUnavailable: true,
        reassignedTo: { kind: 'bot', botId: 'bot-sales2', botName: 'Sales Bot', handoffId: 'ho-new-2', at: 5000 },
        deliverables: [],
        createdAt: 1000,
        endedAt: 2000,
      },
    ],
  });

  // Ended handoff entry without entry.reassignedTo picks up reassignedTo, routingReason, location,
  // originalPromptUnavailable, originBotId (fromBotId, NOT personalBotId/targetBotId), and explicit []
  const resolvedEnded = resolveHandoffRowState(
    {
      id: 'ent-thread-99',
      handoffId: 'ho-ended-1',
      botId: 'bot-quote1',
      botName: 'Quote Bot',
      botHandle: 'quote',
      prompt: 'Prepare quote',
      status: 'completed',
      deliverables: [
        { kind: 'artifact', artifactId: 'art_old', version: 1, title: 'Old Quote', artifactType: 'sheet', hostId: null, projectPath: '/work/sales' },
      ],
    },
    [targetBot],
    [],
    'h1',
    'bot-ops001',
    'bot-pa0001',
  );
  assert.equal(resolvedEnded.handoffId, 'ho-ended-1');
  assert.equal(resolvedEnded.originBotId, 'bot-ops001');
  assert.equal(resolvedEnded.reassignedTo?.botId, 'bot-sales2');
  assert.equal(resolvedEnded.routingReason, 'Handles customer quotes');
  assert.equal(resolvedEnded.targetHostName, 'Studio Mac');
  assert.equal(resolvedEnded.projectName, 'sales');
  assert.equal(resolvedEnded.workspace, false);
  assert.equal(resolvedEnded.originalPromptUnavailable, true);
  assert.deepEqual(resolvedEnded.deliverables, []);

  // Missing handoffId + no matching view -> handoffId MUST remain '' (never entry.id)
  // and originBotId MUST NOT fall back to entry.botId (target Bot itself)
  const resolvedUnknown = resolveHandoffRowState(
    {
      id: 'ent-thread-404',
      botId: 'bot-quote1',
      botName: 'Quote Bot',
      botHandle: 'quote',
      prompt: 'Old legacy handoff',
      status: 'sent',
    },
    [],
    [],
    'h1',
    undefined,
    null,
  );
  assert.equal(resolvedUnknown.handoffId, '');
  assert.equal(resolvedUnknown.originBotId, '');

  // Explicit deliverables: [] clears snapshot deliverables instead of falling back
  const staleArt = {
    kind: 'artifact',
    artifactId: 'art_1',
    version: 1,
    title: 'Old',
    artifactType: 'document',
    hostId: null,
    projectPath: '/p',
  };
  assert.deepEqual(resolveEffectiveDeliverables([], [staleArt]), []);
  assert.equal(resolveEffectiveDeliverables(undefined, [staleArt]).length, 1);

  // Render key changes on version bump even when count stays 1
  const v1Key = deliverablesRenderKey([staleArt]);
  const v2Key = deliverablesRenderKey([{ ...staleArt, version: 2 }]);
  assert.notEqual(v1Key, v2Key);
});

test('[#621 Item 6] shouldSetCreatedBotAsPersonal enforces onboarding flag and personal-agent-v1 capability', () => {
  assert.equal(shouldSetCreatedBotAsPersonal(true, true), true);
  assert.equal(shouldSetCreatedBotAsPersonal(true, false), false);
  assert.equal(shouldSetCreatedBotAsPersonal(false, true), false);
  assert.equal(shouldSetCreatedBotAsPersonal(undefined, true), false);
});

test('[#621 Item 7] Save to draft never drops staged attachments when offline and uploads attachments for new Bots', () => {
  // Offline with 1 image -> blocked without deleting staged files
  const offlineImg = planSaveSharedDraft(true, false, true, 1);
  assert.equal(offlineImg.mode, 'blocked_offline_attachments');
  assert.equal(offlineImg.canCleanStagedFiles, false);

  // Offline new Bot with 1 image -> blocked without deleting staged files
  const offlineNewBot = planSaveSharedDraft(false, false, true, 1);
  assert.equal(offlineNewBot.mode, 'blocked_offline_attachments');
  assert.equal(offlineNewBot.canCleanStagedFiles, false);

  // Online new Bot (no session yet) with 1 image -> uploads and attaches to pending Bot draft
  const onlineNewBot = planSaveSharedDraft(false, true, true, 1);
  assert.equal(onlineNewBot.mode, 'upload_to_bot_pending');
  assert.equal(onlineNewBot.canCleanStagedFiles, true);

  // Online existing session with 1 image -> uploads to session draft
  const onlineSession = planSaveSharedDraft(true, true, true, 1);
  assert.equal(onlineSession.mode, 'upload_to_session');
  assert.equal(onlineSession.canCleanStagedFiles, true);

  // Offline text-only -> allowed locally
  const offlineText = planSaveSharedDraft(false, false, false, 0);
  assert.equal(offlineText.mode, 'save_text_only');
  assert.equal(offlineText.canCleanStagedFiles, true);
});

test('[#621 Item 8] turn completion ignores stale historical requests and #620 push deep links open latest version on true source host', () => {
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

  // Unrelated follow-up bot_main turn started at 5000 must NOT re-attach yesterday's request (endedAt 2000)
  const notified = new Set();
  assert.equal(
    selectTurnCompletionRequest('bot-pa0001', undefined, [oldReq], 'h1', 5000, notified),
    undefined,
  );

  // Freshly delivered request (endedAt 6000 > prevTurnUpdatedAt 5000) IS attached once, never repeated
  const freshReq = { ...oldReq, id: 'req-fresh', endedAt: 6000, updatedAt: 6000 };
  const picked = selectTurnCompletionRequest('bot-pa0001', undefined, [oldReq, freshReq], 'h1', 5000, notified);
  assert.equal(picked?.id, 'req-fresh');
  notified.add(picked.id);
  assert.equal(
    selectTurnCompletionRequest('bot-pa0001', undefined, [oldReq, freshReq], 'h1', 5000, notified),
    undefined,
  );

  // #620 PushPrimaryDeliverable omits version, artifactType, and hostId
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
  assert.equal(pushSpec.primaryLink.deliverableSourceHostId, undefined);
  assert.equal(pushSpec.primaryLink.artifactVersion, undefined);

  const parsedPushLink = parseExternalDeepLink(buildNotificationDeepLinkUri(pushSpec.primaryLink));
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
