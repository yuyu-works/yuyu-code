// Workflow outcome localization (parsing, lookup, UI display vs raw submission) and back-arrow label collision layout.

import test from 'node:test';
import assert from 'node:assert/strict';
import * as kit from '../main/ets/index.ts';
import { ownAnswers } from '../../../entry/src/main/ets/state/HostSessions.ts';
import {
  parseTaskView,
  parseWorkflowDefinition,
} from '../../../entry/src/main/ets/state/WorkflowProtocol.ts';
import { workflowParts } from '../../../entry/src/test/workflow-parts.mjs';
import { all, controls, load, open, textOn } from './ets-page.mjs';

const workflowStrings = load('theme/WorkflowStrings.ets', { ...kit });
const pageParts = workflowParts({ resolveProtectedPalette: () => ({}) });
const { TaskDock, taskNeedKey } = load('components/TaskDock.ets', pageParts);
const { TaskFlowchart } = load('components/TaskFlowchart.ets', pageParts);
const { WorkflowStepDetails } = load('components/WorkflowStepCard.ets', pageParts);
/** Of a workflow that no conversation started. */
const chartProps = { rows: [], source: { kind: 'none', tied: false }, palette: {}, isDark: false };

const FRONTEND_BACKEND_RAW = {
  format: 1,
  name: 'Frontend + Backend',
  description: 'Split frontend and backend work, then verify, review and ship.',
  sendBackLimit: 3,
  locales: {
    'zh-CN': {
      name: '前端 + 后端',
      steps: {
        split: '拆分',
        frontend: '前端',
        backend: '后端',
        integration: '集成测试',
        'code-review': '代码审查',
        ship: '发布',
      },
      outcomes: {
        split: { Done: '完成' },
        frontend: { Done: '完成' },
        backend: { Done: '完成' },
        integration: {
          Done: '完成',
          'Frontend problem': '前端有问题',
          'Backend problem': '后端有问题',
        },
        'code-review': {
          Done: '完成',
          'Changes needed': '需要修改',
        },
        ship: {
          Done: '完成',
          'Changes needed': '需要修改',
        },
      },
    },
  },
  steps: [
    {
      id: 'split',
      name: 'Split',
      prompt: 'Split the work.',
      by: 'agent',
      handIn: 'document',
      outcomes: [{ name: 'Done', to: ['frontend', 'backend'] }],
      youReview: false,
      reviewOf: [],
      tools: { mcp: [], skills: [] },
    },
    {
      id: 'frontend',
      name: 'Frontend',
      prompt: 'Build frontend.',
      by: 'agent',
      handIn: 'note',
      outcomes: [{ name: 'Done', to: ['integration'] }],
      youReview: false,
      reviewOf: [],
      tools: { mcp: [], skills: [] },
    },
    {
      id: 'backend',
      name: 'Backend',
      prompt: 'Build backend.',
      by: 'agent',
      handIn: 'note',
      outcomes: [{ name: 'Done', to: ['integration'] }],
      youReview: false,
      reviewOf: [],
      tools: { mcp: [], skills: [] },
    },
    {
      id: 'integration',
      name: 'Integration test',
      prompt: 'Verify integration.',
      by: 'agent',
      handIn: 'outcome',
      outcomes: [
        { name: 'Done', to: ['code-review'] },
        { name: 'Frontend problem', to: ['frontend'], limit: 2 },
        { name: 'Backend problem', to: ['backend'], limit: 2 },
      ],
      youReview: false,
      reviewOf: [],
      tools: { mcp: [], skills: [] },
    },
    {
      id: 'code-review',
      name: 'Code review',
      prompt: 'Review all changes.',
      by: 'agent',
      handIn: 'outcome',
      outcomes: [
        { name: 'Done', to: ['ship'] },
        { name: 'Changes needed', to: ['split'], limit: 3 },
      ],
      youReview: false,
      reviewOf: ['frontend', 'backend'],
      tools: { mcp: [], skills: [] },
    },
    {
      id: 'ship',
      name: 'Ship',
      prompt: 'Ship the change.',
      by: 'agent',
      handIn: 'outcome',
      outcomes: [
        { name: 'Done', to: [], end: 'done' },
        { name: 'Changes needed', to: ['split'], limit: 2 },
      ],
      youReview: false,
      reviewOf: [],
      tools: { mcp: [], skills: [] },
    },
  ],
};

