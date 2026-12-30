import assert from 'node:assert/strict';
import test from 'node:test';

import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { all, controls, load, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { openApp } from './app-store.mjs';
import { HostCallError } from '../main/ets/state/HostSessions.ts';
import { LiveSessions } from '../main/ets/state/LiveSessions.ts';
import * as requestProtocol from '../main/ets/state/RequestProtocol.ts';
import { usageLimitsResetTime, usageLimitsText } from '../main/ets/state/UsageLimitsFormat.ts';
import { usageLimitsForAgent } from '../main/ets/state/UsageLimitsModel.ts';
import * as recoveryText from '../main/ets/yuyu/YuyuSessionRecoveryText.ts';

const PALETTE = new Proxy({}, { get: (_, prop) => String(prop) });

function loadSessionSheets(toasts = []) {
  const sessionStringsMod = load('theme/SessionStrings.ets');
  return load('components/SessionSheets.ets', {
    ...kit,
    ...requestProtocol,
    ...sessionStringsMod,
    ...recoveryText,
    usageLimitsForAgent,
    usageLimitsResetTime,
    usageLimitsText,
    formatRequestBytes: (n) => `${n} B`,
    scaledFont: (n) => n,
    MONO_FONT_FAMILY: 'monospace',
    BOTTOM_INSET_KEY: 'bottomInset',
    showAppToast: (...args) => toasts.push(args),
  });
}

function attachHost(app, hostId, name, handler) {
  const { store } = app;
  store.hosts = store.hosts.filter((h) => h.id !== hostId).concat([
    { id: hostId, name, connection: 'direct', signal: 'connected' },
  ]);
  store.connections.set(hostId, { carriesBytes: true, personalAgentSupported: true });
  store.clients.set(hostId, {
    wire: new LiveSessions(hostId, name),
    async call(req) {
      app.calls.push({ hostId, method: req.method, params: req.params });
      if (req.method === 'attachments.remove') app.removed.push({ hostId, id: req.params.id });
      if (handler) {
        const res = await handler(req);
        if (res !== undefined) return res;
      }
      if (req.method === 'sessions.create') {
        return { summary: { id: `created-${hostId}`, hostId } };
      }
      if (req.method === 'sessions.delegate') {
        return { result: { id: `delegated-${hostId}` } };
      }
      if (req.method === 'sessions.recordRemoteDelegation') {
        return { result: { ok: true } };
      }
      return app.answers[req.method] ?? {};
    },
  });
}

function makeDelegateHarness(options = {}) {
  const disk = new Map();
  const app = openApp(disk);
  const { store } = app;
  app.removed = [];

  attachHost(app, 'h1', 'Origin Mac', options.onH1);
  if (options.includeH2 !== false) {
    attachHost(app, 'h2', 'Build Linux', options.onH2);
  }

  store.sessions = [
    {
      id: 'h1/s1',
      hostId: 'h1',
      title: 'Origin',
      projectPath: '/work/app',
      projectName: 'app',
      createdAt: 1,
      updatedAt: 1,
      status: 'idle',
      agentId: 'claude',
      agentName: 'Claude',
    },
  ];
  store.hostProjectsByHost = {
    h1: [
      { name: 'app', path: '/work/app' },
      { name: 'other', path: '/work/other' },
    ],
    h2: [
      { name: 'app', path: '/remote/app' },
      { name: 'tools', path: '/remote/tools' },
    ],
  };
  store.hostAgentsByHost = {
    h1: [
      { id: 'claude', name: 'Claude' },
      { id: 'codex', name: 'Codex' },
    ],
    h2: [
      { id: 'codex', name: 'Codex' },
      { id: 'claude', name: 'Claude' },
    ],
  };

  return { app, store, disk };
}

async function flush() {
  for (let i = 0; i < 6; i++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

function pressControl(page, label) {
  const found = controls(page).find((c) => c.label.includes(label));
  assert.ok(found, `expected control containing "${label}", found: ${controls(page).map((c) => c.label).join(' | ')}`);
  found.press();
}

test('#2432: cross-host delegate with separate Git worktree sends base HEAD', async () => {
  const { app, store } = makeDelegateHarness();
  const { SessionDelegateSheet } = loadSessionSheets();
  const delegated = [];
  let dismissed = 0;

  const page = open(SessionDelegateSheet, {
    store,
    originHostId: 'h1',
    originFullSessionId: 'h1/s1',
    summary: { id: 'h1/s1', hostId: 'h1', title: 'Fix bug', projectPath: '/work/app', projectName: 'app' },
    thread: { sessionId: 's1', entries: [{ kind: 'user', text: 'Investigate handoff bug' }], queuedMessages: [] },
    palette: PALETTE,
    lang: 'en',
    textSizeIndex: 2,
    onDelegated: (id) => delegated.push(id),
    onDismiss: () => { dismissed++; },
  });

  const toggles = all(page, 'Toggle');
  assert.equal(toggles.length, 1, 'worktree toggle should be shown on target host');
  toggles[0].onChange[0](true);

  pressControl(page, 'Continue there');
  await flush();

  const creates = app.calls.filter((c) => c.method === 'sessions.create');
  assert.equal(creates.length, 1);
  assert.equal(creates[0].hostId, 'h2');
  assert.equal(creates[0].params.projectPath, '/remote/app');
  assert.deepEqual(creates[0].params.worktree, { base: 'HEAD' });
  assert.equal(app.calls.filter((c) => c.method === 'sessions.delegate').length, 0);
  assert.deepEqual(delegated, ['h2/created-h2']);
  assert.equal(dismissed, 1);
});

test('#2432: same-host delegate honors project switch and worktree toggle instead of silently calling sessions.delegate', async () => {
  const delegateAgentsReply = (req) => {
    if (req.method === 'sessions.delegateAgents') {
      return {
        result: {
          canDelegate: true,
          agents: [
            { id: 'claude', name: 'Claude', isCurrent: true },
            { id: 'codex', name: 'Codex', isCurrent: false },
          ],
        },
      };
    }
    return undefined;
  };

  const summary = { id: 'h1/s1', hostId: 'h1', title: 'Origin', projectPath: '/work/app', projectName: 'app' };
  const thread = { sessionId: 's1', entries: [{ kind: 'user', text: 'Continue work' }], queuedMessages: [] };

  // 1. Default same host, same project, no worktree -> sessions.delegate
  {
    const { app, store } = makeDelegateHarness({ includeH2: false, onH1: delegateAgentsReply });
    const { SessionDelegateSheet } = loadSessionSheets();
    const delegated = [];
    const page = open(SessionDelegateSheet, {
      store,
      originHostId: 'h1',
      originFullSessionId: 'h1/s1',
      summary,
      thread,
      palette: PALETTE,
      lang: 'en',
      textSizeIndex: 2,
      onDelegated: (id) => delegated.push(id),
      onDismiss: () => {},
    });
    await flush();

    pressControl(page, 'Continue there');
    await flush();

    assert.equal(app.calls.filter((c) => c.method === 'sessions.delegate').length, 1);
    assert.equal(app.calls.filter((c) => c.method === 'sessions.create').length, 0);
    assert.equal(app.calls.filter((c) => c.method === 'sessions.recordRemoteDelegation').length, 0);
    assert.deepEqual(delegated, ['h1/delegated-h1']);
  }

  // 2. Same host, user picks another project -> sessions.create with the chosen projectPath
  {
    const { app, store } = makeDelegateHarness({ includeH2: false, onH1: delegateAgentsReply });
    const { SessionDelegateSheet } = loadSessionSheets();
    const delegated = [];
    const page = open(SessionDelegateSheet, {
      store,
      originHostId: 'h1',
      originFullSessionId: 'h1/s1',
      summary,
      thread,
      palette: PALETTE,
      lang: 'en',
      textSizeIndex: 2,
      onDelegated: (id) => delegated.push(id),
      onDismiss: () => {},
    });
    await flush();

    pressControl(page, 'other');
    pressControl(page, 'Continue there');
    await flush();

    assert.equal(app.calls.filter((c) => c.method === 'sessions.delegate').length, 0);
    const creates = app.calls.filter((c) => c.method === 'sessions.create');
    assert.equal(creates.length, 1);
    assert.equal(creates[0].hostId, 'h1');
    assert.equal(creates[0].params.projectPath, '/work/other');
    assert.equal(creates[0].params.worktree, undefined);
    const records = app.calls.filter((c) => c.method === 'sessions.recordRemoteDelegation');
    assert.equal(records.length, 1);
    assert.equal(records[0].hostId, 'h1');
    assert.equal(records[0].params.sessionId, 's1');
    assert.equal(records[0].params.targetHostId, 'h1');
    assert.equal(records[0].params.targetSessionId, 'created-h1');
    assert.equal(records[0].params.targetProjectPath, '/work/other');
    assert.deepEqual(delegated, ['h1/created-h1']);
  }

  // 3. Same host, user keeps project and enables separate Git worktree -> sessions.create with { base: 'HEAD' }
  {
    const { app, store } = makeDelegateHarness({ includeH2: false, onH1: delegateAgentsReply });
    const { SessionDelegateSheet } = loadSessionSheets();
    const delegated = [];
    const page = open(SessionDelegateSheet, {
      store,
      originHostId: 'h1',
      originFullSessionId: 'h1/s1',
      summary,
      thread,
      palette: PALETTE,
      lang: 'en',
      textSizeIndex: 2,
      onDelegated: (id) => delegated.push(id),
      onDismiss: () => {},
    });
    await flush();

    const toggles = all(page, 'Toggle');
    assert.equal(toggles.length, 1, 'worktree toggle should be available on same host when a project is selected');
    toggles[0].onChange[0](true);

    pressControl(page, 'Continue there');
    await flush();

    assert.equal(app.calls.filter((c) => c.method === 'sessions.delegate').length, 0);
    const creates = app.calls.filter((c) => c.method === 'sessions.create');
    assert.equal(creates.length, 1);
    assert.equal(creates[0].hostId, 'h1');
    assert.equal(creates[0].params.projectPath, '/work/app');
    assert.deepEqual(creates[0].params.worktree, { base: 'HEAD' });
    const records = app.calls.filter((c) => c.method === 'sessions.recordRemoteDelegation');
    assert.equal(records.length, 1);
    assert.equal(records[0].hostId, 'h1');
    assert.equal(records[0].params.sessionId, 's1');
    assert.equal(records[0].params.targetHostId, 'h1');
    assert.equal(records[0].params.targetSessionId, 'created-h1');
    assert.equal(records[0].params.targetProjectPath, '/work/app');
    assert.deepEqual(delegated, ['h1/created-h1']);
  }
});

test('#2432: cross-host delegate preserves new-session draft text and attachments on both origin and target hosts', async () => {
  const { SessionDelegateSheet } = loadSessionSheets();
  const summary = { id: 'h1/s1', hostId: 'h1', title: 'Origin', projectPath: '/work/app', projectName: 'app' };
  const thread = { sessionId: 's1', entries: [{ kind: 'user', text: 'Hand off task' }], queuedMessages: [] };

  // Case A: new-session draft has text + attachment on h1 (different from target h2).
  {
    const { app, store, disk } = makeDelegateHarness();
    const draftId = store.newSessionDraftId;
    const attH1 = { id: 'att-h1', name: 'shot.png', type: 'image/png' };
    store.setDraft(draftId, 'Unsent new-session text');
    const box = store.attachmentBox(draftId, 'h1');
    box.putBack([{ key: 'k-h1', name: attH1.name, record: attH1 }]);
    await store.persistDraft(draftId);
    assert.deepEqual(store.newTiles.map((t) => t.record?.id), ['att-h1']);
    assert.deepEqual(disk.get(draftId)?.attachments?.map((a) => a.id), ['att-h1']);

    const page = open(SessionDelegateSheet, {
      store,
      originHostId: 'h1',
      originFullSessionId: 'h1/s1',
      summary,
      thread,
      palette: PALETTE,
      lang: 'en',
      textSizeIndex: 2,
      onDelegated: () => {},
      onDismiss: () => {},
    });
    pressControl(page, 'Continue there');
    await flush();

    const creates = app.calls.filter((c) => c.method === 'sessions.create');
    assert.equal(creates.length, 1);
    assert.equal(creates[0].hostId, 'h2');
    assert.deepEqual(creates[0].params.prompt.map((p) => p.type), ['text']);
    assert.deepEqual(app.removed, [], 'delegating to h2 must not delete new-session attachments on h1');
    assert.equal(store.draftText(draftId), 'Unsent new-session text');
    assert.deepEqual(store.newTiles.map((t) => t.record?.id), ['att-h1']);
    assert.deepEqual(disk.get(draftId)?.attachments?.map((a) => a.id), ['att-h1']);
  }

  // Case B: new-session draft has matching text + ready attachment on target host h2.
  {
    const { app, store } = makeDelegateHarness();
    const draftId = store.newSessionDraftId;
    const carriedText = kit.buildDelegateCarriedContext(thread.entries, 8);
    const attH2 = { id: 'att-h2', name: 'notes.txt', type: 'text/plain' };
    store.setDraft(draftId, carriedText);
    const box = store.attachmentBox(draftId, 'h2');
    box.putBack([{ key: 'k-h2', name: attH2.name, record: attH2 }]);
    await store.persistDraft(draftId);
    assert.deepEqual(store.newTiles.map((t) => t.record?.id), ['att-h2']);

    const page = open(SessionDelegateSheet, {
      store,
      originHostId: 'h1',
      originFullSessionId: 'h1/s1',
      summary,
      thread,
      palette: PALETTE,
      lang: 'en',
      textSizeIndex: 2,
      onDelegated: () => {},
      onDismiss: () => {},
    });
    pressControl(page, 'Continue there');
    await flush();

    const creates = app.calls.filter((c) => c.method === 'sessions.create');
    assert.equal(creates.length, 1);
    assert.equal(creates[0].hostId, 'h2');
    assert.deepEqual(creates[0].params.prompt.map((p) => p.type), ['text']);
    assert.deepEqual(app.removed, []);
    assert.equal(store.draftText(draftId), carriedText, 'new-session draft text must remain untouched');
    assert.deepEqual(store.newTiles.map((t) => t.record?.id), ['att-h2'], 'new-session attachments must remain untouched');
  }

  // Case C: new-session draft on target host h2 has an unready attachment -> delegate still succeeds.
  {
    const { app, store } = makeDelegateHarness();
    const draftId = store.newSessionDraftId;
    store.setDraft(draftId, 'Still uploading');
    const box = store.attachmentBox(draftId, 'h2');
    box.putBack([{ key: 'k-pending', name: 'pending.png', confirming: true }]);
    await flush();
    assert.equal(box.ready, false);
    const delegated = [];

    const page = open(SessionDelegateSheet, {
      store,
      originHostId: 'h1',
      originFullSessionId: 'h1/s1',
      summary,
      thread,
      palette: PALETTE,
      lang: 'en',
      textSizeIndex: 2,
      onDelegated: (id) => delegated.push(id),
      onDismiss: () => {},
    });
    pressControl(page, 'Continue there');
    await flush();

    assert.deepEqual(delegated, ['h2/created-h2']);
    assert.equal(store.draftText(draftId), 'Still uploading');
    assert.equal(store.newTiles.length, 1);
  }
});

test('#2432: ForkChoiceSheet does not silently fall back on rejection, shows reason, and allows retry', async () => {
  let forkAttempts = 0;
  const { app, store } = makeDelegateHarness({
    includeH2: false,
    onH1: (req) => {
      if (req.method === 'sessions.fork') {
        forkAttempts++;
        if (forkAttempts === 1) {
          throw new HostCallError('worktree_failed', 'Branch already exists');
        }
        return { result: { id: 's-forked' }, summary: { id: 's-fallback', hostId: 'h1' } };
      }
      return undefined;
    },
  });
  const { ForkChoiceSheet } = loadSessionSheets();
  const forked = [];
  let dismissed = 0;

  const page = open(ForkChoiceSheet, {
    store,
    hostId: 'h1',
    fullSessionId: 'h1/s1',
    entryId: 'entry-42',
    hasGitProject: true,
    palette: PALETTE,
    lang: 'en',
    textSizeIndex: 2,
    onForked: (id) => forked.push(id),
    onDismiss: () => { dismissed++; },
  });

  // First click: rejected by host -> must NOT send a bare fallback sessions.fork request.
  pressControl(page, 'Fork in a new worktree');
  await flush();

  const forkCallsAfterFirst = app.calls.filter((c) => c.method === 'sessions.fork');
  assert.equal(forkCallsAfterFirst.length, 1, 'must send only one sessions.fork request on failure');
  assert.deepEqual(forkCallsAfterFirst[0].params, {
    sessionId: 's1',
    entryId: 'entry-42',
    worktree: 'new',
  });
  assert.deepEqual(forked, []);
  assert.equal(dismissed, 0);
  assert.match(textOn(page), /Branch already exists/);

  // Second click: user can retry directly from the still-open sheet.
  pressControl(page, 'Fork in the same worktree');
  await flush();

  const forkCallsAfterRetry = app.calls.filter((c) => c.method === 'sessions.fork');
  assert.equal(forkCallsAfterRetry.length, 2);
  assert.deepEqual(forkCallsAfterRetry[1].params, {
    sessionId: 's1',
    entryId: 'entry-42',
    worktree: 'same',
  });
  assert.deepEqual(forked, ['h1/s-forked']);
  assert.equal(dismissed, 1);
});
