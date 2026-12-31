import test from 'node:test';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import {
  askedAccess,
  batchAllowOnceOption,
  batchDenyOption,
  buildElicitationValues,
  buildHomeGroups,
  canBatchSelectRequest,
  canDrawElicitationForm,
  canSubmitElicitationForm,
  canUndoMcpChange,
  canUndoSettingsChange,
  ConversationRows,
  countInboxFilterCategories,
  countOverviewReady,
  createElicitationDraft,
  diffPlanLines,
  dockOpenRequests,
  extractLastAgentMessage,
  extractPermissionCommand,
  extractPlanSteps,
  extractPlanTitle,
  extractQuestionPrompt,
  formatCountdown,
  formatWaitingDuration,
  inboxFilterMatches,
  inboxNeedCategoryOf,
  isBatchSafePermission,
  replyStandsBelow,
  isDestructivePermission,
  isNewMarketListing,
  isNewMarketVersion,
  isPermissionCancelled,
  isPlanApproval,
  isRiskyPermission,
  isSessionApproval,
  isValidPublisherHandle,
  mcpChangeTurnsOn,
  parsePermissionRisk,
  permissionReasons,
  permissionRiskOf,
  permissionSubject,
  permissionTarget,
  permissionWasAllowed,
  planBuildOptions,
  planDiffStats,
  planFeedbackOption,
  rejectOnceFirst,
  preferredPlanOptionId,
  projectMcpIsWhole,
  projectMcpWaits,
  questionHeaderNote,
  questionStepTitle,
  resolveBatchPermissionTarget,
  resolveOverviewBadge,
  runBatchPermissionResponses,
  splitRecommendedLabel,
  validateElicitationField,
  waitingOpenRequests,
} from '../main/ets/index.ts';
import {
  botHandoffTasks,
  collectWaitingBotWork,
  extractPendingAsk,
  waitingBotWorkCountForBot,
} from '../../../entry/src/main/ets/state/BotHelpers.ts';
import { LiveSessions } from '../../../entry/src/main/ets/state/LiveSessions.ts';
import { buildGlobalNeedItems } from '../../../entry/src/main/ets/state/RequestStore.ts';
import { extractSwarmPendingApprovals } from '../../../entry/src/main/ets/state/SwarmProtocol.ts';

const summary = () => ({
  id: 'session-1',
  agentId: 'claude-code',
  projectPath: '/repo/app',
  title: 'Session',
  status: 'awaiting_permission',
  attention: 'permission',
  updatedAt: 1000,
});

function openEntries(client, entries) {
  const reqs = client.openSession('session-1');
  client.receive({ type: 'response', id: reqs[0].id, result: null });
  return client.receive({
    type: 'response',
    id: reqs[1].id,
    result: { session: summary(), entries, seq: 0 },
  });
}

test('PlanDiff computes LCS line diffs, stats, and extracts plan steps cleanly', () => {
  const prev = '# Plan\n1. Read **files**\n2. Edit `foo.ts`\nDone';
  const curr = '# Plan\n1. Read **files**\n2. Refactor `foo.ts`\n3. Add tests\nDone';
  const lines = diffPlanLines(prev, curr);
  const stats = planDiffStats(lines);
  assert.equal(stats.removed, 1);
  assert.equal(stats.added, 2);
  assert.deepEqual(extractPlanSteps(curr), ['Read files', 'Refactor foo.ts', 'Add tests']);
  assert.deepEqual(extractPlanSteps('- [x] First\n- [ ] Second'), ['First', 'Second']);
});

test('Question helpers split recommended labels and format headers/steps', () => {
  assert.deepEqual(splitRecommendedLabel('SQLite (Recommended)'), { text: 'SQLite', recommended: true });
  assert.deepEqual(splitRecommendedLabel('原生方案（推荐）'), { text: '原生方案', recommended: true });
  assert.deepEqual(splitRecommendedLabel('Postgres'), { text: 'Postgres', recommended: false });
  assert.equal(questionStepTitle({ header: 'Database', prompt: 'Which DB?', multiSelect: false, choices: [] }, 0, false), 'Database');
  assert.equal(questionStepTitle({ prompt: 'Which DB?', multiSelect: false, choices: [] }, 1, true), '问题 2');
  assert.equal(questionHeaderNote({ header: 'Same', prompt: 'Same', multiSelect: false, choices: [] }), undefined);
  assert.equal(questionHeaderNote({ header: 'Scope', prompt: 'Pick a scope', multiSelect: false, choices: [] }), 'Scope');
});

test('Elicitation form draft validates field constraints and encodes integer/number/bool/list values', () => {
  const fields = [
    { key: 'email', title: 'Email', required: true, kind: 'text', format: 'email', defaultText: 'bad' },
    { key: 'port', title: 'Port', required: true, kind: 'number', integer: true, minimum: 1, maximum: 65535, defaultNumber: 8080 },
    { key: 'tls', title: 'TLS', required: false, kind: 'boolean', defaultBoolean: true },
    { key: 'env', title: 'Env', required: true, kind: 'choice', choices: [{ value: 'prod', label: 'Prod' }], defaultChoice: 'prod' },
    { key: 'scopes', title: 'Scopes', required: true, kind: 'choices', minItems: 1, choices: [{ value: 'read', label: 'Read' }], defaultChoices: ['read'] },
  ];
  assert.equal(canDrawElicitationForm(fields), true);
  assert.equal(canDrawElicitationForm([...fields, { key: 'x', title: 'X', required: false, kind: 'unsupported' }]), false);

  const draft = createElicitationDraft(fields);
  assert.equal(validateElicitationField(fields[0], draft), 'invalid_email');
  assert.equal(canSubmitElicitationForm(fields, draft), false);
  draft.texts.email = 'dev@kettu.sh';
  assert.equal(validateElicitationField(fields[0], draft), undefined);
  assert.equal(canSubmitElicitationForm(fields, draft), true);

  const values = buildElicitationValues(fields, draft);
  const client = new LiveSessions('h', 'Desk');
  const req = client.respondWithValues('session-1', 'req-1', values);
  assert.equal(req.method, 'permissions.respond');
  assert.deepEqual(req.params, {
    sessionId: 'session-1',
    requestId: 'req-1',
    values: { email: 'dev@kettu.sh', port: 8080, tls: true, env: 'prod', scopes: ['read'] },
  });
});

test('OpenRequests classifies risky commands, plan modes, inline vs dock, and workflow suggestion suppression', () => {
  assert.equal(isRiskyPermission('execute', 'rm -rf /tmp/build'), true);
  assert.equal(isRiskyPermission('execute', 'git status'), false);
  assert.equal(isRiskyPermission('delete', 'foo.txt'), true);
  assert.equal(formatCountdown(125000, 0), '2:05');

  const planOpts = [
    { optionId: 'auto', label: 'Auto', kind: 'allow_once', tone: 'primary', preferred: true },
    { optionId: 'bypass', label: 'Full access', kind: 'allow_once', tone: 'secondary' },
    { optionId: 'keep', label: 'Keep planning', kind: 'reject_once', tone: 'danger', takesNote: true },
  ];
  assert.deepEqual(planBuildOptions(planOpts).map(o => o.optionId), ['auto']);
  assert.equal(preferredPlanOptionId(planOpts), 'auto');
  assert.equal(planFeedbackOption(planOpts)?.optionId, 'keep');

  assert.equal(
    permissionTarget({ requestId: 'r', sessionId: 's', actionKind: 'edit', title: 'Edit', toolKind: 'edit', filePath: '/repo/app/src/a.ts', summary: '', options: [] }, '/repo/app').text,
    'src/a.ts',
  );
  assert.equal(isValidPublisherHandle('@kettu-dev'), true);
  assert.equal(isValidPublisherHandle('Bad_Handle'), false);
});

