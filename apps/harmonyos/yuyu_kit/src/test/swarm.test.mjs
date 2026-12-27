import { extractSwarmPendingApprovals } from '../../../entry/src/main/ets/state/SwarmProtocol.ts';
import { LiveSessions } from '../../../entry/src/main/ets/state/LiveSessions.ts';
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_SWARM_CHANNEL,
  SWARM_MAX_MAX_SPAN_MS,
  SWARM_MAX_MIN_SPAN_MS,
  SWARM_PANEL_SPAN_MS,
  assignSwarmMemberColors,
  computeSwarmTimelineSpan,
  countSwarmActivity,
  deriveSwarmBadgeSummary,
  deriveSwarmBoardMessages,
  deriveSwarmLanes,
  deriveSwarmOverview,
  deriveSwarmStatus,
  inferSwarmMemberRole,
  inferSwarmPostKind,
  inferSwarmWorkerRole,
  isSwarmMemberInfo,
  isSwarmSnapshot,
  normalizeSwarmWorkspaceMode,
  parseSwarmMentions,
  parseSwarmRefs,
  stripSwarmPostTitle,
} from '../main/ets/index.ts';

function makeMember(partial) {
  return {
    conversationId: `conv-${partial.name}`,
    role: inferSwarmMemberRole(partial.name),
    state: 'waiting',
    model: 'gemini-4-neon',
    workspaceMode: 'inherit',
    channels: [DEFAULT_SWARM_CHANNEL],
    lastReadSeq: 0,
    lastPostSeq: 0,
    ...partial,
  };
}

function makePost(partial) {
  return {
    time: '2026-12-08 12:00:00',
    kind: inferSwarmPostKind(partial.text, partial.kind),
    channel: DEFAULT_SWARM_CHANNEL,
    mentions: parseSwarmMentions(partial.text),
    refs: parseSwarmRefs(partial.text),
    ...partial,
  };
}

const at = (h, m, s = 0) => Date.UTC(2026, 11, 13, h, m, s);
const iso = (h, m, s = 0) => new Date(at(h, m, s)).toISOString();

function makeSnapshot(members, posts, createdAt = iso(11, 41)) {
  const overview = deriveSwarmOverview(members, posts);
  return {
    swarmId: 'swarm-1',
    title: 'Refactor ACP stream parser',
    status: deriveSwarmStatus(members, overview, posts.length),
    createdAt,
    source: 'disk',
    members,
    posts,
    channels: [DEFAULT_SWARM_CHANNEL],
    overview,
  };
}

test('inferSwarmMemberRole, inferSwarmWorkerRole, and normalizeSwarmWorkspaceMode', () => {
  assert.equal(inferSwarmMemberRole('coordinator'), 'coordinator');
  assert.equal(inferSwarmMemberRole('coordinator-1'), 'coordinator');
  assert.equal(inferSwarmMemberRole('verifier'), 'verifier');
  assert.equal(inferSwarmMemberRole('ui-verifier'), 'verifier');
  assert.equal(inferSwarmMemberRole('api_verifier-2'), 'verifier');
  assert.equal(inferSwarmMemberRole('monitor'), 'monitor');
  assert.equal(inferSwarmMemberRole('monitor-1'), 'monitor');
  assert.equal(inferSwarmMemberRole('monitor-health'), 'monitor');
  assert.equal(inferSwarmMemberRole('swarm-monitor'), 'monitor');
  assert.equal(inferSwarmMemberRole('auditor'), 'worker');
  assert.equal(inferSwarmMemberRole('worker-1'), 'worker');
  assert.equal(inferSwarmMemberRole('custom', 'verifier'), 'verifier');
  assert.equal(inferSwarmMemberRole('custom', 'monitor'), 'monitor');
  assert.equal(inferSwarmWorkerRole('coordinator'), 'worker');
  assert.equal(inferSwarmWorkerRole('ui-verifier'), 'verifier');

  assert.equal(normalizeSwarmWorkspaceMode('share'), 'share');
  assert.equal(normalizeSwarmWorkspaceMode('BRANCH'), 'branch');
  assert.equal(normalizeSwarmWorkspaceMode('inherit'), 'inherit');
  assert.equal(normalizeSwarmWorkspaceMode('unknown'), 'inherit');
  assert.equal(normalizeSwarmWorkspaceMode(null), 'inherit');
});