function rectsIntersect(a, b) {
  return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
}

test('WorkflowProtocol parses locales.outcomes and workflowOutcomeDisplayName localizes with fallback', () => {
  const wf = parseWorkflowDefinition(FRONTEND_BACKEND_RAW);
  assert.ok(wf !== undefined);
  assert.equal(wf.locales['zh-CN']?.outcomes?.integration?.['Frontend problem'], '前端有问题');
  assert.equal(wf.locales['zh-CN']?.outcomes?.['code-review']?.['Changes needed'], '需要修改');

  assert.equal(typeof kit.workflowOutcomeDisplayName, 'function');
  assert.equal(kit.workflowOutcomeDisplayName(wf, 'integration', 'Frontend problem', 'zh-CN'), '前端有问题');
  assert.equal(kit.workflowOutcomeDisplayName(wf, 'code-review', 'Changes needed', 'zh-CN'), '需要修改');
  assert.equal(kit.workflowOutcomeDisplayName(wf, 'integration', 'Unknown outcome', 'zh-CN'), 'Unknown outcome');
  assert.equal(kit.workflowOutcomeDisplayName(wf, 'missing-step', 'Done', 'zh-CN'), 'Done');
  assert.equal(kit.workflowOutcomeDisplayName(wf, 'integration', 'Frontend problem', 'fr'), 'Frontend problem');
  assert.equal(kit.workflowOutcomeDisplayName(wf, 'integration', 'Frontend problem'), 'Frontend problem');
  assert.equal(kit.workflowOutcomeDisplayName(wf, 'integration', 'constructor', 'zh-CN'), 'constructor');
  assert.equal(kit.workflowOutcomeDisplayName(wf, 'constructor', 'toString', 'zh-CN'), 'toString');
});

