import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';

import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { AttachmentDraft, restoredTile } from '../main/ets/state/AttachmentDraft.ts';
import * as drafts from '../main/ets/state/ComposerDrafts.ts';
import * as langSync from '../main/ets/state/LanguagePreferenceSync.ts';
import { normalizeLoadedDraft } from '../main/ets/state/DraftTypes.ts';
import { SessionSendCoordinator } from '../main/ets/state/SessionSendCoordinator.ts';
import { HostCallError, HostRequestNotStarted, HostSessions } from '../main/ets/state/HostSessions.ts';
import * as sends from '../main/ets/state/PendingSend.ts';
import { isSessionPending, pendingAskReadKey } from '../main/ets/state/RequestStore.ts';
import { withSessionChanges, withThread } from '../main/ets/state/SessionUpdates.ts';

const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve)); };
const strings = () => ({ maybeArrived: '{host} didn’t answer, so the message may have arrived.' });

const toasts = [];
const deps = { ...kit, ...drafts, ...sends, ...langSync, i18n: { System: { getSystemLanguage: () => 'en' } }, normalizeLoadedDraft, SessionSendCoordinator, HostSessions, HostCallError, HostRequestNotStarted,
  AttachmentDraft, restoredTile, withSessionChanges, withThread,
  currentHostStorageScope: () => 'official', LiveHost: { pairingKey: id => id },
  accountSession: { state: { status: 'signedOut' } },
  isSessionPending, pendingAskReadKey, requestStrings: () => ({ requestGone: 'gone' }),
  showAppToast: (text) => toasts.push(text), sessionStrings: strings, util: { generateRandomUUID: randomUUID } };
const source = stripTypeScriptTypes(readFileSync(new URL('../main/ets/state/AppStore.ets', import.meta.url), 'utf8')
  .replace(/^@Observed\r?\n/gm, '')).replace(/^import[\s\S]*?;\r?\n/gm, '').replace(/^export /gm, '');
const load = new Function(...Object.keys(deps), 'PreferencesDraftStorage', source + '\nreturn AppStore;');

/** A computer named Studio that runs what reaches it once per `requestId`, and can lose its answers. */
function studio() {
  const host = {
    ran: [], ids: [], checks: 0, lost: 0, refusesNext: false, unreached: false, knowsIds: true, answers: new Map(),
    handle(request) {
      const { method, params } = request;
      if (this.unreached) throw new Error('offline');
      if (method === 'sessions.checkSend') {
        this.checks += 1;
        if (!this.knowsIds) return { error: { code: 'unknown_method', message: 'Unknown method' } };
        return { result: { sent: this.answers.has(params.requestId) } };
      }
      if (!['sessions.prompt', 'sessions.queue', 'sessions.switchAgent', 'sessions.sideAsk', 'bots.sendChat'].includes(method)) {
        return { result: null };
      }
      this.ids.push(params.requestId);
      if (this.refusesNext) {
        this.refusesNext = false;
        return { error: { code: 'busy', message: 'The session is busy' } };
      }
      if (!this.knowsIds || !this.answers.has(params.requestId)) {
        this.ran.push(params.text ?? params.question ?? params.content[0].text);
        this.answers.set(params.requestId, method === 'sessions.queue' ? { itemId: `q${this.ran.length}` } : null);
      }
      if (this.lost > 0) {
        this.lost -= 1;
        throw new Error('host_restarted');
      }
      return { result: this.answers.get(params.requestId) };
    },
  };
  return host;
}

/** The app on a phone whose saved drafts outlive it. Its timers are `t`'s. */
function phone(t, host) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const saved = new Map();
  const start = () => {
    const Store = load(...Object.values(deps), class {
      read(id) { return saved.get(id) ?? ''; }
      async removePrefix(prefix) { for (const id of saved.keys()) if (id.startsWith(prefix)) saved.delete(id); }
      async write(id, encoded) { if (encoded === null) saved.delete(id); else saved.set(id, encoded); }
    });
    const store = new Store();
    store.hosts = [{ id: 'h1', name: 'Studio', signal: 'connected', connection: 'direct' }];
    store.bots = [{ id: 'b1', hostId: 'h1', chats: [{ id: 'main', kind: 'main' }] }];
    store.sessions = [{ id: 'h1/s1', hostId: 'h1', title: 'Fix the login page', agentId: 'a' }];
    const client = new HostSessions('h1', 'Studio', async (raw) => {
      const request = JSON.parse(raw);
      const answer = host.handle(request);
      client.receive({ type: answer.error === undefined ? 'response' : 'error', id: request.id, ...answer });
    }, () => {});
    store.clients.set('h1', client);
    store.activeSessionId = 'h1/s1';
    store.readySession = 'h1/s1';
    return store;
  };
  return { saved, start };
}

const text = (store) => store.loadDraft('h1/s1').text;

