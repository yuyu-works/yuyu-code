import assert from 'node:assert/strict';
import test from 'node:test';

import { personalAgentCopy } from '../main/ets/yuyu/YuyuPersonalAgentText.ts';
import * as model from '../main/ets/yuyu/parity/YuyuHomeModel.ts';
import * as words from '../main/ets/yuyu/parity/YuyuHomeText.ts';
import * as listWords from '../main/ets/yuyu/parity/YuyuHomeListText.ts';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { all, controls, load, open, textNodes, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { workflowParts } from './workflow-parts.mjs';

const parts = workflowParts({ scaledFont: (n, step) => n * (step === 6 ? 1.32 : 1) });
Object.assign(parts, load('components/WorkflowRecord.ets', parts));
const cards = { ...load('yuyu/parity/YuyuHomeCards.ets', parts), ...load('yuyu/parity/YuyuHomeMoreTail.ets', parts) };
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
  card.data = { title: 'Work', subtitle: 'Running', tag: '4 sub-sessions', states: 'running,waiting' };
  assert.equal(all(card, 'Canvas').length, 1);
  assert.match(textOn(card), /4 sub-sessions/);
});

test('stack counts color each phrase and announce the full summary without the arrow', () => {
  const card = open(cards.YuyuHomeCard, {
    palette: { ink: 'ink', ink3: 'ink3', att: 'att' },
    data: { title: 'Batch', subtitle: 'Fallback', state: 'wait', stacked: true,
      counts: { running: '3 running', waiting: '1 needs you', rest: '25 sessions' } },
  });
  assert.match(textOn(card), /Batch 3 running .*1 needs you .*25 sessions chevron-right/);
  const spans = all(card, 'Span');
  assert.equal(spans[0].fontColor[0], 'ink');
  assert.equal(spans[0].fontWeight[0], 'FontWeight.Medium');
  assert.ok(spans.some(span => span.fontColor[0] === 'att'));
  assert.equal(spans.at(-1).fontColor[0], 'ink3');
  const label = all(card, 'Row').find(row => row.onClick).accessibilityText[0];
  assert.match(label, /Batch.*3 running.*1 needs you.*25 sessions/);
  assert.doesNotMatch(label, /Fallback|chevron/);
  card.data = { title: 'All 6 sessions', subtitle: '', stacked: true, counts: { rest: 'A · B · C' } };
  assert.match(textOn(card), /All 6 sessions A · B · C chevron-right/);
  assert.deepEqual(all(card, 'Span').map(span => span.fontColor[0]), ['ink3']);
});

