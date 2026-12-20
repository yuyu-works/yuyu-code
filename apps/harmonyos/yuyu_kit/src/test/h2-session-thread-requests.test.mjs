import test from 'node:test';
import assert from 'node:assert/strict';
import {
  allowsTurnClosingItems,
  buildConversationExportJson,
  buildConversationExportMarkdown,
  buildDelegateCarriedContext,
  clearThreadEntrySidecars,
  ConversationRows,
  decisionCanUndo,
  decisionEntryOf,
  decisionHasVisualPreviews,
  decisionOptionLetter,
  decisionShortLabel,
  defaultDecisionOptionId,
  dockOpenRequests,
  findSwarmReceiptAnchor,
  formatToolShortName,
  isKettuDividerEvent,
  kettuEventOf,
  normalizeKettuToolName,
  orderedDecisionOptions,
  sessionContinuesAtOf,
  sessionSwarmOf,
  shortPermissionModeLabel,
  stepCheckDataOf,
  stepCheckKindOfTitle,
  swarmReceiptOf,
  unknownEntryKindOf,
  waitingOpenRequests,
} from '../main/ets/index.ts';
import { LiveSessions } from '../../../entry/src/main/ets/state/LiveSessions.ts';
import {
  encodeCancelContinueParams,
  encodeDecisionAnswerParams,
  encodeDecisionUndoParams,
  encodeDelegateSessionParams,
  encodeForkSessionParams,
  encodeRemoteDelegationParams,
  encodeSwitchBranchParams,
  parseDecisionAnswerResult,
  parseDecisionEntry,
  parseDecisionUndoResult,
  parseDelegateAgentsResult,
  parseDetailedOutlineEntries,
  parseFromKettuEvent,
  parseSessionBranchesResult,
  parseStepCheckFromRawTool,
  parseSwarmReceiptEntry,
} from '../../../entry/src/main/ets/state/RequestProtocol.ts';

function makeRawDecision(overrides = {}) {
  return {
    id: 'dec-1',
    kind: 'decision',
    createdAt: 1700000000000,
    title: 'Which header layout should we ship?',
    prompt: 'Compare the floating pill vs compact bar.',
    compare: 'swipe',
    status: 'waiting',
    expiresAt: 1700000300000,
    options: [
      {
        id: 'opt-b',
        label: 'Floating glass pill',
        summary: 'Centered title with floating glass capsule.',
        recommended: true,
        then: 'Update SessionHeader and add glass pills.',
        preview: { kind: 'image', blobHash: 'hash-b', mimeType: 'image/png', alt: 'Glass pill' },
      },
      {
        id: 'opt-cur',
        label: 'Compact bar',
        role: 'current',
        summary: 'Existing flat bar layout.',
        preview: { kind: 'image', blobHash: 'hash-cur', mimeType: 'image/png', alt: 'Current' },
      },
      {
        id: 'opt-c',
        label: 'Split bar',
        summary: 'Two-row header with inline pills.',
        preview: { kind: 'artifact', artifactId: 'art-1', version: 2, title: 'Split mock' },
      },
    ],
    ...overrides,
  };
}

