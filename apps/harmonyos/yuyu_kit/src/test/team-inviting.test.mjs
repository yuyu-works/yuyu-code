// How an account comes into a team by an invitation, and this phone with it: a link is only shown to the server that
// made it, says what it is for before it is used, and holds that server to the record that it names.

import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { inspect } from 'node:util';
import {
  isPartOfTeamLink, parseTeamEnrollment, readTeamInvitation, teamFingerprint, verifyTeamInvite,
} from '../main/ets/index.ts';
import { ADMIN, newDevice, paymentsTeam, person, TeamWorld } from './team-world.mjs';
import { bytesOf, idBytes, idText } from './team-ids.mjs';
import { secretsOf } from './team-invites.mjs';
import { HOUR, reply } from './company-server.mjs';
import { cut, obstacleOf, Phone } from './team-phone.mjs';

const MODEL = 'HUAWEI Mate 70';
const NO_NETWORK = () => { throw new Error('no network'); };
const KINDS = [['for one account', false], ['for whoever has it', true]];

/** 唐棠 has a phone, and nothing to do with 林晓's team yet. */
async function outside(options) {
  const team = await paymentsTeam(options);
  return { ...team, phone: new Phone(team.world, team.tang) };
}

/** An invitation the way its page has it, with what it says of the team. */
async function shown(phone, text) {
  const invitation = readTeamInvitation(text);
  return { invitation, preview: await phone.sync.preview(invitation) };
}

const join = (phone, { invitation, preview }) => phone.sync.join(invitation, preview, MODEL);
/** The link that people get: in the app when it is for one account, and on the web when it is for anybody. */
const linkOf = (world, who, isOpen) => isOpen ? world.invitations.make().web : world.invitations.make({ who }).app;
const isAt = (end) => ({ method, path }) => method === 'POST' && path.endsWith(end);

/** The next request of a kind gets no answer. The server does what it asks for all the same, unless it `isDropped`. */
function lose(world, isIt, isDropped = false) {
  world.answer = async (request, who) => {
    if (!isIt(request)) return null;
    world.answer = null;
    if (!isDropped) await world.route(request, who);
    return NO_NETWORK();
  };
}

/** The server answers the next request of a kind with something else. */
function answerWith(world, isIt, answer) {
  world.answer = async (request) => {
    if (!isIt(request)) return null;
    world.answer = null;
    return answer;
  };
}

const wasUsed = ({ invites }) => invites.map(({ claimedBy }) => claimedBy !== undefined);
const askedFor = ({ requests }) => parseTeamEnrollment(bytesOf(requests.at(-1).body));
/** Only a phone that is in the team asks for keys. */
const askedForKeys = (world) => world.count('/envelopes/') > 0;
const alarmsOf = ({ alarms }) => alarms.map(([reasonCode]) => reasonCode);

/** Nothing of a team is on the phone, nor to be seen. */
function assertClean({ files, safe, sync }) {
  assert.deepEqual([sync.teams(), [...files.all.keys()], safe.keys.size], [[], [], 0]);
}

function pass(world, phone, ms) {
  world.time += ms;
  phone.now += ms;
}

/** 林晓's computer compares digits with the phone, whose user says whether they are the same. */
async function compare(world, phone, isSame = true) {
  const { requestId } = phone.asking;
  await world.check(requestId, world.computer);
  await phone.check();
  await phone.sync.pick(world.teamId, world.computer.id);
  assert.equal(phone.asking.digits.groups().join(' '), await world.digits(requestId, world.computer));
  await phone.sync.answer(world.teamId, requestId, isSame);
}

/** 林晓's computer lets the phone in, and the phone looks. */
async function letIn(world, phone, method) {
  await world.approve(world.requests.at(-1).requestId, world.computer, method);
  await phone.sync.refresh();
}

test('only whole invitations are read', async () => {
  const { world, tang } = await outside();
  const sent = world.invitations.make({ who: tang });
  const { instanceId, origin } = world;
  const [token, secret, seq, hash] = sent.code.split('.');
  const whole = { token, secret: sent.secret, anchor: { seq: sent.seq, hash: sent.hash } };
  const native = `yuyu://team/invite/${instanceId}#`;
  const page = `${origin}/team/invite`;
  const reads = [
    [` ${sent.app}\n`, instanceId, '', whole],
    [`${native}${token}`, instanceId, '', { token, secret: null, anchor: null }],
    [sent.code, '', '', whole],
    ...[
      sent.web, `${page}/#${token}`, `${origin}/join#${token}`, `HTTPS://Yuyu.Shanque.example:443/team/invite#${token}`,
    ].map((text) => [text, '', origin, { token, secret: null, anchor: null }]),
  ];
  for (const [text, server, place, link] of reads) {
    const invitation = readTeamInvitation(text);
    assert.deepEqual([invitation?.instanceId, invitation?.origin, invitation?.link()], [server, place, link], text);
    for (const print of [`${invitation}`, JSON.stringify(invitation), inspect(invitation, { depth: Infinity })]) {
      assert.equal([token, secret, hash].some((part) => print.includes(part)), false);
    }
  }
  const refused = [
    '', '支付组', token, `${token}.${secret}`, `${token}.${secret}.${seq}`, `${sent.code}.`, `${sent.code}.x`,
    sent.code.slice(0, -1), sent.code.slice(1), `${sent.code.slice(0, 30)} ${sent.code.slice(30)}`,
    `${token}.${secret}.0${seq}.${hash}`, `${token}.${secret}.-1.${hash}`, `${token}.${secret}.${2 ** 53}.${hash}`,
    native, `${native}${token}.${secret}`, `${native}${token}.${secret}.${seq}`, `yuyu://team/invite/#${sent.code}`,
    `yuyu://team/invite/支付组#${sent.code}`, `yuyu://team/invite/${instanceId.toUpperCase()}#${sent.code}`,
    `yuyu://team/join/${instanceId}#${sent.code}`, `yuyu://team/invite/${instanceId}?a=b#${sent.code}`,
    page, `${page}#`, `${page}#${sent.code}`, `${page}#${token.slice(1)}`, `${page}?a=b#${token}`, `${page}/a#${token}`,
    `${origin}/team#${token}`, `${origin}/TEAM/INVITE#${token}`, `${origin}#${token}`,
    sent.web.replace('https:', 'http:'), sent.web.replace('https://', 'https://lin@'), `file:///team/invite#${token}`,
    sent.web.replace('/team', ' /team'), sent.web.replace('.example', '.example:99999'),
    `${page}${'/'.repeat(3000)}#${token}`,
  ];
  for (const text of refused) assert.equal(readTeamInvitation(text), null, text);
  // Of these there is more to copy.
  const parts = [page, `${page}#`, native, `${native}${token}.${secret}`, ` ${token}\n`, ` #${token}\n`, hash];
  const others = ['', '支付组', sent.code.slice(0, -1), `${token}.${secret}`, `${token}a`];
  assert.deepEqual([parts, others].map((texts) => texts.map(isPartOfTeamLink)),
    [parts.map(() => true), others.map(() => false)]);
});

