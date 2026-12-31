// The pages that let this phone into a team, over a pretend server: what each step says, what it takes to get to the
// next one, and what the team's home says of it.

import test from 'node:test';
import assert from 'node:assert/strict';
import { HOUR, MINUTE, reply, SECOND } from '../../../yuyu_kit/src/test/company-server.mjs';
import { AccountError, readTeamInvitation, teamFingerprint } from '../../../yuyu_kit/src/main/ets/index.ts';
import { SHANQUE, until } from '../../../yuyu_kit/src/test/team-app.mjs';
import { hexOf, idBytes } from '../../../yuyu_kit/src/test/team-ids.mjs';
import {
  ADMIN, askToJoin, COMPUTER, fields, MEMBER, paymentsTeam, person, PHONE,
} from '../../../yuyu_kit/src/test/team-world.mjs';
import { teamJoinCard, TeamJoinFlow } from '../main/ets/yuyu/YuyuTeamJoin.ts';
import { teamStepText } from '../main/ets/yuyu/YuyuTeamStepText.ts';
import { calm, MODEL, newApp, Screen } from './team-flows.mjs';

const LOOK = 4 * SECOND;
const fingerprintOf = ({ sign, kem }) => teamFingerprint(sign, kem);

/** `who` is in 林晓's team with devices of these kinds, and begins to let a new phone in. */
async function joining(kinds, { name = 'tang', before = () => {}, language = 'zh-CN' } = {}) {
  const team = await paymentsTeam();
  const { world, [name]: who } = team;
  const devices = [];
  for (const kind of kinds) {
    devices.push(devices.length === 0 ? await world.join(who, { kind }) :
      await world.addDevice(who, devices[0], { kind }));
  }
  if (kinds.length === 0 && !world.isMember(who.id)) world.invite(who);
  await before({ ...team, who, devices });
  const app = await newApp(world, who);
  await until(() => app.team()?.content);
  const screen = Object.assign(new Screen(app), { language });
  const { flows } = screen;
  const begin = (isAgain = false) => flows.open(new TeamJoinFlow(flows, world.teamId, isAgain));
  begin();
  return {
    ...team, who, devices, app, screen, flows, begin, requestId: () => app.team().asking.requestId,
    pass: (ms) => screen.passes(ms), tap: (label) => screen.tap(label),
  };
}

/** The same with digits on the screen: 林晓 has said that they are ready, or else a computer of the user. */
async function comparing(kinds = [], options = {}) {
  const team = await joining(kinds, options);
  const { devices, pass, requestId, screen, tap, world } = team;
  const checker = devices[0] ?? world.computer;
  if (kinds.includes(PHONE)) {
    await screen.shows('code');
    await calm();
    tap('改用安全码');
  }
  await screen.shows(kinds.length === 0 ? 'wait' : 'start');
  await calm();
  await world.check(requestId(), checker);
  await pass(LOOK);
  await screen.shows(`check ${checker.id}`);
  tap(options.language === 'en' ? 'Show 3-group security code' : '显示 3 组安全码');
  await screen.shows('digits');
  return { ...team, checker, digits: (await world.digits(requestId(), checker)).split(' ') };
}

test('waiting for approval does not promise team tasks in either language', async () => {
  const { flows, screen } = await joining([]);
  await screen.shows('wait');
  assert.match(screen.lines[0], /核准这台手机/);
  assert.doesNotMatch(screen.lines.join(' '), /任务|task/i);
  screen.language = 'en';
  flows.update();
  assert.match(screen.lines[0], /approve this phone/);
  assert.doesNotMatch(screen.lines.join(' '), /任务|task/i);
});

test('a phone asks once and shows its code to another phone of the user', async () => {
  const { app, devices: [, phone], flows, pass, requestId, screen, world } = await joining([COMPUTER, PHONE]);
  await screen.shows('code');
  await until(() => flows.code().length > 0);
  await calm();
  const { asking } = app.team();
  assert.deepEqual(screen.lines, [
    '用你的另一台手机扫一下', '在那台手机上打开支付组，点最上面的「扫码」。', '这台手机的指纹', asking.fingerprint,
    '48 小时内有效，可以先离开这一页。', '改用安全码', '以后再说',
  ]);
  assert.deepEqual([screen.view.mark, screen.view.peer, screen.view.hasCode], ['linking', 'phone', true]);
  assert.deepEqual(world.requests.map(({ deviceModel }) => deviceModel), [MODEL]);
  // The page leaves the code to whoever draws it.
  assert.equal(JSON.stringify(screen.view).includes('yuyu-team-enroll'), false);
  await pass(2 * HOUR);
  assert.ok(screen.lines.includes('还剩 45 小时'));
  await world.readCode(flows.code(), phone);
  await world.approve(requestId(), phone, 1);
  await pass(LOOK);
  await until(() => screen.view.mark === 'done');
  assert.ok(screen.view.buttons.every(({ isOff }) => isOff));
  assert.deepEqual([screen.view.notes, screen.view.id], [[], 'code']);
  await pass(SECOND);
  await screen.shows('');
  assert.deepEqual([app.team().approval, world.requests.length, screen.steps], ['approved', 1, ['code', '']]);
});

test('digits can be compared instead, best with a computer', async () => {
  for (const [kinds, device, title, how] of [
    [[PHONE, COMPUTER], '你的电脑', '在电脑上开始核对', '打开支付组的「成员与核准」，找到这台手机，点「开始安全码核对」。'],
    [[PHONE], '你的另一台手机', '在另一台手机上开始核对', '在那台手机上打开支付组，点最上面的「扫码」，再点「改用安全码」。'],
  ]) {
    const { app, screen, tap, flows } = await joining(kinds);
    await screen.shows('code');
    await until(() => flows.code().length > 0);
    tap('改用安全码');
    assert.deepEqual(await screen.shows('start'), [
      title, how, '这台手机的指纹', app.team().asking.fingerprint, `等${device}…`, '以后再说', '这些设备都不在手上？',
    ]);
    assert.deepEqual([screen.view.mark, screen.view.peer, screen.view.hasBack],
      ['linking', kinds.includes(COMPUTER) ? 'computer' : 'phone', true]);
    flows.goBack();
    await screen.shows('code');
    flows.goBack();
    await screen.shows('');
    // Leaving takes nothing back.
    assert.equal(app.team().asking.step, 'waiting');
  }
});

test('the user compares digits with their own computer', async () => {
  const { app, checker, devices, digits, pass, requestId, screen, tap, world } = await comparing([COMPUTER]);
  assert.deepEqual(screen.steps, ['start', `check ${checker.id}`, 'digits']);
  assert.deepEqual(screen.lines, [
    '把这 3 组数字填到电脑上', '按顺序填。电脑说核准好了，再回来点「对上了」。', ...digits, '等你的电脑核对… 还剩 10 分钟',
    '对上了', '对不上',
  ]);
  assert.deepEqual([screen.view.peer, screen.view.hasBack], ['computer', true]);
  await pass(3 * MINUTE);
  tap('对上了');
  await screen.says('[等你的电脑核准…]');
  assert.deepEqual(screen.lines, [
    '把这 3 组数字填到电脑上', '按顺序填。电脑说核准好了，再回来点「对上了」。', ...digits,
    '电脑那边核准好，这里会自己往下走。还剩 7 分钟。', '[等你的电脑核准…]', '对不上',
  ]);
  await calm();
  await world.approve(requestId(), devices[0], 2);
  await pass(LOOK);
  await until(() => screen.view.mark === 'done');
  await pass(SECOND);
  await screen.shows('');
  assert.equal(app.team().approval, 'approved');
});

