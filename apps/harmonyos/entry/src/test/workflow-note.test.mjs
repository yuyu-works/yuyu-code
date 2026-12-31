// What is typed to a workflow's steps, on a device that is closed, loses answers and changes hands.

import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import { HostCallError, HostRequestNotStarted } from '../main/ets/state/HostSessions.ts';
import { WorkflowStepOver } from '../main/ets/state/WorkflowNote.ts';
import { openApp } from './app-store.mjs';

const WORDS = 'Keep the old name';

/** A computer with a workflow at `step`. It runs what reaches it once per `requestId`, as its `Sends` does. */
function computer() {
  const known = new Set();
  const mac = { ran: [], stopped: 0, step: 'step-1', lost: 0, late: null, refuses: null, on() {} };
  const view = () => ({ rounds: [], needs: [], deliverables: [], summary: { id: 'run', hostId: 'h1', title: 'Export', at: 1,
    status: 'running', from: { sessionId: 'source' }, agents: [], updatedAt: 1,
    steps: [{ id: 'build', name: 'Build', state: 'running', rounds: 1, sessionId: mac.step }] } });
  const run = (to, words, id) => {
    if (!known.has(to + id)) mac.ran.push(`${to}: ${words}`);
    known.add(to + id);
  };
  mac.call = async ({ method, params }) => {
    mac.on(method);
    if (method === 'sessions.checkSend') return { result: { sent: known.has(params.scope + params.requestId) } };
    if (method === 'tasks.cancel') mac.stopped++;
    if (method === 'sessions.queue' || method === 'tasks.note') {
      if (mac.refuses) throw mac.refuses;
      const sent = [params.sessionId ?? params.taskId, params.text ?? params.content[0].text, params.requestId];
      if (mac.late === true) {
        mac.late = sent;
        throw new Error('timeout');
      }
      if (mac.late) run(...mac.late);
      run(...sent);
      if (mac.lost > 0) {
        mac.lost--;
        throw new Error('host_restarted');
      }
    }
    return { taskView: view() };
  };
  return mac;
}

/** The app on a device whose disk outlives it, as an account of a server opens it. */
function device(mac) {
  const disk = new Map();
  const start = (account = 'ann', server = 'official') => {
    const accountSession = { sessionGeneration: 1 };
    const { store } = openApp(disk, { accountSession, currentHostStorageScope: () => server });
    store.clients.get('h1').call = mac.call;
    store.signIn = id => {
      accountSession.state = { status: 'signedIn', reading: { account: { id } } };
      store.signedInAccount = id;
    };
    store.signIn(account);
    return store;
  };
  return { disk, start };
}

const noteOf = (store, hostId = 'h1', taskId = 'run') => store.workflowNote(hostId, taskId);

test('what is typed to a workflow stays on this device, for its workflow, computer, server and account alone', async () => {
  const { disk, start } = device(computer());
  const store = start();
  noteOf(store).write(WORDS);
  store.drafts.flushAll();
  await settle();
  assert.equal(noteOf(start()).text(), WORDS);
  for (const other of [noteOf(start(), 'h1', 'other'), noteOf(start(), 'h2'), noteOf(start('bob')), noteOf(start('ann', 'own'))]) {
    assert.equal(other.text(), '');
  }
  // The computer stays connected when someone else signs in here.
  store.signIn('bob');
  assert.equal(noteOf(store).text(), '');
  noteOf(store).write('Use the new one');
  store.signIn('ann');
  assert.equal(noteOf(store).text(), WORDS);

  // Emptied, or with its workflow deleted, it is gone here too.
  noteOf(store).write('');
  await settle();
  assert.equal(noteOf(start()).text(), '');
  noteOf(store).write(WORDS);
  store.removeTaskLocal('h1', 'run');
  await settle();
  assert.deepEqual([noteOf(store).text(), noteOf(start()).text()], ['', '']);
  store.drafts.flushAll();
  await settle();
  assert.equal(noteOf(start('bob')).text(), 'Use the new one');
  await store.discardHostDrafts('h1');
  assert.equal(disk.size, 0);
});

test('a line sent again after its answer was lost runs once, also once the step is over and the app was closed', async () => {
  const mac = computer();
  const { start } = device(mac);
  const first = start();
  noteOf(first).write(WORDS);
  mac.lost = 1;
  await assert.rejects(first.sendWorkflowNote('h1', 'run', 'step-1'), /host_restarted/);
  assert.equal(noteOf(first).text(), WORDS);
  const store = start();
  const note = noteOf(store);
  assert.equal(note.text(), WORDS);
  mac.step = 'step-2';
  assert.equal(await store.sendWorkflowNote('h1', 'run', 'step-2'), 'step-1');
  assert.deepEqual([mac.ran, note.text()], [['step-1: ' + WORDS], '']);

  // The same words after that are another line. The first try gets there only after the second.
  note.write(WORDS);
  mac.late = true;
  await assert.rejects(store.sendWorkflowNote('h1', 'run', 'step-2'), /timeout/);
  assert.equal(await store.sendWorkflowNote('h1', 'run', 'step-2'), 'step-2');
  assert.deepEqual(mac.ran.slice(1), ['step-2: ' + WORDS]);

  // Between two steps the workflow keeps it.
  note.write(WORDS);
  mac.lost = 1;
  await assert.rejects(store.sendWorkflowNote('h1', 'run', ''), /host_restarted/);
  assert.equal(await store.sendWorkflowNote('h1', 'run', ''), 'run');
  assert.deepEqual([mac.ran.slice(2), note.text(), note.unanswered()], [['run: ' + WORDS], '', undefined]);
});

