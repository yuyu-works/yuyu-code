import test from 'node:test';
import assert from 'node:assert/strict';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { load } from '../../../yuyu_kit/src/test/ets-page.mjs';

const settle = () => new Promise(resolve => setImmediate(resolve));

function phone(enabled = true, prefs = new Map()) {
  const files = [], keys = [], sent = [], visible = new Map();
  let changed, now = 0, reply = 404;
  const session = {
    state: { status: 'signedOut', reading: null }, sessionGeneration: 0,
    async request(request) {
      sent.push(request.path);
      return typeof reply === 'number' ? { status: reply, body: '{"teams":[]}' } : reply;
    },
  };
  const parts = load('state/TeamState.ets', {
    ...kit, HOSTED_TEAMS: enabled, TEAM_INSTANCES: false, accountSession: session,
    accountScopeKey: () => 'official',
    observeAccountState(fn) { changed = fn; fn(session.state); },
    systemDateTime: { TimeType: { STARTUP: 0 }, getUptime: () => now },
    AppStorage: { setOrCreate: (key, value) => visible.set(key, value) },
    loadStoredBooleanPref: (key, fallback) => prefs.get(key) ?? fallback,
    writeAppearancePref: (key, value) => prefs.set(key, value),
    deleteAppearancePref: key => prefs.delete(key),
    AppTeamFiles: class { constructor() { files.push('files'); } },
    SystemTeamSafe: class { constructor() { keys.push('safe'); } },
    TeamDesk: class {
      state() { return { servers: [], openTeam: '', answer: 'told' }; }
      async follow() {}
      async setInFront() {}
      hasHostedTeams() { return false; }
      async close() {}
    },
  });
  parts.initializeTeams('/sample');
  return {
    ...parts, prefs, sent, files, keys, visible,
    async front(at) { now = at; parts.setTeamsInFront(false); parts.setTeamsInFront(true); await settle(); },
    async login(id) {
      session.state = id ? { status: 'signedIn', reading: { account: { id } } } : { status: 'signedOut', reading: null };
      session.sessionGeneration++;
      changed?.(session.state);
      await settle();
    },
    reply(value) { reply = value; },
  };
}

test('hosted refusal costs one list and otherwise matches disabled storage and pages', async () => {
  assert.equal(kit.HOSTED_TEAMS, true);
  assert.equal(kit.TEAM_INSTANCES, false);
  const off = phone(false), on = phone();
  for (const p of [off, on]) {
    await p.front(0);
    assert.equal(p.canOpenTeamInvite(), p === on);
    assert.deepEqual(p.sent, []);
    await p.login('a');
    await p.front(1799999);
    assert.equal(p.teamDesk(), null);
    assert.deepEqual([p.files, p.keys, [...p.visible], [...p.prefs]], [[], [], [], []]);
  }
  assert.deepEqual(off.sent, []);
  assert.deepEqual(on.sent, ['/api/v1/teams']);
  assert.equal(on.canOpenTeamInvite(), true);
  on.reply(200);
  await on.front(1800000);
  assert.ok(on.teamDesk());
  assert.equal(on.visible.get(on.TEAM_STATE_KEY).hosted, true);
  on.reply(404);
  await on.front(3600000);
  assert.equal(on.teamDesk(), null);
  assert.equal(on.visible.get(on.TEAM_STATE_KEY), null);
  assert.deepEqual(on.files, ['files']);
});

test('hosted eligibility is tied to the login, including offline launches and late answers', async () => {
  const p = phone();
  await p.front(0);
  p.reply(200);
  await p.login('a');
  p.reply(503);
  await p.login('b');
  assert.equal(p.teamDesk(), null);
  await p.login('a');
  assert.ok(p.teamDesk());
  await p.login(null);
  assert.equal(p.teamDesk(), null);
  let resolve;
  p.reply(new Promise(r => { resolve = r; }));
  await p.login('b');
  await p.login(null);
  resolve({ status: 200, body: '{"teams":[]}' });
  await settle();
  assert.equal(p.teamDesk(), null);
  const again = phone(true, p.prefs);
  again.reply(500);
  await again.login('a');
  await again.front(0);
  assert.ok(again.teamDesk());
});

test('an explicit hosted invitation may use a desk without publishing team pages', async () => {
  const p = phone();
  await p.front(0);
  await p.login('a');
  await p.prepareTeamInvite();
  assert.ok(p.teamDesk());
  assert.equal(p.visible.has(p.TEAM_STATE_KEY), false);
  p.finishTeamInvite(false);
  assert.equal(p.teamDesk(), null);
  await p.prepareTeamInvite();
  p.finishTeamInvite(true);
  assert.equal(p.visible.get(p.TEAM_STATE_KEY).hosted, true);
});

test('an explicit link can arrive before first sign-in but never follows an account switch', async () => {
  const p = phone();
  const link = 'https://code.anzhiyu.com/team/invite#' + 'A'.repeat(43);
  await p.front(0);
  assert.equal(phone(false).scannedTeamInvite(link), false);
  assert.equal(p.scannedTeamInvite(link), true);
  assert.deepEqual([p.sent, p.files, p.keys], [[], [], []]);
  await p.login(null);
  await p.login('a');
  assert.ok(p.takeTeamInvite());
  assert.equal(p.scannedTeamInvite(link), true);
  await p.login('b');
  assert.equal(p.takeTeamInvite(), null);
  assert.equal(p.scannedTeamInvite(link), true);
  await p.login(null);
  assert.equal(p.takeTeamInvite(), null);
});

test('a first team list can require an update without granting access or probing again', async () => {
  const p = phone();
  p.reply({ status: 426, body: '{"error":"client_upgrade_required"}' });
  await p.front(0);
  await p.login('a');
  assert.equal(p.visible.get(p.TEAM_STATE_KEY)?.updateRequired, true);
  assert.ok(!p.visible.get(p.TEAM_STATE_KEY)?.hosted);
  await p.front(1800000);
  assert.deepEqual([p.sent, p.files, p.keys, [...p.prefs]], [['/api/v1/teams'], [], [], []]);
  await p.login(null);
  assert.equal(p.visible.get(p.TEAM_STATE_KEY), null);
});

test('a required update preserves a previously approved hosted account until the app opens again', async () => {
  const prefs = new Map([['hostedTeams.a', true]]);
  const p = phone(true, prefs);
  p.reply({ status: 426, body: '{"error":"client_upgrade_required"}' });
  await p.front(0);
  await p.login('a');
  assert.equal(p.visible.get(p.TEAM_STATE_KEY)?.hosted, true);
  assert.equal(p.visible.get(p.TEAM_STATE_KEY)?.updateRequired, true);
  await p.front(1800000);
  assert.deepEqual([p.sent, [...prefs]], [['/api/v1/teams'], [['hostedTeams.a', true]]]);
  const next = phone(true, prefs);
  next.reply(200);
  await next.front(0);
  await next.login('a');
  assert.equal(next.visible.get(next.TEAM_STATE_KEY)?.hosted, true);
  assert.ok(!next.visible.get(next.TEAM_STATE_KEY)?.updateRequired);
});
