// Core state-machine unit tests for ExternalNavigationPlan:
// contextual back-stack synthesis (g13-system backstack), deep-link & notification-action
// URI parsing/round-tripping (harmonyos#64), unified waiting counts, and fold/tablet tier planning.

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

  // Routine run switches to Routines tab with routine parent (g13-system backstack & iOS parity).
  const routineAction = planExternalSession(
    'sessions',
    {},
    'h1',
    'h1/r-run-1',
    { hostId: 'h1', sessionId: 'h1/r-run-1', origin: 'routine', routineId: 'daily-ci' },
  );
  assert.equal(routineAction.kind, 'replace');
  assert.equal(routineAction.tab, 'routines');
  assert.deepEqual(routineAction.stack, [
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
  const filled = backfillExternalSession(
    'routines',
    [{ kind: 'routine_run', hostId: 'h1', sessionId: 'h1/r1' }],
    { hostId: 'h1', sessionId: 'h1/r1', origin: 'routine', routineId: 'nightly' },
  );
  assert.deepEqual(filled, [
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

test('buildNotificationDeepLinkUri and parseExternalDeepLink round-trip notification actions, inline replies, and deep links', () => {
  const allowUri = buildNotificationDeepLinkUri({
    kind: 'notification_action',
    action: 'allow',
    hostId: 'mac-pro',
    sessionId: 'mac-pro/sess-9',
    requestId: 'req-42',
    notificationId: 1007,
  });
  const parsedAllow = parseExternalDeepLink(allowUri);
  assert.deepEqual(parsedAllow, {
    kind: 'notification_action',
    action: 'allow',
    rawUri: allowUri,
    hostId: 'mac-pro',
    sessionId: 'mac-pro/sess-9',
    requestId: 'req-42',
    notificationId: 1007,
  });

  // Inline reply text delivered via Want parameters merges with URI metadata.
  const replyUri = buildNotificationDeepLinkUri({
    kind: 'notification_action',
    action: 'reply',
    hostId: 'mac-pro',
    sessionId: 'mac-pro/sess-9',
    requestId: 'req-99',
    notificationId: 1009,
  });
  const parsedReply = parseExternalDeepLink(replyUri, { kettuReplyText: 'Use Monday morning' });
  assert.equal(parsedReply?.kind, 'notification_action');
  assert.equal(parsedReply?.action, 'reply');
  assert.equal(parsedReply?.replyText, 'Use Monday morning');
  assert.equal(parsedReply?.requestId, 'req-99');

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
