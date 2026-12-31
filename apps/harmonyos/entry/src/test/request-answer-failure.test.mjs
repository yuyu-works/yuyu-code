import { PendingActionTracker } from '../main/ets/yuyu/YuyuPendingActions.ts';
import { appStoreFallbackError, effectiveAppLanguageTag } from '../main/ets/state/LanguagePreferenceSync.ts';
import { notificationPermissionOption } from '../main/ets/state/NotificationActions.ts';
import * as swarm from '../main/ets/state/SwarmProtocol.ts';
import { SessionSendCoordinator } from '../main/ets/state/SessionSendCoordinator.ts';
import { normalizeLoadedDraft } from '../main/ets/state/DraftTypes.ts';
import * as sends from '../main/ets/state/PendingSend.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { HostCallError, HostSessions } from '../main/ets/state/HostSessions.ts';
import * as botFeedback from '../main/ets/state/BotActionFeedback.ts';
import * as drafts from '../main/ets/state/ComposerDrafts.ts';
import { AttachmentDraft, restoredTile } from '../main/ets/state/AttachmentDraft.ts';
import { isSessionPending, pendingAskReadKey } from '../main/ets/state/RequestStore.ts';
import { withSessionChanges, withThread } from '../main/ets/state/SessionUpdates.ts';
import * as notifAnswers from '../main/ets/state/NotificationAnswers.ts';

const at = (p) => new URL(`../main/ets/${p}`, import.meta.url);
const read = (p) => readFileSync(at(p), 'utf8');
const requestFeedback = existsSync(at('state/RequestAnswerFeedback.ts'))
  ? await import(at('state/RequestAnswerFeedback.ts'))
  : {};

function extractMethods(src, names) {
  const out = [];
  for (const name of names) {
    const re = new RegExp(`  (?:private )?(?:async )?${name}\\(`);
    const match = re.exec(src);
    if (match === null) continue;
    let depth = 0;
    for (let i = src.indexOf('{', match.index); i < src.length; i++) {
      if (src[i] === '{') depth++;
      if (src[i] === '}' && --depth === 0) {
        out.push(src.slice(match.index, i + 1));
        break;
      }
    }
  }
  return out;
}

function loadAppStoreClass() {
  const source = stripTypeScriptTypes(read('state/AppStore.ets').replace(/^@Observed\r?\n/gm, ''))
    .replace(/^import[\s\S]*?;\r?\n/gm, '')
    .replace(/^export /gm, '');
  const deps = {
    appStoreFallbackError, effectiveAppLanguageTag, ...requestFeedback, ...swarm, ...kit, ...sends, normalizeLoadedDraft, SessionSendCoordinator, currentHostStorageScope: () => 'official',
    securityLock: { isLocked: false, snapshot: () => ({ confirmFullAccess: true }) },
    notificationController: { snapshot: () => ({ prefs: { requireAuthBeforeAllow: false } }) },
    ...drafts,
    HostSessions,
    HostCallError,
    AttachmentDraft,
    restoredTile,
    withSessionChanges,
    withThread,
    isSessionPending,
    pendingAskReadKey,
    requestStrings: () => ({ requestGone: 'gone', requestsGone: '{n} gone' }),
    showAppToast: () => {},
    i18n: { System: { getSystemLanguage: () => 'en' } },
    util: { generateRandomUUID: randomUUID },
    PreferencesDraftStorage: class {
      read() { return ''; }
      async write() {}
    },
  };
  return new Function(...Object.keys(deps), `${source}\nreturn AppStore;`)(...Object.values(deps));
}

