// Workflow outcome localization (parsing, lookup, UI display vs raw submission) and back-arrow label collision layout.

import test from 'node:test';
import assert from 'node:assert/strict';
import * as kit from '../main/ets/index.ts';
import {
  parseTaskView,
  parseWorkflowDefinition,
} from '../../../entry/src/main/ets/state/WorkflowProtocol.ts';
import { controls, load, open, textOn } from './ets-page.mjs';

const workflowStrings = load('theme/WorkflowStrings.ets', { ...kit });
const { TaskDock } = load('components/TaskDock.ets', { ...kit, ...workflowStrings });
const { TaskFlowchart } = load('components/TaskFlowchart.ets', { ...kit, ...workflowStrings });
const { TaskTimeline } = load('components/TaskTimeline.ets', { ...kit, ...workflowStrings });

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

test('TaskDock, TaskTimeline and TaskFlowchart display localized outcomes while keeping raw names for matching and answers', () => {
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
        { id: 'r2', stepId: 'code-review', n: 1, state: 'done', outcome: 'Changes needed', note: 'Fix edge case' },
        { id: 'r3', stepId: 'decide', n: 1, state: 'person' },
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
    shownNeed: 'review:integration:r1',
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
    shownNeed: 'person:decide:r3',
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
  controls(personPage).find(({ label }) => label.includes('现在修复')).press();
  assert.deepEqual(answers, [['r3', 'Fix them now', undefined]]);

  // TaskTimeline: shows localized outcomes on round cards.
  const timelinePage = open(TaskTimeline, {
    store: { reduceMotion: true, agentDisplayName: () => 'Codex' },
    taskView: view,
    hostId: 'mac',
    palette: {},
    lang: 'zh-CN',
  });
  const timelineText = String(textOn(timelinePage));
  assert.match(timelineText, /前端有问题/);
  assert.match(timelineText, /需要修改/);
  assert.doesNotMatch(timelineText, /Frontend problem/);
  assert.doesNotMatch(timelineText, /Changes needed/);

  // TaskFlowchart: edge labels and footer reportedBack show localized outcomes while edge matching keeps raw names.
  const chart = Object.assign(new TaskFlowchart.struct(), {
    store: { reduceMotion: true, agentDisplayName: () => 'Codex' },
    taskView: view,
    hostId: 'mac',
    hostOnline: true,
    palette: {},
    lang: 'zh-CN',
    isDark: false,
  });
  const layout = chart.layout();
  const reviewBack = layout.edges.find((e) => e.from === 'code-review' && e.back);
  assert.ok(reviewBack !== undefined);
  assert.deepEqual(reviewBack.outcomes, ['Changes needed']);
  assert.equal(chart.isEdgeTaken(reviewBack), true);
  assert.equal(chart.edgeOutcomeLabel(reviewBack), '需要修改');
  assert.equal(chart.footerTagOf('code-review'), '↩ 需要修改');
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
