// The pages that let other devices into a team, over a pretend server: by the code that one of the user's own shows, or
// by the digits that somebody reads out. The other device is a phone of its own wherever it has to answer.

import test from 'node:test';
import assert from 'node:assert/strict';
import { DAY, MINUTE, reply, SECOND } from '../../../yuyu_kit/src/test/company-server.mjs';
import { appOf, SHANQUE } from '../../../yuyu_kit/src/test/team-app.mjs';
import { all } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { hexOf, idBytes } from '../../../yuyu_kit/src/test/team-ids.mjs';
import { newcomer } from '../../../yuyu_kit/src/test/team-phone.mjs';
import {
  ADMIN, askToJoin, COMPUTER, fields, MEMBER, person, PHONE,
} from '../../../yuyu_kit/src/test/team-world.mjs';
import { TeamDigitEntry } from '../main/ets/yuyu/YuyuTeamDigits.ts';
import { TeamLetInFlow } from '../main/ets/yuyu/YuyuTeamLetIn.ts';
import { teamDay, teamTime } from '../main/ets/yuyu/YuyuTeamViewText.ts';
import { calm, membership, screenOf } from './team-flows.mjs';
import { Pages } from './team-pages.mjs';

const NEAR = 2 * SECOND;
const LOOK = 4 * SECOND;
const IS_YOU = 'confirm 确认是你本人，再核准这台设备';
const isPost = (action) => ({ method, path }) => method === 'POST' && path.endsWith(`/${action}`);

/** 林晓 is in the team with a phone, or whoever `name` is, and has the pages open for a device or for none yet. */
async function approving({ name = 'lin', before = () => {}, language = 'zh-CN' } = {}) {
  const team = await appOf(name, SHANQUE, before);
  const { app, world } = team;
  const screen = await screenOf(app, world, language);
  const { flows } = screen;
  return {
    ...team, screen, flows, tap: (label) => screen.tap(label), pass: (ms) => screen.passes(ms),
    /** Opens them once the list of the phone is up to date. */
    open: async (requestId = '') => {
      await app.desk.refresh();
      await screen.passes(0);
      flows.open(new TeamLetInFlow(flows, world.teamId, requestId));
    },
    waits: (requestId) => app.team().content.waiting.find((device) => device.requestId === requestId),
    isIn: (id) => world.team.state.devices.get(hexOf(id))?.revoked === false,
  };
}

/** A phone of 唐棠 has asked, and the page says whose it is. */
async function forTang(options = {}) {
  const team = await approving(options);
  const { open, screen, tang, world } = team;
  world.invite(tang);
  const next = await newcomer(world, tang, 'HUAWEI Pura 70');
  const { requestId } = next.asking;
  await open(requestId);
  await calm();
  await screen.shows(`device ${requestId}`);
  return { ...team, next, requestId, groups: () => next.asking.digits.groups() };
}

/** The same with its digits on the screen of that phone. */
async function comparing(options = {}) {
  const team = await forTang(options);
  const { device, next, pass, screen, tap, world } = team;
  tap(options.language === 'en' ? 'Start security check' : '开始安全码核对');
  await screen.shows('await');
  await next.check();
  await next.sync.pick(world.teamId, device.id);
  await pass(LOOK);
  await screen.shows('enter');
  return team;
}

/** The same with a second computer of 林晓's own. */
async function comparingOwn(kind = COMPUTER) {
  const team = await approving();
  const { device, lin, open, pass, screen, tap, world } = team;
  const { requestId } = await askToJoin(world, lin, { kind });
  await open(requestId);
  await screen.shows('scan');
  tap('改用安全码');
  await screen.shows(`device ${requestId}`);
  tap('开始安全码核对');
  await screen.shows('await');
  world.request(requestId).revealedNonce = Buffer.alloc(16).toString('base64');
  await pass(LOOK);
  await screen.shows('enter');
  return { ...team, requestId, digits: (await world.digits(requestId, device)).split(' ') };
}

/** The last lines on the page, without what only a screen reader says. */
const foot = ({ lines }, count) => lines.filter((line) => !line.startsWith('says ')).slice(-count);
/** A device that is none of the four that the code or the digits belong to. */
const OTHER = ['00000', '11111', '22222'];

test('the approver focuses mounted security code fields and tolerates a failed focus request', async () => {
  const { device, groups, next, pass, screen, tap, world } = await forTang();
  tap('开始安全码核对');
  await screen.shows('await');
  const pages = new Pages();
  const mounted = new Set();
  const attempts = [];
  let failOnce = false;
  const page = pages.open('TeamStepPage', {
    view: screen.view,
    onType: (text) => screen.flows.type(text),
    onGroup: (index) => screen.flows.goToGroup(index),
    getUIContext: () => ({
      getFocusController: () => ({
        requestFocus(id) {
          attempts.push(id);
          assert.ok(mounted.has(id), `${id} is not mounted`);
          if (failOnce) {
            failOnce = false;
            throw new Error('The system rejected focus');
          }
        },
      }),
    }),
  });
  assert.deepEqual(all(page, 'TextInput'), []);
  await next.check();
  await next.sync.pick(world.teamId, device.id);
  await pass(LOOK);
  await screen.shows('enter');
  page.view = screen.view;
  const inputs = all(page, 'TextInput');
  assert.deepEqual(attempts, []);
  for (const { id: [id], onAreaChange: [changeArea] } of inputs) {
    mounted.add(id);
    changeArea({}, { width: 100, height: 40 });
  }
  pages.pass(0);
  assert.deepEqual(attempts, ['team-digits-0']);

  inputs[0].onChange[0](groups()[0]);
  page.view = screen.view;
  assert.deepEqual(all(page, 'TextInput').map(({ enabled }) => enabled[0]), [true, true, false]);
  failOnce = true;
  pages.pass(0);
  assert.deepEqual(attempts, ['team-digits-0', 'team-digits-1']);
  assert.equal(failOnce, false);

  page.view = { ...screen.view };
  all(page, 'TextInput');
  pages.pass(0);
  assert.deepEqual(attempts, ['team-digits-0', 'team-digits-1', 'team-digits-1']);

  inputs[1].onChange[0](groups()[1]);
  page.view = screen.view;
  all(page, 'TextInput');
  page.aboutToDisappear();
  pages.pass(0);
  assert.deepEqual(attempts, ['team-digits-0', 'team-digits-1', 'team-digits-1']);
});

test('the code of a new phone lets it in, and the user is asked about the one before', async () => {
  const { app, flows, isIn, lin, open, screen, tap, world } = await approving();
  const next = await newcomer(world, lin, 'HUAWEI Pura 70');
  const { fingerprint, requestId } = next.asking;
  screen.willScan(next.code);
  await open(requestId);
  // The camera opens by itself, since whoever came here wants that.
  assert.deepEqual(await screen.shows(`device ${requestId}`), [
    '核准这台手机？', '它会用你的账号进支付组，看到你能看到的项目。', '类型', '手机', '账号', '林晓（你）',
    '申请时间', `今天 ${teamTime(world.time)}`, '设备指纹', fingerprint,
    '新设备的二维码旁边有同一串指纹，可以对一下。', '核准', '不是我的',
  ]);
  assert.deepEqual([screen.did, screen.view.mark, screen.view.hasBack], [['scan'], 'linking', true]);
  // Nobody hears of the code before the user has said yes, and the code itself is nowhere on the page.
  assert.deepEqual(world.request(requestId).checks ?? [], []);
  assert.equal(JSON.stringify(screen.view).includes('yuyu-team-enroll'), false);
  tap('核准');
  assert.deepEqual(screen.view.buttons.map(({ isOff, label }) => [label, isOff]), [['正在核准…', true], ['不是我的', true]]);
  assert.deepEqual(await screen.shows('over approved'), [
    '核准好了', '新手机能打开支付组了。较早的内容会慢慢补齐。', '完成',
  ]);
  assert.deepEqual([screen.did, screen.view.mark, isIn(world.request(requestId).deviceId)],
    [['scan', IS_YOU], 'done', true]);
  tap('完成');
  const { approvedAt } = app.team().content.devices.find(({ id }) => id === app.team().deviceId);
  const day = teamDay(approvedAt * SECOND, app.now, 'zh');
  assert.deepEqual(await screen.shows('old'), [
    '旧手机还在用吗？', '不用了就注销它，免得丢了以后还能打开支付组。', '这台手机', `${day}核准`, '注销这台手机', '还在用',
  ]);
  tap('还在用');
  await screen.shows('');
  assert.deepEqual([flows.isOpen, app.team().approval], [false, 'approved']);
});

