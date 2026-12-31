import { needCardIdentity } from '../main/ets/yuyu/parity/YuyuNeedModel.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { all, controls, load, mountedComponent } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { shownLanguage } from '../../../yuyu_kit/src/main/ets/index.ts';
import { buildArtifactConsentAnswerParams } from '../main/ets/state/ArtifactsProtocol.ts';
import { buildPluginTokenParams } from '../main/ets/state/MarketplaceProtocol.ts';
import * as requestFeedback from '../main/ets/state/RequestAnswerFeedback.ts';
import { HostRequestNotStarted, ownAnswers } from '../main/ets/state/HostSessions.ts';
import { shouldLeaveOverviewDetail } from '../main/ets/state/OverviewDecisionNote.ts';
import { WorkflowStepOver } from '../main/ets/state/WorkflowNote.ts';
import { yuyuSecurityText } from '../main/ets/yuyu/YuyuSecurityText.ts';
import { openApp } from './app-store.mjs';
import { workflowParts } from './workflow-parts.mjs';

const choices = [
  ['devices.answerAccess', 'session', 'deny'],
  ['surfaces.answerAccess', 'allow', 'deny'],
  ['settings.answerChange', 'change', 'keep'],
  ['browser.answerOrigin', 'project', 'deny'],
  ['computer.answerApp', 'session', 'deny'],
  ['sessions.answerSshAccess', 'allow_readonly', 'deny'],
  ['sessions.answerSshExec', 'run', 'deny'],
  ['sessions.answerSshRollout', 'continue', 'stop'],
  ['sessions.answerProjectMcp', 'use', 'skip'],
  ['sessions.answerProjectHooks', 'all', 'skip'],
  ['market.answerMcpChange', 'confirm', 'decline'],
  ['market.answerExtensionChange', 'confirm', 'decline'],
  ['market.answerPublish', 'confirm', 'later'],
  ['bots.answerChange', 'confirm', 'decline'],
  ['sessions.answerBotTargetAccess', 'allow_once', 'decline'],
  ['sessions.answerBotSshAccess', 'allow_permanent', 'decline'],
  ['routines.answerChange', 'confirm', 'decline'],
].map(([method, yes, no]) => [method, { decision: yes }, { decision: no }]);

choices.push(
  ['permissions.respond', { values: { choice: 'yes' } }, { optionId: 'deny' }],
  ['decisions.answer', { kind: 'pick' }, { kind: 'skip' }],
  ['bots.channelReplyAnswer', { action: 'send' }, { action: 'keep' }],
  ['bots.deliveryAction', { action: 'merge' }, { action: 'hold' }],
  ['bots.deliveryAction', { action: 'push_pr' }, { action: 'discard' }],
  ['bots.deliveryAction', { action: 'continue' }],
  ['workflows.answerSuggestion', { answer: 'start' }, { answer: 'decline' }],
  ['workflows.answerSuggestion', { answer: 'save' }],
  ['workflows.approve', { workflowId: 'w', hash: 'abc' }],
  ['tasks.review', { approve: true }, { approve: false }],
  ['tasks.answer', { outcome: 'done' }],
  ['artifacts.consent', { allow: true }, { allow: false }],
  ['plugins.install', { token: 'plan' }],
  ['plugins.applyUpdate', { pluginId: 'plugin', updateToken: 'update' }],
  ['plugins.applyUpdate', { pluginId: 'plugin' }],
  ['genui.submit', { values: {} }],
);

