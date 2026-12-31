// Only an in-memory account server, phone and file vault take part in these requests.
import test from 'node:test';
import assert from 'node:assert/strict';
import { TEAM_INSTANCES, TeamApi, TeamStore, teamInUse } from '../../../yuyu_kit/src/main/ets/index.ts';
import { DAY, HOUR, MINUTE, reply, withPhone } from '../../../yuyu_kit/src/test/company-server.mjs';
import { OFFICIAL, SHANQUE, until } from '../../../yuyu_kit/src/test/team-app.mjs';
import { teamLeaveText } from '../main/ets/yuyu/YuyuTeamLeave.ts';
import { has, hasNot, labels, look, openTeam, press } from './team-pages.mjs';

async function example(name = 'chen') {
  const team = await openTeam(SHANQUE, name);
  const { world, app, who, pages, checkout, settlement } = team;
  const teamId = world.teamId;
  app.seat.sessionGeneration = 1;
  const grants = new Map([checkout, settlement].map((project) => [project.project, [...world.people.values()]
    .filter((person) => world.isMember(person.id) && world.isIn(project, person.id))
    .map((person) => ({ accountId: person.id, role: world.isLead(project, person.id) ? 'lead' : 'member' }))]));
  const posts = [];
  const previews = [];
  const server = {
    projects: () => [...grants].map(([id, members]) => ({
      id, code: world.codes.get(id), role: members.find((m) => m.accountId === who.id).role,
      memberCount: members.length, willEmpty: members.length === 1,
    })),
    preview() {
      const projects = structuredClone(server.projects());
      const scopeToken = ` synthetic/+${previews.length}= `;
      previews.push({ projects, scopeToken });
      return reply(200, { projects, scopeToken });
    },
    confirm(body) {
      const previous = previews.find((p) => p.scopeToken === body.scopeToken);
      if (!previous || JSON.stringify(previous.projects) !== JSON.stringify(server.projects())) {
        return reply(409, { error: 'leave_scope_changed' });
      }
      return server.leave(null);
    },
    leave(projectId) {
      if (projectId === null) world.out.add(who.id);
      else world.projects.get(projectId).out.add(who.id);
      return reply(200, projectId === null ? { accountId: who.id, status: 'removed' } : { accountId: who.id });
    },
  };
  world.answer = async (request) => {
    const members = request.path.match(/\/projects\/([^/]+)\/members$/);
    if (members) return reply(200, { members: grants.get(members[1]) });
    if (request.path.startsWith(`/api/v1/teams/${teamId}/leave/`)) {
      const preview = request.path.endsWith('/preview');
      if (!preview) posts.push(request);
      if (world.roleOf(who.id) === 'owner') return reply(409, { error: 'team_owner' });
      if (world.isRestoring) return reply(409, { error: 'restore_replay_mode' });
      return preview ? server.preview() : server.confirm(JSON.parse(request.body));
    }
    if (!request.path.endsWith('/leave')) return null;
    posts.push(request);
    return server.leave(request.path.match(/\/projects\/([^/]+)\/leave$/)?.[1] ?? null);
  };
  const current = () => teamInUse(app.desk.state(), teamId);
  const prepare = (projectId) => app.desk.prepareLeave(current(), projectId);
  const store = new TeamStore(app.files, app.safe, SHANQUE.scope, who.id);
  const page = (project = null) => pages.open('TeamPage', {
    teamId, kind: project === null ? 'members' : 'project', itemId: project?.project ?? '',
  });
  return { ...team, teamId, grants, posts, previews, server, current, prepare, store, page };
}

test('leaving a team checks for an owner, a last lead and projects that would be empty', async () => {
  const owner = await example('lin');
  assert.equal((await owner.prepare(null)).reason, 'team-owner');
  assert.equal((await owner.prepare(owner.checkout.project)).reason, 'last-lead');
  assert.equal(owner.posts.length, 0);

  const { prepare, grants, who, checkout, posts } = await example();
  const id = checkout.project;
  const asked = await prepare(null);
  grants.set(id, [{ accountId: who.id, role: 'lead' }]);
  assert.equal((await asked.confirm()).reason, 'changed');
  assert.equal((await prepare(id)).reason, 'last-member');
  assert.deepEqual((await prepare(null)).projects.filter((p) => p.willEmpty).map((p) => p.id), [id]);
  assert.equal(posts.length, 1);
});

test('owners see the website only for a hosted team and suspended members still count', async () => {
  const { prepare, current, posts } = await example('lin');
  const problem = await prepare(null);
  const open = current();
  const text = (hosted, language = 'zh', project = null) =>
    teamLeaveText(open, project, { problem }, language, hosted);
  const self = open.team.content.people.find((p) => p.accountId === open.server.accountId);
  const other = open.team.content.people.find((p) => p.accountId !== open.server.accountId);
  open.team.content.people = [self, { ...other, status: 'suspended' }];
  assert.match(text(true).message, /先移出其他成员/);
  assert.equal(text(true).dissolve, '去官网解散');
  assert.equal(text(true).action, '');
  assert.equal(text(false).dissolve, undefined);
  assert.equal(text(true, 'en', 'project').dissolve, undefined);
  open.team.content.people = [self];
  assert.match(text(true).message, /只有你一个人，不用转让/);
  assert.match(text(true, 'en').message, /only member/);
  assert.equal(text(true, 'en').dissolve, 'Dissolve on the website');
  open.team.content.people = [];
  assert.doesNotMatch(text(true).message, /只有你一个人/);
  assert.equal(posts.length, 0);
});