test('a new computer takes the place of no phone, unless the user has another one', async () => {
  for (const hasTablet of [false, true]) {
    let tablet = null;
    const { app, device, isIn, lin, open, pass, screen, tap, world } = await approving({
      before: async ({ lin: who, world: team }) => {
        if (!hasTablet) return;
        tablet = await team.addDevice(who, team.computer, { kind: PHONE });
        team.deviceNames.set(tablet.id, { deviceName: '旧手机', deviceModel: 'HUAWEI P60' });
      },
    });
    const row = await askToJoin(world, lin, { kind: COMPUTER });
    await open(row.requestId);
    await screen.shows('scan');
    tap('改用安全码');
    await screen.shows(`device ${row.requestId}`);
    tap('开始安全码核对');
    await screen.shows('await');
    row.revealedNonce = Buffer.alloc(16).toString('base64');
    await pass(LOOK);
    await screen.shows('enter');
    screen.flows.type((await world.digits(row.requestId, device)).replaceAll(' ', ''));
    tap('核准这台电脑');
    assert.deepEqual(await screen.shows('over approved'), [
      '核准好了', '回到新电脑上点「对上了」，它就能打开支付组了。', '完成',
    ]);
    tap('完成');
    if (!hasTablet) {
      await screen.shows('');
      continue;
    }
    const lines = await screen.shows('old');
    assert.deepEqual([lines[2], lines.slice(4)], ['HUAWEI P60', ['注销旧手机', '还在用']]);
    tap('注销旧手机');
    await screen.shows('');
    assert.deepEqual([screen.did.at(-1), isIn(tablet.id), isIn(app.team().deviceId)],
      ['confirm 确认是你本人，再注销这台设备', false, true]);
  }
});

test('whoever leaves the camera can scan again, compare digits, or go', async () => {
  const { flows, lin, open, screen, tap, world } = await approving();
  const { requestId } = await askToJoin(world, lin, { kind: COMPUTER });
  await open(requestId);
  await calm();
  assert.deepEqual(await screen.shows('scan'), [
    '扫新设备上的二维码', '在新设备上打开支付组，申请核准以后会出现。', '扫码', '改用安全码',
  ]);
  tap('扫码');
  await calm();
  assert.deepEqual([screen.did, screen.view.id], [['scan', 'scan'], 'scan']);
  await screen.shows('scan');
  tap('改用安全码');
  assert.deepEqual((await screen.shows(`device ${requestId}`)).slice(0, 4), [
    '核准这台电脑？', '核准以后，它会用你的账号进支付组。先核对 3 组数字，两台设备都要在手边。', '类型', '电脑',
  ]);
  assert.deepEqual(screen.lines.slice(-2), ['开始安全码核对', '不是我的']);
  flows.goBack();
  await screen.shows('scan');
  // The camera opens by itself only once.
  assert.equal(screen.did.length, 2);
  flows.goBack();
  await screen.shows('');
  assert.equal(world.request(requestId).status ?? 'pending', 'pending');
});

test('without a camera the user compares digits', async () => {
  const { lin, open, screen, tap, world } = await approving();
  const { requestId } = await askToJoin(world, lin, { kind: COMPUTER });
  screen.scans.push({ result: 'not-allowed', text: '' }, { result: 'not-possible', text: '' });
  await open(requestId);
  await screen.says('没有相机权限。可以改用安全码。');
  await screen.shows('scan');
  assert.deepEqual(screen.lines.slice(-2), ['扫码', '改用安全码']);
  tap('扫码');
  await screen.says('这台设备用不了扫码。可以改用安全码。');
  await screen.shows('scan');
  assert.deepEqual(screen.view.buttons.map(({ label, look }) => [label, look]), [['改用安全码', 'primary']]);
  // A tablet without one never shows that page.
  screen.flows.close();
  screen.hasCamera = false;
  await open(requestId);
  await screen.shows(`device ${requestId}`);
  screen.flows.goBack();
  await screen.shows('');
});

test('with no device in mind the user scans, or picks one of their own that waits', async () => {
  const { lin, open, pass, screen, tang, tap, world } = await approving();
  world.invite(tang);
  await askToJoin(world, tang);
  await open();
  await screen.shows('scan');
  tap('改用安全码');
  assert.deepEqual(await screen.shows('choose'), [
    '等待核准的设备', '在新设备上打开支付组，申请核准以后会出现。', '以后再说',
  ]);
  const [phone, computer] = [await askToJoin(world, lin), await askToJoin(world, lin, { kind: COMPUTER })];
  await pass(LOOK);
  await screen.says('你的新手机');
  const [first, second] = screen.view.rows;
  assert.deepEqual([first.title, second.title, screen.lines.length], ['你的新手机', '你的新电脑', 6]);
  assert.match(first.detail, /^.+申请 · \d{5} \d{5}$/);
  screen.flows.goBack();
  await screen.shows('scan');
  tap('改用安全码');
  await screen.shows('choose');
  tap('你的新电脑');
  await screen.shows(`device ${computer.requestId}`);
  screen.flows.close();
  // The only one of them needs no picking, also when it asks while the page is open.
  world.requests.length = 0;
  screen.hasCamera = false;
  await open();
  await screen.shows('choose');
  world.requests.push(phone);
  await pass(LOOK);
  await screen.shows(`device ${phone.requestId}`);
});

test('a page that waits asks for one thing until somebody new is there', async () => {
  const { app, open, pass, screen, lin, world } = await approving();
  screen.hasCamera = false;
  await open();
  await screen.shows('choose');
  await pass(LOOK);
  world.seen.length = 0;
  for (let i = 0; i < 5; i++) await pass(LOOK);
  assert.deepEqual(world.seen.map(({ path }) => path.split('/').at(-1)), Array(5).fill('requests'));
  const { requestId } = await askToJoin(world, lin);
  await pass(LOOK);
  await screen.shows(`device ${requestId}`);
  assert.ok(app.team().content.waiting.length === 1);
});

