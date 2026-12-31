// How somebody takes devices of their own out of a team: one that is lost, all of them, or the phone itself.

import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { encodeHex, parseTeamCommit, teamWayIn } from '../main/ets/index.ts';
import { DAY, MINUTE, reply } from './company-server.mjs';
import { bytesOf, hexOf, idBytes, idText } from './team-ids.mjs';
import { until } from './team-app.mjs';
import { cut, newcomer, obstacleOf, Phone } from './team-phone.mjs';
import { ADMIN, askToJoin, fields, paymentsTeam, person, PHONE, TeamWorld } from './team-world.mjs';

const TEAMS = '/api/v1/teams';
const isChain = ({ method, path }) => method === 'POST' && path.endsWith('/chain');

/** 陈默 is an admin of 林晓's team with a computer, a phone and a tablet. The computer set up one more project. */
async function setting({ isIn = true } = {}) {
  const team = await paymentsTeam();
  const { world, chen, chenComputer, lin } = team;
  await world.commit(world.team, world.computer, [fields(4, idBytes(chen.id), ADMIN)]);
  const ledger = await world.addProject('对账', { lead: chenComputer });
  await world.grant(ledger, lin);
  const tablet = await world.addDevice(chen, chenComputer);
  const phone = new Phone(world, chen);
  const own = isIn ? await world.addDevice(chen, chenComputer) : null;
  if (isIn) await phone.holds(own);
  await phone.look();
  assert.deepEqual([phone.team.approval, phone.pauses], [isIn ? 'approved' : 'none', {}]);
  world.seen.length = 0;
  return { ...team, ledger, tablet, own, phone, length: world.team.rows.length };
}

/** How many commits the team got since, and how often somebody tried to add one. */
const added = ({ length, world }) => [world.team.rows.length - length, world.seen.filter((request) =>
  isChain(request) && request.path.split('/').length === 6).length];

function lastOf({ rows }) {
  const { anchors, events, ops, signer } = parseTeamCommit(bytesOf(rows.at(-1).body));
  return {
    by: idText(signer), reasons: events.length, projects: anchors.map(({ project }) => idText(project)),
    ops: ops.map(({ code, reason, target }) => [code, ...(target === undefined ? [] : [idText(target), reason])]),
  };
}

const isRecipient = ({ state }, { id }) => state.recipients.map(encodeHex).includes(hexOf(id));
const isIn = ({ world }, { id }) => world.team.state.devices.get(hexOf(id)).revoked === false;
/** The user's devices as pages show them. */
const devicesOf = ({ content }) => Object.fromEntries(content.devices.map(({ id, standing }) => [id, standing]));

/** 林晓's computer does what there is to do. */
async function tidy(world) {
  const computer = new Phone(world, world.owner);
  await computer.holds(world.computer);
  await computer.look();
  assert.deepEqual([world.rekeys, computer.pauses], [[], {}]);
}

test('a lost device is taken out by one that is in the team', async () => {
  const team = await setting();
  const { world, phone, own, tablet, chenComputer, ledger } = team;
  assert.deepEqual(devicesOf(phone), { [own.id]: 'active', [tablet.id]: 'active', [chenComputer.id]: 'active' });
  await phone.revoke(chenComputer);
  assert.deepEqual(added(team), [1, 1]);
  // It names the one project that the computer has signed something in.
  assert.deepEqual(lastOf(world.team),
    { by: own.id, reasons: 0, projects: [ledger.project], ops: [[7, chenComputer.id, 1], [8]] });
  assert.deepEqual([isRecipient(world.team, chenComputer), isRecipient(world.team, own)], [false, true]);
  assert.deepEqual(devicesOf(phone), { [own.id]: 'active', [tablet.id]: 'active' });
  // The projects get new keys as well, without the user.
  await Promise.all(phone.sync.renewing.values());
  assert.deepEqual([world.rekeys, [...world.projects.values()].some((project) => isRecipient(project, chenComputer))],
    [[], false]);
  assert.deepEqual([phone.content.keyState, ...phone.content.projects.map(({ keyState }) => keyState)],
    ['open', 'open', 'open', 'open']);
  // It is out for good.
  await phone.revoke(chenComputer);
  assert.deepEqual([added(team), phone.pauses, world.alarms], [[1, 1], {}, []]);
});

