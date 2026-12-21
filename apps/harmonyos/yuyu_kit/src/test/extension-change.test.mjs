import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyExtensionChangeRpcOutcome,
  beginExtensionChangeAnswer,
  canSubmitExtensionChangeAnswer,
  classifyExtensionChangeError,
  ConversationRows,
  createExtensionChangeAnswerState,
  dockOpenRequests,
  extensionChangeWaits,
  isBatchSafePermission,
  parseExtensionChangeEntry,
  resolveExtensionChangeCardState,
  waitingOpenRequests,
} from '../main/ets/index.ts';
import { LiveSessions } from '../../../entry/src/main/ets/state/LiveSessions.ts';
import {
  extensionChangeAlreadyAnsweredText,
  extensionChangeConfirmLabel,
  extensionChangeDeclineLabel,
  extensionChangeErrorText,
  extensionChangeHeading,
  extensionChangeHeadline,
  extensionChangeInboxKindLabel,
  extensionChangeInFlightLabel,
  extensionChangePreviewRows,
  extensionChangeRetryLabel,
  extensionChangeSettledLineText,
  extensionChangeStatusLabel,
  extensionChangeSummary,
} from '../../../entry/src/main/ets/yuyu/YuyuExtensionChangeText.ts';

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

test('parseExtensionChangeEntry decodes install and switch entries and rejects malformed payloads', () => {
  const fullInstall = parseExtensionChangeEntry({
    id: 'ext-1',
    kind: 'extension_change',
    action: 'install',
    expiresAt: 12345,
    install: {
      kind: 'plugin',
      name: 'lint',
      title: 'Lint',
      version: '1.2.3',
      sourceKind: 'github',
      sourceLabel: 'github.com/example/lint',
      trust: 'external',
      risk: 'high',
      runtimeTier: 3,
      counts: { skills: 2, servers: 1, badCount: 'nan', customKind: 3 },
      servers: [
        { name: 'linter', type: 'stdio', runs: 'npx lint-mcp', unknownServerKey: true },
        { name: '', runs: 'ignored' },
      ],
      permissions: [
        { permission: 'network', risk: 'caution', extra: 1 },
        { permission: 'files' },
      ],
      hasHooks: true,
      hasScript: true,
      unknownInstallKey: 'ignored',
    },
    items: [],
    restore: null,
    outcome: null,
    unknownTopKey: 42,
  });
  assert.ok(fullInstall);
  assert.equal(extensionChangeWaits(fullInstall), true);
  assert.equal(fullInstall.install?.title, 'Lint');
  assert.equal(fullInstall.install?.version, '1.2.3');
  assert.equal(fullInstall.install?.runtimeTier, 3);
  assert.deepEqual(fullInstall.install?.counts, { skills: 2, servers: 1, customKind: 3 });
  assert.deepEqual(fullInstall.install?.servers, [{ name: 'linter', type: 'stdio', runs: 'npx lint-mcp' }]);
  assert.deepEqual(fullInstall.install?.permissions, [
    { permission: 'network', risk: 'caution' },
    { permission: 'files', risk: 'normal' },
  ]);
  assert.equal(fullInstall.install?.hasHooks, true);
  assert.equal(fullInstall.install?.hasScript, true);

  // Skill optional fields: agents array + allowedTools; missing expiresAt defaults to 0
  const skillInstall = parseExtensionChangeEntry({
    id: 'ext-skill',
    kind: 'extension_change',
    action: 'install',
    install: {
      kind: 'skill',
      title: 'Deploy Helper',
      sourceLabel: 'Marketplace',
      trust: 'verified',
      risk: 'low',
      agents: ['claude-code', 'codex'],
      allowedTools: ['Bash', 'Read'],
    },
    items: [],
    outcome: null,
  });
  assert.ok(skillInstall);
  assert.equal(skillInstall.expiresAt, 0);
  assert.deepEqual(skillInstall.install?.agents, ['claude-code', 'codex']);
  assert.deepEqual(skillInstall.install?.allowedTools, ['Bash', 'Read']);

  // Missing required fields or inconsistent action/payload must fail to undefined
  assert.equal(parseExtensionChangeEntry(null), undefined);
  assert.equal(parseExtensionChangeEntry({ action: 'install', outcome: null }), undefined);
  assert.equal(
    parseExtensionChangeEntry({
      id: 'no-outcome',
      action: 'switch',
      install: null,
      items: [{ kind: 'plugin', title: 'Lint', field: 'enabled', from: false, to: true }],
    }),
    undefined,
  );
  assert.equal(
    parseExtensionChangeEntry({
      id: 'bad-outcome-obj',
      action: 'switch',
      install: null,
      items: [{ kind: 'plugin', title: 'Lint', field: 'enabled', from: false, to: true }],
      outcome: {},
    }),
    undefined,
  );
  assert.equal(
    parseExtensionChangeEntry({
      id: 'bad-action',
      action: 'uninstall',
      install: null,
      items: [],
      outcome: null,
    }),
    undefined,
  );
  assert.equal(
    parseExtensionChangeEntry({
      id: 'install-missing-title',
      action: 'install',
      install: { kind: 'plugin', sourceLabel: 'Marketplace', trust: 'official', risk: 'low' },
      items: [],
      outcome: null,
    }),
    undefined,
  );
  assert.equal(
    parseExtensionChangeEntry({
      id: 'install-bad-kind',
      action: 'install',
      install: { kind: 'widget', title: 'W', sourceLabel: 'Marketplace', trust: 'official', risk: 'low' },
      items: [],
      outcome: null,
    }),
    undefined,
  );
  assert.equal(
    parseExtensionChangeEntry({
      id: 'install-with-items',
      action: 'install',
      install: { kind: 'plugin', title: 'P', sourceLabel: 'Marketplace', trust: 'official', risk: 'low' },
      items: [{ kind: 'plugin', title: 'P', field: 'enabled', from: false, to: true }],
      outcome: null,
    }),
    undefined,
  );
  assert.equal(
    parseExtensionChangeEntry({
      id: 'switch-with-install',
      action: 'switch',
      install: { kind: 'plugin', title: 'P', sourceLabel: 'Marketplace', trust: 'official', risk: 'low' },
      items: [{ kind: 'plugin', title: 'P', field: 'enabled', from: false, to: true }],
      outcome: null,
    }),
    undefined,
  );
  assert.equal(
    parseExtensionChangeEntry({
      id: 'switch-bad-field',
      action: 'switch',
      install: null,
      items: [{ kind: 'plugin', title: 'P', field: 'unknown_field', from: false, to: true }],
      outcome: null,
    }),
    undefined,
  );
  assert.equal(
    parseExtensionChangeEntry({
      id: 'switch-bad-value',
      action: 'switch',
      install: null,
      items: [{ kind: 'plugin', title: 'P', field: 'enabled', from: 123, to: true }],
      outcome: null,
    }),
    undefined,
  );

  // Unknown future outcome decodes as settled (not waiting)
  const unknownOutcome = parseExtensionChangeEntry({
    id: 'ext-future',
    action: 'switch',
    install: null,
    items: [{ kind: 'plugin', title: 'P', field: 'enabled', from: false, to: true }],
    outcome: { kind: 'queued_for_review' },
  });
  assert.ok(unknownOutcome);
  assert.equal(unknownOutcome.outcome?.kind, 'other');
  assert.equal(unknownOutcome.outcome?.rawKind, 'queued_for_review');
  assert.equal(extensionChangeWaits(unknownOutcome), false);
});

