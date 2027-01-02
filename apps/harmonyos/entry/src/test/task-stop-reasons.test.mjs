import assert from 'node:assert/strict';
import test from 'node:test';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { all, controls, load, mountedComponent, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { grantsApproval, needsUnlockedApp } from '../main/ets/state/AppLockActions.ts';
import { createHash, randomUUID } from 'node:crypto';
import * as artifactsProtocol from '../main/ets/state/ArtifactsProtocol.ts';
import { friendlyErrorWords } from '../main/ets/state/ErrorWords.ts';
import * as hostSessions from '../main/ets/state/HostSessions.ts';
import * as pendingSend from '../main/ets/state/PendingSend.ts';
import { parseTaskView } from '../main/ets/state/WorkflowProtocol.ts';
import { usageLimitsResetTime } from '../main/ets/state/UsageLimitsFormat.ts';
import { documentWords } from '../main/ets/yuyu/YuyuDocumentText.ts';
import * as serverCopy from '../main/ets/yuyu/YuyuServerCopy.ts';
import { isSlowWatchedMethod } from '../main/ets/yuyu/YuyuPendingActions.ts';
import {
  taskBlockedElsewhereText,
  taskBlockedReasonText,
  taskPausedLibraryLine,
  taskPausedText,
  taskStuckReasonText,
  taskUnknownNeedText,
} from '../main/ets/yuyu/YuyuTaskStopText.ts';
import { canRetryNeed, stoppedNeed } from '../main/ets/yuyu/parity/YuyuLibraryModel.ts';
import { openApp } from './app-store.mjs';
import { workflowParts } from './workflow-parts.mjs';

function rawTask(needs, extra = {}) {
  return {
    id: 't1',
    title: 'Ship release',
    status: 'running',
    workflowName: 'Ship',
    projectPath: '/repo',
    createdAt: 1,
    updatedAt: 2,
    steps: [{ id: 'build', name: 'Build', state: 'needs_you' }],
    workflow: {
      format: 1,
      name: 'Ship',
      description: '',
      steps: [{ id: 'build', name: 'Build', by: 'agent', prompt: '', outcomes: [] }],
    },
    rounds: [],
    needs,
    ...extra,
  };
}

test('parseTaskView decodes all new blocked reasons, missing-field fallbacks, circuit_breaker, and paths_outside', () => {
  const valid = parseTaskView(rawTask([
    { kind: 'blocked', stepId: 's1', reason: { kind: 'tools', missing: ['mcp-git', 'skill-lint'] } },
    { kind: 'blocked', stepId: 's2', reason: { kind: 'host_offline', host: 'Mini' } },
    { kind: 'blocked', stepId: 's3', reason: { kind: 'host_unknown', host: 'BuildBox' } },
    { kind: 'blocked', stepId: 's4', reason: { kind: 'project_unknown', host: 'BuildBox', project: 'api' } },
    { kind: 'blocked', stepId: 's5', reason: { kind: 'pool_unavailable', empty: true, issues: [] } },
    {
      kind: 'blocked',
      stepId: 's6',
      reason: {
        kind: 'pool_unavailable',
        empty: false,
        issues: [{ agentId: 'claude', model: 'sonnet', why: 'limit' }],
      },
    },
    { kind: 'blocked', stepId: 's7', reason: { kind: 'pool_conflict', conflict: 'pin', agentId: 'claude', model: 'opus' } },
    { kind: 'blocked', stepId: 's8', reason: { kind: 'pool_conflict', conflict: 'review', agentId: 'codex', model: null } },
    { kind: 'circuit_breaker', stepId: 's9', reason: 'max_rounds', rounds: 10, elapsedMs: 120000, limit: 10 },
    { kind: 'circuit_breaker', stepId: 's10', reason: 'max_duration', rounds: 4, elapsedMs: 1859999, limit: 30 },
    { kind: 'stuck', stepId: 's11', roundId: 'r1', reason: 'paths_outside', detail: 'README.md\npackage.json' },
  ]), 'h1', 'Mac');

  assert.equal(valid.needs.length, 11);
  assert.deepEqual(valid.needs[0].blockedReason, { kind: 'tools', missing: ['mcp-git', 'skill-lint'] });
  assert.deepEqual(valid.needs[1].blockedReason, { kind: 'host_offline', host: 'Mini' });
  assert.deepEqual(valid.needs[2].blockedReason, { kind: 'host_unknown', host: 'BuildBox' });
  assert.deepEqual(valid.needs[3].blockedReason, { kind: 'project_unknown', host: 'BuildBox', project: 'api' });
  assert.deepEqual(valid.needs[4].blockedReason, { kind: 'pool_unavailable', empty: true, issues: [] });
  assert.deepEqual(valid.needs[5].blockedReason, {
    kind: 'pool_unavailable',
    empty: false,
    issues: [{ agentId: 'claude', model: 'sonnet', why: 'limit' }],
  });
  assert.deepEqual(valid.needs[6].blockedReason, {
    kind: 'pool_conflict',
    conflict: 'pin',
    agentId: 'claude',
    model: 'opus',
  });
  assert.deepEqual(valid.needs[7].blockedReason, {
    kind: 'pool_conflict',
    conflict: 'review',
    agentId: 'codex',
  });
  assert.equal(valid.needs[8].kind, 'circuit_breaker');
  assert.deepEqual(valid.needs[8].pause, { kind: 'max_rounds', rounds: 10, elapsedMs: 120000, limit: 10 });
  assert.equal(valid.needs[9].kind, 'circuit_breaker');
  assert.deepEqual(valid.needs[9].pause, { kind: 'max_duration', rounds: 4, elapsedMs: 1859999, limit: 30 });
  assert.equal(valid.needs[10].stuckReason, 'paths_outside');
  assert.equal(valid.needs[10].detail, 'README.md\npackage.json');

  // Missing fields degrade to unknown reason / omitted pause without dropping the need.
  const degraded = parseTaskView(rawTask([
    { kind: 'blocked', stepId: 'm1', reason: { kind: 'tools', missing: [] } },
    { kind: 'blocked', stepId: 'm2', reason: { kind: 'host_offline' } },
    { kind: 'blocked', stepId: 'm3', reason: { kind: 'host_unknown', host: '' } },
    { kind: 'blocked', stepId: 'm4', reason: { kind: 'project_unknown', host: 'Mini' } },
    { kind: 'blocked', stepId: 'm5', reason: { kind: 'pool_unavailable', empty: false, issues: [] } },
    { kind: 'blocked', stepId: 'm6', reason: { kind: 'pool_conflict', agentId: 'claude' } },
    { kind: 'circuit_breaker', stepId: 'm7', reason: 'max_rounds', rounds: 10 },
    { kind: 'circuit_breaker', stepId: 'm8', reason: 'other', rounds: 1, elapsedMs: 1, limit: 1 },
  ]), 'h1', 'Mac');

  assert.equal(degraded.needs.length, 8);
  for (let i = 0; i < 6; i++) {
    assert.deepEqual(degraded.needs[i].blockedReason, { kind: 'unknown' }, `missing case ${i}`);
  }
  assert.equal(degraded.needs[6].kind, 'circuit_breaker');
  assert.equal(degraded.needs[6].pause, undefined);
  assert.equal(degraded.needs[7].kind, 'circuit_breaker');
  assert.equal(degraded.needs[7].pause, undefined);
});

test('YuyuTaskStopText formats every blocked, elsewhere, paused, and stuck reason in zh-CN and en', () => {
  const names = { 'claude-code': 'Claude Code', codex: 'Codex', gemini: 'Gemini' };
  const nameOf = id => names[id] ?? id;
  const now = Date.UTC(2026, 4, 10, 8, 0);
  const future = Date.UTC(2026, 4, 10, 10, 30);
  const timeZh = usageLimitsResetTime(future, now, 'zh-CN');
  const timeEn = usageLimitsResetTime(future, now, 'en');

  const blockedCases = [
    [
      { kind: 'limit', agentId: 'claude-code', resetsAt: future },
      true,
      `Claude Code 的套餐限额用完了。到 ${timeZh} 自动开始，除非你固定别的智能体。`,
      `Claude Code has reached its plan limit. The step starts at ${timeEn} unless you pin someone else.`,
    ],
    [
      { kind: 'limit', agentId: 'claude-code', resetsAt: future },
      false,
      `Claude Code 的套餐限额用完了。这一步会在 ${timeZh} 开始。`,
      `Claude Code has reached its plan limit. The step starts at ${timeEn}.`,
    ],
    [
      { kind: 'limit', agentId: 'claude-code' },
      true,
      'Claude Code 的套餐限额用完了。',
      'Claude Code has reached its plan limit.',
    ],
    [
      { kind: 'limit', agentId: 'claude-code', resetsAt: now - 1000 },
      true,
      'Claude Code 的套餐限额用完了。',
      'Claude Code has reached its plan limit.',
    ],
    [{ kind: 'unusable', agentId: 'claude-code', why: 'disabled' }, true, 'Claude Code 已关闭。', 'Claude Code is turned off.'],
    [{ kind: 'unusable', agentId: 'claude-code', why: 'removed' }, true, 'Claude Code 已被移除。', 'Claude Code was removed.'],
    [{ kind: 'unusable', agentId: 'claude-code', why: 'harness' }, true, 'Claude Code 不能执行工作流步骤。', "Claude Code can't run workflow steps."],
    [{ kind: 'unusable', agentId: 'claude-code', why: 'model' }, true, 'Claude Code 不再列出固定时选的模型。', 'Claude Code no longer lists the model it was pinned with.'],
    [{ kind: 'unusable', agentId: 'claude-code', why: 'effort' }, true, 'Claude Code 不再提供固定时选的推理强度。', 'Claude Code no longer offers the effort it was pinned with.'],
    [{ kind: 'unusable', agentId: 'claude-code', why: 'no_kettu' }, true, 'Claude Code 没有鱼鱼 Code 的工具，步骤要用它上报。', "Claude Code doesn't have Yuyu Code's tools, which a step reports with."],
    [{ kind: 'unusable', agentId: 'claude-code', why: 'not_ready' }, true, 'Claude Code 还没准备好。', "Claude Code isn't ready yet."],
    [
      { kind: 'tools', missing: ['figma', 'linear'] },
      true,
      '它要用 figma, linear，这台电脑上没装或已关掉。在市场里装好后重试。',
      "It needs figma, linear, which this computer doesn't have installed and on. Add it in the Marketplace, then retry.",
    ],
    [
      { kind: 'no_agent' },
      true,
      '没有允许 Auto 选的智能体。去这台电脑的智能体设置里打开一个，或者选一个。',
      "No agent is allowed for Auto. Turn one on in the computer's Agents settings, or choose one.",
    ],
    [
      { kind: 'no_picker' },
      true,
      '没有步骤交棒给它，需要你选一个智能体。',
      'No step handed off to it, so it needs someone chosen.',
    ],
    [
      { kind: 'picking', roundId: 'r1' },
      true,
      '它在等前一步选人。',
      'It waits for the step before it to pick who does it.',
    ],
    [
      { kind: 'host_offline', host: 'Mac mini' },
      true,
      '主机“Mac mini”当前离线，重新连上后自动开始。',
      'Host “Mac mini” is offline. The step starts once it reconnects.',
    ],
    [
      { kind: 'host_unknown', host: 'Lab' },
      true,
      '主机“Lab”未与这台电脑配对，请先配对或固定到其他主机。',
      "Host “Lab” isn't paired with this computer. Pair it or pin another host.",
    ],
    [
      { kind: 'project_unknown', host: 'Lab', project: 'web' },
      true,
      '主机“Lab”上未找到项目“web”。请核对步骤的远端项目配置，或在该主机上添加该项目后重试。',
      "Project “web” wasn't found on host “Lab”. Check the step's remote project setting or add it on that host, then retry.",
    ],
    [
      { kind: 'pool_unavailable', empty: true, issues: [] },
      true,
      '本次任务的 Auto 候选池为空。请至少添加一个智能体 + 模型组合，或解除本次任务的候选池限制后继续。',
      "This task's Auto candidate pool is empty. Add at least one Agent + Model or clear the pool restriction to continue.",
    ],
    [
      {
        kind: 'pool_unavailable',
        empty: false,
        issues: [
          { agentId: 'claude-code', model: 'sonnet', why: 'disabled' },
          { agentId: 'codex', model: 'gpt-5', why: 'limit' },
          { agentId: 'gemini', model: 'pro', why: 'tools' },
          { agentId: 'claude-code', model: 'opus', why: 'removed' },
        ],
      },
      true,
      '本次任务的 Auto 候选池中当前没有可用组合：Claude Code · sonnet（智能体已停用）; Codex · gpt-5（已达套餐限额）; Gemini · pro（缺少所需工具）。',
      "No candidate in this task's Auto pool is currently usable: Claude Code · sonnet (agent disabled); Codex · gpt-5 (plan limit reached); Gemini · pro (missing required tools).",
    ],
    [
      {
        kind: 'pool_unavailable',
        empty: false,
        issues: [
          { agentId: 'claude-code', model: 'a', why: 'removed' },
          { agentId: 'codex', model: 'b', why: 'harness' },
          { agentId: 'gemini', model: 'c', why: 'not_allowed' },
        ],
      },
      true,
      '本次任务的 Auto 候选池中当前没有可用组合：Claude Code · a（智能体已移除）; Codex · b（不支持步骤执行）; Gemini · c（未开启 Auto）。',
      "No candidate in this task's Auto pool is currently usable: Claude Code · a (agent removed); Codex · b (cannot run steps); Gemini · c (Auto off).",
    ],
    [
      {
        kind: 'pool_unavailable',
        empty: false,
        issues: [
          { agentId: 'claude-code', model: 'a', why: 'model' },
          { agentId: 'codex', model: 'b', why: 'custom_why' },
        ],
      },
      true,
      '本次任务的 Auto 候选池中当前没有可用组合：Claude Code · a（模型不可用）; Codex · b（custom_why）。',
      "No candidate in this task's Auto pool is currently usable: Claude Code · a (model unavailable); Codex · b (custom_why).",
    ],
    [
      { kind: 'pool_conflict', conflict: 'pin', agentId: 'claude-code', model: 'opus' },
      true,
      '该步骤固定了 Claude Code（opus），但不在本次任务锁定的 Auto 候选池中。请调整候选池、改选池内模型或切回 Auto。',
      "This step is pinned to Claude Code (opus), which is outside this task's locked Auto candidate pool. Adjust the pool, pin an in-pool model, or switch this step back to Auto.",
    ],
    [
      { kind: 'pool_conflict', conflict: 'pin', agentId: 'claude-code' },
      true,
      '该步骤固定了 Claude Code（默认模型），但不在本次任务锁定的 Auto 候选池中。请调整候选池、改选池内模型或切回 Auto。',
      "This step is pinned to Claude Code (default model), which is outside this task's locked Auto candidate pool. Adjust the pool, pin an in-pool model, or switch this step back to Auto.",
    ],
    [
      { kind: 'pool_conflict', conflict: 'review', agentId: 'codex', model: 'gpt-5' },
      true,
      '该审查步骤不能复用被审步骤使用的 Codex（gpt-5），且本次任务的 Auto 候选池中没有其他可用组合。',
      "This review step cannot reuse Codex (gpt-5) from the reviewed step, and no other usable candidate exists in this task's Auto candidate pool.",
    ],
    [
      { kind: 'pool_conflict', conflict: 'review', agentId: 'codex' },
      true,
      '该审查步骤不能复用被审步骤使用的 Codex（默认模型），且本次任务的 Auto 候选池中没有其他可用组合。',
      "This review step cannot reuse Codex (default model) from the reviewed step, and no other usable candidate exists in this task's Auto candidate pool.",
    ],
    [{ kind: 'unknown' }, true, '它还不能开始。', "It can't start yet."],
  ];

  for (const [reason, byAgent, expectedZh, expectedEn] of blockedCases) {
    const zh = taskBlockedReasonText(reason, 'zh-CN', nameOf, byAgent, now);
    const en = taskBlockedReasonText(reason, 'en', nameOf, byAgent, now);
    assert.equal(zh, expectedZh, JSON.stringify(reason));
    assert.equal(en, expectedEn, JSON.stringify(reason));
    assert.equal(zh.includes('claude-code'), false, zh);
    assert.equal(en.includes('claude-code'), false, en);
    assert.equal(zh.includes('no_kettu'), false, zh);
    assert.equal(en.includes('no_kettu'), false, en);
  }

  assert.equal(taskBlockedElsewhereText({ kind: 'limit', agentId: 'claude-code' }, 'zh-CN'), '要忽略限额继续，请到电脑上处理。');
  assert.equal(taskBlockedElsewhereText({ kind: 'limit', agentId: 'claude-code' }, 'en'), 'To ignore the limit and continue, use your computer.');
  assert.equal(taskBlockedElsewhereText({ kind: 'host_offline', host: 'Mac' }, 'zh-CN'), '要转到本机续跑，请到电脑上处理。');
  assert.equal(taskBlockedElsewhereText({ kind: 'host_unknown', host: 'Mac' }, 'en'), 'To run it locally instead, use your computer.');
  assert.equal(
    taskBlockedElsewhereText({ kind: 'pool_unavailable', empty: false, issues: [{ agentId: 'c', model: 'm', why: 'limit' }] }, 'zh-CN'),
    '要调整候选池或忽略限额，请到电脑上处理。',
  );
  assert.equal(
    taskBlockedElsewhereText({ kind: 'pool_unavailable', empty: false, issues: [{ agentId: 'c', model: 'm', why: 'limit' }] }, 'en'),
    'To change the Auto pool or ignore the limit, use your computer.',
  );
  assert.equal(taskBlockedElsewhereText({ kind: 'pool_unavailable', empty: true, issues: [] }, 'zh-CN'), '要调整候选池，请到电脑上处理。');
  assert.equal(taskBlockedElsewhereText({ kind: 'pool_conflict', conflict: 'pin', agentId: 'c' }, 'en'), 'To change the Auto pool, use your computer.');
  assert.equal(taskBlockedElsewhereText({ kind: 'pool_conflict', conflict: 'review', agentId: 'c' }, 'zh-CN'), '要允许同模型审查或调整候选池，请到电脑上处理。');
  assert.equal(taskBlockedElsewhereText({ kind: 'pool_conflict', conflict: 'review', agentId: 'c' }, 'en'), 'To allow the same model or change the Auto pool, use your computer.');
  for (const none of [
    { kind: 'unusable', agentId: 'c', why: 'disabled' },
    { kind: 'tools', missing: ['mcp'] },
    { kind: 'no_agent' },
    { kind: 'no_picker' },
    { kind: 'picking', roundId: 'r' },
    { kind: 'project_unknown', host: 'h', project: 'p' },
    { kind: 'unknown' },
  ]) {
    assert.equal(taskBlockedElsewhereText(none, 'en'), undefined);
  }

  assert.equal(
    taskPausedText({ kind: 'max_rounds', rounds: 8, elapsedMs: 0, limit: 8 }, 'zh-CN'),
    '已完成 8/8 轮步骤。任务已安全暂停，等你决定是否继续。',
  );
  assert.equal(
    taskPausedText({ kind: 'max_rounds', rounds: 8, elapsedMs: 0, limit: 8 }, 'en'),
    'Completed 8 of 8 total rounds. Execution is paused safely so you can decide whether to continue.',
  );
  assert.equal(
    taskPausedText({ kind: 'max_duration', rounds: 3, elapsedMs: 1859999, limit: 30 }, 'zh-CN'),
    '持续运行已达 30 分钟（上限 30 分钟）。任务已安全暂停，等你决定是否继续。',
  );
  assert.equal(
    taskPausedText({ kind: 'max_duration', rounds: 3, elapsedMs: 1859999, limit: 30 }, 'en'),
    'Active runtime reached 30 min (limit 30 min). Execution is paused safely so you can decide whether to continue.',
  );
  assert.equal(taskPausedText(undefined, 'zh-CN'), '请在电脑上继续。');
  assert.equal(taskPausedText(undefined, 'en'), 'Continue it on your computer.');

  const stuckCases = [
    ['send_back_limit', 'Build 已经退回了工作流允许的次数。', 'Build was sent back as often as the workflow allows.'],
    ['no_report', '它的会话没上报就停了。', 'Its session stopped without reporting.'],
    ['no_pick', '它的会话没给下一步选人就停了。', 'Its session stopped without picking who does the next step.'],
    ['picks_refused', '连续三次选人都不成立。', 'Three picks in a row didn’t hold.'],
    ['session_gone', '它的会话被删除了。', 'Its session was deleted.'],
    ['start_failed', '它的会话启动失败。', 'Its session couldn’t start.'],
    ['merge_failed', '汇合时合并分支失败。', 'Merging the branches at the join failed.'],
    ['paths_outside', '它改动了允许路径之外的文件：', 'It changed files outside the paths it may change:'],
    ['unknown', 'fallback-zh', 'fallback-en'],
  ];
  for (const [reason, expectedZh, expectedEn] of stuckCases) {
    assert.equal(taskStuckReasonText(reason, 'Build', 'zh-CN', 'fallback-zh'), expectedZh, reason);
    assert.equal(taskStuckReasonText(reason, 'Build', 'en', 'fallback-en'), expectedEn, reason);
  }
  assert.equal(taskUnknownNeedText('zh-CN'), '请到电脑上处理这一步。');
  assert.equal(taskUnknownNeedText('en'), 'Handle this step on your computer.');
  assert.equal(taskPausedLibraryLine('Build', 'zh-CN'), 'Build 已达工作流上限，暂停中');
  assert.equal(taskPausedLibraryLine('Build', 'en'), "Build is paused at the workflow's limit");
});

const workflow = workflowParts({ resolveProtectedPalette: () => ({}) });
const { TaskDock } = load('components/TaskDock.ets', workflow);
const { TaskScreen } = load('pages/TaskScreen.ets', { ...workflow, TaskDock });
const docParts = {
  ...workflow,
  ...artifactsProtocol,
  ...hostSessions,
  ...pendingSend,
  ...serverCopy,
  friendlyErrorWords,
  documentWords,
  util: { generateRandomUUID: randomUUID },
  currentCryptoPrimitives: () => ({ sha256: async bytes => createHash('sha256').update(bytes).digest() }),
};
Object.assign(docParts, load('yuyu/YuyuDocumentComments.ets', docParts));
const { TaskDocumentScreen } = load('pages/TaskDocumentScreen.ets', docParts);

async function settle() {
  for (let i = 0; i < 6; i++) await new Promise(resolve => setImmediate(resolve));
}

async function screenWithNeeds(needs, { lang = 'en', locked = false, verifyResult = 'success', holdReply = false, version } = {}) {
  const securityLock = {
    lockCount: 0,
    isLocked: locked,
    snapshot: () => ({ confirmFullAccess: true }),
    verifySensitiveAction: async () => verifyResult,
    mayChooseFullAccess: async () => true,
  };
  const { store } = openApp(new Map(), {
    securityLock,
    notificationController: { snapshot: () => ({ prefs: { requireAuthBeforeAllow: true } }) },
    writeAppearancePref() {},
  });
  const sent = [];
  const pending = [];
  store.savedHosts.set('h1', store.hosts[0]);
  store.connections.clear();
  store.newLink = () => ({
    carriesBytes: true,
    connectionGeneration: 1,
    setDesktopLocked() {},
    setForeground() {},
    async connect() {},
    async send(raw, _upload, _onRaw, canSend) {
      // As on the real link, check the caller's request just before writing.
      if (canSend && !canSend(false, true)) throw new hostSessions.HostRequestNotStarted('Request changed');
      const req = JSON.parse(raw);
      sent.push(req);
      const client = store.clients.get('h1');
      const finish = () => client.receive({
        type: 'response',
        id: req.id,
        result: rawTask([]),
      });
      if (holdReply) pending.push(finish);
      else finish();
    },
  });
  await store.reconnect('h1');
  if (version) store.hosts = store.hosts.map(h => ({ ...h, version }));
  store.hostAgentsByHost = { h1: [{ id: 'claude-code', name: 'Claude Code' }] };
  store.taskViews['h1/t1'] = parseTaskView(rawTask(needs), 'h1', 'Mac');
  const screen = Object.assign(new TaskScreen.struct(), {
    store,
    hostId: 'h1',
    taskId: 't1',
    palette: { desk: '#F6F6F7' },
    lang,
  });
  const dock = mountedComponent(screen, TaskDock);
  return { store, securityLock, screen, dock, sent, pending };
}

test('send-back limits name the extra round only on supported computers and retry the same step once', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  for (const [version, lang, expected] of [
    ['0.2.14', 'en', 'Allow 1 more round'], ['0.2.18', 'zh-CN', '允许再退回 1 轮'],
    ['0.2.13', 'en', 'Retry step'], [undefined, 'en', 'Retry step'], ['unknown', 'en', 'Retry step'],
  ]) {
    const f = await screenWithNeeds([
      { kind: 'stuck', stepId: 'build', roundId: 'r1', reason: 'send_back_limit' },
    ], { lang, holdReply: true, version });
    const dock = f.dock;
    assert.ok(textOn(dock).includes(expected), textOn(dock));
    t.mock.timers.tick(kit.OPEN_PAUSE_MS + 10);
    const button = controls(dock).find(c => c.label === expected);
    button.press();
    button.press();
    await settle();
    assert.deepEqual(f.sent.map(req => [req.method, req.params.stepId]), [['tasks.retry', 'build']]);
    f.pending[0]();
    await settle();
  }
});