test('the dock, a step\'s earlier rounds and the chart display localized outcomes while keeping raw names for matching and answers', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const personWorkflow = {
    ...FRONTEND_BACKEND_RAW,
    locales: {
      'zh-CN': {
        ...FRONTEND_BACKEND_RAW.locales['zh-CN'],
        steps: { ...FRONTEND_BACKEND_RAW.locales['zh-CN'].steps, decide: '决定' },
        outcomes: {
          ...FRONTEND_BACKEND_RAW.locales['zh-CN'].outcomes,
          decide: { 'Fix them now': '现在修复', 'Keep the report': '保留报告' },
        },
      },
    },
    steps: [
      ...FRONTEND_BACKEND_RAW.steps,
      {
        id: 'decide',
        name: 'Decide',
        prompt: 'Choose next step.',
        by: 'you',
        handIn: 'outcome',
        outcomes: [
          { name: 'Fix them now', to: ['split'] },
          { name: 'Keep the report', to: [], end: 'done' },
        ],
        youReview: false,
        reviewOf: [],
        tools: { mcp: [], skills: [] },
      },
    ],
  };

  const view = parseTaskView(
    {
      id: 't1',
      title: 'Feature',
      status: 'running',
      text: 'Build both sides.',
      workflow: personWorkflow,
      steps: [
        { id: 'split', name: 'Split', state: 'done', rounds: 1 },
        { id: 'frontend', name: 'Frontend', state: 'done', rounds: 1 },
        { id: 'backend', name: 'Backend', state: 'done', rounds: 1 },
        { id: 'integration', name: 'Integration test', state: 'done', rounds: 1 },
        { id: 'code-review', name: 'Code review', state: 'done', rounds: 1 },
        { id: 'ship', name: 'Ship', state: 'not_reached', rounds: 0 },
        { id: 'decide', name: 'Decide', state: 'needs_you', rounds: 1 },
      ],
      rounds: [
        { id: 'r1', stepId: 'integration', n: 1, state: 'reviewing', outcome: 'Frontend problem', note: 'Button misaligned' },
        { id: 'r2', stepId: 'code-review', sessionId: 'old-review', n: 1, state: 'done', outcome: 'Changes needed', note: 'Fix edge case' },
        { id: 'r3', stepId: 'decide', n: 1, state: 'person' },
        { id: 'r4', stepId: 'code-review', n: 2, state: 'done', outcome: 'Done' },
      ],
      arrows: [
        { from: 'code-review', outcome: 'Changes needed', to: ['split'], back: true, taken: 1, limit: 3 },
      ],
      needs: [
        { kind: 'review', stepId: 'integration', roundId: 'r1' },
        { kind: 'person', stepId: 'decide', roundId: 'r3' },
      ],
    },
    'mac',
    'Mac',
  );
  assert.ok(view !== undefined);

  // TaskDock: review card shows localized outcome; person choice shows localized label but submits raw outcome name.
  const reviewPage = open(TaskDock, {
    taskView: view,
    shownNeed: taskNeedKey(view.needs[0]),
    hostId: 'mac',
    hostOnline: true,
    busy: false,
    palette: {},
    lang: 'zh-CN',
    isDark: false,
  });
  assert.match(String(textOn(reviewPage)), /前端有问题\nButton misaligned/);

  const answers = [];
  const personPage = open(TaskDock, {
    taskView: view,
    shownNeed: taskNeedKey(view.needs[1]),
    hostId: 'mac',
    hostOnline: true,
    busy: false,
    palette: {},
    lang: 'zh-CN',
    isDark: false,
    onAnswer: (...args) => answers.push(args),
  });
  const dockText = String(textOn(personPage));
  assert.match(dockText, /现在修复/);
  assert.match(dockText, /保留报告/);
  assert.doesNotMatch(dockText, /Fix them now/);
  t.mock.timers.tick(kit.OPEN_PAUSE_MS);
  controls(personPage).find(({ label }) => label.includes('现在修复')).press();
  assert.deepEqual(answers, [['r3', 'Fix them now', undefined]]);

  // A step unfolded: each round before the last one shows its localized outcome.
  const opened = [];
  const details = open(WorkflowStepDetails, {
    onOpenSession: id => opened.push(id),
    store: { textSizeIndex: 2, taskViewFor: () => view, readStepThread: async () => undefined },
    hostId: 'mac',
    taskId: 't1',
    stepId: 'code-review',
    palette: {},
    lang: 'zh-CN',
  });
  const detailText = String(textOn(details));
  assert.match(detailText, /第 1 轮 · 需要修改/);
  assert.doesNotMatch(detailText, /Changes needed/);
  controls(details).find(c => c.label.includes('第 1 轮')).press();
  assert.deepEqual(opened, ['mac/old-review']);

  // TaskFlowchart: edge labels show localized outcomes while edge matching keeps raw names.
  const chart = Object.assign(new TaskFlowchart.struct(), { ...chartProps, taskView: view, lang: 'zh-CN' });
  const layout = chart.layout();
  const reviewBack = layout.edges.find((e) => e.from === 'code-review' && e.back);
  assert.ok(reviewBack !== undefined);
  assert.deepEqual(reviewBack.outcomes, ['Changes needed']);
  assert.deepEqual([chart.back(reviewBack).name, chart.back(reviewBack).times], ['需要修改', '已用 1/3 次']);
});

test('computeTaskFlowLayout separates overlapping right-side back-arrow labels without hitting step boxes', () => {
  const wf = parseWorkflowDefinition(FRONTEND_BACKEND_RAW);
  assert.ok(wf !== undefined);
  const layout = kit.computeTaskFlowLayout(wf, () => 64);

  const rightBacks = layout.edges.filter((e) => e.back && e.rightLane);
  assert.equal(rightBacks.length, 3);
  assert.equal(typeof kit.taskFlowEdgeLabelRect, 'function');

  const rects = rightBacks.map((e) => kit.taskFlowEdgeLabelRect(e));
  for (let i = 0; i < rightBacks.length; i++) {
    const edge = rightBacks[i];
    const rect = rects[i];
    assert.equal(rect.width, 140);
    // Label stays flush next to its own lane.
    assert.equal(rect.x, edge.label.x + 7);
    // Label stays inside the vertical span of its own line.
    const ys = edge.points.map((p) => p.y);
    const minY = Math.min(...ys);
    const maxY = Math.max(...ys);
    assert.ok(rect.y >= minY - 0.5, `rect top ${rect.y} escaped above line top ${minY}`);
    assert.ok(rect.y + rect.height <= maxY + 0.5, `rect bottom ${rect.y + rect.height} escaped below line bottom ${maxY}`);
    // Label never overlaps any step box.
    for (const node of layout.nodes) {
      assert.equal(rectsIntersect(rect, node), false, `label for ${edge.id} overlapped node ${node.id}`);
    }
    // Pairwise non-overlapping on the same side.
    for (let j = i + 1; j < rightBacks.length; j++) {
      assert.equal(
        rectsIntersect(rect, rects[j]),
        false,
        `labels for ${edge.id} and ${rightBacks[j].id} overlap`,
      );
    }
  }
});

