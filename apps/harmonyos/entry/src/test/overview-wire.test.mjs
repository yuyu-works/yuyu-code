import test from 'node:test';
import assert from 'node:assert/strict';
import { LiveSessions } from '../main/ets/state/LiveSessions.ts';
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
  const allow = { id: 'yes', kind: 'allow_once' };
  const deny = { id: 'no', kind: 'reject_once' };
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