async function connected(enabled = true, taskResult = null) {
  const prompts = [];
  const sent = [];
  const accountSession = { state: { status: 'signedOut' }, sessionGeneration: 1 };
  const securityLock = {
    lockCount: 0, isLocked: false, snapshot: () => ({ confirmFullAccess: true }),
    verifySensitiveAction: async (prompt) => { prompts.push(prompt); return 'success'; },
    mayChooseFullAccess: async (prompt) => { prompts.push(prompt); return true; },
  };
  const { store } = openApp(new Map(), {
    accountSession, securityLock, buildArtifactConsentAnswerParams, buildPluginTokenParams, shownHostName: host => host.name,
    notificationController: { snapshot: () => ({ prefs: { requireAuthBeforeAllow: enabled } }) },
    swarmFullSnapshotOf: () => undefined, swarmBadgeSummaryOf: () => undefined, swarmMemberInfoOf: () => undefined,
  });
  store.savedHosts.set('h1', store.hosts[0]);
  store.connections.clear();
  store.newLink = () => ({
    carriesBytes: true, connectionGeneration: 1, setDesktopLocked() {}, setForeground() {}, async connect() {},
    async send(raw, upload, onRaw, canSend, mode) {
      const request = JSON.parse(raw);
      sent.push({ request, canSend, mode });
      const result = request.method.startsWith('plugins.') ? { plugins: [] } :
        request.method.startsWith('tasks.') ? taskResult : null;
      client.receive({ type: 'response', id: request.id, result });
    },
  });
  await store.reconnect('h1');
  store.refreshHostPlugins = async () => [];
  const client = store.clients.get('h1');
  const entry = { id: 'e', kind: 'device_access', deviceAccess: { id: 'e' } };
  store.threads['h1/s'] = { sessionId: 'h1/s', entries: [entry] };
  const allow = () => client.call(client.wire.answerDeviceAccess('s', 'e', 'session'));
  return { store, client, securityLock, accountSession, prompts, sent, entry, allow };
}

test('a local offline cancellation at the first frame rejects the stale transcript approval', async () => {
  const { store, sent } = await connected(false);
  const permission = { requestId: 'p', sessionId: 's', toolKind: 'read', title: 'cat file', filePath: 'file',
    rawInput: 'cat file', options: [{ optionId: 'one', kind: 'allow_once' }] };
  store.threads['h1/s'].entries = [{ id: 'e', kind: 'permission', permission }];
  store.connections.get('h1').send = async (_raw, _upload, _onRaw, canSend) => {
    assert.equal(canSend(false, false), true);
    permission.commandInput = JSON.stringify({ command: 'cat file', cwd: '/demo/sub' });
    assert.equal(canSend(false, true), false);
    throw new Error('offline');
  };
  await assert.rejects(store.resolvePermission('h1/s', 'p', 'one'), HostRequestNotStarted);
  assert.deepEqual(sent, []);
});

for (const enabled of [true, false]) {
  for (const [toolKind, command] of [['read', 'cat file'], ['search', 'rg term']]) {
    test(`a queued ${toolKind} approval needs a fresh review when a directory appears (verification ${enabled})`, async () => {
      const { store, sent, prompts } = await connected(enabled);
      const permission = {
        requestId: 'p', sessionId: 's', toolKind, title: command, rawInput: command,
        filePath: toolKind === 'read' ? 'file' : undefined,
        options: [{ optionId: 'one', kind: 'allow_once' }],
      };
      const entry = { id: 'e', kind: 'permission', permission };
      store.threads['h1/s'].entries = [entry];
      const reviewed = kit.permissionOpenKey(permission);
      const link = store.connections.get('h1');
      const send = link.send;
      let replay;
      link.send = async (raw, upload, onRaw, canSend, mode) => {
        assert.equal(canSend(false, false), true);
        entry.permission = { ...permission, commandInput: JSON.stringify({ command, cwd: '/demo/sub' }) };
        replay = canSend(true, false);
        if (!canSend(false)) throw new HostRequestNotStarted('Review changed');
        return send(raw, upload, onRaw, canSend, mode);
      };
      const allow = () => store.resolvePermission('h1/s', 'p', 'one');
      await assert.rejects(allow(), /Review changed/);
      assert.equal(replay, false);
      assert.deepEqual(sent, []);
      assert.notEqual(kit.permissionOpenKey(entry.permission), reviewed);
      assert.equal(kit.dockAllowStep(entry.permission, 'line', false, true), 'open');
      assert.match(kit.permissionTargetText(kit.permissionTarget(entry.permission), false), /\/demo\/sub/);
      assert.equal(kit.dockAllowStep(entry.permission, 'open', true, true), 'now');
      await allow();
      assert.deepEqual(sent.map(call => [call.request.method, call.mode]), [['permissions.respond', 'noReplay']]);
      assert.equal(prompts.length, enabled ? 2 : 0);
    });
  }

  for (const [phone, computer] of [[false, true], [false, false], [true, true]]) {
    test(`paired direct approvals with verification ${enabled}, phone ${phone}, computer ${computer}`, async () => {
      const { store, prompts, sent, accountSession, allow } = await connected(enabled);
      if (computer) store.savedHosts.get('h1').account = 'owner';
      if (phone) accountSession.state = { status: 'signedIn', reading: { account: { id: 'owner' } } };
      store.threads['h1/s'].entries.push({ id: 'b', kind: 'bot_target_access', botTargetAccess: { id: 'b', level: 'full' } });
      await allow();
      await store.answerBotTargetAccess('h1/s', 'b', 'allow_once', 'all_projects', [], 'full');
      assert.equal(prompts.length, enabled ? 2 : 1);
      assert.deepEqual(sent.map(s => s.request.method), ['devices.answerAccess', 'sessions.answerBotTargetAccess']);
    });
  }

  test('only approvals prompt when verification is ' + (enabled ? 'on' : 'off'), async () => {
    const { client, sent, prompts } = await connected(enabled);
    for (const [method, yes, no] of choices) {
      for (const params of [yes, no].filter(Boolean)) {
        const expected = enabled && params === yes;
        await client.call(client.wire.request(method, params));
        assert.equal(prompts.length, Number(expected), method + JSON.stringify(params));
        assert.equal(sent.length, 1, method);
        if (expected) assert.equal(sent[0].mode, 'noReplay', method);
        prompts.length = sent.length = 0;
      }
    }
  });
}