test('computeTaskFlowLayout falls back to compact labels when multiple short loops cannot fit without colliding', () => {
  const cramped = {
    format: 1,
    name: 'Cramped',
    description: 'Many short loops on the same step.',
    sendBackLimit: 3,
    locales: {},
    steps: [
      {
        id: 'step-a',
        name: 'Step A',
        prompt: 'Do A.',
        by: 'agent',
        handIn: 'outcome',
        outcomes: [
          { name: 'Loop 1', to: ['step-a'] },
          { name: 'Loop 2', to: ['step-a'] },
          { name: 'Loop 3', to: ['step-a'] },
          { name: 'Done', to: [], end: 'done' },
        ],
        youReview: false,
        reviewOf: [],
        tools: { mcp: [], skills: [] },
      },
    ],
  };
  const layout = kit.computeTaskFlowLayout(cramped, () => 64);
  const backs = layout.edges.filter((e) => e.back);
  assert.equal(backs.length, 3);
  assert.equal(backs.some((e) => e.labelCompact === true), true);
});


test('computeTaskFlowLayout keeps 1 and 2 left-side back-arrow labels inside canvas and clear of step boxes', () => {
  // 1 left-side back arrow: Frontend + Backend has integration -> frontend on the left lane.
  const oneLeftWorkflow = parseWorkflowDefinition(FRONTEND_BACKEND_RAW);
  assert.ok(oneLeftWorkflow !== undefined);
  const oneLayout = kit.computeTaskFlowLayout(oneLeftWorkflow, () => 64);
  const oneLeftBacks = oneLayout.edges.filter((e) => e.back && !e.rightLane);
  assert.equal(oneLeftBacks.length, 1);
  for (const edge of oneLeftBacks) {
    const rect = kit.taskFlowEdgeLabelRect(edge);
    assert.ok(rect.x >= 0, `single left label x ${rect.x} escaped left canvas edge`);
    assert.equal(rect.x + rect.width, edge.label.x - 7);
    for (const node of oneLayout.nodes) {
      assert.equal(rectsIntersect(rect, node), false, `single left label overlapped node ${node.id}`);
    }
  }

  // 2 left-side back arrows: two distinct send-backs to the leftmost parallel step.
  const twoLeftRaw = {
    format: 1,
    name: 'Two left backs',
    description: 'Two back arrows on the left lane.',
    sendBackLimit: 3,
    locales: {
      'zh-CN': {
        outcomes: {
          verify: { 'UI issue': '界面问题', 'Style bug': '样式问题' },
        },
      },
    },
    steps: [
      { id: 'split', name: 'Split', prompt: 'Split.', by: 'agent', handIn: 'note', outcomes: [{ name: 'Done', to: ['frontend', 'backend'] }], youReview: false, reviewOf: [], tools: { mcp: [], skills: [] } },
      { id: 'frontend', name: 'Frontend', prompt: 'UI.', by: 'agent', handIn: 'note', outcomes: [{ name: 'Done', to: ['verify'] }], youReview: false, reviewOf: [], tools: { mcp: [], skills: [] } },
      { id: 'backend', name: 'Backend', prompt: 'API.', by: 'agent', handIn: 'note', outcomes: [{ name: 'Done', to: ['verify'] }], youReview: false, reviewOf: [], tools: { mcp: [], skills: [] } },
      {
        id: 'verify',
        name: 'Verify',
        prompt: 'Check.',
        by: 'agent',
        handIn: 'outcome',
        outcomes: [
          { name: 'Done', to: ['ship'] },
          { name: 'UI issue', to: ['frontend'], limit: 2 },
          { name: 'Style bug', to: ['frontend'], limit: 2 },
        ],
        youReview: false,
        reviewOf: [],
        tools: { mcp: [], skills: [] },
      },
      { id: 'ship', name: 'Ship', prompt: 'Ship.', by: 'agent', handIn: 'note', outcomes: [{ name: 'Done', to: [], end: 'done' }], youReview: false, reviewOf: [], tools: { mcp: [], skills: [] } },
    ],
  };
  const twoLeftWorkflow = parseWorkflowDefinition(twoLeftRaw);
  assert.ok(twoLeftWorkflow !== undefined);
  const twoLayout = kit.computeTaskFlowLayout(twoLeftWorkflow, () => 90);
  const twoLeftBacks = twoLayout.edges.filter((e) => e.back && !e.rightLane);
  assert.equal(twoLeftBacks.length, 2);
  const rects = twoLeftBacks.map((e) => kit.taskFlowEdgeLabelRect(e));
  assert.equal(rectsIntersect(rects[0], rects[1]), false, 'two left-side back labels overlap');
  for (let i = 0; i < twoLeftBacks.length; i++) {
    const edge = twoLeftBacks[i];
    const rect = rects[i];
    assert.ok(rect.x >= 0, `left label ${edge.id} x ${rect.x} escaped left canvas edge`);
    assert.equal(rect.x + rect.width, edge.label.x - 7);
    for (const node of twoLayout.nodes) {
      assert.equal(rectsIntersect(rect, node), false, `left label ${edge.id} overlapped node ${node.id}`);
    }
  }

  // Rendered TaskFlowchart places the left label at rect.x (never pushed right over the lane or step card).
  const view = parseTaskView({
    id: 'task-left',
    title: 'Two left backs',
    status: 'running',
    text: 'Check left lane labels.',
    workflow: twoLeftRaw,
    steps: twoLeftRaw.steps.map((s) => ({ id: s.id, name: s.name, state: 'not_reached', rounds: 0 })),
    rounds: [],
    arrows: [],
    waiting: [],
    needs: [],
    pins: {},
  });
  assert.ok(view !== undefined);
  const chartPage = open(TaskFlowchart, { ...chartProps, taskView: view, lang: 'zh-CN' });
  const labelRows = all(chartPage, 'Row').filter((set) => set.width?.[0] === kit.TASK_FLOW_BACK_LABEL_WIDTH && set.position);
  assert.equal(labelRows.length, 2);
  const renderedXs = labelRows.map((set) => set.position[0].x).sort((a, b) => a - b);
  const expectedXs = chartPage.layout().edges.filter((e) => e.back && !e.rightLane)
    .map((e) => kit.taskFlowEdgeLabelRect(e).x).sort((a, b) => a - b);
  assert.deepEqual(renderedXs, expectedXs);
  for (const x of renderedXs) {
    assert.ok(x >= 0);
  }
});

