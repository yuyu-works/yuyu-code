// Unit tests for shared per-card GenUI state draft persistence, offline retry, multi-view sync,
// and remote-echo reconciliation (porting desktop genui-state-saver tests + HarmonyOS behaviors).

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clearAllGenUiDrafts,
  clearGenUiDraftsForHost,
  clearGenUiDraftsForSession,
  createGenUiStateCoordinator,
  GENUI_HTML_STATE_SAVE_DEBOUNCE_MS,
  GENUI_MAX_TRACKED_CARDS,
  GENUI_STATE_SAVE_DEBOUNCE_MS,
  genUiDraftKey,
  sharedGenUiStateCoordinator,
  stableGenUiStateJson,
} from '../main/ets/index.ts';

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flushMicrotasks(rounds = 4) {
  for (let i = 0; i < rounds; i++) {
    await Promise.resolve();
  }
}

// --- Desktop genui-state-saver parity (10 cases) ---

test('flushes pending debounced edits on unmount and preserves in-flight state across immediate remount', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const coordinator = createGenUiStateCoordinator();
  const saveGate = deferred();
  const saved = [];

  const first = coordinator.open({
    key: 's1:e1',
    initialState: { text: '' },
    status: 'waiting',
    save: async (state) => {
      saved.push(state);
      await saveGate.promise;
    },
  });
  first.attach();

  assert.deepEqual(first.editField('text', 'hello'), { text: 'hello' });
  t.mock.timers.tick(150);
  assert.equal(saved.length, 0);

  // Unmount within debounce window flushes immediately.
  first.dispose();
  assert.equal(coordinator.hasPendingOrInFlight('s1:e1'), true);

  // Immediate remount before host RPC resolves still sees latest local draft, not stale entry.state.
  const second = coordinator.open({
    key: 's1:e1',
    initialState: { text: '' },
    status: 'waiting',
    save: async (state) => {
      saved.push(state);
    },
  });
  second.attach();
  assert.deepEqual(second.currentDraft(), { text: 'hello' });

  await flushMicrotasks();
  assert.deepEqual(saved, [{ text: 'hello' }]);
  saveGate.resolve();
  await second.flushIfScheduled();
  assert.equal(coordinator.hasPendingOrInFlight('s1:e1'), false);

  // Matching host echo is absorbed cleanly without clobbering or re-triggering.
  assert.equal(second.syncRemote({ text: 'hello' }, 'waiting'), null);
  assert.deepEqual(second.currentDraft(), { text: 'hello' });
  second.dispose();
});

test('handles immediate attach/dispose/attach cycles without spurious saves or lost edits', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const coordinator = createGenUiStateCoordinator();
  const saved = [];

  const session = coordinator.open({
    key: 's1:strict',
    initialState: { count: 1 },
    status: 'active',
    save: async (state) => {
      saved.push(state);
    },
  });

  session.attach();
  session.dispose();
  session.attach();
  t.mock.timers.tick(GENUI_STATE_SAVE_DEBOUNCE_MS * 2);
  await flushMicrotasks();
  assert.equal(saved.length, 0);

  session.editField('count', 2);
  await session.flushIfScheduled();
  session.dispose();
  t.mock.timers.tick(GENUI_STATE_SAVE_DEBOUNCE_MS * 2);
  await flushMicrotasks();
  assert.deepEqual(saved, [{ count: 2 }]);
});

test('ignores stale local save echoes while newer edits are pending or in-flight', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const coordinator = createGenUiStateCoordinator();
  const firstSave = deferred();
  const saved = [];

  const session = coordinator.open({
    key: 's1:echo',
    initialState: { text: '' },
    status: 'waiting',
    save: async (state) => {
      saved.push(state);
      if (saved.length === 1) await firstSave.promise;
    },
  });
  session.attach();

  session.editField('text', 'A');
  t.mock.timers.tick(GENUI_STATE_SAVE_DEBOUNCE_MS);
  await flushMicrotasks();
  assert.deepEqual(saved, [{ text: 'A' }]);

  session.editField('text', 'AB');
  assert.deepEqual(session.currentDraft(), { text: 'AB' });

  firstSave.resolve();
  await flushMicrotasks();
  assert.equal(session.syncRemote({ text: 'A' }, 'waiting'), null);
  assert.deepEqual(session.currentDraft(), { text: 'AB' });

  t.mock.timers.tick(GENUI_STATE_SAVE_DEBOUNCE_MS);
  await flushMicrotasks();
  assert.deepEqual(saved, [{ text: 'A' }, { text: 'AB' }]);
  assert.equal(session.syncRemote({ text: 'AB' }, 'waiting'), null);
  assert.deepEqual(session.currentDraft(), { text: 'AB' });
  session.dispose();
});

