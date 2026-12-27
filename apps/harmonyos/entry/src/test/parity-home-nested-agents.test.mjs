import assert from 'node:assert/strict';
import test from 'node:test';

import { controls, load, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { partsWords } from '../main/ets/yuyu/YuyuParityText.ts';
import * as home from '../main/ets/yuyu/parity/YuyuHomeModel.ts';
import * as words from '../main/ets/yuyu/parity/YuyuHomeText.ts';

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

test('expanded Home opens a running subagent dispatched by a child session', () => {
  const parts = { scaledFont: size => size, agentMarkMedia: () => null };
  const { YuyuHomePage } = load('yuyu/parity/YuyuHomePage.ets', {
    ...parts, ...home, ...words, ...load('yuyu/parity/YuyuHomeCards.ets', parts), partsWords,
    relativeTimeText: () => 'now', ListScroller: class {},
    LazyForEach(rows, draw) {
      for (let i = 0; i < rows.totalCount(); i++) draw(rows.getData(i));
      return { onMove() {} };
    },
  });
  const opened = [];
  const page = open(YuyuHomePage, { input: snapshot([child]), palette: {}, reduceMotion: true,
    onOpenSession: (...args) => opened.push(args) });
  controls(page).find(c => c.label.startsWith('1 sub-session')).press();
  assert.match(textOn(page), /Child/);
  page.input = snapshot([child, delegate]);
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

test('a child and its agent stay under their workflow step before the next human step', () => {
  const task = { id: 'flow', hostId: 'a', title: 'Flow', projectPath: '/site', status: 'running',
    createdAt: 1, updatedAt: 2, agents: ['codex'], steps: [
      { id: 'work', name: 'Work', sessionId: 'Work', state: 'running', rounds: 1, startedAt: 1 },
      { id: 'human', name: 'Human', state: 'not_reached', rounds: 0 },
    ] };
  const view = home.homeView({ ...snapshot([{ ...child, parentId: 'Work' }, delegate]),
    sessions: [], tasks: [task] });
  const rows = home.homeNested(view.sections[0].blocks[0].lines[0]);
  assert.deepEqual(rows.map(row => [row.title, row.sessionId]), [
    ['Work', 'a/Work'], ['Child', child.id], ['Delegate', delegate.id], ['Human', undefined],
  ]);
});
