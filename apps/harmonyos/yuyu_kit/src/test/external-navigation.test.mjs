// Core state-machine unit tests for ExternalNavigationPlan:
// contextual back-stack synthesis (g13-system backstack), navigation-only
// URI parsing and legacy notification links (harmonyos#64), unified waiting counts, and fold/tablet tier planning.

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  backfillExternalSession,
  buildNotificationDeepLinkUri,
  homeProjectFoldKey,
  needsHostScopedPush,
  parseExternalDeepLink,
  planExternalSession,
  planExternalTask,
  planTierNavigationTransition,
  projectFoldKeyToExpand,
  resolveAdaptiveLayout,
  unifiedWaitingCount,
  waitingPermissionCountElsewhere,
} from '../main/ets/index.ts';

test('planExternalSession synthesizes contextual back stacks across user, scratch, bot, task, and routine origins', () => {
  // Regular project session (drilldown) gets project parent beneath session.
  const projAction = planExternalSession(
    'usage',
    {},
    'h1',
    'h1/s1',
    {
      hostId: 'h1',
      sessionId: 'h1/s1',
      origin: 'user',
      projectPath: '/code/habit-tracker',
      projectKnown: true,
    },
    false,
    'drilldown',
  );
  assert.equal(projAction.kind, 'replace');
  assert.equal(projAction.tab, 'sessions');
  assert.deepEqual(projAction.stack, [
    { kind: 'project', hostId: 'h1', path: '/code/habit-tracker' },
    { kind: 'session', hostId: 'h1', sessionId: 'h1/s1' },
  ]);

  // Tree mode omits redundant ProjectPage and returns project fold key to auto-expand.
  const treeCtx = {
    hostId: 'h1',
    sessionId: 'h1/s1',
    origin: 'user',
    projectPath: '/code/habit-tracker',
    projectKnown: true,
  };
  const treeAction = planExternalSession('sessions', {}, 'h1', 'h1/s1', treeCtx, false, 'tree');
  assert.equal(treeAction.kind, 'replace');
  assert.deepEqual(treeAction.stack, [{ kind: 'session', hostId: 'h1', sessionId: 'h1/s1' }]);
  assert.equal(projectFoldKeyToExpand(treeCtx, 'tree'), homeProjectFoldKey('h1', '/code/habit-tracker'));
  assert.equal(projectFoldKeyToExpand(treeCtx, 'drilldown'), undefined);

  // Scratch session inserts no_project parent.
  const scratchAction = planExternalSession(
    'sessions',
    {},
    'h1',
    'h1/s2',
    { hostId: 'h1', sessionId: 'h1/s2', origin: 'user', scratch: true },
    false,
    'drilldown',
  );
  assert.equal(scratchAction.kind, 'replace');
  assert.deepEqual(scratchAction.stack, [
    { kind: 'no_project', hostId: 'h1' },
    { kind: 'session', hostId: 'h1', sessionId: 'h1/s2' },
  ]);

  // Bot work session pushes bot hub underneath session using botHomeHostId.
  const botWorkAction = planExternalSession(
    'sessions',
    {},
    'h2',
    'h2/bw1',
    {
      hostId: 'h2',
      sessionId: 'h2/bw1',
      origin: 'bot_work',
      botId: 'dev-bot',
      botHomeHostId: 'h1',
      botKnown: true,
    },
  );
  assert.equal(botWorkAction.kind, 'replace');
  assert.deepEqual(botWorkAction.stack, [
    { kind: 'bot', hostId: 'h1', botId: 'dev-bot' },
    { kind: 'session', hostId: 'h2', sessionId: 'h2/bw1' },
  ]);

  // Routine runs keep the Library and the complete list on the way back.
  const routineAction = planExternalSession(
    'sessions',
    {},
    'h1',
    'h1/r-run-1',
    { hostId: 'h1', sessionId: 'h1/r-run-1', origin: 'routine', routineId: 'daily-ci' },
  );
  assert.equal(routineAction.kind, 'replace');
  assert.equal(routineAction.tab, 'library');
  assert.deepEqual(routineAction.stack, [
    { kind: 'routines' },
    { kind: 'routine', hostId: 'h1', routineId: 'daily-ci' },
    { kind: 'routine_run', hostId: 'h1', sessionId: 'h1/r-run-1' },
  ]);

  // Already viewing target keeps current stack intact.
  const keepAction = planExternalSession(
    'sessions',
    { sessions: [{ kind: 'session', hostId: 'h1', sessionId: 'h1/s1' }] },
    'h1',
    'h1/s1',
    treeCtx,
  );
  assert.deepEqual(keepAction, { kind: 'keep_current' });
});

