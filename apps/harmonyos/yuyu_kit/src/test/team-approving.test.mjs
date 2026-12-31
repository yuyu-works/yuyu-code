// How a phone that is in a team lets the user's next device in by its code, and what gets in the way of that.

import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { inspect } from 'node:util';
import {
  decodeTeamCbor, parseTeamCommit, readTeamScanCode, signTeamBody, TeamCborValue, TeamSecret,
} from '../main/ets/index.ts';
import { ADMIN, askToJoin, person, PHONE, TeamWorld } from './team-world.mjs';
import { base64Of, bytesOf, idText } from './team-ids.mjs';
import { DAY, HOUR, MINUTE, reply } from './company-server.mjs';
import { cut, newcomer, obstacleBy, obstacleOf, ownersPhone, Phone } from './team-phone.mjs';

const NO_NETWORK = () => { throw new Error('no network'); };
const SIGN_IN_PAGE = '<html>Sign in to the network</html>';

/** 林晓 has a phone in the team, and a new one that shows its code. */
async function codeShown(options) {
  const team = await ownersPhone(options);
  const next = await newcomer(team.world, team.lin);
  return { ...team, next, code: next.code, requestId: next.asking.requestId };
}

/** The same once the phone in the team has read that code. */
async function codeRead(options) {
  const team = await codeShown(options);
  return { ...team, scan: await team.phone.readCode(team.code) };
}

/** What a phone has done to the server beside asking, in order. */
const writes = ({ seen }) => seen.filter(({ method }) => method !== 'GET').map(({ path }) => path.split('/').at(-1));

/** Answers what `isIt` picks out in the server's place, as often as `answers` has something. */
function instead(world, isIt, ...answers) {
  world.answer = async (request) => (isIt(request) && answers.length > 0 ? answers.shift()(request) : null);
}

const isOne = ({ method, path }) => method === 'GET' && /\/devices\/requests\/[^/]+$/.test(path);
const isPost = (action) => ({ method, path }) => method === 'POST' && path.endsWith(`/${action}`);

test('a code leads to the device that shows it, whoever else waits', async () => {
  const { world, phone, lin, next } = await codeShown();
  const other = await newcomer(world, lin);
  await phone.sync.refresh();
  assert.equal(phone.content.waiting.length, 2);
  world.seen.length = 0;
  for (const shown of [next, other]) {
    const { result, teamId, device, code } = await phone.readCode(shown.code);
    assert.deepEqual([result, teamId, device.requestId, device.fingerprint, device.accountId],
      ['device', world.teamId, shown.asking.requestId, shown.asking.fingerprint, lin.id]);
    // The part of it that only the two devices know is in no print.
    for (const print of [inspect(code, { depth: Infinity }), JSON.stringify({ code }), `${code}`]) {
      assert.equal(/Uint8Array|secret/.test(print) || print.includes(shown.code.split('.').at(-1)), false, print);
    }
  }
  assert.deepEqual([writes(world), phone.pauses], [[], {}]);
});

for (const [why, end] of [
  ['its phone has asked again', async ({ next, world }) => {
    await next.sync.withdraw(world.teamId);
    await next.ask();
  }],
  ['48 hours went by', async ({ world }) => { world.time += 48 * HOUR; }],
  ['the user turned it down elsewhere', ({ world, requestId }) => world.act(world.computer, requestId, 'decline')],
  ['the server has lost it', async ({ world }) => { world.requests.length = 0; }],
]) {
  test(`a code is no good any more once ${why}`, async () => {
    const team = await codeShown();
    const { world, phone, code } = team;
    await phone.sync.refresh();
    await end(team);
    world.seen.length = 0;
    const { result, device } = await phone.readCode(code);
    assert.deepEqual([result, device, writes(world), phone.pauses], ['expired', null, [], {}]);
  });
}

test('a device that was let in since is told of as such', async () => {
  const { world, phone, code, requestId } = await codeShown();
  let looks = 0;
  world.answer = async (request) => {
    if (isOne(request) && looks++ === 0) {
      // Between the look at the record and the one at the request.
      await world.readCode(code, world.computer);
      await world.approve(requestId, world.computer, 1);
    }
    return null;
  };
  assert.equal((await phone.readCode(code)).result, 'approved');
  assert.deepEqual([(await phone.readCode(code)).result, phone.content.devices.length], ['approved', 3]);
});

