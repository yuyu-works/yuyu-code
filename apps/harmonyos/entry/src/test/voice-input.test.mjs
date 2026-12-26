import assert from 'node:assert/strict';
import test from 'node:test';
import { load } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { VoiceInputController } from '../main/ets/state/VoiceInputController.ts';

function setup(t, options = {}) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
  const draft = { target: 'mac/session', text: 'ab', caret: 1 };
  const changes = [];
  const calls = [];
  const engines = [];
  const controller = new VoiceInputController({
    supported: options.supported ?? true,
    request: options.request ?? (async () => true),
    create: options.create ?? (async () => {
      const engine = {
        start(listener) {
          calls.push('start');
          engines.push(listener);
          listener.started();
        },
        finish() { calls.push('finish'); },
        cancel() { calls.push('cancel'); },
        shutdown() { calls.push('shutdown'); },
      };
      return engine;
    }),
    canCapture: options.canCapture ?? (() => true),
    draft: () => ({ ...draft }),
    insert: (text, caret) => changes.push([draft.target, text, caret]),
    changed: () => {},
  });
  t.after(() => controller.cancel());
  return { controller, calls, engines, changes, draft };
}

test('a final result edits once at the original caret and only after completion', async t => {
  const { controller, engines, draft, changes, calls } = setup(t);
  await controller.start();
  assert.equal(controller.phase, 'recording');
  t.mock.timers.tick(2100);
  assert.equal(controller.seconds, 2);
  draft.caret = 2;
  controller.finish();
  engines[0].result('hello');
  assert.deepEqual(changes, []);
  engines[0].complete();
  engines[0].complete();
  assert.deepEqual(changes, [['mac/session', 'ahellob', 6]]);
  assert.deepEqual(calls, ['start', 'finish', 'shutdown']);
  assert.equal(controller.active, false);
});

test('dictation keeps every final clause in order until completion', async t => {
  const { controller, engines, changes } = setup(t);
  await controller.start();
  engines[0].result(' 第一句。');
  t.mock.timers.tick(3000);
  engines[0].result('第二句。');
  t.mock.timers.tick(30000);
  assert.equal(controller.phase, 'recording');
  assert.deepEqual(changes, []);
  controller.finish();
  engines[0].result('最后一句。 ');
  engines[0].complete();
  assert.deepEqual(changes, [['mac/session', 'a第一句。第二句。最后一句。b', 14]]);
});

test('dictation appends without a caret and respects an explicit first position', async t => {
  const { controller, engines, changes, draft } = setup(t);
  for (const caret of [-1, 0]) {
    draft.caret = caret;
    await controller.start();
    engines.at(-1).result('字');
    engines.at(-1).complete();
  }
  assert.deepEqual(changes, [['mac/session', 'ab字', 3], ['mac/session', '字ab', 1]]);
});

test('cancel stops the engine immediately and old callbacks cannot finish a new attempt', async t => {
  const { controller, calls, engines, changes } = setup(t);
  await controller.start();
  controller.cancel();
  assert.deepEqual(calls, ['start', 'cancel', 'shutdown']);
  await controller.start();
  engines[0].result('late');
  engines[0].complete();
  engines[0].failed();
  assert.equal(controller.phase, 'recording');
  engines[1].complete();
  assert.deepEqual(changes, []);
});

test('leaving, backgrounding or locking during finalization discards the result', async t => {
  const { controller, engines, changes, calls } = setup(t);
  await controller.start();
  controller.finish();
  engines[0].result('late');
  controller.cancel();
  engines[0].complete();
  assert.deepEqual(changes, []);
  assert.deepEqual(calls, ['start', 'finish', 'cancel', 'shutdown']);
});

test('a different session, host, or changed draft cannot receive pending words', async t => {
  const { controller, engines, changes, draft } = setup(t);
  for (const next of [{ target: 'mac/other' }, { target: 'pc/other' }, { text: 'edited' }]) {
    await controller.start();
    const listener = engines.at(-1);
    listener.result('late');
    Object.assign(draft, next);
    listener.complete();
    assert.deepEqual(changes, []);
    assert.equal(controller.active, false);
  }
});

test('a denied microphone leaves the text field editable without starting the engine', async t => {
  const { controller, calls, changes } = setup(t, { request: async () => false });
  await controller.start();
  assert.equal(controller.active, false);
  assert.equal(controller.phase, 'denied');
  assert.deepEqual(calls, []);
  assert.deepEqual(changes, []);
});

test('no microphone or permission prompt on an unsupported device', async t => {
  const { controller, calls } = setup(t, { supported: false, request: () => assert.fail() });
  assert.equal(controller.showMicrophone, false);
  await controller.start();
  assert.equal(controller.active, false);
  assert.deepEqual(calls, []);
});

test('permission granted after leaving cannot start capture', async t => {
  const pending = Promise.withResolvers();
  const { controller, calls } = setup(t, { request: () => pending.promise });
  const start = controller.start();
  controller.cancel();
  pending.resolve(true);
  await start;
  assert.deepEqual(calls, []);
});

