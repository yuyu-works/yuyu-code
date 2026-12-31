// How a team and its projects come to new keys once somebody or a device is out, and what a phone does for that.

import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import {
  currentCryptoPrimitives, encodeHex, parseTeamCommit, setCryptoPrimitives, teamScopeKeys,
} from '../main/ets/index.ts';
import { MINUTE, reply } from './company-server.mjs';
import { base64Of, bytesOf, hexOf, idBytes, idText } from './team-ids.mjs';
import { newcomer, obstacleOf, Phone } from './team-phone.mjs';
import { ADMIN, fields, newDevice, paymentsTeam, person } from './team-world.mjs';

/** 陈默 has a phone in 林晓's team. 何佳 is an admin of it who set up one more project, and is to go. */
async function setting(options) {
  const team = await paymentsTeam(options);
  const { world, chen, chenComputer, settlement } = team;
  const he = person('何佳');
  const heComputer = await world.join(he, { role: ADMIN });
  await world.grant(settlement, he);
  const ledger = await world.addProject('对账', { lead: heComputer });
  await world.grant(ledger, chen);
  const own = await world.addDevice(chen, chenComputer);
  const phone = new Phone(world, chen);
  await phone.holds(own);
  await phone.look();
  assert.deepEqual([triesOf(world), phone.pauses], [0, {}]);
  return { ...team, he, heComputer, ledger, own, phone, before: lengthsOf(team, ledger) };
}

/** How many commits the records have: of the team, 结算服务, 对账 and 收银台. */
function lengthsOf({ world, settlement, checkout }, ledger) {
  return [world.team, settlement, ledger, checkout].map(({ rows }) => rows.length);
}

/** How many commits came to each of them since the phone was set up. */
const added = (team) => lengthsOf(team, team.ledger).map((length, i) => length - team.before[i]);

/** How often somebody wanted a commit on a record. */
const triesOf = ({ seen }) => seen.filter(({ method, path }) => method === 'POST' && path.endsWith('/chain')).length;

/** The last commit of a record, as far as it is about who is out. */
function lastOf({ rows }) {
  const { anchors, events, ops, signer } = parseTeamCommit(bytesOf(rows.at(-1).body));
  return {
    by: idText(signer), reasons: events.length, projects: anchors.map(({ project }) => idText(project)),
    ops: ops.map(({ code, reason, target }) => [code, ...(target === undefined ? [] : [idText(target), reason])]),
  };
}

const isRecipient = ({ state }, { id }) => state.recipients.map(encodeHex).includes(hexOf(id));

/** Whether the phone has the newest key of everything there is. */
async function hasAllKeys({ phone, world }) {
  const { keys } = await phone.saved();
  return [world.team, ...world.projects.values()].every(({ project = '', state }) =>
    teamScopeKeys(keys, project).keys.has(state.epoch));
}

/** Whether nothing waits for a new key, neither on the server nor on what the phone shows. */
const isSettled = ({ phone, world }) => world.rekeys.length === 0 && phone.content.updatingSince === 0 &&
  phone.content.keyState === 'open' && phone.content.projects.every(({ keyState, updatingSince }) =>
  keyState === 'open' && updatingSince === 0);

for (const [reason, inTeam, inProject] of [
  ['member_removed', 1, 2], ['member_suspended', 2, 2], ['account_disabled', 3, 3], ['account_erased', 4, 4],
]) {
  test(`whoever is out gets none of the new keys (${reason})`, async () => {
    const team = await setting();
    const { world, phone, he, heComputer, own, settlement, ledger } = team;
    world.changes.expel(he, reason);
    await phone.look();
    assert.deepEqual([added(team), triesOf(world)], [[1, 1, 1, 0], 3]);
    // The record of the team names the one project that somebody who is out has signed something in.
    assert.deepEqual(lastOf(world.team), {
      by: own.id, reasons: 1, projects: [ledger.project],
      ops: [[3, he.id, inTeam], [7, heComputer.id, 2], [8]],
    });
    for (const project of [settlement, ledger]) {
      // The server waits for a key without the person, and for one without their device.
      assert.deepEqual(lastOf(project), {
        by: own.id, reasons: 2, projects: [], ops: [[23, he.id, inProject], [27]],
      });
      assert.equal(isRecipient(project, heComputer), false);
    }
    assert.deepEqual([isSettled(team), await hasAllKeys(team), phone.pauses, world.alarms], [true, true, {}, []]);
    assert.equal(phone.content.people.some(({ accountId }) => accountId === he.id), false);
    // There is nothing left to do.
    await phone.look();
    assert.equal(triesOf(world), 3);
  });
}

