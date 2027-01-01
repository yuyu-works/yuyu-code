import assert from 'node:assert/strict';
import test from 'node:test';
import { controls, load, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { workflowParts } from './workflow-parts.mjs';
import { openApp } from './app-store.mjs';
import { isSessionPending, pendingAskReadKey } from '../main/ets/state/RequestStore.ts';

const parts = workflowParts({
  accountSession: { sessionGeneration: 1 },
  securityLock: { isLocked: false },
  TransitionEffect: { OPACITY: { animation() {} } },
});
Object.assign(parts, load('components/StepHoldRow.ets', parts), load('components/WorkflowStopDialog.ets', parts));
const { SessionDetailPage } = load('pages/SessionDetailPage.ets', parts);
const copy = parts.workflowCopy('en');
const stop = parts.returnCopy('en').stop;
const settle = () => new Promise(resolve => setImmediate(resolve));

function session(heldByUser = 'stopped') {
  const step = { id: 'build', name: 'Build', rounds: 1, sessionId: 's', heldByUser };
  const task = { hostId: 'mac', id: 'job', status: 'running', steps: [step], updatedAt: 2, createdAt: 1 };
  const ref = { taskId: 'mac/job', stepId: 'build', roundId: 'one' };
  const calls = [];
  const opened = [];
  const errors = [];
  const answer = Promise.withResolvers();
  const store = {
    activeSessionId: 'mac/s', activeSummary: { hostId: 'mac', id: 'mac/s', task: ref },
    activeThread: { sessionId: 'mac/s', status: 'ready' }, tasks: [task],
    taskViewFor: () => undefined, hostOnline: id => id === 'mac', workflowOwner: () => 'owner',
    findSession: id => ({ id }), showToast: message => errors.push(message),
    retryTaskStep(...args) { calls.push(['retry', ...args]); return answer.promise; },
    cancelTask(...args) { calls.push(['cancel', ...args]); return answer.promise; },
  };
  const page = Object.assign(Object.create(SessionDetailPage.struct.prototype), {
    sessionId: 'mac/s', store, strings: { language: 'en' }, palette: {}, closed: false,
    stopTaskId: '', stepBusy: false, onOpenSession: id => opened.push(id),
    pendingDockRequests: () => [], onStoreChanged() {},
    build() { this.StepHoldBar(); this.StopDialog(); },
  });
  const button = label => controls(page).find(control => control.label === label);
  return { page, store, ref, task, step, button, calls, opened, errors, answer };
}

test('an idle step shows the hold above its composer for a qualified or local task ID', () => {
  const { page, ref, button } = session();
  assert.ok(textOn(page).includes(copy.holdStoppedPrompt));
  ref.taskId = 'job';
  assert.ok(button(copy.holdKeepGoing));
  page.pendingDockRequests = () => [{ id: 'permission' }];
  assert.equal(textOn(page), '');
});

test('a running turn hides the hold', () => {
  const { page, store } = session();
  store.activeThread.status = 'running';
  assert.equal(textOn(page), '');
});

test('a direct step snapshot and the task list can arrive in either order on the same page', async () => {
  for (const order of ['snapshot', 'list', 'retry', 'event']) {
    const { store } = openApp(new Map(), { IOS_PARITY_UI: false, isSessionPending, pendingAskReadKey });
    const client = store.clients.get('h1');
    const { wire } = client;
    const { page, task, ref, button } = session();
    page.store = store;
    page.sessionId = store.activeSessionId = 'h1/s';
    const raw = { id: 's', origin: 'task', agentId: 'codex', status: 'ready', updatedAt: 1 };
    const listed = { ...task, hostId: 'h1' };
    const newer = Array.from({ length: 20 }, (_, i) => ({ id: 'other' + i, updatedAt: 3, steps: [] }));
    const requests = [];
    const reply = (request, result) => wire.receive({ type: 'response', id: request.id, result });
    client.call = async request => {
      if (request.method === 'tasks.list') return reply(request, order === 'snapshot' ? [listed] : [...newer, listed]);
      if (request.method === 'tasks.sessions') {
        const pending = Promise.withResolvers();
        requests.push({ request, pending });
        const update = reply(request, await pending.promise);
        store.receiveUpdate('h1', update);
        return update;
      }
      return {};
    };
    const snapshot = () => store.receiveUpdate('h1', reply(wire.snapshotSession('s'), { session: raw, entries: [], seq: 1 }));
    if (order === 'list') await store.refreshTasks('h1');
    else snapshot();
    assert.equal(textOn(page), '');
    if (order === 'list') snapshot();
    else if (order === 'event') store.receiveUpdate('h1', { taskChanged: listed });
    else await store.refreshTasks('h1');
    assert.equal(store.activeSummary.origin, 'task');
    assert.equal(store.activeSummary.task, undefined);
    assert.equal(requests.length, 1, order);
    if (order === 'retry') {
      await store.refreshTasks('h1');
      assert.equal(requests.length, 1);
      requests[0].pending.resolve([]);
      await settle();
      assert.equal(textOn(page), '');
      await store.refreshTasks('h1');
      assert.equal(requests.length, 2);
    }
    const { request, pending } = requests.at(-1);
    assert.equal(request.params.taskId, 'job');
    pending.resolve([{ ...raw, task: { ...ref, taskId: 'job' } }]);
    await settle();
    assert.ok(button(copy.holdKeepGoing), order);
    await store.refreshTasks('h1');
    assert.equal(requests.at(-1).request, request);
  }
});

test('a cancelled workflow offers its original conversation on the owning computer', () => {
  const { page, task, button, opened } = session();
  task.status = 'cancelled';
  assert.ok(textOn(page).includes(copy.holdWorkflowStoppedPrompt));
  assert.equal(button(copy.holdBackToOrigin), undefined);
  task.from = { sessionId: 'source' };
  button(copy.holdBackToOrigin).press();
  assert.deepEqual(opened, ['mac/source']);
});

test('a host without heldByUser shows no hold', () => {
  const { page, step } = session();
  delete step.heldByUser;
  assert.equal(textOn(page), '');
});

test('offline keeps the prompt but disables both actions', () => {
  const { page, store } = session();
  store.hostOnline = () => false;
  assert.ok(textOn(page).includes(copy.holdStoppedPrompt));
  assert.deepEqual(controls(page), []);
});

test('equal task and session IDs on another computer cannot supply a hold', () => {
  const { store, task, page, ref, step } = session();
  store.tasks = [{ ...task, hostId: 'pc' }];
  assert.equal(textOn(page), '');
  store.tasks.push(task);
  ref.taskId = 'pc/job';
  assert.equal(textOn(page), '');
  ref.taskId = 'job';
  step.sessionId = 'pc/s';
  assert.equal(textOn(page), '');
});

test('keep going sends once, blocks both buttons and recovers after failure', async () => {
  const { page, button, calls, answer, errors } = session();
  const go = button(copy.holdKeepGoing);
  const cancel = button(copy.cancelTask);
  go.press();
  go.press();
  cancel.press();
  assert.deepEqual(controls(page), []);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].slice(0, 5), ['retry', 'mac', 'job', 'build', undefined]);
  assert.equal(calls[0][5](), true);
  answer.reject(new Error('No answer'));
  await settle();
  assert.deepEqual(errors, ['No answer']);
  assert.equal(calls[0][5](), false);
  assert.ok(button(copy.holdKeepGoing));
  assert.ok(button(copy.cancelTask));
});

