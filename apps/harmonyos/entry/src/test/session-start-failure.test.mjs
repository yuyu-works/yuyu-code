import test from 'node:test';
import assert from 'node:assert/strict';
import * as kit from '@yuyu/kit';
import { LiveSessions } from '../main/ets/state/LiveSessions.ts';
import { openApp } from './app-store.mjs';
import { all, load, open, controls, textOn, textNodes } from '../../../yuyu_kit/src/test/ets-page.mjs';
import * as recoveryText from '../main/ets/yuyu/YuyuSessionRecoveryText.ts';
import { localizeTurnFailedTitle } from '../main/ets/yuyu/YuyuServerCopy.ts';

function noticeCard(overrides = {}) {
  const parts = {
    ...kit,
    ...recoveryText,
    localizeTurnFailedTitle,
    MONO_FONT_FAMILY: 'mono',
    scaledFont: size => size,
    pasteboard: {
      MIMETYPE_TEXT_PLAIN: 'text/plain',
      createData: (_mime, text) => ({ text }),
      getSystemPasteboard: () => ({ setData: async () => {} }),
    },
    ...overrides,
  };
  return load('components/NoticeCard.ets', parts).NoticeCard;
}

test('resolveSessionStartFailure covers regular failed, canStartOver, auth_required, bot_work, subagent, offline, archived, unreadable, removed agent, and fallback message', () => {
  assert.equal(typeof kit.resolveSessionStartFailure, 'function');

  const base = {
    status: 'failed',
    origin: 'user',
    isBotWork: false,
    error: { message: 'Context window exceeded', detail: 'stack trace line 1' },
    isOnline: true,
    isArchived: false,
    worktreeUnreadable: false,
    agentRemoved: false,
  };

  // Regular failed session without canStartOver (e.g. old host 0.2.14 / 0.2.17)
  assert.deepEqual(kit.resolveSessionStartFailure(base), {
    kind: 'failed',
    message: 'Context window exceeded',
    usesFallbackMessage: false,
    detail: 'stack trace line 1',
    showRetry: true,
    showStartOver: false,
  });

  // Regular failed session with canStartOver
  assert.deepEqual(kit.resolveSessionStartFailure({
    ...base,
    error: { message: 'Folder moved', detail: 'ENOENT', canStartOver: true },
  }), {
    kind: 'failed',
    message: 'Folder moved',
    usesFallbackMessage: false,
    detail: 'ENOENT',
    showRetry: true,
    showStartOver: true,
  });

  // Missing or blank message uses fallback
  assert.deepEqual(kit.resolveSessionStartFailure({
    ...base,
    error: { message: '   ' },
  }), {
    kind: 'failed',
    message: '',
    usesFallbackMessage: true,
    detail: undefined,
    showRetry: true,
    showStartOver: false,
  });
  assert.deepEqual(kit.resolveSessionStartFailure({
    ...base,
    error: undefined,
  }), {
    kind: 'failed',
    message: '',
    usesFallbackMessage: true,
    detail: undefined,
    showRetry: true,
    showStartOver: false,
  });

  // auth_required does not render the failed card
  assert.deepEqual(kit.resolveSessionStartFailure({ ...base, status: 'auth_required' }), {
    kind: 'auth_required',
  });

  // Bot work and subagent never duplicate
  assert.deepEqual(kit.resolveSessionStartFailure({ ...base, origin: 'bot_work', isBotWork: true }), { kind: 'none' });
  assert.deepEqual(kit.resolveSessionStartFailure({ ...base, isBotWork: true }), { kind: 'none' });
  assert.deepEqual(kit.resolveSessionStartFailure({ ...base, origin: 'subagent' }), { kind: 'none' });

  // Non-failed states return none
  for (const status of ['starting', 'ready', 'running', 'awaiting_permission', 'closed']) {
    assert.deepEqual(kit.resolveSessionStartFailure({ ...base, status }), { kind: 'none' });
  }

  // Offline, archived, unreadable worktree, removed agent keep the card visible without buttons
  for (const override of [
    { isOnline: false },
    { isArchived: true },
    { worktreeUnreadable: true },
    { agentRemoved: true },
  ]) {
    const res = kit.resolveSessionStartFailure({
      ...base,
      error: { message: 'Start failed', canStartOver: true },
      ...override,
    });
    assert.equal(res.kind, 'failed');
    assert.equal(res.showRetry, false);
    assert.equal(res.showStartOver, false);
  }
});