test('a device that is out gets none of the new keys', async () => {
  const team = await setting();
  const { world, phone, he, heComputer, own, settlement, ledger } = team;
  const lost = await world.addDevice(he, heComputer);
  // The keys that the projects have now were made for it too.
  await world.refresh(settlement);
  await world.refresh(ledger);
  await phone.look();
  team.before = lengthsOf(team, ledger);
  world.changes.shutOut(lost);
  await phone.look();
  assert.deepEqual([added(team), triesOf(world)], [[1, 1, 1, 0], 3]);
  assert.deepEqual(lastOf(world.team), { by: own.id, reasons: 1, projects: [], ops: [[7, lost.id, 1], [8]] });
  // Only then does the server know that the projects need new keys as well.
  for (const project of [settlement, ledger]) {
    assert.deepEqual(lastOf(project), { by: own.id, reasons: 1, projects: [], ops: [[27]] });
    assert.deepEqual([isRecipient(project, lost), isRecipient(project, heComputer)], [false, true]);
  }
  assert.deepEqual([isSettled(team), await hasAllKeys(team)], [true, true]);
});

test('this phone sees to another device of its own account as well', async () => {
  const team = await setting();
  const { world, phone, chen, chenComputer, own } = team;
  const lost = await world.addDevice(chen, chenComputer);
  world.changes.shutOut(lost);
  await phone.look();
  assert.deepEqual(lastOf(world.team), { by: own.id, reasons: 1, projects: [], ops: [[7, lost.id, 1], [8]] });
  assert.equal(isSettled(team), true);
});

test('a device that the record has out already only leaves a new key to be made', async () => {
  const team = await setting();
  const { world, phone, he, heComputer, ledger, own } = team;
  const lost = await world.addDevice(he, heComputer);
  await world.publish(ledger, 1, ledger.project, fields('对账', '每月一次。'), lost);
  await world.revoke(lost);
  await phone.look();
  world.changes.due('device_revoked', { who: he, device: lost });
  // The project that it has signed something in is only named where a device goes.
  assert.deepEqual(world.changes.anchorsOf([lost.id]).map(({ projectId }) => projectId), [ledger.project]);
  await phone.look();
  assert.deepEqual(lastOf(world.team), { by: own.id, reasons: 1, projects: [], ops: [[8]] });
  assert.deepEqual([isSettled(team), phone.pauses], [true, {}]);
});

test('whoever the record does not have in only leaves a new key to be made', async () => {
  const team = await setting();
  const { world, phone, he, heComputer, tang, settlement } = team;
  // A device that went before its owner does not go again.
  await world.revoke(await world.addDevice(he, heComputer));
  await phone.look();
  world.changes.due('member_removed', { who: tang });
  world.changes.due('project_member_removed', { project: settlement, who: tang });
  await phone.look();
  assert.deepEqual([lastOf(world.team).ops, lastOf(settlement).ops], [[[8]], [[27]]]);
  world.changes.expel(he);
  await phone.look();
  assert.deepEqual(lastOf(world.team).ops, [[3, he.id, 1], [7, heComputer.id, 2], [8]]);
  assert.deepEqual([isSettled(team), phone.pauses, world.alarms], [true, {}, []]);
});

for (const [reason, isForProject] of [
  ['wrap_limit', false], ['restore', false], ['wrap_limit', true], ['company_key_rotated', true],
]) {
  test(`another key is made when nobody is out (${reason} of ${isForProject ? 'a project' : 'the team'})`, async () => {
    const team = await setting();
    const { world, phone, own, settlement, chenComputer } = team;
    const device = reason === 'company_key_rotated' ? { id: randomUUID() } : chenComputer;
    world.changes.due(reason, { project: isForProject ? settlement : undefined, device });
    phone.meanwhile = async () => {
      assert.deepEqual(phone.content.devices.map(({ standing }) => standing), ['active', 'active']);
    };
    await phone.look();
    assert.deepEqual(added(team), isForProject ? [0, 1, 0, 0] : [1, 0, 0, 0]);
    assert.deepEqual(lastOf(isForProject ? settlement : world.team),
      { by: own.id, reasons: 1, projects: [], ops: [[isForProject ? 27 : 8]] });
    assert.deepEqual([isSettled(team), await hasAllKeys(team)], [true, true]);
  });
}