test('settled permissions keep the host decision after the options are cleared', () => {
  const client = new LiveSessions('host-1', 'WorkMac');
  const results = [
    { optionId: 'reject-once', kind: 'reject_once' },
    { optionId: 'other', kind: 'reject_always' },
    { optionId: 'allow-once', kind: 'allow_once' },
    { optionId: 'remember', kind: 'allow_always' },
    'cancelled',
    'withdrawn',
  ];
  const { thread } = openEntries(client, results.map((permissionResult, i) => ({
    id: 'tool-' + i, kind: 'tool', title: 'Run tests', toolKind: 'execute',
    status: 'failed', permission: null, permissionResult,
  })));
  const requests = thread.entries.map(entry => entry.permission);
  assert.deepEqual(requests[0].options, []);
  assert.deepEqual(requests.map(permissionWasAllowed), [false, false, true, true, false, false]);
});

test('Codex session and persistent grants stay distinct after settlement', () => {
  const client = new LiveSessions('host-1', 'WorkMac');
  const options = [
    { id: 'allow_once', kind: 'allow_once', name: 'Allow once' },
    { id: 'allow_session', kind: 'allow_always', name: 'Allow for this session' },
    { id: 'allow_always', kind: 'allow_always', name: 'Always allow' },
  ];
  const tool = { kind: 'tool', title: 'Run tests', toolKind: 'execute', status: 'pending' };
  const { thread } = openEntries(client, [
    { ...tool, id: 'pending', permission: { requestId: 'r', options } },
    ...options.map(({ id, kind }) => ({
      ...tool, id, status: 'completed', permission: null, permissionResult: { optionId: id, kind },
    })),
  ]);
  const [pending, ...results] = thread.entries.map(entry => entry.permission);
  assert.deepEqual(pending.options.map(o => isSessionApproval(o.optionId, o.kind)), [false, true, false]);
  assert.deepEqual(results.map(r => isSessionApproval(r.resolvedOptionId, r.resultKind)), [false, true, false]);
  assert.deepEqual(results.map(permissionWasAllowed), [true, true, true]);
  for (const id of ['allow_for_session', 'allow_permissions_session', '__kettu_allow_session__', 'kettu:allow-session']) {
    assert.equal(isSessionApproval(id, 'allow_always'), true);
  }
  assert.equal(isSessionApproval('allow_session', 'reject_once'), false);
  assert.equal(isSessionApproval('__kettu_allow_bot_mcp__', 'allow_always'), false);
});

test('Codex dismissal cancels the request without denying it', () => {
  const options = [
    { id: 'decline', kind: 'reject_once', name: 'Deny, and keep going' },
    { id: 'dismiss', kind: 'reject_once', name: 'Dismiss without answering' },
  ];
  const tool = { kind: 'tool', title: 'Read file', toolKind: 'read' };
  const { thread } = openEntries(new LiveSessions('host-1', 'WorkMac'), [
    { ...tool, id: 'pending', permission: { requestId: 'r', options } },
    ...options.map(({ id, kind }) => ({
      ...tool, id, status: 'failed', permission: null, permissionResult: { optionId: id, kind },
    })),
  ]);
  const [pending, ...results] = thread.entries.map(entry => entry.permission);
  assert.deepEqual(pending.options.map(o => isPermissionCancelled(o.optionId, o.kind)), [false, true]);
  assert.deepEqual(results.map(r => isPermissionCancelled(r.resolvedOptionId, r.resultKind)), [false, true]);
  assert.deepEqual(results.map(permissionWasAllowed), [false, false]);
  assert.equal(isPermissionCancelled(undefined, 'cancelled'), true);
  assert.equal(isPermissionCancelled('dismiss', 'allow_once'), false);
});

test('Claude plan feedback remains a plan after the host clears the request', () => {
  const client = new LiveSessions('host-1', 'WorkMac');
  const tool = { id: 'plan', kind: 'tool', title: 'ExitPlanMode', toolKind: 'other', planVersion: 1 };
  const permission = {
    requestId: 'r', plan: { markdown: 'Run tests' },
    options: [{ id: 'reject', name: 'Keep planning', kind: 'reject_once', note: true }],
  };
  const { thread } = openEntries(client, [{ ...tool, status: 'pending', permission }]);
  assert.equal(isPlanApproval(thread.entries[0].permission), true);
  const changes = {
    status: 'failed', permission: null,
    permissionResult: { optionId: 'reject', name: 'Keep planning', kind: 'reject_once', note: 'Add the offline case.' },
  };
  const update = client.receive({
    type: 'event', event: { type: 'session.patches', batch: {
      sessionId: 'session-1', from: 1, seq: 1, patches: [{ op: 'entry.update', id: tool.id, changes }],
    } },
  });
  const settled = update.thread.entries[0].permission;
  assert.equal(settled.plan, undefined);
  assert.equal(settled.answeredNote, 'Add the offline case.');
  assert.equal(isPlanApproval(settled), true);
  const reopened = openEntries(new LiveSessions('host-1', 'WorkMac'), [
    { ...tool, ...changes },
    { ...tool, ...changes, id: 'ordinary', planVersion: undefined },
  ]);
  assert.deepEqual(reopened.thread.entries.map(e => isPlanApproval(e.permission)), [true, false]);
});

test('only a matching option can establish approval when the result kind is missing', () => {
  const request = {
    resolvedOptionId: 'run',
    options: [{ optionId: 'run', kind: 'allow_once' }, { optionId: 'stop', kind: 'reject_once' }],
  };
  assert.equal(permissionWasAllowed(request), true);
  assert.equal(permissionWasAllowed({ ...request, resultKind: 'answered' }), true);
  assert.equal(permissionWasAllowed({ ...request, resolvedOptionId: 'stop' }), false);
  assert.equal(permissionWasAllowed({ ...request, resolvedOptionId: 'unknown' }), false);
  assert.equal(permissionWasAllowed({ ...request, resultKind: 'reject_once' }), false);
});

