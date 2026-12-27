// The overview with teams: the devices that wait to be let into one, and what became of them.

import test from 'node:test';
import assert from 'node:assert/strict';
import { botWorkAskedInChats } from '../main/ets/state/RequestStore.ts';
import { batchIdentity } from '../main/ets/yuyu/parity/YuyuNeedModel.ts';
import * as serverCopy from '../main/ets/yuyu/YuyuServerCopy.ts';
import { yuyuUiCopy } from '../main/ets/yuyu/YuyuUiCopy.ts';
import { CLEAN, PUSH, QUESTION, run, SHIP, waiting } from '../../../yuyu_kit/src/test/asking-store.mjs';
import { all } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { until } from '../../../yuyu_kit/src/test/team-app.mjs';
import { askToJoin, COMPUTER, PHONE } from '../../../yuyu_kit/src/test/team-world.mjs';
import { has, hasNot, labels, look, openTeam, press } from './team-pages.mjs';

const MINUTE = 60_000;
const [THEIRS, OWN] = ['核准唐棠的手机', '核准你的新电脑'];

/**
 * The overview of 林晓, who owns 支付组. A phone of 唐棠 waits to get in, and so does a new computer of 林晓. On the
 * user's Mac a session asks a question and two ask to run a command, unless `isAsking` is false.
 */
async function overview({ isAsking = true, before = () => {}, ...props } = {}) {
  const team = await openTeam(undefined, 'lin');
  const { app, world, lin, tang, pages } = team;
  const own = await askToJoin(world, lin, { kind: COMPUTER });
  own.expiresAt = new Date(Date.parse(own.expiresAt) - 8 * MINUTE).toISOString();
  const theirs = await askToJoin(world, tang, { invite: 'web' });
  await app.desk.refresh();
  const store = Object.assign(waiting(), {
    reduceMotion: true, doneAgentInboxItems: () => [], overviewResolvedRecords: [], botById() {},
  });
  if (!isAsking) store.globalNeedItems = () => [];
  pages.store = store;
  const seen = { menu: [], panorama: null };
  Object.assign(pages.parts, serverCopy, {
    batchIdentity, yuyuUiCopy, botWorkAskedInChats, showsAskedAccess: () => false, stringsFor: () => ({}),
    setTimeout: (fn) => { fn(); return 1; }, clearTimeout: () => {},
    wrapBuilder: (build) => build,
    ComponentContent: class { constructor(_, __, { items }) { seen.menu = items; } },
    OverviewPanoramaView: (given) => { seen.panorama = given; },
  });
  await before({ ...team, store });
  for (const path of [
    'theme/OverviewStrings.ets', 'theme/RequestStrings.ets', 'theme/WorkflowStrings.ets', 'components/RequestCopy.ets',
    'components/RequestCardParts.ets', 'components/OverviewReviewTypes.ets', 'components/TeamOverviewParts.ets',
    'components/OverviewResolvedView.ets', 'pages/OverviewPage.ets',
  ]) pages.load(path);
  const page = pages.open('OverviewPage', {
    onOpenTeam: (...args) => pages.did.push(['open', ...args].join(' ')),
    onOpenWaiting: (...args) => pages.did.push(['let in', ...args].join(' ')), ...props,
  });
  return {
    ...team, own, theirs, store, seen, page, says: () => look(pages, page).replace(/\s+/g, ' '),
    /** Picks from the menu in the title bar. */
    choose(name) {
      page.openMoreMenu();
      seen.menu.find(({ value }) => value.endsWith(name)).action();
    },
  };
}

const inOrder = (text, ...parts) => {
  has(text, ...parts);
  assert.deepEqual(parts.toSorted((a, b) => text.indexOf(a) - text.indexOf(b)), parts);
};

test('devices that wait stand over everything else, and count with it', async () => {
  const { page, seen, says, world, pages, own, theirs } = await overview();
  const text = says();
  has(text, '5 项待评审', '待评审 5 全景 已处理', '全部 5 团队 2 授权 2 方案与计划 1');
  inOrder(text, '团队 2 phone 设备 2 分钟 核准唐棠的手机 支付组 · 核对 3 组数字 chevron-right',
    'computer 设备 10 分钟 核准你的新电脑 支付组 · 扫码 chevron-right', '阻塞待批 3', QUESTION, PUSH, CLEAN);
  // Only somebody else's device has a face.
  assert.equal(all(page, 'AccountAvatar').length, 1);
  press(page, THEIRS);
  press(page, OWN);
  assert.deepEqual(pages.did, [theirs, own].map(({ requestId }) => `let in ${world.teamId} ${requestId}`));
  // They are counted with what holds somebody up.
  press(page, '全景');
  says();
  assert.deepEqual(seen.panorama.reviewCounts, { blocking: 5, delivery: 0, failure: 0, total: 5 });
});

