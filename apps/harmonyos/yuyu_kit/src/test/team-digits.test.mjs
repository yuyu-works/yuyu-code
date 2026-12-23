// How a new phone gets into a team by digits: both devices show the same ones, and nothing of the team is opened before
// the user has said so on this phone as well.

import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { inspect } from 'node:util';
import { parseTeamEnrollment, teamFingerprint } from '../main/ets/index.ts';
import { ADMIN, COMPUTER, newDevice, paymentsTeam, person, PHONE, TeamWorld } from './team-world.mjs';
import { base64Of, bytesOf } from './team-ids.mjs';
import { HOUR, MINUTE, reply } from './company-server.mjs';
import { cut, newcomer, newPhone, obstacleOf, Phone } from './team-phone.mjs';

const NO_NETWORK = () => { throw new Error('no network'); };
const isRevealing = ({ path }) => path.endsWith('/reveal');

/** The new phone has asked, and 唐棠's computer is ready to compare digits with it. */
async function offered() {
  const team = await newPhone();
  const { world, phone, computer } = team;
  await phone.ask('HUAWEI Mate 70');
  const { requestId } = phone.asking;
  await world.check(requestId, computer);
  await phone.check();
  return { ...team, requestId, row: world.request(requestId) };
}

/** The same with the digits on both screens. */
async function comparing() {
  const team = await offered();
  await team.phone.sync.pick(team.world.teamId, team.computer.id);
  return team;
}

/** 唐棠 is new in the team and has no other device. 林晓 lets the phone in with the computer. */
async function firstPhone(options) {
  const team = await paymentsTeam(options);
  const { world, tang } = team;
  world.invite(tang);
  const phone = new Phone(world, tang);
  await phone.sync.refresh();
  await phone.ask('HUAWEI Mate 70');
  const { requestId } = phone.asking;
  await world.check(requestId, world.computer);
  await phone.check();
  await phone.sync.pick(world.teamId, world.computer.id);
  return { ...team, phone, requestId, row: world.request(requestId) };
}

/** What a page shows of the team itself. */
const inside = ({ team, content }) => [
  team.approval, team.deviceId, content.keyState, content.devices.map(({ id }) => id),
  content.people.map(({ name, devices }) => [name, devices]), content.projects.map(({ name }) => name),
  content.waiting.length, content.handled.length,
];

test('both devices show the same digits, and the phone gives its part only to the one that was picked', async () => {
  const { world, phone, tang, computer, requestId, row } = await offered();
  assert.deepEqual([phone.asking.step, phone.asking.digits, phone.asking.isConfirmed], ['offered', null, false]);
  assert.deepEqual(phone.asking.checkers, [{
    deviceId: computer.id, accountId: tang.id, isMine: true, kind: 'computer',
    fingerprint: await teamFingerprint(computer.sign, computer.kem), expiresAt: row.checks[0].expiresAt,
  }]);
  const offers = phone.asking.checkers;
  assert.equal(row.revealedNonce, undefined);
  await phone.sync.pick(world.teamId, computer.id);
  const groups = phone.asking.digits.groups();
  assert.deepEqual([phone.asking.step, phone.asking.checkers, groups.length, groups.every((part) => /^\d{5}$/.test(part))],
    ['comparing', offers, 3, true]);
  assert.equal(groups.join(' '), await world.digits(requestId, computer));
  // Nobody reads them out of a print.
  for (const print of [inspect(phone.sync, { depth: Infinity }), JSON.stringify(phone.sync.teams()), `${phone.asking.digits}`]) {
    assert.equal(groups.every((part) => print.includes(part)), false);
  }
  await phone.sync.answer(world.teamId, requestId, true);
  assert.deepEqual([phone.asking.step, phone.asking.isConfirmed, phone.team.approval], ['comparing', true, 'none']);
  await world.approve(requestId, computer, 2);
  await phone.check();
  assert.deepEqual([phone.team.approval, phone.team.deviceId, phone.asking, phone.content.keyState],
    ['approved', row.deviceId, null, 'open']);
});

