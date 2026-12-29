import test from 'node:test';
import assert from 'node:assert/strict';
import {
  HOME_PINNED_COLLAPSED_KEY,
  buildBotPinPayload,
  buildHomeProjectsSnapshot,
  buildPinMenuModel,
  buildProjectPinPayload,
  buildSessionPinPayload,
  buildTaskPinPatch,
  canPinHomeNode,
  canPinSessionSummary,
  effectiveContainerPinScope,
  effectiveSessionPinScope,
  groupProjectSessions,
  orderProjectTreeNodes,
  parseBotGroupsState,
  parseContainerPinScope,
  parseSessionPinScope,
  resolveBotPin,
} from '../main/ets/index.ts';

function makeHost(id, name, over = {}) {
  return {
    id,
    name,
    platform: 'darwin',
    connection: 'direct',
    signal: 'connected',
    agentCount: 1,
    sessionCount: 0,
    needsYouCount: 0,
    runningCount: 0,
    ...over,
  };
}

function makeProject(path, name, over = {}) {
  return {
    name,
    path,
    folders: [path],
    isRepository: true,
    missing: false,
    movable: true,
    ...over,
  };
}

function makeSessionNode(id, hostId, hostName, projectPath, over = {}) {
  const scratch = over.scratch === true || projectPath.length === 0;
  const session = {
    id: `${hostId}/${id}`,
    hostId,
    hostName,
    agentId: 'claude-code',
    agentName: 'Claude Code',
    title: over.title ?? id,
    projectPath: scratch ? '' : projectPath,
    projectName: scratch ? '' : (over.projectName ?? projectPath.split('/').pop()),
    scratch,
    phase: over.phase ?? 'idle',
    pendingRequestCount: over.needsYou ? 1 : 0,
    unread: over.unread === true,
    pinned: over.pinnedAt !== undefined,
    pinnedAt: over.pinnedAt,
    pinScope: over.pinScope,
    updatedAt: over.updatedAt ?? 1000,
    createdAt: over.createdAt ?? 1000,
    lastActivityLabel: '',
    preview: '',
    origin: over.origin,
    parentId: over.parentId,
    bot: over.bot,
  };
  return {
    id: session.id,
    kind: 'session',
    hostId,
    hostName,
    projectPath: session.projectPath,
    projectName: session.projectName,
    scratch,
    group: over.needsYou ? 'needs_you' : (over.running ? 'running' : 'recent'),
    updatedAt: session.updatedAt,
    needsYou: over.needsYou === true,
    running: over.running === true,
    failed: false,
    requests: over.needsYou ? 1 : 0,
    pinnedAt: over.pinnedAt,
    pinScope: over.pinScope,
    session,
    children: [],
    subagents: [],
  };
}

function makeTaskNode(id, hostId, hostName, projectPath, over = {}) {
  const task = {
    id,
    hostId,
    hostName,
    title: over.title ?? id,
    workflowId: 'wf-1',
    workflowName: 'Ship',
    projectPath,
    projectName: projectPath.split('/').pop(),
    status: over.status ?? 'running',
    running: over.running !== false,
    needsYou: over.needsYou === true,
    error: false,
    unread: over.unread === true,
    pinnedAt: over.pinnedAt,
    pinScope: over.pinScope,
    agents: ['claude-code'],
    steps: [{ id: 's1', name: 'Build', state: 'running', rounds: 1 }],
    createdAt: over.createdAt ?? 1000,
    updatedAt: over.updatedAt ?? 1000,
  };
  return {
    id: `${hostId}/task/${id}`,
    kind: 'task',
    hostId,
    hostName,
    projectPath,
    projectName: task.projectName,
    scratch: projectPath.length === 0,
    group: task.needsYou ? 'needs_you' : (task.running ? 'running' : 'recent'),
    updatedAt: task.updatedAt,
    needsYou: task.needsYou,
    running: task.running,
    failed: false,
    requests: task.needsYou ? 1 : 0,
    pinnedAt: over.pinnedAt,
    pinScope: over.pinScope,
    task,
    children: [],
    subagents: [],
  };
}

