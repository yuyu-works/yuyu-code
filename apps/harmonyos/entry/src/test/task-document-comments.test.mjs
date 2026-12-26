import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { all, controls, load, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { openApp } from './app-store.mjs';
import * as protocol from '../main/ets/state/ArtifactsProtocol.ts';
import * as host from '../main/ets/state/HostSessions.ts';
import * as sends from '../main/ets/state/PendingSend.ts';
import { documentWords } from '../main/ets/yuyu/YuyuDocumentText.ts';
import * as server from '../main/ets/yuyu/YuyuServerCopy.ts';

const parts = {
  documentWords, ...kit, ...protocol, ...host, ...sends, ...server, util: { generateRandomUUID: randomUUID },
  ...load('theme/WorkflowStrings.ets', load('theme/RoutineStrings.ets')),
};
Object.assign(parts, load('yuyu/YuyuDocumentComments.ets', parts));
const plain = () => '';
Object.assign(parts, load('components/MarkdownText.ets', {
  ...kit, $r: plain, scaledFont: plain, themeCodeFontFamily: plain, themeProseFontFamily: plain,
  inlineMathStore: { ensureStorageInitialized() {} },
}));
const { TaskDocumentScreen } = load('pages/TaskDocumentScreen.ets', parts);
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

async function fixture(review = false, markdown = '# Plan\n\nA short passage.') {
  const f = {
    doc: { id: 'doc', title: 'Plan', version: 2, project: '/project', sessionId: 'original', updatedAt: 1, type: 'document' },
    threads: [thread('first', 'First note'), thread('second', 'Second note')], markdown,
    lock: { lockCount: 0, isLocked: false }, pairing: 'pair-a', writes: [], calls: [],
  };
  const { store } = openApp(new Map(), {
    ...protocol, securityLock: f.lock, LiveHost: { pairingKey: () => f.pairing },
  });
  f.store = store;
  store.showToast = () => {};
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
    if (method === 'artifacts.comments') return reply(f.threads);
    if (method === 'artifacts.read') return reply({ version: f.doc.version, html: '', files: [{ path: 'document.md', type: 'text/markdown' }] });
    if (method === 'artifacts.watch' || method === 'artifacts.unwatch') return reply(null);
    await f.beforeWrite?.(req);
    if (current && !current()) throw new host.HostRequestNotStarted('offline');
    f.writes.push({ method, p, mode });
    if (f.reject === method) return client.receive({ type: 'error', id: req.id, error: { code: 'internal', message: 'Disk full' } });
    if (f.lost === method) throw new Error('host_restarted');
    const row = f.threads.find(t => t.id === p.threadId);
    if (method === 'artifacts.comment') {
      const added = { ...thread('new', p.body), anchor: p.anchor };
      f.threads.push(added);
      return reply(added);
    }
    if (method === 'artifacts.reply') {
      row.comments.push(note(p.body, row.comments.length));
      row.sentAt = null;
    } else if (method === 'artifacts.resolve') row.resolvedAt = p.resolved ? 500 : null;
    else if (method === 'sessions.queue') {
      f.onQueue?.();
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
  f.openPage = () => open(TaskDocumentScreen, { store, hostId: 'h1', taskId: 'task', artifactId: 'doc', version: 2,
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
  assert.match(text, /First note[\s\S]*Second note[\s\S]*Further point/);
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
    if (change === 'none') {
      await press(f.page, 'Retry marking sent');
      assert.deepEqual(f.writes.map(w => w.method), ['sessions.queue', 'artifacts.markSent']);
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
