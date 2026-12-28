import assert from 'node:assert/strict';
import test from 'node:test';

import { all, load, textNodes, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { homeNested } from '../main/ets/yuyu/parity/YuyuHomeModel.ts';
import { homeWords } from '../main/ets/yuyu/parity/YuyuHomeText.ts';
import { projectListView } from '../main/ets/yuyu/parity/YuyuProjectListModel.ts';

const parts = {
  homeWords, scaledFont: n => n, ListScroller: class {},
  ...load('theme/BotV2Strings.ets'), ...load('theme/HomeNewSessionStrings.ets'),
};
const { YuyuHomePage } = load('yuyu/parity/YuyuHomePage.ets', parts);
const { YuyuHomeStatus } = load('yuyu/parity/YuyuHomeCards.ets', parts);
const { YuyuSessionList } = load('yuyu/parity/YuyuProjectListPage.ets', { ...parts, YuyuHomeStatus });

const steps = [
  { id: 'a', name: 'Plan', state: 'done', rounds: 1, sessionId: 'plan' },
  { id: 'b', name: 'Build', state: 'running', rounds: 1, sessionId: 'build' },
  { id: 'c', name: 'Test', state: 'waiting', rounds: 0 },
  { id: 'd', name: 'Publish', state: 'not_reached', rounds: 0 },
  { id: 'e', name: 'Review', state: 'needs_you', rounds: 1 },
];
const children = homeNested({ node: { hostId: 'host', task: { steps }, children: [] } });

test('Project shows a running step without a false pending count', () => {
  const page = Object.assign(new YuyuSessionList.struct(), { language: 'en', palette: {} });
  function show(state, pendingRequestCount) {
    const step = { id: 'test', name: 'Test', state, rounds: 0 };
    if (state !== 'waiting') Object.assign(step, { rounds: 1, startedAt: 1, sessionId: 'test' });
    const task = { id: 'task', hostId: 'host', projectPath: '/work', agents: [], updatedAt: 2,
      status: 'running', running: state === 'running', needsYou: state === 'needs_you', steps: [step] };
    const taskSessions = pendingRequestCount === undefined ? [] :
      [{ id: 'host/test', hostId: 'host', projectName: 'work', projectPath: '/work', origin: 'task', phase: state, pendingRequestCount }];
    const home = { sessions: [], bots: [], projectsByHost: {}, tasks: [task], taskSessions };
    const [group] = projectListView({ hostId: 'host', path: '/work', phase: 'ready', home }, '', 2).groups;
    if (state === 'running' && !pendingRequestCount) {
      assert.equal(group.kind, 'running');
      assert.equal(group.count, 1);
    }
    const [row] = group.rows;
    page.build = () => page.Children({ row, children: homeNested(row) });
    return textNodes(page).map(node => node.text);
  }

  assert.deepEqual(show('waiting'), ['Test', 'Queued']);
  assert.deepEqual(show('running'), ['Test']);
  assert.deepEqual(show('running', 0), ['Test']);
  assert.equal(all(page, 'TurnDots').length, 1);
  assert.equal(all(page, 'Row')[0].accessibilityText[0], 'Test Running');
  assert.deepEqual(show('running', 1), ['Test', '1']);
  assert.deepEqual(show('running', 3), ['Test', '3']);
  assert.equal(all(page, 'TurnDots').length, 0);
  assert.deepEqual(show('running', 0), ['Test']);
  assert.equal(all(page, 'TurnDots').length, 1);
  assert.deepEqual(show('needs_you'), ['Test', '1']);
  assert.deepEqual(show('needs_you', 0), ['Test', '1']);
});

test('Project restores running indicators for direct and delegated agents', () => {
  const page = Object.assign(new YuyuSessionList.struct(), { language: 'en', palette: {} });
  const direct = { id: 'host/direct', parentId: 'host/root', title: 'Direct', phase: 'running' };
  const leaf = { id: 'host/leaf', parentId: direct.id, title: 'Leaf', phase: 'running' };
  function show(directState, leafState) {
    const row = { node: { id: 'host/root', hostId: 'host', session: { id: 'host/root' },
      children: [], subagents: [{ ...direct, ...directState }, { ...leaf, ...leafState }] } };
    page.build = () => page.Children({ row, children: homeNested(row) });
    return textNodes(page).map(node => node.text);
  }

  assert.deepEqual(show({}, { pendingRequestCount: 0 }), ['Direct', 'Leaf']);
  assert.equal(all(page, 'TurnDots').length, 2);
  assert.deepEqual(show({ pendingRequestCount: 1 }, { pendingRequestCount: 3 }),
    ['Direct', '1', 'Leaf', '3']);
  assert.equal(all(page, 'TurnDots').length, 0);
  assert.deepEqual(show({ pendingRequestCount: 0 }, { pendingRequestCount: 3 }), ['Direct', 'Leaf', '3']);
  assert.equal(all(page, 'TurnDots').length, 1);
  assert.deepEqual(show({ pendingRequestCount: 0 }, { pendingRequestCount: 0 }), ['Direct', 'Leaf']);
  assert.equal(all(page, 'TurnDots').length, 2);
  assert.deepEqual(all(page, 'Row').flatMap(row => row.accessibilityText ?? []),
    ['Direct Running', 'Leaf Running']);
  assert.deepEqual(show({ phase: 'needs_you' }, { phase: 'needs_you', pendingRequestCount: 0 }),
    ['Direct', '1', 'Leaf', '1']);
});

for (const [name, Page, separator] of [['Home', YuyuHomePage, ' · '], ['Project', YuyuSessionList, ' ']]) {
  for (const [language, statuses] of [
    ['en', ['Done', 'Running', 'Queued', 'Not reached', 'Needs approval']],
    ['zh-CN', ['完成', '正在运行', '排队中', '还没到', '等你批准']],
  ]) {
    test(`${name} labels queued workflow steps without a session in ${language}`, () => {
      const page = Object.assign(new Page.struct(), { language, palette: {} });
      page.build = () => page.Children({ row: { children }, children });
      const rows = all(page, 'Row').filter(row => row.accessibilityText);
      assert.deepEqual(rows.map(row => row.accessibilityText[0]),
        steps.map((step, index) => step.name + separator + statuses[index]));
      assert.equal(rows[2].enabled[0], false);
      assert.ok(textOn(page).includes('Test ' + statuses[2]));
    });
  }
}