test('the filter has teams of their own, which the others leave out', async () => {
  const { app, page, says, store, world } = await overview();
  says();
  store.ask('Ship', 'r4', 4, run(SHIP));
  press(page, '团队 2');
  has(says(), '全部 6 团队 2 授权 3 方案与计划 1', THEIRS, OWN);
  hasNot(says(), PUSH, QUESTION, '阻塞待批');
  press(page, '授权 3');
  has(says(), PUSH, SHIP);
  hasNot(says(), THEIRS, OWN, QUESTION);
  press(page, '团队 2');
  world.requests.length = 0;
  await app.desk.refresh();
  has(says(), '全部 4 团队 0 授权 3', '当前筛选下没有待评审项');
  hasNot(says(), PUSH, '待评审已清空');
});

test('with nothing else to do the devices are listed all the same, and once they are gone all is done', async () => {
  const { app, page, says, seen, world } = await overview({ isAsking: false });
  has(says(), '2 项待评审', '待评审 2 全景', '团队 2', THEIRS, OWN);
  hasNot(says(), '待评审已清空', '全部 2', '阻塞待批');
  world.requests.length = 0;
  await app.desk.refresh();
  has(says(), '待评审已清空');
  hasNot(says(), '团队', '支付组');
  press(page, '全景');
  says();
  assert.deepEqual(seen.panorama.reviewCounts, { blocking: 0, delivery: 0, failure: 0, total: 0 });
});

test('a batch of commands has no devices in it', async () => {
  const { page, says, choose, pages } = await overview({
    before: ({ store }) => { store.ask('Look', 'r5', 5, run('ls')); },
  });
  says();
  choose('批量选安全授权');
  has(says(), '已选 1 项', `${THEIRS} 支付组 · 核对 3 组数字 需单独处理`);
  assert.ok(!labels(page).some((label) => label.includes('支付组')), labels(page).join());
  press(page, '取消');
  press(page, THEIRS);
  assert.equal(pages.did.length, 1);
});

test('beside the open item a device does not take its place', async () => {
  const { page, says, pages, world, own } = await overview({ isWide: true });
  says();
  const { selectedKey } = page;
  press(page, OWN);
  assert.deepEqual([page.selectedKey, pages.did], [selectedKey, [`let in ${world.teamId} ${own.requestId}`]]);
});

test('where only devices wait, nothing beside them says that all is done', async () => {
  const { app, page, says, store, world } = await overview({ isWide: true, isAsking: false });
  const isBeside = () => {
    says();
    return all(page, 'OverviewDetailPage').length === 1;
  };
  has(says(), THEIRS, OWN);
  assert.equal(isBeside(), false);
  world.requests.length = 0;
  await app.desk.refresh();
  assert.equal(isBeside(), true);
  store.globalNeedItems = waiting().globalNeedItems;
  assert.equal(isBeside(), true);
});

test('to look again asks the server about the teams as well', async () => {
  const { choose, world, says } = await overview();
  has(says(), THEIRS, OWN);
  world.requests.length = 0;
  choose('刷新态势');
  await until(() => says().includes('3 项待评审'));
  hasNot(says(), THEIRS, OWN);
});

test('what became of a device is with what else was done that day', async () => {
  const { app, page, says, world, tang, own, theirs, lin, store, pages } = await overview();
  store.overviewResolvedRecords = [{
    key: 'r9', hostId: 'mac', hostName: 'Mac', title: SHIP, answerLabel: '已允许', declined: false, at: app.now + 90_000,
    projectName: 'repo',
  }];
  world.now = app.now / 1000 + 60;
  await world.join(tang, { kind: PHONE, request: theirs.requestId });
  world.now += 60;
  await world.addDevice(lin, world.computer, { kind: COMPUTER, request: own.requestId });
  app.now += 3 * MINUTE;
  await app.desk.refresh();
  hasNot(says(), THEIRS, OWN, '团队');
  press(page, '已处理');
  const text = says();
  has(text, '3 条拍板留痕');
  inOrder(text, '今天', 'computer 核准了你的新电脑', `layers ${SHIP}`, 'phone 核准了唐棠的手机');
  assert.match(text, /核准了唐棠的手机 \d\d:\d\d 支付组 chevron-right/);
  press(page, '核准了唐棠的手机');
  assert.deepEqual(pages.did, [`open ${world.teamId}`]);
});

test('with teams switched off the overview is as before', async () => {
  const { page, says, seen, choose } = await overview({
    before: ({ pages }) => {
      pages.app = null;
      pages.parts.teamDesk = () => null;
    },
  });
  has(says(), '3 项待评审', '待评审 3 全景 已处理', '阻塞待批 3');
  hasNot(says(), '全部', '团队', '设备');
  choose('刷新态势');
  press(page, '已处理');
  has(says(), '还没有已处理的条目');
  press(page, '全景');
  says();
  assert.deepEqual(seen.panorama.reviewCounts, { blocking: 3, delivery: 0, failure: 0, total: 3 });
});