test('TaskDock circuit_breaker extends rounds once with note, extends duration, hides controls without pause, and enforces app lock', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });

  // 1. max_rounds with note, double tap sends only once.
  const rounds = await screenWithNeeds([
    { kind: 'circuit_breaker', stepId: 'build', reason: 'max_rounds', rounds: 10, elapsedMs: 60000, limit: 10 },
  ], { holdReply: true });
  assert.ok(textOn(rounds.dock).includes('Completed 10 of 10 total rounds.'));
  t.mock.timers.tick(kit.OPEN_PAUSE_MS + 10);
  all(rounds.dock, 'TextInput')[0].onChange[0]('  keep going  ');
  const btn = controls(rounds.dock).find(c => c.label.includes('Add 5 rounds and continue'));
  assert.ok(btn);
  btn.press();
  btn.press();
  await settle();
  assert.equal(rounds.sent.length, 1);
  assert.equal(rounds.sent[0].method, 'tasks.extendCircuitBreaker');
  assert.deepEqual(rounds.sent[0].params, { taskId: 't1', addRounds: 5, note: 'keep going' });
  rounds.pending[0]();
  await settle();

  // 2. max_duration in zh-CN without note sends addDurationMinutes: 30.
  const duration = await screenWithNeeds([
    { kind: 'circuit_breaker', stepId: 'build', reason: 'max_duration', rounds: 3, elapsedMs: 1859999, limit: 30 },
  ], { lang: 'zh-CN' });
  assert.ok(textOn(duration.dock).includes('持续运行已达 30 分钟（上限 30 分钟）'));
  t.mock.timers.tick(kit.OPEN_PAUSE_MS + 10);
  const durBtn = controls(duration.dock).find(c => c.label.includes('加时 30 分钟并继续'));
  assert.ok(durBtn);
  durBtn.press();
  await settle();
  assert.equal(duration.sent.length, 1);
  assert.equal(duration.sent[0].method, 'tasks.extendCircuitBreaker');
  assert.deepEqual(duration.sent[0].params, { taskId: 't1', addDurationMinutes: 30 });

  // 3. circuit_breaker without pause renders guidance only, no input or button.
  const noPause = await screenWithNeeds([
    { kind: 'circuit_breaker', stepId: 'build', reason: 'max_rounds' },
  ]);
  assert.ok(textOn(noPause.dock).includes('Continue it on your computer.'));
  assert.equal(all(noPause.dock, 'TextInput').length, 0);
  assert.equal(controls(noPause.dock).length, 0);

  // 4. unknown need does not show end_merge text or Open session button.
  const unknown = await screenWithNeeds([{ kind: 'future_need' }]);
  const unknownText = textOn(unknown.dock);
  assert.ok(unknownText.includes('Handle this step on your computer.'));
  assert.equal(unknownText.includes('merging'), false);
  assert.equal(unknownText.includes('Open session'), false);
  assert.equal(controls(unknown.dock).length, 0);

  // 5. Locked app refuses tasks.extendCircuitBreaker; canceled verification refuses too.
  assert.equal(needsUnlockedApp('tasks.extendCircuitBreaker'), true);
  assert.equal(grantsApproval('tasks.extendCircuitBreaker', { taskId: 't1', addRounds: 5 }), true);
  assert.equal(isSlowWatchedMethod('tasks.extendCircuitBreaker'), true);

  const lockedCase = await screenWithNeeds([
    { kind: 'circuit_breaker', stepId: 'build', reason: 'max_rounds', rounds: 10, elapsedMs: 60000, limit: 10 },
  ], { locked: true });
  t.mock.timers.tick(kit.OPEN_PAUSE_MS + 10);
  controls(lockedCase.dock).find(c => c.label.includes('Add 5 rounds and continue')).press();
  await settle();
  assert.equal(lockedCase.sent.length, 0);

  const canceledCase = await screenWithNeeds([
    { kind: 'circuit_breaker', stepId: 'build', reason: 'max_rounds', rounds: 10, elapsedMs: 60000, limit: 10 },
  ], { verifyResult: 'canceled' });
  t.mock.timers.tick(kit.OPEN_PAUSE_MS + 10);
  controls(canceledCase.dock).find(c => c.label.includes('Add 5 rounds and continue')).press();
  await settle();
  assert.equal(canceledCase.sent.length, 0);
});