test('LiveSessions decodes extension_change entries, classifies OpenRequests, and stays standalone in ConversationRows', () => {
  const client = new LiveSessions('host-1', 'WorkMac');
  const wireEntries = [
    {
      id: 'ext-install-full',
      kind: 'extension_change',
      action: 'install',
      expiresAt: 12345,
      install: {
        kind: 'plugin',
        name: 'lint',
        title: 'Lint',
        version: '1.2.3',
        sourceKind: 'github',
        sourceLabel: 'github.com/example/lint',
        trust: 'external',
        risk: 'high',
        runtimeTier: 3,
        counts: { skills: 2, servers: 1, futureAsset: 4 },
        servers: [{ name: 'linter', type: 'stdio', runs: 'npx lint-mcp', extraServerField: true }],
        permissions: [
          { permission: 'network', risk: 'caution', extraPermField: 1 },
          { permission: 'read_files', risk: 'normal' },
        ],
        hasHooks: true,
        hasScript: true,
        unknownInstallField: { nested: true },
      },
      items: [],
      restore: null,
      outcome: null,
      unknownTopField: 'ignored',
    },
    {
      id: 'ext-install-minimal',
      kind: 'extension_change',
      action: 'install',
      install: {
        kind: 'skill',
        title: 'Minimal Skill',
        sourceLabel: 'Marketplace',
        trust: 'future_trust',
        risk: 'future_risk',
      },
      items: [],
      outcome: null,
    },
    {
      id: 'ext-switch',
      kind: 'extension_change',
      action: 'switch',
      expiresAt: 23456,
      install: null,
      items: [
        { kind: 'plugin', id: 'p1', title: 'Lint', field: 'enabled', from: false, to: true, extra: 1 },
        { kind: 'theme', id: 't1', title: 'Nord', field: 'theme', from: 'Light', to: 'Nord' },
        { kind: 'skill', title: 'Deploy', field: 'agents', from: 'All', to: 'Claude' },
      ],
      outcome: null,
    },
    {
      id: 'ext-missing-outcome',
      kind: 'extension_change',
      action: 'switch',
      expiresAt: 12345,
      install: null,
      items: [{ kind: 'plugin', id: 'p1', title: 'Lint', field: 'enabled', from: false, to: true }],
    },
    {
      id: 'ext-bad-action',
      kind: 'extension_change',
      action: 'remove',
      expiresAt: 12345,
      install: null,
      items: [],
      outcome: null,
    },
    {
      id: 'ext-install-missing-payload',
      kind: 'extension_change',
      action: 'install',
      expiresAt: 12345,
      install: null,
      items: [],
      outcome: null,
    },
    {
      id: 'ext-switch-empty-items',
      kind: 'extension_change',
      action: 'switch',
      expiresAt: 12345,
      install: null,
      items: [],
      outcome: null,
    },
    {
      id: 'ext-unknown-outcome',
      kind: 'extension_change',
      action: 'switch',
      expiresAt: 12345,
      install: null,
      items: [{ kind: 'plugin', id: 'p1', title: 'Lint', field: 'enabled', from: false, to: true }],
      outcome: { kind: 'future_outcome' },
    },
  ];

  const { thread } = openEntries(client, wireEntries);
  const byId = Object.fromEntries(thread.entries.map(e => [e.id, e]));

  assert.equal(byId['ext-install-full'].kind, 'extension_change');
  assert.equal(byId['ext-install-minimal'].kind, 'extension_change');
  assert.equal(byId['ext-switch'].kind, 'extension_change');
  assert.deepEqual(byId['ext-switch'].extensionChange?.items.map(i => i.to), [true, 'Nord', 'Claude']);
  assert.equal(byId['ext-missing-outcome'].kind, 'unsupported');
  assert.equal(byId['ext-bad-action'].kind, 'unsupported');
  assert.equal(byId['ext-install-missing-payload'].kind, 'unsupported');
  assert.equal(byId['ext-switch-empty-items'].kind, 'unsupported');
  assert.equal(byId['ext-unknown-outcome'].kind, 'extension_change');
  assert.equal(byId['ext-unknown-outcome'].extensionChange?.outcome?.kind, 'other');

  const waiting = waitingOpenRequests(thread.entries);
  const dock = dockOpenRequests(thread.entries);
  assert.deepEqual(waiting.map(r => r.entryId), ['ext-install-full', 'ext-install-minimal', 'ext-switch']);
  assert.deepEqual(dock.map(r => r.entryId), ['ext-install-full', 'ext-install-minimal', 'ext-switch']);
  assert.equal(waiting[0].kind, 'extension_change');
  assert.equal(waiting[0].closesOnExpire, true);
  assert.equal(waiting[0].expiresAt, 12345);
  assert.equal(waiting[1].expiresAt, undefined);
  assert.equal(isBatchSafePermission(waiting[0]), false);

  const rows = new ConversationRows().build(thread.entries);
  assert.ok(rows.find(r => !r.work && r.id === 'ext-install-full'));
});