for (const isSame of [true, false]) {
  test(`an approval waits for the user to say ${isSame ? 'yes' : 'no'}`, async () => {
    const { world, phone, computer, requestId, row } = await comparing();
    const { asking } = phone;
    const before = inside(phone);
    await world.approve(requestId, computer, 2);
    const isUnchanged = () => {
      assert.deepEqual(inside(phone), before);
      assert.deepEqual([{ ...phone.asking, digits: null }, phone.asking.digits.groups()],
        [{ ...asking, digits: null }, asking.digits.groups()]);
      assert.equal(world.count('/envelopes/'), 0);
    };
    await phone.check();
    isUnchanged();
    // Only the user can say more, so nobody is asked again and again.
    world.seen.length = 0;
    await phone.check();
    assert.deepEqual(world.seen, []);
    await phone.sync.refresh();
    isUnchanged();
    await phone.restart();
    isUnchanged();
    // Taking it back, or asking once more, does not get past the question. Nor does time.
    world.time += HOUR;
    phone.now += HOUR;
    await phone.sync.refresh();
    await phone.sync.withdraw(world.teamId);
    await phone.ask('HUAWEI Mate 70');
    isUnchanged();
    assert.equal(world.requests.length, 1);
    await phone.sync.answer(world.teamId, requestId, isSame);
    if (isSame) {
      assert.deepEqual([phone.team.approval, phone.team.deviceId, phone.content.keyState, world.alarms],
        ['approved', row.deviceId, 'open', []]);
      return;
    }
    assert.deepEqual([phone.team.approval, phone.asking.step, phone.asking.end.reason, phone.asking.digits],
      ['none', 'over', 'mismatch', null]);
    assert.deepEqual([(await phone.saved()).keys.request, world.count('/envelopes/'), world.alarms],
      [null, 0, [['invalid_signature', '', undefined]]]);
    await phone.restart();
    await phone.sync.refresh();
    assert.deepEqual([phone.team.approval, phone.asking.end.reason], ['none', 'mismatch']);
    // Asking again works, and by digits only.
    await phone.ask('HUAWEI Mate 70');
    assert.deepEqual([phone.asking.step, phone.asking.isScannable, world.requests.length], ['waiting', false, 2]);
  });
}

test('a yes that came first may still become a no, and nothing else', async () => {
  const { world, phone, computer, requestId } = await comparing();
  await phone.sync.answer(world.teamId, requestId, true);
  await phone.restart();
  assert.deepEqual([phone.asking.step, phone.asking.isConfirmed], ['comparing', true]);
  await phone.sync.answer(world.teamId, requestId, false);
  assert.equal(phone.asking.end.reason, 'mismatch');
  await world.approve(requestId, computer, 2).catch(() => {});
  await phone.sync.refresh();
  assert.equal(phone.team.approval, 'none');
  assert.equal(await obstacleOf(phone.sync.answer(world.teamId, requestId, true)), 'gone');
});

test('what the user says holds without the server, which hears of it later', async () => {
  const no = await comparing();
  cut(no.world);
  await no.phone.sync.answer(no.world.teamId, no.requestId, false);
  const isOver = () => assert.deepEqual([no.phone.asking.step, no.phone.asking.end.reason], ['over', 'mismatch']);
  isOver();
  assert.equal((await no.phone.saved()).keys.request, null);
  await no.phone.restart();
  isOver();
  assert.deepEqual([no.row.status, no.world.alarms], [undefined, []]);
  // The network lets some of it through at first.
  no.world.answer = async ({ method }) => (method === 'GET' ? null : NO_NETWORK());
  await no.phone.sync.refresh();
  isOver();
  assert.deepEqual([no.row.status, no.world.alarms, no.phone.content.waiting], [undefined, [], []]);
  no.world.answer = null;
  await no.phone.sync.refresh();
  isOver();
  assert.deepEqual([no.row.status, no.world.alarms], ['withdrawn', [['invalid_signature', '', undefined]]]);
  no.world.seen.length = 0;
  await no.phone.sync.refresh();
  assert.deepEqual([no.world.count('/security-alarms'), no.world.seen.filter(({ method }) => method !== 'GET')], [0, []]);

  const yes = await comparing();
  cut(yes.world);
  await yes.phone.sync.answer(yes.world.teamId, yes.requestId, true);
  assert.deepEqual([yes.phone.asking.isConfirmed, yes.phone.team.approval], [true, 'none']);
  await yes.phone.restart();
  assert.equal(yes.phone.asking.isConfirmed, true);
  yes.world.answer = null;
  await yes.world.approve(yes.requestId, yes.computer, 2);
  await yes.phone.sync.refresh();
  assert.equal(yes.phone.team.approval, 'approved');
});