function makeBot(id, hostId, name, over = {}) {
  return {
    id,
    hostId,
    name,
    handle: id,
    description: '',
    avatar: { kind: 'preset', preset: 'fox', palette: 'fox' },
    agentId: 'claude-code',
    status: 'idle',
    paused: false,
    activeCount: 0,
    needsYouCount: 0,
    pendingHostCount: 0,
    todayCount: 0,
    memoryCount: 0,
    unread: false,
    createdAt: 1000,
    updatedAt: 1000,
    lastActivityAt: 1000,
    roleMarkdown: '',
    scope: { level: 'read', web: false },
    limits: {},
    chats: [],
    authorizedHosts: [],
    webhooks: [],
    ...over,
  };
}

test('unknown wire pinScope values read as absent and legacy pins stay on their computer', () => {
  assert.equal(HOME_PINNED_COLLAPSED_KEY, 'homePinnedCollapsed');
  assert.equal(parseSessionPinScope('project'), 'project');
  assert.equal(parseSessionPinScope('global'), 'global');
  assert.equal(parseSessionPinScope('sidebar'), 'sidebar');
  assert.equal(parseSessionPinScope('future-place'), undefined);
  assert.equal(parseSessionPinScope(123), undefined);
  assert.equal(parseSessionPinScope(null), undefined);

  assert.equal(parseContainerPinScope('sidebar'), 'sidebar');
  assert.equal(parseContainerPinScope('global'), undefined);
  assert.equal(parseContainerPinScope('project'), undefined);
  assert.equal(parseContainerPinScope('unknown'), undefined);

  // Absent or unknown pinScope with pinnedAt resolves to 'global' (on its computer)
  assert.equal(effectiveSessionPinScope(undefined, 'sidebar'), null);
  assert.equal(effectiveSessionPinScope(100, undefined), 'global');
  assert.equal(effectiveSessionPinScope(100, 'global'), 'global');
  assert.equal(effectiveSessionPinScope(100, 'project'), 'project');
  assert.equal(effectiveSessionPinScope(100, 'sidebar'), 'sidebar');
  assert.equal(effectiveContainerPinScope(undefined, 'sidebar'), null);
  assert.equal(effectiveContainerPinScope(100, undefined), 'global');
  assert.equal(effectiveContainerPinScope(100, 'sidebar'), 'sidebar');

  const groups = parseBotGroupsState({
    pins: {
      b1: { pinnedAt: 10, pinScope: 'sidebar' },
      b2: { pinnedAt: 20, pinScope: 'mystery-value' },
      b3: { pinnedAt: 30 },
      bad: { pinnedAt: 'nope' },
    },
  });
  assert.deepEqual(groups.pins, {
    b1: { pinnedAt: 10, pinScope: 'sidebar' },
    b2: { pinnedAt: 20 },
    b3: { pinnedAt: 30 },
  });
});

test('canPinSessionSummary and canPinHomeNode exclude sub-sessions, Bot work, and task steps', () => {
  const normal = makeSessionNode('s1', 'h1', 'Mac', '/p');
  const scratch = makeSessionNode('s2', 'h1', 'Mac', '', { scratch: true });
  const subSession = makeSessionNode('s3', 'h1', 'Mac', '/p', { parentId: 's1' });
  const subagent = makeSessionNode('s4', 'h1', 'Mac', '/p', { origin: 'subagent' });
  const botWork = makeSessionNode('s5', 'h1', 'Mac', '/p', { origin: 'bot_work' });
  const botMain = makeSessionNode('s6', 'h1', 'Mac', '/p', { bot: { botId: 'b1', role: 'main', botName: 'Ops' } });
  const taskStep = makeSessionNode('s7', 'h1', 'Mac', '/p', { origin: 'task' });
  const task = makeTaskNode('t1', 'h1', 'Mac', '/p');

  assert.equal(canPinSessionSummary(normal.session), true);
  assert.equal(canPinSessionSummary(scratch.session), true);
  assert.equal(canPinSessionSummary(subSession.session), false);
  assert.equal(canPinSessionSummary(subagent.session), false);
  assert.equal(canPinSessionSummary(botWork.session), false);
  assert.equal(canPinSessionSummary(botMain.session), false);
  assert.equal(canPinSessionSummary(taskStep.session), false);

  assert.equal(canPinHomeNode(normal), true);
  assert.equal(canPinHomeNode(scratch), true);
  assert.equal(canPinHomeNode(task), true);
  assert.equal(canPinHomeNode(subSession), false);
  assert.equal(canPinHomeNode(botWork), false);
  assert.equal(canPinHomeNode(taskStep), false);
});

