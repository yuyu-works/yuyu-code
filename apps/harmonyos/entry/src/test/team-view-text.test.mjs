// What pages say about a team for each state it can be in, in both languages.

import test from 'node:test';
import assert from 'node:assert/strict';
import { teamStepText } from '../main/ets/yuyu/YuyuTeamStepText.ts';
import {
  areTeamKeysFresh, isTeamStopped, isTeamStillComing, teamActiveRows, teamCards, teamCount, teamDay, teamDeviceRows,
  teamHandledRows, teamLines, teamNamesLater, teamOverviewRows, teamPauseCard, teamPauseDetails, teamPersonRows, teamPickerRows,
  teamProjectLines, teamProjectPersonRows, teamProjectRows, teamProjectSubtitle, teamRepositoryName, teamResourceLines,
  teamResourceRows, teamResourcesText, teamRowDot, teamRowLine, teamSentence, teamServerLook, teamSpokenDigits,
  teamTitle, teamWaitingRows, yuyuTeamCopy,
} from '../main/ets/yuyu/YuyuTeamViewText.ts';

const ZH = 'zh-CN';
const EN = 'en';
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
/** Wednesday, 9:41 by the clock of the phone. */
const NOW = new Date(2026, 11, 23, 9, 41).getTime();
const at = (...day) => new Date(...day).getTime();

const [LIN, CHEN, TANG, HE] = ['lin', 'chen', 'tang', 'he'].map((name) => `account-${name}`);
const NAMES = { [LIN]: '林晓', [CHEN]: '陈默', [TANG]: '唐棠', [HE]: '何佳' };
const SHANQUE = { name: '山雀内网', inText: '山雀内网', isInUse: true, isHosted: false };
const OFFICIAL = { name: '官方服务', inText: '官方服务', isInUse: true, isHosted: true };

const people = (...ids) => ids.map((accountId, i) => ({ accountId, isLead: i === 0 }));

function project(name, who, changes = {}) {
  return {
    id: `project-${name}`, code: 'P-7', name, about: '', people: who, repository: null, active: [], inUse: 0,
    keyState: 'open', isPartial: false, updatingSince: 0, ...changes,
  };
}

const person = (accountId, role, changes = {}) =>
  ({ accountId, name: NAMES[accountId], role, status: 'active', devices: 2, ...changes });

function content(changes = {}) {
  return {
    savedAt: at(2026, 11, 23, 9, 12), name: '支付组', isRecoverable: false,
    people: [person(LIN, 'owner'), person(HE, 'admin'), person(CHEN, 'member')], names: NAMES,
    projects: [project('结算服务', people(CHEN, LIN, HE, TANG)), project('收银台', people(LIN, CHEN))],
    resources: [], devices: [], waiting: [], handled: [], notices: [], keyState: 'open', isPartial: false,
    updatingSince: 0, isFilling: false, rejected: 0, ...changes,
  };
}

/** 支付组 as the phone of 陈默 has it, unless told otherwise. */
function team(changes = {}, inside = {}) {
  return {
    teamId: 'team-1', name: '支付组', connection: 'online', farewell: null, approval: 'approved', deviceId: 'device-1',
    isRestoring: false, isChecking: false, pauses: new Map(), content: content(inside), ...changes,
  };
}

const paused = (reason = 'invalid_commit', scope = '') => new Map([[scope, { reason, at: NOW - MINUTE }]]);

const waiting = (accountId, changes = {}) => ({
  requestId: `request-${accountId}`, accountId, kind: 'phone', name: NAMES[accountId], deviceName: '', model: '',
  invite: '', askedAt: NOW - 10 * MINUTE, expiresAt: NOW + 47 * HOUR, ...changes,
});

const both = (say) => [say(ZH), say(EN)];

test('a team in the switcher says the one thing that matters most', () => {
  const device = waiting(TANG);
  const farewell = { reason: 'removed', name: '支付组', at: NOW };
  // Everything at once, and then one trouble less each time.
  const everything = { connection: 'offline', farewell, pauses: paused(), approval: 'none' };
  const steps = [
    [{}, '连不上', 'Can’t connect', 'none'],
    [{ connection: 'signed-out' }, '要重新登录', 'Sign in again', 'none'],
    [{ connection: 'online' }, '已移出', 'Removed', 'danger'],
    [{ farewell: null }, '已暂停以保安全', 'Paused for safety', 'danger'],
    [{ pauses: new Map() }, '这台手机还没核准', 'Phone not approved yet', 'warning'],
    [{ approval: 'approved' }, '1 台待核准', '1 waiting', 'warning'],
  ];
  let changes = everything;
  for (const [less, zh, en, dot] of steps) {
    changes = { ...changes, ...less };
    const one = team(changes, { waiting: [device] });
    assert.deepEqual(both((language) => teamRowLine(one, SHANQUE, language)), [`山雀内网 · ${zh}`, `山雀内网 · ${en}`]);
    assert.equal(teamRowDot(one, SHANQUE), dot, zh);
  }
  assert.deepEqual(both((language) => teamRowLine(team(), SHANQUE, language)), ['山雀内网 · 2 个项目', '山雀内网 · 2 projects']);
  assert.equal(teamRowDot(team(), SHANQUE), 'none');
});

test('a phone that was revoked is not approved, and an account that was suspended is not removed', () => {
  const gone = (reason) => team({ farewell: { reason, name: '支付组', at: NOW }, approval: 'none', content: null });
  for (const one of [gone('revoked'), team({ approval: 'lost' })]) {
    assert.deepEqual([teamRowLine(one, SHANQUE, ZH), teamRowDot(one, SHANQUE)], ['山雀内网 · 这台手机还没核准', 'warning']);
  }
  assert.deepEqual([...both((language) => teamRowLine(gone('suspended'), SHANQUE, language)), teamRowDot(gone('suspended'), SHANQUE)],
    ['山雀内网 · 已停用', '山雀内网 · Suspended', 'danger']);
});