test('LiveSessions decodes all 17 in-session approval and interactive request entry types', () => {
  const client = new LiveSessions('host-1', 'WorkMac');
  const wireEntries = [
    // 1. Plan approval tool
    {
      id: 'e-plan', kind: 'tool', title: 'Approve plan', toolKind: 'other', status: 'in_progress', planVersion: 2,
      permission: {
        requestId: 'req-plan',
        plan: { markdown: '1. Step one\n2. Step two', previous: '1. Step one' },
        options: [
          { id: 'auto', name: 'Auto', kind: 'allow_once', preferred: true },
          { id: 'revise', name: 'Keep planning', kind: 'reject_once', note: true },
        ],
      },
    },
    // 2. MCP elicitation form
    {
      id: 'e-form', kind: 'tool', title: 'Form', toolKind: 'other', status: 'in_progress',
      permission: {
        requestId: 'req-form',
        options: [{ id: 'deny', name: 'Decline', kind: 'reject_once' }],
        elicitation: {
          kind: 'form', server: 'linear', message: 'Pick project',
          fields: [{ key: 'team', title: 'Team', type: 'text', required: true }],
        },
      },
    },
    // 3. MCP elicitation URL
    {
      id: 'e-url', kind: 'tool', title: 'Auth', toolKind: 'other', status: 'in_progress',
      permission: {
        requestId: 'req-url',
        options: [{ id: 'open', name: 'Open', kind: 'allow_once' }, { id: 'deny', name: 'Decline', kind: 'reject_once' }],
        elicitation: { kind: 'url', server: 'github', message: 'Sign in', url: 'https://github.com/login' },
      },
    },
    // 4. Device access
    { id: 'e-dev', kind: 'device_access', deviceId: 'sim-1', deviceName: 'iPhone 16', expiresAt: 5000 },
    // 5. Project MCP (whole project settings, calm)
    { id: 'e-pmcp', kind: 'project_mcp', servers: [{ name: 'db', target: 'npx db-mcp' }], files: ['.mcp.json'], items: [{ kind: 'env', target: 'API_URL' }] },
    // 6. Project hooks
    { id: 'e-hooks', kind: 'project_hooks', hooks: [{ event: 'PreToolUse', target: './lint.sh' }] },
    // 7. MCP change (switch, settled + undoable)
    {
      id: 'e-mcpc', kind: 'mcp_change', action: 'switch',
      items: [{ serverId: 's1', title: 'GitHub', target: { kind: 'server' }, from: false, to: true }],
      restore: [{ serverId: 's1' }], expiresAt: 9000,
      outcome: { kind: 'done', undone: false, stale: false },
    },
    // 8. Browser origin
    { id: 'e-site', kind: 'browser_origin', origin: 'https://docs.kettu.sh', expiresAt: 6000 },
    // 9. Computer app
    { id: 'e-app', kind: 'computer_app', appName: 'Simulator', expiresAt: 7000 },
    // 10. Computer setup
    { id: 'e-setup', kind: 'computer_setup', steps: ['enable', 'accessibility'], done: ['enable'] },
    // 11. Project memory write (should group into WorkLine)
    { id: 'e-mem-proj', kind: 'memory', layer: 'project', action: 'remember', title: 'Use strict mode', status: 'written', undo: 'u1' },
    // 12. Global memory proposal (must NOT group into WorkLine)
    {
      id: 'e-mem-glob', kind: 'memory', layer: 'global', action: 'remember', title: 'Prefer concise diffs', status: 'proposed',
      draft: { title: 'Prefer concise diffs', description: 'Code style', body: 'Keep PRs small.' },
    },
    // 13. Control ask & control note
    { id: 'e-ctrl', kind: 'control_ask', surface: 'browser', step: 'sign_in', target: 'github.com', reason: 'Need 2FA login' },
    { id: 'e-cnote', kind: 'control_note', surface: 'browser', event: 'handed_back', durationMs: 4200 },
    // 14. Settings change (waiting + undo check)
    {
      id: 'e-set', kind: 'settings_change', asked: true, expiresAt: 8000,
      items: [{ id: 'theme', place: 'Appearance', name: 'Theme', from: { text: 'Light' }, to: { text: 'Dark' }, section: 'appearance', row: 'theme' }],
    },
    // 15. Surface access
    { id: 'e-surf', kind: 'surface_access', surface: 'terminal', targetId: 't1', targetName: 'zsh', readOnly: true, expiresAt: 8500 },
    // 16. Problem report
    { id: 'e-rep', kind: 'problem_report', title: 'Relay timeout', details: 'Dropped frame on switch', error: 'ETIMEDOUT' },
    // 17. Market publish
    {
      id: 'e-pub', kind: 'market_publish', action: 'publish',
      item: { name: 'My Skill', slug: 'my-skill', kind: 'skill', description: 'Helpful skill' },
      installs: 0, visibility: 'public', adds: [{ label: 'Skills', items: ['my-skill'] }], runs: [],
      folder: '/repo/skill', files: [{ path: 'SKILL.md', size: 1200 }], bytes: 1200,
      publisher: { suggested: 'alice' },
    },
    // 18. Plugin denial
    { id: 'e-pdeny', kind: 'plugin_denial', plugin: 'policy-guard', request: 'rm -rf /', reason: 'Blocked by policy' },
    // 19. GenUI blocking spec card
    {
      id: 'e-genui', kind: 'genui', title: 'Release checklist', mode: 'spec', interaction: 'blocking', status: 'waiting',
      spec: { subtitle: 'Verify before tagging', body: [{ type: 'toggle', bind: 'tests', label: 'Tests green' }], footer: { actions: [{ action: 'ship', label: 'Ship' }] } },
      state: { tests: true },
    },
    // 20. Workflow suggestion tool call
    {
      id: 'e-wftool', kind: 'tool', title: 'suggest_workflow', toolKind: 'other', status: 'completed',
      structured: { suggestion: { id: 'wfs-abcdef234567' } },
    },
  ];

  const update = openEntries(client, wireEntries);
  const entries = update.thread.entries;
  assert.equal(entries.length, wireEntries.length);

  const byId = Object.fromEntries(entries.map(e => [e.id, e]));
  assert.equal(byId['e-plan'].kind, 'permission');
  assert.equal(byId['e-plan'].permission.planVersion, 2);
  assert.equal(byId['e-form'].kind, 'elicitation');
  assert.equal(byId['e-url'].kind, 'elicitation');
  assert.equal(byId['e-dev'].kind, 'device_access');
  assert.equal(byId['e-pmcp'].kind, 'project_mcp');
  assert.equal(projectMcpIsWhole(byId['e-pmcp'].projectMcp), true);
  assert.equal(projectMcpWaits(byId['e-pmcp'].projectMcp), true);
  assert.equal(byId['e-hooks'].kind, 'project_hooks');
  assert.equal(byId['e-mcpc'].kind, 'mcp_change');
  assert.equal(mcpChangeTurnsOn(byId['e-mcpc'].mcpChange), true);
  assert.equal(canUndoMcpChange(byId['e-mcpc'].mcpChange), true);
  assert.equal(byId['e-site'].hostRequest.subjectKind, 'site');
  assert.equal(byId['e-app'].hostRequest.subjectKind, 'app');
  assert.equal(byId['e-setup'].hostRequest.subjectKind, 'computer_setup');
  assert.equal(byId['e-mem-proj'].memoryWrite.layer, 'project');
  assert.equal(byId['e-mem-glob'].memoryWrite.layer, 'global');
  assert.equal(byId['e-ctrl'].controlAsk.step, 'sign_in');
  assert.equal(byId['e-cnote'].controlNote.event, 'handed_back');
  assert.equal(byId['e-set'].settingsChange.asked, true);
  assert.equal(canUndoSettingsChange(byId['e-set'].settingsChange), false);
  assert.equal(byId['e-surf'].surfaceAccess.readOnly, true);
  assert.equal(byId['e-rep'].problemReport.title, 'Relay timeout');
  assert.equal(isNewMarketListing(byId['e-pub'].marketPublish), true);
  assert.equal(isNewMarketVersion(byId['e-pub'].marketPublish), false);
  assert.equal(byId['e-pub'].marketPublish.suggestedPublisher, 'alice');
  assert.equal(byId['e-pdeny'].pluginDenial.plugin, 'policy-guard');
  assert.equal(byId['e-genui'].genUi.interaction, 'blocking');
  assert.equal(byId['e-wftool'].workflowSuggestionId, 'wfs-abcdef234567');

  // ConversationRows groups project memory into WorkLine, but keeps global memory & workflow tool standalone
  const rows = new ConversationRows().build(entries);
  const workRow = rows.find(r => r.work && r.entries.some(e => e.id === 'e-mem-proj'));
  assert.ok(workRow, 'project memory belongs in a WorkLine row');
  assert.ok(rows.find(r => !r.work && r.id === 'e-mem-glob'), 'global memory proposal stands alone');
  assert.ok(rows.find(r => !r.work && r.id === 'e-wftool'), 'workflow suggestion tool stands alone');

  // Workflow suggestion event decoding + OpenRequests dock filtering
  const sugEvt = client.receive({
    type: 'event',
    event: {
      type: 'workflows.suggestion',
      suggestion: {
        id: 'wfs-abcdef234567', sessionId: 'session-1', purpose: 'start',
        source: { kind: 'library', workflowId: 'wf-1' },
        workflow: { name: 'Release', steps: [{ id: 's1', title: 'Test' }] },
        hash: 'h1', approves: true, task: 'Ship v0.2', pace: 'balanced',
        agentId: 'claude-code', tools: [], facts: { runs: 2 }, answer: { kind: 'waiting' }, createdAt: 100,
      },
    },
  });
  assert.equal(sugEvt.workflowSuggestion.id, 'wfs-abcdef234567');
  assert.equal(sugEvt.workflowSuggestion.pace, 'balanced');

  const noPaceEvt = client.receive({
    type: 'event',
    event: {
      type: 'workflows.suggestion',
      suggestion: {
        id: 'wfs-abcdef234568', sessionId: 'session-1', purpose: 'start',
        source: { kind: 'library', workflowId: 'wf-1' },
        workflow: { name: 'Release', steps: [{ id: 's1', title: 'Test' }] },
        hash: 'h1', approves: true, task: 'Ship v0.2',
        agentId: 'claude-code', tools: [], facts: { runs: 2 }, answer: { kind: 'waiting' }, createdAt: 101,
      },
    },
  });
  assert.equal(noPaceEvt.workflowSuggestion.pace, undefined);

  const allWaiting = waitingOpenRequests(entries, [sugEvt.workflowSuggestion]);
  const dockList = dockOpenRequests(entries, [sugEvt.workflowSuggestion]);
  // e-form (form elicitation) and e-genui are answeredInline, so they stay out of dockList
  assert.ok(allWaiting.some(r => r.entryId === 'e-form'));
  assert.ok(allWaiting.some(r => r.entryId === 'e-genui'));
  assert.equal(dockList.some(r => r.entryId === 'e-form'), false);
  assert.equal(dockList.some(r => r.entryId === 'e-genui'), false);
  // e-url (url elicitation), e-plan, e-dev, e-pmcp (calm), e-hooks, e-site, e-app, e-setup, e-mem-glob, e-ctrl, e-set, e-surf, e-rep, e-pub, and workflow suggestion are in dockList
  assert.ok(dockList.some(r => r.entryId === 'e-url'));
  assert.ok(dockList.some(r => r.entryId === 'e-plan'));
  assert.equal(dockList.find(r => r.entryId === 'e-pmcp')?.calm, true);
  assert.ok(dockList.some(r => r.kind === 'suggestion' && r.id === 'wfs-abcdef234567'));
  // A user message after the workflow suggestion removes the suggestion from waitingOpenRequests
  const afterUser = waitingOpenRequests([...entries, { id: 'u-after', kind: 'user', createdAt: 2000, text: 'Actually skip' }], [sugEvt.workflowSuggestion]);
  assert.equal(afterUser.some(r => r.kind === 'suggestion'), false);
});