test('wire payload builders enforce sidebarPins capability strictly', () => {
  // Without sidebarPins
  assert.equal(buildSessionPinPayload('s1', true, 'sidebar', false, false), null);
  assert.equal(buildSessionPinPayload('s1', true, 'project', false, true), null);
  assert.deepEqual(buildSessionPinPayload('s1', true, 'project', false, false), {
    sessionId: 's1', pinned: true, scope: 'project',
  });
  assert.deepEqual(buildSessionPinPayload('s1', true, 'global', false, false), {
    sessionId: 's1', pinned: true,
  });
  assert.deepEqual(buildSessionPinPayload('s1', false, undefined, false, false), {
    sessionId: 's1', pinned: false,
  });

  assert.equal(buildTaskPinPatch(true, 'sidebar', false), null);
  assert.equal(buildTaskPinPatch(true, 'project', false), null);
  assert.deepEqual(buildTaskPinPatch(true, 'global', false), { pinned: true });
  assert.deepEqual(buildTaskPinPatch(false, 'sidebar', false), { pinned: false });

  assert.equal(buildProjectPinPayload('/p', true, 'sidebar', false), null);
  assert.equal(buildProjectPinPayload(null, true, 'sidebar', false), null);
  assert.deepEqual(buildProjectPinPayload('/p', true, 'global', false), { path: '/p', pinned: true });
  assert.deepEqual(buildProjectPinPayload(null, false, undefined, false), { path: null, pinned: false });

  assert.equal(buildBotPinPayload('b1', true, 'global', false), null);
  assert.equal(buildBotPinPayload('b1', true, 'sidebar', false), null);
  assert.equal(buildBotPinPayload('b1', false, undefined, false), null);

  // With sidebarPins
  assert.deepEqual(buildSessionPinPayload('s1', true, 'sidebar', true, false), {
    sessionId: 's1', pinned: true, scope: 'sidebar',
  });
  assert.deepEqual(buildSessionPinPayload('s1', true, 'project', true, true), {
    sessionId: 's1', pinned: true, scope: 'project',
  });
  assert.deepEqual(buildSessionPinPayload('s1', true, 'global', true, false), {
    sessionId: 's1', pinned: true, scope: 'global',
  });
  assert.deepEqual(buildTaskPinPatch(true, 'sidebar', true), { pinned: true, pinScope: 'sidebar' });
  assert.deepEqual(buildTaskPinPatch(true, 'project', true), { pinned: true, pinScope: 'project' });
  assert.deepEqual(buildTaskPinPatch(false, undefined, true), { pinned: false });
  assert.deepEqual(buildProjectPinPayload('/p', true, 'sidebar', true), {
    path: '/p', pinned: true, scope: 'sidebar',
  });
  assert.deepEqual(buildProjectPinPayload(null, true, 'global', true), {
    path: null, pinned: true, scope: 'global',
  });
  assert.deepEqual(buildBotPinPayload('b1', true, 'sidebar', true), {
    botId: 'b1', pinned: true, scope: 'sidebar',
  });
  assert.deepEqual(buildBotPinPayload('b1', false, undefined, true), {
    botId: 'b1', pinned: false,
  });
});