for (const [stop, need, button, method] of [
  ['a task at its limit', { kind: 'circuit_breaker', reason: 'max_rounds', rounds: 10, elapsedMs: 60000, limit: 10 },
    'Add 5 rounds and continue', 'tasks.extendCircuitBreaker'],
  ['a blocked step', { kind: 'blocked', reason: { kind: 'tools', missing: ['mcp-git'] } }, 'Retry step', 'tasks.retry'],
]) {
  test(`the note for ${stop} stays until it is sent`, async t => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
    const { store, securityLock, dock, sent } = await screenWithNeeds([{ stepId: 'build', ...need }],
      { verifyResult: 'canceled' });
    const link = store.connections.get('h1');
    const reply = link.send;
    t.mock.timers.tick(kit.OPEN_PAUSE_MS + 10);
    const type = text => all(dock, 'TextInput')[0].onChange[0](text);
    const press = async () => {
      controls(dock).find(c => c.label.includes(button)).press();
      await settle();
    };

    type('  keep going  ');
    if (grantsApproval(method, { taskId: 't1' })) {
      await press();
      assert.equal(sent.length, 0);
      assert.equal(dock.noteText, '  keep going  ');
    }
    securityLock.verifySensitiveAction = async () => 'success';
    link.send = async raw => {
      sent.push(JSON.parse(raw));
      store.clients.get('h1').receive({
        type: 'response', id: sent.at(-1).id, error: { code: 'failed', message: 'Not now' },
      });
    };
    await press();
    assert.equal(dock.noteText, '  keep going  ');

    link.send = async raw => {
      type('one more thing');
      return reply(raw);
    };
    const oldButton = controls(dock).find(c => c.label.includes(button));
    await press();
    assert.equal(dock.noteText, 'one more thing');

    link.send = reply;
    // The successful reply removed the request. Its old button cannot submit the new note.
    assert.equal(controls(dock).some(c => c.label.includes(button)), false);
    oldButton.press();
    await settle();
    assert.equal(sent.length, 2);
    assert.equal(dock.noteText, 'one more thing');

    // The same step now needs help again. The edit made in flight is still available.
    store.taskViews['h1/t1'] = parseTaskView(rawTask([{ stepId: 'build', ...need }]), 'h1', 'Mac');
    dock.onTaskViewChange();
    t.mock.timers.tick(kit.OPEN_PAUSE_MS + 10);
    assert.equal(dock.noteText, 'one more thing');
    await press();
    assert.deepEqual(sent.map(({ method, params }) => [method, params.note]),
      ['keep going', 'keep going', 'one more thing'].map(note => [method, note]));
    assert.equal(dock.noteText, '');
  });
}