function createSheetHarness(items, lang = 'en') {
  const src = read('components/RequestSheet.ets');
  const methods = extractMethods(src, [
    'pagerId',
    'items',
    'safeIndex',
    'current',
    'askStateFor',
    'activeRequestOf',
    'answerIdOf',
    'shownAnswerId',
    'checkFor',
    'answerOnCard',
    'handleAnswered',
    'onItemsChanged',
  ]);
  const deps = {
    ...kit, IOS_PARITY_UI: false,
    ...botFeedback,
    ...requestFeedback,
    overviewStrings: () => ({ detailItemChanged: 'changed' }),
  };
  const cls = stripTypeScriptTypes(`class Sheet {\n${methods.join('\n\n')}\n}`);
  const Sheet = new Function(...Object.keys(deps), `${cls}\nreturn Sheet;`)(...Object.values(deps));
  const sheet = new Sheet();

  const toasts = [];
  const optimistic = [];
  const clearedIssues = [];
  let dismissed = 0;
  const list = [...items];

  Object.assign(sheet, {
    lang,
    scopeHostId: null,
    inboxFilter: 'all',
    activeIndex: 0,
    shownId: list[0]?.id ?? '',
    drawn: new kit.DrawnItem(),
    redraws: 0,
    justSaidExpanded: false,
    hostForeground: true, answersWait: false, closed: false,
    answering: false,
    secondTap: new kit.SecondTap(),
    pauseIfMoved: () => {},
    ensureJustSaidLoaded: () => {},
    onDismiss: () => { dismissed += 1; },
    store: {
      pendingAsksBySession: {},
      globalNeedItems: () => list,
      requestsGoneText: () => 'gone',
      showToast: (msg) => { toasts.push(msg); },
      clearActionIssue: (sid) => { clearedIssues.push(sid); },
      markRequestAnsweredOptimistically: (sid, reqId) => {
        optimistic.push([sid, reqId]);
        const idx = list.findIndex((it) => it.sessionId === sid && it.request?.id === reqId);
        if (idx >= 0) list.splice(idx, 1);
      },
    },
  });
  if (list[0]) {
    sheet.drawn.enter(sheet.answerIdOf(list[0]));
    sheet.secondTap.choose(sheet.shownAnswerId());
  }
  return { sheet, list, toasts, optimistic, clearedIssues, dismissed: () => dismissed };
}

function createDockHarness(req, storeOverrides = {}, lang = 'en') {
  const src = read('components/RequestDock.ets');
  const methods = extractMethods(src, [
    'current',
    'pendingGroup', 'runTracked', 'shownKey', 'isReqBusy', 'permissionCheck',
    'planCardInSight', 'accessOpen', 'diffOpen', 'hasSheetBody', 'sheetSubjectText',
    'isRefusal',
    'allowStep',
    'targetOpen',
    'targetKey',
    'setTargetOpen',
    'confirmShown',
    'acceptAnswerOutcome',
    'handleAnswerThrown',
    'runAction',
    'submitPlanBuild',
    'submitPlanFeedback',
    'submitPublish',
    'submitReport',
    'submitSshAccess',
    'submitSshExec',
    'submitSshRollout',
    'submitDecision',
  ]);
  const deps = {
    ...kit,
    ...botFeedback,
    ...requestFeedback,
    showAppToast: (msg) => { toasts.push(msg); },
    OPEN_TARGET: '__open_target__',
    requestStrings: () => ({ publisherHandleInvalid: 'invalid handle' }),
    submitDecisionAnswer: async () => {
      if (storeOverrides.submitDecisionAnswer) return await storeOverrides.submitDecisionAnswer();
    },
  };
  const cls = stripTypeScriptTypes(`class Dock {\n${methods.join('\n\n')}\n}`);
  const Dock = new Function(...Object.keys(deps), `${cls}\nreturn Dock;`)(...Object.values(deps));
  const dock = new Dock();

  let answered = 0;
  const toasts = [];
  const clearedIssues = [];
  Object.assign(dock, {
    sessionId: 'h1/s1',
    hostId: 'h1',
    hostName: 'Mac',
    folder: '/work',
    requests: [req],
    activeIndex: 0,
    online: true,
    lang,
    busy: false,
    dockError: '',
    planOptionId: '',
    planKeepMode: false,
    planFeedback: '',
    openedKey: '',
    pubVisibility: 'public',
    pubHandle: 'me',
    pubNotes: '',
    botGrantLevel: 'read',
    answersWait: false,
    hostForeground: true, closed: false, keyboardUp: false,
    pendingActions: new PendingActionTracker(() => {}), pendingTick: 0,
    inSheet: true,
    lastRequestId: req.id,
    secondTap: new kit.SecondTap(),
    pause: { reveal: () => {} },
    check: undefined,
    onOpenRequest: () => {},
    onAnswered: () => { answered += 1; },
    store: {
      requestsGoneText: () => 'gone',
      showToast: (msg) => { toasts.push(msg); },
      clearActionIssue: (sid) => { clearedIssues.push(sid); },
      ...storeOverrides,
    },
  });
  dock.secondTap.choose(kit.requestAnswerId(req));
  return { dock, answered: () => answered, toasts, clearedIssues };
}