test('LiveSessions builds exact iOS RPC payloads for all request actions', () => {
  const client = new LiveSessions('host-1', 'Desk');
  assert.deepEqual(client.answerDeviceAccess('s1', 'e1', 'session').params, { sessionId: 's1', entryId: 'e1', decision: 'session' });
  assert.equal(client.revokeDeviceAccess('s1', 'd1').method, 'devices.revokeAccess');
  assert.deepEqual(client.answerProjectMcp('s1', 'e2', 'all').params, { sessionId: 's1', entryId: 'e2', decision: 'all' });
  assert.deepEqual(client.answerProjectHooks('s1', 'e3', 'skip').params, { sessionId: 's1', entryId: 'e3', decision: 'skip' });
  assert.equal(client.answerMcpChange('s1', 'e4', 'confirm').method, 'market.answerMcpChange');
  assert.equal(client.undoMcpChange('s1', 'e4').method, 'market.undoMcpChange');
  assert.deepEqual(client.answerMemory('s1', 'e5', true).params, { sessionId: 's1', entryId: 'e5', decision: 'remember' });
  assert.deepEqual(client.answerMemory('s1', 'e5', false).params, { sessionId: 's1', entryId: 'e5', decision: 'skip' });
  assert.equal(client.undoMemory('s1', 'e5').method, 'sessions.undoMemory');
  assert.deepEqual(client.answerControlAsk('s1', 'e6', 'done').params, { sessionId: 's1', entryId: 'e6', outcome: 'done' });
  assert.equal(client.answerComputerApp('s1', 'e7', 'always').method, 'computer.answerApp');
  assert.equal(client.declineComputerSetup('s1', 'e8').method, 'computer.declineSetup');
  assert.equal(client.answerBrowserOrigin('s1', 'e9', 'project').method, 'browser.answerOrigin');
  assert.equal(client.answerSettingsChange('s1', 'e10', 'change').method, 'settings.answerChange');
  assert.equal(client.undoSettingsChange('s1', 'e10').method, 'settings.undoChange');
  assert.equal(client.answerSurfaceAccess('s1', 'e11', 'allow').method, 'surfaces.answerAccess');
  assert.equal(client.revokeTerminalAccess('s1', 't1').method, 'terminals.revokeAccess');
  assert.deepEqual(client.answerReport('s1', 'e12', { kind: 'sent', reportId: 'r-9' }).params, {
    sessionId: 's1', entryId: 'e12', outcome: { kind: 'sent', reportId: 'r-9' },
  });
  assert.deepEqual(client.answerPublish('s1', 'e13', 'confirm', 'unlisted', 'v1.1 notes', 'alice').params, {
    sessionId: 's1', entryId: 'e13', decision: 'confirm', visibility: 'unlisted', notes: 'v1.1 notes', handle: 'alice',
    locale: 'en',
  });
  assert.deepEqual(client.answerPublish('s1', 'e13', 'later', 'public', 'ignored', 'ignored').params, {
    sessionId: 's1', entryId: 'e13', decision: 'later', locale: 'en',
  });
  assert.equal(client.listWorkflowSuggestions('s1').method, 'workflows.suggestions');
  assert.deepEqual(client.answerWorkflowSuggestion('wfs-1', 'start', 'claude-code', { model: 'sonnet' }).params, {
    id: 'wfs-1', answer: 'start', agentId: 'claude-code', options: { model: 'sonnet' },
  });
  assert.equal(client.genUiSaveState('s1', 'g1', { a: 1 }).method, 'genui.saveState');
  assert.equal(client.genUiSubmit('s1', 'g1', 'ship', { a: 1 }, 'Ship', 'Ready').method, 'genui.submit');
  assert.equal(client.genUiDismiss('s1', 'g1').method, 'genui.dismiss');
  assert.equal(client.genUiPromote('s1', 'g1').method, 'genui.promote');
});

