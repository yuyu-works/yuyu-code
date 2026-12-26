// What computers send and take about the personal assistant (#408), over the wire.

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
  parseBotWorkspaceFileContent,
} from '../main/ets/state/BotProtocol.ts';
import {
  loadDeliverableFileBytes,
  parseRawFileChunkReadResult,
} from '../main/ets/state/DeliverableFileLoader.ts';
import { LiveSessions } from '../main/ets/state/LiveSessions.ts';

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
  // New host payload with personalBotId, routingMode, routing profile, deliverables, reassignedTo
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

  // Request with deliverables + reassignedTo/From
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
  }), 'h1');
  assert.ok(parsedReq);
  assert.equal(parsedReq.reassignedFrom?.botId, 'bot-old001');
  assert.equal(parsedReq.reassignedTo?.kind, 'self');
  assert.equal(parsedReq.deliverables?.length, 3);
  assert.equal(parsedReq.deliverables?.[0].kind, 'artifact');
  assert.equal(parsedReq.deliverables?.[1].kind, 'file');

  // Legacy request without any new fields still decodes cleanly
  const legacyReq = parseBotRequest(sampleRequestWire(), 'h1');
  assert.ok(legacyReq);
  assert.equal(legacyReq.deliverables, undefined);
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
  });
  assert.ok(handoff);
  assert.equal(handoff.handoffId, 'ho-9');
  assert.equal(handoff.reassignedTo?.botId, 'bot-ops001');
  assert.equal(handoff.deliverables?.length, 1);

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
      },
    ],
  });
  assert.ok(receipt);
  assert.equal(receipt.jobs[0].status, 'running');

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

  // Once its last file is gone the entry says so with an empty list, and may have no steps at all.
  const emptied = parseBotDeliveryEntry({ id: 'e-4', requestId: 'req-408', botId: 'bot-quote1', deliverables: [] });
  assert.deepEqual(emptied?.deliverables, []);
  assert.equal(emptied?.delivery.empty, true);
  assert.equal(parseBotDeliveryEntry({ id: 'e-5', requestId: 'req-408', botId: 'bot-quote1' }), undefined);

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

test('a message with a returned result keeps the job, the words and the files', () => {
  const wire = new LiveSessions('h1', 'Mac');
  const [watch, open] = wire.openSession('s-main');
  wire.receive({ type: 'response', id: watch.id, result: null });
  const returned = (id, handoff) => ({
    kind: 'user', id, at: 5, content: [{ type: 'text', text: 'Kettu: the work you handed over is done.' }],
    from: { sessionId: 's-writer', title: 'Writer', ended: { agent: 'Writer', stopReason: 'end_turn' }, handoff },
  });
  const job = { id: 'ho-1', botId: 'bot-writer', name: 'Writer', title: 'Weekly report' };
  const update = wire.receive({
    type: 'response',
    id: open.id,
    result: {
      session: { id: 's-main', agentId: 'claude-code', status: 'ready', updatedAt: 10 },
      seq: 1,
      entries: [
        returned('e1', {
          ...job, status: 'completed', result: 'Sales are **up**.', tookMs: 61_000,
          files: [
            { name: 'report.pdf', path: 'notes/deliveries/report.pdf', bytes: 2048 },
            { name: 'keys', path: '../../.ssh/id_rsa', bytes: 1 },
            { name: 'hosts', path: '/etc/hosts', bytes: 1 },
          ],
        }),
        // The structured list counts where there is one, also an emptied one.
        returned('e2', { ...job, status: 'completed', result: null, files: [{ name: 'a', path: 'a', bytes: 1 }], deliverables: [] }),
        returned('e3', { ...job, status: 'failed', result: 'No agent.' }),
        returned('e4', { ...job, status: 'running' }),
      ],
    },
  });
  const entries = update.thread.entries;
  assert.deepEqual(entries.map((entry) => entry.fromHandoff?.failed), [false, false, true, undefined]);
  assert.equal(entries[0].fromHandoff.id, 'ho-1');
  assert.equal(entries[0].fromHandoff.result, 'Sales are **up**.');
  assert.equal(entries[0].fromHandoff.tookMs, 61_000);
  assert.deepEqual(entries[0].fromHandoff.deliverables, [
    { kind: 'file', name: 'report.pdf', relativePath: 'notes/deliveries/report.pdf', bytes: 2048, mimeType: null, hostId: null },
  ]);
  assert.deepEqual(entries[1].fromHandoff.deliverables, []);
  assert.equal(entries[1].fromHandoff.result, '');
});