test('unread draft: coordinator updates and returned messages wait for the original draft', async t => {
  const app = phone(t, studio());
  const id = 'h1/s1';
  const file = { id: 'old', name: 'notes.png', type: 'image' };
  const ref = { kind: 'page', id: 'page', name: 'Docs' };
  const saved = JSON.stringify({ text: 'saved', attachments: [file], attachmentHost: 'h1', refs: [ref],
    held: [{ id: 'waiting', text: 'check', send: { requestId: 'r1', scope: 'prompt', options: '',
      message: 'check', unsure: true, needsReview: true } }] });
  app.saved.set(id, saved);
  const store = app.start();
  const adapter = store.sendCoordinator.adapter;
  const read = store.draftStorage.read.bind(store.draftStorage);
  failFirstRead(store, id);
  adapter.updateDraft(id, { text: '', held: [] });
  store.draftStorage.read = () => { throw new Error('unavailable'); };
  assert.equal(await adapter.persistDraft(id), false);
  const added = { ...file, id: 'new' };
  adapter.putBackDraft(id, 'returned', [added], []);
  assert.equal(app.saved.get(id), saved);
  assert.equal(text(store), 'returned');
  assert.equal(store.sessionIssue, 'draft');
  store.draftStorage.read = read;
  assert.equal(await adapter.persistDraft(id), true);
  assert.equal(store.activeDraft.text, 'returned\n\nsaved');
  assert.deepEqual(store.activeDraft.refs, [ref]);
  assert.deepEqual(store.attachmentBox(id, 'h1').records(), [added, file]);
  store.restoreHeld(id, 'waiting');
  const recovered = app.start().loadDraft(id);
  assert.equal(recovered.text, 'check\n\nreturned\n\nsaved');
  assert.deepEqual(recovered.held, []);
  assert.deepEqual(recovered.attachments, [added, file]);
  assert.deepEqual(recovered.refs, [ref]);
});

test('unread draft: restoring a held message keeps it editable and reports a pending save', async t => {
  const app = phone(t, studio());
  const id = 'h1/s1';
  const saved = JSON.stringify({ text: 'saved', held: [] });
  app.saved.set(id, saved);
  const store = app.start();
  const read = store.draftStorage.read.bind(store.draftStorage);
  failFirstRead(store, id);
  store.sendCoordinator.adapter.updateDraft(id, { text: 'typed', held: [
    { id: 'held', text: 'check', send: { unsure: true, needsReview: true } },
  ] });
  store.draftStorage.read = () => { throw new Error('unavailable'); };
  store.restoreHeld(id, 'held');
  assert.equal(store.activeDraft.text, 'check\n\ntyped');
  assert.equal(app.saved.get(id), saved);
  assert.equal(store.sessionIssue, 'draft');
  store.draftStorage.read = read;
  store.flushDraft(id);
  assert.equal(app.start().loadDraft(id).text, 'check\n\ntyped\n\nsaved');
});

test('unread draft: removing a session or computer clears drafts and backups without retrying', async t => {
  const app = phone(t, studio());
  const id = 'h1/s1';
  for (const removeHost of [false, true]) {
    const store = app.start();
    app.saved.set(id, JSON.stringify({ text: 'original', held: [] }));
    app.saved.set(id + '.unreadable', 'previous');
    const read = store.draftStorage.read.bind(store.draftStorage);
    let reads = 0;
    store.draftStorage.read = key => {
      if (++reads === 1) throw new Error('unavailable');
      return read(key);
    };
    store.setDraft(id, 'typing');
    if (removeHost) store.discardHostDrafts('h1');
    else store.discardSessionDraft(id);
    t.mock.timers.tick(2000);
    await settle();
    assert.equal(reads, 1);
    assert.equal(store.drafts.isUnread(id), false);
    assert.equal(store.draftText(id), '');
    assert.equal(app.saved.has(id), false);
    assert.equal(app.saved.has(id + '.unreadable'), false);
  }
});

async function send(store, message, action = 'send') {
  store.setDraft('h1/s1', message);
  const ok = await store.sendMessage('h1/s1', message, action);
  await settle();
  return ok;
}

test('only an unchanged retry keeps the id', () => {
  let made = 0;
  const id = () => `r${++made}`;
  const next = (before, message, scope = 's1', options = '') =>
    sends.nextSend(before, scope, sends.sentMessage(message), options, id).requestId;
  const first = sends.nextSend(undefined, 's1', sends.sentMessage('Go'), '', id);
  assert.equal(next(first, ' Go\n'), first.requestId);
  assert.notEqual(next(first, 'Run the tests'), first.requestId);
  assert.notEqual(next(first, 'Go', 's2'), first.requestId);
  assert.notEqual(next(first, 'Go', 's1', 'b'), first.requestId);
  assert.notEqual(next(sends.withOtherOptions(first), 'Go'), first.requestId);
  const file = { id: 'att-1', name: 'a.png', type: 'image' };
  assert.notEqual(sends.sentMessage('Go', [file]), sends.sentMessage('Go'));
});

test('a send is unsure when no answer came, and stays so when the next try is refused', async () => {
  const made = sends.nextSend(undefined, 's1', sends.sentMessage('Go'), '', () => 'r1');
  const refused = new HostCallError('busy', 'The session is busy');
  assert.equal(sends.afterFailure(made, refused), undefined);
  for (const code of ['stream', 'download', 'invalid_message']) {
    const client = new HostSessions('h1', 'Mac', async () => {}, () => {});
    const request = client.wire.sendText('s1', 'Go', [], [], made.requestId);
    const reply = client.call(request).catch(error => error);
    client.receive({ type: 'error', id: request.id, error: { code, message: 'Denied' } });
    assert.equal(sends.afterFailure(made, await reply), undefined);
  }
  assert.equal(sends.afterFailure(made, new Error('offline')), undefined);
  const unsure = sends.afterFailure(made, new Error('host_restarted'));
  assert.deepEqual([unsure.requestId, unsure.unsure], ['r1', true]);
  assert.equal(sends.afterFailure(unsure, refused), unsure);
  assert.equal(sends.afterFailure(unsure, new Error('offline')), unsure);
});

test('a call open when the link closes may have arrived; one never sent did not', async () => {
  const open = new HostSessions('h1', 'Studio', () => new Promise(() => {}), () => {});
  const call = open.call(open.wire.sendText('s1', 'Go', [], [], 'r1'));
  open.close();
  await assert.rejects(call, sends.mayHaveArrived);
  const unsent = new HostSessions('h1', 'Studio', async () => { throw new Error('offline'); }, () => {});
  await assert.rejects(unsent.call(unsent.wire.sendText('s1', 'Go')), (error) => !sends.mayHaveArrived(error));
});