test('before the digits the page says whose device it is', async () => {
  const own = await joining([COMPUTER]);
  await own.screen.shows('start');
  await until(() => own.world.requests.length > 0);
  await own.world.check(own.requestId(), own.devices[0]);
  await own.pass(LOOK);
  assert.deepEqual(await own.screen.shows(`check ${own.devices[0].id}`), [
    '和你的电脑核对', '确认是你手边这台，再显示数字。显示以后，就不能换别的设备核对了。', '团队', '支付组', '类型', '电脑',
    '设备指纹', await fingerprintOf(own.devices[0]), '还剩 10 分钟', '显示 3 组安全码', '以后再说',
  ]);
  const first = await joining([]);
  await first.screen.shows('wait');
  await until(() => first.world.requests.length > 0);
  const { computer } = first.world;
  await first.world.check(first.requestId(), computer);
  await first.pass(LOOK);
  assert.deepEqual(await first.screen.shows(`check ${computer.id}`), [
    '林晓在等你核对', '先打电话或者当面，确认是林晓本人，再显示数字。显示以后，就不能换人核对了。', '团队', '支付组', '核对的人',
    '林晓（所有者）', '对方用的设备', '电脑', '设备指纹', await fingerprintOf(computer), '还剩 10 分钟', '显示 3 组安全码',
    '以后再说',
  ]);
  assert.deepEqual([first.screen.view.hasBack, first.screen.view.mark], [false, 'linking']);
});

test('somebody new waits for whoever invited them, reads the digits out, and looks at the team once more', async () => {
  const { app, checker, digits, flows, lin, pass, requestId, screen, tap, world } = await comparing();
  assert.deepEqual(screen.lines, [
    '把这 3 组数字念给林晓', '打电话或者当面念，不要截图发过去。林晓说都对上了，再点「对上了」。', ...digits,
    '等林晓核对… 还剩 10 分钟', '对上了', '对不上',
  ]);
  // The page does not say that the other side is done: only the user can tell whether the digits are the same.
  const before = screen.lines;
  await world.approve(requestId(), checker, 4);
  await pass(LOOK);
  assert.deepEqual([screen.lines, app.team().approval], [before, 'none']);
  tap('对上了');
  await screen.shows('review');
  assert.deepEqual(screen.lines, [
    '再确认一次团队信息', '核准之前，这些没法核对。现在核对过了，看看对不对。', '团队', '支付组', '服务器', '山雀内网', '所有者',
    '林晓', '核准你的人', '林晓', '谁能解密内容', '只有成员的设备', '确认无误，继续使用', '不是我要加的团队',
  ]);
  assert.deepEqual([screen.view.mark, app.team().approval], ['done', 'none']);
  const asked = {
    title: '退出支付组？', text: '这台手机上的团队密钥会清掉。你自己的电脑和会话不受影响。', yes: '退出并清理', no: '取消',
  };
  tap('不是我要加的团队');
  assert.deepEqual(screen.view.question, asked);
  // The question is as good as another step, so a second tap at once is none on it.
  tap('退出并清理');
  assert.deepEqual(screen.view.question, asked);
  app.now += SECOND;
  tap('取消');
  assert.equal(screen.view.question, null);
  app.now += SECOND;
  tap('不是我要加的团队');
  flows.goBack();
  assert.deepEqual([screen.view.id, screen.view.question], ['review', null]);
  app.now += SECOND;
  tap('确认无误，继续使用');
  await until(() => app.team().approval === 'approved');
  await pass(SECOND);
  await screen.shows('');
  assert.equal(world.roleOf(lin.id), 'owner');
  assert.equal(flows.isOpen, false);
});

test('leaving a team that is not the right one clears this phone', async () => {
  const { app, checker, pass, requestId, screen, tap, world } = await comparing();
  tap('对上了');
  await world.approve(requestId(), checker, 4);
  await pass(LOOK);
  await screen.shows('review');
  tap('不是我要加的团队');
  app.now += SECOND;
  tap('退出并清理');
  await screen.shows('');
  assert.deepEqual([app.team().approval, app.team().asking], ['none', null]);
});

test('two taps on the button for the digits do not say that they match', async () => {
  const { app, devices: [computer], pass, requestId, screen, tap, world } = await joining([COMPUTER]);
  await screen.shows('start');
  await calm();
  await world.check(requestId(), computer);
  await pass(LOOK);
  await screen.shows(`check ${computer.id}`);
  tap('显示 3 组安全码');
  for (let i = 0; screen.view.id !== 'digits'; i++) await calm();
  app.now += 499;
  tap('对上了');
  await calm();
  assert.equal(app.team().asking.isConfirmed, false);
  app.now += 1;
  tap('对上了');
  await calm();
  assert.equal(app.team().asking.isConfirmed, true);
  // The clock of the phone may be set back at any time.
  app.now -= HOUR;
  tap('对不上');
  await screen.shows('over mismatch');
});

test('when several people are ready the user picks one of them', async () => {
  let heComputer = null;
  const { app, flows, pass, requestId, screen, tap, world } = await joining([], {
    before: async (team) => { heComputer = await team.world.join(person('何佳'), { role: ADMIN }); },
  });
  await screen.shows('wait');
  await calm();
  const { computer } = world;
  await world.check(requestId(), computer);
  await world.check(requestId(), heComputer);
  await pass(LOOK);
  const start = async (device) => (await fingerprintOf(device)).split(' ').slice(0, 2).join(' ');
  assert.deepEqual(await screen.shows('choose'), [
    '选正在和你核对的人', '林晓', `电脑 · ${await start(computer)}`, '何佳', `电脑 · ${await start(heComputer)}`, '以后再说',
  ]);
  assert.deepEqual([screen.view.mark, screen.view.peer, screen.view.rows.map(({ personId }) => personId)],
    ['still', 'users', [world.owner.id, heComputer.owner.id]]);
  tap('何佳');
  assert.ok((await screen.shows(`check ${heComputer.id}`)).includes('何佳（管理员）'));
  assert.equal(screen.view.hasBack, true);
  flows.goBack();
  await screen.shows('choose');
  // Nobody has been told anything so far.
  assert.equal(world.request(requestId()).revealedNonce, undefined);
  tap('何佳');
  await screen.shows(`check ${heComputer.id}`);
  tap('显示 3 组安全码');
  assert.ok((await screen.shows('digits')).includes('把这 3 组数字念给何佳'));
  assert.deepEqual(app.team().asking.checkers.map(({ deviceId }) => deviceId), [heComputer.id]);
});