test('other codes say what they are', async () => {
  const { lin, open, screen, tang, tap, waits, world } = await approving();
  world.invite(tang);
  const [hers, old] = [await newcomer(world, tang), await newcomer(world, lin)];
  const { code } = old;
  await old.sync.withdraw(world.teamId);
  screen.willScan('https://example.com');
  screen.willScan(code);
  screen.willScan(hers.code);
  await open();
  assert.deepEqual(await screen.shows('over not-a-code'), [
    '这不是核准码', '在新设备上打开支付组的「设备与安全」，扫那里的二维码。', '再扫一次',
  ]);
  assert.equal(screen.view.hasBack, true);
  tap('再扫一次');
  assert.deepEqual(await screen.shows('over old-code'), [
    '这个码过期了', '扫新设备上现在显示的码。没有码就在那边点「重新申请」。', '再扫一次',
  ]);
  tap('再扫一次');
  assert.deepEqual(await screen.shows('over not-yours'), [
    '这不是你的设备', '扫码只能核准你自己的设备。别人的设备要核对安全码。', '去核对安全码',
  ]);
  assert.equal(world.request(hers.asking.requestId).checks?.length ?? 0, 0);
  tap('去核对安全码');
  await screen.shows(`device ${hers.asking.requestId}`);
  assert.deepEqual([screen.lines[0], screen.did], ['核准唐棠的手机？', ['scan', 'scan', 'scan']]);
  assert.ok(waits(hers.asking.requestId));
  screen.flows.goBack();
  await screen.shows('');
});

test('a device that is in already needs nothing more', async () => {
  const { lin, open, screen, tap, world } = await approving();
  const next = await newcomer(world, lin);
  await world.approve(next.asking.requestId, world.computer, 1);
  screen.willScan(next.code);
  await open();
  assert.deepEqual(await screen.shows('over known-code'), ['核准好了', '完成']);
  tap('完成');
  await screen.shows('');
});

test('whoever may not let others in is not sent to compare digits with them', async () => {
  const { open, screen, tang, tap, world } = await approving({ name: 'chen' });
  world.invite(tang);
  screen.willScan((await newcomer(world, tang)).code);
  await open();
  assert.deepEqual((await screen.shows('over not-yours')).slice(-1), ['知道了']);
  tap('知道了');
  await screen.shows('');
});

test('a device that is not what the server has stops the team', async () => {
  const { app, lin, open, screen, tap, world } = await approving();
  const next = await newcomer(world, lin);
  const { requestId } = next.asking;
  const other = await askToJoin(world, lin, { id: '33333333-3333-4333-8333-333333333333' });
  Object.assign(world.request(requestId), { body: other.body, signature: other.signature });
  world.requests.splice(world.requests.indexOf(other), 1);
  screen.willScan(next.code);
  await open();
  assert.deepEqual(await screen.shows('over differs'), [
    '这台设备和登记的不一样', '没有核准，团队操作也先停了。不要再试，把详情发给公司 IT。', '复制详情', '完成',
  ]);
  tap('复制详情');
  assert.match(screen.did.at(-1), /^copy .*invalid_signature/s);
  assert.ok(app.team().pauses.has(''));
  tap('完成');
  await screen.shows('');
});

/** The server has a second team of 林晓's, 会员组. The phone is in that one as well, or it is not. */
async function withMembership(isIn = true) {
  let other = null;
  const team = await approving({ before: async (made) => { other = await membership(made, isIn); } });
  const { app, flows } = team;
  return {
    ...team, other, scanned: (code) => flows.open(new TeamLetInFlow(flows, '', '', code)),
    teamOf: ({ teamId }) => app.desk.state().servers.find(({ serverId }) => serverId === SHANQUE.id).teams
      .find((one) => one.teamId === teamId),
  };
}

test('the code for another team of the user leads there first', async () => {
  const { app, lin, open, other, screen, tap, teamOf } = await withMembership();
  const next = await newcomer(other, lin);
  const { requestId } = next.asking;
  const { readCode } = app.desk;
  let asked = 0;
  app.desk.readCode = (code) => {
    asked++;
    return readCode.call(app.desk, code);
  };
  screen.willScan(next.code);
  await open();
  assert.deepEqual(await screen.shows('over another-team'), ['这是会员组的核准码', '切到会员组']);
  assert.equal(screen.view.hasBack, true);
  tap('切到会员组');
  const lines = await screen.shows(`device ${requestId}`);
  assert.deepEqual([lines[1], screen.did], [
    '它会用你的账号进会员组，看到你能看到的项目。', ['scan', `open ${other.teamId}`],
  ]);
  await calm();
  assert.equal(asked, 1, 'what the code says is known already');
  tap('核准');
  assert.equal((await screen.shows('over approved'))[1], '新手机能打开会员组了。较早的内容会慢慢补齐。');
  assert.equal(teamOf(other).content.devices.length, 3);
});

test('a phone that is not in that team itself goes to its home', async () => {
  const { flows, lin, open, other, scanned, screen, tap } = await withMembership(false);
  const next = await newcomer(other, lin);
  screen.willScan(next.code);
  await open();
  await screen.shows('over another-team');
  tap('切到会员组');
  await screen.shows('');
  assert.deepEqual([flows.isOpen, screen.did], [false, ['scan', `open ${other.teamId}`]]);
  scanned(next.code);
  await screen.shows('lookup');
  await screen.shows('');
  assert.deepEqual(screen.did, ['scan', `open ${other.teamId}`, `open ${other.teamId}`]);
});

test('a late code lookup cannot close a newer flow or switch its team', async () => {
  const { app, flows, lin, open, other, scanned, screen } = await withMembership(false);
  const next = await newcomer(other, lin);
  const answer = await app.desk.readCode(next.code);
  assert.equal(answer.result, 'not-in');
  const reply = Promise.withResolvers();
  app.desk.readCode = () => reply.promise;
  scanned(next.code);
  await screen.shows('lookup');

  flows.close();
  screen.hasCamera = false;
  await open();
  assert.equal(screen.view?.id, 'choose');
  reply.resolve(answer);
  await calm();
  assert.equal(screen.view?.id, 'choose');
  assert.deepEqual(screen.did, []);
});

test('a code that was read somewhere else in the app leads to the same page', async () => {
  const { app, lin, other, scanned, screen, tap, world } = await withMembership();
  const next = await newcomer(other, lin);
  scanned(next.code);
  assert.deepEqual(screen.lines, ['正在查这台设备…', '以后再说']);
  assert.equal((await screen.shows(`device ${next.asking.requestId}`))[1], '它会用你的账号进会员组，看到你能看到的项目。');
  // Nobody asked for another team to be open.
  assert.deepEqual(screen.did, []);
  screen.flows.goBack();
  await screen.shows('');
  // One for no team at all speaks of the one that is open.
  await app.desk.choose(SHANQUE.id, world.teamId);
  scanned('yuyu-team-enroll:nothing');
  assert.deepEqual(await screen.shows('over not-a-code'), [
    '这不是核准码', '在新设备上打开支付组的「设备与安全」，扫那里的二维码。', '知道了',
  ]);
  // There may be none.
  const { state } = app.desk;
  app.desk.state = () => ({ ...state.call(app.desk), servers: [] });
  screen.flows.update();
  assert.equal(screen.lines[1], '在新设备上打开团队的「设备与安全」，扫那里的二维码。');
  tap('知道了');
  await screen.shows('');
});