test('parseSwarmMentions preserves @all, @name, @#channel and ignores emails, scoped pkgs, and code', () => {
  const text1 = '@coordinator @all 请通知 @#frontend 和 @worker-1（再次确认 @Worker-1）';
  assert.deepEqual(parseSwarmMentions(text1), ['coordinator', 'all', '#frontend', 'worker-1']);

  const text2 = [
    '联系 dev@example.com 或安装 @types/node，不要误判 `@fake-inline`。',
    '```ts',
    '// @code-worker @all @#secret',
    'const mail = "bot@kettu.sh"',
    '```',
    '~~~md',
    '@tilde-worker',
    '~~~',
    '真实提及：(@echo)，中文后紧跟@verifier-1。',
  ].join('\n');
  assert.deepEqual(parseSwarmMentions(text2), ['echo', 'verifier-1']);
});

test('parseSwarmRefs extracts positive #seq refs and filters hex colors, entities, URLs, and code', () => {
  const text = [
    '参考 #12、#3 与重复的 #12；忽略 #0、#123abc、#fff、&#39;、https://a.b/#99 和 @#42。',
    '行内 `#77` 与围栏代码块：',
    '```',
    'see #88',
    '```',
    '最后看 #105！',
  ].join('\n');
  assert.deepEqual(parseSwarmRefs(text), [12, 3, 105]);
});

test('inferSwarmPostKind prefers explicit brief and reads non-code [done] / [stall] tags', () => {
  assert.equal(inferSwarmPostKind('@echo Do work', 'brief'), 'brief');
  assert.equal(inferSwarmPostKind('@coordinator [done] 已完成校验'), 'done');
  assert.equal(inferSwarmPostKind('@coordinator [DONE] all green'), 'done');
  assert.equal(inferSwarmPostKind('@coordinator [stall] 缺少测试凭据'), 'stall');
  assert.equal(inferSwarmPostKind('@coordinator [stalled] 卡在编译'), 'stall');
  assert.equal(inferSwarmPostKind('普通讨论，没有标记'), 'normal');
  assert.equal(inferSwarmPostKind('示例用法：`[done]`\n```\n[stall]\n```'), 'normal');
});

test('deriveSwarmOverview groups sharded workers and respects explicit overview plans', () => {
  const members1 = [
    makeMember({ name: 'coordinator', state: 'waiting', lastPostSeq: 1 }),
    makeMember({ name: 'worker-1', state: 'waiting', lastPostSeq: 2 }),
    makeMember({ name: 'worker-2', state: 'working', lastPostSeq: 3 }),
    makeMember({ name: 'ui-verifier', state: 'waiting', lastPostSeq: 0 }),
  ];
  const posts1 = [
    makePost({ seq: 1, agent: 'coordinator', text: '@worker-1 @worker-2 开始执行', kind: 'brief' }),
    makePost({ seq: 2, agent: 'worker-1', text: '@coordinator [done] 分片 1 完成' }),
    makePost({ seq: 3, agent: 'worker-2', text: '正在处理 #1' }),
  ];
  const ov1 = deriveSwarmOverview(members1, posts1);
  assert.equal(ov1.doneCount, 1);
  assert.equal(ov1.totalCount, 3);
  assert.deepEqual(ov1.streams, [
    { id: 'worker', title: 'worker', members: ['worker-1', 'worker-2'], doneCount: 1, totalCount: 2, status: 'active' },
    { id: 'ui-verifier', title: 'ui-verifier', members: ['ui-verifier'], doneCount: 0, totalCount: 1, status: 'pending' },
  ]);
  assert.equal(deriveSwarmStatus(members1, ov1, posts1.length), 'active');

  const members2 = [
    makeMember({ name: 'coordinator', state: 'waiting' }),
    makeMember({ name: 'auditor', state: 'waiting', lastPostSeq: 2 }),
    makeMember({ name: 'fixer', state: 'waiting', lastPostSeq: 3 }),
  ];
  const posts2 = [
    makePost({ seq: 1, agent: 'coordinator', text: '@auditor @fixer go', kind: 'brief' }),
    makePost({ seq: 2, agent: 'auditor', text: '@coordinator [done] audit ok' }),
    makePost({ seq: 3, agent: 'fixer', text: '@coordinator [done] fix ok' }),
  ];
  const ov2 = deriveSwarmOverview(members2, posts2, {
    goal: { title: 'Fix split panes', line: 'Audit and verify both themes.' },
    threads: [{ id: 't-split', title: 'Split pane cards', goal: 'Clean headers', tasks: ['auditor', 'fixer'] }],
  });
  assert.equal(ov2.goal, 'Fix split panes \u2014 Audit and verify both themes.');
  assert.equal(ov2.doneCount, 2);
  assert.equal(ov2.totalCount, 2);
  assert.deepEqual(ov2.streams, [
    { id: 't-split', title: 'Split pane cards', goal: 'Clean headers', members: ['auditor', 'fixer'], doneCount: 2, totalCount: 2, status: 'done' },
  ]);
  assert.equal(deriveSwarmStatus(members2, ov2, posts2.length), 'done');
});