test('retry cannot act on a replacement request before the task dock refreshes', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const blocked = tool => ({ kind: 'blocked', stepId: 'build', reason: { kind: 'tools', missing: [tool] } });
  const { store, screen, dock, sent } = await screenWithNeeds([blocked('git')]);
  const shown = store.taskViews['h1/t1'];
  screen.displayedView = shown;
  dock.taskView = shown;
  t.mock.timers.tick(kit.OPEN_PAUSE_MS + 10);
  const retry = controls(dock).find(c => c.label.includes('Retry step'));
  store.taskViews['h1/t1'] = parseTaskView(rawTask([blocked('files')]), 'h1', 'Mac');
  retry.press();
  await settle();
  assert.equal(sent.length, 0);
  store.taskViews['h1/t1'] = shown;
  retry.press();
  await settle();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].method, 'tasks.retry');
});

test('TaskDock shows blocked agent names, elsewhere guidance, and stuck reason plus detail; library and RequestCopy recognize circuit_breaker', async () => {
  const blocked = await screenWithNeeds([
    { kind: 'blocked', stepId: 'build', reason: { kind: 'unusable', agentId: 'claude-code', why: 'no_kettu' } },
  ]);
  const blockedText = textOn(blocked.dock);
  assert.ok(blockedText.includes("Claude Code doesn't have Yuyu Code's tools, which a step reports with."));
  assert.equal(blockedText.includes('no_kettu'), false);
  assert.equal(blockedText.includes('claude-code'), false);

  const offline = await screenWithNeeds([
    { kind: 'blocked', stepId: 'build', reason: { kind: 'host_offline', host: 'Mini' } },
  ]);
  const offlineText = textOn(offline.dock);
  assert.ok(offlineText.includes('Host “Mini” is offline. The step starts once it reconnects.'));
  assert.ok(offlineText.includes('To run it locally instead, use your computer.'));

  const stuck = await screenWithNeeds([
    { kind: 'stuck', stepId: 'build', roundId: 'r1', reason: 'paths_outside', detail: 'docs/a.md\ndocs/b.md' },
  ]);
  const stuckText = textOn(stuck.dock);
  assert.ok(stuckText.includes('It changed files outside the paths it may change:'));
  assert.ok(stuckText.includes('docs/a.md\ndocs/b.md'));

  const pausedView = parseTaskView(rawTask([
    { kind: 'circuit_breaker', stepId: 'build', reason: 'max_rounds', rounds: 5, elapsedMs: 1000, limit: 5 },
  ]), 'h1', 'Mac');
  const stop = stoppedNeed(pausedView);
  assert.equal(stop?.kind, 'circuit_breaker');
  assert.equal(canRetryNeed(stop, Date.now()), false);

  const copyScope = { ...workflow };
  for (const file of ['theme/Strings', 'theme/OverviewStrings', 'theme/BotStrings', 'theme/RoutineStrings', 'components/RequestCopy']) {
    Object.assign(copyScope, load(file + '.ets', copyScope));
  }
  const item = { kind: 'task', task: pausedView.summary };
  assert.equal(copyScope.needItemSummary(item, undefined, pausedView, 'zh-CN'), '已达工作流上限，等你决定');
  assert.equal(copyScope.needItemSummary(item, undefined, pausedView, 'en'), "Paused at the workflow's limit");
});