test('decision parser, ordering, letters, undo window, and RPC encoders match desktop/iOS contract', () => {
  const entry = parseDecisionEntry(makeRawDecision());
  assert.ok(entry);
  assert.equal(entry.compare, 'swipe');
  assert.equal(entry.status, 'waiting');
  assert.equal(decisionHasVisualPreviews(entry), true);

  // role === 'current' is always ordered first; others keep relative order.
  const ordered = orderedDecisionOptions(entry.options);
  assert.deepEqual(ordered.map(o => o.id), ['opt-cur', 'opt-b', 'opt-c']);
  assert.equal(decisionOptionLetter(ordered[0], ordered), '');
  assert.equal(decisionOptionLetter(ordered[1], ordered), 'A');
  assert.equal(decisionOptionLetter(ordered[2], ordered), 'B');
  assert.equal(decisionShortLabel(ordered[0], ordered, false), 'Compact bar');
  assert.equal(decisionShortLabel({ ...ordered[0], label: '' }, ordered, false), 'Current');
  assert.equal(decisionShortLabel({ ...ordered[0], label: '' }, ordered, true), '当前');
  assert.equal(decisionShortLabel(ordered[1], ordered, false), 'A');
  assert.equal(decisionShortLabel(ordered[2], ordered, true), 'B');
  assert.equal(defaultDecisionOptionId(entry.options), 'opt-b');

  // RPC encoders & parsers
  assert.deepEqual(encodeDecisionAnswerParams('s1', 'dec-1', 'pick', 'opt-b', 'Looks crisp'), {
    sessionId: 's1',
    entryId: 'dec-1',
    kind: 'pick',
    optionId: 'opt-b',
    note: 'Looks crisp',
  });
  assert.deepEqual(encodeDecisionAnswerParams('s1', 'dec-1', 'revise', undefined, 'Try smaller padding'), {
    sessionId: 's1',
    entryId: 'dec-1',
    kind: 'revise',
    note: 'Try smaller padding',
  });
  assert.deepEqual(encodeDecisionUndoParams('s1', 'dec-1'), { sessionId: 's1', entryId: 'dec-1' });
  assert.deepEqual(parseDecisionAnswerResult({ answeredAt: 5000, undoUntil: 15000 }), {
    answeredAt: 5000,
    undoUntil: 15000,
  });
  assert.deepEqual(parseDecisionUndoResult({ dispatched: true }), { dispatched: true });

  // Undo window check
  const answered = parseDecisionEntry(makeRawDecision({
    status: 'answered',
    answer: { kind: 'pick', optionId: 'opt-b', answeredAt: 5000, undoUntil: 15000 },
  }));
  assert.ok(answered);
  assert.equal(decisionCanUndo(answered, 10000), true);
  assert.equal(decisionCanUndo(answered, 20000), false);
});

test('LiveSessions maps decision, swarm_receipt, kettu divider, step checks, unknown entries, and session sidecars', () => {
  clearThreadEntrySidecars();
  const rawThread = {
    session: {
      id: 's-live',
      agentId: 'claude-code',
      projectPath: '/repo/kettu',
      title: 'Parity session',
      status: 'awaiting_permission',
      createdAt: 1000,
      updatedAt: 2000,
      lastTurn: { reason: 'rate_limit', endedAt: 1900, continuesAt: 999999 },
      swarm: {
        id: 'sw-1',
        title: 'Full mobile alignment',
        status: 'active',
        boardPostCount: 7,
        members: [
          { name: 'w1', role: 'Home', state: 'done' },
          { name: 'w2', role: 'Session', state: 'working' },
        ],
      },
    },
    entries: [
      { id: 'u1', kind: 'user', content: [{ type: 'text', text: 'Ship visual decision cards' }], createdAt: 1000 },
      { id: 'u-resume', kind: 'user', content: [{ type: 'text', text: 'Continuing after plan limit reset.' }], createdAt: 1050, from: { kind: 'kettu', event: 'resumed' } },
      {
        id: 't-check',
        kind: 'tool',
        createdAt: 1100,
        title: 'mcp__kettu__report_step',
        toolKind: 'other',
        status: 'completed',
        rawInput: JSON.stringify({ outcome: 'ready' }),
        structuredContent: {
          accepted: true,
          next: { kind: 'steps', steps: ['review'] },
          checks: [{ check: 'file_exists', ok: true, detail: 'DecisionCards.ets' }],
        },
        output: 'Step accepted.',
      },
      makeRawDecision({ id: 'dec-live' }),
      {
        id: 'sw-rec',
        kind: 'swarm_receipt',
        createdAt: 1200,
        title: 'Full mobile alignment',
        status: 'active',
        boardPostCount: 7,
        members: [
          { name: 'w1', state: 'done' },
          { name: 'w2', state: 'working' },
        ],
      },
      { id: 'unk-1', kind: 'future_widget_v9', createdAt: 1300 },
      { id: 'a1', kind: 'agent', markdown: 'Done implementing visual decision cards.', at: 1400 },
      { id: 'te1', kind: 'turn_end', durationMs: 12000, at: 1450 },
    ],
  };

  const live = new LiveSessions('host-a', 'Mac Studio');
  const reqs = live.openSession('s-live');
  live.receive({ type: 'response', id: reqs[0].id, result: null });
  const update = live.receive({
    type: 'response',
    id: reqs[1].id,
    result: { session: rawThread.session, entries: rawThread.entries, seq: 0 },
  });
  assert.ok(update);
  const thread = update.thread;
  assert.equal(thread.sessionId, 's-live');
  assert.equal(sessionContinuesAtOf('host-a/s-live'), 999999);
  assert.equal(sessionContinuesAtOf('s-live'), 999999);
  const sw = sessionSwarmOf('host-a/s-live');
  assert.ok(sw);
  assert.equal(sw.title, 'Full mobile alignment');
  assert.equal(sw.doneCount, 1);
  assert.equal(sw.totalCount, 2);

  // Kettu divider
  const resumeEntry = thread.entries.find(e => e.id === 'u-resume');
  assert.ok(resumeEntry);
  assert.equal(isKettuDividerEvent(kettuEventOf(resumeEntry)), true);

  // Step check data
  const checkEntry = thread.entries.find(e => e.id === 't-check');
  assert.ok(checkEntry);
  const check = stepCheckDataOf(checkEntry);
  assert.ok(check);
  assert.equal(check.kind, 'report');
  assert.equal(check.accepted, true);
  assert.equal(check.outcome, 'ready');
  assert.equal(check.lines.length, 1);

  // Waiting decision surfaces in open requests, dock requests, and holds turn settlement
  const decEntry = thread.entries.find(e => e.id === 'dec-live');
  assert.ok(decEntry);
  assert.equal(decisionEntryOf(decEntry)?.title, 'Which header layout should we ship?');
  const waiting = waitingOpenRequests(thread.entries);
  assert.equal(waiting.some(r => r.kind === 'decision' && r.entryId === 'dec-live'), true);
  const docked = dockOpenRequests(thread.entries);
  assert.equal(docked.some(r => r.kind === 'decision' && r.entryId === 'dec-live'), true);
  assert.equal(allowsTurnClosingItems(thread.entries.concat([decEntry]), 'idle'), false);

  // Swarm receipt & unknown entry
  const swEntry = thread.entries.find(e => e.id === 'sw-rec');
  assert.ok(swEntry);
  assert.equal(swarmReceiptOf(swEntry)?.memberCount, 2);
  const unkEntry = thread.entries.find(e => e.id === 'unk-1');
  assert.ok(unkEntry);
  assert.equal(unknownEntryKindOf(unkEntry), 'future_widget_v9');

  // ConversationRows keeps step checks ungrouped and attaches reply metadata to turn_end
  const rows = new ConversationRows().build(thread.entries);
  const checkRow = rows.find(r => r.entries.some(e => e.id === 't-check'));
  assert.ok(checkRow);
  assert.equal(checkRow.work, false);
  const turnEndRow = rows.find(r => r.entries[0]?.kind === 'turn_end');
  assert.ok(turnEndRow);
  assert.equal(turnEndRow.replyEntryId, 'a1');
  assert.equal(turnEndRow.replyMarkdown, 'Done implementing visual decision cards.');
});