test('buildPinMenuModel produces exact place order, trailing tick mapping, singlePlace, and older-host disablement', () => {
  // 1. Session in By-computer on modern host
  const m1 = buildPinMenuModel({
    kind: 'session',
    currentScope: 'sidebar',
    showComputerPlace: true,
    supportsSidebarPins: true,
    hostName: 'Mac Studio',
  });
  assert.equal(m1.canPin, true);
  assert.equal(m1.singlePlace, false);
  assert.equal(m1.showUnpin, true);
  assert.deepEqual(m1.options.map((o) => [o.scope, o.checked, o.disabled]), [
    ['project', false, false],
    ['global', false, false],
    ['sidebar', true, false],
  ]);

  // 2. Session pinned on its computer ('global'), viewed in Flat or single-computer (!showComputerPlace):
  //    'global' row is omitted, and tick stands at 'sidebar' without rewriting the pin!
  const m2 = buildPinMenuModel({
    kind: 'session',
    currentScope: 'global',
    showComputerPlace: false,
    supportsSidebarPins: true,
    hostName: 'Mac Studio',
  });
  assert.equal(m2.singlePlace, false);
  assert.equal(m2.showUnpin, true);
  assert.deepEqual(m2.options.map((o) => [o.scope, o.checked, o.disabled]), [
    ['project', false, false],
    ['sidebar', true, false],
  ]);

  // 3. Project / No project / Bot in By-computer: 2 places (global, sidebar)
  for (const kind of ['project', 'no_project', 'bot']) {
    const m = buildPinMenuModel({
      kind,
      currentScope: null,
      showComputerPlace: true,
      supportsSidebarPins: true,
      hostName: 'Mac Studio',
    });
    assert.equal(m.singlePlace, false);
    assert.equal(m.showUnpin, false);
    assert.deepEqual(m.options.map((o) => o.scope), ['global', 'sidebar']);
  }

  // 4. Project / No project / Bot outside By-computer: 1 place left -> singlePlace = true
  for (const kind of ['project', 'no_project', 'bot']) {
    const m = buildPinMenuModel({
      kind,
      currentScope: 'global',
      showComputerPlace: false,
      supportsSidebarPins: true,
      hostName: 'Mac Studio',
    });
    assert.equal(m.singlePlace, true);
    assert.equal(m.showUnpin, true);
    assert.deepEqual(m.options.map((o) => [o.scope, o.checked, o.disabled]), [
      ['sidebar', true, false],
    ]);
  }

  // 5. Older host without sidebarPins: Pin globally disabled with host name; scratch/task project-pin disabled too
  const oldRegular = buildPinMenuModel({
    kind: 'session',
    currentScope: 'global',
    showComputerPlace: true,
    supportsSidebarPins: false,
    hostName: 'Workstation',
    isScratch: false,
  });
  assert.deepEqual(oldRegular.options, [
    { scope: 'project', checked: false, disabled: false, needsHostUpdateName: undefined },
    { scope: 'global', checked: true, disabled: false },
    { scope: 'sidebar', checked: false, disabled: true, needsHostUpdateName: 'Workstation' },
  ]);

  const oldScratch = buildPinMenuModel({
    kind: 'session',
    currentScope: null,
    showComputerPlace: true,
    supportsSidebarPins: false,
    hostName: 'Workstation',
    isScratch: true,
  });
  assert.equal(oldScratch.options[0].disabled, true);
  assert.equal(oldScratch.options[0].needsHostUpdateName, 'Workstation');
  assert.equal(oldScratch.options[1].disabled, false);
  assert.equal(oldScratch.options[2].disabled, true);

  const oldTask = buildPinMenuModel({
    kind: 'task',
    currentScope: null,
    showComputerPlace: true,
    supportsSidebarPins: false,
    hostName: 'Workstation',
  });
  assert.equal(oldTask.options[0].disabled, true);
  assert.equal(oldTask.options[1].disabled, false);
  assert.equal(oldTask.options[2].disabled, true);

  // An older host keeps its own place in Flat and with one computer too, so its items can still be pinned
  for (const kind of ['project', 'no_project', 'bot', 'session']) {
    const flat = buildPinMenuModel({
      kind,
      currentScope: 'global',
      showComputerPlace: false,
      supportsSidebarPins: false,
      hostName: 'Workstation',
    });
    const place = flat.options.find((option) => option.scope === 'global');
    assert.deepEqual(place, { scope: 'global', checked: true, disabled: false });
    assert.equal(flat.options.at(-1).checked, false);
    assert.equal(flat.options.at(-1).disabled, true);
    assert.equal(flat.singlePlace, false);
  }

  // 6. Non-pinnable item (sub-session, Bot work, task step)
  const nonPinnable = buildPinMenuModel({
    kind: 'session',
    currentScope: null,
    showComputerPlace: true,
    supportsSidebarPins: true,
    hostName: 'Mac Studio',
    pinnable: false,
  });
  assert.equal(nonPinnable.canPin, false);
  assert.equal(nonPinnable.options.length, 0);
});