test('LiveSessions.answerExtensionChange sends exact RPC params and handles host error responses', () => {
  const client = new LiveSessions('host-1', 'WorkMac');

  const confirmReq = client.answerExtensionChange('session-1', 'ext-1', 'confirm');
  assert.equal(confirmReq.method, 'market.answerExtensionChange');
  assert.deepEqual(confirmReq.params, {
    sessionId: 'session-1',
    entryId: 'ext-1',
    decision: 'confirm',
  });

  // Simulate host returning already_answered error
  const alreadyErr = client.receive({
    type: 'error',
    id: confirmReq.id,
    error: {
      code: 'not_found',
      message: 'Already answered',
      data: { reason: 'already_answered', device: { id: 'd2', name: 'MacBook' } },
    },
  });
  assert.equal(alreadyErr?.error?.code, 'not_found');
  assert.equal(alreadyErr?.error?.reason, 'already_answered');
  assert.deepEqual(
    classifyExtensionChangeError(alreadyErr?.error?.code, alreadyErr?.error?.reason, alreadyErr?.error?.message),
    { kind: 'already_answered', message: 'Already answered' },
  );

  const declineReq = client.answerExtensionChange('session-1', 'ext-1', 'decline');
  assert.equal(declineReq.method, 'market.answerExtensionChange');
  assert.deepEqual(declineReq.params, {
    sessionId: 'session-1',
    entryId: 'ext-1',
    decision: 'decline',
  });

  // Simulate host returning transient error
  const failErr = client.receive({
    type: 'error',
    id: declineReq.id,
    error: { code: 'internal', message: 'Host timed out' },
  });
  assert.deepEqual(
    classifyExtensionChangeError(failErr?.error?.code, failErr?.error?.reason, failErr?.error?.message),
    { kind: 'failed', message: 'Host timed out' },
  );
});