test('a team without a name is called that wherever it is told of', () => {
  assert.deepEqual(both((language) => teamTitle(team({ name: '' }), language)), ['未命名团队', 'Unnamed team']);
  assert.equal(teamTitle(team(), ZH), '支付组');
});

test('the switcher has the teams of a server, and marks the one that is open', () => {
  const records = [{ id: 'shanque', name: '山雀内网', mode: 'self-hosted' }, { id: 'official', name: 'Yuyu', mode: 'hosted' }];
  const members = { ...team({}, { waiting: [waiting(TANG)] }), teamId: 'team-2', name: '' };
  const state = {
    openTeam: 'team-1', servers: [
      { serverId: 'shanque', isInUse: true, accountId: CHEN, teams: [team(), members] },
      { serverId: 'official', isInUse: false, accountId: CHEN, teams: [team()] },
    ],
  };
  const rows = (serverId, hasOtherCertificate = false) => teamPickerRows(state, serverId, records, hasOtherCertificate, ZH)
    .map(({ teamId, name, detail, dot, isOpen }) => [teamId, name, detail, dot, isOpen]);
  assert.deepEqual(rows('shanque'), [
    ['team-1', '支付组', '山雀内网 · 2 个项目', 'none', true], ['team-2', '未命名团队', '山雀内网 · 1 台待核准', 'warning', false],
  ]);
  // The same team may be known on a server that is not in use.
  assert.deepEqual(rows('official'), [['team-1', '支付组', '官方服务 · 2 个项目', 'none', false]]);
  assert.deepEqual(rows('shanque', true).map(([, , detail, dot]) => [detail, dot]),
    [['山雀内网 · 证书变了，要重新核对', 'danger'], ['山雀内网 · 证书变了，要重新核对', 'danger']]);
  assert.deepEqual([rows('gone'), teamPickerRows(null, 'shanque', records, false, ZH)], [[], []]);
});

test('nothing is said of a team that cannot be read right now', () => {
  const locked = team({ approval: 'unknown', content: null });
  assert.deepEqual([teamRowLine(locked, SHANQUE, ZH), teamRowDot(locked, SHANQUE), teamSentence(locked, SHANQUE, NOW, ZH)],
    ['山雀内网', 'none', '']);
  assert.deepEqual([teamCards(locked, ZH), teamNamesLater(locked, ZH)], [[], '']);
});

test('a server that is not in use has to be signed in to again, unless it is the official one', () => {
  const elsewhere = (server, inside) => {
    const one = team({ connection: 'offline' }, inside);
    return [teamRowLine(one, { ...server, isInUse: false }, ZH), teamRowDot(one, { ...server, isInUse: false })];
  };
  assert.deepEqual([elsewhere(SHANQUE), elsewhere(OFFICIAL)], [['山雀内网 · 要重新登录', 'none'], ['官方服务 · 2 个项目', 'none']]);
  // Who waits there now is not known.
  assert.deepEqual(elsewhere(OFFICIAL, { waiting: [waiting(TANG)] }), ['官方服务 · 2 个项目', 'none']);
});

test('the line under the greeting says whether something waits', () => {
  const say = (changes, inside) => both((language) => teamSentence(team(changes, inside), SHANQUE, NOW, language));
  assert.deepEqual(say(), ['这里没有需要你处理的', 'Nothing needs you here']);
  assert.deepEqual(say({}, { waiting: [waiting(TANG)] }), ['有 1 台设备等你核准', '1 device is waiting for your approval']);
  assert.deepEqual(say({}, { waiting: [waiting(TANG), waiting(CHEN)] }),
    ['有 2 台设备等你核准', '2 devices are waiting for your approval']);
  assert.deepEqual(say({ approval: 'none' }), ['这台手机还没核准', 'This phone isn’t approved yet']);
  for (const trouble of [{ pauses: paused() }, { isRestoring: true }]) {
    assert.deepEqual(say(trouble, { waiting: [waiting(TANG)] }), ['现在只能看，不能改', 'Read-only for now']);
  }
  // One project that is paused leaves the team as it is.
  assert.equal(say({ pauses: paused('invalid_object', 'project-收银台') })[0], '这里没有需要你处理的');
  // Nothing was read yet, so nobody can say that.
  assert.equal(teamSentence(team({ content: null }), SHANQUE, NOW, ZH), '');
  // A card asks to sign in again, which makes "nothing" wrong.
  for (const more of [{}, { isRestoring: true }]) assert.deepEqual(say({ connection: 'signed-out', ...more }), ['', '']);
});

test('what was saved says when, as long as the server cannot be reached', () => {
  const say = (savedAt, changes = { connection: 'offline' }, server = SHANQUE) =>
    both((language) => teamSentence(team({ pauses: paused(), ...changes }, { savedAt }), server, NOW, language));
  assert.deepEqual(say(at(2026, 11, 23, 9, 12)),
    ['连不上山雀内网，下面是 9:12 存下来的内容。', 'Can’t reach 山雀内网. This is what was saved at 9:12.']);
  assert.equal(say(at(2026, 11, 23, 0, 5))[0], '连不上山雀内网，下面是 0:05 存下来的内容。');
  assert.deepEqual(say(at(2026, 11, 22, 18, 30)),
    ['连不上山雀内网，下面是 12 月 22 日存下来的内容。', 'Can’t reach 山雀内网. This is what was saved on Dec 22.']);
  assert.match(say(at(2026, 10, 23, 9, 12))[0], /下面是 11 月 23 日存/);
  assert.match(say(at(2025, 11, 31, 8, 0))[0], /下面是 2025 年 12 月 31 日存/);
  for (const connection of ['online', 'waiting']) assert.equal(say(NOW, { connection })[0], '现在只能看，不能改');
  const nothing = team({ connection: 'offline', content: null });
  assert.deepEqual(both((language) => teamSentence(nothing, SHANQUE, NOW, language)),
    ['连不上山雀内网，会自己隔一会儿再试。', 'Can’t reach 山雀内网. It keeps trying on its own.']);
  const official = teamServerLook({ serverId: 'one', isInUse: true }, [{ id: 'one', name: 'Yuyu', mode: 'hosted' }], EN);
  assert.equal(teamSentence(nothing, official, NOW, EN), 'Can’t reach the official service. It keeps trying on its own.');
});