test('Permission risk decoding prefers host risk over legacy risky and local heuristic, and never invents destructive', () => {
  assert.equal(parsePermissionRisk('safe'), 'safe');
  assert.equal(parsePermissionRisk('risky'), 'risky');
  assert.equal(parsePermissionRisk('destructive'), 'destructive');
  assert.equal(parsePermissionRisk('unknown'), undefined);

  const client = new LiveSessions('host-1', 'WorkMac');
  const req = client.sessionRequests('session-1');
  const res = client.receive({
    type: 'response',
    id: req.id,
    result: {
      askedAt: { 'e-dest': 5000, 'e-safe': 4000, 'e-old-risky': 3000, 'e-old-cmd': 2000 },
      entries: [
        {
          id: 'e-dest', kind: 'tool', title: 'Run command', toolKind: 'execute', status: 'pending',
          rawInput: JSON.stringify({ command: 'git worktree remove --force ../wt' }),
          permission: {
            requestId: 'r-dest', risk: 'destructive', risky: true, reason: 'Removes worktree directory',
            options: [
              { id: 'allow', name: 'Allow once', kind: 'allow_once' },
              { id: 'always', name: 'Always allow', kind: 'allow_always' },
              { id: 'deny', name: 'Deny', kind: 'reject_once' },
            ],
          },
        },
        {
          id: 'e-safe', kind: 'tool', title: 'Run command', toolKind: 'execute', status: 'pending',
          rawInput: JSON.stringify({ command: 'rm -rf ./tmp-safe' }),
          permission: {
            requestId: 'r-safe', risk: 'safe', risky: true,
            options: [
              { id: 'allow', name: 'Allow once', kind: 'allow_once' },
              { id: 'deny', name: 'Deny', kind: 'reject_once' },
            ],
          },
        },
        {
          id: 'e-old-risky', kind: 'tool', title: 'Edit file', toolKind: 'edit', status: 'pending',
          locations: [{ path: '/repo/app/.env' }],
          permission: {
            requestId: 'r-old-risky', risky: true,
            options: [
              { id: 'allow', name: 'Allow once', kind: 'allow_once' },
              { id: 'deny', name: 'Deny', kind: 'reject_once' },
            ],
          },
        },
        {
          id: 'e-old-cmd', kind: 'tool', title: 'Run command', toolKind: 'execute', status: 'pending',
          rawInput: JSON.stringify({ command: 'rm -rf /tmp/build' }),
          permission: {
            requestId: 'r-old-cmd',
            options: [
              { id: 'allow', name: 'Allow once', kind: 'allow_once' },
              { id: 'deny', name: 'Deny', kind: 'reject_once' },
            ],
          },
        },
      ],
      suggestions: [],
    },
  });

  const byId = Object.fromEntries(res.sessionRequests.entries.map(e => [e.id, e]));
  // Host risk='destructive'
  assert.equal(byId['e-dest'].permission.risk, 'destructive');
  assert.equal(byId['e-dest'].permission.reason, 'Removes worktree directory');
  assert.equal(permissionRiskOf(byId['e-dest'].permission), 'destructive');
  assert.equal(isDestructivePermission(byId['e-dest'].permission), true);

  // Host risk='safe' overrides legacy risky=true and local rm -rf heuristic
  assert.equal(byId['e-safe'].permission.risk, 'safe');
  assert.equal(permissionRiskOf(byId['e-safe'].permission), 'safe');
  assert.equal(isDestructivePermission(byId['e-safe'].permission), false);

  // Older host without risk: legacy risky=true marks risky, never destructive
  assert.equal(byId['e-old-risky'].permission.risk, undefined);
  assert.equal(byId['e-old-risky'].permission.risky, true);
  assert.equal(permissionRiskOf(byId['e-old-risky'].permission), 'risky');
  assert.equal(isDestructivePermission(byId['e-old-risky'].permission), false);

  // Older host without risk or risky: local heuristic marks risky, never destructive
  assert.equal(permissionRiskOf(byId['e-old-cmd'].permission), 'risky');
  assert.equal(isDestructivePermission(byId['e-old-cmd'].permission), false);
});

const forcePush = 'git push --force';
/** Claude Code names a command with the command itself, and describes it in its own words. */
const bash = {
  kind: 'tool', id: 'e1', createdAt: 1, title: forcePush, toolKind: 'execute', status: 'pending', content: [],
  locations: [], rawInput: forcePush, description: 'Publish the branch',
  permission: {
    requestId: 'r1',
    options: [
      { id: 'allow', name: 'Allow once', kind: 'allow_once' },
      { id: 'deny', name: 'Deny', kind: 'reject_once' },
    ],
  },
};
const threadOf = entry => {
  const client = new LiveSessions('host-1', 'WorkMac');
  const [watch, open] = client.openSession('s1');
  client.receive({ type: 'response', id: watch.id, result: null });
  const session = {
    id: 's1', agentId: 'claude-code', projectPath: '/repo', status: 'ready', queue: [], queuePaused: false, config: [],
  };
  return client.receive({ type: 'response', id: open.id, result: { session, entries: [entry], seq: 1, older: null } }).thread;
};

test('An approval shows the command it would run, and what the agent says of it as a reason', () => {
  const asked = change => threadOf({ ...bash, ...change }).entries[0].permission;
  const shows = permission => [permissionSubject(permission, '/repo', 'en'), ...permissionReasons(permission, '/repo')];

  assert.deepEqual(shows(asked({})), [forcePush, 'Publish the branch']);
  assert.equal(extractPermissionCommand(asked({})), forcePush);
  // A computer that sends no risk leaves it to the command, and so whether a batch may allow it.
  assert.equal(permissionRiskOf(asked({})), 'risky');
  // Some agents send the description as a text, too. It asks for no access.
  assert.deepEqual(askedAccess(asked({ content: [{ type: 'markdown', markdown: bash.description }] }), 'en'), []);
  assert.deepEqual(
    shows(asked({ locations: [{ path: '/repo' }], permission: { ...bash.permission, reason: 'Rewrites history' } })),
    [forcePush, 'Rewrites history', 'Publish the branch'],
  );

  // Without a command of its own, a structured tool input keeps its raw input as detail, and a missing command says so.
  const script = JSON.stringify({ script: forcePush, path: 'deploy.sh' });
  const scriptPerm = asked({ rawInput: script, locations: [{ path: '/repo' }] });
  assert.equal(permissionTarget(scriptPerm, '/repo').text, forcePush);
  assert.equal(permissionTarget(scriptPerm, '/repo').detail, script);
  assert.deepEqual(permissionReasons(scriptPerm, '/repo'), ['Publish the branch']);
  assert.equal(permissionTarget(asked({ rawInput: undefined, title: 'Run a command' }), '/repo').missing, true);
  assert.deepEqual(shows(asked({ rawInput: undefined, title: 'Run a command' })), ['Run a command', 'Publish the branch']);

  // An execute step never substitutes the description for its command.
  assert.equal(threadOf({ ...bash, permission: null, status: 'completed' }).entries[0].tool.target, forcePush);
});