test('Card state machine covers in-flight, failure retry, already answered, device approval, and settled outcomes', () => {
  const baseEntry = parseExtensionChangeEntry({
    id: 'ext-state',
    kind: 'extension_change',
    action: 'install',
    expiresAt: 99999,
    install: {
      kind: 'plugin',
      title: 'Lint',
      sourceLabel: 'Marketplace',
      trust: 'verified',
      risk: 'caution',
    },
    items: [],
    outcome: null,
  });
  assert.ok(baseEntry);

  // 1. Initial waiting state
  let answer = createExtensionChangeAnswerState();
  let card = resolveExtensionChangeCardState(baseEntry, answer);
  assert.equal(card.kind, 'waiting');
  assert.equal(card.interactive, true);
  assert.equal(card.busy, false);

  // 2. Submit confirm -> in-flight (blocks duplicate taps)
  answer = beginExtensionChangeAnswer(baseEntry, answer, 'confirm');
  assert.equal(answer.phase, 'submitting');
  assert.equal(canSubmitExtensionChangeAnswer(baseEntry, answer), false);
  const dup = beginExtensionChangeAnswer(baseEntry, answer, 'decline');
  assert.equal(dup.decision, 'confirm');
  card = resolveExtensionChangeCardState(baseEntry, answer);
  assert.equal(card.kind, 'submitting');
  assert.equal(card.interactive, false);
  assert.equal(card.busy, true);

  // 3. RPC fails -> retryable error state
  answer = applyExtensionChangeRpcOutcome(answer, { kind: 'failed', message: 'Network drop' });
  card = resolveExtensionChangeCardState(baseEntry, answer);
  assert.equal(card.kind, 'failed_retry');
  assert.equal(card.interactive, true);
  assert.equal(card.canRetry, true);
  assert.equal(card.errorMessage, 'Network drop');
  assert.equal(canSubmitExtensionChangeAnswer(baseEntry, answer), true);

  // 4. Retry succeeds -> locally approved pending host echo
  answer = beginExtensionChangeAnswer(baseEntry, answer, 'confirm');
  answer = applyExtensionChangeRpcOutcome(answer, { kind: 'ok' });
  card = resolveExtensionChangeCardState(baseEntry, answer);
  assert.equal(card.kind, 'approved_pending');
  assert.equal(card.interactive, false);
  assert.equal(card.busy, true);

  // 5. Already answered elsewhere -> quiet disabled state (no retry)
  let otherAnswer = beginExtensionChangeAnswer(baseEntry, createExtensionChangeAnswerState(), 'confirm');
  otherAnswer = applyExtensionChangeRpcOutcome(otherAnswer, classifyExtensionChangeError('not_found', 'already_answered'));
  const alreadyCard = resolveExtensionChangeCardState(baseEntry, otherAnswer);
  assert.equal(alreadyCard.kind, 'already_answered');
  assert.equal(alreadyCard.interactive, false);
  assert.equal(alreadyCard.canRetry, false);
  assert.equal(canSubmitExtensionChangeAnswer(baseEntry, otherAnswer), false);

  // 6. Server device approval & all settled outcomes override local state
  const withDevice = { ...baseEntry, device: { id: 'd1', name: 'Phone' } };
  const approvedCard = resolveExtensionChangeCardState(withDevice, otherAnswer);
  assert.equal(approvedCard.kind, 'approved_pending');
  assert.equal(approvedCard.settled, true);
  assert.equal(approvedCard.deviceName, 'Phone');

  const cases = [
    [{ kind: 'done' }, 'installed', 'ok'],
    [{ kind: 'done', needsSetup: ['token'] }, 'needs_setup', 'ok'],
    [{ kind: 'done', undone: true }, 'undone', 'muted'],
    [{ kind: 'done', stale: true }, 'stale', 'muted'],
    [{ kind: 'declined' }, 'declined', 'danger'],
    [{ kind: 'expired' }, 'expired', 'muted'],
    [{ kind: 'ended' }, 'ended', 'muted'],
    [{ kind: 'failed', message: 'Disk full' }, 'failed_outcome', 'danger'],
    [{ kind: 'other', rawKind: 'future_state' }, 'other_outcome', 'muted'],
  ];
  for (const [outcome, expectedKind, expectedTone] of cases) {
    const st = resolveExtensionChangeCardState({ ...withDevice, outcome }, otherAnswer);
    assert.equal(st.kind, expectedKind);
    assert.equal(st.tone, expectedTone);
    assert.equal(st.settled, true);
    assert.equal(st.interactive, false);
  }

  // Switch done -> 'applied'
  const switchEntry = parseExtensionChangeEntry({
    id: 'ext-sw',
    action: 'switch',
    install: null,
    items: [{ kind: 'plugin', title: 'Lint', field: 'enabled', from: false, to: true }],
    outcome: { kind: 'done' },
  });
  assert.ok(switchEntry);
  assert.equal(resolveExtensionChangeCardState(switchEntry).kind, 'applied');
});