function createIndexNoticeHarness(item, resolveImpl, lang = 'en') {
  const src = read('pages/Index.ets');
  const start = src.indexOf('  private async handleNoticePress(');
  const end = src.indexOf('  private tellIfGone(', start);
  const cls = stripTypeScriptTypes(`class Page {\n${src.slice(start, end)}\n}`);
  const deps = {
    ...kit,
    ...notifAnswers, notificationPermissionOption, securityLock: { isLocked: false },
    NoticeSubjects: { content: notifAnswers.NoticeSubjects.content, digest: async () => 'same' },
    notificationController: { snapshot: () => ({ prefs: { showDetails: true, requireAuthBeforeAllow: false } }) },
    ...requestFeedback,
    systemTabletStrings: () => ({ notifRequestGone: 'gone', notifChoiceChanged: 'changed' }),
  };
  const Page = new Function(...Object.keys(deps), `${cls}\nreturn Page;`)(...Object.values(deps));
  const page = new Page();

  const opened = [];
  const toasts = [];
  const clearedIssues = [];
  const Store = loadAppStoreClass();
  const store = new Store();
  store.languagePreference = lang;
  store.sendPermissionChoice = async (...args) => {
    const out = await resolveImpl(...args);
    if (out.gone) return { status: 'already_answered' };
    if (out.failure) return { status: 'failed', error: out.failure, failureCode: out.failureCode };
    return { status: 'answered' };
  };
  store.clearActionIssue = (sid) => { clearedIssues.push(sid); };
  store.refreshPendingAsks = () => {};
  Object.assign(page, {
    security: { locked: false },
    strings: () => ({ language: lang }),
    tellIfGone: () => {},
    nextRouteId: () => 1,
    pushRoute: () => {},
    pushShell: route => opened.push([route.kind, route.hostId, route.targetId]),
    openSessionWithExternalPlan: (sid, eid) => { opened.push([sid, eid]); },
    store: {
      globalNeedItems: () => [item],
      pendingAsksBySession: { [item.sessionId]: { requests: [item.request], loading: false } },
      readingPendingAsks: () => false,
      hostConnectionGeneration: () => 1,
      workflowOwner: () => 'person', hostPairingKey: id => id, overviewResolutionScope: id => id,
      isHostConnected: () => true,
      showToast: (msg) => { toasts.push(msg); },
      clearActionIssue: (sid) => { clearedIssues.push(sid); },
      resolvePermissionOutcome: store.resolvePermissionOutcome.bind(store),
      draftText: () => '',
      setDraft: () => {},
    },
  });
  return { page, opened, toasts, clearedIssues };
}

const makePermissionItem = (id, reqId, sessionId = 'h1/s1') => ({
  id: `${sessionId}::${id}`,
  kind: 'session',
  hostId: 'h1',
  hostName: 'Mac',
  hostOnline: true,
  title: 'Run tests',
  sessionId,
  folder: '/work',
  projectName: 'demo',
  askedAt: 1,
  request: {
    id,
    entryId: `e-${id}`,
    kind: 'permission',
    entry: {
      permission: {
        requestId: reqId,
        title: 'npm test', risk: 'safe', actionKind: 'execute', command: 'npm test',
        toolKind: 'execute',
        rawInput: 'npm test',
        options: [
          { optionId: 'allow', label: 'Allow', kind: 'allow_once' },
          { optionId: 'deny', label: 'Deny', kind: 'reject_once' },
        ],
      },
    },
  },
});