test('digits that are not the same end it, and the user can ask once more', async () => {
  for (const [kinds, next] of [[[COMPUTER], 'start'], [[], 'wait'], [[PHONE], 'start']]) {
    const { app, screen, tap, world } = await comparing(kinds);
    tap('对不上');
    assert.deepEqual(await screen.shows('over mismatch'), [
      '停下了，没有加入', '这次的数字作废了，这台手机什么都没拿到。重新申请，再核对一次。再对不上，就告诉公司 IT。', '重新申请',
      '以后再说',
    ]);
    assert.equal(screen.view.mark, 'cut');
    tap('重新申请');
    // From now on no code shows, also with a phone that could read one.
    await screen.shows(next);
    await calm();
    assert.deepEqual([app.team().asking.step, world.requests.length], ['waiting', 2]);
  }
});

test('ten minutes are over only when the server says so, and the page tells the user to look first', async () => {
  const { app, digits, pass, screen, tap } = await comparing();
  // By the clock of this phone there is more time than there can be.
  app.now -= 3 * MINUTE;
  screen.flows.update();
  assert.ok(screen.lines.includes('等林晓核对… 还剩 10 分钟'));
  app.now += 3 * MINUTE;
  await pass(8 * MINUTE);
  assert.ok(screen.lines.includes('等林晓核对… 还剩 2 分钟'));
  app.broken = () => new AccountError('network');
  await pass(3 * MINUTE);
  assert.deepEqual(screen.lines, [
    '把这 3 组数字念给林晓', '打电话或者当面念，不要截图发过去。林晓说都对上了，再点「对上了」。', ...digits,
    '隔得有点久了，先问一声林晓再点。', '连不上山雀内网，连上以后接着来。', '对上了', '对不上',
  ]);
  app.broken = null;
  await pass(LOOK);
  assert.deepEqual(await screen.shows('over timed-out'), [
    '这次核对超时了', '数字 10 分钟内有效。约好时间，重新申请一次。', '重新申请', '以后再说',
  ]);
  assert.equal(screen.view.mark, 'late');
  tap('重新申请');
  await screen.shows('wait');
});

test('an approval that the user has not answered yet never runs out', async () => {
  for (const [kinds, late, method] of [
    [[], '隔得有点久了，先问一声林晓再点。', 4], [[COMPUTER], '隔得有点久了，先看看电脑上是不是核准好了，再点。', 2],
    [[PHONE], '隔得有点久了，先看看那台手机上是不是核准好了，再点。', 2],
  ]) {
    const { app, checker, pass, requestId, screen, tap, world } = await comparing(kinds);
    await world.approve(requestId(), checker, method);
    await pass(3 * HOUR);
    await pass(LOOK);
    assert.ok(screen.lines.includes(late), JSON.stringify(screen.lines));
    assert.equal(screen.view.id, 'digits');
    tap('对上了');
    await until(() => app.team().approval === 'approved' || screen.view?.id === 'review');
  }
});

test('without a network everything the user says still counts, and it goes on by itself', async () => {
  const { app, pass, requestId, screen, tap, world } = await joining([]);
  const { computer } = world;
  await screen.shows('wait');
  await calm();
  await world.check(requestId(), computer);
  await pass(LOOK);
  await screen.shows(`check ${computer.id}`);
  app.broken = () => new AccountError('network');
  tap('显示 3 组安全码');
  await screen.says('连不上山雀内网，连上以后接着来。');
  assert.ok(screen.lines.includes('[显示 3 组安全码]'));
  assert.equal(world.request(requestId()).revealedNonce, undefined);
  app.broken = null;
  await pass(LOOK);
  await pass(LOOK);
  await screen.shows('digits');
  app.broken = () => new AccountError('network');
  await pass(LOOK);
  tap('对上了');
  await screen.says('[等林晓核准…]');
  assert.ok(screen.lines.includes('连不上山雀内网，连上以后接着来。'));
  await calm();
  await world.approve(requestId(), computer, 4);
  app.broken = null;
  await pass(LOOK);
  await screen.shows('review');
});

/** 唐棠 has used an invitation of 林晓, for them or for whoever has it, and nothing else has happened. */
async function invited(kind, options = {}) {
  const team = await paymentsTeam();
  const { world, tang } = team;
  const by = await options.sender?.(team) ?? team.lin;
  const { [kind]: link } = world.invitations.make(options.isOpen === true ? { by } : { by, who: tang });
  const app = await newApp(world, tang);
  const invitation = readTeamInvitation(link);
  const preview = await app.desk.preview(invitation);
  assert.equal(await app.desk.join(invitation, preview, MODEL), null);
  await calm();
  const screen = Object.assign(new Screen(app), { language: options.language ?? 'zh-CN' });
  const { flows } = screen;
  flows.open(new TeamJoinFlow(flows, world.teamId, false));
  return { ...team, app, screen, flows, requestId: () => app.team().asking.requestId };
}

test('whoever comes by an invitation sees how, and can remind the one who sent it', async () => {
  for (const [kind, isOpen, how, text] of [
    ['app', false, '应用里的邀请链接', '林晓点一下就好，不用核对数字。可以先离开，好了这里会变。'],
    ['web', false, '网页链接', '你们要一起核对 3 组数字，打电话或者当面都行。先约个时间。'],
    ['web', true, '公开邀请', '你们要一起核对 3 组数字，打电话或者当面都行。先约个时间。'],
  ]) {
    const { app, screen, world } = await invited(kind, { isOpen });
    const lines = [
      '等林晓核准这台手机', text, '团队', '支付组', '服务器', '山雀内网', '怎么加入', how, '还剩 47 小时', '提醒林晓', '以后再说',
    ];
    await screen.shows('wait');
    await screen.passes(SECOND);
    assert.deepEqual([screen.lines, world.requests.length], [lines, 1]);
    assert.deepEqual([screen.view.mark, screen.view.buttons[0].icon], ['linking', 'external']);
    screen.isShared = false;
    screen.tap('提醒林晓');
    await calm();
    assert.deepEqual(screen.lines, lines);
    screen.isShared = true;
    screen.tap('提醒林晓');
    await screen.says('刚刚提醒过');
    await screen.passes(10 * MINUTE);
    assert.deepEqual(screen.lines, [...lines, '10 分钟前提醒过']);
    assert.deepEqual(screen.did, Array(2).fill('share 我申请加入支付组了，麻烦在鱼鱼 Code 的「成员与核准」里核准我的手机。'));
    // It is still told when the page is opened again.
    screen.flows.close();
    screen.flows.open(new TeamJoinFlow(screen.flows, app.team().teamId, false));
    assert.ok(screen.lines.includes('10 分钟前提醒过'));
  }
});