test('digits let somebody new in', async () => {
  const { flows, groups, isIn, next, pass, requestId, screen, tap, waits, world } = await forTang();
  const { fingerprint } = next.asking;
  assert.deepEqual(screen.lines, [
    '核准唐棠的手机？', '核准以后，它就能打开支付组的内容。先和唐棠核对 3 组数字，打电话或者当面都行。', '类型', '手机',
    '账号', '唐棠', '申请时间', `今天 ${teamTime(waits(requestId).askedAt)}`, '设备指纹', fingerprint,
    '打通电话再点开始，10 分钟内要核对完。', '开始安全码核对', '拒绝',
  ]);
  tap('开始安全码核对');
  assert.deepEqual(await screen.shows('await'), [
    '等唐棠显示数字…', '让对方打开支付组，点「显示 3 组安全码」。还剩 10 分钟。', '以后再说',
  ]);
  await pass(MINUTE);
  assert.equal(screen.lines[1], '让对方打开支付组，点「显示 3 组安全码」。还剩 9 分钟。');
  await next.check();
  await next.sync.pick(world.teamId, next.asking.checkers[0].deviceId);
  await pass(LOOK);
  assert.deepEqual(await screen.shows('enter'), [
    '听唐棠念，填进来', '请对方按顺序念 3 组数字，不能跳过。', '> |  | ', '对上一组，自动到下一组。',
    '[核准唐棠的手机]', '数字确实不一样',
  ]);
  const [first, second, third] = groups();
  screen.type(first);
  assert.equal(screen.lines[2], `${first} ok | > | `);
  screen.type(second);
  screen.type(third);
  assert.deepEqual(screen.lines.slice(2), [
    `${first} ok | ${second} ok | >${third} ok`, '3 组都对上了', '核准唐棠的手机', '数字确实不一样',
    'says 3 组都对上了',
  ]);
  await screen.shows('enter');
  tap('核准唐棠的手机');
  assert.deepEqual(await screen.shows('over approved'), [
    '核准好了', '告诉唐棠：数字都对上了，可以点「对上了」。点了以后，那台手机才能打开支付组。', '完成',
  ]);
  assert.deepEqual([screen.did, isIn(world.request(requestId).deviceId), waits(requestId)],
    [[IS_YOU], true, undefined]);
  tap('完成');
  await screen.shows('');
  assert.equal(flows.entries.size, 0);
});

test('a group that is not the same can be typed again, and the user has the last word', async () => {
  const { app, flows, groups, isIn, requestId, screen, tap, waits, world } = await comparing();
  const [first] = groups();
  screen.type('99999');
  assert.deepEqual([screen.lines.slice(2, 4), screen.view.entry.isHintWrong, screen.view.call], [
    ['>99999 no |  | ', '第 1 组不一样。请对方再念一遍，看看是不是听错了。'], true,
    '第 1 组不一样。请对方再念一遍，看看是不是听错了。',
  ]);
  screen.type(first);
  assert.deepEqual([screen.lines[2], screen.view.entry.isHintWrong], [`${first} ok | > | `, false]);
  tap('数字确实不一样');
  assert.deepEqual(await screen.shows('over mismatch'), [
    '数字对不上，没有核准',
    '那台手机什么都没拿到。请唐棠点「对不上」，再重新申请，核对一次。再对不上，就告诉公司 IT。', '完成',
  ]);
  await calm();
  // It is off the list for good, and nobody was asked who the user is.
  assert.deepEqual([waits(requestId), app.team().checks.size, screen.did, isIn(world.request(requestId).deviceId)],
    [undefined, 0, [], false]);
  await app.desk.refresh();
  assert.deepEqual([waits(requestId), flows.entries.size], [undefined, 0]);
  tap('完成');
  await screen.shows('');
});

test('digits are typed one by one, or pasted', () => {
  const right = ['12345', '67890', '13579'];
  const expected = {
    matches: (group, index) => right[index] === group, matchesAll: (all) => all.every((one, i) => one === right[i]),
  };
  const entry = new TeamDigitEntry();
  const type = (text) => [...text].forEach((digit) => entry.type(digit, expected));
  const state = () => [entry.groups.join(' '), entry.active];
  type('1234');
  assert.deepEqual([state(), entry.results(expected)], [['1234  ', 0], ['', '', '']]);
  type('5');
  assert.deepEqual([state(), entry.results(expected)], [['12345  ', 1], ['right', '', '']]);
  // Whoever is slow to stop goes on in the next group.
  type('678');
  assert.deepEqual(state(), ['12345 678 ', 1]);
  // A group that is full and wrong starts anew with the next digit.
  type('91');
  assert.deepEqual([state(), entry.results(expected)], [['12345 67891 ', 1], ['right', 'wrong', '']]);
  type('6');
  assert.deepEqual(state(), ['12345 6 ', 1]);
  entry.erase();
  assert.deepEqual(state(), ['12345  ', 0]);
  entry.erase();
  assert.deepEqual(state(), ['1234  ', 0]);
  type('5');
  // A group behind the first that is not right has to wait.
  entry.go(2, expected);
  assert.equal(entry.active, 1);
  entry.go(0, expected);
  assert.equal(entry.active, 0);
  type('6');
  assert.deepEqual(state(), ['12345 6 ', 1]);
  for (const text of ['', '12', '1234', '123456', 'abcde', '12a45', '１２３４５', '1234512345']) {
    entry.type(text, expected);
    assert.deepEqual(state(), ['12345 6 ', 1]);
  }
  entry.type(' 67 890\n', expected);
  assert.deepEqual(state(), ['12345 67890 ', 2]);
  entry.type('12345 67890 13579', expected);
  assert.deepEqual([state(), entry.results(expected)], [['12345 67890 13579', 2], ['right', 'right', 'right']]);
  type('1');
  assert.deepEqual(state(), ['12345 67890 13579', 2]);
  entry.type('12345 67891 13579', expected);
  assert.deepEqual([state(), entry.results(expected)], [['12345 67891 13579', 1], ['right', 'wrong', 'right']]);
  assert.deepEqual(entry.results(null), ['', '', '']);
});

test('ten minutes run out, and the other side can be told to ask again', async () => {
  const { app, groups, pass, requestId, screen, tap, waits } = await comparing();
  await pass(7 * MINUTE + 30 * SECOND);
  assert.equal(screen.lines[3], '对上一组，自动到下一组。');
  assert.ok(screen.lines.includes('says 还剩 3 分钟'));
  await pass(MINUTE);
  assert.equal(screen.lines[3], '还剩 2 分钟');
  screen.type('11111');
  assert.deepEqual(screen.lines.slice(3, 5), ['第 1 组不一样。请对方再念一遍，看看是不是听错了。', '还剩 2 分钟']);
  screen.flows.type(groups().join(''));
  assert.deepEqual(screen.lines.slice(3, 5), ['3 组都对上了', '还剩 2 分钟']);
  await pass(2 * MINUTE);
  assert.deepEqual(await screen.shows('over timed-out'), [
    '这次核对超时了', '10 分钟内没核对完，这次作废了。请唐棠重新申请一次，打通电话再开始。', '提醒唐棠', '完成',
  ]);
  assert.deepEqual([screen.view.mark, waits(requestId), app.team().checks.size], ['late', undefined, 0]);
  tap('提醒唐棠');
  await calm();
  assert.equal(screen.did.at(-1), 'share 刚才的核对超时了。打开鱼鱼 Code 的支付组，点「重新申请」，好了告诉我。');
  await pass(10 * MINUTE);
  assert.equal(screen.view.below, '10 分钟前提醒过');
  tap('完成');
  await screen.shows('');
});

test('a phone without a network calls no check over', async () => {
  const { app, pass, requestId, screen, waits, world } = await comparing();
  app.broken = () => new TypeError('no network');
  await pass(20 * MINUTE);
  assert.deepEqual([screen.view.id, Boolean(waits(requestId))], ['enter', true]);
  assert.ok(screen.lines.includes('连不上山雀内网，连上以后接着来。'));
  app.broken = null;
  await pass(NEAR);
  await screen.shows('over timed-out');
  assert.ok(world.request(requestId));
});

test('what was typed is there again when the pages open once more', async () => {
  const { flows, groups, open, requestId, screen } = await comparing();
  const [first] = groups();
  screen.type(`${first}12`);
  flows.goBack();
  await screen.shows('');
  await open(requestId);
  await screen.shows('enter');
  assert.equal(screen.lines[2], `${first} ok | >12 | `);
  screen.isBlocked = true;
  flows.update();
  assert.equal(screen.view, null);
  screen.isBlocked = false;
  flows.update();
  assert.deepEqual([screen.view.id, screen.lines[2]], ['enter', `${first} ok | >12 | `]);
});