test('an invitation is looked at before it is used', async () => {
  const { world, lin, tang, phone } = await outside({ company: true });
  const [project] = world.projects.values();
  const sent = world.invitations.make({ who: tang, project });
  const { signPublicKey, kemPublicKey } = world.companyKeys;
  // The record says who can open the team, whatever else the server says of that.
  const expected = {
    teamId: world.teamId, name: '支付组', inviterId: lin.id, inviterName: '林晓', inviterRole: 'owner', projectCode: 'P-1',
    recovery: { isByCompany: true, fingerprint: await teamFingerprint(signPublicKey, kemPublicKey) }, isChecked: true,
    isOpen: false, expiresAt: world.time + 48 * HOUR,
  };
  assert.deepEqual((await shown(phone, sent.app)).preview, expected);
  assert.deepEqual((await shown(phone, sent.code)).preview, expected);
  assert.deepEqual((await shown(phone, sent.web)).preview, { ...expected, isChecked: false });
  assert.deepEqual((await shown(phone, world.invitations.make().web)).preview,
    { ...expected, projectCode: '', isChecked: false, isOpen: true });
  assert.deepEqual([wasUsed(world), world.count('/claim')], [[false, false], 0]);
  assertClean(phone);
  // It is the only thing that people see of the team, so a strange name shows as far as it can.
  world.name = '支付\ud83d组';
  assert.equal((await shown(phone, sent.web)).preview.name, '支付 组');
});

test('a link counts as checked only when whoever runs the team by the record has sent it', async () => {
  const { world, chen, tang, phone } = await outside();
  world.gate.isManager = () => true;
  const he = person('何佳');
  const roles = async (by) => {
    const { inviterRole, isChecked } = (await shown(phone, world.invitations.make({ who: tang, by }).app)).preview;
    return [inviterRole, isChecked];
  };
  assert.deepEqual([await roles(he), await roles(chen)], [['', false], ['member', false]]);
  await world.join(he, { role: ADMIN });
  assert.deepEqual(await roles(he), ['admin', true]);
  // Without that the user looks at the team again, also after one tap on the other side.
  await phone.take(world.invitations.make({ who: tang, by: chen }).app);
  assert.equal(phone.asking.isByLink, true);
  await letIn(world, phone, 3);
  assert.deepEqual([phone.asking.step, phone.asking.facts.wasPreviewed], ['reviewing', true]);
  assert.equal(askedForKeys(world), false);
});

test('what the server leaves out of an invitation is not taken for a yes', async () => {
  const { world, tang, phone } = await outside();
  const sent = world.invitations.make({ who: tang });
  world.answer = async (request, who) => {
    if (!isAt('/preview')(request)) return null;
    const { expiresAt, projectCode, requiresConfirmation, ...rest } =
      JSON.parse((await world.route(request, who)).body);
    return reply(200, rest);
  };
  const { preview } = await shown(phone, sent.web);
  assert.deepEqual([preview.isOpen, preview.expiresAt, preview.projectCode], [true, 0, '']);
  assert.equal(await obstacleOf(phone.take(sent.app)), 'another-team');
  await phone.take(world.invitations.make().web);
  assert.deepEqual([phone.team.isGuest, phone.asking.expiresAt], [true, world.time + 48 * HOUR]);
});

test('an invitation is shown to its own server only', async () => {
  const { world, tang, phone } = await outside();
  const sent = world.invitations.make({ who: tang });
  const { preview } = await shown(phone, sent.app);
  world.seen.length = 0;
  for (const text of [
    sent.app.replace(world.instanceId, randomUUID()), sent.web.replace('shanque', 'kuaidi'),
    sent.web.replace('.example', '.example:8443'),
  ]) {
    const invitation = readTeamInvitation(text);
    assert.equal(await phone.sync.isFor(invitation), false, text);
    const { sync } = phone;
    for (const run of [
      () => sync.preview(invitation), () => sync.join(invitation, preview), () => sync.declineInvite(invitation),
    ]) {
      assert.equal(await obstacleOf(run()), 'refused', text);
    }
  }
  // A code does not say whose it is, so that is for the user to know.
  for (const text of [sent.app, sent.web, sent.code]) {
    assert.equal(await phone.sync.isFor(readTeamInvitation(text)), true, text);
  }
  assert.deepEqual(world.seen, []);
});

for (const [what, change] of [
  ['another commit', () => ({ hash: new Uint8Array(randomBytes(32)) })],
  ['another place for its commit', ({ seq }) => ({ seq: seq - 1 })],
  ['a commit that is not there', ({ seq }) => ({ seq: seq + 1 })],
]) {
  test(`an invitation that names ${what} is not used`, async () => {
    const { world, tang, phone } = await outside();
    const sent = world.invitations.make({ who: tang });
    const { app } = world.invitations.written(world.instanceId, { ...sent, ...change(sent) });
    assert.equal(await obstacleOf(phone.take(app)), 'another-team');
    assert.deepEqual(wasUsed(world), [false]);
    assertClean(phone);
  });
}

test('an invitation for whoever has it names no commit', async () => {
  const { world, phone } = await outside();
  // Somebody could have put another one in.
  assert.equal(await obstacleOf(phone.take(world.invitations.make().app)), 'another-team');
  assert.deepEqual(wasUsed(world), [false]);
  assertClean(phone);
});

