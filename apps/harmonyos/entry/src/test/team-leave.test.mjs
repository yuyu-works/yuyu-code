// Only an in-memory account server, phone and file vault take part in these requests.
import test from 'node:test';
import assert from 'node:assert/strict';
import { TEAM_INSTANCES, TeamStore, teamInUse } from '../../../yuyu_kit/src/main/ets/index.ts';
import { DAY, HOUR, MINUTE, reply } from '../../../yuyu_kit/src/test/company-server.mjs';
import { OFFICIAL, SHANQUE, soon, until } from '../../../yuyu_kit/src/test/team-app.mjs';
import { has, hasNot, labels, look, openTeam, press } from './team-pages.mjs';

async function example(name = 'chen') {
  const team = await openTeam(SHANQUE, name);
  const { world, app, who, pages, checkout, settlement } = team;
  const teamId = world.teamId;
  const grants = new Map([checkout, settlement].map((project) => [project.project, [...world.people.values()]
    .filter((person) => world.isMember(person.id) && world.isIn(project, person.id))
    .map((person) => ({ accountId: person.id, role: world.isLead(project, person.id) ? 'lead' : 'member' }))]));
  const posts = [];
  const server = {
    leave(projectId) {
      if (projectId === null) world.out.add(who.id);
      else world.projects.get(projectId).out.add(who.id);
      return reply(200, projectId === null ? { accountId: who.id, status: 'removed' } : { accountId: who.id });
    },
  };
  world.answer = async (request) => {
    const members = request.path.match(/\/projects\/([^/]+)\/members$/);
    if (members) return reply(200, { members: grants.get(members[1]) });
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
  return { ...team, teamId, grants, posts, server, current, prepare, store, page };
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
  assert.deepEqual((await prepare(null)).empty, ['收银台']);
  assert.equal(posts.length, 0);
});