test('LiveSessions entry.update transitions extension_change from waiting to approved to settled', () => {
  const client = new LiveSessions('host-1', 'WorkMac');
  const initial = openEntries(client, [
    {
      id: 'ext-live',
      kind: 'extension_change',
      action: 'install',
      expiresAt: 99999,
      install: {
        kind: 'theme',
        title: 'Solarized',
        sourceLabel: 'Marketplace',
        trust: 'official',
        risk: 'low',
        activate: false,
      },
      items: [],
      outcome: null,
    },
  ]);
  assert.equal(waitingOpenRequests(initial.thread.entries).length, 1);

  const approved = client.receive({
    type: 'event',
    event: {
      type: 'session.patches',
      batch: {
        sessionId: 'session-1',
        from: 1,
        seq: 1,
        patches: [
          { op: 'entry.update', id: 'ext-live', changes: { device: { id: 'dev-1', name: 'Phone' } } },
        ],
      },
    },
  });
  assert.equal(approved.thread.entries[0].extensionChange?.device?.name, 'Phone');
  assert.equal(approved.thread.entries[0].extensionChange?.outcome, undefined);
  assert.equal(waitingOpenRequests(approved.thread.entries).length, 0);
  assert.equal(resolveExtensionChangeCardState(approved.thread.entries[0].extensionChange).kind, 'approved_pending');

  const settled = client.receive({
    type: 'event',
    event: {
      type: 'session.patches',
      batch: {
        sessionId: 'session-1',
        from: 2,
        seq: 2,
        patches: [
          { op: 'entry.update', id: 'ext-live', changes: { outcome: { kind: 'done', needsSetup: ['api_key'] } } },
        ],
      },
    },
  });
  assert.equal(settled.thread.entries[0].extensionChange?.outcome?.kind, 'done');
  assert.deepEqual(settled.thread.entries[0].extensionChange?.outcome?.needsSetup, ['api_key']);
  assert.equal(resolveExtensionChangeCardState(settled.thread.entries[0].extensionChange).kind, 'needs_setup');
});