test('handles A -> AB -> A revert without reverting to stale AB echo', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const coordinator = createGenUiStateCoordinator();
  const saved = [];

  const session = coordinator.open({
    key: 's1:revert',
    initialState: { text: '' },
    status: 'active',
    save: async (state) => {
      saved.push(state);
    },
  });
  session.attach();

  session.editField('text', 'A');
  t.mock.timers.tick(GENUI_STATE_SAVE_DEBOUNCE_MS);
  await flushMicrotasks();

  session.editField('text', 'AB');
  t.mock.timers.tick(GENUI_STATE_SAVE_DEBOUNCE_MS);
  await flushMicrotasks();

  session.editField('text', 'A');
  assert.deepEqual(saved, [{ text: 'A' }, { text: 'AB' }]);

  assert.equal(session.syncRemote({ text: 'A' }, 'active'), null);
  assert.deepEqual(session.currentDraft(), { text: 'A' });
  assert.equal(session.syncRemote({ text: 'AB' }, 'active'), null);
  assert.deepEqual(session.currentDraft(), { text: 'A' });

  t.mock.timers.tick(GENUI_STATE_SAVE_DEBOUNCE_MS);
  await flushMicrotasks();
  assert.deepEqual(saved, [{ text: 'A' }, { text: 'AB' }, { text: 'A' }]);
  assert.equal(session.syncRemote({ text: 'A' }, 'active'), null);
  session.dispose();
});

test('applies genuine agent patchState updates cleanly both when idle and while local edits are dirty', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const coordinator = createGenUiStateCoordinator();
  const saveGate = deferred();
  const saved = [];

  const session = coordinator.open({
    key: 's1:patch',
    initialState: { text: '', progress: 0 },
    status: 'active',
    save: async (state) => {
      saved.push(state);
      if (saved.length === 1) await saveGate.promise;
    },
  });
  session.attach();

  assert.deepEqual(session.syncRemote({ text: '', progress: 25 }, 'active'), { text: '', progress: 25 });
  assert.deepEqual(session.currentDraft(), { text: '', progress: 25 });

  session.editField('text', 'A');
  t.mock.timers.tick(GENUI_STATE_SAVE_DEBOUNCE_MS);
  await flushMicrotasks();
  session.editField('text', 'AB');

  assert.deepEqual(session.syncRemote({ text: 'A', progress: 80 }, 'active'), { text: 'AB', progress: 80 });
  assert.deepEqual(session.currentDraft(), { text: 'AB', progress: 80 });

  saveGate.resolve();
  await flushMicrotasks();
  t.mock.timers.tick(GENUI_STATE_SAVE_DEBOUNCE_MS);
  await flushMicrotasks();
  assert.deepEqual(saved, [
    { text: 'A', progress: 25 },
    { text: 'AB', progress: 80 },
  ]);
  session.dispose();
});

test('suppresses trailing debounced flushes after submit or dismiss, while recovering if submit fails', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const coordinator = createGenUiStateCoordinator();
  const saved = [];

  const session = coordinator.open({
    key: 's1:terminal',
    initialState: { answer: '' },
    status: 'waiting',
    save: async (state) => {
      saved.push(state);
    },
  });
  session.attach();

  session.editField('answer', 'yes');
  session.beginTerminalAction();
  t.mock.timers.tick(GENUI_STATE_SAVE_DEBOUNCE_MS * 2);
  await flushMicrotasks();
  assert.equal(saved.length, 0);

  // Submit fails while online: draft stays intact and backs up once immediately.
  session.endTerminalAction(false);
  assert.deepEqual(session.currentDraft(), { answer: 'yes' });
  await flushMicrotasks();
  assert.deepEqual(saved, [{ answer: 'yes' }]);
  t.mock.timers.tick(GENUI_STATE_SAVE_DEBOUNCE_MS * 2);
  await flushMicrotasks();
  assert.equal(saved.length, 1);

  // Submit succeeds: draft cleared and no trailing save even on reconnect/dispose.
  session.editField('answer', 'yes, confirmed');
  session.beginTerminalAction();
  session.endTerminalAction(true);
  assert.equal(session.editField('answer', 'ignored'), null);
  session.setOnline(true);
  session.dispose();
  t.mock.timers.tick(GENUI_STATE_SAVE_DEBOUNCE_MS * 2);
  await flushMicrotasks();
  assert.equal(saved.length, 1);
  assert.equal(coordinator.hasOwedSave('s1:terminal'), false);

  const reopened = coordinator.open({
    key: 's1:terminal',
    initialState: { answer: 'yes, confirmed' },
    status: 'submitted',
  });
  assert.deepEqual(reopened.currentDraft(), { answer: 'yes, confirmed' });
  reopened.dispose();
});

test('keeps local edits responsive after a transient save failure and accepts later agent patches on same field', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const coordinator = createGenUiStateCoordinator();
  let calls = 0;

  const session = coordinator.open({
    key: 's1:fail',
    initialState: { text: '' },
    status: 'active',
    save: async () => {
      calls++;
      if (calls === 1) throw new Error('offline');
    },
  });
  session.attach();

  session.editField('text', 'draft');
  t.mock.timers.tick(GENUI_STATE_SAVE_DEBOUNCE_MS);
  await flushMicrotasks();
  assert.equal(calls, 1);
  assert.deepEqual(session.currentDraft(), { text: 'draft' });
  assert.equal(coordinator.hasOwedSave('s1:fail'), true);

  // Remote overwrite of the same field supersedes the failed draft and clears owedSave.
  assert.deepEqual(session.syncRemote({ text: 'from-agent' }, 'active'), { text: 'from-agent' });
  assert.equal(coordinator.hasOwedSave('s1:fail'), false);
  session.dispose();
  await flushMicrotasks();
  assert.equal(calls, 1);
});

