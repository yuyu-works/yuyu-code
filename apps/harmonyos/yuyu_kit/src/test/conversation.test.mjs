import test from 'node:test';
import assert from 'node:assert/strict';
import {
  actionableTaskNeeds, classifyOverviewNode, composerControls, ConversationRows, hasActiveTaskError, currentPlanStep, markdownSpans, parseMarkdown, splitReply,
  selectQuestionChoice, stepTime, ToolTimes, waitingPermission, workParts, writeQuestionText,
} from '../main/ets/index.ts';
import { OptimisticSend } from '../../../entry/src/main/ets/state/OptimisticSend.ts';

test('Markdown renders code, links, headings, lists, quotes, tables and unfinished fences', () => {
  const blocks = parseMarkdown('# Heading\n\nUse `@yuyu/kit` and **bold**.\n\n- [x] done\n\n> quoted\n\n| A | B |\n| --- | --- |\n| x | y |\n\n```ts\nconst open = true;');
  assert.deepEqual(blocks.map(block => block.kind), ['heading', 'paragraph', 'list', 'quote', 'table', 'code']);
  assert.equal(blocks[1].spans.find(span => span.style === 'code').text, '@yuyu/kit');
  assert.equal(blocks[2].marker, '☑');
  assert.equal(blocks[4].rows[1][1][0].text, 'y');
  assert.equal(blocks[5].code, 'const open = true;');
  assert.deepEqual(markdownSpans('[safe](https://kettu.sh)')[0], { text: 'safe', style: 'link', url: 'https://kettu.sh' });
  assert.equal(markdownSpans('[bad](javascript:alert(1))').some(span => span.style === 'link'), false);
});

test('long streamed replies retain code fences and stable completed paragraph rows', () => {
  const prefix = 'First paragraph. '.repeat(100);
  const fence = '```ts\n' + 'const value = 1;\n\n'.repeat(100) + '```';
  const text = `${prefix}\n\n${fence}\n\nLast paragraph`;
  const parts = splitReply(text);
  assert.equal(parts.length, 3);
  assert.equal(parts[1], fence);
  const rows = new ConversationRows();
  const first = rows.build([{ id: 'reply', kind: 'assistant', text, createdAt: 0 }]);
  const updated = rows.build([{ id: 'reply', kind: 'assistant', text: text + ' streamed', createdAt: 0 }]);
  assert.equal(updated[0].id, first[0].id);
  assert.equal(updated[0].markdown, first[0].markdown);
  assert.equal(updated[0].revision, first[0].revision);
  assert.equal(updated[1].markdown, first[1].markdown);
  assert.notEqual(updated[2].markdown, first[2].markdown);
  assert.notEqual(updated[2].revision, first[2].revision);
});

test('changed tools and approval results get new render keys while untouched input cards retain state', () => {
  const rows = new ConversationRows();
  const tool = { id: 'tool', kind: 'tool', tool: { status: 'running' } };
  const question = { id: 'question', kind: 'question', question: { submitted: false } };
  const original = rows.build([tool, question]);
  const streamed = rows.build([{ ...tool, tool: { status: 'done', output: 'Done' } }, question]);
  assert.notEqual(original[0].revision, streamed[0].revision);
  assert.equal(original[1].revision, streamed[1].revision);
  const answered = rows.build([tool, { ...question, question: { submitted: true } }]);
  assert.notEqual(streamed[1].revision, answered[1].revision);
});

test('loading another page reuses untouched reply rows and snapshots publish the new entries', () => {
  const rows = new ConversationRows();
  const entry = { id: 'reply', kind: 'assistant', text: 'paragraph '.repeat(220) + '\n\nEnd' };
  const original = rows.build([entry]);
  const paged = rows.build([{ id: 'older', kind: 'user', text: 'Earlier' }, entry]);
  assert.equal(paged[1], original[0]);
  assert.equal(paged[2], original[1]);
  const replacement = { ...entry, images: ['new-image'] };
  const snapshot = rows.build([replacement]);
  assert.equal(snapshot[0].entries[0], replacement);
  assert.equal(snapshot[0].markdown, original[0].markdown);
  assert.notEqual(snapshot[0].revision, original[0].revision);
});

test('reply chunks preserve whitespace, math blocks and trailing newlines at the split boundary', () => {
  const math = '$$\n' + 'x'.repeat(1024) + '\n\n$$';
  const paragraph = 'y'.repeat(1024);
  assert.deepEqual(splitReply('\n\n' + math + '\n \t\n\n' + paragraph + '\n\nend\n'),
    [math, paragraph, 'end\n']);
  const short = 'a'.repeat(1023);
  assert.deepEqual(splitReply(short + '\n\n' + paragraph + '\n\n'), [short + '\n\n' + paragraph]);
});

test('work rows group only adjacent tools and thoughts and preserve permission cards', () => {
  const rows = new ConversationRows();
  const entries = [
    { id: 'read', kind: 'tool', tool: { category: 'read', status: 'done' } },
    { id: 'thought', kind: 'thought', text: 'Think' },
    { id: 'plan', kind: 'plan' },
    { id: 'cmd', kind: 'tool', tool: { category: 'execute', status: 'done' } },
    { id: 'permission', kind: 'permission' },
    { id: 'edit', kind: 'tool', tool: { category: 'move', status: 'done' } },
  ];
  const result = rows.build(entries);
  assert.deepEqual(result.map(row => row.id), ['work:read', 'permission', 'work:edit']);
  assert.deepEqual(result[0].entries.map(entry => entry.id), ['read', 'thought', 'cmd']);
  assert.deepEqual(workParts(result[0].entries), [{ kind: 'read', count: 1 }, { kind: 'execute', count: 1 }]);
  assert.deepEqual(workParts(result[2].entries), [{ kind: 'edit', count: 1 }]);
});

