import test from 'node:test';
import assert from 'node:assert/strict';
import { LiveSessions } from '../../../entry/src/main/ets/state/LiveSessions.ts';
import {
  hasOpenTurn, isQuietTurnNotice, isSessionAtWork, panelSubSessionsDisplay, repliedText, sessionRefMark,
  SubSessionIndex, turnNotice,
} from '../main/ets/index.ts';

const live = new LiveSessions('host', 'Studio');
const session = (changes = {}) => live.mapSummary({
  id: '01M9DX5W2CZGPNC2M31Q1X0XHF', agentId: 'claude-code', projectPath: '/p', title: 't', status: 'ready',
  attention: 'unread', permissionCount: 0, updatedAt: 2, lastTurn: { reason: 'end_turn', endedAt: 1 }, ...changes,
});
const left = (commands = 0, more = {}) => ({
  commands, subagents: 0, monitors: 0, workflows: 0, scheduled: 0, unnamed: false, reportsBack: true, ...more,
});
const held = { status: 'running', phase: 'waiting_background', lastTurn: null };
const shown = (changes) => {
  const s = session(changes);
  return s.backgroundTasks === undefined ? s.phase : `${s.phase} ${s.backgroundTasks}`;
};

test('a computer that does not send stillRunning is told by its status alone', () => {
  assert.equal(shown({}), 'idle');
  assert.equal(shown({ status: 'running' }), 'running');
  assert.equal(shown({ status: 'starting' }), 'running');
  assert.equal(shown(held), 'running');
  assert.equal(turnNotice(session({ status: 'running' }), session()), 'finished');
});

test('every kind of task counts but scheduled wake-ups', () => {
  assert.equal(shown({ stillRunning: left(1, { subagents: 2, monitors: 3, workflows: 4 }) }), 'background 10');
  assert.equal(shown({ stillRunning: left(1, { scheduled: 5 }) }), 'background 1');
  assert.equal(shown({ stillRunning: left(0, { scheduled: 2 }) }), 'idle');
  assert.equal(shown({ stillRunning: { commands: 0, subagents: 1 } }), 'background 1');
  assert.equal(shown({ stillRunning: left() }), 'idle');
  assert.equal(shown({ stillRunning: null }), 'idle');
  assert.equal(sessionRefMark(session({ stillRunning: left(0, { scheduled: 2 }) })), 'idle');
});

test('a turn held open for its tasks waits, and one that works runs', () => {
  assert.equal(shown({ ...held, stillRunning: left(0, { subagents: 2 }) }), 'background 2');
  assert.equal(shown({ ...held, stillRunning: left(0, { unnamed: true }) }), 'background');
  assert.equal(shown({ ...held, stillRunning: left(0, { scheduled: 1 }) }), 'idle');
  assert.equal(shown({ ...held, stillRunning: null }), 'running');
  assert.equal(shown({ status: 'running', phase: 'thinking', stillRunning: left(1) }), 'running');
});

test('a request or a failure is shown before the tasks left', () => {
  assert.equal(session({ permissionCount: 1, stillRunning: left(1) }).phase, 'needs_you');
  assert.equal(session({ attention: 'error', stillRunning: left(1) }).phase, 'error');
  assert.equal(shown({ lastTurn: { reason: 'limit', endedAt: 5 }, stillRunning: left(1) }), 'idle');
});

test('the sub-session menu agrees with the number of requests', () => {
  const one = session({ permissionCount: 1 });
  const two = session({ id: 'other', permissionCount: 1 });
  assert.equal(panelSubSessionsDisplay([one], 'en').text, '1 needs you');
  assert.equal(panelSubSessionsDisplay([one, two], 'en').text, '2 need you');
  assert.equal(panelSubSessionsDisplay([one, two], 'zh-CN').text, '2 个等你处理');
});