test('an own computer shows its digits to whoever holds both', async () => {
  const { digits, screen, tap } = await comparingOwn();
  assert.deepEqual(screen.lines, [
    '照着新电脑填进来', '按顺序填 3 组数字，不能跳过。', '> |  | ', '对上一组，自动到下一组。', '[核准这台电脑]', '数字确实不一样',
  ]);
  screen.type(digits[0]);
  screen.type(OTHER[1]);
  assert.equal(screen.lines[3], '第 2 组不一样。再看一眼新电脑，是不是填错了。');
  tap('数字确实不一样');
  assert.deepEqual(await screen.shows('over mismatch'), [
    '数字对不上，没有核准',
    '那台电脑什么都没拿到。在它上面点「对不上」，再重新申请，核对一次。再对不上，就告诉公司 IT。', '完成',
  ]);
});

test('an own phone that takes too long has to ask once more', async () => {
  const { pass, screen } = await comparingOwn(PHONE);
  await pass(10 * MINUTE + NEAR);
  assert.deepEqual(await screen.shows('over timed-out'), [
    '这次核对超时了', '10 分钟内没核对完，这次作废了。在新手机上点「重新申请」，再来一次。', '完成',
  ]);
});

test('a device that is not the user\'s own is turned down with one tap', async () => {
  const { isIn, lin, open, screen, tap, world } = await approving();
  const { requestId } = await askToJoin(world, lin);
  screen.hasCamera = false;
  await open(requestId);
  await screen.shows(`device ${requestId}`);
  tap('不是我的');
  assert.deepEqual(await screen.shows('over not-mine'), [
    '没有核准', '有人用你的公司账号申请了一台新设备。先改公司账号的密码，再告诉公司 IT。', '知道了',
  ]);
  assert.deepEqual([world.request(requestId).status, screen.did, isIn(world.request(requestId).deviceId)],
    ['declined', [], false]);
  tap('知道了');
  await screen.shows('');
  // The same goes for one that is gone by then, since somebody has the user's account.
  const again = await askToJoin(world, lin);
  await open(again.requestId);
  await screen.shows(`device ${again.requestId}`);
  world.request(again.requestId).status = 'withdrawn';
  tap('不是我的');
  await screen.shows('over not-mine');
});

test('somebody else is turned down without a word', async () => {
  const { requestId, screen, tap, world } = await forTang();
  tap('拒绝');
  await screen.shows('');
  assert.deepEqual([world.request(requestId).status, screen.did], ['declined', []]);
});

test('the next device that waits follows', async () => {
  const { groups, lin, screen, tap, world } = await comparing();
  const { requestId } = await askToJoin(world, lin, { kind: COMPUTER });
  screen.flows.type(groups().join(''));
  tap('核准唐棠的手机');
  await screen.shows('over approved');
  assert.deepEqual(screen.lines.slice(-2), ['完成', '下一台']);
  tap('下一台');
  await screen.shows('scan');
  await calm();
  assert.equal(screen.did.at(-1), 'scan');
  await screen.shows('scan');
  tap('改用安全码');
  await screen.shows(`device ${requestId}`);
});

test('the page says what became of a request in the meantime', async () => {
  // Somebody was faster.
  const taken = await forTang({
    before: async ({ chen, world }) => world.commit(world.team, world.computer, [fields(4, idBytes(chen.id), ADMIN)]),
  });
  await taken.world.approve(taken.requestId, taken.chenComputer, 4);
  await taken.pass(LOOK);
  assert.deepEqual(await taken.screen.shows('over approved-already'), ['陈默已经核准了', '完成']);

  const byMe = await forTang();
  await byMe.world.approve(byMe.requestId, byMe.world.computer, 4);
  await byMe.pass(LOOK);
  assert.deepEqual(await byMe.screen.shows('over approved-already'), ['你在另一台设备上核准过了', '完成']);

  const gone = await forTang();
  gone.world.request(gone.requestId).status = 'withdrawn';
  await gone.pass(LOOK);
  assert.deepEqual(await gone.screen.shows('over gone'), ['这条申请已经没了', '对方撤回了，或者过期了。', '完成']);

  const again = await comparing();
  again.screen.type('123');
  again.world.request(again.requestId).status = 'withdrawn';
  const expiresAt = new Date(again.world.time + 2 * DAY).toISOString();
  const newer = await askToJoin(again.world, again.tang, { expiresAt });
  await again.pass(LOOK);
  assert.deepEqual(await again.screen.shows('over asked-again'), [
    '唐棠重新申请了', '刚才那条作废了，从新的那条重新核对。', '看新的申请', '以后再说',
  ]);
  again.tap('看新的申请');
  await again.screen.shows(`device ${newer.requestId}`);
  assert.equal(again.flows.entries.has(again.requestId), false);
});

test('whoever is no admin any more can let nobody in', async () => {
  const team = await forTang({
    name: 'chen',
    before: async ({ chen, world }) => world.commit(world.team, world.computer, [fields(4, idBytes(chen.id), ADMIN)]),
  });
  const { chen, pass, screen, tap, world } = team;
  await world.commit(world.team, world.computer, [fields(4, idBytes(chen.id), MEMBER)], {
    rotate: (draft) => { draft.members.get(hexOf(chen.id)).role = MEMBER; },
  });
  await pass(LOOK);
  assert.deepEqual(await screen.shows('over not-allowed'), [
    '你不能核准设备了', '请团队所有者或别的管理员来。', '知道了',
  ]);
  tap('知道了');
  await screen.shows('');
});

test('without a network it goes on by itself, and what is done is done', async () => {
  const { app, groups, isIn, pass, requestId, screen, tap, world } = await comparing();
  screen.flows.type(groups().join(''));
  // The server takes it, and only the answer is lost.
  app.delay = async ({ path }) => {
    if (path.endsWith('/approve')) {
      app.broken = () => new TypeError('no network');
      throw new TypeError('no network');
    }
  };
  await screen.shows('enter');
  tap('核准唐棠的手机');
  await screen.says('连不上山雀内网，连上以后接着来。');
  assert.ok(screen.lines.includes('[正在核准…]'));
  app.delay = null;
  app.broken = null;
  const { length } = world.team.rows;
  await pass(LOOK);
  await screen.shows('over approved');
  assert.deepEqual([world.team.rows.length, isIn(world.request(requestId).deviceId)], [length, true]);
});

test('the sign-in can end in between, and what was typed is still there after the next one', async () => {
  const { groups, pass, screen, tap, world } = await comparing();
  screen.type(groups()[0]);
  world.answer = async () => reply(401, { error: 'invalid_token' });
  await pass(NEAR);
  assert.deepEqual(await screen.shows('sign-in'), ['山雀内网的登录过期了', '重新登录', '以后再说']);
  world.answer = null;
  tap('重新登录');
  await pass(0);
  await screen.shows('enter');
  assert.equal(screen.lines[2], `${groups()[0]} ok | > | `);
  screen.flows.type(groups().join(''));
  await screen.shows('enter');
  tap('核准唐棠的手机');
  await screen.shows('over approved');
});