async function manyProjects(count, usePage = false) {
  const team = await example();
  const { world, grants, checkout, app, prepare } = team;
  await app.desk.setInFront(false);
  await app.pass(MINUTE); // Let the initial sync expire before the first preview.
  const projects = Array.from({ length: count }, (_, i) => ({
    id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`, code: `P-${i}`,
  }));
  for (const { id } of projects) grants.set(id, grants.get(checkout.project));
  const answer = world.answer;
  const windows = [];
  const refused = [];
  let until = 0;
  world.answer = (request) => {
    if (app.now >= until) {
      windows.push([]);
      until = app.now + MINUTE;
    }
    if (windows.at(-1).push(request) > 120) {
      refused.push(windows.at(-1).length);
      return reply(429, { error: 'rate_limited', retryAfter: Math.ceil((until - app.now) / 1000) });
    }
    return request.path.endsWith('/projects') ? reply(200, { projects }) : answer(request);
  };
  const members = usePage ? team.page() : null;
  const question = members ? await members.askToLeave() : await prepare(null);
  assert.equal(windows[0].length, count + 2);
  return { ...team, question, projects, windows, refused, members };
}

for (const count of [2, 48, 49]) {
  test(`${count} projects share one request limit from preview through both checks and the leave POST`, async () => {
    const { app, posts, question, projects, store, teamId, windows, refused } = await manyProjects(count);
    const leaving = question.confirm();
    await soon();
    assert.deepEqual(refused, []);
    if (count > 2) {
      assert.equal(windows[0].length, 100);
      assert.equal(await store.departure(teamId), null);
      await app.pass(MINUTE - 1);
      assert.equal(windows.flat().length, 100);
      await app.pass(1);
      assert.equal(windows[1][0].path, '/api/v1/teams');
    }
    assert.equal(await leaving, null);
    assert.deepEqual(refused, []);
    const requests = windows.flat();
    const ids = projects.map(({ id }) => id);
    const reads = requests.filter(({ path }) => path.endsWith('/members'));
    assert.deepEqual(reads.map(({ path }) => path.split('/').at(-2)), [...ids, ...ids, ...ids.toReversed()]);
    assert.equal(requests.filter(({ path }) => path.endsWith('/projects')).length, count === 49 ? 4 : 3);
    const sizes = count === 2 ? [12] : count === 48 ? [100, 51] : [100, 55];
    assert.deepEqual(windows.map((requests) => requests.length), sizes);
    assert.equal(posts.length, 1);
    assert.equal(requests.at(-1), posts[0]);
    assert.equal(posts[0].method, 'POST');
  });
}

test('cancelling a leave during the request break releases the team without sending', async () => {
  const { app, members, posts, windows, store, teamId, current } = await manyProjects(48, true);
  await app.pass(600);
  const leaving = members.confirmLeave();
  await soon();
  assert.ok(labels(members).includes('取消'));
  press(members, '取消');
  await leaving;
  assert.equal(members.leaving, null);
  await app.pass(MINUTE);
  assert.equal(windows.length, 1);
  assert.equal(posts.length, 0);
  assert.equal(await store.departure(teamId), null);
  assert.ok(current().team.content);
});

test('switching accounts while waiting cannot send a leave or remove local data', async () => {
  const { app, lin, posts, question, store, teamId, windows } = await manyProjects(49);
  const leaving = question.confirm();
  await soon();
  assert.equal(windows[0].length, 100);
  await app.use(SHANQUE, lin);
  await app.pass(MINUTE);
  assert.ok((await leaving).reason);
  assert.equal(posts.length, 0);
  assert.equal(await store.departure(teamId), null);
  assert.ok((await store.read(teamId)).keys.device);
});

test('a refusal at dispatch keeps the team and explains the request limit without replay', async () => {
  const { app, members, pages, posts, server, store, teamId, current } = await manyProjects(48, true);
  server.leave = () => reply(429, { error: 'rate_limited', retryAfter: 10 });
  await app.pass(600);
  const leaving = members.confirmLeave();
  await soon();
  await app.pass(MINUTE);
  await leaving;
  has(look(pages, members), '过一会儿再试');
  assert.equal(posts.length, 1);
  assert.equal(await store.departure(teamId), null);
  assert.ok(current().team.content);
  assert.ok((await store.read(teamId)).keys.device);
});

test('a changed grant during the request break blocks a team leave', async () => {
  const { app, grants, question, projects, who, posts, windows } = await manyProjects(49);
  const leaving = question.confirm();
  await soon();
  assert.equal(windows[0].length, 100);
  grants.set(projects[0].id, [{ accountId: who.id, role: 'lead' }]);
  await app.pass(MINUTE);
  assert.equal((await leaving).reason, 'changed');
  assert.equal(posts.length, 0);
});

test('an ownership change during the request break blocks the leave before any more grant checks', async () => {
  const { app, question, world, posts, windows } = await manyProjects(48);
  const leaving = question.confirm();
  await soon();
  world.roleOf = () => 'owner';
  await app.pass(MINUTE);
  assert.equal((await leaving).reason, 'team-owner');
  assert.equal(windows[1].length, 1);
  assert.equal(posts.length, 0);
});

test('a team that starts restoring during the request break cannot be left', async () => {
  const { app, world, question, posts } = await manyProjects(49);
  const leaving = question.confirm();
  await soon();
  world.isRestoring = true;
  await app.pass(MINUTE);
  assert.equal((await leaving).reason, 'restoring');
  assert.equal(posts.length, 0);
});

test('a 49th project added during the break invalidates the membership check', async () => {
  const { app, grants, projects, question, store, teamId, windows, posts } = await manyProjects(48);
  const leaving = question.confirm();
  await soon();
  assert.equal(windows[0].length, 100);
  const id = '33333333-3333-4333-8333-333333333333';
  grants.set(id, grants.get(projects[0].id));
  projects.push({ id, code: 'P-49' });
  await app.pass(MINUTE);
  assert.equal((await leaving)?.reason, 'changed');
  assert.equal(posts.length, 0);
  assert.equal(await store.departure(teamId), null);
});

test('an expired preview leaves room for both 48-project reads and the POST without another wait', async () => {
  const { app, question, windows, posts } = await manyProjects(48);
  await app.pass(MINUTE);
  assert.equal(await question.confirm(), null);
  assert.deepEqual(windows.map((requests) => requests.length), [50, 100]);
  assert.equal(posts.length, 1);
});

test('a second preview shares the same allowance without creating a departure', async () => {
  const { app, prepare, store, teamId, windows, posts } = await manyProjects(49);
  const preview = prepare(null);
  await soon();
  assert.equal(windows[0].length, 100);
  await app.pass(MINUTE);
  assert.deepEqual((await preview).empty, []);
  assert.equal(posts.length, 0);
  assert.equal(await store.departure(teamId), null);
});

test('only an explicit choice after reading the consequences sends a leave', async () => {
  assert.equal(TEAM_INSTANCES, false);
  const { page, pages, app, teamId, posts, store } = await example();
  const members = page();
  press(members, '退出团队');
  await until(() => labels(members).includes('确认退出团队'));
  has(look(pages, members), '支付组', '任务', '保留', '未交付', '这台手机');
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
    [['POST', `/api/v1/teams/${teamId}/leave`, '{}']]);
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
  const { server, lin, posts, prepare, current, store, teamId } = await example();
  for (const answer of [
    reply(200, { accountId: lin.id, status: 'removed' }),
    reply(200, { status: 'active' }),
    reply(404, { error: 'not_found' }),
  ]) {
    server.leave = () => answer;
    assert.ok((await (await prepare(null)).confirm()).reason);
    assert.equal(await store.departure(teamId), null);
    assert.equal(current().team.content.projects.length, 2);
  }
  assert.equal(posts.length, 3);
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
  assert.equal(app.asked.filter((path) => path.endsWith('/leave')).length, 1);
  assert.equal(posts.length, 0);
  assert.deepEqual(await store.departure(teamId), { projectId, confirmed: false });
  app.files.waits = () => null;
  app.broken = null;
}

test('a leave that never arrives after the break retains the saved team', async () => {
  const team = await manyProjects(48);
  const { app, teamId, store, question, windows } = team;
  const before = await store.read(teamId);
  const leaving = disconnectBeforeLeave(team, null, question);
  await soon();
  assert.equal(windows[0].length, 100);
  await app.pass(MINUTE);
  await leaving;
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

test('another team can report the restore during a pending team or project leave', async () => {
  for (const project of [false, true]) {
    const team = await example();
    const { app, world, who, checkout, store, teamId, posts } = team;
    await disconnectBeforeLeave(team, project ? checkout.project : null);
    world.isMember = () => false;
    app.others = [{
      id: '33333333-3333-4333-8333-333333333333', name: 'Other', role: 'member', restoreReplayMode: true,
    }];
    await app.desk.refresh();
    app.others = [];
    app.now += HOUR;
    app.start();
    await app.use(SHANQUE, who);
    await app.desk.setInFront(true);
    assert.ok((await store.read(teamId)).keys.device);
    assert.equal(posts.length, 0);
  }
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
  app.now += 7 * DAY - 1;
  await app.desk.setInFront(true);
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
  const { app, page, pages, who, grants, posts, checkout, settlement } = await example();
  grants.set(checkout.project, [{ accountId: who.id, role: 'lead' }]);
  const team = page();
  await team.askToLeave();
  has(look(pages, team), '退出团队「支付组」', '没有成员', '项目恢复码', '收银台', '确认退出团队');
  assert.equal(posts.length, 0);
  // The first project loses its other lead while the second project is being checked.
  app.delay = ({ path }) => {
    if (path.endsWith(`/${checkout.project}/members`)) {
      for (const member of grants.get(settlement.project)) {
        if (member.accountId !== who.id) member.role = 'member';
      }
    }
  };
  await app.pass(600);
  await team.confirmLeave();
  has(look(pages, team), '唯一的负责人', '结算服务');
  assert.equal(posts.length, 0);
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