test('a project gets one new key for all there is, and a commit names no more than fits', async () => {
  const team = await setting();
  const { world, phone, he, tang, settlement } = team;
  await world.join(tang);
  await world.grant(settlement, tang);
  await phone.look();
  team.before = lengthsOf(team, team.ledger);
  world.changes.expel(he);
  world.changes.expel(tang);
  for (let i = 0; i < 70; i++) world.changes.due('wrap_limit', { project: settlement });
  await phone.look();
  assert.deepEqual([added(team), triesOf(world)], [[2, 1, 1, 0], 4]);
  const { ops, reasons } = lastOf(settlement);
  assert.deepEqual([ops, reasons], [[[23, he.id, 2], [23, tang.id, 2], [27]], 62]);
  assert.deepEqual([isSettled(team), phone.pauses], [true, {}]);
});

test('somebody who is out for two reasons goes once', async () => {
  const team = await setting();
  const { world, phone, he, settlement } = team;
  world.changes.expel(he, 'member_suspended');
  world.changes.expel(he, 'account_erased');
  await phone.look();
  assert.deepEqual([added(team), lastOf(settlement).ops], [[1, 1, 1, 0], [[23, he.id, 2], [27]]]);
  assert.deepEqual([isSettled(team), phone.pauses], [true, {}]);
});

/** Puts a recovery key on the record of a project, which somebody who leads it keeps. */
async function addBackup(world, project, who, device) {
  const { id, kem, sign } = await newDevice(who);
  await world.commit(project, device, [fields(24, sign, kem, idBytes(who.id))], {
    rotate: ({ devices }) => {
      devices.set(hexOf(id), { id: idBytes(id), sign, kem, kind: 4, account: hexOf(who.id), revoked: false, added: 0 });
    },
  });
  return { id };
}

test('the recovery key of a project goes with whoever keeps it', async () => {
  const team = await setting();
  const { world, phone, he, heComputer, own, ledger } = team;
  const old = await addBackup(world, ledger, he, heComputer);
  await world.commit(ledger, heComputer, [fields(25, idBytes(old.id))], {
    rotate: ({ devices }) => { devices.get(hexOf(old.id)).revoked = true; },
  });
  const backup = await addBackup(world, ledger, he, heComputer);
  await phone.look();
  world.changes.expel(he);
  await phone.look();
  const { by, ops } = lastOf(ledger);
  assert.deepEqual([by, ops], [own.id, [[23, he.id, 2], [25, backup.id, undefined], [27]]]);
  assert.deepEqual([isSettled(team), phone.pauses], [true, {}]);
});

test('somebody taken out of one project stays in the team, and in the others', async () => {
  const team = await setting();
  const { world, phone, chen, chenComputer, he, heComputer, settlement, ledger } = team;
  const backup = await addBackup(world, settlement, chen, chenComputer);
  await phone.look();
  team.before = lengthsOf(team, ledger);
  world.changes.expelFrom(settlement, he);
  await phone.look();
  assert.deepEqual([added(team), lastOf(settlement).ops], [[0, 1, 0, 0], [[23, he.id, 1], [27]]]);
  assert.deepEqual([isRecipient(settlement, heComputer), isRecipient(ledger, heComputer)], [false, true]);
  // The recovery key is kept by somebody who stays.
  assert.deepEqual([isRecipient(settlement, backup), isSettled(team)], [true, true]);
});

for (const [chance, seconds] of [[0, 8], [0.5, 14], [1, 20]]) {
  test(`computers have ${seconds} seconds to go first when the phone draws ${chance}`, async () => {
    const team = await setting();
    const { world, phone, he } = team;
    phone.chance = chance;
    phone.waited.length = 0;
    phone.meanwhile = async () => {
      assert.deepEqual([triesOf(world), phone.content.updatingSince > 0], [0, true]);
    };
    world.changes.expel(he);
    await phone.look();
    assert.deepEqual([phone.waited, triesOf(world)], [[seconds * 1000], 3]);
  });
}

test('a computer that was faster is enough', async () => {
  const team = await setting();
  const { world, phone, chen, chenComputer, he } = team;
  const computer = new Phone(world, chen);
  await computer.holds(chenComputer);
  phone.meanwhile = () => computer.look();
  world.changes.expel(he);
  await phone.look();
  assert.deepEqual([added(team), lastOf(world.team).by, triesOf(world)], [[1, 1, 1, 0], chenComputer.id, 3]);
  // What it made is here already.
  assert.deepEqual([isSettled(team), await hasAllKeys(team)], [true, true]);
});

