import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { setImmediate as settle } from 'node:timers/promises';
import { all, controls, load, open, textOn } from './ets-page.mjs';
import { HostLink } from '../main/ets/index.ts';
import { HostCallError, HostSessions } from '../../../entry/src/main/ets/state/HostSessions.ts';
import { withSessionChanges } from '../../../entry/src/main/ets/state/SessionUpdates.ts';
import * as copy from '../../../entry/src/main/ets/yuyu/YuyuWorktreeText.ts';

const source = readFileSync(new URL('../../../entry/src/main/ets/state/AppStore.ets', import.meta.url), 'utf8');
const storeCode = stripTypeScriptTypes(source.replace(/^@Observed\r?\n/gm, ''))
  .replace(/^import[\s\S]*?;\r?\n/gm, '').replace(/^export /gm, '');
const Store = new Function('HostCallError', 'withSessionChanges', storeCode + '\nreturn AppStore;')(HostCallError, withSessionChanges);

// Exercise the real store, wire and card, with a computer whose replies can overtake its events.
function phone(t, state = 'setup-failed') {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const sent = [];
  const cancelled = [];
  const store = Object.assign(Object.create(Store.prototype), {
    activeSessionId: 'mac/a', readySession: 'mac/a', hosts: [{ id: 'mac', signal: 'connected' }],
    foreground: true, desktopLocked: false, accountConnectionEpoch: 0, connections: new Map(),
    activeThread: { sessionId: 'mac/a', entries: [] }, sessions: [], subSessions: [], botSessions: [], taskSessions: [],
  });
  const client = new HostSessions('mac', 'Mac', async (raw, ...args) => {
    sent.push(JSON.parse(raw));
    if (store.failSend) throw new Error('offline');
    if (store.link) await store.link.send(raw, ...args);
  }, (update) => {
    if (update.sessions) {
      store.sessions = update.sessions.map(s => store.qualifySession('mac', s));
      store.syncSelection();
    }
  }, id => cancelled.push(id));
  client.isAppLocked = () => store.appLocked === true;
  store.clients = new Map([['mac', client]]);
  // src/agent-host/host.ts:4613-4614, without the optional list revision.
  function push(...args) {
    client.receive({ type: 'event', event: { type: 'session.summary', summary: summary(...args) } });
  }
  // src/agent-host/sessions.ts:3177-3185. Pinning only changes the summary, not setup.
  const pin = () => client.receive({ type: 'event', event: { type: 'session.summary',
    summary: { ...summary('setup-failed'), pinnedAt: 3, pinScope: 'global' } } });
  push(state);
  const f = { store, sent, cancelled, push, pin, client };
  t.after(() => { f.card?.aboutToDisappear(); client.close(); });
  // src/agent-host/rpc.ts:735 and sessions.ts:47792-47804. A void result drops out of JSON.
  f.reply = async (result, req = sent.at(-1)) => {
    client.receive(JSON.stringify({ type: 'response', id: req.id, result }));
    await settle();
  };
  // src/agent-host/worktrees/manager.ts:287-293. The host reports offsets even for a full read.
  f.log = (log, req) => f.reply({ log, start: 0, end: log.length }, req);
  // src/agent-host/rpc.ts:678-682, 726-730 and 742.
  f.refuse = async (code, req = sent.at(-1)) => {
    client.receive({ type: 'error', id: req.id, error: { code, message: 'refused' } });
    await settle();
  };
  f.show = (parts = {}) => {
    const { WorktreeSetupCard } = load('components/WorktreeSetupCard.ets', {
      ...copy, HostCallError, scaledFont: n => n, ...parts,
    });
    f.card = open(WorktreeSetupCard, {
      store, sessionId: store.activeSessionId, palette: {}, lang: 'en', textSizeIndex: 2,
      getUIContext: () => ({ showAlertDialog: dialog => { f.dialog = dialog; } }),
    });
    textOn(f.card);
    return f.card;
  };
  f.button = label => controls(f.card).find(b => b.label === label);
  f.press = label => {
    const button = f.button(label);
    assert.ok(button, label + ' missing from ' + textOn(f.card));
    button.press();
  };
  return f;
}

