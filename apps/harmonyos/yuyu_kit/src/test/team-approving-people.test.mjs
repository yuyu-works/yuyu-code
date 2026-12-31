// How the owner's phone lets other people's devices in: who is new, who came by an invitation for anybody, and who has
// lost every device. What they may read goes along, and nothing else does.

import test from 'node:test';
import assert from 'node:assert/strict';
import { decodeTeamCbor, parseTeamCommit } from '../main/ets/index.ts';
import { TEAM_REQUEST_BUDGET } from '../main/ets/team/TeamHttp.ts';
import { ADMIN, askToJoin, fields, LEAD, MEMBER, person } from './team-world.mjs';
import { base64Of, bytesOf, hexOf, idBytes } from './team-ids.mjs';
import { reply } from './company-server.mjs';
import { cut, newcomer, obstacleBy, obstacleOf, ownersPhone, Phone } from './team-phone.mjs';

const NO_NETWORK = () => { throw new Error('no network'); };
const isPost = (action) => ({ method, path }) => method === 'POST' && path.endsWith(`/${action}`);
const writes = ({ seen }) => seen.filter(({ method }) => method !== 'GET').map(({ path }) => path.split('/').at(-1));
const opsOf = (scope, seq = scope.rows.length - 1) => parseTeamCommit(bytesOf(scope.rows[seq].body)).ops;
const epochsFor = (scope, deviceId) => scope.envelopes.filter((row) => row.deviceId === deviceId).map(({ epoch }) => epoch);
/** The epochs that a stored object can be opened with. */
const epochsOf = ({ header, wraps }) => [header, ...wraps.map(({ record }) => record)]
  .map((bytes) => decodeTeamCbor(bytesOf(bytes)).asMap().get(7).asUint());

/** Gets both devices to where the digits can be typed. */
async function compare({ world, phone, own }, next) {
  const { requestId } = next.asking;
  await phone.sync.refresh();
  const seen = phone.waits(requestId);
  await phone.startCheck(seen);
  await next.check();
  await next.sync.pick(world.teamId, own.id);
  return { requestId, seen, groups: next.asking.digits.groups() };
}

/** The same for a device that is not played by a phone here. */
async function compareRow({ world, phone, own }, { requestId }) {
  await phone.sync.refresh();
  const seen = phone.waits(requestId);
  await phone.startCheck(seen);
  world.request(requestId).revealedNonce = base64Of(new Uint8Array(16));
  return { requestId, seen, groups: (await world.digits(requestId, own)).split(' ') };
}

/** The user of the new phone says that the digits are the same, and that this is the team they meant. */
async function sayYes(world, next) {
  const { requestId } = next.asking;
  await next.check();
  await next.sync.answer(world.teamId, requestId, true);
  await next.sync.review(world.teamId, requestId, true);
}

/** 唐棠 was invited by name and asks with a new phone. The team has taken a skill back already. */
async function invitedByName() {
  const team = await ownersPhone();
  const { world, tang } = team;
  await world.withdraw(world.team, [await world.write(world.team, { name: '代码审查', body: '先看测试。' })]);
  world.invite(tang);
  const next = await newcomer(world, tang);
  return { ...team, next, ...await compare({ ...team }, next) };
}

/** 唐棠 has used a link that anybody could use, for the project if there is one. */
async function cameByLink(options = {}) {
  const team = await ownersPhone();
  const { world, tang, settlement } = team;
  const { inviteOf = () => ({ project: settlement }), before = () => {} } = options;
  await before(team);
  const invite = world.openInvite(tang, inviteOf(team));
  const row = await askToJoin(world, tang, { inviteId: invite.id });
  return { ...team, invite, row };
}

/** The phone of whoever `askToJoin` was called for, once it is in. */
async function phoneOf(world, who, { requestId }) {
  const phone = new Phone(world, who);
  await phone.holds(world.askers.get(requestId));
  await phone.sync.refresh();
  return phone;
}