test('a session that waits on tasks is not counted as running', () => {
  const waits = session({ stillRunning: left(1) });
  const holds = session({ ...held, stillRunning: left(1) });
  const runs = session({ status: 'running', stillRunning: left(1) });
  assert.deepEqual([waits, holds, runs].map(isSessionAtWork), [false, false, true]);
  assert.deepEqual([waits, holds, runs].map(hasOpenTurn), [false, true, true]);
  assert.equal(panelSubSessionsDisplay([waits, holds, runs], 'en').running, 1);
  const kids = [waits, holds, runs].map((s, i) => ({ ...s, id: `kid${i}`, parentId: 'parent' }));
  assert.deepEqual(new SubSessionIndex(kids).stats('parent'), { total: 3, running: 1, waiting: 0 });
});

test('a reply with tasks left alerts once, and its last task ends it quietly', () => {
  const runs = session({ status: 'running', stillRunning: left(2) });
  const two = session({ stillRunning: left(2) });
  const one = session({ stillRunning: left(1) });
  const done = session({ stillRunning: null });
  const steps = [runs, two, two, one, done, done];
  const said = steps.slice(1).map((next, i) => turnNotice(steps[i], next));
  assert.deepEqual(said, ['replied', null, 'left', 'allDone', null]);
  assert.deepEqual(said.filter((kind) => kind !== null && !isQuietTurnNotice(kind)), ['replied']);
});

test('a task that wakes the agent alerts for nothing until it replies again', () => {
  const waits = session({ stillRunning: left(1) });
  const runs = session({ status: 'running', stillRunning: null });
  assert.equal(turnNotice(waits, runs), 'resumed');
  assert.equal(isQuietTurnNotice('resumed'), true);
  assert.equal(turnNotice(runs, session({ stillRunning: null })), 'finished');
  assert.equal(turnNotice(runs, session({ attention: 'error', stillRunning: null })), 'failed');
});

test('a turn held open has not ended yet, and one the user stopped says nothing', () => {
  const runs = session({ status: 'running', stillRunning: null });
  const holds = session({ ...held, stillRunning: left(1) });
  assert.equal(turnNotice(runs, holds), null);
  assert.equal(turnNotice(holds, runs), null);
  assert.equal(turnNotice(holds, session({ stillRunning: null })), 'finished');
  assert.equal(turnNotice(runs, session({ lastTurn: { reason: 'cancelled', endedAt: 5 }, stillRunning: left(1) })), null);
  assert.equal(turnNotice(runs, session({ permissionCount: 1 })), null);
});

test('a session that only started has finished nothing, and one that fails to start says so', () => {
  const starts = session({ status: 'starting', lastTurn: null, stillRunning: null });
  assert.equal(turnNotice(starts, session({ lastTurn: null, stillRunning: null })), null);
  assert.equal(turnNotice(session({ status: 'starting', lastTurn: undefined }), session({ lastTurn: undefined })), null);
  assert.equal(turnNotice(starts, session({ status: 'closed', lastTurn: null })), null);
  assert.equal(turnNotice(starts, session({ status: 'failed', lastTurn: null })), 'failed');
  assert.equal(turnNotice(starts, session({ attention: 'error', lastTurn: null })), 'failed');
  // Its first turn may be over by the time the app hears of it again.
  assert.equal(turnNotice(starts, session()), 'finished');
  const runs = session({ status: 'running', lastTurn: null });
  assert.equal(turnNotice(starts, runs), null);
  assert.equal(turnNotice(runs, session()), 'finished');
});

test('an older session that starts again does not finish its last turn twice', () => {
  const starts = session({ status: 'starting' });
  assert.equal(turnNotice(starts, session()), null);
  assert.equal(turnNotice(starts, session({ stillRunning: left(1) })), null);
  const erred = { lastTurn: { reason: 'error', endedAt: 1 } };
  assert.equal(turnNotice(session({ status: 'starting', ...erred }), session(erred)), null);
  assert.equal(turnNotice(starts, session({ lastTurn: { reason: 'end_turn', endedAt: 9 } })), 'finished');
});