test('workflow localization matches zh, zh-Hans, zh_CN, ranks simplified ahead of traditional, and falls back to English then own names', () => {
  const makeFlowRaw = (locales) => ({
    format: 1,
    name: 'Own Flow',
    description: 'Own description.',
    sendBackLimit: 3,
    locales,
    steps: [
      {
        id: 'check',
        name: 'Own Step',
        prompt: 'Check.',
        by: 'agent',
        handIn: 'outcome',
        outcomes: [{ name: 'Own Outcome', to: [], end: 'done' }],
        youReview: false,
        reviewOf: [],
        tools: { mcp: [], skills: [] },
      },
    ],
  });
  const makeFlow = (locales) => parseWorkflowDefinition(makeFlowRaw(locales));
  const makeView = (locales) => parseTaskView({
    id: 't-loc',
    title: 'Own Flow',
    status: 'running',
    text: 'Test locales.',
    workflow: makeFlowRaw(locales),
    steps: [{ id: 'check', name: 'Own Step', state: 'running', rounds: 1 }],
    rounds: [],
    arrows: [],
    waiting: [],
    needs: [],
    pins: {},
  });

  // Matches zh, zh-Hans, zh_CN, and mixed-case tags for workflow name, step name and outcome name.
  for (const [key, label] of [
    ['zh', '通用中文'],
    ['zh-Hans', '简体中文'],
    ['zh_CN', '下划线简体'],
    ['ZH_cn', '大小写简体'],
  ]) {
    const locales = {
      [key]: {
        name: `${label}流`,
        steps: { check: `${label}步` },
        outcomes: { check: { 'Own Outcome': `${label}结果` } },
      },
    };
    const wf = makeFlow(locales);
    assert.ok(wf !== undefined);
    assert.equal(kit.workflowDisplayText(wf, 'zh-CN').name, `${label}流`);
    assert.equal(kit.workflowStepDisplayName(wf, 'check', 'zh-CN'), `${label}步`);
    assert.equal(kit.workflowOutcomeDisplayName(wf, 'check', 'Own Outcome', 'zh-CN'), `${label}结果`);

    const view = makeView(locales);
    assert.ok(view !== undefined);
    assert.equal(kit.workflowLocaleName(view, view.summary, 'zh-CN'), `${label}流`);
    assert.equal(kit.workflowStepName(view, view.summary.steps[0], 'zh-CN'), `${label}步`);
    assert.equal(kit.workflowOutcomeName(view, 'check', 'Own Outcome', 'zh-CN'), `${label}结果`);
  }

  // Traditional Chinese (zh-TW / zh-Hant) never beats Simplified Chinese for zh-CN.
  for (const simplifiedKey of ['zh', 'zh-Hans', 'zh_CN', 'zh-SG']) {
    const wf = makeFlow({
      'zh-TW': { name: '繁體流', steps: { check: '繁體步' }, outcomes: { check: { 'Own Outcome': '繁體結果' } } },
      'zh-Hant': { name: '繁體字流', steps: { check: '繁體字步' }, outcomes: { check: { 'Own Outcome': '繁體字結果' } } },
      [simplifiedKey]: { name: '简体流', steps: { check: '简体步' }, outcomes: { check: { 'Own Outcome': '简体结果' } } },
    });
    assert.ok(wf !== undefined);
    assert.equal(kit.workflowDisplayText(wf, 'zh-CN').name, '简体流');
    assert.equal(kit.workflowStepDisplayName(wf, 'check', 'zh-CN'), '简体步');
    assert.equal(kit.workflowOutcomeDisplayName(wf, 'check', 'Own Outcome', 'zh-CN'), '简体结果');
  }

  // No Chinese: falls back to English.
  const englishOnly = makeFlow({
    fr: { name: 'Flux FR', steps: { check: 'Étape FR' }, outcomes: { check: { 'Own Outcome': 'Résultat FR' } } },
    en: { name: 'English Flow', steps: { check: 'English Step' }, outcomes: { check: { 'Own Outcome': 'English Outcome' } } },
  });
  assert.ok(englishOnly !== undefined);
  assert.equal(kit.workflowDisplayText(englishOnly, 'zh-CN').name, 'English Flow');
  assert.equal(kit.workflowStepDisplayName(englishOnly, 'check', 'zh-CN'), 'English Step');
  assert.equal(kit.workflowOutcomeDisplayName(englishOnly, 'check', 'Own Outcome', 'zh-CN'), 'English Outcome');

  // Neither Chinese nor English: falls back to the workflow's own names.
  const frenchOnly = makeFlow({
    fr: { name: 'Flux FR', steps: { check: 'Étape FR' }, outcomes: { check: { 'Own Outcome': 'Résultat FR' } } },
  });
  assert.ok(frenchOnly !== undefined);
  assert.equal(kit.workflowDisplayText(frenchOnly, 'zh-CN').name, 'Own Flow');
  assert.equal(kit.workflowStepDisplayName(frenchOnly, 'check', 'zh-CN'), 'Own Step');
  assert.equal(kit.workflowOutcomeDisplayName(frenchOnly, 'check', 'Own Outcome', 'zh-CN'), 'Own Outcome');
});

