import assert from 'node:assert/strict';
import test from 'node:test';

import * as model from '../main/ets/yuyu/parity/YuyuHomeModel.ts';
import * as words from '../main/ets/yuyu/parity/YuyuHomeText.ts';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { all, controls, load, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';

const parts = { ...kit, scaledFont: (n, step) => n * (step === 6 ? 1.32 : 1), agentMarkMedia: () => null };
const cards = load('yuyu/parity/YuyuHomeCards.ets', parts);
const palette = {};

test('a reused card keeps the current copy, agent, stack and separate disclosure action', () => {
  const seen = [];
  const card = open(cards.YuyuHomeCard, {
    palette, data: { title: 'Old', subtitle: 'Done', agentId: 'codex' },
    onTap: () => seen.push('row'), onToggle: () => seen.push('toggle'), onLongPress: () => seen.push('menu'),
  });
  assert.match(textOn(card), /Old Done/);
  card.data = { title: 'All chats', subtitle: '2 more running', marks: ['aa', 'bb', 'aa', 'cc'],
    stacked: true, toggleLabel: 'Show fewer' };
  assert.match(textOn(card), /A B A C All chats 2 more running/);
  const actions = controls(card);
  actions.find(action => action.label.includes('All chats')).press();
  actions.find(action => action.label === 'chevron-up').press();
  actions.find(action => action.label.includes('All chats')).hold();
  assert.deepEqual(seen, ['row', 'toggle', 'menu']);
  card.data = { title: 'Work', subtitle: 'Running', tag: '4 sub-sessions', ring: ['run', 'wait'] };
  assert.equal(all(card, 'Canvas').length, 1);
  assert.match(textOn(card), /4 sub-sessions/);
});

const now = 1732000000000;
const host = (id, extra = {}) => ({ id, name: 'Computer ' + id, connection: 'direct', ...extra });
const session = (hostId, name, extra = {}) => ({
  id: hostId + '/' + name, hostId, hostName: 'Computer ' + hostId, title: name, projectName: 'Code',
  projectPath: '/code', agentId: 'codex', pendingRequestCount: 0, phase: 'idle', updatedAt: now, ...extra,
});
const project = { name: 'Code', path: '/code', lastOpenedAt: 1 };
const input = (extra = {}) => ({
  hosts: [host('a')], readings: [{ hostId: 'a', phase: 'ready' }], projectsByHost: { a: [project] },
  bots: [], sessions: [], ...extra,
});
const bot = { hostId: 'a', id: 'helper', name: 'Helper', agentId: 'codex', updatedAt: now, createdAt: now,
  avatar: { kind: 'monogram' }, chats: [
    { id: 'other', title: 'Second', sessionId: 'chat', kind: 'user', archived: false },
    { id: 'main', title: 'Main', kind: 'main', archived: false },
    { id: 'closed', title: 'Archived', kind: 'user', archived: true },
  ] };

test('an empty computer is only empty after it returned a complete snapshot', () => {
  for (const [change, state] of [
    [{ readings: [] }, 'reading'], [{ readings: [{ hostId: 'a', phase: 'failed' }] }, 'failed'],
    [{ hosts: [host('a', { connection: 'offline' })] }, 'offline'], [{}, 'empty'],
    [{ sessions: [session('a', 'active')] }, 'ready'],
  ]) {
    const result = model.homeView(input(change));
    assert.equal(result.sections[0].state, state);
  }
  assert.equal(model.homeView(input({ hosts: [], hostsUnread: true })).pair, false);
  assert.equal(model.homeView(input({ hosts: [] })).pair, true);
});

test('two computers with identical paths and ids stay separate, including a failed read', () => {
  const result = model.homeView(input({
    hosts: [host('a'), host('b')], projectsByHost: { a: [project], b: [project] },
    readings: [{ hostId: 'a', phase: 'failed' }, { hostId: 'b', phase: 'ready' }],
    sessions: [session('a', 'work'), session('b', 'work', { phase: 'running' })],
  }));
  assert.deepEqual(result.sections.map(s => [s.state, s.running]), [['failed', 0], ['ready', 1]]);
  assert.notEqual(result.sections[0].blocks[0].key, result.sections[1].blocks[0].key);
  assert.equal(result.sections[1].blocks[0].lines[0].session.id, 'b/work');
});

test('pinning, no project, Bot defaults and current computer capabilities', () => {
  const result = model.homeView(input({
    bots: [bot], botSessions: [session('a', 'chat', { agentId: 'pi', phase: 'running' })],
    sessions: [session('a', 'primary', { pinnedAt: 5 }), session('a', 'new', { scratch: true }),
      session('a', 'ask', { phase: 'needs_you', pendingRequestCount: 2 })],
  }));
  const [pinned, computer] = result.sections;
  assert.equal(pinned.blocks[0].lines[0].title, 'primary');
  assert.equal(computer.running, 1);
  assert.equal(computer.waiting, 1);
  const [chats, loose, folder] = computer.blocks;
  assert.deepEqual(chats.lines.map(l => l.agentId), ['codex', 'pi']);
  assert.equal(loose.project.project, undefined);
  assert.deepEqual(folder.lines.map(l => l.title), ['ask']);
  assert.equal(model.homeCan(host('a'), { phase: 'ready', missing: ['bots.newChat'] }, 'bots.newChat'), false);
  assert.equal(model.homeView(input({ bots: [bot], readings: [{ hostId: 'a', phase: 'ready',
    missing: ['bots.list'] }] })).sections[0].blocks.length, 0);
});

function makePage(extra = {}) {
  const scope = { ...parts, ...cards, ...model, ...words, relativeTimeText: () => 'now', sessionReasonText: () => 'Needs approval',
    LazyForEach(rows, draw) {
      for (let i = 0; i < rows.totalCount(); i++) draw(rows.getData(i));
    },
  };
  const { YuyuHomePage } = load('yuyu/parity/YuyuHomePage.ets', scope);
  return open(YuyuHomePage, { palette, input: input({ projectsByHost: {} }), nowMs: now, ...extra });
}

test('empty and populated Home in both languages and text extremes, on the same instance', () => {
  for (const language of ['en', 'zh-CN']) {
    for (const textSizeIndex of [0, 6]) {
      const chosen = [];
      const page = makePage({ language, textSizeIndex, onOpenSession: (...args) => chosen.push(args) });
      assert.match(textOn(page), /No sessions yet|还没有会话/);
      page.input = input({ sessions: [session('a', 'First')], bots: [bot] });
      assert.match(textOn(page), /First/);
      page.input = input({ sessions: [session('a', 'Second session')], bots: [bot] });
      assert.doesNotMatch(textOn(page), /First/);
      controls(page).find(c => c.label.includes('Second session')).press();
      assert.deepEqual(chosen, [['a', 'a/Second session']]);
      page.input = input({ layout: 'flat', bots: [bot], sessions: [session('a', 'Focus')] });
      assert.match(textOn(page), /Bots.*Helper.*(Projects|项目).*Focus/);
      page.language = language === 'en' ? 'zh-CN' : 'en';
      assert.match(textOn(page), language === 'en' ? /项目/ : /Projects/);
    }
  }
});

test('short, closed and full are independent for identical paths on different computers', () => {
  const modes = new Map([['project:a//code', 'short'], ['project:b//code', 'closed']]);
  const saved = [];
  const page = makePage({
    input: input({ hosts: [host('a'), host('b')], readings: ['a', 'b'].map(hostId => ({ hostId, phase: 'ready' })),
      projectsByHost: { a: [project], b: [project] },
      sessions: ['a', 'b'].flatMap(id => [1, 2, 3].map(n => session(id, id + n))) }),
    onReadMode: key => modes.get(key), onWriteMode: (key, mode) => { saved.push([key, mode]); modes.set(key, mode); },
    plan: ({ items }) => ({ full: items.map(i => i.id), short: [items[0].id], canShorten: true }),
  });
  assert.match(textOn(page), /a1/);
  assert.doesNotMatch(textOn(page), /a2|b1/);
  controls(page).find(c => c.label.includes('chevron-down') && !c.label.includes('Computer') &&
    !c.label.includes('Code')).press();
  assert.match(textOn(page), /a2/);
  controls(page).find(c => c.label.includes('Code')).press();
  assert.doesNotMatch(textOn(page), /a1/);
  controls(page).filter(c => c.label.includes('Code')).at(-1).press();
  assert.match(textOn(page), /b2/);
  assert.deepEqual(saved, [['project:a//code', 'full'], ['project:a//code', 'closed'], ['project:b//code', 'full']]);
});

test('live messages keep ties still, including the default chat, but attention rises', () => {
  const current = model.homeView(input({ sessions: [
    session('a', 'first'), session('a', 'last', { updatedAt: now + 1 }),
    session('a', 'wait', { phase: 'needs_you' }),
  ] })).sections[0].blocks[0];
  model.retainHomeOrder(current, ['a/first', 'a/wait', 'a/last']);
  assert.deepEqual(current.lines.map(l => l.title), ['wait', 'first', 'last']);
});