test('the devices that wait are named after whose they are', () => {
  const rows = (devices, changes) => both((language) =>
    teamWaitingRows(team(changes, { waiting: devices }), LIN, NOW, language).map(({ title, detail }) => [title, detail]));
  assert.deepEqual(rows([
    waiting(TANG, { invite: 'web', askedAt: NOW - 2 * MINUTE }), waiting(LIN, { kind: 'computer' }),
    waiting(LIN, { invite: 'web' }), waiting(CHEN, { kind: 'computer', name: '', askedAt: NOW - 3 * HOUR }),
    waiting(HE, { name: 'van Dyk', askedAt: NOW }), waiting(HE, { invite: 'app' }), waiting(HE, { invite: 'open' }),
  ]), [[
    ['唐棠的手机', '用网页链接加入 · 2 分钟前'], ['你的新电脑', '10 分钟前申请'], ['你的新手机', '10 分钟前申请'],
    ['新成员的电脑', '3 小时前申请'], ['van Dyk 的手机', '刚刚申请'], ['何佳的手机', '用应用里的邀请链接加入 · 10 分钟前'],
    ['何佳的手机', '10 分钟前申请'],
  ], [
    ['唐棠’s phone', 'Joined with a web link · 2 min ago'], ['Your new computer', 'Requested 10 min ago'],
    ['Your new phone', 'Requested 10 min ago'], ['New member’s computer', 'Requested 3 hr ago'],
    ['van Dyk’s phone', 'Requested just now'], ['何佳’s phone', 'Joined with an in-app invite link · 10 min ago'],
    ['何佳’s phone', 'Requested 10 min ago'],
  ]]);
  const [row] = teamWaitingRows(team({}, { waiting: [waiting(LIN)] }), LIN, NOW, ZH);
  assert.deepEqual([row.requestId, row.kind, row.isMine, row.person], ['request-account-lin', 'phone', true, '林晓']);
  // A phone that is not approved itself can approve none.
  assert.deepEqual(rows([waiting(CHEN)], { approval: 'none' }), [[], []]);
});

const rowsOf = (one, me = CHEN) => both((language) =>
  teamProjectRows(one, me, language).map(({ title, detail, isLocked }) => [title, detail, ...(isLocked ? ['locked'] : [])]));

test('a project says who leads it and how many people are in it', () => {
  assert.deepEqual(rowsOf(team()), [
    [['结算服务', '你是负责人 · 4 人'], ['收银台', '林晓负责 · 2 人']],
    [['结算服务', 'You’re the lead · 4 people'], ['收银台', 'Led by 林晓 · 2 people']],
  ]);
  const alone = [{ accountId: CHEN, isLead: false }];
  assert.deepEqual(rowsOf(team({}, { projects: [project('对账', alone)] })), [[['对账', '1 人']], [['对账', '1 person']]]);
  // Two lead it, and it is the reader who counts.
  const pair = [{ accountId: LIN, isLead: true }, { accountId: CHEN, isLead: true }];
  assert.equal(rowsOf(team({}, { projects: [project('对账', pair)] }))[0][0][1], '你是负责人 · 2 人');
  // Nobody told the names.
  const led = [LIN, HE, TANG].map((who) => project('对账', people(who, CHEN)));
  assert.deepEqual(rowsOf(team({}, { projects: led, names: {} })).map((rows) => rows.map(([, detail]) => detail)), [
    ['团队所有者负责 · 2 人', '管理员负责 · 2 人', '公司账号负责 · 2 人'],
    ['Led by the team owner · 2 people', 'Led by an admin · 2 people', 'Led by Company account · 2 people'],
  ]);
});

test('a project that cannot be used as usual says why instead', () => {
  const row = (changes, pauses = new Map()) => {
    const [zh, en] = rowsOf(team({ pauses }, { projects: [project('结算服务', people(CHEN), changes)] }));
    return [...zh[0], en[0][1]];
  };
  const pause = paused('invalid_object', 'project-结算服务');
  assert.deepEqual(row({ keyState: 'broken' }, pause), ['结算服务', '收到的密钥打不开', 'The key we received doesn’t work']);
  assert.deepEqual(row({ keyState: 'waiting' }, pause), ['结算服务', '已暂停以保安全', 'Paused for safety']);
  assert.deepEqual(row({ keyState: 'waiting' }), ['结算服务', '正在等密钥', 'Waiting for its key']);
  // New keys are on their way, which its own page tells.
  assert.deepEqual(row({ updatingSince: NOW }), ['结算服务', '你是负责人 · 1 人', 'You’re the lead · 1 person']);
});

test('projects whose names cannot be read yet share one row', () => {
  const locked = (id) => project('', people(LIN), { id, keyState: 'waiting' });
  const open = project('结算服务', people(CHEN));
  assert.deepEqual(rowsOf(team({}, { projects: [locked('a'), open] })), [
    [['结算服务', '你是负责人 · 1 人'], ['正在等密钥', '1 个项目', 'locked']],
    [['结算服务', 'You’re the lead · 1 person'], ['Waiting for its key', '1 project', 'locked']],
  ]);
  const [{ id, detail }] = teamProjectRows(team({}, { projects: [locked('a'), locked('b')] }), CHEN, ZH);
  assert.deepEqual([id, detail], ['a', '2 个项目']);
  // Its key is here, and nobody gave it a name.
  const nameless = team({}, { projects: [project('', people(CHEN))] });
  assert.deepEqual(rowsOf(nameless).map(([[title]]) => title), ['项目', 'Project']);
  // One that is paused says so by itself, also when nothing of it ever passed.
  const one = team({ pauses: paused('invalid_commit', 'a') }, { projects: [locked('a'), locked('b')] });
  assert.deepEqual(rowsOf(one)[0], [['项目', '已暂停以保安全'], ['正在等密钥', '1 个项目', 'locked']]);
  const never = project('', [], { id: 'a', keyState: 'unknown', isPartial: true });
  assert.deepEqual(rowsOf(team({ pauses: paused('invalid_commit', 'a') }, { projects: [never] })),
    [[['项目', '已暂停以保安全']], [['Project', 'Paused for safety']]]);
});

