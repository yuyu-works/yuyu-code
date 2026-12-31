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
    requestId: 'bot-approval', sessionId: 'chat', toolKind: 'read', title: 'Read file', risk: 'safe',
    options: [{ optionId: 'yes', label: 'Allow', kind: 'allow_once' }],
  };
  const forwarded = {
    id: 'request', workSessionId: 'work', workHostId: 'worker', permission,
    step: { id: 'request', kind: 'permission', permission },
  };
  const row = more => ({
    id: 'home/chat::request', hostId: 'home', sessionId: 'home/chat', askedAt: 500,
    request: openRequestFromEntry({
      id: 'request', kind: 'bot_work_request', botWorkRequest: { ...forwarded, ...more },
    }),
  });
  const seen = row({});
  assert.equal(seen.request.asks.entry.permission.requestId, 'bot-approval');
  const digest = (item, pair = 'first') => NoticeSubjects.digest(
    NoticeSubjects.content(item, 'account', id => id === 'worker' ? pair : id));
  const before = await digest(seen);
  assert.ok(before);
  assert.notEqual(await digest(seen, 'replaced'), before);
  assert.notEqual(await digest(row({ workSessionId: 'other' })), before);
  assert.notEqual(await digest(row({ permission: { ...forwarded.permission, requestId: 'next' } })), before);
});

test('a notification for the work session expires when the Bot reroutes the same question', async () => {
  const request = openRequestFromEntry({
    id: 'entry', kind: 'question',
    question: { requestId: 'ask', prompt: 'Which file?', choices: [], allowsText: true },
  });
  const job = {
    id: 'job', botId: 'bot', hostId: 'home', targetHostId: 'worker', sessionId: 'work',
    createdAt: 100, escalatedSessionId: 'chat', escalatedEntryId: 'request',
  };
  const key = change => NoticeSubjects.replyKey({
    id: 'worker/work::entry', kind: 'bot_work', hostId: 'worker', sessionId: 'worker/work', askedAt: 500,
    botId: 'bot', botHomeHostId: 'home', request,
    botWork: { id: 'job', homeHostId: 'home', targetHostId: 'worker', request: { ...job, ...change } },
  }, 'account', id => id);
  const seen = await key({});
  assert.ok(seen);
  assert.equal(await key({ updatedAt: 600 }), seen);
  assert.notEqual(await key({ escalatedSessionId: 'chat2' }), seen);
  assert.notEqual(await key({ escalatedEntryId: 'request2' }), seen);
  assert.notEqual(await key({ createdAt: 300 }), seen);
});

for (const value of [true, false, undefined]) {
  test(`session snapshots preserve cancelledByUser = ${value}`, () => {
    const wire = new LiveSessions('h1', 'Mac');
    const lastTurn = { reason: 'cancelled', endedAt: 2 };
    if (value !== undefined) lastTurn.cancelledByUser = value;
    assert.deepEqual(wire.mapSummary({ id: 's1', agentId: 'test', lastTurn }).lastTurn, lastTurn);
  });
}