for (const [what, obstacle, breaks] of [
  ['has a commit that nobody signed', 'another-team', ({ team: { rows } }) => {
    rows[1].signature = rows[0].signature;
  }],
  ['has receipts of another server', 'another-team', async (world) => {
    world.receiptKey = (await newDevice(world.owner)).sign;
  }],
  ['does not come to its end', 'unreached', (world) => {
    world.answer = async (request, who) => {
      if (!request.path.endsWith('/chain')) return null;
      const answer = JSON.parse((await world.route(request, who)).body);
      return reply(200, { ...answer, commits: answer.commits.slice(0, -1) });
    };
  }],
  ['comes from a server that calls itself something else', 'unreached', (world) => {
    world.answer = async (request, who) => {
      if (!request.path.endsWith('/preview')) return null;
      return reply(200, { ...JSON.parse((await world.route(request, who)).body), instanceId: randomUUID() });
    };
  }],
]) {
  test(`a team whose record ${what} is not joined`, async () => {
    const { world, tang, phone } = await outside();
    const { app, web } = world.invitations.make({ who: tang });
    await breaks(world);
    for (const text of [app, web]) assert.equal(await obstacleOf(phone.take(text)), obstacle);
    assert.deepEqual(wasUsed(world), [false]);
    assertClean(phone);
  });
}

test('a server that does not say which one it is gets no invitation', async () => {
  const { world, tang, phone } = await outside();
  phone.signer = async () => NO_NETWORK();
  const invitation = readTeamInvitation(world.invitations.make({ who: tang }).code);
  assert.equal(await obstacleOf(phone.sync.isFor(invitation)), 'unreached');
  assert.equal(await obstacleOf(phone.sync.preview(invitation)), 'unreached');
  assert.deepEqual(world.seen, []);
});

test('one tap lets in whoever came by a link from the app', async () => {
  const { world, lin, tang, phone } = await outside();
  const sent = world.invitations.make({ who: tang });
  await phone.take(sent.app);
  const { asking, team } = phone;
  assert.deepEqual([asking.step, asking.isByLink, asking.cameBy, asking.inviterId, asking.inviterName],
    ['waiting', true, 'app', lin.id, '林晓']);
  assert.deepEqual([team.name, team.isGuest, team.approval, team.content.names[lin.id]],
    ['支付组', false, 'none', '林晓']);
  assert.deepEqual([wasUsed(world), world.requests.length, world.requests[0].deviceModel], [[true], 1, MODEL]);
  // By this the computer that sent it knows that nobody else has it.
  await verifyTeamInvite(askedFor(world), idBytes(sent.row.id), idBytes(tang.id), sent.secret);
  await phone.restart();
  assert.deepEqual(phone.asking, asking);
  await letIn(world, phone, 3);
  assert.deepEqual([phone.team.approval, phone.asking, phone.content.keyState], ['approved', null, 'open']);
  assert.deepEqual([alarmsOf(world), askedForKeys(world)], [[], true]);
});

test('a declined request retains the invitation but only digits can approve the next request', async () => {
  const { world, tang, phone } = await outside();
  const sent = world.invitations.make({ who: tang });
  await phone.take(sent.app);
  await world.act(world.computer, phone.asking.requestId, 'decline');
  await phone.sync.refresh();
  await phone.restart();
  await phone.ask(MODEL);
  const { invite, mac } = askedFor(world);
  assert.deepEqual([invite, mac], [idBytes(sent.row.id), undefined]);
  await phone.restart();
  assert.deepEqual([phone.asking.followsDecline, phone.asking.isByLink, phone.code], [true, false, '']);
  await letIn(world, phone, 3);
  assert.deepEqual([phone.asking.end.reason, askedForKeys(world)], ['unproven', false]);
});

test('a failed decline write never restores the old invitation proof, even when the next request is limited', async () => {
  const { world, tang, phone } = await outside();
  const sent = world.invitations.make({ who: tang });
  const look = await shown(phone, sent.app);
  await join(phone, look);
  const { requestId } = phone.asking;
  await world.act(world.computer, requestId, 'decline');
  phone.files.fails = (step) => step.startsWith('write ') && step.endsWith('/marks.json');
  await phone.sync.refresh().catch((error) => assert.match(error.message, /no storage/));
  assert.equal((await phone.saved()).keys.request.id, requestId);
  await phone.restart();
  assert.deepEqual([phone.asking.end?.reason, phone.asking.isByLink, phone.code], ['declined', false, '']);
  phone.files.fails = () => false;
  answerWith(world, isAt('/devices/requests'), reply(429, { error: 'rate_limited' }));
  assert.equal(await obstacleOf(join(phone, look)), 'too-often');
  await phone.restart();
  assert.equal(phone.asking.end.reason, 'declined');
  await join(phone, look);
  const { invite, mac } = askedFor(world);
  assert.deepEqual([idText(invite), mac, phone.asking.followsDecline, phone.code], [sent.row.id, undefined, true, '']);
  await letIn(world, phone, 3);
  assert.equal(phone.asking.end.reason, 'unproven');
});

for (const expires of [false, true]) {
  test(`a new targeted invitation replaces a declined open one${expires ? ' after expiry' : ' while still a guest'}`, async () => {
    const { world, phone, tang } = await outside();
    const first = world.invitations.make();
    await phone.take(first.web);
    await world.act(world.computer, phone.asking.requestId, 'decline');
    await phone.sync.refresh();
    answerWith(world, isAt('/devices/requests'), reply(429, { error: 'rate_limited' }));
    assert.equal(await obstacleOf(phone.ask(MODEL)), 'too-often');
    await phone.restart();
    assert.equal(phone.asking.end.reason, 'declined');
    if (expires) {
      pass(world, phone, 49 * HOUR);
      await phone.sync.refresh();
      assert.equal(phone.asking.end.reason, 'invite-gone');
    }
    const second = world.invitations.make({ who: tang });
    const look = await shown(phone, second.app);
    if (!expires) {
      answerWith(world, isAt('/claim'), reply(429, { error: 'rate_limited' }));
      assert.equal(await obstacleOf(join(phone, look)), 'too-often');
      await phone.restart();
      assert.deepEqual([phone.asking.end.reason, (await phone.saved()).keys.invite.id], ['declined', first.row.id]);
    }
    await join(phone, look);
    await phone.restart();
    assert.deepEqual(wasUsed(world), [true, true]);
    assert.deepEqual([phone.asking.followsDecline, phone.asking.isByLink, phone.asking.end], [false, true, null]);
    assert.deepEqual([phone.team.needsDigits, phone.asking.isScannable], [false, true]);
    assert.ok(phone.code);
    await verifyTeamInvite(askedFor(world), idBytes(second.row.id), idBytes(tang.id), second.secret);
    await letIn(world, phone, 3);
    assert.equal(phone.team.approval, 'approved');
  });
}