test('a choice that cannot be written down is none', async () => {
  const { world, phone, computer, row } = await offered();
  phone.files.fails = (step) => step.startsWith('write');
  assert.equal(await obstacleOf(phone.sync.pick(world.teamId, computer.id)), 'cannot-keep');
  await phone.check().catch(() => {});
  assert.deepEqual([phone.asking.step, phone.asking.checkers.length, row.revealedNonce], ['offered', 1, undefined]);
  phone.files.fails = () => false;
  // The server hears of it only once it is written down, also from whatever else goes on.
  let goOn;
  const held = new Promise((resolve) => { goOn = resolve; });
  phone.files.waits = (step) => (step.startsWith('write') ? held : null);
  const work = [phone.sync.pick(world.teamId, computer.id), phone.sync.refresh()];
  for (let i = 0; i < 300; i++) await new Promise(setImmediate);
  assert.deepEqual([phone.asking.step, row.revealedNonce], ['revealing', undefined]);
  goOn();
  await Promise.all(work);
  assert.deepEqual([phone.asking.step, typeof row.revealedNonce], ['comparing', 'string']);
});

test('a word that cannot be written down is not taken for one', async () => {
  const { world, phone, computer, requestId } = await comparing();
  phone.files.fails = (step) => step.startsWith('write');
  assert.equal(await obstacleOf(phone.sync.answer(world.teamId, requestId, true)), 'cannot-keep');
  assert.equal(phone.asking.isConfirmed, false);
  await world.approve(requestId, computer, 2);
  await phone.sync.refresh().catch(() => {});
  assert.equal(phone.team.approval, 'none');
  phone.files.fails = () => false;
  await phone.sync.answer(world.teamId, requestId, true);
  assert.equal(phone.team.approval, 'approved');
});

for (const isLostOnTheWayBack of [true, false]) {
  test(`digits show once the network is back, ${isLostOnTheWayBack ? 'after' : 'before'} the server has its part`, async () => {
    const { world, phone, computer, requestId } = await offered();
    world.answer = async (request, who) => {
      if (isLostOnTheWayBack && isRevealing(request)) await world.route(request, who);
      return isLostOnTheWayBack && !isRevealing(request) ? null : NO_NETWORK();
    };
    await phone.sync.pick(world.teamId, computer.id);
    const isWaiting = () => assert.deepEqual([phone.asking.step, phone.asking.digits, phone.asking.checkers.length],
      ['revealing', null, 1]);
    isWaiting();
    assert.equal(phone.team.connection, 'offline');
    await phone.restart();
    isWaiting();
    await phone.sync.refresh();
    if (!isLostOnTheWayBack) isWaiting();
    world.answer = null;
    await phone.check();
    assert.deepEqual([phone.asking.step, phone.asking.requestId, world.requests.length], ['comparing', requestId, 1]);
    assert.equal(phone.asking.digits.groups().join(' '), await world.digits(requestId, computer));
  });
}

test('digits show for an approval that was faster', async () => {
  const { world, phone, computer, requestId } = await offered();
  world.answer = async (request, who) => {
    if (!isRevealing(request)) return null;
    await world.route(request, who);
    return NO_NETWORK();
  };
  await phone.sync.pick(world.teamId, computer.id);
  assert.equal(phone.asking.step, 'revealing');
  await world.approve(requestId, computer, 2);
  await phone.sync.refresh();
  assert.deepEqual([phone.asking.step, phone.team.approval], ['comparing', 'none']);
  assert.equal(phone.asking.digits.groups().join(' '), await world.digits(requestId, computer));
  await phone.sync.answer(world.teamId, requestId, true);
  assert.equal(phone.team.approval, 'approved');
});