test('other codes are told apart from those for a team that is here', async () => {
  const { world, phone, lin, next, code } = await codeShown();
  const otherTeam = await TeamWorld.start(lin, { instanceId: world.instanceId });
  const otherServer = await TeamWorld.start(lin, { teamId: world.teamId });
  world.seen.length = 0;
  const codes = [
    'https://example.com/', '', code.slice(0, -1), code.split('.')[0], `${code}.x`,
    (await newcomer(otherTeam, lin)).code, (await newcomer(otherServer, lin)).code,
  ];
  for (const text of codes) {
    assert.deepEqual(await phone.readCode(text), { result: 'unknown', teamId: '', device: null, code: null }, text);
  }
  assert.deepEqual([world.seen, phone.pauses], [[], {}]);
  // A phone that is not in the team lets nobody in.
  const { result, device } = await next.readCode((await newcomer(world, lin)).code);
  assert.deepEqual([result, device], ['not-in', null]);
});

test('a phone that is out of a team reads no codes for it', async () => {
  const { world, phone, own, code } = await codeShown();
  await world.revoke(own);
  await phone.sync.refresh();
  assert.equal(phone.team.farewell.reason, 'revoked');
  world.seen.length = 0;
  assert.deepEqual([(await phone.readCode(code)).result, world.seen], ['unknown', []]);
});

test('the code of somebody else lets nobody in', async () => {
  const { world, phone, tang, chen, chenComputer } = await ownersPhone();
  world.invite(tang);
  const theirs = await newcomer(world, tang);
  const { requestId, fingerprint } = theirs.asking;
  world.seen.length = 0;
  const { result, device, code } = await phone.readCode(theirs.code);
  assert.deepEqual([result, device.requestId, device.fingerprint, code], ['other', requestId, fingerprint, null]);
  assert.equal(await obstacleOf(phone.approve(device, readTeamScanCode(theirs.code))), 'refused');
  assert.deepEqual([writes(world), phone.pauses], [[], {}]);
  // 陈默 runs nothing in the team, and is not told more than that it is another account's.
  const chens = new Phone(world, chen);
  await chens.holds(await world.addDevice(chen, chenComputer));
  await chens.sync.refresh();
  const scan = await chens.readCode(theirs.code);
  assert.deepEqual([scan.result, scan.device], ['other', null]);
});

/** Puts another device in the place of the one that asked, under the same name. */
async function replaceRequest(world, who, requestId) {
  world.requests = world.requests.filter((row) => row.requestId !== requestId);
  return askToJoin(world, who, { id: requestId });
}

/** The same request of the same device, which signs something else now. */
async function signAgain(world, row, asking) {
  const { device } = asking;
  const body = decodeTeamCbor(bytesOf(row.body)).asMap();
  const fields = Array.from({ length: 10 }, (_, i) => i === 6 ? TeamCborValue.bytes(new Uint8Array(32)) : body.get(i));
  const signed = await signTeamBody('enroll-request', TeamCborValue.fields(fields), device.signSeed.bytes());
  Object.assign(row, { body: base64Of(signed.body), signature: base64Of(signed.signature) });
}

for (const [what, spoil] of [
  ['another device', ({ world, lin, requestId }) => replaceRequest(world, lin, requestId)],
  ['something else that it signed', async ({ world, next, requestId }) => {
    await signAgain(world, world.request(requestId), (await next.saved()).keys.request);
  }],
  ['nothing that it signed', async ({ world, requestId }) => {
    world.request(requestId).signature = base64Of(new Uint8Array(64));
  }],
]) {
  test(`the team is paused when the server has ${what} under the request of a code`, async () => {
    const team = await codeShown();
    const { world, phone, code, requestId } = team;
    await phone.sync.refresh();
    const seen = phone.waits(requestId);
    await spoil(team);
    world.seen.length = 0;
    const { result, device } = await phone.readCode(code);
    assert.deepEqual([result, device, phone.pauses], ['differs', null, { team: 'invalid_signature' }]);
    assert.deepEqual([writes(world), world.alarms],
      [['security-alarms'], [['invalid_signature', '', world.team.state.head.seq]]]);
    // Nothing goes on before that is settled.
    assert.deepEqual([
      await obstacleOf(phone.approve(seen, readTeamScanCode(code))), await obstacleOf(phone.startCheck(seen)),
      await obstacleOf(phone.readCode(code)),
    ], ['paused', 'paused', 'paused']);
    assert.deepEqual([world.count('/sas'), world.count('/approve'), world.alarms.length], [0, 0, 1]);
  });
}

