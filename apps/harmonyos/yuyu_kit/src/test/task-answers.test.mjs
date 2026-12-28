// A task's waiting steps: each opens its own answer, a note without a document can be read, and an old pace is optional.

import test from 'node:test';
import assert from 'node:assert/strict';
import { ownAnswers } from '../../../entry/src/main/ets/state/HostSessions.ts';
import * as kit from '../main/ets/index.ts';
import { parseTaskView } from '../../../entry/src/main/ets/state/WorkflowProtocol.ts';
import { controls, load, open, textOn } from './ets-page.mjs';

const { workflowCopy } = load('theme/WorkflowStrings.ets', { ...kit });
const { TaskDock, taskNeedKey } = load('components/TaskDock.ets', { ...kit, ownAnswers, ANSWER_WAIT_OPACITY: 0.5, workflowCopy, resolveProtectedPalette: () => ({}) });
const { TaskFlowchart } = load('components/TaskFlowchart.ets', { ...kit, workflowCopy });

const review = { kind: 'review', stepId: 'plan', roundId: 'r1' };
const check = { kind: 'review', stepId: 'check', roundId: 'r2' };
const person = { kind: 'person', stepId: 'sign', roundId: 'r3' };
const task = (needs) => ({
  needs,
  workflow: { steps: [] }, summary: { steps: [] }, waiting: [], arrows: [],
  fullWorkflow: { locales: {}, steps: ['plan', 'check', 'sign'].map((id) =>
    ({ id, name: id, by: id === 'sign' ? 'you' : 'agent', prompt: '', outcomes: [] })) },
  fullRounds: [
    { id: 'r1', stepId: 'plan', state: 'reviewing', document: { artifactId: 'a', version: 1, title: 'The plan' } },
    { id: 'r2', stepId: 'check', state: 'reviewing', outcome: 'Passed', note: 'Looked at every page.', sessionId: 's2' },
    { id: 'r3', stepId: 'sign', state: 'running' },
  ],
});

function dock(needs, shownNeed = '') {
  const answered = [];
  const page = open(TaskDock, {
    taskView: task(needs), shownNeed, hostId: 'mac', hostOnline: true, busy: false, palette: {}, lang: 'en', isDark: false,
    onReview: (...args) => answered.push(args),
  });
  return { page, answered };
}

test('a review with only a note shows the note, and is answered', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const { page, answered } = dock([check]);
  assert.match(String(textOn(page)), /Passed\nLooked at every page\./);
  t.mock.timers.tick(kit.OPEN_PAUSE_MS);
  page.noteText = 'Good';
  controls(page).filter(({ label }) => label.includes(workflowCopy('en').reviewApprove)).at(-1).press();
  assert.deepEqual(answered, [['r2', true, 'Good']]);
  assert.doesNotMatch(String(textOn(dock([review]).page)), /Looked at/);
});

test('a step on the chart opens its own answer, not the first that waits', () => {
  const opened = [];
  const chart = Object.assign(new TaskFlowchart.struct(), {
    taskView: task([review, check, person]), hostId: 'mac', hostOnline: true, lang: 'en',
    onOpenNeed: (need) => opened.push(['need', need.stepId]), onOpenSession: (id) => opened.push(['session', id]),
    onPickStep: (step) => opened.push(['pick', step.id]),
  });
  for (const id of ['check', 'sign', 'plan']) chart.handleStepTap({ id });
  assert.deepEqual(opened, [['need', 'check'], ['need', 'sign'], ['pick', 'plan']]);
  const { page } = dock([review, check, person], taskNeedKey(check));
  assert.match(String(textOn(page)), /Looked at every page/);
  assert.match(String(textOn(page)), /2\/3/);
});

test('the dock stays on its item when another is answered, and keeps no note for the next', () => {
  const { page } = dock([review, check, person], taskNeedKey(check));
  page.noteText = 'half written';
  page.taskView = task([check, person]);
  page.dropOldNote();
  assert.equal(page.current().roundId, 'r2');
  assert.equal(page.noteText, 'half written');
  page.taskView = task([person]);
  page.dropOldNote();
  assert.deepEqual([page.current().roundId, page.noteText], ['r3', '']);
  page.taskView = task([review, check, person]);
  assert.equal(page.current().roundId, 'r3');
  page.stepByHand(-1);
  assert.equal(page.current().roundId, 'r2');
  page.stepByHand(-1);
  assert.equal(page.current().roundId, 'r1');
});

test('a task without a pace has none, and one it does not know is not called balanced', () => {
  const raw = { id: 't', title: 'T', status: 'running', text: 'Do it', workflow: { steps: [] }, rounds: [], needs: [] };
  assert.equal(parseTaskView(raw, 'mac', 'Mac')?.pace, undefined);
  for (const pace of [null, '', 'later']) assert.equal(parseTaskView({ ...raw, pace }, 'mac', 'Mac')?.pace, undefined);
  assert.equal(parseTaskView({ ...raw, pace: 'quick' }, 'mac', 'Mac').pace, 'quick');
});