test('tool timers measure only observed starts and reset across sessions', () => {
  const times = new ToolTimes();
  times.update('one', [{ id: 'loaded', tool: { status: 'running' } }], 100);
  assert.equal(times.start('loaded'), undefined);
  times.update('one', [{ id: 'new', tool: { status: 'running' } }], 200);
  assert.equal(times.start('new'), 200);
  times.update('one', [{ id: 'new', tool: { status: 'done' } }], 800);
  assert.equal(times.duration('new'), 600);
  times.update('two', [], 900);
  assert.equal(times.duration('new'), undefined);
  assert.equal(stepTime(21, true), '21ms');
  assert.equal(stepTime(7800, true), '7.8s');
  assert.equal(stepTime(103000, true), '1分钟43秒');
  assert.equal(currentPlanStep([{ status: 'done' }, { status: 'done' }]), 1);
});

test('composer queues during running and approval states and disables offline stop', () => {
  const check = (status, draft, online, queue = [], waiting = false, paused = false) =>
    composerControls(status, waiting, draft, true, online, queue, paused, false);
  assert.equal(check('ready', true, true).action, 'send');
  assert.equal(check('running', true, true).action, 'queue');
  assert.equal(check('awaiting_permission', true, true).action, 'queue');
  assert.equal(check('awaiting_permission', true, true, [], true).action, 'deny');
  assert.equal(check('awaiting_permission', true, false, [], true).action, 'queue');
  assert.equal(check('running', false, false).enabled, false);
  const queue = [{ id: 'denied', text: 'Approval', sendable: false }, { id: 'next', text: 'Hello', sendable: true }];
  assert.equal(check('running', false, true, queue).item.id, 'next');
  assert.equal(check('running', false, true, queue, false, true).action, 'stop');
  const entries = [{ permission: { options: [{ tone: 'danger' }] } }];
  assert.equal(waitingPermission(entries), true);
  entries[0].permission.resolvedOptionId = 'reject';
  assert.equal(waitingPermission(entries), false);
});

test('optimistic sends match own device echoes once while preserving render IDs', () => {
  const sends = new OptimisticSend();
  const old = { id: 'old', kind: 'user', content: [{ type: 'text', text: 'hello' }], device: { id: 'phone' }, at: 100 };
  sends.append([old], 'local', ' hello\r\n', false, 1000);
  const other = { ...old, id: 'other', device: { id: 'desktop' }, at: 1001 };
  sends.reconcile([old, other], 'phone');
  assert.equal(sends.waiting, true);
  const echo = { ...old, id: 'echo', at: 1002 };
  sends.reconcile([old, other, echo], 'phone', new Set(['echo']));
  assert.equal(sends.waiting, false);
  assert.equal(sends.renderId(echo), 'local');
  assert.equal(sends.remove('local'), false);
  sends.append([old, echo], 'next', 'hello', false, 2000);
  sends.reconcile([old, echo], 'phone');
  assert.equal(sends.waiting, true);
  assert.equal(sends.remove('next'), true);
});

test('single-choice questions keep custom text exclusive and multi-choice questions allow both', () => {
  const custom = { question: 0, choices: [], text: 'Custom answer' };
  assert.deepEqual(selectQuestionChoice(custom, 1, false), { question: 0, choices: [1], text: undefined });
  assert.deepEqual(writeQuestionText({ question: 0, choices: [1] }, 'Custom answer', false), custom);
  assert.deepEqual(selectQuestionChoice(custom, 1, true), { question: 0, choices: [1], text: 'Custom answer' });
  assert.deepEqual(writeQuestionText({ question: 0, choices: [1] }, 'Custom answer', true),
    { question: 0, choices: [1], text: 'Custom answer' });
});

test('legacy background-ended notices stay hidden while keeping surrounding work separated', () => {
  const rows = new ConversationRows();
  const result = rows.build([
    { id: 't1', kind: 'tool', tool: { category: 'execute', status: 'done' } },
    { id: 'bg', kind: 'notice', severity: 'info', text: 'Background task ended', backgroundEnded: true },
    { id: 't2', kind: 'tool', tool: { category: 'execute', status: 'done' } },
    { id: 'n1', kind: 'notice', severity: 'warning', text: 'Keep visible' },
  ]);
  assert.deepEqual(result.map(row => row.id), ['work:t1', 'work:t2', 'n1']);
});

test('a user-held workflow step does not mask a sibling error or keep its stale retry', () => {
  const held = { id: 'build', state: 'error', heldByUser: 'stopped' };
  const sibling = { id: 'test', state: 'error' };
  const summary = { status: 'running', error: true, steps: [held] };
  const node = { kind: 'task', task: summary, needsYou: false };
  assert.equal(hasActiveTaskError(summary), false);
  assert.equal(classifyOverviewNode(node), 'running');
  const both = { ...summary, steps: [held, sibling] };
  assert.equal(hasActiveTaskError(both), true);
  assert.equal(classifyOverviewNode({ ...node, task: both }), 'stopped');
  const needs = [held, sibling].map(step => ({ kind: 'stuck', stepId: step.id }));
  assert.deepEqual(actionableTaskNeeds({ summary: both, needs }), [needs[1]]);
  assert.deepEqual(actionableTaskNeeds({ summary: { ...both, status: 'cancelled' }, needs }), []);
  assert.deepEqual(actionableTaskNeeds({ summary: { id: 'legacy' }, needs }), needs);
});
