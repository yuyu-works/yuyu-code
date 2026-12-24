// How a phone that is in a team lets devices in by digits: the user's own ones and those of people who are new. The
// digits themselves stay with the two devices, and what is approved is what they were compared for.

import test from 'node:test';
import assert from 'node:assert/strict';
import { inspect } from 'node:util';
import { parseTeamCommit, parseTeamEnrollment, readTeamScanCode, signTeamEnrollment } from '../main/ets/index.ts';
import { ADMIN, askToJoin, fields, LEAD, MEMBER, person, PHONE } from './team-world.mjs';
import { base64Of, bytesOf, hexOf, idBytes, idText } from './team-ids.mjs';
import { HOUR, MINUTE, reply } from './company-server.mjs';
import { cut, newcomer, obstacleBy, obstacleOf, ownersPhone, Phone } from './team-phone.mjs';

const NO_NETWORK = () => { throw new Error('no network'); };
const isPost = (action) => ({ method, path }) => method === 'POST' && path.endsWith(`/${action}`);
const writes = ({ seen }) => seen.filter(({ method }) => method !== 'GET').map(({ path }) => path.split('/').at(-1));
const opsOf = (scope, seq = scope.rows.length - 1) => parseTeamCommit(bytesOf(scope.rows[seq].body)).ops;

/** Another phone of 林晓 wants to get in, and this one shows it. */
async function asked(options) {
  const team = await ownersPhone(options);
  const next = await newcomer(team.world, team.lin);
  await team.phone.sync.refresh();
  const { requestId } = next.asking;
  return { ...team, next, requestId, row: team.world.request(requestId), seen: team.phone.waits(requestId) };
}

/** The same with both of them ready to compare. */
async function comparing(options) {
  const team = await asked(options);
  const { world, phone, own, next, seen } = team;
  await phone.startCheck(seen);
  await next.check();
  await next.sync.pick(world.teamId, own.id);
  await phone.readCheck(seen);
  return { ...team, groups: next.asking.digits.groups(), check: phone.team.checks.get(seen.requestId) };
}

test('digits let a device in once all of them were typed the way it shows them', async () => {
  const { world, phone, own, next, requestId, row, seen } = await asked();
  const { epoch, head } = world.team.state;
  assert.equal(phone.team.checks.size, 0);
  await phone.startCheck(seen);
  for (const isAnew of [false, true]) {
    if (isAnew) await phone.restart();
    assert.deepEqual(phone.team.checks.get(requestId),
      { step: 'started', expiresAt: world.time + 10 * MINUTE, digits: null });
  }
  await phone.readCheck(seen);
  assert.equal(phone.step(requestId), 'started');
  await next.check();
  await next.sync.pick(world.teamId, own.id);
  const groups = next.asking.digits.groups();
  await phone.readCheck(seen);
  assert.equal(phone.step(requestId), 'entering');
  const right = () => groups.map((group, i) => [0, 1, 2].map((at) =>
    phone.team.checks.get(requestId).digits.matches(group, at) === (at === i || groups[at] === group)));
  assert.deepEqual(right().flat(), Array(9).fill(true));
  await phone.restart();
  assert.deepEqual([phone.step(requestId), right().flat()], ['entering', Array(9).fill(true)]);
  assert.equal(world.team.state.head.seq, head.seq);
  await phone.approve(seen, groups);
  assert.deepEqual(opsOf(world.team).map(({ code, kind, method, request }) => [code, kind, method, idText(request)]),
    [[6, PHONE, 2, requestId]]);
  assert.deepEqual([world.team.state.epoch, phone.content.waiting, phone.team.checks.size], [epoch, [], 0]);
  // The new phone still waits for its own user to say that the digits were the same.
  await next.check();
  assert.deepEqual([next.team.approval, next.asking.step], ['none', 'comparing']);
  await next.sync.answer(world.teamId, requestId, true);
  assert.deepEqual([next.team.approval, next.team.deviceId, next.content.keyState], ['approved', row.deviceId, 'open']);
});

test('nobody reads the digits out of what this phone keeps or prints', async () => {
  const { phone, world, groups, check } = await comparing();
  const { content } = await phone.saved();
  for (const print of [
    inspect(phone.sync, { depth: Infinity }), JSON.stringify(phone.sync.teams().map((team) => [...team.checks])),
    `${check.digits}`, content, JSON.stringify(world.seen),
  ]) {
    assert.equal(groups.every((group) => print.includes(group)), false);
  }
});