test('backfillExternalSession and planExternalTask preserve context cleanly', () => {
  const cold = planExternalSession('sessions', {}, 'h1', 'h1/r1', undefined, true);
  assert.equal(cold.tab, 'library');
  assert.equal(cold.needsBackfill, true);
  assert.deepEqual(cold.stack, [{ kind: 'routines' }, { kind: 'routine_run', hostId: 'h1', sessionId: 'h1/r1' }]);
  const context = { hostId: 'h1', sessionId: 'h1/r1', origin: 'routine', routineId: 'nightly' };
  assert.equal(backfillExternalSession('library', cold.stack, { ...context, hostId: 'h2' }), undefined);
  assert.equal(backfillExternalSession('library', cold.stack, { ...context, routineId: '' }), undefined);
  const filled = backfillExternalSession(
    'library',
    cold.stack,
    { hostId: 'h1', sessionId: 'h1/r1', origin: 'routine', routineId: 'nightly' },
  );
  assert.deepEqual(filled, [
    { kind: 'routines' },
    { kind: 'routine', hostId: 'h1', routineId: 'nightly' },
    { kind: 'routine_run', hostId: 'h1', sessionId: 'h1/r1' },
  ]);

  const taskAction = planExternalTask('artifacts', {}, 'h1', 'task-7', '/repo/app', true, 'drilldown');
  assert.equal(taskAction.kind, 'replace');
  assert.equal(taskAction.tab, 'sessions');
  assert.deepEqual(taskAction.stack, [
    { kind: 'project', hostId: 'h1', path: '/repo/app' },
    { kind: 'task', hostId: 'h1', taskId: 'task-7' },
  ]);

  assert.equal(needsHostScopedPush('h2', 'h1'), true);
  assert.equal(needsHostScopedPush('h1', 'h1'), false);
  assert.equal(needsHostScopedPush('h1', null), false);
  assert.equal(waitingPermissionCountElsewhere(5, 2), 3);
  assert.equal(unifiedWaitingCount(3, 1), 4);
  assert.equal(unifiedWaitingCount(-2, -1), 0);
});

test('external notification actions identify the inbox item without authorizing a reply', () => {
  const base = 'com.anzhiyu.yuyucode.harmonyos://notification-action?hostId=mac-pro&sessionId=mac-pro%2Fsess-9';
  for (const action of ['allow', 'deny', 'reply', 'mute']) {
    const uri = `${base}&requestId=req-42&action=${action}&notifId=1007`;
    assert.deepEqual(parseExternalDeepLink(uri), {
      kind: 'overview', inbox: true, hostId: 'mac-pro', itemId: 'req-42',
    });
  }
  const uri = buildNotificationDeepLinkUri({
    kind: 'notification_action', action: 'allow', hostId: 'mac-pro',
    sessionId: 'mac-pro/sess-9', requestId: 'req-42', notificationId: 1007,
  });
  assert.equal(uri, 'com.anzhiyu.yuyucode.harmonyos://session?hostId=mac-pro&sessionId=mac-pro%2Fsess-9');
});