test('a line whose answer the app did not live to see asks whether it arrived', async () => {
  const mac = computer();
  const { start } = device(mac);
  const store = start();
  noteOf(store).write(WORDS);
  const opened = [];
  mac.on = method => {
    if (method !== 'sessions.queue') return;
    opened.push(noteOf(start()), noteOf(start()));
    opened.forEach(note => note.text());
  };
  await store.sendWorkflowNote('h1', 'run', 'step-1');
  assert.deepEqual(opened.map(note => note.text()), [WORDS, WORDS]);
  const again = () => { throw new Error('Asked again'); };
  await opened[0].confirm(() => true, again);
  assert.equal(opened[0].text(), '');
  let asked = 0;
  mac.on = () => { asked++; };
  await opened[1].confirm(() => false, again);
  assert.deepEqual([opened[1].text(), asked], [WORDS, 0]);
});

test('what was typed meanwhile and what did not go stay', async () => {
  const mac = computer();
  const store = device(mac).start();
  const note = noteOf(store);
  note.write(WORDS);
  const sending = [];
  mac.on = method => {
    if (method !== 'sessions.queue') return;
    sending.push(note.isSending());
    note.write('And the old icon');
  };
  assert.equal(await store.sendWorkflowNote('h1', 'run', 'step-1'), 'step-1');
  assert.deepEqual([note.text(), note.unanswered(), sending, note.isSending()], ['And the old icon', undefined, [true], false]);
  mac.on = () => {};
  mac.refuses = new HostCallError('conflict', 'No');
  await assert.rejects(store.sendWorkflowNote('h1', 'run', 'step-1'), /No/);
  mac.refuses = null;
  mac.step = 'step-2';
  await assert.rejects(store.sendWorkflowNote('h1', 'run', 'step-1'), WorkflowStepOver);
  assert.deepEqual([note.text(), note.unanswered(), mac.ran], ['And the old icon', undefined, ['step-1: ' + WORDS]]);
});

test('one that could not be read is shown before anything of it goes', async () => {
  const mac = computer();
  const { start } = device(mac);
  const before = start();
  noteOf(before).write(WORDS);
  before.drafts.flushAll();
  await settle();
  const store = start();
  const read = store.draftStorage.read.bind(store.draftStorage);
  store.draftStorage.read = () => { throw new Error('unavailable'); };
  const note = noteOf(store);
  note.write('And the old icon');
  store.draftStorage.read = read;
  const { workflowNoteRevision } = store;
  assert.equal(await store.sendWorkflowNote('h1', 'run', 'step-1'), undefined);
  assert.deepEqual([note.text(), mac.ran], ['And the old icon\n\n' + WORDS, []]);
  assert.ok(store.workflowNoteRevision > workflowNoteRevision);
});

test('an overview note still targets the selected workflow step at the first write', async () => {
  for (const step of ['step-1', '']) {
    const mac = computer();
    const store = device(mac).start();
    const note = noteOf(store);
    note.write(WORDS);
    let selected = true;
    store.clients.get('h1').call = async (message, upload, current, mode) => {
      if (message.method === 'sessions.queue' || message.method === 'tasks.note') {
        selected = false;
        if (mode === 'noReplay' && current && !current()) throw new HostRequestNotStarted('changed');
      }
      return mac.call(message);
    };
    await assert.rejects(store.sendWorkflowNote('h1', 'run', step, () => selected), HostRequestNotStarted);
    assert.deepEqual([mac.ran, note.text(), note.unanswered()], [[], WORDS, undefined]);
  }
});

test('nothing is told or stopped for someone else who signed in while the computer was asked', async () => {
  const mac = computer();
  const store = device(mac).start();
  const note = noteOf(store);
  note.write(WORDS);
  mac.on = method => { if (method === 'tasks.get') store.signIn('bob'); };
  await assert.rejects(store.sendWorkflowNote('h1', 'run', 'step-1'), HostRequestNotStarted);
  assert.deepEqual([noteOf(store).text(), note.text(), note.unanswered()], ['', WORDS, undefined]);
  store.signIn('ann');
  assert.equal(await store.stopEmptyWorkflow('h1', 'run'), false);
  assert.deepEqual([mac.ran, mac.stopped], [[], 0]);
  mac.on = () => {};
  assert.equal(await store.stopEmptyWorkflow('h1', 'run'), true);
  assert.equal(mac.stopped, 1);
});
