import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import test from 'node:test';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';

const ETS_ROOT = new URL('../main/ets/', import.meta.url).pathname;
const readEts = (rel) => readFileSync(join(ETS_ROOT, rel), 'utf8');

function walkEts(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) out.push(...walkEts(full));
    else if (name.endsWith('.ets')) out.push(full);
  }
  return out;
}

/** Extracts a balanced brace block starting from the first `{` at or after `startIdx`. */
function extractBraceBlock(source, startIdx) {
  const open = source.indexOf('{', startIdx);
  assert.ok(open >= 0, 'opening brace found');
  let depth = 0;
  let inSingle = false;
  let inDouble = false;
  let inTemplate = false;
  let inLineComment = false;
  let inBlockComment = false;
  for (let i = open; i < source.length; i++) {
    const ch = source[i];
    const next = source[i + 1] ?? '';
    if (inLineComment) {
      if (ch === '\n') inLineComment = false;
      continue;
    }
    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false;
        i += 1;
      }
      continue;
    }
    if (inSingle) {
      if (ch === '\\') i += 1;
      else if (ch === "'") inSingle = false;
      continue;
    }
    if (inDouble) {
      if (ch === '\\') i += 1;
      else if (ch === '"') inDouble = false;
      continue;
    }
    if (inTemplate) {
      if (ch === '\\') i += 1;
      else if (ch === '`') inTemplate = false;
      continue;
    }
    if (ch === '/' && next === '/') {
      inLineComment = true;
      i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      inBlockComment = true;
      i += 1;
      continue;
    }
    if (ch === "'") { inSingle = true; continue; }
    if (ch === '"') { inDouble = true; continue; }
    if (ch === '`') { inTemplate = true; continue; }
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(open, i + 1);
    }
  }
  throw new Error('unbalanced braces');
}