test('several devices go at once', async () => {
  const team = await setting();
  const { world, phone, own, tablet, chenComputer } = team;
  await phone.revoke(chenComputer, tablet);
  const { ops } = lastOf(world.team);
  assert.deepEqual([added(team), ops.length, new Set(ops.map(([, id]) => id)), devicesOf(phone)],
    [[1, 1], 3, new Set([chenComputer.id, tablet.id, undefined]), { [own.id]: 'active' }]);
});

test('this phone can go, and has nothing of the team from then on', async () => {
  const team = await setting();
  const { world, phone, chen, own, chenComputer } = team;
  // The network fails right after that.
  world.answer = async (request) => {
    if (!isChain(request)) return null;
    cut(world);
    return world.route(request, chen, phone.login);
  };
  await phone.revoke(own);
  assert.deepEqual([added(team), isIn(team, own), isRecipient(world.team, chenComputer)], [[1, 1], false, true]);
  // It owes nobody anything, so a short look was enough.
  assert.equal(world.count('/members'), 0);
  const { farewell, name, approval } = phone.team;
  assert.deepEqual([farewell.reason, farewell.name, name, approval], ['revoked', '支付组', '支付组', 'none']);
  const { keys, rows } = await phone.saved();
  assert.deepEqual([keys.device, keys.scopes.size, rows.scopes.size, phone.safe.keys.size], [null, 0, 0, 0]);
  // It says so until somebody has read it, and can ask to be let in again. Then it shows no code.
  world.answer = null;
  await phone.restart();
  await phone.look();
  assert.equal(phone.team.farewell.reason, 'revoked');
  await phone.ask();
  assert.deepEqual([phone.team.farewell, world.requests.length, phone.code], [null, 1, '']);
});

test('this phone is gone already when somebody has taken its owner out', async () => {
  const team = await setting();
  const { world, phone, chen, own } = team;
  await world.remove(chen);
  team.length = world.team.rows.length;
  await phone.revoke(own);
  assert.deepEqual([added(team), phone.team.farewell.reason, phone.safe.keys.size], [[0, 0], 'removed', 0]);
});

test('nobody takes out a device of somebody else', async () => {
  const team = await setting();
  const { world, lin, chenComputer } = team;
  const phone = new Phone(world, lin);
  await phone.holds(await world.addDevice(lin, world.computer));
  await phone.look();
  team.length = world.team.rows.length;
  await phone.revoke(chenComputer);
  assert.deepEqual([added(team), isIn(team, chenComputer)], [[0, 0], true]);
});

for (const isThisOne of [false, true]) {
  test(`${isThisOne ? 'this phone' : 'another device'} is taken out once when the answer was lost`, async () => {
    const team = await setting();
    const { world, phone, chen, own, chenComputer } = team;
    const device = isThisOne ? own : chenComputer;
    world.answer = async (request) => {
      if (!isChain(request)) return null;
      world.answer = null;
      await world.route(request, chen, phone.login);
      throw new Error('no network');
    };
    assert.equal(await obstacleOf(phone.revoke(device)), 'unreached');
    assert.deepEqual([added(team), phone.team.farewell], [[1, 1], null]);
    await phone.revoke(device);
    assert.deepEqual([added(team), phone.team.farewell?.reason], [[1, 1], isThisOne ? 'revoked' : undefined]);
    if (!isThisOne) assert.equal(device.id in devicesOf(phone), false);
  });
}

test('a change at the same time is tried again once', async () => {
  const team = await setting();
  const { world, phone, chenComputer, tablet } = team;
  // Somebody comes in between.
  world.answer = async ({ path }) => {
    if (path.endsWith('/anchors')) {
      world.answer = null;
      await world.join(person('王敏'));
    }
    return null;
  };
  await phone.revoke(chenComputer);
  assert.deepEqual([added(team), isIn(team, chenComputer)], [[2, 2], false]);
  world.answer = async (request) => (isChain(request) ? reply(409, { error: 'chain_conflict' }) : null);
  assert.equal(await obstacleOf(phone.revoke(tablet)), 'overtaken');
  assert.deepEqual([added(team), isIn(team, tablet)], [[2, 4], true]);
});