test('TaskFlowchart updates back-arrow label position and text when layout or language changes', () => {
  const view = parseTaskView({
    id: 't-move',
    title: 'Frontend + Backend',
    status: 'running',
    text: 'Test dynamic flowchart updates.',
    workflow: FRONTEND_BACKEND_RAW,
    steps: [
      { id: 'split', name: 'Split', state: 'done', rounds: 1 },
      { id: 'frontend', name: 'Frontend', state: 'done', rounds: 1 },
      { id: 'backend', name: 'Backend', state: 'done', rounds: 1 },
      { id: 'integration', name: 'Integration test', state: 'done', rounds: 1 },
      { id: 'code-review', name: 'Code review', state: 'done', rounds: 1 },
      { id: 'ship', name: 'Ship', state: 'not_reached', rounds: 0 },
    ],
    rounds: [],
    arrows: [],
    waiting: [],
    needs: [],
    pins: {},
  });

  assert.ok(view !== undefined);
  const chartPage = open(TaskFlowchart, { ...chartProps, taskView: view, lang: 'zh-CN' });

  const firstLayout = chartPage.layout();
  const firstShipBack = firstLayout.edges.find((e) => e.from === 'ship' && e.back);
  assert.ok(firstShipBack !== undefined);
  const firstRows = all(chartPage, 'Row').filter((set) => set.width?.[0] === kit.TASK_FLOW_BACK_LABEL_WIDTH && set.position);
  const firstMaxY = Math.max(...firstRows.map((set) => set.position[0].y));
  assert.match(String(textOn(chartPage)), /需要修改/);

  // 1) Switching language alone refreshes the label text even when coordinates stay unchanged.
  chartPage.lang = 'en';
  const langOnlyText = String(textOn(chartPage));
  assert.match(langOnlyText, /Changes needed/);
  assert.doesNotMatch(langOnlyText, /需要修改/);

  // 2) The conversation it came from, once known, stands above the first step and moves each label with its line.
  chartPage.source = { kind: 'here', tied: true, session: { id: 'mac/source', title: 'Plan', agentId: 'codex' } };

  const secondLayout = chartPage.layout();
  const secondShipBack = secondLayout.edges.find((e) => e.from === 'ship' && e.back);
  assert.ok(secondShipBack !== undefined);
  assert.ok(secondShipBack.label.y > firstShipBack.label.y, 'expected the conversation above to move ship back-arrow down');

  const secondRows = all(chartPage, 'Row').filter((set) => set.width?.[0] === kit.TASK_FLOW_BACK_LABEL_WIDTH && set.position);
  const secondMaxY = Math.max(...secondRows.map((set) => set.position[0].y));
  assert.ok(secondMaxY > firstMaxY, `expected rendered back-arrow label y (${secondMaxY}) to move past ${firstMaxY}`);
});