test('commits latest draft state inside the debounce window without stale saves or echo clobbering', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const coordinator = createGenUiStateCoordinator();
  const saved = [];
  const promoted = [];
  const promoteGate = deferred();

  const session = coordinator.open({
    key: 's1:promote-debounce',
    initialState: { count: 1 },
    status: 'active',
    save: async (state) => {
      saved.push(state);
    },
  });
  session.attach();

  session.replaceState({ count: 2 });
  t.mock.timers.tick(150);
  assert.deepEqual(saved, []);

  const resultPromise = session.commitState(async (state) => {
    promoted.push(state);
    return await promoteGate.promise;
  });
  assert.equal(coordinator.hasPendingOrInFlight('s1:promote-debounce'), true);
  await flushMicrotasks();
  assert.deepEqual(promoted, [{ count: 2 }]);

  t.mock.timers.tick(GENUI_STATE_SAVE_DEBOUNCE_MS * 2);
  await flushMicrotasks();
  assert.deepEqual(saved, []);

  session.replaceState({ count: 3 });
  promoteGate.resolve({ artifactId: 'art_1', version: 1 });
  assert.deepEqual(await resultPromise, { artifactId: 'art_1', version: 1 });

  assert.equal(session.syncRemote({ count: 2 }, 'active'), null);
  assert.deepEqual(session.currentDraft(), { count: 3 });

  t.mock.timers.tick(GENUI_STATE_SAVE_DEBOUNCE_MS);
  await flushMicrotasks();
  assert.deepEqual(saved, [{ count: 3 }]);
  session.dispose();
});

test('serializes commitState after an in-flight save and restores pending save on transient error', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const coordinator = createGenUiStateCoordinator();
  const firstSave = deferred();
  const events = [];

  const session = coordinator.open({
    key: 's1:promote-queue',
    initialState: { count: 1 },
    status: 'active',
    save: async (state) => {
      events.push(`save:${String(state.count)}`);
      if (state.count === 2) await firstSave.promise;
    },
  });
  session.attach();

  session.replaceState({ count: 2 });
  t.mock.timers.tick(GENUI_STATE_SAVE_DEBOUNCE_MS);
  await flushMicrotasks();
  assert.deepEqual(events, ['save:2']);

  session.replaceState({ count: 3 });
  const failingPromote = session.commitState(async (state) => {
    events.push(`promote:${String(state.count)}`);
    throw new Error('artifact store unavailable');
  });
  const caughtPromote = failingPromote.catch((err) => err);

  await flushMicrotasks();
  assert.deepEqual(events, ['save:2']);

  firstSave.resolve();
  const err = await caughtPromote;
  assert.equal(err.message, 'artifact store unavailable');
  assert.deepEqual(events, ['save:2', 'promote:3']);

  t.mock.timers.tick(GENUI_STATE_SAVE_DEBOUNCE_MS);
  await flushMicrotasks();
  assert.deepEqual(events, ['save:2', 'promote:3', 'save:3']);
  session.dispose();
});

test('awaits already-in-flight saves in flushIfScheduled even after pendingSave was dequeued', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const coordinator = createGenUiStateCoordinator();
  const saveGate = deferred();
  let completed = false;

  const session = coordinator.open({
    key: 's1:flush-inflight',
    initialState: { text: '' },
    status: 'active',
    save: async () => {
      await saveGate.promise;
      completed = true;
    },
  });
  session.attach();

  session.editField('text', 'draft');
  t.mock.timers.tick(GENUI_STATE_SAVE_DEBOUNCE_MS);

  let flushed = false;
  const flushPromise = session.flushIfScheduled().then(() => {
    flushed = true;
  });
  await flushMicrotasks();
  assert.equal(flushed, false);

  saveGate.resolve();
  await flushPromise;
  assert.equal(completed, true);
  assert.equal(flushed, true);
  session.dispose();
});

// --- HarmonyOS-specific behaviors (#2387) ---

test('failed save on disconnect stays owed and retries the latest draft once on reconnect', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const coordinator = createGenUiStateCoordinator();
  const saved = [];
  let allowSave = false;

  const session = coordinator.open({
    key: 's1:owed-reconnect',
    initialState: {},
    status: 'waiting',
    online: true,
    save: async (state) => {
      saved.push([state, allowSave]);
      return allowSave;
    },
  });
  session.attach();

  session.editField('first', 'v1');
  t.mock.timers.tick(GENUI_STATE_SAVE_DEBOUNCE_MS);
  await flushMicrotasks();
  assert.deepEqual(saved, [[{ first: 'v1' }, false]]);
  assert.equal(coordinator.hasOwedSave('s1:owed-reconnect'), true);

  // Offline edit updates the draft without sending while offline.
  session.setOnline(false);
  session.editField('second', 'v2');
  t.mock.timers.tick(GENUI_STATE_SAVE_DEBOUNCE_MS * 2);
  await flushMicrotasks();
  assert.equal(saved.length, 1);

  // Reconnect sends the latest combined draft once and clears owedSave.
  allowSave = true;
  session.setOnline(true);
  await flushMicrotasks();
  assert.deepEqual(saved, [
    [{ first: 'v1' }, false],
    [{ first: 'v1', second: 'v2' }, true],
  ]);
  assert.equal(coordinator.hasOwedSave('s1:owed-reconnect'), false);
  session.setOnline(true);
  await flushMicrotasks();
  assert.equal(saved.length, 2);
  session.dispose();
});