for (const isConfirmed of [true, false]) {
  test(`only the device that was picked counts, ${isConfirmed ? 'after' : 'before'} the user said yes`, async () => {
    const { world, phone, tang, computer, requestId } = await comparing();
    const other = await world.addDevice(tang, computer, { kind: COMPUTER });
    if (isConfirmed) await phone.sync.answer(world.teamId, requestId, true);
    await world.approve(requestId, other, 2);
    await phone.sync.refresh();
    assert.deepEqual([phone.team.approval, phone.asking.end.reason, (await phone.saved()).keys.request],
      ['none', 'unproven', null]);
    assert.deepEqual([world.alarms, world.count('/envelopes/')], [[['invalid_signature', '', undefined]], 0]);
  });
}

test('there is one device to compare digits with, and never another', async () => {
  const { world, phone, tang, computer, requestId } = await offered();
  const other = await world.addDevice(tang, computer, { kind: COMPUTER });
  await world.check(requestId, other);
  await phone.sync.refresh();
  assert.deepEqual(phone.asking.checkers.map(({ deviceId }) => deviceId), [computer.id, other.id]);
  await phone.sync.pick(world.teamId, other.id);
  const { asking } = phone;
  assert.equal(await obstacleOf(phone.sync.pick(world.teamId, computer.id)), 'gone');
  await phone.sync.pick(world.teamId, other.id);
  assert.deepEqual([phone.asking.checkers, phone.asking.digits.groups()], [asking.checkers, asking.digits.groups()]);
  assert.equal(phone.asking.digits.groups().join(' '), await world.digits(requestId, other));
  assert.equal(world.seen.filter(isRevealing).length, 1);
});

for (const method of [2, 4]) {
  test(`digits that nobody saw let nobody in, by way ${method}`, async () => {
    const { world, phone, tang } = await (method === 2 ? newPhone() : paymentsTeam().then(async (team) => {
      team.world.invite(team.tang);
      return { ...team, phone: new Phone(team.world, team.tang) };
    }));
    await phone.ask('HUAWEI Mate 70');
    const { requestId } = phone.asking;
    const approver = method === 2 ? world.deviceOf(tang) : world.computer;
    await world.check(requestId, approver);
    await world.approve(requestId, approver, method);
    await phone.sync.refresh();
    assert.deepEqual([phone.team.approval, phone.asking.end.reason, world.alarms, world.count('/envelopes/')],
      ['none', 'unproven', [['invalid_signature', '', undefined]], 0]);
  });
}

test('the picked device keeps its part of the digits', async () => {
  for (const change of [
    (row) => { row.checks[0].nonce = base64Of(randomBytes(16)); },
    (row, world, lin) => { row.checks[0].deviceId = lin.id; row.checks[0].by = lin.owner; },
  ]) {
    const { world, phone, requestId, row } = await comparing();
    change(row, world, world.computer);
    const isSameDevice = row.checks[0].deviceId !== world.computer.id;
    await phone.check();
    assert.deepEqual([phone.asking.end.reason, phone.asking.requestId],
      isSameDevice ? ['unproven', ''] : ['timed-out', requestId]);
    await phone.sync.refresh();
    assert.deepEqual(world.alarms, isSameDevice ? [['invalid_signature', '', undefined]] : []);
  }
});

test('only the server says that the time is up', async () => {
  const { world, phone, computer, requestId } = await comparing();
  cut(world);
  phone.now += HOUR;
  for (let i = 0; i < 2; i++) await phone.check();
  assert.deepEqual([phone.asking.step, phone.asking.end], ['comparing', null]);
  world.answer = null;
  await phone.check();
  assert.deepEqual([phone.asking.step, phone.asking.end], ['comparing', null]);
  world.time += 11 * MINUTE;
  await phone.check();
  const isOver = () => assert.deepEqual([phone.asking.step, phone.asking.end.reason, phone.asking.requestId, phone.asking.digits],
    ['over', 'timed-out', requestId, null]);
  isOver();
  await phone.restart();
  isOver();
  await phone.sync.refresh();
  isOver();
  // It asks anew, and a code does as well as before.
  await phone.ask('HUAWEI Mate 70');
  assert.deepEqual([world.request(requestId).status, world.requests.length, phone.asking.step, phone.asking.isScannable],
    ['withdrawn', 2, 'waiting', true]);
  assert.equal(await obstacleOf(phone.sync.pick(world.teamId, computer.id)), 'gone');
});