test('Home placement follows three-place rules across By computer, Flat, Single computer, and legacy local Bot pins', () => {
  const h1 = makeHost('h1', 'Mac Studio');
  const h2 = makeHost('h2', 'Workstation');
  const h3 = makeHost('h3', 'Build-01', { connection: 'offline', signal: 'offline' });

  const projectsByHost = {
    h1: [
      makeProject('/p/api', 'api-server', { pinnedAt: 100, pinScope: 'sidebar' }),
      makeProject('/p/design', 'design-notes', { pinnedAt: 150 }), // legacy computer-pinned
      makeProject('/p/web', 'landing-page'),
    ],
    h2: [
      makeProject('/srv/infra', 'infra', { pinnedAt: 120 }), // computer-pinned
      makeProject('/srv/docs', 'web-docs'),
    ],
    h3: [
      makeProject('/ci/img', 'ci-images', { pinnedAt: 50, pinScope: 'sidebar' }), // only item on h3 -> allInPinned!
    ],
  };

  const noProjectByHost = {
    h1: { count: 1, pinnedAt: 110, pinScope: 'sidebar', sidebarPins: true }, // has 1 scratch session -> shown in Pinned
    h2: { count: 0, pinnedAt: 90, pinScope: 'sidebar' }, // empty No project -> NEVER shown even if pinned!
    h3: { count: 0, sidebarPins: true },
  };

  const nodes = [
    makeSessionNode('s-glob', 'h1', 'Mac Studio', '/p/web', { pinnedAt: 200, pinScope: 'sidebar' }),
    makeSessionNode('s-proj', 'h1', 'Mac Studio', '/p/web', { pinnedAt: 210, pinScope: 'project' }),
    makeSessionNode('s-norm', 'h1', 'Mac Studio', '/p/web', { updatedAt: 5000 }),
    makeSessionNode('s-scratch', 'h1', 'Mac Studio', '', { scratch: true }),
    makeSessionNode('s-comp', 'h2', 'Workstation', '/srv/infra', { pinnedAt: 180 }), // legacy computer-pinned
    makeTaskNode('t-glob', 'h2', 'Workstation', '/srv/docs', { pinnedAt: 190, pinScope: 'sidebar' }),
  ];

  const bots = [
    makeBot('b-glob', 'h1', 'Release Bot'),
    makeBot('b-comp', 'h1', 'Weekly Digest'),
    makeBot('b-local', 'h2', 'Phone Local Bot'),
    makeBot('b-free', 'h2', 'CI Watcher'),
  ];

  const pinInputs = {
    bots,
    botPinsByHost: {
      h1: {
        'b-glob': { pinnedAt: 300, pinScope: 'sidebar' },
        'b-comp': { pinnedAt: 310 }, // computer-pinned
      },
    },
    localBotPinnedKeys: ['h2/b-local'], // legacy phone-local pin -> treated as computer-pinned
  };

  // A. By computer (several hosts): only 'sidebar' in top Pinned; 'global' under each computer; 'project' in its project
  const byComp = buildHomeProjectsSnapshot(
    [h1, h2, h3],
    projectsByHost,
    nodes,
    true,
    'computer',
    'custom',
    true,
    [],
    noProjectByHost,
    pinInputs,
  );

  // Top Pinned: Bots -> Projects -> Sessions & Tasks, sorted by pinnedAt asc
  assert.deepEqual(byComp.pinned.bots.map((b) => b.bot.id), ['b-glob']);
  assert.deepEqual(byComp.pinned.projects.map((p) => p.row.id), [
    'h3//ci/img',   // pinnedAt 50
    'h1//p/api',    // pinnedAt 100
    'h1/:none',     // pinnedAt 110 (non-empty No project); empty h2/:none excluded!
  ]);
  assert.deepEqual(byComp.pinned.nodes.map((n) => n.node.id), [
    'h2/task/t-glob', // pinnedAt 190
    'h1/s-glob',      // pinnedAt 200
  ]);
  assert.equal(byComp.pinned.totalCount, 6);

  // Strip Bots excludes BOTH globally-pinned and computer-pinned (including local-only) bots!
  assert.deepEqual(byComp.stripBots.map((b) => b.id), ['b-free']);

  // Host groups:
  const g1 = byComp.groups.find((g) => g.host.id === 'h1');
  const g2 = byComp.groups.find((g) => g.host.id === 'h2');
  const g3 = byComp.groups.find((g) => g.host.id === 'h3');

  assert.deepEqual(g1.pinnedBots.map((b) => b.bot.id), ['b-comp']);
  assert.deepEqual(g1.pinnedProjects.map((r) => r.project?.path), ['/p/design']);
  assert.deepEqual(g1.pinnedNodes.map((n) => n.id), []);
  assert.deepEqual(g1.unpinnedItems.map((r) => r.project?.path), ['/p/web']);
  assert.equal(g1.visibleProjectCount, 2); // /p/design + /p/web (excludes /p/api in top Pinned)
  assert.equal(g1.allInPinned, false);

  // Inside /p/web, only 'project'-pinned and unpinned sessions remain, with 'project'-pinned first
  const webRow = g1.unpinnedItems[0];
  assert.deepEqual(webRow.nodes.map((n) => n.id).sort(), ['h1/s-norm', 'h1/s-proj']);
  const orderedWeb = orderProjectTreeNodes(webRow.nodes, 'activity');
  assert.deepEqual(orderedWeb.map((n) => n.id), ['h1/s-proj', 'h1/s-norm']);
  const groupedWeb = groupProjectSessions(webRow.nodes, 'activity');
  assert.equal(groupedWeb[0].kind, 'pinned');
  assert.deepEqual(groupedWeb[0].nodes.map((n) => n.id), ['h1/s-proj']);
  const restIds = groupedWeb.slice(1).flatMap((g) => g.nodes.map((n) => n.id));
  assert.deepEqual(restIds, ['h1/s-norm']);

  // g2 has legacy phone-local Bot pin, computer-pinned project, and computer-pinned session
  assert.deepEqual(g2.pinnedBots.map((b) => [b.bot.id, b.localOnly]), [['b-local', true]]);
  assert.deepEqual(g2.pinnedProjects.map((r) => r.project?.path), ['/srv/infra']);
  assert.deepEqual(g2.pinnedNodes.map((n) => n.id), ['h2/s-comp']);
  assert.deepEqual(g2.unpinnedItems.map((r) => r.project?.path), ['/srv/docs']);

  // g3 had its only project moved to top Pinned -> allInPinned = true, count = 0
  assert.equal(g3.allInPinned, true);
  assert.equal(g3.visibleProjectCount, 0);

  // Total visible project count excludes top-Pinned projects (/ci/img, /p/api)
  assert.equal(byComp.visibleProjectCount, 4);

  // B. Flat list (several hosts): computer-pinned items move into top Pinned AFTER global ones in each band!
  const flat = buildHomeProjectsSnapshot(
    [h1, h2, h3],
    projectsByHost,
    nodes,
    true,
    'flat',
    'custom',
    true,
    [],
    noProjectByHost,
    pinInputs,
  );
  assert.deepEqual(flat.pinned.bots.map((b) => [b.bot.id, b.scope]), [
    ['b-glob', 'sidebar'],
    ['b-comp', 'global'],
    ['b-local', 'global'],
  ]);
  assert.deepEqual(flat.pinned.projects.map((p) => [p.row.id, p.scope]), [
    ['h3//ci/img', 'sidebar'],
    ['h1//p/api', 'sidebar'],
    ['h1/:none', 'sidebar'],
    ['h2//srv/infra', 'global'],
    ['h1//p/design', 'global'],
  ]);
  assert.deepEqual(flat.pinned.nodes.map((n) => [n.node.id, n.scope]), [
    ['h2/task/t-glob', 'sidebar'],
    ['h1/s-glob', 'sidebar'],
    ['h2/s-comp', 'global'],
  ]);
  // Unpinned projects only in flatItems, counts exclude all Pinned projects
  assert.deepEqual(flat.flatItems.map((r) => r.id), ['h1//p/web', 'h2//srv/docs']);
  assert.equal(flat.visibleProjectCount, 2);
  assert.deepEqual(flat.stripBots.map((b) => b.id), ['b-free']);

  // C. Only one computer shown (h1): ONLY h1's pins appear in top Pinned (sidebar before global)
  const one = buildHomeProjectsSnapshot(
    [h1],
    projectsByHost,
    nodes,
    false,
    'computer',
    'custom',
    true,
    [],
    noProjectByHost,
    pinInputs,
  );
  assert.deepEqual(one.pinned.bots.map((b) => b.bot.id), ['b-glob', 'b-comp']);
  assert.deepEqual(one.pinned.projects.map((p) => p.row.id), ['h1//p/api', 'h1/:none', 'h1//p/design']);
  assert.deepEqual(one.pinned.nodes.map((n) => n.node.id), ['h1/s-glob']);
  assert.deepEqual(one.flatItems.map((r) => r.id), ['h1//p/web']);
  assert.equal(one.visibleProjectCount, 1);
  assert.deepEqual(one.stripBots, []);

  // Host botPins take precedence over phone-local key for the same Bot
  const resolved = resolveBotPin('h1', 'b-glob', { 'b-glob': { pinnedAt: 500, pinScope: 'sidebar' } }, ['h1/b-glob']);
  assert.deepEqual(resolved, { scope: 'sidebar', pinnedAt: 500, localOnly: false, localIndex: -1 });
});