test('what the user has seen is what gets in, and nothing that came later under the same name', async () => {
  const { world, phone, lin, code, requestId, scan } = await codeRead();
  await replaceRequest(world, lin, requestId);
  world.seen.length = 0;
  assert.equal(await obstacleOf(phone.approve(scan.device, scan.code)), 'differs');
  assert.deepEqual([writes(world), phone.pauses], [['security-alarms'], { team: 'invalid_signature' }]);
  // On another phone the list has had only the other one, and the same goes for its code.
  const second = await ownersPhone();
  const next = await newcomer(second.world, second.lin);
  const id = next.asking.requestId;
  const read = await second.phone.readCode(next.code);
  await signAgain(second.world, second.world.request(id), (await next.saved()).keys.request);
  await second.phone.sync.refresh();
  assert.equal(await obstacleOf(second.phone.approve(second.phone.waits(id), read.code)), 'differs');
  assert.deepEqual([second.world.count('/sas'), code === next.code], [0, false]);
});

test('no answer about a code, or one of somebody else, is no finding', async () => {
  const { world, phone, code } = await codeShown();
  for (const [isIt, answer, why] of [
    [isOne, () => reply(403, SIGN_IN_PAGE), 'unreached'], [isOne, () => reply(404, SIGN_IN_PAGE), 'unreached'],
    [isOne, () => reply(503, { error: 'server_error' }), 'unreached'], [isOne, NO_NETWORK, 'unreached'],
    [() => true, NO_NETWORK, 'unreached'], [() => true, () => reply(200, SIGN_IN_PAGE), 'unreached'],
    [() => true, () => reply(401, { error: 'invalid_token' }), 'sign-in'],
  ]) {
    world.answer = async (request) => (isIt(request) ? answer() : null);
    assert.equal(await obstacleOf(phone.readCode(code)), why);
  }
  world.answer = null;
  assert.deepEqual([(await phone.readCode(code)).result, phone.pauses, world.alarms], ['device', {}, []]);
});

test('a code lets the device in with everything it may read', async () => {
  const { world, phone, own, next, requestId, scan } = await codeRead();
  const { epoch, head } = world.team.state;
  world.seen.length = 0;
  world.now += 60;
  phone.now = world.now * 1000 + 999;
  await phone.approve(scan.device, scan.code);
  // The new phone can tell by the answer who has read its code, so that is there before the approval.
  assert.deepEqual(writes(world), ['sas', 'approve']);
  const { ops, signer, time } = parseTeamCommit(bytesOf(world.team.rows.at(-1).body));
  assert.deepEqual([world.team.state.head.seq, world.team.state.epoch, idText(signer), time],
    [head.seq + 1, epoch, own.id, world.now]);
  assert.deepEqual(ops.map(({ code, kind, method, request }) => [code, kind, method, idText(request)]),
    [[6, PHONE, 1, requestId]]);
  const row = world.request(requestId);
  assert.deepEqual([phone.content.waiting, phone.content.devices.map(({ id }) => id).includes(row.deviceId)], [[], true]);
  assert.deepEqual(phone.content.handled.map(({ requestId: id, isApproved, at }) => [id, isApproved, at]),
    [[requestId, true, world.now * 1000]]);
  // The keys of the team came along, the newest first.
  const keysIn = (scope) => scope.envelopes.filter(({ deviceId }) => deviceId === row.deviceId).map((key) => key.epoch);
  assert.deepEqual([keysIn(world.team), world.count('/envelopes')], [[2, 1], 0]);
  // Nobody else came in, so nothing has to be sealed again for them.
  assert.deepEqual(JSON.parse((await phone.saved()).content).content.toWrap, []);
  await next.check();
  assert.deepEqual([next.team.approval, next.team.deviceId, next.content.keyState], ['approved', row.deviceId, 'open']);
  assert.deepEqual(next.content.projects.map(({ keyState }) => keyState), ['waiting', 'waiting']);
  // Those of the projects go along with the next refresh.
  await phone.sync.refresh();
  for (const project of world.projects.values()) {
    assert.deepEqual(keysIn(project), [...project.keys.keys()].reverse());
  }
  await next.sync.refresh();
  assert.deepEqual(next.content.projects.map(({ name, keyState }) => [name, keyState]),
    [['结算服务', 'open'], ['收银台', 'open']]);
  // Nothing is given twice.
  const posts = world.count('/envelopes');
  await phone.sync.refresh();
  assert.deepEqual([posts, world.seen.filter(isPost('envelopes')).length], [world.count('/envelopes'), 2]);
});