test('somebody new gets in with the newest key, and can read what is there', async () => {
  const { world, phone, tang, next, requestId, seen, groups } = await invitedByName();
  assert.deepEqual([seen.name, seen.invite, seen.isReturning, seen.projectId], ['唐棠', '', false, '']);
  const { epoch, head } = world.team.state;
  world.seen.length = 0;
  await phone.approve(seen, groups);
  // The list of people is not read again for somebody who is on it.
  assert.deepEqual([writes(world), world.count('/members')], [['approve'], 0]);
  const { state } = world.team;
  assert.deepEqual([opsOf(world.team).map(({ code }) => code), opsOf(world.team)[1].method, state.head.seq, state.epoch],
    [[2, 6, 8], 4, head.seq + 1, epoch + 1]);
  assert.deepEqual([state.members.get(hexOf(tang.id)).role, phone.content.waiting], [MEMBER, []]);
  assert.deepEqual(epochsFor(world.team, world.request(requestId).deviceId), [epoch + 1]);
  await sayYes(world, next);
  assert.deepEqual([next.team.approval, next.content.keyState, next.content.resources], ['approved', 'open', []]);
  // What the record names is sealed again for the newest key, once.
  await phone.sync.refresh();
  const [skill, list] = [...world.team.objects.values()].map(([, first]) => epochsOf(first));
  assert.deepEqual([skill, list], [[epoch], [epoch, epoch + 1]]);
  await phone.sync.refresh();
  assert.deepEqual([world.count('/objects/wraps'), world.count('/envelopes/from/') > 0, phone.pauses], [1, true, {}]);
});

test('what somebody new cannot read yet is sealed again after a start of the app too', async () => {
  const { world, phone, seen, groups } = await invitedByName();
  await phone.approve(seen, groups);
  world.answer = async (request) => (isPost('wraps')(request) ? reply(503, { error: 'server_error' }) : null);
  await phone.sync.refresh();
  const [, list] = world.team.objects.get(`5-${world.teamId}`);
  assert.equal(epochsOf(list).includes(world.team.state.epoch), false);
  world.answer = null;
  await phone.restart();
  await phone.sync.refresh();
  assert.equal(epochsOf(list).at(-1), world.team.state.epoch);
});

test('whoever comes by a link for anybody gets into its project as well', async () => {
  const team = await cameByLink();
  const { world, phone, lin, tang, settlement, checkout, invite, row } = team;
  const { requestId, seen, groups } = await compareRow(team, row);
  assert.deepEqual([seen.invite, seen.inviterId, seen.projectId], ['open', lin.id, settlement.project]);
  const [teamEpoch, projectEpoch] = [world.team.state.epoch, settlement.state.epoch];
  world.seen.length = 0;
  let isBusy = true;
  world.answer = async (request) => {
    if (!isPost('confirm')(request) || !isBusy) return null;
    isBusy = false;
    phone.meanwhile = async () => { phone.now += 1000; };
    return reply(429, { error: 'rate_limited', retryAfter: 1 });
  };
  await phone.approve(seen, groups);
  assert.deepEqual([writes(world), phone.waited, invite.isConfirmed], [['confirm', 'confirm'], [1000], true]);
  assert.deepEqual([opsOf(world.team).map(({ code }) => code), opsOf(settlement).map(({ code }) => code)],
    [[2, 6, 8], [22, 27]]);
  assert.deepEqual([world.team.state.epoch, settlement.state.epoch], [teamEpoch + 1, projectEpoch + 1]);
  const { deviceId } = world.request(requestId);
  assert.deepEqual([epochsFor(world.team, deviceId), epochsFor(settlement, deviceId), epochsFor(checkout, deviceId)],
    [[teamEpoch + 1], [projectEpoch + 1], []]);
  await phone.sync.refresh();
  const theirs = await phoneOf(world, tang, row);
  assert.deepEqual(theirs.content.projects.map(({ name, about, keyState }) => [name, about, keyState]),
    [['结算服务', '每天的结算和对账。', 'open']]);
  assert.deepEqual(phone.project('结算服务').people.map(({ accountId }) => accountId).includes(tang.id), true);
});

