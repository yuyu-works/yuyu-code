import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { load, open } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { HostSessions, ownAnswers } from '../main/ets/state/HostSessions.ts';
import { isSessionPending, pendingAskReadKey } from '../main/ets/state/RequestStore.ts';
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

test('the swarm lane keeps the requested second approval open until it goes away', () => {
  const panel = component('pages/SwarmPanelPage',
    ['derivedLanes', 'swarmKey', 'resolveRequestedApprovalTaskId', 'effectiveOpenedTaskId'], kit);
  const snapshot = {
    swarmId: 's', posts: [], createdAt: '2026-12-26T00:00:00.000Z',
    members: [{ name: 'worker', role: 'worker', state: 'waiting', sessionId: 'b', model: null }],
  };
  const target = { swarmId: 's', sessionId: 'h/b', entryId: 'two' };
  panel.store = { pendingSwarmApprovalOpen: target, swarmMemberTurnStartedAtFor: () => ({}) };
  panel.clockMs = Date.now();
  panel.openedTaskId = null;
  const first = { ...target, entryId: 'one', title: 'First', memberName: 'worker', requestedAt: 1 };
  const second = { ...first, entryId: 'two', title: 'Second', requestedAt: 2 };
  const opened = pending => {
    const lanes = panel.derivedLanes(snapshot, pending);
    const id = panel.effectiveOpenedTaskId(snapshot, lanes);
    return lanes.tasks.find(task => task.id === id);
  };
  const selected = opened([first, second]);
  assert.equal(selected?.approval.entryId, 'two');
  panel.openedTaskId = selected.id;
  panel.store.pendingSwarmApprovalOpen = null;
  assert.equal(opened([first, second])?.approval.entryId, 'two');
  assert.equal(opened([first]), undefined);
});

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

const { ElicitationCard } = load('components/ElicitationCards.ets', {
  ...kit, evaluateAnswerOutcome, PendingActionTracker, showAppToast() {}, pendingErrorMessage: () => 'timeout',
});

for (const change of ['same frame', 'settled', 'unmounted', 'left', 'background', 'locked', 'reconnected',
  'url', 'queued url', 'replaced then settled', 'not_found', 'timeout', 'new visit']) {
  test('the session receives its permission update before the link receipt: ' + change, async t => {
    const { store, sessionId, url, opened, patch, reply, context } = linkSession(t);
    const page = component('pages/SessionDetailPage', ['resolvedHostId', 'threadAnswerCheck', 'linkPage', 'threadLinkApproval'], {
      securityLock: { isLocked: false, lockCount: 0 },
      AnswerNotShown: kit.AnswerNotShown, overviewStrings: () => ({ detailItemChanged: 'changed' }),
    });
    Object.assign(page, { store, sessionId, strings: {}, hostForeground: true });
    const request = () => store.activeThread.entries[0].permission;
    const card = open(ElicitationCard, {
      request: request(), hostForeground: true, getUIContext: () => ({ getHostContext: () => context }),
      linkApproval: () => page.threadLinkApproval(store.activeThread.entries[0]),
    });
    const answer = card.openUrlAndAllow();
    assert.equal(card.isBusy(), true);
    if (change === 'replaced then settled') patch('url');
    patch(change.endsWith('url') ? 'url' : undefined);
    if (!['same frame', 'queued url', 'timeout'].includes(change)) {
      t.mock.timers.tick(16);
      card.request = request();
      card.syncSight();
      if (change === 'url') assert.notEqual(card.request.elicitation.url, url);
      else assert.equal(card.request.askedElicitation.url, change === 'replaced then settled' ? url + 'other' : url);
      if (change === 'unmounted' || change === 'left') {
        card.aboutToDisappear();
        card.getUIContext = () => assert.fail('the card was unmounted');
      }
      if (change === 'left') page.closed = true;
      if (change === 'new visit') page.linkVisit = 2;
      if (change === 'background') {
        store.connections.get('h1').setForeground = () => {};
        store.setForeground(false);
        store.foreground = true;
      }
      if (change === 'locked') {
        store.connections.get('h1').setDesktopLocked = () => {};
        store.setDesktopLocked(true);
        store.desktopLocked = false;
      }
      if (change === 'reconnected') store.connections.get('h1').connectionGeneration = 2;
    }
    if (change === 'timeout') {
      t.mock.timers.tick(15001);
      assert.equal(card.isBusy(), false);
    }
    assert.deepEqual(opened, []);
    reply(change === 'not_found' ? 'not_found' : undefined);
    await answer;
    if (change === 'settled') reply();
    await new Promise(setImmediate);
    assert.deepEqual(opened, ['same frame', 'settled', 'unmounted'].includes(change) ? [url] : []);
  });
}