for (const [what, leave] of [
  ['this phone does not know what it is for', ({ world, he }) => {
    world.changes.due('something_new');
    for (const reason of ['company_key_rotated', 'device_revoked', 'member_removed']) world.changes.due(reason);
    world.changes.due('project_member_removed', { who: he });
  }],
  ['this account is out', ({ world, chen }) => world.changes.due('member_removed', { who: chen })],
  ['this phone is out', ({ world, chen, own }) => world.changes.due('device_revoked', { who: chen, device: own })],
  ['is for a project that this account is not in', async ({ world, lin }) => {
    const theirs = await world.addProject('会员');
    world.changes.due('wrap_limit', { project: theirs });
    // The server tells the owner of all, and nobody else.
    assert.equal(JSON.parse(world.changes.list(lin).body).tasks.length, 1);
    return true;
  }],
  ['nothing may be written for now', ({ world }) => {
    world.changes.due('wrap_limit');
    world.isRestoring = true;
  }],
]) {
  test(`a key is left to others when ${what}`, async () => {
    const team = await setting();
    const { world, phone, settlement } = team;
    phone.waited.length = 0;
    // The projects come after the team.
    if (await leave(team) !== true) world.changes.due('wrap_limit', { project: settlement });
    await phone.look();
    assert.deepEqual([added(team), triesOf(world), phone.waited], [[0, 0, 0, 0], 0, []]);
    assert.deepEqual([phone.pauses, world.alarms], [{}, []]);
  });
}

test('without a look at the team right before nothing is signed', async () => {
  const team = await setting();
  const { world, phone } = team;
  world.changes.due('wrap_limit');
  phone.meanwhile = async () => {
    world.answer = async ({ path }) => (path.endsWith('/requests') ? reply(502, '<html>Bad gateway</html>') : null);
  };
  world.seen.length = 0;
  await phone.look();
  assert.deepEqual([added(team), triesOf(world), phone.waited.at(-1), phone.pauses], [[0, 0, 0, 0], 0, 14_000, {}]);
  // The refresh, the look before the key, and the one after it.
  assert.equal(world.seen.filter(({ path }) => path === '/api/v1/teams').length, 3);
});

test('nobody signs that they are out themselves, and what is left to do elsewhere is done', async () => {
  const team = await setting();
  const { world, phone, chen, settlement, ledger } = team;
  world.changes.due('project_member_removed', { project: settlement, who: chen });
  world.changes.due('wrap_limit', { project: settlement });
  world.changes.due('wrap_limit', { project: ledger });
  await phone.look();
  assert.deepEqual([added(team), phone.pauses, world.alarms], [[0, 0, 1, 0], {}, []]);
});

for (const isNew of [false, true]) {
  test(`a project that is paused ${isNew ? 'only now' : 'already'} holds nothing else up`, async () => {
    const team = await setting();
    const { world, phone, settlement, ledger, checkout } = team;
    const breakIt = async () => {
      if (settlement.rows.length > team.before[1]) return;
      await world.refresh(settlement);
      settlement.rows.at(-1).signature = settlement.rows[0].signature;
    };
    if (isNew) phone.meanwhile = breakIt;
    else await breakIt();
    for (const project of [settlement, ledger, checkout]) world.changes.due('wrap_limit', { project });
    await phone.look();
    assert.deepEqual([added(team), triesOf(world)], [[0, 1, 1, 1], 2]);
    assert.deepEqual(phone.pauses, { 'P-1': 'invalid_signature' });
  });
}

test('a team that is paused meanwhile gets no keys for its projects either', async () => {
  const team = await setting();
  const { world, phone, settlement } = team;
  phone.meanwhile = async () => {
    phone.meanwhile = async () => {};
    await world.commit(world.team, world.computer, [], { rotate: () => {} });
    world.team.rows.at(-1).signature = world.team.rows[0].signature;
  };
  world.changes.due('wrap_limit', { project: settlement });
  await phone.look();
  assert.deepEqual([triesOf(world), phone.waited.at(-1), phone.pauses], [0, 14_000, { team: 'invalid_signature' }]);
  phone.waited.length = 0;
  await phone.look();
  assert.deepEqual([triesOf(world), phone.waited], [0, []]);
});

test('a phone that is not in the team makes no keys', async () => {
  const team = await setting();
  const { world, lin } = team;
  const phone = new Phone(world, lin);
  world.changes.due('wrap_limit');
  await phone.look();
  assert.deepEqual([added(team), triesOf(world), phone.team.approval, phone.waited], [[0, 0, 0, 0], 0, 'none', []]);
});

