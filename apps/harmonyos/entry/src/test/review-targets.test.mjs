import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import { evaluateAnswerOutcome } from '../main/ets/state/RequestAnswerFeedback.ts';
import { PendingActionTracker } from '../main/ets/yuyu/YuyuPendingActions.ts';
import { applyAgentInboxEvent, removeAgentInboxHost } from '../../../yuyu_kit/src/main/ets/index.ts';
import { openApp } from './app-store.mjs';

function component(file, names, deps = {}) {
  const source = readFileSync(new URL('../main/ets/' + file + '.ets', import.meta.url), 'utf8');
  const methods = names.map(name => {
    const start = source.search(new RegExp('  private (?:async )?' + name + '\\('));
    if (start < 0) return '';
    return source.slice(start, source.indexOf('\n  }', start) + 4);
  });
  const code = stripTypeScriptTypes('class Page {\n' + methods.join('\n') + '\n}');
  return new Function(...Object.keys(deps), code + '\nreturn new Page();')(...Object.values(deps));
}

test('swarm approval targets use both session and entry, including session-only notices', () => {
  const panel = component('pages/SwarmPanelPage', ['resolveRequestedApprovalTaskId']);
  const target = { swarmId: 's', sessionId: 'h/b', entryId: 'two' };
  panel.store = { pendingSwarmApprovalOpen: target };
  panel.swarmKey = () => 's';
  const lanes = { tasks: [] };
  const open = () => panel.resolveRequestedApprovalTaskId({}, lanes);
  const waiting = (sessionId, entryId) => ({ id: entryId, status: 'waiting', approval: { sessionId, entryId } });
  lanes.tasks.push(waiting('h/a', 'one'));
  assert.equal(open(), null);
  lanes.tasks.push(waiting('h/b', 'other'));
  assert.equal(open(), null);
  lanes.tasks.push(waiting('h/b', 'two'));
  assert.equal(open(), 'two');
  target.entryId = 'pending';
  assert.equal(open(), 'other');
});

for (const accepted of [false, true]) {
  test('elicitation card waits for an accepted choice, accepted=' + accepted, async () => {
    const card = component('components/ElicitationCards', ['openUrlAndAllow'], { evaluateAnswerOutcome });
    const opened = [];
    const receipt = Promise.withResolvers();
    Object.assign(card, {
      request: { requestId: 'one', elicitation: { url: 'https://example.org/' } },
      online: true, isBusy: () => false, allowOption: () => ({ optionId: 'yes' }),
      pending: new PendingActionTracker(() => {}), hostForeground: true,
      openExternalUrl: url => opened.push(url),
      linkApproval: () => ({ current: () => true, store: { resolveLink: async (_, id, option) => {
        assert.equal(id, 'one');
        assert.equal(option, 'yes');
        await receipt.promise;
        return accepted ? {} : { gone: true };
      } } }),
    });
    const sending = card.openUrlAndAllow();
    assert.deepEqual(opened, []);
    receipt.resolve();
    await sending;
    assert.deepEqual(opened, accepted ? ['https://example.org/'] : []);
  });
}

for (const change of ['accepted', 'gone', 'failed', 'background', 'request', 'url', 'timeout']) {
  test('dock rechecks the link after an answer: ' + change, async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const opened = [];
    const dock = component('components/RequestDock', ['runAction', 'runTracked'], {
      OPEN_TARGET: 'target', permissionAllows: () => true, evaluateAnswerOutcome,
      showAppToast() {}, AnswerNotShown: Error, openGuardedExternalLink: (_, url) => opened.push(url),
    });
    const receipt = Promise.withResolvers();
    const permission = { requestId: 'p', options: [{ optionId: 'yes' }], elicitation: { url: 'https://example.org/' } };
    const req = { id: 'item', kind: 'mcp_ask', entry: { permission } };
    Object.assign(dock, {
      lang: 'en', online: true, hostForeground: true, isRefusal: () => false, allowStep: () => 'now',
      current: () => req, shownKey: () => 'same', pendingGroup: () => 'choice', confirmShown() {}, permissionCheck() {},
      pendingActions: new PendingActionTracker(() => {}), acceptAnswerOutcome: result => !result.failure,
      onAnswered() {}, handleAnswerThrown: () => false, getUIContext: () => ({ getHostContext: () => ({}) }),
      store: { resolveLink: () => receipt.promise },
    });
    const answer = dock.runAction(req, 'yes');
    assert.deepEqual(opened, []);
    if (change === 'background') dock.hostForeground = false;
    if (change === 'request') permission.requestId = 'other';
    if (change === 'url') permission.elicitation.url += 'other';
    if (change === 'timeout') t.mock.timers.tick(15001);
    receipt.resolve(change === 'gone' ? { gone: true } : change === 'failed' ? { failure: 'offline' } : {});
    await answer;
    await new Promise(setImmediate);
    assert.deepEqual(opened, change === 'accepted' ? ['https://example.org/'] : []);
  });
}