test('LiveSessions parses session.error detail and canStartOver (absent on older hosts) and clears card when status recovers', () => {
  const wire = new LiveSessions('h1', 'Mac');
  wire.identify('Mac', 'dev-harmony', false);
  const [watch1, open1] = wire.openSession('s1');
  wire.receive({ type: 'response', id: watch1.id, ok: true, result: null });
  const failedUpdate = wire.receive({
    type: 'response',
    id: open1.id,
    ok: true,
    result: {
      seq: 1,
      session: {
        id: 's1',
        title: 'Failed start',
        agentId: 'codex',
        projectPath: '/work/app',
        status: 'failed',
        origin: 'user',
        queue: [],
        queuePaused: false,
        config: [],
        error: { message: 'Folder moved', detail: 'stderr output', canStartOver: true },
      },
      entries: [],
    },
  });
  assert.equal(failedUpdate.thread.status, 'failed');
  assert.equal(failedUpdate.thread.entries.length, 0);
  assert.deepEqual(failedUpdate.thread.sessionError, {
    message: 'Folder moved',
    detail: 'stderr output',
    canStartOver: true,
  });

  // Older host (0.2.14 / 0.2.17) omits canStartOver
  const [watch2, open2] = wire.openSession('s2');
  wire.receive({ type: 'response', id: watch2.id, ok: true, result: null });
  const oldUpdate = wire.receive({
    type: 'response',
    id: open2.id,
    ok: true,
    result: {
      seq: 1,
      session: {
        id: 's2',
        title: 'Old host failed',
        agentId: 'codex',
        projectPath: '/work/app',
        status: 'failed',
        origin: 'user',
        queue: [],
        queuePaused: false,
        config: [],
        error: { message: 'Program not installed' },
      },
      entries: [],
    },
  });
  assert.deepEqual(oldUpdate.thread.sessionError, {
    message: 'Program not installed',
    detail: undefined,
    canStartOver: undefined,
  });

  // Retry succeeds -> session.update transitions status to ready and clears error
  const recovered = wire.receive({
    type: 'event',
    event: {
      type: 'session.patches',
      batch: {
        sessionId: 's1',
        seq: 2,
        patches: [{ op: 'session.update', changes: { status: 'ready', error: null } }],
      },
    },
  });
  assert.equal(recovered.thread.status, 'ready');
  assert.equal(recovered.thread.sessionError, undefined);
  assert.equal(recovered.thread.entries.length, 0);
});

test('LiveSessions.retrySession and AppStore.retrySessionTurn send sessions.retry with startOver: true', async () => {
  const wire = new LiveSessions('h1', 'Mac');
  const req = wire.retrySession('s1', undefined, undefined, true);
  assert.equal(req.method, 'sessions.retry');
  assert.deepEqual(req.params, { sessionId: 's1', startOver: true });

  const { store, calls } = openApp();
  const current = store.qualifySession('h1', {
    id: 's1', hostId: 'h1', title: 'Test', agentId: 'codex', agentName: 'Codex', projectPath: '/p',
    status: 'failed', origin: 'user', updatedAt: Date.now(), supportsTargetedRetry: true,
  });
  store.sessions = [current];
  store.activeSessionId = store.readySession = current.id;
  store.activeSummary = current;
  store.activeThread = {
    sessionId: current.id, entries: [], queuedMessages: [], status: 'failed', origin: 'user',
    sessionError: { message: 'Folder moved', canStartOver: true },
  };
  const ok = await store.retrySessionTurn(current.id, undefined, undefined, true);
  assert.equal(ok, true);
  assert.deepEqual(calls.map(c => ({ method: c.method, params: c.params })), [
    { method: 'sessions.retry', params: { sessionId: 's1', startOver: true } },
  ]);
});