// HostSessions coalesces entry patches for one frame. A receipt in the same frame flushes them first.
function linkSession(t, two = false, three = false) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const sessionId = 'h1/s';
  const url = 'https://example.org/';
  const opened = [];
  const context = { opened };
  const sent = [];
  const { store } = openApp(new Map(), {
    isSessionPending, pendingAskReadKey,
    openGuardedExternalLink: (ctx, href) => ctx.opened.push(href),
  });
  const client = new HostSessions('h1', 'Mac', async (raw, _upload, _receive, current) => {
    assert.equal(current(), true);
    sent.push(JSON.parse(raw));
  }, update => {
    if (update.thread) store.installThread(sessionId, update.thread);
  });
  t.after(() => client.close());
  store.clients.set('h1', client);
  store.activeSessionId = store.readySession = sessionId;
  store.showToast = store.requestsMayDiffer = () => {};
  const entry = (id, requestId, url) => ({
    id, kind: 'tool', title: 'Continue', toolKind: 'other',
    permission: { requestId, options: [{ id: 'yes', name: 'Allow once', kind: 'allow_once' }],
      elicitation: { kind: 'url', server: 'app', message: 'Continue', url } },
  });
  const first = entry('one', 'p', url);
  const entries = two ? [first, entry('two', 'q', url + 'two')] : [first];
  if (three) entries.push(entry('three', 'r', url + 'three'));
  const session = { id: 's', agentId: 'codex', status: 'awaiting_permission', updatedAt: 1 };
  const snapshot = client.wire.receive({ type: 'response', id: client.wire.snapshotSession('s').id,
    result: { session, entries, seq: 1 } });
  store.installThread(sessionId, snapshot.thread);
  let seq = 1;
  let asked = first.permission.elicitation;
  function patch(change) {
    const next = entry('one', 'p', url + 'other').permission;
    if (change === 'url') asked = next.elicitation;
    const changes = change === 'url' ? { permission: next } :
      { permission: null, permissionResult: { optionId: 'yes' }, elicitation: asked };
    seq++;
    client.receive({ type: 'event', event: { type: 'session.patches', batch: {
      sessionId: 's', from: seq, seq, patches: [{ op: 'entry.update', id: 'one', changes }],
    } } });
  }
  function reply(code) {
    const id = sent[0].id;
    client.receive(code ? { type: 'error', id, error: { code, message: 'Refused' } } :
      { type: 'response', id, result: null });
  }
  return { store, sessionId, url, opened, sent, patch, reply, context, client };
}

const { RequestDock } = load('components/RequestDock.ets', {
  ...kit, ownAnswers, PendingActionTracker, evaluateAnswerOutcome, showAppToast() {},
});