test('nothing goes to the server that this phone could not take down before', async () => {
  const { world, phone, requestId, seen } = await asked();
  phone.files.fails = (name) => name.startsWith('write');
  world.seen.length = 0;
  assert.deepEqual([await obstacleOf(phone.startCheck(seen)), writes(world), phone.step(requestId)],
    ['cannot-keep', [], '']);
  phone.files.fails = () => false;
  assert.equal(await obstacleOf(phone.startCheck(seen)), '');
});

test('a phone that is not in the team begins nothing', async () => {
  const { world, tang, lin } = await ownersPhone();
  const row = await askToJoin(world, tang);
  const phone = new Phone(world, lin);
  await phone.sync.refresh();
  world.seen.length = 0;
  assert.deepEqual([await obstacleOf(phone.startCheck(phone.waits(row.requestId))), phone.team.checks.size, writes(world)],
    ['not-allowed', 0, []]);
});

for (const [what, change] of [
  ['of somebody else', async (world, row, other) => ({ account: idBytes(other.id) })],
  ['of another kind of device', async () => ({ kind: 1 })],
  ['of another device', null],
]) {
  test(`the team is paused when the server has a request ${what} under the one that the user saw`, async () => {
    const { world, phone, tang } = await ownersPhone();
    const row = await askToJoin(world, tang);
    await phone.sync.refresh();
    const seen = phone.waits(row.requestId);
    if (change === null) {
      world.requests.length = 0;
      await askToJoin(world, tang, { id: row.requestId });
    } else {
      const other = person('何佳');
      world.invite(other);
      const asked = { ...parseTeamEnrollment(bytesOf(row.body)), ...await change(world, row, other) };
      const { body, signature } = await signTeamEnrollment(asked, world.askers.get(row.requestId).seed);
      Object.assign(row, {
        body: base64Of(body), signature: base64Of(signature), accountId: idText(asked.account), kind: asked.kind,
      });
    }
    world.seen.length = 0;
    assert.equal(await obstacleOf(phone.startCheck(seen)), 'differs');
    assert.deepEqual([writes(world), phone.pauses, phone.team.checks.size],
      [['security-alarms'], { team: 'invalid_signature' }, 0]);
  });
}

test('a request that is put aside while the server is asked about it stays aside', async () => {
  const { world, phone, requestId, seen } = await asked();
  await phone.startCheck(seen);
  let hasAsked = false;
  world.answer = async ({ method, path }) => {
    if (method === 'GET' && path.endsWith(requestId) && !hasAsked) {
      hasAsked = true;
      await phone.sync.putAside(world.teamId, requestId);
    }
    return null;
  };
  assert.deepEqual([await obstacleOf(phone.readCheck(seen)), phone.team.checks.size, phone.content.waiting], ['gone', 0, []]);
});

test('a server that takes no digits, and does not say why, is believed that much', async () => {
  const { world, phone, requestId, seen } = await asked();
  world.answer = async (request) => (isPost('sas')(request) ? reply(409, { error: 'team_conflict' }) : null);
  assert.deepEqual([await obstacleBy(phone.startCheck(seen)), phone.step(requestId), phone.pauses], [['refused', ''], '', {}]);
});

test('a device that was let in is off the list when nobody answers after that', async () => {
  const { world, phone, requestId, seen, groups } = await comparing();
  world.answer = async (request, who) => {
    if (!isPost('approve')(request)) return null;
    const answer = await world.route(request, who);
    cut(world);
    return answer;
  };
  assert.deepEqual([await obstacleOf(phone.approve(seen, groups)), world.request(requestId).status], ['', 'approved']);
  assert.deepEqual([phone.content.waiting, phone.team.checks.size], [[], 0]);
  await phone.restart();
  assert.deepEqual([phone.content.waiting, phone.team.checks.size], [[], 0]);
});