test('deriveSwarmBadgeSummary, isSwarmSnapshot, and isSwarmMemberInfo', () => {
  const longText = `  @coordinator   ${'测试长文本'.repeat(40)}  `;
  const members = [
    makeMember({ name: 'coordinator', state: 'working' }),
    makeMember({ name: 'echo', state: 'working' }),
    makeMember({ name: 'idle-worker', state: 'waiting' }),
    makeMember({ name: 'gone-worker', state: 'killed' }),
  ];
  const posts = [
    makePost({ seq: 1, agent: 'coordinator', text: '@echo hi', kind: 'brief' }),
    makePost({ seq: 2, agent: 'echo', text: longText }),
  ];
  const overview = deriveSwarmOverview(members, posts);
  const snapshot = {
    swarmId: 'coord-1',
    title: 'Smoke Test',
    status: deriveSwarmStatus(members, overview, posts.length),
    createdAt: '2026-12-08T19:57:34Z',
    source: 'disk',
    members,
    posts,
    channels: [DEFAULT_SWARM_CHANNEL],
    overview,
  };

  const badge = deriveSwarmBadgeSummary(snapshot, 2);
  assert.equal(badge.title, 'Smoke Test');
  assert.equal(badge.activeCount, 2);
  assert.equal(badge.totalCount, 3);
  assert.equal(badge.postCount, 2);
  assert.equal(badge.waitingApprovalCount, 2);
  assert.equal(badge.latestPost?.seq, 2);
  assert.equal(badge.latestPost?.agent, 'echo');
  assert.equal(badge.latestPost?.preview.endsWith('\u2026'), true);
  assert.ok(Array.from(badge.latestPost.preview).length <= 121);
  assert.equal(isSwarmSnapshot(snapshot), true);
  assert.equal(isSwarmSnapshot({ swarmId: '' }), false);
  assert.equal(isSwarmMemberInfo({
    coordinatorSessionId: 's-root',
    name: 'echo',
    role: 'worker',
    model: 'gemini-4-neon',
    workspaceMode: 'share',
    killed: false,
    directPromptable: true,
  }), true);
  assert.equal(isSwarmMemberInfo({ name: 'echo' }), false);
});

test('assignSwarmMemberColors assigns coordinator blue and cycles purple/green/cyan/pink in join order', () => {
  const colors = assignSwarmMemberColors([
    makeMember({ name: 'coordinator', role: 'coordinator' }),
    makeMember({ name: 'parser' }),
    makeMember({ name: 'api' }),
    makeMember({ name: 'verifier' }),
    makeMember({ name: 'monitor' }),
    makeMember({ name: 'extra' }),
  ]);
  assert.deepEqual(colors, {
    coordinator: 'blue',
    parser: 'purple',
    api: 'green',
    verifier: 'cyan',
    monitor: 'pink',
    extra: 'purple',
  });
});