test('one tap elsewhere is enough for a link from the app, and the web takes another look', async () => {
  const byApp = await invited('app');
  await byApp.screen.shows('wait');
  await byApp.world.approve(byApp.requestId(), byApp.world.computer, 3);
  await byApp.screen.passes(LOOK);
  await byApp.screen.passes(SECOND);
  await byApp.screen.shows('');
  assert.equal(byApp.app.team().approval, 'approved');
  const { screen, requestId, world } = await invited('web');
  await screen.shows('wait');
  await world.check(requestId(), world.computer);
  await screen.passes(LOOK);
  await screen.shows(`check ${world.computer.id}`);
  screen.tap('显示 3 组安全码');
  await screen.shows('digits');
  screen.tap('对上了');
  await calm();
  await world.approve(requestId(), world.computer, 4);
  await screen.passes(LOOK);
  assert.equal((await screen.shows('review'))[1], '你是用网页链接加入的，加入前这些没法核对。现在核对过了，看看对不对。');
});

const AGAIN = '重新申请';
const LATER = '以后再说';
const BACK = '回到我的电脑';

test('a request that ended says how, and what to do about it', async () => {
  const ends = async (id, mark, lines, end, options) => {
    const team = await joining([], options);
    await team.screen.shows('wait');
    await calm();
    await end(team);
    await team.pass(LOOK);
    assert.deepEqual([await team.screen.shows(id), team.screen.view.mark], [lines, mark]);
    return team;
  };
  const expired = await ends('over expired', 'late',
    ['这次申请过期了', '48 小时内没人核准。不用重新加入，再申请一次就行。', AGAIN, LATER], ({ pass }) => pass(49 * HOUR));
  expired.tap(AGAIN);
  await expired.screen.shows('wait');
  await calm();
  assert.equal(expired.world.requests.length, 2);

  const decline = ({ requestId, world }) => world.act(world.computer, requestId(), 'decline');
  const declined = await ends('over declined', 'cut',
    ['林晓没有核准这台手机', '先问问对方。需要的话可以再申请一次。', AGAIN, BACK], decline);
  declined.tap(BACK);
  await declined.screen.shows('');
  assert.deepEqual(declined.screen.did, ['computers']);
  const alone = await ends('over declined', 'cut',
    ['林晓没有核准这台手机', '先问问对方。需要的话可以再申请一次。', AGAIN, BACK], decline);
  alone.screen.hasComputers = false;
  alone.flows.update();
  assert.deepEqual(alone.screen.lines.slice(2), [AGAIN, LATER]);

  // The server hands out an approval that no check of digits stands behind.
  await ends('over unproven', 'cut', [
    '没能确认是谁核准了这台手机',
    '所以没有接受，这次申请的密钥也从这台手机删掉了。重新申请，再核对安全码。要是又碰到，联系公司 IT。', AGAIN, LATER,
  ], ({ requestId, world }) => world.approve(requestId(), world.computer, 4));
});

test('another phone can only compare digits after a decline, with the reason in both languages', async () => {
  const { devices: [phone], flows, pass, requestId, screen, tap, world } = await joining([PHONE]);
  await screen.shows('code');
  await calm();
  await world.act(phone, requestId(), 'decline');
  await pass(LOOK);
  await screen.shows('over declined');
  tap(AGAIN);
  await screen.shows('start');
  await screen.says('上次被拒绝了，这次核对数字');
  assert.equal(screen.view.hasCode, false);
  screen.language = 'en';
  flows.update();
  await screen.says('Your last request was declined. Check the digits this time.');
});

test('the user said no on another device of their own', async () => {
  const { devices: [computer], pass, requestId, screen, world } = await joining([COMPUTER]);
  await screen.shows('start');
  await calm();
  await world.act(computer, requestId(), 'decline');
  await pass(LOOK);
  assert.deepEqual(await screen.shows('over declined'), ['你在另一台设备上拒绝了这台手机', AGAIN, LATER]);
});

test('an open invitation that is over takes the request along, and only a new one helps', async () => {
  const { app, flows, screen, world } = await invited('web', { isOpen: true });
  await screen.shows('wait');
  world.invites[0].isRevoked = true;
  await screen.passes(LOOK);
  assert.deepEqual(await screen.shows('over invite-gone'),
    ['这条邀请失效了', '过期了，或者被撤回了。请邀请你的人再发一条。', BACK]);
  screen.hasComputers = false;
  flows.update();
  assert.equal(screen.lines.at(-1), '知道了');
  // Whoever opens the pages again reads the same, and nothing is asked for without the user.
  flows.close();
  flows.open(new TeamJoinFlow(flows, app.team().teamId, false));
  await screen.shows('over invite-gone');
  await calm();
  assert.equal(world.requests.length, 1);
});

test('a team that is another one than before is named by what changed', async () => {
  for (const [before, rows] of [
    [{ isByCompany: true, fingerprint: '11111 22222 33333 44444 55555 66666' }, [
      '谁能解密内容，加入前', '公司可以恢复，要两人同意', '谁能解密内容，现在', '只有成员的设备',
    ]],
    [{ isByCompany: false, fingerprint: '' }, null],
  ]) {
    const { app, screen, world } = await invited('web');
    await screen.shows('wait');
    // What the server had shown before the invitation was used.
    const store = await app.desk.held.get(SHANQUE.scope).sync;
    const { keys } = [...store.entries.values()][0].work.saved;
    keys.invite.preview = before;
    await world.check(app.team().asking.requestId, world.computer);
    await screen.passes(LOOK);
    await screen.shows(`check ${world.computer.id}`);
    screen.tap('显示 3 组安全码');
    await screen.shows('digits');
    screen.tap('对上了');
    await calm();
    await world.approve(app.team().asking.requestId, world.computer, 4);
    await screen.passes(LOOK);
    if (rows === null) {
      await screen.shows('review');
      continue;
    }
    assert.deepEqual(await screen.shows('over changed'), [
      '团队信息和加入前不一样',
      '已经停下，这台手机上的团队密钥也清掉了。别再用这条邀请，告诉邀请你的人和公司 IT。', ...rows, '知道了',
    ]);
  }
});

test('the server says why it takes no request', async () => {
  const refused = async (id, lines, before, more = {}) => {
    const team = await joining([], { before, ...more });
    assert.deepEqual(await team.screen.shows(id), lines);
    await calm();
    return team;
  };
  const isAsking = ({ method, path }) => method === 'POST' && path.endsWith('/devices/requests');
  const answers = (status, body) => ({ world }) => {
    world.answer = async (request) => (isAsking(request) ? reply(status, body) : null);
  };
  const TRY = '再试一次';
  await refused('hindered too-many-devices', [
    '你在支付组的设备满了', '一个人最多 20 台。在已核准的设备或网页上注销一台不用的，再来申请。', '知道了',
  ], answers(409, { error: 'quota_exceeded' }));
  await refused('hindered too-often', ['点得太快了', '过一会儿再试。', TRY, LATER], answers(429, { error: 'rate_limited' }));
  const odd = await refused('hindered refused',
    ['现在做不了这一步', '过一会儿再试，一直这样就找公司 IT。', TRY, LATER], answers(400, { error: 'invalid_request' }));
  odd.world.answer = null;
  odd.tap(TRY);
  await odd.screen.shows('wait');
});