test('the words are those of the desktop and iPhone', () => {
  assert.equal(repliedText(1, 'en'), 'Replied, 1 background task still running');
  assert.equal(repliedText(2, 'en'), 'Replied, 2 background tasks still running');
  assert.equal(repliedText(2, 'zh-CN'), '本轮已回复，还有 2 个后台任务');
  assert.equal(repliedText(undefined, 'zh-CN'), '本轮已回复，还在等后台任务');
});

test('host attention parser reads session notices and gates old hosts cleanly', async () => {
  const mod = await import('../main/ets/model/SessionWork.ts');
  assert.equal(typeof mod.parseHostAttentionEvent, 'function');
  assert.equal(typeof mod.hostSupportsAttentionEvents, 'function');

  assert.deepEqual(mod.parseHostAttentionEvent({
    type: 'attention',
    attention: {
      kind: 'turn-ended',
      sessionId: 's1',
      title: 'Fix bug',
      body: 'Edited 2 files',
      soundScenario: 'bot',
    },
  }), {
    kind: 'turn-ended',
    sessionId: 's1',
    title: 'Fix bug',
    body: 'Edited 2 files',
    soundScenario: 'bot',
  });
  assert.equal(mod.parseHostAttentionEvent({
    type: 'attention',
    attention: { kind: 'plan-limit', agentId: 'claude-code', title: 'Limit', body: '90%' },
  }), null);
  assert.equal(mod.parseHostAttentionEvent({ type: 'other', attention: {} }), null);

  assert.equal(mod.hostSupportsAttentionEvents('0.1.107', false), false);
  assert.equal(mod.hostSupportsAttentionEvents('v0.0.10', false), false);
  assert.equal(mod.hostSupportsAttentionEvents('0.2.13', false), false);
  assert.equal(mod.hostSupportsAttentionEvents('0.2.14', false), true);
  assert.equal(mod.hostSupportsAttentionEvents('v0.2.14+build', false), true);
  assert.equal(mod.hostSupportsAttentionEvents('0.2.14-beta.1', false), false);
  assert.equal(mod.hostSupportsAttentionEvents('0.2.17', false), true);
  assert.equal(mod.hostSupportsAttentionEvents('0.2.18', false), true);
  assert.equal(mod.hostSupportsAttentionEvents('v0.2.18+build', false), true);
  assert.equal(mod.hostSupportsAttentionEvents('0.2.18-beta.1', false), false);
  assert.equal(mod.hostSupportsAttentionEvents('0.0.9', false), false);
  assert.equal(mod.hostSupportsAttentionEvents('', false), false);
  assert.equal(mod.hostSupportsAttentionEvents(undefined, false), false);
  assert.equal(mod.hostSupportsAttentionEvents('0.0.9', true), true);
});

test('a workflow that ended is read from its own event', async () => {
  const { parseTaskEndedEvent } = await import('../main/ets/index.ts');
  const event = (attention, type = 'attention') => ({ type, attention });
  const ended = { kind: 'task-ended', taskId: 't1', title: 'Ship it is done', body: 'Review · 3 steps' };
  assert.deepEqual(parseTaskEndedEvent(event(ended)), { taskId: 't1', title: 'Ship it is done', body: 'Review · 3 steps' });
  assert.deepEqual(parseTaskEndedEvent(event({ kind: 'task-ended', taskId: 't1', title: 7 })), { taskId: 't1', title: '', body: '' });
  for (const other of [
    event({ ...ended, kind: 'task-needs-you' }), event({ ...ended, kind: 'turn-ended', sessionId: 's1' }),
    event({ ...ended, taskId: '' }), event({ ...ended, taskId: ' ' }), event({ kind: 'task-ended' }),
    event(null), event(ended, 'other'), null, [],
  ]) {
    assert.equal(parseTaskEndedEvent(other), null);
  }
});