// Relevant fields from src/agent-host/sessions.ts:3125-3144,3177-3187,3235 and 47604-47618.
// Failure fields follow src/agent-host/worktrees/manager.ts:452,500-504.
function summary(state, id = 'a', message = 'initial failure', extra = {}) {
  const failure = state === 'setup-failed' ? { stage: 'setup', message, exitCode: 17 } : undefined;
  return {
    id, projectPath: '/p', agentId: 'agent', status: 'ready', createdAt: 1, updatedAt: 2,
    title: 'Session', pinnedAt: null, archivedAt: null,
    worktree: { path: '/w/' + id, branch: id, base: 'main', baseOid: 'a'.repeat(40), state,
      ...(failure ? { failure } : {}), ...extra },
  };
}

for (const [button, change] of [['Skip', 'setup'], ['Retry', 'setup'], ['Retry', 'session'], ['Skip', 'identical'],
  ['Skip', 'connection'], ['Skip', 'failure'], ['Retry', 'closed'], ['Retry', 'locked'], ['Skip', 'locked'], ['Retry', 'unrelated']]) {
  test(button + ' queued behind an attachment checks for a change to ' + change, async t => {
    const f = phone(t);
    const card = f.show();
    await f.log('failed');
    // Keep HostLink's real send queue. Record every write to the connection, before any response.
    const link = new HostLink({}, {}, {});
    const writes = [];
    let release;
    const blocked = new Promise(resolve => { release = resolve; });
    link.connection = {
      canStartUpload() { return true; },
      pacedUploads: false,
      setWaiting() {},
      async send(raw, upload) {
        writes.push(JSON.parse(raw).method);
        if (upload) await blocked;
      },
    };
    link.welcomed = true;
    f.store.link = link;
    void link.send(JSON.stringify({ type: 'request', id: 100, method: 'attachments.add',
      params: { sessionId: 'a', source: { name: 'image.png', bytes: null } } }), new Uint8Array(10));
    f.press(button);
    if (button === 'Skip') f.dialog.secondaryButton.action();
    assert.equal(f.sent.at(-1).method, 'worktrees.' + button.toLowerCase() + 'Setup');
    assert.deepEqual(writes, ['attachments.add']);
    if (change === 'setup') {
      f.push('setup');
      assert.match(textOn(card), /Preparing the worktree/);
    } else if (change === 'session') f.store.activeSessionId = 'mac/b';
    else if (change === 'connection') f.store.accountConnectionEpoch++;
    else if (change === 'failure') f.push('setup-failed', 'a', 'changed');
    else if (change === 'identical') f.push('setup-failed');
    else if (change === 'locked') f.store.appLocked = true;
    else if (change === 'closed') card.aboutToDisappear();
    else f.push('setup-failed', 'b');
    void link.send(JSON.stringify({ type: 'request', id: 101, method: 'sessions.list' }));
    release();
    await settle();
    assert.equal(writes.at(-1), 'sessions.list');
    assert.deepEqual(writes.filter(method => /Setup$/.test(method)),
      change === 'unrelated' ? ['worktrees.retrySetup'] : change === 'identical' ? ['worktrees.skipSetup'] : []);
  });
}

test('the app lock allows setup output but refuses retry and skip before sending', async t => {
  const f = phone(t);
  f.store.appLocked = true;
  f.show();
  await f.log('failed');
  f.store.failSend = true;
  for (const action of ['retry', 'skip']) {
    await assert.rejects(f.store.runWorktreeSetup('mac/a', action, () => true, () => {}),
      /Unlock the app|请先解锁应用/);
  }
  assert.deepEqual(f.sent.map(r => r.method), ['worktrees.setupLog']);
});

test('skip needs a fresh confirmation after the app locks and unlocks', async t => {
  const f = phone(t);
  const lock = { lockCount: 0, snapshot: () => ({ locked: f.store.appLocked }) };
  f.show({ securityLock: lock });
  await f.log('failed');
  f.press('Skip');
  const before = f.dialog;
  lock.lockCount++;
  before.secondaryButton.action();
  assert.notEqual(f.dialog, before);
  assert.equal(f.sent.length, 1);
  f.dialog.secondaryButton.action();
  assert.equal(f.sent.at(-1).method, 'worktrees.skipSetup');
  await f.reply();
});