test('A command to approve is shown where a Bot or a teammate asks, too', () => {
  const named = { ...bash, title: 'Publish the branch', description: undefined };
  const passedOn = ({ title, ...entry }) => ({
    ...entry, kind: 'bot_work_request', workSessionId: 's2', workSessionTitle: 'Release', toolTitle: title,
    locations: [{ path: '/repo' }], reason: 'The release waits for it',
  });
  assert.equal(permissionSubject(threadOf(passedOn(named)).entries[0].botWorkRequest.permission, '/repo', 'en'), forcePush);

  const asks = entry => {
    const ask = extractPendingAsk('h1', 's1', threadOf(entry));
    return [ask.command ?? permissionTarget(ask.permission).text, ask.headline];
  };
  assert.deepEqual(asks(bash), [forcePush, `Run ${forcePush}`]);
  assert.deepEqual(asks(named), [forcePush, `Run ${forcePush}`]);
  assert.deepEqual(asks(passedOn(bash)), [forcePush, 'The release waits for it']);
  assert.deepEqual(asks(passedOn(named)), [forcePush, 'Publish the branch: The release waits for it']);

  const teammate = entry => {
    const requests = waitingOpenRequests(threadOf(entry).entries);
    const member = { memberName: 'Ada', sessionId: 's1', summary: { pendingRequestCount: 1 }, requests };
    const [{ title, ask }] = extractSwarmPendingApprovals([member], 'Request', 'en');
    return [title, ask];
  };
  assert.deepEqual(teammate(bash), [forcePush, `${forcePush}\nThe agent says: Publish the branch`]);
  assert.deepEqual(
    teammate({ ...named, permission: { ...bash.permission, reason: 'Rewrites history' } }),
    ['Publish the branch', `${forcePush}\nRewrites history`],
  );
});

test('a question a Bot asks in a chat for its work counts once, in that chat', () => {
  const hosts = [{ id: 'h1', name: 'Studio', platform: 'darwin' }];
  const bot = (id, sessionId) => ({
    id, hostId: 'h1', name: id, needsYouCount: 0, chats: [{ id: 'main', kind: 'main', sessionId, archived: false }],
  });
  const [assistant, quotes] = [bot('assistant', 'chat'), bot('quotes', 'own-chat')];
  const session = (id, origin, botId, pendingRequestCount = 1) => ({
    id: `h1/${id}`, hostId: 'h1', title: id, origin, bot: { botId }, agentId: 'codex', pendingRequestCount,
    phase: pendingRequestCount > 0 ? 'needs_you' : 'idle', updatedAt: 1,
  });
  const chat = session('chat', 'bot_main', 'assistant');
  const work = session('work', 'bot_work', 'quotes');
  const job = {
    id: 'job', hostId: 'h1', botId: 'quotes', sessionId: 'work', targetHostId: null, targetHostName: '',
    projectName: '', title: 'Quote', source: { kind: 'handoff' }, status: 'waiting_user', updatedAt: 1,
    escalatedSessionId: 'chat', escalatedEntryId: 'card',
  };
  const listed = (botSessions, request, bots = [assistant, quotes]) => buildGlobalNeedItems({
    hosts, hostOnline: () => true, sessions: [], subSessions: [], tasks: [], taskSessions: [], bots,
    botRequests: [request], botSessions, pendingAsks: {},
  }).map(item => item.id);

  assert.deepEqual(listed([chat, work], job), ['h1/chat']);
  const own = { ...job, source: { kind: 'app' }, escalatedSessionId: 'own-chat' };
  assert.deepEqual(listed([session('own-chat', 'bot_main', 'quotes'), work], own), ['h1/own-chat']);

  // Listed by itself once no chat shows the question.
  assert.deepEqual(listed([session('chat', 'bot_main', 'assistant', 0), work], job), ['h1/work']);
  assistant.chats[0].archived = true;
  // An archived chat stays hidden, and cannot suppress the pending work it used to show.
  assert.deepEqual(listed([chat, work], job), ['h1/work']);
  assistant.chats[0].archived = false;
  const interrupted = { ...job, escalatedSessionId: undefined, escalatedEntryId: undefined };
  assert.deepEqual(listed([chat, session('work', 'bot_work', 'quotes', 0)], interrupted), ['h1/chat', 'h1/work']);

  // A Bot counts and lists its own work, but for what another Bot's chat asks.
  const bots = [assistant, quotes];
  const ofQuotes = (request, shown = [quotes]) => [
    waitingBotWorkCountForBot('quotes', [chat, work], bots, [request]),
    collectWaitingBotWork(shown, [request], [chat, work], hosts, bots).length,
  ];
  assert.deepEqual(ofQuotes(job), [0, 0]);
  assert.deepEqual(ofQuotes(own), [1, 1]);
  assert.deepEqual(ofQuotes(job, bots), [0, 1]);
});

test('jobs a Bot handed out are listed where they stand', () => {
  const midnight = new Date(2026, 11, 23).getTime();
  const job = (id, more = {}) => ({ id, fromBotId: 'assistant', toBotId: 'quotes', status: 'running', ...more });
  const assistant = {
    id: 'assistant',
    hostId: 'h1',
    handoffs: [
      job('asks'), job('works'), job('queued'), job('away'),
      job('done', { status: 'completed', endedAt: midnight }),
      job('before', { status: 'completed', endedAt: midnight - 1 }),
      job('own', { toBotId: 'assistant' }), job('moved', { reassignedTo: { kind: 'bot', botId: 'qa' } }),
    ],
  };
  const requests = Object.entries({
    asks: 'waiting_user', works: 'running', queued: 'queued', away: 'waiting_host', own: 'running', moved: 'running',
  }).map(([handoffId, status]) => ({
    id: `req-${handoffId}`, hostId: 'h1', botId: 'quotes', source: { kind: 'handoff', handoffId }, status, updatedAt: 1,
  }));

  const listed = botHandoffTasks(assistant, requests, midnight + 1000);
  assert.deepEqual(Object.fromEntries(Object.entries(listed).map(([group, jobs]) => [group, jobs.map(j => j.id)])), {
    needsYou: ['asks'], running: ['works'], queued: ['queued'], waitingHost: ['away'], todayDone: ['done'],
  });
});