test('#375 RequestSheet answerOnCard keeps item on refusal and timeout, advances only on accepted or gone', async () => {
  for (const lang of ['en', 'zh-CN']) {
    // 1. Computer refusal
    {
      const item1 = makePermissionItem('r1', 'req-1');
      const item2 = makePermissionItem('r2', 'req-2');
      const h = createSheetHarness([item1, item2], lang);
      await h.sheet.answerOnCard(item1, async (check) => {
        check('req-1');
        return { failure: 'Policy refused', failureCode: 'forbidden' };
      });
      assert.equal(h.optimistic.length, 0);
      assert.equal(h.sheet.current()?.id, item1.id);
      assert.equal(h.toasts.length, 1);
      assert.match(h.toasts[0], /Policy refused/);
      assert.deepEqual(h.clearedIssues, ['h1/s1']);
    }

    // 2. Slow timeout — must NOT claim nothing was sent
    {
      const item1 = makePermissionItem('r1', 'req-1');
      const h = createSheetHarness([item1], lang);
      await h.sheet.answerOnCard(item1, async (check) => {
        check('req-1');
        return { failure: 'Host response timed out', failureCode: 'timeout' };
      });
      assert.equal(h.optimistic.length, 0);
      assert.equal(h.dismissed(), 0);
      assert.equal(h.toasts.length, 1);
      if (lang === 'en') {
        assert.ok(!/was not sent/i.test(h.toasts[0]), `timeout claimed not sent: ${h.toasts[0]}`);
        assert.match(h.toasts[0], /timed out/i);
      } else {
        assert.ok(!h.toasts[0].includes('未能发送'), `ZH timeout claimed not sent: ${h.toasts[0]}`);
        assert.match(h.toasts[0], /超时/);
      }
    }

    // 3. Already answered elsewhere (gone) — advances without a second toast
    {
      const item1 = makePermissionItem('r1', 'req-1');
      const item2 = makePermissionItem('r2', 'req-2');
      const h = createSheetHarness([item1, item2], lang);
      await h.sheet.answerOnCard(item1, async (check) => {
        check('req-1');
        return { gone: true };
      });
      assert.equal(h.optimistic.length, 1);
      assert.equal(h.toasts.length, 0);
      assert.equal(h.sheet.current()?.id, item2.id);
    }

    // 4. Accepted + double-tap protection (#340) still drops immediate tap on next item
    {
      const item1 = makePermissionItem('r1', 'req-1');
      const item2 = makePermissionItem('r2', 'req-2');
      const h = createSheetHarness([item1, item2], lang);
      await h.sheet.answerOnCard(item1, async (check) => {
        check('req-1');
        return {};
      });
      assert.equal(h.sheet.current()?.id, item2.id);
      h.sheet.drawn.enter(h.sheet.answerIdOf(item2));
      let secondSent = false;
      await h.sheet.answerOnCard(item2, async (check) => {
        check('req-2');
        secondSent = true;
        return {};
      });
      assert.equal(secondSent, false, 'second tap right after advancing must be dropped');
      assert.equal(h.sheet.current()?.id, item2.id);
    }
  }
});