test('cancelling verification leaves the card and lets the user try again', async () => {
  const { securityLock, allow, sent, store, entry, client } = await connected();
  securityLock.verifySensitiveAction = async () => 'canceled';
  await assert.rejects(allow(), error => error instanceof HostRequestNotStarted &&
    error.message === yuyuSecurityText(shownLanguage()).verificationRequired);
  assert.equal(sent.length, 0);
  assert.equal(client.wire.pending.size, 0);
  assert.equal(store.getThread('h1/s').entries[0], entry);
  securityLock.verifySensitiveAction = async () => 'success';
  await allow();
  assert.equal(sent.length, 1);
});

for (const [reason, invalidate] of [
  ['disconnect', ({ client }) => { client.setConnected(false); client.setConnected(true); }],
  ['new connection', ({ store }) => store.connections.get('h1').connectionGeneration++],
  ['account switch', ({ accountSession }) => accountSession.sessionGeneration++],
  ['new pairing', ({ store }) => { store.hostPairingKey = () => 'different'; }],
  ['lock and unlock', ({ securityLock }) => securityLock.lockCount++],
  ['background', ({ store }) => { store.setForeground(false); store.foreground = true; }],
  ['answer from another device', ({ entry }) => { entry.deviceAccess.decision = 'deny'; }],
  ['card removed', ({ store }) => { store.threads['h1/s'].entries = []; }],
]) {
  test('approval is invalidated during verification by ' + reason, async () => {
    const app = await connected();
    const answer = app.allow();
    assert.equal(app.prompts.length, 1);
    invalidate(app);
    await assert.rejects(answer, HostRequestNotStarted);
    assert.equal(app.sent.length, 0);
  });
  if (!['answer from another device', 'card removed'].includes(reason)) {
    test('a plugin batch is invalidated during verification by ' + reason, async () => {
      const app = await connected();
      const batch = app.store.verifyPluginBatch(['h1']);
      assert.equal(app.prompts.length, 1);
      invalidate(app);
      await assert.rejects(batch, HostRequestNotStarted);
      assert.equal(app.sent.length, 0);
    });
  }
}

test('the queued approval still needs a current request and cannot be replayed', async () => {
  const { allow, store, entry } = await connected();
  store.connections.get('h1').send = async (raw, upload, onRaw, canSend, mode) => {
    assert.equal(mode, 'noReplay');
    assert.equal(canSend(false, false), true);
    assert.equal(canSend(true), false);
    entry.deviceAccess.decision = 'deny';
    assert.equal(canSend(false), false);
    throw new Error('cancelled in queue');
  };
  await assert.rejects(allow(), /cancelled in queue/);
});