// Let the real download, link and call handlers carry a lost reply into the outbox.
function loseReply(t, store, host, problem) {
  const client = store.clients.get('h1');
  const link = new kit.HostLink({}, {}, {
    onState() {}, onReceive: raw => client.receive(raw),
  });
  const connection = link.makeConnection();
  link.connection = connection;
  link.welcomed = true;
  connection.online = true;
  connection.welcome = {};
  t.after(() => link.close());
  const normal = client.send;
  client.send = raw => JSON.parse(raw).method === 'sessions.checkSend' ? normal(raw) : link.send(raw);
  connection.send = async raw => {
    const request = JSON.parse(raw);
    host.handle(request);
    const receive = value => connection.receive({ kind: 'json', value }, {});
    if (problem === 'transport') {
      await receive({ type: 'response.stream', id: request.id, stream: 2, size: 10 });
      connection.finishDownloads();
    } else {
      await receive({ type: 'response', id: request.id, result: { field: { $stream: 2, size: 10 } } });
      await receive({ type: 'stream.end', stream: 2 });
    }
  };
}

for (const problem of ['transport', 'invalid_message']) {
  for (const bot of [false, true]) {
    test((bot ? 'Bot' : 'session') + ' only checks the original send after ' + problem, async t => {
      const host = studio();
      const app = phone(t, host);
      let store = app.start();
      loseReply(t, store, host, problem);
      const id = bot ? drafts.firstMessageDraftId('h1', 'b1', 'main') : 'h1/s1';
      store.checkSend = async () => { throw new Error('offline'); };
      if (bot) {
        store.setDraft(id, 'Go');
        const item = store.startSend(id, 'b1', 'Go', [], []);
        const error = await store.sendBotChat('h1', 'b1', 'main', 'Go', [], undefined, [], item.send.requestId)
          .catch(error => error);
        assert.equal(error.code, problem);
        assert.equal(store.keepUnanswered(id, item, error, 'Go'), true);
      } else {
        assert.equal(await send(store, 'Go'), false);
      }
      const pending = bot ? store.loadDraft(id).pending : store.loadDraft(id).held[0]?.send;
      assert.equal(pending?.unsure, true);
      assert.equal(pending.requestId, host.ids[0]);
      await settle();
      store = app.start();
      if (bot) store.checkPendingSend(id);
      else {
        const answer = host.answers.get(pending.requestId);
        host.answers.delete(pending.requestId);
        await store.flushHeld(id);
        assert.deepEqual(host.ids, [pending.requestId]);
        host.answers.set(pending.requestId, answer);
        await store.flushHeld(id);
      }
      await settle();
      assert.ok(host.checks > 0);
      assert.deepEqual(host.ids, [pending.requestId]);
      assert.equal(store.loadDraft(id).pending, undefined);
      assert.deepEqual(store.loadDraft(id).held, []);
    });
  }
}

test('a missing Bot answer keeps its send id without claiming the host refused', async t => {
  const host = studio();
  const store = phone(t, host).start();
  const send = sends.nextSend(undefined, 'b1', 'Go', '', () => 'r1');
  const error = await store.sendBotChat('h1', 'b1', 'main', 'Go', [], undefined, [], send.requestId)
    .catch(error => error);
  assert.equal(error instanceof HostCallError, false);
  const pending = sends.afterFailure(send, error);
  assert.equal(pending.requestId, 'r1');
  assert.equal(pending.unsure, true);
});

test('a message without an answer stays held and runs once on reconnect, after a restart too', async (t) => {
  const host = studio();
  const app = phone(t, host);
  let store = app.start();
  host.lost = 1;
  // The computer cannot be asked yet.
  const check = store.checkSend;
  store.checkSend = async () => { throw new Error('offline'); };
  assert.equal(await send(store, 'Run the tests'), false);
  assert.equal(store.loadDraft('h1/s1').held[0].text, 'Run the tests');
  assert.equal(store.loadDraft('h1/s1').held[0].send.unsure, true);
  store.checkSend = check;

  store = app.start();
  assert.equal(store.loadDraft('h1/s1').held[0].text, 'Run the tests');
  assert.equal(store.loadDraft('h1/s1').held[0].send.unsure, true);
  await store.flushHeld('h1/s1');
  assert.deepEqual(host.ran, ['Run the tests']);
  assert.equal(new Set(host.ids).size, 1);
  assert.deepEqual(store.loadDraft('h1/s1').held, []);
  assert.equal(text(store), '');
  assert.equal(store.sessionIssue, '');
  // Answered, so the same words again are another message.
  await send(store, 'Run the tests');
  assert.equal(host.ran.length, 2);
  await settle();
  assert.equal(app.saved.size, 0);
});

test('once the computer says it arrived the held send is cleared, and an edited box is kept', async (t) => {
  const host = studio();
  const app = phone(t, host);
  const store = app.start();
  host.lost = 1;
  await send(store, 'Run the tests');
  store.readySession = 'h1/s1';
  await store.flushHeld('h1/s1');
  assert.equal(text(store), '');
  assert.deepEqual(store.loadDraft('h1/s1').held, []);
  assert.equal(store.sessionIssue, '');
  assert.equal(host.checks, 1);

  host.lost = 1;
  await send(store, 'Run the tests');
  store.setDraft('h1/s1', 'Run all the tests');
  store.readySession = 'h1/s1';
  await store.flushHeld('h1/s1');
  assert.deepEqual(store.loadDraft('h1/s1').held, []);
  assert.equal(text(store), 'Run all the tests');
  assert.equal(store.sessionIssue, '');
  assert.equal(await store.sendMessage('h1/s1', 'Run all the tests'), true);
  assert.equal(host.ran.at(-1), 'Run all the tests');
});