test('nobody gets into a project that is paused', async () => {
  const team = await cameByLink();
  const { world, phone, settlement, row } = team;
  const { seen, groups } = await compareRow(team, row);
  const { receipt } = settlement.rows.at(-1);
  await world.refresh(settlement);
  settlement.rows.at(-1).receipt = receipt;
  assert.equal(await obstacleOf(phone.approve(seen, groups)), 'paused');
  assert.deepEqual([phone.pauses, world.count('/confirm')], [{ 'P-1': 'invalid_receipt' }, 0]);
});

test('nobody gets in by a project that refers to more than the server shows of the team', async () => {
  const team = await cameByLink();
  const { world, phone, lin, settlement, row } = team;
  const { seen, groups } = await compareRow(team, row);
  const path = `/api/v1/teams/${world.teamId}/chain/from/${world.team.rows.length}`;
  const { body } = world.route({ method: 'GET', path }, lin);
  await world.join(person('何佳'));
  await world.refresh(settlement);
  // The company brings the server back from a backup, so nothing is wrong with that yet.
  world.answer = async (request, who) => {
    if (request.path === path) return reply(200, body);
    if (request.path !== '/api/v1/teams') return null;
    const { teams: [listing] } = JSON.parse((await world.route(request, who)).body);
    return reply(200, { teams: [{ ...listing, restoreReplayMode: true }] });
  };
  assert.equal(await obstacleOf(phone.approve(seen, groups)), 'restoring');
  assert.deepEqual([world.count('/confirm'), phone.pauses], [0, {}]);
});

test('whoever leads the project of a link by now lets its people in', async () => {
  const setRole = ({ world, lin, chenComputer, settlement }, role) => {
    settlement.lead = chenComputer;
    return world.commit(settlement, chenComputer, [fields(22, idBytes(lin.id), role)],
      role === MEMBER ? { rotate: (draft) => { draft.members.get(hexOf(lin.id)).role = role; } } : {});
  };
  const team = await cameByLink({ before: (all) => setRole(all, MEMBER) });
  const { phone, row } = team;
  await phone.sync.refresh();
  const seen = phone.waits(row.requestId);
  assert.equal(await obstacleOf(phone.startCheck(seen)), 'needs-lead');
  await setRole(team, LEAD);
  assert.equal(await obstacleOf(phone.startCheck(seen)), '');
});

test('only somebody who leads the project of a link can let its people in', async () => {
  const he = person('何佳');
  // 何佳 is an admin and made the project, which 林晓 is in or does not even see.
  for (const isIn of [true, false]) {
    let project;
    const team = await cameByLink({
      before: async ({ world, lin }) => {
        project = await world.addProject('风控', { lead: await world.join(he, { role: ADMIN }) });
        if (isIn) await world.grant(project, lin);
      },
      inviteOf: () => ({ project, by: he }),
    });
    const { world, phone, row } = team;
    await phone.sync.refresh();
    const seen = phone.waits(row.requestId);
    assert.equal(seen.projectId, isIn ? project.project : '');
    if (isIn) {
      assert.deepEqual(await obstacleBy(phone.startCheck(seen)), ['needs-lead', he.id]);
      assert.equal(phone.team.checks.size, 0);
    } else {
      const { groups } = await compareRow(team, row);
      assert.deepEqual(await obstacleBy(phone.approve(seen, groups)), ['needs-lead', he.id]);
    }
    assert.deepEqual([world.request(row.requestId).status, world.alarms, phone.pauses], [undefined, [], {}]);
  }
});