test('Overview Inbox request fan-out, filter counts, titles, last agent message, and badge logic', () => {
  const host = {
    id: 'h1', name: 'Studio', platform: 'darwin', version: '0.1.56',
    connection: 'direct', latencyMs: 5, addresses: [], activeSessions: 1, needsYouCount: 1, pairedAt: 1,
  };
  const waitingSession = {
    id: 'h1/s1', hostId: 'h1', hostName: 'Studio', projectPath: '/repo/app', projectName: 'app',
    title: 'Fix relay tests', agentId: 'codex', agentName: 'Codex', model: '', effort: 'medium',
    permissionMode: 'default', phase: 'needs_you', status: 'awaiting_permission', attention: 'permission',
    unread: false, pendingRequestCount: 3, contextPercent: 0, updatedAt: 1000,
  };
  const readySession = {
    id: 'h1/s2', hostId: 'h1', hostName: 'Studio', projectPath: '/repo/app', projectName: 'app',
    title: 'Refactor parser', agentId: 'claude-code', agentName: 'Claude Code', model: '', effort: 'medium',
    permissionMode: 'default', phase: 'idle', status: 'ready', attention: 'unread',
    unread: true, pendingRequestCount: 0, contextPercent: 0, updatedAt: 900,
  };

  const permEntry = {
    id: 'e-p1', kind: 'permission', createdAt: 1010,
    permission: {
      requestId: 'r-p1', sessionId: 's1', actionKind: 'execute', toolKind: 'execute',
      title: 'Run command', command: 'pnpm vitest run\n  src/main/relay', risk: 'safe', summary: '',
      options: [
        { optionId: 'yes', label: 'Allow once', kind: 'allow_once', tone: 'primary' },
        { optionId: 'no', label: 'Deny', kind: 'reject_once', tone: 'danger' },
      ],
    },
  };
  const qEntry = {
    id: 'e-q1', kind: 'question', createdAt: 1020,
    question: {
      requestId: 'r-q1', sessionId: 's1', prompt: 'Which database should we target?',
      multiSelect: false, choices: [], selectedIds: [], submitted: false,
    },
  };
  const planEntry = {
    id: 'e-plan1', kind: 'permission', createdAt: 1030,
    permission: {
      requestId: 'r-plan1', sessionId: 's1', actionKind: 'review', toolKind: 'other',
      title: 'Approve plan', summary: '',
      plan: { markdown: '# Migrate inbox rows\n\n1. Fan out requests\n2. Add batch actions' },
      options: [
        { optionId: 'build', label: 'Auto', kind: 'allow_once', tone: 'primary', preferred: true },
        { optionId: 'revise', label: 'Keep planning', kind: 'reject_once', tone: 'danger', takesNote: true },
      ],
    },
  };

  const openReqs = waitingOpenRequests([permEntry, qEntry, planEntry]);
  assert.equal(openReqs.length, 3);

  const fanned = buildGlobalNeedItems({
    hosts: [host],
    hostOnline: () => true,
    sessions: [waitingSession, readySession],
    subSessions: [],
    tasks: [],
    taskSessions: [],
    bots: [],
    botRequests: [],
    botSessions: [],
    pendingAsks: {
      'h1/s1': {
        requests: openReqs,
        askedAt: 5000,
        askedAtByEntry: { 'e-p1': 3000, 'e-q1': 4000, 'e-plan1': 5000 },
        answeredHere: false,
        loading: false,
        readKey: 'k1',
      },
    },
  });

  // One session with 3 waiting requests expands into 3 distinct Inbox rows ordered newest ask first.
  assert.equal(fanned.length, 3);
  assert.deepEqual(fanned.map(i => i.request?.kind), ['plan', 'questions', 'permission']);
  assert.deepEqual(fanned.map(i => i.askedAt), [5000, 4000, 3000]);

  // Optimistically answering one request removes only that row.
  const afterOne = buildGlobalNeedItems({
    hosts: [host],
    hostOnline: () => true,
    sessions: [waitingSession],
    subSessions: [],
    tasks: [],
    taskSessions: [],
    bots: [],
    botRequests: [],
    botSessions: [],
    pendingAsks: {
      'h1/s1': {
        requests: openReqs,
        askedAt: 5000,
        askedAtByEntry: { 'e-p1': 3000, 'e-q1': 4000, 'e-plan1': 5000 },
        answeredHere: false,
        answeredRequestIds: ['e-q1'],
        loading: false,
        readKey: 'k1',
      },
    },
  });
  assert.equal(afterOne.length, 2);
  assert.deepEqual(afterOne.map(i => i.request?.kind), ['plan', 'permission']);

  // Filter categories, counts, and titles.
  const cats = fanned.map(i => inboxNeedCategoryOf(i.request, i.session?.needsYouReason));
  assert.deepEqual(countInboxFilterCategories(cats), { all: 3, permissions: 1, questions: 1, plans: 1 });
  assert.equal(inboxFilterMatches('permissions', 'all'), true);
  assert.equal(inboxFilterMatches('questions', 'permissions'), false);
  assert.equal(extractPermissionCommand(permEntry.permission), '2 lines · pnpm vitest run ⏎ src/main/relay');
  assert.equal(extractQuestionPrompt(qEntry), 'Which database should we target?');
  assert.equal(extractPlanTitle(planEntry.permission.plan.markdown, 'Fallback'), 'Migrate inbox rows');
  assert.equal(formatWaitingDuration(1000, 1000 + 45_000, false), 'now');
  assert.equal(formatWaitingDuration(1000, 1000 + 5 * 60_000, false), '5m');
  assert.equal(formatWaitingDuration(1000, 1000 + 2 * 3600_000, true), '2 小时');

  // "It just said" prefers latest thread assistant message and falls back to session outputs reply.
  assert.equal(
    extractLastAgentMessage(
      [{ id: 'a1', kind: 'assistant', createdAt: 1, text: 'I will run the relay suite now.' }],
      'Older output reply',
    ),
    'I will run the relay suite now.',
  );
  assert.equal(extractLastAgentMessage([], 'Checking test failures in relay.'), 'Checking test failures in relay.');
  assert.equal(extractLastAgentMessage([], ''), '');

  // Overview orange badge strictly counts blocking items only (99+ cap); ready/non-blocking never show a badge.
  const groups = buildHomeGroups([waitingSession, readySession], [], [], null);
  const readyCount = countOverviewReady(groups.needsYou.concat(groups.running).concat(groups.recent));
  assert.equal(readyCount, 1);
  assert.deepEqual(resolveOverviewBadge(fanned.length, readyCount), { kind: 'waiting', count: 3, label: '3' });
  assert.deepEqual(resolveOverviewBadge(120, readyCount), { kind: 'waiting', count: 120, label: '99+' });
  assert.deepEqual(resolveOverviewBadge(0, readyCount), { kind: 'none', count: 0, label: '' });
  assert.deepEqual(resolveOverviewBadge(0, 105), { kind: 'none', count: 0, label: '' });
  assert.deepEqual(resolveOverviewBadge(0, 0), { kind: 'none', count: 0, label: '' });
});

