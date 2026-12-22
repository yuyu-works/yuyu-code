import test from 'node:test';
import assert from 'node:assert/strict';

import { openRequestFromEntry } from '../../../yuyu_kit/src/main/ets/index.ts';
import { NotificationButtons, resolveNotificationPermission } from '../main/ets/state/NotificationActions.ts';

const sessionId = 'mac-pro/sess-9';
const policy = { showDetails: true, requireAuthBeforeAllow: false };

function button(action = 'allow') {
  return {
    kind: 'notification_action', action, hostId: 'mac-pro', sessionId,
    notificationId: 1007, requestId: 'req-42',
  };
}

function waiting(requestId = 'req-42', risk = 'safe') {
  const permission = {
    requestId, risk,
    options: [
      { optionId: 'always', kind: 'allow_always', tone: 'primary' },
      { optionId: 'once', kind: 'allow_once', tone: 'primary' },
      { optionId: 'no', kind: 'reject_once', tone: 'danger' },
    ],
  };
  return { sessionId, hostId: 'mac-pro', request: { id: 'row-id', kind: 'permission', entry: { permission } } };
}

async function resolutions(link, items = [waiting()], prefs = policy) {
  const calls = [];
  const resolvePermission = async (...args) => { calls.push(args); };
  const handled = await resolveNotificationPermission(link, items, prefs, resolvePermission);
  assert.equal(handled, calls.length === 1);
  return calls;
}

test('external allow and deny links never resolve a permission, even with button extras', async () => {
  for (const action of ['allow', 'deny']) {
    const buttons = new NotificationButtons();
    const extras = buttons.register('button', button(action));
    for (const route of ['notification-action', 'session']) {
      const uri = 'com.anzhiyu.yuyucode.harmonyos://' + route +
        '?hostId=mac-pro&sessionId=mac-pro%2Fsess-9&action=' + action + '&requestId=req-42';
      const navigation = buttons.receive(uri, extras);
      assert.equal(navigation.kind, 'session');
      assert.equal(navigation.sessionId, sessionId);
      assert.deepEqual(await resolutions(navigation), []);
    }
    const valid = buttons.receive(undefined, extras);
    assert.deepEqual(await resolutions(valid), [[sessionId, 'req-42', action === 'allow' ? 'once' : 'no']]);
    assert.deepEqual(await resolutions(buttons.receive(undefined, extras)), []);
  }
});

test('only a registered notification button can resolve its exact pending request', async () => {
  for (const action of ['allow', 'deny']) {
    const buttons = new NotificationButtons();
    const extras = buttons.register('button', button(action));
    assert.deepEqual(await resolutions(new NotificationButtons().receive(undefined, extras)), []);
    for (const change of [
      { kettuRequestId: undefined }, { kettuRequestId: '' }, { kettuRequestId: 'req-43' },
      { kettuNotifAction: action === 'allow' ? 'deny' : 'allow' },
      { kettuHostId: 'another' }, { kettuSessionId: 'mac-pro/other' },
    ]) {
      assert.deepEqual(await resolutions(buttons.receive(undefined, { ...extras, ...change })), []);
    }
    const valid = buttons.receive(undefined, extras);
    assert.deepEqual(await resolutions({ ...valid, rawUri: 'yuyu://session' }), []);
    assert.deepEqual(await resolutions(valid, [waiting('other')]), []);
    assert.deepEqual(await resolutions(valid, [{ ...waiting(), sessionId: 'mac-pro/other' }]), []);
    assert.deepEqual(await resolutions(valid, [{ ...waiting(), hostId: 'another' }]), []);
    for (const requestId of [undefined, '', ' ', 'row-id']) {
      assert.deepEqual(await resolutions({ ...valid, requestId }), []);
    }
    assert.deepEqual(await resolutions(valid, [waiting('other'), waiting()]),
      [[sessionId, 'req-42', action === 'allow' ? 'once' : 'no']]);
  }
});

test('notification approval rechecks the current request and preferences', async () => {
  const buttons = new NotificationButtons();
  const valid = buttons.receive('', buttons.register('button', button()));
  assert.deepEqual(await resolutions(valid, [waiting('req-42', 'destructive')]), []);
  assert.deepEqual(await resolutions(valid, [waiting()], { ...policy, showDetails: false }), []);
  assert.deepEqual(await resolutions(valid, [waiting()], { ...policy, requireAuthBeforeAllow: true }), []);
  const persistent = waiting();
  persistent.request.entry.permission.options.splice(1, 1);
  assert.deepEqual(await resolutions(valid, [persistent]), []);
  const deny = buttons.receive('', buttons.register('deny', button('deny')));
  assert.deepEqual(await resolutions(deny, [waiting('req-42', 'destructive')]),
    [[sessionId, 'req-42', 'no']]);
});

test('a notification allows what a Bot asks in its chat, but no plan it has not shown', async () => {
  const asks = change => {
    const item = waiting();
    const permission = { ...item.request.entry.permission, ...change };
    const step = { id: 'row-id', kind: 'permission', permission };
    const entry = { id: 'row-id', kind: 'bot_work_request', botWorkRequest: { permission, step } };
    return [{ ...item, request: openRequestFromEntry(entry) }];
  };
  const buttons = new NotificationButtons();
  const press = () => buttons.receive(undefined, buttons.register('button', button()));
  assert.deepEqual(await resolutions(press(), asks({})), [[sessionId, 'req-42', 'once']]);
  assert.deepEqual(await resolutions(press(), asks({ plan: { markdown: '# Plan' } })), []);
});

test('withdrawn buttons only navigate and inline replies require a live button', async () => {
  const buttons = new NotificationButtons();
  const old = buttons.register('old', button());
  buttons.cancel(1007);
  assert.deepEqual(await resolutions(buttons.receive(undefined, old)), []);
  const extras = buttons.register('reply', button('reply'));
  const reply = buttons.receive(undefined, { ...extras, kettuReplyText: 'Use Monday morning' });
  assert.equal(reply.action, 'reply');
  assert.equal(reply.replyText, 'Use Monday morning');
  assert.equal(reply.requestId, 'req-42');
});