test('a project of which nothing came yet is on its way, unless nobody can be asked', () => {
  const never = project('', [], { keyState: 'unknown', isPartial: true });
  const row = (connection) => {
    const [{ title, detail, isLoading }] = teamProjectRows(team({ connection }, { projects: [never] }), CHEN, ZH);
    return isLoading ? 'loading' : `${title} ${detail}`;
  };
  assert.deepEqual(['waiting', 'online', 'offline', 'signed-out'].map(row),
    ['loading', 'loading', '项目 连不上', '项目 要重新登录']);
  assert.deepEqual(teamProjectLines(team({}, { projects: [never] }), never, CHEN, NOW, ZH), []);
  const half = project('结算服务', people(CHEN), { isPartial: true });
  assert.equal(teamProjectRows(team({ connection: 'waiting' }, { projects: [half] }), CHEN, ZH)[0].isLoading, false);
});

test('what is missing is on its way as long as the server was not heard, and not where a key is missing', () => {
  const isComing = (changes, inside = {}, pauses = new Map()) => {
    const one = project('结算服务', people(CHEN), { isPartial: true, ...inside });
    const all = team({ connection: 'waiting', pauses, ...changes }, { projects: [one], isPartial: true });
    return [isTeamStillComing(all, one), isTeamStillComing(all, null)];
  };
  assert.deepEqual(isComing({}), [true, true]);
  for (const connection of ['online', 'offline', 'signed-out']) assert.deepEqual(isComing({ connection }), [false, false]);
  assert.deepEqual(isComing({}, { keyState: 'waiting' }), [false, true]);
  assert.deepEqual(isComing({}, { isPartial: false }), [false, true]);
  assert.deepEqual(isComing({}, {}, paused('invalid_commit', 'project-结算服务')), [false, true]);
  assert.deepEqual(isComing({}, {}, paused()), [false, false]);
  assert.deepEqual(isComing({ connection: 'online' }, { keyState: 'unknown' }), [true, false]);
  assert.deepEqual(isComing({ connection: 'offline' }, { keyState: 'unknown' }), [false, false]);
});

test('a phone that is not approved hears that names come later, and sees no project', () => {
  const say = (projects, approval = 'none') => both((language) => teamNamesLater(team({ approval }, { projects }), language));
  const some = [1, 2, 3].map(() => project('', []));
  assert.deepEqual(say(some), ['3 个项目，核准后显示名字', '3 projects. Names show after approval.']);
  assert.deepEqual(say(some.slice(2)), ['1 个项目，核准后显示名字', '1 project. Its name shows after approval.']);
  assert.deepEqual([say([]), say(some, 'approved')], [['', ''], ['', '']]);
  assert.deepEqual(rowsOf(team({ approval: 'lost' })), [[], []]);
});

const titles = (cards) => cards.map(({ title }) => title);

test('the cards on top come in the order of what matters', () => {
  const notice = { id: 'devices-replaced-4', kind: 'devices-replaced', accountId: HE, fromId: '', isNew: true };
  const one = team({ isRestoring: true, approval: 'none' }, { notices: [notice] });
  assert.deepEqual(titles(teamCards(one, ZH)), ['公司正在恢复服务器', '何佳的全部设备已更换', '核准这台手机，就能看到项目']);
  assert.deepEqual(titles(teamCards(one, EN)), [
    'Your company is restoring the server', 'All devices were replaced for 何佳', 'Approve this phone to see your projects',
  ]);
  assert.deepEqual(teamCards(team(), ZH), []);
});

test('a pause says something else once everything was checked again', () => {
  const card = (isStillWrong, isOfProject = false) => both((language) =>
    teamPauseCard({ reason: 'invalid_commit', at: NOW, isStillWrong }, isOfProject, language));
  assert.deepEqual(card(false).map(({ title }) => title), ['团队操作已暂停以保护安全', 'Team actions are paused for safety']);
  assert.deepEqual(card(false, true), [
    { title: '这个项目已暂停以保护安全', body: '项目记录没有通过这台手机的安全校验。存下的内容还能看。' },
    {
      title: 'This project is paused for safety',
      body: 'The project record didn’t pass this phone’s safety check. You can still read what’s saved.',
    },
  ]);
  for (const isOfProject of [false, true]) {
    const [zh, en] = card(true, isOfProject);
    assert.deepEqual([zh, en.title], [
      { title: '还是对不上', body: '先别在这台手机上核准设备。把详情发给公司 IT。' }, 'It still doesn’t match',
    ]);
  }
});

test('a notice stays until it was read, and says who it is about', () => {
  const handedOver = { id: 'owner-recovered-9', kind: 'owner-recovered', accountId: HE, fromId: LIN, isNew: true };
  const cards = (notice, names = NAMES) => both((language) => teamCards(team({}, { notices: [notice], names }), language)
    .map(({ kind, noticeId, title, body }) => [kind, noticeId, title, body]));
  assert.deepEqual(cards(handedOver), [[[
    'notice', 'owner-recovered-9', '团队所有者已通过公司恢复完成交接', '所有者从林晓换成了何佳。你不知道这件事的话，问问公司 IT。',
  ]], [[
    'notice', 'owner-recovered-9', 'Ownership was transferred using company recovery',
    'The owner changed from 林晓 to 何佳. If this is news to you, ask your company’s IT.',
  ]]]);
  assert.deepEqual(cards({ ...handedOver, isNew: false }), [[], []]);
  const [[[, , title]]] = cards({ ...handedOver, kind: 'devices-replaced' }, {});
  assert.equal(title, '公司账号的全部设备已更换');
});