test('it waits for new keys and goes on by itself', async () => {
  const { groups, pass, screen, tap, world } = await comparing();
  screen.flows.type(groups().join(''));
  world.rekeys.push({ id: '1', reason: 'device_revoked', createdAt: new Date(world.time).toISOString() });
  await screen.shows('enter');
  tap('核准唐棠的手机');
  await screen.says('团队正在更新密钥，做完会接着核准。');
  assert.ok(screen.lines.includes('[正在核准…]'));
  world.rekeys.length = 0;
  await pass(LOOK);
  await screen.shows('over approved');
  // The user has said that it is them once.
  assert.deepEqual(screen.did, [IS_YOU]);
});

test('when others keep changing the team the user tries once more', async () => {
  const { groups, screen, tap, world } = await comparing();
  screen.flows.type(groups().join(''));
  let others = 0;
  world.answer = async (request) => {
    if (isPost('approve')(request)) await world.join(person(`第 ${++others} 位`));
    return null;
  };
  await screen.shows('enter');
  tap('核准唐棠的手机');
  await screen.says('刚才有别人也在改团队。再点一次。');
  assert.deepEqual([others, screen.view.buttons[0].label], [2, '再试一次']);
  // It is still there after a look at the digits.
  await screen.passes(NEAR);
  await screen.says('刚才有别人也在改团队。再点一次。');
  world.answer = null;
  await screen.shows('enter');
  tap('再试一次');
  await screen.shows('over approved');
});

test('somebody else has to let in whoever comes with a project that they lead', async () => {
  // 何佳 made the project, which 林晓 is in or does not even see.
  for (const isInProject of [true, false]) {
    const he = person('何佳');
    let project = null;
    const team = await approving({
      before: async ({ lin, world }) => {
        project = await world.addProject('风控', { lead: await world.join(he, { role: ADMIN }) });
        if (isInProject) await world.grant(project, lin);
      },
    });
    const { device, open, pass, screen, tang, tap, waits, world } = team;
    const invite = world.openInvite(tang, { project, by: he });
    const row = await askToJoin(world, tang, { inviteId: invite.id });
    await open(row.requestId);
    if (!isInProject) {
      await screen.shows(`device ${row.requestId}`);
      assert.deepEqual(screen.lines.slice(4, 7), ['怎么加入', '公开邀请', '申请时间']);
      tap('开始安全码核对');
      await screen.shows('await');
      row.revealedNonce = Buffer.alloc(16).toString('base64');
      await pass(LOOK);
      await screen.shows('enter');
      screen.flows.type((await world.digits(row.requestId, device)).replaceAll(' ', ''));
      tap('核准唐棠的手机');
    }
    const lines = await screen.shows('over needs-lead');
    assert.deepEqual(lines.slice(0, 2), ['核准唐棠的手机？', '这条邀请带了项目，要何佳来核准。']);
    assert.deepEqual([lines.includes('一起加入的项目'), lines.at(-1), Boolean(waits(row.requestId))],
      [isInProject, '知道了', true]);
    tap('知道了');
    await screen.shows('');
  }
});

test('a project that comes with somebody is named, and another one has to be looked at', async () => {
  const { checkout, device, open, pass, screen, settlement, tang, tap, world } = await approving();
  const invite = world.openInvite(tang, { project: settlement });
  const row = await askToJoin(world, tang, { inviteId: invite.id });
  await open(row.requestId);
  await screen.shows(`device ${row.requestId}`);
  assert.deepEqual(screen.lines.slice(2, 8), ['类型', '手机', '怎么加入', '公开邀请', '一起加入的项目', '结算服务']);
  tap('开始安全码核对');
  await screen.shows('await');
  row.revealedNonce = Buffer.alloc(16).toString('base64');
  await pass(LOOK);
  await screen.shows('enter');
  screen.flows.type((await world.digits(row.requestId, device)).replaceAll(' ', ''));
  invite.projectId = checkout.project;
  tap('核准唐棠的手机');
  await screen.says('要加入的项目和刚才写的不一样了，所以没有核准。看清楚现在写的项目，再核准一次。');
  await screen.shows('enter');
  assert.deepEqual([screen.lines.slice(4, 6), world.count('/confirm')], [['一起加入的项目', '收银台'], 0]);
  tap('核准唐棠的手机');
  await screen.shows('over approved');
  assert.deepEqual([settlement, checkout].map(({ state }) => state.members.has(hexOf(tang.id))), [false, true]);
});

test('a project that the user is not in any more takes somebody who leads it', async () => {
  const { device, open, pass, screen, settlement, tang, tap, world } = await approving();
  const he = person('何佳');
  const risk = await world.addProject('风控', { lead: await world.join(he, { role: ADMIN }) });
  const invite = world.openInvite(tang, { project: settlement, by: he });
  const row = await askToJoin(world, tang, { inviteId: invite.id });
  await open(row.requestId);
  await screen.shows(`device ${row.requestId}`);
  tap('开始安全码核对');
  await screen.shows('await');
  row.revealedNonce = Buffer.alloc(16).toString('base64');
  await pass(LOOK);
  await screen.shows('enter');
  screen.flows.type((await world.digits(row.requestId, device)).replaceAll(' ', ''));
  // The server names a project only to whoever is in it.
  invite.projectId = risk.project;
  tap('核准唐棠的手机');
  assert.equal((await screen.shows('over needs-lead'))[1], '这条邀请带了项目，要何佳来核准。');
  assert.equal(world.count('/confirm'), 0);
});

test('while the team is paused or restored nobody is let in, and the page says why', async () => {
  for (const [why, hold] of [
    ['公司正在恢复服务器', async (world) => { world.isRestoring = true; }],
    ['团队操作已暂停以保护安全', (world) => world.replaceLast(world.team)],
  ]) {
    const { app, pass, screen, world } = await forTang();
    assert.deepEqual(foot(screen, 3), ['打通电话再点开始，10 分钟内要核对完。', '开始安全码核对', '拒绝']);
    await hold(world);
    await app.desk.refresh();
    await pass(0);
    assert.deepEqual(foot(screen, 3), [why, '[开始安全码核对]', '[拒绝]']);
    // The same once the digits are there.
    const other = await comparing();
    other.screen.flows.type(other.groups().join(''));
    assert.deepEqual(foot(other.screen, 2), ['核准唐棠的手机', '数字确实不一样']);
    await hold(other.world);
    await other.app.desk.refresh();
    await other.pass(0);
    assert.deepEqual(foot(other.screen, 3), [why, '[核准唐棠的手机]', '数字确实不一样']);
  }
});

test('a restore that begins right then is told of, and only as long as it lasts', async () => {
  const { app, groups, pass, screen, tap, world } = await comparing();
  screen.flows.type(groups().join(''));
  world.isRestoring = true;
  tap('核准唐棠的手机');
  await screen.says('公司正在恢复服务器');
  await screen.says('[核准唐棠的手机]');
  world.isRestoring = false;
  await app.desk.refresh();
  await pass(0);
  assert.equal(screen.lines.includes('公司正在恢复服务器'), false);
  tap('核准唐棠的手机');
  await screen.shows('over approved');
});

test('nobody gets into a project that is paused, and the page says that it is only that', async () => {
  const { app, device, open, pass, screen, settlement, tang, tap, waits, world } = await approving();
  const { id } = world.openInvite(tang, { project: settlement });
  const row = await askToJoin(world, tang, { inviteId: id });
  await open(row.requestId);
  await screen.shows(`device ${row.requestId}`);
  tap('开始安全码核对');
  await screen.shows('await');
  row.revealedNonce = Buffer.alloc(16).toString('base64');
  await pass(LOOK);
  await screen.shows('enter');
  screen.flows.type((await world.digits(row.requestId, device)).replaceAll(' ', ''));
  const { receipt } = settlement.rows.at(-1);
  await world.refresh(settlement);
  settlement.rows.at(-1).receipt = receipt;
  tap('核准唐棠的手机');
  await screen.says('这个项目已暂停以保护安全');
  assert.deepEqual(foot(screen, 3), ['这个项目已暂停以保护安全', '[核准唐棠的手机]', '数字确实不一样']);
  assert.deepEqual([app.team().pauses.has(''), world.count('/confirm'), Boolean(waits(row.requestId))],
    [false, 0, true]);
  // It can still be turned down.
  const wang = person('王敏');
  const other = await askToJoin(world, wang, { inviteId: world.openInvite(wang, { project: settlement }).id });
  screen.flows.close();
  await open(other.requestId);
  await screen.shows(`device ${other.requestId}`);
  assert.deepEqual(foot(screen, 3), ['这个项目已暂停以保护安全', '[开始安全码核对]', '拒绝']);
});

