import test from 'node:test';
import assert from 'node:assert/strict';

import { openRequestFromEntry, parseExternalDeepLink } from '../../../yuyu_kit/src/main/ets/index.ts';
import { notificationPermissionOption } from '../main/ets/state/NotificationActions.ts';
import { NoticeSubjects, noticedRequest } from '../main/ets/state/NotificationAnswers.ts';

const sessionId = 'mac-pro/sess-9';
const policy = { showDetails: true, requireAuthBeforeAllow: false };

function waiting(requestId = 'req-42', risk = 'safe') {
  const permission = {
    requestId, risk,
    options: [
      { optionId: 'always', kind: 'allow_always', tone: 'primary' },
      { optionId: 'once', kind: 'allow_once', tone: 'primary' },
      { optionId: 'no', kind: 'reject_once', tone: 'danger' },
    ],
  };
  return { sessionId, hostId: 'mac-pro', hostOnline: true, request: { id: 'row-id', kind: 'permission', entry: { permission } } };
}

function resolveOption(subject, action, items = [waiting()], prefs = policy) {
  if (subject === null) return undefined;
  const item = noticedRequest(items, subject.sessionId, subject.requestId);
  const req = item?.request?.asks ?? item?.request;
  if (req?.kind !== 'permission') return undefined;
  const permission = req.entry?.permission;
  if (permission === undefined) return undefined;
  return notificationPermissionOption(permission, action, prefs)?.optionId;
}

test('external allow and deny links never produce a notification_action', () => {
  for (const action of ['allow', 'deny']) {
    for (const route of ['notification-action', 'session']) {
      const uri = 'com.anzhiyu.yuyucode.harmonyos://' + route +
        '?hostId=mac-pro&sessionId=mac-pro%2Fsess-9&action=' + action + '&requestId=req-42';
      const navigation = parseExternalDeepLink(uri);
      assert.deepEqual(navigation, { kind: 'overview', inbox: true, hostId: 'mac-pro', itemId: 'req-42' });
      assert.equal(navigation.action, undefined);
    }
  }
});

test('only a kept NoticeSubjects token can resolve its exact pending request, once', () => {
  let seq = 0;
  for (const action of ['allow', 'deny']) {
    const subjects = new NoticeSubjects(() => {}, () => `k-${++seq}`);
    const key = subjects.keep({ id: 1007, sessionId, requestId: 'req-42', entryId: 'e1', actions: [action] });
    // Wrong action or unknown key fails
    assert.equal(new NoticeSubjects(() => {}, () => 'x').take(key, action), null);
    assert.equal(subjects.take(key, action === 'allow' ? 'deny' : 'allow'), null);
    // Token was consumed even on wrong action
    assert.equal(subjects.take(key, action), null);

    const key2 = subjects.keep({ id: 1007, sessionId, requestId: 'req-42', entryId: 'e1', actions: [action] });
    const subject = subjects.take(key2, action);
    assert.equal(resolveOption(subject, action, [waiting('other')]), undefined);
    assert.equal(resolveOption(subject, action, [{ ...waiting(), sessionId: 'mac-pro/other' }]), undefined);
    assert.equal(resolveOption(subject, action, [waiting('other'), waiting()]), action === 'allow' ? 'once' : 'no');
    // Second take returns null
    assert.equal(subjects.take(key2, action), null);
  }
});

test('notification approval rechecks the current request and preferences', () => {
  const subjects = new NoticeSubjects(() => {}, () => 'k-1');
  const key = subjects.keep({ id: 1007, sessionId, requestId: 'req-42', entryId: 'e1', actions: ['allow'] });
  const allowSubject = subjects.take(key, 'allow');
  assert.equal(resolveOption(allowSubject, 'allow', [waiting('req-42', 'destructive')]), undefined);
  assert.equal(resolveOption(allowSubject, 'allow', [waiting()], { ...policy, showDetails: false }), undefined);
  assert.equal(resolveOption(allowSubject, 'allow', [waiting()], { ...policy, requireAuthBeforeAllow: true }), undefined);
  const persistent = waiting();
  persistent.request.entry.permission.options.splice(1, 1);
  assert.equal(resolveOption(allowSubject, 'allow', [persistent]), undefined);

  const denyKey = subjects.keep({ id: 1008, sessionId, requestId: 'req-42', entryId: 'e1', actions: ['deny'] });
  const denySubject = subjects.take(denyKey, 'deny');
  assert.equal(resolveOption(denySubject, 'deny', [waiting('req-42', 'destructive')]), 'no');
});

test('a notification allows what a Bot asks in its chat, but no plan it has not shown', () => {
  const asks = change => {
    const item = waiting();
    const permission = { ...item.request.entry.permission, ...change };
    const step = { id: 'row-id', kind: 'permission', permission };
    const entry = { id: 'row-id', kind: 'bot_work_request', botWorkRequest: { permission, step } };
    return [{ ...item, request: openRequestFromEntry(entry) }];
  };
  const subjects = new NoticeSubjects(() => {}, () => 'k-bot');
  const key = subjects.keep({ id: 1009, sessionId, requestId: 'req-42', entryId: 'e1', actions: ['allow'] });
  const subject = subjects.take(key, 'allow');
  assert.equal(resolveOption(subject, 'allow', asks({})), 'once');
  assert.equal(resolveOption(subject, 'allow', asks({ plan: { markdown: '# Plan' } })), undefined);
});

test('withdrawn notifications forget their NoticeSubjects tokens', () => {
  const subjects = new NoticeSubjects(() => {}, () => 'k-old');
  const old = subjects.keep({ id: 1007, sessionId, requestId: 'req-42', entryId: 'e1', actions: ['allow'] });
  subjects.forget(1007);
  assert.equal(subjects.take(old, 'allow'), null);
});