test('five devices that wait are one too many, and the user can take one back', async () => {
  const { app, pass, screen, tap, world } = await joining([], {
    before: async ({ tang, world: team }) => {
      await askToJoin(team, tang, { kind: COMPUTER, deviceModel: 'MacBook Pro' });
      for (let i = 0; i < 4; i++) await askToJoin(team, tang);
    },
  });
  assert.deepEqual(await screen.shows('hindered too-many-waiting'),
    ['你有 5 台设备在等核准', '先撤回不用的，再来申请这台。', '看看是哪几台', LATER]);
  tap('看看是哪几台');
  await screen.shows('requests');
  await calm();
  assert.equal(screen.view.title, '在等核准的设备');
  assert.deepEqual(screen.view.rows.map(({ title, detail, button }) => [title, detail, button]), [
    ['电脑', 'MacBook Pro · 刚刚申请', '撤回申请'], ...Array(4).fill(['手机', '刚刚申请', '撤回申请']),
  ]);
  assert.deepEqual(screen.view.buttons.map(({ label, isOff }) => [label, isOff]), [[AGAIN, true], [LATER, false]]);
  tap('电脑');
  // One thing at a time.
  tap('手机');
  await until(() => screen.view.rows.length === 4);
  await calm();
  assert.deepEqual(world.requests.map(({ status }) => status), ['withdrawn', ...Array(4).fill(undefined)]);
  tap(AGAIN);
  await screen.shows('wait');
  await pass(LOOK);
  assert.equal(app.team().asking.step, 'waiting');
});

test('somebody whose devices are all gone takes them out and begins anew', async () => {
  const { app, pass, screen, tap, who, world } = await joining([COMPUTER, PHONE], {
    before: ({ devices, world: team }) => { team.deviceNames.set(devices[0].id, { deviceModel: 'MacBook Pro' }); },
  });
  await screen.shows('code');
  await calm();
  tap('改用安全码');
  await screen.shows('start');
  tap('这些设备都不在手上？');
  assert.deepEqual(await screen.shows('lost'), [
    '旧设备都不在手上了？', '先把它们注销，再请所有者或管理员核对安全码。', '手机', '12 月 3 日核准', '电脑',
    'MacBook Pro · 12 月 3 日核准', '注销这 2 台，重新申请', '再找找',
  ]);
  assert.deepEqual([screen.view.mark, screen.view.facts.map(({ icon }) => icon), screen.view.buttons[0].look],
    ['cut', ['phone', 'computer'], 'danger']);
  tap('再找找');
  await screen.shows('start');
  tap('这些设备都不在手上？');
  await screen.shows('lost');
  screen.identity = 'no';
  tap('注销这 2 台，重新申请');
  await calm();
  assert.deepEqual([screen.did, screen.view.id], [['confirm 确认是你本人，再注销这台设备'], 'lost']);
  // Revoking takes something away from whoever has the phone, so it does not need a screen lock.
  screen.identity = 'no-lock';
  tap('注销这 2 台，重新申请');
  await calm();
  await pass(LOOK);
  assert.deepEqual((await screen.shows('wait')).slice(0, 1), ['等林晓核准这台手机']);
  assert.ok(app.team().content.devices.every(({ standing }) => standing === 'leaving'));
  assert.equal(world.gate.devicesOf(who.id).length, 0);
});

test('taking devices out needs a sign-in that is not old', async () => {
  const { screen, tap, world } = await joining([COMPUTER]);
  await screen.shows('start');
  await calm();
  tap('这些设备都不在手上？');
  await screen.shows('lost');
  world.isFresh = false;
  tap('注销这台，重新申请');
  await screen.says('为了安全，请重新登录这台服务器，再试一次。');
  assert.deepEqual(screen.view.buttons.map(({ label }) => label), ['重新登录', '再找找']);
  screen.signIn = async () => false;
  tap('重新登录');
  await calm();
  assert.equal(screen.view.buttons[0].label, '重新登录');
  screen.signIn = async () => { world.isFresh = true; return true; };
  tap('重新登录');
  await calm();
  assert.deepEqual([screen.view.id, screen.view.notes], ['lost', []]);
  // What stood in the way is told where it happened, and is gone after that.
  world.isFresh = false;
  tap('注销这台，重新申请');
  await screen.says('重新登录');
  tap('再找找');
  await screen.shows('start');
  tap('这些设备都不在手上？');
  await screen.shows('lost');
  assert.equal(screen.view.buttons[0].label, '注销这台，重新申请');
  world.isFresh = true;
  tap('注销这台，重新申请');
  await screen.shows('wait');
});

test('devices that are taken out elsewhere need nothing from the user', async () => {
  const { app, devices: [computer, phone], pass, screen, tap, world } = await joining([COMPUTER, PHONE]);
  await screen.shows('code');
  await calm();
  tap('改用安全码');
  await screen.shows('start');
  tap('这些设备都不在手上？');
  await screen.shows('lost');
  world.changes.shutOut(computer);
  await app.desk.refresh();
  await pass(0);
  assert.deepEqual([screen.view.facts.map(({ name }) => name), screen.view.buttons[0].label], [['手机'], '注销这台，重新申请']);
  world.changes.shutOut(phone);
  await app.desk.refresh();
  await pass(0);
  assert.equal((await screen.shows('wait'))[0], '等林晓核准这台手机');
});

test('taking devices out goes on by itself after a while without a network, as long as the page is open', async () => {
  const { app, pass, screen, tap, world } = await joining([COMPUTER]);
  const isTakingOut = ({ method }) => method === 'DELETE';
  const tries = () => world.seen.filter(isTakingOut).length;
  await screen.shows('start');
  await calm();
  tap('这些设备都不在手上？');
  await screen.shows('lost');
  world.answer = async (request) => { if (isTakingOut(request)) throw new AccountError('network'); return null; };
  tap('注销这台，重新申请');
  await screen.says('连不上山雀内网，连上以后接着来。');
  assert.ok(screen.lines.includes('[正在注销]'));
  await pass(LOOK);
  assert.ok(tries() > 1);
  screen.flows.close();
  await calm();
  const before = tries();
  await pass(LOOK);
  await pass(LOOK);
  assert.equal(tries(), before);
  // Whoever opens the page again begins from there.
  world.answer = null;
  screen.flows.open(new TeamJoinFlow(screen.flows, app.team().teamId, false));
  await screen.shows('start');
  tap('这些设备都不在手上？');
  await screen.shows('lost');
  tap('注销这台，重新申请');
  await screen.shows('wait');
});

test('a phone that said no to digits after it was let in takes that entry out first', async () => {
  const { app, checker, pass, requestId, screen, tap, world } = await comparing();
  await world.approve(requestId(), checker, 4);
  await pass(LOOK);
  tap('对不上');
  await screen.shows('over mismatch');
  await pass(MINUTE);
  await app.desk.refresh();
  await calm();
  tap(AGAIN);
  assert.deepEqual(await screen.shows('lost'), [
    '这台手机已经在设备名单上', '上次的密钥已经删掉了，名单上那台用不了。先注销它，再重新申请，核对一次。', '手机', '12 月 3 日核准',
    '注销这台，重新申请', LATER,
  ]);
  screen.flows.goBack();
  await screen.shows('over mismatch');
  tap(AGAIN);
  await screen.shows('lost');
  tap('注销这台，重新申请');
  await screen.shows('wait');
});