test('how to approve this phone depends on what is approved already', () => {
  const card = (devices, changes = {}) => both((language) =>
    teamCards(team({ approval: 'none', deviceId: '', ...changes }, { devices }), language).map(({ title, body }) => [title, body]));
  const [computer, phone] = ['computer', 'phone'].map((kind) => ({ id: kind, kind }));
  assert.deepEqual(card([computer, phone]), [
    [['核准这台手机，就能看到项目', '用你已经核准的手机扫一下就行。']],
    [['Approve this phone to see your projects', 'Scan it with a phone you’ve already approved.']],
  ]);
  assert.deepEqual(card([computer]).map(([[, body]]) => body),
    ['在你已经核准的电脑上核对 3 组数字就行。', 'Check 3 groups of digits on a computer you’ve already approved.']);
  assert.deepEqual(card([])[0], [['核准这台手机，就能看到项目', '']]);
  assert.deepEqual(card([phone], { approval: 'lost' })[0], [
    ['换了手机，要重新核准一次', '团队密钥不会跟着备份搬过来。用旧手机扫一下，或者在电脑上核对 3 组数字。'],
  ]);
  // Before anything of the team was read there is no telling how.
  assert.deepEqual(teamCards(team({ approval: 'none', content: null }), ZH), []);
  // A phone that was revoked has a page for that.
  assert.deepEqual(card([phone], { farewell: { reason: 'revoked', name: '支付组', at: NOW } }), [[], []]);
});

test('only a record that is another one than before, or lacks what it had, stops everything first', () => {
  for (const [reason, isStopped] of [
    ['chain_conflict', true], ['team_missing', true], ['device_missing', true], ['invalid_commit', false],
    ['invalid_object', false], ['sync_required', false],
  ]) {
    assert.equal(isTeamStopped(team({ pauses: paused(reason) })), isStopped, reason);
  }
  assert.equal(isTeamStopped(team()), false);
  assert.equal(isTeamStopped(team({ pauses: paused('chain_conflict', 'project-收银台') })), false);
  const farewell = { reason: 'removed', name: '支付组', at: NOW };
  assert.equal(isTeamStopped(team({ pauses: paused('chain_conflict'), farewell })), false);
});

test('details of a pause are when, which team and why, and nothing else', () => {
  const pause = { reason: 'chain_conflict', at: Date.UTC(2026, 11, 23, 1, 12) };
  assert.equal(teamPauseDetails('team-1', pause), '2026-12-23T01:12:00.000Z\nteam-1\nchain_conflict');
});

test('what a team does by itself is told in lines', () => {
  const lines = (inside, me = CHEN, changes = {}) => both((language) =>
    teamLines(team(changes, inside), me, NOW, language).map(({ title, body }) => [title, body]));
  assert.deepEqual(lines({}), [[], []]);
  assert.deepEqual(lines({ isFilling: true, rejected: 1 }), [
    [['较早的内容还在补', '你的电脑或同事的设备在线时，会接着补。'], ['有 1 条数据无法验证', '没有打开它，别的内容不受影响。']],
    [
      ['Older content is still filling in', 'It continues while your computer or a teammate’s device is online.'],
      ['1 item couldn’t be verified', 'We didn’t open it. Everything else is fine.'],
    ],
  ]);
  assert.deepEqual(lines({ rejected: 3 }).map(([line]) => line), [
    ['有 3 条数据无法验证', '没有打开它，别的内容不受影响。'],
    ['3 items couldn’t be verified', 'We didn’t open them. Everything else is fine.'],
  ]);
  for (const changes of [{ approval: 'none' }, { pauses: paused() }]) {
    assert.deepEqual(lines({ isFilling: true }, CHEN, changes), [[], []]);
  }
  const waits = ['等待安全更新', '现在能看，暂时不能改。通常几分钟就好。'];
  const late = ['安全更新等了 1 小时还没做完', '打开一台已核准的电脑，放几分钟就会自动完成。'];
  assert.deepEqual(lines({ updatingSince: NOW - HOUR + 1 }, LIN)[0], [waits]);
  assert.deepEqual(lines({ updatingSince: NOW - HOUR }, LIN)[0], [late]);
  // Whoever can do nothing about it is not told that it takes long.
  assert.deepEqual(lines({ updatingSince: NOW - HOUR }, CHEN)[0], [waits]);
});

test('a project tells why it cannot be read or changed, and what helps', () => {
  const lines = (changes, inside = {}, me = CHEN) => both((language) => {
    const one = project('结算服务', people(CHEN, LIN), changes);
    return teamProjectLines(team({}, { projects: [one], ...inside }), one, me, NOW, language).map(({ title, body }) => [title, body]);
  });
  assert.deepEqual(lines({}), [[], []]);
  const missing = '这个项目的密钥还没到';
  const fromOthers = [[missing, '项目里任何一位同事的设备在线，就会自动交过来。']];
  const thisPhone = { id: 'device-1', kind: 'phone' };
  assert.deepEqual(lines({ keyState: 'waiting' }, { devices: [thisPhone, { id: 'b', kind: 'computer' }] }), [
    [[missing, '打开你已经核准的电脑，它会自动交过来。']],
    [['This project’s key hasn’t arrived', 'Open a computer you’ve already approved. It hands the key over on its own.']],
  ]);
  assert.deepEqual(lines({ keyState: 'waiting' }, { devices: [thisPhone, { id: 'b', kind: 'phone' }] })[0], fromOthers);
  assert.deepEqual(lines({ keyState: 'waiting' }, { devices: [{ id: 'device-1', kind: 'computer' }] })[0], fromOthers);
  assert.deepEqual(lines({ keyState: 'broken' })[0], [['收到的密钥打不开', '更新一次团队密钥就能恢复，不影响同事手上的事。']]);
  // It waits for the team's keys too, since whichever of the two was first.
  assert.deepEqual(lines({ updatingSince: NOW }, { updatingSince: NOW - HOUR })[0].map(([title]) => title), ['安全更新等了 1 小时还没做完']);
  assert.deepEqual(lines({ updatingSince: NOW - HOUR }, {}, LIN)[0].map(([title]) => title), ['安全更新等了 1 小时还没做完']);
  assert.deepEqual(lines({ updatingSince: NOW - HOUR }, {}, HE)[0].map(([title]) => title), ['等待安全更新']);
  assert.deepEqual(lines({ people: [{ accountId: CHEN, isLead: false }] }), [
    [['这个项目现在没有负责人，只能看。团队所有者可以指定一位。', '']],
    [['This project has no lead right now, so it’s read-only. The team owner can choose one.', '']],
  ]);
});