test('without a screen lock nothing is approved, and what was typed is kept', async () => {
  const { groups, open, requestId, screen, tap, world } = await comparing();
  screen.flows.type(groups().join(''));
  screen.identity = 'no-lock';
  tap('核准唐棠的手机');
  assert.deepEqual(await screen.shows('over no-lock'), [
    '先给手机设个锁屏密码', '核准等于交出团队密钥。给这台手机设好密码再来，或者改在电脑上核准。', '知道了',
  ]);
  tap('知道了');
  await screen.shows('');
  assert.equal(world.count('/approve'), 0);
  screen.identity = 'yes';
  await open(requestId);
  await screen.shows('enter');
  assert.equal(screen.lines[2], groups().map((group, i) => `${i === 2 ? '>' : ''}${group} ok`).join(' | '));
  tap('核准唐棠的手机');
  await screen.shows('over approved');
});

test('whoever does not say that it is them stays where they are', async () => {
  const { groups, screen, tap, world } = await comparing();
  screen.flows.type(groups().join(''));
  screen.identity = 'no';
  tap('核准唐棠的手机');
  await calm();
  assert.deepEqual([screen.view.id, foot(screen, 2)[0], world.count('/approve')], ['enter', '核准唐棠的手机', 0]);
});

test('a device that has picked somebody else is left to them', async () => {
  // 何佳 is an admin, and the others are another device of 林晓.
  for (const [isTang, byHe, title] of [
    [true, true, '何佳正在和唐棠核对'], [true, false, '你正在另一台设备上和唐棠核对'], [false, false, '你正在另一台设备上核对它'],
  ]) {
    const { lin, open, screen, tang, tap, waits, world } = await approving();
    const he = await world.join(person('何佳'), { role: ADMIN });
    screen.hasCamera = false;
    const row = await askToJoin(world, isTang ? tang : lin);
    await world.check(row.requestId, byHe ? he : world.computer);
    row.revealedNonce = Buffer.alloc(16).toString('base64');
    await open(row.requestId);
    await screen.shows(`device ${row.requestId}`);
    tap('开始安全码核对');
    assert.deepEqual(await screen.shows('over checked-elsewhere'), [title, '知道了']);
    assert.ok(waits(row.requestId));
    tap('知道了');
    await screen.shows('');
  }
});

test('one device answers a code or compares digits, and not both', async () => {
  const { app, lin, open, screen, tap, world } = await approving();
  const next = await newcomer(world, lin);
  const { requestId } = next.asking;
  screen.willScan(next.code);
  await open(requestId);
  await screen.shows(`device ${requestId}`);
  // The code is answered, and then nobody hears of the approval.
  world.answer = async (request) => {
    if (isPost('approve')(request)) throw new TypeError('no network');
    return null;
  };
  tap('核准');
  await screen.says('连不上山雀内网，连上以后接着来。');
  screen.flows.goBack();
  await screen.shows('');
  world.answer = null;
  await open(requestId);
  await screen.shows('scan');
  tap('改用安全码');
  await screen.shows(`device ${requestId}`);
  tap('开始安全码核对');
  assert.deepEqual(await screen.shows('over answered-code'), [
    '这台手机不能再和它核对安全码了', '扫它的码接着核准，或者在新设备上重新申请。', '扫码', '以后再说',
  ]);
  screen.willScan(next.code);
  tap('扫码');
  await screen.shows(`device ${requestId}`);
  tap('核准');
  await screen.shows('over approved');
  screen.flows.close();

  // The other way round.
  const later = await newcomer(world, lin);
  const { code } = later;
  await open(later.asking.requestId);
  await calm();
  await screen.shows('scan');
  screen.willScan(code);
  tap('扫码');
  await screen.shows(`device ${later.asking.requestId}`);
  await world.check(later.asking.requestId, world.computer);
  await later.check();
  await later.sync.pick(world.teamId, world.computer.id);
  tap('核准');
  assert.deepEqual(await screen.shows('over check-started'), [
    '它的核准码用不了了', '这条申请已经在核对安全码。接着把数字核对完，或者在新设备上重新申请。', '知道了',
  ]);
  assert.equal(app.team().content.waiting.length, 1);
});

test('somebody who has lost every device is told of as such', async () => {
  const { chen, chenComputer, open, screen, world } = await approving();
  await world.revoke(chenComputer);
  const row = await askToJoin(world, chen);
  await open(row.requestId);
  await screen.shows(`device ${row.requestId}`);
  assert.equal(screen.lines[0], '核准陈默的手机？');
  assert.equal(screen.view.remark, '陈默之前的设备都注销了。先确认真的是本人，再核对。');
});

test('a link of the app is quicker on the computer that sent it', async () => {
  const { open, screen, tang, world } = await approving();
  const row = await askToJoin(world, tang, { invite: 'app' });
  await open(row.requestId);
  await screen.shows(`device ${row.requestId}`);
  assert.deepEqual(screen.lines.slice(4, 6), ['怎么加入', '应用里的邀请链接']);
  assert.equal(screen.view.remark, '在发邀请的那台电脑上点一下最快。在这里要核对 3 组数字。');
});

test('a code is looked up again when the server could not say whose it is', async () => {
  const { app, lin, open, pass, screen, tap, world } = await approving();
  const next = await newcomer(world, lin);
  screen.willScan(next.code);
  await app.desk.refresh();
  await pass(0);
  app.broken = () => new TypeError('no network');
  screen.flows.open(new TeamLetInFlow(screen.flows, world.teamId, ''));
  await screen.says('连不上山雀内网，连上以后接着来。');
  assert.deepEqual(screen.lines, ['正在查这台设备…', '连不上山雀内网，连上以后接着来。', '以后再说']);
  app.broken = null;
  await pass(LOOK);
  await screen.shows(`device ${next.asking.requestId}`);
  screen.flows.close();

  world.isRestoring = true;
  screen.willScan(next.code);
  await open();
  await screen.says('公司正在恢复服务器');
  assert.deepEqual(screen.lines, ['公司正在恢复服务器', '这段时间只能看，不能改。恢复好了会自动继续。', '再试一次', '以后再说']);
  world.isRestoring = false;
  app.now += SECOND;
  tap('再试一次');
  await screen.shows(`device ${next.asking.requestId}`);
});

test('a phone that is taken out meanwhile lets nobody in, and its pages close', async () => {
  const { device, groups, screen, tap, world } = await comparing();
  screen.flows.type(groups().join(''));
  await world.revoke(device);
  tap('核准唐棠的手机');
  await screen.shows('');
  assert.equal(world.count('/approve'), 0);
});