test('this phone gives its part of the digits until the server has it, and always the same one', async () => {
  const { world, phone, own, next, requestId, row, seen } = await asked();
  world.answer = async (request) => (isPost('sas')(request) ? NO_NETWORK() : null);
  assert.equal(await obstacleOf(phone.startCheck(seen)), 'unreached');
  assert.deepEqual([phone.team.checks.get(requestId).expiresAt, row.checks], [0, []]);
  await phone.restart();
  assert.equal(phone.step(requestId), 'started');
  // Now it gets there, and only the answer is lost.
  world.answer = async (request, who) => {
    if (!isPost('sas')(request)) return null;
    await world.route(request, who);
    return NO_NETWORK();
  };
  assert.equal(await obstacleOf(phone.readCheck(seen)), 'unreached');
  // The new phone goes on meanwhile, so the server takes no more of anybody.
  await next.check();
  await next.sync.pick(world.teamId, own.id);
  world.answer = null;
  await phone.readCheck(seen);
  const nonces = new Set(world.seen.filter(isPost('sas')).map(({ body }) => JSON.parse(body).nonce));
  assert.deepEqual([phone.step(requestId), world.count('/sas'), nonces.size, row.checks.length], ['entering', 3, 1, 1]);
  await phone.approve(seen, next.asking.digits.groups());
  assert.equal(row.status, 'approved');
});

for (const [what, spoil] of [
  ['another part of the digits than the device had promised', ({ row }) => { row.revealedNonce = base64Of(new Uint8Array(16)); }],
  ['another device in the place of the one that asked', async ({ world, lin, requestId }) => {
    world.requests = world.requests.filter((row) => row.requestId !== requestId);
    Object.assign(await askToJoin(world, lin, { id: requestId }), { checks: [] });
  }],
  ['another part of the digits than this phone had given', ({ row }) => { row.checks[0].nonce = base64Of(new Uint8Array(16)); }],
]) {
  test(`the team is paused when the server has ${what}`, async () => {
    const team = await asked();
    const { world, phone, requestId, seen } = team;
    await phone.startCheck(seen);
    await spoil(team);
    world.seen.length = 0;
    assert.equal(await obstacleOf(phone.readCheck(seen)), 'differs');
    assert.deepEqual([phone.step(requestId), phone.pauses, writes(world)],
      ['started', { team: 'invalid_signature' }, ['security-alarms']]);
    assert.equal(await obstacleOf(phone.approve(seen, ['12345', '12345', '12345'])), 'paused');
    // Nothing more is asked for as long as that is not settled.
    world.seen.length = 0;
    assert.deepEqual([await obstacleOf(phone.readCheck(seen)), world.seen], ['', []]);
  });
}

test('a device that takes the place of another after the digits were typed does not get in', async () => {
  for (const isRead of [false, true]) {
    const { world, phone, lin, requestId, row, seen, groups } = await comparing();
    world.requests.length = 0;
    // It has everything else that the server had of the first one.
    const { checks, revealedNonce } = row;
    Object.assign(await askToJoin(world, lin, { id: requestId }), { checks, revealedNonce });
    if (isRead) assert.equal(await obstacleOf(phone.readCheck(seen)), 'differs');
    assert.equal(await obstacleOf(phone.approve(seen, groups)), isRead ? 'paused' : 'differs');
    assert.deepEqual([world.count('/approve'), phone.pauses], [0, { team: 'invalid_signature' }]);
  }
});

test('the first part that the other device gave is the one that counts', async () => {
  const { world, phone, row, seen, groups, check } = await comparing();
  row.revealedNonce = base64Of(new Uint8Array(16));
  await phone.readCheck(seen);
  assert.deepEqual([check.digits.matches(groups[0], 0), phone.pauses], [true, {}]);
  row.checks[0].nonce = base64Of(new Uint8Array(16));
  assert.deepEqual([await obstacleOf(phone.readCheck(seen)), phone.pauses], ['differs', { team: 'invalid_signature' }]);
  assert.equal(world.count('/approve'), 0);
});

test('digits that are not right, or not all there, let nobody in', async () => {
  const { world, phone, lin, own, next, requestId, seen } = await asked();
  await phone.startCheck(seen);
  // The other device shows nothing yet.
  assert.equal(await obstacleOf(phone.approve(seen, ['12345', '12345', '12345'])), 'mismatch');
  await next.check();
  await next.sync.pick(world.teamId, own.id);
  const groups = next.asking.digits.groups();
  const other = groups[2] === '00000' ? '11111' : '00000';
  for (const typed of [[groups[0], groups[1], other], groups.slice(0, 2), [], [...groups, groups[0]], [groups.join(' ')]]) {
    assert.equal(await obstacleOf(phone.approve(seen, typed)), 'mismatch', typed.join());
  }
  // Those digits are for one device, and another one that waits was not compared at all.
  const third = await newcomer(world, lin);
  await phone.sync.refresh();
  assert.equal(await obstacleOf(phone.approve(phone.waits(third.asking.requestId), groups)), 'check-over');
  assert.deepEqual([world.count('/approve'), world.alarms, phone.step(requestId)], [0, [], 'entering']);
  assert.equal(await obstacleOf(phone.approve(seen, groups)), '');
});