test('the owner of a team without a device gets it back with the code for that', async () => {
  const { app, begin, flows, screen, tap, world } = await joining([], {
    name: 'lin', before: async ({ world: team }) => { await team.revoke(team.computer); },
  });
  const lines = [
    '要用团队恢复码找回',
    '在一台电脑上装鱼鱼 Code，打开支付组的「设备与安全」，点「用恢复码找回团队」。找回以后，再用那台电脑核准这台手机。',
  ];
  assert.deepEqual(await screen.shows('recover'), [...lines, '知道了', '恢复码也没了？']);
  tap('恢复码也没了？');
  assert.deepEqual(screen.lines, [
    ...lines, '只有成员能解密的团队，谁都恢复不了。公司可以恢复的团队，去找 IT。', '知道了',
  ]);
  app.now += SECOND;
  tap('知道了');
  await screen.shows('');
  // No request goes out that nobody could see to.
  assert.deepEqual([world.requests.length, flows.isOpen], [0, false]);
  begin();
  await screen.shows('recover');
});

test('a phone that was revoked asks to come back, and nothing is known of the team until then', async () => {
  const { app, begin, checker, flows, pass, requestId, screen, tap, world } = await comparing([COMPUTER]);
  tap('对上了');
  await calm();
  await world.approve(requestId(), checker, 2);
  await pass(LOOK);
  await pass(SECOND);
  await screen.shows('');
  await world.revoke(world.devices.find(({ id }) => id === app.team().deviceId));
  await app.desk.refresh();
  assert.equal(app.team().farewell.reason, 'revoked');
  let goOn = null;
  app.delay = () => new Promise((resolve) => { goOn = resolve; });
  assert.equal(cardOf({ app, world }), null);
  begin(true);
  assert.deepEqual(screen.lines, ['核准这台手机', LATER]);
  assert.deepEqual([screen.view.id, screen.view.mark], ['ask', 'linking']);
  await until(() => goOn !== null);
  app.delay = null;
  goOn();
  await screen.shows('start');
  assert.equal(flows.isOpen, true);
});

test('the pages close when the home of the team has more to say', async () => {
  const closes = async (change) => {
    const team = await joining([]);
    await team.screen.shows('wait');
    await calm();
    await change(team);
    await team.pass(0);
    await team.screen.shows('');
    assert.equal(team.flows.isOpen, false);
    return team;
  };
  await closes(async ({ app, tang, world }) => {
    world.invited.delete(tang.id);
    await app.desk.refresh();
    assert.equal(app.team().farewell.reason, 'removed');
  }).then(async ({ app, begin, flows, world }) => {
    // There is nothing to ask for either.
    begin();
    await calm();
    assert.deepEqual([flows.isOpen, app.team().farewell.reason, world.requests.length], [false, 'removed', 1]);
  });
  await closes(({ app, flows }) => {
    const state = app.desk.state();
    const [team] = state.servers.find(({ serverId }) => serverId === SHANQUE.id).teams;
    team.pauses.set('', { reason: 'chain_conflict', at: 0, isStillWrong: false });
    app.desk.state = () => state;
    flows.update();
  });
  // Somebody took the request back on another device of theirs, and no new one goes out for that.
  const { app, world } = await closes(async ({ pass, requestId, world: team }) => {
    team.request(requestId()).status = 'withdrawn';
    await pass(LOOK);
  });
  assert.deepEqual([app.team().asking, world.requests.length], [null, 1]);
  // Another server is in use from now on.
  await closes(({ app: other }) => other.use({ scope: 'official', id: 'official' }, null));
});

test('a sign-in that has ended comes first, and the page goes on after the next one', async () => {
  const { app, pass, screen, tap, who } = await joining([]);
  await screen.shows('wait');
  await calm();
  app.seat = { ...app.seat, accountId: '' };
  await app.desk.follow();
  await pass(LOOK);
  assert.deepEqual(await screen.shows('sign-in'), ['山雀内网的登录过期了', '重新登录', LATER]);
  assert.deepEqual([screen.view.mark, screen.view.peer], ['cut', 'server']);
  screen.signIn = async () => {
    app.seat = { ...app.seat, accountId: who.id };
    await app.desk.follow();
    return true;
  };
  tap('重新登录');
  assert.ok(screen.lines.includes('[重新登录]'));
  await screen.shows('wait');
  assert.deepEqual([screen.did, app.team().asking.step], [['sign in'], 'waiting']);
});

test('what the user has to say about digits comes before a sign-in', async () => {
  const { app, pass, screen, tap } = await comparing();
  app.seat = { ...app.seat, accountId: '' };
  await app.desk.follow();
  await pass(LOOK);
  assert.deepEqual([app.team().connection, screen.view.id], ['signed-out', 'digits']);
  tap('对不上');
  assert.deepEqual(await screen.shows('sign-in'), ['山雀内网的登录过期了', '重新登录', LATER]);
  assert.equal(app.team().asking.end.reason, 'mismatch');
});

test('a screen reader hears of the time when three minutes are left, and in the last one', async () => {
  for (const [language, three, one] of [
    ['zh-CN', '还剩 3 分钟', '还剩 1 分钟'], ['en', '3 minutes left', '1 minute left'],
  ]) {
    const { app, pass, screen } = await comparing([], { language });
    const { call: first } = screen.view;
    await pass(7 * MINUTE);
    const { call: second } = screen.view;
    await pass(MINUTE);
    const { call: third } = screen.view;
    await pass(MINUTE);
    assert.deepEqual([first, second, third, screen.view.call], ['', three, three, one]);
    app.broken = () => new AccountError('network');
    await pass(2 * MINUTE);
    assert.equal(screen.view.call, '');
  }
});

test('nothing is looked at in the background, and one page looks once at a time', async () => {
  const { app, flows, pass, screen, world } = await joining([]);
  await screen.shows('wait');
  await calm();
  const isLook = ({ method, path }) => method === 'GET' && /\/requests\/[^/]+$/.test(path);
  const looks = () => world.seen.filter(isLook).length;
  await app.desk.setInFront(false);
  flows.setInFront(false);
  const before = looks();
  for (let i = 0; i < 5; i++) await pass(LOOK);
  assert.equal(looks(), before);
  flows.setInFront(true);
  flows.setInFront(true);
  await calm();
  assert.equal(looks(), before + 1);
  for (let i = 0; i < 5; i++) await pass(LOOK);
  assert.equal(looks(), before + 6);
  flows.close();
  for (let i = 0; i < 5; i++) await pass(LOOK);
  assert.equal(looks(), before + 6);
});