test('a device goes after the new keys that the team waits for', async () => {
  const team = await setting();
  const { world, phone, chenComputer } = team;
  const he = person('何佳');
  await world.join(he);
  await phone.look();
  team.length = world.team.rows.length;
  world.changes.expel(he);
  assert.equal(await obstacleOf(phone.revoke(chenComputer)), 'updating');
  assert.equal(added(team)[0], 0);
  // This phone makes them without being asked.
  await Promise.all(phone.sync.renewing.values());
  assert.deepEqual([added(team)[0], world.rekeys], [1, []]);
  await phone.revoke(chenComputer);
  assert.deepEqual([added(team)[0], isIn(team, chenComputer)], [2, false]);
});

for (const [what, headOf] of [
  ['another hash', ({ rows, state }) => ({ seq: state.head.seq, hash: rows[0].hash })],
  ['an older commit', ({ rows }) => ({ seq: rows.length - 2, hash: rows.at(-2).hash })],
]) {
  test(`nothing is signed when the server names a project by ${what}`, async () => {
    const team = await setting();
    const { world, phone, chenComputer, ledger } = team;
    world.answer = async ({ path }) => (path.endsWith('/anchors')
      ? reply(200, { anchors: [{ projectId: ledger.project, ...headOf(ledger) }] }) : null);
    const { seq } = world.team.state.head;
    assert.equal(await obstacleOf(phone.revoke(chenComputer)), 'paused');
    assert.deepEqual([added(team), phone.pauses], [[0, 0], { team: 'chain_conflict' }]);
    assert.deepEqual(world.alarms, [['chain_conflict', '', seq]]);
    // Nothing goes on there while it is paused.
    world.answer = null;
    assert.equal(await obstacleOf(phone.revoke(chenComputer)), 'paused');
    assert.deepEqual([added(team), world.alarms.length], [[0, 0], 1]);
  });
}

test('an answer that names no project properly is no answer', async () => {
  const team = await setting();
  const { world, phone, chenComputer, ledger } = team;
  for (const answer of [
    {}, { anchors: [{ projectId: ledger.project, seq: 1, hash: '?' }] }, { anchors: [{ projectId: '../x', seq: 1 }] },
  ]) {
    world.answer = async ({ path }) => (path.endsWith('/anchors') ? reply(200, answer) : null);
    assert.equal(await obstacleOf(phone.revoke(chenComputer)), 'unreached');
  }
  assert.deepEqual([added(team), phone.pauses, world.alarms], [[0, 0], {}, []]);
});

const isHandingOver = ({ method, path }) => method === 'POST' && path.endsWith('/envelopes');

/** This phone has let a new one in, which still lacks the keys of the projects. */
async function indebted() {
  const team = await setting();
  const { world, phone, chen, own, settlement } = team;
  const next = await newcomer(world, chen);
  const { device, code } = await phone.readCode(next.code);
  world.answer = async (request) => (isHandingOver(request) ? reply(502, '') : null);
  await phone.approve(device, code);
  await phone.look();
  team.length = world.team.rows.length;
  world.seen.length = 0;
  const { id } = world.devices.at(-1);
  const got = () => settlement.envelopes.filter(({ deviceId, senderDeviceId }) =>
    deviceId === world.requests.at(-1).deviceId && senderDeviceId === own.id).length;
  assert.equal(got(), 0);
  return { ...team, id, next, got };
}

test('this phone hands over what it owes before it goes', async () => {
  const team = await indebted();
  const { world, phone, own, next, got } = team;
  assert.equal(await obstacleOf(phone.revoke(own)), 'unreached');
  assert.deepEqual([added(team), isIn(team, own), got()], [[0, 0], true, 0]);
  world.answer = null;
  await phone.revoke(own);
  assert.deepEqual([added(team), isIn(team, own), got() > 0], [[1, 1], false, true]);
  await next.look();
  assert.deepEqual([next.team.approval, next.content.projects.every(({ keyState }) => keyState === 'open')],
    ['approved', true]);
});