for (const [who, ask] of [
  ['the owner', ({ world, lin }) => world.changes.due('member_removed', { who: lin })],
  ['a device of the owner', ({ world, lin }) =>
    world.changes.due('device_revoked', { who: lin, device: world.computer })],
  ['the recovery key', ({ world }) => {
    const { id } = [...world.team.state.devices.values()].find(({ kind }) => kind === 3);
    world.changes.due('device_revoked', { device: { id: idText(id) } });
  }],
]) {
  test(`no server can have ${who} taken out`, async () => {
    const team = await setting();
    const { world, phone } = team;
    ask(team);
    await phone.look();
    const { seq } = world.team.state.head;
    assert.deepEqual([added(team), triesOf(world), phone.pauses], [[0, 0, 0, 0], 0, { team: 'commit_forbidden' }]);
    assert.deepEqual(world.alarms, [['commit_forbidden', '', seq]]);
    // It is told once, and nothing more is tried.
    phone.waited.length = 0;
    await phone.look();
    assert.deepEqual([triesOf(world), world.alarms.length, phone.waited], [0, 1, []]);
  });
}

for (const [what, headOf] of [
  ['another hash', ({ rows, state }) => ({ seq: state.head.seq, hash: rows[0].hash })],
  ['an older commit', ({ rows }) => ({ seq: rows.length - 2, hash: rows.at(-2).hash })],
]) {
  test(`the team is paused when the server names a project by ${what}`, async () => {
    const team = await setting();
    const { world, phone, he, ledger } = team;
    world.changes.anchorsOf = () => [{ projectId: ledger.project, ...headOf(ledger) }];
    world.changes.expel(he);
    await phone.look();
    assert.deepEqual([added(team), triesOf(world), phone.pauses], [[0, 0, 0, 0], 0, { team: 'chain_conflict' }]);
    assert.equal(world.alarms.length, 1);
  });
}

test('a project may be further on than the phone has seen', async () => {
  const team = await setting();
  const { world, phone, he, heComputer, ledger } = team;
  phone.meanwhile = async () => {
    phone.meanwhile = async () => {};
    await world.publish(ledger, 1, ledger.project, fields('对账', '每月一次。'), heComputer);
  };
  world.changes.expel(he);
  await phone.look();
  assert.deepEqual([added(team), isSettled(team), phone.pauses], [[1, 1, 2, 0], true, {}]);
  assert.deepEqual(lastOf(world.team).projects, [ledger.project]);
});

test('a project that this account is not in is named as well', async () => {
  const team = await setting();
  const { world, phone, he, heComputer, ledger } = team;
  const theirs = await world.addProject('会员', { lead: heComputer });
  world.changes.expel(he);
  await phone.look();
  assert.deepEqual(new Set(lastOf(world.team).projects), new Set([ledger.project, theirs.project]));
  // Its new key is left to somebody who is in there.
  assert.deepEqual([added(team), new Set(world.rekeys.map(({ projectId }) => projectId)), phone.pauses],
    [[1, 1, 1, 0], new Set([theirs.project]), {}]);
});

test('a new key is nowhere but where keys are kept', async () => {
  const team = await setting();
  const { world, phone } = team;
  const made = [];
  const base = currentCryptoPrimitives();
  setCryptoPrimitives(Object.assign(Object.create(base), {
    randomBytes(count) {
      const bytes = base.randomBytes(count);
      made.push({ bytes, was: encodeHex(bytes) });
      return bytes;
    },
  }));
  try {
    world.changes.due('wrap_limit');
    await phone.look();
  } finally {
    setCryptoPrimitives(base);
  }
  const key = teamScopeKeys((await phone.saved()).keys, '').keys.get(world.team.state.epoch);
  assert.deepEqual(made.filter(({ was }) => was === encodeHex(key.bytes())).map(({ bytes }) => encodeHex(bytes)),
    ['00'.repeat(32)]);
});

test('a change at the same time is tried again, and not for ever', async () => {
  const team = await setting();
  const { world, phone } = team;
  let left = 1;
  world.answer = async ({ method, path }) =>
    (method === 'POST' && path.endsWith('/chain') && left-- > 0 ? reply(409, { error: 'chain_conflict' }) : null);
  world.changes.due('wrap_limit');
  await phone.look();
  assert.deepEqual([added(team), triesOf(world), isSettled(team)], [[1, 0, 0, 0], 2, true]);
  left = Infinity;
  world.changes.due('wrap_limit');
  await phone.look();
  assert.deepEqual([added(team), triesOf(world)], [[1, 0, 0, 0], 14]);
});

for (const [status, error] of [
  [403, 'commit_forbidden'], [400, 'invalid_request'], [404, 'not_found'], [409, 'rekey_pending'],
]) {
  test(`a key that the server does not take from here is left to others for ten minutes (${error})`, async () => {
    const team = await setting();
    const { world, phone, settlement, ledger } = team;
    world.answer = async ({ method, path }) =>
      (method === 'POST' && path.endsWith(`${settlement.project}/chain`) ? reply(status, { error }) : null);
    for (const project of [settlement, ledger]) world.changes.due('wrap_limit', { project });
    await phone.look();
    assert.deepEqual([added(team), triesOf(world)], [[0, 0, 1, 0], 2]);
    world.answer = null;
    phone.now += 10 * MINUTE - 1;
    await phone.look();
    assert.equal(triesOf(world), 2);
    phone.now += 1;
    await phone.look();
    assert.deepEqual([added(team), triesOf(world), phone.pauses, world.alarms], [[0, 1, 1, 0], 3, {}, []]);
  });
}