test('the time is up for a device that nobody picked, and not for the next one', async () => {
  const { world, phone, tang, computer, requestId } = await offered();
  world.time += 11 * MINUTE;
  await phone.check();
  assert.deepEqual([phone.asking.step, phone.asking.end.reason, phone.asking.checkers], ['over', 'timed-out', []]);
  assert.equal(await obstacleOf(phone.sync.pick(world.teamId, computer.id)), 'gone');
  const other = await world.addDevice(tang, computer, { kind: COMPUTER });
  await world.check(requestId, other);
  await phone.check();
  assert.deepEqual([phone.asking.step, phone.asking.end, phone.asking.checkers.map(({ deviceId }) => deviceId)],
    ['offered', null, [other.id]]);
});

for (const saidYes of [true, false]) {
  test(`an approval in the last moment counts, ${saidYes ? 'after' : 'before'} the user said yes`, async () => {
    const { world, phone, computer, requestId } = await comparing();
    if (saidYes) await phone.sync.answer(world.teamId, requestId, true);
    world.time += 11 * MINUTE;
    await phone.check();
    assert.equal(phone.asking.end.reason, 'timed-out');
    // It was in time by the server's clock, and only its answer came late.
    await world.approve(requestId, computer, 2);
    await phone.ask('HUAWEI Mate 70');
    if (!saidYes) {
      assert.deepEqual([phone.team.approval, phone.asking.step, phone.asking.end, phone.asking.digits.groups().join(' ')],
        ['none', 'comparing', null, await world.digits(requestId, computer)]);
      await phone.sync.answer(world.teamId, requestId, true);
    }
    assert.deepEqual([phone.team.approval, phone.asking, world.requests.length], ['approved', null, 1]);
  });
}

test('nobody is offered whom the record does not name for it', async () => {
  const { world, phone, chen, chenComputer, tang, computer, requestId, row } = await offered();
  const stranger = await newDevice(tang, COMPUTER);
  const old = await world.addDevice(tang, computer, { kind: PHONE });
  const gone = await world.addDevice(tang, computer, { kind: PHONE });
  await world.revoke(gone);
  const real = row.checks[0];
  const check = (device, more = {}) => ({ ...real, deviceId: device.id, by: device.owner, ...more });
  // 林晓 runs the team, and still leaves this to 唐棠's own devices.
  row.checks = [check(world.computer), check(chenComputer), check(old, { expiresAt: world.time - 1 }), real];
  await phone.check();
  await phone.sync.refresh();
  assert.deepEqual(phone.asking.checkers.map(({ deviceId }) => deviceId), [computer.id]);
  assert.equal(await obstacleOf(phone.sync.pick(world.teamId, chenComputer.id)), 'gone');
  // What the server says of a device has to be what the record has.
  const shown = (change) => async (request, who) => {
    const answer = await world.route(request, who);
    if (!/\/devices\/requests\/[^/]+$/.test(request.path)) return answer;
    const state = JSON.parse(answer.body);
    change(state.challenges);
    return reply(200, state);
  };
  for (const change of [
    (rows) => { for (const one of rows) one.signPk = base64Of(stranger.sign); },
    (rows) => { for (const one of rows) one.kemPk = base64Of(stranger.kem); },
    (rows) => { for (const one of rows) one.approverAccountId = chen.id; },
    (rows) => { for (const one of rows) one.approverDeviceId = chenComputer.id; },
    (rows) => {
      for (const one of rows) {
        Object.assign(one, { approverDeviceId: gone.id, signPk: base64Of(gone.sign), kemPk: base64Of(gone.kem) });
      }
    },
    (rows) => { for (const one of rows) one.nonce = base64Of(randomBytes(15)); },
  ]) {
    world.answer = shown(change);
    await phone.check();
    assert.deepEqual([phone.asking.step, phone.asking.checkers], ['waiting', []]);
  }
  // One that nobody knows is looked for in the record, and not again and again.
  world.answer = shown((rows) => { for (const one of rows) one.approverDeviceId = stranger.id; });
  world.seen.length = 0;
  for (let i = 0; i < 3; i++) await phone.check();
  assert.equal(world.seen.filter(({ path }) => /teams\/[^/]+\/chain/.test(path)).length, 1);
  world.answer = null;
  await phone.check();
  assert.deepEqual([phone.asking.step, phone.asking.requestId, phone.asking.checkers.length], ['offered', requestId, 1]);
});