test('a refused message is a new send, and so is one with another option', async (t) => {
  const host = studio();
  const store = phone(t, host).start();
  host.refusesNext = true;
  await send(store, 'Go');
  assert.equal(store.sessionIssue, 'send');
  assert.equal(text(store), 'Go');
  await store.sendMessage('h1/s1', 'Go');
  assert.equal(new Set(host.ids).size, 2);

  // Changing options on a pending draft marks it as a new send.
  store.checkSend = async () => false;
  store.setDraft('h1/s1', 'Run the tests');
  const first = store.startSend('h1/s1', 's1', 'Run the tests', [], []);
  assert.equal(store.keepUnanswered('h1/s1', first, new Error('host_restarted'), 'Run the tests'), true);
  store.sendOptionsChanged('h1/s1');
  const second = store.startSend('h1/s1', 's1', 'Run the tests', [], []);
  assert.notEqual(second.send.requestId, first.send.requestId);
  store.endSend('h1/s1', second);
});

function oldComputer(t) {
  const host = studio();
  host.knowsIds = false;
  const handle = host.handle.bind(host);
  host.handle = request => {
    const answer = handle(request);
    return request.method === 'sessions.queue' && host.ids.length === 1 ? { result: 'broken' } : answer;
  };
  const app = phone(t, host);
  const store = app.start();
  const id = 'h1/s1';
  const wire = store.clients.get('h1').wire;
  let seq = 0;
  const snapshot = (queue) => {
    const request = wire.snapshotSession('s1');
    const update = wire.receive({ type: 'response', id: request.id, result: {
      seq: ++seq, entries: [],
      session: { id: 's1', title: 'Fix the login page', agentId: 'a', status: 'running', updatedAt: 1, queue },
    } });
    assert.ok(update.thread);
    store.readySession = id;
    store.sendCoordinator.onThreadUpdated(id, [], true);
  };
  const echo = { id: 'q1', at: Date.now(), content: [{ type: 'text', text: 'First' }] };
  // Control when the requested snapshot arrives.
  store.loadSession = async () => {};
  snapshot([]);
  return { host, app, store, id, echo, snapshot };
}

test('an old computer confirms a lost queue reply only from a fresh snapshot', async t => {
  const { host, store, id, echo, snapshot } = oldComputer(t);
  assert.equal(await send(store, 'First'), false);
  // A cached thread or an event alone cannot release the outbox.
  store.readySession = id;
  await store.flushHeld(id);
  assert.equal(store.loadDraft(id).held[0].send.replyStarted, true);
  assert.equal(store.loadDraft(id).held[0].send.needsReview, undefined);
  snapshot([echo]);
  assert.equal(await send(store, 'Second'), true);
  assert.deepEqual(host.ran, ['First', 'Second']);
  assert.deepEqual(store.loadDraft(id).held, []);
});

test('an unmatched message on an old computer stays available without blocking later sends', async t => {
  const { host, store, id, snapshot, app } = oldComputer(t);
  assert.equal(await send(store, 'First'), false);
  snapshot([]);
  assert.equal(await send(store, 'Second'), true);
  await store.flushHeld(id);
  assert.deepEqual(host.ran, ['First', 'Second']);
  const [first] = store.loadDraft(id).held;
  assert.equal(first.send.requestId, host.ids[0]);
  assert.equal(first.send.unsure, true);
  assert.equal(first.send.needsReview, true);
  const [restored] = app.start().loadDraft(id).held;
  assert.equal(restored.text, 'First');
  assert.equal(restored.send.needsReview, true);
  host.refusesNext = true;
  await send(store, 'Third');
  assert.equal(text(store), 'Third');
  assert.equal(store.loadDraft(id).held[0].id, first.id);
  store.restoreHeld(id, first.id);
  assert.equal(text(store), 'First\n\nThird');
  assert.deepEqual(store.loadDraft(id).held, []);
  assert.equal(store.sessionIssue, 'delivery');
  assert.deepEqual(host.ran, ['First', 'Second']);
});

test('a later snapshot can still settle an old computer send awaiting review', async t => {
  const { host, store, id, echo, snapshot } = oldComputer(t);
  await send(store, 'First');
  snapshot([]);
  await store.flushHeld(id);
  assert.equal(store.loadDraft(id).held[0].send.needsReview, true);
  snapshot([echo]);
  await store.flushHeld(id);
  assert.deepEqual(store.loadDraft(id).held, []);
  assert.deepEqual(host.ran, ['First']);
});

test('a restart on an old computer never replays a send missing from the snapshot', async (t) => {
  const host = studio();
  host.knowsIds = false;
  const store = phone(t, host).start();
  assert.equal(await send(store, 'Go'), true);
  host.lost = 1;
  assert.equal(await send(store, 'Go'), false);
  assert.equal(store.loadDraft('h1/s1').held[0].text, 'Go');
  assert.equal(store.loadDraft('h1/s1').held[0].send.unsure, true);
  store.readySession = 'h1/s1';
  store.sendCoordinator.onThreadUpdated('h1/s1', [], true);
  const wire = store.clients.get('h1').wire;
  const [, openReq] = wire.openSession('s1');
  wire.receive({
    type: 'response',
    id: openReq.id,
    result: {
      seq: 1,
      session: { id: 's1', title: 'Fix the login page', agentId: 'a', status: 'idle', updatedAt: 1, queue: [] },
      entries: [],
    },
  });
  await store.flushHeld('h1/s1');
  assert.equal(host.checks, 1);
  assert.equal(host.ran.length, 2);
  assert.equal(store.loadDraft('h1/s1').held[0].send.requestId, host.ids[1]);
});