test('keys from before their owner came in do not go along', async () => {
  const { world, chen, chenComputer } = await ownersPhone();
  const phone = new Phone(world, chen);
  await phone.holds(await world.addDevice(chen, chenComputer));
  const { keys } = await phone.saved();
  keys.scopes.get('').keys.set(1, new TeamSecret(world.team.keys.get(1).slice()));
  await phone.store.writeKeys(world.teamId, keys);
  await phone.sync.refresh();
  const next = await newcomer(world, chen);
  const { device, code } = await phone.readCode(next.code);
  await phone.approve(device, code);
  const { deviceId } = world.request(next.asking.requestId);
  assert.deepEqual(world.team.envelopes.filter((key) => key.deviceId === deviceId).map(({ epoch }) => epoch), [2]);
});

test('a code is good for the device that shows it alone', async () => {
  const { world, phone, lin, scan } = await codeRead();
  const other = await newcomer(world, lin);
  await phone.sync.refresh();
  world.seen.length = 0;
  assert.equal(await obstacleOf(phone.approve(phone.waits(other.asking.requestId), scan.code)), 'refused');
  assert.deepEqual([writes(world), phone.pauses], [[], {}]);
});

test('a device whose request ends right before its code is answered does not get in', async () => {
  const { world, phone, requestId, scan } = await codeRead();
  world.answer = async (request) => {
    if (isPost('sas')(request)) await world.act(world.computer, requestId, 'decline');
    return null;
  };
  assert.deepEqual([await obstacleOf(phone.approve(scan.device, scan.code)), world.count('/approve'), phone.pauses],
    ['gone', 0, {}]);
});

test('keys that did not get there go along later, and only once', async () => {
  const { world, phone, settlement, requestId, scan } = await codeRead();
  const isFor = (project) => ({ method, path }) => method === 'POST' && path.endsWith(`${project.project}/envelopes`);
  instead(world, isFor(settlement), () => reply(503, { error: 'server_error' }));
  await phone.approve(scan.device, scan.code);
  await phone.sync.refresh();
  const { deviceId } = world.request(requestId);
  const lacking = () => [...world.projects.values()].filter(({ envelopes }) =>
    !envelopes.some((key) => key.deviceId === deviceId)).map(({ project }) => project);
  assert.deepEqual(lacking(), [settlement.project]);
  // As after a start of the app, which goes by its files.
  await phone.restart();
  world.seen.length = 0;
  await phone.sync.refresh();
  assert.deepEqual([lacking(), world.seen.filter(isPost('envelopes')).length], [[], 1]);
  await phone.sync.refresh();
  assert.equal(world.seen.filter(isPost('envelopes')).length, 1);
});

test('a device that is out again, or that somebody else let in, gets no keys from here', async () => {
  const { world, phone, requestId, scan } = await codeRead();
  await phone.approve(scan.device, scan.code);
  const added = [...world.team.state.devices.values()].at(-1);
  await world.revoke({ id: idText(added.id) });
  world.seen.length = 0;
  await phone.sync.refresh();
  assert.deepEqual([writes(world), world.request(requestId).deviceId], [[], idText(added.id)]);

  // Nobody knows whether the approval got there, and then it was the computer that did it.
  const other = await codeRead();
  instead(other.world, isPost('approve'), NO_NETWORK);
  assert.equal(await obstacleOf(other.phone.approve(other.scan.device, other.scan.code)), 'unreached');
  await other.world.commit(other.world.team, other.world.computer,
    [other.world.addDeviceOp(devicesOf(other.world, other.requestId), 2, other.requestId)]);
  other.world.seen.length = 0;
  await other.phone.sync.refresh();
  assert.deepEqual([writes(other.world), other.phone.content.devices.length], [[], 3]);
});