test('inbox notes follow their message across decline, failure and late receipts', async () => {
  const { store } = openApp();
  const msg = { id: 'm', kind: 'hand_off', renderKind: 'approval' };
  const page = component('pages/OverviewDetailPage', ['syncDraftForActiveItem', 'editNote', 'submitAgentInbox'], {
    agentInboxRecommendedOption: () => undefined, reviewItemFullSessionId: () => undefined,
    resolveHomeMessageSentFeedback: () => '', overviewStrings: () => ({}),
    AnswerNotShown: Error,
  });
  const show = hostId => {
    page.view = { item: { key: hostId + '/m', hostId, kind: 'message', inboxItem: msg } };
    page.syncDraftForActiveItem();
    return page.noteText;
  };
  const edit = text => page.editNote(text);
  const submit = answer => page.submitAgentInbox(page.view.item, msg, answer, 'answer');
  Object.assign(page, { store, checkFor: () => {}, mayAnswer: () => true, advanceAfterResolve() {},
    endSubmitting() { this.submitting = false; } });
  store.showToast = () => {};
  store.isCurrentOverviewResolution = () => true;
  show('h1');
  edit(' draft ');
  store.answerAgentInbox = async () => { throw new Error('offline'); };
  await submit({ text: 'draft' });
  assert.equal(show('h2'), '');
  assert.equal(show('h1'), ' draft ');
  store.answerAgentInbox = async () => ({});
  await submit('decline');
  assert.equal(show('h1'), ' draft ');
  const receipt = Promise.withResolvers();
  store.answerAgentInbox = () => receipt.promise;
  const sent = submit({ text: 'draft' });
  edit('');
  edit(' draft ');
  receipt.resolve({});
  await sent;
  assert.equal(show('h1'), ' draft ');
  await submit({ text: 'draft' });
  assert.equal(show('h1'), '');
  edit('unsent');
  show('h2');
  edit('another');
  store.forgetRequestScope('h1');
  assert.equal(show('h1'), '');
  assert.equal(show('h2'), 'another');
});

for (const success of [true, false]) {
  for (const change of ['removed', 'account', 'connection', 'pairing', 'newer item', 'same']) {
    test('inbox answer stays with its original temporary item: ' + change + ', success=' + success, async () => {
      const accountSession = { state: { status: 'signedOut' }, sessionGeneration: 1 };
      let pairing = 1;
      const { store } = openApp(new Map(), { accountSession, LiveHost: { pairingKey: () => String(pairing) } });
      const original = { id: 'm', status: 'open', title: 'First', kind: 'hand_off', createdAt: 1 };
      const put = item => { store.agentInboxState = applyAgentInboxEvent(store.agentInboxState, 'h1', { item }); };
      const current = () => store.agentInboxState.byKey['h1/m']?.item;
      const done = Promise.withResolvers();
      store.clients.get('h1').call = () => done.promise;
      put(original);
      const sending = store.answerAgentInbox('h1', 'm', 'decline');
      assert.notEqual(current(), original);
      if (change === 'removed') {
        store.agentInboxState = removeAgentInboxHost(store.agentInboxState, 'h1');
        store.clients.delete('h1');
      }
      if (change === 'account') accountSession.sessionGeneration++;
      if (change === 'connection') store.connections.get('h1').connectionGeneration = 2;
      if (change === 'pairing') pairing++;
      if (change === 'newer item') put({ ...original, title: 'Updated' });
      const before = current();
      const final = { ...original, status: 'answered', title: 'Receipt' };
      if (success) {
        done.resolve({ agentInboxItem: final });
        await sending;
      } else {
        done.reject(new Error('offline'));
        await assert.rejects(sending, /offline/);
      }
      assert.equal(current(), change === 'same' ? success ? final : original : before);
    });
  }
}