test('a new invitation leaves an earlier digit mismatch in force', async () => {
  const { world, tang, phone } = await outside();
  await phone.take(world.invitations.make().web);
  await compare(world, phone, false);
  await phone.ask(MODEL);
  await world.act(world.computer, phone.asking.requestId, 'decline');
  await phone.sync.refresh();
  await phone.restart();
  await phone.take(world.invitations.make({ who: tang }).app);
  assert.deepEqual([phone.asking.followsDecline, phone.team.needsDigits, phone.code], [false, true, '']);
});

test('a later claim cannot revive a declined link or the code from that request', async () => {
  const { world, tang, phone } = await outside();
  const first = world.invitations.make({ who: tang });
  const second = world.invitations.make({ who: tang });
  const one = await shown(phone, first.app);
  const two = await shown(phone, second.app);
  await join(phone, one);
  const oldCode = phone.code;
  assert.ok(oldCode);
  await world.act(world.computer, phone.asking.requestId, 'decline');
  await phone.sync.refresh();
  const claims = (sent) => answerWith(world, isAt('/claim'),
    reply(200, { teamId: world.teamId, inviteId: sent.row.id, status: 'active' }));
  claims(second);
  await join(phone, two);
  assert.ok(phone.code && phone.code !== oldCode);
  await verifyTeamInvite(askedFor(world), idBytes(second.row.id), idBytes(tang.id), second.secret);
  await phone.sync.withdraw(world.teamId);
  await phone.restart();
  claims(first);
  assert.equal(await obstacleOf(join(phone, one)), 'gone');
  assert.deepEqual([phone.code, world.requests.length, (await phone.saved()).keys.invite.id], ['', 2, second.row.id]);
});

test('without a saved link hash the claim identifies which targeted invitation was declined', async () => {
  const { world, tang, phone } = await outside();
  const first = world.invitations.make({ who: tang });
  const second = world.invitations.make({ who: tang });
  const one = await shown(phone, first.app);
  const two = await shown(phone, second.app);
  await join(phone, one);
  await world.act(world.computer, phone.asking.requestId, 'decline');
  await phone.sync.refresh();
  const { keys, marks } = await phone.saved();
  // What an earlier release kept, before it distinguished reasons for comparing digits.
  delete keys.invite.tokenHash;
  keys.declinedLinks = [];
  delete marks.digitsForInvite;
  for (const item of marks.dropped) {
    delete item.declinedBy;
    delete item.declinedInviteId;
  }
  await phone.store.writeKeys(world.teamId, keys);
  await phone.store.writeMarks(world.teamId, marks);
  await phone.restart();
  const claims = (sent) => answerWith(world, isAt('/claim'),
    reply(200, { teamId: world.teamId, inviteId: sent.row.id, status: 'active' }));
  claims(second);
  await join(phone, two);
  assert.deepEqual([phone.asking.followsDecline, phone.asking.isByLink, phone.code], [false, true, '']);
  await verifyTeamInvite(askedFor(world), idBytes(second.row.id), idBytes(tang.id), second.secret);
  await phone.sync.withdraw(world.teamId);
  await phone.restart();
  claims(first);
  assert.equal(await obstacleOf(join(phone, one)), 'gone');
  assert.equal((await phone.saved()).keys.invite.id, second.row.id);
});

test('when a declined link expires the retry still explains the digits and accepts a match', async () => {
  const { world, tang, phone } = await outside();
  await phone.take(world.invitations.make({ who: tang }).app);
  await world.act(world.computer, phone.asking.requestId, 'decline');
  await phone.sync.refresh();
  pass(world, phone, 48 * HOUR);
  await phone.ask(MODEL);
  const { invite, mac } = askedFor(world);
  assert.deepEqual([invite, mac, phone.asking.followsDecline, phone.code], [undefined, undefined, true, '']);
  await compare(world, phone);
  await letIn(world, phone, 4);
  assert.equal(phone.team.approval, 'approved');
});

test('a link from the app holds the server to its record', async () => {
  const { world, lin, tang, phone } = await outside();
  const look = await shown(phone, world.invitations.make({ who: tang }).app);
  const { instanceId, teamId } = world;
  const { computer, devices, receiptKey, receiptSeed, team } = await TeamWorld.start(lin, { instanceId, teamId });
  // The server showed one record before the invitation was used, and has another one now.
  Object.assign(world, { computer, devices, receiptKey, receiptSeed, team });
  team.world = world;
  world.projects.clear();
  await join(phone, look);
  assert.equal(phone.asking.step, 'waiting');
  await letIn(world, phone, 3);
  assert.deepEqual([phone.asking.step, phone.asking.end.reason], ['over', 'unproven']);
  assert.deepEqual([alarmsOf(world), askedForKeys(world)], [['chain_conflict'], false]);
});

