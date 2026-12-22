// Wire protocol decoding/encoding and bilingual copy completeness tests for Personal Agent (#408 PR 1E).

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildArtifactExportParams,
  buildArtifactFileParams,
  buildArtifactReadParams,
  buildArtifactVersionsParams,
} from '../main/ets/state/ArtifactsProtocol.ts';
import {
  encodeBotChanges,
  encodeBotDraft,
  encodeBotReassignParams,
  encodeBotSetPersonalParams,
  parseBotDeliverables,
  parseBotDeliveryEntry,
  parseBotHandoffEntry,
  parseBotList,
  parseBotPersonalState,
  parseBotReassignResult,
  parseBotReceiptEntry,
  parseBotRequest,
  parseBotView,
  parsePushTurnEndedPersonalMeta,
} from '../main/ets/state/BotProtocol.ts';
import { LiveSessions } from '../main/ets/state/LiveSessions.ts';
import { personalAgentCopy } from '../main/ets/yuyu/YuyuPersonalAgentText.ts';

function sampleBotWire(overrides = {}) {
  return {
    id: 'bot-pa0001',
    name: 'My Assistant',
    handle: 'assistant',
    description: 'Routes incoming work',
    avatar: { kind: 'preset', preset: 'fox', palette: 'fox' },
    agentId: 'claude-code',
    targets: [],
    scope: { level: 'commands', web: false },
    limits: { maxConcurrent: 4, maxDaily: 50, timeLimitMinutes: 60, maxUnattendedRounds: 10 },
    paused: false,
    roleMarkdown: '# Assistant',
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

function sampleRequestWire(overrides = {}) {
  return {
    id: 'req-408',
    botId: 'bot-quote1',
    title: 'Prepare customer quote',
    prompt: 'Draft Q3 quote',
    source: { kind: 'handoff', fromBotId: 'bot-pa0001', fromBotName: 'My Assistant' },
    targetHostId: 'h1',
    targetHostName: 'MacBook Pro',
    targetPlatform: 'darwin',
    projectPath: '/work/quotes',
    projectName: 'quotes',
    agentId: 'claude-code',
    scope: { level: 'write', web: false },
    permissionMode: 'auto',
    status: 'delivered',
    createdAt: 1000,
    updatedAt: 2000,
    ...overrides,
  };
}

test('BotProtocol decodes personal-agent fields and degrades cleanly on legacy hosts', () => {
  // New host payload with personalBotId, routingMode, routing profile, deliverables, routingMeta, reassignedTo
  const botWithRouting = parseBotView(sampleBotWire({
    routing: {
      acceptAutoRoute: false,
      specialties: ['weekly reports', 'quotes'],
      examples: ['Draft weekly summary'],
      defaultTarget: { hostId: 'h1', projectPath: '/work/reports' },
    },
  }), 'h1');
  assert.ok(botWithRouting);
  assert.equal(botWithRouting.routing?.acceptAutoRoute, false);
  assert.deepEqual(botWithRouting.routing?.specialties, ['weekly reports', 'quotes']);
  assert.deepEqual(botWithRouting.routing?.examples, ['Draft weekly summary']);
  assert.deepEqual(botWithRouting.routing?.defaultTarget, { hostId: 'h1', projectPath: '/work/reports' });

  const listNew = parseBotList({
    bots: [sampleBotWire()],
    personalBotId: 'bot-pa0001',
    routingMode: 'confirm',
  }, 'h1');
  assert.equal(listNew.bots.length, 1);
  assert.equal(listNew.personalBotId, 'bot-pa0001');
  assert.equal(listNew.routingMode, 'confirm');

  // Legacy host payload without personal-agent fields
  const listLegacy = parseBotList({ bots: [sampleBotWire()] }, 'h1');
  assert.equal(listLegacy.bots.length, 1);
  assert.equal(listLegacy.personalBotId, undefined);
  assert.equal(listLegacy.routingMode, undefined);
  assert.equal(listLegacy.bots[0].routing, undefined);

  // Request with deliverables + routingMeta + reassignedTo/From
  const parsedReq = parseBotRequest(sampleRequestWire({
    reassignedFrom: { kind: 'bot', botId: 'bot-old001', botName: 'Old Bot', requestId: 'req-old', at: 1500 },
    reassignedTo: { kind: 'self', botId: 'bot-pa0001', botName: 'My Assistant', requestId: 'req-new', at: 1800 },
    deliverables: [
      {
        kind: 'artifact',
        artifactId: 'art_123',
        version: 2,
        title: 'Q3 Quote',
        artifactType: 'sheet',
        hostId: 'h1',
        projectPath: '/work/quotes',
        bytes: 40960,
      },
      {
        kind: 'file',
        name: 'quote.pdf',
        relativePath: 'out/quote.pdf',
        bytes: 120000,
        mimeType: 'application/pdf',
        hostId: 'h1',
      },
      { kind: 'code_change', requestId: 'req-408' },
    ],
    routingMeta: {
      reason: 'Matched pricing specialty',
      matchedBy: 'specialty',
      hostName: 'MacBook Pro',
      projectName: 'quotes',
      visibleScope: 'Quotes folder only',
      suggestedReply: 'Attached is the Q3 quote.',
      replyTo: 'Client Zhang',
      tookMs: 360000,
    },
  }), 'h1');
  assert.ok(parsedReq);
  assert.equal(parsedReq.reassignedFrom?.botId, 'bot-old001');
  assert.equal(parsedReq.reassignedTo?.kind, 'self');
  assert.equal(parsedReq.deliverables?.length, 3);
  assert.equal(parsedReq.deliverables?.[0].kind, 'artifact');
  assert.equal(parsedReq.deliverables?.[1].kind, 'file');
  assert.equal(parsedReq.routingMeta?.suggestedReply, 'Attached is the Q3 quote.');
  assert.equal(parsedReq.routingMeta?.tookMs, 360000);

  // Legacy request without any new fields still decodes cleanly
  const legacyReq = parseBotRequest(sampleRequestWire(), 'h1');
  assert.ok(legacyReq);
  assert.equal(legacyReq.deliverables, undefined);
  assert.equal(legacyReq.routingMeta, undefined);
  assert.equal(legacyReq.reassignedTo, undefined);
});

test('BotProtocol decodes thread entries, push turn-ended personal meta, and encodes RPC params', () => {
  const handoff = parseBotHandoffEntry({
    id: 'e-1',
    handoffId: 'ho-9',
    title: 'Client quote',
    botId: 'bot-quote1',
    botName: 'Quote Bot',
    botHandle: 'quote',
    prompt: 'Make quote',
    status: 'completed',
    reassignedTo: { kind: 'bot', botId: 'bot-ops001', botName: 'Ops', at: 500 },
    deliverables: [
      { kind: 'artifact', artifactId: 'art_9', version: 1, title: 'Quote', artifactType: 'document', hostId: 'h1', projectPath: '' },
    ],
    routingMeta: { reason: 'Quote task', suggestedReply: 'Done!', tookMs: 90000 },
  });
  assert.ok(handoff);
  assert.equal(handoff.handoffId, 'ho-9');
  assert.equal(handoff.reassignedTo?.botId, 'bot-ops001');
  assert.equal(handoff.deliverables?.length, 1);
  assert.equal(handoff.routingMeta?.suggestedReply, 'Done!');

  const receipt = parseBotReceiptEntry({
    id: 'e-2',
    botId: 'bot-pa0001',
    jobs: [
      {
        requestId: 'req-408',
        title: 'Quote',
        projectName: 'quotes',
        targetHostName: 'Mac',
        agentId: 'claude-code',
        status: 'running',
        targetBotId: 'bot-quote1',
        targetBotName: 'Quote Bot',
        routingMeta: { reason: 'Matched specialty' },
      },
    ],
  });
  assert.ok(receipt);
  assert.equal(receipt.jobs[0].targetBotId, 'bot-quote1');
  assert.equal(receipt.jobs[0].routingMeta?.reason, 'Matched specialty');

  const delivery = parseBotDeliveryEntry({
    id: 'e-3',
    requestId: 'req-408',
    botId: 'bot-quote1',
    title: 'Quote',
    projectName: 'quotes',
    delivery: { summary: 'Done', checks: [], steps: [], reportedAt: 500 },
    deliverables: [
      { kind: 'file', name: 'out.xlsx', relativePath: 'out.xlsx', bytes: 2048, hostId: 'h1' },
    ],
  });
  assert.ok(delivery);
  assert.equal(delivery.deliverables?.length, 1);

  const pushMeta = parsePushTurnEndedPersonalMeta({
    botId: 'bot-pa0001',
    botName: '我的助理',
    requestId: 'req-408',
    deliverableCount: 2,
    primaryDeliverable: {
      kind: 'artifact',
      title: '张总报价单',
      artifactId: 'art_q1',
      artifactType: 'sheet',
      version: 2,
      hostId: 'h1',
    },
  });
  assert.ok(pushMeta);
  assert.equal(pushMeta.botId, 'bot-pa0001');
  assert.equal(pushMeta.primaryDeliverable?.artifactId, 'art_q1');
  assert.equal(parsePushTurnEndedPersonalMeta({ sessionId: 's-1' }), undefined);

  assert.deepEqual(encodeBotSetPersonalParams('bot-pa0001', 'auto'), {
    botId: 'bot-pa0001',
    routingMode: 'auto',
  });
  assert.deepEqual(encodeBotSetPersonalParams(null), { botId: null });

  assert.deepEqual(
    encodeBotReassignParams({
      requestId: 'req-408',
      target: { kind: 'bot', botId: 'bot-ops001' },
      rememberRule: true,
      ruleNote: 'Route server issues here',
    }),
    {
      requestId: 'req-408',
      target: { kind: 'bot', botId: 'bot-ops001' },
      rememberRule: true,
      ruleNote: 'Route server issues here',
    },
  );
  assert.deepEqual(
    encodeBotReassignParams({
      handoffId: 'ho-9',
      target: { kind: 'self', hostId: 'h1', projectPath: '/work' },
    }),
    {
      handoffId: 'ho-9',
      target: { kind: 'self', hostId: 'h1', projectPath: '/work' },
    },
  );

  const encodedDraft = encodeBotDraft({
    name: 'Assistant',
    handle: 'assistant',
    description: 'PA',
    avatar: { kind: 'preset', preset: 'fox', palette: 'fox' },
    agentId: 'claude-code',
    targets: [],
    scope: { level: 'commands', web: false },
    limits: { maxConcurrent: 2, maxDaily: 20, timeLimitMinutes: 30, maxUnattendedRounds: 10 },
    roleMarkdown: '',
    routing: { acceptAutoRoute: true, specialties: ['triage'], examples: [], defaultTarget: null },
  });
  assert.deepEqual(encodedDraft.routing.specialties, ['triage']);

  const encodedChanges = encodeBotChanges({
    routing: { acceptAutoRoute: false, specialties: ['quotes'], examples: [], defaultTarget: null },
  });
  assert.equal(encodedChanges.routing.acceptAutoRoute, false);

  const personalState = parseBotPersonalState({ personalBotId: 'bot-pa0001', routingMode: 'auto' });
  assert.deepEqual(personalState, { personalBotId: 'bot-pa0001', routingMode: 'auto' });
  assert.deepEqual(parseBotPersonalState({ personalBotId: 123 }), { personalBotId: null, routingMode: 'auto' });
  assert.equal(parseBotPersonalState(null), undefined);

  const reassignRes = parseBotReassignResult({
    previousRequestId: 'req-old',
    request: sampleRequestWire({ id: 'req-new' }),
    rememberedMemoryId: 'mem-1',
  }, 'h1');
  assert.ok(reassignRes);
  assert.equal(reassignRes.previousRequestId, 'req-old');
  assert.equal(reassignRes.request?.id, 'req-new');
  assert.equal(reassignRes.rememberedMemoryId, 'mem-1');
  // Explicit empty array clears deliverables (matching #607), duplicates keep newest artifact version, capped at 32.
  assert.deepEqual(parseBotDeliverables([]), []);
  assert.equal(parseBotDeliverables(undefined), undefined);
  const deduped = parseBotDeliverables([
    { kind: 'artifact', artifactId: 'art_1', version: 1, title: 'Old', artifactType: 'document', hostId: null, projectPath: '' },
    { kind: 'artifact', artifactId: 'art_1', version: 3, title: 'New', artifactType: 'document', hostId: null, projectPath: '' },
    { kind: 'artifact', artifactId: 'art_1', version: 2, title: 'Stale', artifactType: 'document', hostId: null, projectPath: '' },
  ]);
  assert.equal(deduped?.length, 1);
  assert.equal(deduped?.[0].kind === 'artifact' ? deduped[0].version : 0, 3);

  const manyDeliverables = Array.from({ length: 40 }, (_, idx) => ({
    kind: 'file',
    name: `f-${idx}.txt`,
    relativePath: `out/f-${idx}.txt`,
    bytes: 100,
    hostId: null,
  }));
  assert.equal(parseBotDeliverables(manyDeliverables)?.length, 32);

  // #607 artifact proxy params: legacy omits hostId/sessionId; proxy sends hostId (null or remote) & sessionId.
  assert.deepEqual(buildArtifactReadParams('art_1', 2), { id: 'art_1', version: 2 });
  assert.deepEqual(buildArtifactReadParams('art_1', 2, { hostId: null, sessionId: 's-main' }), {
    id: 'art_1',
    version: 2,
    hostId: null,
    sessionId: 's-main',
  });
  assert.deepEqual(buildArtifactFileParams('art_1', 2, 'document.md', { hostId: 'h-remote', sessionId: 's-main' }), {
    id: 'art_1',
    version: 2,
    path: 'document.md',
    hostId: 'h-remote',
    sessionId: 's-main',
  });
  assert.deepEqual(buildArtifactVersionsParams('art_1'), { id: 'art_1' });
  assert.deepEqual(buildArtifactVersionsParams('art_1', { hostId: 'h-remote', sessionId: 's-main' }), {
    id: 'art_1',
    hostId: 'h-remote',
    sessionId: 's-main',
  });
  assert.deepEqual(buildArtifactExportParams('art_1', 2, 'docx'), { id: 'art_1', version: 2, format: 'docx' });
  assert.deepEqual(buildArtifactExportParams('art_1', 2, 'docx', { hostId: null, sessionId: 's-main' }), {
    id: 'art_1',
    version: 2,
    format: 'docx',
    hostId: null,
    sessionId: 's-main',
  });
});

test('LiveSessions encodes bots.setPersonal / bots.reassign and decodes bot.personalChanged events', () => {
  const wire = new LiveSessions('h1', 'Mac');

  const proxyRead = wire.readArtifact('art_9', 2, { hostId: 'h-remote', sessionId: 's-main' });
  assert.equal(proxyRead.method, 'artifacts.read');
  assert.deepEqual(proxyRead.params, { id: 'art_9', version: 2, hostId: 'h-remote', sessionId: 's-main' });

  const localProxyFile = wire.artifactFile('art_9', 2, 'document.md', { hostId: null, sessionId: 's-main' });
  assert.equal(localProxyFile.method, 'artifacts.file');
  assert.deepEqual(localProxyFile.params, {
    id: 'art_9',
    version: 2,
    path: 'document.md',
    hostId: null,
    sessionId: 's-main',
  });

  const legacyRead = wire.readArtifact('art_9', 2);
  assert.deepEqual(legacyRead.params, { id: 'art_9', version: 2 });

  const setCall = wire.setPersonalBot('bot-pa0001', 'auto');
  assert.equal(setCall.method, 'bots.setPersonal');
  assert.deepEqual(setCall.params, { botId: 'bot-pa0001', routingMode: 'auto' });

  const setEv = wire.receive({
    type: 'response',
    id: setCall.id,
    result: { personalBotId: 'bot-pa0001', routingMode: 'auto' },
  });
  assert.deepEqual(setEv?.botPersonalState, { personalBotId: 'bot-pa0001', routingMode: 'auto' });

  const reassignCall = wire.reassignBot({
    requestId: 'req-408',
    target: { kind: 'bot', botId: 'bot-quote1' },
    rememberRule: true,
    ruleNote: 'Quotes go to Quote Bot',
  });
  assert.equal(reassignCall.method, 'bots.reassign');
  assert.equal(reassignCall.params.target.botId, 'bot-quote1');

  const reassignEv = wire.receive({
    type: 'response',
    id: reassignCall.id,
    result: {
      previousRequestId: 'req-408',
      request: sampleRequestWire({ id: 'req-409' }),
      rememberedMemoryId: null,
    },
  });
  assert.equal(reassignEv?.botReassignResult?.request?.id, 'req-409');
  assert.equal(reassignEv?.botRequest?.id, 'req-409');

  const pushEv = wire.receive({
    type: 'event',
    event: {
      type: 'bot.personalChanged',
      personalBotId: 'bot-pa0001',
      routingMode: 'confirm',
    },
  });
  assert.deepEqual(pushEv?.botPersonalState, { personalBotId: 'bot-pa0001', routingMode: 'confirm' });

  const listCall = wire.listBots();
  const listEv = wire.receive({
    type: 'response',
    id: listCall.id,
    result: {
      bots: [sampleBotWire()],
      personalBotId: 'bot-pa0001',
      routingMode: 'auto',
    },
  });
  assert.equal(listEv?.botList?.personalBotId, 'bot-pa0001');
  assert.equal(listEv?.botList?.routingMode, 'auto');
});

test('YuyuPersonalAgentText has complete zh-CN and en strings without internal jargon', () => {
  const zh = personalAgentCopy('zh-CN');
  const en = personalAgentCopy('en');
  const forbidden = /\b(worktree|DEK|BotDelivery|ShareKit|personal-agent-v1|RPC)\b/i;

  for (const [locale, table] of [['zh-CN', zh], ['en', en]]) {
    const keys = Object.keys(table);
    assert.ok(keys.length > 50, `${locale} should define all copy keys`);
    for (const key of keys) {
      const value = table[key];
      assert.equal(typeof value, 'string', `${locale}.${key} must be a string`);
      assert.ok(value.trim().length > 0, `${locale}.${key} must not be empty`);
      assert.equal(forbidden.test(value), false, `${locale}.${key} leaks internal jargon: "${value}"`);
    }
  }
});
