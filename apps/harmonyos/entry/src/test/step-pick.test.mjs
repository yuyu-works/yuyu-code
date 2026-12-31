import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';

import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { load, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { attachmentsReady } from '../main/ets/state/AttachmentDraft.ts';
import { ComposerDrafts } from '../main/ets/state/ComposerDrafts.ts';
import { newSessionCommands } from '../main/ets/state/ComposerInput.ts';
import { WorkflowNote } from '../main/ets/state/WorkflowNote.ts';
import { friendlyErrorWords } from '../main/ets/state/ErrorWords.ts';
import { buildGitProjectPathParams } from '../main/ets/state/GitFilesProtocol.ts';
import {
  encodeStepPick,
  encodeTaskStart,
  parseStepPick,
  parseTaskView,
  parseWorkflowEntry,
} from '../main/ets/state/WorkflowProtocol.ts';
import { openApp } from './app-store.mjs';
import { workflowParts } from './workflow-parts.mjs';

function assertWireExact(actual, expected, label) {
  assert.deepEqual(actual, expected, label);
  if (expected !== null && typeof expected === 'object' && !Array.isArray(expected)) {
    assert.deepEqual(
      Object.keys(actual).sort(),
      Object.keys(expected).sort(),
      `key presence mismatch for ${label}`,
    );
    for (const key of Object.keys(expected)) {
      assert.deepEqual(actual[key], expected[key], `value mismatch for ${label}.${key}`);
    }
  }
}

test('shared step-pick samples match host phoneStepPick rules', () => {
  const fixture = JSON.parse(
    readFileSync(new URL('../../../../../src/shared/yuyu/step-pick-samples.json', import.meta.url), 'utf8'),
  );
  assert.equal(fixture.cases.length, 15);
  for (const sample of fixture.cases) {
    const pick = sample.pick === null ? null : parseStepPick(sample.pick);
    const own = sample.own === null ? null : parseStepPick(sample.own);
    const workflow = sample.workflow === null ? null : parseStepPick(sample.workflow);
    const next = kit.phoneStepPick(pick, own, workflow);
    const wire = encodeStepPick(next);
    assertWireExact(wire, sample.sent, sample.name);
  }
});

test('parseStepPick and encodeStepPick preserve omitted, null, valid, and unrecognized extra fields', () => {
  const rawPins = {
    omitted: { agentId: 'claude-code', model: 'sonnet', effort: null },
    cleared: {
      agentId: 'claude-code',
      model: 'opus',
      effort: 'high',
      fast: null,
      serviceTier: null,
      host: null,
      project: null,
      permissionMode: null,
    },
    valid: {
      agentId: 'claude-code',
      model: 'opus',
      effort: 'high',
      fast: false,
      serviceTier: 'ultrafast',
      host: 'studio',
      project: '/srv/api',
      permissionMode: 'ask',
    },
    unrecognized: {
      agentId: 'codex',
      model: 'gpt',
      effort: null,
      fast: 'turbo',
      serviceTier: 42,
      host: ['a', 'b'],
      project: { nested: true },
      permissionMode: 99,
    },
  };

  const withBroken = { ...rawPins, brokenBool: false, brokenEmpty: {} };
  const wfEntry = parseWorkflowEntry(
    {
      id: 'ship',
      source: 'user',
      name: 'Ship',
      approval: 'approved',
      hash: 'h1',
      problems: [],
      pins: withBroken,
    },
    'h1',
  );
  assert.ok(wfEntry);
  assert.deepEqual(Object.keys(wfEntry.pins).sort(), Object.keys(rawPins).sort());

  const taskView = parseTaskView(
    {
      id: 't-1',
      projectPath: '/srv/api',
      title: 'Ship',
      workflowId: 'ship',
      workflowName: 'Ship',
      status: 'running',
      steps: [],
      agents: [],
      pins: withBroken,
      stepOverrides: withBroken,
      stepModel: { mode: 'locked', pick: rawPins.unrecognized },
      rounds: [],
      waiting: [],
      arrows: [],
      needs: [],
    },
    'h1',
    'Mac',
  );
  assert.ok(taskView);
  assert.deepEqual(Object.keys(taskView.pins ?? {}).sort(), Object.keys(rawPins).sort());
  assert.deepEqual(taskView.lockedPick, wfEntry.pins.unrecognized);

  for (const [name, expected] of Object.entries(rawPins)) {
    const fromWf = wfEntry.pins[name];
    const fromTask = taskView.pins[name];
    assert.deepEqual(fromWf, fromTask, `WorkflowEntry vs TaskView mismatch for ${name}`);
    assertWireExact(encodeStepPick(fromWf), expected, `encodeStepPick(${name})`);
  }

  const startWire = encodeTaskStart({
    projectPath: '/srv/api',
    workflowId: 'ship',
    text: 'Go',
    pace: 'balanced',
    agentId: 'claude-code',
    options: {},
    pins: wfEntry.pins,
  });
  for (const [name, expected] of Object.entries(rawPins)) {
    assertWireExact(startWire.pins[name], expected, `encodeTaskStart.pins.${name}`);
  }
});

test('encodeTaskStart encodes omitted, false, and object worktree choices', () => {
  const baseInput = {
    projectPath: '/srv/api',
    workflowId: 'ship',
    text: 'Go',
    agentId: 'claude-code',
    options: {},
  };
  const omitted = encodeTaskStart(baseInput);
  assert.equal('pace' in omitted, false);
  assert.equal('worktree' in omitted, false);

  const local = encodeTaskStart({ ...baseInput, worktree: false });
  assert.equal(local.worktree, false);

  const autoBranch = encodeTaskStart({ ...baseInput, worktree: { base: 'dev' } });
  assertWireExact(autoBranch.worktree, { base: 'dev' }, 'encodeTaskStart.worktree auto');

  const namedBranch = encodeTaskStart({ ...baseInput, worktree: { base: 'dev', branch: 'feat/task' } });
  assertWireExact(namedBranch.worktree, { base: 'dev', branch: 'feat/task' }, 'encodeTaskStart.worktree named');
});

test('ComposerDrafts saves and restores all five extra StepPick fields and still reads legacy drafts', async () => {
  const saved = new Map();
  const storage = {
    read: (id) => saved.get(id) ?? '',
    async write(id, encoded) {
      if (encoded === null) saved.delete(id);
      else saved.set(id, encoded);
    },
    async removePrefix() {},
  };

  const fullPin = parseStepPick({
    agentId: 'claude-code',
    model: 'sonnet',
    effort: 'high',
    fast: false,
    serviceTier: 'ultrafast',
    host: null,
    project: '/srv/api',
    permissionMode: 'ask',
  });
  const weirdPin = parseStepPick({
    agentId: 'codex',
    model: null,
    effort: null,
    fast: 'turbo',
    host: ['a', 1],
  });

  const writer = new ComposerDrafts(storage, () => {}, 10);
  writer.open('new-session');
  writer.type('new-session', 'Ship it');
  writer.change('new-session', {
    options: {
      workflowId: 'ship',
      pins: { build: fullPin, review: weirdPin },
    },
  });
  assert.equal(await writer.save('new-session'), true);

  const reader = new ComposerDrafts(storage, () => {}, 10);
  const restored = reader.load('new-session').options;
  assert.ok(restored?.pins?.build);
  assertWireExact(encodeStepPick(restored.pins.build), encodeStepPick(fullPin), 'draft build pin');
  assertWireExact(encodeStepPick(restored.pins.review), encodeStepPick(weirdPin), 'draft review pin');
  assert.equal(Object.prototype.hasOwnProperty.call(restored.pins.build.extra, 'host'), true);
  assert.equal(restored.pins.build.extra.host, null);
  assert.equal(Object.prototype.hasOwnProperty.call(restored.pins.review.extra, 'project'), false);

  // Legacy draft without extra fields still loads cleanly.
  saved.set(
    'legacy-draft',
    JSON.stringify({
      text: 'Old task',
      held: [],
      options: {
        workflowId: 'ship',
        pins: { build: { agentId: 'claude-code', model: 'opus', effort: null } },
      },
    }),
  );
  const legacy = new ComposerDrafts(storage, () => {}, 10).load('legacy-draft');
  assert.deepEqual(legacy.options?.pins?.build, { agentId: 'claude-code', model: 'opus', effort: null });
});

test('TaskScreen, WorkflowDetailPage, and NewSessionPage apply phoneStepPick and isolate pinForEveryTask', async () => {
  const wfPin = parseStepPick({
    agentId: 'claude-code',
    model: 'opus',
    effort: 'high',
    fast: true,
    serviceTier: 'ultrafast',
    host: 'studio',
    project: '/srv/wf',
    permissionMode: 'ask',
  });
  const taskPin = parseStepPick({
    agentId: 'claude-code',
    model: 'opus',
    effort: 'high',
    fast: false,
    host: 'mini',
    project: '/srv/task',
    permissionMode: 'read-only',
  });
  const picked = { agentId: 'claude-code', model: 'sonnet', effort: null };
  const otherPicked = { agentId: 'codex', model: 'gpt', effort: null };

  // 1. TaskScreen.ets
  let taskSheetProps;
  const taskParts = workflowParts({
    StepPickSheet: (props) => { taskSheetProps = props; },
  });
  const { TaskScreen } = load('pages/TaskScreen.ets', taskParts);
  const taskPinCalls = [];
  const wfPinCalls = [];
  const step = { id: 'build', name: 'Build', by: 'agent', handIn: 'outcome', outcomes: [], youReview: false, reviewOf: [], tools: { mcp: [], skills: [] } };
  const summary = {
    id: 't-1', hostId: 'h1', hostName: 'Mac', title: 'Ship', status: 'running',
    workflowId: 'ship', workflowName: 'Ship', projectPath: '/srv/wf', steps: [], agents: [],
  };
  let currentTaskPins = { build: taskPin };
  const taskStore = {
    isHostConnected: () => true, isHostCutOff: () => false, hostById: () => ({ id: 'h1', name: 'Mac' }),
    hostSignal: () => 'connected', findSession: () => undefined, agentDisplayName: (_, id) => id,
    gitStatusByKey: {}, textSizeIndex: 2, activeThread: { entries: [] }, workflowNoteRevision: 0,
    workflowNote: () => new WorkflowNote('note', new ComposerDrafts({ read: () => '', write: async () => {}, removePrefix: async () => {} }, () => {}), async () => false, () => 'r1', () => {}),
    tasks: [summary],
    taskViewFor: () => ({ summary, rounds: [], needs: [], pins: currentTaskPins, fullWorkflow: { name: 'Ship', steps: [step], locales: {} } }),
    workflowFor: (hostId, id) => (hostId === 'h1' && id === 'ship' ? { id: 'ship', hostId: 'h1', pins: { build: wfPin } } : undefined),
    pinTaskStep: async (hostId, taskId, stepId, pick) => { taskPinCalls.push({ hostId, taskId, stepId, wire: encodeStepPick(pick) }); },
    pinWorkflowStep: async (hostId, wfId, stepId, pick) => { wfPinCalls.push({ hostId, wfId, stepId, wire: encodeStepPick(pick) }); },
    showToast() {},
  };
  const taskPage = Object.assign(new TaskScreen.struct(), {
    hostId: 'h1', taskId: 't-1', store: taskStore, palette: { desk: '#fff', app: '#fff' },
    pickingStep: step,
  });
  textOn(taskPage);
  assert.ok(taskSheetProps);
  // Confirm with pinForEveryTask = true: task keeps task's 5 fields, workflow keeps workflow's 5 fields (no task host/project/permission leak!).
  taskSheetProps.onConfirm(picked, true);
  await settle();
  assertWireExact(
    taskPinCalls[0].wire,
    {
      host: 'mini',
      project: '/srv/task',
      permissionMode: 'read-only',
      fast: false,
      agentId: 'claude-code',
      model: 'sonnet',
      effort: null,
    },
    'TaskScreen pinTaskStep with own task pin',
  );
  assertWireExact(
    wfPinCalls[0].wire,
    {
      host: 'studio',
      project: '/srv/wf',
      permissionMode: 'ask',
      fast: true,
      serviceTier: 'ultrafast',
      agentId: 'claude-code',
      model: 'sonnet',
      effort: null,
    },
    'TaskScreen pinWorkflowStep pinForEveryTask',
  );

  // Task has no own pin yet -> takes only speed from workflow, not host/project/permissionMode.
  currentTaskPins = {};
  taskPage.pickingStep = step;
  textOn(taskPage);
  taskSheetProps.onConfirm(picked, false);
  await settle();
  assertWireExact(
    taskPinCalls[1].wire,
    {
      fast: true,
      serviceTier: 'ultrafast',
      agentId: 'claude-code',
      model: 'sonnet',
      effort: null,
    },
    'TaskScreen pinTaskStep without own pin',
  );

  // 2. WorkflowDetailPage.ets
  let detailSheetProps;
  const detailBase = workflowParts({
    friendlyErrorWords,
    StepPickSheet: (props) => { detailSheetProps = props; },
  });
  const detailParts = { ...detailBase, ...load('theme/MarketplaceStrings.ets', detailBase) };
  const { WorkflowDetailPage } = load('pages/WorkflowDetailPage.ets', detailParts);
  const detailWfCalls = [];
  const wfEntry = {
    id: 'ship', hostId: 'h1', source: 'user', name: 'Ship', approval: 'approved', hash: 'h1',
    problems: [], pins: { build: wfPin }, workflow: { name: 'Ship', description: '', steps: [step], locales: {}, sendBackLimit: 3 },
  };
  const detailStore = {
    isHostConnected: () => true, hostById: () => ({ id: 'h1', name: 'Mac' }),
    agentDisplayName: (_, id) => id,
    modelLineFor: (_, __, m) => m ?? '',
    formatEffortChoiceLabel: (_, __, ___, ef) => ef ?? '',
    tasks: [],
    workflowFor: () => wfEntry,
    pinWorkflowStep: async (hostId, wfId, stepId, pick) => {
      detailWfCalls.push({ hostId, wfId, stepId, wire: encodeStepPick(pick) });
      return wfEntry;
    },
    showToast() {},
  };
  const detailPage = Object.assign(new WorkflowDetailPage.struct(), {
    hostId: 'h1', workflowId: 'ship', store: detailStore, palette: { desk: '#fff', app: '#fff' },
    pickingStep: step,
  });
  textOn(detailPage);
  assert.ok(detailSheetProps);
  detailSheetProps.onConfirm(otherPicked);
  await settle();
  assertWireExact(
    detailWfCalls[0].wire,
    {
      host: 'studio',
      project: '/srv/wf',
      permissionMode: 'ask',
      agentId: 'codex',
      model: 'gpt',
      effort: null,
    },
    'WorkflowDetailPage pinWorkflowStep different agent',
  );

  // 3. NewSessionPage.ets StepPickSheet
  let nsSheetProps;
  const nsSheetParts = {
    ...kit, ...load('theme/WorkflowStrings.ets'), ...load('theme/ProjectStrings.ets'), scaledFont: (n) => n,
  };
  const { resolveNewWorktree, resolveTaskWorktree } = load('components/WorktreeSheet.ets', nsSheetParts);
  const { NewSessionPage } = load('pages/NewSessionPage.ets', {
    ...workflowParts(), attachmentsReady, ATTACHMENT_COUNT: 10, buildGitProjectPathParams, resolveNewWorktree, resolveTaskWorktree,
    newSessionCommands,
    StepPickSheet: (props) => { nsSheetProps = props; },
  });
  const nsWfCalls = [];
  const { store: nsStore } = openApp(new Map(), { writeAppearancePref() {} });
  Object.assign(nsStore, {
    workflowsLoadedByHost: { h1: true },
    workflows: [wfEntry],
    pinWorkflowStep: async (hostId, wfId, stepId, pick) => {
      nsWfCalls.push({ hostId, wfId, stepId, wire: encodeStepPick(pick) });
      return wfEntry;
    },
  });
  const nsPage = Object.assign(new NewSessionPage.struct(), {
    store: nsStore, hosts: nsStore.hosts, visible: true, hostId: 'h1', agentId: 'claude-code',
    modeTab: 'workflow', optionsReady: true, selectedWorkflowId: 'ship',
    projectPath: '/srv/wf', projects: [{ path: '/srv/wf' }],
    palette: { desk: '#fff', app: '#fff', card: '#fff', ink: '#111', ink2: '#444', ink3: '#666', line: '#ddd', subtle: '#eee' },
    strings: { language: 'en', nsStartFailed: 'Failed', nsClose: 'Close' },
    pickingStep: step,
  });
  textOn(nsPage);
  assert.ok(nsSheetProps);
  nsSheetProps.onConfirm(picked, true);
  await settle();
  assertWireExact(
    encodeStepPick(nsPage.taskPins.build),
    {
      fast: true,
      serviceTier: 'ultrafast',
      agentId: 'claude-code',
      model: 'sonnet',
      effort: null,
    },
    'NewSessionPage taskPins keeps only speed from workflow',
  );
  assertWireExact(
    nsWfCalls[0].wire,
    {
      host: 'studio',
      project: '/srv/wf',
      permissionMode: 'ask',
      fast: true,
      serviceTier: 'ultrafast',
      agentId: 'claude-code',
      model: 'sonnet',
      effort: null,
    },
    'NewSessionPage pinForEveryTask keeps workflow own 5 fields',
  );
});

function makeNewSessionFixture({
  modeTab = 'workflow',
  agentId = 'claude-code',
  modeOptionId = 'mode',
  modeChoices = [
    { value: 'default', name: 'Default' },
    { value: 'acceptEdits', name: 'Accept edits' },
    { value: 'auto', name: 'Auto' },
    { value: 'bypassPermissions', name: 'Bypass' },
  ],
  givenMode = 'auto',
  startMode = undefined,
  preparedMode = undefined,
  wfPins = {},
  taskPins = {},
  pickedMode = undefined,
  pickedCollab = undefined,
  hostVersion = '0.2.19',
} = {}) {
  const sheetParts = {
    ...kit, ...load('theme/WorkflowStrings.ets'), ...load('theme/ProjectStrings.ets'), scaledFont: (n) => n,
  };
  const { resolveNewWorktree, resolveTaskWorktree } = load('components/WorktreeSheet.ets', sheetParts);
  const { NewSessionPage } = load('pages/NewSessionPage.ets', {
    ...kit, attachmentsReady, ATTACHMENT_COUNT: 10, buildGitProjectPathParams, resolveNewWorktree, resolveTaskWorktree,
  });

  const { store } = openApp(new Map(), { writeAppearancePref() {} });
  if (store.hosts[0]) store.hosts[0].version = hostVersion;
  const requests = [];
  store.clients.get('h1').call = async (request) => {
    requests.push(request);
    if (request.method === 'tasks.start') return { id: 't-new', rounds: [] };
    if (request.method === 'sessions.create') return { sessionId: 's-new' };
    return {};
  };

  const config = [
    {
      id: 'model',
      name: 'Model',
      category: 'model',
      type: 'select',
      value: 'opus',
      choices: [{ value: 'opus', name: 'Opus' }, { value: 'sonnet', name: 'Sonnet' }],
    },
    {
      id: 'effort',
      name: 'Effort',
      category: 'thought_level',
      type: 'select',
      value: 'high',
      choices: [{ value: 'medium', name: 'Medium' }, { value: 'high', name: 'High' }],
    },
    {
      id: 'collaboration_mode',
      name: 'Collaboration',
      category: 'other',
      type: 'select',
      value: 'default',
      choices: [{ value: 'default', name: 'Default' }, { value: 'plan', name: 'Plan' }],
    },
    {
      id: modeOptionId,
      name: 'Mode',
      category: 'mode',
      type: 'select',
      value: givenMode,
      choices: modeChoices,
    },
  ];
  const agentOptEntry = { agentId, config, startMode };
  const preparedCfg = preparedMode !== undefined
    ? config.map((o) => (o.id === modeOptionId ? { ...o, value: preparedMode } : o))
    : undefined;

  Object.assign(store, {
    hostAgentsByHost: { h1: [{ id: agentId }] },
    hostRichAgentsByHost: { h1: [{ id: agentId, account: { id: 'acct-1' } }] },
    agentOptionsByHost: { h1: [agentOptEntry] },
    listedAgentOptions: (hId, agId) => (hId === 'h1' && agId === agentId ? agentOptEntry : undefined),
    workflowsLoadedByHost: { h1: true },
    workflows: [{ hostId: 'h1', id: 'ship', approval: 'approved', workflow: { name: 'Ship', steps: [] }, problems: [], pins: wfPins }],
    upsertTask() {},
    upsertTaskView() {},
  });

  const picks = new Map();
  if (pickedMode !== undefined) picks.set(modeOptionId, pickedMode);
  if (pickedCollab !== undefined) picks.set('collaboration_mode', pickedCollab);

  const page = Object.assign(new NewSessionPage.struct(), {
    store,
    hosts: store.hosts,
    visible: true,
    hostId: 'h1',
    agentId,
    modeTab,
    optionsReady: true,
    agents: store.hostAgentsByHost.h1,
    selectedWorkflowId: 'ship',
    prompt: 'Run this',
    projectPath: '/srv/wf',
    projects: [{ path: '/srv/wf' }],
    picks,
    taskPins,
    strings: { language: 'en', nsStartFailed: 'Failed' },
    currentPreparedConfig: () => preparedCfg,
    canPickWorktree: () => false,
    onCreatedTask() {},
    onCreated() {},
  });
  return { page, store, requests };
}

test('NewSessionPage startTask sends only taskPins and omits pins when nothing was overridden', async () => {
  const wfPins = {
    plan: parseStepPick({ agentId: 'claude-code', model: 'opus', effort: 'high', host: 'studio' }),
    review: parseStepPick({ agentId: 'codex', model: 'gpt', effort: null, permissionMode: 'ask' }),
  };

  // Override 1 of 2 pinned steps -> sends only the 1 overridden step.
  const oneOverride = makeNewSessionFixture({
    wfPins,
    taskPins: { review: parseStepPick({ agentId: 'claude-code', model: 'sonnet', effort: null, fast: true }) },
  });
  await oneOverride.page.start();
  assert.equal(oneOverride.requests.length, 1);
  assert.equal(oneOverride.requests[0].method, 'tasks.start');
  assert.deepEqual(Object.keys(oneOverride.requests[0].params.pins), ['review']);
  assertWireExact(
    oneOverride.requests[0].params.pins.review,
    { fast: true, agentId: 'claude-code', model: 'sonnet', effort: null },
    'only overridden step sent',
  );

  // Override 0 of 2 pinned steps -> omits pins completely.
  const noOverride = makeNewSessionFixture({ wfPins, taskPins: {} });
  await noOverride.page.start();
  assert.equal(noOverride.requests.length, 1);
  assert.equal(noOverride.requests[0].method, 'tasks.start');
  assert.equal(Object.prototype.hasOwnProperty.call(noOverride.requests[0].params, 'pins'), false);
});

test('NewSessionPage workflow start filters mode by all 12 table cases while preserving normal sessions and other options', async () => {
  const choicesOf = (vals) => vals.map((v) => ({ value: v, name: v }));
  const cases = [
    { agentId: 'claude-code', optionId: 'mode', vals: ['default', 'acceptEdits', 'auto', 'bypassPermissions'], given: 'auto', picked: undefined, kept: false },
    { agentId: 'claude-code', optionId: 'mode', vals: ['default', 'acceptEdits', 'auto', 'bypassPermissions'], given: 'auto', picked: 'default', kept: true },
    { agentId: 'claude-code', optionId: 'mode', vals: ['default', 'acceptEdits', 'auto', 'bypassPermissions'], given: 'default', picked: 'auto', kept: false },
    { agentId: 'claude-code', optionId: 'mode', vals: ['default', 'acceptEdits', 'auto', 'bypassPermissions'], given: 'auto', picked: 'auto', kept: true },
    { agentId: 'claude-code~work', optionId: 'mode', vals: ['default', 'acceptEdits', 'auto', 'bypassPermissions'], given: 'acceptEdits', picked: 'bypassPermissions', kept: false },
    { agentId: 'codex', optionId: 'mode', vals: ['read-only', 'workspace-write', 'agent', 'agent-full-access'], given: 'agent', picked: 'read-only', kept: true },
    { agentId: 'droid', optionId: 'autonomy_level', vals: ['spec', 'normal', 'auto-low', 'auto-medium', 'auto-high'], given: 'auto-high', picked: 'normal', kept: true },
    { agentId: 'opencode', optionId: 'mode', vals: ['plan', 'build', 'yolo'], given: 'build', picked: 'plan', kept: true },
    { agentId: 'opencode', optionId: 'mode', vals: ['plan', 'build', 'yolo'], given: 'plan', picked: 'build', kept: true },
    { agentId: 'opencode', optionId: 'mode', vals: ['plan', 'build', 'yolo'], given: 'build', picked: 'yolo', kept: false },
    { agentId: 'kimi', optionId: 'mode', vals: ['default', 'auto'], given: 'default', picked: 'auto', kept: false },
    { agentId: 'kimi', optionId: 'mode', vals: ['default', 'auto'], given: 'auto', picked: 'default', kept: true },
  ];

  for (const c of cases) {
    const label = `${c.agentId} ${c.given}->${String(c.picked)}`;
    const run = makeNewSessionFixture({
      modeTab: 'workflow',
      agentId: c.agentId,
      modeOptionId: c.optionId,
      modeChoices: choicesOf(c.vals),
      givenMode: c.vals[0],
      startMode: c.given,
      pickedMode: c.picked,
      pickedCollab: 'plan',
    });
    await run.page.start();
    assert.equal(run.requests.length, 1, label);
    assert.equal(run.requests[0].method, 'tasks.start', label);
    const opts = run.requests[0].params.options;
    if (c.kept) {
      assert.equal(opts[c.optionId], c.picked, `expected keep for ${label}`);
    } else {
      assert.equal(Object.prototype.hasOwnProperty.call(opts, c.optionId), false, `expected drop for ${label}`);
    }
    // collaboration_mode, model, and effort always stay intact.
    assert.equal(opts.collaboration_mode, 'plan', label);
    assert.equal(opts.model, 'opus', label);
    assert.equal(opts.effort, 'high', label);
  }

  // Normal sessions still send mode unchanged (even unpicked or broader).
  for (const pickedMode of [undefined, 'bypassPermissions']) {
    const chat = makeNewSessionFixture({
      modeTab: 'session',
      agentId: 'claude-code',
      givenMode: 'default',
      pickedMode,
      pickedCollab: 'plan',
    });
    await chat.page.start();
    assert.equal(chat.requests.length, 1);
    assert.equal(chat.requests[0].method, 'sessions.create');
    assert.equal(chat.requests[0].params.options.mode, pickedMode ?? 'default');
    assert.equal(chat.requests[0].params.options.collaboration_mode, 'plan');
    assert.equal(chat.requests[0].params.options.model, 'opus');
    assert.equal(chat.requests[0].params.options.effort, 'high');
  }

  // Prepared session mutated to a broader mode does not override the computer's default baseline.
  const mutated = makeNewSessionFixture({
    modeTab: 'workflow',
    agentId: 'claude-code',
    givenMode: 'default',
    startMode: 'default',
    preparedMode: 'auto',
    pickedMode: 'auto',
  });
  await mutated.page.start();
  assert.equal(mutated.requests.length, 1);
  assert.equal(Object.prototype.hasOwnProperty.call(mutated.requests[0].params.options, 'mode'), false);

  // Explicit read-only guard stays strict: withdrawn read-only still blocks workflow start.
  const roBlocked = makeNewSessionFixture({
    modeTab: 'workflow',
    agentId: 'codex',
    modeChoices: choicesOf(['workspace-write', 'agent']),
    givenMode: 'agent',
    pickedMode: 'read-only',
  });
  assert.equal(roBlocked.page.canStartWorkflow(), false);
  await roBlocked.page.start();
  assert.equal(roBlocked.requests.length, 0);
});