test('a device that the record has had only since is offered', async () => {
  const { world, phone, tang, computer, row } = await offered();
  const next = await world.addDevice(tang, computer, { kind: COMPUTER });
  row.checks = [];
  await world.check(row.requestId, next);
  await phone.check();
  assert.deepEqual(phone.asking.checkers.map(({ deviceId }) => deviceId), [next.id]);
});

test('the record is read again once for somebody who may not compare digits by the one here', async () => {
  const { world, phone, computer, chen, chenComputer } = await newPhone();
  await phone.ask('HUAWEI Mate 70');
  const { requestId } = phone.asking;
  const row = world.request(requestId);
  const chainsRead = () => world.count(`${world.teamId}/chain/`);
  // 陈默 does not run the team.
  const checkBy = (time) => ({
    deviceId: chenComputer.id, by: chen, nonce: base64Of(randomBytes(16)), expiresAt: world.time + time,
  });
  row.checks = [checkBy(-1)];
  world.seen.length = 0;
  await phone.check();
  assert.equal(chainsRead(), 0);
  row.checks = [checkBy(HOUR)];
  for (let i = 0; i < 3; i++) await phone.check();
  await phone.sync.refresh();
  assert.deepEqual([phone.asking.checkers, chainsRead()], [[], 2]);
  // 林晓 may once 唐棠 has no other device. The phone has not read that yet.
  await world.revoke(computer);
  row.checks = [];
  await world.check(requestId, world.computer);
  world.seen.length = 0;
  for (let i = 0; i < 3; i++) await phone.check();
  assert.deepEqual([phone.asking.checkers.map(({ deviceId }) => deviceId), chainsRead()], [[world.computer.id], 1]);
  // One that may takes no other look.
  const other = await newcomer(world, chen, 'HUAWEI Mate 70');
  await world.check(other.asking.requestId, chenComputer);
  world.seen.length = 0;
  await other.check();
  assert.deepEqual([other.asking.checkers.map(({ deviceId }) => deviceId), chainsRead()], [[chenComputer.id], 0]);
});

test('managers let in the first device of somebody, and nobody lets in the owner', async () => {
  const { world, phone, lin, chen, chenComputer, tang, requestId, row } = await firstPhone();
  assert.deepEqual(phone.asking.checkers.map(({ accountId, isMine }) => [accountId, isMine]), [[lin.id, false]]);
  assert.equal(phone.content.names[lin.id], '林晓');
  assert.equal(phone.asking.digits.groups().join(' '), await world.digits(requestId, world.computer));
  const other = new Phone(world, tang);
  await other.ask('');
  const second = world.requests.at(-1);
  second.checks = [{ ...row.checks[0], deviceId: chenComputer.id, by: chen }];
  await other.check();
  assert.deepEqual(other.asking.checkers, []);
  const he = person('何苗');
  const hesComputer = await world.join(he, { role: ADMIN });
  await world.check(second.requestId, hesComputer);
  await other.check();
  assert.deepEqual(other.asking.checkers.map(({ accountId }) => accountId), [he.id]);
  const owners = new Phone(world, lin);
  await owners.ask('');
  world.requests.at(-1).checks = [{ ...row.checks[0], deviceId: hesComputer.id, by: he }];
  await owners.check();
  assert.deepEqual(owners.asking.checkers, []);
  // Also not when there is no device of the owner's left. That takes the recovery code.
  await world.revoke(world.computer);
  await owners.sync.refresh();
  assert.deepEqual([owners.asking.step, owners.asking.checkers, owners.pauses], ['waiting', [], {}]);
});

