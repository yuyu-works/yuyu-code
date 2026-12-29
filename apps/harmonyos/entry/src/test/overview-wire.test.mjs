import test from 'node:test';
import assert from 'node:assert/strict';
import { LiveSessions } from '../main/ets/state/LiveSessions.ts';
import { NoticeSubjects } from '../main/ets/state/NotificationAnswers.ts';
import { openRequestFromEntry } from '../../../yuyu_kit/src/main/ets/index.ts';
import { parseClippedDetails } from '../main/ets/state/PermissionDetails.ts';
import { notificationPermissionOption } from '../main/ets/state/NotificationActions.ts';

test('auto archive metadata follows session snapshots only while present', () => {
  const wire = new LiveSessions('h1', 'Mac');
  const session = { id: 's1', agentId: 'test', createdAt: 1, updatedAt: 2 };
  const autoArchived = { at: 3, inboxItemId: 'item1' };
  assert.deepEqual(wire.mapSummary({ ...session, autoArchived }).autoArchived, autoArchived);
  assert.equal(wire.mapSummary(session).autoArchived, undefined);
});

test('a lock screen cannot approve clipped or explicitly prompted requests', () => {
  const allow = { optionId: 'yes', kind: 'allow_once' };
  const deny = { optionId: 'no', kind: 'reject_once' };
  const permission = { requestId: 'p1', risk: 'safe', options: [allow, deny], title: 'Read file', toolKind: 'read' };
  const prefs = { showDetails: true, requireAuthBeforeAllow: false };
  assert.equal(notificationPermissionOption(permission, 'allow', prefs), allow);
  assert.equal(parseClippedDetails(undefined), undefined);
  assert.deepEqual(parseClippedDetails(['content', 'locations']), ['content', 'locations']);
  for (const extra of [{ clippedDetails: ['locations'] }, { clippedDetails: parseClippedDetails(true) },
    { mustAsk: true }, { risky: true }, { risk: 'risky' }, { risk: 'destructive' }]) {
    const item = { ...permission, ...extra };
    assert.equal(notificationPermissionOption(item, 'allow', prefs), undefined);
    assert.equal(notificationPermissionOption(item, 'deny', prefs), deny);
  }
});

test('a forwarded permission is bound to its outer Bot request and its worker pairing', async () => {
  const permission = {
    requestId: 'work-approval', sessionId: 'work', toolKind: 'read', title: 'Read file', risk: 'safe',
    options: [{ optionId: 'yes', label: 'Allow', kind: 'allow_once' }],
  };
  const forwarded = {
    id: 'dispatch', workSessionId: 'work', workHostId: 'worker',
    permission: { ...permission, requestId: 'bot-approval', sessionId: 'chat' },
    step: { id: 'step', kind: 'permission', permission },
  };
  const row = more => ({
    id: 'home/chat::request', hostId: 'home', sessionId: 'home/chat', askedAt: 500,
    request: openRequestFromEntry({
      id: 'request', kind: 'bot_work_request', botWorkRequest: { ...forwarded, ...more },
    }),
  });
  const seen = row({});
  assert.equal(seen.request.asks.entry.permission.requestId, 'work-approval');
  const digest = (item, pair = 'first') => NoticeSubjects.digest(
    NoticeSubjects.content(item, 'account', id => id === 'worker' ? pair : id));
  const before = await digest(seen);
  assert.ok(before);
  assert.notEqual(await digest(seen, 'replaced'), before);
  assert.notEqual(await digest(row({ workSessionId: 'other' })), before);
  assert.notEqual(await digest(row({ permission: { ...forwarded.permission, requestId: 'next' } })), before);
});