test('TaskScreen preserves step notes across step switches, page reopens, and failures, and clears on success', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const twoNeeds = [
    { kind: 'review', stepId: 'plan', roundId: 'r1' },
    { kind: 'blocked', stepId: 'build', reason: { kind: 'tools', missing: ['mcp-git'] } },
  ];
  const taskExtra = {
    steps: [
      { id: 'plan', name: 'Plan', state: 'needs_you' },
      { id: 'build', name: 'Build', state: 'needs_you' },
    ],
    workflow: {
      format: 1,
      name: 'Ship',
      description: '',
      steps: [
        { id: 'plan', name: 'Plan', by: 'agent', prompt: '', outcomes: [] },
        { id: 'build', name: 'Build', by: 'agent', prompt: '', outcomes: [{ name: 'go', to: [] }] },
      ],
    },
    rounds: [{ id: 'r1', stepId: 'plan', n: 1, state: 'reviewing' }],
  };

  // 1. Two waiting steps: typing on step 1, switching to step 2 (empty), typing on step 2, switching back,
  // and reopening TaskScreen on the same store keeps both step notes isolated and intact.
  const first = await screenWithNeeds(twoNeeds);
  first.store.taskViews['h1/t1'] = parseTaskView(rawTask(twoNeeds, taskExtra), 'h1', 'Mac');
  const screen1 = Object.assign(new TaskScreen.struct(), {
    store: first.store,
    hostId: 'h1',
    taskId: 't1',
    palette: { desk: '#F6F6F7' },
    lang: 'en',
  });
  const dock1 = mountedComponent(screen1, TaskDock);
  t.mock.timers.tick(kit.OPEN_PAUSE_MS + 10);
  all(dock1, 'TextInput')[0].onChange[0]('Note for review');
  assert.equal(dock1.noteText, 'Note for review');

  // Switch to step 2 (blocked): input starts empty; write a separate note there.
  dock1.stepByHand(1);
  assert.equal(dock1.noteText, '');
  all(dock1, 'TextInput')[0].onChange[0]('Note for blocked');
  assert.equal(dock1.noteText, 'Note for blocked');

  // Switch back to step 1: original note is still there.
  dock1.stepByHand(-1);
  assert.equal(dock1.noteText, 'Note for review');

  // Reopen a fresh TaskScreen on the same store: both notes survive.
  const screen2 = Object.assign(new TaskScreen.struct(), {
    store: first.store,
    hostId: 'h1',
    taskId: 't1',
    palette: { desk: '#F6F6F7' },
    lang: 'en',
  });
  const dock2 = mountedComponent(screen2, TaskDock);
  assert.equal(dock2.noteText, 'Note for review');
  dock2.stepByHand(1);
  assert.equal(dock2.noteText, 'Note for blocked');

  // 2. Send back (review), Answer (person), Retry (blocked), and Extend (circuit_breaker):
  // notes stay on canceled verification, failure, and offline; clear on success so re-blocked step starts empty.
  const cases = [
    [
      'send back',
      { kind: 'review', stepId: 'plan', roundId: 'r1' },
      'Send back',
      'tasks.review',
      false,
    ],
    [
      'answer',
      { kind: 'person', stepId: 'build', roundId: 'r2' },
      'go',
      'tasks.answer',
      true,
    ],
    [
      'retry',
      { kind: 'blocked', stepId: 'build', reason: { kind: 'tools', missing: ['mcp-git'] } },
      'Retry step',
      'tasks.retry',
      false,
    ],
    [
      'extend',
      { kind: 'circuit_breaker', stepId: 'build', reason: 'max_rounds', rounds: 10, elapsedMs: 60000, limit: 10 },
      'Add 5 rounds and continue',
      'tasks.extendCircuitBreaker',
      true,
    ],
  ];

  for (const [label, need, buttonLabel, method, checksAuth] of cases) {
    const app = await screenWithNeeds([need], { verifyResult: 'canceled' });
    app.store.taskViews['h1/t1'] = parseTaskView(rawTask([need], taskExtra), 'h1', 'Mac');
    const screen = Object.assign(new TaskScreen.struct(), {
      store: app.store,
      hostId: 'h1',
      taskId: 't1',
      palette: { desk: '#F6F6F7' },
      lang: 'en',
    });
    const dock = mountedComponent(screen, TaskDock);
    t.mock.timers.tick(kit.OPEN_PAUSE_MS + 10);
    all(dock, 'TextInput')[0].onChange[0](`keep ${label}`);
    assert.equal(app.store.inboxNotes.size, 1, `${label}: saved in store.inboxNotes`);

    const press = async () => {
      const btn = controls(dock).find(c => c.label.includes(buttonLabel));
      assert.ok(btn, `${label}: missing button ${buttonLabel}`);
      btn.press();
      await settle();
    };

    // Canceled verification keeps the note.
    if (checksAuth) {
      await press();
      assert.equal(app.sent.length, 0, `${label}: canceled verification sends nothing`);
      assert.equal(dock.noteText, `keep ${label}`, `${label}: note stays after cancel`);
      assert.equal(app.store.inboxNotes.size, 1, `${label}: stored note stays after cancel`);
    }

    // Server error keeps the note.
    app.securityLock.verifySensitiveAction = async () => 'success';
    const link = app.store.connections.get('h1');
    const normalSend = link.send;
    link.send = async raw => {
      const req = JSON.parse(raw);
      app.sent.push(req);
      app.store.clients.get('h1').receive({
        type: 'response',
        id: req.id,
        error: { code: 'failed', message: 'Boom' },
      });
    };
    await press();
    assert.equal(dock.noteText, `keep ${label}`, `${label}: note stays after failure`);
    assert.equal(app.store.inboxNotes.size, 1, `${label}: stored note stays after failure`);

    // Disconnected host keeps the note.
    const savedConn = app.store.connections.get('h1');
    app.store.connections.delete('h1');
    app.store.hosts[0].status = 'offline';
    const offlineScreen = Object.assign(new TaskScreen.struct(), {
      store: app.store,
      hostId: 'h1',
      taskId: 't1',
      palette: { desk: '#F6F6F7' },
      lang: 'en',
    });
    const offlineDock = mountedComponent(offlineScreen, TaskDock);
    t.mock.timers.tick(kit.OPEN_PAUSE_MS + 10);
    assert.equal(offlineDock.noteText, `keep ${label}`, `${label}: note still visible when offline`);
    assert.equal(app.store.inboxNotes.size, 1, `${label}: stored note stays when offline`);

    // Reconnect and send successfully: clears stored note so same step waiting again starts empty.
    app.store.connections.set('h1', savedConn);
    app.store.hosts[0].status = 'online';
    link.send = normalSend;
    const onlineScreen = Object.assign(new TaskScreen.struct(), {
      store: app.store,
      hostId: 'h1',
      taskId: 't1',
      palette: { desk: '#F6F6F7' },
      lang: 'en',
    });
    const onlineDock = mountedComponent(onlineScreen, TaskDock);
    t.mock.timers.tick(kit.OPEN_PAUSE_MS + 10);
    controls(onlineDock).find(c => c.label.includes(buttonLabel)).press();
    await settle();
    assert.equal(app.sent.at(-1).method, method, `${label}: sent ${method}`);
    assert.equal(app.sent.at(-1).params.note, `keep ${label}`, `${label}: note included in payload`);
    assert.equal(app.store.inboxNotes.size, 0, `${label}: stored note cleared after success`);

    // Same step waits again -> input starts empty.
    app.store.taskViews['h1/t1'] = parseTaskView(rawTask([need], taskExtra), 'h1', 'Mac');
    const reopened = Object.assign(new TaskScreen.struct(), {
      store: app.store,
      hostId: 'h1',
      taskId: 't1',
      palette: { desk: '#F6F6F7' },
      lang: 'en',
    });
    const reopenedDock = mountedComponent(reopened, TaskDock);
    assert.equal(reopenedDock.noteText, '', `${label}: empty when step waits again`);
  }
});