test('background reads and foreground refusals do not require verification', async () => {
  const { client, store, sent, prompts } = await connected();
  store.foreground = false;
  await client.call(client.wire.request('settings.get'));
  await assert.rejects(client.call(client.wire.answerDeviceAccess('s', 'e', 'deny')), HostRequestNotStarted);
  assert.equal(sent.length, 1);
  store.foreground = true;
  await client.call(client.wire.answerDeviceAccess('s', 'e', 'deny'));
  await client.call(client.wire.request('plugins.declineUpdate', { pluginId: 'p' }));
  await client.call(client.wire.request('plugins.discard', { token: 'unused' }));
  assert.equal(sent.length, 4);
  assert.deepEqual(prompts, []);
});

test('a consent settled during verification cannot be sent', async () => {
  const { store, sent, prompts } = await connected();
  let open = true;
  const answer = store.answerArtifactConsent('h1', 'r', true, () => open);
  open = false;
  await assert.rejects(answer, HostRequestNotStarted);
  assert.equal(prompts.length, 1);
  assert.deepEqual(sent, []);
});

test('a channel reply may settle in the thread before the Bot list refreshes', async () => {
  const { store, client, sent, entry } = await connected();
  entry.kind = 'bot_channel_reply';
  entry.botChannelReply = { id: 'e', botId: 'bot', replyId: 'reply', state: 'waiting' };
  const answer = client.call(client.wire.answerBotChannelReply('bot', 'reply', true));
  entry.botChannelReply.state = 'kept';
  await assert.rejects(answer, HostRequestNotStarted);
  assert.deepEqual(sent, []);
});

test('a different task round can change without replacing the one being approved', async () => {
  const { store, client, sent } = await connected();
  const rounds = [{ id: 'one', state: 'review' }, { id: 'two', state: 'working' }];
  store.taskViews['h1/t'] = { rounds, needs: [] };
  const review = () => client.call(client.wire.reviewTaskRound('t', 'one', true));
  const first = review();
  rounds[1].state = 'review';
  await first;
  const second = review();
  rounds[0].state = 'done';
  await assert.rejects(second, HostRequestNotStarted);
  assert.equal(sent.length, 1);
});

test('permission choices, Bot changes and Full access each prompt only once', async () => {
  const { store, prompts, sent } = await connected();
  const permission = { requestId: 'p', options: [{ optionId: 'one', kind: 'allow_once' }] };
  store.threads['h1/s'].entries = [
    { id: 'p', kind: 'permission', permission },
    { id: 'b', kind: 'bot_change', botChange: { id: 'b', action: 'update', bot: { grants: [] } } },
    { id: 't', kind: 'bot_target_access', botTargetAccess: { id: 't', level: 'full' } },
  ];
  await store.resolvePermission('h1/s', 'p', 'one');
  await store.answerBotChange('h1/s', 'b', 'confirm');
  await store.answerBotTargetAccess('h1/s', 't', 'allow_once', 'all_projects', [], 'full');
  assert.equal(prompts.length, 3);
  assert.deepEqual(sent.map(call => call.mode), ['noReplay', 'noReplay', 'noReplay']);
});

test('forwarding a verified form to the original Bot session does not prompt again', async () => {
  const { store, client, prompts } = await connected();
  store.botWorkApprovalRouteFor = () => ({
    kind: 'direct', targetHostId: 'h1', targetSessionId: 's',
    fallbackHostId: 'h1', fallbackSessionId: 'review',
  });
  store.threads['h1/s'].entries = [{ id: 'e', kind: 'elicitation', permission: { requestId: 'form' } }];
  const attempts = [];
  store.connections.get('h1').send = async (raw, upload, onRaw, canSend, mode) => {
    const { id, params } = JSON.parse(raw);
    attempts.push([params.sessionId, mode, canSend(false), canSend(true)]);
    if (params.sessionId === 's') client.receive({ type: 'error', id, error: { code: 'restricted', message: 'Restricted' } });
    else client.receive({ type: 'response', id, result: null });
  };
  await store.submitElicitationForm('h1/s', 'form', {});
  assert.equal(prompts.length, 1);
  assert.deepEqual(attempts, [['s', 'noReplay', true, false], ['review', 'noReplay', true, false]]);
});

