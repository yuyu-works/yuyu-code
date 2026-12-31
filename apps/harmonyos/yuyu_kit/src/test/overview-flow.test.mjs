import assert from 'node:assert/strict';
import test from 'node:test';
import * as kit from '../main/ets/index.ts';

const step = (id, name = id, rounds = 1) => ({ id, name, rounds, state: 'done' });
const edge = (from, to, outcome = 'Done', extra = {}) => ({ from, to, outcome, ...extra });
const parallel = {
  steps: [step('rule'), step('api', 'Backend', 2), step('web'), step('app'), step('join')],
  edges: [
    edge('rule', ['api', 'web', 'app']), edge('api', ['join']), edge('web', ['join']), edge('app', ['join']),
    edge('join', ['rule'], 'Changes', { back: true, label: '要改', taken: 1 }),
    edge('join', ['api'], 'Mismatch', { back: true, label: '对不上' }),
  ],
};
const fork = {
  steps: [...parallel.steps.slice(0, 4), step('load', 'Load test', 2), step('join')],
  edges: [
    parallel.edges[0], edge('api', ['load']), edge('web', ['join']), edge('app', ['join']),
    edge('load', ['join']), edge('load', ['api'], 'Too slow', { back: true }), parallel.edges[4],
  ],
};
const bridge = {
  steps: [step('look'), step('draw'), step('plan'), step('make')],
  edges: [
    edge('look', ['draw']), edge('look', ['make'], 'Small change', { label: '小改动' }),
    edge('draw', ['plan']), edge('plan', ['make']), edge('make', ['draw'], 'Changes', { back: true }),
  ],
};
const workflow = task => ({
  steps: task.steps.map(s => ({
    ...s, outcomes: task.edges.filter(e => e.from === s.id).map(e => ({ name: e.outcome, to: e.to })),
  })),
});
const node = (layout, id) => layout.nodes.find(n => n.id === id);

test('legacyFlowLayoutProducesNoEdges', () => {
  const layout = kit.computeOverviewFlowSummaryLayout({ steps: bridge.steps }, 'compact');
  assert.equal(layout.hasTopology, false);
  assert.deepEqual(layout.nodes.map(n => n.id), bridge.steps.map(s => s.id));
  assert.deepEqual(layout.edges, []);
});

test('parallelForkAndSendBackLayout', () => {
  const compact = kit.computeOverviewFlowSummaryLayout(parallel, 'compact');
  assert.equal(compact.nodes.length, 5);
  const lanes = compact.nodes.filter(n => n.column === 1);
  assert.deepEqual(lanes.map(n => n.lane), [0, 1, 2]);
  assert.equal(compact.edges.filter(e => e.back).length, 1);
  const expanded = kit.computeOverviewFlowSummaryLayout(parallel, 'expanded');
  assert.deepEqual(new Set(expanded.edges.filter(e => e.back).map(e => e.label)), new Set(['对不上', '要改 1/3']));
  assert.equal(expanded.edges.filter(e => e.join).length, 3);
});

test('branchContinuationKeepsParentLane', () => {
  const layout = kit.computeOverviewFlowSummaryLayout(fork, 'expanded');
  const api = node(layout, 'api');
  assert.equal(node(layout, 'load').y, api.y);
  assert.ok(api.y < node(layout, 'web').y);
  assert.ok(layout.edges.find(e => e.back && e.from === 'load').points[1].y < api.y);
});

test('horizontalSkipBridgeRoutesAboveWithLabel', () => {
  const layout = kit.computeOverviewFlowSummaryLayout(bridge, 'expanded');
  const skip = layout.edges.find(e => e.from === 'look' && e.to === 'make');
  assert.equal(skip.label, '小改动');
  assert.ok(skip.points[2].y < node(layout, 'draw').y);
});

test('horizontalBoxesGrowForLocalizedRoundLabels', () => {
  const draw = (task, mode) => kit.computeOverviewFlowSummaryLayout(task, mode, undefined, n => '第 ' + n + ' 轮', '等你审阅');
  const compact = draw(fork, 'compact');
  const legacy = draw({ steps: fork.steps }, 'compact');
  const min = title => 16 + 15 + kit.estimatedOverviewTextWidth(title, 12) + 5 + kit.estimatedOverviewTextWidth('第 2 轮', 10.5);
  assert.ok(node(compact, 'load').width >= min('Load test'));
  assert.ok(node(legacy, 'api').width >= min('Backend'));
  assert.ok(node(draw(fork, 'expanded'), 'load').width > 125);
  assert.equal(legacy.hasTopology, false);
});