for (const [why, isLook, end] of [
  ['its ten minutes are up', true, async ({ world }) => { world.time += 10 * MINUTE; }],
  ['the server has lost it', false, async ({ row }) => { row.checks.length = 0; }],
]) {
  test(`comparing digits is over for good once ${why}`, async () => {
    const team = await comparing();
    const { world, phone, lin, requestId, row, seen, groups } = team;
    const checks = [...row.checks];
    await end(team);
    // A look by itself is no trouble: the page tells by the step.
    assert.equal(await obstacleOf(isLook ? phone.readCheck(seen) : phone.approve(seen, groups)), isLook ? '' : 'check-over');
    assert.equal(phone.step(requestId), 'over');
    // It stays so when the server has it again.
    row.checks = checks;
    world.time -= 10 * MINUTE;
    for (const isAnew of [false, true]) {
      if (isAnew) await phone.restart();
      assert.deepEqual([await obstacleOf(phone.approve(seen, groups)), await obstacleOf(phone.startCheck(seen)),
        await obstacleOf(phone.readCheck(seen)), phone.step(requestId)], ['check-over', 'check-over', '', 'over']);
      assert.equal(phone.team.checks.get(requestId).digits, null);
    }
    assert.deepEqual([world.count('/approve'), phone.pauses], [0, {}]);
    // Another device can still let it in, so it only goes off the list here.
    await phone.sync.putAside(world.teamId, requestId);
    await phone.sync.refresh();
    await phone.restart();
    await phone.sync.refresh();
    assert.deepEqual([phone.content.waiting, phone.step(requestId), row.status], [[], '', undefined]);
    // The next request of the same phone shows again.
    const newer = await askToJoin(world, lin);
    await phone.sync.refresh();
    assert.deepEqual(phone.content.waiting.map(({ requestId: id }) => id), [newer.requestId]);
  });
}

test('the clock of this phone does not say when the time is up', async () => {
  for (const hours of [-72, 72]) {
    const { world, phone, own, next, requestId } = await asked();
    phone.now += hours * HOUR;
    await phone.sync.refresh();
    const seen = phone.waits(requestId);
    await phone.startCheck(seen);
    await next.check();
    await next.sync.pick(world.teamId, own.id);
    await phone.approve(seen, next.asking.digits.groups());
    assert.equal(world.request(requestId).status, 'approved');
  }
});

test('a device that has picked another one is left to that one', async () => {
  const { world, phone, next, requestId, seen } = await asked();
  await world.check(requestId, world.computer);
  await next.check();
  await next.sync.pick(world.teamId, world.computer.id);
  assert.deepEqual(await obstacleBy(phone.startCheck(seen)), ['checked-elsewhere', '']);
  assert.deepEqual([phone.team.checks.size, phone.pauses, phone.waits(requestId)], [0, {}, seen]);
  // The same for somebody new, whom an admin has begun with.
  const other = await ownersPhone();
  const he = person('何佳');
  const heComputer = await other.world.join(he, { role: ADMIN });
  const row = await askToJoin(other.world, other.tang);
  await other.world.check(row.requestId, heComputer);
  row.revealedNonce = base64Of(new Uint8Array(16));
  await other.phone.sync.refresh();
  assert.deepEqual(await obstacleBy(other.phone.startCheck(other.phone.waits(row.requestId))), ['checked-elsewhere', he.id]);
  // Its ten minutes went by, and the other device cannot begin with anybody else for this request.
  other.world.time += 10 * MINUTE;
  assert.deepEqual(await obstacleBy(other.phone.startCheck(other.phone.waits(row.requestId))), ['checked-elsewhere', '']);
});

test('a phone that has answered a code compares no digits, and the code still works', async () => {
  const { world, phone, next, requestId, seen } = await asked();
  const { device, code } = await phone.readCode(next.code);
  world.answer = async (request) => (isPost('approve')(request) ? NO_NETWORK() : null);
  assert.equal(await obstacleOf(phone.approve(device, code)), 'unreached');
  world.answer = null;
  assert.deepEqual([await obstacleOf(phone.startCheck(seen)), phone.step(requestId)], ['answered-code', '']);
  assert.equal(await obstacleOf(phone.approve(device, code)), '');
});