async function formSheet(redirected) {
  const app = await connected();
  const { store } = app;
  const { RequestSheet } = load('components/RequestSheet.ets', {
    ...kit, ...requestFeedback, ownAnswers, HostRequestNotStarted, needCardIdentity,
    securityLock: app.securityLock, accountSession: app.accountSession, accountScopeKey: () => 'test',
  });
  store.workflowOwner = () => 'owner';
  store.swarmCoordinatorIdFor = () => null;
  store.markBotWorkDirectRestricted('h1/s');
  // Exercise verification and receipts with a known recipient. An unresolved restriction is tested separately.
  if (redirected !== undefined) store.botWorkApprovalRouteFor = () => ({
    kind: 'direct', targetHostId: 'h1', targetSessionId: redirected ? 'review' : 's',
  });
  const replace = requestId => {
    const entry = { id: 'e', kind: 'elicitation', permission: { sessionId: 's', requestId, elicitation: { kind: 'form' } } };
    store.threads['h1/s'] = { sessionId: 'h1/s', origin: 'bot_work', entries: [entry] };
    store.pendingAsksBySession['h1/s'] = {
      requests: [kit.openRequestFromEntry(entry)], readKey: requestId, resolutionScope: store.overviewResolutionScope('h1'),
    };
  };
  replace('form');
  store.globalNeedItems = () => store.pendingAsksBySession['h1/s'].requests.map(request =>
    ({ id: 'one', hostId: 'h1', hostOnline: true, sessionId: 'h1/s', request }));
  const item = store.globalNeedItems()[0];
  let closed = 0;
  const sheet = Object.assign(new RequestSheet.struct(), { store, onDismiss: () => closed++ });
  store.requestsCameUp = () => {};
  store.openRequestSheet(item.id);
  sheet.syncProtection();
  sheet.drawn.enter(sheet.answerIdOf(item));
  const submit = () => sheet.answerOnCard(item, check =>
    store.submitElicitationForm('h1/s', 'form', { choice: { kind: 'text', text: 'green' } }, check));
  const state = () => [store.globalNeedItems().map(row => row.request.entry.permission.requestId), closed];
  return { ...app, submit, replace, state };
}

test('a restricted form without a confirmed recipient never sends or dismisses', async () => {
  const { store, sent, submit, state } = await formSheet();
  await submit().catch(error => assert.ok(error instanceof HostRequestNotStarted));
  assert.equal(sent.length, 0);
  assert.deepEqual(state(), [['form'], 0]);
  assert.ok(store.isBotWorkDirectRestricted('h1/s'));
});

for (const redirected of [false, true]) {
  test('a restricted form stays pending on cancellation, redirected ' + redirected, async () => {
    const { store, securityLock, sent, submit, state } = await formSheet(redirected);
    securityLock.verifySensitiveAction = async () => 'canceled';
    const error = await submit().catch(error => error);
    assert.equal(sent.length, 0);
    assert.deepEqual(state(), [['form'], 0]);
    assert.ok(error instanceof HostRequestNotStarted);
    assert.equal(error?.message, yuyuSecurityText(shownLanguage()).verificationRequired);
    assert.ok(store.isBotWorkDirectRestricted('h1/s'));
    securityLock.verifySensitiveAction = async () => 'success';
    await submit();
    assert.equal(sent.length, 1);
    assert.deepEqual(state(), [[], 1]);
    assert.equal(sent[0].request.params.sessionId, redirected ? 'review' : 's');
    assert.deepEqual(sent[0].request.params.values, { choice: 'green' });
  });
}

test('a form receipt cannot remove a newer request on the same entry', async () => {
  const { store, client, submit, replace, state } = await formSheet(false);
  store.connections.get('h1').send = async raw => {
    replace('next');
    client.receive({ type: 'response', id: JSON.parse(raw).id, result: null });
  };
  await submit();
  assert.deepEqual(state(), [['next'], 0]);
});