test('owed save retries automatically when the card is reopened online', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const coordinator = createGenUiStateCoordinator();
  const saved = [];

  const first = coordinator.open({
    key: 's1:owed-reopen',
    initialState: {},
    status: 'waiting',
    online: true,
    save: async (state) => {
      saved.push([state, false]);
      return false;
    },
  });
  first.attach();
  first.editField('first', 'alpha');
  t.mock.timers.tick(GENUI_STATE_SAVE_DEBOUNCE_MS);
  await flushMicrotasks();
  first.setOnline(false);
  first.dispose();
  assert.equal(coordinator.hasOwedSave('s1:owed-reopen'), true);

  const second = coordinator.open({
    key: 's1:owed-reopen',
    initialState: {},
    status: 'waiting',
    online: true,
    save: async (state) => {
      saved.push([state, true]);
      return true;
    },
  });
  second.attach();
  await flushMicrotasks();
  assert.deepEqual(second.currentDraft(), { first: 'alpha' });
  assert.deepEqual(saved, [
    [{ first: 'alpha' }, false],
    [{ first: 'alpha' }, true],
  ]);
  assert.equal(coordinator.hasOwedSave('s1:owed-reopen'), false);
  second.dispose();
});

test('while owed, remote updates merge untouched fields while preserving locally edited fields', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const coordinator = createGenUiStateCoordinator();
  const saved = [];
  let allowSave = false;

  const session = coordinator.open({
    key: 's1:owed-merge',
    initialState: { first: '', remoteNote: 'old' },
    status: 'waiting',
    online: true,
    save: async (state) => {
      saved.push([state, allowSave]);
      return allowSave;
    },
  });
  session.attach();

  session.editField('first', 'mine');
  t.mock.timers.tick(GENUI_STATE_SAVE_DEBOUNCE_MS);
  await flushMicrotasks();
  assert.equal(coordinator.hasOwedSave('s1:owed-merge'), true);

  session.setOnline(false);
  const merged = session.syncRemote({ first: '', remoteNote: 'updated-elsewhere' }, 'waiting');
  assert.deepEqual(merged, { first: 'mine', remoteNote: 'updated-elsewhere' });
  assert.equal(coordinator.hasOwedSave('s1:owed-merge'), true);

  allowSave = true;
  session.setOnline(true);
  await flushMicrotasks();
  assert.deepEqual(saved, [
    [{ first: 'mine', remoteNote: 'old' }, false],
    [{ first: 'mine', remoteNote: 'updated-elsewhere' }, true],
  ]);
  assert.equal(coordinator.hasOwedSave('s1:owed-merge'), false);
  session.dispose();
});

test('offline reset persists across reopen and flushes reset state on reconnect', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const coordinator = createGenUiStateCoordinator();
  const saved = [];

  const first = coordinator.open({
    key: 's1:offline-reset',
    initialState: { first: 'old' },
    status: 'waiting',
    online: false,
    save: async (state) => {
      saved.push(state);
      return true;
    },
  });
  first.attach();
  assert.deepEqual(first.resetState({}), {});
  assert.deepEqual(first.currentDraft(), {});
  assert.equal(saved.length, 0);
  assert.equal(coordinator.hasOwedSave('s1:offline-reset'), true);
  first.dispose();

  // Reopen offline with stale host state still showing 'old': stays reset.
  const second = coordinator.open({
    key: 's1:offline-reset',
    initialState: { first: 'old' },
    status: 'waiting',
    online: false,
    save: async (state) => {
      saved.push(state);
      return true;
    },
  });
  second.attach();
  assert.deepEqual(second.currentDraft(), {});
  assert.equal(saved.length, 0);

  // Reconnect saves reset state to host.
  second.setOnline(true);
  await flushMicrotasks();
  assert.deepEqual(saved, [{}]);
  assert.equal(coordinator.hasOwedSave('s1:offline-reset'), false);
  second.dispose();
});