test('a certificate that changed hides the pages, and the same step comes back after that', async () => {
  const { app, digits, flows, pass, screen, tap } = await comparing([COMPUTER]);
  await calm();
  const asked = app.asked.length;
  screen.isBlocked = true;
  flows.update();
  assert.deepEqual([screen.view, flows.isOpen], [null, true]);
  await pass(10 * SECOND);
  assert.deepEqual([screen.view, app.asked.length], [null, asked]);
  screen.isBlocked = false;
  await pass(SECOND);
  assert.deepEqual([screen.view.id, screen.view.digits], ['digits', digits]);
  // It has just come up again, so it takes no taps yet.
  tap('对上了');
  assert.equal(app.team().asking.isConfirmed, false);
  await screen.shows('digits');
  tap('对上了');
  assert.equal(app.team().asking.isConfirmed, true);
});

test('while digits are compared the page looks twice as often, and draws only what is new', async () => {
  const { app, pass, screen, world } = await comparing();
  const isLook = ({ method, path }) => method === 'GET' && /\/requests\/[^/]+$/.test(path);
  const looks = () => world.seen.filter(isLook).length;
  await calm();
  const [before, { draws }] = [looks(), screen];
  for (let i = 0; i < 5; i++) await pass(2 * SECOND);
  assert.deepEqual([looks(), screen.draws], [before + 5, draws]);
  // The time goes on also while the server says nothing.
  app.delay = () => new Promise(() => {});
  await pass(2 * SECOND);
  await pass(4 * MINUTE);
  await pass(SECOND);
  assert.ok(screen.lines.includes('等林晓核对… 还剩 6 分钟'), JSON.stringify(screen.lines));
});

test('the pages in English', async () => {
  const { digits, pass, requestId, screen, tap, world } = await comparing([], { language: 'en' });
  assert.deepEqual(screen.lines, [
    'Read these 3 groups to 林晓',
    'Read them on a call or in person. Don’t send a screenshot. Once 林晓 says they all match, tap “They match”.',
    ...digits, 'Waiting for 林晓… 10 min left', 'They match', 'They don’t match',
  ]);
  tap('They match');
  await calm();
  await world.approve(requestId(), world.computer, 4);
  await pass(LOOK);
  assert.deepEqual(await screen.shows('review'), [
    'Confirm this team', 'These couldn’t be checked before the approval. Now they have been. Take a look.', 'Team',
    '支付组', 'Server', '山雀内网', 'Owner', '林晓', 'Approved by', '林晓', 'Who can decrypt', 'Only members’ devices',
    'Confirm and keep access', 'Not my team',
  ]);
  // Without a name somebody is called by what they are in the team.
  const nameless = await joining([], { language: 'en', before: ({ lin }) => { lin.name = ''; } });
  assert.deepEqual((await nameless.screen.shows('wait')).slice(0, 2), [
    'Waiting for the team owner to approve this phone',
    'You’ll check 3 groups of digits together, on a call or in person. Agree on a time first.',
  ]);
});

test('a server that takes its time holds up no answer', async () => {
  const { app, screen, tap } = await comparing();
  app.delay = () => new Promise(() => {});
  tap('对上了');
  await screen.says('[等林晓核准…]');
  tap('对不上');
  await screen.shows('over mismatch');
  assert.equal(app.team().asking.end.reason, 'mismatch');
});

/** What the home of the team says, as its title, its text and its buttons. */
function cardOf({ app, who = app.seat, world }, { isHeld = false, language = 'zh-CN' } = {}) {
  const place = { name: '山雀内网', inText: '山雀内网', isHosted: false };
  const accountId = who.id ?? who.accountId;
  const card = teamJoinCard(app.team(), accountId, place, isHeld, app.now, language);
  assert.ok(world);
  return card === null ? null : [
    card.title, card.body, ...card.buttons.map(({ act, isOff, label, look }) =>
      `${isOff ? 'no ' : ''}${look} ${act} ${label}`),
  ];
}

test('the home says how this phone gets in, before it asks', async () => {
  const card = async (kinds, options, isHeld) => {
    const team = await joining(kinds, options);
    team.flows.close();
    // The page would ask at once.
    await calm();
    if (team.app.team().asking !== null) await team.app.desk.withdraw(team.world.teamId);
    return cardOf(team, { language: options?.language, isHeld });
  };
  const title = '核准这台手机，就能看到项目';
  const approve = 'primary open 核准这台手机';
  assert.deepEqual(await card([PHONE, COMPUTER]), [title, '用你已经核准的手机扫一下就行。', approve]);
  assert.deepEqual(await card([COMPUTER]), [title, '在你已经核准的电脑上核对 3 组数字就行。', approve]);
  assert.deepEqual(await card([]), [title, '和所有者或管理员核对 3 组数字就行。', approve]);
  assert.deepEqual(await card([], {}, true), [title, '和所有者或管理员核对 3 组数字就行。', `no ${approve}`]);
  assert.deepEqual(await card([], { language: 'en' }), [
    'Approve this phone to see your projects', 'Check 3 groups of digits with the owner or an admin.',
    'primary open Approve this phone',
  ]);
  assert.deepEqual(await card([], {
    name: 'lin', before: async ({ world }) => { await world.revoke(world.computer); },
  }), [
    '要用团队恢复码找回',
    '在一台电脑上装鱼鱼 Code，打开支付组的「设备与安全」，点「用恢复码找回团队」。找回以后，再用那台电脑核准这台手机。',
    'subtle recover 恢复码也没了？',
  ]);
});

test('the home says how far this phone is', async () => {
  const team = await joining([]);
  const { app, flows, pass, requestId, screen, tap, world } = team;
  const { computer } = world;
  const goOn = 'primary open 继续';
  await screen.shows('wait');
  await pass(MINUTE);
  const waits = ['等待核准 · 还剩 47 小时', '', goOn, 'subtle withdraw 撤回申请'];
  assert.deepEqual(cardOf(team), waits);
  assert.deepEqual(cardOf(team, { isHeld: true }), [...waits.slice(0, 3), 'no subtle withdraw 撤回申请']);
  app.broken = () => new AccountError('network');
  await pass(LOOK);
  await app.desk.refresh();
  assert.deepEqual(cardOf(team), [waits[0], '连不上山雀内网。申请还在，连上以后接着等。', ...waits.slice(2)]);
  app.broken = null;
  await world.check(requestId(), computer);
  await pass(LOOK);
  await screen.shows(`check ${computer.id}`);
  assert.deepEqual(cardOf(team), ['林晓在等你核对', '', goOn]);
  tap('显示 3 组安全码');
  await screen.shows('digits');
  assert.deepEqual(cardOf(team), ['还差一步：数字对上了吗？', '', goOn]);
  await pass(2 * MINUTE);
  tap('对上了');
  await calm();
  assert.deepEqual(cardOf(team), ['等林晓核准 · 还剩 8 分钟', '', goOn]);
  app.now += 9 * MINUTE;
  assert.deepEqual(cardOf(team), ['等林晓核准这台手机', '', goOn]);
  app.now -= 9 * MINUTE;
  await world.approve(requestId(), computer, 4);
  await pass(LOOK);
  await screen.shows('review');
  assert.deepEqual(cardOf(team),
    ['再确认一次团队信息', '核准之前，这些没法核对。现在核对过了，看看对不对。', goOn]);
  tap('确认无误，继续使用');
  await until(() => app.team().approval === 'approved');
  assert.equal(cardOf(team), null);
  assert.equal(flows.isOpen, true);
});

