import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import { evaluateAnswerOutcome } from '../main/ets/state/RequestAnswerFeedback.ts';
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
    const card = component('components/ElicitationCards', ['openUrlAndAllow']);
    const opened = [];
    let sending;
    const receipt = Promise.withResolvers();
    Object.assign(card, {
      request: { requestId: 'one', elicitation: { url: 'https://example.org/' } },
      online: true, isBusy: () => false, allowOption: () => ({ optionId: 'yes' }),
      pending: { run: (_, send) => { sending = send(); } },
      openExternalUrl: url => opened.push(url),
      onRespondOption: async (id, option, onAccepted) => {
        assert.equal(id, 'one');
        await receipt.promise;
        if (accepted) onAccepted();
      },
    });
    card.openUrlAndAllow();
    assert.deepEqual(opened, []);
    receipt.resolve();
    await sending;
    assert.deepEqual(opened, accepted ? ['https://example.org/'] : []);
  });
}

for (const outcome of [{}, { gone: true }, { failure: 'offline' }]) {
  test('dock opens a reviewed page for an accepted choice ' + JSON.stringify(outcome), async () => {
    const opened = [];
    const dock = component('components/RequestDock', ['runAction'], {
      OPEN_TARGET: 'target', permissionAllows: () => true, evaluateAnswerOutcome,
      openGuardedExternalLink: (_, url) => opened.push(url),
    });
    const receipt = Promise.withResolvers();
    Object.assign(dock, {
      lang: 'en', online: true, isRefusal: () => false, allowStep: () => 'now',
      runTracked: (_, id, send) => send(), confirmShown() {}, permissionCheck() {},
      getUIContext: () => ({ getHostContext: () => ({}) }),
      store: { resolvePermission: () => receipt.promise },
    });
    const permission = { options: [{ optionId: 'yes' }], elicitation: { url: 'https://example.org/' } };
    const answer = dock.runAction({ kind: 'mcp_ask', entry: { permission } }, 'yes');
    assert.deepEqual(opened, []);
    receipt.resolve(outcome);
    await answer;
    assert.deepEqual(opened, outcome.gone || outcome.failure ? [] : ['https://example.org/']);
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