test('a chat shows which Bot asks and what, and the words a result sets apart', () => {
  const wire = new LiveSessions('h1', 'Mac');
  const [watch, open] = wire.openSession('s-main');
  wire.receive({ type: 'response', id: watch.id, result: null });
  const askedBy = { botId: 'bot-quotes', botName: 'Quotes' };
  const asked = (id, overrides) => ({
    kind: 'bot_work_request', id, at: 5, workSessionId: 's-quotes', workSessionTitle: 'January quote', workAgentId: 'codex',
    workHostId: null, toolTitle: 'Ask', toolKind: 'other', locations: [], permission: null, permissionResult: null, ...overrides,
  });
  const options = [{ id: 'yes', name: 'October', kind: 'allow_once' }];
  const questions = [{
    header: 'Prices', question: 'Which prices?', multiSelect: false, allowsText: true, secret: false,
    options: [{ label: 'October' }, { label: 'January', description: 'Up 3%' }],
  }];
  const replySuggestion = { label: 'You could reply', text: 'Here is the quote.', rest: 'The quote is ready.' };
  const result = (id, words) => ({
    kind: 'user', id, at: 5, content: [],
    from: { handoff: { id: 'ho-1', botId: 'bot-quotes', name: 'Quotes', title: 'Quote', status: 'completed', replySuggestion: words } },
  });
  const update = wire.receive({
    type: 'response',
    id: open.id,
    result: {
      session: { id: 's-main', agentId: 'claude-code', status: 'ready', updatedAt: 10 },
      seq: 1,
      entries: [
        asked('e1', { askedBy, permission: { requestId: 'r1', options, questions } }),
        asked('e2', {
          askedBy,
          permissionResult: {
            optionId: 'answers', kind: 'allow_once', questions: [{ question: 'Which prices?', answered: true, answer: 'January' }],
          },
        }),
        asked('e3', { permission: { requestId: 'r3', options, plan: { markdown: '# Plan', previous: null } } }),
        result('e4', replySuggestion),
        result('e5', { ...replySuggestion, rest: undefined }),
      ],
    },
  });
  const [open1, answered, plan, returned, damaged] = update.thread.entries;
  assert.deepEqual(open1.botWorkRequest.askedBy, askedBy);
  const question = open1.botWorkRequest.step.question;
  assert.equal(question.requestId, 'r1');
  assert.deepEqual(question.prompts[0].choices.map((choice) => choice.label), ['October', 'January']);
  assert.deepEqual(answered.botWorkRequest.step.question.answeredQuestions, [
    { question: 'Which prices?', answered: true, answer: 'January' },
  ]);
  assert.equal(plan.botWorkRequest.askedBy, undefined);
  assert.equal(plan.botWorkRequest.step.permission.plan.markdown, '# Plan');
  assert.deepEqual(returned.fromHandoff.reply, replySuggestion);
  assert.equal(damaged.fromHandoff.reply, undefined);
});