test('YuyuExtensionChangeText formats EN and ZH preview rows, headings, actions, and settled lines', () => {
  const pluginEntry = parseExtensionChangeEntry({
    id: 'e-p',
    action: 'install',
    expiresAt: 1000,
    install: {
      kind: 'plugin',
      title: 'Lint',
      version: '2.0.0',
      sourceLabel: 'github.com/example/lint',
      trust: 'external',
      risk: 'high',
      runtimeTier: 3,
      counts: { servers: 1, skills: 2 },
      servers: [{ name: 'linter', runs: 'npx lint-mcp' }],
      permissions: [
        { permission: 'network', risk: 'caution' },
        { permission: 'read_files', risk: 'normal' },
      ],
      hasHooks: true,
      hasScript: true,
    },
    items: [],
    outcome: null,
  });
  assert.ok(pluginEntry);

  assert.equal(extensionChangeHeading(pluginEntry, 'en'), 'Install extension');
  assert.equal(extensionChangeHeading(pluginEntry, 'zh-CN'), '安装扩展');
  assert.equal(extensionChangeHeadline(pluginEntry, 'zh-CN'), '安装扩展 · Lint');
  assert.equal(extensionChangeConfirmLabel(pluginEntry, 'en'), 'Install');
  assert.equal(extensionChangeConfirmLabel(pluginEntry, 'zh-CN'), '安装');
  assert.equal(extensionChangeDeclineLabel('zh-CN'), '拒绝');
  assert.equal(extensionChangeRetryLabel('zh-CN'), '重试');
  assert.equal(extensionChangeInFlightLabel(pluginEntry, 'confirm', 'zh-CN'), '正在安装…');
  assert.equal(extensionChangeAlreadyAnsweredText('zh-CN'), '已在其他设备答复');
  assert.equal(extensionChangeErrorText(true, undefined, 'zh-CN'), '电脑已离线');
  assert.equal(extensionChangeInboxKindLabel('zh-CN'), '市场');
  assert.equal(extensionChangeSummary(pluginEntry, 'en'), 'Lint · 2.0.0 · github.com/example/lint');

  const enRows = extensionChangePreviewRows(pluginEntry, 'en');
  assert.deepEqual(enRows, [
    { label: 'Plugin', value: 'Lint' },
    { label: 'Source', value: 'github.com/example/lint · External' },
    { label: 'Version', value: '2.0.0' },
    { label: 'Risk', value: 'High' },
    { label: 'Runtime', value: 'Native code' },
    { label: 'Includes', value: 'Servers × 1, Skills × 2, Script, Hooks' },
    { label: 'MCP · linter', value: 'npx lint-mcp' },
    { label: 'Permissions', value: 'network (Caution), read_files' },
    { label: 'Runtime', value: 'Runs with your permissions' },
  ]);

  const zhRows = extensionChangePreviewRows(pluginEntry, 'zh-CN');
  assert.equal(zhRows[0].label, '插件');
  assert.equal(zhRows[1].value, 'github.com/example/lint · 外部');
  assert.equal(zhRows[zhRows.length - 1].value, '以你的权限运行');

  // Switch preview & settled line
  const switchEntry = parseExtensionChangeEntry({
    id: 'e-s',
    action: 'switch',
    install: null,
    items: [
      { kind: 'plugin', title: 'Lint', field: 'enabled', from: false, to: true },
      { kind: 'skill', title: 'Deploy', field: 'agents', from: 'All', to: 'Claude' },
    ],
    outcome: { kind: 'failed', message: 'Extension locked' },
  });
  assert.ok(switchEntry);
  assert.equal(extensionChangeHeading(switchEntry, 'zh-CN'), '更改扩展');
  assert.equal(extensionChangeConfirmLabel(switchEntry, 'zh-CN'), '应用');
  assert.deepEqual(extensionChangePreviewRows(switchEntry, 'en'), [
    { label: 'Plugin', value: 'Lint · Off → On' },
    { label: 'Skill', value: 'Deploy · Agents · All → Claude' },
  ]);
  const failedState = resolveExtensionChangeCardState(switchEntry);
  assert.equal(extensionChangeStatusLabel(failedState, 'zh-CN'), '失败');
  assert.equal(extensionChangeSettledLineText(switchEntry, failedState, 'zh-CN'), '失败 · Extension locked');
});