/** The device behind a request, as the record will have it. */
function devicesOf(world, requestId) {
  const { deviceId, accountId, body, kind } = world.request(requestId);
  const map = decodeTeamCbor(bytesOf(body)).asMap();
  return {
    id: deviceId, sign: map.get(3).asBytes(), kem: map.get(4).asBytes(), kind, owner: world.people.get(accountId),
  };
}

for (const action of ['sas', 'approve']) {
  test(`an approval can be done again when the answer to "${action}" was lost`, async () => {
    const { world, phone, next, requestId, scan } = await codeRead();
    const { seq } = world.team.state.head;
    let lost = 0;
    world.answer = async (request, who) => {
      if (!isPost(action)(request) || lost++ > 0) return null;
      await world.route(request, who);
      return NO_NETWORK();
    };
    assert.equal(await obstacleOf(phone.approve(scan.device, scan.code)), 'unreached');
    // The server takes an answer to a code for as long as the request waits, also when its ten minutes are up.
    world.time += 11 * MINUTE;
    phone.now += 11 * MINUTE;
    assert.equal(await obstacleOf(phone.approve(scan.device, scan.code)), '');
    assert.deepEqual([world.team.state.head.seq, world.request(requestId).checks.length], [seq + 1, 1]);
    await phone.sync.refresh();
    await next.sync.refresh();
    assert.deepEqual([next.team.approval, next.content.projects.map(({ keyState }) => keyState)],
      ['approved', ['open', 'open']]);
  });
}

test('digits that were begun with keep a code from being used', async () => {
  // This phone has begun itself.
  const { world, phone, code, requestId, scan } = await codeRead();
  await phone.startCheck(scan.device);
  assert.equal(await obstacleOf(phone.approve(scan.device, scan.code)), 'check-started');
  await phone.sync.putAside(world.teamId, requestId);
  assert.deepEqual([phone.content.waiting, (await phone.readCode(code)).result], [[], 'expired']);
  // The new phone shows its digits to the computer.
  const other = await codeRead();
  await other.world.check(other.requestId, other.world.computer);
  await other.next.check();
  await other.next.sync.pick(other.world.teamId, other.world.computer.id);
  assert.equal(await obstacleOf(other.phone.approve(other.scan.device, other.scan.code)), 'check-started');
  assert.deepEqual([other.world.count('/approve'), other.phone.pauses, other.phone.waits(other.requestId) !== undefined],
    [0, {}, true]);
});

test('whoever was quicker is named', async () => {
  const { world, phone, lin, tang, code, requestId, scan } = await codeRead();
  const he = person('何佳');
  const heComputer = await world.join(he, { role: ADMIN });
  const row = await askToJoin(world, tang);
  await phone.sync.refresh();
  const seen = phone.waits(row.requestId);
  await world.approve(row.requestId, heComputer, 4);
  await world.readCode(code, world.computer);
  await world.approve(requestId, world.computer, 1);
  assert.deepEqual(await obstacleBy(phone.startCheck(seen)), ['approved-already', he.id]);
  assert.deepEqual(await obstacleBy(phone.approve(scan.device, scan.code)), ['approved-already', '']);
  assert.deepEqual([phone.content.waiting, phone.content.handled.map(({ accountId, by, isApproved }) =>
    [accountId, by, isApproved])], [[], [[lin.id, lin.id, true], [tang.id, he.id, true]]]);
  assert.deepEqual([world.count('/approve'), phone.pauses, world.alarms], [0, {}, []]);
});

for (const isAlways of [false, true]) {
  test(`an approval that somebody else's commit got ahead of is written ${isAlways ? 'twice at most' : 'again'}`, async () => {
    const { world, phone, next, requestId, scan } = await codeRead();
    let others = 0;
    world.answer = async (request) => {
      if (isPost('approve')(request) && (isAlways || others === 0)) await world.join(person(`第 ${++others} 位`));
      return null;
    };
    assert.equal(await obstacleOf(phone.approve(scan.device, scan.code)), isAlways ? 'overtaken' : '');
    world.answer = null;
    assert.deepEqual([world.count('/approve'), world.request(requestId).status, world.alarms, phone.pauses],
      [2, isAlways ? undefined : 'approved', [], {}]);
    if (isAlways) {
      assert.equal(await obstacleOf(phone.approve(scan.device, scan.code)), '');
    }
    // The key that came with the other commit is on this phone after a refresh, and then on the new one.
    await phone.sync.refresh();
    await next.sync.refresh();
    assert.deepEqual([next.team.approval, next.content.keyState, next.content.isFilling], ['approved', 'open', false]);
  });
}