test('what this phone owes keeps no other device in', async () => {
  const team = await indebted();
  const { world, phone, tablet, got } = team;
  await phone.revoke(tablet);
  assert.deepEqual([added(team), isIn(team, tablet), got()], [[1, 1], false, 0]);
  // That comes first, and what is owed after it.
  const [gone, owed] = [isChain, isHandingOver].map((is) => world.seen.findIndex(is));
  assert.equal(gone >= 0 && (owed === -1 || owed > gone), true);
});

test('a debt in a project that is paused, or that waits for a new key, is told of as such', async () => {
  const team = await indebted();
  const { world, phone, own, chen, ledger } = team;
  // It cannot make that key itself.
  world.changes.due('project_member_removed', { project: ledger, who: chen });
  world.answer = null;
  assert.equal(await obstacleOf(phone.revoke(own)), 'updating');
  world.rekeys = [];
  await world.refresh(ledger);
  ledger.rows.at(-1).signature = ledger.rows[0].signature;
  assert.equal(await obstacleOf(phone.revoke(own)), 'paused');
  assert.deepEqual([added(team), isIn(team, own)], [[0, 0], true]);
});

for (const isOut of [false, true]) {
  test(`this phone owes nothing to a device that ${isOut ? 'has just gone' : 'goes with it'}`, async () => {
    const team = await indebted();
    const { world, phone, own, chenComputer } = team;
    const other = { id: world.requests.at(-1).deviceId };
    world.answer = async (request) => {
      if (!isHandingOver(request)) return null;
      if (isOut && isIn(team, other)) await world.revoke(other, chenComputer);
      return reply(502, '');
    };
    await phone.revoke(own, ...(isOut ? [] : [other]));
    assert.deepEqual([isIn(team, own), isIn(team, other), phone.team.farewell.reason], [false, false, 'revoked']);
  });
}

test('this phone owes nobody the key of a project that they are not in', async () => {
  const team = await setting();
  const { world, phone, own, tang, ledger } = team;
  // 唐棠 comes back after losing a computer, and is not in the project that is paused.
  await world.revoke(await world.join(tang), world.computer);
  await world.refresh(ledger);
  ledger.rows.at(-1).signature = ledger.rows[0].signature;
  const next = await newcomer(world, tang);
  await phone.look();
  const { requestId } = next.asking;
  const device = phone.waits(requestId);
  await phone.startCheck(device);
  await next.check();
  await next.sync.pick(world.teamId, own.id);
  await phone.readCheck(device);
  await phone.approve(device, next.asking.digits.groups());
  await phone.look();
  assert.deepEqual([world.team.state.members.has(hexOf(tang.id)), Object.values(phone.pauses)],
    [true, ['invalid_signature']]);
  await phone.revoke(own);
  assert.deepEqual([isIn(team, own), phone.team.farewell.reason], [false, 'revoked']);
});

test('this phone owes nobody a key that did not get to it', async () => {
  const team = await indebted();
  const { world, phone, own } = team;
  assert.equal(await obstacleOf(phone.revoke(own)), 'unreached');
  for (const project of world.projects.values()) {
    await world.refresh(project);
    project.envelopes = project.envelopes.filter(({ deviceId, epoch }) =>
      deviceId !== own.id || epoch < project.state.epoch);
  }
  await phone.look();
  assert.deepEqual(phone.content.projects.map(({ keyState }) => keyState), ['waiting', 'waiting', 'waiting']);
  await phone.revoke(own);
  assert.deepEqual([isIn(team, own), phone.team.farewell.reason], [false, 'revoked']);
});