test('people are listed by name with what they are, and never by an ID', () => {
  const listed = content({
    people: [
      person(LIN, 'owner', { devices: 1 }), person(HE, 'admin'), person(TANG, 'member', { status: 'waiting', devices: 0 }),
      person(CHEN, 'member', { status: 'suspended' }), person('account-x', 'member'),
    ],
  });
  const rows = both((language) => teamPersonRows(listed, HE, language).map(({ name, detail, badge }) => [name, detail, badge]));
  assert.deepEqual(rows, [[
    ['林晓', '1 台设备', '所有者'], ['何佳', '你 · 2 台设备', '管理员'], ['唐棠', '待核准设备', ''], ['陈默', '已停用', ''],
    ['公司账号', '2 台设备', ''],
  ], [
    ['林晓', '1 device', 'Owner'], ['何佳', 'You · 2 devices', 'Admin'], ['唐棠', 'Needs device check', ''],
    ['陈默', 'Suspended', ''], ['Company account', '2 devices', ''],
  ]]);
  const one = project('结算服务', people(CHEN, LIN, 'account-x'));
  assert.deepEqual(teamProjectPersonRows(one, listed, CHEN, ZH).map(({ name, detail, badge }) => [name, detail, badge]),
    [['陈默', '你', '负责人'], ['林晓', '', ''], ['公司账号', '', '']]);
  assert.deepEqual(both((language) => teamProjectSubtitle(team(), one, CHEN, language)), ['支付组 · 你是负责人', '支付组 · You’re the lead']);
  assert.equal(teamProjectSubtitle(team(), project('对账', []), CHEN, ZH), '支付组');
});

test('resources are the newest versions that nobody took back', () => {
  const resource = (name, changes = {}) => ({
    key: `${name}-${changes.version ?? 1}`, id: name, projectId: '', version: 1, digest: '', isNewest: true,
    isWithdrawn: false, kind: 'skill', name, summary: '', body: '', ...changes,
  });
  const rules = resource('结算口径说明', { version: 4, projectId: 'project-结算服务' });
  const template = resource('提交说明模板', { version: 2, kind: 'prompt' });
  const older = resource('结算口径说明', { version: 3, projectId: 'project-结算服务', isNewest: false });
  const gone = resource('旧规范', { isWithdrawn: true });
  const all = content({ resources: [rules, older, template, gone] });
  const texts = (rows) => rows.map(({ title, detail }) => [title, detail]);
  assert.deepEqual(both((language) => texts(teamResourceRows(all, language))), [
    [['结算口径说明', '技能 · v4 · 项目专用'], ['提交说明模板', '提示词 · v2 · 团队通用']],
    [['结算口径说明', 'Skill · v4 · Project only'], ['提交说明模板', 'Prompt · v2 · Team shared']],
  ]);
  const using = project('结算服务', [], { active: [older.key, template.key, 'not here yet'] });
  assert.deepEqual(texts(teamActiveRows(using, all, ZH)), [['结算口径说明', '技能 · v3'], ['提交说明模板', '提示词 · v2']]);
});

test('the devices of an account begin with this phone', () => {
  const device = (id, kind, changes) => ({
    id, kind, name: '', model: '', approvedAt: at(2026, 11, 3, 10) / 1000, approvedBy: CHEN, fingerprint: '30718 55246', ...changes,
  });
  const devices = [
    device('b', 'computer', { model: 'MacBook Pro', name: '工作电脑' }),
    device('device-1', 'phone', { model: 'Mate 70', approvedAt: at(2026, 11, 18, 10) / 1000 }),
    device('c', 'phone', { name: 'iPhone 15', approvedAt: at(2025, 10, 20, 10) / 1000, approvedBy: LIN }),
    device('d', 'computer', { approvedBy: '' }),
  ];
  const rows = both((language) => teamDeviceRows(team({}, { devices }), CHEN, NOW, language)
    .map(({ title, detail, approver }) => [title, detail, approver]));
  assert.deepEqual(rows, [[
    ['这台手机', '12 月 18 日核准', '由你核准'], ['电脑', 'MacBook Pro · 12 月 3 日核准', '由你核准'],
    ['手机', 'iPhone 15 · 2025 年 11 月 20 日核准', '由林晓核准'], ['电脑', '12 月 3 日核准', ''],
  ], [
    ['This phone', 'Approved Dec 18', 'Approved by you'], ['Computer', 'MacBook Pro · Approved Dec 3', 'Approved by you'],
    ['Phone', 'iPhone 15 · Approved Nov 20, 2025', 'Approved by 林晓'], ['Computer', 'Approved Dec 3', ''],
  ]]);
  assert.equal(teamDeviceRows(team({}, { devices }), CHEN, NOW, ZH)[0].fingerprint, '30718 55246');
  assert.deepEqual(teamDeviceRows(team({ content: null }), CHEN, NOW, ZH), []);
});