test('buildNotificationDeepLinkUri and parseExternalDeepLink round-trip navigation targets', () => {
  // Session, routine, usage, overview, and pairing links parse deterministically.
  const sessUri = buildNotificationDeepLinkUri({
    kind: 'session',
    hostId: 'h1',
    sessionId: 'h1/s1',
    entryId: 'e-3',
  });
  assert.deepEqual(parseExternalDeepLink(sessUri), {
    kind: 'session',
    rawUri: sessUri,
    hostId: 'h1',
    sessionId: 'h1/s1',
    entryId: 'e-3',
  });

  const pair = parseExternalDeepLink('https://kettu.sh/pair#v=3&k=abc');
  assert.deepEqual(pair, { kind: 'pairing_link', rawUri: 'https://kettu.sh/pair#v=3&k=abc' });

  assert.equal(parseExternalDeepLink('com.anzhiyu.yuyucode.harmonyos://overview')?.kind, 'overview');
  assert.equal(parseExternalDeepLink('com.anzhiyu.yuyucode.harmonyos://usage?hostId=h1')?.hostId, 'h1');
  assert.equal(parseExternalDeepLink('com.anzhiyu.yuyucode.harmonyos://pairing-requests')?.kind, 'pairing_requests');
  assert.equal(parseExternalDeepLink('https://example.com/unrelated'), null);

  // A button opens its page too, also one an earlier version of the app posted.
  const page = { kind: 'session', rawUri: sessUri, hostId: 'h1', sessionId: 'h1/s1', entryId: 'e-3' };
  assert.deepEqual(parseExternalDeepLink(sessUri, { kettuNotifAction: 'mute', kettuReplyText: 'yes' }), page);
  const earlier = sessUri.replace('://session', '://notification-action');
  assert.deepEqual(parseExternalDeepLink(earlier), { kind: 'overview', inbox: true, hostId: 'h1', itemId: 'e-3' });
  assert.deepEqual(parseExternalDeepLink('yuyu://notification-action?hostId=h1&sessionId=s1&requestId=r'),
    { kind: 'overview', inbox: true, hostId: 'h1', itemId: 'r' });
  assert.deepEqual(parseExternalDeepLink('kettu://notification-action?sessionId=h1%2Fs1'),
    { kind: 'overview', inbox: true, hostId: 'h1', itemId: 'h1/s1' });
  assert.equal(parseExternalDeepLink(earlier.split('?')[0])?.kind, 'overview');
});