for (const change of ['timeout', 'background', 'request', 'url', 'closed']) {
  test('an allow receipt only opens the page still on screen: ' + change, async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const opened = [];
    const alerts = [];
    const receipt = Promise.withResolvers();
    const card = component('components/ElicitationCards', ['openUrlAndAllow'], {
      showAppToast: msg => alerts.push(msg), pendingErrorMessage: () => 'timeout',
      evaluateAnswerOutcome, requestStrings: () => ({ allowed: 'Allowed' }),
    });
    const pending = new PendingActionTracker(() => {});
    Object.assign(card, {
      request: { requestId: 'p', elicitation: { url: 'https://example.org/' } },
      online: true, hostForeground: true, pending, isBusy: () => pending.isGroupPending('elicitation'),
      allowOption: () => ({ optionId: 'yes' }), openExternalUrl: url => opened.push(url),
      linkApproval: () => ({ current: () => true, store: { resolveLink: () => receipt.promise } }),
    });
    card.openUrlAndAllow();
    if (change === 'timeout') {
      t.mock.timers.tick(15001);
      assert.equal(card.isBusy(), false);
      assert.ok(alerts.length);
    }
    if (change === 'background') card.hostForeground = false;
    if (change === 'closed') pending.dispose();
    if (change === 'url') card.request.elicitation.url += 'next';
    if (change === 'request') card.request.requestId = 'q';
    receipt.resolve({});
    await new Promise(setImmediate);
    assert.deepEqual(opened, []);
  });
}

test('an uncertain link answer rechecks the computer on the next tap without sending again', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { store } = openApp(new Map(), { requestStrings: () => ({ allowed: 'Allowed' }) });
  const result = Promise.withResolvers();
  const calls = [];
  store.showToast = text => calls.push(text);
  store.sendPermissionChoice = () => { calls.push('send'); return result.promise; };
  store.clients.get('h1').call = async request => {
    calls.push(request.method);
    return { sessionRequests: { entries: [], suggestions: [], askedAt: {} } };
  };
  const invoke = () => store.resolveLink('h1/s', 'p', 'yes', 'https://example.org/', () => {});
  const answer = invoke();
  t.mock.timers.tick(15001);
  assert.equal((await answer).failureCode, 'timeout');
  await invoke();
  assert.deepEqual(calls, ['send', 'sessions.requests']);
  result.resolve({ status: 'answered' });
  await new Promise(setImmediate);
  assert.equal(calls.filter(x => x === 'send').length, 1);
});

test('a late acceptance wins over an earlier pending snapshot during recheck', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { store } = openApp(new Map(), { requestStrings: () => ({ allowed: 'Allowed' }) });
  const receipt = Promise.withResolvers();
  const read = Promise.withResolvers();
  const calls = [];
  const url = 'https://example.org/';
  const invoke = () => store.resolveLink('h1/s', 'p', 'yes', url, () => {});
  store.showToast = text => calls.push(text);
  store.sendPermissionChoice = () => { calls.push('send'); return receipt.promise; };
  store.clients.get('h1').call = request => { calls.push(request.method); return read.promise; };
  const first = invoke();
  t.mock.timers.tick(15001);
  assert.equal((await first).failureCode, 'timeout');
  const check = invoke();
  receipt.resolve({ status: 'answered' });
  await new Promise(setImmediate);
  read.resolve({ sessionRequests: { entries: [{ permission: { requestId: 'p', elicitation: { url } } }] } });
  assert.deepEqual(await check, { gone: true });
  assert.deepEqual(calls, ['send', 'sessions.requests', 'Allowed']);
});

test('a transcript link checks the live entry even before a replacement card is drawn', () => {
  const page = component('pages/SessionDetailPage', ['threadAnswerCheck'], {
    AnswerNotShown: Error, overviewStrings: () => ({ detailItemChanged: 'changed' }),
  });
  const url = 'https://example.org/';
  const permission = { requestId: 'r', elicitation: { url } };
  const thread = { sessionId: 'h1/s', entries: [{ id: 'one', permission }] };
  Object.assign(page, { sessionId: thread.sessionId, strings: {}, hostForeground: true,
    store: { readySession: thread.sessionId, activeThread: thread } });
  const check = page.threadAnswerCheck('one', url);
  check('r');
  thread.entries = [{ id: 'one', permission: { requestId: 'r', elicitation: { url: url + 'next' } } }];
  assert.throws(() => check('r'), /changed/);
});