test('the library and step review explain limits and localized endings before approval', async () => {
  const raw = structuredClone(FRONTEND_BACKEND_RAW);
  delete raw.steps[3].outcomes[1].limit;
  raw.maxRounds = 12;
  raw.maxDurationMinutes = 45;
  raw.steps.at(-1).prompt = '  \n Ship safely\nMore instructions';
  raw.steps.at(-1).hint = 'Pick an agent';
  raw.steps.at(-1).outcomes.push({ name: 'Skip', to: [], end: 'dropped' }, { name: '', to: [], end: 'future' });
  const workflow = parseWorkflowDefinition(raw);
  assert.equal(workflow.maxRounds, 12);
  assert.equal(workflow.maxDurationMinutes, 45);
  const copy = await import('../../../entry/src/main/ets/yuyu/YuyuWorkflowText.ts');
  const parts = { ...kit, ...workflowStrings, ...copy, ownAnswers: new kit.OwnAnswers(), ANSWER_WAIT_OPACITY: 0.5, marketplaceStrings: () => ({}), stringsFor: () => ({ back: 'Back', nsClose: 'Close' }) };
  const { WorkflowLibraryPage } = load('pages/WorkflowLibraryPage.ets', parts);
  const { WorkflowDetailPage } = load('pages/WorkflowDetailPage.ets', parts);
  const entry = { hostId: 'h', id: 'id', name: 'Workflow', source: 'user', workflow, problems: [],
    approval: 'pending', pins: {}, hash: 'abc' };
  const store = {
    hosts: [{ id: 'h', signal: 'connected' }], isHostConnected: () => true,
    workflowsLoadedByHost: {}, workflowsErrorByHost: {}, tasks: [],
    unreadableWorkflows: [], refreshWorkflows() {}, workflowsForHost: () => [entry], workflowFor: () => entry,
    readWorkflowFile: async () => ({ entry }),
  };
  const props = { lang: 'en', hostId: 'h', initialHostId: 'h', workflowId: 'id', palette: {}, store };
  const library = open(WorkflowLibraryPage, props);
  const detail = open(WorkflowDetailPage, props);
  await Promise.resolve();
  for (const page of [library, detail]) {
    const words = String(textOn(page));
    assert.match(words, /12 rounds/);
    assert.match(words, /45 minutes/);
    assert.match(words, /Default send-back limit.*3/);
    assert.match(words, /Done · Ends the task as Done/);
    assert.match(words, /Skip · Ends the task as Not worth doing/);
    assert.match(words, /Ends the task early/);
    page.lang = 'zh-CN';
    const chinese = String(textOn(page));
    assert.match(chinese, /12 轮/);
    assert.match(chinese, /45 分钟/);
    assert.match(chinese, /完成 · 任务完成/);
  }
  const review = String(textOn(detail));
  assert.match(review, /Ship safely/);
  assert.doesNotMatch(review, /More instructions|Pick an agent/);
  assert.match(review, /需要修改 · 退回到拆分，最多 2 次/);
  assert.match(review, /前端有问题 · 退回到前端，最多 3 次/);
  const simple = parseWorkflowDefinition({ name: 'Old', steps: [{ id: 'a', outcomes: [] }] });
  assert.equal(copy.workflowLimitsText(simple, 'en'), '');
  assert.equal(copy.workflowEndingsText(simple, 'en'), '');
});