test('parseExternalDeepLink routes team, invite, org, and project links to team_unsupported without keeping secrets', () => {
  const inviteUri = 'yuyu://team/invite/01000000-0000-4000-8000-000000000000#tok.secret-v.42.hash';
  const parsedInvite = parseExternalDeepLink(inviteUri);
  assert.deepEqual(parsedInvite, { kind: 'team_unsupported', teamTarget: 'invite' });
  assert.equal(parsedInvite?.rawUri, undefined);

  assert.deepEqual(parseExternalDeepLink('yuyu://team/t-123'), {
    kind: 'team_unsupported',
    teamTarget: 'team',
  });
  assert.deepEqual(parseExternalDeepLink('yuyu://team#fragment-only'), {
    kind: 'team_unsupported',
    teamTarget: 'team',
  });
  assert.deepEqual(parseExternalDeepLink('yuyu://team/t-123/project/p-456'), {
    kind: 'team_unsupported',
    teamTarget: 'project',
  });
  assert.deepEqual(parseExternalDeepLink('yuyu://teams/t-123/projects/p-456'), {
    kind: 'team_unsupported',
    teamTarget: 'project',
  });
  assert.deepEqual(parseExternalDeepLink('yuyu://project/p-456'), {
    kind: 'team_unsupported',
    teamTarget: 'project',
  });
  assert.deepEqual(parseExternalDeepLink('yuyu://projects/p-456?view=tasks#frag'), {
    kind: 'team_unsupported',
    teamTarget: 'project',
  });
  assert.deepEqual(parseExternalDeepLink('yuyu://org/org-1'), {
    kind: 'team_unsupported',
    teamTarget: 'team',
  });
  assert.deepEqual(parseExternalDeepLink('yuyu://orgs/org-1/projects/p-2'), {
    kind: 'team_unsupported',
    teamTarget: 'project',
  });
  assert.deepEqual(
    parseExternalDeepLink('com.anzhiyu.yuyucode.harmonyos://team/invite/abc#tok.v.1.h'),
    { kind: 'team_unsupported', teamTarget: 'invite' },
  );
  assert.deepEqual(
    parseExternalDeepLink('COM.ANZHIYU.YUYUCODE.HARMONYOS://PROJECT/p-9'),
    { kind: 'team_unsupported', teamTarget: 'project' },
  );
  assert.deepEqual(
    parseExternalDeepLink('https://code.anzhiyu.com/team/invite#only-token'),
    { kind: 'team_unsupported', teamTarget: 'invite' },
  );
  // Malformed percent-encoding and empty paths never throw.
  assert.deepEqual(parseExternalDeepLink('yuyu://team/invite/%ZZ#broken'), {
    kind: 'team_unsupported',
    teamTarget: 'invite',
  });
  assert.deepEqual(parseExternalDeepLink('yuyu://project/'), {
    kind: 'team_unsupported',
    teamTarget: 'project',
  });
  // Team and project links containing '/pair#' must not fall through to pairing_link or retain fragments.
  for (const [uri, expectedTarget] of [
    ['https://company.example/team/invite/pair#secret-v', 'invite'],
    ['yuyu://team/invite/pair#secret-v', 'invite'],
    ['yuyu://team/t-1/pair#secret-v', 'team'],
    ['yuyu://project/pair#secret-v', 'project'],
    ['com.anzhiyu.yuyucode.harmonyos://team/pair#secret-v', 'team'],
  ]) {
    const parsed = parseExternalDeepLink(uri);
    assert.deepEqual(parsed, { kind: 'team_unsupported', teamTarget: expectedTarget }, uri);
    assert.equal(parsed?.rawUri, undefined, `must not keep rawUri for ${uri}`);
  }
  // Unrelated schemes and paths stay null.
  assert.equal(parseExternalDeepLink('yuyu://relay#key=abc'), null);
  assert.equal(parseExternalDeepLink('https://example.com/team/about'), null);
});

test('resolveAdaptiveLayout and planTierNavigationTransition cover phone, foldable Mate X8, and MatePad Pro 13 tiers', () => {
  // Compact phone / folded Mate X8 outer screen
  const phone = resolveAdaptiveLayout(390, 844);
  assert.equal(phone.tier, 'compact');
  assert.equal(phone.isSplit, false);
  assert.equal(phone.canDockSidebar, false);

  // Unfolded Mate X8 portrait (compact split drawer + floating workbench)
  const foldablePortrait = resolveAdaptiveLayout(700, 820);
  assert.equal(foldablePortrait.tier, 'compact_split');
  assert.equal(foldablePortrait.isSplit, true);
  assert.equal(foldablePortrait.canDockSidebar, false);

  // Unfolded Mate X8 landscape / medium tablet (2-col docked, yields sidebar for workbench)
  const foldableLandscape = resolveAdaptiveLayout(960, 640);
  assert.equal(foldableLandscape.tier, 'medium_split');
  assert.equal(foldableLandscape.canDockSidebar, true);
  assert.equal(foldableLandscape.canDockThreeColumns, false);
  assert.equal(foldableLandscape.isCompactHeight, true);

  // MatePad Pro 13 landscape (3-col docked: 320 sidebar + detail + 402 workbench)
  const wideTablet = resolveAdaptiveLayout(1280, 800);
  assert.equal(wideTablet.tier, 'wide_three_col');
  assert.equal(wideTablet.canDockSidebar, true);
  assert.equal(wideTablet.canDockThreeColumns, true);
  assert.equal(wideTablet.sidebarWidthVp, 320);
  assert.equal(wideTablet.workbenchWidthVp, 402);

  // Compact -> Split unfolds a root pushed session into split detail selection
  const unfoldPlan = planTierNavigationTransition({
    fromSplit: false,
    toSplit: true,
    currentTab: 'sessions',
    activeSessionId: 'h1/s1',
    topRouteKind: 'session',
    stackLength: 1,
  });
  assert.equal(unfoldPlan.promoteTopSessionToSelection, true);
  assert.equal(unfoldPlan.pushSelectionOntoCompactStack, false);

  // Split -> Compact folds an active split detail session onto the compact stack
  const foldPlan = planTierNavigationTransition({
    fromSplit: true,
    toSplit: false,
    currentTab: 'usage',
    activeSessionId: 'h1/s1',
    topRouteKind: null,
    stackLength: 0,
  });
  assert.equal(foldPlan.pushSelectionOntoCompactStack, true);
  assert.equal(foldPlan.targetTab, 'sessions');
});

