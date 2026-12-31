// The home of a team, over a pretend server: what it says first, what stays readable, and what each button does.

import test from 'node:test';
import assert from 'node:assert/strict';
import { AccountError } from '../../../yuyu_kit/src/main/ets/index.ts';
import { all, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { OFFICIAL, SHANQUE, soon, until } from '../../../yuyu_kit/src/test/team-app.mjs';
import { askToJoin, COMPUTER, newDevice, person, PROMPT } from '../../../yuyu_kit/src/test/team-world.mjs';
import { has, hasNot, labels, loadingRows, look, openTeam, press } from './team-pages.mjs';

const MINUTE = 60_000;

/** The home of 支付组 the way 陈默 sees it, or 林晓. */
async function chensHome(server = SHANQUE, name = 'chen', before = undefined) {
  const team = await openTeam(server, name, before);
  return { ...team, page: team.pages.open('TeamHomePage') };
}

test('the home says that nothing waits, and leads to the projects and the pages of the team', async () => {
  const { app, world, pages, page, settlement } = await chensHome();
  await world.write(world.team, { kind: PROMPT, name: '开场白', body: '你好' });
  await app.desk.refresh();
  const text = look(pages, page);
  has(text, '早上好，陈默', '这里没有需要你处理的', '项目 2', '结算服务', '你是负责人 · 2 人', '收银台', '林晓负责 · 2 人',
    '成员与核准 2 人', '团队资源 1 项', '设备与安全 这台手机已核准');
  hasNot(text, '等你核准', '核准这台手机');
  for (const label of ['结算服务', '成员与核准', '团队资源', '设备与安全']) press(page, label);
  assert.deepEqual(pages.did, [
    `open project ${settlement.project}`, 'open members ', 'open resources ', 'open devices ',
  ]);
});

test('devices that wait come first, for whoever may approve them', async () => {
  for (const [name, sentence, count, theirs] of [
    ['lin', '有 2 台设备等你核准', '等你核准 2', true], ['chen', '有 1 台设备等你核准', '等你核准 1', false],
  ]) {
    const { app, world, who, tang, pages, page } = await chensHome(SHANQUE, name);
    await askToJoin(world, tang, { invite: 'web' });
    await askToJoin(world, who, { kind: COMPUTER });
    await app.desk.refresh();
    const text = look(pages, page);
    has(text, sentence, count, '你的新电脑', '2 分钟前申请');
    assert.equal(text.includes('唐棠的手机 用网页链接加入 · 2 分钟前'), theirs, text);
    assert.ok(text.indexOf(count) < text.indexOf('项目 2'));
  }
});

test('a phone that is not approved sees how many projects there are and nothing of the team', async () => {
  const { app, chen, pages } = await chensHome();
  app.files.all.clear();
  app.safe.keys.clear();
  app.start();
  await app.desk.setInFront(true);
  await app.use(SHANQUE, chen);
  const page = pages.open('TeamHomePage');
  const text = textOn(page);
  has(text, '这台手机还没核准', '核准这台手机，就能看到项目', '用你已经核准的手机扫一下就行。', '2 个项目，核准后显示名字');
  hasNot(text, '结算服务', '成员与核准', '还没有项目');
  assert.deepEqual(labels(page), ['核准这台手机']);
});

test('without the server everything that was saved stays, with its time and under its names', async () => {
  const { app, chen, pages } = await chensHome();
  app.start();
  app.broken = () => new AccountError('network');
  await app.desk.setInFront(true);
  await app.use(SHANQUE, chen);
  const page = pages.open('TeamHomePage');
  has(textOn(page), '连不上山雀内网，下面是', '存下来的内容。', '结算服务', '你是负责人 · 2 人', '收银台', '林晓负责', '成员与核准 2 人');
  hasNot(textOn(page), '还没有项目', '这里没有需要你处理的', '再试一次');
  app.broken = null;
  page.refreshing = true;
  await page.refresh();
  has(look(pages, page), '这里没有需要你处理的');
  assert.equal(page.refreshing, false);
});

test('a team that nothing is known of yet shows neither projects nor that there are none', async () => {
  const { app, chen, pages } = await chensHome();
  app.files.all.clear();
  app.safe.keys.clear();
  app.start();
  const held = [];
  app.delay = ({ path }) => path === '/api/v1/teams' ? null : new Promise((_, reject) => held.push(reject));
  await app.desk.setInFront(true);
  void app.use(SHANQUE, chen);
  await until(() => held.length > 0);
  const page = pages.open('TeamHomePage');
  hasNot(textOn(page), '还没有项目', '还在连', '项目 0', '成员与核准');
  assert.equal(loadingRows(page), 3);
  pages.pass(9_000);
  hasNot(textOn(page), '还在连');
  pages.pass(1_000);
  has(textOn(page), '还在连山雀内网…');
  app.broken = () => new AccountError('network');
  for (const lose of held) lose(new AccountError('network'));
  await until(() => app.team().connection === 'offline');
  assert.equal(app.team().content, null);
  has(look(pages, page), '连不上山雀内网，会自己隔一会儿再试。');
  hasNot(textOn(page), '还在连', '项目');
  assert.deepEqual([labels(page), loadingRows(page)], [[], 0]);
  // Somebody who is back in a team has nothing of it yet either, though the server answers.
  const rowsWith = (changes) => {
    const state = structuredClone(app.desk.state());
    Object.assign(state.servers[0].teams[0], changes);
    page.teamState = state;
    return loadingRows(page);
  };
  const pause = { reason: 'invalid_commit', at: app.now, isStillWrong: false };
  assert.deepEqual([rowsWith({ connection: 'online' }), rowsWith({ connection: 'online', pauses: new Map([['', pause]]) })],
    [3, 0]);
});

test('a member of no project is told how to get into one', async () => {
  const { app, world, chen, settlement, checkout, pages, page } = await chensHome();
  for (const project of [settlement, checkout]) await world.takeOut(project, chen);
  await app.desk.refresh();
  has(look(pages, page), '还没有项目', '负责人把你加进项目以后，会出现在这里。', '成员与核准 2 人');
});

test('a record that is another one stops everything first, and what is saved can be read after that', async () => {
  const { app, world, pages, page } = await chensHome();
  const bringBack = await world.replaceLast(world.team);
  await app.desk.refresh();
  const text = look(pages, page);
  has(text, '团队记录对不上，已经停下', '联系公司 IT。');
  hasNot(text, '结算服务', '早上好');
  assert.deepEqual(labels(page), ['复制详情', '先看存下的内容']);
  press(page, '复制详情');
  const at = new Date(app.team().pauses.get('').at).toISOString();
  assert.deepEqual(pages.did, [`copy ${at}\n${world.teamId}\nchain_conflict 已复制`]);
  press(page, '先看存下的内容');
  has(textOn(page), '现在只能看，不能改', '团队操作已暂停以保护安全', '存下的内容还能看。', '结算服务');

  // Checked again, it is still wrong.
  let answer;
  app.delay = () => new Promise((resolve) => { answer = resolve; });
  press(page, '重新同步');
  await until(() => answer !== undefined);
  has(look(pages, page), '正在重新核对…');
  assert.ok(!labels(page).some((label) => label.includes('重新')), labels(page).join());
  app.delay = null;
  answer();
  await until(() => !app.team().isChecking);
  has(look(pages, page), '还是对不上', '先别在这台手机上核准设备。把详情发给公司 IT。', '结算服务');
  assert.deepEqual(labels(page).slice(0, 2), ['copy 复制详情', '再试一次']);
  pages.did = [];
  press(page, '复制详情');
  assert.equal(pages.did.length, 1);

  bringBack();
  press(page, '再试一次');
  await until(() => app.team().pauses.size === 0);
  await until(() => !app.team().isChecking);
  hasNot(look(pages, page), '对不上', '已暂停');
  has(textOn(page), '这里没有需要你处理的');

  // The next stop is another one.
  await world.replaceLast(world.team);
  app.now += MINUTE;
  await app.desk.refresh();
  has(look(pages, page), '团队记录对不上，已经停下');
});

test('somebody who was removed reads that everything is gone, and can take the team off the list', async () => {
  const { app, world, chen, pages, page } = await chensHome();
  await world.remove(chen);
  await app.desk.refresh();
  has(look(pages, page), '你已被移出「支付组」', '这台手机上的团队密钥和缓存已经清理干净。你自己的电脑、会话和技能都没有受影响。');
  hasNot(textOn(page), '结算服务', '早上好');
  assert.deepEqual(labels(page), ['回到我的电脑', '从列表中移除']);
  press(page, '回到我的电脑');
  assert.deepEqual(pages.did, ['back to my computers']);
  press(page, '从列表中移除');
  await until(() => app.desk.state().servers.length === 0);
  assert.equal(look(pages, page), '');
});

test('somebody whose access was suspended reads whom to ask, and the team stays in the list', async () => {
  const { app, world, lin, chen, pages, page } = await chensHome();
  await world.remove(chen, { reason: 2 });
  // This server lets whoever was in the team read its record to the end, which says so.
  world.answer = (request) => (request.path.includes('/chain/') ? world.route(request, lin) : null);
  await app.desk.refresh();
  has(look(pages, page), '你在支付组的权限停用了', '这台手机上的团队密钥已经清掉。问问所有者或管理员。恢复以后，要重新核准这台手机。');
  hasNot(textOn(page), '结算服务', '早上好', '移出');
  assert.deepEqual(labels(page), ['回到我的电脑']);
  pages.language = 'en';
  has(look(pages, page), 'Your access to 支付组 is suspended');
});

test('a phone that was revoked reads so, and stays in the list', async () => {
  const { app, world, device, pages, page } = await chensHome();
  page.onJoinAction = (...args) => pages.did.push(args);
  await world.revoke(device);
  await app.desk.refresh();
  has(look(pages, page), '这台手机被注销了', '团队密钥已经清掉。还要用，就重新核准一次。');
  assert.deepEqual(labels(page), ['重新核准这台手机', '回到我的电脑']);
  press(page, '重新核准这台手机');
  press(page, '回到我的电脑');
  assert.deepEqual(pages.did, [[world.teamId, 'again'], 'back to my computers']);
  // Where IT allows no computers of one's own there is no way back to them.
  pages.instance = { ...pages.instance, personalAllowed: false };
  pages.language = 'en';
  has(look(pages, page), 'This phone was revoked', 'Its team keys were cleared. To use it again, approve it once more.');
  assert.deepEqual(labels(page), ['Approve this phone again']);
});

test('what the computers ask for covers no button of a page about the team', async () => {
  const { app, world, chen, pages } = await chensHome();
  await world.remove(chen);
  await app.desk.refresh();
  const page = pages.open('TeamHomePage', { bottomSpace: 36 });
  has(textOn(page), '你已被移出「支付组」');
  const free = () => Math.max(...all(page, 'Column').map(({ padding }) => padding?.[0].bottom ?? 0));
  const before = free();
  pages.store.requestBarHeight = 64;
  assert.equal(free(), before + 64);
});

test('while the company restores its server the team can only be read', async () => {
  const { app, world, pages, page } = await chensHome();
  world.isRestoring = true;
  await app.desk.refresh();
  has(look(pages, page), '现在只能看，不能改', '公司正在恢复服务器', '恢复好了会自动继续。', '结算服务');
});

test('a sign-in that ended is asked for again above what was saved, on a company server and on the official one', async () => {
  for (const server of [SHANQUE, OFFICIAL]) {
    const { app, pages, page } = await chensHome(server);
    pages.account = { status: 'signedOut', busy: false, reading: null, error: 'expired' };
    await app.use(server, null);
    const text = look(pages, page);
    has(text, '早上好', '重新登录', '结算服务');
    hasNot(text, '这里没有需要你处理的', '陈默');
    press(page, '登录');
    assert.deepEqual(pages.did, ['sign in']);
    if (server.isHosted) {
      pages.account = { ...pages.account, status: 'signingIn' };
      pages.update(page);
      press(page, '取消');
      assert.equal(pages.did.at(-1), 'cancel the sign-in');
    }
  }
});

test('the official service that cannot be reached and gave nothing yet says so, and is asked again', async () => {
  const { app, chen, pages } = await chensHome(OFFICIAL);
  app.files.all.clear();
  app.safe.keys.clear();
  app.start();
  await app.desk.setInFront(true);
  // The list came, and then the network went.
  let isListed = false;
  app.broken = () => isListed ? new AccountError('network') : void (isListed = true);
  await app.use(OFFICIAL, chen);
  await app.desk.choose(OFFICIAL.id, app.team(OFFICIAL).teamId);
  const page = pages.open('TeamHomePage');
  has(textOn(page), '连不上官方服务，会自己隔一会儿再试。');
  assert.deepEqual([labels(page), loadingRows(page)], [[], 0]);
  app.broken = null;
  await page.refresh();
  hasNot(look(pages, page), '连不上');
});

test('a phone whose key store does not work says so and can be tried again', async () => {
  const { app, chen, pages } = await chensHome();
  app.start();
  app.safe.isLocked = true;
  await app.desk.setInFront(true);
  await app.use(SHANQUE, chen);
  const page = pages.open('TeamHomePage');
  has(textOn(page), '这台手机暂时存不了团队密钥', '重启手机再试一次。还不行就先在电脑上用。');
  hasNot(textOn(page), '还没核准', '核准这台手机', '还没有项目');
  assert.equal(loadingRows(page), 0);
  app.safe.isLocked = false;
  press(page, '再试一次');
  await until(() => app.team().approval === 'approved');
  has(look(pages, page), '结算服务');
});

test('what happened to a colleague stays on top until it was read, and can be looked up after that', async () => {
  const { app, world, pages, page } = await chensHome();
  const he = person('何佳');
  await world.revoke(await world.join(he));
  await world.admit(await newDevice(he));
  await app.desk.refresh();
  const card = '何佳的全部设备已更换 说重要的事之前，先打电话或者当面确认是本人。';
  const devices = pages.open('TeamPage', { kind: 'devices', teamId: world.teamId });
  has(look(pages, page), card);
  hasNot(textOn(devices), '何佳');
  press(page, '知道了');
  await until(() => !app.team().content.notices[0].isNew);
  hasNot(look(pages, page), '何佳');
  has(look(pages, devices), `看过的提醒 shield ${card}`);
});

test('a project that waits for its key opens the explanation, and older content says that it still comes', async () => {
  let handOver;
  const { app, pages, settlement } = await openTeam(SHANQUE, 'chen', ({ settlement, device }) => {
    const kept = settlement.envelopes;
    settlement.envelopes = kept.filter(({ deviceId }) => deviceId !== device.id);
    handOver = () => { settlement.envelopes = kept; };
  });
  const page = pages.open('TeamHomePage');
  has(textOn(page), '收银台 林晓负责 · 2 人', 'key 正在等密钥 1 个项目');
  hasNot(textOn(page), 'P-1', '结算服务', '较早的内容', '0 项');
  press(page, '正在等密钥');
  assert.deepEqual(pages.did, [`open project ${settlement.project}`]);
  handOver();
  await app.desk.refresh();
  has(look(pages, page), '结算服务');
  hasNot(textOn(page), '正在等密钥');
  has(textOn(page), '团队资源 0 项');
  // Newer keys came first, and the ones before them are on their way.
  const state = structuredClone(app.desk.state());
  state.servers[0].teams[0].content.isFilling = true;
  page.teamState = state;
  has(textOn(page), 'clock 较早的内容还在补 你的电脑或同事的设备在线时，会接着补。');
});

test('a project of which nothing came yet has a row that stands for it', async () => {
  const { app, page } = await chensHome();
  const state = structuredClone(app.desk.state());
  const [team] = state.servers[0].teams;
  Object.assign(team.content.projects[0], { name: '', people: [], keyState: 'unknown', isPartial: true });
  page.teamState = state;
  has(textOn(page), '项目 2', '收银台');
  hasNot(textOn(page), '结算服务', '正在等密钥');
  assert.equal(loadingRows(page), 1);
  team.connection = 'offline';
  page.teamState = structuredClone(state);
  has(textOn(page), 'folder 项目 连不上');
  assert.equal(loadingRows(page), 0);
});

test('a project that is paused says so in its row, and the team goes on', async () => {
  const { app, world, pages, page, settlement } = await chensHome();
  await world.addRepository(settlement, 1, 'https://git.example.test/shanque/settlement.git');
  await app.desk.refresh();
  await world.replaceLast(settlement);
  await app.desk.refresh();
  has(look(pages, page), '这里没有需要你处理的', '结算服务 已暂停以保安全', '收银台 林晓负责');
  hasNot(textOn(page), '暂停以保护安全', '重新同步');
});

test('an owner whose server no longer has the team may keep it, and is asked before its keys go', async () => {
  const { app, world, pages, page } = await chensHome(SHANQUE, 'lin');
  world.isMember = () => false;
  await app.desk.refresh();
  has(look(pages, page), '团队记录对不上，已经停下');
  assert.deepEqual(labels(page), ['复制详情', '先看存下的内容', '从列表中移除']);
  press(page, '先看存下的内容');
  has(textOn(page), '结算服务');
  assert.ok(app.team().content !== null);
  for (const [language, remove, title, message, buttons] of [
    ['zh-CN', '从列表中移除', '从这台手机移除「支付组」？',
      '这台手机上的团队密钥会删掉。要是没有别的设备或恢复码留着，团队内容就再也打不开了。', ['取消', '移除']],
    ['en', 'Remove from list', 'Remove 支付组 from this phone?',
      'The team keys on this phone are deleted. Unless another device or a recovery code still has them, ' +
      'the team’s content can never be opened again.', ['Cancel', 'Remove']],
  ]) {
    pages.language = language;
    const dialogs = [];
    const asked = [];
    const stopped = pages.open('TeamHomePage', {
      getUIContext: () => ({ showAlertDialog: (options) => dialogs.push(options) }),
      onJoinAction: (...args) => asked.push(args),
    });
    press(stopped, remove);
    const [{ primaryButton, secondaryButton, ...dialog }] = dialogs;
    assert.deepEqual([dialog.title, dialog.message, [primaryButton.value, secondaryButton.value]],
      [title, message, buttons]);
    primaryButton.action();
    await soon();
    assert.deepEqual([asked, app.safe.keys.size], [[], 1]);
    secondaryButton.action();
    assert.deepEqual(asked, []);
    press(stopped, remove);
    dialogs[1].secondaryButton.action();
    assert.deepEqual(asked, [[world.teamId, 'remove']]);
    // Without a dialog there is no answer, and nothing goes.
    stopped.getUIContext = () => ({ showAlertDialog: () => { throw new Error('No window'); } });
    press(stopped, remove);
    assert.equal(asked.length, 1);
  }
});

test('where there are no keys a team that its server lacks goes at once', async () => {
  const { app, world, pages, page } = await chensHome(SHANQUE, 'lin', ({ app }) => {
    app.files.all.clear();
    app.safe.keys.clear();
  });
  world.isMember = () => false;
  await app.desk.refresh();
  has(look(pages, page), '团队记录对不上，已经停下');
  press(page, '从列表中移除');
  await until(() => app.desk.state().servers.length === 0);
});

test('while the server is restored a team that it lacks stays on the list', async () => {
  const { app, world, pages, page } = await chensHome(SHANQUE, 'lin');
  world.isMember = () => false;
  await app.desk.refresh();
  look(pages, page);
  assert.ok(labels(page).includes('从列表中移除'));
  world.isRestoring = true;
  await app.desk.refresh();
  has(look(pages, page), '团队记录对不上，已经停下');
  assert.deepEqual(labels(page), ['复制详情', '先看存下的内容']);
});

test('many projects are shown in steps', async () => {
  const { app, page } = await chensHome();
  const state = structuredClone(app.desk.state());
  const { content } = state.servers[0].teams[0];
  const [first] = content.projects;
  content.projects = Array.from({ length: 100 }, (_, i) => ({ ...first, id: `p${i}`, name: `第${i + 1}个` }));
  page.teamState = state;
  const shows = () => (textOn(page).match(/第\d+个/g) ?? []).length;
  assert.equal(shows(), 60);
  has(textOn(page), '项目 100');
  all(page, 'List')[0].onReachEnd[0]();
  assert.equal(shows(), 100);
});

test('the home speaks English to those who read it', async () => {
  const { pages, page } = await chensHome();
  pages.language = 'en';
  has(look(pages, page), 'Nothing needs you here', 'Projects 2', 'You’re the lead · 2 people', 'Led by 林晓 · 2 people',
    'Members & approvals 2 people', 'Team resources 0 items', 'Devices & security This phone is approved');
});

test('a hosted restore uses the team wording on the home page', async () => {
  const { app, world, pages, page } = await chensHome(OFFICIAL);
  world.isRestoring = true;
  await app.desk.refresh();
  const text = look(pages, page);
  has(text, '团队正在恢复', '恢复好了会自动继续。');
  hasNot(text, '公司', '内网', 'VPN');
});

test('a team that needs an update keeps the verified projects and opens the update check', async () => {
  const { app, pages, page, world } = await chensHome();
  let tapped = 0;
  page.onOpenUpdates = () => { tapped++; };
  world.answer = async ({ path }) => path.endsWith('/members') ?
    { status: 426, body: '{"error":"client_upgrade_required"}' } : null;
  await app.desk.refresh();
  has(look(pages, page), '这个团队用到了新版功能，更新鱼鱼 Code 后再打开', '结算服务');
  hasNot(textOn(page), '已暂停以保安全', '再试一次');
  press(page, '检查更新');
  pages.language = 'en';
  const members = pages.open('TeamPage', { kind: 'members', teamId: world.teamId, onOpenUpdates: page.onOpenUpdates });
  has(textOn(members), 'This team uses a newer feature. Update Yuyu Code to open it again.', '陈默');
  hasNot(textOn(members), 'Leave team');
  press(members, 'Check for updates');
  assert.equal(tapped, 2);
});

test('an update keeps a paused team visible while its status cannot be refreshed', async () => {
  const { app, world, pages, page } = await chensHome(SHANQUE, 'lin');
  world.isMember = () => false;
  await app.desk.refresh();
  const row = () => pages.parts.teamRowLine(app.team(), page.server(), 'zh-CN');
  const before = row();
  assert.match(before, /已暂停以保安全/);
  app.broken = () => ({ status: 426, body: '{"error":"client_upgrade_required"}' });
  await app.desk.remove(world.teamId);
  assert.equal(app.desk.state().servers.length, 1);
  assert.equal(app.team().updateRequired, true);
  assert.equal(row(), before);
  has(look(pages, page), '团队记录对不上，已经停下');
  assert.deepEqual(labels(page), ['复制详情', '先看存下的内容']);
  press(page, '先看存下的内容');
  has(textOn(page), '检查更新', '复制详情', '结算服务');
  assert.ok(!labels(page).includes('重新同步'));
});