test('what waits for the user is counted in white on orange, on a row and beside a heading', () => {
  const colors = { ink: 'ink', att: 'att', attTint: 'attTint', attDot: 'attDot' };
  for (const page of [
    open(cards.YuyuHomeCard, { palette: colors, data: { title: 'Work', subtitle: 'Needs you', state: 'wait', waiting: 2 } }),
    open(cards.YuyuHomeHeading, { palette: colors, data: { title: 'Code', waiting: 2 } }),
  ]) {
    const { set } = textNodes(page).find(node => node.text === '2');
    assert.deepEqual([set.fontColor[0], set.backgroundColor[0]], ['Color.White', 'attDot']);
  }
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
  const scope = { ...kit, ...parts, ...cards, ...model, ...words, ...listWords, personalAgentCopy, vibrator: { startVibration: async () => {} },
    PopEntry: { row: (name, icon, action) => ({ name, icon, action, dangerous() {} }) },
    ListScroller: class {
      closeAllSwipeActions() {}
      scrollToItemInGroup() {}
      scrollTo() {}
    },
    curves: { springMotion: (response, damping) => ({ response, damping }) },
    TransitionEffect: { IDENTITY: 'none', translate: value => value,
      asymmetric: (appear, disappear) => ({ appear, disappear }) }, relativeTimeText: () => 'now', sessionReasonText: () => 'Needs approval',
    LazyForEach(rows, draw) {
      for (let i = 0; i < rows.totalCount(); i++) draw(rows.getData(i));
      return { onMove() {} };
    },
  };
  const { YuyuHomePage } = load('yuyu/parity/YuyuHomePage.ets', scope);
  const { input: initialInput, ...rest } = extra;
  const inputBox = new model.HomeInputBox(initialInput ?? input({ projectsByHost: {} }));
  return open(YuyuHomePage, {
    palette, inputBox, inputVersion: 1, nowMs: now, reduceMotion: true,
    getUIContext: () => ({ getComponentUtils: () => ({ getRectangleById: () => ({ size: { height: 0 } }) }) }),
    ...rest,
  });
}

function setHomeInput(page, next) {
  page.inputBox.current = next;
  page.inputVersion++;
}

test('empty and populated Home in both languages and text extremes, on the same instance', () => {
  for (const language of ['en', 'zh-CN']) {
    for (const textSizeIndex of [0, 6]) {
      const chosen = [];
      const page = makePage({ language, textSizeIndex, onOpenSession: (...args) => chosen.push(args) });
      assert.match(textOn(page), /No sessions yet|还没有会话/);
      setHomeInput(page, input({ sessions: [session('a', 'First')], bots: [bot] }));
      assert.match(textOn(page), /First/);
      setHomeInput(page, input({ sessions: [session('a', 'Second session')], bots: [bot] }));
      assert.doesNotMatch(textOn(page), /First/);
      controls(page).find(c => c.label.includes('Second session')).press();
      assert.deepEqual(chosen, [['a', 'a/Second session']]);
      setHomeInput(page, input({ layout: 'flat', bots: [bot], sessions: [session('a', 'Focus')] }));
      assert.match(textOn(page), /Bots.*Helper.*(Projects|项目).*Focus/);
      page.language = language === 'en' ? 'zh-CN' : 'en';
      assert.match(textOn(page), language === 'en' ? /项目/ : /Projects/);
    }
  }
});

test('Bot and project headings keep the chevron on one line except at large text sizes', () => {
  for (const kind of ['bot', 'project']) {
    for (const collapsed of [false, true]) {
      const heading = open(cards.YuyuHomeHeading, { palette, textSizeIndex: 2, data: {
        kind, collapsed, title: 'Long title', detail: 'Laptop', runningText: '9 running',
        waitingText: '1 needs you', total: kind === 'bot' ? '46 chats' : '46',
      } });
      const fields = () => all(heading, 'Text').filter(text => text.flexShrink);
      assert.ok(fields().length > 0);
      assert.ok(fields().every(text => text.maxLines?.[0] === 1 &&
        text.textOverflow?.[0].overflow === 'TextOverflow.Ellipsis'));
      if (kind === 'bot') assert.match(textOn(heading), /Laptop.*9 running.*1 needs you.*46 chats chevron-/);
      heading.textSizeIndex = 6;
      assert.ok(fields().every(text => text.maxLines?.[0] > 1));
    }
  }
});

function homeCountViews() {
  const heading = open(cards.YuyuHomeHeading, { palette, data: {
    kind: 'bot', title: 'Helper', runningText: '9 running', waitingText: '1 needs you', total: '46 chats',
    accessibilityLabel: 'Helper · 46 chats · 9 running · 1 needs you',
  } });
  const batch = open(cards.YuyuHomeCard, { palette, data: {
    title: 'Helper', subtitle: '', stacked: true, face: bot, counts: { running: '3 running', rest: '25 sessions' },
  } });
  return [[heading, '46 chats'], [batch, '25 sessions']];
}

test('Bot and batch counts drop the entire total before truncating activity beside the chevron', () => {
  for (const [view, total] of homeCountViews()) {
    for (const size of [2, 3, 4, 5]) {
      view.textSizeIndex = size;
      const fields = textNodes(view).filter(field => field.set.displayPriority);
      assert.deepEqual(fields.map(field => field.set.maxLines[0]), [1, 1]);
      assert.equal(fields[0].set.textOverflow[0].overflow, 'TextOverflow.Ellipsis');
      assert.ok(fields[0].set.constraintSize[0].maxWidth.startsWith('calc(100% - '));
      assert.equal(fields[1].text, ' · ' + total);
      assert.ok(fields[0].set.displayPriority[0] > fields[1].set.displayPriority[0]);
      assert.ok(all(view, 'YuyuIcon').at(-1).displayPriority[0] > fields[1].set.displayPriority[0]);
      assert.ok(all(view, 'Row').some(row => row.accessibilityText?.[0].includes(total)));
    }
  }
});

test('two-line Bot and batch summaries keep their text and chevron out of priority layout', () => {
  for (const [view, total] of homeCountViews()) {
    view.textSizeIndex = 6;
    const summary = textNodes(view).find(field => !field.text && field.set.flexShrink);
    assert.equal(summary.set.maxLines[0], 2);
    assert.equal(summary.set.displayPriority, undefined);
    assert.equal(all(view, 'YuyuIcon').at(-1).displayPriority, undefined);
    assert.ok(textOn(view).includes(total + ' chevron-'));
  }
});

test('a theme image shows through Home rows and headings except for the sticky computer', () => {
  const page = makePage({ palette: { desk: 'desk', card: 'card' }, input: input({
    bots: [bot], sessions: [session('a', 'Pin', { pinnedAt: 1 }), session('a', 'Work')],
  }) });
  const background = node => node.backgroundColor?.[0];
  const headings = () => all(page, 'Column').filter(column => column.borderRadius?.[0] === 0).map(background);
  for (const color of ['desk', 'Color.Transparent', 'desk']) {
    page.clearBackground = color !== 'desk';
    assert.equal(background(all(page, 'Column')[0]), color);
    const rows = all(page, 'ListItem');
    assert.ok(rows.length && rows.every(row => background(row) === color));
    assert.deepEqual(headings(), [color, 'desk', color, color]);
    assert.ok(all(page, 'Column').some(column => background(column) === 'card'));
  }
});

test('only collapsed cards round their corners, keeping sticky headings opaque to the edges', () => {
  for (const kind of ['host', 'pinned', 'section', 'bot', 'project']) {
    const heading = open(cards.YuyuHomeHeading, { palette, data: { kind, title: 'Title' } });
    assert.equal(all(heading, 'Column')[0].borderRadius[0], 0);
    heading.data = { ...heading.data, collapsed: true, joinAbove: true };
    const card = kind === 'bot' || kind === 'project';
    assert.deepEqual(all(heading, 'Column')[0].borderRadius[0],
      card ? { topLeft: 0, topRight: 0, bottomLeft: 18, bottomRight: 18 } : 0);
    assert.equal(all(heading, 'Divider').length, card ? 1 : 0);
    if (card) {
      heading.palette = { card: 'card' };
      heading.clearBackground = true;
      assert.equal(all(heading, 'Column')[0].backgroundColor[0], 'card');
    }
  }
});

test('connection copy stays on a single line while long computer and Bot names can grow to two', () => {
  for (const textSizeIndex of [2, 6]) {
    for (const kind of ['host', 'bot']) {
      const heading = open(cards.YuyuHomeHeading, { palette, textSizeIndex,
        data: { kind, title: 'Office computer', detail: 'Offline · 1 hour ago' } });
      const [name, detail] = all(heading, 'Text');
      assert.equal(name.flexShrink[0], 1);
      assert.equal(name.maxLines[0], textSizeIndex === 2 ? 1 : 2);
      assert.equal(name.textOverflow[0].overflow, 'TextOverflow.Ellipsis');
      if (kind === 'host') {
        assert.equal(detail.maxLines[0], 1);
        assert.equal(detail.textOverflow[0].overflow, 'TextOverflow.Ellipsis');
        assert.equal(detail.flexShrink[0], 0);
        assert.equal(detail.constraintSize[0].maxWidth, '60%');
      }
    }
  }
});

test('flat Home only names each computer in headings and pins, and omits it on one computer', () => {
  const source = input({ layout: 'flat', bots: [bot], sessions: [
    session('a', 'Pinned', { pinnedAt: 1, projectName: 'web' }),
    session('a', 'Regular', { phase: 'running', projectName: 'web' }),
  ], projectsByHost: { a: [{ ...project, name: '官网' }] }, detailBySession: { 'a/Regular': '写测试' } });
  const page = makePage({ input: source, language: 'zh-CN' });
  assert.doesNotMatch(textOn(page), /Computer a|web/);
  assert.match(textOn(page), /Pinned 官网/);
  setHomeInput(page, { ...source, hosts: [host('a'), host('b')],
    readings: ['a', 'b'].map(hostId => ({ hostId, phase: 'ready' })) });
  const text = textOn(page);
  assert.equal(text.match(/Computer a/g)?.length, 3);
  assert.match(text, /Pinned 官网 · Computer a.*Helper.*Computer a.*官网 2 Computer a/);
  assert.match(text, /Regular 正在运行 .*写测试/);
  const spoken = all(page, 'Row').map(row => row.accessibilityText?.[0] ?? '');
  assert.match(spoken.find(label => label.startsWith('Pinned')), /官网 · Computer a/);
  assert.doesNotMatch(spoken.find(label => label.startsWith('Regular')), /Computer a/);
});

test('flat sorting and pins use the project display name on the right computer with a folder fallback', () => {
  const source = input({ layout: 'flat', sort: 'name', hosts: [host('a'), host('b')],
    readings: ['a', 'b'].map(hostId => ({ hostId, phase: 'ready' })),
    projectsByHost: { a: [{ ...project, name: 'Zulu' }], b: [{ ...project, name: 'Alpha' }] },
    sessions: ['a', 'b'].flatMap(id => [
      session(id, 'Pin-' + id, { pinnedAt: 1, projectName: 'web' }), session(id, 'Row-' + id),
    ]).concat(session('a', 'Missing', { pinnedAt: 2, projectPath: '/legacy', projectName: 'legacy' })),
  });
  const text = textOn(makePage({ input: source }));
  assert.match(text, /Pin-a Zulu · Computer a/);
  assert.match(text, /Pin-b Alpha · Computer b/);
  assert.match(text, /Missing legacy · Computer a/);
  assert.match(text, /Projects.*Alpha.*Zulu/);
});

test('short, closed and full are independent for identical paths on different computers', () => {
  const modes = new Map([['project:a//code', 'short'], ['project:b//code', 'closed']]);
  const saved = [];
  const page = makePage({
    input: input({ hosts: [host('a'), host('b')], readings: ['a', 'b'].map(hostId => ({ hostId, phase: 'ready' })),
      projectsByHost: { a: [project], b: [project] },
      sessions: ['a', 'b'].flatMap(id => [1, 2, 3].map(n => session(id, id + n))) }),
    onReadMode: key => modes.get(key), onWriteMode: (key, mode) => { saved.push([key, mode]); modes.set(key, mode); },
  });
  assert.match(textOn(page), /a1/);
  assert.doesNotMatch(textOn(page), /a2 now|b1 now/);
  controls(page).find(c => c.label === 'chevron-down').press();
  assert.match(textOn(page), /a2 now/);
  controls(page).find(c => c.label.includes('Code')).press();
  assert.doesNotMatch(textOn(page), /a1/);
  controls(page).filter(c => c.label.includes('Code')).at(-1).press();
  assert.match(textOn(page), /b2/);
  assert.deepEqual(saved, [['project:a//code', 'full'], ['project:a//code', 'closed'], ['project:b//code', 'full']]);
});

test('live messages keep ties still, including the default chat, but attention rises', () => {
  const current = model.homeView(input({ sessions: [
    session('a', 'first', { phase: 'running' }), session('a', 'last', { phase: 'running', updatedAt: now + 1 }),
    session('a', 'wait', { phase: 'needs_you' }),
  ] })).sections[0].blocks[0];
  model.retainHomeOrder(current, ['a/first', 'a/wait', 'a/last']);
  assert.deepEqual(current.lines.map(l => l.title), ['wait', 'first', 'last']);
});

test('Bot keeps dispatched work as a separate one-line row beside the inline show-more tail', () => {
  const calls = [];
  const source = input({ bots: [{ ...bot, chats: [...bot.chats,
    { id: 'extra', kind: 'user', title: 'Another chat', archived: false }] }], botSessions: [
    session('a', 'chat', { phase: 'running', agentId: 'pi' }),
    session('a', 'outside', { origin: 'bot_work', bot: { botId: bot.id, role: 'work' },
      scratch: true, phase: 'needs_you', pendingRequestCount: 1 }),
  ] });
  const page = makePage({ input: source, onOpenBotChats: (...args) => calls.push(args) });
  controls(page).find(c => c.label.includes('1 dispatched session')).press();
  page.maxCount = 1;
  const text = textOn(page);
  assert.match(text, /Show 2 more.*1 running.*All/);
  assert.match(text, /1 dispatched session.*1 needs you/);
  all(page, 'Stack').find(s => s.accessibilityText?.[0] === 'All 3 chats').onClick[0]();
  assert.deepEqual(calls, [['a', 'helper', 'sent'], ['a', 'helper', 'chats']]);
});

test('Bot dispatched row and more tail show only the single highest-priority status', () => {
  const work = { origin: 'bot_work', bot: { botId: bot.id, role: 'work' }, scratch: true };
  const source = input({ bots: [{ ...bot, chats: [...bot.chats,
    { id: 'extra', kind: 'user', title: 'Another chat', archived: false }] }], botSessions: [
    session('a', 'active', { ...work, phase: 'running' }),
    session('a', 'result', { ...work, unread: true }),
  ] });
  const page = makePage({ input: source, language: 'zh-CN', onReadMode: () => 'full' });
  assert.match(textOn(page), /派出去的 2 个会话.*1 个运行中/);
  assert.doesNotMatch(textOn(page), /有新结果/);
  page.language = 'en';
  assert.match(textOn(page), /2 dispatched sessions.*1 running/);
  page.maxCount = 1;
  assert.match(textOn(page), /Show 2 more.*All/);
  assert.match(textOn(page), /2 dispatched sessions.*1 running/);
  page.language = 'zh-CN';
  assert.match(textOn(page), /再显示 2 个.*全部/);
});

test('the project one-line tail expands inline, collapses back, and opens the full list via All', () => {
  const calls = [];
  const source = input({ sessions: ['aa', 'bb', 'cc', 'dd', 'ee', 'ff'].map(name =>
    session('a', name, { agentId: name })) });
  const page = makePage({ input: source, onOpenProjectList: (...args) => calls.push(args),
    maxCount: 1 });
  assert.match(textOn(page), /Show 5 more.*All/);
  assert.doesNotMatch(textOn(page), /ff now/);
  controls(page).find(c => c.label.includes('Show 5 more')).press();
  assert.match(textOn(page), /ff now.*Show less.*All/);
  assert.equal(all(page, 'Stack').some(s => s.accessibilityText?.[0] === 'Show fewer'), false);
  controls(page).find(c => c.label.includes('Show less')).press();
  assert.match(textOn(page), /Show 5 more/);
  assert.doesNotMatch(textOn(page), /ff now/);
  all(page, 'Stack').find(s => s.accessibilityText?.[0] === 'All 6 sessions').onClick[0]();
  assert.deepEqual(calls, [['a', '/code']]);
});

test('each project counts its own pins once across all pin scopes and linked folders', () => {
  const source = input({
    hosts: [host('a'), host('b')], readings: ['a', 'b'].map(hostId => ({ hostId, phase: 'ready' })),
    projectsByHost: { a: [{ ...project, folders: ['/linked'] }], b: [project] },
    sessions: [
      session('a', 'Regular'), session('a', 'Project', { pinnedAt: 1, pinScope: 'project' }),
      session('a', 'Sidebar', { pinnedAt: 2, pinScope: 'sidebar', projectPath: '/linked' }),
      session('a', 'Computer', { pinnedAt: 3, pinScope: 'global' }), session('b', 'Regular'),
    ],
  });
  for (const layout of ['computer', 'flat']) {
    const blocks = model.homeView({ ...source, layout }).sections.flatMap(section => section.blocks);
    const projects = blocks.filter(block => block.kind === 'project');
    assert.equal(projects.find(block => block.host.id === 'a').total, 4);
    assert.equal(projects.find(block => block.host.id === 'b').total, 1);
    assert.equal(blocks.filter(block => block.kind === 'pinned').flatMap(block => block.lines).length, 3);
  }
});

test('project heading and tail count all 31 sessions across seven cards and a separate pin', () => {
  const source = input({
    bots: [bot], shownBotIds: [bot.id],
    sessions: [session('a', 'Pinned', { pinnedAt: 1 }),
      ...Array.from({ length: 6 }, (_, i) => session('a', 'Regular ' + i))],
    botSessions: Array.from({ length: 24 }, (_, i) => session('a', 'Work ' + i, {
      origin: 'bot_work', bot: { botId: bot.id, role: 'work' },
    })),
  });
  const [pinned, computer] = model.homeView(source).sections;
  const [chats, folder] = computer.blocks;
  assert.equal(pinned.blocks[0].lines.length, 1);
  assert.equal(chats.lines.length, 2);
  assert.equal(folder.lines.length, 7);
  const choice = model.homeSelection(folder, 'full', 5, 1);
  assert.equal(choice.visible.length, 5);
  const tail = model.homeMore(folder, choice);
  assert.equal(tail.total, 31);
  assert.equal(tail.more, 2);
  const page = makePage({ input: source, language: 'zh-CN' });
  assert.match(textOn(page), /共 2 个对话.*Code 31 .*再显示 2 个.*全部/);
  assert.ok(all(page, 'Stack').some(s => s.accessibilityText?.[0] === '全部 31 个会话'));
});

test('approvals take precedence over running in sessions, chats and individual batch members', () => {
  const waiting = { phase: 'running', pendingRequestCount: 2 };
  const work = { origin: 'bot_work', bot: { botId: bot.id, role: 'work' } };
  const source = input({
    bots: [bot], shownBotIds: [bot.id], sessions: [session('a', 'Regular', waiting)],
    botSessions: [session('a', 'chat', waiting), session('a', 'Review', { ...work, ...waiting }),
      session('a', 'Build', { ...work, phase: 'running' })],
  });
  const computer = model.homeView(source).sections[0];
  const [chats, folder] = computer.blocks;
  const batch = folder.lines.find(line => line.batch);
  assert.equal(chats.lines.find(line => line.waiting).running, 0);
  assert.equal(folder.lines.find(line => !line.batch).running, 0);
  assert.deepEqual([batch.running, batch.waiting], [1, 1]);
  assert.deepEqual([computer.running, computer.waiting], [1, 3]);
  assert.match(textOn(makePage({ input: source })), /Helper 1 running .*1 needs you .*2 sessions chevron-right/);
});

test('project tails count waiting sessions inside a hidden batch and keep the first request visible', () => {
  const work = { origin: 'bot_work', bot: { botId: bot.id, role: 'work' } };
  const first = session('a', 'First', { phase: 'needs_you', updatedAt: now + 1 });
  const source = input({
    bots: [bot], shownBotIds: [bot.id],
    sessions: [first, session('a', 'Next', { pendingRequestCount: 3, updatedAt: now - 1 })],
    botSessions: [
      session('a', 'Review', { ...work, pendingRequestCount: 2 }),
      session('a', 'Question', { ...work, phase: 'needs_you' }),
      session('a', 'Build', { ...work, phase: 'running' }),
    ],
  });
  const folder = model.homeView(source).sections[0].blocks.find(block => block.kind === 'project');
  assert.equal(folder.waiting, 4);
  for (const [mode, max] of [['short', 5], ['full', 1]]) {
    const choice = model.homeSelection(folder, mode, max, 1);
    assert.deepEqual(choice.visible.map(line => model.homeTarget(folder, line).sessionId), [first.id]);
    const tail = model.homeMore(folder, choice);
    assert.deepEqual([tail.waiting, tail.running, tail.total, tail.more], [3, 1, 5, 2]);
  }
  const opened = [];
  const page = makePage({ input: source, onReadMode: () => 'short',
    onOpenProjectList: (...args) => opened.push(args) });
  assert.match(textOn(page), /First.*Show 2 more.*3 need you.*All/);
  all(page, 'Stack').find(s => s.accessibilityText?.[0] === 'All 5 sessions').onClick[0]();
  assert.deepEqual(opened, [['a', '/code']]);
});

test('a project with only Bot work still opens, counting running sessions inside its one batch', () => {
  const work = [1, 2, 3].map(i => session('a', 'w' + i, { origin: 'bot_work',
    bot: { botId: bot.id, role: 'work' }, phase: i === 3 ? 'idle' : 'running' }));
  const source = input({ bots: [bot], shownBotIds: [bot.id], botSessions: work });
  const group = model.homeView(source).sections[0];
  assert.equal(group.running, 2);
  assert.equal(group.blocks[1].lines.length, 1);
  assert.equal(group.blocks[1].lines[0].batch, 3);
  assert.equal(group.blocks[1].open, true);
  const opened = [];
  const openedSessions = [];
  const page = makePage({
    input: source,
    onOpenBotWork: (...args) => opened.push(args),
    onOpenSession: (...args) => openedSessions.push(args),
  });
  controls(page).find(c => c.label.includes('3 sessions')).press();
  assert.deepEqual(opened, []);
  assert.match(textOn(page), /w1.*w2.*w3.*All/);
  controls(page).find(c => c.label.includes('w1')).press();
  assert.deepEqual(openedSessions, [['a', 'a/w1']]);
  all(page, 'Row').find(r => r.accessibilityText?.[0] === 'All 3 sessions').onClick[0]();
  assert.deepEqual(opened, [['a', 'helper', '/code']]);
  setHomeInput(page, input({ bots: [bot], shownBotIds: [bot.id], botSessions: work.slice(0, 1) }));
  assert.match(textOn(page), /w1/);
  assert.equal(all(page, 'BotAvatarView').length, 2);
});

test('English waiting actions get the full line before tappable sub-session and member counts', () => {
  const children = Array.from({ length: 12 }, (_, i) => session('a', 'part' + i, {
    parentId: 'parent', phase: i === 0 ? 'needs_you' : 'idle', pendingRequestCount: i === 0 ? 1 : 0,
  }));
  const members = Array.from({ length: 8 }, (_, i) => ({
    name: 'Analyst' + i, colorKey: 'purple', sessionId: null, summary: null, working: false, needsYou: i < 2,
  }));
  for (const [subtitle, tag, child, data] of [
    ['1 sub-session needs you', '12 sub-sessions', 'part0', {
      sessions: [session('a', 'parent', { pinnedAt: 5 }), ...children],
    }],
    ['2 members need you', '8 members', 'Analyst0', {
      sessions: [session('a', 'lead', { pinnedAt: 6 })], swarmBySession: { 'a/lead': members },
    }],
  ]) {
    const page = makePage({ language: 'en', textSizeIndex: 6, input: input(data) });
    const disclosure = () => all(page, 'Row').find(row => row.accessibilityText?.[0] === tag);
    const label = textNodes(page).find(node => node.text === subtitle);
    assert.ok(label, subtitle);
    assert.equal(label.set.width[0], '100%');
    assert.equal(label.set.maxLines, undefined);
    assert.equal(label.set.textOverflow, undefined);
    assert.equal(disclosure().constraintSize[0].maxWidth, '100%');
    assert.ok(!textOn(page).includes(child));
    disclosure().onClick[0]();
    assert.ok(textOn(page).includes(child), textOn(page));
    disclosure().onClick[0]();
    assert.ok(!textOn(page).includes(child));
    page.textSizeIndex = 2;
    assert.equal(disclosure().constraintSize[0].maxWidth, '100%');
    assert.equal(textNodes(page).find(node => node.text === subtitle)?.set.width[0], '100%');
  }
});

test('a chat that asks whether to start a workflow says that once in large text too', () => {
  const page = makePage({ language: 'en', textSizeIndex: 6, input: input({ workflowAsks: ['a/parent'], sessions: [
    session('a', 'parent', { phase: 'needs_you', pendingRequestCount: 1 }), session('a', 'part', { parentId: 'parent' }),
  ] }) });
  assert.match(textOn(page), /parent Needs your decision\s+· Start a workflow\? 1 sub-session/);
  assert.doesNotMatch(textOn(page), /Needs approval/);
});

test('nested sessions, swarm members and subagents stay inside their parent', () => {
  const chosen = [];
  const page = makePage({ input: input({
    sessions: [session('a', 'parent'), session('a', 'child', { parentId: 'parent', phase: 'running' }),
      session('a', 'deep', { parentId: 'child' })],
    subSessions: [session('a', 'delegate', { parentId: 'parent', origin: 'subagent' })],
  }), onOpenSession: (...args) => chosen.push(args), onOpenSwarm: (id, member) => chosen.push([id, member.name]) });
  assert.match(textOn(page), /1 sub-session running/);
  controls(page).find(c => c.label.startsWith('3 sub-sessions')).press();
  assert.match(textOn(page), /child.*deep.*delegate/);
  controls(page).find(c => c.label.includes('deep')).press();
  setHomeInput(page, input({ sessions: [session('a', 'lead')], swarmBySession: {
    'a/lead': [{ name: 'Analyst', colorKey: 'purple', sessionId: null, summary: null, working: true, needsYou: false }],
  } }));
  controls(page).find(c => c.label.startsWith('1 member')).press();
  controls(page).find(c => c.label.includes('Analyst')).press();
  assert.deepEqual(chosen, [['a', 'a/deep'], ['a/lead', 'Analyst']]);
});

/** Unfolds the steps of the one workflow on a page. */
const unfoldSteps = page => controls(page).find(c => /^ · \d+\/\d+ chevron-/.test(c.label)).press();

test('workflow steps include future and human steps without a session target', () => {
  const task = { id: 'w', hostId: 'a', title: 'Flow', projectPath: '/code', status: 'running',
    createdAt: now, updatedAt: now, at: 1, running: true, agents: ['codex'], steps: [
      { id: 's', name: 'Compile', state: 'running', rounds: 2, agentId: 'codex', sessionId: 'go' },
      { id: 'u', name: 'Human', state: 'not_reached', rounds: 0 },
    ] };
  const picked = [];
  const page = makePage({ input: input({ tasks: [task] }), onOpenSession: (...args) => picked.push(args) });
  const step = all(page, 'Row').find(row => row.accessibilityText?.[0] === 'Step 1 of 2');
  assert.equal(step.flexShrink[0], 0);
  assert.equal(textNodes(page).find(node => node.text === ' · 1/2').set.maxLines[0], 1);
  unfoldSteps(page);
  assert.match(textOn(page), /Compile.*Round 2.*Human Not reached/);
  assert.equal(controls(page).some(c => c.label.includes('Human')), false);
  controls(page).find(c => c.label.includes('Round 2')).press();
  assert.deepEqual(picked, [['a', 'a/go']]);
});

test('steps without an agent reserve the person mark for reached human steps', () => {
  const steps = ['not_reached', 'waiting', 'running', 'needs_you', 'done', 'error'].map(state =>
    ({ id: state, name: state, state, rounds: 0 }));
  const task = { id: 'w', hostId: 'a', title: 'Flow', projectPath: '/code', status: 'running',
    createdAt: now, updatedAt: now, at: 1, running: true, agents: [], steps };
  const page = makePage({ input: input({ tasks: [task] }), palette: { lineStrong: 'line' } });
  unfoldSteps(page);
  const circles = all(page, 'Circle');
  assert.equal(circles.length, 3);
  assert.ok(circles.every(c => c.width[0] === 14 && c.height[0] === 14 &&
    c.strokeWidth[0] === 1.5 && c.stroke[0] === 'line' && c.fill[0] === 'Color.Transparent'));
  assert.match(textOn(page), /user needs_you.*user done.*user error/);
});

test('full swipe can only archive, restore uses the same target, delete waits for confirmation', () => {
  const seen = [];
  let undo;
  let confirm;
  const page = makePage({
    input: input({ sessions: [session('a', 'Original')] }),
    onArchive: (target, action, restore) => { seen.push([target.sessionId, action]); undo = restore; },
    onRestore: target => seen.push([target.sessionId, 'restored']),
    onConfirmDelete: (target, proceed) => { confirm = proceed; },
    onDelete: target => seen.push([target.sessionId, 'deleted']),
    getUIContext: () => ({ px2vp: n => n, getComponentUtils: () => ({
      getRectangleById: () => ({ size: { width: 320, height: 66 }, windowOffset: { x: 0, y: 0 } }),
    }) }),
  });
  const swipe = all(page, 'ListItem').at(-1).swipeAction[0];
  assert.equal(swipe.start.onAction, undefined);
  swipe.end.onAction();
  undo();
  controls(page).find(c => c.label.includes('Original')).hold();
  assert.equal(page.menuOpen, true);
  page.commands.find(entry => entry.name === 'Delete').action();
  assert.deepEqual(seen, [['a/Original', 'archive'], ['a/Original', 'restored']]);
  confirm();
  assert.deepEqual(seen.at(-1), ['a/Original', 'deleted']);
});

test('menus drop unsupported writes, keep child archive choices and preserve host boundaries', () => {
  const source = input({ readings: [{ hostId: 'a', phase: 'ready', missing: [
    'sessions.delete', 'sessions.fork', 'projects.move', 'bots.newChat', 'bots.archiveChat',
  ] }], bots: [bot], sessions: [session('a', 'root'), session('a', 'child', { parentId: 'root' })] });
  const [chats, folder] = model.homeView(source).sections[0].blocks;
  assert.ok(!model.blockActions(folder).includes('reorder'));
  assert.ok(!model.blockActions(chats).includes('newChat'));
  assert.ok(!model.lineActions(chats, chats.lines[1]).includes('archive'));
  const actions = model.lineActions(folder, folder.lines[0]);
  assert.ok(!actions.includes('fork') && !actions.includes('delete'));
  assert.ok(actions.includes('archiveAll') && actions.includes('archiveOnly'));
  assert.deepEqual(model.lineActions({ ...folder, host: host('a', { connection: 'offline' }) }, folder.lines[0]), []);
});

for (const [name, visibility, shown, scratch, expected] of [
  ['explicit project', 'project', false, false, true],
  ['private work overrides the Bot', 'bot_private', true, false, false],
  ['inherited project', undefined, true, false, true],
  ['private by default', undefined, false, false, false],
  ['scratch with explicit project', 'project', true, true, false],
]) {
  test('work placement: ' + name, () => {
    const work = session('a', 'dispatch', { origin: 'bot_work', bot: { botId: bot.id, role: 'work' }, scratch });
    const source = input({ bots: [bot], botSessions: [work],
      visibilityBySession: visibility ? { [work.id]: visibility } : undefined,
      shownBotIds: shown ? [bot.id] : undefined });
    const [chats, folder] = model.homeView(source).sections[0].blocks;
    assert.equal(folder?.lines.length ?? 0, expected ? 1 : 0);
    assert.equal(chats.unplaced.length, expected ? 0 : 1);
    assert.equal(model.isProjectListed(work, visibility, shown), expected);
  });
}

test('quiet work returns to recency except for an explicit project ordering', () => {
  const sessions = [session('a', 'alpha'), session('a', 'beta', { updatedAt: now + 3600000 })];
  const latest = model.homeView(input({ sessions })).sections[0].blocks[0];
  model.retainHomeOrder(latest, ['a/alpha', 'a/beta']);
  assert.deepEqual(latest.lines.map(line => line.title), ['beta', 'alpha']);
  const named = model.homeView(input({ sessions, projectsByHost: { a: [{ ...project, sessionSort: 'name' }] } }))
    .sections[0].blocks[0];
  model.retainHomeOrder(named, ['a/beta', 'a/alpha']);
  assert.deepEqual(named.lines.map(line => line.title), ['alpha', 'beta']);
});

test('closing a short group and rebuilding Home restores the short length', () => {
  const modes = new Map([['project:a//code', 'short']]);
  const props = { input: input({ sessions: ['aa', 'bb', 'cc'].map(name => session('a', name)) }),
    onReadMode: key => modes.get(key), onWriteMode: (key, mode) => modes.set(key, mode) };
  const first = makePage(props);
  controls(first).find(c => c.label.includes('Code')).press();
  const next = makePage(props);
  assert.doesNotMatch(textOn(next), /aa now/);
  controls(next).find(c => c.label.includes('Code')).press();
  assert.match(textOn(next), /aa now/);
  assert.doesNotMatch(textOn(next), /bb now/);
  assert.equal(modes.get('project:a//code'), 'short');
});

test('two Bots with the same id inherit only their own visibility', () => {
  const source = input({ hosts: [host('a'), host('b')], projectsByHost: { a: [project], b: [project] },
    bots: [bot, { ...bot, hostId: 'b' }], shownBotIds: ['a/helper'],
    botSessions: ['a', 'b'].map(id => session(id, 'sent', {
      origin: 'bot_work', bot: { role: 'work', botId: bot.id },
    })) });
  const [a, b] = model.homeView(source).sections;
  assert.equal(a.blocks[0].unplaced.length, 0);
  assert.equal(b.blocks[0].unplaced.length, 1);
  assert.equal(b.blocks.length, 1);
});

test('only the stack slides from below its own heading, with a reduced-motion bypass', () => {
  const events = [];
  const page = makePage({
    reduceMotion: false,
    input: input({ sessions: Array.from({ length: 8 }, (_, i) => session('a', 'item-' + i)) }),
    getUIContext: () => ({
      getComponentUtils: () => ({
        getRectangleById: id => ({ size: { height: id === 'home-list' ? 800 : id.startsWith('row-') ? 0 : 50 },
          windowOffset: { y: 0 } }),
      }),
      animateTo(options, change) { events.push(options); change(); },
    }),
  });
  page.list.scrollToItemInGroup = (group, row) => events.push([group, row]);
  const items = all(page, 'ListItem');
  assert.equal(items[1].transition[0], 'none');
  assert.equal(items.at(-1).transition[0].appear.y, -5 * 74);
  controls(page).find(c => c.label === 'chevron-up').press();
  assert.deepEqual(events, [[0, 0], { duration: 380, curve: { response: 0.29, damping: 0.96 } }]);
  assert.equal(all(page, 'ListItem').at(-1).transition[0].appear.y, 4 * 74);
  page.reduceMotion = true;
  controls(page).find(c => c.label === 'chevron-down').press();
  assert.equal(all(page, 'ListItem').at(-1).transition[0], 'none');
  assert.equal(events.filter(e => e.duration).length, 1);
});

test('progress shows the clamped current step and disappears when the plan finishes', () => {
  assert.equal(model.homeProgress(undefined), '');
  assert.equal(model.homeProgress({ done: 0, total: 0 }), '');
  assert.equal(model.homeProgress({ done: 3, total: 6, current: { index: 3, text: 'Build' } }), '4/6');
  assert.equal(model.homeProgress({ done: 0, total: 6, current: { index: -2 } }), '1/6');
  assert.equal(model.homeProgress({ done: 0, total: 6, current: { index: 8 } }), '6/6');
  assert.equal(model.homeProgress({ done: 3, total: 6 }), '6/6');
  assert.equal(model.homeProgress({ done: 6, total: 6, current: { index: 5 } }), '');
  assert.equal(model.homeProgress({ done: 7, total: 6 }), '');
});

test('Home removes only complete leading directory changes from a command preview', () => {
  for (const [raw, preview] of [
    ['', ''], [' \n\t ', ''], ['cd a', 'cd a'], ['cd a &&', 'cd a &&'],
    ['cd a && cd b && x', 'x'], ['cd a && cd b', 'cd b'],
    ["cd 'a && b' && cd c; echo 你好 👋", 'echo 你好 👋'],
    ['cd -- "a ; b" && echo\t  done', 'echo done'],
    ['cd a\\ b;cat <<EOF\n  first\nsecond\nEOF', 'cat <<EOF first second EOF'],
    ["cd a &&\ncat <<'END'\r\n  你好\t 👋\nEND\n", "cat <<'END' 你好 👋 END"],
    ['cd "a && b"', 'cd "a && b"'], ['cd a\nother && x', 'cd a other && x'],
    ['cd a | cat && x', 'cd a | cat && x'], ['echo "cd a && x"', 'echo "cd a && x"'],
  ]) assert.equal(model.homeCommandPreview(raw), preview, raw);
});

test('a long running activity keeps its own progress and a separate subagent action', () => {
  const command = "cd 'a && b' && cd c; echo 你好 👋\n  " + 'detail '.repeat(30) + 'end';
  const plan = { done: 1, total: 6, current: { index: 1, text: 'Step name' } };
  const source = detail => input({
    sessions: [session('a', 'Busy', { phase: 'running', plan, activity: { title: 'Shell', toolKind: 'execute', detail } })],
    subSessions: [1, 2, 3, 4].map(n => session('a', 'child' + n, { parentId: 'Busy', origin: 'subagent', phase: 'running' })),
  });
  const page = makePage({ input: source(command), language: 'zh-CN' });
  for (const [size, lines] of [[2, 1], [4, 2], [6, 3]]) {
    page.textSizeIndex = size;
    setHomeInput(page, source(command));
    assert.match(textOn(page), /正在运行.*echo 你好 👋 detail .*end · 2\/6 4 个子智能体/);
    assert.doesNotMatch(textOn(page), /cd |Step name/);
    const rows = all(page, 'Row');
    const spoken = rows.find(row => row.accessibilityText?.[0].startsWith('Busy')).accessibilityText[0];
    assert.ok(spoken.includes(command + ' · 2/6'));
    const tag = rows.find(row => row.accessibilityText?.[0] === '4 个子智能体');
    assert.equal(tag.constraintSize[0].maxWidth, '100%');
    const progress = textNodes(page).find(node => node.text === '· 2/6');
    assert.equal(progress.set.flexShrink[0], 0);
    const activity = () => textNodes(page).find(node => !node.text && node.set.flexShrink && node.set.constraintSize)?.set;
    assert.equal(activity().maxLines[0], lines);
    assert.equal(activity().textOverflow[0].overflow, 'TextOverflow.Ellipsis');
    const height = activity().constraintSize[0].minHeight;
    setHomeInput(page, source('pwd'));
    assert.equal(activity().constraintSize[0].minHeight, height);
  }
  controls(page).find(c => c.label.startsWith('4 个子智能体')).press();
  assert.match(textOn(page), /child1/);
});

test('a card describes the activity without exposing the wire attention code', () => {
  const source = input({ sessions: [
    session('a', 'Allow', { phase: 'needs_you', attention: 'permission' }),
    session('a', 'Busy', { phase: 'running', attention: 'none',
      plan: { done: 3, total: 6, current: { index: 3, text: '' } } }),
  ], detailBySession: { 'a/Allow': '运行命令', 'a/Busy': '写测试' } });
  const page = makePage({ input: source, language: 'zh-CN' });
  assert.doesNotMatch(textOn(page), /permission|none/);
  assert.match(textOn(page), /等你批准.*运行命令/);
  assert.match(textOn(page), /正在运行.*写测试 · 4\/6/);
  setHomeInput(page, { ...source, detailBySession: undefined });
  assert.doesNotMatch(textOn(page), /permission|none|运行命令|写测试/);
  assert.match(textOn(page), /正在运行.*4\/6/);
});

for (const phase of ['running', 'needs_you']) {
  test('private work stays with its Bot while ' + phase, () => {
    const work = session('a', 'live', { phase, origin: 'bot_work', bot: { botId: bot.id, role: 'work' },
      pendingRequestCount: phase === 'needs_you' ? 2 : 0 });
    const home = model.homeView(input({ bots: [bot], botSessions: [work], shownBotIds: [bot.id],
      visibilityBySession: { [work.id]: 'bot_private' } }));
    const [chats, project] = home.sections[0].blocks;
    assert.equal(project, undefined);
    const sent = model.homeSentRow(chats, model.homeSelection(chats, 'full', 5, 1));
    assert.equal(sent.total, 1);
    assert.equal(sent.running, phase === 'running' ? 1 : 0);
    assert.equal(sent.waiting, phase === 'needs_you' ? 1 : 0);
  });
}

test('Home gates each project action and idle cleanup by its actual host method', () => {
  const reading = { hostId: 'a', phase: 'ready', missing: [
    'projects.pin', 'projects.archive', 'bots.dismissIdle', 'sessions.archived',
  ] };
  const [chats, folder] = model.homeView(input({ bots: [bot], readings: [reading],
    sessions: [session('a', 'work')] })).sections[0].blocks;
  const actions = model.blockActions(folder);
  assert.ok(actions.includes('editProject'));
  assert.ok(!actions.includes('pinProject') && !actions.includes('archiveProject'));
  assert.ok(!actions.includes('archived'));
  assert.ok(!model.blockActions(chats).includes('idleBots'));
  const menus = model.hostActions(host('a'), reading);
  assert.ok(!menus.includes('idleBots') && !menus.includes('archived'));
});

test('flat Home preserves mixed computer Bot order and keeps personal assistants first', () => {
  const bots = [bot, { ...bot, id: 'personal' }, { ...bot, hostId: 'b' }];
  const home = model.homeView(input({ hosts: [host('a', { personalAgentSupported: true }), host('b')],
    readings: [{ hostId: 'a', phase: 'ready', personalBotId: 'personal' }, { hostId: 'b', phase: 'ready' }],
    bots, layout: 'flat', homeBotOrder: 'b/helper\na/helper\na/personal' }));
  const blocks = home.sections[0].blocks;
  assert.deepEqual(blocks.map(b => b.key), ['bot:a/personal', 'bot:b/helper', 'bot:a/helper']);
  assert.ok(!model.blockActions(blocks[0]).includes('reorder'));
});

test('a remote batch disambiguates its Bot owner from its project computer', () => {
  const calls = [];
  const source = input({
    hosts: [host('a'), host('b')], projectsByHost: { a: [], b: [project] },
    readings: ['a', 'b'].map(hostId => ({ hostId, phase: 'ready' })),
    bots: [bot, { ...bot, hostId: 'b' }], shownBotIds: ['a/helper'],
    botSessions: ['first', 'second'].map(name => session('b', name, { origin: 'bot_work',
      bot: { role: 'work', botId: bot.id, homeHostId: 'a' }, phase: 'running' })),
  });
  const openedSessions = [];
  const page = makePage({
    input: source,
    onOpenBotWork: (...args) => calls.push(args),
    onOpenSession: (...args) => openedSessions.push(args),
  });
  controls(page).find(c => c.label.includes('2 sessions')).press();
  assert.deepEqual(calls, []);
  assert.match(textOn(page), /first.*second.*All/);
  controls(page).find(c => c.label.includes('first')).press();
  assert.deepEqual(openedSessions, [['b', 'b/first']]);
  all(page, 'Row').find(r => r.accessibilityText?.[0] === 'All 2 sessions').onClick[0]();
  assert.deepEqual(calls, [['b', 'helper', '/code', 'a']]);
});

test('workflow rows, the record and offline snapshots stay with their recorded source', () => {
  const source = session('a', 'source', { title: 'Original' });
  const other = session('a', 'other', { title: 'Take over export', updatedAt: now + 1 });
  const run = { hostId: 'a', hostName: 'Computer a', id: 'one', title: other.title, projectPath: project.path,
    projectName: project.name, workflowName: 'Export', status: 'running', from: { sessionId: 'source' },
    agents: [], steps: [], createdAt: now, updatedAt: now };
  const tasks = [run, { ...run, id: 'two', createdAt: now + 2, needsYou: true },
    { ...run, id: 'stopped', status: 'cancelled' }, { ...run, id: 'old', status: 'cancelled', archivedAt: now },
    { ...run, id: 'finished', status: 'done', endedAt: now }];
  for (const connection of ['direct', 'offline']) {
    const view = model.homeView(input({ hosts: [host('a', { connection })], sessions: [source, other], tasks }));
    const folder = view.sections[0].blocks.find(block => block.kind === 'project');
    assert.deepEqual(folder.record.map(run => [run.task.id, run.source?.title]).sort(),
      [['finished', 'Original'], ['stopped', 'Original']]);
    // One of them waits for the user, so the conversation comes first with both below it.
    assert.deepEqual(folder.lines.map(l => l.key), ['a/source', 'a/task/one', 'a/task/two', 'a/other']);
    assert.equal(kit.newestWorkflow(tasks, source.id).id, 'two');
    assert.equal(kit.newestWorkflow(tasks, other.id), undefined);
  }
  assert.equal(kit.canStopWorkflowImmediately(run, 0, []), true);
  assert.equal(kit.canStopWorkflowImmediately(run, 1, []), false);
  assert.equal(kit.canStopWorkflowImmediately({ ...run, at: 2 }, 0, []), false);
  assert.equal(kit.canStopWorkflowImmediately(run, 0), false);
  assert.equal(kit.canStopWorkflowImmediately(run), false);
});

test('headings do not count a workflow as running while its computer is out of reach', () => {
  const chat = session('a', 'chat', { phase: 'running', updatedAt: now - 1 });
  const run = { hostId: 'a', hostName: 'Computer a', id: 'one', title: 'Export', projectPath: project.path,
    projectName: project.name, workflowName: 'Export', status: 'running', running: true, from: { sessionId: 'source' },
    agents: [], steps: [], createdAt: now, updatedAt: now };
  const counts = extra => {
    const view = model.homeView(input({ hosts: [host('a', extra)], sessions: [session('a', 'source'), chat], tasks: [run] }));
    const [computer] = view.sections;
    const folder = computer.blocks.find(block => block.kind === 'project');
    assert.deepEqual(folder.lines.map(l => l.key), ['a/source', 'a/task/one', 'a/chat']);
    return [computer.running, folder.running];
  };
  assert.deepEqual(counts({}), [2, 2]);
  assert.deepEqual(counts({ signal: 'reconnecting' }), [2, 2]);
  assert.deepEqual(counts({ connection: 'offline' }), [1, 1]);
});

test('a separately pinned workflow shows its progress and requests on Home', () => {
  for (const needsYou of [false, true]) {
    const task = { id: 'ship', hostId: 'a', title: 'Ship it', projectName: 'Code', projectPath: '/code',
      status: 'running', running: !needsYou, needsYou, pinnedAt: now, pinScope: 'sidebar',
      from: { sessionId: 'source' }, createdAt: now, updatedAt: now, agents: ['codex'], steps: [
        { id: 'build', name: 'Build', state: 'done', rounds: 1 },
        { id: 'review', name: 'Review', state: needsYou ? 'needs_you' : 'running', rounds: 1 },
      ] };
    const page = makePage({ input: input({ sessions: [session('a', 'source')], tasks: [task] }) });
    const pins = model.homeView(page.input).sections.find(section => section.kind === 'pinned');
    assert.deepEqual(pins.blocks[0].lines.map(line => line.key), ['a/task/ship']);
    const row = page.card(pins.blocks[0], pins.blocks[0].lines[0], 'ship', []);
    assert.equal(row.line.lead, needsYou ? 'Needs you' : 'Running');
    assert.equal(row.line.place, '2/2');
    assert.match(row.accessibilityLabel, /Review.*Code.*2\/2/);
    assert.match(textOn(page), /Ship it.*Review.*2\/2/);
  }
});

test('tapping Show more from shortened mode expands directly to all rows, and heading fold remembers it', () => {
  const modes = new Map([['project:a//code', 'short']]);
  const allExpanded = new Map();
  const source = input({ sessions: Array.from({ length: 8 }, (_, i) => session('a', 'item-' + i)) });
  const page = makePage({
    input: source,
    onReadMode: key => modes.get(key),
    onWriteMode: (key, mode) => modes.set(key, mode),
    onReadAll: key => allExpanded.get(key) === true,
    onWriteAll: (key, value) => allExpanded.set(key, value),
  });
  assert.match(textOn(page), /item-0.*Show 7 more/);
  assert.doesNotMatch(textOn(page), /item-7/);
  controls(page).find(c => c.label.includes('Show 7 more')).press();
  assert.equal(modes.get('project:a//code'), 'full');
  assert.equal(allExpanded.get('project:a//code'), true);
  assert.match(textOn(page), /item-7.*Show less/);
  // Collapse and reopen heading: returns to all 8 rows
  controls(page).find(c => c.label.includes('Code')).press();
  assert.equal(modes.get('project:a//code'), 'closed');
  assert.doesNotMatch(textOn(page), /item-0/);
  controls(page).find(c => c.label.includes('Code')).press();
  assert.equal(modes.get('project:a//code'), 'full');
  assert.match(textOn(page), /item-7.*Show less/);
  // Show less returns to normal 5 rows
  controls(page).find(c => c.label.includes('Show less')).press();
  assert.equal(allExpanded.get('project:a//code'), false);
  assert.match(textOn(page), /Show 3 more/);
  assert.doesNotMatch(textOn(page), /item-7/);
});

test('one-line tail drops status before All word and never truncates Show X more', () => {
  const source = input({
    sessions: [
      session('a', 's0'),
      session('a', 's1', { phase: 'running' }),
      session('a', 's2', { phase: 'needs_you', pendingRequestCount: 1 }),
      session('a', 's3', { phase: 'running' }),
      session('a', 's4'),
      session('a', 's5'),
      session('a', 's6'),
    ],
  });
  const page = makePage({ input: source, language: 'zh-CN', maxCount: 2, shortCount: 1 });
  textOn(page);
  const tailTexts = textNodes(page);
  const showMore = tailTexts.find(n => n.text.includes('再显示'));
  const status = tailTexts.find(n => n.text.includes('个运行中') && n.text.startsWith(' · '));
  const allWord = tailTexts.find(n => n.text === '全部');
  assert.ok(showMore);
  assert.equal(showMore.set.textOverflow, undefined);
  assert.ok(status);
  assert.equal(status.set.displayPriority[0], 1);
  assert.ok(allWord);
  assert.equal(allWord.set.displayPriority[0], 2);
  const allChevron = all(page, 'Stack').find(s => s.accessibilityText?.[0] === '全部 7 个会话');
  assert.ok(allChevron);
  assert.equal(allChevron.displayPriority[0], 3);
  const shortenBtn = all(page, 'Stack').find(s => s.accessibilityText?.[0] === '收短');
  assert.ok(shortenBtn);
  assert.equal(shortenBtn.displayPriority[0], 3);
});


test('Bot work batch expands inline with 5 active-first rows, Show X more, Show less, and All', () => {
  const work = Array.from({ length: 8 }, (_, i) => session('a', 'w' + i, {
    origin: 'bot_work',
    bot: { botId: bot.id, role: 'work' },
    phase: i === 6 ? 'needs_you' : i === 7 ? 'running' : 'idle',
    pendingRequestCount: i === 6 ? 1 : 0,
    updatedAt: now - i * 1000,
  }));
  const openedSessions = [];
  const openedBatch = [];
  const page = makePage({
    input: input({ bots: [bot], shownBotIds: [bot.id], botSessions: work }),
    onOpenSession: (...args) => openedSessions.push(args),
    onOpenBotWork: (...args) => openedBatch.push(args),
  });
  // Collapsed initially
  assert.doesNotMatch(textOn(page), /w6/);
  controls(page).find(c => c.label.includes('8 sessions')).press();
  // Waiting (w6) and running (w7) appear first inside the initial 5; idle w3..w5 hidden behind Show 3 more
  const firstFive = textOn(page);
  assert.match(firstFive, /w6.*w7.*w0.*w1.*w2/);
  assert.doesNotMatch(firstFive, /w5/);
  assert.match(firstFive, /Show 3 more.*All/);
  controls(page).find(c => c.label.includes('w6')).press();
  assert.deepEqual(openedSessions, [['a', 'a/w6']]);
  // Expand all inside batch
  controls(page).find(c => c.label.includes('Show 3 more')).press();
  const expandedAll = textOn(page);
  assert.match(expandedAll, /w5.*Show less.*All/);
  // Show less returns to 5
  controls(page).find(c => c.label.includes('Show less')).press();
  assert.match(textOn(page), /Show 3 more/);
  assert.doesNotMatch(textOn(page), /w5/);
  // All opens the full Bot work list
  all(page, 'Row').find(r => r.accessibilityText?.[0] === 'All 8 sessions').onClick[0]();
  assert.deepEqual(openedBatch, [['a', 'helper', '/code']]);
  // Tapping card header collapses it again
  controls(page).find(c => c.label.includes('8 sessions')).press();
  assert.doesNotMatch(textOn(page), /w6/);
});

test('accessibility Move up / Move down menu and Alt+Up / Alt+Down share the drag save path', () => {
  const reorderedSessions = [];
  const reorderedChats = [];
  const reorderedBots = [];
  const bots = [
    { ...bot, id: 'personal', name: 'Personal',
      chats: [{ id: 'm0', title: 'Main', kind: 'main', archived: false, updatedAt: now }] },
    { ...bot, id: 'b1', name: 'AlphaBot',
      chats: [
        { id: 'm1', title: 'Main1', kind: 'main', archived: false, updatedAt: now },
        { id: 'c2', title: 'Chat2', kind: 'user', archived: false, updatedAt: now - 1000 },
        { id: 'c3', title: 'Chat3', kind: 'user', archived: false, updatedAt: now - 2000 },
      ] },
    { ...bot, id: 'b2', name: 'BetaBot',
      chats: [{ id: 'm2', title: 'Main2', kind: 'main', archived: false, updatedAt: now }] },
  ];
  const sessions = [
    session('a', 's1', { updatedAt: now }),
    session('a', 's2', { updatedAt: now - 1000 }),
    session('a', 's3', { updatedAt: now - 2000 }),
  ];
  const page = makePage({
    input: input({
      hosts: [host('a', { personalAgentSupported: true })],
      readings: [{ hostId: 'a', phase: 'ready', personalBotId: 'personal' }],
      bots,
      sessions: [...sessions, session('a', 'p1', { pinnedAt: 5 }), session('a', 'p2', { pinnedAt: 4 })],
      projectsByHost: { a: [{ ...project, sessionSort: 'recent' }] },
    }),
    onReorderSessions: (...args) => reorderedSessions.push(args),
    onReorderBotChats: (...args) => reorderedChats.push(args),
    onReorderBot: (...args) => reorderedBots.push(args),
    getUIContext: () => ({ px2vp: n => n, getComponentUtils: () => ({ getRectangleById: () => ({ size: { width: 360, height: 66 }, windowOffset: { x: 0, y: 0 } }) }) }),
  });
  textOn(page);
  const lane = page.lanes.find(l => l.section.key === 'host:a');
  const rowOf = pred => Array.from({ length: lane.rows.totalCount() }, (_, i) => lane.rows.getData(i)).find(pred);

  // Project sessions: move actions are computed lazily when opening menu (never precomputed on refresh)
  const s1Row = rowOf(r => r.line?.key === 'a/s1');
  const s2Row = rowOf(r => r.line?.key === 'a/s2');
  const s3Row = rowOf(r => r.line?.key === 'a/s3');
  assert.equal((s2Row.actions ?? []).includes('moveUp'), false);
  assert.equal((s2Row.actions ?? []).includes('moveDown'), false);
  page.rowMenu(s1Row);
  assert.equal(page.commands.some(c => c.name === 'Move up'), false);
  assert.equal(page.commands.some(c => c.name === 'Move down'), true);
  page.rowMenu(s3Row);
  assert.equal(page.commands.some(c => c.name === 'Move up'), true);
  assert.equal(page.commands.some(c => c.name === 'Move down'), false);
  page.rowMenu(s2Row);
  const moveUpCmd = page.commands.find(c => c.name === 'Move up');
  assert.ok(moveUpCmd);
  assert.ok(page.commands.some(c => c.name === 'Move down'));
  moveUpCmd.action();
  assert.equal(reorderedSessions.length, 1);
  assert.deepEqual(reorderedSessions[0][2], ['s2', 's1', 's3']);
  assert.equal(reorderedSessions[0][3], 'recent');

  // Keyboard Alt+Up on s3 dispatches same save path
  const handled = page.handleRowKey(s3Row, {
    type: 'KeyType.Down',
    keyCode: 'KeyCode.KEYCODE_DPAD_UP',
    getModifierKeyState: keys => keys.includes('Alt'),
  });
  assert.equal(handled, true);
  assert.equal(reorderedSessions.length, 2);
  assert.deepEqual(reorderedSessions[1][2], ['s1', 's3', 's2']);

  // Bot main chat has no move actions; c2 has down only; c3 has up only
  const mainRow = rowOf(r => r.line?.chat?.id === 'm1');
  const c2Row = rowOf(r => r.line?.chat?.id === 'c2');
  const c3Row = rowOf(r => r.line?.chat?.id === 'c3');
  assert.equal(mainRow.draggable, false);
  assert.ok(!(mainRow.actions ?? []).includes('moveUp'));
  assert.ok(!(mainRow.actions ?? []).includes('moveDown'));
  page.rowMenu(c2Row);
  assert.equal(page.commands.some(c => c.name === 'Move up'), false);
  assert.equal(page.commands.some(c => c.name === 'Move down'), true);
  page.rowMenu(c3Row);
  page.commands.find(c => c.name === 'Move up').action();
  assert.deepEqual(reorderedChats, [['a', 'b1', { ids: ['m1', 'c3', 'c2'], newest: now }]]);
  // Verify zh-CN menu labels show 上移 / 下移
  page.language = 'zh-CN';
  page.rowMenu(s2Row);
  assert.ok(page.commands.some(c => c.name === '上移'));
  assert.ok(page.commands.some(c => c.name === '下移'));
  page.language = 'en';

  // Personal Bot has no move actions; b1/b2 move within host band
  const personalRow = rowOf(r => r.heading && r.block.bot?.id === 'personal');
  const b2Row = rowOf(r => r.heading && r.block.bot?.id === 'b2');
  assert.equal(personalRow.draggable, false);
  assert.equal(b2Row.draggable, true);
  page.rowMenu(b2Row);
  page.commands.find(c => c.name === 'Move up').action();
  assert.deepEqual(reorderedBots, [['a', 'a/b2', 'a/b1', ['a/b1', 'a/b2']]]);
  // Pinned section has no Move up / Move down
  const pinnedLane = page.lanes.find(l => l.section.key === 'pinned');
  const pinnedRows = Array.from({ length: pinnedLane.rows.totalCount() }, (_, i) => pinnedLane.rows.getData(i));
  assert.ok(pinnedRows.every(r => !r.draggable && !(r.actions ?? []).includes('moveUp') && !(r.actions ?? []).includes('moveDown')));

  // Offline / old host has no Move up / Move down
  const offlinePage = makePage({
    input: input({
      hosts: [host('a', { connection: 'offline' })],
      sessions,
      projectsByHost: { a: [{ ...project, sessionSort: 'recent' }] },
    }),
  });
  textOn(offlinePage);
  const offLane = offlinePage.lanes.find(l => l.section.key === 'host:a');
  const offRow = Array.from({ length: offLane.rows.totalCount() }, (_, i) => offLane.rows.getData(i))
    .find(r => r.line?.key === 'a/s2');
  assert.equal(offRow.draggable, false);
  assert.ok(!(offRow.actions ?? []).includes('moveUp'));
  assert.ok(!(offRow.actions ?? []).includes('moveDown'));
});


test('project headings are only draggable in custom sort; recent and name sorts keep long-press menu only', () => {
  const alpha = { name: 'Alpha', path: '/alpha', lastOpenedAt: 2, movable: true, order: 0 };
  const beta = { name: 'Beta', path: '/beta', lastOpenedAt: 1, movable: true, order: 1 };
  for (const sort of ['recent', 'name', 'custom']) {
    const reorders = [];
    const page = makePage({
      input: input({ sort, showEmpty: true, projectsByHost: { a: [alpha, beta] } }),
      onReorder: change => reorders.push(change),
      getUIContext: () => ({ px2vp: n => n, getComponentUtils: () => ({ getRectangleById: () => ({ size: { width: 360, height: 48 }, windowOffset: { x: 0, y: 0 } }) }) }),
    });
    textOn(page);
    const lane = page.lanes.find(l => l.section.key === 'host:a');
    const headings = Array.from({ length: lane.rows.totalCount() }, (_, i) => lane.rows.getData(i))
      .filter(r => r.heading && r.block.kind === 'project');
    assert.equal(headings.length, 2);
    const expectDrag = sort === 'custom';
    assert.deepEqual(headings.map(h => h.draggable), [expectDrag, expectDrag]);
    page.rowMenu(headings[0]);
    assert.equal(page.commands.some(c => c.name === 'Move down'), expectDrag);
    assert.equal(page.move(lane, 0, 1), expectDrag);
    assert.equal(reorders.length, expectDrag ? 1 : 0);
  }
});

test('Move up / Move down moves across a whole session+workflow block in one tap', () => {
  const reorders = [];
  const s1 = session('a', 's1', { updatedAt: now });
  const s2 = session('a', 's2', { updatedAt: now - 5000 });
  const w1 = { hostId: 'a', hostName: 'Computer a', id: 'w1', title: 'Flow 1', projectPath: project.path,
    projectName: project.name, workflowName: 'Build', status: 'running', from: { sessionId: 's1' },
    agents: [], steps: [], createdAt: now, updatedAt: now };
  const w2 = { hostId: 'a', hostName: 'Computer a', id: 'w2', title: 'Flow 2', projectPath: project.path,
    projectName: project.name, workflowName: 'Deploy', status: 'running', from: { sessionId: 's2' },
    agents: [], steps: [], createdAt: now - 5000, updatedAt: now - 5000 };
  const page = makePage({
    input: input({
      sessions: [s1, s2],
      tasks: [w1, w2],
      projectsByHost: { a: [{ ...project, sessionSort: 'activity' }] },
    }),
    onReorderSessions: (...args) => reorders.push(args),
    getUIContext: () => ({ px2vp: n => n, getComponentUtils: () => ({ getRectangleById: () => ({ size: { width: 360, height: 66 }, windowOffset: { x: 0, y: 0 } }) }) }),
  });
  textOn(page);
  const lane = page.lanes.find(l => l.section.key === 'host:a');
  const rows = Array.from({ length: lane.rows.totalCount() }, (_, i) => lane.rows.getData(i));
  const s1Row = rows.find(r => r.line?.key === 'a/s1');
  const s2Row = rows.find(r => r.line?.key === 'a/s2');
  // s1 can move down past [s2, w2]; s2 is already the last block so Move down is absent when menu opens
  page.rowMenu(s1Row);
  assert.equal(page.commands.some(c => c.name === 'Move up'), false);
  assert.equal(page.commands.some(c => c.name === 'Move down'), true);
  page.rowMenu(s1Row);
  page.commands.find(c => c.name === 'Move down').action();
  assert.equal(reorders.length, 1);
  assert.deepEqual(reorders[0][2], ['s2', 'w2', 's1', 'w1']);
  page.rowMenu(s2Row);
  assert.equal(page.commands.some(c => c.name === 'Move down'), false);
  page.commands.find(c => c.name === 'Move up').action();
  assert.equal(reorders.length, 2);
  assert.deepEqual(reorders[1][2], ['s2', 'w2', 's1', 'w1']);
});


test('every workflow under a session with 2+ workflows has working Move up and Move down', () => {
  const reorders = [];
  const s0 = session('a', 's0', { updatedAt: now + 5000 });
  const s1 = session('a', 's1', { updatedAt: now });
  const s2 = session('a', 's2', { updatedAt: now - 5000 });
  const mkTask = (id, at) => ({
    hostId: 'a', hostName: 'Computer a', id, title: 'Flow ' + id, projectPath: project.path,
    projectName: project.name, workflowName: 'Flow', status: 'running', from: { sessionId: 's1' },
    agents: [], steps: [], createdAt: at, updatedAt: at,
  });
  const page = makePage({
    input: input({
      sessions: [s0, s1, s2],
      tasks: [mkTask('w1', now), mkTask('w2', now - 100), mkTask('w3', now - 200)],
      projectsByHost: { a: [{ ...project, sessionSort: 'activity' }] },
    }),
    maxCount: 10,
    onReorderSessions: (...args) => reorders.push(args),
    getUIContext: () => ({ px2vp: n => n, getComponentUtils: () => ({ getRectangleById: () => ({ size: { width: 360, height: 66 }, windowOffset: { x: 0, y: 0 } }) }) }),
  });
  textOn(page);
  const lane = page.lanes.find(l => l.section.key === 'host:a');
  const rows = Array.from({ length: lane.rows.totalCount() }, (_, i) => lane.rows.getData(i));
  for (const wf of ['w1', 'w2', 'w3']) {
    const row = rows.find(r => r.line?.orderId === wf);
    assert.ok(row && row.draggable, wf + ' must be draggable');
    page.rowMenu(row);
    assert.ok(page.commands.some(c => c.name === 'Move up') && page.commands.some(c => c.name === 'Move down'), wf + ' must offer Move up and Move down');
    const beforeCount = reorders.length;
    page.rowMenu(row);
    page.commands.find(c => c.name === 'Move up').action();
    assert.equal(reorders.length, beforeCount + 1);
    assert.ok(reorders.at(-1)[2].indexOf(wf) < reorders.at(-1)[2].indexOf('s1'), wf + ' Move up moved upward');
    page.rowMenu(row);
    page.commands.find(c => c.name === 'Move down').action();
    assert.equal(reorders.length, beforeCount + 2);
  }
});