test('stripSwarmPostTitle strips markdown syntax and [done]/[stall] tags from the first non-empty line', () => {
  assert.equal(
    stripSwarmPostTitle('[done] **Chunk parsing** now lives in `parseChunk()`'),
    'Chunk parsing now lives in parseChunk()',
  );
  assert.equal(
    stripSwarmPostTitle('## [done]: [Fix mapper](https://example.com)\nsecond line'),
    'Fix mapper',
  );
  assert.equal(
    stripSwarmPostTitle('[done]\n- Actual title on second line'),
    'Actual title on second line',
  );
  assert.equal(
    stripSwarmPostTitle('[stall] Blocked: merge conflict in `connection.ts`'),
    'Blocked: merge conflict in connection.ts',
  );
});

test('deriveSwarmLanes builds done blocks, handoff curves, running block, and keeps idle coordinator empty', () => {
  const members = [
    makeMember({ name: 'coordinator', state: 'waiting', model: 'Gemini 4 Neon' }),
    makeMember({ name: 'parser', state: 'working', model: 'Gemini 4 Neon', summary: 'Tidying chunk types' }),
    makeMember({ name: 'api', state: 'waiting', model: 'Gemini 4 Carbon' }),
    makeMember({ name: 'verifier', state: 'waiting', model: 'Claude Opus 5.5' }),
  ];
  const posts = [
    makePost({ seq: 1, agent: 'coordinator', kind: 'brief', time: iso(11, 42), text: '@parser Split stream chunk parsing out of mapToolCall.' }),
    makePost({ seq: 2, agent: 'coordinator', kind: 'brief', time: iso(11, 43), text: '@api Own session/fork in connection.ts.' }),
    makePost({ seq: 3, agent: 'parser', time: iso(11, 48), text: '[done] **Chunk parsing** now lives in `parseChunk()`\ncommit 8f31c9a\n18 new tests pass @verifier' }),
    makePost({ seq: 4, agent: 'verifier', time: iso(11, 52), text: 'Edge case in #3: empty chunk returns early.' }),
    makePost({ seq: 5, agent: 'parser', time: iso(11, 54), text: '@verifier Fixed. Empty chunks now fall through.' }),
  ];
  const now = at(12, 4);
  const lanes = deriveSwarmLanes(makeSnapshot(members, posts), [], now);

  assert.deepEqual(lanes.tasks.filter((t) => t.agentId === 'coordinator' && t.status === 'running'), []);
  assert.equal(lanes.workingCount, 1);
  assert.equal(lanes.needsYouCount, 0);

  const parserDone1 = lanes.tasks.find((t) => t.id === 'p-3');
  assert.equal(parserDone1?.agentId, 'parser');
  assert.equal(parserDone1?.status, 'done');
  assert.equal(parserDone1?.title, 'Chunk parsing now lives in parseChunk()');
  assert.equal(parserDone1?.start, at(11, 42));
  assert.equal(parserDone1?.end, at(11, 48));
  assert.deepEqual(parserDone1?.summary, ['commit 8f31c9a', '18 new tests pass @verifier']);
  assert.equal(parserDone1?.handoffTo, 'p-4');

  const brief1 = lanes.tasks.find((t) => t.id === 'p-1');
  assert.equal(brief1?.handoffTo, 'p-3');

  const verifierReview = lanes.tasks.find((t) => t.id === 'p-4');
  assert.equal(verifierReview?.agentId, 'verifier');
  assert.equal(verifierReview?.status, 'done');
  assert.equal(verifierReview?.start, at(11, 48));
  assert.equal(verifierReview?.end, at(11, 52));
  assert.equal(verifierReview?.handoffTo, 'p-5');

  const parserFix = lanes.tasks.find((t) => t.id === 'p-5');
  assert.equal(parserFix?.agentId, 'parser');
  assert.equal(parserFix?.status, 'done');
  assert.equal(parserFix?.start, at(11, 52));
  assert.equal(parserFix?.end, at(11, 54));

  const parserRun = lanes.tasks.find((t) => t.id === 'run-parser');
  assert.equal(parserRun?.agentId, 'parser');
  assert.equal(parserRun?.status, 'running');
  assert.equal(parserRun?.title, 'Tidying chunk types');
  assert.equal(parserRun?.start, at(11, 54));
  assert.equal(parserRun?.end, undefined);
});