test('a wide workflow step displays the model selected on its own host', () => {
  const models = [];
  const { TaskFlowchart } = load('components/TaskFlowchart.ets', {
    ...pageParts, ModelNameLine: props => models.push(props.words.name),
  });
  const view = parseTaskView({
    id: 't', title: 'Review', status: 'running', workflow: FRONTEND_BACKEND_RAW,
    steps: FRONTEND_BACKEND_RAW.steps.map(s => ({ id: s.id, name: s.name, state: 'not_reached', rounds: 0 })),
    rounds: [], needs: [], arrows: [], waiting: [], pins: {},
  });
  const store = {
    modelWordsFor(hostId, agentId, model) {
      assert.deepEqual([hostId, agentId, model], ['mac', 'codex', 'demo']);
      return kit.modelNameOnly('Demo');
    },
    formatModelChoiceLabel: () => null,
  };
  const chart = open(TaskFlowchart, { ...chartProps, store, taskView: view, hostId: 'mac' });
  const id = chart.layout().nodes.find(node => node.width > 190).id;
  view.pins = { [id]: { agentId: 'codex', model: 'demo' } };
  chart.rows = [{ id, who: 'codex', name: 'Check', under: 'Review', look: 'ahead' }];
  textOn(chart);
  assert.deepEqual(models, ['Demo']);
  assert.equal(chart.stepModelWords(id, true).name, '');
});

test('each round opens its own conversation from the workflow step', () => {
  const opened = [];
  const view = {
    summary: { hostId: 'mac', id: 'run', from: { sessionId: 'source' }, steps: [{ id: 'check' }] },
    fullRounds: [1, 2, 3].map(n => ({
      id: 'round-' + n, n, stepId: 'check', sessionId: 'check-' + n, state: 'done',
    })),
  };
  const details = open(WorkflowStepDetails, {
    store: { textSizeIndex: 2, taskViewFor: () => view, readStepThread: async () => undefined },
    hostId: 'mac', taskId: 'run', stepId: 'check', lang: 'en', palette: {},
    onOpenSession: id => opened.push(id),
  });
  const rows = controls(details);
  for (const n of [1, 2]) rows.find(c => c.label.includes(pageParts.returnCopy('en').round.replace('{n}', n))).press();
  rows.find(c => c.label.includes(pageParts.returnCopy('en').readStep)).press();
  assert.deepEqual(opened, ['mac/check-1', 'mac/check-2', 'mac/check-3']);
  details.aboutToDisappear();
});