test('keys are up to date only when nothing is missing or being changed', () => {
  assert.equal(areTeamKeysFresh(team()), true);
  const stale = [
    team({ approval: 'none' }), team({ content: null }), team({ pauses: paused('invalid_object', 'project-收银台') }),
    team({}, { keyState: 'waiting' }), team({}, { updatingSince: NOW }),
    ...[{ keyState: 'broken' }, { updatingSince: NOW }].map((changes) => team({}, { projects: [project('结算服务', [], changes)] })),
  ];
  assert.deepEqual(stale.map(areTeamKeysFresh), stale.map(() => false));
});

test('the overview has the devices that wait on the server in use', () => {
  const mine = waiting(LIN, { kind: 'computer' });
  const theirs = waiting(TANG, { askedAt: NOW - 20 * MINUTE });
  const payments = team({}, { waiting: [mine] });
  const members = { ...team({}, { waiting: [theirs] }), teamId: 'team-2', name: '会员组' };
  const farewell = { reason: 'suspended', name: '支付组', at: NOW };
  const others = [{ approval: 'none' }, { pauses: paused() }, { farewell }].map((changes) => team(changes, { waiting: [mine] }));
  const state = {
    openTeam: '', servers: [
      { serverId: 'shanque', isInUse: true, accountId: LIN, teams: [payments, members, ...others] },
      { serverId: 'official', isInUse: false, accountId: LIN, teams: [payments] },
    ],
  };
  // The latest request comes first, whichever team it is for.
  assert.deepEqual(both((language) => teamOverviewRows(state, language).map(({ title, detail }) => [title, detail])), [
    [['核准你的新电脑', '支付组 · 扫码'], ['核准唐棠的手机', '会员组 · 核对 3 组数字']],
    [['Approve your new computer', '支付组 · Scan'], ['Approve 唐棠’s phone', '会员组 · Check 3 groups of digits']],
  ]);
  const [, { teamId, requestId, kind, person: who, isMine, askedAt }] = teamOverviewRows(state, ZH);
  assert.deepEqual([teamId, requestId, kind, who, isMine, askedAt], ['team-2', 'request-account-tang', 'phone', '唐棠', false, theirs.askedAt]);
  // A project that is paused takes nothing from its team.
  const nameless = team({ name: '', pauses: paused('invalid_commit', 'project-收银台') }, { waiting: [{ ...theirs, name: '' }] });
  const [{ title, detail }] = teamOverviewRows({ openTeam: '', servers: [{ ...state.servers[0], teams: [nameless] }] }, EN);
  assert.deepEqual([title, detail], ['Approve the new member’s phone', 'Unnamed team · Check 3 groups of digits']);
  assert.deepEqual(teamOverviewRows(null, ZH), []);
});

test('the overview says what became of the devices that waited, and who was faster', () => {
  const done = (accountId, by, minutes, changes = {}) => ({
    requestId: `request-${accountId}`, accountId, kind: 'phone', name: NAMES[accountId], isApproved: true, by,
    at: NOW - minutes * MINUTE, ...changes,
  });
  const payments = team({ pauses: paused() }, {
    handled: [done(LIN, LIN, 5, { kind: 'computer' }), done(TANG, LIN, 20), done(HE, '', 40)],
  });
  const members = {
    ...team({}, { names: {}, handled: [done(TANG, HE, 10, { name: '' }), done(LIN, LIN, 30)] }), teamId: 'team-2', name: '会员组',
  };
  const lin = {
    ...payments, content: content({
      handled: [
        done(TANG, LIN, 1), done(LIN, CHEN, 2), done(LIN, 'account-gone', 3), done(HE, '', 4, { isApproved: false }),
        done(CHEN, '', 5, { kind: 'computer', isApproved: false }),
      ],
    }),
  };
  const lost = [{ approval: 'none' }, { content: null }].map((changes) => ({ ...payments, ...changes }));
  const state = {
    openTeam: '', servers: [
      { serverId: 'shanque', isInUse: true, accountId: LIN, teams: [payments, members, ...lost] },
      { serverId: 'official', isInUse: false, accountId: LIN, teams: [payments] },
    ],
  };
  const rows = (given, language) => teamHandledRows(given, language).map(({ title, detail }) => [title, detail]);
  assert.deepEqual(both((language) => rows(state, language)), [[
    ['核准了你的新电脑', '支付组'], ['管理员已经核准了', '会员组 · 新成员的手机'], ['核准了唐棠的手机', '支付组'],
    ['核准了你的新手机', '会员组'], ['核准了何佳的手机', '支付组'],
  ], [
    ['Approved your new computer', '支付组'], ['An admin already approved it', '会员组 · New member’s phone'],
    ['Approved 唐棠’s phone', '支付组'], ['Approved your new phone', '会员组'], ['Approved 何佳’s phone', '支付组'],
  ]]);
  // 陈默 sees who let the colleague in, by name or by what they are.
  const chens = { openTeam: '', servers: [{ ...state.servers[0], accountId: CHEN, teams: [lin] }] };
  assert.deepEqual(both((language) => rows(chens, language)), [[
    ['林晓已经核准了', '支付组 · 唐棠的手机'], ['核准了林晓的手机', '支付组'], ['公司账号已经核准了', '支付组 · 林晓的手机'],
    ['没有核准何佳的手机', '支付组'], ['没有核准你的新电脑', '支付组'],
  ], [
    ['林晓 already approved it', '支付组 · 唐棠’s phone'], ['Approved 林晓’s phone', '支付组'],
    ['Company account already approved it', '支付组 · 林晓’s phone'], ['Didn’t approve 何佳’s phone', '支付组'],
    ['Didn’t approve your new computer', '支付组'],
  ]]);
  const [{ teamId, requestId, kind, person: who, isMine, at: when }] = teamHandledRows(state, ZH);
  assert.deepEqual([teamId, requestId, kind, who, isMine, when],
    ['team-1', 'request-account-lin', 'computer', '林晓', true, NOW - 5 * MINUTE]);
  assert.deepEqual(teamHandledRows(null, ZH), []);
});