test('overview and inbox links route to a host and item without executing public actions', () => {
  const target = { kind: 'overview', hostId: 'h1', itemId: 'msg:h1/m.1', inbox: true };
  const uri = buildNotificationDeepLinkUri(target);
  assert.deepEqual(parseExternalDeepLink(uri), { ...target, rawUri: uri });
  const legacy = 'yuyu://inbox?kettuHostId=h1&kettuRequestId=q1&action=allow';
  assert.deepEqual(parseExternalDeepLink(legacy), {
    kind: 'overview', hostId: 'h1', inbox: true, requestId: 'q1', rawUri: legacy,
  });
  assert.equal(parseExternalDeepLink('yuyu://overview?taskId=t1&hostId=h2').taskId, 't1');
});

test('a cached waiting summary opens the same session as a pre-overview notification', () => {
  const prefix = 'com.anzhiyu.yuyucode.harmonyos://';
  const session = 'hostId=mac&sessionId=mac%2Fs%2B1';
  for (const rawUri of [
    prefix + 'session?' + session,
    prefix + 'overview?' + session + '&itemId=mac%2Fs%2B1&inbox=1',
  ]) {
    assert.deepEqual(parseExternalDeepLink(rawUri), { kind: 'session', hostId: 'mac', sessionId: 'mac/s+1', rawUri });
  }
});

test('only a host-qualified waiting summary can bypass the inbox', () => {
  const base = 'com.anzhiyu.yuyucode.harmonyos://overview?inbox=1&';
  const session = 'hostId=mac&sessionId=mac%2Fs&itemId=mac%2Fs';
  for (const query of [
    'hostId=mac&sessionId=mac%2Fs', 'hostId=mac&itemId=mac%2Fs', 'sessionId=mac%2Fs&itemId=mac%2Fs',
    'hostId=mac&sessionId=s&itemId=s', 'hostId=elsewhere&sessionId=mac%2Fs&itemId=mac%2Fs',
    session + '&entryId=e', session + '&requestId=q', session + '&taskId=t', session + '&routineId=r',
  ]) {
    const link = parseExternalDeepLink(base + query);
    assert.equal(link.kind, 'overview', query);
    assert.equal(link.inbox, true, query);
  }
  const rawUri = base + session + '%3A%3Aq&entryId=e';
  assert.deepEqual(parseExternalDeepLink(rawUri), {
    kind: 'overview', inbox: true, hostId: 'mac', sessionId: 'mac/s', itemId: 'mac/s::q', entryId: 'e', rawUri,
  });
});

test('inbox links keep the computer and task or routine even without a session or request id', () => {
  for (const [uri, id] of [
    ['yuyu://inbox?hostId=b&taskId=t', { taskId: 't' }],
    ['yuyu://overview/inbox?kettuHostId=b&kettuRoutineId=r', { routineId: 'r' }],
  ]) {
    const target = { kind: 'overview', inbox: true, hostId: 'b', ...id };
    assert.deepEqual(parseExternalDeepLink(uri), { ...target, rawUri: uri });
    const notice = buildNotificationDeepLinkUri(target);
    assert.deepEqual(parseExternalDeepLink(notice), { ...target, rawUri: notice });
  }
});