test('Batch eligibility selects only unflagged safe permissions and executes once-verified batches preserving failures', async () => {
  const mkPermReq = (id, overrides = {}) => waitingOpenRequests([{
    id, kind: 'permission', createdAt: 100,
    permission: {
      requestId: `req-${id}`, sessionId: 's1', actionKind: 'execute', toolKind: 'execute',
      title: 'Run', command: 'git status', summary: '',
      options: [
        { optionId: `allow-${id}`, label: 'Allow once', kind: 'allow_once', tone: 'primary' },
        { optionId: `deny-${id}`, label: 'Deny', kind: 'reject_once', tone: 'danger' },
      ],
      ...overrides,
    },
  }])[0];

  const safeNew = mkPermReq('p-safe', { risk: 'safe' });
  const safeOld = mkPermReq('p-old-safe', { command: 'pnpm test' });
  const riskyHost = mkPermReq('p-risky', { risk: 'risky' });
  const destructiveHost = mkPermReq('p-dest', { risk: 'destructive' });
  const legacyRisky = mkPermReq('p-leg-risky', { risky: true });
  const localRisky = mkPermReq('p-loc-risky', { command: 'rm -rf dist' });
  const questionReq = waitingOpenRequests([{
    id: 'q1', kind: 'question', createdAt: 100,
    question: { requestId: 'rq1', sessionId: 's1', prompt: 'Pick one', multiSelect: false, choices: [], selectedIds: [], submitted: false },
  }])[0];

  assert.equal(isBatchSafePermission(safeNew), true);
  assert.equal(isBatchSafePermission(safeOld), true);
  assert.equal(isBatchSafePermission(riskyHost), false);
  assert.equal(isBatchSafePermission(destructiveHost), false);
  assert.equal(isBatchSafePermission(legacyRisky), false);
  assert.equal(isBatchSafePermission(localRisky), false);
  assert.equal(isBatchSafePermission(questionReq), false);
  assert.equal(canBatchSelectRequest(safeNew, false), false);
  assert.equal(canBatchSelectRequest(safeNew, true), true);
  assert.equal(batchAllowOnceOption(safeNew.entry.permission)?.optionId, 'allow-p-safe');
  assert.equal(batchDenyOption(safeNew.entry.permission)?.optionId, 'deny-p-safe');

  const t1 = resolveBatchPermissionTarget('h1/s1::p-safe', 'h1/s1', safeNew, true, 'allow_once');
  const t2 = resolveBatchPermissionTarget('h1/s2::p-old-safe', 'h1/s2', safeOld, true, 'allow_once');
  assert.ok(t1 && t2);
  assert.equal(resolveBatchPermissionTarget('h1/s1::p-dest', 'h1/s1', destructiveHost, true, 'allow_once'), undefined);

  // Cancelled biometric gate blocks the entire allow_once batch.
  let verifyCalls = 0;
  const sent = [];
  const blocked = await runBatchPermissionResponses(
    [t1, t2],
    'allow_once',
    async (sid, rid, oid) => { sent.push([sid, rid, oid]); return undefined; },
    async () => { verifyCalls++; return false; },
  );
  assert.equal(blocked.verified, false);
  assert.equal(verifyCalls, 1);
  assert.equal(sent.length, 0);

  // One biometric check covers the whole batch; failed item stays with its error reason.
  verifyCalls = 0;
  const partial = await runBatchPermissionResponses(
    [t1, t2],
    'allow_once',
    async (sid, rid, oid) => {
      sent.push([sid, rid, oid]);
      return rid === 'req-p-old-safe' ? 'Session disconnected' : undefined;
    },
    async () => { verifyCalls++; return true; },
  );
  assert.equal(partial.verified, true);
  assert.equal(verifyCalls, 1);
  assert.deepEqual(sent, [
    ['h1/s1', 'req-p-safe', 'allow-p-safe'],
    ['h1/s2', 'req-p-old-safe', 'allow-p-old-safe'],
  ]);
  assert.deepEqual(partial.succeededIds, ['h1/s1::p-safe']);
  assert.deepEqual(partial.failures, { 'h1/s2::p-old-safe': 'Session disconnected' });

  // Deny batch skips verifyOnce and sends each card's Deny option.
  verifyCalls = 0;
  const denySent = [];
  const d1 = resolveBatchPermissionTarget('h1/s1::p-safe', 'h1/s1', safeNew, true, 'deny');
  const denyOutcome = await runBatchPermissionResponses(
    [d1],
    'deny',
    async (sid, rid, oid) => { denySent.push([sid, rid, oid]); return undefined; },
    async () => { verifyCalls++; return true; },
  );
  assert.equal(verifyCalls, 0);
  assert.deepEqual(denySent, [['h1/s1', 'req-p-safe', 'deny-p-safe']]);
  assert.deepEqual(denyOutcome.succeededIds, ['h1/s1::p-safe']);
});

test('a question that ended without an answer says why, and offers nothing to pick', () => {
  const options = [{ label: 'Staging', description: '' }, { label: 'Production', description: '' }];
  const asked = {
    id: 'ask-1', kind: 'tool', toolKind: 'other', title: 'Question', status: 'in_progress',
    question: '\n  Where should this go?  \nIt restarts the service.',
    permission: { requestId: 'req-1', questions: [{ question: 'Where should this go?', options }], options: [] },
    permissionResult: null,
  };
  const ended = (questionEnd, permissionResult) =>
    ({ ...asked, status: 'cancelled', permission: null, permissionResult, questionEnd });
  const client = new LiveSessions('h1', 'Mac');
  let seq = 0;
  const change = (changes) => {
    seq += 1;
    return client.receive({ type: 'event', event: { type: 'session.patches', batch: {
      sessionId: 'session-1', seq, patches: [{ op: 'entry.update', id: 'ask-1', changes }],
    } } }).thread.entries[0];
  };

  const open = openEntries(client, [asked]).thread.entries[0];
  assert.equal(open.question.submitted, false);
  assert.equal(waitingOpenRequests([open]).length, 1);

  for (const [reason, result] of [['cancelled', 'cancelled'], ['interrupted', 'withdrawn'], ['replaced', 'withdrawn']]) {
    // As the change arrives, and from the stored entry when the session is opened.
    const live = change({ permission: null, permissionResult: result, questionEnd: reason });
    const stored = openEntries(new LiveSessions('h1', 'Mac'), [ended(reason, result)]).thread.entries[0];
    for (const entry of [live, stored]) {
      assert.equal(entry.kind, 'question');
      assert.equal(entry.question.questionEnd, reason);
      assert.equal(entry.question.prompt, 'Where should this go?');
      assert.equal(entry.question.submitted, true);
      assert.deepEqual(entry.question.choices, []);
      assert.equal(waitingOpenRequests([entry]).length, 0);
    }
  }

  // Asked again, it is open as before.
  const again = change({ permission: asked.permission, permissionResult: null, questionEnd: null });
  assert.equal(again.question.submitted, false);
  assert.equal(again.question.questionEnd, undefined);
  assert.equal(again.question.choices.length, 2);

  // An answer never carries a reason, and one this app does not know changes nothing.
  const questions = [{ question: 'Where should this go?', answered: true, answer: 'Staging' }];
  const answered = change({ permission: null, permissionResult: { kind: 'answered', questions }, questionEnd: null });
  assert.equal(answered.question.questionEnd, undefined);
  assert.equal(answered.question.answeredQuestions[0].answer, 'Staging');
  const read = (entry) => openEntries(new LiveSessions('h1', 'Mac'), [entry]).thread.entries[0];
  const { questionEnd: _absent, ...without } = ended(null, 'withdrawn');
  assert.deepEqual(read(ended('melted', 'withdrawn')), read(without));
  assert.deepEqual(read(ended(null, 'withdrawn')), read(without));
});

test('a line that wraps in large text gets the room of the button beside it', () => {
  assert.equal(replyStandsBelow(1, false, true, 6), true);
  assert.equal(replyStandsBelow(1, false, true, 2), false);
  // A line that is cut needs no more room, and with a pager or a countdown the button never stands there.
  assert.equal(replyStandsBelow(1, false, false, 6), false);
  assert.deepEqual([replyStandsBelow(2, false, false, 2), replyStandsBelow(1, true, false, 2)], [true, true]);
  const dock = readFileSync(new URL('../../../entry/src/main/ets/components/RequestDock.ets', import.meta.url), 'utf8');
  assert.equal(dock.split('this.replyBelow()').length - 1, 2);
});

test('rejecting once comes before rejecting for good, whatever order the agent sends', () => {
  const option = (kind) => ({ optionId: kind, label: kind, kind, tone: 'secondary' });
  const ordered = (...kinds) => rejectOnceFirst(kinds.map(option)).map((opt) => opt.kind);
  assert.deepEqual(ordered('reject_always', 'allow_always', 'reject_once', 'allow_once'),
    ['reject_once', 'allow_always', 'reject_always', 'allow_once']);
  assert.deepEqual(ordered('allow_once', 'reject_once', 'reject_always'), ['allow_once', 'reject_once', 'reject_always']);
  assert.deepEqual(ordered('reject_always', 'allow_once'), ['reject_always', 'allow_once']);
});