for (const change of ['accepted', 'same frame', 'dock removed', 'next request', 'manual page', 'page after update', 'left',
  'gone', 'failed', 'background', 'url', 'timeout']) {
  test('dock receives a link approval after the host update: ' + change, async t => {
    const two = ['next request', 'manual page', 'page after update'].includes(change);
    const { store, sessionId, url, opened, sent, patch, reply, context } = linkSession(t, two, change === 'page after update');
    const requests = () => kit.waitingOpenRequests(store.activeThread.entries);
    let visible = true;
    const dock = open(RequestDock, {
      store, sessionId, hostId: 'h1', requests: requests(), inSheet: true, allowStep: () => 'now',
      linkVisible: () => visible, getUIContext: () => ({ getHostContext: () => context }),
    });
    t.after(() => { if (!dock.closed) dock.aboutToDisappear(); });
    const answer = dock.runAction(dock.current(), 'yes');
    assert.deepEqual(sent.map(r => [r.method, r.params.requestId]), [['permissions.respond', 'p']]);
    if (change === 'manual page') {
      dock.stepPage(1);
      assert.equal(dock.current().id, 'two');
    }
    if (change !== 'accepted') patch(change);
    if (change !== 'same frame' && change !== 'accepted') {
      t.mock.timers.tick(16);
      const remaining = requests();
      if (two || change === 'url') {
        dock.requests = remaining;
        dock.onRequestsChanged();
        assert.equal(dock.current().id, two ? 'two' : 'one');
        if (change === 'page after update') {
          t.mock.timers.tick(650);
          dock.stepPage(1);
          assert.equal(dock.current().id, 'three');
        }
      } else {
        assert.equal(remaining.length, 0);
        dock.aboutToDisappear();
        dock.getUIContext = () => { throw new Error('Dock unmounted'); };
      }
    }
    if (change === 'left') visible = false;
    if (change === 'background') store.foreground = false;
    if (change === 'timeout') t.mock.timers.tick(15001);
    assert.deepEqual(opened, []);
    reply(change === 'gone' ? 'not_found' : change === 'failed' ? 'internal' : undefined);
    await answer;
    if (change === 'dock removed') reply();
    await new Promise(setImmediate);
    const accepted = ['accepted', 'same frame', 'dock removed', 'next request'].includes(change);
    assert.deepEqual(opened, accepted ? [url] : []);
  });
}

for (const change of ['auto', 'closed', 'reopened', 'left']) {
  test('only the sheet clearing itself preserves a pending link: ' + change, async t => {
    const { store, sessionId, url, opened, patch, reply, context } = linkSession(t);
    const backSteps = { page: 1, tab: 0 };
    const { RequestSheet } = load('components/RequestSheet.ets', { ...kit, ownAnswers, backSteps });
    const request = kit.waitingOpenRequests(store.activeThread.entries)[0];
    let item = { id: 'row', hostId: 'h1', sessionId, hostOnline: true, request };
    store.requestSheetOpen = true;
    const sheet = Object.assign(new RequestSheet.struct(), {
      store, current: () => item, pagerCurrent: () => true, onDismiss: () => store.closeRequestSheet(),
    });
    sheet.drawn.enter(sheet.answerIdOf(item));
    sheet.secondTap.choose(sheet.shownAnswerId());
    assert.equal(request.answeredInline, false);
    const dock = open(RequestDock, { store, sessionId, hostId: 'h1', inSheet: true, requests: [request],
      getUIContext: () => ({ getHostContext: () => context }), allowStep: () => 'now',
      check: sheet.checkFor(item), linkVisible: sheet.linkPage() });
    const answer = dock.runAction(request, 'yes');
    patch();
    t.mock.timers.tick(16);
    item = undefined;
    dock.aboutToDisappear();
    if (change === 'closed') sheet.onDismiss();
    else sheet.dismissIfClear();
    sheet.aboutToDisappear();
    if (change === 'reopened') store.requestSheetVisit++;
    if (change === 'left') backSteps.page++;
    reply();
    await answer;
    assert.deepEqual(opened, change === 'auto' ? [url] : []);
  });
}