test('#375 RequestDock stops on refusal/timeout across permission, plan feedback, settings, file_access, device, project_mcp', async () => {
  // Permission refusal + timeout
  const permReq = makePermissionItem('r1', 'req-1').request;
  for (const [kind, outcome] of [
    ['refusal', { failure: 'Denied by host', failureCode: 'forbidden' }],
    ['timeout', { failure: 'Host response timed out', failureCode: 'timeout' }],
  ]) {
    const h = createDockHarness(permReq, {
      resolvePermission: async () => outcome,
    }, 'en');
    await h.dock.runAction(permReq, 'allow');
    assert.equal(h.answered(), 0, `permission ${kind} must not call onAnswered`);
    assert.ok(h.dock.dockError.length > 0, `permission ${kind} must set dockError`);
    assert.deepEqual(h.clearedIssues, ['h1/s1'], `permission ${kind} clears generic action banner`);
    if (kind === 'timeout') {
      assert.ok(!/was not sent/i.test(h.dock.dockError), `timeout claimed not sent: ${h.dock.dockError}`);
      assert.match(h.dock.dockError, /timed out/i);
    } else {
      assert.match(h.dock.dockError, /Denied by host/);
    }
  }

  // Plan feedback keeps typed text on refusal and timeout, clears on success
  const planReq = {
    id: 'plan-1',
    entryId: 'e-plan',
    kind: 'plan',
    entry: {
      permission: {
        requestId: 'req-plan',
        title: 'Plan',
        options: [
          { optionId: 'build', label: 'Build', kind: 'allow_once' },
          { optionId: 'keep', label: 'Keep planning', kind: 'reject_once', acceptsText: true },
        ],
      },
    },
  };
  for (const outcome of [
    { failure: 'Session busy', failureCode: 'busy' },
    { failure: 'timeout', failureCode: 'timeout' },
  ]) {
    const h = createDockHarness(planReq, { resolvePermission: async () => outcome }, 'zh-CN');
    h.dock.planKeepMode = true;
    h.dock.planFeedback = 'Please add tests first';
    await h.dock.submitPlanFeedback(planReq);
    assert.equal(h.answered(), 0);
    assert.equal(h.dock.planKeepMode, true);
    assert.equal(h.dock.planFeedback, 'Please add tests first');
    assert.ok(h.dock.dockError.length > 0);
    if (outcome.failureCode === 'timeout') {
      assert.ok(!h.dock.dockError.includes('未能发送'));
    }
  }

  // Settings, file_access, device, project_mcp, project_hooks, mcp_change
  const dockCases = [
    ['settings', 'change', 'answerSettingsChange'],
    ['file_access', 'decline', 'declineFileAccess'],
    ['device', 'session', 'answerDeviceAccess'],
    ['project_mcp', 'use', 'answerProjectMcp'],
    ['project_hooks', 'use', 'answerProjectHooks'],
    ['mcp_change', 'confirm', 'answerMcpChange'],
  ];
  for (const [reqKind, actionId, storeMethod] of dockCases) {
    const entry = reqKind === 'settings' ? { settingsChange: { items: [{ name: 'language' }] } }
      : reqKind === 'device' ? { deviceAccess: { deviceName: 'Mac' } } : {};
    const req = { id: `id-${reqKind}`, entryId: `e-${reqKind}`, kind: reqKind, entry };
    const h = createDockHarness(req, {
      [storeMethod]: async () => ({ failure: 'timeout', failureCode: 'timeout' }),
    }, 'en');
    h.dock.headlineFor = () => 'Mac';
    await h.dock.runAction(req, actionId);
    assert.equal(h.answered(), 0, `${reqKind} timeout must not call onAnswered`);
    assert.match(h.dock.dockError, /timed out/i, `${reqKind} timeout wording`);
    assert.ok(!/was not sent/i.test(h.dock.dockError), `${reqKind} must not claim not sent`);
  }
});

test('terminal revocation reports a missing terminal, an old host and a disconnected host', async () => {
  const Store = loadAppStoreClass();
  const store = new Store();
  const calls = [];
  let code = 'not_found';
  const client = new HostSessions('h1', 'Studio', async (raw) => {
    const { id, method, params } = JSON.parse(raw);
    calls.push([method, params]);
    client.receive(code ? { type: 'error', id, error: { code, message: code } } : { type: 'response', id });
  }, () => {});
  store.clients.set('h1', client);
  const revoke = () => store.revokeTerminalAccess('h1/s1', 't1');
  await assert.rejects(revoke, { code: 'not_found' });
  code = 'unknown_method';
  await assert.rejects(revoke, { code: 'unknown_method' });
  code = '';
  await revoke();
  store.clients.delete('h1');
  await assert.rejects(revoke, /offline/i);
  assert.deepEqual(calls, Array(3).fill(['terminals.revokeAccess', { sessionId: 's1', terminalId: 't1' }]));
});