test('deriveSwarmLanes supports @all handoffs and unprompted 1-minute / prev-post fallback', () => {
  const members = [
    makeMember({ name: 'coordinator', state: 'waiting' }),
    makeMember({ name: 'monitor', state: 'waiting' }),
    makeMember({ name: 'worker', state: 'waiting' }),
  ];
  const posts = [
    makePost({ seq: 1, agent: 'monitor', time: iso(11, 50), text: 'Watch started.' }),
    makePost({ seq: 2, agent: 'monitor', time: iso(11, 50, 30), text: 'Heartbeat ok.' }),
    makePost({ seq: 3, agent: 'monitor', time: iso(11, 55, 30), text: 'Still quiet.' }),
    makePost({ seq: 4, agent: 'coordinator', time: iso(11, 56), text: '@all Wrap up now.' }),
    makePost({ seq: 5, agent: 'worker', time: iso(11, 58), text: '[done] Wrapped up.' }),
  ];
  const lanes = deriveSwarmLanes(makeSnapshot(members, posts), [], at(12, 0));

  assert.equal(lanes.tasks.find((t) => t.id === 'p-1')?.start, at(11, 49));
  assert.equal(lanes.tasks.find((t) => t.id === 'p-1')?.end, at(11, 50));
  assert.equal(lanes.tasks.find((t) => t.id === 'p-2')?.start, at(11, 50));
  assert.equal(lanes.tasks.find((t) => t.id === 'p-2')?.end, at(11, 50, 30));
  assert.equal(lanes.tasks.find((t) => t.id === 'p-3')?.start, at(11, 54, 30));
  assert.equal(lanes.tasks.find((t) => t.id === 'p-3')?.end, at(11, 55, 30));
  assert.equal(lanes.tasks.find((t) => t.id === 'p-4')?.handoffTo, 'p-5');
  assert.equal(lanes.tasks.find((t) => t.id === 'p-5')?.start, at(11, 56));
  assert.equal(lanes.tasks.find((t) => t.id === 'p-5')?.end, at(11, 58));
});

test('deriveSwarmLanes builds red [stall] blocks until next post or now and excludes them from counts', () => {
  const members = [
    makeMember({ name: 'coordinator', state: 'waiting' }),
    makeMember({ name: 'api', state: 'waiting' }),
    makeMember({ name: 'parser', state: 'waiting' }),
  ];
  const posts = [
    makePost({ seq: 1, agent: 'api', time: iso(11, 45), text: '[stall] Blocked: merge conflict in connection.ts' }),
    makePost({ seq: 2, agent: 'api', time: iso(11, 52), text: 'Resolved conflict and continued.' }),
    makePost({ seq: 3, agent: 'parser', time: iso(11, 50), text: '[stall] Waiting on fixture schema' }),
  ];
  const lanes = deriveSwarmLanes(makeSnapshot(members, posts), [], at(12, 0));

  const closedStall = lanes.tasks.find((t) => t.id === 'stall-1');
  assert.equal(closedStall?.agentId, 'api');
  assert.equal(closedStall?.status, 'failed');
  assert.equal(closedStall?.title, 'Blocked: merge conflict in connection.ts');
  assert.equal(closedStall?.start, at(11, 45));
  assert.equal(closedStall?.end, at(11, 52));

  const openStall = lanes.tasks.find((t) => t.id === 'stall-3');
  assert.equal(openStall?.agentId, 'parser');
  assert.equal(openStall?.status, 'failed');
  assert.equal(openStall?.title, 'Waiting on fixture schema');
  assert.equal(openStall?.start, at(11, 50));
  assert.equal(openStall?.end, undefined);

  assert.equal(lanes.workingCount, 0);
  assert.equal(lanes.needsYouCount, 0);
});