test('threadEntryAwaitsApproval covers every OpenRequestKind and non-blocking / fallback approval entries', () => {
  assert.equal(typeof kit.threadEntryAwaitsApproval, 'function');

  // Verify every OpenRequestKind declared in OpenRequests.ts is accounted for below.
  const openReqSrc = readFileSync(new URL('../../../yuyu_kit/src/main/ets/model/OpenRequests.ts', import.meta.url), 'utf8');
  const kindMatch = openReqSrc.match(/export type OpenRequestKind =([\s\S]*?);/);
  assert.ok(kindMatch, 'OpenRequestKind union found');
  const declaredKinds = [...kindMatch[1].matchAll(/'([a-z0-9_]+)'/g)].map((m) => m[1]).sort();

  const casesByKind = {
    permission: [
      { id: 'e1', kind: 'permission', permission: { requestId: 'r1', title: 'Run', summary: '', options: [] } },
      { id: 'e1', kind: 'permission', permission: { requestId: 'r1', title: 'Run', summary: '', options: [], resolvedOptionId: 'yes' } },
    ],
    plan: [
      { id: 'e2', kind: 'permission', permission: { requestId: 'r2', title: 'Plan', summary: '', options: [], plan: { markdown: '# P' } } },
      { id: 'e2', kind: 'permission', permission: { requestId: 'r2', title: 'Plan', summary: '', options: [], resolvedOptionId: 'yes', planVersion: 1 } },
    ],
    questions: [
      { id: 'e3', kind: 'question', question: { requestId: 'q1', prompt: 'Pick?', choices: [], multiSelect: false, submitted: false } },
      { id: 'e3', kind: 'question', question: { requestId: 'q1', prompt: 'Pick?', choices: [], multiSelect: false, submitted: true } },
    ],
    mcp_ask: [
      { id: 'e4', kind: 'elicitation', permission: { requestId: 'el1', title: 'Ask', summary: '', options: [], elicitation: { kind: 'form', fields: [] } } },
      { id: 'e4', kind: 'elicitation', permission: { requestId: 'el1', title: 'Ask', summary: '', options: [], resolvedOptionId: 'ok' } },
    ],
    settings: [
      { id: 'e5', kind: 'settings_change', settingsChange: { id: 'sc1', asked: true } },
      { id: 'e5', kind: 'settings_change', settingsChange: { id: 'sc1', asked: true, outcome: { kind: 'applied' } } },
    ],
    surface: [
      { id: 'e6', kind: 'surface_access', surfaceAccess: { id: 'sa1', surface: 'browser_upload' } },
      { id: 'e6', kind: 'surface_access', surfaceAccess: { id: 'sa1', surface: 'browser_upload', decision: 'allow' } },
    ],
    device: [
      { id: 'e7', kind: 'device_access', deviceAccess: { id: 'da1', deviceName: 'Phone' } },
      { id: 'e7', kind: 'device_access', deviceAccess: { id: 'da1', deviceName: 'Phone', decision: 'deny' } },
    ],
    project_mcp: [
      { id: 'e8', kind: 'project_mcp', projectMcp: { id: 'pm1', servers: ['s1'] } },
      { id: 'e8', kind: 'project_mcp', projectMcp: { id: 'pm1', servers: ['s1'], decision: 'allow' } },
    ],
    extension_change: [
      { id: 'e9', kind: 'extension_change', extensionChange: { id: 'ec1', status: 'waiting', expiresAt: 0 } },
      { id: 'e9', kind: 'extension_change', extensionChange: { id: 'ec1', status: 'settled', outcome: { kind: 'declined' }, expiresAt: 0 } },
    ],
    mcp_change: [
      { id: 'e10', kind: 'mcp_change', mcpChange: { id: 'mc1', expiresAt: 0 } },
      { id: 'e10', kind: 'mcp_change', mcpChange: { id: 'mc1', expiresAt: 0, outcome: { kind: 'applied' } } },
    ],
    bot_change: [
      { id: 'e11', kind: 'bot_change', botChange: { id: 'bc1', expiresAt: 0 } },
      { id: 'e11', kind: 'bot_change', botChange: { id: 'bc1', expiresAt: 0, outcome: { kind: 'done' } } },
    ],
    bot_target_access: [
      { id: 'e12', kind: 'bot_target_access', botTargetAccess: { id: 'bt1', expiresAt: 0 } },
      { id: 'e12', kind: 'bot_target_access', botTargetAccess: { id: 'bt1', expiresAt: 0, outcome: { kind: 'denied' } } },
    ],
    bot_ssh_access: [
      { id: 'e13', kind: 'bot_ssh_access', botSshAccess: { id: 'bs1', expiresAt: 0 } },
      { id: 'e13', kind: 'bot_ssh_access', botSshAccess: { id: 'bs1', expiresAt: 0, outcome: { kind: 'denied' } } },
    ],
    bot_channel_reply: [
      { id: 'e14', kind: 'bot_channel_reply', botChannelReply: { replyId: 'br1', state: 'waiting' } },
      { id: 'e14', kind: 'bot_channel_reply', botChannelReply: { replyId: 'br1', state: 'sent' } },
    ],
    bot_work_request: [
      { id: 'e15', kind: 'bot_work_request', botWorkRequest: { permission: { requestId: 'bw1', title: 'Run', summary: '', options: [] } } },
      { id: 'e15', kind: 'bot_work_request', botWorkRequest: { permission: { requestId: 'bw1', title: 'Run', summary: '', options: [], resolvedOptionId: 'yes' } } },
    ],
    bot_delivery: [
      { id: 'e16', kind: 'bot_delivery', botDelivery: { requestId: 'bd1', delivery: { steps: [] } } },
      { id: 'e16', kind: 'bot_delivery', botDelivery: { requestId: 'bd1', delivery: { steps: [], choice: 'discard' } } },
    ],
    routine_change: [
      { id: 'e17', kind: 'routine_change', routineChange: { id: 'rc1', expiresAt: 0 } },
      { id: 'e17', kind: 'routine_change', routineChange: { id: 'rc1', expiresAt: 0, outcome: { kind: 'done' } } },
    ],
    ssh_access: [
      { id: 'e18', kind: 'ssh_access', sshAccess: { id: 'ssha1', outcome: null, expiresAt: 0 } },
      { id: 'e18', kind: 'ssh_access', sshAccess: { id: 'ssha1', outcome: { kind: 'denied' }, expiresAt: 0 } },
    ],
    ssh_exec: [
      { id: 'e19', kind: 'ssh_exec', sshExec: { id: 'sshe1', phase: 'pending_exec', expiresAt: null } },
      { id: 'e19', kind: 'ssh_exec', sshExec: { id: 'sshe1', phase: 'done', expiresAt: null } },
    ],
    ssh_rollout: [
      { id: 'e20', kind: 'ssh_exec', sshExec: { id: 'sshe2', phase: 'pending_rollout', expiresAt: null } },
      { id: 'e20', kind: 'ssh_exec', sshExec: { id: 'sshe2', phase: 'done', expiresAt: null } },
    ],
    project_hooks: [
      { id: 'e21', kind: 'project_hooks', projectHooks: { id: 'ph1' } },
      { id: 'e21', kind: 'project_hooks', projectHooks: { id: 'ph1', decision: 'deny' } },
    ],
    memory: [
      { id: 'e22', kind: 'memory', memoryWrite: { id: 'm1', layer: 'global', status: 'proposed' } },
      { id: 'e22', kind: 'memory', memoryWrite: { id: 'm1', layer: 'global', status: 'saved' } },
    ],
    control: [
      { id: 'e23', kind: 'control_ask', controlAsk: { id: 'ca1' } },
      { id: 'e23', kind: 'control_ask', controlAsk: { id: 'ca1', outcome: 'done' } },
    ],
    host_request: [
      { id: 'e24', kind: 'host_request', hostRequest: { id: 'hr1' } },
      { id: 'e24', kind: 'host_request', hostRequest: { id: 'hr1', answer: 'deny' } },
    ],
    file_access: [
      { id: 'e25', kind: 'file_access', fileAccess: { id: 'fa1', source: 'tool', paths: ['/etc/hosts'] } },
      { id: 'e25', kind: 'file_access', fileAccess: { id: 'fa1', source: 'tool', paths: ['/etc/hosts'], outcome: 'declined' } },
    ],
    publish: [
      { id: 'e26', kind: 'market_publish', marketPublish: { id: 'mp1' } },
      { id: 'e26', kind: 'market_publish', marketPublish: { id: 'mp1', outcome: { kind: 'declined' } } },
    ],
    report: [
      { id: 'e27', kind: 'problem_report', problemReport: { id: 'pr1' } },
      { id: 'e27', kind: 'problem_report', problemReport: { id: 'pr1', outcome: { kind: 'skipped' } } },
    ],
    genui: [
      { id: 'e28', kind: 'genui', genUi: { id: 'gu1', status: 'waiting' } },
      { id: 'e28', kind: 'genui', genUi: { id: 'gu1', status: 'submitted' } },
    ],
    decision: [
      { id: 'e29', kind: 'decision', decision: { id: 'd1', status: 'waiting', blocking: true } },
      { id: 'e29', kind: 'decision', decision: { id: 'd1', status: 'answered', blocking: true } },
    ],
    suggestion: [
      { id: 'e30', kind: 'tool', workflowSuggestionId: 'ws1' },
      { id: 'e30', kind: 'tool', workflowSuggestionId: 'ws1' },
    ],
  };

  assert.deepEqual(Object.keys(casesByKind).sort(), declaredKinds, 'every OpenRequestKind is covered');

  for (const [kind, [pending, settled]] of Object.entries(casesByKind)) {
    if (kind === 'suggestion') {
      assert.equal(kit.threadEntryAwaitsApproval(pending, { id: 'ws1', purpose: 'run', answer: { kind: 'waiting' } }), true, 'suggestion waiting');
      assert.equal(kit.threadEntryAwaitsApproval(pending, { id: 'ws1', purpose: 'run', answer: { kind: 'starting' } }), true, 'suggestion starting');
      assert.equal(kit.threadEntryAwaitsApproval(pending, { id: 'ws1', purpose: 'run', answer: { kind: 'failed' } }), true, 'suggestion failed');
      assert.equal(kit.threadEntryAwaitsApproval(settled, { id: 'ws1', purpose: 'run', answer: { kind: 'declined' } }), false, 'suggestion declined');
      continue;
    }
    assert.equal(kit.threadEntryAwaitsApproval(pending), true, `${kind} pending must use protected palette`);
    assert.equal(kit.threadEntryAwaitsApproval(settled), false, `${kind} settled should fall back to theme palette`);
  }

  // Extra edge cases beyond openRequestFromEntry:
  assert.equal(
    kit.threadEntryAwaitsApproval({ id: 'd-nb', kind: 'decision', decision: { id: 'd2', status: 'waiting', blocking: false } }),
    true,
    'non-blocking waiting decision card must still use protected palette',
  );
  assert.equal(
    kit.threadEntryAwaitsApproval({ id: 'fa-fb', kind: 'file_access', fileAccess: { id: 'fa2', source: 'fallback', paths: ['/a'] } }),
    true,
    'active fallback file_access card must still use protected palette',
  );
  assert.equal(
    kit.threadEntryAwaitsApproval({ id: 'fa-fb-done', kind: 'file_access', fileAccess: { id: 'fa2', source: 'fallback', paths: ['/a'], dismissed: true } }),
    false,
  );
  assert.equal(
    kit.threadEntryAwaitsApproval({
      id: 'bw-q',
      kind: 'bot_work_request',
      botWorkRequest: { step: { id: 's1', kind: 'question', question: { requestId: 'q2', prompt: '?', choices: [], multiSelect: false, submitted: false } } },
    }),
    true,
    'bot_work_request wrapping a pending question must use protected palette',
  );
});