test('overview stays on a replacement form when the previous answer arrives', async () => {
  const { store, client, replace, state } = await formSheet(false);
  let card;
  const { YuyuInboxDetailPage } = load('yuyu/parity/YuyuInboxDetailPage.ets', {
    ...kit, ...requestFeedback, ownAnswers, ...load('components/OverviewReviewTypes.ets', kit), shouldLeaveOverviewDetail,
    resolveProtectedPalette: () => ({}), ElicitationCard: props => { card = props; },
  });
  const queueItems = () => store.globalNeedItems().map(needItem => ({
    key: needItem.id, hostId: 'h1', resolutionScope: store.overviewResolutionScope('h1'), needItem,
  }));
  const page = Object.assign(new YuyuInboxDetailPage.struct(), { store, queueItems, showDesk() {} });
  const [item] = queueItems();
  page.desk.open(item.key, [item]);
  page.drawn.enter(page.desk.idOf(item));
  page.BlockingRequestView(item, item.needItem, item.needItem.request);
  store.connections.get('h1').send = async raw => {
    replace('next');
    client.receive({ type: 'response', id: JSON.parse(raw).id, result: null });
  };
  await card.onSubmitForm('form', {});
  assert.deepEqual(state(), [['next'], 0]);
  assert.equal(page.desk.view.item.needItem.request.entry.permission.requestId, 'next');
});

const workflow = workflowParts({ resolveProtectedPalette: () => ({}) });
const dock = load('components/TaskDock.ets', workflow);
const { TaskScreen } = load('pages/TaskScreen.ets', { ...workflow, ...dock });

async function taskAnswer(kind) {
  const app = await connected(true, { id: 't', title: 'Task', status: 'running', rounds: [], needs: [] });
  const { store } = app;
  const needs = [{ kind, stepId: 'step', roundId: 'r' }, { kind: 'person', stepId: 'other', roundId: 'next' }];
  store.taskViews['h1/t'] = {
    summary: { id: 't', title: 'Task', status: 'running', steps: [] }, rounds: [], needs,
    workflow: { name: 'Workflow', steps: [{ id: 'step', name: 'First' }, { id: 'other', name: 'Next' }] },
  };
  const screen = Object.assign(new TaskScreen.struct(), { store, hostId: 'h1', taskId: 't', palette: { desk: '#F6F6F7' } });
  const page = mountedComponent(screen, dock.TaskDock);
  if (page.answersWait) await new Promise(resolve => setTimeout(resolve, kit.OPEN_PAUSE_MS + 10));
  page.noteText = '  my note  ';
  const press = () => controls(page).find(c => c.label.includes(kind === 'review' ? 'Approve' : 'Continue')).press();
  return { ...app, screen, page, press };
}

for (const [kind, method] of [['review', 'tasks.review'], ['person', 'tasks.answer']]) {
  test(method + ' keeps the note on cancellation and sends it on retry', async () => {
    const { securityLock, page, screen, press, sent } = await taskAnswer(kind);
    securityLock.verifySensitiveAction = async () => 'canceled';
    press();
    await settle();
    assert.equal(screen.actionBusy, false);
    assert.equal(sent.length, 0);
    assert.equal(page.noteText, '  my note  ');
    securityLock.verifySensitiveAction = async () => 'success';
    press();
    await settle();
    assert.deepEqual(sent.map(({ request }) => [request.method, request.params.roundId, request.params.note]),
      [[method, 'r', 'my note']]);
    assert.equal(page.noteText, '');
  });
}

test('what is typed with an approval reaches the computer when there is no document too', async () => {
  const { screen, press, sent } = await taskAnswer('review');
  assert.equal(screen.taskView().needs[0].artifactId, undefined);
  press();
  await settle();
  assert.deepEqual(sent.map(({ request }) => [request.params.approve, request.params.note]), [[true, 'my note']]);
});