test('a request that ends while digits are compared goes, and is told of when somebody let it in', async () => {
  for (const [end, obstacle, handled] of [
    [({ next, world }) => next.sync.withdraw(world.teamId), ['gone', ''], []],
    [({ world, requestId }) => world.approve(requestId, world.computer, 2), ['approved-already', ''], [true]],
    [({ world, requestId }) => world.act(world.computer, requestId, 'decline'), ['gone', ''], []],
  ]) {
    const team = await comparing();
    const { phone, requestId, seen } = team;
    await end(team);
    // It stays so for a page that asks again.
    for (let i = 0; i < 2; i++) {
      assert.deepEqual(await obstacleBy(phone.readCheck(seen)), obstacle);
      assert.deepEqual([phone.content.waiting, phone.step(requestId), phone.pauses,
        phone.content.handled.map(({ isApproved }) => isApproved)], [[], '', {}, handled]);
    }
  }
});

test('what a page asks for every few seconds says how it stands with the server', async () => {
  const { world, phone, seen } = await comparing();
  cut(world);
  assert.deepEqual([await obstacleOf(phone.readCheck(seen)), phone.team.connection], ['unreached', 'offline']);
  world.answer = async () => reply(401, { error: 'invalid_token' });
  assert.deepEqual([await obstacleOf(phone.readCheck(seen)), phone.team.connection], ['sign-in', 'signed-out']);
  world.answer = null;
  world.seen.length = 0;
  assert.deepEqual([await obstacleOf(phone.readCheck(seen)), phone.team.connection, world.seen.length], ['', 'online', 1]);
});

test('a page that waits for a device reads the team only when others wait than before', async () => {
  const { world, phone, lin } = await ownersPhone();
  /** How much was asked for, after which come those that wait and how it stands with the server. */
  const look = async () => {
    world.seen.length = 0;
    await phone.sync.checkWaiting(world.teamId);
    const isBrief = world.seen.length === 1 && world.seen[0].path.endsWith('/devices/requests');
    return [isBrief ? 'brief' : 'all', phone.content.waiting.map(({ requestId }) => requestId), phone.team.connection];
  };
  // It does not know who waited before the first time.
  assert.deepEqual([await look(), await look()], [['all', [], 'online'], ['brief', [], 'online']]);
  const { requestId: first } = await askToJoin(world, lin);
  assert.deepEqual([await look(), await look()], [['all', [first], 'online'], ['brief', [first], 'online']]);
  const { requestId: second } = await askToJoin(world, lin);
  // The list is told, and nothing after that.
  world.answer = async ({ path }) => (path.endsWith('/devices/requests') ? null : NO_NETWORK());
  assert.deepEqual(await look(), ['all', [first], 'offline']);
  world.answer = null;
  assert.deepEqual((await look())[0], 'all');
  assert.deepEqual([...(await look())[1]].sort(), [first, second].sort());
  // Nobody is gone because nobody answers.
  world.request(first).status = 'withdrawn';
  cut(world);
  assert.deepEqual([(await look())[2], phone.content.waiting.length], ['offline', 2]);
  world.answer = async () => reply(401, { error: 'invalid_token' });
  assert.deepEqual([(await look())[2], phone.content.waiting.length], ['signed-out', 2]);
  world.answer = null;
  assert.deepEqual([await look(), await look()], [['all', [second], 'online'], ['brief', [second], 'online']]);
});

test('whoever is out of the team finds that out while they wait for a device', async () => {
  const { world, chen, chenComputer } = await ownersPhone();
  const phone = new Phone(world, chen);
  await phone.holds(await world.addDevice(chen, chenComputer));
  await phone.sync.refresh();
  await phone.sync.checkWaiting(world.teamId);
  await world.remove(chen);
  await phone.sync.checkWaiting(world.teamId);
  assert.equal(phone.team.farewell.reason, 'removed');
  world.seen.length = 0;
  await phone.sync.checkWaiting('33333333-3333-4333-8333-333333333333');
  assert.equal(world.seen.length, 0);
});

test('a team that is paused is not looked at while a page waits for a device', async () => {
  const { world, phone } = await ownersPhone();
  await phone.sync.checkWaiting(world.teamId);
  await world.replaceLast(world.team);
  await phone.sync.refresh();
  assert.deepEqual(Object.keys(phone.pauses), ['team']);
  world.seen.length = 0;
  await phone.sync.checkWaiting(world.teamId);
  assert.equal(world.seen.length, 0);
});