test('an engine created after cancellation is released without listening', async t => {
  const pending = Promise.withResolvers();
  const { controller, calls } = setup(t, { create: () => pending.promise });
  const start = controller.start();
  await Promise.resolve();
  controller.cancel();
  pending.resolve({ start: () => calls.push('start'), shutdown: () => calls.push('shutdown') });
  await start;
  assert.deepEqual(calls, ['shutdown']);
});

test('a stuck finish times out and a later completion has no effect', async t => {
  const { controller, engines, changes, calls } = setup(t);
  await controller.start();
  controller.finish();
  t.mock.timers.tick(12000);
  assert.equal(controller.active, false);
  engines[0].result('late');
  engines[0].complete();
  assert.deepEqual(changes, []);
  assert.deepEqual(calls, ['start', 'finish', 'cancel', 'shutdown']);
});

test('background, hidden screen and app lock each stop listening immediately', async t => {
  const { controller, engines, calls, changes } = setup(t);
  for (const event of ['background', 'inactive', 'locked']) {
    await controller.start();
    controller.interrupt(event);
    assert.equal(controller.active, false);
    assert.deepEqual(calls.splice(0), ['start', 'cancel', 'shutdown']);
    engines.at(-1).result('late');
    engines.at(-1).complete();
    assert.deepEqual(changes, []);
  }
});

test('a permission dialog can temporarily take focus without dismissing denial', async t => {
  const pending = Promise.withResolvers();
  const { controller } = setup(t, { request: () => pending.promise });
  const start = controller.start();
  controller.interrupt('inactive');
  pending.resolve(false);
  await start;
  assert.equal(controller.phase, 'denied');
});

test('a grant cannot start capture while a system window still covers the app', async t => {
  let covered = false;
  const { controller, calls } = setup(t, {
    canCapture: () => !covered,
    request: async () => {
      covered = true;
      controller.interrupt('inactive');
      return true;
    },
  });
  await controller.start();
  assert.deepEqual(calls, []);
  assert.equal(controller.active, false);
});

test('a lock visible to the app before the completion callback blocks insertion', async t => {
  let locked = false;
  const { controller, engines, changes } = setup(t, { canCapture: () => !locked });
  await controller.start();
  engines[0].result('late');
  locked = true;
  engines[0].complete();
  assert.deepEqual(changes, []);
});

test('automatic finish and recognition errors both release the engine', async t => {
  const { controller, calls, engines, changes } = setup(t);
  await controller.start();
  t.mock.timers.tick(59000);
  assert.deepEqual(calls, ['start', 'finish']);
  engines[0].failed();
  assert.equal(controller.phase, 'failed');
  assert.deepEqual(calls, ['start', 'finish', 'cancel', 'shutdown']);
  engines[0].complete();
  assert.deepEqual(changes, []);
});

test('offline system capture allows long dictation beyond the 59-second timer', async () => {
  let engineOptions;
  let startOptions;
  const system = load('state/SystemVoiceInput.ets', {
    commonEventManager: { Support: {}, createSubscriberSync() {}, subscribe() {} },
    speechRecognizer: {
      createEngine: async options => {
        engineOptions = options;
        return { setListener() {}, startListening(params) { startOptions = params; } };
      },
    },
  });
  const engine = await system.createVoiceEngine();
  engine.start({});
  assert.deepEqual(engineOptions, { language: 'zh-CN', online: 1, extraParams: { recognizerMode: 'long' } });
  assert.equal(startOptions.extraParams.maxAudioDuration, 60000);
});

test('system capture is offline and a screen lock releases it even before the window hides', async t => {
  let screenChanged;
  let events;
  let callbacks;
  let session;
  const stopped = [];
  const system = load('state/SystemVoiceInput.ets', {
    commonEventManager: {
      Support: { COMMON_EVENT_SCREEN_OFF: 'off', COMMON_EVENT_SCREEN_LOCKED: 'lock' },
      createSubscriberSync: info => { events = info.events; return 'screens'; },
      subscribe: (_observer, changed) => { screenChanged = changed; },
      unsubscribe: observer => { stopped.push(observer); },
    },
    speechRecognizer: {
      createEngine: async () => {
        return {
          setListener: listener => { callbacks = listener; },
          startListening(params) {
            assert.equal(params.extraParams.recognitionMode, 0);
            session = params.sessionId;
            callbacks.onStart(session);
          },
          cancel: id => { stopped.push(id); },
          shutdown: () => { stopped.push('shutdown'); },
        };
      },
    },
  });
  const { controller, changes } = setup(t, { create: system.createVoiceEngine });
  await controller.start();
  assert.equal(controller.phase, 'recording');
  assert.deepEqual(events, ['off', 'lock']);
  screenChanged(null, { event: 'lock' });
  assert.equal(controller.active, false);
  assert.deepEqual(stopped, [session, 'screens', 'shutdown']);
  callbacks.onResult(session, { result: 'late', isFinal: true });
  callbacks.onComplete(session);
  assert.deepEqual(changes, []);
});