test('StoreThreadEntryView routes every component palette through entryPalette() with resolveProtectedPalette', () => {
  const src = readEts('components/ThreadEntryView.ets');
  assert.match(src, /import\s*\{[^}]*resolveProtectedPalette[^}]*\}\s*from\s*'\.\.\/theme\/Palette'/);
  assert.match(src, /threadEntryAwaitsApproval/);

  const structIdx = src.indexOf('export struct StoreThreadEntryView');
  assert.ok(structIdx >= 0);
  const storeStruct = extractBraceBlock(src, structIdx);

  assert.match(
    storeStruct,
    /private entryPalette\(\): ThemePalette[\s\S]*?threadEntryAwaitsApproval\([\s\S]*?resolveProtectedPalette\(this\.isDark\)/,
    'StoreThreadEntryView must resolve protected palette in entryPalette()',
  );

  const buildIdx = storeStruct.indexOf('build() {');
  assert.ok(buildIdx >= 0);
  const buildBlock = extractBraceBlock(storeStruct, buildIdx);

  // Every component inside StoreThreadEntryView.build() must pass this.entryPalette(), never raw this.palette.
  const rawPaletteMatches = [...buildBlock.matchAll(/palette:\s*this\.palette\b/g)];
  assert.equal(
    rawPaletteMatches.length,
    0,
    `StoreThreadEntryView.build() still passes raw this.palette in ${rawPaletteMatches.length} place(s)`,
  );

  const expectedApprovalCards = [
    'PlanApprovalCard',
    'ApprovalCard',
    'ElicitationCard',
    'QuestionCard',
    'DeviceAccessCard',
    'SurfaceAccessCard',
    'HostRequestCard',
    'ControlAskCard',
    'ProjectMcpCard',
    'ProjectHooksCard',
    'ExtensionChangeCard',
    'McpChangeCard',
    'SettingsChangeCard',
    'MemoryProposalCard',
    'ProblemReportCard',
    'PublishCard',
    'GenUiCard',
    'WorkflowSuggestionCard',
    'BotChangeCard',
    'BotDeliveryCard',
    'BotTargetAccessCard',
    'BotSshAccessCard',
    'SshAccessCard',
    'SshExecCard',
    'BotChannelReplyCard',
    'BotWorkRequestCard',
    'RoutineChangeCard',
    'FileAccessCard',
    'DecisionThreadCard',
  ];
  for (const card of expectedApprovalCards) {
    const callRe = new RegExp(`${card}\\(\\{[\\s\\S]*?palette:\\s*this\\.entryPalette\\(\\)`, 'm');
    assert.match(buildBlock, callRe, `${card} in StoreThreadEntryView must pass palette: this.entryPalette()`);
  }
});