test('a line for a step is sent only while that step can take it, also when it waits for an answer', async () => {
  const task = { id: 't', title: 'Task', status: 'running', from: { sessionId: 'source' }, needs: [], rounds: [] };
  const steps = state => [{ id: 'build', name: 'Build', state, sessionId: 'build', rounds: 1 }];
  for (const [state, more, taken] of [
    ['running', {}, true], ['needs_you', {}, true], ['done', {}, false], ['error', {}, false],
    ['running', { status: 'cancelled' }, false], ['running', { from: { sessionId: 'build' } }, false],
  ]) {
    const { store, sent } = await connected(true, { ...task, steps: steps(state), ...more });
    store.workflowNote('h1', 't').write('Check');
    const went = await store.sendWorkflowNote('h1', 't', 'build').catch(error => error);
    assert.equal(went === 'build', taken, state + JSON.stringify(more));
    assert.equal(went instanceof WorkflowStepOver, !taken);
    assert.deepEqual(sent.filter(({ request }) => request.method === 'sessions.queue')
      .map(({ request }) => request.params.sessionId), taken ? ['build'] : []);
    // What the computer said meanwhile is on the page.
    assert.equal(store.taskViewFor('h1', 't')?.summary.steps[0].state, state);
  }
});

test('a late task receipt leaves the note on the next round alone', async () => {
  const { page, press, sent } = await taskAnswer('review');
  press();
  page.stepByHand(1);
  assert.equal(page.noteText, '');
  page.noteText = '  my note  ';
  await settle();
  assert.deepEqual(sent.map(s => s.request.params.roundId), ['r']);
  assert.equal(page.noteText, '  my note  ');
});

test('a task receipt does not clear edits made during verification', async () => {
  const { page, press, sent } = await taskAnswer('person');
  press();
  all(page, 'TextInput')[0].onChange[0]('new note');
  await settle();
  assert.equal(sent[0].request.params.note, 'my note');
  assert.equal(page.noteText, 'new note');
});

test('a plugin batch verifies once and cannot authorize another computer or connection', async () => {
  const { store, sent, prompts, client } = await connected();
  const verified = await store.verifyPluginBatch(['h1']);
  assert.equal(verified('other'), false);
  await store.installInspectedPlugin('h1', 'plan', () => true, verified);
  const plugin = { id: 'p', availableUpdate: { revision: 'v2' } };
  store.hostPluginsByHost.h1 = [plugin];
  await store.applyHostPluginUpdate('h1', plugin, undefined, verified);
  assert.equal(prompts.length, 1);
  assert.deepEqual(sent.map(item => item.mode), ['noReplay', 'noReplay']);
  client.setConnected(false);
  client.setConnected(true);
  await assert.rejects(store.applyHostPluginUpdate('h1', plugin, undefined, verified));
  assert.equal(sent.length, 2);
});

test('a held update is rechecked against the offer after verification', async () => {
  const { store, sent, prompts } = await connected();
  const plugin = { id: 'p', source: { kind: 'kettu' }, contents: { permissions: [] },
    held: { permissions: [], revision: 'r', updateToken: 'first' } };
  store.hostPluginsByHost.h1 = [plugin];
  const sending = store.applyHostPluginUpdate('h1', plugin);
  plugin.held.updateToken = 'different';
  await assert.rejects(sending, HostRequestNotStarted);
  assert.equal(prompts.length, 1);
  assert.deepEqual(sent, []);
});

test('declining verification leaves a held update available for retry', async () => {
  const { store, securityLock, sent } = await connected();
  const plugin = { id: 'p', source: { kind: 'kettu' }, contents: { permissions: [] },
    held: { permissions: [], revision: 'r', updateToken: 'first' } };
  store.hostPluginsByHost.h1 = [plugin];
  securityLock.verifySensitiveAction = async () => 'canceled';
  await assert.rejects(store.applyHostPluginUpdate('h1', plugin), HostRequestNotStarted);
  assert.deepEqual(sent, []);
  securityLock.verifySensitiveAction = async () => 'success';
  await store.applyHostPluginUpdate('h1', plugin);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].mode, 'noReplay');
  assert.deepEqual(sent[0].request.params, { pluginId: 'p', updateToken: 'first' });
});