test('a project that nobody has set up yet holds nothing else up', async () => {
  const team = await setting();
  const { world, phone, chen, ledger } = team;
  const plan = world.planProject(chen);
  for (const project of [plan, ledger]) world.changes.due('wrap_limit', { project });
  await phone.look();
  assert.deepEqual([added(team), triesOf(world), phone.pauses, world.alarms], [[0, 0, 1, 0], 1, {}, []]);
});

test('a server that takes no more for now is asked again after the next refresh', async () => {
  const team = await setting();
  const { world, phone, settlement, ledger } = team;
  world.answer = async ({ method, path }) =>
    (method === 'POST' && path.endsWith('/chain') ? reply(429, { error: 'rate_limited', retryAfter: 60 }) : null);
  for (const project of [settlement, ledger]) world.changes.due('wrap_limit', { project });
  await phone.look();
  assert.deepEqual([added(team), triesOf(world)], [[0, 0, 0, 0], 1]);
  world.answer = null;
  await phone.look();
  assert.equal(triesOf(world), 1);
  phone.now += 60_000;
  await phone.look();
  assert.deepEqual([added(team), triesOf(world), isSettled(team)], [[0, 1, 1, 0], 3, true]);
});

test('a busy server is asked once more a moment later', async () => {
  const team = await setting();
  const { world, phone } = team;
  world.answer = async ({ method, path }) => {
    if (method !== 'POST' || !path.endsWith('/chain')) return null;
    world.answer = null;
    phone.meanwhile = async () => { phone.now += 1000; };
    return reply(429, { error: 'rate_limited', retryAfter: 1 });
  };
  world.changes.due('wrap_limit');
  await phone.look();
  assert.deepEqual([added(team), triesOf(world), phone.waited.slice(-2)], [[1, 0, 0, 0], 2, [14_000, 1000]]);
});

test('nothing is signed and no key goes out while the server does not list the team', async () => {
  const team = await setting();
  const { world, phone, chen, chenComputer } = team;
  const next = await newcomer(world, chen);
  const { device, code } = await phone.readCode(next.code);
  // The keys of the projects are still to be handed over.
  world.answer = async ({ method, path }) => (method === 'POST' && path.endsWith('/envelopes') ? reply(502, '') : null);
  await phone.approve(device, code);
  await phone.look();
  world.changes.due('wrap_limit');
  world.answer = async ({ path }) => (path === '/api/v1/teams' ? reply(200, { teams: [] }) : null);
  world.seen.length = 0;
  phone.waited.length = 0;
  await phone.look();
  assert.equal(await obstacleOf(phone.revoke(chenComputer)), 'gone');
  assert.equal(await obstacleOf(phone.sync.replaceKey(world.teamId)), 'gone');
  const writes = world.seen.filter(({ method }) => method !== 'GET').map(({ path }) => path);
  assert.deepEqual([writes, phone.waited, phone.team.approval, phone.pauses], [[], [], 'approved', {}]);
});

test('a lost answer makes no second key', async () => {
  const team = await setting();
  const { world, phone, chen } = team;
  world.answer = async (request) => {
    if (request.method !== 'POST' || !request.path.endsWith('/chain')) return null;
    world.answer = null;
    await world.route(request, chen, phone.login);
    throw new Error('no network');
  };
  world.changes.due('wrap_limit');
  await phone.look();
  await phone.look();
  assert.deepEqual([added(team), triesOf(world)], [[1, 0, 0, 0], 1]);
  assert.deepEqual([isSettled(team), await hasAllKeys(team)], [true, true]);
});

test('no key is made any more once the app goes on to another account', async () => {
  const team = await setting();
  const { world, phone, he } = team;
  phone.isStill = true;
  world.changes.expel(he);
  await phone.sync.refresh();
  assert.deepEqual(phone.waited.slice(-1), [14_000]);
  const { renewing } = phone.sync;
  await phone.sync.close();
  await Promise.all(renewing.values());
  assert.deepEqual([added(team), triesOf(world)], [[0, 0, 0, 0], 0]);
});