test('inbox notes follow their message across decline, failure and late receipts', async () => {
  const { store } = openApp();
  const msg = { id: 'm', kind: 'hand_off', renderKind: 'approval' };
  const page = component('yuyu/parity/YuyuInboxDetailPage', ['syncDraftForActiveItem', 'editNote', 'submitAgentInbox'], {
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

const inboxActions = {
  answer: store => store.answerAgentInbox('h1', 'm', 'decline'),
  read: store => store.markAgentInboxRead('h1', 'm'),
  later: store => store.laterAgentInbox('h1', 'm'),
  reopen: store => store.reopenAgentInbox('h1', 'm'),
  archive: store => store.archiveAgentInbox('h1', 'm'),
};
for (const success of [true, false]) {
  for (const change of ['removed', 'account', 'connection', 'pairing', 'newer item', 'same']) {
    for (const [action, send] of Object.entries(inboxActions)) {
      test(`inbox ${action} stays with its original temporary item: ${change}, success=${success}`, async t => {
        if (action === 'later') t.mock.timers.enable({ apis: ['setTimeout'] });
        const accountSession = { state: { status: 'signedOut' }, sessionGeneration: 1 };
        let pairing = 1;
        const { store } = openApp(new Map(), { accountSession, LiveHost: { pairingKey: () => String(pairing) } });
        const original = { id: 'm', status: action === 'reopen' ? 'done' : 'open',
          title: 'First', kind: 'hand_off', unread: true, createdAt: 1 };
        const put = item => { store.agentInboxState = applyAgentInboxEvent(store.agentInboxState, 'h1', { item }); };
        const current = () => store.agentInboxState.byKey['h1/m']?.item;
        const done = Promise.withResolvers();
        store.clients.get('h1').call = () => done.promise;
        put(original);
        const sending = send(store);
        assert.notEqual(current(), original);
        const final = { ...current(), title: 'Receipt' };
        if (change === 'removed') {
          store.agentInboxState = removeAgentInboxHost(store.agentInboxState, 'h1');
          store.clients.delete('h1');
        }
        if (change === 'account') accountSession.sessionGeneration++;
        if (change === 'connection') store.connections.get('h1').connectionGeneration = 2;
        if (change === 'pairing') pairing++;
        if (change === 'newer item') put({ ...original, status: 'done', title: 'Answered elsewhere' });
        const before = current();
        if (success) {
          done.resolve({ agentInboxItem: final });
          await sending;
        } else {
          done.reject(new Error('offline'));
          if (action === 'read') await sending;
          else await assert.rejects(sending, /offline/);
        }
        assert.equal(current(), change === 'same' ? success ? final : original : before);
      });
    }
  }
}

for (const action of ['read', 'later', 'reopen']) {
  test('a guarded inbox ' + action + ' keeps the displayed item until its own pairing confirms', async () => {
    for (const replaced of [true, false]) {
      let pairing = 'p1';
      const { store } = openApp(new Map(), { LiveHost: { pairingKey: () => pairing } });
      const original = { id: 'm', sessionId: 's', kind: 'hand_off', title: 'Message', createdAt: 1,
        status: action === 'reopen' ? 'done' : 'open', unread: true };
      store.agentInboxState = applyAgentInboxEvent(store.agentInboxState, 'h1', { item: original });
      const current = () => store.agentInboxState.byKey['h1/m'].item;
      const check = () => assert.equal(current(), original);
      let canSend;
      const done = Promise.withResolvers();
      store.clients.get('h1').call = (_request, _timeout, valid) => { canSend = valid; return done.promise; };
      const sending = action === 'read' ? store.markAgentInboxRead('h1', 'm', false, original)
        : action === 'later' ? store.laterAgentInbox('h1', 'm', 99, check)
          : store.reopenAgentInbox('h1', 'm', check);
      check();
      assert.equal(canSend(), true);
      if (replaced) pairing = 'p2';
      assert.equal(canSend(), !replaced);
      const receipt = { ...original, status: 'open', unread: false, laterAt: action === 'later' ? 99 : undefined };
      done.resolve({ agentInboxItem: receipt });
      await sending;
      if (replaced) assert.equal(current(), original);
      else if (action === 'read') assert.equal(current().unread, false);
      else assert.equal(current(), receipt);
    }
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
  const page = component('pages/SessionDetailPage', ['resolvedHostId', 'threadAnswerCheck'], {
    securityLock: { isLocked: false, lockCount: 0 },
    AnswerNotShown: Error, overviewStrings: () => ({ detailItemChanged: 'changed' }),
  });
  const url = 'https://example.org/';
  const permission = { requestId: 'r', elicitation: { url } };
  const thread = { sessionId: 'h1/s', entries: [{ id: 'one', permission }] };
  Object.assign(page, { sessionId: thread.sessionId, strings: {}, hostForeground: true,
    store: {
      readySession: thread.sessionId, activeThread: thread,
      overviewResolutionScope: host => host, hostConnectionGeneration: () => 1,
      isHostConnected: host => host === 'h1',
    } });
  const check = page.threadAnswerCheck(thread.entries[0], url);
  check('r');
  thread.entries = [{ id: 'one', permission: { requestId: 'r', elicitation: { url: url + 'next' } } }];
  assert.throws(() => check('r'), /changed/);
});