test('routingReason, a hand-off without a workspace and lost instructions are read, and new ones are sent', () => {
  const req = parseBotRequest(
    sampleRequestWire({
      routingReason: '  Matched specialty: quotes\nfor Q3  ',
    }),
    'h1',
  );
  assert.equal(req?.routingReason, 'Matched specialty: quotes for Q3');

  const receipt = parseBotReceiptEntry({
    id: 'rcpt-620',
    botId: 'bot-pa0001',
    jobs: [
      {
        requestId: 'req-620',
        title: 'Build quote sheet',
        agentId: 'claude-code',
        targetHostId: 'h-remote',
        targetHostName: 'Studio',
        projectPath: '/work/sales',
        projectName: 'sales',
        status: 'running',
        routingReason: 'Handles sales quotes',
      },
    ],
  });
  assert.equal(receipt?.jobs[0].routingReason, 'Handles sales quotes');

  // BotHandoffEntry top-level fields + explicit workspace: false (clearing workspace on project switch)
  const handoffEntry = parseBotHandoffEntry({
    id: 'ent-ho-620',
    handoffId: 'ho-620',
    botId: 'bot-quote1',
    botName: 'Quote Bot',
    botHandle: 'quote',
    prompt: 'Draft Q3 quote',
    status: 'completed',
    routingReason: 'Quote Bot owns customer pricing',
    targetHostId: 'h-remote',
    targetHostName: 'Office Mac',
    projectPath: '/work/quotes',
    projectName: 'quotes',
    workspace: false,
    dispatches: [
      {
        requestId: 'req-620',
        title: 'Build quote sheet',
        status: 'delivered',
        targetHostId: 'h-remote',
        targetHostName: 'Office Mac',
        projectPath: '/work/quotes',
        projectName: 'quotes',
      },
    ],
  });
  assert.equal(handoffEntry?.routingReason, 'Quote Bot owns customer pricing');
  assert.equal(handoffEntry?.targetHostId, 'h-remote');
  assert.equal(handoffEntry?.targetHostName, 'Office Mac');
  assert.equal(handoffEntry?.projectPath, '/work/quotes');
  assert.equal(handoffEntry?.projectName, 'quotes');
  assert.equal(handoffEntry?.workspace, false);
  assert.equal(handoffEntry?.dispatches?.[0].targetHostName, 'Office Mac');

  // BotView handoffs[] with entryId + originalPromptUnavailable
  const botView = parseBotView(
    sampleBotWire({
      handoffs: [
        {
          id: 'ho-620',
          fromBotId: 'bot-pa0001',
          toBotId: 'bot-quote1',
          fromSessionId: 's-main',
          entryId: 'ent-ho-620',
          title: 'Draft Q3 quote',
          chain: ['bot-pa0001', 'bot-quote1'],
          status: 'completed',
          routingReason: 'Quote Bot owns customer pricing',
          targetHostId: null,
          targetHostName: 'MacBook Pro',
          projectPath: '',
          projectName: '',
          workspace: true,
          originalPromptUnavailable: true,
          createdAt: 100,
          endedAt: 200,
        },
      ],
    }),
    'h1',
  );
  assert.equal(botView?.handoffs?.[0].entryId, 'ent-ho-620');
  assert.equal(botView?.handoffs?.[0].routingReason, 'Quote Bot owns customer pricing');
  assert.equal(botView?.handoffs?.[0].workspace, true);
  assert.equal(botView?.handoffs?.[0].originalPromptUnavailable, true);

  // BotReassignResult with originalPromptUnavailable: true
  const reassignResult = parseBotReassignResult(
    {
      previousHandoffId: 'ho-620',
      originalPromptUnavailable: true,
      rememberedMemoryId: null,
    },
    'h1',
  );
  assert.equal(reassignResult?.originalPromptUnavailable, true);

  // encodeBotReassignParams carries prompt when non-empty and omits when blank
  const encodedWithPrompt = encodeBotReassignParams({
    handoffId: 'ho-620',
    target: { kind: 'bot', botId: 'bot-ops001' },
    prompt: '  Redo the Q3 quote with 10% discount  ',
  });
  assert.equal(encodedWithPrompt.prompt, 'Redo the Q3 quote with 10% discount');

  const encodedBlankPrompt = encodeBotReassignParams({
    handoffId: 'ho-620',
    target: { kind: 'bot', botId: 'bot-ops001' },
    prompt: '   ',
  });
  assert.equal('prompt' in encodedBlankPrompt, false);
});