test('a device gets in after the new key that its approval had to wait for', async () => {
  const team = await setting();
  const { world, phone, chen, he } = team;
  const next = await newcomer(world, chen);
  const { device, code } = await phone.readCode(next.code);
  phone.waited.length = 0;
  world.changes.expel(he);
  assert.equal(await obstacleOf(phone.approve(device, code)), 'updating');
  // It finds out by that what the team waits for, and nobody has to look at it again.
  assert.deepEqual(phone.waited, [14_000]);
  await Promise.all(phone.sync.renewing.values());
  assert.deepEqual([added(team), isSettled(team)], [[1, 1, 1, 0], true]);
  await phone.approve(device, code);
  await next.sync.refresh();
  assert.equal(next.team.approval, 'approved');
});

test('an approval has to wait for new keys also when nobody can tell for which', async () => {
  const { world, phone, chen, he } = await setting();
  const next = await newcomer(world, chen);
  const { device, code } = await phone.readCode(next.code);
  phone.waited.length = 0;
  world.changes.expel(he);
  world.answer = async ({ path }) => (path.endsWith('/rekey') ? reply(502, '<html>Bad gateway</html>') : null);
  assert.equal(await obstacleOf(phone.approve(device, code)), 'updating');
  assert.deepEqual(phone.waited, []);
});

/** Puts a key that opens nothing in the place of the newest one that the phone got of a project, or of the team. */
async function damage({ world, phone, own }, scope) {
  if (scope.project === undefined) await world.commit(scope, world.computer, [], { rotate: () => {} });
  else await world.refresh(scope);
  const row = scope.envelopes.find(({ deviceId, epoch }) => deviceId === own.id && epoch === scope.state.epoch);
  const good = row.envelope;
  row.envelope = base64Of(bytesOf(good).with(40, bytesOf(good)[40] ^ 1));
  await phone.look();
  return { row, good };
}

const keyStateOf = ({ phone }, { project }) => project === undefined
  ? phone.content.keyState : phone.content.projects.find(({ id }) => id === project).keyState;

for (const isForProject of [false, true]) {
  test(`a damaged key of ${isForProject ? 'a project' : 'the team'} is replaced`, async () => {
    const team = await setting();
    const { world, phone, own, settlement, chenComputer } = team;
    const scope = isForProject ? settlement : world.team;
    await damage(team, scope);
    assert.equal(keyStateOf(team, scope), 'broken');
    assert.deepEqual(world.alarms.map(([reason]) => reason), ['invalid_envelope']);
    const { length } = scope.rows;
    await phone.sync.replaceKey(world.teamId, scope.project);
    assert.deepEqual(lastOf(scope), { by: own.id, reasons: 0, projects: [], ops: [[isForProject ? 27 : 8]] });
    assert.deepEqual([scope.rows.length, isRecipient(scope, chenComputer)], [length + 1, true]);
    assert.equal(keyStateOf(team, scope), 'open');
    // There is no need for one more.
    await phone.sync.replaceKey(world.teamId, scope.project);
    assert.equal(scope.rows.length, length + 1);
  });
}

test('a good key that comes later will do', async () => {
  const team = await setting();
  const { world, phone, settlement } = team;
  const { row, good } = await damage(team, settlement);
  row.envelope = good;
  await phone.sync.replaceKey(world.teamId, settlement.project);
  assert.deepEqual([keyStateOf(team, settlement), triesOf(world)], ['open', 0]);
});

test('a damaged key is replaced by the one that the server waits for', async () => {
  const team = await setting();
  const { world, phone, he, settlement } = team;
  await damage(team, settlement);
  phone.isStill = true;
  world.changes.expelFrom(settlement, he);
  await phone.sync.replaceKey(world.teamId, settlement.project);
  assert.deepEqual(lastOf(settlement).ops, [[23, he.id, 1], [27]]);
  assert.deepEqual([isSettled(team), triesOf(world)], [true, 1]);
});

for (const [what, leave] of [
  ['the team', ({ world }) => world.changes.due('wrap_limit')],
  ['somebody else', ({ world, chen, settlement }) =>
    world.changes.due('project_member_removed', { project: settlement, who: chen })],
]) {
  test(`a damaged key of a project waits for what is for ${what} to do first`, async () => {
    const team = await setting();
    const { world, phone, settlement } = team;
    await damage(team, settlement);
    leave(team);
    assert.equal(await obstacleOf(phone.sync.replaceKey(world.teamId, settlement.project)), 'updating');
    assert.equal(triesOf(world), 0);
    await Promise.all(phone.sync.renewing.values());
    if (what === 'the team') await phone.sync.replaceKey(world.teamId, settlement.project);
    assert.equal(keyStateOf(team, settlement), what === 'the team' ? 'open' : 'broken');
  });
}

