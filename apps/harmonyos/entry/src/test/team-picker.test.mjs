// The switcher between the user's own computers and the teams of every server, and the capsule that opens it.

import test from 'node:test';
import assert from 'node:assert/strict';
import { all, controls, offered, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { OFFICIAL, SHANQUE } from '../../../yuyu_kit/src/test/team-app.mjs';
import { has, hasNot, look, openTeam, press } from './team-pages.mjs';

/** 支付组 on 山雀内网, which is in use, and 读书会 on the official service, the way the desk tells of them. */
async function twoTeams() {
  const { app, world, pages } = await openTeam();
  const told = app.desk.state();
  const shanque = told.servers.find(({ serverId }) => serverId === SHANQUE.id);
  const books = { ...shanque.teams[0], teamId: 'books', name: '读书会' };
  const official = { serverId: OFFICIAL.id, isInUse: false, accountId: shanque.accountId, teams: [books] };
  let state = { ...told, servers: [official, shanque] };
  pages.app = { desk: { state: () => state }, now: app.now };
  return {
    pages, payments: world.teamId,
    /** Has the official service in use, with that team open or none. */
    useOfficial(openId) {
      pages.instance = pages.official;
      state = {
        ...state, openTeam: openId, servers: state.servers.map((server) => ({ ...server, isInUse: server === official })),
      };
    },
  };
}

const openSheet = (pages, props = {}) => pages.open('ComputerPickerSheet', {
  onDismiss: () => pages.did.push('dismiss'), onPickHost: (id) => pages.did.push(`pick ${id}`),
  onOpenVerifyCert: (origin) => pages.did.push(`check ${origin}`), ...props,
});

const said = (text) => text.replace(/\s+/g, ' ');

/** The rows that lead somewhere, by the words on them. The sheet itself takes taps as well, and has its close button. */
const taps = (page) => controls(page).filter(({ label }) => /^(?!.*\bclose\b).* /.test(label));
const rows = (page) => taps(page).map(({ label }) => label.replace(/^(layers|users|plus|settings|shield-check|alert) /, ''));
const tap = (page, words) => taps(page).find(({ label }) => label.includes(words)).press();
/** The rows with a check, by how they begin. */
const checked = (page) => rows(page).filter((label) => label.endsWith(' check')).map((label) => label.slice(0, 3));

test('the switcher has the computers and the teams of every server, each under its heading', async () => {
  const { pages, useOfficial } = await twoTeams();
  useOfficial('');
  const page = openSheet(pages);
  assert.deepEqual(rows(page), [
    '全部电脑 1/2 台在线 check', '陈默的 MacBook Pro 局域网', 'Mac mini 离线', '读书会 官方服务 · 2 个项目',
    '支付组 山雀内网 · 要重新登录', '添加公司服务器…', '添加电脑', '管理电脑',
  ]);
  assert.match(textOn(page), /^电脑和团队 plus close 电脑 .* 团队 .*读书会.*支付组.*添加公司服务器…/);
  pages.language = 'en';
  const english = textOn(openSheet(pages));
  assert.match(english, /^Computers & teams plus close Computers .* Teams .*读书会 Official service · 2 projects.* Add company server…/);
});

test('a company server without teams stands for itself, and none stands for the official service', async () => {
  const { pages } = await twoTeams();
  const page = openSheet(pages);
  const say = (answer) => {
    pages.app = { desk: { state: () => ({ servers: [], openTeam: '', answer }) }, now: 0 };
    look(pages, page);
    return rows(page).slice(1);
  };
  // What a server says of its teams changes under the same row.
  assert.deepEqual(['waiting', 'told', 'failed'].map(say), [
    ['山雀内网 正在连接… check', '添加公司服务器…'], ['山雀内网 公司服务器 · 还没有团队 check', '添加公司服务器…'],
    ['山雀内网 连不上 check', '添加公司服务器…'],
  ]);
});

test('computers have no heading where there are none and nobody may go back to them', async () => {
  const { pages } = await twoTeams();
  const page = openSheet(pages);
  Object.assign(pages.store, { hosts: [], personalHosts: [] });
  has(look(pages, page), '电脑和团队 close 电脑 layers 回到我的电脑');
  pages.instance = { ...pages.company, personalAllowed: false };
  has(look(pages, page), '电脑和团队 close 团队');
});

test('a tap on a team opens it on its server', async () => {
  const { pages, payments } = await twoTeams();
  const page = openSheet(pages);
  tap(page, '读书会');
  tap(page, '支付组');
  assert.deepEqual(pages.did, ['open the team official books', 'dismiss', `open the team shanque ${payments}`, 'dismiss']);
});

test('the team picker keeps its page when a cached company team becomes restricted', async () => {
  const { pages, useOfficial } = await twoTeams();
  useOfficial('');
  let restricted = false;
  pages.parts.instanceStore.canSelectInstance = id => id !== SHANQUE.id || !restricted;
  pages.store.showToast = message => pages.did.push(message);
  const page = openSheet(pages, { onPickTeam: () => pages.did.push('clear') });
  const stale = taps(page).find(row => row.label.includes('支付组'));
  assert.ok(stale);
  restricted = true;
  stale.press();
  assert.deepEqual(pages.did, ['这台设备由公司管理，只能用公司的服务器。']);
  hasNot(textOn(page), '支付组', '山雀内网');
  has(textOn(page), '读书会');
});

test('the team picker keeps the sheet and its underlying page if the switch itself fails', async () => {
  const { pages, useOfficial } = await twoTeams();
  useOfficial('');
  pages.parts.openTeam = () => 'managed_locked';
  pages.load('components/ComputerPicker.ets');
  pages.store.showToast = message => pages.did.push(message);
  const page = openSheet(pages, { onPickTeam: () => pages.did.push('clear') });
  tap(page, '支付组');
  assert.deepEqual(pages.did, ['这台设备由公司管理，只能用公司的服务器。']);
});

test('a team on a server whose certificate changed leads to checking that', async () => {
  const { pages } = await twoTeams();
  pages.instance = { ...pages.company, certAlert: { recordId: 'shanque' } };
  const page = openSheet(pages);
  has(textOn(page), '支付组 山雀内网 · 证书变了，要重新核对', '读书会 官方服务 · 2 个项目');
  tap(page, '支付组');
  assert.deepEqual(pages.did, ['dismiss', 'check https://yuyu.shanque.example']);
});

test('only what is on the screen is checked', async () => {
  const { pages, useOfficial } = await twoTeams();
  const page = openSheet(pages);
  assert.deepEqual(checked(page), ['支付组']);
  useOfficial('books');
  for (const picked of [null, 'macbook']) {
    pages.store.selectedHostId = picked;
    look(pages, page);
    assert.deepEqual(checked(page), ['读书会']);
  }
  useOfficial('');
  look(pages, page);
  assert.deepEqual(checked(page), ['陈默的']);
});

test('a team that needs something has a dot after its name', async () => {
  const { pages, useOfficial } = await twoTeams();
  const page = openSheet(pages);
  const dots = () => all(page, 'Circle').map(({ fill }) => fill[0]);
  assert.deepEqual(dots(), []);
  const { teams } = pages.app.desk.state().servers[0];
  teams[0] = { ...teams[0], approval: 'none' };
  look(pages, page);
  assert.deepEqual(dots(), ['attDot']);
  has(textOn(page), '读书会 官方服务 · 这台手机还没核准');
  useOfficial('');
  teams[0] = { ...teams[0], pauses: new Map([['', { reason: 'fork_detected', at: 1, isStillWrong: false }]]) };
  look(pages, page);
  assert.deepEqual(dots(), ['danger']);
});

test('on a company server the way back leaves the team that was open on the official service', async () => {
  const { pages } = await twoTeams();
  Object.assign(pages.store, { hosts: [], personalHosts: pages.store.hosts });
  const page = openSheet(pages);
  has(textOn(page), '陈默的 MacBook Pro 切回去就能用');
  tap(page, 'Mac mini');
  assert.deepEqual(pages.did.splice(0), ['back to my computers', 'pick mini', 'dismiss']);
  assert.equal(pages.store.pendingOfficialHostId, 'mini');
  pages.store.personalHosts = [];
  tap(page, '回到我的电脑');
  assert.deepEqual(pages.did.splice(0), ['back to my computers', 'pick null', 'dismiss']);
  // The company may rule that out in the meantime.
  pages.parts.backToMyComputers = () => false;
  pages.load('components/ComputerPicker.ets');
  tap(openSheet(pages), '回到我的电脑');
  assert.deepEqual(pages.did, ['dismiss']);
});

test('the capsule says which team is open and on which server', async () => {
  const { pages, useOfficial } = await twoTeams();
  const capsule = pages.open('ComputerScopeCapsule');
  const says = () => said(look(pages, capsule));
  assert.equal(says(), 'users 支付组 山雀内网 chevron-down');
  pages.instance = { ...pages.company, certAlert: { recordId: 'shanque' } };
  assert.equal(says(), 'alert 支付组 山雀内网 chevron-down');
  useOfficial('books');
  assert.equal(says(), 'users 读书会 官方服务 chevron-down');
  useOfficial('');
  assert.equal(says(), 'layers 全部 chevron-down');
  // The teams still tell of the server that was just left.
  const left = await twoTeams();
  left.pages.instance = left.pages.official;
  assert.equal(textOn(left.pages.open('ComputerScopeCapsule')), 'layers 全部 chevron-down');
});

test('a long press on the capsule leads back to the computers, none of which is checked in a team', async () => {
  const { pages, useOfficial } = await twoTeams();
  const capsule = pages.open('ComputerScopeCapsule', { onPickHost: (id) => pages.did.push(`pick ${id}`) });
  assert.deepEqual(offered(capsule).map(({ label }) => label), ['回到我的电脑', '服务器']);
  offered(capsule)[0].press();
  assert.deepEqual(pages.did.splice(0), ['back to my computers']);
  useOfficial('books');
  for (const picked of [null, 'macbook']) {
    pages.store.selectedHostId = picked;
    look(pages, capsule);
    assert.deepEqual(offered(capsule).slice(0, 3).map(({ label, note }) => [label, note]),
      [['全部', ''], ['陈默的 MacBook Pro', '局域网'], ['Mac mini', '离线']]);
  }
  offered(capsule)[1].press();
  assert.deepEqual(pages.did, ['pick macbook']);
  useOfficial('');
  look(pages, capsule);
  assert.deepEqual(offered(capsule).slice(0, 2).map(({ note }) => note), ['', '✓']);
});

test('in a team the bar has the inbox and neither search nor a new session', async () => {
  const { pages, useOfficial } = await twoTeams();
  const bar = (isInTeam) => pages.open('TabTopBar', { currentTab: 0, isInTeam });
  assert.equal(said(textOn(bar(true))), 'user users 支付组 山雀内网 chevron-down overview');
  const page = bar(true);
  all(page, 'Row').find(({ onAreaChange }) => onAreaChange).onAreaChange[0]({}, { width: 320 });
  const [name] = all(page, 'Text').filter(({ constraintSize }) => constraintSize);
  // The face, the button and the space around them take 126, and what is around the name in the capsule takes 58.
  assert.equal(name.constraintSize[0].maxWidth, 320 - 126 - 58);
  useOfficial('');
  assert.equal(said(textOn(bar(false))), 'user layers 全部 chevron-down overview search');
});

test('the list of servers says how many teams each has, and none only once a server said so', async () => {
  const { pages, useOfficial } = await twoTeams();
  const page = pages.open('InstanceServerPage');
  const line = (answer, count, isEnglish = false) => {
    const { servers } = pages.app.desk.state();
    const [{ teams: [team] }] = servers;
    const other = { ...servers[1], teams: Array(count).fill(team) };
    pages.language = isEnglish ? 'en' : 'zh-CN';
    pages.app = { ...pages.app, desk: { state: () => ({ servers: [servers[0], other], openTeam: '', answer }) } };
    return /山雀内网 (.*?) (?:check )?shield/.exec(look(pages, page))[1];
  };
  assert.deepEqual([line('told', 1), line('told', 2)], ['公司服务器 · 1 个团队', '公司服务器 · 2 个团队']);
  assert.deepEqual([line('told', 1, true), line('told', 2, true)], ['Company server · 1 team', 'Company server · 2 teams']);
  // What is saved is there without the server too.
  assert.equal(line('failed', 1), '公司服务器 · 1 个团队');
  assert.deepEqual(['waiting', 'failed', 'told'].map((answer) => line(answer, 0)),
    ['正在连接…', '连不上', '公司服务器 · 还没有团队']);
  pages.account = { ...pages.account, status: 'signedOut', reading: null };
  assert.equal(line('waiting', 1), '公司服务器 · 没登录');
  useOfficial('');
  assert.deepEqual([line('told', 2), line('told', 0)], ['公司服务器 · 2 个团队', '公司服务器 · 没登录']);
});

test('nothing can be tapped in the list of servers while one of them is removed', async () => {
  const { pages } = await twoTeams();
  const page = pages.open('InstanceServerPage');
  const isFree = () => all(page, 'Column').find(({ enabled }) => enabled).enabled[0];
  const look2 = () => [textOn(page).includes('移除这台服务器…'), all(page, 'TurnDots').length, isFree()];
  assert.deepEqual(look2(), [true, 0, true]);
  pages.instance = { ...pages.instance, leavingId: 'shanque' };
  look(pages, page);
  assert.deepEqual(look2(), [false, 1, false]);
});

test('the official service in the list of servers stands for the computers there', async () => {
  const { pages } = await twoTeams();
  const page = pages.open('InstanceServerPage', { onSwitched: () => pages.did.push('switched') });
  press(page, '你自己的电脑和会话');
  assert.deepEqual(pages.did, ['show the computers', 'switch to official', 'switched']);
});

test('with teams switched off the switcher and the capsule are as before', async () => {
  const { pages } = await twoTeams();
  pages.instance = pages.official;
  pages.parts.TEAM_INSTANCES = false;
  pages.load('components/ComputerPicker.ets');
  const page = openSheet(pages);
  assert.equal(textOn(page), [
    '电脑 plus close layers 全部电脑 1/2 台在线 check 陈默的 MacBook Pro 局域网 settings Mac mini 离线 settings',
    '会话、Bot、作品与用量都会按所选电脑筛选。 长按拖动可调整顺序 plus 添加电脑 settings 管理电脑',
  ].join(' '));
  assert.deepEqual(all(page, 'List')[0].constraintSize, [{ maxHeight: 360 }]);
  const tiles = all(page, 'Stack').filter(({ width }) => width?.[0] === 38);
  assert.deepEqual(tiles.map(({ backgroundColor }) => backgroundColor[0]), ['subtle', 'subtle', 'subtle']);
  assert.equal(textOn(pages.open('ComputerScopeCapsule')), 'layers 全部 chevron-down');
});

test('the server removal dialog explains the scope and recovery in both languages', async () => {
  for (const [language, remove, scope, recovery] of [
    ['zh-CN', '移除这台服务器…', /当前服务器.*所有团队.*注销/, /重新加入.*团队恢复码/],
    ['en', 'Remove this server…', /current server.*revoked from every team on that server/, /recovery code to rejoin/],
  ]) {
    const { pages } = await twoTeams();
    pages.language = language;
    const removed = [];
    pages.parts.instanceStore.removeCompanyServer = async (id) => { removed.push(id); return true; };
    let dialog;
    const page = pages.open('InstanceServerPage', {
      getUIContext: () => ({ showAlertDialog: (options) => { dialog = options; } }),
    });
    press(page, remove);
    assert.match(dialog.message, scope, language);
    assert.match(dialog.message, recovery, language);
    assert.deepEqual(removed, []);
    dialog.primaryButton.action();
    assert.deepEqual(removed, []);
    press(page, remove);
    dialog.secondaryButton.action();
    assert.deepEqual(removed, [SHANQUE.id]);
  }
});

test('the picker cannot open a team after the account or lock changes during the server check', async () => {
  for (const change of [
    parts => { parts.accountSession.sessionGeneration++; },
    parts => { parts.securityLock.lockCount++; },
  ]) {
    const { pages } = await twoTeams();
    const sheet = openSheet(pages, { onPickTeam: () => assert.fail('cleared the current page') });
    const row = taps(sheet).find(row => row.label.includes('读书会'));
    pages.parts.instanceStore.canSelectInstance = () => { change(pages.parts); return true; };
    row.press();
    assert.deepEqual(pages.did, []);
  }
});