test('project totals retain pinned sessions and tasks unless Home requests separate pin sections', () => {
  const host = makeHost('h1', 'Studio');
  const projects = { h1: [makeProject('/p', 'Project')] };
  const nodes = [
    makeSessionNode('one', 'h1', 'Studio', '/p', { pinnedAt: 1, pinScope: 'sidebar' }),
    makeTaskNode('two', 'h1', 'Studio', '/p', { pinnedAt: 2 }),
    makeSessionNode('three', 'h1', 'Studio', '/p', { pinnedAt: 3, pinScope: 'project' }),
  ];
  for (const layout of ['computer', 'flat']) {
    const args = [[host], projects, nodes, true, layout, 'custom', true, [], {}];
    const projectsOnly = buildHomeProjectsSnapshot(...args);
    const row = projectsOnly.groups[0].items[0];
    assert.deepEqual(row.nodes.map(n => n.id).sort(), nodes.map(n => n.id).sort());
    assert.equal(projectsOnly.pinned.nodes.length, 0);
    assert.equal(projectsOnly.groups[0].pinnedNodes.length, 0);
    const complete = buildHomeProjectsSnapshot(...args, {});
    assert.deepEqual(complete.groups[0].items[0].nodes.map(n => n.id), ['h1/three']);
    assert.equal(complete.pinned.nodes.length, layout === 'computer' ? 1 : 2);
    assert.equal(complete.groups[0].pinnedNodes.length, layout === 'computer' ? 1 : 0);
    assert.equal(nodes[0].pinScope, 'sidebar');
  }
});