test('the home says how a request ended, and leads to the next one', async () => {
  const declined = await joining([]);
  await declined.screen.shows('wait');
  await calm();
  await declined.world.act(declined.world.computer, declined.requestId(), 'decline');
  await declined.pass(LOOK);
  await declined.screen.shows('over declined');
  const lines = ['林晓没有核准这台手机', '先问问对方。需要的话可以再申请一次。'];
  assert.deepEqual(cardOf(declined), [...lines, 'primary again 重新申请']);
  assert.deepEqual(cardOf(declined, { isHeld: true }), [...lines, 'no primary again 重新申请']);
  // Whoever opens the pages from there wants another request, and not to read this again.
  declined.flows.close();
  declined.begin(true);
  await declined.screen.shows('wait');

  const gone = await invited('web', { isOpen: true });
  await gone.screen.shows('wait');
  gone.world.invites[0].isRevoked = true;
  await gone.screen.passes(LOOK);
  assert.deepEqual(cardOf(gone), [
    '这条邀请失效了', '过期了，或者被撤回了。请邀请你的人再发一条。', 'primary computers 回到我的电脑',
    'subtle remove 从列表中移除',
  ]);
});

test('a phone that needs digits is not told to have its code read', async () => {
  // It was in the team before, and its keys did not come along to where its files are now.
  const team = await comparing([PHONE]);
  const { app, checker, pass, requestId, screen, tap, tang, world } = team;
  tap('对上了');
  await calm();
  await world.approve(requestId(), checker, 2);
  await pass(LOOK);
  await pass(SECOND);
  await screen.shows('');
  app.safe.keys.clear();
  app.start();
  await app.desk.setInFront(true);
  await app.use(SHANQUE, tang);
  await until(() => app.team()?.content);
  assert.deepEqual(cardOf(team), [
    '换了手机，要重新核准一次', '团队密钥不会跟着备份搬过来。用旧手机扫一下，或者在电脑上核对 3 组数字。', 'primary open 核准这台手机',
  ]);
  team.begin();
  await screen.shows('start');
  await calm();
  assert.equal(screen.steps.slice(screen.steps.lastIndexOf('')).includes('code'), false);

  const { app: other, flows, ...rest } = await comparing([PHONE]);
  rest.tap('对不上');
  await rest.screen.shows('over mismatch');
  flows.close();
  const [title, , button] = cardOf({ app: other, ...rest });
  assert.deepEqual([title, button], ['停下了，没有加入', 'primary again 重新申请']);
  assert.equal(await other.desk.ask(rest.world.teamId, MODEL), null);
  await other.desk.withdraw(rest.world.teamId);
  assert.deepEqual(cardOf({ app: other, ...rest }), ['核准这台手机，就能看到项目', '', 'primary open 核准这台手机']);
});

test('a page that is opened without a network says so, and asks once there is one', async () => {
  const { app, begin, flows, pass, screen, world } = await joining([]);
  await screen.shows('wait');
  await calm();
  flows.close();
  await app.desk.withdraw(world.teamId);
  app.broken = () => new AccountError('network');
  begin();
  await screen.says('连不上山雀内网，连上以后接着来。');
  assert.deepEqual([screen.view.id, app.team().asking], ['wait', null]);
  app.broken = null;
  await pass(LOOK);
  await until(() => app.team().asking?.expiresAt > 0);
  await calm();
  flows.close();
  await app.desk.withdraw(world.teamId);
  const isWriting = ({ method }) => method === 'POST';
  // The team can still be read, so nothing but the request tells of it.
  world.answer = async (request) => { if (isWriting(request)) throw new AccountError('network'); return null; };
  begin();
  await screen.says('连不上山雀内网。申请还在，连上以后接着等。');
  assert.deepEqual(screen.lines.slice(-2), ['[提醒林晓]', LATER]);
  assert.equal(app.team().asking.expiresAt, 0);
  assert.deepEqual(cardOf({ app, world }).slice(0, 1), ['等待核准']);
  world.answer = null;
  await pass(LOOK);
  await screen.says('提醒林晓');
  assert.deepEqual([world.requests.at(-1).status, screen.view.id], [undefined, 'wait']);
  // The last minute goes on until the server says that it is over.
  app.broken = () => new AccountError('network');
  await pass(49 * HOUR);
  assert.ok(screen.lines.includes('还剩 1 分钟'));
});

test('on the official service the user signs in again without its name', async () => {
  const { world, tang } = await paymentsTeam();
  world.invite(tang);
  const app = await newApp(world, tang);
  await until(() => app.team()?.content);
  const screen = new Screen(app, { name: '官方服务', inText: '官方服务', isHosted: true });
  screen.flows.open(new TeamJoinFlow(screen.flows, world.teamId, false));
  await screen.shows('wait');
  app.seat = { ...app.seat, accountId: '' };
  await app.desk.follow();
  await screen.passes(LOOK);
  assert.equal((await screen.shows('sign-in'))[0], '登录已失效，请重新登录');
});

test('whoever sent an invitation is waited for as long as they can approve somebody', async () => {
  const he = person('何佳');
  const { app, screen, world } = await invited('web', {
    sender: async (team) => {
      await team.world.join(he, { role: ADMIN });
      return he;
    },
  });
  assert.equal((await screen.shows('wait'))[0], '等何佳核准这台手机');
  await world.commit(world.team, world.computer, [fields(4, idBytes(he.id), MEMBER)], {
    rotate: (draft) => { draft.members.get(hexOf(he.id)).role = MEMBER; },
  });
  await app.desk.refresh();
  await screen.passes(0);
  assert.equal(screen.view.title, '等林晓核准这台手机');
});

test('an admin sees their own requests and not those of others', async () => {
  const he = person('何佳');
  const { screen, tap } = await joining([], {
    before: async ({ tang, who, world }) => {
      await world.join(he, { role: ADMIN });
      assert.equal(who, tang);
      await askToJoin(world, tang);
      for (let i = 0; i < 5; i++) await askToJoin(world, he);
    },
  }).then(async ({ app, begin, flows, screen: page, tap: press, world }) => {
    flows.close();
    await app.use(SHANQUE, he);
    await until(() => app.team()?.content);
    begin();
    assert.equal(world.gate.isManager(he.id), true);
    return { screen: page, tap: press };
  });
  await screen.shows('hindered too-many-waiting');
  tap('看看是哪几台');
  await screen.shows('requests');
  await calm();
  assert.equal(screen.view.rows.length, 5);
});

test('a name is taken as it is, whatever it looks like', () => {
  const english = teamStepText('waitingFor', 'en', { person: '{left}', left: '7 min left' });
  assert.equal(english, 'Waiting for {left} · 7 min left');
  assert.equal(teamStepText('waitingFor', 'zh-CN', { person: 'Lin', left: '还剩 7 分钟' }), '等 Lin 核准 · 还剩 7 分钟');
});