test('NoticeCard renders expandable detail, Retry, and Continue in a new conversation actions', () => {
  const Card = noticeCard();
  let retries = 0;
  let startOvers = 0;
  const view = open(Card, {
    entry: {
      id: 'session-start-failed-h1/s1',
      kind: 'notice',
      createdAt: 1,
      severity: 'error',
      noticeTitle: 'Codex 已停止',
      noticeDescription: 'Codex 无法继续此会话。',
      text: 'Codex 已停止',
    },
    actions: { primaryAction: 'retry', showUsageAction: false, showCopyDetails: false, allowAgentSwitch: false },
    detailText: 'raw stderr line',
    showStartOver: true,
    palette: {},
    lang: 'zh-CN',
    onRetry: () => { retries++; },
    onStartOver: () => { startOvers++; },
  });
  const initial = textOn(view);
  assert.match(initial, /Codex 已停止/);
  assert.match(initial, /Codex 无法继续此会话。/);
  assert.match(initial, /重试/);
  assert.match(initial, /用新对话继续/);
  assert.match(initial, /详情/);
  assert.doesNotMatch(initial, /raw stderr line/);

  controls(view).find(c => c.label.includes('详情')).press();
  const expanded = textOn(view);
  assert.match(expanded, /raw stderr line/);
  assert.match(expanded, /收起详情/);

  controls(view).find(c => c.label.includes('重试')).press();
  controls(view).find(c => c.label.includes('用新对话继续')).press();
  assert.equal(retries, 1);
  assert.equal(startOvers, 1);
});

test('SessionDetailPage.handleStartOverNotice blocks double taps while in flight', async () => {
  const { SessionDetailPage } = load('pages/SessionDetailPage.ets', {});
  const page = Object.create(SessionDetailPage.struct.prototype);
  const sent = [];
  const pending = Promise.withResolvers();
  page.sessionId = 'h1/s1';
  page.noticeActionBusy = false;
  page.startOverBusy = false;
  page.store = {
    retrySessionTurn: (...args) => { sent.push(args); return pending.promise; },
  };
  const one = page.handleStartOverNotice();
  const two = page.handleStartOverNotice();
  assert.equal(page.noticeActionBusy, true);
  assert.equal(page.startOverBusy, true);
  pending.resolve(true);
  await Promise.all([one, two]);
  assert.deepEqual(sent, [['h1/s1', undefined, undefined, true]]);
  assert.equal(page.noticeActionBusy, false);
  assert.equal(page.startOverBusy, false);
});

test('copy and MCP actions keep separate targets at both ends of a wrapped notice row', () => {
  const Card = noticeCard({ scaledFont: (size, step) => step === 6 ? size * 1.32 : size });
  for (const lang of ['zh-CN', 'en']) {
    for (const textSizeIndex of [2, 6]) {
      const calls = [];
      const view = open(Card, {
        entry: { id: 'n', kind: 'notice', text: 'Service', severity: 'error', mcpServer: { id: 'search' } },
        actions: { primaryAction: 'none', showCopyDetails: true },
        lang, textSizeIndex, palette: {},
        copyDetails: () => calls.push('copy'),
        onOpenMcpServer: id => calls.push(id),
      });
      const buttons = all(view, 'Button');
      assert.equal(buttons.length, 2);
      const labels = textNodes(view).slice(-2);
      let right = 0;
      let bottom = 0;
      let top = 0;
      for (const [index, button] of buttons.entries()) {
        const padding = button.padding[0];
        const margin = button.margin[0];
        const height = button.constraintSize[0].minHeight;
        assert.ok(height >= 48);
        assert.ok(margin.right > 0 && margin.top > 0);
        const label = labels[index];
        assert.equal(label.set.maxLines, undefined);
        const width = padding.left + padding.right + 18 + label.text.length * label.set.fontSize[0];
        if (right + width + margin.right > 320) {
          top = bottom + margin.top;
          right = 0;
        }
        assert.ok(right > 0 || bottom === 0 || top > bottom);
        right += width + margin.right;
        bottom = top + height;
        button.onClick[0]();
      }
      assert.deepEqual(calls, ['copy', 'search']);
    }
  }
});