test('all external call sites of approval cards and DecisionCompareSheet pass protected palettes', () => {
  // Components that rely on their caller-supplied palette for pending approval UI.
  const callerProtectedCards = [
    'PlanApprovalCard',
    'ElicitationCard',
    'QuestionCard',
    'DeviceAccessCard',
    'SurfaceAccessCard',
    'HostRequestCard',
    'ControlAskCard',
    'FileAccessCard',
    'ExtensionChangeCard',
    'ProblemReportCard',
    'PublishCard',
    'GenUiCard',
    'WorkflowSuggestionCard',
    'BotChangeCard',
    'RoutineChangeCard',
    'DecisionThreadCard',
    'DecisionCompareSheet',
  ];
  const cardRe = new RegExp(`\\b(${callerProtectedCards.join('|')})\\(\\{`, 'g');
  const violations = [];

  for (const file of walkEts(ETS_ROOT)) {
    const rel = relative(ETS_ROOT, file);
    const src = readFileSync(file, 'utf8');
    let m;
    while ((m = cardRe.exec(src)) !== null) {
      const cardName = m[1];
      const argsBlock = extractBraceBlock(src, m.index + cardName.length + 1);
      if (/palette:\s*this\.palette\s*(?:,|\r?\n|\})/.test(argsBlock)) {
        violations.push(`${rel}: ${cardName} passes raw this.palette`);
      }
    }
  }
  assert.deepEqual(violations, [], `Approval cards rendered with raw theme palette:\n${violations.join('\n')}`);
});