test('#375 AppStore dock answer methods return AnswerOutcome on refusal, timeout, offline, and gone', async () => {
  const Store = loadAppStoreClass();
  const store = new Store();
  store.languagePreference = 'en';
  store.hosts = [{ id: 'h1', name: 'Studio', signal: 'connected', connection: 'direct' }];
  store.activeSessionId = 'h1/s1';
  store.readySession = 'h1/s1';

  let mode = 'refuse';
  const client = new HostSessions('h1', 'Studio', async (raw) => {
    const { id } = JSON.parse(raw);
    if (mode === 'refuse') {
      client.receive({ type: 'error', id, error: { code: 'forbidden', message: 'Not allowed' } });
    } else if (mode === 'timeout') {
      client.receive({ type: 'error', id, error: { code: 'timeout', message: 'Host response timed out' } });
    } else if (mode === 'gone') {
      client.receive({ type: 'error', id, error: { code: 'not_found', message: 'not_found' } });
    } else {
      client.receive({ type: 'response', id, result: {} });
    }
  }, () => {});
  store.clients.set('h1', client);

  const calls = [
    () => store.answerSettingsChange('h1/s1', 'e1', 'change'),
    () => store.declineFileAccess('h1/s1', 'e1'),
    () => store.answerDeviceAccess('h1/s1', 'e1', 'session'),
    () => store.answerProjectMcp('h1/s1', 'e1', 'use'),
    () => store.answerProjectHooks('h1/s1', 'e1', 'use'),
    () => store.answerMcpChange('h1/s1', 'e1', 'confirm'),
    () => store.answerSurfaceAccess('h1/s1', 'e1', 'allow'),
    () => store.answerMemory('h1/s1', 'e1', true),
    () => store.answerControlAsk('h1/s1', 'e1', 'done'),
    () => store.answerBrowserOrigin('h1/s1', 'e1', 'session'),
    () => store.answerComputerApp('h1/s1', 'e1', 'session'),
    () => store.declineComputerSetup('h1/s1', 'e1'),
    () => store.answerReportOutcome('h1/s1', 'e1', { kind: 'skipped' }),
    () => store.answerWorkflowSuggestion('h1/s1', 'c1', 'start'),
  ];

  mode = 'refuse';
  for (const call of calls) {
    const out = await call();
    assert.equal(out?.failure, 'Not allowed');
    assert.equal(out?.failureCode, 'forbidden');
  }

  mode = 'timeout';
  for (const call of calls) {
    const out = await call();
    assert.equal(out?.failureCode, 'timeout');
    assert.equal(store.sessionIssue, 'action');
    store.clearActionIssue('h1/s1');
    assert.equal(store.sessionIssue, '');
  }

  mode = 'gone';
  for (const call of calls) {
    const out = await call();
    assert.equal(out?.gone, true);
  }
});

test('#375 Index notification Allow/Deny opens Inbox and explains failure on refusal and timeout', async () => {
  const item = makePermissionItem('r1', 'req-1');
  const press = { action: 'allow', digest: 'same', sessionId: 'h1/s1', requestId: 'req-1', entryId: 'e-r1', replyText: '' };

  for (const lang of ['en', 'zh-CN']) {
    // Refusal
    {
      const h = createIndexNoticeHarness(item, async () => ({ failure: 'Policy blocked', failureCode: 'forbidden' }), lang);
      await h.page.handleNoticePress(press);
      assert.deepEqual(h.opened, [['need', 'h1', 'req-1']]);
      assert.equal(h.toasts.length, 1);
      assert.match(h.toasts[0], /Policy blocked/);
      assert.deepEqual(h.clearedIssues, ['h1/s1']);
    }

    // Timeout — does not claim nothing was sent, opens Inbox
    {
      const h = createIndexNoticeHarness(item, async () => ({ failure: 'Host response timed out', failureCode: 'timeout' }), lang);
      await h.page.handleNoticePress(press);
      assert.deepEqual(h.opened, [['need', 'h1', 'req-1']]);
      assert.equal(h.toasts.length, 1);
      if (lang === 'en') {
        assert.ok(!/was not sent/i.test(h.toasts[0]));
        assert.match(h.toasts[0], /timed out/i);
      } else {
        assert.ok(!h.toasts[0].includes('未能发送'));
        assert.match(h.toasts[0], /超时/);
      }
    }

    // Gone — does not open Inbox or duplicate toast
    {
      const h = createIndexNoticeHarness(item, async () => ({ gone: true }), lang);
      await h.page.handleNoticePress(press);
      assert.deepEqual(h.opened, []);
      assert.deepEqual(h.toasts, []);
    }

    // Deny action also opens Inbox and explains failure on refusal and timeout
    const denyPress = { ...press, action: 'deny' };
    for (const outcome of [
      { failure: 'Policy blocked', failureCode: 'forbidden' },
      { failure: 'Host response timed out', failureCode: 'timeout' },
    ]) {
      const h = createIndexNoticeHarness(item, async () => outcome, lang);
      await h.page.handleNoticePress(denyPress);
      assert.deepEqual(h.opened, [['need', 'h1', 'req-1']]);
      assert.equal(h.toasts.length, 1);
      if (outcome.failureCode === 'timeout') {
        assert.ok(lang === 'en' ? !/was not sent/i.test(h.toasts[0]) : !h.toasts[0].includes('未能发送'));
      }
    }
  }
});