test('two mounted views stay in sync and sequential echoes on both views never clobber live typing', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const coordinator = createGenUiStateCoordinator();
  const saved = [];
  const seenA = [];
  const seenB = [];

  const viewA = coordinator.open({
    key: 's1:dual',
    initialState: {},
    status: 'waiting',
    save: async (state) => { saved.push(state); return true; },
    onChange: (draft) => { seenA.push(draft); },
  });
  const viewB = coordinator.open({
    key: 's1:dual',
    initialState: {},
    status: 'waiting',
    save: async (state) => { saved.push(state); return true; },
    onChange: (draft) => { seenB.push(draft); },
  });
  viewA.attach();
  viewB.attach();

  // Typing in viewB immediately notifies viewA.
  viewB.editField('first', 'a');
  assert.deepEqual(viewA.currentDraft(), { first: 'a' });
  assert.deepEqual(seenA.at(-1), { first: 'a' });

  t.mock.timers.tick(GENUI_STATE_SAVE_DEBOUNCE_MS);
  await flushMicrotasks();
  assert.deepEqual(saved, [{ first: 'a' }]);

  // Continue typing 'ab' in viewB before echo for 'a' arrives.
  viewB.editField('first', 'ab');
  assert.deepEqual(viewA.currentDraft(), { first: 'ab' });
  assert.deepEqual(viewB.currentDraft(), { first: 'ab' });

  // Echo hits viewA first, then viewB: neither clobbers 'ab'.
  assert.equal(viewA.syncRemote({ first: 'a' }, 'waiting'), null);
  assert.equal(viewB.syncRemote({ first: 'a' }, 'waiting'), null);
  assert.deepEqual(viewA.currentDraft(), { first: 'ab' });
  assert.deepEqual(viewB.currentDraft(), { first: 'ab' });

  t.mock.timers.tick(GENUI_STATE_SAVE_DEBOUNCE_MS);
  await flushMicrotasks();
  assert.deepEqual(saved, [{ first: 'a' }, { first: 'ab' }]);

  viewB.dispose();
  viewA.dispose();
});

test('remount within 350ms debounce preserves draft and saves exactly once', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const coordinator = createGenUiStateCoordinator();
  const saved = [];

  const first = coordinator.open({
    key: 's1:remount-350',
    initialState: {},
    status: 'waiting',
    save: async (state) => { saved.push(state); return true; },
  });
  first.attach();
  first.editField('first', 'hello');
  t.mock.timers.tick(100);
  assert.equal(saved.length, 0);

  // ArkUI ForEach remount order: new mounts before old disposes.
  const second = coordinator.open({
    key: 's1:remount-350',
    initialState: {},
    status: 'waiting',
    save: async (state) => { saved.push(state); return true; },
  });
  second.attach();
  first.dispose();

  assert.deepEqual(second.currentDraft(), { first: 'hello' });
  assert.equal(saved.length, 0);

  t.mock.timers.tick(GENUI_STATE_SAVE_DEBOUNCE_MS - 100);
  await flushMicrotasks();
  assert.deepEqual(saved, [{ first: 'hello' }]);

  t.mock.timers.tick(GENUI_STATE_SAVE_DEBOUNCE_MS * 2);
  await flushMicrotasks();
  assert.equal(saved.length, 1);
  second.dispose();
});

test('HTML mode uses 300ms debounce and terminal status clears owed save permanently', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const coordinator = createGenUiStateCoordinator();
  const saved = [];

  const session = coordinator.open({
    key: 's1:html-card',
    initialState: {},
    status: 'waiting',
    delayMs: GENUI_HTML_STATE_SAVE_DEBOUNCE_MS,
    save: async (state) => { saved.push(state); return false; },
  });
  session.attach();

  session.replaceState({ score: 5 }, GENUI_HTML_STATE_SAVE_DEBOUNCE_MS);
  t.mock.timers.tick(299);
  assert.equal(saved.length, 0);
  t.mock.timers.tick(1);
  await flushMicrotasks();
  assert.deepEqual(saved, [{ score: 5 }]);
  assert.equal(coordinator.hasOwedSave('s1:html-card'), true);

  // Host marks card expired: owedSave clears and reconnect does not resend.
  session.syncRemote({ score: 0 }, 'expired');
  assert.equal(coordinator.hasOwedSave('s1:html-card'), false);
  session.setOnline(true);
  await flushMicrotasks();
  assert.equal(saved.length, 1);
  session.dispose();
});