test('whoever leads a project that is new here is named too', async () => {
  const { world, phone, own, lin, tang } = await ownersPhone();
  const he = person('何佳');
  const project = await world.addProject('风控', { lead: await world.join(he, { role: ADMIN }) });
  await world.grant(project, lin);
  const row = await askToJoin(world, tang, { inviteId: world.openInvite(tang, { project, by: he }).id });
  // This look is only for the devices that wait.
  await phone.readCode((await newcomer(world, lin)).code);
  const seen = phone.waits(row.requestId);
  assert.deepEqual([seen.projectId, phone.content.projects.length], [project.project, 2]);
  await phone.startCheck(seen);
  row.revealedNonce = base64Of(new Uint8Array(16));
  const groups = (await world.digits(row.requestId, own)).split(' ');
  assert.deepEqual([await obstacleBy(phone.approve(seen, groups)), world.count('/confirm')], [['needs-lead', he.id], 0]);
  assert.deepEqual([await obstacleBy(phone.decline(seen)), row.status], [['needs-lead', he.id], undefined]);
});

test('a project that nobody has set up yet needs no commit of its own', async () => {
  const team = await cameByLink({ inviteOf: ({ world, lin }) => ({ project: world.planProject(lin) }) });
  const { world, phone, tang, row, invite } = team;
  const { seen, groups } = await compareRow(team, row);
  assert.equal(seen.projectId, invite.projectId);
  await phone.approve(seen, groups);
  const project = world.projects.get(invite.projectId);
  assert.deepEqual([project.rows, project.planned.get(tang.id), world.request(row.requestId).status],
    [[], MEMBER, 'approved']);
  // Nor does it hold back anything else.
  await phone.sync.refresh();
  assert.deepEqual([phone.team.connection, phone.pauses, (await phoneOf(world, tang, row)).content.keyState],
    ['online', {}, 'open']);
});

test('what comes with a link is what the user has seen', async () => {
  const team = await cameByLink({ inviteOf: () => ({}) });
  const { world, phone, settlement, invite, row } = team;
  const { seen, groups } = await compareRow(team, row);
  assert.equal(seen.projectId, '');
  invite.projectId = settlement.project;
  assert.equal(await obstacleOf(phone.approve(seen, groups)), 'changed');
  assert.equal(world.count('/confirm'), 0);
  const now = phone.waits(row.requestId);
  assert.equal(now.projectId, settlement.project);
  assert.equal(await obstacleOf(phone.approve(now, groups)), '');
  assert.equal(settlement.state.members.get(hexOf(row.accountId)).role, MEMBER);
});

test('without an answer about the links nobody is taken in, and what was known stays', async () => {
  const team = await cameByLink();
  const { world, phone, row } = team;
  const { seen, groups } = await compareRow(team, row);
  world.answer = async ({ path }) => (path.endsWith('/invites') ? NO_NETWORK() : null);
  assert.equal(await obstacleOf(phone.approve(seen, groups)), 'unreached');
  assert.deepEqual([phone.waits(row.requestId), world.count('/confirm'), phone.pauses], [seen, 0, {}]);
  world.answer = null;
  assert.equal(await obstacleOf(phone.approve(seen, groups)), '');
});

test('whoever the server shows no links to any more can still let in who is in the team', async () => {
  const { world, phone, seen, groups } = await invitedByName();
  world.answer = async ({ path }) => (path.endsWith('/invites') ? reply(403, { error: 'forbidden' }) : null);
  assert.deepEqual([await obstacleOf(phone.approve(seen, groups)), phone.content.waiting], ['', []]);
});

test('whoever leads a project no longer lets nobody into it', async () => {
  const team = await cameByLink();
  const { world, phone, lin, chen, chenComputer, settlement, row } = team;
  const { seen, groups } = await compareRow(team, row);
  settlement.lead = chenComputer;
  await world.commit(settlement, chenComputer, [fields(22, idBytes(lin.id), MEMBER)], {
    rotate: (draft) => { draft.members.get(hexOf(lin.id)).role = MEMBER; },
  });
  assert.equal(settlement.state.members.get(hexOf(chen.id)).role, LEAD);
  assert.deepEqual([await obstacleBy(phone.approve(seen, groups)), world.count('/confirm')], [['needs-lead', ''], 0]);
});