test('deriveSwarmLanes & deriveSwarmBoardMessages derive Needs you strictly from pending approvals and agree with countSwarmActivity', () => {
  const members = [
    makeMember({ name: 'coordinator', state: 'waiting' }),
    makeMember({ name: 'parser', state: 'working', summary: 'Tidying chunk types' }),
    makeMember({ name: 'verifier', state: 'working', summary: 'Running tests' }),
    makeMember({ name: 'api', state: 'waiting' }),
  ];
  const posts = [
    makePost({ seq: 1, agent: 'verifier', time: iso(11, 57), text: '@you Can I run the integration suite? It opens a local port on 4319.' }),
  ];
  const approvals = [
    {
      memberName: 'verifier',
      sessionId: 'sess-verifier',
      entryId: 'entry-42',
      requestId: 'req-42',
      title: 'Run the integration suite',
      ask: 'pnpm vitest --project acp-integration opens a local port on 4319.',
      requestedAt: at(11, 57, 30),
      approveOptionId: 'allow_once',
      rejectOptionId: 'reject_once',
    },
  ];
  const snapshot = makeSnapshot(members, posts);
  const lanes = deriveSwarmLanes(snapshot, approvals, at(12, 4));

  assert.equal(lanes.workingCount, 1);
  assert.equal(lanes.needsYouCount, 1);
  assert.deepEqual(countSwarmActivity(snapshot, approvals), {
    workingCount: 1,
    needsYouCount: 1,
  });

  const waitingTask = lanes.tasks.find((t) => t.status === 'waiting');
  assert.equal(waitingTask?.agentId, 'verifier');
  assert.equal(waitingTask?.title, 'Run the integration suite');
  assert.equal(waitingTask?.ask, 'pnpm vitest --project acp-integration opens a local port on 4319.');
  assert.equal(waitingTask?.start, at(11, 57, 30));
  assert.equal(waitingTask?.end, undefined);
  assert.equal(lanes.tasks.some((t) => t.agentId === 'verifier' && t.status === 'running'), false);

  const boardPending = deriveSwarmBoardMessages(snapshot, approvals);
  assert.equal(boardPending[0].from, 'verifier');
  assert.equal(boardPending[0].to, 'you');
  assert.equal(boardPending[0].kind, 'question');

  const boardSettled = deriveSwarmBoardMessages(snapshot, []);
  assert.equal(boardSettled[0].from, 'verifier');
  assert.equal(boardSettled[0].to, 'you');
  assert.equal(boardSettled[0].kind, 'ask');
});

test('computeSwarmTimelineSpan returns 12m in panel mode and clamps 10m..2h when maximized', () => {
  assert.equal(computeSwarmTimelineSpan({ startedAt: at(11, 41), now: at(12, 4) }, false), SWARM_PANEL_SPAN_MS);
  assert.equal(computeSwarmTimelineSpan({ startedAt: at(11, 41), now: at(12, 4) }, true), 23 * 60_000);
  assert.equal(computeSwarmTimelineSpan({ startedAt: at(12, 0), now: at(12, 3) }, true), SWARM_MAX_MIN_SPAN_MS);
  assert.equal(computeSwarmTimelineSpan({ startedAt: at(9, 0), now: at(12, 30) }, true), SWARM_MAX_MAX_SPAN_MS);
});