test('caps tracked cards at 64 and spares owed cards before evicting synced ones', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const coordinator = createGenUiStateCoordinator();

  // Card 1 fails to save -> owedSave = true.
  const owed = coordinator.open({
    key: 's1:card-1',
    initialState: {},
    status: 'waiting',
    save: async () => false,
  });
  owed.attach();
  owed.editField('first', 'must-keep');
  t.mock.timers.tick(GENUI_STATE_SAVE_DEBOUNCE_MS);
  await flushMicrotasks();
  owed.setOnline(false);
  owed.dispose();
  assert.equal(coordinator.hasOwedSave('s1:card-1'), true);

  // Cards 2..65 save cleanly (owedSave = false).
  for (let i = 2; i <= GENUI_MAX_TRACKED_CARDS + 1; i++) {
    const s = coordinator.open({
      key: `s1:card-${i}`,
      initialState: {},
      status: 'waiting',
      save: async () => true,
    });
    s.attach();
    s.editField('first', `val-${i}`);
    t.mock.timers.tick(GENUI_STATE_SAVE_DEBOUNCE_MS);
    await flushMicrotasks();
    s.dispose();
  }

  assert.equal(coordinator.trackedCount(), GENUI_MAX_TRACKED_CARDS);
  // Card 1 (owed) was spared; Card 2 (oldest non-owed) was evicted; Card 3 and 65 remain.
  const reopen1 = coordinator.open({ key: 's1:card-1', initialState: {}, status: 'waiting', online: false });
  assert.deepEqual(reopen1.currentDraft(), { first: 'must-keep' });
  reopen1.dispose(false);

  const reopen2 = coordinator.open({ key: 's1:card-2', initialState: {}, status: 'waiting', online: false });
  assert.deepEqual(reopen2.currentDraft(), {});
  reopen2.dispose(false);

  const reopen3 = coordinator.open({ key: 's1:card-3', initialState: {}, status: 'waiting', online: false });
  assert.deepEqual(reopen3.currentDraft(), { first: 'val-3' });
  reopen3.dispose(false);

  const reopen65 = coordinator.open({ key: 's1:card-65', initialState: {}, status: 'waiting', online: false });
  assert.deepEqual(reopen65.currentDraft(), { first: 'val-65' });
  reopen65.dispose(false);
});

test('disposing while the latest save is still in flight does not send a duplicate save', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const coordinator = createGenUiStateCoordinator();
  const gate = deferred();
  const saved = [];

  const session = coordinator.open({
    key: 's1:no-dup-dispose',
    initialState: {},
    status: 'waiting',
    save: async (state) => {
      saved.push(state);
      await gate.promise;
      return true;
    },
  });
  session.attach();
  session.editField('first', 'alpha');
  t.mock.timers.tick(GENUI_STATE_SAVE_DEBOUNCE_MS);
  assert.deepEqual(saved, [{ first: 'alpha' }]);

  // Unmount before the in-flight RPC resolves: must NOT queue a second save of the same generation.
  session.dispose(true);
  gate.resolve();
  await flushMicrotasks();
  assert.deepEqual(saved, [{ first: 'alpha' }]);
  assert.equal(coordinator.hasOwedSave('s1:no-dup-dispose'), false);
});

test('clearSession, clearHost, and clearAll discard matching owed and pending drafts without touching siblings', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const coordinator = createGenUiStateCoordinator();
  const saved = [];
  const inFlightGate = deferred();

  // h1/s1 has a pending 350ms edit; h1/s10 shares prefix without separator; h1/s2 has an owed draft; h2/s1 is another host.
  const h1s1 = coordinator.open({
    key: genUiDraftKey('h1/s1', 'e1'),
    initialState: {},
    status: 'waiting',
    save: async (state) => { saved.push(['h1/s1', state]); return true; },
  });
  const h1s1InFlight = coordinator.open({
    key: genUiDraftKey('h1/s1', 'e2'),
    initialState: {},
    status: 'waiting',
    save: async (state) => {
      saved.push(['h1/s1:e2', state]);
      await inFlightGate.promise;
      return false;
    },
  });
  const h1s10 = coordinator.open({
    key: genUiDraftKey('h1/s10', 'e1'),
    initialState: {},
    status: 'waiting',
    online: false,
    save: async (state) => { saved.push(['h1/s10', state]); return true; },
  });
  const h10s1 = coordinator.open({
    key: genUiDraftKey('h10/s1', 'e1'),
    initialState: {},
    status: 'waiting',
    online: false,
    save: async (state) => { saved.push(['h10/s1', state]); return true; },
  });
  const h2s1 = coordinator.open({
    key: genUiDraftKey('h2/s1', 'e1'),
    initialState: {},
    status: 'waiting',
    online: false,
    save: async (state) => { saved.push(['h2/s1', state]); return true; },
  });
  h1s1.attach();
  h1s1InFlight.attach();
  h1s10.attach();
  h10s1.attach();
  h2s1.attach();

  h1s1.editField('text', 'pending-s1');
  h1s1InFlight.editField('text', 'inflight-s1');
  h1s10.editField('text', 'keep-s10');
  h10s1.editField('text', 'keep-h10');
  h2s1.editField('text', 'keep-h2');

  // Fire in-flight save on h1/s1:e2, keep h1/s1:e1 still inside debounce window.
  const inFlightPromise = h1s1InFlight.flushIfScheduled();
  await flushMicrotasks();
  assert.deepEqual(saved, [['h1/s1:e2', { text: 'inflight-s1' }]]);

  // clearSession('h1/s1') cancels h1/s1:e1 timer and drops h1/s1:e2 without touching h1/s10, h10/s1, or h2/s1.
  coordinator.clearSession('h1/s1');
  t.mock.timers.tick(GENUI_STATE_SAVE_DEBOUNCE_MS * 2);
  inFlightGate.resolve();
  await inFlightPromise;
  await flushMicrotasks();
  assert.equal(saved.length, 1);
  assert.equal(coordinator.hasOwedSave(genUiDraftKey('h1/s1', 'e1')), false);
  assert.equal(coordinator.hasOwedSave(genUiDraftKey('h1/s1', 'e2')), false);
  assert.equal(coordinator.hasOwedSave(genUiDraftKey('h1/s10', 'e1')), true);
  assert.equal(coordinator.hasOwedSave(genUiDraftKey('h10/s1', 'e1')), true);
  assert.equal(coordinator.hasOwedSave(genUiDraftKey('h2/s1', 'e1')), true);

  // Disposing cleared handles does not flush or re-track them.
  h1s1.dispose(true);
  h1s1InFlight.dispose(true);
  await flushMicrotasks();
  assert.equal(saved.length, 1);

  // clearHost('h1') clears h1/s10 but keeps h10/s1 and h2/s1 intact.
  coordinator.clearHost('h1');
  assert.equal(coordinator.hasOwedSave(genUiDraftKey('h1/s10', 'e1')), false);
  assert.equal(coordinator.hasOwedSave(genUiDraftKey('h10/s1', 'e1')), true);
  assert.equal(coordinator.hasOwedSave(genUiDraftKey('h2/s1', 'e1')), true);

  // clearAll() clears every remaining tracked card and allows clean re-open.
  coordinator.clearAll();
  assert.equal(coordinator.trackedCount(), 0);
  const reopened = coordinator.open({
    key: genUiDraftKey('h2/s1', 'e1'),
    initialState: {},
    status: 'waiting',
    online: false,
  });
  assert.deepEqual(reopened.currentDraft(), {});
  reopened.dispose(false);
});

