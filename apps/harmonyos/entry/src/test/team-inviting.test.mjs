// The pages of an invitation, over a pretend server: what it is for, and what comes of an answer that is late.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readTeamInvitation } from '../../../yuyu_kit/src/main/ets/index.ts';
import { SHANQUE } from '../../../yuyu_kit/src/test/team-app.mjs';
import { paymentsTeam } from '../../../yuyu_kit/src/test/team-world.mjs';
import { TeamInviteFlow } from '../main/ets/yuyu/YuyuTeamInvite.ts';
import { TeamFlow, teamStep } from '../main/ets/yuyu/YuyuTeamFlow.ts';
import { calm, newApp, screenOf } from './team-flows.mjs';

/** Somebody has a link of the app into a team that their phone knows nothing of yet, and opens it. */
async function invited() {
  const team = await paymentsTeam();
  const { tang, world } = team;
  const app = await newApp(world, tang);
  const screen = await screenOf(app, world);
  const { flows } = screen;
  const joined = [];
  const place = { serverId: SHANQUE.id, accountId: tang.id };
  const { origin, id } = SHANQUE;
  const navigation = {
    servers: () => [{ id, name: '山雀内网', origin, mode: 'self-hosted', instanceId: world.instanceId }],
    activeId: () => place.serverId, accountId: () => place.accountId, switchTo: () => true, checkServer: () => {},
    joined: (teamId) => joined.push(teamId),
  };
  flows.open(new TeamInviteFlow(flows, navigation, readTeamInvitation(world.invitations.make({ who: tang }).app)));
  await screen.shows('invite-preview');
  return { ...team, app, flows, joined, navigation, place, screen };
}

/** Holds back what the server says to an invitation that is used, and tells when it was asked. */
function late(app) {
  const answer = Promise.withResolvers();
  const asked = Promise.withResolvers();
  const { join } = app.desk;
  app.desk.join = async (...args) => {
    asked.resolve();
    const obstacle = await join.apply(app.desk, args);
    await answer.promise;
    return obstacle;
  };
  return { asked: asked.promise, answer: () => answer.resolve() };
}

/** Pages for something else. */
class Other extends TeamFlow {
  step() { return teamStep({ id: 'other', title: 'Other' }); }
  act() {}
}

test('pasting just the last part of an invitation explains what is missing without contacting the server', async () => {
  const { flows, navigation, screen, tang, world } = await invited();
  const { code } = world.invitations.make({ who: tang });
  const [token, , , hash] = code.split('.');
  flows.close();
  flows.open(new TeamInviteFlow(flows, navigation, null));
  await screen.shows('invite-entry');
  const calls = world.seen.length;
  for (const part of [token, hash, `  #${token}\n`]) {
    flows.press('preview-input', part);
    assert.equal(screen.view.text, '这个链接不完整');
  }
  screen.language = 'en';
  flows.update();
  assert.equal(screen.view.text, 'This link is incomplete');
  flows.press('preview-input', 'unrelated text');
  assert.equal(screen.view.text, 'Paste the full invite link or code.');
  assert.equal(world.seen.length, calls);
});

test('the invitation preview does not promise team tasks in either language', async () => {
  const { flows, screen } = await invited();
  assert.ok(screen.lines.includes('加入团队'));
  assert.doesNotMatch(screen.lines.join(' '), /任务|task/i);
  screen.language = 'en';
  flows.update();
  assert.ok(screen.lines.includes('Join team'));
  assert.doesNotMatch(screen.lines.join(' '), /任务|task/i);
});

test('an invitation says what it is for, and the team opens once it is used', async () => {
  const { app, joined, screen, world } = await invited();
  assert.deepEqual(screen.lines.slice(0, 5), ['支付组', '服务器', '山雀内网', '邀请人', '林晓']);
  assert.deepEqual([world.requests.length, joined], [0, []]);
  screen.tap('加入团队');
  await calm();
  assert.deepEqual([world.requests.length, joined], [1, [world.teamId]]);
  assert.equal(app.team().asking?.step, 'waiting');
});

test('an answer to an invitation that comes after leaving opens nothing, and leaves alone what is open since', async () => {
  const { app, flows, joined, screen } = await invited();
  const { answer, asked } = late(app);
  screen.tap('加入团队');
  await asked;
  flows.close();
  flows.open(new Other(flows));
  answer();
  await calm();
  assert.deepEqual([screen.view?.id, joined], ['other', []]);
});

/** The app locks before the server has said something to the invitation, and that comes behind the lock. */
async function lockedOut() {
  const at = await invited();
  const { answer, asked } = late(at.app);
  at.screen.tap('加入团队');
  await asked;
  at.screen.isBlocked = true;
  at.flows.update();
  answer();
  await calm();
  assert.deepEqual([at.screen.view, at.joined], [null, []]);
  return at;
}

test('the team opens after the lock when the app locks before the answer', async () => {
  const { flows, joined, screen, world } = await lockedOut();
  screen.isBlocked = false;
  flows.update();
  flows.update();
  assert.deepEqual(joined, [world.teamId]);
});

test('the team does not open for somebody else who has signed in since', async () => {
  const { flows, joined, place, screen } = await lockedOut();
  place.accountId = 'somebody-else';
  screen.isBlocked = false;
  flows.update();
  await calm();
  assert.deepEqual(joined, []);
});

test('a team invitation can lead to updates without retrying the claim', async () => {
  const { flows, joined, screen, world } = await invited();
  world.answer = async ({ path }) => path.endsWith('/claim') ?
    { status: 426, body: '{"error":"client_upgrade_required"}' } : null;
  let checked = 0;
  flows.host.openUpdates = () => { checked++; };
  screen.tap('加入团队');
  await calm();
  assert.ok(screen.lines.includes('这个团队用到了新版功能，更新鱼鱼 Code 后再打开'));
  await screen.passes(10_000);
  assert.deepEqual([joined, world.count('/claim'), world.alarms], [[], 1, []]);
  screen.language = 'en';
  flows.update();
  assert.ok(screen.lines.includes('This team uses a newer feature. Update Yuyu Code to open it again.'));
  screen.tap('Check for updates');
  assert.equal(checked, 1);
  assert.equal(screen.view, null);
});