function projects(count) {
  return Array.from({ length: count }, (_, i) => ({
    id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`, code: `P-${i}`,
    role: i % 2 === 0 ? 'lead' : 'member', memberCount: i === count - 1 ? 1 : 3, willEmpty: i === count - 1,
  }));
}

test('119 projects take one preview and one explicit confirmation', async () => {
  const { teamId, app, page, pages, server, posts, previews, world, current } = await example();
  const members = page();
  const path = `/api/v1/teams/${teamId}/leave`;
  server.projects = () => projects(119);
  const start = world.seen.length;
  await members.askToLeave();
  assert.deepEqual(world.seen.slice(start).map((r) => r.path), [`${path}/preview`]);
  const message = look(pages, members);
  for (const { code, role, memberCount } of projects(119)) {
    has(message, `${code} · ${role === 'lead' ? '负责人' : '成员'} · ${memberCount} 人`);
  }
  has(message, '负责人', '成员', '3 人', '没有成员', 'P-118', '确认退出团队');
  assert.ok(message.indexOf('P-118') > message.indexOf('没有成员'));
  assert.ok(message.indexOf('P-118') < message.indexOf('退出后仍有成员的项目'));
  pages.language = 'en';
  has(look(pages, members), 'P-118 · Lead · 1 member', 'P-117 · Member · 3 members', 'no members');
  assert.equal(posts.length, 0);
  assert.ok(!JSON.stringify([members.leaving, app.states, app.logged]).includes(previews[0].scopeToken));
  await app.pass(600);
  await Promise.all([members.confirmLeave(), members.confirmLeave()]);
  assert.deepEqual(world.seen.slice(start).map(({ method, path, body }) => [method, path, JSON.parse(body)]), [
    ['POST', `${path}/preview`, {}],
    ['POST', `${path}/confirm`, { scopeToken: previews[0].scopeToken }],
  ]);
  assert.equal(current(), null);
});

test('a team with no projects can still be left after reviewing an empty list', async () => {
  const { server, page, app, pages, posts } = await example();
  server.projects = () => [];
  const team = page();
  await team.askToLeave();
  has(look(pages, team), '没有参与的项目', '确认退出团队');
  assert.equal(posts.length, 0);
  await app.pass(600);
  await team.confirmLeave();
  assert.equal(posts.length, 1);
});

test('a membership change needs a new preview and a second explicit choice', async () => {
  const { app, server, posts, previews, page, pages, current, teamId, store } = await example();
  const rows = projects(3);
  server.projects = () => rows;
  const team = page();
  await team.askToLeave();
  rows[1].memberCount++;
  await app.pass(600);
  await team.confirmLeave();
  has(look(pages, team), '重新确认');
  hasNot(look(pages, team), '确认退出团队');
  assert.ok(current().team.content);
  assert.equal(await store.departure(teamId), null);
  await team.confirmLeave();
  press(team, '返回');
  await team.askToLeave();
  has(look(pages, team), '4 人');
  assert.equal(posts.length, 1);
  await app.pass(600);
  await team.confirmLeave();
  assert.equal(current(), null);
  assert.deepEqual(posts.map((r) => JSON.parse(r.body).scopeToken), previews.map((p) => p.scopeToken));
});

test('a malformed scope never becomes a partial or empty confirmation', async () => {
  const { prepare, server, posts } = await example();
  const [row, other] = projects(2);
  for (const bad of [null, { id: row.id }, { id: 'bad' }, { code: '' }, { role: 'owner' }, { memberCount: 0 },
    { memberCount: 1.5 }, { willEmpty: false }, { willEmpty: 1 }]) {
    server.preview = () => reply(200, { projects: [row, bad && { ...other, ...bad }], scopeToken: 'sample' });
    assert.ok((await prepare(null)).reason);
  }
  for (const body of [{ projects: null, scopeToken: 'sample' }, { projects: [] }, { projects: [], scopeToken: '' }]) {
    server.preview = () => reply(200, body);
    assert.ok((await prepare(null)).reason);
  }
  assert.equal(posts.length, 0);
});

test('an old server cannot fall back to a direct leave or clear the team', async () => {
  const { app, server, prepare, current, store, teamId, posts } = await example();
  server.preview = () => reply(404, 'Not Found');
  const start = app.asked.length;
  const problem = await prepare(null);
  assert.equal(problem.reason, 'leave-unsupported');
  const text = (lang) => teamLeaveText(current(), null, { problem }, lang);
  assert.equal(text('zh').message, '这台服务器还不支持在手机上退出团队。请在电脑上退出，或请管理员更新服务器。');
  assert.equal(text('en').message,
    'This server doesn’t support leaving a team from your phone yet. Leave from your computer, or ask an admin to update the server.');
  assert.equal(text('en').action, '');
  assert.deepEqual(app.asked.slice(start).map((line) => line.split(' ')[1]),
    [`/api/v1/teams/${teamId}/leave/preview`, '/api/v1/teams']);
  assert.equal(posts.length, 0);
  assert.ok(current().team.content);
  assert.ok((await store.read(teamId)).keys.device);
});

test('switching teams, signing back in as the same account or closing discards the preview', async () => {
  const { app, who, page, prepare, posts, teamId } = await example();
  const first = await prepare(null);
  await app.desk.choose(SHANQUE.id, '');
  await app.desk.choose(SHANQUE.id, teamId);
  assert.equal((await first.confirm()).reason, 'changed');
  const second = await prepare(null);
  await app.use(SHANQUE, null);
  await app.use(SHANQUE, who);
  assert.equal((await second.confirm()).reason, 'changed');
  app.seat.sessionGeneration = 1;
  const third = await prepare(null);
  app.seat.sessionGeneration++;
  assert.equal((await third.confirm()).reason, 'changed');
  const members = page();
  await members.askToLeave();
  const stale = members.leaving.preview;
  members.aboutToDisappear();
  assert.equal((await stale.confirm()).reason, 'changed');
  assert.equal(posts.length, 0);
});

test('a different device or a cancelled preview never authorizes a team leave', async () => {
  const { app, page, pages, current, posts } = await example();
  const stale = current();
  stale.team.deviceId = projects(1)[0].id;
  const before = app.asked.length;
  assert.equal((await app.desk.prepareLeave(stale, null)).reason, 'changed');
  assert.equal(app.asked.length, before);
  for (const close of [true, false]) {
    const members = page();
    let release;
    app.delay = ({ path }) => path.endsWith('/leave/preview') && new Promise((resolve) => { release = resolve; });
    const pending = members.askToLeave();
    await until(() => release !== undefined);
    if (close) press(members, '取消');
    else app.seat.sessionGeneration++;
    release();
    await pending;
    hasNot(look(pages, members), '确认退出团队');
    await app.pass(600);
    await members.confirmLeave();
    assert.equal(posts.length, 0);
  }
});

test('time in transit counts towards the five minutes of a team leave preview', async () => {
  const { app, prepare, posts, current } = await example();
  await app.desk.setInFront(false);
  let delay = 5 * MINUTE;
  app.delay = ({ path }) => path.endsWith('/leave/preview') ? app.pass(delay) : null;
  assert.equal((await prepare(null)).reason, 'changed');
  delay = 10_000;
  const preview = await prepare(null);
  await app.pass(5 * MINUTE - delay);
  assert.equal((await preview.confirm()).reason, 'changed');
  assert.equal(posts.length, 0);
  assert.ok(current().team.content);
});

test('a scope change requires review even when membership counts stay the same', async () => {
  const { prepare, server, previews, posts, current } = await example();
  const first = await prepare(null);
  const confirm = server.confirm;
  // A change of member identity can leave all the displayed counts and roles intact.
  server.confirm = () => reply(409, { error: 'leave_scope_changed' });
  assert.equal((await first.confirm()).reason, 'changed');
  server.confirm = confirm;
  assert.equal((await first.confirm()).reason, 'changed');
  assert.ok(current().team.content);
  const second = await prepare(null);
  assert.deepEqual(previews[0].projects, previews[1].projects);
  assert.equal(posts.length, 1);
  assert.equal(await second.confirm(), null);
  assert.deepEqual(posts.map((r) => JSON.parse(r.body).scopeToken), previews.map((p) => p.scopeToken));
});

test('after five minutes even an unused confirmation must be replaced', async () => {
  const { app, page, pages, posts, prepare, server } = await example();
  await app.desk.setInFront(false);
  const members = page();
  await members.askToLeave();
  const stale = members.leaving.preview;
  await app.pass(5 * MINUTE);
  hasNot(look(pages, members), '确认退出团队');
  assert.equal((await stale.confirm()).reason, 'changed');
  assert.equal(posts.length, 0);
  const next = await prepare(null);
  await app.pass(5 * MINUTE - 1);
  server.leave = () => reply(409, { error: 'leave_scope_changed' });
  const sent = next.confirm();
  assert.equal((await next.confirm()).reason, 'changed');
  assert.equal((await sent).reason, 'changed');
  assert.equal(posts.length, 1);
});

test('a rate limit on either step respects Retry-After without an automatic replay', async () => {
  for (const preview of [true, false]) {
    const { app, prepare, server, posts, store, teamId } = await example();
    await app.desk.setInFront(false);
    const step = preview ? 'preview' : 'confirm';
    const original = server[step];
    server[step] = () => reply(429, { error: 'rate_limited', retryAfter: 1 }, { 'retry-after': '12' });
    const first = await prepare(null);
    assert.equal((preview ? first : await first.confirm()).reason, 'too-often');
    server[step] = original;
    const count = app.asked.length;
    await app.pass(11999);
    assert.equal((await prepare(null)).reason, 'too-often');
    await app.pass(1);
    assert.equal(app.asked.length, count);
    assert.equal(await store.departure(teamId), null);
    assert.ok((await prepare(null)).confirm);
    assert.equal(posts.length, preview ? 0 : 1);
  }
});

test('a 401 never causes the account session to resend either team leave step', async () => {
  await withPhone(async ({ server, phone }) => {
    await phone.signIn();
    const api = new TeamApi((request) => phone.session.request(request));
    const teamId = projects(1)[0].id;
    const start = server.seen.length;
    server.answer = () => reply(401, { error: 'invalid_token' });
    await assert.rejects(api.previewTeamLeave(teamId, () => true), { status: 401 });
    await assert.rejects(api.confirmTeamLeave(teamId, server.accountId, 'sample', () => true), { status: 401 });
    assert.deepEqual(server.seen.slice(start).map((r) => r.path),
      [`/api/v1/teams/${teamId}/leave/preview`, `/api/v1/teams/${teamId}/leave/confirm`]);
  });
});

test('a refusal stops without asking again or cleaning up', async () => {
  const { server, app, prepare, current, store, teamId } = await example();
  for (const [status, error, reason] of [
    [401, 'invalid_token', 'sign-in'], [403, 'device_not_allowed', 'not-allowed'],
    [409, 'team_owner', 'team-owner'], [409, 'restore_replay_mode', 'restoring'],
    [409, 'leave_scope_unavailable', 'refused'],
  ]) {
    const question = await prepare(null);
    const start = app.asked.length;
    server.leave = () => reply(status, { error });
    assert.equal((await question.confirm()).reason, reason);
    assert.equal(app.asked.length, start + 1);
    assert.equal(await store.departure(teamId), null);
    assert.ok(current().team.content);
  }
});

test('leaving a team or project never assumes that tasks are running', async () => {
  const { page, current, settlement } = await example();
  for (const project of [null, settlement]) {
    const opened = page(project);
    await opened.askToLeave();
    assert.equal(opened.leaving.stage, 'confirm');
    for (const hosted of [false, true]) {
      for (const language of ['zh-CN', 'en']) {
        const text = teamLeaveText(current(), project?.project ?? null, opened.leaving, language, hosted);
        assert.match(text.message, language === 'en' ? /Undelivered code/ : /未交付的代码/);
        assert.doesNotMatch(text.message, /任务|task/i);
      }
    }
    press(opened, '取消');
  }
});

test('only an explicit choice after reading the consequences sends a leave', async () => {
  assert.equal(TEAM_INSTANCES, false);
  const { page, pages, app, teamId, posts, store, previews } = await example();
  const members = page();
  press(members, '退出团队');
  await until(() => labels(members).includes('确认退出团队'));
  has(look(pages, members), '支付组', '保留', '未交付', '这台手机');
  press(members, '取消');
  assert.equal(posts.length, 0);
  press(members, '退出团队');
  await until(() => labels(members).includes('确认退出团队'));
  await app.pass(250);
  press(members, '确认退出团队');
  assert.equal(posts.length, 0);
  await app.pass(350);
  press(members, '确认退出团队');
  await until(() => teamInUse(app.desk.state(), teamId) === null);
  assert.deepEqual(posts.map(({ method, path, body }) => [method, path, body]),
    [['POST', `/api/v1/teams/${teamId}/leave/confirm`, JSON.stringify({ scopeToken: previews[1].scopeToken })]]);
  assert.deepEqual(await store.teams(), []);
});

test('a lead leaving one project keeps every other project, the team and other accounts across restart', async () => {
  const { page, pages, app, world, who, lin, teamId, settlement, checkout, posts, store } = await example();
  const projectId = settlement.project;
  const rule = await world.write(settlement, { name: 'Settlement rule', body: 'Only for this project.' });
  await world.activate(settlement, [rule]);
  await app.desk.refresh();
  const others = [
    new TeamStore(app.files, app.safe, SHANQUE.scope, lin.id),
    new TeamStore(app.files, app.safe, OFFICIAL.scope, who.id),
  ];
  const before = await store.read(teamId);
  assert.ok(before.keys.scopes.has(projectId));
  assert.ok(before.content.includes('Settlement rule'));
  for (const other of others) await other.writeKeys(teamId, before.keys);
  pages.language = 'en';
  const project = page(settlement);
  press(project, 'Leave project');
  await until(() => labels(project).includes('Confirm and leave project'));
  has(look(pages, project), '结算服务', 'stay in the team', 'Undelivered code stays on your computers');
  await app.pass(600);
  press(project, 'Confirm and leave project');
  await until(() => pages.did.includes('open the home'));
  assert.deepEqual(posts.map(({ method, path, body }) => [method, path, body]),
    [['POST', `/api/v1/teams/${teamId}/projects/${projectId}/leave`, '{}']]);
  const saved = await store.read(teamId);
  assert.equal(saved.keys.device.id, before.keys.device.id);
  assert.equal(saved.keys.scopes.has(projectId), false);
  assert.equal(saved.rows.scopes.has(projectId), false);
  assert.equal(saved.content.includes(projectId), false);
  assert.equal(saved.content.includes('Settlement rule'), false);
  for (const scope of ['', checkout.project]) {
    assert.deepEqual(saved.rows.scopes.get(scope), before.rows.scopes.get(scope));
    assert.deepEqual([...saved.keys.scopes.get(scope).keys.values()].map((key) => key.bytes()),
      [...before.keys.scopes.get(scope).keys.values()].map((key) => key.bytes()));
  }
  for (const other of others) assert.ok((await other.read(teamId)).keys.scopes.has(projectId));
  app.start();
  await app.use(SHANQUE, who);
  assert.deepEqual(app.team().content.projects.map((p) => p.id), [checkout.project]);
  assert.equal(posts.length, 1);
});

test('a server refusal names the affected project and requires a fresh confirmation to retry', async () => {
  const { app, pages, page, checkout, server, posts, current, store, teamId } = await example();
  const project = page(checkout);
  server.leave = () => reply(409, { error: 'last_lead', projectIds: [checkout.project] });
  press(project, '退出项目');
  await until(() => labels(project).includes('确认退出项目'));
  await app.pass(600);
  press(project, '确认退出项目');
  await until(() => look(pages, project).includes('唯一的负责人'));
  has(look(pages, project), '收银台', '其他项目成员');
  hasNot(look(pages, project), '确认退出项目');
  assert.equal(current().team.content.projects.length, 2);
  assert.equal(await store.departure(teamId), null);
  assert.equal(posts.length, 1);
  press(project, '返回');
  press(project, '退出项目');
  await until(() => labels(project).includes('确认退出项目'));
  assert.equal(posts.length, 1);
});

test('invalid project IDs, restore, broken grants, a changed role and a failed pre-write send nothing', async () => {
  const { prepare, world, grants, who, checkout, app, posts, current } = await example();
  const id = checkout.project;
  assert.equal((await prepare('')).reason, 'changed');
  world.isRestoring = true;
  assert.equal((await prepare(id)).reason, 'restoring');
  world.isRestoring = false;
  const members = grants.get(id);
  grants.set(id, [{ accountId: who.id, role: 'member' }, { accountId: who.id, role: 'lead' }]);
  assert.equal((await prepare(id)).reason, 'changed');
  grants.set(id, [{ accountId: who.id, role: 'invalid' }]);
  assert.equal((await prepare(id)).reason, 'unreached');
  grants.set(id, members);
  const first = await prepare(id);
  for (const member of members) member.role = member.accountId === who.id ? 'lead' : 'member';
  assert.equal((await first.confirm()).reason, 'last-lead');
  for (const member of members) member.role = 'member';
  app.files.fails = (step) => step.startsWith('write ') && step.endsWith('/leave.json');
  assert.equal((await (await prepare(id)).confirm()).reason, 'cannot-keep');
  assert.equal(posts.length, 0);
  assert.equal(current().team.content.projects.length, 2);
});

test('a confirmation cannot follow a switch of account or server, or be used twice', async () => {
  const { prepare, app, lin, who, posts, checkout } = await example();
  const first = await prepare(null);
  const second = await prepare(null);
  await app.use(OFFICIAL, who);
  assert.equal((await first.confirm()).reason, 'changed');
  await app.use(SHANQUE, lin);
  assert.equal((await second.confirm()).reason, 'changed');
  assert.equal(posts.length, 0);
  await app.use(SHANQUE, who);
  const third = await prepare(checkout.project);
  const sent = third.confirm();
  assert.equal((await third.confirm()).reason, 'changed');
  assert.equal(await sent, null);
  assert.equal(posts.length, 1);
});

test('an unreadable receipt or 404 cannot remove a membership that is still listed', async () => {
  const { server, lin, who, posts, prepare, current, store, teamId } = await example();
  for (const answer of [
    reply(201, { accountId: who.id, status: 'removed' }),
    reply(200, { accountId: lin.id, status: 'removed' }),
    reply(200, { status: 'active' }),
    reply(404, { error: 'not_found' }),
  ]) {
    server.leave = () => answer;
    assert.ok((await (await prepare(null)).confirm()).reason);
    assert.equal(await store.departure(teamId), null);
    assert.equal(current().team.content.projects.length, 2);
  }
  assert.equal(posts.length, 4);
});

async function disconnectBeforeLeave(team, projectId, preview = null) {
  const { app, prepare, posts, store, teamId } = team;
  const question = preview ?? await prepare(projectId);
  app.files.waits = (step) => {
    if (step.startsWith('write ') && step.endsWith('/leave.json')) {
      app.broken = () => new Error('offline');
    }
  };
  assert.equal((await question.confirm()).reason, 'unreached');
  assert.equal(app.asked.filter((path) => path.endsWith(projectId === null ? '/leave/confirm' : '/leave')).length, 1);
  assert.equal(posts.length, 0);
  assert.deepEqual(await store.departure(teamId), { projectId, confirmed: false });
  if (projectId === null) {
    const token = team.previews.at(-1).scopeToken;
    assert.ok(!JSON.stringify([app.states, app.logged]).includes(token));
    for (const bytes of app.files.all.values()) assert.ok(!Buffer.from(bytes).includes(token));
  }
  app.files.waits = () => null;
  app.broken = null;
}

test('switching accounts or timing out during the pending write prevents dispatch', async () => {
  for (const expire of [false, true]) {
    const { app, lin, prepare, teamId, store, posts } = await example();
    const first = await prepare(null);
    app.files.waits = (step) => {
      if (step.startsWith('write ') && step.endsWith('/leave.json')) {
        if (expire) app.now += 5 * MINUTE;
        else app.seat = { scope: SHANQUE.scope, accountId: lin.id };
      }
    };
    assert.equal((await first.confirm()).reason, 'changed');
    assert.equal(posts.length, 0);
    assert.equal(await store.departure(teamId), null);
    assert.ok((await store.read(teamId)).keys.device);
  }
});

test('a missing receipt on a 503 leaves the team intact and verifies the list', async () => {
  const { app, teamId, store, prepare, server } = await example();
  const before = await store.read(teamId);
  server.leave = () => reply(503, { error: 'unavailable' });
  assert.ok((await (await prepare(null)).confirm()).reason);
  assert.ok(app.asked.at(-1).endsWith(' /api/v1/teams'));
  const after = await store.read(teamId);
  assert.equal(after.keys.device.id, before.keys.device.id);
  assert.equal(after.content, before.content);
});

test('an undelivered team leave keeps local data through a restore and restart', async () => {
  const team = await example();
  const { app, who, world, posts, current, teamId, store, checkout, settlement } = team;
  const before = await store.read(teamId);
  await disconnectBeforeLeave(team, null);
  world.isMember = () => false;
  world.isRestoring = true;
  await app.desk.refresh();
  world.isRestoring = false;
  app.now += HOUR;
  app.start();
  await app.use(SHANQUE, who);
  await app.desk.setInFront(true);
  const held = await store.read(teamId);
  assert.equal(held.keys.device?.id, before.keys.device.id);
  assert.equal(held.content, before.content);
  for (const scope of ['', checkout.project, settlement.project]) {
    assert.deepEqual(held.rows.scopes.get(scope), before.rows.scopes.get(scope));
    assert.deepEqual([...held.keys.scopes.get(scope).keys.values()].map((key) => key.bytes()),
      [...before.keys.scopes.get(scope).keys.values()].map((key) => key.bytes()));
  }
  assert.equal(current().team.content, null);
  delete world.isMember;
  await app.desk.refresh();
  assert.equal(current().team.content.projects.length, 2);
  assert.equal(await store.departure(teamId), null);
  assert.equal((await store.read(teamId)).rows.missedAt, 0);
  assert.equal(posts.length, 0);
});

test('a listed team can report a restore when settling an undelivered leave', async () => {
  const team = await example();
  const { app, world, teamId, store } = team;
  await disconnectBeforeLeave(team, null);
  const answer = world.answer;
  world.answer = (request) => request.path.includes(`${teamId}/chain/`)
    ? reply(409, { error: 'restore_replay_mode' }) : answer(request);
  world.seen.length = 0;
  await app.desk.refresh();
  assert.equal(await store.departure(teamId), null);
  assert.equal((await store.read(teamId)).rows.missedAt, app.now);
  assert.equal(world.seen.filter(({ path }) => path === '/api/v1/teams').length, 1);
});

test('a listed team with an unreadable record keeps its restore date after an undelivered leave', async () => {
  const team = await example();
  const { app, world, teamId, store, current, posts } = team;
  const before = await store.read(teamId);
  await disconnectBeforeLeave(team, null);
  const answer = world.answer;
  world.isMember = () => false;
  world.answer = (request) => request.path.includes(`${teamId}/chain/`)
    ? reply(409, { error: 'restore_replay_mode' }) : answer(request);
  await app.desk.refresh();
  const missed = app.now;
  assert.equal((await store.read(teamId)).rows.missedAt, missed);

  app.now += DAY;
  delete world.isMember;
  world.answer = (request) => request.path.includes(`${teamId}/chain/`)
    ? reply(503, { error: 'unavailable' }) : answer(request);
  await app.desk.refresh();
  assert.equal(await store.departure(teamId), null);
  assert.equal((await store.read(teamId)).rows.missedAt, missed);

  world.isMember = () => false;
  world.answer = answer;
  await app.desk.refresh();
  const held = await store.read(teamId);
  assert.equal(held.rows.missedAt, missed);
  assert.equal(held.keys.device?.id, before.keys.device.id);
  assert.equal(held.content, before.content);
  assert.deepEqual(held.rows.scopes, before.rows.scopes);
  assert.equal(current().team.farewell, null);
  assert.equal(current().team.isRestoring, true);

  delete world.isMember;
  await app.desk.refresh();
  assert.equal((await store.read(teamId)).rows.missedAt, 0);
  assert.equal(current().team.content.projects.length, 2);
  assert.equal(posts.length, 0);
});

test('the team record can report a restore during a pending team or project leave', async () => {
  for (const project of [false, true]) {
    const team = await example();
    const { app, world, who, checkout, store, teamId, posts } = team;
    await disconnectBeforeLeave(team, project ? checkout.project : null);
    world.isMember = () => false;
    world.answer = ({ path }) => path.includes(`${teamId}/chain/`)
      ? reply(409, { error: 'restore_replay_mode' }) : null;
    await app.desk.refresh();
    assert.equal((await store.read(teamId)).rows.missedAt, app.now);
    world.answer = null;
    app.now += HOUR;
    app.start();
    await app.use(SHANQUE, who);
    await app.desk.setInFront(true);
    assert.ok((await store.read(teamId)).keys.device);
    assert.equal(posts.length, 0);
  }
});

test('a restore elsewhere neither blocks a project leave nor hides a confirmed absence', async () => {
  const team = await example();
  const { app, world, checkout, store, teamId, prepare, posts } = team;
  const other = {
    id: '33333333-3333-4333-8333-333333333333', name: 'Other', role: 'member', restoreReplayMode: true,
  };
  const answer = world.answer;
  world.answer = (request, who) => {
    if (request.method !== 'GET' || request.path !== '/api/v1/teams') return answer(request);
    const { teams } = JSON.parse(world.route(request, who).body);
    return reply(200, { teams: [...teams, other] });
  };
  assert.equal(typeof (await prepare(checkout.project)).confirm, 'function');
  await disconnectBeforeLeave(team, null);
  app.logged.length = 0;
  world.isMember = () => false;
  await app.desk.refresh();
  assert.deepEqual(app.logged, []);
  assert.equal((await store.teams()).includes(teamId), false);
  assert.equal(posts.length, 0);
});

test('a lost reply followed by a restore keeps the team hidden for a week without replay', async () => {
  const { app, who, world, posts, current, server, prepare, teamId, store, pages } = await example();
  const accepted = server.leave;
  server.leave = () => {
    accepted(null);
    world.isRestoring = true;
    throw new Error('lost receipt');
  };
  assert.ok((await (await prepare(null)).confirm()).reason);
  assert.equal(current().team.content, null);
  assert.ok((await store.read(teamId)).keys.device);
  has(look(pages, pages.open('TeamHomePage')), '还无法确认是否已退出');
  app.start();
  await app.use(SHANQUE, who);
  assert.equal(current().team.content, null);
  world.isRestoring = false;
  app.now += 7 * DAY - 10 * MINUTE;
  await app.desk.setInFront(true);
  assert.ok((await store.read(teamId)).keys.device);
  app.now += 10 * MINUTE - 1;
  await app.desk.refresh();
  assert.ok(current());
  assert.equal(current().team.content, null);
  assert.ok((await store.read(teamId)).keys.device);
  app.now++;
  await app.desk.refresh();
  assert.equal(current(), null);
  assert.deepEqual(await store.teams(), []);
  assert.equal(posts.length, 1);
});

test('an unresolved project leave hides only that project and comes back if the change failed', async () => {
  const { prepare, server, checkout, settlement, posts, current, app, world, teamId, store } = await example();
  const answer = world.answer;
  server.leave = () => {
    world.answer = async () => { throw new Error('offline'); };
    throw new Error('offline');
  };
  assert.ok((await (await prepare(checkout.project)).confirm()).reason);
  assert.deepEqual(current().team.content.projects.map((p) => p.id), [settlement.project]);
  assert.ok((await store.read(teamId)).keys.scopes.has(checkout.project));
  world.answer = answer;
  await app.desk.refresh();
  assert.equal(current().team.content.projects.length, 2);
  assert.equal(await store.departure(teamId), null);
  assert.equal(posts.length, 1);
});

test('a failed cache write after leaving a project resumes locally before an offline read', async () => {
  const { app, who, posts, current, prepare, store, teamId, settlement, checkout } = await example();
  const id = settlement.project;
  const question = await prepare(id);
  app.files.fails = (step) => step.startsWith('write ') && step.endsWith('/content');
  assert.equal((await question.confirm()).reason, 'cannot-keep');
  assert.deepEqual(await store.departure(teamId), { projectId: id, confirmed: true });
  assert.deepEqual(current().team.content.projects.map((p) => p.id), [checkout.project]);
  app.files.fails = () => false;
  app.start();
  await app.use(SHANQUE, who);
  assert.deepEqual(current().team.content.projects.map((p) => p.id), [checkout.project]);
  assert.equal((await store.read(teamId)).content.includes(id), false);
  assert.equal(await store.departure(teamId), null);
  assert.equal(posts.length, 1);
});

test('a team cleanup that was interrupted never exposes the old team or erases a different one', async () => {
  const { app, server, prepare, current, teamId, store, who, lin, posts } = await example();
  const saved = await store.read(teamId);
  const other = new TeamStore(app.files, app.safe, SHANQUE.scope, lin.id);
  const anotherTeam = '33333333-3333-4333-8333-333333333333';
  await other.writeKeys(teamId, saved.keys);
  await store.writeKeys(anotherTeam, saved.keys);
  const accept = server.leave;
  server.leave = () => {
    app.safe.isLocked = true;
    return accept(null);
  };
  assert.equal((await (await prepare(null)).confirm()).reason, 'cannot-keep');
  assert.equal(current().team.content, null);
  assert.deepEqual(await store.departure(teamId), { projectId: null, confirmed: true });
  app.safe.isLocked = false;
  app.start();
  await app.use(SHANQUE, who);
  assert.equal(current(), null);
  assert.deepEqual(await store.teams(), [anotherTeam]);
  assert.equal((await store.read(anotherTeam)).keys.device.id, saved.keys.device.id);
  assert.equal((await other.read(teamId)).keys.device.id, saved.keys.device.id);
  assert.equal(posts.length, 1);
});

test('a delayed check cannot open a question on another page or after cancellation', async () => {
  const { pages, page, app, posts, checkout, settlement } = await example();
  const project = page(checkout);
  let release;
  app.delay = ({ path }) => path.endsWith('/members') && new Promise((resolve) => { release = resolve; });
  const waiting = project.askToLeave();
  await until(() => release !== undefined);
  press(project, '取消');
  project.itemId = settlement.project;
  release();
  await waiting;
  hasNot(look(pages, project), '确认退出项目');
  app.delay = null;
  await project.askToLeave();
  has(look(pages, project), '结算服务', '确认退出项目');
  await app.pass(600);
  project.itemId = checkout.project;
  await project.confirmLeave();
  assert.equal(posts.length, 0);
});

test('the team owner can still leave a project with another lead', async () => {
  const { page, pages, prepare, settlement, posts } = await example('lin');
  const team = page();
  await team.askToLeave();
  has(look(pages, team), '团队所有者', '转让');
  hasNot(look(pages, team), '确认退出团队');
  const leave = await prepare(settlement.project);
  assert.equal(await leave.confirm(), null);
  assert.equal(posts.length, 1);
});

test('an absent project cannot stand in for a lost receipt, even after another sync and restart', async () => {
  const { server, app, who, current, prepare, posts, store, teamId, checkout, settlement } = await example();
  const accepted = server.leave;
  server.leave = (id) => {
    accepted(id);
    throw new Error('lost reply');
  };
  const id = checkout.project;
  const original = (await store.read(teamId)).keys.scopes.get(id);
  assert.equal((await (await prepare(id)).confirm()).reason, 'unreached');
  await app.desk.refresh();
  app.start();
  await app.use(SHANQUE, who);
  assert.deepEqual(current().team.content.projects.map((p) => p.id), [settlement.project]);
  await app.desk.setInFront(true);
  const held = await store.read(teamId);
  assert.equal(held.content.includes('收银台'), false);
  assert.deepEqual([...held.keys.scopes.get(id).keys.values()].map((key) => key.bytes()),
    [...original.keys.values()].map((key) => key.bytes()));
  assert.equal(posts.length, 1);
  checkout.out.delete(who.id);
  await app.desk.refresh();
  assert.ok(current().team.content.projects.some((p) => p.id === id && p.name === '收银台'));
});

test('the empty project warning precedes confirmation and a later role change stops submission', async () => {
  const { app, page, pages, who, grants, posts, checkout, settlement, server } = await example();
  grants.set(checkout.project, [{ accountId: who.id, role: 'lead' }]);
  const team = page();
  await team.askToLeave();
  has(look(pages, team), '退出团队「支付组」', '没有成员', '项目恢复码', '收银台', '确认退出团队');
  assert.equal(posts.length, 0);
  server.confirm = () => reply(409, { error: 'last_lead', projectIds: [settlement.project] });
  await app.pass(600);
  await team.confirmLeave();
  has(look(pages, team), '唯一的负责人', '结算服务');
  assert.equal(posts.length, 1);
});

test('the default-off gate exposes no leave button even with cached team pages', async () => {
  const { pages, page, checkout, app, posts } = await example();
  pages.parts.TEAM_INSTANCES = false;
  pages.load('pages/TeamPage.ets');
  const before = app.asked.length;
  for (const opened of [page(), page(checkout)]) {
    hasNot(look(pages, opened), '退出团队', '退出项目');
    await opened.askToLeave();
    assert.equal(opened.leaving, null);
  }
  assert.equal(app.asked.length, before);
  assert.equal(posts.length, 0);
});

test('refresh finishes a confirmed team cleanup even without the account server', async () => {
  const { app, server, prepare, current, store, posts } = await example();
  const accept = server.leave;
  server.leave = () => {
    app.safe.isLocked = true;
    return accept(null);
  };
  assert.equal((await (await prepare(null)).confirm()).reason, 'cannot-keep');
  app.safe.isLocked = false;
  app.broken = () => new Error('offline');
  await app.desk.refresh();
  assert.equal(current(), null);
  assert.deepEqual(await store.teams(), []);
  assert.equal(posts.length, 1);
});

test('locking or switching accounts invalidates a visible confirmation', async () => {
  const { app, page, posts, lin, checkout } = await example();
  const project = page(checkout);
  await project.askToLeave();
  assert.equal(project.leaving.stage, 'confirm');
  project.security.locked = true;
  project.checkLeaveScope();
  project.security.locked = false;
  await app.pass(600);
  await project.confirmLeave();
  assert.equal(project.leaving, null);
  await project.askToLeave();
  project.account.reading.account = lin;
  project.checkLeaveScope();
  await app.pass(600);
  await project.confirmLeave();
  assert.equal(project.leaving, null);
  assert.equal(posts.length, 0);
});

test('a pending project check does not postpone a verified removal from the whole team', async () => {
  const { world, who, app, checkout, prepare, current, server, store, teamId, posts } = await example();
  const answer = world.answer;
  server.leave = () => {
    world.answer = async () => { throw new Error('offline'); };
    throw new Error('lost reply');
  };
  assert.ok((await (await prepare(checkout.project)).confirm()).reason);
  assert.equal(current().team.departure.projectId, checkout.project);
  world.answer = answer;
  world.out.add(who.id);
  await app.desk.refresh();
  assert.equal(current().team.farewell.reason, 'removed');
  assert.equal(current().team.content, null);
  assert.equal((await store.read(teamId)).keys.device, null);
  assert.equal(await store.departure(teamId), null);
  assert.equal(posts.length, 1);
});

test('a team update required on confirmation does not clear membership or hide the saved team', async () => {
  const { prepare, current, store, teamId, world } = await example();
  const before = current().team.content;
  const preview = await prepare(null);
  world.answer = async () => reply(426, { error: 'client_upgrade_required' });
  assert.equal((await preview.confirm()).reason, 'update-required');
  assert.equal(await store.departure(teamId), null);
  assert.deepEqual(current().team.content, before);
  assert.equal(current().team.updateRequired, true);
  assert.deepEqual(world.alarms, []);
});

test('an upgrade during leave verification keeps the project unconfirmed', async () => {
  const team = await example();
  const project = team.page(team.checkout);
  await disconnectBeforeLeave(team, team.checkout.project);
  team.world.answer = async () => reply(426, { error: 'client_upgrade_required' });
  await team.app.desk.refresh();
  assert.equal(team.current().team.updateRequired, true);
  const view = look(team.pages, project);
  hasNot(view, '从这台手机上清掉');
  has(view, '更新', '还无法确认是否已退出');
});