test('a note that went is dropped from its own task and step, whatever the page shows by then', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const blocked = { kind: 'blocked', stepId: 'build', reason: { kind: 'tools', missing: ['mcp-git'] } };
  const person = { kind: 'person', stepId: 'build', roundId: 'r2' };
  const kept = store => [...store.inboxNotes.values()].map(({ text }) => text);
  const type = (dock, text) => all(dock, 'TextInput')[0].onChange[0](text);
  // A field reports the words it is given, too, which nobody typed.
  const echo = dock => type(dock, dock.noteText);
  const retry = async dock => {
    controls(dock).find(c => c.label.includes('Retry step')).press();
    await settle();
  };

  // Looked at another step and came back while the answer was in flight.
  const steps = await screenWithNeeds([blocked, person], { holdReply: true });
  t.mock.timers.tick(kit.OPEN_PAUSE_MS + 10);
  type(steps.dock, 'use the new token');
  await retry(steps.dock);
  assert.equal(steps.sent.at(-1).params.note, 'use the new token');
  steps.dock.stepByHand(1);
  echo(steps.dock);
  steps.dock.stepByHand(-1);
  echo(steps.dock);
  assert.equal(steps.dock.noteText, 'use the new token');
  steps.pending[0]();
  await settle();
  assert.deepEqual(kept(steps.store), []);
  assert.equal(steps.dock.noteText, '');

  // Another step keeps what was typed there meanwhile.
  const other = await screenWithNeeds([blocked, person], { holdReply: true });
  t.mock.timers.tick(kit.OPEN_PAUSE_MS + 10);
  type(other.dock, 'sent');
  await retry(other.dock);
  other.dock.stepByHand(1);
  type(other.dock, 'for the person step');
  other.pending[0]();
  await settle();
  assert.deepEqual(kept(other.store), ['for the person step']);
  assert.equal(other.dock.noteText, 'for the person step');

  // Moved on to another task, which waits on a step of the same name.
  const tasks = await screenWithNeeds([blocked], { holdReply: true });
  tasks.store.taskViews['h1/t2'] = parseTaskView({ ...rawTask([blocked]), id: 't2' }, 'h1', 'Mac');
  t.mock.timers.tick(kit.OPEN_PAUSE_MS + 10);
  type(tasks.dock, 'sent');
  await retry(tasks.dock);
  tasks.screen.taskId = 't2';
  const second = mountedComponent(tasks.screen, TaskDock);
  assert.equal(second.noteText, '');
  type(second, 'for the other task');
  tasks.pending[0]();
  await settle();
  assert.deepEqual(kept(tasks.store), ['for the other task']);
  assert.equal(second.noteText, 'for the other task');
  tasks.store.taskViews['h1/t1'] = parseTaskView(rawTask([blocked]), 'h1', 'Mac');
  tasks.screen.taskId = 't1';
  assert.equal(mountedComponent(tasks.screen, TaskDock).noteText, '');
});

