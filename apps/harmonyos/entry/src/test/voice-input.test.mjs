import assert from 'node:assert/strict';
import test from 'node:test';
import * as kit from '@yuyu/kit';
import { openApp } from './app-store.mjs';
import { firstMessageDraftId } from '../main/ets/state/ComposerDrafts.ts';
import { attachmentsReady } from '../main/ets/state/AttachmentDraft.ts';
import { BackSteps } from '../main/ets/state/BackSteps.ts';
import { prioritizeBotChats } from '../main/ets/state/BotHelpers.ts';
import { settingsRouteIndex } from '../main/ets/state/SettingsTrail.ts';
import { all, controls, load, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { voiceFailure, voiceText } from '../main/ets/yuyu/YuyuVoiceText.ts';
import { PendingActionTracker } from '../main/ets/yuyu/YuyuPendingActions.ts';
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
    interrupted: options.interrupted,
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

test('only an explicitly finished recording sends the inserted final draft, exactly once', async t => {
  const { controller, engines, changes } = setup(t);
  const sent = [];
  const send = text => sent.push([text, changes.at(-1)]);
  await controller.start();
  engines[0].result('early', true);
  controller.finish(send);
  controller.finish(send);
  assert.deepEqual(sent, []);
  engines[0].result('final', true);
  engines[0].complete();
  engines[0].complete();
  assert.deepEqual(sent, [['afinalb', ['mac/session', 'afinalb', 6]]]);

  for (const end of ['done', 'timer', 'cancel', 'failure', 'empty', 'changed', 'spontaneous']) {
    await controller.start();
    const listener = engines.at(-1);
    if (end !== 'empty') listener.result('partial', true);
    if (end === 'timer') t.mock.timers.tick(59000);
    if (end === 'done') controller.finish();
    if (end !== 'spontaneous') controller.finish(send);
    if (end === 'cancel') controller.cancel();
    if (end === 'failure') listener.failed('network');
    if (end === 'changed') controller.interrupt('locked');
    listener.complete();
  }
  assert.equal(sent.length, 1);
  assert.deepEqual(changes.slice(1).map(change => change[1]), Array(4).fill('apartialb'));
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

test('a company account change stops either engine and recovers only the original draft without sending', async t => {
  const kept = [];
  const { controller, engines, draft, calls, changes } = setup(t, {
    interrupted: (original, text, owner) => kept.push([original.target, text, owner]),
  });
  const account = kit.newSessionDraftKey('inst_a', 'alice');
  await controller.start({ ...draft });
  engines[0].result('first');
  engines[0].preview('partial');
  draft.target = 'other';
  controller.accountChanged(account);
  engines[0].complete();
  assert.deepEqual(kept, [['mac/session', 'afirstpartialb', account]]);
  assert.deepEqual(calls, ['start', 'cancel', 'shutdown']);

  await controller.start({ ...draft });
  engines[1].result('interim', true);
  engines[1].result('revised', true);
  controller.finish(() => assert.fail('never send on interruption'));
  controller.accountChanged(account);
  engines[1].result('late', true);
  engines[1].complete();
  assert.deepEqual(kept[1], ['other', 'arevisedb', account]);
  assert.deepEqual(changes, []);
  assert.equal(controller.active, false);

  await controller.start({ ...draft });
  engines[2].result('cancelled');
  controller.cancel();
  controller.accountChanged(account);
  assert.equal(kept.length, 2);
});

test('explicitly cancelling during finalization discards the result', async t => {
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

function recordingBar(t, options = {}) {
  const calls = [];
  const changes = [];
  let screenChanged;
  let callbacks;
  let session;
  const commonEventManager = {
    Support: { COMMON_EVENT_SCREEN_OFF: 'off', COMMON_EVENT_SCREEN_LOCKED: 'lock' },
    createSubscriberSync: ({ events }) => {
      assert.deepEqual(events, ['off', 'lock']);
      return 'screens';
    },
    subscribe: (_observer, changed) => {
      calls.push('subscribe');
      screenChanged = changed;
      if (options.failSubscribe) throw new Error('subscription failed');
    },
    unsubscribe: observer => {
      assert.equal(observer, 'screens');
      calls.push('unsubscribe');
      screenChanged = undefined;
    },
  };
  const system = load('state/SystemVoiceInput.ets', {
    commonEventManager,
    speechRecognizer: {
      createEngine: async () => {
        calls.push('create');
        await options.engine;
        return {
          setListener: listener => { callbacks = listener; },
          startListening(params) {
            calls.push('startListening');
            assert.equal(params.extraParams.recognitionMode, 0);
            session = params.sessionId;
            callbacks.onStart(session);
          },
          finish() { calls.push('finish'); },
          cancel(id) { assert.equal(id, session); calls.push('cancel'); },
          shutdown() { calls.push('shutdown'); },
        };
      },
    },
  });
  const security = { locked: false };
  const { VoiceRecordingBar } = load('components/VoiceRecordingBar.ets', {
    backSteps: options.backSteps ?? new BackSteps(),
    commonEventManager, VoiceInputController, createVoiceEngine: system.createVoiceEngine,
    lockDesktopPlayback() {},
    holdDesktopPlayback: () => ({ ready: Promise.resolve(), release() {} }),
    VOLCENGINE_SELECTED: 'cloud', voiceVault: options.accountVault ?? { watchAccount: () => () => {}, suspend() {}, ...options.vault },
    VolcengineVoiceInput: options.cloudEngine,
    showAppToast: message => options.toast?.(message),
    supportsVoiceInput: () => options.supported ?? true, voiceText, voiceFailure, emptySecuritySnapshot: () => security,
    HOST_FOREGROUND_KEY: 'foreground', APP_INACTIVE_PRIVACY_KEY: 'inactive', SECURITY_LOCK_STATE_KEY: 'security',
    AppStorage: { get: key => ({ foreground: true, inactive: false, security, cloud: options.cloud })[key] },
    requestMicrophone: async () => { calls.push('request'); return options.permission ?? true; },
  });
  const draft = () => ({ target: 'mac/session', text: 'ab', caret: 1 });
  const bar = Object.assign(new VoiceRecordingBar.struct(), {
    palette: {}, language: 'en', original: draft(), draft, insert: text => changes.push(text),
    getUIContext: () => ({ getHostContext: () => ({}), getPromptAction: () => ({ showToast() {} }) }),
    ...options.props,
  });
  t.after(() => bar.aboutToDisappear());
  bar.aboutToAppear();
  return {
    bar, calls, changes,
    clause: result => callbacks.onResult(session, { result, isFinal: true }),
    preview: result => callbacks.onResult(session, { result, isFinal: false }),
    completeEmpty: () => callbacks.onComplete(session),
    fail: () => callbacks.onError(session),
    lock: () => screenChanged?.(null, { event: 'lock' }),
    complete: () => {
      callbacks.onResult(session, { result: 'late', isFinal: true });
      callbacks.onComplete(session);
    },
  };
}

const settled = () => new Promise(resolve => setImmediate(resolve));

test('an account interruption before redraw saves the captured draft or warns when there is no safe destination', async t => {
  const owner = kit.newSessionDraftKey('inst_a', 'alice');
  for (const mode of ['saved', 'failed', 'desktop']) {
    const saved = [];
    const toasts = [];
    let interrupt;
    const vault = {
      watchAccount: callback => {
        interrupt = callback;
        return () => { interrupt = undefined; };
      },
    };
    const draft = () => ({ id: 'mac/session', target: 'mac/session', text: 'ab', caret: 1 });
    const keepVoice = mode === 'desktop' ? undefined : async (...args) => {
      saved.push(args);
      return mode === 'saved';
    };
    const { bar, calls, changes, preview, complete } = recordingBar(t, {
      vault, toast: message => toasts.push(message), props: { original: draft(), draft, keepAccountVoice: keepVoice },
    });
    await settled();
    preview('voice');
    interrupt(owner);
    assert.equal(interrupt, undefined);
    assert.equal(bar.phase, 'idle');
    assert.ok(calls.includes('cancel'));
    complete();
    await settled();
    assert.deepEqual(changes, []);
    assert.deepEqual(saved, mode === 'desktop' ? [] : [[owner, 'mac/session', 'ab', 'avoiceb']]);
    assert.deepEqual(toasts, mode === 'saved' ? [] : ['Voice input was interrupted, and the recognized text wasn’t kept.']);
  }
  assert.equal(voiceText('zh-CN').interrupted, '语音输入已中断，识别到的文字没有保留。');
});

function accountVoiceBar(t, scope, saves, toasts, fail = false) {
  const vault = load('state/VoiceVault.ets', { ...kit }).voiceVault;
  const account = (id, busy = false) => ({ status: 'signedIn', reading: { account: { id } }, busy });
  vault.willBind(scope, account('alice'));
  const draft = () => ({ id: 'mac/session', target: 'mac/session', text: 'ab', caret: 1 });
  const keepVoice = async (...args) => { saves.push(args); return !fail; };
  const recording = recordingBar(t, { accountVault: vault, toast: message => toasts.push(message),
    props: { original: draft(), draft, keepAccountVoice: keepVoice },
  });
  return { ...recording, vault, change: (id, busy) => vault.willBind(scope, account(id, busy)) };
}

test('background before a company change keeps final and partial speech once, without finishing a send', async t => {
  const scope = 'inst_' + 'a'.repeat(24);
  for (const reason of ['background', 'inactive', 'locked', 'cancel', 'failed', 'change first']) {
    const saved = [];
    const toasts = [];
    const { bar, calls, changes, clause, preview, complete, lock, change } = accountVoiceBar(t, scope, saved, toasts, reason === 'failed');
    await settled();
    clause('first');
    preview('partial');
    bar.controller.finish(() => assert.fail('an interruption must not send'));
    if (reason === 'change first') change('bob');
    if (reason === 'cancel') bar.cancel();
    else if (reason === 'locked') lock();
    else {
      if (reason === 'inactive') bar.inactive = true;
      else bar.foreground = false;
      bar.visibilityChanged();
    }
    assert.equal(bar.phase, 'idle');
    assert.equal(calls.filter(x => x === 'cancel').length, 1);
    bar.aboutToDisappear();
    complete();
    if (reason !== 'change first') change('alice', true);
    change('bob');
    change('carol');
    await settled();
    assert.deepEqual(changes, []);
    const expected = [kit.newSessionDraftKey(scope, 'alice'), 'mac/session', 'ab', 'afirstpartialb'];
    assert.deepEqual(saved, reason === 'cancel' ? [] : [expected], reason);
    assert.deepEqual(toasts, reason === 'failed' ? [voiceText('en').interrupted] : []);
  }
});

test('a same-account foreground check drops only the interruption it started with', async t => {
  const scope = 'inst_' + 'a'.repeat(24);
  const saved = [];
  const toasts = [];
  const { bar, preview, vault, change } = accountVoiceBar(t, scope, saved, toasts);
  const earlier = vault.afterForegroundCheck();
  await settled();
  preview('preview');
  bar.foreground = false;
  bar.visibilityChanged();
  earlier();
  const current = vault.afterForegroundCheck();
  change('alice', true);
  change('alice');
  current();
  change('bob');
  await settled();
  assert.deepEqual(saved, []);
  assert.deepEqual(toasts, []);
});

test('personal dictation goes only to the original draft even if the profile changes on resume', async t => {
  for (const background of [false, true]) {
    const saved = [];
    const toasts = [];
    const { bar, changes, preview, change, complete } = accountVoiceBar(t, '', saved, toasts);
    await settled();
    preview('partial');
    change('alice');
    assert.equal(bar.phase, 'recording');
    if (background) {
      bar.foreground = false;
      bar.visibilityChanged();
      assert.deepEqual(saved, []);
    }
    change('bob');
    complete();
    await settled();
    assert.deepEqual(saved, [[kit.newSessionDraftKey('official', 'alice'), 'mac/session', 'ab', 'apartialb']]);
    assert.deepEqual(changes, []);
    assert.deepEqual(toasts, []);
  }
});

test('the desktop receives a preview before dismissal and can stop capture before redraw', async t => {
  const actions = [];
  let stop;
  const props = {
    onReady: cancel => { stop = cancel; },
    insert: () => actions.push('preview'),
    onClose: () => actions.push('close'),
  };
  const first = recordingBar(t, { props });
  await settled();
  first.complete();
  assert.deepEqual(actions, ['preview', 'close']);
  const next = recordingBar(t, { props });
  await settled();
  stop();
  next.complete();
  assert.deepEqual(actions, ['preview', 'close', 'close']);
  assert.deepEqual(next.calls.slice(-3), ['cancel', 'shutdown', 'unsubscribe']);
});

for (const stage of ['permission', 'engine']) {
  test(`screen lock while waiting for ${stage} prevents startListening`, async t => {
    const pending = Promise.withResolvers();
    const { bar, calls, lock } = recordingBar(t, { [stage]: pending.promise });
    await settled();
    assert.equal(bar.phase, stage === 'permission' ? 'permission' : 'preparing');
    lock();
    pending.resolve(true);
    await settled();
    assert.equal(calls.includes('startListening'), false);
    assert.equal(calls[0], 'subscribe');
    assert.equal(calls.includes('shutdown'), stage === 'engine');
    bar.aboutToDisappear();
    assert.equal(calls.filter(call => call === 'unsubscribe').length, 1);
  });
}

test('screen lock releases capture before the window hides and ignores late results', async t => {
  const { bar, calls, changes, lock, complete } = recordingBar(t);
  await settled();
  assert.equal(bar.phase, 'recording');
  lock();
  assert.equal(bar.phase, 'idle');
  complete();
  bar.aboutToDisappear();
  assert.deepEqual(calls, ['subscribe', 'request', 'create', 'startListening', 'cancel', 'shutdown', 'unsubscribe']);
  assert.deepEqual(changes, []);
});

test('a failed screen subscription is removed without requesting the microphone', async t => {
  const { calls } = recordingBar(t, { failSubscribe: true });
  await settled();
  assert.deepEqual(calls, ['subscribe', 'unsubscribe']);
});

test('finish and send needs speech, a sendable composer and a still-current host', async t => {
  const sent = [];
  let connection = 1;
  const props = {
    canSendDirectly: true, onDirectSend: text => sent.push(text),
    guardSend: () => {
      const original = connection;
      return () => original === connection;
    },
  };
  for (const reconnect of [false, true]) {
    const { bar, preview, complete, changes } = recordingBar(t, { props });
    await settled();
    const button = () => all(bar, 'Button').find(b => b.accessibilityText?.[0] === 'Finish and send');
    assert.equal(button().enabled[0], false);
    preview('interim');
    bar.canSendDirectly = false;
    assert.equal(button().enabled[0], false);
    bar.canSendDirectly = true;
    assert.equal(button().enabled[0], true);
    button().onClick[0]();
    assert.equal(button().enabled[0], false);
    if (reconnect) connection++;
    complete();
    assert.deepEqual(changes, ['alateb']);
    assert.deepEqual(sent, ['alateb']);
  }
  const regular = recordingBar(t, { props });
  await settled();
  regular.preview('interim');
  controls(regular.bar).find(button => button.label === 'Done').press();
  regular.complete();
  assert.deepEqual(regular.changes, ['alateb']);
  assert.deepEqual(sent, ['alateb']);
  const previewOnly = recordingBar(t);
  await settled();
  assert.equal(all(previewOnly.bar, 'Button').length, 2);
});

test('dictation uses the primary composer action and never answers an incoming approval', async () => {
  const { ComposerBar } = load('components/ComposerBar.ets', {
    ...kit, attachmentsReady, PendingActionTracker, resolvePromptCacheSnapshot: () => ({ expiry: null }),
  });
  const sent = [];
  const refs = [{ path: 'notes.md' }];
  const composer = Object.assign(new ComposerBar.struct(), {
    session: { id: 'mac/session' }, thread: { status: 'running', entries: [], queuedMessages: [] },
    draft: { text: 'spoken', refs, switchAgentId: '' }, items: [{ record: { id: 'file' } }],
    canSend: true, online: true, supportsSteering: true, recalledText: 'old text',
    currentPrompt: () => 'spoken',
    onSend: async (...args) => { sent.push(args); return true; },
    onDeny: async () => { sent.push('deny'); return true; },
  });
  assert.equal(composer.canSendVoice(), true);
  composer.sendVoice('spoken');
  await settled();
  composer.runningSendMode = 'steer';
  composer.sendVoice('spoken');
  await settled();
  composer.items[0].confirming = true;
  composer.sendVoice('spoken');
  composer.items[0].confirming = false;
  composer.thread.entries.push({ permission: { options: [{ tone: 'danger' }] } });
  composer.sendVoice('spoken');
  await settled();
  assert.deepEqual(sent, [
    ['spoken', 'send', refs, true, false],
    ['spoken', 'now', refs, true, false],
  ]);
});

test('a command replacing recalled text survives dictation completing before redraw', async t => {
  const { SessionDetailPage } = load('pages/SessionDetailPage.ets');
  const { ComposerBar } = load('components/ComposerBar.ets');
  const store = {
    activeSessionId: 'mac/session', activeThread: { sessionId: 'mac/session' }, activeDraft: { text: 'original' },
    setDraft(_id, text) { this.activeDraft = { text }; },
    typeDraft(_id, text) { this.activeDraft = { text }; },
  };
  const page = Object.assign(Object.create(SessionDetailPage.struct.prototype), {
    store, sessionId: 'mac/session', recalledSession: 'mac/session', recalled: { id: 'm', text: '/re' },
  });
  const composer = Object.assign(Object.create(ComposerBar.struct.prototype), {
    currentSession: () => store.activeSessionId, currentPrompt: () => page.composerText(),
    recalledText: page.recalledText(), draft: store.activeDraft, caret: 3,
    onDraft: text => page.editComposer(text, false),
  });
  const draft = () => composer.voiceDraft();
  assert.equal(draft().text, '/re');
  const { bar, calls, complete } = recordingBar(t, {
    props: { original: draft(), draft, insert: text => page.editComposer(text, true) },
  });
  await settled();
  bar.controller.finish();
  composer.onDraft('/review ');
  assert.equal(composer.recalledText, '/re');
  complete();
  assert.equal(store.activeDraft.text, '/review ');
  assert.deepEqual(calls.slice(-3), ['cancel', 'shutdown', 'unsubscribe']);
});

test('a slash command selected before the composer redraws survives a late completion', async t => {
  let prompt = '/';
  const { NewSessionComposer } = load('components/NewSessionComposer.ets');
  const composer = Object.assign(new NewSessionComposer.struct(), {
    text: prompt, caret: 1, currentHost: () => 'mac', currentPrompt: () => prompt,
    onText: text => { prompt = text; },
  });
  const { bar, calls, complete } = recordingBar(t, {
    props: {
      original: composer.voiceDraft(), draft: () => composer.voiceDraft(), insert: composer.onText,
    },
  });
  await settled();
  bar.controller.finish();
  composer.onText('/review ');
  assert.equal(composer.text, '/');
  complete();
  assert.equal(prompt, '/review ');
  assert.deepEqual(calls.slice(-3), ['cancel', 'shutdown', 'unsubscribe']);
});

test('back cancels recording before the page and releases the step even on normal completion', async t => {
  const backSteps = new BackSteps();
  const page = backSteps.tick();
  let exits = 0;
  backSteps.open(() => { exits++; });
  const first = recordingBar(t, { backSteps });
  await settled();
  assert.equal(first.bar.phase, 'recording');
  assert.equal(backSteps.back(page), true);
  assert.equal(exits, 0, 'first back must keep the page open');
  assert.deepEqual(first.calls.slice(-3), ['cancel', 'shutdown', 'unsubscribe']);
  first.complete();
  assert.deepEqual(first.changes, []);
  backSteps.back(page);
  assert.equal(exits, 1);
  const next = recordingBar(t, { backSteps });
  await settled();
  next.bar.controller.finish();
  next.complete();
  assert.deepEqual(next.changes, ['alateb']);
  backSteps.back(page);
  assert.equal(exits, 2);
});

function shell() {
  return {
    useShellTabs: () => false,
    layoutMetrics: () => ({ isSplit: false, canDockSidebar: false }),
    store: { activeSessionId: 'session', newlyPairedHostId: '', pairing: {}, pairingReviews: [], frontPairingRequest: null },
    shareView: {}, editCard: null, teamStep: null, teamUnsupportedTarget: null,
  };
}

function panels(t, backSteps, name, page) {
  const { PanelCover } = load('components/BackStep.ets', { backSteps });
  const prototype = load('pages/' + name + '.ets')[name].struct.prototype;
  const current = () => prototype.coversVoiceInput.call(page);
  const panel = open(PanelCover, { current, covered: current() });
  t.after(() => panel.aboutToDisappear());
  const draw = () => {
    panel.covered = current();
    all(panel, 'Column');
  };
  draw();
  return draw;
}

for (const [name, file, overlay] of [
  ['ComposerBar', 'components', 'phone workbench'],
  ['NewSessionComposer', 'components', 'project picker'],
  ['BotChatPage', 'pages', 'chat switcher'],
]) {
  test(name + ' cancels recording under the ' + overlay + ' and rejects late words', async t => {
    const backSteps = new BackSteps();
    const app = shell();
    const draw = name === 'ComposerBar' ? panels(t, backSteps, 'Index', app) : undefined;
    const component = load(file + '/' + name + '.ets')[name].struct.prototype;
    const input = {
      currentSession: () => 'session', draft: { text: 'draft' }, caret: 1,
      currentHost: () => 'mac', currentPrompt: () => 'draft',
      chatInView: () => 'chat', firstDraft: 'draft', firstCaret: 1,
    };
    const draft = () => component.voiceDraft.call(input);
    const { calls, changes, complete } = recordingBar(t, { backSteps, props: { original: draft(), draft } });
    await settled();
    assert.equal(calls.at(-1), 'startListening');
    if (draw) {
      app.phoneWorkbenchOpen = true;
      draw();
    } else {
      const { BackStep } = load('components/BackStep.ets', { backSteps });
      const { Scrim } = load('components/Scrim.ets', { BackStep });
      if (name === 'NewSessionComposer') {
        const { NewSessionProjectSheet } = load('components/NewSessionBlocks.ets', {
          Scrim, scaledFont: size => size,
          homeNewSessionStrings: () => ({ scratchFolderOn: '', openFolderOnHost: '' }), projectStrings: () => ({}),
        });
        all(open(NewSessionProjectSheet, { projects: [], palette: {}, selectedPath: null }), 'Stack');
      } else {
        const { BotChatSwitcherSheet } = load('components/BotAVComponents.ets', {
          Scrim, prioritizeBotChats, scaledFont: size => size,
          allBotChats: () => [], archivedChatCount: () => 0, defaultBotChat: () => undefined, botV2Strings: () => ({ botChatsTitle: '' }),
        });
        all(open(BotChatSwitcherSheet, { bot: {}, palette: {}, store: { isHostConnected: () => true } }), 'Stack');
      }
    }
    const stopped = calls.slice(-3);
    complete();
    assert.deepEqual(changes, []);
    assert.deepEqual(stopped, ['cancel', 'shutdown', 'unsubscribe']);
  });
}

test('a new request blocks startup and an incoming pairing blocks completion before redraw', async t => {
  const backSteps = new BackSteps();
  const app = shell();
  panels(t, backSteps, 'Index', app);
  app.store.requestSheetOpen = true;
  const blocked = recordingBar(t, { backSteps });
  await settled();
  assert.equal(blocked.calls.includes('request'), false);
  app.store.requestSheetOpen = false;
  const { bar, calls, changes, complete } = recordingBar(t, { backSteps });
  await settled();
  bar.controller.finish();
  app.store.frontPairingRequest = {};
  complete();
  assert.deepEqual(changes, []);
  assert.deepEqual(calls.slice(-3), ['cancel', 'shutdown', 'unsubscribe']);
});

test('docked columns and back arrows do not cover capture, floating columns do', async t => {
  const backSteps = new BackSteps();
  const metrics = { isSplit: true, canDockSidebar: true };
  const app = { ...shell(), layoutMetrics: () => metrics, workbenchOpen: true, canOpenWorkbenchInSplit: () => true };
  const draw = panels(t, backSteps, 'Index', app);
  const { bar, calls } = recordingBar(t, { backSteps });
  await settled();
  const { BackArrow } = load('components/BackStep.ets', { backSteps });
  open(BackArrow, {});
  assert.equal(bar.phase, 'recording');
  metrics.canDockSidebar = false;
  draw();
  assert.deepEqual(calls.slice(-3), ['cancel', 'shutdown', 'unsubscribe']);
});

for (const [name, key] of [
  ['SessionDetailPage', 'sheetOpen'], ['SessionDetailPage', 'jobSheetOpen'], ['SessionDetailPage', 'compareDecision'],
  ['NewSessionPage', 'browsingFolders'], ['BotChatPage', 'quickDispatchOpen'],
]) {
  test(name + ' stops on ' + key + ' and ignores completion after dismissal', async t => {
    const backSteps = new BackSteps();
    const page = { previewArtifact: null, compareDecision: null };
    const draw = panels(t, backSteps, name, page);
    const { calls, changes, complete } = recordingBar(t, { backSteps });
    await settled();
    page[key] = key === 'compareDecision' ? { id: 'proposal' } : true;
    draw();
    assert.deepEqual(calls.slice(-3), ['cancel', 'shutdown', 'unsubscribe']);
    page[key] = key === 'compareDecision' ? null : false;
    draw();
    complete();
    assert.deepEqual(changes, []);
  });
}

test('a native confirmation releases capture before the dialog appears', async t => {
  const backSteps = new BackSteps();
  const { calls, changes, complete } = recordingBar(t, { backSteps });
  await settled();
  const { showAppAlert } = load('state/AppAlert.ets', { backSteps, securityLock: { lockCount: 0 } });
  const context = { showAlertDialog() { calls.push('dialog'); } };
  showAppAlert(context, { primaryButton: { action() {} }, secondaryButton: { action() {} } }, () => true, () => {});
  complete();
  assert.deepEqual(changes, []);
  assert.deepEqual(calls.slice(-4), ['cancel', 'shutdown', 'unsubscribe', 'dialog']);
});

test('cloud errors offer a fresh system recording only once without saving a preference or sending', async t => {
  const { ComposerBar } = load('components/ComposerBar.ets');
  const composer = Object.assign(Object.create(ComposerBar.struct.prototype), {
    currentSession: () => 'mac/session', currentPrompt: () => 'ab', caret: 1,
  });
  const issues = [];
  const engines = [];
  let reads = 0;
  const options = {
    cloud: true,
    vault: { load() { reads++; return { selected: true }; }, revision: 1 },
    cloudEngine: class {
      start(listener) { engines.push(listener); listener.started(); }
      finish() {}
      cancel() {}
      shutdown() {}
    },
    props: {
      onFailure: issue => issues.push(issue), onDirectSend: () => assert.fail('unexpected send'),
      guardSend: () => () => true, canSendDirectly: true,
    },
  };
  const first = recordingBar(t, options);
  await settled();
  engines[0].result('partial', true);
  first.bar.finishAndSend();
  engines[0].failed('network');
  assert.deepEqual(first.changes, ['apartialb']);
  assert.equal(issues[0].kind, 'cloud');
  const { VoiceErrorBanner } = load('components/VoiceRecordingBar.ets', {
    voiceText, voiceFailure, supportsVoiceInput: () => true,
  });
  let dismissed = false;
  let retry;
  const banner = open(VoiceErrorBanner, {
    issue: issues[0], palette: {}, language: 'en', onDismiss: () => { dismissed = true; },
    onRetry: () => {
      retry = recordingBar(t, { ...options, props: { ...options.props, original: composer.voiceDraft(true) } });
    },
  });
  assert.ok(textOn(banner).includes(voiceText('en').network));
  controls(banner).find(b => b.label === 'Use system recognition').press();
  assert.equal(dismissed, true);
  await settled();
  assert.equal(retry.calls.includes('startListening'), true);
  assert.equal(reads, 1);
  controls(retry.bar).find(b => b.label === 'Done').press();
  retry.complete();
  assert.deepEqual(retry.changes, ['alateb']);
  recordingBar(t, { ...options, props: { ...options.props, original: composer.voiceDraft() } });
  await settled();
  assert.equal(reads, 2);
  assert.equal(engines.length, 2);
});

test('failed services link to voice settings and only offer a usable fallback', async t => {
  const issues = [];
  const props = { onFailure: issue => issues.push(issue) };
  const local = recordingBar(t, { props });
  await settled();
  local.fail();
  recordingBar(t, { cloud: true, vault: { load: () => null }, props });
  assert.deepEqual(issues.map(issue => issue.kind), ['system', 'readError']);
  for (const issue of issues) {
    const { VoiceErrorBanner } = load('components/VoiceRecordingBar.ets', {
      voiceText, voiceFailure, supportsVoiceInput: () => issue.kind === 'system',
    });
    const actions = [];
    const banner = open(VoiceErrorBanner, {
      issue, palette: {}, language: 'zh-CN', onDismiss: () => actions.push('dismiss'),
      onSettings: () => actions.push('settings'),
    });
    assert.doesNotMatch(textOn(banner), /本次改用系统识别/);
    assert.ok(textOn(banner).includes(issue.kind === 'system' ? voiceText('zh').systemFailed : voiceText('zh').readError));
    controls(banner).find(b => b.label === '语音设置').press();
    assert.deepEqual(actions, ['dismiss', 'settings']);
  }
});

test('both session layouts and Bot chats open the voice subpage directly', () => {
  let page;
  const remember = props => { page = props; };
  const { Index } = load('pages/Index.ets', { SessionDetailPage: remember, BotChatPage: remember, settingsRouteIndex });
  for (const route of [{ kind: 'session' }, { kind: 'bot_chat', botId: 'bot' }, undefined]) {
    const routes = [];
    const shell = Object.assign(Object.create(Index.struct.prototype), {
      navStack: [],
      store: { activeSessionId: 'mac/session' }, palette: () => ({}), strings: () => ({}),
      topRoute: () => route, activeBotId: '', currentTab: 0, showsSplitWorkbenchToggle: () => false,
      isDark: () => false, isSwarmPanelOpen: () => false, teamInFrontId: () => '',
      settingsScroll: { clear() {} }, nextRouteId: () => 1, pushRoute: item => routes.push(item.kind),
    });
    page = undefined;
    if (route) shell.ActiveNavRoute(route);
    else shell.SplitDetailSlot();
    page.onOpenVoiceSettings();
    assert.deepEqual(routes, ['settings']);
    assert.equal(shell.settingsSubPage, 'voice');
  }
});

test('switching engines during microphone permission cancels the pending recording', async t => {
  const pending = Promise.withResolvers();
  const started = [];
  const options = {
    permission: pending.promise, cloud: true,
    vault: { load: () => ({ selected: true }), revision: 1 },
    cloudEngine: class {
      start(listener) { started.push('cloud'); listener.started(); }
      cancel() {}
      shutdown() {}
    },
  };
  const first = recordingBar(t, options);
  options.cloud = false;
  pending.resolve(true);
  await settled();
  assert.deepEqual(started, []);
  assert.equal(first.calls.includes('startListening'), false);
  first.bar.cancel();
  const second = recordingBar(t, options);
  await settled();
  assert.equal(second.calls.includes('startListening'), true);
});

test('a pairing review that appears on its own stops the recording immediately', async t => {
  const backSteps = new BackSteps();
  const app = shell();
  const draw = panels(t, backSteps, 'Index', app);
  const { calls, changes, complete } = recordingBar(t, { backSteps });
  await settled();
  app.store.pairingReviews = ['pending'];
  draw();
  assert.deepEqual(calls.slice(-3), ['cancel', 'shutdown', 'unsubscribe']);
  complete();
  assert.deepEqual(changes, []);
});

test('docked Bot details allow starting and continuing dictation', async t => {
  const backSteps = new BackSteps();
  const { BackStep } = load('components/BackStep.ets', { backSteps });
  const parts = { BackStep, scaledFont: size => size, relativeTimeText: () => '' };
  const { BotMemoryView } = load('components/BotMemoryView.ets', {
    ...parts, botV2Strings: () => ({}), resolveMemoryLayerStatus: () => ({}), isMemoryLayerExternal: () => false,
  });
  const memory = new BotMemoryView.struct();
  Object.assign(memory, {
    build: memory.MemoryReaderOverlay, store: { isHostConnected: () => false }, palette: {}, bot: {},
    readingEntry: { description: '', body: '' }, validReadingExternalUrl: () => '',
  });
  all(memory, 'BackStep');
  const first = recordingBar(t, { backSteps });
  await settled();
  assert.equal(first.bar.phase, 'recording');
  assert.equal(backSteps.back(), true);
  assert.equal(first.bar.phase, 'idle');
  assert.equal(first.calls.includes('cancel'), true);
  assert.notEqual(memory.readingEntry, null);
  assert.equal(backSteps.back(), true);
  assert.equal(memory.readingEntry, null);
  all(memory, 'BackStep');

  const second = recordingBar(t, { backSteps });
  await settled();
  assert.equal(second.bar.phase, 'recording');
  const { BotSpaceView } = load('components/BotSpaceView.ets', {
    ...parts, botV2Strings: () => ({}), emptyBotSpaceList: () => ({}), byteSizeText: () => '',
  });
  const files = new BotSpaceView.struct();
  Object.assign(files, { build: files.PreviewOverlay, store: {}, palette: {}, previewEntry: { name: 'notes.md' } });
  all(files, 'BackStep');
  assert.equal(second.bar.phase, 'recording');
  assert.equal(second.calls.includes('cancel'), false);
  assert.equal(backSteps.back(), true);
  assert.equal(files.previewEntry, null);
  assert.equal(second.bar.phase, 'recording');
  assert.equal(second.calls.includes('cancel'), false);
});

test('opening the widget picker stops dictation and rejects its late transcript', async t => {
  const backSteps = new BackSteps();
  const app = shell();
  const draw = panels(t, backSteps, 'Index', app);
  const { bar, calls, changes, complete } = recordingBar(t, { backSteps });
  await settled();
  assert.equal(bar.phase, 'recording');
  app.editCard = { name: 'Project', formId: '12' };
  draw();
  assert.deepEqual(calls.slice(-3), ['cancel', 'shutdown', 'unsubscribe']);
  complete();
  assert.deepEqual(changes, []);
});

test('recording shows elapsed time and the active engine in both languages', async t => {
  const local = recordingBar(t, { props: { language: 'zh-CN' } });
  await settled();
  assert.match(local.bar.status(), /本机识别 · 0:00/);
  local.bar.cancel();
  const options = {
    cloud: true, props: { language: 'en' },
    vault: { load: () => ({ selected: true }), revision: 1 },
    cloudEngine: class {
      start(listener) { listener.started(); }
      cancel() {}
      shutdown() {}
    },
  };
  const { bar } = recordingBar(t, options);
  await settled();
  options.cloud = false;
  bar.seconds = 9;
  assert.equal(bar.status(), 'Volcengine · 0:09');
});

test('starting and cancelling a second recording cannot discard earlier interrupted speech', async t => {
  for (const scope of ['', 'inst_' + 'a'.repeat(24)]) {
    const saved = [];
    const toasts = [];
    const { bar, preview, vault, change } = accountVoiceBar(t, scope, saved, toasts);
    await settled();
    preview('first');
    bar.foreground = false;
    bar.visibilityChanged();
    bar.aboutToDisappear();
    const finish = vault.afterForegroundCheck();
    change('alice', true);
    const next = recordingBar(t, { accountVault: vault });
    await settled();
    next.bar.cancel();
    change('bob');
    finish();
    await settled();
    assert.deepEqual(saved, [[kit.newSessionDraftKey(scope || 'official', 'alice'), 'mac/session', 'ab', 'afirstb']]);
    assert.deepEqual(toasts, []);
  }
});

test('an offline interruption cannot restore words over a later edit, clear or send', async t => {
  const { openApp } = await import('./app-store.mjs');
  for (const scope of ['', 'inst_' + 'a'.repeat(24)]) {
    for (const action of ['clear', 'replace', 'sent', 'same', 'cancel', 'repeated']) {
      const { store } = openApp(new Map());
      const vault = load('state/VoiceVault.ets', { ...kit }).voiceVault;
      const state = id => ({ status: 'signedIn', reading: { account: { id } }, busy: false });
      const owner = kit.newSessionDraftKey(scope || 'official', 'alice');
      vault.willBind(scope, state('alice'));
      const id = 'h1/s';
      const cache = store.drafts;
      cache.selectVoiceOwner(owner);
      cache.open(id);
      const messages = [];
      const draft = () => ({ id, target: id, text: cache.load(id).text, caret: 0 });
      const start = () => recordingBar(t, {
        accountVault: vault, toast: message => messages.push(message),
        props: { original: draft(), draft, keepAccountVoice: store.keepAccountVoice, voiceRevision: store.voiceRevision,
          insert: text => cache.type(id, text), editor: { caretPosition() {} } },
      });
      const first = start();
      await settled();
      first.preview('late');
      first.bar.foreground = false;
      first.bar.visibilityChanged();
      first.bar.aboutToDisappear();
      const next = start();
      await settled();
      if (action === 'cancel') next.bar.cancel();
      else if (action === 'repeated') {
        next.preview('late');
        next.bar.foreground = false;
        next.bar.visibilityChanged();
        next.bar.aboutToDisappear();
      } else {
        next.bar.controller.finish();
        next.complete();
        assert.equal(cache.load(id).text, 'late');
        if (action === 'clear') cache.type(id, '');
        if (action === 'replace') cache.type(id, 'changed');
        if (action === 'sent') cache.replace(id, { text: '', held: [] });
      }
      await cache.save(id);
      vault.willBind(scope, state('bob'));
      cache.selectVoiceOwner(kit.newSessionDraftKey(scope || 'official', 'bob'));
      await settled();
      cache.selectVoiceOwner(owner);
      assert.equal(cache.load(id).text, action === 'replace' ? 'changed' :
        ['cancel', 'same', 'repeated'].includes(action) ? 'late' : '', action);
      assert.deepEqual(messages, [], action);
    }
  }
});

test('a later profile check retires only the recordings awaiting its answer', () => {
  const vault = load('state/VoiceVault.ets', { ...kit }).voiceVault;
  const cached = { account: { id: 'alice' } };
  const publish = (reading, busy) => vault.willBind('', { status: 'signedIn', reading, busy });
  const saved = [];
  publish(cached, false);
  vault.suspend(() => saved.push('before'));
  publish(cached, true);
  publish(cached, false); // Offline.
  publish(cached, true); // The settings page starts a fresh check.
  vault.suspend(() => saved.push('during'));
  // The foreground can join the settings check without starting another request.
  const joined = vault.afterForegroundCheck();
  publish({ account: { id: 'alice' } }, false);
  joined();
  publish({ account: { id: 'bob' } }, false);
  assert.deepEqual(saved, ['during']);
});

for (const event of ['background', 'inactive', 'locked', 'disappear', 'disconnect', 'failure', 'empty', 'cancel']) {
  test('dictation retains recognized words in the session draft on ' + event, async t => {
    const { store, disk } = openApp();
    const id = 'h1/s';
    store.activeSessionId = id;
    store.drafts.open(id);
    store.setDraft(id, 'ab');
    const draft = () => ({ id, target: id, text: store.activeDraft.text, caret: 1 });
    const sent = [];
    const { bar, changes, preview, clause, complete, completeEmpty, lock, fail } = recordingBar(t, { props: {
      original: draft(), draft, keepVoice: store.keepVoice, connected: true,
      guardSend: () => () => true, canSendDirectly: true, onDirectSend: text => sent.push(text),
    } });
    await settled();
    preview('中');
    if (event !== 'empty') clause('中文');
    preview('草');
    preview('草稿');
    preview('');
    bar.finishAndSend();
    if (event === 'locked') lock();
    if (event === 'background') { bar.foreground = false; bar.visibilityChanged(); }
    if (event === 'inactive') { bar.inactive = true; bar.visibilityChanged(); }
    if (event === 'failure') fail();
    if (event === 'empty') { clause(''); completeEmpty(); }
    if (event === 'disconnect') { bar.connected = false; bar.connectionChanged(); }
    if (event === 'cancel') controls(bar).find(button => button.label === 'Cancel').press();
    if (event === 'disconnect') assert.equal(bar.phase, 'idle');
    bar.aboutToDisappear();
    complete();
    await settled();
    const expected = event === 'cancel' ? 'ab' : event === 'empty' ? 'a草稿b' : 'a中文草稿b';
    assert.equal(store.activeDraft.text, expected);
    assert.deepEqual(sent, []);
    assert.deepEqual(changes, []);
    if (event !== 'cancel') assert.equal(openApp(disk).store.draftText(id), expected);
    store.flushDraft(id);
  });
}

for (const kind of ['session', 'bot', 'new']) {
  test(kind + ' composer keeps interrupted speech in its original draft before redraw', async t => {
    const { store, disk } = openApp();
    const bot = kind === 'bot';
    const creating = kind === 'new';
    const component = bot ? 'BotChatPage' : creating ? 'NewSessionComposer' : 'ComposerBar';
    const prototype = load((bot ? 'pages/' : 'components/') + component + '.ets')[component].struct.prototype;
    let target = bot ? 'h1/bot/a' : creating ? 'h1' : 'h1/a';
    const id = bot ? store.firstDraftKey(firstMessageDraftId('h1', 'bot', 'a')) :
      creating ? store.newSessionDraftId : target;
    const other = bot ? store.firstDraftKey(firstMessageDraftId('h1', 'bot', 'b')) : creating ? id : 'h1/b';
    if (creating) store.selectNewDraftHost('h1', true, true);
    if (kind === 'session') store.drafts.open(id);
    store.setDraft(id, 'ab');
    const input = {
      currentSession: () => target, currentHost: () => target, currentPrompt: () => 'ab',
      draftOwner: id, caret: 1, chatInView: () => target,
      firstDraftId: id, firstCaret: 1, firstDraft: 'ab',
    };
    const draft = () => prototype.voiceDraft.call(input);
    const { bar, changes, preview, complete } = recordingBar(t, {
      props: { original: draft(), draft, keepVoice: store.keepVoice },
    });
    await settled();
    preview('hello');
    store.drafts.close();
    if (creating) store.selectNewDraftHost('h2', true, false);
    if (kind === 'session') store.drafts.open(other);
    store.setDraft(other, 'second');
    input.draftOwner = input.firstDraftId = other;
    target = creating ? 'h2' : other;
    complete();
    bar.aboutToDisappear();
    assert.deepEqual(changes, []);
    assert.equal(store.draftText(other), 'second');
    await settled();
    const cold = openApp(disk).store;
    if (creating) cold.selectNewDraftHost('h1', true, false);
    assert.equal(cold.draftText(id), 'ahellob');
    store.flushDraft(other);
    cold.flushDraft(id);
  });
}

test('recognizer revisions replace one another and an interruption consumes only the current recording', async t => {
  const saved = [];
  const { controller, engines, changes } = setup(t, {
    interrupted: (original, text) => saved.push([original.target, text]),
  });
  await controller.start();
  engines[0].result('hel', true);
  engines[0].result('hello', true);
  controller.interrupt('background');
  await controller.start();
  engines[0].complete();
  engines[1].preview('new');
  engines[1].result('final');
  engines[1].complete();
  engines[1].complete();
  assert.deepEqual(saved, [['mac/session', 'ahellob']]);
  assert.deepEqual(changes, [['mac/session', 'afinalb', 6]]);
});

test('closing the recording after an edit or removal cannot replace or revive the draft', async t => {
  for (const action of ['edit', 'forget']) {
    const { store } = openApp();
    const id = 'h1/s';
    store.drafts.open(id);
    store.setDraft(id, 'ab');
    const draft = () => ({ id, target: id, text: 'ab', caret: 1 });
    const { bar, preview } = recordingBar(t, { props: { original: draft(), draft, keepVoice: store.keepVoice } });
    await settled();
    preview('spoken');
    if (action === 'edit') store.setDraft(id, 'later edit');
    else await store.drafts.discardPrefix('h1/');
    bar.aboutToDisappear();
    assert.equal(store.draftText(id), action === 'edit' ? 'later edit' : '');
    store.flushDraft(id);
  }
});

test('a host switch after an empty new-session draft keeps speech even when no edit timer is pending', async t => {
  const { store, disk } = openApp();
  const id = store.newSessionDraftId;
  store.selectNewDraftHost('h1', true, true);
  const draft = () => ({ id, target: 'h1', text: '', caret: 0 });
  const { bar, preview } = recordingBar(t, { props: { original: draft(), draft, keepVoice: store.keepVoice } });
  await settled();
  preview('first words');
  store.selectNewDraftHost('h2', true, false);
  bar.aboutToDisappear();
  await settled();
  assert.equal(store.draftText(id), '');
  const cold = openApp(disk).store;
  cold.selectNewDraftHost('h1', true, false);
  assert.equal(cold.draftText(id), 'first words');
});

test('a trial keeps interrupted speech only in its own temporary draft', async t => {
  const { NewSessionPage } = load('pages/NewSessionPage.ets');
  const trial = { id: 3, text: 'ab', closed: false };
  const page = Object.assign(Object.create(NewSessionPage.struct.prototype), {
    roleDraft: { trial }, hostId: 'h1', prompt: 'ab', visible: false,
    store: { keepVoice: () => assert.fail('trial must stay out of the ordinary draft') },
  });
  const draft = () => ({ id: page.draftId(), target: 'h1', text: 'ab', caret: 1 });
  const { bar, preview } = recordingBar(t, {
    props: { original: draft(), draft, keepVoice: (original, text) => page.keepInterruptedVoice(original, text) },
  });
  await settled();
  preview('hi');
  bar.aboutToDisappear();
  assert.equal(trial.text, 'ahib');
});

test('a removed conversation cannot be recreated by an interrupted recording that began empty', async t => {
  const { store, disk } = openApp();
  const id = 'h1/s';
  const draft = () => ({ id, target: id, text: store.draftText(id), caret: 0 });
  const { bar, preview } = recordingBar(t, { props: { original: draft(), draft, keepVoice: store.keepVoice } });
  await settled();
  preview('spoken');
  store.discardSessionDraft(id);
  await settled();
  bar.aboutToDisappear();
  await settled();
  assert.equal(disk.has(id), false);
});

test('a recalled message stays editable after dictation is interrupted', async t => {
  const { store, disk } = openApp();
  const id = 'h1/s';
  store.activeSessionId = id;
  store.activeThread = { sessionId: id };
  store.drafts.open(id);
  store.setDraft(id, 'prior');
  const { ComposerBar } = load('components/ComposerBar.ets');
  const { SessionDetailPage } = load('pages/SessionDetailPage.ets');
  const page = Object.assign(Object.create(SessionDetailPage.struct.prototype), {
    store, sessionId: id, recalledSession: id, recalled: { id: 'm', text: 'again' },
  });
  const composer = Object.assign(Object.create(ComposerBar.struct.prototype), {
    currentSession: () => id, currentPrompt: () => page.composerText(), draftOwner: id,
    recalledText: 'again', draft: store.activeDraft, caret: 5,
  });
  const draft = () => composer.voiceDraft();
  const { preview, lock } = recordingBar(t, { props: { original: draft(), draft,
    keepVoice: (original, text) => page.keepInterruptedVoice(original, text) } });
  await settled();
  preview('!');
  lock();
  await settled();
  assert.equal(page.composerText(), 'again!');
  assert.equal(openApp(disk).store.draftText(id), 'again!');
});

for (const first of ['hidden', 'disappear', 'cancel', 'owner']) {
  test('the recording bar leaves once with ' + first + ' first', async t => {
    const kept = [];
    let leave;
    const { bar, preview, complete } = recordingBar(t, {
      props: { keepVoice: (_, text) => kept.push(text), onLeaveReady: stop => { leave = stop; } },
    });
    await settled();
    preview('speech');
    const visibility = all(bar, 'Row').find(row => row.onVisibleAreaChange).onVisibleAreaChange[1];
    visibility(true);
    assert.deepEqual(kept, []);
    if (first === 'cancel') controls(bar).find(button => button.label === 'Cancel').press();
    if (first === 'disappear') bar.aboutToDisappear();
    if (first === 'owner') { leave(); assert.deepEqual(kept, ['aspeechb']); }
    visibility(false);
    assert.deepEqual(kept, first === 'cancel' ? [] : ['aspeechb']);
    bar.aboutToDisappear();
    complete();
    assert.equal(kept.length, first === 'cancel' ? 0 : 1);
  });
}

test('background dictation stays with the original account across a refresh and restart', async t => {
  const { store, disk } = openApp();
  const vault = load('state/VoiceVault.ets', { ...kit }).voiceVault;
  const id = 'h1/s';
  const select = account => {
    vault.willBind('', { status: 'signedIn', reading: { account: { id: account } }, busy: false });
    store.drafts.selectVoiceOwner(vault.recordingOwner);
  };
  select('alice');
  store.drafts.open(id);
  store.setDraft(id, 'ab');
  const draft = () => ({ id, target: id, text: store.draftText(id), caret: 1 });
  const { bar, preview } = recordingBar(t, { accountVault: vault, props: {
    original: draft(), draft, keepVoice: store.keepVoice, keepAccountVoice: store.keepAccountVoice,
    voiceRevision: store.voiceRevision,
  } });
  await settled();
  preview('speech');
  bar.foreground = false;
  bar.visibilityChanged();
  await settled();
  assert.equal(store.draftText(id), 'aspeechb');
  select('bob');
  assert.equal(store.draftText(id), '');
  const cold = openApp(disk).store;
  cold.drafts.selectVoiceOwner(vault.recordingOwner);
  assert.equal(cold.draftText(id), '');
  cold.drafts.selectVoiceOwner(kit.newSessionDraftKey('official', 'alice'));
  assert.equal(cold.draftText(id), 'aspeechb');
});