test('swarm receipt anchor locates swarm start tool call cleanly', () => {
  const entries = [
    { id: 'u1', kind: 'user', text: 'Run swarm', createdAt: 1 },
    { id: 't1', kind: 'tool', createdAt: 2, tool: { name: 'mcp__kettu__swarm', title: 'Swarm', status: 'done' } },
    { id: 'a1', kind: 'assistant', text: 'Started workers', createdAt: 3 },
  ];
  assert.equal(findSwarmReceiptAnchor(entries), 't1');
  assert.equal(normalizeKettuToolName('mcp__kettu__pick_step_agents'), 'pick_step_agents');
  assert.equal(stepCheckKindOfTitle('kettu: report_step'), 'report');
});

test('session chrome helpers: short permission labels, tool short names, export, branches, and delegation', () => {
  assert.equal(shortPermissionModeLabel('default', 'Ask before edits', 'en'), 'Ask');
  assert.equal(shortPermissionModeLabel('acceptEdits', 'Accept edits', 'en'), 'Auto-edit');
  assert.equal(shortPermissionModeLabel('plan', 'Plan only', 'en'), 'Plan');
  assert.equal(shortPermissionModeLabel('bypassPermissions', 'Full access', 'en'), 'Bypass');
  assert.equal(shortPermissionModeLabel('default', '', 'zh-CN'), '询问');
  assert.equal(shortPermissionModeLabel('bypassPermissions', '', 'zh-CN'), '完全权限');

  // Tool short names
  assert.equal(formatToolShortName('mcp__kettu__read_kettu_guide', 'en').name, 'Read Yuyu Code guide');
  const ghTool = formatToolShortName('mcp__github__list_pull_requests', 'en');
  assert.equal(ghTool.server, 'github');
  assert.equal(ghTool.name, 'List pull requests');
  const linTool = formatToolShortName('linear: create_issue', 'en');
  assert.equal(linTool.server, 'linear');
  assert.equal(linTool.name, 'Create issue');

  // Conversation export (Markdown & JSON)
  const sampleEntries = [
    { id: 'e1', kind: 'user', text: 'Hello agent', createdAt: 1000 },
    { id: 'e2', kind: 'assistant', text: 'Hi there!', createdAt: 2000 },
  ];
  const md = buildConversationExportMarkdown('My Session', 'Claude Code', 'Mac Studio', 'KettuAI', sampleEntries);
  assert.equal(md.filename.endsWith('.md'), true);
  assert.match(md.content, /# My Session/);
  assert.match(md.content, /## You/);
  assert.match(md.content, /## Claude Code/);
  const json = buildConversationExportJson('h1/s1', 'My Session', 'Claude Code', 'Mac Studio', 'KettuAI', sampleEntries);
  assert.equal(json.filename.endsWith('.json'), true);
  const parsed = JSON.parse(json.content);
  assert.equal(parsed.sessionId, 'h1/s1');
  assert.equal(parsed.messages.length, 2);

  // Delegate carried context & RPC payloads
  const carried = buildDelegateCarriedContext(sampleEntries, 5);
  assert.match(carried, /User: Hello agent/);
  assert.match(carried, /Assistant: Hi there!/);

  assert.deepEqual(encodeForkSessionParams('s1', 'a1', 'new'), {
    sessionId: 's1',
    entryId: 'a1',
    worktree: 'new',
  });
  assert.deepEqual(encodeSwitchBranchParams('s1', 'node-4'), {
    sessionId: 's1',
    branchId: 'node-4',
  });
  assert.deepEqual(encodeCancelContinueParams('s1'), { sessionId: 's1' });
  assert.deepEqual(encodeDelegateSessionParams('s1', 'codex', 'Continue work', 'auto'), {
    sessionId: 's1',
    agentId: 'codex',
    content: [{ type: 'text', text: 'Continue work' }],
    mode: 'auto',
  });
  const remoteRec = encodeRemoteDelegationParams({
    sessionId: 's1',
    delegationId: 'del-1',
    phase: 'started',
    targetHostId: 'h2',
    targetHostName: 'Mac Mini',
    targetSessionId: 's2',
    targetAgentId: 'codex',
    targetAgentName: 'Codex',
    targetTitle: 'Follow-up',
  });
  assert.equal(remoteRec.sessionId, 's1');
  assert.equal(remoteRec.delegationId, 'del-1');
  assert.equal(remoteRec.phase, 'started');
  assert.equal(remoteRec.targetHostId, 'h2');

  // Outline / Branches / Delegate agents parsers
  const outline = parseDetailedOutlineEntries({
    entries: [{ entryId: 'u1', pos: 0, text: 'Refactor header', title: 'Header refactor', body: 'Updated pills', at: 1000 }],
  });
  assert.equal(outline.length, 1);
  assert.equal(outline[0].title, 'Header refactor');
  assert.equal(outline[0].pos, 0);

  const branches = parseSessionBranchesResult({
    activeLeafId: 'n2',
    branchCount: 2,
    nodes: [
      { id: 'n1', parentId: null, previewRole: 'user', preview: 'Start', onActivePath: true, isCurrent: false, isLeaf: false, depth: 0, turnCount: 1 },
      { id: 'n2', parentId: 'n1', previewRole: 'assistant', preview: 'Try A', onActivePath: true, isCurrent: true, isLeaf: true, depth: 1, turnCount: 2 },
    ],
  });
  assert.equal(branches.branchCount, 2);
  assert.equal(branches.nodes[1].isCurrent, true);
  assert.equal(branches.nodes[1].isLeaf, true);

  const degAgents = parseDelegateAgentsResult({
    canDelegate: true,
    agents: [{
      id: 'claude-code',
      name: 'Claude Code',
      modes: [{ id: 'default', name: 'Ask' }],
      inheritedMode: { id: 'default', name: 'Ask' },
    }],
  });
  assert.equal(degAgents.canDelegate, true);
  assert.equal(degAgents.agents.length, 1);
  assert.equal(degAgents.agents[0].inheritedMode?.id, 'default');

  // Additional raw parsers
  assert.equal(parseFromKettuEvent({ from: { event: 'auto_retry', reason: 'timeout' } })?.kind, 'retried');
  assert.equal(parseSwarmReceiptEntry({ id: 'sr1', title: 'S', members: [{ name: 'a', state: 'done' }] })?.doneCount, 1);
  assert.equal(parseStepCheckFromRawTool('pick', true, '{}', { accepted: false }, 'missing agent').accepted, false);
});