test('TaskDock uses resolveProtectedPalette(this.isDark) everywhere and never raw this.palette', () => {
  const src = readEts('components/TaskDock.ets');
  assert.match(src, /import\s*\{[^}]*resolveProtectedPalette[^}]*\}\s*from\s*'\.\.\/theme\/Palette'/);
  assert.match(src, /private approvalPalette\(\): ThemePalette\s*\{\s*return resolveProtectedPalette\(this\.isDark\);\s*\}/);

  const structIdx = src.indexOf('export struct TaskDock');
  assert.ok(structIdx >= 0);
  const dockStruct = extractBraceBlock(src, structIdx);
  assert.doesNotMatch(dockStruct, /\bthis\.palette\b/, 'TaskDock must not read raw this.palette');
});

test('SshExecCard pending_exec and pending_rollout branches never read raw this.palette', () => {
  const src = readEts('components/SshSessionCards.ets');
  const structIdx = src.indexOf('export struct SshExecCard');
  assert.ok(structIdx >= 0);
  const execStruct = extractBraceBlock(src, structIdx);

  const pendingExecIdx = execStruct.indexOf("this.entry.phase === 'pending_exec'");
  assert.ok(pendingExecIdx >= 0, 'pending_exec branch found');
  const pendingExecBlock = extractBraceBlock(execStruct, pendingExecIdx);
  assert.doesNotMatch(pendingExecBlock, /\bthis\.palette\b/, 'SshExecCard pending_exec must use approvalPalette()');

  const pendingRolloutIdx = execStruct.indexOf("this.entry.phase === 'pending_rollout'");
  assert.ok(pendingRolloutIdx >= 0, 'pending_rollout branch found');
  const pendingRolloutBlock = extractBraceBlock(execStruct, pendingRolloutIdx);
  assert.doesNotMatch(pendingRolloutBlock, /\bthis\.palette\b/, 'SshExecCard pending_rollout must use approvalPalette()');
});


test('YuyuInboxDetailPage reading and approval bodies use approvalPalette() rather than raw this.palette', () => {
  const src = readEts('yuyu/parity/YuyuInboxDetailPage.ets');
  const builders = [
    'private StageHeader(',
    'private LastAgentMessage(',
    'private PlanBody(',
    'private BotDeliveryBody(',
    'private AgentInboxBody(',
    'private InboxOptionCard(',
    'private FactRow(',
  ];
  for (const sig of builders) {
    const idx = src.indexOf(sig);
    assert.ok(idx >= 0, `expected ${sig} in YuyuInboxDetailPage.ets`);
    const block = extractBraceBlock(src, idx);
    assert.doesNotMatch(
      block,
      /\bthis\.palette\b/,
      `YuyuInboxDetailPage ${sig} must use this.approvalPalette(), not raw this.palette`,
    );
    assert.match(block, /this\.approvalPalette\(\)/, `${sig} should reference approvalPalette()`);
  }
});