test('the send queue rechecks the shown hold including a reused session in a new round', () => {
  for (const change of [
    f => { f.ref.roundId = 'two'; },
    f => { f.step.rounds++; },
    f => { f.ref.stepId = 'other'; },
    f => { f.ref.taskId = 'pc/job'; },
    f => { f.store.activeSummary.hostId = 'pc'; },
    f => { f.store.hostOnline = () => false; },
    f => { f.store.activeThread.status = 'running'; },
    f => { delete f.step.heldByUser; },
    f => { f.task.status = 'cancelled'; },
  ]) {
    const f = session();
    f.button(copy.holdKeepGoing).press();
    const guard = f.calls[0][5];
    assert.ok(guard());
    change(f);
    assert.equal(guard(), false, String(change));
  }
});

test('a current round supplies the hold, an older task view cannot restore it', () => {
  const { store, task, page, button, calls } = session();
  const summary = { ...task, steps: [{ ...task.steps[0], heldByUser: undefined }] };
  store.tasks = [summary];
  const round = { stepId: 'build', id: 'one', sessionId: 's', heldByUser: 'talking' };
  store.taskViewFor = () => ({ summary: task, fullRounds: [round], rounds: [round] });
  assert.ok(textOn(page).includes('Build'));
  button(copy.holdKeepGoing).press();
  round.id = 'two';
  assert.equal(calls[0][5](), false);
  round.id = 'one';
  summary.updatedAt++;
  assert.equal(textOn(page), '');
});

test('stopped cancels directly, talking asks first and both recheck the round', () => {
  for (const hold of ['stopped', 'talking']) {
    const { button, calls, ref } = session(hold);
    button(copy.cancelTask).press();
    if (hold === 'talking') {
      assert.deepEqual(calls, []);
      button(stop).press();
    }
    assert.equal(button(copy.holdKeepGoing), undefined);
    assert.equal(button(copy.cancelTask), undefined);
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].slice(0, 3), ['cancel', 'mac', 'job']);
    assert.ok(calls[0][3]());
    ref.roundId = 'two';
    assert.equal(calls[0][3](), false);
  }
});

test('an old button or confirmation cannot act on the next round', () => {
  const { button, calls, ref } = session('talking');
  const go = button(copy.holdKeepGoing);
  button(copy.cancelTask).press();
  const confirm = button(stop);
  ref.roundId = 'two';
  confirm.press();
  go.press();
  assert.deepEqual(calls, []);
  button(copy.holdKeepGoing).press();
  assert.equal(calls.length, 1);
});