test('somebody who has lost every device gets back what they could read, and nothing from before they came', async () => {
  const team = await ownersPhone();
  const { world, phone, chen, chenComputer, settlement, checkout } = team;
  await world.revoke(chenComputer);
  const next = await newcomer(world, chen);
  const { requestId, seen, groups } = await compare(team, next);
  assert.equal(seen.isReturning, true);
  const before = world.team.state.members.get(hexOf(chen.id));
  await phone.approve(seen, groups);
  assert.deepEqual([opsOf(world.team).map(({ code }) => code), opsOf(world.team)[0].method,
    world.team.state.members.get(hexOf(chen.id))], [[6, 8], 4, before]);
  // More keys come after that, which are made for the new device as well.
  await world.join(person('何佳'));
  await world.refresh(settlement);
  await sayYes(world, next);
  await phone.sync.refresh();
  await next.sync.refresh();
  assert.deepEqual([next.team.approval, next.content.keyState, next.content.isFilling,
    next.content.projects.map(({ name, keyState }) => [name, keyState])],
  ['approved', 'open', false, [['结算服务', 'open'], ['收银台', 'open']]]);
  // Project delivery can precede team upkeep. Check the team request by its own path.
  const sent = world.seen.filter(isPost(`${world.teamId}/envelopes`))
    .map(({ body }) => JSON.parse(body).envelopes.map(({ epoch }) => epoch));
  const { deviceId } = world.request(requestId);
  for (const scope of [world.team, settlement, checkout]) {
    const { epoch } = scope.state.members.get(hexOf(chen.id));
    assert.deepEqual(epochsFor(scope, deviceId).sort((a, b) => a - b),
      Array.from({ length: scope.state.epoch - epoch + 1 }, (_, i) => epoch + i));
  }
  // The newest of the team came with the commits, so what was sent ends before those.
  assert.deepEqual(sent[0], [world.team.state.epoch - 2, world.team.state.epoch - 3].filter((epoch) => epoch >= before.epoch));
});

test('a large team delivers both team and project history before reading resources', async () => {
  const team = await ownersPhone();
  const { world, phone, chen, chenComputer, settlement } = team;
  await world.revoke(chenComputer);
  const next = await newcomer(world, chen);
  const { requestId, seen, groups } = await compare(team, next);
  await phone.approve(seen, groups);
  await world.join(person('何佳'));
  await world.refresh(settlement);
  await sayYes(world, next);
  for (let i = 0; i < 54; i++) await world.addProject('P' + i);
  world.seen.length = 0;
  await phone.sync.refresh();
  const firstRead = world.seen.findIndex(({ path }) => path.endsWith('/resources'));
  for (const id of [world.teamId, settlement.project]) {
    const sent = world.seen.findIndex(isPost(id + '/envelopes'));
    assert.ok(sent >= 0 && (firstRead === -1 || sent < firstRead), id);
  }
  const { deviceId } = world.request(requestId);
  assert.deepEqual(epochsFor(world.team, deviceId).sort((a, b) => a - b), [2, 3, 4, 5]);
  assert.ok(world.seen.length <= TEAM_REQUEST_BUDGET);
});