test('TaskDock and TaskDocumentScreen share review notes, survive failure, sync on close, and do not resend sent notes', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const reviewNeed = { kind: 'review', stepId: 'plan', roundId: 'r1' };
  const docTaskExtra = {
    steps: [{ id: 'plan', name: 'Plan', state: 'needs_you' }],
    workflow: {
      format: 1,
      name: 'Ship',
      description: '',
      steps: [{ id: 'plan', name: 'Plan', by: 'agent', prompt: '', outcomes: [] }],
    },
    rounds: [{
      id: 'r1',
      stepId: 'plan',
      n: 1,
      state: 'reviewing',
      document: { artifactId: 'doc1', version: 1, title: 'Plan' },
    }],
  };
  const { store, screen } = await screenWithNeeds([reviewNeed]);
  store.taskViews['h1/t1'] = parseTaskView(rawTask([reviewNeed], docTaskExtra), 'h1', 'Mac');
  store.readArtifactDocumentMarkdown = async () => '# Plan\n\nDraft text';

  const reviews = [];
  let failReview = true;
  let holdReview;
  let reviewReturnsNeeds = [reviewNeed];
  const link = store.connections.get('h1');
  link.send = async raw => {
    const req = JSON.parse(raw);
    const client = store.clients.get('h1');
    if (req.method === 'artifacts.watch' || req.method === 'artifacts.unwatch') {
      return client.receive({ type: 'response', id: req.id, result: null });
    }
    if (req.method === 'artifacts.list') {
      return client.receive({
        type: 'response',
        id: req.id,
        result: [{ id: 'doc1', title: 'Plan', version: 1, project: '/repo', sessionId: 's1', updatedAt: 1, type: 'document' }],
      });
    }
    if (req.method === 'artifacts.comments') {
      return client.receive({ type: 'response', id: req.id, result: [] });
    }
    if (req.method === 'tasks.review') {
      reviews.push(req);
      await holdReview;
      if (failReview) {
        return client.receive({
          type: 'response',
          id: req.id,
          error: { code: 'failed', message: 'Network hiccup' },
        });
      }
      return client.receive({
        type: 'response',
        id: req.id,
        result: rawTask(reviewReturnsNeeds, docTaskExtra),
      });
    }
    return client.receive({ type: 'response', id: req.id, result: null });
  };

  // Remount dock on the task with document review.
  const activeDock = mountedComponent(screen, TaskDock);
  t.mock.timers.tick(kit.OPEN_PAUSE_MS + 10);
  all(activeDock, 'TextInput')[0].onChange[0]('Note from dock');
  assert.equal(activeDock.noteText, 'Note from dock');

  // Open document page: sees the dock note.
  let backs = 0;
  const openDoc = () => open(TaskDocumentScreen, {
    store,
    hostId: 'h1',
    taskId: 't1',
    artifactId: 'doc1',
    version: 1,
    docTitle: 'Plan',
    reviewRoundId: 'r1',
    palette: {},
    lang: 'en',
    onBack: () => { backs++; },
  });
  const doc1 = openDoc();
  await settle();
  assert.equal(doc1.reviewNote, 'Note from dock');

  // Send back from document page fails -> sent with dock note, note kept on doc and in store.
  t.mock.timers.tick(kit.OPEN_PAUSE_MS + 10);
  controls(doc1).find(c => c.label.includes('Send back')).press();
  await settle();
  assert.equal(reviews.length, 1);
  assert.deepEqual(reviews[0].params, { taskId: 't1', roundId: 'r1', approve: false, note: 'Note from dock' });
  assert.equal(doc1.reviewNote, 'Note from dock');
  assert.equal(backs, 0);

  // Edit note on document page -> revision does NOT bump per keystroke; bumps once on close.
  const revBefore = store.workflowNoteRevision;
  const docInput = all(doc1, 'TextInput').at(-1);
  docInput.onChange[0]('Edited on doc 1');
  docInput.onChange[0]('Edited on doc 2');
  assert.equal(store.workflowNoteRevision, revBefore);
  doc1.aboutToDisappear();
  assert.equal(store.workflowNoteRevision, revBefore + 1);

  // Returning to TaskScreen updates the mounted TaskDock to the edited note.
  const syncedDock = mountedComponent(screen, TaskDock);
  assert.strictEqual(syncedDock, activeDock);
  assert.equal(syncedDock.noteText, 'Edited on doc 2');

  // Reopen document page, send back succeeds -> sends edited note, clears draft, bumps revision on close.
  failReview = false;
  const doc2 = openDoc();
  await settle();
  assert.equal(doc2.reviewNote, 'Edited on doc 2');
  t.mock.timers.tick(kit.OPEN_PAUSE_MS + 10);
  const revBeforeSend = store.workflowNoteRevision;
  controls(doc2).find(c => c.label.includes('Send back')).press();
  await settle();
  assert.equal(reviews.length, 2);
  assert.deepEqual(reviews[1].params, { taskId: 't1', roundId: 'r1', approve: false, note: 'Edited on doc 2' });
  assert.equal(store.inboxNotes.size, 0);
  assert.equal(backs, 1);
  doc2.aboutToDisappear();
  assert.equal(store.workflowNoteRevision, revBeforeSend + 1);

  // Dock refreshes on return and has an empty note, so a subsequent send does not carry the already-sent note.
  const dockAfter = mountedComponent(screen, TaskDock);
  assert.equal(dockAfter.noteText, '');
  t.mock.timers.tick(kit.OPEN_PAUSE_MS + 10);
  controls(dockAfter).find(c => c.label.includes('Send back')).press();
  await settle();
  assert.equal(reviews.length, 3);
  assert.equal(reviews[2].params.note, undefined);

  // A page left before its answer went still tells the dock once it did.
  all(dockAfter, 'TextInput')[0].onChange[0]('Last words');
  const gate = Promise.withResolvers();
  holdReview = gate.promise;
  const doc3 = openDoc();
  await settle();
  t.mock.timers.tick(kit.OPEN_PAUSE_MS + 10);
  controls(doc3).find(c => c.label.includes('Send back')).press();
  await settle();
  doc3.aboutToDisappear();
  assert.equal(mountedComponent(screen, TaskDock).noteText, 'Last words');
  gate.resolve();
  await settle();
  assert.equal(mountedComponent(screen, TaskDock).noteText, '');
});

test('retry keeps the note when the same limit returns in another round or waiting item', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const needs = [{ kind: 'blocked', stepId: 'build', reason: { kind: 'limit', agentId: 'codex' } }];
  const view = (n, since = 1, extra = {}) => parseTaskView(rawTask(needs, {
    steps: [{ id: 'build', name: 'Build', state: 'needs_you', rounds: n, sessionId: n ? 's' + n : undefined }],
    rounds: n ? [{ id: 'r' + n, n, stepId: 'build', sessionId: 's' + n, state: 'stopped' }] : [],
    waiting: [{ stepId: 'build', since }],
    ...extra,
  }), 'h1', 'Mac');
  for (const [shown, live] of [
    [view(1), view(2)],
    [view(1), view(1, 1, { rounds: [{ ...view(1).rounds[0], id: 'replacement' }] })],
    [view(1), view(1, 1, { steps: [{ ...view(1).summary.steps[0], sessionId: 'replacement' }] })],
    [view(0), view(0, 2)],
    [view(1), view(1, 1, { archivedAt: 3 })],
    [view(1), view(1, 1, { steps: [{ id: 'build', name: 'Build', heldByUser: 'talking' }] })],
  ]) {
    const { store, screen, dock, sent } = await screenWithNeeds(needs);
    store.taskViews['h1/t1'] = screen.displayedView = dock.taskView = shown;
    t.mock.timers.tick(kit.OPEN_PAUSE_MS + 10);
    all(dock, 'TextInput')[0].onChange[0]('only for r1');
    const retry = controls(dock).find(c => c.label.includes('Retry step'));
    store.taskViews['h1/t1'] = live;
    retry.press();
    await settle();
    assert.equal(sent.length, 0);
    assert.equal(dock.noteText, 'only for r1');
    screen.displayedView = dock.taskView = live;
    retry.press();
    await settle();
    assert.equal(sent.length, 0);
    store.taskViews['h1/t1'] = screen.displayedView = dock.taskView = shown;
    retry.press();
    await settle();
    assert.deepEqual(sent.map(req => req.params), [{ taskId: 't1', stepId: 'build', note: 'only for r1' }]);
  }
});