test('binary deliverable files are read through the Bot\'s own computer', async () => {
  const parsed = parseBotWorkspaceFileContent({
    path: 'notes/deliveries/req-1/quote.pdf',
    content: '',
    truncated: false,
    size: 8,
    binary: true,
    workspacePath: '/Users/home/.yuyu/bots/bot-quote1/workspace',
    mediaFile: {
      name: 'quote.pdf',
      kind: 'document',
      mimeType: 'application/pdf',
      size: 8,
    },
  });
  assert.equal(parsed.workspacePath, '/Users/home/.yuyu/bots/bot-quote1/workspace');
  assert.equal(parsed.mediaFile?.kind, 'document');
  assert.equal(parsed.mediaFile?.mimeType, 'application/pdf');

  // 1) Binary PDF with mediaFile + cross-host file.hostId -> MUST read from Bot Home Host (`h-home`), NOT `h-remote`
  const wsCalls = [];
  const mediaCalls = [];
  const pdfMagic = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37]);
  const pdfBytes = await loadDeliverableFileBytes(
    'h-home',
    'bot-pa0001',
    {
      kind: 'file',
      name: 'quote.pdf',
      relativePath: 'notes/deliveries/req-1/quote.pdf',
      bytes: 8,
      mimeType: 'application/pdf',
      hostId: 'h-remote',
      botId: 'bot-quote1',
    },
    {
      readWorkspace: async (hostId, botId, relPath) => {
        wsCalls.push({ hostId, botId, relPath });
        return parsed;
      },
      readMedia: async (hostId, projectPath, filePath, offset, length) => {
        mediaCalls.push({ hostId, projectPath, filePath, offset, length });
        return {
          kind: 'granted',
          media: { name: 'quote.pdf', kind: 'document', mimeType: 'application/pdf', size: 8 },
          offset: 0,
          length: 8,
          bytes: pdfMagic,
        };
      },
    },
  );
  assert.deepEqual(wsCalls, [{ hostId: 'h-home', botId: 'bot-quote1', relPath: 'notes/deliveries/req-1/quote.pdf' }]);
  assert.equal(mediaCalls[0].hostId, 'h-home');
  assert.equal(mediaCalls[0].projectPath, '/Users/home/.yuyu/bots/bot-quote1/workspace');
  assert.deepEqual(Array.from(pdfBytes ?? []), Array.from(pdfMagic));

  // 2) Binary .zip without mediaFile -> falls back to file.read on Home Host
  const rawCalls = [];
  const zipMagic = new Uint8Array([0x50, 0x4b, 0x03, 0x04]);
  const zipBytes = await loadDeliverableFileBytes(
    'h-home',
    'bot-quote1',
    {
      kind: 'file',
      name: 'bundle.zip',
      relativePath: 'notes/deliveries/req-1/bundle.zip',
      bytes: 4,
      mimeType: 'application/zip',
      hostId: 'h-remote',
    },
    {
      readWorkspace: async () => ({
        path: 'notes/deliveries/req-1/bundle.zip',
        content: '',
        truncated: false,
        size: 4,
        binary: true,
        workspacePath: '/ws',
      }),
      readMedia: async () => ({ kind: 'not_media', offset: 0, length: 0 }),
      readRawFile: async (hostId, filePath, projectPath) => {
        rawCalls.push({ hostId, filePath, projectPath });
        return { kind: 'granted', size: 4, offset: 0, length: 4, bytes: zipMagic };
      },
    },
  );
  assert.deepEqual(rawCalls, [{ hostId: 'h-home', filePath: 'notes/deliveries/req-1/bundle.zip', projectPath: '/ws' }]);
  assert.deepEqual(Array.from(zipBytes ?? []), Array.from(zipMagic));

  // 3) Truncated large text file (>512 KB) -> streams full file via file.read instead of sharing truncated text
  let rawUsedForTruncated = false;
  const fullText = new TextEncoder().encode('FULL_UNTRUNCATED_CSV_BODY');
  const fullTextBytes = await loadDeliverableFileBytes(
    'h-home',
    'bot-quote1',
    {
      kind: 'file',
      name: 'export.csv',
      relativePath: 'notes/deliveries/req-1/export.csv',
      bytes: fullText.byteLength,
      mimeType: 'text/csv',
      hostId: null,
    },
    {
      readWorkspace: async () => ({
        path: 'notes/deliveries/req-1/export.csv',
        content: 'TRUNCATED...',
        truncated: true,
        size: fullText.byteLength,
        binary: false,
        workspacePath: '/ws',
      }),
      readMedia: async () => ({ kind: 'not_media', offset: 0, length: 0 }),
      readRawFile: async () => {
        rawUsedForTruncated = true;
        return { kind: 'granted', size: fullText.byteLength, offset: 0, length: fullText.byteLength, bytes: fullText };
      },
    },
  );
  assert.equal(rawUsedForTruncated, true);
  assert.equal(new TextDecoder().decode(fullTextBytes), 'FULL_UNTRUNCATED_CSV_BODY');

  // parseRawFileChunkReadResult distinguishes granted vs not_found
  assert.equal(parseRawFileChunkReadResult({ kind: 'not_found' }).kind, 'not_found');
  assert.equal(parseRawFileChunkReadResult({ kind: 'granted', size: 2, offset: 0, length: 2, bytes: 'AQI' }).bytes?.byteLength, 2);
});