test('splitting a team conflict leaves room for a project to finish its checks and upload', async () => {
  const team = await ownersPhone();
  const { world, phone, chen, chenComputer } = team;
  await world.revoke(chenComputer);
  const next = await newcomer(world, chen);
  const { seen, groups } = await compare(team, next);
  await phone.approve(seen, groups);
  await sayYes(world, next);
  const sendingTeam = isPost(world.teamId + '/envelopes');
  const create = phone.sync.refreshApi.bind(phone.sync);
  phone.sync.refreshApi = (...args) => {
    const api = create(...args);
    world.answer = async (request) => {
      if (!sendingTeam(request)) return null;
      api.asked = TEAM_REQUEST_BUDGET - 6;
      return reply(409, { error: 'team_conflict' });
    };
    return api;
  };
  world.seen.length = 0;
  await phone.sync.refresh();
  assert.equal(world.seen.filter(sendingTeam).length, 1);
  assert.equal(world.seen.filter((r) => isPost('envelopes')(r) && r.path.includes('/projects/')).length, 1);
});

test('that somebody was in the team before is something the user has to have seen', async () => {
  const team = await invitedByName();
  const { world, phone, tang, requestId, seen, groups } = team;
  await world.revoke(await world.join(tang));
  assert.equal(await obstacleOf(phone.approve(seen, groups)), 'changed');
  assert.deepEqual([phone.waits(requestId).isReturning, world.count('/approve')], [true, 0]);
  assert.equal(await obstacleOf(phone.approve(phone.waits(requestId), groups)), '');
});

test('an admin who is one no longer lets nobody in and turns nobody down', async () => {
  const { world, tang } = await ownersPhone();
  const he = person('何佳');
  const heComputer = await world.join(he, { role: ADMIN });
  const phone = new Phone(world, he);
  await phone.holds(await world.addDevice(he, heComputer));
  const row = await askToJoin(world, tang);
  await phone.sync.refresh();
  const seen = phone.waits(row.requestId);
  await world.commit(world.team, world.computer, [fields(4, idBytes(he.id), MEMBER)], {
    rotate: (draft) => { draft.members.get(hexOf(he.id)).role = MEMBER; },
  });
  assert.deepEqual([await obstacleOf(phone.decline(seen)), await obstacleOf(phone.startCheck(seen))],
    ['not-allowed', 'not-allowed']);
  assert.deepEqual([phone.team.checks.size, phone.content.waiting, phone.content.handled, row.checks ?? [], row.status],
    [0, [], [], [], undefined]);
});

test('a request that was turned down is gone here, whether or not anybody answers', async () => {
  const { world, phone, lin, tang } = await ownersPhone();
  const [first, second] = [await askToJoin(world, tang), await askToJoin(world, lin)];
  await phone.sync.refresh();
  const [theirs, own] = [first, second].map(({ requestId }) => phone.waits(requestId));
  await phone.startCheck(theirs);
  cut(world);
  assert.deepEqual([await obstacleOf(phone.decline(theirs)), phone.content.waiting.length], ['unreached', 2]);
  // The server has done it, and its answer gets lost.
  world.answer = async (request, who) => {
    if (!isPost('decline')(request)) return null;
    await world.route(request, who);
    return NO_NETWORK();
  };
  assert.deepEqual([await obstacleOf(phone.decline(theirs)), first.status], ['unreached', 'declined']);
  world.answer = null;
  await phone.decline(theirs);
  const handled = () => phone.content.handled.map(({ requestId, by, isApproved }) => [requestId, by, isApproved]);
  assert.deepEqual([phone.content.waiting, phone.team.checks.size, handled()],
    [[own], 0, [[first.requestId, '', false]]]);
  await phone.restart();
  await phone.sync.refresh();
  assert.deepEqual([phone.content.waiting, handled()], [[own], [[first.requestId, '', false]]]);
  // What the computer has let in cannot be turned down any more.
  world.now = phone.now / 1000 + 60;
  await world.approve(own.requestId, world.computer, 2);
  assert.deepEqual(await obstacleBy(phone.decline(own)), ['approved-already', '']);
  assert.deepEqual([second.status, phone.content.waiting, handled()],
    ['approved', [], [[own.requestId, lin.id, true], [first.requestId, '', false]]]);
});