for (const [who, isOpen] of KINDS) {
  test(`a link on the web ${who} takes digits and another look`, async () => {
    const { world, lin, tang, phone } = await outside();
    const { web, row } = world.invitations.make(isOpen ? {} : { who: tang });
    await phone.take(web);
    const { asking, code, team } = phone;
    assert.deepEqual([asking.step, asking.isByLink, asking.isScannable, code], ['waiting', false, false, '']);
    assert.equal(asking.cameBy, isOpen ? 'open' : 'web');
    assert.deepEqual([asking.inviterId, asking.inviterName, team.name, team.isGuest], [lin.id, '林晓', '支付组', isOpen]);
    assert.equal(team.content.names[lin.id], '林晓');
    const { invite, mac } = askedFor(world);
    assert.deepEqual([idText(invite), mac], [row.id, undefined]);
    await compare(world, phone);
    await letIn(world, phone, 4);
    const facts = {
      ownerId: lin.id, approverId: lin.id, recovery: { isByCompany: false, fingerprint: '' }, wasPreviewed: true,
    };
    assert.deepEqual([phone.asking.step, phone.asking.facts, phone.team.isGuest], ['reviewing', facts, false]);
    assert.equal(askedForKeys(world), false);
    await phone.sync.review(world.teamId, phone.asking.requestId, true);
    assert.deepEqual([phone.team.approval, phone.asking, phone.content.keyState], ['approved', null, 'open']);
    assert.deepEqual([alarmsOf(world), askedForKeys(world)], [[], true]);
  });
}

test('a server is asked for nothing that it keeps from somebody who is not let in yet', async () => {
  const { world, phone } = await outside();
  const refused = [];
  world.answer = async (request, who) => {
    const answer = await world.route(request, who);
    if (answer.status >= 400) refused.push([request.method, request.path, answer.status]);
    return answer;
  };
  await phone.take(world.invitations.make().web);
  await phone.sync.refresh();
  await compare(world, phone);
  await phone.sync.refresh();
  assert.deepEqual(refused, []);
  const { content } = phone;
  assert.deepEqual([content.projects, content.waiting, content.keyState, content.isPartial], [[], [], 'unknown', true]);
});

test('an approval by a link that names nothing is turned down', async () => {
  const { world, tang, phone } = await outside();
  await phone.take(world.invitations.make({ who: tang }).web);
  await letIn(world, phone, 3);
  assert.deepEqual([phone.asking.step, phone.asking.end.reason], ['over', 'unproven']);
  assert.deepEqual([alarmsOf(world), askedForKeys(world)], [['invalid_signature'], false]);
});

test('a team that is not what it was said to be is not joined', async () => {
  const { world, lin, tang, phone } = await outside({ company: true });
  const look = await shown(phone, world.invitations.make({ who: tang }).web);
  const now = look.preview.recovery;
  // The server showed a record before that only members can open.
  const before = { isByCompany: false, fingerprint: '' };
  await join(phone, { ...look, preview: { ...look.preview, recovery: before } });
  await compare(world, phone);
  await letIn(world, phone, 4);
  const end = { reason: 'changed', by: '', before, now };
  assert.deepEqual([phone.asking.step, phone.asking.end], ['over', end]);
  await phone.restart();
  assert.deepEqual([phone.asking.step, phone.asking.end], ['over', end]);
  assert.deepEqual([alarmsOf(world), askedForKeys(world)], [['chain_conflict'], false]);
  // The user has seen by now what it is, and looks at it once more if they still want to join.
  await world.revoke({ id: world.requests[0].deviceId });
  await phone.ask(MODEL);
  await compare(world, phone);
  await letIn(world, phone, 4);
  assert.deepEqual([phone.asking.step, phone.asking.facts],
    ['reviewing', { ownerId: lin.id, approverId: lin.id, recovery: now, wasPreviewed: false }]);
});

for (const [who, isOpen] of KINDS) {
  test(`an answer that gets lost uses an invitation ${who} once`, async () => {
    const { world, tang, phone } = await outside();
    const look = await shown(phone, linkOf(world, tang, isOpen));
    lose(world, isAt('/claim'));
    assert.equal(await obstacleOf(join(phone, look)), 'unreached');
    assert.deepEqual([phone.sync.teams(), wasUsed(world), world.requests], [[], [true], []]);
    await join(phone, look);
    assert.deepEqual([phone.asking.step, phone.asking.isByLink, world.requests.length], ['waiting', false, 1]);
    // What the server calls the invitation never came, so digits have to do.
    assert.deepEqual([askedFor(world).invite, askedFor(world).mac], [undefined, undefined]);
  });

  for (const isDropped of [false, true]) {
    test(`the next look tells that an invitation ${who} ${isDropped ? 'never got there' : 'was used'}`, async () => {
      const { world, tang, phone } = await outside();
      const text = linkOf(world, tang, isOpen);
      lose(world, isAt('/claim'), isDropped);
      assert.equal(await obstacleOf(phone.take(text)), 'unreached');
      // The app is closed, and nobody knows yet whether the account is in that team.
      await phone.restart();
      assert.deepEqual(phone.sync.teams(), []);
      cut(world);
      await phone.sync.refresh();
      assert.deepEqual([phone.sync.teams(), phone.files.all.size > 0], [[], true]);
      world.answer = null;
      await phone.sync.refresh();
      if (isDropped) {
        assertClean(phone);
        await phone.take(text);
      } else {
        assert.deepEqual([phone.team.approval, phone.team.isGuest, phone.asking], ['none', isOpen, null]);
        await phone.ask(MODEL);
      }
      assert.deepEqual([phone.asking.step, wasUsed(world), world.requests.length], ['waiting', [true], 1]);
    });
  }
}