test('a deliverable file is read to its end, and a part of it never passes for the file', async () => {
  const size = 5;
  const read = (chunks, file = {}) => loadDeliverableFileBytes(
    'h1', 'bot-1', { kind: 'file', name: 'a.bin', relativePath: 'a.bin', bytes: size, hostId: null },
    {
      readWorkspace: async () => ({
        path: 'a.bin', content: '', truncated: false, size, binary: true, workspacePath: '/ws', ...file,
      }),
      readMedia: async (_hostId, _project, _path, offset) => {
        const bytes = chunks(offset);
        return { kind: 'granted', media: { name: 'a.bin', kind: 'document', mimeType: '', size }, offset, length: bytes.length, bytes };
      },
      readRawFile: async (_hostId, _path, _project, offset) => {
        const bytes = chunks(offset);
        return { kind: 'granted', size, offset, length: bytes.length, bytes };
      },
    });
  const media = { mediaFile: { name: 'a.bin', kind: 'document', mimeType: '', size } };
  const whole = new Uint8Array([1, 2, 3, 4, 5]);
  // A computer may hand out less at a time than it was asked for.
  const twoByTwo = (offset) => whole.slice(offset, offset + 2);
  const cutShort = (offset) => whole.slice(offset, Math.min(offset + 2, 4));
  for (const file of [{}, media]) {
    assert.deepEqual(await read(twoByTwo, file), whole);
    assert.equal(await read(cutShort, file), null);
  }
});

test('deliverable chunks must have a stable size, consecutive offsets and exact lengths', async () => {
  const read = (media, last) => {
    const chunk = async (_host, _project, _path, offset) => {
      const part = offset === 0
        ? { size: 4, offset, length: 2, bytes: Uint8Array.of(1, 2) }
        : { size: 4, offset, length: 2, bytes: Uint8Array.of(3, 4), ...last };
      return { kind: 'granted', ...part, media: { size: part.size } };
    };
    return loadDeliverableFileBytes('h1', 'bot-1', { relativePath: 'file' }, {
      readWorkspace: async () => ({
        path: 'file', size: 4, workspacePath: '/ws', binary: true, mediaFile: media ? { size: 4 } : undefined,
      }),
      readMedia: chunk,
      readRawFile: media ? undefined : chunk,
    });
  };
  for (const media of [false, true]) {
    assert.deepEqual(await read(media, {}), Uint8Array.of(1, 2, 3, 4));
    assert.equal(await read(media, { size: 3, length: 1, bytes: Uint8Array.of(3) }), null);
    assert.equal(await read(media, { length: 3, bytes: Uint8Array.of(3, 4, 5) }), null);
    assert.equal(await read(media, { offset: 0 }), null);
    assert.equal(await read(media, { length: 1 }), null);
  }
});

test('PDF export of an artifact on another computer names its host and session', () => {
  const remotePdfExport = buildArtifactExportParams('art_sheet_1', 3, 'pdf', {
    hostId: 'h-remote',
    sessionId: 's-main',
  });
  assert.deepEqual(remotePdfExport, {
    id: 'art_sheet_1',
    version: 3,
    format: 'pdf',
    hostId: 'h-remote',
    sessionId: 's-main',
  });
});