test('#375 RequestDock plan build, thrown errors, not_found gone, and double-tap protection', async () => {
  const planReq = {
    id: 'plan-1',
    entryId: 'e-plan',
    kind: 'plan',
    entry: {
      permission: {
        requestId: 'req-plan',
        title: 'Plan',
        options: [{ optionId: 'build', label: 'Build', kind: 'allow_once' }],
      },
    },
  };

  // Plan build refusal and timeout stay on request; gone and accepted advance.
  for (const outcome of [
    { failure: 'Refused', failureCode: 'forbidden' },
    { failure: 'Host response timed out', failureCode: 'timeout' },
  ]) {
    const h = createDockHarness(planReq, { resolvePermission: async () => outcome }, 'en');
    await h.dock.submitPlanBuild(planReq);
    assert.equal(h.answered(), 0);
    assert.ok(h.dock.dockError.length > 0);
    if (outcome.failureCode === 'timeout') assert.ok(!/was not sent/i.test(h.dock.dockError));
  }
  {
    const h = createDockHarness(planReq, { resolvePermission: async () => ({ gone: true }) }, 'en');
    await h.dock.submitPlanBuild(planReq);
    assert.equal(h.answered(), 1);
    assert.equal(h.dock.dockError, '');
  }

  // Throwing methods (bot_change, ssh_access, decision, publish, report):
  // - refusal/timeout keep request with localized wording
  // - not_found toasts gone and advances
  const sshReq = { id: 'ssh-1', entryId: 'e-ssh', kind: 'ssh_access', entry: {} };
  {
    const h = createDockHarness(sshReq, {
      answerSshAccess: async () => { throw new HostCallError('timeout', 'Timed out waiting for host'); },
    }, 'zh-CN');
    await h.dock.submitSshAccess(sshReq, 'allow');
    assert.equal(h.answered(), 0);
    assert.match(h.dock.dockError, /超时/);
    assert.ok(!h.dock.dockError.includes('未能发送'));
  }
  {
    const h = createDockHarness(sshReq, {
      answerSshAccess: async () => { throw new HostCallError('not_found', 'not_found'); },
    }, 'en');
    await h.dock.submitSshAccess(sshReq, 'allow');
    assert.equal(h.answered(), 1);
    assert.deepEqual(h.toasts, ['gone']);
    assert.equal(h.dock.dockError, '');
  }

  // Double-tap (AnswerNotShown from SecondTap) does not set dockError or advance.
  {
    const req = makePermissionItem('r2', 'req-2').request;
    const h = createDockHarness(req, {
      resolvePermission: async () => ({}),
    }, 'en');
    // Simulate automatic transition to req just now so SecondTap drops an immediate tap.
    h.dock.secondTap.show('r1', Date.now());
    h.dock.secondTap.show(kit.requestAnswerId(req), Date.now());
    await h.dock.runAction(req, 'allow');
    assert.equal(h.answered(), 0);
    assert.equal(h.dock.dockError, '');
  }
});

test('#375 clearActionIssue only clears generic action issue and offline returns offline outcome', async () => {
  const Store = loadAppStoreClass();
  const store = new Store();
  store.activeSessionId = 'h1/s1';
  store.issue('h1/s1', 'unsure');
  store.clearActionIssue('h1/s1');
  assert.equal(store.sessionIssue, 'unsure');

  store.issue('h1/s1', 'action');
  store.clearActionIssue('h1/s1');
  assert.equal(store.sessionIssue, '');

  // Offline host returns definite offline failure outcome instead of silent void.
  const out = await store.answerSettingsChange('h1/s1', 'e1', 'change');
  assert.equal(out.failureCode, 'offline');
  const decisionEn = requestFeedback.evaluateAnswerOutcome(out, 'en');
  const decisionZh = requestFeedback.evaluateAnswerOutcome(out, 'zh-CN');
  assert.equal(decisionEn.leaveRequest, false);
  assert.match(decisionEn.message, /not connected/i);
  assert.match(decisionZh.message, /未连接/);
});