test('a message waiting in the outbox runs once, whether its answer or the app was lost', async (t) => {
  const host = studio();
  const app = phone(t, host);
  let store = app.start();
  store.hosts = [{ id: 'h1', name: 'Studio', signal: 'reconnecting', connection: 'direct' }];
  await send(store, 'Go');
  assert.equal(host.ran.length, 0);
  store.hosts = [{ id: 'h1', name: 'Studio', signal: 'connected', connection: 'direct' }];
  host.lost = 1;
  await store.flushHeld('h1/s1');
  assert.deepEqual(host.ran, ['Go']);
  assert.equal(store.loadDraft('h1/s1').held[0].send.unsure, true);

  store = app.start();
  await store.flushHeld('h1/s1');
  assert.deepEqual(host.ran, ['Go']);
  assert.equal(host.checks, 1);
  assert.deepEqual(store.loadDraft('h1/s1').held, []);
  await settle();
  assert.equal(app.saved.size, 0);
});

test('a message on its way when the app is stopped is there again and keeps its id', async (t) => {
  const host = studio();
  const app = phone(t, host);
  let store = app.start();
  const client = store.clients.get('h1');
  const call = client.call;
  client.call = (request) => { void call.call(client, request); return new Promise(() => {}); };
  store.setDraft('h1/s1', 'Go');
  void store.sendMessage('h1/s1', 'Go');
  await settle();
  assert.equal(text(store), '');
  assert.deepEqual(host.ran, ['Go']);
  const sentId = host.ids[0];

  store = app.start();
  assert.equal(store.loadDraft('h1/s1').held[0].text, 'Go');
  assert.equal(store.loadDraft('h1/s1').held[0].send.requestId, sentId);
  assert.equal(store.loadDraft('h1/s1').held[0].send.unsure, true);
  await store.flushHeld('h1/s1');
  assert.deepEqual(host.ran, ['Go']);
  assert.deepEqual(store.loadDraft('h1/s1').held, []);
});

test('what was written meanwhile is kept apart from a message without an answer', async (t) => {
  const host = studio();
  const store = phone(t, host).start();
  const client = store.clients.get('h1');
  const call = client.call;
  let lose;
  client.call = (request) => request.method === 'sessions.queue'
    ? call.call(client, request).then(() => new Promise((_, reject) => { lose = reject; })) : call.call(client, request);
  store.setDraft('h1/s1', 'Go');
  const sending = store.sendMessage('h1/s1', 'Go');
  await settle();
  store.setDraft('h1/s1', 'Run the tests');
  lose(new Error('host_restarted'));
  await sending;
  assert.equal(text(store), 'Run the tests');
  assert.equal(store.loadDraft('h1/s1').held[0].text, 'Go');
  store.readySession = 'h1/s1';
  await store.flushHeld('h1/s1');
  assert.deepEqual(host.ran, ['Go']);
  assert.deepEqual(store.loadDraft('h1/s1').held, []);
  assert.equal(text(store), 'Run the tests');
});

test('switching the agent with a message runs once', async (t) => {
  const host = studio();
  const app = phone(t, host);
  let store = app.start();
  store.checkSend = async () => { throw new Error('offline'); };
  host.lost = 1;
  store.setDraft('h1/s1', 'Go');
  assert.equal(await store.switchSessionAgent('h1/s1', 'b', 'Go'), false);
  assert.equal(store.loadDraft('h1/s1').held[0].switchTo.agentId, 'b');
  assert.equal(store.loadDraft('h1/s1').held[0].send.unsure, true);
  store = app.start();
  await store.flushHeld('h1/s1');
  assert.deepEqual(host.ran, ['Go']);
  assert.equal(new Set(host.ids).size, 1);
  assert.deepEqual(store.loadDraft('h1/s1').held, []);
});

test('a Bot\'s first message runs once when sent again after a restart', async (t) => {
  const host = studio();
  const app = phone(t, host);
  const id = drafts.firstMessageDraftId('h1', 'b1', 'main');
  // What the chat page does with its box.
  const first = async (store, options) => {
    const item = store.startSend(id, 'b1', 'Go', [], [], JSON.stringify(options));
    store.setDraft(id, '');
    try {
      const client = store.clients.get('h1');
      await client.call(client.wire.sendBotChat('b1', 'main', 'Go', [], undefined, [], item.send.requestId));
      store.endSend(id, item);
      return true;
    } catch (error) {
      return !store.keepUnanswered(id, item, error, 'Go');
    }
  };
  let store = app.start();
  store.checkSend = async () => { throw new Error('offline'); };
  host.lost = 1;
  store.setDraft(id, 'Go');
  assert.equal(await first(store, { agentId: 'a' }), false);
  await settle();
  store = app.start();
  assert.equal(store.draftText(id), 'Go');
  assert.equal(await first(store, { agentId: 'a' }), true);
  assert.deepEqual(host.ran, ['Go']);
  // Asked on its own it is emptied, and the page is told.
  host.lost = 1;
  store.setDraft(id, 'Go');
  let told = 0;
  store.tileWatchers.set(id, () => { told += 1; });
  assert.equal(await first(store, { agentId: 'b' }), false);
  await settle();
  assert.equal(store.draftText(id), '');
  assert.equal(told, 1);
  const page = readFileSync(new URL('../main/ets/pages/BotChatPage.ets', import.meta.url), 'utf8');
  assert.match(page, /startSend\(draftId, bot\.id, trimmed, .*JSON\.stringify\(options\)\)/);
  assert.match(page, /item\.send\?\.requestId/);
  assert.match(page, /keepUnanswered\(draftId, item, error as Error, kept, box, taken\)/);
});