test('all devices of somebody are gone, and the server shuts them out before there is a new one', async () => {
  const team = await setting({ isIn: false });
  const { world, phone, tablet, chenComputer } = team;
  assert.equal(teamWayIn(phone.content, phone.who.id), 'own-phone');
  await phone.revoke(chenComputer, tablet);
  assert.deepEqual([added(team), new Set(world.rekeys.map(({ targetDeviceId }) => targetDeviceId))],
    [[0, 0], new Set([tablet.id, chenComputer.id])]);
  // They are in the record until a device that is left signs that they are not.
  const leaving = { [tablet.id]: 'leaving', [chenComputer.id]: 'leaving' };
  assert.deepEqual([devicesOf(phone), teamWayIn(phone.content, phone.who.id)], [leaving, 'others']);
  world.answer = async ({ path }) => (path.endsWith('/rekey') ? reply(502, '') : null);
  await phone.restart();
  await phone.look();
  assert.deepEqual(devicesOf(phone), leaving);
  world.answer = null;
  // It does no harm to do that again.
  await phone.revoke(chenComputer, tablet);
  assert.equal(world.rekeys.length, 2);
  await tidy(world);
  await phone.look();
  assert.deepEqual([devicesOf(phone), isIn(team, tablet), isIn(team, chenComputer)], [{}, false, false]);

  await phone.ask();
  const { requestId } = phone.asking;
  await world.check(requestId, world.computer);
  await phone.check();
  await phone.sync.pick(world.teamId, world.computer.id);
  await phone.sync.answer(world.teamId, requestId, true);
  await world.approve(requestId, world.computer, 4);
  await phone.check();
  // Somebody else let it in, so its user looks at the team once more.
  await phone.sync.review(world.teamId, requestId, true);
  assert.deepEqual([phone.team.approval, Object.values(devicesOf(phone))], ['approved', ['active']]);
});

test('a device that this phone was once is told apart, since nobody can use it', async () => {
  const { world, tang } = await paymentsTeam();
  world.invite(tang);
  const phone = new Phone(world, tang);
  await phone.look();
  await phone.ask();
  const { requestId } = phone.asking;
  await world.check(requestId, world.computer);
  await phone.check();
  await phone.sync.pick(world.teamId, world.computer.id);
  // It was let in after its user had said that the digits differ.
  await world.approve(requestId, world.computer, 4);
  await phone.sync.answer(world.teamId, requestId, false);
  const past = { id: world.request(requestId).deviceId };
  const looks = () => [devicesOf(phone), teamWayIn(phone.content, tang.id)];
  assert.deepEqual(looks(), [{ [past.id]: 'abandoned' }, 'lost-devices']);
  await phone.restart();
  await phone.look();
  assert.deepEqual(looks(), [{ [past.id]: 'abandoned' }, 'lost-devices']);
  await phone.revoke(past);
  assert.deepEqual(looks(), [{ [past.id]: 'leaving' }, 'others']);
  await tidy(world);
  await phone.look();
  assert.deepEqual(looks(), [{}, 'others']);
});

test('it is still told apart after the phone was in the team and out again', async () => {
  const team = await setting({ isIn: false });
  const { world, phone, chenComputer, tablet } = team;
  /** The computer lets the phone in, which its user says yes or no to. */
  const letIn = async (isSame) => {
    await phone.ask();
    const { requestId } = phone.asking;
    await world.check(requestId, chenComputer);
    await phone.check();
    await phone.sync.pick(world.teamId, chenComputer.id);
    await world.approve(requestId, chenComputer, 2);
    await phone.sync.answer(world.teamId, requestId, isSame);
    return { id: world.request(requestId).deviceId };
  };
  const past = await letIn(false);
  const own = await letIn(true);
  assert.equal(phone.team.deviceId, own.id);
  await world.revoke(own, chenComputer);
  await phone.look();
  assert.equal(phone.team.farewell.reason, 'revoked');
  await phone.ask();
  assert.deepEqual(devicesOf(phone), { [past.id]: 'abandoned', [tablet.id]: 'active', [chenComputer.id]: 'active' });
});

for (const [code, set] of [
  ['reauth_required', (world, isOn) => { world.isFresh = !isOn; }],
  ['device_not_allowed', (world, isOn) => {
    world.answer = isOn
      ? async ({ method }) => (method === 'DELETE' ? reply(403, { error: 'device_not_allowed' }) : null) : null;
  }],
]) {
  test(`the server shuts devices out for a new sign-in (${code})`, async () => {
    const { world, phone, chenComputer } = await setting({ isIn: false });
    set(world, true);
    assert.equal(await obstacleOf(phone.revoke(chenComputer)), 'sign-in-again');
    assert.deepEqual([world.rekeys, phone.team.connection], [[], 'online']);
    set(world, false);
    await phone.revoke(chenComputer);
    assert.equal(world.rekeys.length, 1);
  });
}