test('Swarm uses a localized approval title without changing the request or its full input', () => {
  const ask = (title, language, extra = {}) => {
    const permission = {
      title, requestId: 'r1', toolKind: 'other', rawInput: 'kettu: terminal_read',
      options: [{ optionId: 'once', kind: 'allow_once' }], ...extra,
    };
    const [approval] = extractSwarmPendingApprovals([{
      memberName: 'worker', sessionId: 'h/s', summary: { pendingRequestCount: 1, updatedAt: 50 },
      requests: [{ kind: 'permission', entryId: 'step', entry: { permission } }],
    }], 'Approval', language);
    assert.equal(approval.requestId, 'r1');
    assert.equal(approval.approveOptionId, 'once');
    return approval;
  };
  const title = 'mcp__kettu__terminal_run';
  for (const [lang, label] of [['en', 'Run in terminal'], ['zh-CN', '终端执行']]) {
    const approval = ask(title, lang);
    assert.equal(approval.title, label);
    assert.equal(approval.ask, 'kettu: terminal_run\nkettu: terminal_read');
    assert.equal(approval.shownAsk, `${label}\nkettu: terminal_read`);
    assert.equal(ask('mcp__github__terminal_run', lang).title, 'github: terminal_run');
    assert.equal(ask('mcp_kettu_terminal_run', lang).title, 'mcp_kettu_terminal_run');
    assert.equal(ask(title, lang, { toolKind: 'think' }).title, title);
    assert.equal(ask(title, lang, { mcpTool: { server: 'other', tool: 'terminal_run' } }).title, 'other: terminal_run');
    const same = ask('terminal_run', lang, {
      titleMessage: { key: 'codex.approval.mcpToolTitle', params: { server: 'kettu', tool: 'terminal_run' } },
      rawInput: 'terminal_run',
    });
    assert.equal(same.shownAsk, `${label}\nterminal_run`);
    // A command equal to the original title still needs its own line after translation.
    const command = ask('terminal_run', lang, {
      toolKind: 'execute', command: 'terminal_run', rawInput: 'terminal_run',
      titleMessage: { key: 'codex.approval.mcpToolTitle', params: { server: 'kettu', tool: 'terminal_run' } },
    });
    assert.equal(command.ask, 'terminal_run');
  }
});

test('a relayed tool in Swarm keeps its original open-only action', () => {
  const permission = { title: 'kettu: terminal_run', toolKind: 'other', requestId: 'r1', options: [] };
  const [approval] = extractSwarmPendingApprovals([{
    memberName: 'worker', sessionId: 'h/s', summary: { pendingRequestCount: 1, updatedAt: 100 },
    requests: [{ entryId: 'e', kind: 'bot_work_request', entry: {
      botWorkRequest: { toolTitle: permission.title, toolKind: 'other', permission },
    } }],
  }], 'Approval', 'en');
  assert.equal(approval.title, 'Run in terminal');
  assert.equal(approval.requestId, null);
  assert.equal(approval.approveOptionId, null);
});

test('Swarm waiting for a request uses the activity detail or its identified tool and offers no answer', () => {
  const wire = new LiveSessions('h', 'Desk');
  const heading = (activity, lang = 'en') => {
    const summary = wire.mapSummary({ id: 's', agentId: 'codex', title: 'Task', permissionCount: 1, updatedAt: 100, activity });
    const [approval] = extractSwarmPendingApprovals([{
      memberName: 'worker', sessionId: 'h/s', summary, requests: [],
    }], 'Approval', lang);
    assert.equal(approval.requestId, null);
    assert.equal(approval.approveOptionId, null);
    assert.equal(approval.rejectOptionId, null);
    return approval.title;
  };
  const call = { title: 'kettu: terminal_run', toolKind: 'other', detail: null };
  assert.equal(heading(call, 'zh-CN'), '终端执行');
  assert.equal(heading({ ...call, detail: '  kettu: terminal_read  ' }), 'kettu: terminal_read');
  assert.equal(heading({ ...call, title: 'mcp__github__terminal_run' }), 'github: terminal_run');
  assert.equal(heading({ ...call, title: 'mcp__kettu__terminal_run, mcp__ops__run' }), 'Run in terminal, ops: run');
  assert.equal(heading({ ...call, title: 'kettu.terminal_read, ops.run' }), 'Read terminal, ops: run');
  assert.equal(heading({ ...call, title: 'mcp_kettu_terminal_read' }), 'mcp_kettu_terminal_read');
  assert.equal(heading({ ...call, toolKind: 'think' }), call.title);
  assert.equal(heading(undefined), 'Approval');
});