test('nothing is offered that the server alone made up', async () => {
  // It shows a team of its own under the same names, whose owner lets the phone in.
  const { world, tang } = await paymentsTeam();
  const fake = await TeamWorld.start(world.owner, { instanceId: world.instanceId, teamId: world.teamId });
  fake.invite(tang);
  const phone = new Phone(fake, tang);
  await phone.ask('HUAWEI Mate 70');
  const { requestId } = phone.asking;
  await fake.check(requestId, fake.computer);
  await phone.check();
  await phone.sync.pick(fake.teamId, fake.computer.id);
  // 林晓's own screen has other digits, so 唐棠 says no.
  const { revealedNonce, ...row } = fake.request(requestId);
  world.requests.push({ ...row, checks: [] });
  await world.check(requestId, world.computer);
  world.request(requestId).revealedNonce = revealedNonce;
  assert.notEqual(phone.asking.digits.groups().join(' '), await world.digits(requestId, world.computer));
  await fake.approve(requestId, fake.computer, 4);
  await phone.sync.refresh();
  assert.equal(phone.team.approval, 'none');
  await phone.sync.answer(fake.teamId, requestId, false);
  assert.deepEqual([phone.team.approval, phone.asking.end.reason, fake.count('/envelopes/')], ['none', 'mismatch', 0]);
  await phone.sync.refresh();
  assert.deepEqual([phone.team.approval, fake.alarms], ['none', [['invalid_signature', '', undefined]]]);
});

test('keys that the record has under another name let nobody in', async () => {
  const { world, phone, requestId, row } = await firstPhone();
  await phone.sync.answer(world.teamId, requestId, true);
  const { sign, kem } = parseTeamEnrollment(bytesOf(row.body));
  await world.admit({ sign, kem, kind: PHONE, id: row.deviceId, owner: person('周宁') }, { request: requestId });
  await phone.sync.refresh();
  assert.deepEqual([phone.team.approval, phone.asking.end?.reason, world.alarms, world.count('/envelopes/')],
    ['none', 'unproven', [['invalid_signature', '', undefined]], 0]);
});

for (const isRight of [true, false]) {
  test(`a team that somebody else let the phone into is looked at first, and it is ${isRight ? 'right' : 'wrong'}`, async () => {
    const { world, phone, lin, requestId, row } = await firstPhone({ company: true });
    const before = inside(phone);
    await world.approve(requestId, world.computer, 4);
    await phone.sync.answer(world.teamId, requestId, true);
    const fingerprint = await teamFingerprint(world.companyKeys.signPublicKey, world.companyKeys.kemPublicKey);
    const isLookedAt = () => {
      assert.deepEqual([phone.asking.step, phone.asking.isConfirmed, phone.asking.facts], ['reviewing', false, {
        ownerId: lin.id, approverId: lin.id, recovery: { isByCompany: true, fingerprint }, wasPreviewed: false,
      }]);
      assert.deepEqual([inside(phone), world.count('/envelopes/')], [before, 0]);
    };
    isLookedAt();
    await phone.restart();
    isLookedAt();
    await phone.sync.refresh();
    isLookedAt();
    await phone.sync.review(world.teamId, requestId, isRight);
    if (isRight) {
      assert.deepEqual([phone.team.approval, phone.team.deviceId, phone.asking], ['approved', row.deviceId, null]);
      assert.equal(phone.content.keyState, 'open');
      return;
    }
    assert.deepEqual([phone.team.approval, phone.asking, (await phone.saved()).keys.request, world.count('/envelopes/')],
      ['none', null, null, 0]);
    // Nothing failed a check, so there is no alarm. The next time takes digits.
    await phone.sync.refresh();
    assert.deepEqual(world.alarms, []);
    await phone.ask('HUAWEI Mate 70');
    assert.equal(phone.asking.isScannable, false);
  });
}

test('a team that has changed since is looked at again', async () => {
  const { world, phone, chen, requestId } = await firstPhone({ company: true });
  await phone.sync.answer(world.teamId, requestId, true);
  await world.approve(requestId, world.computer, 4);
  await phone.sync.refresh();
  assert.equal(phone.asking.step, 'reviewing');
  await world.companyTransfer(chen);
  // Said of the owner before, so it is not said of this one.
  await phone.sync.review(world.teamId, requestId, true);
  assert.deepEqual([phone.team.approval, phone.asking.step, phone.asking.isConfirmed, phone.asking.facts.ownerId],
    ['none', 'reviewing', false, chen.id]);
  await phone.sync.review(world.teamId, requestId, true);
  assert.equal(phone.team.approval, 'approved');
});