for (const [why, spoil, reason, mend] of [
  ['a change of keys is due', ({ world }) => {
    world.rekeys.push({ id: randomUUID(), reason: 'device_revoked', createdAt: new Date(world.time).toISOString() });
  }, 'updating', ({ world }) => { world.rekeys.length = 0; }],
  ['the company restores its server', ({ world }) => { world.isRestoring = true; }, 'restoring',
    ({ world }) => { world.isRestoring = false; }],
  ['the server does not let the account do it', ({ world }) =>
    instead(world, isPost('approve'), () => reply(403, { error: 'commit_forbidden' })), 'not-allowed', () => {}],
  ['the account has as many devices as it may', ({ world }) =>
    instead(world, isPost('approve'), () => reply(409, { error: 'quota_exceeded' })), 'too-many-devices', () => {}],
  ['the server takes no more for a while', ({ world }) =>
    instead(world, isPost('approve'), () => reply(429, { error: 'rate_limited', retryAfter: 40 })), 'too-often', async ({ phone, scan }) => {
      phone.now += 39_999;
      assert.equal(await obstacleOf(phone.approve(scan.device, scan.code)), 'too-often');
      phone.now += 1;
    }],
  ['the server says no more than that', ({ world }) =>
    instead(world, isPost('approve'), () => reply(400, { error: 'invalid_commit' })), 'refused', () => {}],
  ['nobody answers', ({ world }) => cut(world), 'unreached', ({ world }) => { world.answer = null; }],
  ['the sign-in is over', ({ world }) => {
    world.answer = async () => reply(401, { error: 'invalid_token' });
  }, 'sign-in', ({ world }) => { world.answer = null; }],
  ['its phone took the request back', ({ next, world }) => next.sync.withdraw(world.teamId), 'gone', null],
  ['this phone is out itself', ({ own, world }) => world.revoke(own), 'gone', null],
]) {
  test(`nothing gets in while ${why}`, async () => {
    const team = await codeRead();
    const { world, phone, requestId, scan } = team;
    await spoil(team);
    const { seq } = world.team.state.head;
    assert.equal(await obstacleOf(phone.approve(scan.device, scan.code)), reason);
    assert.deepEqual([world.team.state.head.seq, world.alarms, phone.pauses], [seq, [], {}]);
    if (mend === null) return;
    assert.notEqual(phone.waits(requestId), undefined);
    await mend(team);
    assert.equal(await obstacleOf(phone.approve(scan.device, scan.code)), '');
    assert.equal(world.team.state.head.seq, seq + 1);
  });
}

test('nothing gets in that this phone could not take down before', async () => {
  const { world, phone, scan } = await codeRead();
  phone.files.fails = (name) => name.includes('content');
  assert.deepEqual([await obstacleOf(phone.approve(scan.device, scan.code)), world.count('/approve')], ['cannot-keep', 0]);
  phone.files.fails = () => false;
  assert.equal(await obstacleOf(phone.approve(scan.device, scan.code)), '');
});

test('a busy server is asked once more after a second', async () => {
  const { world, phone, scan } = await codeRead();
  const busy = () => reply(429, { error: 'rate_limited', retryAfter: 1 });
  phone.meanwhile = async () => { phone.now += 1000; };
  instead(world, isPost('approve'), busy);
  assert.deepEqual([await obstacleOf(phone.approve(scan.device, scan.code)), phone.waited, world.count('/approve')],
    ['', [1000], 2]);
  const other = await codeRead();
  other.phone.meanwhile = async () => { other.phone.now += 1000; };
  instead(other.world, isPost('approve'), busy, busy, busy);
  assert.deepEqual([await obstacleOf(other.phone.approve(other.scan.device, other.scan.code)), other.world.count('/approve')],
    ['too-often', 2]);
});