test('pages for something else open once these are closed, and only the last of them', async () => {
  const { lin, open, screen, tang, world } = await approving();
  screen.hasCamera = false;
  const [first, second, third] = [await askToJoin(world, lin), await askToJoin(world, tang),
    await askToJoin(world, lin, { kind: COMPUTER })];
  await open(first.requestId);
  await screen.shows(`device ${first.requestId}`);
  for (const { requestId } of [second, third]) {
    screen.flows.openAfter(() => new TeamLetInFlow(screen.flows, world.teamId, requestId));
  }
  await calm();
  assert.equal(screen.view.id, `device ${first.requestId}`);
  screen.flows.goBack();
  await screen.shows(`device ${third.requestId}`);
  screen.flows.goBack();
  await screen.shows('');
  screen.flows.openAfter(() => new TeamLetInFlow(screen.flows, world.teamId, second.requestId));
  await screen.shows(`device ${second.requestId}`);
});

test('the pages speak English as well', async () => {
  const { groups, screen, tap } = await comparing({ language: 'en' });
  assert.deepEqual(screen.lines, [
    'Type what 唐棠 reads out', 'Ask them to read the 3 groups in order. You can’t skip this.', '> |  | ',
    'A match moves you to the next group.', '[Approve 唐棠’s phone]', 'They really don’t match',
  ]);
  screen.type(OTHER[0]);
  assert.equal(screen.lines[3], 'Group 1 doesn’t match. Ask them to read it again, in case you misheard.');
  screen.flows.type(groups().join(''));
  assert.equal(screen.lines[3], 'All 3 groups match');
  tap('Approve 唐棠’s phone');
  assert.deepEqual(await screen.shows('over approved'), [
    'Approved', 'Tell 唐棠 the numbers match, so they can tap “They match”. After that, their phone can open 支付组.',
    'Done',
  ]);
});

test('a long name does not stretch the button', async () => {
  for (const [name, label] of [
    ['Alexandra Montgomery', 'Approve Alexandra Montgomery’s phone'], ['Alexandra Montgomery-Li', 'Approve this phone'],
  ]) {
    const { device, open, pass, screen, tap, world } = await approving({ language: 'en' });
    const row = await askToJoin(world, person(name));
    await open(row.requestId);
    await screen.shows(`device ${row.requestId}`);
    assert.equal(screen.lines[0], `Approve ${name}’s phone?`);
    tap('Start security check');
    await screen.shows('await');
    row.revealedNonce = Buffer.alloc(16).toString('base64');
    await pass(LOOK);
    await screen.shows('enter');
    screen.flows.type((await world.digits(row.requestId, device)).replaceAll(' ', ''));
    assert.equal(foot(screen, 2)[0], label);
  }
});

test('a decline reply cannot close the page opened after leaving it', async () => {
  const { app, flows, open, requestId, screen, tap, waits } = await forTang();
  const reply = Promise.withResolvers();
  app.desk.decline = () => reply.promise;

  tap('拒绝');
  flows.close();
  await open(requestId);
  await screen.shows(`device ${requestId}`);
  reply.resolve(null);
  await calm();

  assert.equal(screen.view?.id, `device ${requestId}`);
  assert.equal(waits(requestId)?.requestId, requestId);
});

test('a late code lookup cannot close or navigate away from a replacement flow', async () => {
  const { app, flows, open, requestId, screen, world } = await forTang();
  const reply = Promise.withResolvers();
  const started = Promise.withResolvers();
  app.desk.readCode = (text) => {
    started.resolve(text);
    return reply.promise;
  };
  flows.open(new TeamLetInFlow(flows, world.teamId, '', 'scanned code'));
  assert.equal(await started.promise, 'scanned code');
  await open(requestId);
  reply.resolve({ result: 'not-in', teamId: world.teamId, device: null, code: null });
  await calm();

  assert.equal(screen.view?.id, `device ${requestId}`);
  assert.deepEqual(screen.did, []);
});

test('a camera result received after leaving does not start a lookup', async () => {
  const { app, flows, open, requestId, screen, world } = await forTang();
  const reading = Promise.withResolvers();
  const started = Promise.withResolvers();
  flows.host.scan = () => {
    started.resolve();
    return reading.promise;
  };
  app.desk.readCode = () => assert.fail('The old camera must not start a lookup');
  flows.open(new TeamLetInFlow(flows, world.teamId, ''));
  await started.promise;
  await open(requestId);

  reading.resolve({ result: 'read', text: 'scanned code' });
  await calm();
  assert.equal(screen.view?.id, `device ${requestId}`);
});

test('a stale lookup cannot close the same flow after a newer device action', async () => {
  const { app, flows, lin, pass, screen, tap, waits, world } = await approving();
  const { requestId } = await askToJoin(world, lin, { kind: COMPUTER });
  await app.desk.refresh();
  const oldLookup = Promise.withResolvers();
  const newLookup = Promise.withResolvers();
  const oldStarted = Promise.withResolvers();
  const newStarted = Promise.withResolvers();
  app.desk.readCode = (text) => {
    if (text === 'old code') {
      oldStarted.resolve();
      return oldLookup.promise;
    }
    assert.equal(text, 'new code');
    newStarted.resolve();
    return newLookup.promise;
  };

  flows.open(new TeamLetInFlow(flows, world.teamId, '', 'old code'));
  await oldStarted.promise;
  await screen.shows('lookup');

  // Dispatch a device selection while the lookup is still pending. It changes
  // the generation without replacing the flow. Lookups themselves are serialized.
  flows.press('pick', requestId);
  await screen.shows(`device ${requestId}`);
  oldLookup.resolve({ result: 'not-in', teamId: world.teamId, device: null, code: null });
  await calm();
  assert.equal(screen.view?.id, `device ${requestId}`);
  assert.deepEqual(screen.did, []);

  flows.goBack();
  await screen.shows('scan');
  screen.willScan('new code');
  tap('扫码');
  await newStarted.promise;
  await screen.shows('lookup');
  newLookup.resolve({ result: 'device', teamId: world.teamId, device: waits(requestId), code: null });
  await screen.shows(`device ${requestId}`);
  assert.ok(flows.isOpen);
});

test('a code that was read while the app locked is looked up once it is open again', async () => {
  const { app, flows, lin, screen, world } = await approving();
  const next = await newcomer(world, lin, 'HUAWEI Pura 70');
  await app.desk.refresh();
  const asked = [];
  const { readCode } = app.desk;
  app.desk.readCode = (text) => {
    asked.push(text);
    return readCode.call(app.desk, text);
  };
  // The camera is a page of the system. The app may lock before it comes back with a code.
  flows.host.scan = async () => {
    screen.isBlocked = true;
    return { result: 'read', text: next.code };
  };
  flows.open(new TeamLetInFlow(flows, world.teamId, ''));
  await calm();
  await screen.passes(LOOK);
  assert.deepEqual([screen.view, asked], [null, []]);
  screen.isBlocked = false;
  flows.update();
  assert.deepEqual(screen.lines, ['正在查这台设备…', '以后再说']);
  await screen.shows(`device ${next.asking.requestId}`);
  assert.deepEqual(asked, [next.code]);
});

test('a sign-in that ends while the app is locked still leads on to the code', async () => {
  const { app, flows, lin, screen, tap, world } = await approving();
  const next = await newcomer(world, lin, 'HUAWEI Pura 70');
  await app.desk.refresh();
  world.answer = () => reply(401, { error: 'invalid_token' });
  flows.open(new TeamLetInFlow(flows, world.teamId, '', next.code));
  await screen.shows('sign-in');
  screen.signIn = async () => {
    world.answer = null;
    screen.isBlocked = true;
    return true;
  };
  tap('重新登录');
  await calm();
  assert.equal(screen.view, null);
  screen.isBlocked = false;
  flows.update();
  await screen.shows(`device ${next.asking.requestId}`);
});