test('a Bot chat that gets its session while it is open opens that session', () => {
  const page = readFileSync(new URL('../main/ets/pages/BotChatPage.ets', import.meta.url), 'utf8');
  const body = page.slice(page.lastIndexOf('if (this.resolvedFullSessionId().length > 0) {'), page.lastIndexOf('this.BlankChatView('));
  assert.match(body, /SessionDetailPage\(/);
  assert.match(body, /\.onAppear\(\(\): void => this\.syncSessionAndVisibility\(\)\)/);
  const sync = page.slice(page.indexOf('private syncSessionAndVisibility(): void {'));
  assert.match(sync.slice(0, sync.indexOf('\n  }\n')), /if \(this\.store\.activeSessionId !== fullId\) \{\s*void this\.store\.openSession\(fullId\);/);
});

test('without a draft, the same message sent again runs once and one that arrived is told', async (t) => {
  const host = studio();
  const store = phone(t, host).start();
  host.lost = 1;
  assert.equal((await store.sideAskResult('h1/s1', 'Go')).ok, false);
  assert.equal((await store.sideAskResult('h1/s1', 'Go')).ok, true);
  assert.deepEqual(host.ran, ['Go']);
  assert.equal((await store.sideAskResult('h1/s1', 'Go')).ok, true);
  assert.equal(host.ran.length, 2);

  let told = 0;
  const queue = () => store.sendOnce('h1', 'direct', 's1', ['Go'], async (requestId) => {
    const client = store.clients.get('h1');
    await client.call(client.wire.queueText('s1', 'Go', [], [], requestId));
  }, () => { told += 1; });
  host.lost = 1;
  await assert.rejects(queue(), (error) => {
    assert.equal(store.sendFailureWords('h1', error, 'en'), 'Studio didn’t answer, so the message may have arrived.');
    return true;
  });
  await settle();
  assert.equal(told, 1);
});

test('the comment prompt marks page data with the app name', () => {
  const hex = '0123456789abcdef';
  const prompt = kit.buildArtifactCommentsPrompt('a1', 'Page', 2, [], hex);
  const mark = `yuyu-data-${hex}`;
  assert.deepEqual(prompt.split('\n').filter((line) => line.startsWith('yuyu-data-')), [mark, mark]);
  assert.doesNotMatch(prompt, /kettu/i);
});

test('the comment prompt reflects both the message and its boundary', () => {
  const threads = (body) => [{ id: 't1', anchor: { version: 2, path: 'index.html', page: null, offset: null, tag: null, text: 'Sign up', missing: false },
    comments: [{ body }] }];
  const prompt = (body, mark) => kit.buildArtifactCommentsPrompt('a1', 'Page', 2, threads(body), mark);
  assert.notEqual(prompt('Make it blue', '01'), prompt('Make it blue', '02'));
  assert.notEqual(prompt('Make it blue', ''), prompt('Make it green', ''));
});

test('a reply typed on a notification answers its request once, and is kept unless it was taken', async (t) => {
  const host = studio();
  const store = phone(t, host).start();
  const asked = [];
  const answer = { result: null };
  const handle = host.handle.bind(host);
  host.handle = (request) => {
    if (request.method !== 'permissions.respond') return handle(request);
    asked.push([request.params.requestId, request.params.answers[0].text]);
    if (answer.lost) throw new Error('host_restarted');
    return answer.error === undefined ? { result: null } : { error: answer.error };
  };
  const reply = () => store.submitTypedReply('h1/s1', 'ask-1', 'the dev branch');

  assert.equal(await reply(), true);
  assert.deepEqual(asked, [['ask-1', 'the dev branch']]);
  assert.equal(store.sessionIssue, '');

  answer.error = { code: 'not_found', message: 'No such request' };
  assert.equal(await reply(), false, 'answered elsewhere meanwhile');
  assert.deepEqual(toasts.splice(0), ['gone']);
  assert.equal(store.sessionIssue, '');

  answer.error = { code: 'busy', message: 'The session is busy' };
  assert.equal(await reply(), false);
  assert.equal(store.sessionIssue, 'action');

  answer.lost = true;
  assert.equal(await reply(), false);
  assert.equal(store.sessionIssue, 'delivery', 'it may have arrived, so it is not said to have failed');

  store.hosts = [{ ...store.hosts[0], signal: 'offline' }];
  assert.equal(await reply(), false);
  assert.equal(asked.length, 4, 'nothing goes out while the computer is away');
  assert.deepEqual(host.ran, []);
});

const day = 24 * 60 * 60 * 1000;
for (const [where, age] of [['queue', day * 8], ['missing', day], ['missing', day - 1], ['missing', -1]]) {
  test('missing receipt checks the snapshot and original age: ' + where + ' ' + age, async t => {
    const { host, store, id, echo, snapshot } = oldComputer(t);
    host.knowsIds = true;
    assert.equal(await send(store, 'First'), false);
    const [item] = store.loadDraft(id).held;
    assert.equal(item.send.replyStarted, true);
    host.answers.clear();
    store.sendCoordinator.adapter.now = () => item.sent.at + age;
    snapshot(where === 'queue' ? [echo] : []);
    await store.flushHeld(id);
    const retry = where === 'missing' && age >= 0 && age < day;
    const review = where === 'missing' && !retry;
    assert.deepEqual(host.ids, retry ? [item.send.requestId, item.send.requestId] : [item.send.requestId]);
    if (review) assert.equal(store.loadDraft(id).held[0].send.needsReview, true);
    else assert.deepEqual(store.loadDraft(id).held, []);
    await send(store, 'Next');
    assert.equal(host.ran.at(-1), 'Next');
  });
}

test('an expired restored send stays available and a later message goes on', async t => {
  const host = studio();
  const app = phone(t, host);
  const first = app.start();
  host.lost = 1;
  await send(first, 'First');
  host.answers.clear();
  const store = app.start();
  const id = 'h1/s1';
  const [item] = store.loadDraft(id).held;
  store.sendCoordinator.adapter.now = () => item.sent.at + 8 * day;
  const wire = store.clients.get('h1').wire;
  const req = wire.snapshotSession('s1');
  wire.receive({ type: 'response', id: req.id, result: { seq: 1, entries: [],
    session: { id: 's1', title: 'Example', agentId: 'a', status: 'idle', updatedAt: 1, queue: [] } } });
  store.sendCoordinator.onThreadUpdated(id, [], true);
  await send(store, 'Second');
  assert.deepEqual(host.ran, ['First', 'Second']);
  assert.equal(store.loadDraft(id).held[0].send.needsReview, true);
  assert.equal(app.start().loadDraft(id).held[0].send.requestId, item.send.requestId);
});

test('returning refused held messages merges each set of refs, including refs without text', async t => {
  const host = studio();
  const app = phone(t, host);
  const store = app.start();
  const id = 'h1/s1';
  const a = { id: 'a', kind: 'terminal', name: 'A' };
  const b = { id: 'b', kind: 'device', name: 'B' };
  const c = { id: 'c', kind: 'page', name: 'C' };
  store.hosts[0].signal = 'reconnecting';
  for (const [body, refs] of [['First', [a]], ['', [b]], ['Last', [a, c]]]) {
    store.setDraft(id, body);
    store.setDraftRefs(id, refs);
    assert.equal(await store.sendMessage(id, body, 'send', refs, true), true);
  }
  store.setDraftRefs(id, [c]);
  store.setDraft(id, 'New');
  host.refusesNext = true;
  store.hosts[0].signal = 'connected';
  await store.flushHeld(id);
  assert.deepEqual(store.loadDraft(id).refs, [a, b, c]);
  assert.equal(text(store), 'First\n\nLast\n\nNew');
  assert.deepEqual(store.loadDraft(id).held, []);
  host.refusesNext = true;
  assert.equal(await store.sendMessage(id, text(store), 'send', [a, b, c], true), false);
  assert.deepEqual(store.loadDraft(id).refs, [a, b, c]);
});

for (const waiting of [false, true]) {
  test('Send actions: send now survives reopening ' + (waiting ? 'behind an earlier message' : 'while offline'), async t => {
    const host = studio();
    const app = phone(t, host);
    const before = app.start();
    const id = 'h1/s1';
    const immediate = [];
    const handle = host.handle.bind(host);
    host.handle = request => {
      if (request.method === 'sessions.sendNow') immediate.push(request.params.itemId);
      return handle(request);
    };
    before.hosts[0].signal = 'reconnecting';
    if (waiting) {
      assert.equal(await send(before, 'First'), true);
      before.hosts[0].signal = 'connected';
      // The drain is already busy when the user presses Send now.
      before.sendCoordinator.flushing.add(id);
    }
    assert.equal(await send(before, 'Now', 'now'), true);
    assert.deepEqual(host.ran, []);
    const store = app.start();
    await store.flushHeld(id);
    assert.deepEqual(host.ran, waiting ? ['First', 'Now'] : ['Now']);
    assert.deepEqual(immediate, [waiting ? 'q2' : 'q1']);
    assert.deepEqual(store.loadDraft(id).held, []);
  });
}

test('a queued summary survives reopening and runs only before the first body attempt', async t => {
  const host = studio();
  const app = phone(t, host);
  const id = 'h1/s1';
  const before = app.start();
  before.hosts[0].signal = 'reconnecting';
  before.setDraft(id, 'Body');
  await before.sendMessage(id, 'Body', 'send', [], true, true);
  const store = app.start();
  const handle = host.handle.bind(host);
  host.handle = request => {
    if (request.method === 'sessions.queue' && request.params.content[0].text === 'Body' && !host.ran.includes('Body')) {
      host.lost = 1;
    }
    return handle(request);
  };
  await store.flushHeld(id);
  assert.deepEqual(host.ran, ['/compact', 'Body']);
  const bodyId = host.ids[1];
  host.answers.delete(bodyId);
  const wire = store.clients.get('h1').wire;
  const req = wire.snapshotSession('s1');
  wire.receive({ type: 'response', id: req.id, result: { seq: 1, entries: [],
    session: { id: 's1', title: 'Example', agentId: 'a', status: 'idle', updatedAt: 1, queue: [] } } });
  store.readySession = id;
  store.sendCoordinator.onThreadUpdated(id, [], true);
  await store.flushHeld(id);
  assert.deepEqual(host.ids, [host.ids[0], bodyId, bodyId]);
  assert.deepEqual(host.ran, ['/compact', 'Body', 'Body']);
});

test('a failed optional summary gives notice before sending the queued body', async t => {
  const host = studio();
  const store = phone(t, host).start();
  const id = 'h1/s1';
  const notices = [];
  store.effectiveAppLanguage = () => 'en';
  store.showToast = message => notices.push([message, host.ids.length]);
  store.hosts[0].signal = 'reconnecting';
  store.setDraft(id, 'Body');
  await store.sendMessage(id, 'Body', 'send', [], true, true);
  host.refusesNext = true;
  store.hosts[0].signal = 'connected';
  await store.flushHeld(id);
  assert.equal(notices.length, 1);
  assert.match(notices[0][0], /summary/);
  assert.equal(notices[0][1], 1);
  assert.deepEqual(host.ran, ['Body']);
});

function failFirstRead(store, id) {
  const read = store.draftStorage.read.bind(store.draftStorage);
  store.draftStorage.read = key => {
    if (key !== id) return read(key);
    store.draftStorage.read = read;
    throw new Error('unavailable');
  };
}

function recoverQueue(t, host, held, text = '') {
  const app = phone(t, host);
  const store = app.start();
  const id = 'h1/s1';
  app.saved.set(id, JSON.stringify({ text, held }));
  const read = store.draftStorage.read.bind(store.draftStorage);
  failFirstRead(store, id);
  store.setDraft(id, 'today');
  store.draftStorage.read = () => { throw new Error('unavailable'); };
  return { store, id, resume() { store.draftStorage.read = read; } };
}

for (const trigger of ['send', 'save', 'schedule']) {
  test('draft recovery: waiting messages keep their place on ' + trigger, async t => {
    const host = studio();
    const { store, id, resume } = recoverQueue(t, host, [{ id: 'first', text: 'first', sending: false }]);
    resume();
    if (trigger === 'send') {
      const ok = await store.sendMessage(id, 'today', 'send', [], true);
      await settle();
      assert.deepEqual(host.ran, []);
      assert.equal(ok, false);
    } else if (trigger === 'save') {
      t.mock.timers.tick(1000);
    } else {
      store.scheduleHeld(id);
    }
    await settle();
    assert.deepEqual(store.activeDraft.held.map(item => item.text), ['first']);
    assert.equal(store.activeDraft.text, 'today');
    t.mock.timers.tick(1000);
    await settle();
    assert.deepEqual(host.ran, ['first']);
    assert.equal(await send(store, 'today'), true);
    assert.deepEqual(host.ran, ['first', 'today']);
  });
}

test('draft recovery: offline sends stop on an unread or changed draft before taking the box', async t => {
  const host = studio();
  const { store, id, resume } = recoverQueue(t, host, [], 'yesterday');
  store.readySession = null;
  store.hosts[0].signal = 'reconnecting';
  assert.equal(await store.sendMessage(id, 'today', 'send', [], true), false);
  assert.equal(store.activeDraft.text, 'today');
  resume();
  assert.equal(await store.sendMessage(id, 'today', 'send', [], true), false);
  assert.equal(store.activeDraft.text, 'today\n\nyesterday');
  assert.equal(store.activeDraft.held.length, 0);
  assert.deepEqual(host.ran, []);
});

test('draft recovery: an unchanged message can still go on the first tap', async t => {
  const host = studio();
  const { store, id, resume } = recoverQueue(t, host, []);
  resume();
  assert.equal(await store.sendMessage(id, 'today', 'send', [], true), true);
  assert.deepEqual(host.ran, ['today']);
});

test('draft recovery: deleting a closed session retries without showing or rewriting the old draft', async t => {
  const { saved, start } = phone(t, studio());
  const id = 'h1/closed';
  const content = JSON.stringify({ text: 'yesterday', held: [] });
  saved.set(id, content);
  saved.set(id + '.unreadable', 'backup');
  saved.set(id + '-other', content);
  const store = start();
  const write = store.draftStorage.write.bind(store.draftStorage);
  let blocked = true;
  const written = [];
  store.draftStorage.write = async (key, value) => {
    written.push(value);
    if (blocked && key === id) throw new Error('disk');
    return write(key, value);
  };
  store.discardSessionDraft(id);
  await settle();
  assert.equal(saved.get(id), content);
  store.setDraft(id, 'late');
  blocked = false;
  store.drafts.flushAll();
  t.mock.timers.tick(2000);
  await settle();
  assert.deepEqual([...saved.keys()], [id + '-other']);
  assert.ok(written.every(value => value === null));
});

test('a cached group alone is blocked before any Bot message reaches the computer', async t => {
  const host = studio();
  const store = phone(t, host).start();
  store.bots = [{ id: 'b1', hostId: 'h1', chats: [
    { id: 'room', kind: 'channel', channel: { channelKey: 'tg', chatId: 'team' } },
  ] }];
  assert.equal(store.hasCurrentBotList('h1'), false);
  await assert.rejects(store.sendBotChat('h1', 'b1', 'room', 'Go', [], undefined, [], 'r1'),
    error => error instanceof HostRequestNotStarted && error.message === 'offline');
  assert.deepEqual(host.ids, []);
  assert.deepEqual(host.ran, []);
});

test('switching accounts in the same process keeps sessions.create deduplication per account', async (t) => {
  const host = studio();
  const store = phone(t, host).start();
  const createdByReq = new Map();
  let nextSession = 0;
  const seenRequests = [];
  const create = (sent) => store.sendOnce('h1', 'new-session', 'sessions.create', sent, async (requestId) => {
    seenRequests.push(requestId);
    let sessionId = createdByReq.get(requestId);
    if (sessionId === undefined) {
      sessionId = `s-${++nextSession}`;
      createdByReq.set(requestId, sessionId);
    }
    if (host.lost > 0) {
      host.lost -= 1;
      throw new Error('host_restarted');
    }
    return sessionId;
  });

  // Account A sends sessions.create and loses the reply after the host created s-1.
  store.signedInAccount = 'acct-a';
  host.lost = 1;
  await assert.rejects(create(['codex', '/repo', 'Hello']), /host_restarted/);
  assert.equal(seenRequests.length, 1);

  // Switch to Account B in the same process: identical request must get a new requestId and new session.
  store.signedInAccount = 'acct-b';
  const bSession = await create(['codex', '/repo', 'Hello']);
  assert.equal(bSession, 's-2');
  assert.equal(seenRequests.length, 2);
  assert.notEqual(seenRequests[1], seenRequests[0]);

  // Switching back to Account A still reuses Account A's pending requestId and retrieves s-1.
  store.signedInAccount = 'acct-a';
  const aSession = await create(['codex', '/repo', 'Hello']);
  assert.equal(aSession, 's-1');
  assert.equal(seenRequests.length, 3);
  assert.equal(seenRequests[2], seenRequests[0]);
});