test('setup log reads use the local session id and reject a malformed answer', async t => {
  const f = phone(t);
  const read = f.store.worktreeSetupLog('mac/a');
  assert.equal(f.sent[0].method, 'worktrees.setupLog');
  assert.deepEqual(f.sent[0].params, { sessionId: 'a' });
  await Promise.all([assert.rejects(read), f.reply({ log: false })]);
});

test('retry sends once and waits for the computer even after the void reply', async t => {
  const f = phone(t);
  const card = f.show();
  await f.log('failed to install');
  assert.match(textOn(card), /failed to install/);
  const retry = f.button('Retry');
  retry.press();
  retry.press();
  assert.deepEqual(f.sent.map(r => r.method), ['worktrees.setupLog', 'worktrees.retrySetup']);
  assert.deepEqual(f.sent[1].params, { sessionId: 'a' });
  await f.reply();
  assert.match(textOn(card), /Couldn't prepare/);
  assert.equal(f.button('Retry'), undefined);
  f.push('setup');
  assert.match(textOn(card), /Preparing the worktree/);
  f.push('ready');
  assert.doesNotMatch(textOn(card), /Preparing|Retry|Skip/);
});

test('an explicit invalid_message is still a computer refusal', async t => {
  const f = phone(t);
  const card = f.show();
  await f.log('previous');
  f.press('Retry');
  await f.refuse('invalid_message');
  assert.match(textOn(card), /computer refused/);
});

test('pinning before a retry reply leaves it pending and a refusal visible', async t => {
  const f = phone(t);
  const card = f.show();
  await f.log('previous');
  f.press('Retry');
  f.pin();
  assert.match(textOn(card), /Waiting/);
  assert.equal(f.button('Retry'), undefined);
  assert.equal(f.sent.length, 2);
  await f.refuse('restricted');
  assert.match(textOn(card), /computer refused/);
  assert.ok(f.button('Retry'));
});

test('pinning preserves the output sheet, scroll position and skip confirmation', async t => {
  const f = phone(t);
  const scrolled = [];
  const card = f.show({
    ScrollState: { Idle: 0, Scroll: 1 },
    Scroller: class {
      isAtEnd() { return false; }
      scrollToIndex(index) { scrolled.push(index); }
    },
  });
  await f.log('previous');
  f.press('Show output');
  const list = all(card, 'List')[0];
  list.onDidScroll[0](-500, 1);
  f.press('Skip');
  const count = f.sent.length;
  f.pin();
  assert.equal(all(card, 'List').length, 1);
  assert.equal(f.sent.length, count);
  await f.log('previous');
  assert.equal(card.follow, false);
  assert.deepEqual(scrolled, []);
  f.dialog.secondaryButton.action();
  assert.equal(f.sent.at(-1).method, 'worktrees.skipSetup');
});

test('opening failed output reads it again even without a distinct failure event', async t => {
  const f = phone(t);
  const card = f.show({ Scroller: class { scrollToIndex() {} } });
  await f.log('previous');
  f.push('setup-failed');
  assert.match(textOn(card), /previous/);
  assert.equal(f.sent.length, 1);
  f.press('Show output');
  assert.equal(f.sent.length, 2);
  assert.equal(f.sent.at(-1).method, 'worktrees.setupLog');
  await f.log('other device output');
  assert.match(textOn(card), /other device output/);
});

for (const order of ['reply first', 'event first', 'same tick']) {
  test('only a failure after the retry reply starts a fresh read, ' + order, async t => {
    const f = phone(t);
    const card = f.show({ Scroller: class { scrollToIndex() {} } });
    await f.log('old error');
    f.press('Show output');
    await f.log('old error');
    f.press('Retry');
    const sent = f.sent.length;
    if (order === 'event first') {
      f.push('setup-failed');
      assert.match(textOn(card), /Waiting/);
      assert.equal(f.sent.length, sent);
    }
    const reply = f.reply();
    if (order !== 'same tick') await reply;
    f.push('setup-failed', 'b');
    assert.match(textOn(card), /Waiting/);
    assert.equal(f.sent.length, sent);
    f.push('setup-failed');
    assert.doesNotMatch(textOn(card), /Waiting|old error/);
    assert.equal(all(card, 'List').length, 1);
    assert.equal(f.sent.at(-1).method, 'worktrees.setupLog');
    assert.deepEqual(f.sent.at(-1).params, { sessionId: 'a' });
    await f.log('new output');
    await reply;
    t.mock.timers.tick(16000);
    assert.equal(f.sent.length, sent + 1);
    assert.match(textOn(card), /new output/);
    assert.doesNotMatch(textOn(card), /confirm|Waiting/);
    assert.ok(f.button('Retry'));
  });
}

test('an identical failure received before the reply does not confirm the retry later', async t => {
  const f = phone(t);
  const card = f.show();
  await f.log('previous');
  f.press('Retry');
  f.push('setup-failed');
  await f.reply();
  assert.match(textOn(card), /Waiting/);
  t.mock.timers.tick(15000);
  assert.equal(f.sent.at(-1).method, 'sessions.summary');
});

test('a skip reply does not turn a pin into a fresh failure', async t => {
  const f = phone(t);
  const card = f.show();
  await f.log('previous');
  f.press('Skip');
  f.dialog.secondaryButton.action();
  await f.reply();
  f.pin();
  assert.match(textOn(card), /Waiting/);
  assert.equal(f.sent.length, 2);
});

// src/agent-host/sessions.ts:3430-3439,3466-3467. summaryLookup returns { summary } or { summary: null }.
// closedView (12085) in sessions.snapshot does not include the worktree.
for (const result of ['ready', 'setup', 'setup-failed', 'late']) {
  test('a reply without an event checks state once: ' + result, async t => {
    const f = phone(t);
    const card = f.show();
    await f.log('previous');
    f.press('Retry');
    await f.reply();
    t.mock.timers.tick(15000);
    const check = f.sent.at(-1);
    assert.equal(check.method, 'sessions.summary');
    assert.deepEqual(check.params, { sessionId: 'a' });
    assert.match(textOn(card), /Waiting/);
    if (result === 'late') f.push('setup-failed', 'a', 'newer failure');
    await f.reply({ summary: summary(result === 'late' ? 'ready' : result) }, check);
    if (result === 'ready') assert.equal(textOn(card), '');
    else if (result === 'setup') {
      assert.match(textOn(card), /Preparing the worktree/);
      assert.equal(f.button('Retry'), undefined);
      await f.log('installing');
      assert.match(textOn(card), /installing/);
      card.aboutToDisappear();
    } else {
      assert.match(textOn(card), result === 'late' ? /newer failure/ : /initial failure/);
      assert.deepEqual(f.sent.at(-1).params, { sessionId: 'a' });
      await f.log('fresh output');
      assert.match(textOn(card), /fresh output/);
      assert.ok(f.button('Retry'));
    }
    t.mock.timers.tick(61000);
    assert.equal(f.sent.filter(r => r.method === 'sessions.summary').length, 1);
    assert.equal(f.sent.filter(r => r.method === 'worktrees.retrySetup').length, 1);
  });
}

for (const problem of ['timeout', 'missing', 'wrong id', 'connection changed', 'session changed']) {
  test('a summary check cannot confirm a retry after ' + problem, async t => {
    const f = phone(t);
    const card = f.show();
    await f.log('failed');
    f.press('Retry');
    await f.reply();
    t.mock.timers.tick(15000);
    const check = f.sent.at(-1);
    if (problem === 'timeout') {
      t.mock.timers.tick(14999);
      assert.match(textOn(card), /Waiting/);
      t.mock.timers.tick(1);
      await settle();
      assert.ok(f.cancelled.includes(check.id));
    }
    if (problem === 'connection changed') f.store.accountConnectionEpoch++;
    if (problem === 'session changed') f.store.activeSessionId = 'mac/b';
    await f.reply({ summary: problem === 'missing' ? null : summary('ready', problem === 'wrong id' ? 'b' : 'a') }, check);
    assert.equal(f.store.sessions[0].worktree.state, 'setup-failed');
    if (!problem.endsWith('changed')) {
      assert.match(textOn(card), /Couldn't confirm/);
      assert.ok(f.button('Retry'));
    }
    assert.equal(f.sent.filter(r => r.method === 'sessions.summary').length, 1);
  });
}

test('a second failure replaces the first even before the retry reply', async t => {
  const f = phone(t);
  const card = f.show();
  await f.log('old error');
  f.press('Retry');
  const retry = f.sent.at(-1);
  f.push('setup-failed', 'a', 'second error');
  assert.match(textOn(card), /second error/);
  await f.log('');
  await f.reply(undefined, retry);
  assert.doesNotMatch(textOn(card), /old error|confirm|Waiting/);
  assert.ok(f.button('Retry'));
});

test('another device can retry and fail again while the previous log is in flight', async t => {
  const f = phone(t);
  const card = f.show();
  await f.log('old');
  f.push('setup');
  assert.match(textOn(card), /Preparing/);
  const preparing = f.sent.at(-1);
  f.push('setup-failed', 'a', 'second failure');
  assert.match(textOn(card), /second failure/);
  await f.log('final error');
  await f.log('stale', preparing);
  assert.match(textOn(card), /final error/);
  assert.doesNotMatch(textOn(card), /old|stale/);
  assert.ok(f.button('Retry'));
});

test('skip requires confirmation for this failure and waits for the ready event', async t => {
  const f = phone(t);
  const card = f.show();
  await f.log('');
  f.press('Skip');
  assert.ok(f.dialog, 'Skip must ask for confirmation');
  assert.match(f.dialog.message, /queued messages may be sent immediately/i);
  assert.match(f.dialog.message, /first message.*no reply.*send it again/i);
  f.dialog.primaryButton.action();
  assert.equal(f.sent.length, 1);
  f.press('Skip');
  f.dialog.secondaryButton.action();
  f.dialog.secondaryButton.action();
  assert.deepEqual(f.sent.map(r => r.method), ['worktrees.setupLog', 'worktrees.skipSetup']);
  assert.deepEqual(f.sent[1].params, { sessionId: 'a' });
  f.push('ready');
  assert.doesNotMatch(textOn(card), /Couldn't prepare|Skip/);
  await f.refuse('restricted');
  assert.equal(textOn(card), '');
});

test('the Chinese skip dialog covers queued messages and an unanswered first message', async t => {
  const f = phone(t);
  f.show().lang = 'zh-CN';
  await f.log('');
  f.press('跳过');
  assert.match(f.dialog.message, /排队.*可能.*立即发出/);
  assert.match(f.dialog.message, /第一条消息.*没有回应.*再发一次/);
});

for (const reason of ['offline', 'timeout', 'refused', 'no state change']) {
  test('no optimistic retry and controls recover after ' + reason, async t => {
    const f = phone(t);
    const card = f.show();
    await f.log('');
    f.store.failSend = reason === 'offline';
    f.press('Retry');
    if (reason === 'refused') await f.refuse('restricted');
    if (reason === 'no state change') {
      await f.reply();
      t.mock.timers.tick(15000);
      assert.equal(f.sent.at(-1).method, 'sessions.summary');
      await f.refuse('busy');
    }
    t.mock.timers.tick(61000);
    await settle();
    if (reason === 'timeout') assert.deepEqual(f.cancelled, [f.sent[1].id]);
    assert.match(textOn(card), /Couldn't prepare/);
    assert.match(textOn(card), reason === 'refused' ? /computer refused/ : /Couldn't confirm/);
    assert.ok(f.button('Retry'));
    assert.equal(f.sent.length, reason === 'no state change' ? 3 : 2);
  });
}

test('late output and a pending skip confirmation cannot follow a session switch', async t => {
  const f = phone(t);
  const card = f.show();
  await f.log('first session');
  f.press('Skip');
  const confirm = f.dialog.secondaryButton.action;
  f.push('setup');
  textOn(card);
  const late = f.sent.at(-1);
  f.push('setup-failed', 'b');
  card.sessionId = f.store.activeSessionId = f.store.readySession = 'mac/b';
  f.store.syncSelection();
  textOn(card);
  await f.log('new session');
  await f.log('late answer', late);
  confirm();
  assert.match(textOn(card), /new session/);
  assert.doesNotMatch(textOn(card), /first session|late answer/);
  assert.deepEqual(f.sent.map(r => r.params.sessionId), ['a', 'a', 'b']);
  card.aboutToDisappear();
  f.show();
  assert.deepEqual(f.sent.at(-1).params, { sessionId: 'b' });
  assert.equal(f.sent.length, 4);
});

test('older computers show the failure tail without any unsupported buttons', async t => {
  const f = phone(t);
  const card = f.show();
  assert.equal(controls(card).length, 0);
  await f.refuse('unknown_method');
  card.lang = 'zh-CN';
  assert.match(textOn(card), /工作树.*失败/);
  assert.match(textOn(card), /initial failure/);
  assert.equal(controls(card).length, 0);
  t.mock.timers.tick(6000);
  assert.equal(f.sent.length, 1);
});

test('reconnecting rechecks support without resending an unconfirmed skip', async t => {
  const f = phone(t);
  const card = f.show();
  await f.log('');
  f.press('Skip');
  f.dialog.secondaryButton.action();
  const skip = f.sent.at(-1);
  f.store.hosts = [{ id: 'mac', signal: 'reconnecting' }];
  assert.match(textOn(card), /Couldn't confirm/);
  assert.equal(controls(card).length, 0);
  f.store.hosts = [{ id: 'mac', signal: 'connected' }];
  textOn(card);
  await f.log('still failed');
  await f.reply(undefined, skip);
  assert.match(textOn(card), /still failed/);
  assert.ok(f.button('Retry'));
  assert.deepEqual(f.sent.map(r => r.method), ['worktrees.setupLog', 'worktrees.skipSetup', 'worktrees.setupLog']);
});

test('a failed log read can be retried without running setup, external worktrees stay read only', async t => {
  const f = phone(t, 'creating');
  const card = f.show();
  assert.match(textOn(card), /Creating/);
  assert.equal(f.sent.length, 0);
  f.push('setup-failed', 'a', '', { externalWorktree: true,
    failure: { stage: 'setup', exitCode: null, message: 'timeout', timedOut: true, minutes: 5 } });
  assert.match(textOn(card), /timed out/);
  await f.refuse('busy');
  f.press('Reload output');
  await f.log('');
  assert.equal(f.button('Retry'), undefined);
  f.press('Show output');
  assert.doesNotMatch(textOn(card), /No output yet/);
  await f.log('');
  assert.match(textOn(card), /No output yet/);
  assert.doesNotMatch(textOn(card), /Preparing/);
  assert.deepEqual(f.sent.map(r => r.method), ['worktrees.setupLog', 'worktrees.setupLog', 'worktrees.setupLog']);
});

test('a copy failure shows its own detail instead of the previous command log', async t => {
  const f = phone(t);
  f.push('setup-failed', 'a', '', { failure: { stage: 'copy', exitCode: null, message: 'missing local file' } });
  const card = f.show();
  await f.log('previous command failed');
  assert.match(textOn(card), /missing local file/);
  assert.doesNotMatch(textOn(card), /previous command/);
  assert.ok(f.button('Retry'));
});

test('a stale dialog cannot skip a newer failure before the next render', async t => {
  const f = phone(t);
  f.show();
  await f.log('failed');
  f.press('Skip');
  f.push('setup-failed', 'a', 'new failure');
  f.dialog.secondaryButton.action();
  assert.equal(f.sent.some(r => r.method === 'worktrees.skipSetup'), false);
});

async function poll(t, f, log) {
  t.mock.timers.tick(2000);
  const start = f.sent.at(-1).params.from ?? 0;
  await f.reply({ log: log.slice(start), start, end: log.length });
}

test('the log cleared after copying does not extend the previous command', async t => {
  const f = phone(t, 'setup');
  const card = f.show();
  await f.log('OLD ERROR');
  await poll(t, f, 'NEW START and still running');
  assert.match(textOn(card), /NEW START and still running/);
  assert.doesNotMatch(textOn(card), /OLD ERROR/);
});

test('a new first line replaces the old one even with 128 identical trailing lines', async t => {
  const f = phone(t, 'setup');
  const card = f.show({ LazyForEach: (data, draw) => draw(data.getData(0), 0) });
  const tail = 'x\n'.repeat(128);
  await f.log('OLD ERROR\n' + tail);
  await poll(t, f, 'NEW START\n' + tail);
  f.press('Show output');
  assert.doesNotMatch(textOn(card), /OLD ERROR/);
  assert.match(textOn(card), /NEW START/);
  assert.deepEqual(f.sent.map(r => r.params), [{ sessionId: 'a' }, { sessionId: 'a' }]);
});

test('late poll output cannot overwrite a new failure', async t => {
  const f = phone(t, 'setup');
  const card = f.show();
  await f.log('initial');
  t.mock.timers.tick(2000);
  const late = f.sent[1];
  assert.ok(late);
  f.push('setup-failed');
  textOn(card);
  await f.log('failed again');
  await f.log('stale', late);
  assert.match(textOn(card), /failed again/);
  assert.doesNotMatch(textOn(card), /stale/);
});

function readingAboveEnd(f) {
  const scrolled = [];
  const card = f.show({
    ScrollState: { Idle: 0, Scroll: 1 },
    Scroller: class {
      isAtEnd() { return false; }
      scrollToIndex(index) { scrolled.push(index); }
    },
  });
  const reloads = [];
  card.output.registerDataChangeListener({ onDataReloaded: () => reloads.push(card.output.totalCount()) });
  return { card, scrolled, reloads };
}

test('a failure keeps all 6000 rows and the reading position through an unchanged final read', async t => {
  const f = phone(t, 'setup');
  const { card, scrolled, reloads } = readingAboveEnd(f);
  const log = Array.from({ length: 6000 }, (_, i) => 'line ' + i).join('\n');
  await f.log(log);
  f.press('Show output');
  all(card, 'List')[0].onDidScroll[0](-500, 1);
  f.push('setup-failed');
  const waiting = textOn(card);
  await f.log(log);
  assert.deepEqual({ reloads: reloads.slice(), scrolled, follow: card.follow }, { reloads: [6000], scrolled: [], follow: false });
  assert.doesNotMatch(waiting, /No output yet/);
  assert.equal(all(card, 'List').length, 1);
});

for (const next of ['setup', 'setup-failed']) {
  test('a new run retains old rows until replacement and resumes following: ' + next, async t => {
    const f = phone(t);
    const { card, scrolled, reloads } = readingAboveEnd(f);
    await f.log('OLD ERROR');
    f.press('Show output');
    await f.log('OLD ERROR');
    all(card, 'List')[0].onDidScroll[0](-500, 1);
    f.press('Retry');
    await f.reply();
    f.push(next);
    assert.doesNotMatch(textOn(card), /No output yet/);
    assert.equal(card.output.getData(0), 'OLD ERROR');
    await f.log('NEW START\nnext line');
    assert.deepEqual(reloads, [1, 2]);
    assert.equal(card.output.getData(0), 'NEW START');
    assert.deepEqual(scrolled, [1]);
  });
}

for (const late of ['output', 'error']) {
  test('reopening output ignores an older read returning ' + late, async t => {
    const f = phone(t);
    const card = f.show({ Scroller: class { scrollToIndex() {} } });
    await f.log('initial');
    f.press('Show output');
    const first = f.sent.at(-1);
    f.press('Done');
    f.press('Show output');
    assert.notEqual(f.sent.at(-1).id, first.id);
    await f.log('NEW START');
    assert.match(textOn(card), /NEW START/);
    if (late === 'error') await f.refuse('busy', first);
    else await f.log('OLD ERROR', first);
    assert.match(textOn(card), /NEW START/);
    assert.doesNotMatch(textOn(card), /OLD ERROR|Couldn't load/);
    assert.ok(f.button('Retry'));
    assert.ok(f.button('Skip'));
  });
}

test('only the newest setup read schedules the next poll', async t => {
  const f = phone(t, 'setup');
  const card = f.show();
  const first = f.sent[0];
  void card.read();
  await f.log('current');
  await f.log('old', first);
  t.mock.timers.tick(2000);
  assert.equal(f.sent.length, 3);
  assert.match(textOn(card), /current/);
});

test('scrolling up within a wrapped last row pauses following until the actual end', async t => {
  const f = phone(t, 'setup');
  let atEnd = true;
  const scrolled = [];
  const card = f.show({
    ScrollState: { Idle: 0, Scroll: 1 },
    Scroller: class {
      isAtEnd() { return atEnd; }
      scrollToIndex(index) { scrolled.push(index); }
    },
  });
  const line = 'output'.repeat(2000);
  await f.log(line);
  f.press('Show output');
  function scroll(offset, end) {
    const list = all(card, 'List')[0];
    atEnd = end;
    // The only row remains visible even several screens above the end.
    list.onScrollIndex?.[0](0, 0);
    list.onDidScroll?.[0](offset, 1);
  }
  scroll(-400, false);
  await poll(t, f, line + ' more');
  assert.deepEqual(scrolled, []);
  scroll(100, false);
  await poll(t, f, line + ' more output');
  assert.deepEqual(scrolled, []);
  scroll(300, true);
  await poll(t, f, line + ' more output\nlast');
  assert.deepEqual(scrolled, [1]);
});

test('only visible rows of a long log are built when the computer returns the whole log', async t => {
  const f = phone(t, 'setup');
  const drawn = [];
  let start = 0;
  const scrolled = [];
  const card = f.show({ Scroller: class { scrollToIndex(index) { scrolled.push(index); } }, LazyForEach: (data, draw) => {
    for (let i = start; i < Math.min(start + 12, data.totalCount()); i++) {
      drawn.push(data.getData(i));
      draw(data.getData(i), i);
    }
  } });
  const log = Array.from({ length: 6000 }, (_, i) => 'line ' + i).join('\n') + '\n';
  await f.log(log);
  f.press('Show output');
  assert.equal(all(card, 'ListItem').length, 12);
  assert.deepEqual(drawn, Array.from({ length: 12 }, (_, i) => 'line ' + i));
  start = 5989;
  t.mock.timers.tick(2000);
  assert.deepEqual(f.sent[1].params, { sessionId: 'a' });
  await f.log(log + 'last');
  assert.deepEqual(scrolled, [6000]);
  assert.match(textOn(card), /line 5989.*line 5999 last/);
  t.mock.timers.tick(2000);
  await f.log('replacement');
  start = 0;
  assert.match(textOn(card), /replacement/);
  assert.doesNotMatch(textOn(card), /line 0/);
  card.aboutToDisappear();
  t.mock.timers.tick(6000);
  assert.equal(f.sent.length, 3);
});

test('a retry still scrolls to the bottom when the first read fails and a later read returns identical output', async t => {
  const f = phone(t);
  const { card, scrolled } = readingAboveEnd(f);
  await f.log('line 1\nline 2');
  f.press('Show output');
  await f.log('line 1\nline 2');
  all(card, 'List')[0].onDidScroll[0](-500, 1);
  f.press('Retry');
  await f.reply();
  f.push('setup');
  textOn(card);
  await f.refuse('busy');
  assert.deepEqual(scrolled, []);
  f.press('Reload output');
  await f.log('line 1\nline 2');
  assert.deepEqual(scrolled, [1]);
});

test('a retry still scrolls to the bottom when setup-failed supersedes the first read with identical output', async t => {
  const f = phone(t);
  const { card, scrolled } = readingAboveEnd(f);
  await f.log('line 1\nline 2');
  f.press('Show output');
  await f.log('line 1\nline 2');
  all(card, 'List')[0].onDidScroll[0](-500, 1);
  f.press('Retry');
  await f.reply();
  f.push('setup');
  textOn(card);
  const first = f.sent.at(-1);
  f.push('setup-failed');
  textOn(card);
  await f.log('line 1\nline 2');
  await f.log('line 1\nline 2', first);
  assert.deepEqual(scrolled, [1]);
});

test('scrolling up before the new run output arrives still cancels auto-scroll to the bottom', async t => {
  const f = phone(t);
  const { card, scrolled } = readingAboveEnd(f);
  await f.log('line 1\nline 2');
  f.press('Show output');
  await f.log('line 1\nline 2');
  all(card, 'List')[0].onDidScroll[0](-500, 1);
  f.press('Retry');
  await f.reply();
  f.push('setup');
  textOn(card);
  all(card, 'List')[0].onDidScroll[0](-200, 1);
  await f.log('line 1\nline 2');
  assert.deepEqual(scrolled, []);
  assert.equal(card.follow, false);
});