test('the server says why it shuts nothing out', async () => {
  const { world, lin, phone, chenComputer } = await setting({ isIn: false });
  // The owner takes a device that is in the team for that, or the recovery code.
  const owners = new Phone(world, lin);
  await owners.look();
  assert.equal(teamWayIn(owners.content, lin.id), 'own-computer');
  assert.equal(await obstacleOf(owners.revoke(world.computer)), 'not-allowed');
  const instead = (answer) => {
    world.answer = async ({ method }) => (method === 'DELETE' ? answer : null);
  };
  instead(reply(502, ''));
  assert.equal(await obstacleOf(phone.revoke(chenComputer)), 'unreached');
  instead(reply(409, { error: 'restore_replay_mode' }));
  assert.equal(await obstacleOf(phone.revoke(chenComputer)), 'restoring');
  assert.deepEqual(world.rekeys, []);
  // Another device had it on the record a moment before.
  instead(reply(409, { error: 'team_conflict' }));
  await phone.revoke(chenComputer);
});

test('an owner whose devices are all gone needs the recovery code', async () => {
  const { world, lin, phone } = await setting();
  const content = { ...phone.content, devices: [] };
  assert.deepEqual([teamWayIn(content, lin.id), teamWayIn(content, phone.who.id)], ['recovery-code', 'others']);
  assert.equal(world.owner.id, lin.id);
});

test('nothing is taken out while the server is brought back', async () => {
  for (const isApproved of [true, false]) {
    const team = await setting({ isIn: isApproved });
    const { world, phone, chenComputer } = team;
    world.isRestoring = true;
    world.seen.length = 0;
    assert.equal(await obstacleOf(phone.revoke(chenComputer)), 'restoring');
    assert.deepEqual(world.seen.filter(({ method }) => method !== 'GET'), []);
  }
});

test('a phone leaves its teams before the server is removed from it', async () => {
  const team = await indebted();
  const { world, phone, own, chenComputer } = team;
  phone.isStill = true;
  // It does not stay for the keys that it cannot hand over.
  await phone.sync.revokeThisPhone(10_000);
  assert.deepEqual([isIn(team, own), isRecipient(world.team, chenComputer)], [false, true]);
  assert.deepEqual([phone.waited.at(-1), (await phone.saved()).keys.device], [10_000, null]);
});

test('one team that cannot be left keeps this phone in no other', async () => {
  const team = await setting();
  const { world, phone, chen, own } = team;
  const other = await TeamWorld.start(chen, { instanceId: world.instanceId });
  const alsoOwn = await other.addDevice(chen, other.computer);
  await phone.holds(alsoOwn, other.teamId);
  phone.signer = async () => ({ instanceId: world.instanceId, receiptKeys: [world.receiptKey, other.receiptKey] });
  const listed = (one) => JSON.parse(one.route({ method: 'GET', path: TEAMS }, chen).body).teams;
  let isBad = false;
  world.answer = async (request) => {
    const { method, path } = request;
    if (path === TEAMS && method === 'GET') return reply(200, { teams: [...listed(world), ...listed(other)] });
    if (path.includes(other.teamId)) return other.route(request, chen, phone.login);
    return isBad ? reply(502, '<html>Bad gateway</html>') : null;
  };
  await phone.look();
  assert.deepEqual(phone.sync.teams().map(({ approval }) => approval), ['approved', 'approved']);
  isBad = true;
  phone.isStill = true;
  await phone.sync.revokeThisPhone(10_000);
  assert.deepEqual([isIn(team, own), isIn({ world: other }, alsoOwn)], [true, false]);
});