test('extractSwarmPendingApprovals blocks one-tap approval on destructive commands and keeps open-session fallback', () => {
  const mkSource = (requestId, command, risk) => ({
    memberName: 'worker-1',
    sessionId: 'h1/s-w1',
    summary: { id: 'h1/s-w1', hostId: 'h1', status: 'awaiting_permission', pendingRequestCount: 1, updatedAt: 100 },
    requests: [{
      id: requestId,
      kind: 'permission',
      entryId: `e-${requestId}`,
      entry: {
        id: `e-${requestId}`,
        kind: 'permission',
        createdAt: 100,
        permission: {
          requestId,
          title: 'Run command',
          toolKind: 'execute',
          rawInput: command,
          ...(risk !== undefined ? { risk } : {}),
          options: [
            { optionId: 'allow-once', label: 'Allow once', kind: 'allow_once' },
            { optionId: 'deny-once', label: 'Deny', kind: 'reject_once' },
          ],
        },
      },
    }],
  });

  const destructive = extractSwarmPendingApprovals([mkSource('r-bad', 'git push --force origin main', 'destructive')], 'Approval', 'en');
  assert.equal(destructive.length, 1);
  assert.equal(destructive[0].approveOptionId, null);
  assert.equal(destructive[0].rejectOptionId, 'deny-once');

  const safe = extractSwarmPendingApprovals([mkSource('r-ok', 'npm test', 'safe')], 'Approval', 'en');
  assert.equal(safe.length, 1);
  assert.equal(safe[0].approveOptionId, 'allow-once');
  assert.equal(safe[0].rejectOptionId, 'deny-once');
});

test('extractSwarmPendingApprovals rejects allow_always fallback, takesNote, diff edits, and plans', () => {
  const mk = (requestId, permPatch) => ({
    memberName: 'worker-1',
    sessionId: 'h1/s-w1',
    summary: { id: 'h1/s-w1', hostId: 'h1', status: 'awaiting_permission', pendingRequestCount: 1, updatedAt: 100 },
    requests: [{
      id: requestId,
      kind: 'permission',
      entryId: `e-${requestId}`,
      entry: {
        id: `e-${requestId}`,
        kind: 'permission',
        createdAt: 100,
        permission: {
          requestId,
          title: 'Run command',
          toolKind: 'execute',
          rawInput: 'npm test',
          options: [
            { optionId: 'allow-once', label: 'Allow once', kind: 'allow_once' },
            { optionId: 'deny-once', label: 'Deny', kind: 'reject_once' },
          ],
          ...permPatch,
        },
      },
    }],
  });

  // Only allow_always -> must NOT fall back to allow_always.
  const alwaysOnly = extractSwarmPendingApprovals([mk('r-always', {
    options: [
      { optionId: 'allow-always', label: 'Always allow', kind: 'allow_always' },
      { optionId: 'deny-once', label: 'Deny', kind: 'reject_once' },
    ],
  })], 'Approval', 'en');
  assert.equal(alwaysOnly[0].approveOptionId, null);

  // allow_once with takesNote -> must NOT approve in one tap.
  const noteOnly = extractSwarmPendingApprovals([mk('r-note', {
    options: [
      { optionId: 'once-note', label: 'Allow with note', kind: 'allow_once', takesNote: true },
      { optionId: 'deny-once', label: 'Deny', kind: 'reject_once' },
    ],
  })], 'Approval', 'en');
  assert.equal(noteOnly[0].approveOptionId, null);

  // Single diff edit -> must open session instead of one-tap approve.
  const singleDiff = extractSwarmPendingApprovals([mk('r-diff', {
    toolKind: 'edit',
    filePath: '/repo/a.ts',
    diff: { path: '/repo/a.ts', patch: '@@ -1 +1 @@\n-a\n+b' },
  })], 'Approval', 'en');
  assert.equal(singleDiff[0].approveOptionId, null);

  // Multi-file diffs edit -> must open session instead of one-tap approve.
  const multiDiff = extractSwarmPendingApprovals([mk('r-diffs', {
    toolKind: 'edit',
    filePath: '/repo/a.ts',
    diffs: [{ path: '/repo/a.ts', patch: '@@ -1 +1 @@\n-a\n+b' }],
  })], 'Approval', 'en');
  assert.equal(multiDiff[0].approveOptionId, null);

  // Plan permission -> must open session instead of one-tap approve.
  const planPerm = extractSwarmPendingApprovals([mk('r-plan', {
    plan: { markdown: '# Plan' },
  })], 'Approval', 'en');
  assert.equal(planPerm[0].approveOptionId, null);
});