test('a server goes by the name it was added with, and the official one by what it is', () => {
  const records = [{ id: 'official', name: 'Yuyu', mode: 'hosted' }, { id: 'one', name: '山雀内网', mode: 'self-hosted' }];
  const look = (serverId, language, isInUse = true) => teamServerLook({ serverId, isInUse }, records, language);
  assert.deepEqual(look('one', EN), SHANQUE);
  assert.deepEqual(look('official', ZH), OFFICIAL);
  assert.deepEqual(look('official', EN, false),
    { name: 'Official service', inText: 'the official service', isInUse: false, isHosted: true });
  // It may just have been removed.
  assert.deepEqual(look('gone', ZH), { name: '', inText: '', isInUse: true, isHosted: false });
});

test('while the key of a team is missing, nothing says that it has no resources', () => {
  const lines = (keyState, devices = []) => teamResourceLines(team({}, { keyState, devices }), ZH);
  assert.deepEqual(lines('open'), []);
  const computer = { id: 'device-2', kind: 'computer' };
  assert.deepEqual(lines('waiting', [computer]),
    [{ icon: 'key', title: '正在等密钥', body: '打开你已经核准的电脑，它会自动交过来。' }]);
  assert.deepEqual(lines('waiting', [{ ...computer, id: 'device-1' }]),
    [{ icon: 'key', title: '正在等密钥', body: '你的电脑或同事的设备在线时，会接着补。' }]);
  assert.deepEqual(lines('broken').map(({ title }) => title), ['收到的密钥打不开']);
  assert.deepEqual(teamResourceLines(team({ content: null }), ZH), []);
});

test('how many resources there are is told once that is known', () => {
  const say = (changes = {}, inside = {}) => both((language) => {
    const projects = [project('收银台', []), project('结算服务', [], inside)];
    return teamResourcesText(team({}, { projects, ...changes }), language);
  });
  assert.deepEqual(say(), ['0 项', '0 items']);
  assert.deepEqual(say({ keyState: 'waiting' }), ['正在等密钥', 'Waiting for its key']);
  const unknown = [[{ isPartial: true }], [{ keyState: 'unknown' }], [{}, { isPartial: true }], [{}, { keyState: 'waiting' }]];
  for (const [changes, inside] of unknown) assert.deepEqual(say(changes, inside), ['', '']);
  // Those that are here are there in any case.
  const rules = { key: 'a', id: 'a', projectId: '', version: 1, kind: 'skill', name: '规范', isNewest: true, isWithdrawn: false };
  assert.deepEqual(say({ isPartial: true, resources: [rules] }), ['1 项', '1 item']);
  assert.equal(teamResourcesText(team({ content: null }), ZH), '');
});

test('a fingerprint is read out digit by digit, with a rest after each group', () => {
  assert.deepEqual(both((language) => teamSpokenDigits('30718 55246', language)),
    ['3 0 7 1 8，5 5 2 4 6', '3 0 7 1 8, 5 5 2 4 6']);
});

test('a repository without a name goes by the end of its address', () => {
  for (const [name, url, shown] of [
    ['', 'https://git.example.test/shanque/settlement', 'shanque / settlement'],
    ['', 'https://git.example.test/group/sub/settlement.git', 'sub / settlement'],
    ['', 'https://git.example.test/settlement', 'settlement'], ['结算', 'https://git.example.test/a/b', '结算'],
    ['', 'https://git.example.test', 'https://git.example.test'],
  ]) {
    assert.equal(teamRepositoryName(name, url), shown);
  }
});

test('one of something is not many', () => {
  const counts = (what) => [1, 2].map((count) => teamCount(count, what, EN));
  assert.deepEqual(['projects', 'people', 'items', 'devices'].map(counts),
    [['1 project', '2 projects'], ['1 person', '2 people'], ['1 item', '2 items'], ['1 device', '2 devices']]);
  assert.deepEqual([teamCount(5, 'people', ZH), teamCount(0, 'items', ZH)], ['5 人', '0 项']);
  assert.deepEqual(both((language) => teamDay(at(2026, 0, 1), NOW, language)), ['1 月 1 日', 'Jan 1']);
});

test('every phrase is there in both languages, and none names another product', () => {
  const [zh, en] = both((language) => yuyuTeamCopy(language));
  assert.deepEqual(Object.keys(zh), Object.keys(en));
  for (const [key, text] of [...Object.entries(zh), ...Object.entries(en)]) {
    assert.ok(text.length > 0 && !/kettu/i.test(text), key);
  }
  for (const key of Object.keys(zh)) {
    const names = (text) => (text.match(/\{\w+\}/g) ?? []).sort();
    assert.deepEqual(names(zh[key]), names(en[key]), key);
  }
  assert.equal(yuyuTeamCopy('zh-Hant'), zh);
});

test('official teams give account and support guidance without company recovery or IT', () => {
  for (const lang of [ZH, EN]) {
    const words = yuyuTeamCopy(lang, true);
    const steps = ['refused', 'notMineText', 'mismatch', 'changed', 'unproven', 'otherDevice', 'differOwn', 'differTheirs'];
    const details = [words.stillWrongBody, words.stoppedBody, words.recoveredBody,
      ...steps.map((key) => teamStepText(key, lang, {}, true))];
    for (const text of [...details, words.restoringTitle, words.someone, words.recoveredTitle]) {
      assert.doesNotMatch(text, /公司|内网|VPN|[Cc]ompany|\bIT\b/);
    }
    for (const text of details) assert.match(text, /报告问题|Report a problem/);
    assert.match(words.someone, /鱼鱼 Code 账号|Yuyu Code account/);
    assert.match(teamStepText('refused', lang, {}, false), /IT/);
    assert.match(yuyuTeamCopy(lang, false).restoringTitle, /公司|company/);
  }
});
