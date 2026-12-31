// The pages about a team beside its home, over a pretend server: what is known and what is not yet, what stays without
// the server, and what each row does.

import test from 'node:test';
import assert from 'node:assert/strict';
import { AccountError } from '../../../yuyu_kit/src/main/ets/index.ts';
import { all, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { OFFICIAL, SHANQUE, until } from '../../../yuyu_kit/src/test/team-app.mjs';
import { ADMIN, askToJoin, PROMPT, SKILL } from '../../../yuyu_kit/src/test/team-world.mjs';
import { teamForPage } from '../main/ets/yuyu/YuyuTeamPageText.ts';
import { teamTime } from '../main/ets/yuyu/YuyuTeamViewText.ts';
import { has, hasNot, labels, loadingRows, look, openTeam, press } from './team-pages.mjs';

const MINUTE = 60_000;

/** Something the server says is still to be done: new keys for a project, or for the team with null. */
const changeOfKeys = (projectId, at) => ({
  id: '44444444-4444-4444-8444-444444444444', projectId, reason: 'device_revoked', createdAt: new Date(at).toISOString(),
});

/** A page of 支付组 the way 陈默 sees it, or 林晓. `item` finds what it is about. */
async function teamPage(kind, item = () => '', { name = 'chen', before } = {}) {
  const team = await openTeam(SHANQUE, name, before);
  const at = (which, id = '') => team.pages.open('TeamPage', { kind: which, teamId: team.world.teamId, itemId: id });
  const page = at(kind, item(team));
  return { ...team, at, page, says: () => look(team.pages, page) };
}

const settlementOf = ({ settlement }) => settlement.project;
const checkoutOf = ({ checkout }) => checkout.project;

/** Gives 结算服务 a repository, a skill of its own and a prompt of the team. */
async function fill({ app, world, settlement }) {
  const rules = await world.write(settlement, { name: '结算口径说明', body: '按自然日结算。\n节假日顺延。', summary: '改了节假日' });
  const greeting = await world.write(world.team, { kind: PROMPT, name: '开场白', body: '你好' });
  await world.activate(settlement, [rules, greeting]);
  await world.addRepository(settlement, 1, 'https://git.example.test/shanque/settlement.git', { branch: 'main' });
  await app.desk.refresh();
  return { rules, greeting };
}

/** Nothing of a server gets through whose path `isLost` knows. */
function lose(world, isLost) {
  world.answer = async ({ path }) => {
    if (isLost(path)) throw new Error('no network');
    return null;
  };
}

/** Takes a scope's keys back that were meant for a device, and gives a way to hand them over after all. */
function keepKeys(scope, device) {
  const kept = scope.envelopes;
  scope.envelopes = kept.filter(({ deviceId }) => deviceId !== device.id);
  return () => { scope.envelopes = kept; };
}

/** As on a phone that was just approved: nothing is saved but its keys. */
async function startAnew({ app, who, world }) {
  for (const name of [...app.files.all.keys()]) if (/content/.test(name)) app.files.all.delete(name);
  app.start();
  await app.desk.setInFront(true);
  await app.use(SHANQUE, who);
  await app.desk.choose(SHANQUE.id, world.teamId);
}

/** Starts the app with what is saved, and holds back what the server says of the team until it is let go. */
async function startSlowly({ app, who }) {
  const held = [];
  app.start();
  app.delay = ({ path }) => path === '/api/v1/teams' ? null : new Promise((resolve) => held.push(resolve));
  await app.desk.setInFront(true);
  const asked = app.use(SHANQUE, who);
  await until(() => held.length > 0);
  return async () => {
    app.delay = null;
    for (const go of held) go();
    await asked;
  };
}

test('a project shows its people, its repository and what is in use, and leads to the texts', async () => {
  const team = await teamPage('project', settlementOf);
  const { rules, greeting } = await fill(team);
  const { app, pages, page, settlement, world } = team;
  const text = team.says();
  has(text, '结算服务 支付组 · 你是负责人', '项目成员 2 林晓 负责人 陈默 你 负责人',
    '项目仓库 branch shanque / settlement 主分支 main', '项目生效中的资源 2 sparkles 结算口径说明 技能 · v1',
    'quote 开场白 提示词 · v1', '改成员、仓库和资源，到电脑上操作。');
  hasNot(text, '还没有', '暂停', '密钥', '连不上', '还在补');
  assert.equal(loadingRows(page), 0);
  press(page, '结算口径说明');
  press(page, '开场白');
  const { active } = app.team().content.projects.find(({ id }) => id === settlement.project);
  assert.deepEqual(pages.did, active.map((key) => `open resource ${key}`));
  assert.ok(active[0].includes(rules.id) && active[1].includes(greeting.id));
  assert.equal(world.alarms.length, 0);
});

test('a project with nothing in it says so', async () => {
  const { says } = await teamPage('project', checkoutOf);
  has(says(), '收银台 支付组 · 林晓负责', '项目仓库 还没有登记项目仓库。', '项目生效中的资源 这个项目还没有启用的技能或提示词。');
});

test('a project that was not read whole yet does not say that nothing is there', async () => {
  const team = await teamPage('project', settlementOf);
  await fill(team);
  lose(team.world, (path) => /\/repositories\/|\/activations/.test(path));
  await startAnew(team);
  await until(() => team.app.team().content !== null && team.app.team().connection === 'offline');
  has(team.says(), '结算服务', '项目成员 2', '连不上山雀内网，下面是');
  hasNot(textOn(team.page), '项目仓库', '项目生效中的资源', '还没有');
  assert.equal(loadingRows(team.page), 0);
  // After a start it is asked for again.
  const answer = await startSlowly(team);
  has(team.says(), '结算服务', '项目成员 2', '项目仓库', '项目生效中的资源');
  hasNot(textOn(team.page), '还没有', '连不上');
  assert.equal(loadingRows(team.page), 2);
  // Only what is not here yet has a row that stands for it.
  lose(team.world, (path) => path.includes('/activations'));
  await answer();
  await team.app.desk.refresh();
  has(team.says(), 'shanque / settlement');
  hasNot(textOn(team.page), '项目生效中的资源');
  const next = await startSlowly(team);
  has(team.says(), 'shanque / settlement', '项目生效中的资源');
  assert.equal(loadingRows(team.page), 1);
  team.world.answer = null;
  await next();
  await team.app.desk.refresh();
  has(team.says(), 'shanque / settlement', '项目生效中的资源 2');
  hasNot(textOn(team.page), '连不上');
  assert.equal(loadingRows(team.page), 0);
});

test('a project of which nothing came yet is said to be missing nothing', async () => {
  const team = await teamPage('project', settlementOf);
  lose(team.world, (path) => path.includes(`${team.settlement.project}/chain`));
  await startAnew(team);
  await until(() => team.app.team().content !== null && team.app.team().connection === 'offline');
  has(team.says(), '项目 支付组', '连不上山雀内网，下面是');
  hasNot(textOn(team.page), '项目成员', '项目仓库', '没有负责人', '密钥', '还没有');
  const answer = await startSlowly(team);
  has(team.says(), '项目成员', '项目仓库', '项目生效中的资源');
  assert.equal(loadingRows(team.page), 3);
  team.world.answer = null;
  await answer();
});

/** Changes what a page has of the team, which is as it is on the desk otherwise. */
function showWith(app, page, change) {
  const state = structuredClone(app.desk.state());
  const [team] = state.servers[0].teams;
  change(team, team.content);
  page.teamState = state;
  return textOn(page);
}

test('a project says which of its texts are not here, and that older ones still come', async () => {
  const team = await teamPage('project', settlementOf);
  const { app, page, pages, world } = team;
  const { rules } = await fill(team);
  hasNot(team.says(), '还没有这段正文');
  lose(world, (path) => path.includes(`/resources/${rules.id}/`));
  await startAnew(team);
  await until(() => app.team().content !== null && app.team().connection === 'offline');
  has(team.says(), '项目生效中的资源 2 quote 开场白 提示词 · v1 chevron-right 这台手机上还没有这段正文。');
  hasNot(textOn(page), '结算口径说明');
  pages.language = 'en';
  has(team.says(), 'This text isn’t on this phone yet.');
  pages.language = 'zh-CN';
  const answer = await startSlowly(team);
  has(team.says(), '项目生效中的资源 2 quote 开场白');
  hasNot(textOn(page), '还没有这段正文');
  assert.equal(loadingRows(page), 1);
  world.answer = null;
  await answer();
});

test('a project whose older keys are still to come says so, and which texts wait for them', async () => {
  let isInUse = false;
  const before = async ({ world, settlement, device }) => {
    const rules = await world.write(settlement, { name: '结算口径说明', body: '按自然日结算。' });
    await world.refresh(settlement);
    const [, ...later] = settlement.envelopes.filter(({ deviceId }) => deviceId === device.id);
    settlement.envelopes = later;
    if (isInUse) await world.activate(settlement, [rules]);
  };
  const filling = '较早的内容还在补 你的电脑或同事的设备在线时，会接着补。';
  const nameless = await teamPage('project', settlementOf, { before });
  has(nameless.says(), '项目 支付组 · 你是负责人', '项目成员 2', filling);
  hasNot(textOn(nameless.page), '项目仓库', '项目生效中的资源', '还没有');

  // The list came with the newest key, and the text needs an older one.
  isInUse = true;
  const { app, page, says, settlement } = await teamPage('project', settlementOf, { before });
  has(says(), '项目生效中的资源 1 这台手机上还没有这段正文。', filling);
  hasNot(textOn(page), '结算口径说明', '还没有启用');
  const isListed = (change) => showWith(app, page, change).includes('项目生效中的资源');
  const own = ({ projects }) => projects.find(({ id }) => id === settlement.project);
  assert.deepEqual([
    isListed(() => {}), isListed((team) => { team.connection = 'offline'; }),
    isListed((_, content) => { own(content).keyState = 'waiting'; }),
  ], [true, false, false]);
  const pause = { reason: 'invalid_object', at: app.now, isStillWrong: false };
  hasNot(showWith(app, page, ({ pauses }) => { pauses.set(settlement.project, pause); }), '较早的内容');
  // Nothing is missing here when all that still comes belongs to another project.
  hasNot(showWith(app, page, (_, content) => { own(content).isPartial = false; }), '较早的内容');
});

test('a project whose key has not come says who brings it, and can be asked for again', async () => {
  let handOver;
  const team = await teamPage('project', settlementOf, {
    before: ({ settlement, device }) => { handOver = keepKeys(settlement, device); },
  });
  const { app, world, chenComputer, page } = team;
  has(team.says(), '项目 支付组 · 你是负责人', '这个项目的密钥还没到 打开你已经核准的电脑，它会自动交过来。', '项目成员 2');
  hasNot(textOn(page), '项目仓库', '项目生效中的资源', '还没有');
  // Without a computer of one's own it is up to the others.
  await world.revoke(chenComputer);
  await app.desk.refresh();
  has(team.says(), '这个项目的密钥还没到 项目里任何一位同事的设备在线，就会自动交过来。');
  handOver();
  press(page, '再试一次');
  await until(() => app.team().content.projects.every(({ keyState }) => keyState === 'open'));
  has(team.says(), '结算服务', '还没有登记项目仓库。');
  hasNot(textOn(page), '密钥还没到');
});

test('a key that opens nothing is said to be broken, and asking for it again would not help', async () => {
  const { says, page, world } = await teamPage('project', settlementOf, {
    before: ({ settlement, device }) => {
      const own = settlement.envelopes.find(({ deviceId }) => deviceId === device.id);
      own.envelope = Buffer.alloc(80, 7).toString('base64');
    },
  });
  has(says(), '收到的密钥打不开 更新一次团队密钥就能恢复，不影响同事手上的事。');
  assert.ok(!labels(page).includes('再试一次'), labels(page).join());
  assert.deepEqual(world.alarms.map(([reason]) => reason), ['invalid_envelope']);
});

test('a paused project says so on its page and nowhere else, and can be checked again', async () => {
  const team = await teamPage('project', settlementOf);
  const { app, world, settlement, checkout, page, at } = team;
  await fill(team);
  const bringBack = await world.replaceLast(settlement);
  await app.desk.refresh();
  has(team.says(), '这个项目已暂停以保护安全 项目记录没有通过这台手机的安全校验。存下的内容还能看。', '重新同步', '结算服务',
    'shanque / settlement', '结算口径说明');
  for (const [kind, id] of [['project', checkout.project], ['members'], ['resources']]) {
    hasNot(textOn(at(kind, id)), '已暂停');
  }
  bringBack();
  press(page, '重新同步');
  await until(() => app.team().pauses.size === 0 && !app.team().isChecking);
  hasNot(team.says(), '已暂停', '对不上');

  // The pause of the team is on every page of it.
  await world.replaceLast(world.team);
  await app.desk.refresh();
  for (const [kind, id] of [['project', settlement.project], ['members'], ['resources'], ['devices']]) {
    has(textOn(at(kind, id)), '团队操作已暂停以保护安全');
  }
  // It comes before that of a project.
  const both = showWith(app, page, ({ pauses }) => { pauses.set(settlement.project, pauses.get('')); });
  has(both, '团队操作已暂停以保护安全');
  hasNot(both, '这个项目已暂停');

  // A page that the inbox opened, with the computers in front, is about its team all the same.
  const state = app.desk.state.bind(app.desk);
  app.desk.state = () => ({ ...state(), openTeam: '' });
  const members = at('members');
  press(members, '重新同步');
  await until(() => app.team().pauses.get('')?.isStillWrong && !app.team().isChecking);
  has(textOn(members), '还是对不上', '复制详情');
});

test('somebody who is no longer in a project reads that, and gets back to the team', async () => {
  const { app, world, chen, checkout, pages, page, says } = await teamPage('project', checkoutOf);
  await world.takeOut(checkout, chen);
  await app.desk.refresh();
  has(says(), '你不在这个项目里了', '它的内容已经从这台手机上清掉。');
  hasNot(textOn(page), '收银台', '项目成员');
  assert.deepEqual(labels(page), ['回到支付组']);
  press(page, '回到支付组');
  assert.deepEqual(pages.did, ['open the home']);
});

test('a project in the middle of a change of keys, or without a lead, says what cannot be done', async () => {
  const { app, world, settlement, page, says } = await teamPage('project', settlementOf);
  world.rekeys = [changeOfKeys(settlement.project, app.now - 5 * MINUTE)];
  await app.desk.refresh();
  has(says(), '等待安全更新 现在能看，暂时不能改。通常几分钟就好。', '结算服务');
  hasNot(textOn(page), '没有负责人');
  world.rekeys = [changeOfKeys(settlement.project, app.now - 60 * MINUTE)];
  await app.desk.refresh();
  has(says(), '安全更新等了 1 小时还没做完 打开一台已核准的电脑，放几分钟就会自动完成。');
  const state = structuredClone(app.desk.state());
  for (const { people } of state.servers[0].teams[0].content.projects) for (const one of people) one.isLead = false;
  page.teamState = state;
  has(textOn(page), '结算服务 支付组 refresh', '这个项目现在没有负责人，只能看。团队所有者可以指定一位。');
});

test('the members page has the devices that wait for the user first, and none that others decide on', async () => {
  for (const [name, isManager] of [['lin', true], ['chen', false]]) {
    const { app, world, tang, page, says } = await teamPage('members', undefined, { name });
    hasNot(says(), '等待核准的设备');
    const { requestId } = await askToJoin(world, tang, { invite: 'web' });
    await app.desk.refresh();
    const text = says();
    has(text, '成员与核准 支付组', '团队成员 3', '林晓', '所有者', '陈默', '唐棠 待核准设备',
      '邀请、改角色、停用和移出，到电脑或网页上操作。');
    assert.equal(text.includes('等待核准的设备 1 phone 唐棠的手机 用网页链接加入 · 2 分钟前'), isManager, text);
    if (isManager) {
      assert.equal(labels(page).length, 2);
      assert.equal(labels(page).at(-1), '退出团队');
      const opened = [];
      page.onOpenWaiting = (id) => opened.push(id);
      press(page, '唐棠的手机');
      assert.deepEqual(opened, [requestId]);
    } else {
      assert.deepEqual(labels(page), ['退出团队']);
      hasNot(text, '等待核准的设备', '唐棠的手机', '用网页链接加入');
    }
  }
});

test('members are told apart by their role, their devices and whether they are suspended', async () => {
  const { app, world, chen, tang, says } = await teamPage('members', undefined, { name: 'lin' });
  await world.join(tang, { role: ADMIN });
  await app.desk.refresh();
  has(says(), '唐棠 1 台设备 管理员', '陈默 1 台设备', '林晓 你 · 2 台设备 所有者');
  await world.remove(chen, { reason: 2 });
  await app.desk.refresh();
  has(says(), '陈默 已停用');
});

test('the resources page lists what was published and not taken back', async () => {
  const team = await teamPage('resources');
  const { app, world, page, pages, says } = team;
  has(says(), '团队资源 支付组', '这里还没有发布过资源。');
  const { greeting } = await fill(team);
  has(says(), 'sparkles 结算口径说明 技能 · v1 · 项目专用', 'quote 开场白 提示词 · v1 · 团队通用');
  hasNot(textOn(page), '还没有发布');
  press(page, '开场白');
  assert.match(pages.did[0], new RegExp(`^open resource .*${greeting.id}`));
  await world.withdraw(world.team, [greeting]);
  await app.desk.refresh();
  hasNot(says(), '开场白');
});

test('resources that cannot be read yet are not said to be none', async () => {
  let handOver;
  const team = await teamPage('resources', undefined, {
    before: ({ world, device }) => { handOver = keepKeys(world.team, device); },
  });
  const { app, page, says } = team;
  has(says(), '正在等密钥 打开你已经核准的电脑，它会自动交过来。');
  hasNot(textOn(page), '还没有发布');
  handOver();
  press(page, '再试一次');
  await until(() => app.team().content.keyState === 'open');
  has(says(), '这里还没有发布过资源。');
  hasNot(textOn(page), '密钥');

  const lost = await teamPage('resources', undefined, { before: ({ world }) => lose(world, (path) => path.endsWith('/resources')) });
  hasNot(lost.says(), '还没有发布');
  has(textOn(lost.page), '连不上山雀内网');
  assert.equal(loadingRows(lost.page), 0);
  const answer = await startSlowly(lost);
  hasNot(lost.says(), '还没有发布', '连不上');
  assert.equal(loadingRows(lost.page), 1);
  lost.world.answer = null;
  await answer();
  // Whether it is the team's own that still come, or those of one project.
  for (const [isTeams, isProjects] of [[false, false], [true, false], [false, true]]) {
    showWith(lost.app, lost.page, (one, content) => {
      one.connection = 'waiting';
      content.isPartial = isTeams;
      content.projects[1].isPartial = isProjects;
    });
    assert.equal(loadingRows(lost.page), isTeams || isProjects ? 1 : 0);
  }
});

test('a skill is there to read and to copy, also in its next version, until it is taken away', async () => {
  const team = await teamPage('members');
  const { app, world, settlement, pages, at } = team;
  const { rules } = await fill(team);
  const { key } = app.team().content.resources.find(({ id }) => id === rules.id);
  const page = at('resource', key);
  has(textOn(page), '结算口径说明 技能 · v1 · 项目专用', '版本说明 改了节假日 内容', '按自然日结算。\n节假日顺延。');
  press(page, '复制');
  assert.deepEqual(pages.did, ['copy 按自然日结算。\n节假日顺延。']);
  assert.ok(all(page, 'Text').filter(({ copyOption }) => copyOption).length >= 2);
  has(textOn(page), '已复制');
  pages.pass(1999);
  has(textOn(page), '已复制');
  pages.pass(1);
  hasNot(textOn(page), '已复制');
  has(textOn(page), '复制');
  for (const change of [
    (_, content) => { content.resources.find((one) => one.key === key).isWithdrawn = true; },
    (_, content) => { content.resources.find((one) => one.key === key).body = ''; },
    ({ pauses }) => pauses.set('', { reason: 'invalid_object', at: app.now, isStillWrong: false }),
    ({ pauses }) => pauses.set(settlement.project, { reason: 'invalid_object', at: app.now, isStillWrong: true }),
  ]) {
    hasNot(showWith(app, page, change), '复制');
    page.copyText();
    assert.equal(pages.did.length, 1);
  }
  look(pages, page);
  const shared = app.team().content.resources.find((one) => one.projectId === '');
  const fromProject = at('resource', shared.key);
  fromProject.sourceProject = settlement.project;
  has(textOn(fromProject), '复制');
  hasNot(showWith(app, fromProject, ({ pauses }) => {
    pauses.set(settlement.project, { reason: 'invalid_object', at: app.now, isStillWrong: true });
  }), '复制');
  await world.write(settlement, { id: rules.id, kind: SKILL, name: '结算口径说明', body: '按工作日结算。' });
  await world.activate(settlement, []);
  await app.desk.refresh();
  has(look(pages, page), '技能 · v2', '按工作日结算。');
  hasNot(textOn(page), '改了节假日', '版本说明', '内容');
  await world.takeOut(settlement, team.chen);
  pages.did = [];
  await app.desk.refresh();
  look(pages, page);
  assert.deepEqual(pages.did, ['back']);
});

test('the devices page shows this phone, its fingerprint and the other devices with theirs', async () => {
  const { app, world, chenComputer, device, page, says } = await teamPage('devices');
  const { devices } = app.team().content;
  const [own, computer] = [device, chenComputer].map(({ id }) => devices.find((one) => one.id === id).fingerprint);
  const whole = (fingerprint) => fingerprint.split(' ').reduce((text, part, i) => text + (i === 3 ? '\n' : ' ') + part);
  has(says(), '设备与安全 支付组', '这台手机 phone 这台手机 12 月', '核准 已核准设备', `设备指纹 ${own}`, '所有设备的密钥都是最新的。',
    '我的其他设备 1 computer 电脑', '恢复码和转让所有者，到电脑上操作。');
  hasNot(textOn(page), whole(own), whole(computer), '没有别的设备', '注销', '看过的提醒');
  press(page, '设备指纹');
  has(textOn(page), whole(own), '由你核准');
  press(page, '电脑');
  has(textOn(page), whole(computer), '由林晓核准', `设备指纹 ${own}`);
  hasNot(textOn(page), whole(own));
  press(page, '电脑');
  hasNot(textOn(page), whole(computer));
  await world.revoke(chenComputer);
  await app.desk.refresh();
  has(says(), '没有别的设备 再核准一台，丢了手机也不怕回不来。');
});

test('the devices page says that the keys are up to date only when they are', async () => {
  let handOver;
  const { app, says, world } = await teamPage('devices', undefined, {
    before: ({ world, device }) => { handOver = keepKeys(world.team, device); },
  });
  has(says(), '正在等密钥');
  hasNot(says(), '最新的');
  handOver();
  await app.desk.refresh();
  has(says(), '所有设备的密钥都是最新的。');
  world.rekeys = [changeOfKeys(null, app.now)];
  await app.desk.refresh();
  has(says(), '等待安全更新');
  hasNot(says(), '最新的');
});

test('without the server the pages keep what was saved, and pulling down ends', async () => {
  const team = await teamPage('project', settlementOf);
  const { app, page, says, at } = team;
  await fill(team);
  app.broken = () => new AccountError('network');
  page.refreshing = true;
  await page.refresh();
  has(says(), `连不上山雀内网，下面是 ${teamTime(app.now)} 存下来的内容。`, '结算口径说明', 'shanque / settlement', '陈默');
  assert.equal(page.refreshing, false);
  for (const [kind, part] of [['members', '陈默 你 · 2 台设备'], ['resources', '开场白'], ['devices', '已核准设备']]) {
    has(textOn(at(kind)), '连不上山雀内网', part);
  }
});

test('a long list grows as it is scrolled, and the last line waits for its end', async () => {
  const { app, page } = await teamPage('members');
  const state = structuredClone(app.desk.state());
  const { content } = state.servers[0].teams[0];
  const [first] = content.people;
  content.people = Array.from({ length: 130 }, (_, i) => ({ ...first, accountId: `a${i}`, role: 'member' }));
  content.names = Object.fromEntries(content.people.map(({ accountId }, i) => [accountId, `成员${i + 1}号`]));
  const shows = () => {
    page.teamState = state;
    return (textOn(page).match(/成员\d+号/g) ?? []).length;
  };
  assert.deepEqual([shows(), textOn(page).includes('邀请、改角色'), textOn(page).includes('团队成员 130')], [60, false, true]);
  const reachEnd = () => all(page, 'Scroll')[0].onScrollEdge[0]('Edge.Bottom');
  reachEnd();
  assert.deepEqual([shows(), textOn(page).includes('邀请、改角色')], [120, false]);
  for (let i = 0; i < 3; i++) reachEnd();
  assert.deepEqual([shows(), textOn(page).includes('邀请、改角色')], [130, true]);
  // The end was reached often enough for many more, and those are still shown in steps.
  content.people = Array.from({ length: 400 }, (_, i) => ({ ...first, accountId: `b${i}`, role: 'member' }));
  content.names = Object.fromEntries(content.people.map(({ accountId }, i) => [accountId, `成员${i + 1}号`]));
  assert.equal(shows(), 190);
});

test('what was read before comes after a long list of devices, with its heading', async () => {
  const { app, page, lin, chen } = await teamPage('devices');
  const shows = () => showWith(app, page, (_, content) => {
    const [first] = content.devices;
    content.devices = Array.from({ length: 80 }, (_, i) => ({ ...first, id: `d${i}`, kind: 'computer' }));
    content.notices = [{ id: 'n', kind: 'devices-replaced', accountId: lin.id, fromId: chen.id, isNew: false }];
  });
  hasNot(shows(), '看过的提醒', '全部设备已更换', '恢复码和转让所有者');
  all(page, 'Scroll')[0].onScrollEdge[0]('Edge.Bottom');
  has(shows(), '看过的提醒 shield 林晓的全部设备已更换', '恢复码和转让所有者');
});

test('a page may be about any team on the server in use that this phone may look into', async () => {
  const { app, world, chen, pages } = await openTeam(OFFICIAL);
  const { teamId } = world;
  const page = pages.open('TeamPage', { kind: 'members', teamId });
  const opens = (id = teamId) => teamForPage(app.desk.state(), id) !== null;
  assert.deepEqual([opens(), opens('another'), opens(''), teamForPage(null, teamId)], [true, false, false, null]);
  has(look(pages, page), '陈默', '支付组');
  const opensWith = (changes, onServer = {}) => {
    const state = structuredClone(app.desk.state());
    Object.assign(state.servers[0], onServer);
    Object.assign(state.servers[0].teams[0], changes);
    return teamForPage(state, teamId) !== null;
  };
  assert.deepEqual([opensWith({}), opensWith({ approval: 'none' }), opensWith({ content: null }),
    opensWith({}, { isInUse: false })], [true, false, false, false]);
  // The inbox leads to a page while the computers show.
  await app.desk.choose(OFFICIAL.id, '');
  assert.equal(opens(), true);
  has(look(pages, page), '陈默', '支付组');
  await world.remove(chen);
  await app.desk.refresh();
  assert.equal(opens(), false);
  hasNot(look(pages, page), '陈默', '支付组');
});