test('TaskScreen explains when a review, answer, retry, or extend step has changed without altering blocking', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const reviewRound = (n) => parseTaskView(rawTask(
    [{ kind: 'review', stepId: 'build', roundId: 'r' + n }],
    {
      steps: [{ id: 'build', name: 'Build', state: 'needs_you', rounds: n }],
      rounds: [{ id: 'r' + n, n, stepId: 'build', state: 'reviewing', note: 'Draft ' + n }],
    },
  ), 'h1', 'Mac');
  const personRound = (n) => parseTaskView(rawTask(
    [{ kind: 'person', stepId: 'build', roundId: 'p' + n }],
    {
      steps: [{ id: 'build', name: 'Build', state: 'needs_you', rounds: n }],
      rounds: [{ id: 'p' + n, n, stepId: 'build', state: 'person' }],
    },
  ), 'h1', 'Mac');

  // 1. Host refuses review/answer because step moved on -> rereads task and toasts localized message.
  for (const [lang, expected] of [['en', 'This step has changed'], ['zh-CN', '这一步已经变了']]) {
    for (const [kind, label, nextRaw] of [
      ['review', lang === 'zh-CN' ? '批准继续' : 'Approve', rawTask([{ kind: 'review', stepId: 'build', roundId: 'r2' }])],
      ['person', lang === 'zh-CN' ? '继续' : 'Continue', rawTask([{ kind: 'person', stepId: 'build', roundId: 'p2' }])],
    ]) {
      const f = await screenWithNeeds(
        [{ kind, stepId: 'build', roundId: kind === 'review' ? 'r1' : 'p1' }],
        { lang },
      );
      f.store.taskViews['h1/t1'] = f.screen.displayedView = f.dock.taskView = kind === 'review' ? reviewRound(1) : personRound(1);
      const toasts = [];
      f.store.showToast = (msg) => toasts.push(msg);
      const client = f.store.clients.get('h1');
      f.store.connections.get('h1').send = async (raw) => {
        const req = JSON.parse(raw);
        f.sent.push(req);
        if (req.method === 'tasks.get') {
          client.receive({ type: 'response', id: req.id, result: nextRaw });
        } else {
          client.receive({ type: 'error', id: req.id, error: { code: 'conflict', message: 'This step waits for no review' } });
        }
      };
      t.mock.timers.tick(kit.OPEN_PAUSE_MS + 10);
      controls(f.dock).find(c => c.label.includes(label)).press();
      await settle();
      assert.deepEqual(toasts, [expected], `${lang} ${kind}`);
      assert.equal(f.sent.at(-1)?.method, 'tasks.get');
    }
  }

  // 2. Step changes during biometric verification -> says step changed instead of verificationRequired.
  {
    const gate = Promise.withResolvers();
    const f = await screenWithNeeds([{ kind: 'review', stepId: 'build', roundId: 'r1' }], { lang: 'zh-CN' });
    f.store.taskViews['h1/t1'] = f.screen.displayedView = f.dock.taskView = reviewRound(1);
    const toasts = [];
    f.store.showToast = (msg) => toasts.push(msg);
    f.securityLock.verifySensitiveAction = () => gate.promise;
    t.mock.timers.tick(kit.OPEN_PAUSE_MS + 10);
    controls(f.dock).find(c => c.label.includes('批准继续')).press();
    await settle();
    f.store.taskViews['h1/t1'] = reviewRound(2);
    gate.resolve('success');
    await settle();
    assert.deepEqual(toasts, ['这一步已经变了']);
    assert.equal(f.sent.length, 0);
  }

  // 2b. Send back refused by host after step moved on also rereads and says step changed.
  {
    const f = await screenWithNeeds([{ kind: 'review', stepId: 'build', roundId: 'r1' }], { lang: 'en' });
    f.store.taskViews['h1/t1'] = f.screen.displayedView = f.dock.taskView = reviewRound(1);
    const toasts = [];
    f.store.showToast = (msg) => toasts.push(msg);
    const client = f.store.clients.get('h1');
    f.store.connections.get('h1').send = async (raw) => {
      const req = JSON.parse(raw);
      f.sent.push(req);
      if (req.method === 'tasks.get') {
        client.receive({ type: 'response', id: req.id, result: rawTask([]) });
      } else {
        client.receive({ type: 'error', id: req.id, error: { code: 'conflict', message: 'This step waits for no review' } });
      }
    };
    t.mock.timers.tick(kit.OPEN_PAUSE_MS + 10);
    controls(f.dock).find(c => c.label.includes('Send back')).press();
    await settle();
    assert.deepEqual(toasts, ['This step has changed']);
    assert.equal(f.sent.at(-1)?.method, 'tasks.get');
  }

  // 2c. Locked app keeps unlockFirst and does not claim the step changed.
  {
    const f = await screenWithNeeds([{ kind: 'review', stepId: 'build', roundId: 'r1' }], { locked: true });
    f.store.taskViews['h1/t1'] = f.screen.displayedView = f.dock.taskView = reviewRound(1);
    const toasts = [];
    f.store.showToast = (msg) => toasts.push(msg);
    t.mock.timers.tick(kit.OPEN_PAUSE_MS + 10);
    controls(f.dock).find(c => c.label.includes('Send back')).press();
    await settle();
    assert.equal(f.sent.length, 0);
    assert.equal(toasts.length, 1);
    assert.notEqual(toasts[0], 'This step has changed');
  }

  // 3. Cancelled verification while step still waits keeps verificationRequired and sends nothing.
  {
    const f = await screenWithNeeds([{ kind: 'review', stepId: 'build', roundId: 'r1' }], { verifyResult: 'canceled' });
    f.store.taskViews['h1/t1'] = f.screen.displayedView = f.dock.taskView = reviewRound(1);
    const toasts = [];
    f.store.showToast = (msg) => toasts.push(msg);
    t.mock.timers.tick(kit.OPEN_PAUSE_MS + 10);
    controls(f.dock).find(c => c.label.includes('Approve')).press();
    await settle();
    assert.equal(f.sent.length, 0);
    assert.equal(toasts.length, 1);
    assert.notEqual(toasts[0], 'This step has changed');
  }

  // 4. Host refusal while the same step still waits keeps the computer's words; deleted task does not say step changed.
  for (const [code, message, getResult] of [
    ['conflict', 'The worktree changed', rawTask([{ kind: 'review', stepId: 'build', roundId: 'r1' }])],
    ['not_found', 'Task not found', null],
  ]) {
    const f = await screenWithNeeds([{ kind: 'review', stepId: 'build', roundId: 'r1' }]);
    f.store.taskViews['h1/t1'] = f.screen.displayedView = f.dock.taskView = reviewRound(1);
    const toasts = [];
    f.store.showToast = (msg) => toasts.push(msg);
    const client = f.store.clients.get('h1');
    f.store.connections.get('h1').send = async (raw) => {
      const req = JSON.parse(raw);
      f.sent.push(req);
      if (req.method === 'tasks.get') {
        if (getResult === null) {
          client.receive({ type: 'error', id: req.id, error: { code: 'not_found', message: 'Task not found' } });
        } else {
          client.receive({ type: 'response', id: req.id, result: getResult });
        }
      } else {
        client.receive({ type: 'error', id: req.id, error: { code, message } });
      }
    };
    t.mock.timers.tick(kit.OPEN_PAUSE_MS + 10);
    controls(f.dock).find(c => c.label.includes('Approve')).press();
    await settle();
    assert.deepEqual(toasts, [message], code);
  }

  // 5. guardNeed rejection on retry and extend says step changed even when the link cancels with offline.
  for (const [need, label] of [
    [{ kind: 'blocked', stepId: 'build', reason: { kind: 'tools', missing: ['git'] } }, 'Retry step'],
    [{ kind: 'circuit_breaker', stepId: 'build', reason: 'max_rounds', rounds: 10, elapsedMs: 60000, limit: 10 }, 'Add 5 rounds and continue'],
  ]) {
    const f = await screenWithNeeds([need]);
    const shown = f.store.taskViews['h1/t1'];
    f.screen.displayedView = shown;
    f.dock.taskView = shown;
    const toasts = [];
    f.store.showToast = (msg) => toasts.push(msg);
    f.store.connections.get('h1').send = async (_raw, _upload, _onRaw, canSend) => {
      if (canSend && !canSend(false, true)) throw new Error('offline');
    };
    t.mock.timers.tick(kit.OPEN_PAUSE_MS + 10);
    const btn = controls(f.dock).find(c => c.label.includes(label));
    f.store.taskViews['h1/t1'] = parseTaskView(rawTask([]), 'h1', 'Mac');
    btn.press();
    await settle();
    assert.deepEqual(toasts, ['This step has changed'], label);
    assert.equal(f.sent.length, 0);
  }

  // 6. Stale tap on TaskDock after the round changes says step changed, while initial open pause stays quiet.
  {
    const f = await screenWithNeeds([{ kind: 'review', stepId: 'build', roundId: 'r1' }]);
    f.store.taskViews['h1/t1'] = f.screen.displayedView = f.dock.taskView = reviewRound(1);
    const toasts = [];
    f.store.showToast = (msg) => toasts.push(msg);
    assert.equal(f.dock.answersWait, true);
    all(f.dock, 'Button').at(-1).onClick[0]();
    await settle();
    assert.deepEqual(toasts, []);
    t.mock.timers.tick(kit.OPEN_PAUSE_MS + 10);
    const staleApprove = controls(f.dock).find(c => c.label.includes('Approve'));
    f.store.taskViews['h1/t1'] = f.screen.displayedView = f.dock.taskView = reviewRound(2);
    f.dock.onTaskViewChange();
    assert.equal(f.dock.answersWait, true);
    staleApprove.press();
    await settle();
    assert.deepEqual(toasts, ['This step has changed']);
    t.mock.timers.tick(kit.OPEN_PAUSE_MS + 10);
    staleApprove.press();
    await settle();
    assert.deepEqual(toasts, ['This step has changed', 'This step has changed']);
    assert.equal(f.sent.length, 0);
  }
});