for (const what of ['the look at the team', 'the last commit', 'a new key']) {
  test(`a slow server does not hold up a phone that goes, during ${what}`, async () => {
    const team = await setting();
    const { world, phone, own } = team;
    const isLast = what === 'the last commit';
    const never = async (request) => (!isLast || isChain(request) ? new Promise(() => {}) : null);
    if (what === 'a new key') {
      world.changes.due('wrap_limit');
      phone.meanwhile = async () => { world.answer = never; };
      await phone.sync.refresh();
    } else {
      world.answer = never;
      if (isLast) phone.meanwhile = () => until(() => world.seen.some(isChain));
    }
    await phone.sync.revokeThisPhone(10_000);
    const [taken, sent] = added(team);
    assert.deepEqual([taken, isIn(team, own), phone.waited.at(-1)], [0, true, 10_000]);
    // The new key may have been sent by then or not.
    if (what !== 'a new key') assert.equal(sent, Number(isLast));
    await phone.sync.close();
  });
}

test('withdrawing a pending request never resets an explicit wait for new requests', async () => {
  const { world, phone, chen } = await setting({ isIn: false });
  const row = await askToJoin(world, chen, { kind: PHONE });
  await phone.look();
  const sending = ({ method, path }) => method === 'POST' && path.endsWith('/devices/requests');
  world.answer = async (request) => sending(request) ?
    reply(429, { error: 'rate_limited' }, { 'Retry-After': '90' }) : null;
  assert.equal(await obstacleOf(phone.ask()), 'too-often');
  world.answer = null;
  await phone.sync.withdrawFor(world.teamId, row.requestId);
  phone.now += 89_999;
  assert.equal(await obstacleOf(phone.ask()), 'too-often');
  assert.equal(world.seen.filter(sending).length, 1);
  phone.now++;
  await phone.ask();
  assert.equal(phone.asking.step, 'waiting');
});

test('a request of another device is taken back to make room', async () => {
  const team = await setting({ isIn: false });
  const { world, phone, chen, chenComputer } = team;
  const rows = [];
  for (let i = 0; i < 5; i++) rows.push(await askToJoin(world, chen, { kind: PHONE }));
  await phone.look();
  assert.equal(phone.content.waiting.filter(({ accountId }) => accountId === chen.id).length, 5);
  assert.equal(await obstacleOf(phone.ask()), 'too-many-waiting');
  await phone.sync.withdrawFor(world.teamId, rows[0].requestId);
  assert.equal(phone.content.waiting.length, 4);
  // One that is over needs no more, whoever ended it. The server may not know it any more either.
  await world.approve(rows[2].requestId, chenComputer, 1);
  for (const id of [rows[0].requestId, rows[2].requestId, randomUUID()]) {
    await phone.sync.withdrawFor(world.teamId, id);
  }
  assert.equal(phone.content.waiting.length, 3);
  await phone.ask();
  assert.equal(phone.asking.step, 'waiting');
  cut(world);
  assert.equal(await obstacleOf(phone.sync.withdrawFor(world.teamId, rows[1].requestId)), 'unreached');
});

/** The server has gone back to before 陈默 was in the team, and knows the project's people no better. */
async function goneBack() {
  const team = await setting();
  const { world, phone, chen } = team;
  world.isRestoring = true;
  world.out.add(chen.id);
  await phone.look();
  assert.deepEqual([phone.team.isRestoring, phone.team.approval], [true, 'approved']);
  return team;
}

test('a new invitation is the way back into a team that a restored server has lost', async () => {
  const { world, phone, chen, lin, own } = await goneBack();
  const invitation = world.invitations.make({ who: chen });
  const keysOf = async () => (await phone.saved()).keys.device?.id;
  assert.equal(await obstacleOf(phone.take(invitation.web)), 'restoring');
  assert.equal(await keysOf(), own.id);
  world.isRestoring = false;
  phone.now += DAY;
  // Whatever the server says against it leaves the keys here, which may be the last ones.
  world.answer = async ({ path }) => (path.endsWith('/claim') ? reply(404, { error: 'not_found' }) : null);
  assert.equal(await obstacleOf(phone.take(invitation.web)), 'gone');
  assert.deepEqual([await keysOf(), phone.team.isRestoring], [own.id, true]);
  world.answer = null;
  await phone.take(invitation.web);
  assert.deepEqual([await keysOf(), phone.asking.step, phone.team.isRestoring], [undefined, 'waiting', false]);
  assert.equal(world.requests.at(-1).accountId === chen.id && world.owner.id === lin.id, true);
});
