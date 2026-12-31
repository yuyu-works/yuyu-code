import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';

import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { all, controls, load, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { hostModule } from '../../../yuyu_kit/src/test/host-source.mjs';
import { openApp } from './app-store.mjs';
import * as protocol from '../main/ets/state/ArtifactsProtocol.ts';
import * as host from '../main/ets/state/HostSessions.ts';
import * as math from '../main/ets/state/InlineMathCache.ts';
import { friendlyErrorWords } from '../main/ets/state/ErrorWords.ts';
import * as sends from '../main/ets/state/PendingSend.ts';
import { documentWords } from '../main/ets/yuyu/YuyuDocumentText.ts';
import * as server from '../main/ets/yuyu/YuyuServerCopy.ts';

const parts = {
  friendlyErrorWords,
  documentWords, ...kit, ...protocol, ...host, ...sends, ...server, util: { generateRandomUUID: randomUUID },
  currentCryptoPrimitives: () => ({ sha256: async bytes => createHash('sha256').update(bytes).digest() }),
  ...load('theme/WorkflowStrings.ets', load('theme/RoutineStrings.ets')),
};
Object.assign(parts, load('yuyu/YuyuDocumentComments.ets', parts));
const plain = () => '';
Object.assign(parts, load('components/MarkdownText.ets', {
  ...kit, ...math, $r: plain, scaledFont: size => size, themeCodeFontFamily: plain, themeProseFontFamily: plain,
  inlineMathStore: { ensureStorageInitialized() {} },
}));
const { TaskDocumentScreen } = load('pages/TaskDocumentScreen.ets', parts);
const { ArtifactCommentsSheet } = load('components/ArtifactSheets.ets', {
  ...parts, ...load('theme/ArtifactStrings.ets'),
  ...load('theme/BotV2Strings.ets', kit), scaledFont: size => size,
});
const tick = async () => { for (let i = 0; i < 5; i++) await new Promise(setImmediate); };
function button(page, label, index = 0) {
  const actions = controls(page);
  const action = actions.filter(c => typeof label === 'string' ? c.label === label : label.test(c.label))[index];
  assert.ok(action, String(label) + ' missing from ' + actions.map(c => c.label).join(' | '));
  return action.press;
}
async function press(page, label, index) {
  button(page, label, index)();
  await tick();
}

const note = (body, n = 0) => ({ body, n, createdAt: 100 + n, sentAt: null, author: { person: 'owner', session: null } });
const thread = (id, body) => ({
  id, anchor: { version: 2, path: 'document.md', tag: 'p', offset: 8, text: 'A short passage.', page: null, missing: false },
  comments: [note(body)], resolvedAt: null, sentAt: null, sentTo: null,
});

async function fixture(review = false, markdown = '# Plan\n\nA short passage.', previous) {
  const f = {
    doc: { id: 'doc', title: 'Plan', version: 2, project: '/project', sessionId: 'original', updatedAt: 1, type: 'document' },
    threads: [thread('first', 'First note'), thread('second', 'Second note')], markdown,
    lock: { lockCount: 0, isLocked: false }, pairing: 'pair-a', writes: [], calls: [], disk: new Map(), checks: [], toasts: [],
  };
  if (previous) {
    f.disk = previous.disk;
    f.doc = previous.doc;
    f.threads = previous.threads;
    f.writes = previous.writes;
  }
  const { store } = openApp(f.disk, {
    ...protocol, securityLock: f.lock, LiveHost: { pairingKey: () => f.pairing },
  });
  f.store = store;
  store.showToast = message => f.toasts.push(message);
  store.artifacts = [{ ...f.doc, hostId: 'h1' }];
  store.sessions = ['unrelated', 'original'].map(id => ({
    id: 'h1/' + id, hostId: 'h1', origin: 'user', projectPath: '/project', title: id,
  }));
  store.readArtifactDocumentMarkdown = async (h, id, v) => v === 2 ? f.markdown : 'before';
  const client = new host.HostSessions('h1', 'Mac', async (raw, upload, bytes, current, mode) => {
    const req = JSON.parse(raw);
    const { method, params: p } = req;
    f.calls.push(method);
    const reply = result => client.receive({ type: 'response', id: req.id, result: structuredClone(result) });
    if (method === 'artifacts.list') return reply([f.doc]);
    if (method === 'artifacts.comments') return reply(f.readComments?.(client) ?? f.threads);
    if (method === 'sessions.checkSend') {
      f.checks.push(p);
      f.checkGuard = current;
      f.checkMode = mode;
      if (f.checkError) return client.receive({ type: 'error', id: req.id,
        error: { code: await f.checkError, message: 'Could not check delivery' } });
      if (f.onCheck) return reply(await f.onCheck(p));
      return reply({ sent: f.arrived === p.requestId });
    }
    if (method === 'artifacts.read') return reply({ version: f.doc.version, html: '', files: [{ path: 'document.md', type: 'text/markdown' }] });
    if (method === 'artifacts.watch' || method === 'artifacts.unwatch') return reply(null);
    await f.beforeWrite?.(req);
    if (current && !current()) throw new host.HostRequestNotStarted('offline');
    f.writes.push({ method, p, mode });
    if (f.reject === method) return client.receive({ type: 'error', id: req.id, error: { code: 'internal', message: 'Disk full' } });
    if (f.lost === method) throw new Error(f.lostReason ?? 'host_restarted');
    const row = f.threads.find(t => t.id === p.threadId);
    if (method === 'artifacts.comment') {
      const added = { ...thread('new', p.body), anchor: p.anchor };
      f.threads.push(added);
      return reply(added);
    }
    if (method === 'artifacts.reply') {
      row.comments.push(note(p.body, row.comments.length));
      row.sentAt = null;
    } else if (method === 'artifacts.resolve') {
      row.resolvedAt = p.resolved ? 500 : null;
      if (!p.resolved) {
        row.sentAt = null;
        row.sentTo = null;
      }
    } else if (method === 'sessions.queue') {
      await f.onQueue?.();
      return reply({ itemId: 'q' });
    } else if (method === 'artifacts.markSent') {
      for (const t of f.threads.filter(t => p.threadIds.includes(t.id))) {
        const scope = p.sentComments?.find(s => s.threadId === t.id);
        for (const c of t.comments.filter(c => c.author.session === null)) {
          if (!scope || scope.comments.some(ref => ref.n === c.n && ref.createdAt === c.createdAt)) c.sentAt = 900;
        }
        t.sentAt = t.comments.some(c => c.author.session === null && c.sentAt === null) ? null : 900;
      }
      return reply(null);
    } else throw new Error(method);
    return reply(row);
  }, change => store.receiveUpdate('h1', change));
  store.clients.set('h1', client);
  f.openPage = () => open(TaskDocumentScreen, { store, hostId: 'h1', taskId: 'task', artifactId: 'doc', version: f.doc.version,
    palette: {}, docTitle: 'Plan', lang: 'en', reviewRoundId: review ? 'round' : '' });
  f.page = f.openPage();
  await tick();
  return f;
}

async function comments(f) {
  await press(f.page, /^chat/);
  assert.match(textOn(f.page), /First note/);
  return f.page;
}

async function draft(page, text) {
  await press(page, 'Reply');
  all(page, 'TextInput')[0].onChange[0](text);
}

test('document replies keep the text on refusal and publish only the reply the user submitted', async () => {
  const f = await fixture();
  const page = await comments(f);
  await draft(page, '  A reply  ');
  f.reject = 'artifacts.reply';
  await press(page, 'Send reply');
  assert.match(textOn(page), /Disk full/);
  assert.ok(controls(page).some(c => c.label === 'Send reply'));
  f.reject = '';
  const send = button(page, 'Send reply');
  send();
  send();
  await tick();
  assert.equal(f.writes.length, 2);
  assert.deepEqual(f.writes[1], { method: 'artifacts.reply', p: { id: 'doc', threadId: 'first', body: 'A reply' }, mode: 'noReplay' });
  assert.match(textOn(page), /A reply/);
});

test('switching and collapsing document replies preserves each unsent draft only in its document', async () => {
  const f = await fixture();
  const page = await comments(f);
  await draft(page, 'First draft');
  await press(page, 'Reply', 1);
  assert.equal(page.replyText, '');
  typeComment(page, 'Second draft');
  await press(page, 'Reply', 1);
  await press(page, 'Reply', 1);
  assert.equal(page.replyText, 'Second draft');
  await press(page, 'Reply');
  await press(page, 'Send reply');
  assert.deepEqual(f.writes.map(w => w.p), [{ id: 'doc', threadId: 'first', body: 'First draft' }]);
  await press(page, 'Reply');
  assert.equal(page.replyText, '');
  await press(page, 'Reply', 1);
  assert.equal(page.replyText, 'Second draft');
  await press(page, 'Reply', 1);
  f.doc.id = 'another';
  page.artifactId = f.doc.id;
  assert.doesNotMatch(textOn(page), /First note/);
  await tick();
  await press(page, 'Reply', 1);
  assert.equal(page.replyText, '');
});

test('document threads resolve and reopen by id, with no manual forwarding during review', async () => {
  const f = await fixture(true);
  const page = await comments(f);
  assert.ok(!controls(page).some(c => c.label === 'Send to session'));
  await press(page, 'Mark resolved', 1);
  assert.equal(controls(page).filter(c => c.label === 'Reply').length, 1);
  await press(page, 'Reopen');
  assert.deepEqual(f.writes.map(w => w.p), [true, false].map(resolved => ({ id: 'doc', threadId: 'second', resolved })));
  assert.ok(f.writes.every(w => w.method === 'artifacts.resolve' && w.mode === 'noReplay'));
});

test('document forwarding quotes only the chosen thread to its original session, then marks that snapshot', async () => {
  const f = await fixture();
  const page = await comments(f);
  await press(page, 'Send to session', 1);
  assert.deepEqual(f.writes.map(w => w.method), ['sessions.queue', 'artifacts.markSent']);
  const [send, mark] = f.writes;
  assert.equal(send.p.sessionId, 'original');
  assert.ok(send.p.requestId);
  assert.match(send.p.content[0].text, /Second note/);
  assert.match(send.p.content[0].text, /A short passage\./);
  assert.doesNotMatch(send.p.content[0].text, /First note/);
  assert.deepEqual(mark.p, { id: 'doc', threadIds: ['second'], sessionId: 'original',
    sentComments: [{ threadId: 'second', comments: [{ n: 0, createdAt: 100 }] }] });
  assert.ok(f.writes.every(w => w.mode === 'noReplay'));
  assert.equal(controls(page).filter(c => c.label === 'Send to session').length, 1);
  assert.deepEqual(f.toasts, ['Sent to the session']);
});

test('document edits reject changed versions, moved passages, stale threads and replacement sessions', async () => {
  for (const [change, reason] of [
    [f => f.doc.version++, /version/i],
    [f => f.threads[0].anchor.missing = true, /passage/i],
    [f => f.threads[0].comments.push(note('New', 1)), /comment.*changed/i],
    [f => f.doc.sessionId = 'unrelated', /session/i],
  ]) {
    const f = await fixture();
    const page = await comments(f);
    change(f);
    await press(page, 'Send to session');
    assert.deepEqual(f.writes, []);
    assert.match(textOn(page), reason);
  }
});

test('document edits are checked again when leaving the send queue', async () => {
  for (const change of [
    f => f.pairing = 'new-pair', f => f.lock.lockCount++, f => f.store.accountConnectionEpoch++,
    f => f.store.foreground = false, f => f.store.artifacts[0].version++,
    f => f.page.artifactId = 'another', f => f.page.aboutToDisappear(),
  ]) {
    const f = await fixture();
    const page = await comments(f);
    f.beforeWrite = () => change(f);
    await press(page, 'Mark resolved');
    assert.deepEqual(f.writes, []);
  }
});

test('document forwarding never requeues on its own and keeps the request id for an unanswered send', async () => {
  const f = await fixture();
  const page = await comments(f);
  f.lost = 'sessions.queue';
  await press(page, 'Send to session');
  assert.equal(f.writes.length, 1);
  assert.match(textOn(page), /check.*session/i);
  f.lost = '';
  await press(page, 'Send to session');
  assert.equal(f.writes[0].p.requestId, f.writes[1].p.requestId);
  assert.equal(f.writes[2].method, 'artifacts.markSent');
});

test('document forwarding does not resend the message when only the sent mark failed', async () => {
  const f = await fixture();
  const page = await comments(f);
  f.reject = 'artifacts.markSent';
  await press(page, 'Send to session');
  assert.match(textOn(page), /sent.*mark/i);
  f.reject = '';
  await press(page, 'Retry marking sent');
  assert.deepEqual(f.writes.map(w => w.method), ['sessions.queue', 'artifacts.markSent', 'artifacts.markSent']);
});

const sendBoth = 'Send 2 open comments to the original session';
const markBoth = 'Retry marking 2 as sent';

const queues = f => f.writes.filter(w => w.method === 'sessions.queue').map(w => w.p);

async function artifactSheet(f, target = 'unrelated') {
  const sheet = open(ArtifactCommentsSheet, {
    store: f.store, art: f.store.artifacts[0], headVersion: f.doc.version, language: 'en', palette: {},
  });
  await tick();
  sheet.selectedSessionId = 'h1/' + target;
  return sheet;
}

test('the artifact sheet checks the live version once before queueing comments', async () => {
  for (const change of [null, { version: 3 }, { sessionId: 'moved' }, { project: '/another' }]) {
    const f = await fixture();
    const sheet = await artifactSheet(f);
    f.calls.length = 0;
    f.readComments = () => {
      Object.assign(f.doc, change);
      return f.threads;
    };
    await sheet.sendPendingToAgent();
    assert.equal(queues(f).length, change ? 0 : 1);
    if (!change) assert.deepEqual(f.calls.slice(0, f.calls.indexOf('sessions.queue')), ['artifacts.comments', 'artifacts.list']);
  }
});

test('the artifact sheet keeps comments visible and ready to retry after an offline send', async () => {
  const f = await fixture();
  const sheet = await artifactSheet(f);
  const client = f.store.clients.get('h1');
  f.store.clients.delete('h1');
  await press(sheet, 'Send (2)');
  assert.deepEqual(f.writes, []);
  assert.match(textOn(sheet), /First note/);
  assert.match(textOn(sheet), /Second note/);

  f.store.clients.set('h1', client);
  await press(sheet, 'Send (2)');
  assert.deepEqual(f.writes.map(w => w.method), ['sessions.queue', 'artifacts.markSent']);
  assert.deepEqual(f.writes[1].p.threadIds, ['first', 'second']);
});

test('the artifact sheet clears only the submitted edit of a comment, even after typing the same words again', async () => {
  const f = await fixture();
  const sheet = await artifactSheet(f);
  const held = Promise.withResolvers();
  f.beforeWrite = () => held.promise;
  const type = value => all(sheet, 'TextInput').at(-1).onChange[0](value);
  type('A');
  await press(sheet, 'send-up');
  type('B');
  type('A');
  held.resolve();
  await tick();
  assert.equal(sheet.newBody, 'A');
  const original = sheet.art;
  sheet.art = { ...original, id: 'another' };
  textOn(sheet);
  await tick();
  assert.equal(sheet.newBody, '');
  type('B');
  sheet.art = original;
  textOn(sheet);
  await tick();
  assert.equal(sheet.newBody, 'A');
  await press(sheet, 'send-up');
  assert.equal(sheet.newBody, '');
  assert.deepEqual(f.writes.map(w => [w.p.id, w.p.body]), [['doc', 'A'], ['doc', 'A']]);
});

test('late replies keep the active editor and separate drafts in each artifact thread', async () => {
  const f = await fixture();
  const sheet = await artifactSheet(f);
  const held = Promise.withResolvers();
  f.beforeWrite = () => held.promise;
  const type = value => all(sheet, 'TextInput')[0].onChange[0](value);
  await press(sheet, 'Reply');
  type('A');
  await press(sheet, 'Send');
  type('B');
  await press(sheet, 'Reply', 1);
  assert.equal(sheet.replyBody, '');
  type('C');
  held.resolve();
  await tick();
  assert.equal(sheet.replyingThreadId, 'second');
  assert.equal(sheet.replyBody, 'C');
  await press(sheet, 'Reply');
  assert.equal(sheet.replyBody, 'B');
  await press(sheet, 'Send');
  assert.equal(sheet.replyingThreadId, '');
  await press(sheet, 'Reply', 1);
  assert.equal(sheet.replyBody, 'C');
  assert.deepEqual(f.writes.map(w => [w.p.threadId, w.p.body]), [['first', 'A'], ['first', 'B']]);
});

for (const partial of [false, true]) {
  test('an artifact receipt releases a deleted reply and marks ' + (partial ? 'only its surviving sibling' : 'no replacement'), async () => {
    const f = await fixture();
    f.threads.length = 1;
    const row = f.threads[0];
    row.comments[0].sentAt = 800;
    if (partial) row.comments.push(note('Still here', 1));
    row.comments.push(note('Removed reply', 2));
    f.reject = 'artifacts.markSent';
    await (await artifactSheet(f)).sendPendingToAgent();
    assert.equal(queues(f).length, 1);
    row.comments.pop();
    row.comments.push({ ...note('Replacement reply', 2), createdAt: 300 });
    f.threads.push(thread('more', 'New thread'));
    const next = await fixture(false, undefined, f);
    await (await artifactSheet(next)).sendPendingToAgent();
    assert.equal(queues(next).length, 2);
    assert.match(queues(next)[1].content[0].text, /Replacement reply[\s\S]*New thread/);
    assert.doesNotMatch(queues(next)[1].content[0].text, /First note|Still here|Removed reply/);
    if (partial) assert.deepEqual(next.writes[2].p.sentComments, [{ threadId: 'first', comments: [{ n: 1, createdAt: 101 }] }]);
    else assert.equal(next.writes[2].method, 'sessions.queue');
    assert.deepEqual(next.writes.at(-1).p.sentComments, [
      { threadId: 'first', comments: [{ n: 2, createdAt: 300 }] },
      { threadId: 'more', comments: [{ n: 0, createdAt: 100 }] },
    ]);
    assert.equal(next.disk.size, 0);
  });
}

test('an incomplete artifact reread keeps the receipt until the computer can identify every reply', async () => {
  const f = await fixture();
  f.reject = 'artifacts.markSent';
  await (await artifactSheet(f)).sendPendingToAgent();
  f.reject = '';
  const original = f.threads[0].comments[0];
  delete original.n;
  f.threads[0].comments.push(note('New reply', 1));
  await (await artifactSheet(f)).sendPendingToAgent();
  assert.equal(queues(f).length, 1);
  assert.equal(f.disk.size, 1);
  original.n = 0;
  await (await artifactSheet(f)).sendPendingToAgent();
  assert.equal(queues(f).length, 2);
  assert.doesNotMatch(queues(f)[1].content[0].text, /First note|Second note/);
  assert.equal(f.disk.size, 0);
});

test('the artifact sheet sends to the displayed session after the previous target is archived', async () => {
  const f = await fixture();
  const sheet = await artifactSheet(f, 'unrelated');
  assert.match(textOn(sheet), /unrelated/);
  f.store.sessions = f.store.sessions.map(s => s.id === 'h1/unrelated' ? { ...s, archivedAt: 500 } : s);
  assert.match(textOn(sheet), /original/);
  assert.doesNotMatch(textOn(sheet), /unrelated/);

  await press(sheet, 'Send (2)');
  assert.deepEqual(f.writes.map(w => [w.method, w.p.sessionId]), [
    ['sessions.queue', 'original'], ['artifacts.markSent', 'original'],
  ]);
});

test('the artifact sheet marks only queued comments in the chosen session', async () => {
  const f = await fixture();
  const { sentCommentsList } = await hostModule('agent-host/validate/artifacts.ts');
  f.threads = [thread('thr_' + 'A'.repeat(26), 'First note')];
  const sheet = await artifactSheet(f);
  f.beforeWrite = ({ method }) => {
    if (method === 'artifacts.markSent') f.threads[0].comments.push(note('Later reply', 1));
  };
  await sheet.sendPendingToAgent();
  assert.equal(queues(f)[0].sessionId, 'unrelated');
  const mark = f.writes[1].p;
  assert.equal(mark.sessionId, 'unrelated');
  assert.deepEqual(sentCommentsList(mark.sentComments, mark.threadIds),
    [{ threadId: f.threads[0].id, comments: [{ n: 0, createdAt: 100 }] }]);
  assert.deepEqual(f.threads[0].comments.map(c => c.sentAt), [900, null]);
  assert.doesNotMatch(queues(f)[0].content[0].text, /Later reply/);
  assert.equal(sheet.pendingUnsentThreads().length, 1);
});

test('reopening the artifact sheet retries only the sent mark for the original target', async () => {
  const f = await fixture();
  f.reject = 'artifacts.markSent';
  await (await artifactSheet(f)).sendPendingToAgent();
  const next = await fixture(false, undefined, f);
  await (await artifactSheet(next, 'original')).sendPendingToAgent();
  assert.deepEqual(next.writes.map(w => [w.method, w.p.sessionId]), [
    ['sessions.queue', 'unrelated'], ['artifacts.markSent', 'unrelated'], ['artifacts.markSent', 'unrelated'],
  ]);
});

test('the artifact sheet shares delivery receipts with the document and sends only a new reply', async () => {
  const f = await fixture();
  await comments(f);
  f.reject = 'artifacts.markSent';
  await press(f.page, sendBoth);
  f.reject = '';
  f.threads[0].comments.push(note('New reply', 1));
  await (await artifactSheet(f, 'original')).sendPendingToAgent();
  assert.equal(queues(f).length, 2);
  assert.match(queues(f)[1].content[0].text, /New reply/);
  assert.doesNotMatch(queues(f)[1].content[0].text, /First note|Second note/);
  assert.ok(f.threads.every(t => t.sentAt === 900));
});

test('retrying an artifact send reuses the original request id even with a new prompt boundary', async () => {
  const f = await fixture();
  f.lost = 'sessions.queue';
  f.store.checkSend = async () => { throw Object.assign(new Error('offline'), { code: 'unknown_method' }); };
  await (await artifactSheet(f)).sendPendingToAgent();
  const next = await fixture(false, undefined, f);
  await (await artifactSheet(next)).sendPendingToAgent();
  const [first, retry] = queues(next);
  assert.ok(first.requestId);
  assert.equal(next.checks[0].requestId, first.requestId);
  assert.equal(retry.requestId, first.requestId);
  assert.notEqual(first.content[0].text, retry.content[0].text);
  for (const request of [first, retry]) assert.match(request.content[0].text, /First note[\s\S]*Second note/);
});

for (const change of ['none', 'reply', 'target']) {
  test('an older computer allows a manual comment retry after a timeout: ' + change, async () => {
    const f = await fixture();
    f.lost = 'sessions.queue';
    f.lostReason = 'timeout';
    f.checkError = change === 'reply' ? 'method_not_found' : 'unknown_method';
    await (await artifactSheet(f)).sendPendingToAgent();
    await tick();
    assert.equal(queues(f).length, 1);
    assert.equal(f.writes.length, 1);
    const first = queues(f)[0];
    const next = await fixture(false, undefined, f);
    next.checkError = f.checkError;
    if (change === 'reply') next.threads[0].comments.push(note('New reply', 1));
    const target = change === 'target' ? 'original' : 'unrelated';
    const sheet = await artifactSheet(next, target);
    assert.equal(queues(next).length, 1);
    await sheet.sendPendingToAgent();
    assert.equal(queues(next).length, 2);
    const retry = queues(next)[1];
    assert.ok(retry.requestId);
    assert.equal(retry.requestId === first.requestId, change === 'none');
    assert.equal(retry.sessionId, target);
    if (change === 'reply') assert.match(retry.content[0].text, /New reply/);
    assert.deepEqual(next.checks, [{ scope: first.sessionId, requestId: first.requestId }]);
    assert.equal(next.writes.at(-1).method, 'artifacts.markSent');
    assert.equal(next.writes.at(-1).p.sessionId, target);
    assert.equal(next.disk.size, 0);
  });
}

test('a different selection gets a new request when the computer cannot check the original batch', async () => {
  const f = await fixture();
  const page = await comments(f);
  f.lost = 'sessions.queue';
  f.lostReason = 'timeout';
  await press(page, sendBoth);
  f.lost = '';
  f.checkError = 'unknown_method';
  await press(page, 'Send to session');
  assert.equal(queues(f).length, 2);
  const [first, retry] = queues(f);
  assert.notEqual(retry.requestId, first.requestId);
  assert.match(retry.content[0].text, /First note/);
  assert.doesNotMatch(retry.content[0].text, /Second note/);
  assert.deepEqual(f.writes.at(-1).p.threadIds, ['first']);
  assert.equal(f.threads[1].sentAt, null);
});

test('a malformed receipt does not authorize retrying even an unchanged comment batch', async () => {
  const f = await fixture();
  const page = await comments(f);
  f.lost = 'sessions.queue';
  await press(page, sendBoth);
  f.lost = '';
  f.onCheck = () => ({});
  await press(page, sendBoth);
  assert.equal(f.checks.length, 1);
  assert.equal(f.writes.length, 1);
  assert.match(textOn(page), /check.*session/i);
  assert.ok(f.disk.size > 0);
});

test('an unsupported check cannot replace a batch confirmed while checking a new target', async () => {
  const f = await fixture();
  const sheet = await artifactSheet(f);
  const background = Promise.withResolvers();
  f.lost = 'sessions.queue';
  f.onCheck = () => background.promise;
  await sheet.sendPendingToAgent();
  const retry = Promise.withResolvers();
  f.lost = '';
  f.checkError = retry.promise;
  sheet.selectedSessionId = 'h1/original';
  const send = sheet.sendPendingToAgent();
  await tick();
  assert.equal(f.checks.length, 2);
  background.resolve({ sent: true });
  await tick();
  retry.resolve('unknown_method');
  await send;
  assert.deepEqual(f.writes.map(w => [w.method, w.p.sessionId]), [
    ['sessions.queue', 'unrelated'], ['artifacts.markSent', 'unrelated'],
  ]);
});

test('the artifact sheet reconciles a missing receipt before sending more comments', async () => {
  const f = await fixture();
  f.lost = 'sessions.queue';
  f.store.checkSend = async () => { throw Object.assign(new Error('offline'), { code: 'unknown_method' }); };
  await (await artifactSheet(f)).sendPendingToAgent();
  const next = await fixture(false, undefined, f);
  next.arrived = queues(f)[0].requestId;
  next.threads.push(thread('more', 'One more'));
  await (await artifactSheet(next)).sendPendingToAgent();
  assert.equal(next.checks[0].requestId, next.arrived);
  assert.equal(queues(next).length, 2);
  assert.match(queues(next)[1].content[0].text, /One more/);
  assert.doesNotMatch(queues(next)[1].content[0].text, /First note|Second note/);
  assert.ok(next.threads.every(t => t.sentAt === 900));
});

test('a late artifact receipt marks only the original comments at their selected destination', async () => {
  const f = await fixture();
  const sheet = await artifactSheet(f);
  f.lost = 'sessions.queue';
  const held = Promise.withResolvers();
  f.onCheck = () => held.promise;
  await sheet.sendPendingToAgent();
  sheet.selectedSessionId = 'h1/original';
  f.threads[0].comments.push(note('Added later', 1));
  held.resolve({ sent: true });
  await tick();
  assert.deepEqual(f.checks, [{ scope: 'unrelated', requestId: queues(f)[0].requestId }]);
  assert.deepEqual(f.writes.map(w => [w.method, w.p.sessionId]), [
    ['sessions.queue', 'unrelated'], ['artifacts.markSent', 'unrelated'],
  ]);
  assert.deepEqual(f.threads[0].comments.map(c => c.sentAt), [900, null]);
});

test('the artifact sheet can still forward an unchanged comment whose original passage has moved', async () => {
  const f = await fixture();
  f.threads[0].anchor.missing = true;
  await (await artifactSheet(f)).sendPendingToAgent();
  assert.equal(queues(f).length, 1);
  assert.ok(f.threads.every(t => t.sentAt === 900));
});

test('the sent notice flags a reply added during marking until the user forwards it', async () => {
  const f = await fixture();
  const page = await comments(f);
  page.lang = 'zh-CN';
  f.beforeWrite = ({ method }) => {
    if (method === 'artifacts.markSent') f.threads[0].comments.push(note('Later reply', 1));
  };
  await press(page, '发到会话');
  assert.deepEqual(f.writes.map(w => w.method), ['sessions.queue', 'artifacts.markSent']);
  assert.deepEqual(f.threads[0].comments.map(c => c.sentAt), [900, null]);
  assert.doesNotMatch(queues(f)[0].content[0].text, /Later reply/);
  assert.deepEqual(f.toasts, ['之前的评论已发到会话，还有新回复待发送。']);

  f.beforeWrite = undefined;
  await press(page, '发到会话');
  assert.equal(queues(f).length, 2);
  assert.match(queues(f)[1].content[0].text, /Later reply/);
  assert.doesNotMatch(queues(f)[1].content[0].text, /First note/);
  assert.deepEqual(f.writes.at(-1).p.sentComments, [{ threadId: 'first', comments: [{ n: 1, createdAt: 101 }] }]);
  assert.equal(f.toasts.at(-1), '已发到会话');
});

for (const delivered of [false, true]) {
  test('the sent notice follows a reply ' + (delivered ? 'delivered' : 'added') + ' during readback', async () => {
    const f = await fixture();
    const page = await comments(f);
    const first = f.threads[0];
    let reads = 0;
    f.beforeWrite = ({ method }) => {
      if (method !== 'artifacts.markSent') return;
      if (delivered) first.comments.push(note('Later reply', 1));
      f.readComments = client => {
        const snapshot = structuredClone(f.threads);
        reads++;
        if (reads === 1) {
          if (delivered) {
            first.sentAt = 950;
            first.comments[1].sentAt = 950;
          } else {
            first.comments.push(note('Later reply', 1));
            first.sentAt = null;
          }
          client.receive({ type: 'event', event: { type: 'artifacts.comments', id: 'doc' } });
        } else {
          client.receive({ type: 'event', event: { type: 'artifacts.comments', id: 'other' } });
        }
        return snapshot;
      };
    };
    await press(page, 'Send to session');
    const words = documentWords('en');
    assert.deepEqual(f.toasts, [delivered ? words.sent : words.sentWithPendingReplies]);
    assert.match(textOn(page), /Later reply/);
    assert.equal(page.comments[0].comments[1].sentAt, delivered ? 950 : null);
    assert.equal(controls(page).filter(c => c.label === words.forward).length, delivered ? 1 : 2);
    assert.equal(reads, 2);
    assert.deepEqual(f.writes.map(w => w.method), ['sessions.queue', 'artifacts.markSent']);
  });
}

for (const retry of [false, true]) {
  test('a readback timeout preserves delivery after ' + (retry ? 'retrying a mark' : 'sending'), async () => {
    const f = await fixture();
    const page = await comments(f);
    const words = documentWords('en');
    if (retry) {
      f.reject = 'artifacts.markSent';
      await press(page, words.forward);
      f.reject = '';
    }
    f.beforeWrite = ({ method }) => {
      if (method === 'artifacts.markSent') f.readComments = () => { throw new Error('timeout'); };
    };
    await press(page, retry ? words.retryMark : words.forward);
    assert.deepEqual(f.toasts, [words.sent]);
    assert.match(textOn(page), /refresh comments/i);
    assert.doesNotMatch(textOn(page), /check the session|retry marking/i);
    assert.deepEqual(page.pendingThreads(false).map(t => t.id), ['second']);
    assert.deepEqual(page.pendingThreads(true), []);
    assert.equal(controls(page).filter(c => c.label === words.forward).length, 1);

    f.readComments = undefined;
    f.threads[0].comments.push(note('Later reply', 1));
    f.threads[0].sentAt = null;
    await press(page, words.refresh);
    assert.deepEqual(page.comments[0].comments.map(c => c.sentAt), [900, null]);
    assert.ok(button(page, sendBoth));
    assert.equal(queues(f).length, 1);
    assert.equal(f.writes.length, retry ? 3 : 2);
  });
}

test('resending a reopened thread marks an empty scope and leaves later replies sendable', async () => {
  const f = await fixture();
  const page = await comments(f);
  await press(page, 'Send to session');
  await press(page, 'Mark resolved');
  await press(page, 'Reopen');
  await press(page, 'Send to session');
  assert.deepEqual(f.writes.at(-1).p.sentComments, [{ threadId: 'first', comments: [] }]);
  assert.equal(f.threads[0].sentAt, 900);
  assert.equal(f.disk.size, 0);

  for (const body of ['First reply', 'Second reply']) {
    await draft(page, body);
    await press(page, 'Send reply');
  }
  await press(page, 'Send to session');
  assert.equal(queues(f).length, 3);
  assert.match(queues(f)[2].content[0].text, /First reply[\s\S]*Second reply/);
  assert.deepEqual(f.writes.at(-1).p.sentComments, [{ threadId: 'first', comments: [
    { n: 1, createdAt: 101 }, { n: 2, createdAt: 102 },
  ] }]);
});

for (const change of ['reply', 'version']) {
  test('a confirmed missing queue can be replaced after a document ' + change, async () => {
    const f = await fixture();
    const page = await comments(f);
    f.lost = 'sessions.queue';
    await press(page, sendBoth);
    const { requestId } = queues(f)[0];
    page.aboutToDisappear();
    if (change === 'reply') f.threads[0].comments.push(note('Follow up', 1));
    else {
      f.doc.version++;
      for (const row of f.threads) row.anchor.version++;
    }
    const next = await fixture(false, undefined, f);
    await comments(next);
    await press(next.page, sendBoth);
    assert.equal(queues(next).length, 2);
    assert.notEqual(queues(next)[1].requestId, requestId);
    assert.match(queues(next)[1].content[0].text, change === 'reply' ? /Follow up/ : /version 3/);
    assert.equal(next.checks.length, 2);
    assert.ok(next.checks.every(p => p.scope === 'original' && p.requestId === requestId));
    assert.equal(next.writes[2].method, 'artifacts.markSent');
    assert.equal(next.threads[0].comments.at(-1).sentAt, 900);
    assert.equal(next.disk.size, 0);
  });
}

test('an inconclusive check keeps a changed batch reserved until the original receipt arrives', async () => {
  const f = await fixture();
  const page = await comments(f);
  f.lost = 'sessions.queue';
  await press(page, sendBoth);
  f.lost = '';
  f.threads[0].comments.push(note('Follow up', 1));
  await press(page, 'Refresh comments');
  const pending = { sent: false, pending: true };
  for (const answers of [[{}, {}], [{ sent: null }, {}], [{ sent: false }, {}], [pending, pending]]) {
    f.onCheck = () => answers.shift();
    await press(page, sendBoth);
    assert.equal(queues(f).length, 1);
    assert.match(textOn(page), /check.*session/i);
  }
  const answers = [{ sent: false }, { sent: true }];
  f.onCheck = () => answers.shift();
  await press(page, sendBoth);
  assert.equal(queues(f).length, 1);
  assert.equal(f.threads[0].comments[0].sentAt, 900);
  assert.equal(f.threads[0].comments[1].sentAt, null);
  assert.ok(button(page, 'Send 1 open comment to the original session'));
  assert.deepEqual(f.toasts, ['Earlier comments sent to the session. New replies are still pending.']);
});

test('only the selected thread replaces a missing changed batch while a second page checks it', async () => {
  const f = await fixture();
  const page = await comments(f);
  f.lost = 'sessions.queue';
  await press(page, sendBoth);
  f.lost = '';
  f.threads[0].comments.push(note('Follow up', 1));
  await press(page, 'Refresh comments');
  const held = Promise.withResolvers();
  f.onCheck = () => held.promise;
  await press(page, 'Send to session');
  f.page = f.openPage();
  await tick();
  await comments(f);
  await press(f.page, sendBoth);
  assert.equal(f.checks.length, 1);
  assert.equal(queues(f).length, 1);
  held.resolve({ sent: false });
  await tick();
  assert.equal(queues(f).length, 2);
  assert.match(queues(f)[1].content[0].text, /Follow up/);
  assert.doesNotMatch(queues(f)[1].content[0].text, /Second note/);
  await press(f.page, 'Refresh comments');
  await press(f.page, 'Send 1 open comment to the original session');
  assert.match(queues(f)[2].content[0].text, /Second note/);
  assert.doesNotMatch(queues(f)[2].content[0].text, /First note/);
  assert.equal(f.disk.size, 0);
});

test('the original document guard covers the receipt check and a late negative answer', async () => {
  const f = await fixture();
  const page = await comments(f);
  f.lost = 'sessions.queue';
  await press(page, sendBoth);
  f.lost = '';
  const held = Promise.withResolvers();
  f.onCheck = () => held.promise;
  await press(page, sendBoth);
  page.aboutToDisappear();
  held.resolve({ sent: false });
  await tick();
  assert.equal(f.checkMode, 'noReplay');
  assert.equal(f.checkGuard(), false);
  assert.equal(queues(f).length, 1);
  const next = await fixture(false, undefined, f);
  next.arrived = queues(f)[0].requestId;
  await comments(next);
  await press(next.page, sendBoth);
  assert.equal(queues(next).length, 1);
  assert.equal(next.disk.size, 0);
});

test('a reopened document can forward the other thread while an individual receipt is outstanding', async () => {
  const f = await fixture();
  const page = await comments(f);
  const held = Promise.withResolvers();
  f.onQueue = () => held.promise;
  await press(page, 'Send to session');
  assert.equal(queues(f).length, 1);
  page.aboutToDisappear();
  f.onQueue = undefined;
  f.page = f.openPage();
  await tick();
  await comments(f);
  await press(f.page, /^Send \d+ open comment/);
  held.resolve();
  await tick();
  assert.equal(queues(f).length, 2);
  assert.match(queues(f)[1].content[0].text, /Second note/);
  assert.doesNotMatch(queues(f)[1].content[0].text, /First note/);
});

test('an unanswered batch checks the original request before an individual send', async () => {
  const f = await fixture();
  const page = await comments(f);
  f.lost = 'sessions.queue';
  await press(page, sendBoth);
  const { requestId } = queues(f)[0];
  f.lost = '';
  f.arrived = requestId;
  await press(page, 'Send to session');
  assert.equal(queues(f).length, 1);
  assert.deepEqual(f.checks, [{ scope: 'original', requestId }]);
  assert.equal(f.writes[1].method, 'artifacts.markSent');
  assert.deepEqual(f.writes[1].p.threadIds, ['first']);
  await press(page, 'Retry marking sent');
  assert.deepEqual(f.writes[2].p.threadIds, ['second']);
});

test('an unconfirmed batch survives restart and can only retry as the same request', async () => {
  const f = await fixture();
  const page = await comments(f);
  f.lost = 'sessions.queue';
  await press(page, sendBoth);
  const { requestId } = queues(f)[0];
  page.aboutToDisappear();
  const next = await fixture(false, undefined, f);
  await comments(next);
  await press(next.page, 'Send to session');
  assert.match(textOn(next.page), /check.*session/i);
  assert.equal(queues(next).length, 1);
  await press(next.page, sendBoth);
  assert.deepEqual(queues(next).map(p => p.requestId), [requestId, requestId]);
  assert.equal(next.checks.length, 2);
  assert.equal(next.disk.size, 0);
});

test('the reservation is durable before queueing and contains no comment text', async () => {
  const f = await fixture();
  const page = await comments(f);
  const write = f.store.draftStorage.write;
  f.store.draftStorage.write = async () => { throw new Error('Disk full'); };
  await press(page, sendBoth);
  assert.deepEqual(f.writes, []);
  assert.match(textOn(page), /send status/i);
  f.store.draftStorage.write = write;
  let saved;
  f.beforeWrite = ({ method }) => {
    if (method === 'sessions.queue') saved = JSON.stringify([...f.disk]);
  };
  await press(page, sendBoth);
  assert.ok(saved.includes(queues(f)[0].requestId));
  assert.doesNotMatch(saved, /First note|Second note|short passage|\/project/);
  assert.equal(f.disk.size, 0);
});

test('a recovered receipt follows its original account, project and session only', async () => {
  for (const change of [
    f => f.store.signedInAccount = 'other', f => f.doc.project = '/other', f => f.doc.sessionId = 'unrelated',
  ]) {
    const f = await fixture();
    const page = await comments(f);
    f.reject = 'artifacts.markSent';
    await press(page, sendBoth);
    page.aboutToDisappear();
    change(f);
    f.page = f.openPage();
    await tick();
    await comments(f);
    assert.ok(button(f.page, sendBoth));
    assert.ok(!controls(f.page).some(c => c.label === markBoth));
  }
});

test('a recovered mark keeps its original range when a new reply arrives in a later version', async () => {
  const f = await fixture();
  const page = await comments(f);
  f.reject = 'artifacts.markSent';
  await press(page, sendBoth);
  page.aboutToDisappear();
  f.doc.version++;
  for (const t of f.threads) t.anchor.version++;
  f.threads[0].comments.push(note('Later reply', 1));
  const next = await fixture(false, undefined, f);
  await comments(next);
  await press(next.page, markBoth);
  assert.equal(queues(next).length, 1);
  assert.deepEqual(next.writes[2].p, next.writes[1].p);
  assert.equal(next.threads[0].comments[1].sentAt, null);
  assert.ok(button(next.page, 'Send 1 open comment to the original session'));
  assert.deepEqual(next.toasts, [documentWords('en').sentWithPendingReplies]);
});

for (const change of ['a new version', 'an app restart']) {
  test('only the original batch mark is retried after ' + change, async () => {
    let f = await fixture();
    const page = await comments(f);
    f.reject = 'artifacts.markSent';
    await press(page, sendBoth);
    page.aboutToDisappear();
    f.reject = '';
    if (change === 'a new version') {
      f.doc.version++;
      for (const t of f.threads) t.anchor.version++;
      f.page = f.openPage();
      await tick();
    } else {
      f = await fixture(false, undefined, f);
    }
    await comments(f);
    if (controls(f.page).some(c => c.label === sendBoth)) await press(f.page, sendBoth);
    assert.equal(queues(f).length, 1);
    await press(f.page, markBoth);
    assert.deepEqual(f.writes[2].p, f.writes[1].p);
  });
}

test('a legacy mark skips the changed thread and marks its numbered neighbor', async () => {
  const f = await fixture();
  delete f.threads[0].comments[0].n;
  const page = await comments(f);
  await press(page, 'Refresh comments');
  f.onQueue = () => f.threads[0].comments.push({ ...note('New reply', 1), n: undefined });
  await press(page, sendBoth);
  assert.doesNotMatch(queues(f)[0].content[0].text, /New reply/);
  assert.equal(f.threads[0].comments[1].sentAt, null);
  assert.equal(f.threads[1].sentAt, 900);
  assert.deepEqual(f.writes[1].p.threadIds, ['second']);
  assert.match(textOn(page), /check.*session/i);
  assert.deepEqual(f.toasts, []);
  page.aboutToDisappear();
  const next = await fixture(false, undefined, f);
  await comments(next);
  await press(next.page, 'Retry marking sent');
  assert.equal(next.writes.length, 2);
  assert.equal(next.threads[0].comments[1].sentAt, null);
});

test('an unnumbered batch stays reserved until the computer identifies its original messages', async () => {
  const f = await fixture();
  for (const row of f.threads) delete row.comments[0].n;
  const page = await comments(f);
  await press(page, 'Refresh comments');
  await press(page, sendBoth);
  assert.deepEqual(f.writes.map(w => w.method), ['sessions.queue']);
  assert.match(textOn(page), /check.*session/i);
  assert.doesNotMatch(JSON.stringify([...f.disk]), /First note|Second note/);
  page.aboutToDisappear();
  const next = await fixture(false, undefined, f);
  await comments(next);
  await press(next.page, markBoth);
  assert.equal(next.writes.length, 1);
  for (const row of next.threads) row.comments[0].n = 7;
  next.threads[0].comments[0].body = 'Replacement';
  await press(next.page, markBoth);
  assert.deepEqual(next.writes[1].p.sentComments, [{ threadId: 'second', comments: [{ n: 7, createdAt: 100 }] }]);
  assert.deepEqual(next.writes[1].p.threadIds, ['second']);
  assert.equal(next.threads[0].comments[0].sentAt, null);
  assert.equal(next.disk.size, 1);
  assert.equal(queues(next).length, 1);
});

for (const reopen of [false, true]) {
  test('a reply between the last read and ' + (reopen ? 'a recovered mark' : 'the first mark') + ' stays pending', async () => {
    let f = await fixture();
    delete f.threads[0].comments[0].n;
    await comments(f);
    await press(f.page, 'Refresh comments');
    if (reopen) {
      f.reject = 'artifacts.markSent';
      await press(f.page, sendBoth);
      f.page.aboutToDisappear();
      f = await fixture(false, undefined, f);
      await comments(f);
    }
    f.beforeWrite = ({ method }) => {
      if (method === 'artifacts.markSent') f.threads[0].comments.push({ ...note('Concurrent reply', 1), n: undefined });
    };
    await press(f.page, reopen ? markBoth : sendBoth);
    assert.equal(f.threads[0].comments.length, 2);
    assert.equal(f.threads[0].comments[1].sentAt, null);
    assert.equal(f.threads[0].sentAt, null);
    assert.equal(f.threads[1].sentAt, 900);
    assert.deepEqual(f.writes.at(-1).p.threadIds, ['second']);
    assert.match(textOn(f.page), /check.*session/i);
    f.page.aboutToDisappear();
    const next = await fixture(false, undefined, f);
    await comments(next);
    const count = next.writes.length;
    await press(next.page, 'Retry marking sent');
    assert.equal(next.writes.length, count);
    assert.equal(queues(next).length, 1);
    assert.equal(next.disk.size, 1);
    assert.ok(!controls(next.page).some(c => c.label === 'Send to session'));
    next.threads[0].comments.forEach((message, n) => { message.n = n; });
    await press(next.page, 'Retry marking sent');
    assert.deepEqual(next.writes.at(-1).p.sentComments, [{ threadId: 'first', comments: [{ n: 0, createdAt: 100 }] }]);
    assert.equal(next.threads[0].comments[1].sentAt, null);
    assert.ok(button(next.page, 'Send 1 open comment to the original session'));
    assert.equal(queues(next).length, 1);
    assert.equal(next.disk.size, 0);
  });
}

test('send all queues one message for just the open unsent threads and marks their exact user comments', async () => {
  const f = await fixture();
  const page = await comments(f);
  f.threads.push({ ...thread('done', 'Resolved note'), resolvedAt: 100 },
    { ...thread('sent', 'Sent note'), sentAt: 200 });
  f.threads[1].anchor.text = 'Another quote';
  f.threads[1].comments[0].sentAt = 300;
  f.threads[1].comments.push({ ...note('Answer', 1), author: { session: 'original' } }, note('Further point', 2));
  await press(page, 'Refresh comments');
  f.onQueue = () => f.threads[0].comments.push(note('Later reply', 1));
  const send = button(page, sendBoth);
  send();
  send();
  await tick();
  assert.deepEqual(f.writes.map(w => w.method), ['sessions.queue', 'artifacts.markSent']);
  const [queue, mark] = f.writes;
  assert.ok(queue.p.requestId);
  assert.equal(queue.p.sessionId, 'original');
  assert.equal(queue.p.content.length, 1);
  const text = queue.p.content[0].text;
  assert.match(text, /First note[\s\S]*Further point/);
  assert.doesNotMatch(text, /Second note|Answer/);
  assert.match(text, /A short passage\.[\s\S]*Another quote/);
  assert.doesNotMatch(text, /Sent note|Resolved note|Later reply/);
  assert.deepEqual(mark.p, { id: 'doc', sessionId: 'original', threadIds: ['first', 'second'],
    sentComments: [{ threadId: 'first', comments: [{ n: 0, createdAt: 100 }] },
      { threadId: 'second', comments: [{ n: 2, createdAt: 102 }] }] });
  assert.ok(f.writes.every(w => w.mode === 'noReplay'));
  assert.ok(button(page, 'Send 1 open comment to the original session'));
  assert.equal(f.threads[0].sentAt, null);
});

test('a failed batch mark can be repaired after reopening without sending the batch or marking new threads', async () => {
  const f = await fixture();
  const page = await comments(f);
  f.reject = 'artifacts.markSent';
  await press(page, sendBoth);
  assert.match(textOn(page), /sent.*mark/i);
  assert.ok(!controls(page).some(c => c.label === sendBoth || c.label === 'Send to session'));
  page.aboutToDisappear();
  f.threads.push(thread('third', 'New thread'));
  f.reject = '';
  f.page = f.openPage();
  await tick();
  await comments(f);
  await press(f.page, markBoth);
  assert.deepEqual(f.writes.map(w => w.method), ['sessions.queue', 'artifacts.markSent', 'artifacts.markSent']);
  assert.deepEqual(f.writes[2].p, f.writes[1].p);
  await press(f.page, 'Send 1 open comment to the original session');
  assert.doesNotMatch(f.writes[3].p.content[0].text, /First note|Second note/);
  assert.deepEqual(f.writes[4].p.threadIds, ['third']);
  assert.ok(!controls(f.page).some(c => c.label.includes('original session')));
});

test('an individual queue receipt stays out of a new batch and a batch receipt can be repaired individually', async () => {
  const f = await fixture();
  const page = await comments(f);
  f.threads.push(thread('third', 'New thread'));
  await press(page, 'Refresh comments');
  f.reject = 'artifacts.markSent';
  await press(page, 'Send to session');
  await press(page, sendBoth);
  assert.doesNotMatch(f.writes[2].p.content[0].text, /First note/);
  assert.deepEqual(f.writes[3].p.threadIds, ['second', 'third']);
  f.reject = '';
  await press(page, 'Retry marking sent', 1);
  await press(page, markBoth);
  assert.deepEqual(f.writes.slice(4).map(w => w.method), ['artifacts.markSent', 'artifacts.markSent']);
  assert.deepEqual(f.writes.slice(4).map(w => w.p.threadIds), [['second'], ['first', 'third']]);
});

test('retry marks only the original messages still outstanding after a lost mark response', async () => {
  const f = await fixture();
  const page = await comments(f);
  f.lost = 'artifacts.markSent';
  await press(page, sendBoth);
  f.lost = '';
  f.threads[0].sentAt = 900;
  f.threads[0].comments[0].sentAt = 900;
  f.threads[1].comments.push(note('Later reply', 1));
  await press(page, markBoth);
  assert.deepEqual(f.writes.map(w => w.method), ['sessions.queue', 'artifacts.markSent', 'artifacts.markSent']);
  assert.deepEqual(f.writes[2].p.threadIds, ['second']);
  assert.deepEqual(f.writes[2].p.sentComments, [f.writes[1].p.sentComments[1]]);
  assert.equal(f.threads[1].comments[1].sentAt, null);
  assert.ok(button(page, 'Send 1 open comment to the original session'));
});

test('batch forwarding validates every selected thread and the destination before queueing', async () => {
  for (const change of [
    f => f.threads[1].resolvedAt = 500, f => f.threads[1].sentAt = 500,
    f => f.threads[1].anchor.missing = true, f => f.threads[1].comments.push(note('Later', 1)),
    f => f.doc.sessionId = 'unrelated', f => f.doc.version++,
    f => f.beforeWrite = () => f.lock.lockCount++,
  ]) {
    const f = await fixture();
    const page = await comments(f);
    change(f);
    await press(page, sendBoth);
    assert.deepEqual(f.writes, []);
  }
  const review = await comments(await fixture(true));
  assert.ok(!controls(review).some(c => c.label === sendBoth));
});

test('batch forwarding reuses its request id only after an unanswered queue and never marks on refusal', async () => {
  const f = await fixture();
  const page = await comments(f);
  f.reject = 'sessions.queue';
  await press(page, sendBoth);
  assert.match(textOn(page), /Disk full/);
  f.reject = '';
  f.lost = 'sessions.queue';
  await press(page, sendBoth);
  assert.match(textOn(page), /check.*session/i);
  f.lost = '';
  await press(page, sendBoth);
  assert.deepEqual(f.writes.map(w => w.method), ['sessions.queue', 'sessions.queue', 'sessions.queue', 'artifacts.markSent']);
  assert.notEqual(f.writes[0].p.requestId, f.writes[1].p.requestId);
  assert.equal(f.writes[1].p.requestId, f.writes[2].p.requestId);
});

test('closing on the queue receipt preserves every mark in a batch larger than 64 threads', async () => {
  const f = await fixture();
  f.threads.push(...Array.from({ length: 63 }, (_, i) => thread('extra' + i, 'Also pending')));
  const page = await comments(f);
  await press(page, 'Refresh comments');
  f.onQueue = () => page.aboutToDisappear();
  await press(page, 'Send 65 open comments to the original session');
  f.page = f.openPage();
  await tick();
  await comments(f);
  await press(f.page, 'Retry marking 65 as sent');
  assert.deepEqual(f.writes.map(w => w.method), ['sessions.queue', 'artifacts.markSent']);
  assert.equal(f.writes[1].p.threadIds.length, 65);
});

test('document forwarding also respects review state when entered through deliverables', async () => {
  const f = await fixture();
  f.store.taskViews['h1/task'] = {
    needs: [{ kind: 'review', roundId: 'r' }],
    fullRounds: [{ id: 'r', document: { artifactId: 'doc', version: 2 } }],
  };
  const page = await comments(f);
  assert.ok(!controls(page).some(c => c.label === 'Send to session'));
});

test('document edits reject a newer version announced while the request was waiting', async () => {
  const f = await fixture();
  const page = await comments(f);
  f.beforeWrite = () => f.store.receiveUpdate('h1', { hostEvent: {
    type: 'artifacts.version', raw: { id: 'doc', version: 3 },
  } });
  await press(page, 'Send to session');
  assert.deepEqual(f.writes, []);
  assert.match(textOn(page), /version/i);
});

test('document replies do not follow a replacement account even if the same computer stays online', async () => {
  const f = await fixture();
  const page = await comments(f);
  await draft(page, 'Private');
  const pressOld = button(page, 'Send reply');
  f.store.signedInAccount = 'next';
  pressOld();
  await tick();
  assert.deepEqual(f.writes, []);
  assert.doesNotMatch(textOn(page), /First note|Private/);
  assert.match(textOn(page), /computer or account/i);
});

function select(page, block, start, end) {
  const options = all(page, 'Text').filter(t => t.onTextSelectionChange);
  assert.ok(options[block], 'No selectable text at block ' + block);
  options[block].onTextSelectionChange[0](start, end);
}

function typeComment(page, body) {
  const input = all(page, 'TextInput')[0];
  assert.ok(input?.placeholderColor);
  input.onChange[0](body);
}

test('selected words use the second matching Markdown block and the visible substring across emphasis', async () => {
  const para = 'One **two** three.';
  const markdown = '# 🐟\r\n\r\n' + para + '\r\n\r\n' + para;
  const { page, writes } = await fixture(false, markdown);
  select(page, 2, 4, 13);
  assert.match(textOn(page), /“two three”/);
  assert.deepEqual(writes, []);
  typeComment(page, '  Expand this  ');
  select(page, 2, 0, 0);
  const submit = button(page, 'Add comment');
  submit();
  submit();
  await tick();
  assert.deepEqual(writes, [{
    method: 'artifacts.comment', mode: 'noReplay', p: { id: 'doc', body: 'Expand this', anchor: {
      version: 2, path: 'document.md', tag: 'p', offset: markdown.lastIndexOf(para),
      text: 'two three', page: null, missing: false,
    } },
  }]);
  assert.match(textOn(page), /Expand this/);
});

test('selected words keep their heading, list or quote location and cap the snippet in code points', async () => {
  const long = '字'.repeat(119) + '🐟尾';
  const markdown = '## A title\n\n- First\n- Second\n\n> ' + long;
  for (const [block, expected, tag, offset] of [
    [0, 'A title', 'h2', 0], [2, 'Second', 'ul', markdown.indexOf('- First')],
    [3, long.slice(0, -1), 'blockquote', markdown.indexOf('> ')],
  ]) {
    const f = await fixture(false, markdown);
    select(f.page, block, 0, block === 3 ? long.length : expected.length);
    typeComment(f.page, 'On this');
    await press(f.page, 'Add comment');
    const anchor = f.writes[0].p.anchor;
    assert.deepEqual([anchor.tag, anchor.offset, anchor.text], [tag, offset, expected]);
  }
});

test('selected words never relocate after the source changes, the version advances, or the pairing changes', async () => {
  for (const [change, reason] of [
    [f => f.markdown = 'Elsewhere\n\nA short passage.', /passage/i],
    [f => f.doc.version++, /version/i],
    [f => f.beforeWrite = () => f.lock.lockCount++, /computer|offline|connect/i],
    [f => f.beforeWrite = () => f.pairing = 'new-pair', /computer or account/i],
  ]) {
    const f = await fixture();
    select(f.page, 1, 2, 7);
    typeComment(f.page, 'Question');
    change(f);
    await press(f.page, 'Add comment');
    assert.deepEqual(f.writes, []);
    assert.match(textOn(f.page), reason);
  }
});

test('a late edit to a new document comment keeps its passage and draft after submission', async () => {
  const f = await fixture();
  select(f.page, 1, 2, 7);
  typeComment(f.page, 'First note');
  const edit = all(f.page, 'TextInput')[0].onChange[0];
  f.beforeWrite = () => edit('Next note');
  await press(f.page, 'Add comment');
  assert.equal(f.page.commentText, 'Next note');
  assert.equal(f.page.showComments, false);
  f.beforeWrite = undefined;
  await press(f.page, 'Add comment');
  assert.deepEqual(f.writes.map(w => w.p.body), ['First note', 'Next note']);
  assert.deepEqual(f.writes[0].p.anchor, f.writes[1].p.anchor);
  assert.equal(f.page.commentText, '');
  assert.equal(f.page.showComments, true);
});

test('selected words can open the first thread, and refusing it leaves the draft for another attempt', async () => {
  const f = await fixture(true);
  f.threads = [];
  await press(f.page, /^chat/);
  await press(f.page, 'Refresh comments');
  await press(f.page, /^chat/);
  select(f.page, 1, 0, 1);
  await press(f.page, 'Cancel');
  assert.equal(f.writes.length, 0);
  select(f.page, 1, 2, 7);
  typeComment(f.page, 'Check');
  f.reject = 'artifacts.comment';
  await press(f.page, 'Add comment');
  assert.match(textOn(f.page), /Disk full/);
  f.reject = '';
  await press(f.page, 'Add comment');
  assert.deepEqual(f.writes.map(w => w.p.body), ['Check', 'Check']);
  assert.ok(!controls(f.page).some(c => c.label === 'Send to session'));
});

test('document forwarding remembers a queue receipt across reopening, but only for that comment and pairing', async () => {
  for (const change of ['none', 'reply', 'pairing']) {
    const f = await fixture();
    const page = await comments(f);
    f.onQueue = () => page.aboutToDisappear();
    await press(page, 'Send to session');
    assert.deepEqual(f.writes.map(w => w.method), ['sessions.queue']);
    if (change === 'reply') f.threads[0].comments.push(note('new', 1));
    if (change === 'pairing') f.pairing = 'other';
    f.page = f.openPage();
    await tick();
    await comments(f);
    if (change !== 'pairing') {
      await press(f.page, 'Retry marking sent');
      assert.deepEqual(f.writes.map(w => w.method), ['sessions.queue', 'artifacts.markSent']);
      assert.deepEqual(f.writes[1].p.sentComments[0].comments, [{ n: 0, createdAt: 100 }]);
      if (change === 'reply') {
        assert.equal(f.threads[0].comments[1].sentAt, null);
        assert.equal(controls(f.page).filter(c => c.label === 'Send to session').length, 2);
      }
    } else {
      assert.equal(controls(f.page).filter(c => c.label === 'Send to session').length, 2);
    }
  }
});

test('document forwarding preserves a whole 120-character quote ending with a surrogate pair', async () => {
  const quote = '字'.repeat(119) + '🐟';
  const f = await fixture(false, '# Plan\n\n' + quote);
  select(f.page, 1, 0, quote.length);
  typeComment(f.page, 'Keep these words');
  await press(f.page, 'Add comment');
  await press(f.page, 'Send to session', 2);
  assert.ok(f.writes[1].p.content[0].text.includes(quote));
});