test('shared coordinator cleanup helpers and stableGenUiStateJson stay aligned', () => {
  clearAllGenUiDrafts();
  const s1 = sharedGenUiStateCoordinator.open({
    key: genUiDraftKey('hostA/sess1', 'card1'),
    initialState: {},
    status: 'waiting',
    online: false,
  });
  const s2 = sharedGenUiStateCoordinator.open({
    key: genUiDraftKey('hostA/sess2', 'card2'),
    initialState: {},
    status: 'waiting',
    online: false,
  });
  const s3 = sharedGenUiStateCoordinator.open({
    key: genUiDraftKey('hostB/sess1', 'card3'),
    initialState: {},
    status: 'waiting',
    online: false,
  });
  s1.attach();
  s2.attach();
  s3.attach();
  s1.editField('a', '1');
  s2.editField('b', '2');
  s3.editField('c', '3');
  s1.dispose(false);
  s2.dispose(false);
  s3.dispose(false);

  clearGenUiDraftsForSession('hostA/sess1');
  assert.equal(sharedGenUiStateCoordinator.hasOwedSave(genUiDraftKey('hostA/sess1', 'card1')), false);
  assert.equal(sharedGenUiStateCoordinator.hasOwedSave(genUiDraftKey('hostA/sess2', 'card2')), true);

  clearGenUiDraftsForHost('hostA');
  assert.equal(sharedGenUiStateCoordinator.hasOwedSave(genUiDraftKey('hostA/sess2', 'card2')), false);
  assert.equal(sharedGenUiStateCoordinator.hasOwedSave(genUiDraftKey('hostB/sess1', 'card3')), true);

  clearAllGenUiDrafts();
  assert.equal(sharedGenUiStateCoordinator.trackedCount(), 0);
  assert.equal(stableGenUiStateJson({ b: 2, a: 1 }), stableGenUiStateJson({ a: 1, b: 2 }));
});

test('terminal syncRemote resets unsent local draft even when remote state matches baseline', () => {
  const coordinator = createGenUiStateCoordinator();
  const seen = [];
  const session = coordinator.open({
    key: genUiDraftKey('h1/s1', 'term-reset'),
    initialState: {},
    status: 'waiting',
    online: false,
    onChange: (draft) => { seen.push(draft); },
  });
  session.attach();
  session.editField('note', 'unsent');
  assert.deepEqual(session.currentDraft(), { note: 'unsent' });

  const updated = session.syncRemote({}, 'dismissed');
  assert.deepEqual(updated, {});
  assert.deepEqual(session.currentDraft(), {});
  assert.deepEqual(seen.at(-1), {});
  assert.equal(coordinator.hasOwedSave(genUiDraftKey('h1/s1', 'term-reset')), false);
  session.dispose(false);
});


test('isCleared reports cleared sessions and blocks late terminal settlements from touching reopened records', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const coordinator = createGenUiStateCoordinator();
  const saved = [];
  const key = genUiDraftKey('h1/s1', 'reopen-cleared');

  const first = coordinator.open({
    key,
    initialState: { note: 'host-v1' },
    status: 'waiting',
    online: true,
    save: async (state) => { saved.push(['first', state]); return true; },
  });
  first.attach();
  assert.equal(first.isCleared(), false);
  first.editField('note', 'stale-draft');
  first.beginTerminalAction();

  coordinator.clearHost('h1');
  assert.equal(first.isCleared(), true);

  // Reopen a clean record under the same key.
  const second = coordinator.open({
    key,
    initialState: { note: 'host-v2' },
    status: 'waiting',
    online: true,
    save: async (state) => { saved.push(['second', state]); return true; },
  });
  second.attach();
  assert.equal(second.isCleared(), false);
  assert.deepEqual(second.currentDraft(), { note: 'host-v2' });
  second.editField('note', 'fresh-draft');

  // Late terminal settlement or remote sync on the cleared handle must be no-ops.
  first.endTerminalAction(true);
  first.endTerminalAction(false);
  assert.equal(first.syncRemote({ note: 'late-host' }, 'submitted'), null);
  first.dispose(true);

  assert.equal(second.isTerminalSettled(), false);
  assert.deepEqual(second.currentDraft(), { note: 'fresh-draft' });
  t.mock.timers.tick(GENUI_STATE_SAVE_DEBOUNCE_MS);
  await flushMicrotasks();
  assert.deepEqual(saved, [['second', { note: 'fresh-draft' }]]);
  second.dispose(false);
});