test('the server says why it does not take an invitation', async () => {
  const { world, tang, phone } = await outside();
  const { row, app } = world.invitations.make({ who: tang });
  const look = await shown(phone, app);
  const refuses = async (reason) => {
    assert.equal(await obstacleOf(join(phone, look)), reason);
    assert.deepEqual([wasUsed(world), world.requests], [[false], []], reason);
    assertClean(phone);
  };
  phone.files.fails = (step) => step.startsWith('write') && step.endsWith('/keys');
  assert.equal(await obstacleOf(join(phone, look)), 'cannot-keep');
  assert.deepEqual([phone.sync.teams(), world.count('/claim')], [[], 0]);
  phone.files.fails = () => false;
  world.rekeys.push({ id: randomUUID(), reason: 'wrap_limit', createdAt: new Date(world.time).toISOString() });
  await refuses('updating');
  world.rekeys.length = 0;
  answerWith(world, isAt('/claim'), reply(429, { error: 'rate_limited', retryAfter: 600 }));
  await refuses('too-often');
  phone.now += 600_000;
  world.isRestoring = true;
  await refuses('restoring');
  world.isRestoring = false;
  answerWith(world, isAt('/claim'), reply(200, { teamId: randomUUID(), inviteId: row.id, status: 'active' }));
  await refuses('another-team');
  // What stands in front of the server has nothing to say about it.
  answerWith(world, isAt('/claim'), reply(403, '<html>'));
  assert.equal(await obstacleOf(join(phone, look)), 'unreached');
  row.isRevoked = true;
  await refuses('gone');
  assert.equal(await obstacleOf(phone.sync.preview(look.invitation)), 'gone');
  row.isRevoked = false;
  // So many come at once that the server has them wait for a second.
  phone.meanwhile = async () => { phone.now += 1000; };
  answerWith(world, isAt('/claim'), reply(429, { error: 'rate_limited', retryAfter: 1 }));
  await join(phone, look);
  assert.deepEqual([phone.asking.step, phone.asking.isByLink, wasUsed(world), phone.waited],
    ['waiting', true, [true], [1000]]);
});

for (const isDropped of [false, true]) {
  test(`joining again asks once when the ${isDropped ? 'request' : 'answer to it'} got lost`, async () => {
    const { world, tang, phone } = await outside();
    const look = await shown(phone, world.invitations.make({ who: tang }).app);
    lose(world, isAt('/devices/requests'), isDropped);
    assert.equal(await obstacleOf(join(phone, look)), 'unreached');
    assert.equal(phone.asking.step, 'waiting');
    await join(phone, look);
    const counts = () => [world.requests.length, world.count('/claim')];
    assert.deepEqual([counts(), phone.asking.isByLink, phone.asking.expiresAt], [[1, 1], true, world.time + 48 * HOUR]);
    // It was let in by the time somebody opens the link again.
    await world.approve(world.requests[0].requestId, world.computer, 3);
    await join(phone, look);
    assert.deepEqual([counts(), phone.team.approval], [[1, 1], 'approved']);
  });
}

test('an invitation that was used counts, also when nothing more can be kept', async () => {
  const { world, tang, phone } = await outside();
  const look = await shown(phone, world.invitations.make({ who: tang }).app);
  world.answer = async (request) => {
    if (isAt('/claim')(request)) phone.files.fails = (step) => step.startsWith('write');
    return null;
  };
  assert.equal(await obstacleOf(join(phone, look)), 'cannot-keep');
  assert.deepEqual([phone.team.name, phone.team.approval, phone.asking, world.requests], ['支付组', 'none', null, []]);
  phone.files.fails = () => false;
  await join(phone, look);
  assert.deepEqual([phone.asking.step, phone.asking.isByLink, world.count('/claim')], ['waiting', true, 1]);
});

test('without an answer about the last time nothing is asked for again', async () => {
  const { world, tang, phone } = await outside();
  const look = await shown(phone, world.invitations.make({ who: tang }).app);
  await join(phone, look);
  await phone.sync.withdraw(world.teamId);
  const isRecord = ({ path }) => path.includes('/chain/from/');
  answerWith(world, isRecord, reply(502, '<html>'));
  assert.equal(await obstacleOf(join(phone, look)), 'unreached');
  answerWith(world, isRecord, reply(401, { error: 'invalid_token' }));
  assert.equal(await obstacleOf(join(phone, look)), 'sign-in');
  assert.equal(world.requests.length, 1);
  await join(phone, look);
  assert.deepEqual([phone.asking.step, world.requests.length, world.count('/claim')], ['waiting', 2, 1]);
});

test('a paused team takes no invitation', async () => {
  const { world, tang, phone } = await outside();
  await phone.take(world.invitations.make().web);
  const look = await shown(phone, world.invitations.make({ who: tang }).app);
  await phone.sync.withdraw(world.teamId);
  await world.join(person('何佳'));
  const { rows } = world.team;
  rows.at(-1).signature = rows[0].signature;
  await phone.sync.refresh();
  assert.deepEqual(phone.pauses, { team: 'invalid_signature' });
  assert.equal(await obstacleOf(join(phone, look)), 'paused');
  assert.deepEqual([wasUsed(world), world.requests.length], [[true, false], 1]);
});

test('an open invitation that runs out takes the request with it', async () => {
  const { world, phone } = await outside();
  const { web } = world.invitations.make();
  const end = world.time + 48 * HOUR;
  pass(world, phone, 40 * HOUR);
  await phone.take(web);
  await phone.sync.refresh();
  assert.deepEqual([phone.asking.step, phone.asking.expiresAt], ['waiting', end]);
  await phone.sync.remove(world.teamId);
  assert.equal(phone.asking.step, 'waiting');
  pass(world, phone, 9 * HOUR);
  await phone.sync.refresh();
  assert.deepEqual([phone.asking.step, phone.asking.end.reason, phone.team.name], ['over', 'invite-gone', '支付组']);
  assert.equal((await phone.saved()).keys.request, null);
  // It says so until somebody has read it, and asks for nothing meanwhile.
  await phone.restart();
  world.seen.length = 0;
  await phone.sync.refresh();
  assert.deepEqual([phone.asking.end.reason, phone.team.connection], ['invite-gone', 'online']);
  assert.deepEqual(world.seen.map(({ path }) => path), ['/api/v1/teams']);
  assert.equal(await obstacleOf(phone.ask(MODEL)), 'gone');
  await phone.sync.remove(world.teamId);
  assertClean(phone);
  assert.deepEqual(alarmsOf(world), []);
  // Another one is as good as the first was.
  await phone.take(world.invitations.make().web);
  assert.equal(phone.asking.step, 'waiting');
});

test('an open invitation that runs out before the phone asks says so', async () => {
  const { world, phone } = await outside();
  lose(world, isAt('/claim'));
  assert.equal(await obstacleOf(phone.take(world.invitations.make().web)), 'unreached');
  await phone.sync.refresh();
  // The record is there to read, so the server took it.
  assert.deepEqual([phone.team.isGuest, phone.asking], [true, null]);
  pass(world, phone, 49 * HOUR);
  await phone.sync.refresh();
  assert.deepEqual([phone.asking.step, phone.asking.requestId, phone.asking.end.reason], ['over', '', 'invite-gone']);
  assert.deepEqual(world.requests, []);
});

