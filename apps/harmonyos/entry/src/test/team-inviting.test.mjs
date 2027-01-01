// The pages of an invitation, over a pretend server: what it is for, and what comes of an answer that is late.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readTeamInvitation } from '../../../yuyu_kit/src/main/ets/index.ts';
import { textNodes } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { OFFICIAL, SHANQUE } from '../../../yuyu_kit/src/test/team-app.mjs';
import { paymentsTeam } from '../../../yuyu_kit/src/test/team-world.mjs';
import { TeamInviteFlow } from '../main/ets/yuyu/YuyuTeamInvite.ts';
import { TeamFlow, teamStep } from '../main/ets/yuyu/YuyuTeamFlow.ts';
import { Pages } from './team-pages.mjs';
import { calm, newApp, screenOf, Screen } from './team-flows.mjs';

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

for (const outcome of ['revoked', 'used', 'for another account']) {
  test(`a hosted invite that is ${outcome} replaces the reading message without guessing why`, async () => {
    const { world, tang, chen } = await paymentsTeam({ mode: 'hosted' });
    world.origin = OFFICIAL.origin;
    const link = world.invitations.make({ who: outcome === 'for another account' ? chen : tang });
    if (outcome === 'revoked') link.row.isRevoked = true;
    if (outcome === 'used') link.row.claimedBy = tang.id;
    const app = await newApp(world, tang, OFFICIAL);
    const preview = Promise.withResolvers();
    app.delay = request => request.path.endsWith('/preview') ? preview.promise : undefined;
    const screen = new Screen(app, { isHosted: true, name: 'Yuyu Code', inText: 'Yuyu Code' });
    const { flows } = screen;
    const navigation = {
      hostedOnly: true, servers: () => [{ ...OFFICIAL, mode: 'hosted', instanceId: world.instanceId }],
      activeId: () => OFFICIAL.id, accountId: () => tang.id,
    };
    flows.open(new TeamInviteFlow(flows, navigation, readTeamInvitation(link.web)));
    await screen.says('正在读取邀请…');
    const page = new Pages().open('TeamStepPage', { view: screen.view });
    const labels = () => {
      page.view = screen.view;
      return textNodes(page).map(node => node.text);
    };
    assert.ok(labels().includes('正在读取邀请…'));
    preview.resolve();
    await calm();
    assert.equal(world.count('/team-invites/preview'), 1);
    const zh = labels();
    assert.ok(!zh.includes('正在读取邀请…'));
    assert.ok(zh.includes('这条邀请用不了了'), zh.join(' '));
    assert.ok(zh.includes('可能过期、被撤回或者用过了，也可能是发给别的账号的。请邀请你的人再发一条。'));
    assert.deepEqual(screen.view.buttons.map(button => button.act), ['close']);
    screen.language = 'en';
    flows.update();
    const en = labels();
    assert.ok(en.includes('This invite doesn’t work anymore'));
    assert.ok(en.includes('It may have expired, been withdrawn or used, or be for another account. ' +
      'Ask whoever invited you for a new one.'));
    await screen.passes(5000, world);
    assert.equal(world.count('/team-invites/'), 1);
  });
}

test('an unavailable code suggests checking the server and lets the user paste again', async () => {
  const { flows, navigation, screen, world, tang } = await invited();
  const { code, row } = world.invitations.make({ who: tang });
  row.isRevoked = true;
  flows.open(new TeamInviteFlow(flows, navigation, readTeamInvitation(code)));
  await screen.shows('invite-server-choice');
  screen.tap('山雀内网');
  await calm();
  assert.deepEqual(screen.lines.slice(0, 2), ['找不到这条邀请', '看看服务器选对没有。选对了，就请邀请你的人再发一条。']);
  await screen.passes(500);
  screen.tap('重新粘贴');
  await screen.shows('invite-entry');
  flows.press('preview-input', world.invitations.make({ who: tang }).app);
  await screen.shows('invite-preview');
});

test('a temporary preview failure still offers a retry with the same invite', async () => {
  const { flows, navigation, screen, world, tang } = await invited();
  const link = readTeamInvitation(world.invitations.make({ who: tang }).web);
  world.answer = async ({ path }) => path.endsWith('/preview') ? { status: 503, body: '{}' } : null;
  flows.open(new TeamInviteFlow(flows, navigation, link));
  await screen.passes(500);
  assert.equal(screen.view.wait, '');
  assert.ok(!screen.lines.includes('这条邀请用不了了'));
  world.answer = null;
  screen.tap('重试');
  await screen.shows('invite-preview');
  assert.ok(screen.lines.includes('加入团队'));
});
