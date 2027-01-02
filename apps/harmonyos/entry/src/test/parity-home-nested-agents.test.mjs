import assert from 'node:assert/strict';
import test from 'node:test';

import { controls, load, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import * as home from '../main/ets/yuyu/parity/YuyuHomeModel.ts';
import * as words from '../main/ets/yuyu/parity/YuyuHomeText.ts';
import * as listWords from '../main/ets/yuyu/parity/YuyuHomeListText.ts';
import * as project from '../main/ets/yuyu/parity/YuyuProjectListModel.ts';
import { workflowParts } from './workflow-parts.mjs';

const session = (id, extra = {}) => ({
  id: 'a/' + id, hostId: 'a', hostName: 'One', title: id, projectName: 'Site', projectPath: '/site',
  agentId: 'codex', phase: 'idle', pendingRequestCount: 0, updatedAt: 1, ...extra,
});
const parent = session('Parent');
const child = session('Child', { parentId: 'Parent' });
const delegate = session('Delegate', { origin: 'subagent', parentId: child.id, phase: 'running' });
const snapshot = (subSessions) => ({
  hosts: [{ id: 'a', name: 'One', connection: 'direct' }], readings: [{ hostId: 'a', phase: 'ready' }],
  projectsByHost: { a: [{ name: 'Site', path: '/site' }] }, bots: [], sessions: [parent], subSessions,
});

const parts = workflowParts({
  ...kit, ...home, ...words, ...project, ...listWords, vibrator: { startVibration: async () => {} },
  scaledFont: size => size, relativeTimeText: () => 'now', ListScroller: class {},
  LazyForEach(rows, draw) {
    for (let i = 0; i < rows.totalCount(); i++) draw(rows.getData(i), i);
    return { onMove() {} };
  },
});
for (const path of ['components/WorkflowRecord', 'yuyu/parity/YuyuHomeCards', 'yuyu/parity/YuyuHomeMoreTail']) {
  Object.assign(parts, load(path + '.ets', parts));
}
const { YuyuHomePage } = load('yuyu/parity/YuyuHomePage.ets', parts);
const { YuyuProjectListPage } = load('yuyu/parity/YuyuProjectListPage.ets', parts);

test('expanded Home opens a running subagent dispatched by a child session', () => {
  const opened = [];
  const page = open(YuyuHomePage, {
    inputBox: new home.HomeInputBox(snapshot([child])), inputVersion: 1, palette: {}, reduceMotion: true,
    onOpenSession: (...args) => opened.push(args),
  });
  controls(page).find(c => c.label.startsWith('1 sub-session')).press();
  assert.match(textOn(page), /Child/);
  page.inputBox.current = snapshot([child, delegate]);
  page.inputVersion++;
  assert.match(textOn(page), /1 sub-session running.*Child.*Delegate/);
  controls(page).find(c => c.label.includes('Delegate')).press();
  assert.deepEqual(opened, [['a', 'a/Delegate']]);
});

test('nested agents use one indent and count only their own activity', () => {
  const deep = session('Deep', { parentId: child.id, phase: 'running' });
  const waiting = session('Review', { parentId: 'Deep', origin: 'subagent', pendingRequestCount: 1 });
  const direct = session('Direct', { parentId: parent.id, origin: 'subagent' });
  const view = home.homeView(snapshot([child, delegate, deep, waiting, direct]));
  const line = view.sections[0].blocks[0].lines[0];
  const rows = home.homeNested(line);
  assert.deepEqual(rows.map(r => [r.sessionId, r.level, r.running, r.waiting]), [
    [child.id, 1, false, false], [delegate.id, 2, true, false],
    [deep.id, 2, true, false], [waiting.id, 2, false, true], [direct.id, 1, false, false],
  ]);
  assert.equal(line.waiting, 1);
});

test('repeated agents and links back to a parent never add duplicate rows', () => {
  const line = home.homeView(snapshot([child, delegate])).sections[0].blocks[0].lines[0];
  line.node.children[0].subagents.push(parent, child, delegate);
  line.node.subagents.push(delegate);
  assert.deepEqual(home.homeNested(line).map(row => row.sessionId), [child.id, delegate.id]);
});

test('a subagent already shown as a swarm member keeps its member action', () => {
  const agent = session('Scout', { origin: 'subagent', parentId: parent.id });
  const member = { name: 'Scout', colorKey: 'purple', sessionId: agent.id, summary: agent,
    working: false, needsYou: false };
  const view = home.homeView({ ...snapshot([agent]), swarmBySession: { [parent.id]: [member] } });
  const rows = home.homeNested(view.sections[0].blocks[0].lines[0]);
  assert.deepEqual(rows.map(row => row.member), [member]);
});

const task = { id: 'flow', hostId: 'a', title: 'Flow', projectPath: '/site', status: 'running',
  createdAt: 1, updatedAt: 2, agents: ['codex'], at: 1, steps: [
    { id: 'work', name: 'Work', sessionId: 'Work', state: 'running', rounds: 1, startedAt: 1 },
    { id: 'human', name: 'Human', state: 'not_reached', rounds: 0 },
  ] };

test('a child and its agent stay under their workflow step before the next human step', () => {
  const view = home.homeView({ ...snapshot([{ ...child, parentId: 'Work' }, delegate]),
    sessions: [], tasks: [task] });
  const rows = home.homeNested(view.sections[0].blocks[0].lines[0]);
  assert.deepEqual(rows.map(row => [row.title, row.sessionId]), [
    ['Work', 'a/Work'], ['Child', child.id], ['Delegate', delegate.id], ['Human', undefined],
  ]);
});

const projectInput = home => ({ home, hostId: 'a', hostName: 'One', name: 'Site', path: '/site', phase: 'ready' });
const assistant = session('Assistant', { origin: 'subagent', parentId: 'Parent' });
const leaf = session('Leaf', { origin: 'subagent', parentId: assistant.id, phase: 'running' });

for (const [name, Page] of [['Home', YuyuHomePage], ['Project', YuyuProjectListPage]]) {
  function expand(data, tag, opened) {
    const props = Page === YuyuHomePage
      ? { inputBox: new home.HomeInputBox(data), inputVersion: 1 }
      : { input: projectInput(data) };
    const page = open(Page, { ...props, palette: {}, nowMs: 3, reduceMotion: true,
      onOpenSession: (...args) => opened.push(args) });
    const button = controls(page).find(c => c.label.startsWith(tag));
    assert.ok(button, textOn(page));
    button.press();
    return page;
  }

  test(name + ' opens a direct step agent between its step and the next human step', () => {
    const data = { ...snapshot([{ ...delegate, parentId: 'a/Work' }]), sessions: [],
      taskSessions: [session('Work', { origin: 'task' })], tasks: [task] };
    const opened = [];
    const page = expand(data, ' · 1/2', opened);
    assert.match(textOn(page), /Work.*Delegate.*Human/);
    const buttons = controls(page);
    buttons.findLast(c => c.label.includes('Work')).press();
    buttons.find(c => c.label.includes('Delegate')).press();
    assert.ok(!buttons.some(c => c.label.includes('Human')));
    assert.deepEqual(opened, [['a', 'a/Work'], ['a', delegate.id]]);
  });

  test(name + ' counts the running leaf once and opens both agents by their own IDs', () => {
    const data = snapshot([leaf, assistant, leaf]);
    const opened = [];
    const page = expand(data, '2 subagents', opened);
    assert.match(textOn(page), /1 subagent running.*Assistant.*Leaf/);
    const buttons = controls(page);
    buttons.find(c => c.label.includes('Assistant')).press();
    buttons.find(c => c.label.includes('Leaf')).press();
    assert.deepEqual(opened, [['a', assistant.id], ['a', leaf.id]]);
  });
}

test('a running grandchild stays with its agent ahead of the next sibling on its own computer', () => {
  const sibling = session('Other', { origin: 'subagent', parentId: parent.id, updatedAt: 2 });
  const data = snapshot([sibling, leaf, assistant, { ...assistant, id: 'b/Assistant', hostId: 'b' },
    { ...leaf, id: 'b/Leaf', hostId: 'b', parentId: 'Assistant', phase: 'needs_you', pendingRequestCount: 1 }]);
  data.hosts.push({ id: 'b', name: 'Two', connection: 'direct' });
  data.readings.push({ hostId: 'b', phase: 'ready' });
  data.projectsByHost.b = data.projectsByHost.a;
  data.sessions.push({ ...parent, id: 'b/Parent', hostId: 'b' });
  const [section, other] = home.homeView(data).sections;
  assert.deepEqual([other.running, other.waiting], [0, 1]);
  assert.deepEqual(home.homeNested(other.blocks[0].lines[0]).map(r => [r.sessionId, r.waiting]),
    [['b/Assistant', false], ['b/Leaf', true]]);
  const group = project.projectListView(projectInput(data), '', 3).groups[0];
  assert.deepEqual([section.running, section.waiting, group.kind, group.count], [1, 0, 'running', 1]);
  for (const line of [section.blocks[0].lines[0], group.rows[0]]) {
    assert.deepEqual(home.homeNested(line).map(r => [r.sessionId, r.level, r.running]), [
      [assistant.id, 1, false], [leaf.id, 2, true], [sibling.id, 1, false],
    ]);
  }
});

test('a repeated step session and a link back to it do not repeat agents or requests', () => {
  const again = { ...task.steps[0], id: 'again', name: 'Again', sessionId: 'a/Work', startedAt: 2 };
  const data = { ...snapshot([{ ...assistant, parentId: 'Work' }, { ...leaf, pendingRequestCount: 1 },
    session('Work', { origin: 'subagent', parentId: leaf.id })]), sessions: [],
    tasks: [{ ...task, steps: [task.steps[0], again] }] };
  const line = home.homeView(data).sections[0].blocks[0].lines[0];
  assert.deepEqual([line.waiting, line.running], [1, 0]);
  assert.deepEqual(home.homeNested(line).map(r => [r.title, r.waiting]), [
    ['Work', false], ['Assistant', false], ['Leaf', true], ['Again', false],
  ]);
});

test('a completed step stays done when its agent delegates to a running leaf', () => {
  const work = { ...task.steps[0], state: 'done', sessionId: 'a/Work' };
  const data = { ...snapshot([{ ...assistant, parentId: 'Work' }, leaf]), sessions: [],
    tasks: [{ ...task, running: false, steps: [work, task.steps[1]] }],
    taskSessions: [session('Work', { origin: 'task' })] };
  const section = home.homeView(data).sections[0];
  const group = project.projectListView(projectInput(data), '', 3).groups[0];
  assert.deepEqual([section.running, section.waiting, group.kind, group.count], [1, 0, 'running', 1]);
  for (const line of [section.blocks[0].lines[0], group.rows[0]]) {
    assert.deepEqual(home.homeNested(line).map(r => [r.sessionId, r.level, r.running]), [
      ['a/Work', 1, false], [assistant.id, 2, false], [leaf.id, 2, true], [undefined, 1, false],
    ]);
  }
});