for (const isWaiting of [false, true]) {
  test(`whoever asks ${isWaiting ? 'again ' : ''}with an open invitation that ran out reads so at once`, async () => {
    const { world, phone } = await outside();
    await phone.take(world.invitations.make().web);
    if (!isWaiting) await phone.sync.withdraw(world.teamId);
    assert.equal(phone.asking?.step, isWaiting ? 'waiting' : undefined);
    pass(world, phone, 49 * HOUR);
    assert.equal(await obstacleOf(phone.ask(MODEL)), 'gone');
    assert.equal(phone.asking.end.reason, 'invite-gone');
  });
}

test('whoever is in the team after all reads nothing of an invitation that ran out', async () => {
  const { world, tang, phone } = await outside();
  await phone.take(world.invitations.make().web);
  pass(world, phone, 49 * HOUR);
  await phone.sync.refresh();
  assert.equal(phone.asking.end.reason, 'invite-gone');
  await world.join(tang);
  await phone.sync.refresh();
  assert.deepEqual([phone.asking, phone.team.approval, phone.team.isGuest], [null, 'none', false]);
  await phone.restart();
  assert.equal(phone.asking, null);
});

test('another invitation takes the place of one that ran out', async () => {
  const { world, tang, phone } = await outside();
  await phone.take(world.invitations.make().web);
  pass(world, phone, 49 * HOUR);
  await phone.sync.refresh();
  assert.equal(phone.asking.end.reason, 'invite-gone');
  await phone.take(world.invitations.make({ who: tang }).app);
  assert.deepEqual([phone.asking.step, phone.asking.isByLink, phone.asking.end], ['waiting', true, null]);
  await letIn(world, phone, 3);
  assert.equal(phone.team.approval, 'approved');
});

test('once somebody said yes to the account the time of the invitation does not matter', async () => {
  const { world, tang, phone } = await outside();
  const { row, web } = world.invitations.make();
  pass(world, phone, 40 * HOUR);
  await phone.take(web);
  assert.equal(phone.asking.expiresAt, world.time + 8 * HOUR);
  world.invite(tang);
  row.isConfirmed = true;
  world.answer = async ({ path }) => path.includes('/chain/') ? NO_NETWORK() : null;
  await phone.sync.refresh();
  // The list of teams is enough to know that.
  assert.deepEqual([phone.team.connection, phone.team.isGuest], ['offline', false]);
  world.answer = null;
  await phone.sync.refresh();
  assert.deepEqual([phone.team.isGuest, phone.asking.step, phone.asking.expiresAt],
    [false, 'waiting', world.time + 48 * HOUR]);
  // Being out of the team is something else from then on than an invitation that ran out.
  await world.join(tang);
  await world.remove(tang);
  await phone.sync.refresh();
  assert.equal(phone.team.farewell.reason, 'removed');
});

test('an invitation that is over leaves digits', async () => {
  const { world, tang, phone } = await outside();
  await phone.take(world.invitations.make({ who: tang }).app);
  pass(world, phone, 48 * HOUR);
  await phone.sync.refresh();
  assert.deepEqual([phone.asking.step, phone.asking.end.reason], ['over', 'expired']);
  await phone.ask(MODEL);
  const { invite, mac } = askedFor(world);
  assert.deepEqual([world.requests.length, invite, mac, phone.asking.isByLink], [2, undefined, undefined, false]);
  assert.equal(world.requests[1].deviceModel, MODEL);
  // The link named the record, so there is nothing more to look at.
  await compare(world, phone);
  await letIn(world, phone, 4);
  assert.equal(phone.team.approval, 'approved');
});

test('one tap is no good for a request that does not show the invitation', async () => {
  const { world, tang, phone } = await outside();
  await phone.take(world.invitations.make({ who: tang }).app);
  pass(world, phone, 48 * HOUR);
  await phone.sync.refresh();
  await phone.ask(MODEL);
  await letIn(world, phone, 3);
  assert.deepEqual([phone.asking.end.reason, alarmsOf(world)], ['unproven', ['invalid_signature']]);
});

for (const isAgain of [false, true]) {
  test(`after digits that differ an invitation is no good${isAgain ? ', also opened again' : ''}`, async () => {
    const { world, tang, phone } = await outside();
    const look = await shown(phone, world.invitations.make({ who: tang }).app);
    await join(phone, look);
    await compare(world, phone, false);
    assert.equal(phone.asking.end.reason, 'mismatch');
    await (isAgain ? join(phone, look) : phone.ask(MODEL));
    const { invite, mac } = askedFor(world);
    assert.deepEqual([world.requests.length, invite, mac, world.count('/claim')], [2, undefined, undefined, 1]);
    assert.deepEqual([phone.asking.isScannable, phone.code], [false, '']);
    await letIn(world, phone, 3);
    assert.deepEqual([phone.asking.end.reason, askedForKeys(world)], ['unproven', false]);
  });
}

for (const [link, wasPreviewed] of [['app', false], ['web', true]]) {
  test(`after digits that differ the user looks at the team again, also with a link from the ${link}`, async () => {
    const { world, tang, phone } = await outside();
    await phone.take(world.invitations.make({ who: tang })[link]);
    await compare(world, phone, false);
    await phone.ask(MODEL);
    await compare(world, phone);
    await letIn(world, phone, 4);
    // What the page said of the team still has to hold.
    assert.deepEqual([phone.asking.step, phone.asking.facts.wasPreviewed], ['reviewing', wasPreviewed]);
  });
}

test('what somebody gives up who is not let in yet is taken back', async () => {
  const { world, phone } = await outside();
  await phone.take(world.invitations.make().web);
  await compare(world, phone, false);
  const { alarms, dropped } = (await phone.saved()).marks;
  assert.deepEqual([phone.asking.end.reason, phone.team.isGuest, world.requests[0].status],
    ['mismatch', true, 'withdrawn']);
  // The server takes no alarm from outside of the team, so none waits for that.
  assert.deepEqual([alarms, dropped.map(({ isOpen }) => isOpen), world.alarms], [[], [false], []]);
});