async function limitRotation({ world, phone }, scope) {
  world.answer = async ({ method, path }) => method === 'POST' && path.endsWith('/chain')
    ? reply(429, { error: 'rate_limited', retryAfter: 90 }) : null;
  const rotate = () => obstacleOf(phone.sync.replaceKey(world.teamId, scope.project));
  assert.equal(await rotate(), 'too-often');
  world.answer = null;
  world.seen.length = 0;
  assert.equal(await rotate(), 'too-often');
  assert.equal(triesOf(world), 0);
}

test('a limit on plain team rotation still allows device revocation', async () => {
  const team = await setting();
  const { world, phone, chenComputer } = team;
  await damage(team, world.team);
  await limitRotation(team, world.team);
  await phone.revoke(chenComputer);
  assert.equal(triesOf(world), 1);
  assert.equal(isRecipient(world.team, chenComputer), false);
});

test('a limit on plain rotation leaves other projects free to rotate', async () => {
  const team = await setting();
  const { world, phone, settlement, ledger } = team;
  await damage(team, settlement);
  await damage(team, ledger);
  await limitRotation(team, settlement);
  await phone.sync.replaceKey(world.teamId, ledger.project);
  assert.equal(triesOf(world), 1);
  assert.deepEqual([keyStateOf(team, ledger), keyStateOf(team, settlement)], ['open', 'broken']);
});

test('a limit on plain rotation does not delay a required change on the same project', async () => {
  const team = await setting();
  const { world, phone, settlement, he } = team;
  await damage(team, settlement);
  await limitRotation(team, settlement);
  phone.isStill = true;
  world.changes.expelFrom(settlement, he);
  await phone.sync.replaceKey(world.teamId, settlement.project);
  assert.equal(triesOf(world), 1);
  assert.deepEqual(lastOf(settlement).ops, [[23, he.id, 1], [27]]);
});

test('the server says why it takes no new key', async () => {
  const team = await setting();
  const { world, phone, settlement } = team;
  await damage(team, settlement);
  const { length } = settlement.rows;
  const replace = () => obstacleOf(phone.sync.replaceKey(world.teamId, settlement.project));
  for (const [answer, reason, tries] of [
    [reply(429, { error: 'rate_limited', retryAfter: 600 }), 'too-often', 1],
    // Somebody else may have been faster, once.
    [reply(409, { error: 'chain_conflict' }), 'overtaken', 2],
    [reply(403, { error: 'device_not_allowed' }), 'not-allowed', 1],
    [reply(502, '<html>Bad gateway</html>'), 'unreached', 1],
  ]) {
    world.seen.length = 0;
    world.answer = async ({ method, path }) => (method === 'POST' && path.endsWith('/chain') ? answer : null);
    assert.deepEqual([await replace(), triesOf(world)], [reason, tries]);
    if (reason === 'too-often') {
      phone.now += 599_999;
      assert.deepEqual([await replace(), triesOf(world)], [reason, tries]);
      phone.now += 1;
    }
  }
  world.answer = null;
  world.isRestoring = true;
  assert.equal(await replace(), 'restoring');
  assert.deepEqual([settlement.rows.length, keyStateOf(team, settlement)], [length, 'broken']);
});

test('what is paused for another reason gets no new key', async () => {
  const team = await setting();
  const { world, phone, settlement } = team;
  await world.refresh(settlement);
  settlement.rows.at(-1).signature = settlement.rows[0].signature;
  await phone.look();
  assert.equal(await obstacleOf(phone.sync.replaceKey(world.teamId, settlement.project)), 'paused');
  assert.deepEqual([triesOf(world), phone.pauses], [0, { 'P-1': 'invalid_signature' }]);
});

test('no key is handed to anybody while the server is brought back', async () => {
  const team = await setting();
  const { world, phone, chen, own } = team;
  const next = await newcomer(world, chen);
  const { device, code } = await phone.readCode(next.code);
  // It gets in, and the keys of the projects do not get to it.
  world.answer = async ({ method, path }) => (method === 'POST' && path.endsWith('/envelopes') ? reply(502, '') : null);
  await phone.approve(device, code);
  await phone.look();
  world.answer = null;
  const given = () => world.seen.filter(({ method, path }) => method === 'POST' && path.endsWith('/envelopes')).length;
  const { length } = world.seen;
  world.isRestoring = true;
  await phone.look();
  const writes = world.seen.slice(length).filter(({ method }) => method !== 'GET').map(({ path }) => path);
  assert.deepEqual(writes, []);
  world.isRestoring = false;
  world.seen.length = 0;
  await phone.look();
  assert.deepEqual([given() > 0, own.id === phone.team.deviceId], [true, true]);
});