test('endTerminalAction(false) backs up immediately online, flushPendingOrOwed retries owed once without offline false-success', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const coordinator = createGenUiStateCoordinator();
  const key = genUiDraftKey('h1/s1', 'owed-backup');
  const saved = [];
  let saveGate = null;
  let nextOk = false;

  const session = coordinator.open({
    key,
    initialState: {},
    status: 'waiting',
    online: true,
    save: async (state) => {
      saved.push([state, nextOk]);
      if (saveGate !== null) await saveGate.promise;
      return nextOk;
    },
  });
  session.attach();

  // Edit inside 350ms window, submit fails online -> immediate backup attempt (which also fails).
  session.editField('text', 'unsaved-1');
  session.beginTerminalAction();
  session.endTerminalAction(false);
  await flushMicrotasks();
  assert.deepEqual(saved, [[{ text: 'unsaved-1' }, false]]);
  assert.equal(coordinator.hasOwedSave(key), true);

  // Back-to-back flushPendingOrOwed while retry is in flight sends only once.
  nextOk = true;
  saveGate = deferred();
  const p1 = session.flushPendingOrOwed();
  const p2 = session.flushPendingOrOwed();
  assert.equal(saved.length, 2);
  saveGate.resolve();
  saveGate = null;
  await Promise.all([p1, p2]);
  await flushMicrotasks();
  assert.equal(coordinator.hasOwedSave(key), false);

  // Offline flushPendingOrOwed does not save and does not clear owedSave.
  session.editField('text', 'unsaved-2');
  session.setOnline(false, false);
  await session.flushPendingOrOwed();
  assert.equal(saved.length, 2);
  assert.equal(coordinator.hasOwedSave(key), true);

  // Back online flushes once.
  session.setOnline(true);
  await flushMicrotasks();
  assert.deepEqual(saved[2], [{ text: 'unsaved-2' }, true]);
  assert.equal(coordinator.hasOwedSave(key), false);

  // After successful terminal settlement, flushPendingOrOwed is a no-op.
  session.editField('text', 'final');
  session.beginTerminalAction();
  session.endTerminalAction(true);
  await session.flushPendingOrOwed();
  await flushMicrotasks();
  assert.equal(saved.length, 3);
  session.dispose(false);
});

test('late non-terminal syncRemote after host terminal status or local settlement never unlocks or reverts draft', () => {
  const coordinator = createGenUiStateCoordinator();

  // Case 1: Host sent terminal status -> late waiting/active packet cannot unlock or overwrite.
  const s1 = coordinator.open({
    key: genUiDraftKey('h1/s1', 'mono-host'),
    initialState: { answer: 'v1' },
    status: 'waiting',
    online: false,
  });
  s1.attach();
  assert.deepEqual(s1.syncRemote({ answer: 'final' }, 'submitted'), { answer: 'final' });
  assert.equal(s1.isTerminalSettled(), true);

  assert.equal(s1.syncRemote({ answer: 'stale-waiting' }, 'waiting'), null);
  assert.equal(s1.syncRemote({ answer: 'stale-active' }, 'active'), null);
  assert.equal(s1.isTerminalSettled(), true);
  assert.deepEqual(s1.currentDraft(), { answer: 'final' });
  assert.equal(s1.editField('answer', 'edited'), null);
  s1.dispose(false);

  // Case 2: Local endTerminalAction(true) -> late waiting packet cannot revert draft,
  // while an authoritative host terminal packet still updates the final state.
  const s2 = coordinator.open({
    key: genUiDraftKey('h1/s1', 'mono-local'),
    initialState: { answer: 'v1' },
    status: 'waiting',
    online: false,
  });
  s2.attach();
  s2.editField('answer', 'submitted-locally');
  s2.beginTerminalAction();
  s2.endTerminalAction(true);

  assert.equal(s2.syncRemote({ answer: 'stale-v1' }, 'waiting'), null);
  assert.equal(s2.isTerminalSettled(), true);
  assert.deepEqual(s2.currentDraft(), { answer: 'submitted-locally' });

  assert.deepEqual(s2.syncRemote({ answer: 'host-final' }, 'submitted'), { answer: 'host-final' });
  assert.equal(s2.isTerminalSettled(), true);
  assert.deepEqual(s2.currentDraft(), { answer: 'host-final' });
  s2.dispose(false);
});