test('compact charts shrink only completed and future steps and bound oversized host graphs', () => {
  const task = {
    steps: Array.from({ length: 40 }, (_, n) => ({ ...step(String(n)), state: n === 2 ? 'running' : 'done' })),
    edges: Array.from({ length: 50 }, (_, n) => edge('0', ['1', 'unknown'], String(n))),
  };
  const layout = kit.computeOverviewFlowSummaryLayout(task, 'compact', 200);
  assert.equal(layout.nodes.length, 30);
  assert.equal(layout.edges.length, 8);
  assert.ok(node(layout, '1').compactDot);
  assert.ok(!node(layout, '2').compactDot);
});

test('verticalFlowchartKeepsParallelBranchColumnAndAvoidsBoxes', () => {
  const flow = workflow(fork);
  for (const metrics of [kit.TASK_FLOW_METRICS, kit.adaptiveTaskFlowMetrics(337, flow)]) {
    const layout = kit.computeTaskFlowLayout(flow, () => 44, metrics);
    const api = node(layout, 'api'), load = node(layout, 'load'), web = node(layout, 'web');
    const join = node(layout, 'join'), app = node(layout, 'app');
    assert.equal(api.x, load.x);
    assert.equal(api.width, load.width);
    assert.ok(load.x + load.width < web.x);
    assert.equal(load.row, api.row + 1);
    assert.equal(join.row, load.row + 1);
    const joins = layout.edges.filter(e => !e.back && e.to === 'join');
    assert.equal(joins.length, 3);
    for (const e of joins) {
      for (let i = 1; i < e.points.length; i++) {
        const a = e.points[i - 1], b = e.points[i];
        for (const n of layout.nodes.filter(n => n.id !== e.from && n.id !== e.to)) {
          const x = Math.max(a.x, b.x) > n.x + 1 && Math.min(a.x, b.x) < n.x + n.width - 1;
          const y = Math.max(a.y, b.y) > n.y + 1 && Math.min(a.y, b.y) < n.y + n.height - 1;
          assert.ok(!(x && y), e.id + ' crosses ' + n.id);
        }
      }
    }
    assert.ok(joins.find(e => e.from === 'web').points.every(p => p.x >= web.x));
    assert.ok(joins.find(e => e.from === 'app').points.every(p => p.x >= join.x && p.x <= app.x + app.width));
  }
});

test('adaptiveMetricsUseWiderColumnsOnTablet', () => {
  const flow = workflow(fork);
  const tablet = kit.adaptiveTaskFlowMetrics(584, flow);
  const phone = kit.adaptiveTaskFlowMetrics(337, flow);
  assert.ok(tablet.narrow >= 135);
  assert.ok(tablet.narrow > phone.narrow);
  assert.equal(phone.narrow, 104);
});

test('verticalFlowLabelsClearLinesBoxesAndCanvasEdges', () => {
  const label = (id, outcomes, back) => outcomes.join(' / ') + (back ? ' 1/3' : '');
  for (const task of [fork, bridge]) {
    const flow = workflow(task);
    const metrics = kit.adaptiveTaskFlowMetrics(353, flow, label);
    const layout = kit.computeTaskFlowLayout(flow, () => 38, metrics, label);
    for (const edge of layout.edges.filter(e => e.back || e.outcomes.includes('Small change'))) {
      const rect = kit.taskFlowEdgeLabelRect(edge);
      assert.ok(rect.x >= metrics.pad - 0.5);
      assert.ok(rect.x + rect.width <= layout.width - metrics.pad + 0.5);
      if (edge.outcomes.includes('Too slow')) assert.ok(rect.x + rect.width <= edge.label.x - 5.5);
      if (edge.outcomes.includes('Changes')) assert.ok(rect.x >= edge.label.x + 5.5);
      for (const n of layout.nodes) {
        if (edge.outcomes.includes('Small change')) assert.ok(rect.x + rect.width <= n.x - 6);
        assert.ok(rect.x >= n.x + n.width || rect.x + rect.width <= n.x ||
          rect.y >= n.y + n.height || rect.y + rect.height <= n.y);
      }
    }
  }
});