test('an approval that the server lost with its last backup is waited for, and another one may take its place', async () => {
  const { world, phone, requestId, row } = await firstPhone({ company: true });
  await phone.sync.answer(world.teamId, requestId, true);
  await world.approve(requestId, world.computer, 4);
  await phone.sync.refresh();
  await phone.sync.refresh();
  assert.equal(phone.asking.step, 'reviewing');
  world.goBack(world.team, 1);
  row.status = undefined;
  await phone.sync.refresh();
  assert.deepEqual([phone.pauses, phone.asking.step, phone.team.approval], [{}, 'reviewing', 'none']);
  await world.approve(requestId, world.computer, 4);
  await phone.sync.refresh();
  assert.deepEqual([phone.asking.step, phone.asking.isConfirmed, phone.team.approval], ['reviewing', false, 'none']);
  await phone.sync.review(world.teamId, requestId, true);
  assert.equal(phone.team.approval, 'approved');
});

test('an approval that was taken back is over', async () => {
  const { world, phone, computer, requestId, row } = await comparing();
  await world.approve(requestId, computer, 2);
  await phone.sync.refresh();
  assert.equal(phone.asking.step, 'comparing');
  await world.revoke(world.devices.find(({ id }) => id === row.deviceId));
  await phone.sync.refresh();
  assert.deepEqual([phone.team.approval, phone.asking.end.reason, world.alarms], ['none', 'expired', []]);
});

test('nobody picks or says yes in a paused team, and a no always counts', async () => {
  for (const step of ['offered', 'comparing']) {
    const { world, phone, computer, requestId } = await (step === 'offered' ? offered() : comparing());
    await world.join(person('周宁'));
    world.team.rows.at(-1).receipt = world.team.rows[0].receipt;
    await phone.sync.refresh();
    assert.deepEqual([phone.pauses, phone.asking.step], [{ team: 'invalid_receipt' }, step]);
    if (step === 'offered') {
      assert.equal(await obstacleOf(phone.sync.pick(world.teamId, computer.id)), 'paused');
      assert.equal(world.request(requestId).revealedNonce, undefined);
      continue;
    }
    assert.equal(await obstacleOf(phone.sync.answer(world.teamId, requestId, true)), 'paused');
    assert.equal(phone.asking.isConfirmed, false);
    await phone.sync.answer(world.teamId, requestId, false);
    assert.deepEqual([phone.asking.end.reason, (await phone.saved()).keys.request], ['mismatch', null]);
  }
});

test('an answer is for the request that was on the screen', async () => {
  const { world, phone, computer, requestId } = await comparing();
  await phone.sync.withdraw(world.teamId);
  await phone.ask('HUAWEI Mate 70');
  await world.check(phone.asking.requestId, computer);
  await phone.check();
  await phone.sync.pick(world.teamId, computer.id);
  for (const isSame of [true, false]) {
    assert.equal(await obstacleOf(phone.sync.answer(world.teamId, requestId, isSame)), 'gone');
    assert.equal(await obstacleOf(phone.sync.review(world.teamId, requestId, isSame)), 'gone');
  }
  assert.deepEqual([phone.asking.step, phone.asking.isConfirmed], ['comparing', false]);
});

test('a no that the app was stopped at never becomes a code', async () => {
  let isDone = false;
  for (let last = 0; !isDone; last++) {
    const { world, phone, requestId } = await comparing();
    let steps = 0;
    phone.files.fails = (step) => !/^(read|list)/.test(step) && ++steps > last;
    await phone.sync.answer(world.teamId, requestId, false).catch(() => {});
    assert.equal(phone.asking.end.reason, 'mismatch');
    isDone = steps <= last;
    phone.files.fails = () => false;
    await phone.restart();
    // Either nobody has said anything yet, or it is all there.
    const { marks, keys } = await phone.saved();
    assert.deepEqual([phone.asking.step, marks.needsDigits],
      last === 0 ? ['comparing', false] : ['over', true]);
    assert.equal(keys.request === null, last > 0);
    assert.ok(last < 20);
  }
});