for (const hasLooked of [true, false]) {
  test(`whoever was removed ${hasLooked ? 'and has seen that ' : ''}can come back by an invitation`, async () => {
    const { world, tang } = await outside();
    const phone = new Phone(world, tang);
    await phone.holds(await world.join(tang));
    await phone.sync.refresh();
    const before = [...(await phone.saved()).keys.scopes.get('').keys.values()].map((key) => key.bytes());
    assert.deepEqual([phone.team.approval, before.length], ['approved', 1]);
    await world.remove(tang);
    if (hasLooked) {
      await phone.sync.refresh();
      assert.equal(phone.team.farewell.reason, 'removed');
    }
    await phone.take(world.invitations.make({ who: tang }).app);
    assert.deepEqual([phone.team.farewell, phone.asking.step, phone.asking.isByLink], [null, 'waiting', true]);
    assert.equal((await phone.saved()).keys.scopes.get('')?.keys.size ?? 0, 0);
    await letIn(world, phone, 3);
    assert.deepEqual([phone.team.approval, phone.pauses, phone.content.keyState], ['approved', {}, 'open']);
    const after = [...(await phone.saved()).keys.scopes.get('').keys.values()];
    assert.equal(after.some((key) => before.some((old) => Buffer.compare(old, key.bytes()) === 0)), false);
  });
}

test('whoever was removed reads so until the server takes another invitation', async () => {
  const { world, tang } = await outside();
  const phone = new Phone(world, tang);
  await phone.holds(await world.join(tang));
  await phone.sync.refresh();
  await world.remove(tang);
  await phone.sync.refresh();
  const { farewell } = phone.team;
  assert.equal(farewell.reason, 'removed');
  const files = [...phone.files.all.keys()].sort();
  // An open one is for people the server knows nothing of.
  const open = await shown(new Phone(world, person('何佳')), world.invitations.make().web);
  assert.equal(await obstacleOf(join(phone, open)), 'gone');
  const look = await shown(phone, world.invitations.make({ who: tang }).app);
  lose(world, isAt('/claim'), true);
  assert.equal(await obstacleOf(join(phone, look)), 'unreached');
  assert.deepEqual([phone.team.farewell, [...phone.files.all.keys()].sort()], [farewell, files]);
  await phone.restart();
  assert.deepEqual([phone.team.farewell, phone.asking], [farewell, null]);
  await join(phone, look);
  assert.deepEqual([phone.team.farewell, phone.asking.step], [null, 'waiting']);
});

test('an invitation that does not work leaves one that did as it was', async () => {
  const { world, tang, phone } = await outside();
  await phone.take(world.invitations.make().web);
  await compare(world, phone);
  await letIn(world, phone, 4);
  const stands = () => [phone.asking?.step, phone.asking?.facts?.wasPreviewed];
  assert.deepEqual(stands(), ['reviewing', true]);
  // The server goes back to before that, and somebody sends one more.
  world.out.add(tang.id);
  world.invites.length = 0;
  world.isRestoring = true;
  await phone.look();
  world.isRestoring = false;
  const next = world.invitations.make({ who: tang });
  answerWith(world, isAt('/claim'), reply(404, { error: 'not_found' }));
  assert.equal(await obstacleOf(phone.take(next.web)), 'gone');
  assert.deepEqual([stands(), phone.team.isRestoring], [['reviewing', true], true]);
});

test('an invitation is only in the sealed file with the keys, for as long as it is needed', async () => {
  const { world, tang, phone } = await outside();
  const sent = world.invitations.make({ who: tang });
  await phone.take(sent.app);
  const [token, ...secrets] = secretsOf(sent);
  const { keys } = await phone.saved();
  assert.deepEqual([...keys.invite.secret.bytes()], [...sent.secret]);
  const prints = [phone.sync, keys].map((whole) => inspect(whole, { depth: Infinity }));
  prints.push(JSON.stringify(phone.sync.teams()));
  for (const [path, bytes] of phone.files.all) {
    assert.equal(Buffer.from(bytes).includes(Buffer.from(sent.secret)), false, path);
    prints.push(Buffer.from(bytes).toString('latin1'));
  }
  for (const print of prints) {
    assert.equal([token, ...secrets].some((part) => print.includes(part)), false);
  }
  // The server knows the token, and nobody but whoever made the link has the secret.
  for (const { path, body } of world.seen) {
    assert.equal(path.includes(token) || secrets.some((part) => path.includes(part) || body?.includes(part)), false);
  }
  await letIn(world, phone, 3);
  assert.deepEqual([phone.team.approval, (await phone.saved()).keys.invite], ['approved', null]);
});

test('an invitation can be turned down', async () => {
  const { world, tang, phone } = await outside();
  const { row, app } = world.invitations.make({ who: tang });
  const invitation = readTeamInvitation(app);
  cut(world);
  assert.equal(await obstacleOf(phone.sync.declineInvite(invitation)), 'unreached');
  lose(world, isAt('/decline'));
  assert.equal(await obstacleOf(phone.sync.declineInvite(invitation)), 'unreached');
  await phone.sync.declineInvite(invitation);
  assert.deepEqual([row.isRevoked, wasUsed(world)], [true, [false]]);
  assertClean(phone);
});

test('a limited invitation read respects its own wait without blocking a different operation', async () => {
  const { world, phone, tang } = await outside();
  const one = linkOf(world, tang, true);
  const other = linkOf(world, tang, true);
  const wait = reply(429, { error: 'rate_limited', retryAfter: 10 });
  answerWith(world, isAt('/preview'), wait);
  await assert.rejects(shown(phone, one));
  await assert.rejects(shown(phone, one));
  assert.equal(world.count('/preview'), 1);
  answerWith(world, isAt('/chain'), wait);
  await assert.rejects(shown(phone, other));
  await assert.rejects(shown(phone, other));
  assert.equal(world.count('/preview'), 3);
  assert.equal(world.count('/chain'), 1);
  pass(world, phone, 10_000);
  assert.equal((await shown(phone, one)).preview.teamId, world.teamId);
});
