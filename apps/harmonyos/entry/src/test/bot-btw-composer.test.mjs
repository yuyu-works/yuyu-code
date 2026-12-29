import assert from 'node:assert/strict';
import test from 'node:test';
import * as kit from '@yuyu/kit';
import { controls, load } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { attachmentsReady } from '../main/ets/state/AttachmentDraft.ts';
import * as input from '../main/ets/state/ComposerInput.ts';
import { PendingActionTracker } from '../main/ets/yuyu/YuyuPendingActions.ts';

const { ComposerBar } = load('components/ComposerBar.ets', {
  ...kit, ...input, ...load('theme/SessionStrings.ets'), attachmentsReady, PendingActionTracker, KeyType: { Down: 0 },
});

function composer(text) {
  const calls = [];
  const record = action => async () => { calls.push(action); return true; };
  const bar = Object.assign(new ComposerBar.struct(), {
    session: { id: 'host/bot' },
    thread: { sessionId: 'host/bot', status: 'running', entries: [], queuedMessages: [] },
    draft: { text, refs: [], switchAgentId: '' },
    sideCommand: true, online: true, canSend: true, returnToSend: true,
    strings: { language: 'en', composerSend: 'Send', composerQueue: 'Queue' },
    onSideQuestion: raw => calls.push(['side', raw]),
    onStop: record('stop'), onDeny: record('deny'), onSwitchAgentSend: record('switch'),
    onSend: record('send'), onQueue: record('queue'), shouldShowExpiredCachePop: () => false,
  });
  return { bar, calls };
}

test('a side question bypasses a pending approval and keeps unfinished uploads', async () => {
  const text = '/btw  what changed? ';
  const { bar, calls } = composer(text);
  bar.thread.status = 'awaiting_permission';
  bar.thread.entries = [{ permission: { requestId: 'r', options: [{ tone: 'danger' }] } }];
  assert.equal(bar.controls().action, 'send');
  bar.items = [{ key: 'pending' }];
  assert.equal(bar.controls().action, 'send');
  assert.equal(bar.controls().enabled, true);
  bar.primaryClick()();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls, [['side', text]]);
  assert.deepEqual(bar.items, [{ key: 'pending' }]);
});

test('Return opens a bare side command even with a staged agent switch', async () => {
  const { bar, calls } = composer('/btw');
  bar.draft.switchAgentId = 'other';
  bar.handleKeyEvent({ type: 0, keyCode: 2054 });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls, [['side', '/btw']]);
  assert.equal(bar.draft.switchAgentId, 'other');
});

test('long-press sends keep side questions out of both the queue and steering', async () => {
  const menu = composer('/btw');
  menu.bar.build = menu.bar.SendActions;
  const actions = controls(menu.bar);
  assert.deepEqual(actions.map(item => item.label), ['Send']);
  actions[0].press();
  assert.deepEqual(menu.calls, [['side', '/btw']]);
  for (const action of ['send', 'now']) {
    const { bar, calls } = composer('/btw why?');
    await bar.sendDraft(action);
    assert.deepEqual(calls, [['side', '/btw why?']]);
  }
});

test('a tap for a side question never sends after command ownership changes', async () => {
  const { bar, calls } = composer('/btw why?');
  const tap = bar.primaryClick();
  bar.sideCommand = false;
  tap();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls, []);
});

test('an agent-owned command and a longer command still use the normal route', async () => {
  for (const text of ['/btw why?', '/btw-extra']) {
    const { bar, calls } = composer(text);
    bar.sideCommand = text === '/btw-extra';
    await bar.submit();
    assert.deepEqual(calls, ['send']);
  }
});
