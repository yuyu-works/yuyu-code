import assert from 'node:assert/strict';
import test from 'node:test';

import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { all, controls, load, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { openApp } from './app-store.mjs';
import { attachmentsReady } from '../main/ets/state/AttachmentDraft.ts';
import { newSessionCommands } from '../main/ets/state/ComposerInput.ts';
import { buildGitProjectPathParams } from '../main/ets/state/GitFilesProtocol.ts';
import { HostCallError } from '../main/ets/state/HostSessions.ts';
import { mayHaveArrived } from '../main/ets/state/PendingSend.ts';
import * as subDraft from '../main/ets/state/SubSessionDraft.ts';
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
      if (req.method === 'attachments.held') return { heldAttachments: req.params.ids ?? [] };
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
  const app = openApp(disk, { sessionStrings: load('theme/SessionStrings.ets').sessionStrings });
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

test('#2432: delegate via sessions.create carries requestId, reuses it on disconnect, and rotates on refusal or edit', async () => {
  const { SessionDelegateSheet } = loadSessionSheets();
  const summary = { id: 'h1/s1', hostId: 'h1', title: 'Fix bug', projectPath: '/work/app', projectName: 'app' };
  const thread = { sessionId: 's1', entries: [{ kind: 'user', text: 'Ship handoff fix' }], queuedMessages: [] };

  // 1. Disconnect (host_restarted) -> retry with identical inputs keeps the same requestId.
  {
    let attempts = 0;
    const { app, store } = makeDelegateHarness({
      onH2: (req) => {
        if (req.method === 'sessions.create') {
          attempts++;
          if (attempts === 1) throw new Error('host_restarted');
        }
        return undefined;
      },
    });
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
    pressControl(page, 'Continue there');
    await flush();

    const creates = app.calls.filter((c) => c.method === 'sessions.create');
    assert.equal(creates.length, 2);
    assert.equal(typeof creates[0].params.requestId, 'string');
    assert.ok(creates[0].params.requestId.length > 0, 'first sessions.create must carry requestId');
    assert.equal(creates[1].params.requestId, creates[0].params.requestId, 'retry after disconnect must reuse requestId');
    assert.deepEqual(delegated, ['h2/created-h2']);
  }

  // 2. Explicit host refusal -> retry rotates to a fresh requestId.
  {
    let attempts = 0;
    const { app, store } = makeDelegateHarness({
      onH2: (req) => {
        if (req.method === 'sessions.create') {
          attempts++;
          if (attempts === 1) throw new HostCallError('invalid_params', 'Project unavailable');
        }
        return undefined;
      },
    });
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
    pressControl(page, 'Continue there');
    await flush();

    const creates = app.calls.filter((c) => c.method === 'sessions.create');
    assert.equal(creates.length, 2);
    assert.equal(typeof creates[0].params.requestId, 'string');
    assert.ok(creates[0].params.requestId.length > 0);
    assert.equal(typeof creates[1].params.requestId, 'string');
    assert.ok(creates[1].params.requestId.length > 0);
    assert.notEqual(creates[1].params.requestId, creates[0].params.requestId, 'retry after explicit refusal must rotate requestId');
    assert.deepEqual(delegated, ['h2/created-h2']);
  }

  // 3. Edit one character after disconnect -> new requestId.
  {
    let attempts = 0;
    const { app, store } = makeDelegateHarness({
      onH2: (req) => {
        if (req.method === 'sessions.create') {
          attempts++;
          if (attempts === 1) throw new Error('timeout');
        }
        return undefined;
      },
    });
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

    const editors = all(page, 'TextArea');
    assert.equal(editors.length, 1);
    editors[0].onChange[0]('Ship handoff fix!');

    pressControl(page, 'Continue there');
    await flush();

    const creates = app.calls.filter((c) => c.method === 'sessions.create');
    assert.equal(creates.length, 2);
    assert.ok(creates[0].params.requestId && creates[1].params.requestId);
    assert.notEqual(creates[1].params.requestId, creates[0].params.requestId, 'editing prompt must start a fresh requestId');
    assert.deepEqual(delegated, ['h2/created-h2']);
  }
});

test('#2432: scratch session hides worktree toggle and passes null projectPath to createSession', async () => {
  const { SessionDelegateSheet } = loadSessionSheets();
  const scratchSummary = {
    id: 'h1/s1',
    hostId: 'h1',
    title: 'Quick question',
    projectPath: '/tmp/yuyu-scratch-42',
    projectName: '',
    scratch: true,
  };
  const thread = { sessionId: 's1', entries: [{ kind: 'user', text: 'Continue scratch' }], queuedMessages: [] };

  // When same-host delegateAgents is empty, fallback createSession must pass projectPath: null and hide worktree toggle.
  const { app, store } = makeDelegateHarness({
    includeH2: false,
    onH1: (req) => {
      if (req.method === 'sessions.delegateAgents') {
        return { result: { canDelegate: false, agents: [] } };
      }
      return undefined;
    },
  });
  const delegated = [];
  const page = open(SessionDelegateSheet, {
    store,
    originHostId: 'h1',
    originFullSessionId: 'h1/s1',
    summary: scratchSummary,
    thread,
    palette: PALETTE,
    lang: 'en',
    textSizeIndex: 2,
    onDelegated: (id) => delegated.push(id),
    onDismiss: () => {},
  });
  await flush();

  assert.equal(all(page, 'Toggle').length, 0, 'scratch session must not show Git worktree toggle');

  pressControl(page, 'Continue there');
  await flush();

  const creates = app.calls.filter((c) => c.method === 'sessions.create');
  assert.equal(creates.length, 1);
  assert.equal(creates[0].params.projectPath, null, 'scratch session createSession must pass projectPath: null');
  assert.equal(creates[0].params.worktree, undefined);
  const records = app.calls.filter((c) => c.method === 'sessions.recordRemoteDelegation');
  assert.equal(records.length, 1);
  assert.equal(records[0].params.targetProjectPath, null);
  assert.deepEqual(delegated, ['h1/created-h1']);

  // Selecting a real project chip on the same host makes the worktree toggle available.
  const page2 = open(SessionDelegateSheet, {
    store,
    originHostId: 'h1',
    originFullSessionId: 'h1/s1',
    summary: scratchSummary,
    thread,
    palette: PALETTE,
    lang: 'en',
    textSizeIndex: 2,
    onDelegated: () => {},
    onDismiss: () => {},
  });
  await flush();
  assert.equal(all(page2, 'Toggle').length, 0);
  pressControl(page2, 'other');
  assert.equal(all(page2, 'Toggle').length, 1, 'choosing a real project should show Git worktree toggle');
});

test('#2432: submit waits for delegateAgents, ignores stale host reply, and normalizes project path comparisons', async () => {
  const { SessionDelegateSheet } = loadSessionSheets();
  const thread = { sessionId: 's1', entries: [{ kind: 'user', text: 'Continue work' }], queuedMessages: [] };

  // 1. Submit button stays disabled while sessions.delegateAgents is in flight, then works via sessions.delegate.
  {
    let resolveAgents;
    const agentsPending = new Promise((resolve) => { resolveAgents = resolve; });
    const { app, store } = makeDelegateHarness({
      includeH2: false,
      onH1: (req) => {
        if (req.method === 'sessions.delegateAgents') return agentsPending;
        return undefined;
      },
    });
    const summary = { id: 'h1/s1', hostId: 'h1', title: 'Origin', projectPath: '/work/app', projectName: 'app' };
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

    assert.equal(
      controls(page).find((c) => c.label.includes('Continue there')),
      undefined,
      'submit button must be disabled while delegateAgents is loading',
    );
    assert.equal(app.calls.filter((c) => c.method === 'sessions.create').length, 0);

    resolveAgents({
      result: {
        canDelegate: true,
        agents: [
          { id: 'claude', name: 'Claude', isCurrent: true },
          { id: 'codex', name: 'Codex', isCurrent: false },
        ],
      },
    });
    await flush();

    pressControl(page, 'Continue there');
    await flush();

    assert.equal(app.calls.filter((c) => c.method === 'sessions.delegate').length, 1);
    assert.equal(app.calls.filter((c) => c.method === 'sessions.create').length, 0);
    assert.deepEqual(delegated, ['h1/delegated-h1']);
  }

  // 2. Switching to another host while h1's delegateAgents is in flight unlocks submit and ignores the late reply.
  {
    let resolveAgents;
    const agentsPending = new Promise((resolve) => { resolveAgents = resolve; });
    const { app, store } = makeDelegateHarness({
      includeH2: true,
      onH1: (req) => {
        if (req.method === 'sessions.delegateAgents') return agentsPending;
        return undefined;
      },
    });
    const summary = { id: 'h1/s1', hostId: 'h1', title: 'Origin', projectPath: '/work/app', projectName: 'app' };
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

    // Switch to origin host h1 (starts delegateAgents load), then switch back to h2 before it resolves.
    pressControl(page, 'Origin Mac');
    assert.equal(controls(page).find((c) => c.label.includes('Continue there')), undefined);
    pressControl(page, 'Build Linux');
    assert.ok(controls(page).find((c) => c.label.includes('Continue there')), 'switching away must re-enable submit');

    // Late reply from h1 tries to select claude, but h2's default agent is codex.
    resolveAgents({
      result: {
        canDelegate: true,
        agents: [{ id: 'claude', name: 'Claude', isCurrent: false }],
      },
    });
    await flush();

    pressControl(page, 'Continue there');
    await flush();

    const creates = app.calls.filter((c) => c.method === 'sessions.create');
    assert.equal(creates.length, 1);
    assert.equal(creates[0].hostId, 'h2');
    assert.equal(creates[0].params.agentId, 'codex', 'stale delegateAgents reply from h1 must not overwrite h2 agent');
  }

  // 3. Same-host project path comparison uses normalizeProjectPathKey (Windows drive case / slashes).
  {
    const { app, store } = makeDelegateHarness({
      includeH2: false,
      onH1: (req) => {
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
      },
    });
    store.hostProjectsByHost.h1 = [
      { name: 'app', path: 'c:/work/app' },
      { name: 'other', path: 'C:\\Work\\Other' },
    ];
    const winSummary = {
      id: 'h1/s1',
      hostId: 'h1',
      title: 'Origin',
      projectPath: 'C:\\Work\\App\\',
      projectName: 'App',
    };
    const page = open(SessionDelegateSheet, {
      store,
      originHostId: 'h1',
      originFullSessionId: 'h1/s1',
      summary: winSummary,
      thread,
      palette: PALETTE,
      lang: 'en',
      textSizeIndex: 2,
      onDelegated: () => {},
      onDismiss: () => {},
    });
    await flush();

    // Tap the project chip with differently cased/slashed path -> still same project -> sessions.delegate.
    pressControl(page, 'app');
    pressControl(page, 'Continue there');
    await flush();

    assert.equal(app.calls.filter((c) => c.method === 'sessions.delegate').length, 1);
    assert.equal(app.calls.filter((c) => c.method === 'sessions.create').length, 0);
  }
});

function loadNewSessionPage(extra = {}) {
  const { resolveNewWorktree } = load('components/WorktreeSheet.ets', {
    ...kit,
    ...load('theme/ProjectStrings.ets'),
    scaledFont: (n) => n,
  });
  return load('pages/NewSessionPage.ets', {
    ...kit,
    ...load('theme/HomeNewSessionStrings.ets'),
    attachmentsReady,
    ATTACHMENT_COUNT: 10,
    buildGitProjectPathParams,
    newSessionCommands,
    resolveNewWorktree,
    HostCallError,
    scaledFont: (n) => n,
    ...extra,
  });
}

function loadNewSubSessionPage() {
  return load('pages/NewSubSessionPage.ets', {
    ...kit,
    ...subDraft,
    attachmentsReady,
    ATTACHMENT_COUNT: 10,
    mayHaveArrived,
    sessionStrings: load('theme/SessionStrings.ets').sessionStrings,
    scaledFont: (n) => n,
  });
}

test('#2452: NewSessionPage carries requestId, ignores auto option/preparedId drift on disconnect, rotates on refusal/edit, and shows maybeArrived', async () => {
  const parityProps = [];
  const chain = () => new Proxy({}, { get: () => () => chain() });
  const { NewSessionPage } = loadNewSessionPage({
    YuyuNewSessionPage: (props) => { parityProps.push(props); return chain(); },
  });

  const makePage = (onH1) => {
    const { app, store } = makeDelegateHarness({ includeH2: false, onH1 });
    store.hostRichAgentsByHost = {
      h1: [{ id: 'claude', name: 'Claude', account: { id: 'acc-1' } }],
    };
    const created = [];
    const autoConfig = [{ id: 'model', name: 'Model', category: 'model', value: 'auto-1', options: [{ value: 'auto-1', name: 'Auto 1' }, { value: 'auto-2', name: 'Auto 2' }] }];
    let currentConfig = autoConfig;
    const page = Object.assign(new NewSessionPage.struct(), {
      store,
      hosts: store.hosts,
      visible: true,
      hostId: 'h1',
      agentId: 'claude',
      modeTab: 'session',
      optionsReady: true,
      agents: store.hostAgentsByHost.h1,
      projects: store.hostProjectsByHost.h1,
      projectPath: '/work/app',
      noProject: false,
      prompt: 'Ship fix',
      preparedId: 'prep-1',
      strings: { language: 'en', nsStartFailed: 'Failed to start session' },
      palette: PALETTE,
      onCreated: (id) => created.push(id),
      effectiveConfig: () => currentConfig,
      currentPreparedConfig: () => currentConfig,
      canPickWorktree: () => true,
      setConfig: (next) => { currentConfig = next; },
    });
    return { app, store, page, created };
  };

  // 1. Disconnect (host_restarted) + preparedId & auto default option change + attachment stays intact -> reuses requestId & shows maybeArrived.
  {
    let attempts = 0;
    const { app, store, page, created } = makePage((req) => {
      if (req.method === 'sessions.create') {
        attempts++;
        if (attempts === 1) throw new Error('host_restarted');
      }
      return undefined;
    });
    const draftId = page.draftId();
    const box = store.attachmentBox(draftId, 'h1');
    box.addRecord({ id: 'att-1', name: 'notes.txt', size: 12, type: 'text/plain' });
    store.setDraft(draftId, page.prompt);

    await page.start();
    assert.equal(page.failed, true);
    assert.match(page.failureWords(), /may have arrived|didn’t answer/i, 'disconnect should surface maybeArrived wording');
    parityProps.length = 0;
    all(page, 'YuyuNewSessionPage');
    assert.equal(parityProps.length, 1, 'default NewSessionPage must render YuyuNewSessionPage');
    assert.match(parityProps[0].failure, /may have arrived|didn’t answer/i, 'YuyuNewSessionPage must receive startFailure wording');
    assert.deepEqual(app.removed, [], 'disconnect must not discard uploaded attachments');
    assert.deepEqual(store.newTiles.map((t) => t.record?.id), ['att-1'], 'attachment must stay in composer with same id');

    // Simulate reconnect changing preparedId and automatic default option (not in user picks).
    page.preparedId = 'prep-2';
    page.setConfig([{ id: 'model', name: 'Model', category: 'model', value: 'auto-2', options: [{ value: 'auto-2', name: 'Auto 2' }] }]);
    await page.start();

    const creates = app.calls.filter((c) => c.method === 'sessions.create');
    assert.equal(creates.length, 2);
    assert.equal(typeof creates[0].params.requestId, 'string');
    assert.ok(creates[0].params.requestId.length > 0);
    assert.equal(creates[1].params.requestId, creates[0].params.requestId, 'retry after disconnect must reuse requestId even if preparedId/auto defaults drifted');
    assert.deepEqual(app.removed, []);
    assert.deepEqual(created, ['h1/created-h1']);
  }

  // 2. Explicit host refusal -> next attempt rotates to a fresh requestId.
  {
    let attempts = 0;
    const { app, page, created } = makePage((req) => {
      if (req.method === 'sessions.create') {
        attempts++;
        if (attempts === 1) throw new HostCallError('invalid_params', 'Project not found');
      }
      return undefined;
    });

    await page.start();
    assert.equal(page.failed, true);
    await page.start();

    const creates = app.calls.filter((c) => c.method === 'sessions.create');
    assert.equal(creates.length, 2);
    assert.ok(creates[0].params.requestId && creates[1].params.requestId);
    assert.notEqual(creates[1].params.requestId, creates[0].params.requestId, 'explicit refusal must rotate requestId');
    assert.deepEqual(created, ['h1/created-h1']);
  }

  // 3. Edit one character after disconnect -> rotates to a fresh requestId.
  {
    let attempts = 0;
    const { app, page, created } = makePage((req) => {
      if (req.method === 'sessions.create') {
        attempts++;
        if (attempts === 1) throw new Error('timeout');
      }
      return undefined;
    });

    await page.start();
    page.prompt = 'Ship fix!';
    await page.start();

    const creates = app.calls.filter((c) => c.method === 'sessions.create');
    assert.equal(creates.length, 2);
    assert.ok(creates[0].params.requestId && creates[1].params.requestId);
    assert.notEqual(creates[1].params.requestId, creates[0].params.requestId, 'editing prompt must rotate requestId');
    assert.deepEqual(created, ['h1/created-h1']);
  }

  // 4. Removing a carried workflow document after disconnect -> rotates to a fresh requestId.
  {
    let attempts = 0;
    const { app, store, page, created } = makePage((req) => {
      if (req.method === 'sessions.create') {
        attempts++;
        if (attempts === 1) throw new Error('host_restarted');
      }
      return undefined;
    });
    const trialBox = store.makeAttachmentDraft('h1', [], () => {});
    const docs = [
      { link: 'yuyu://artifact/doc-1', name: 'Plan' },
      { link: 'yuyu://artifact/doc-2', name: 'Notes' },
    ];
    page.roleDraft = {
      owner: store.workflowOwner(),
      trial: {
        id: 7,
        text: page.prompt,
        box: trialBox,
        carried: { hostId: 'h1', documents: docs, offered: page.prompt, before: '' },
      },
    };

    await page.start();
    docs.pop();
    await page.start();

    const creates = app.calls.filter((c) => c.method === 'sessions.create');
    assert.equal(creates.length, 2);
    assert.ok(creates[0].params.requestId && creates[1].params.requestId);
    assert.notEqual(creates[1].params.requestId, creates[0].params.requestId, 'dropping a carried document must rotate requestId');
    assert.deepEqual(created, ['h1/created-h1']);
  }
});

test('#2452: createSession keeps attachments on host after unanswered disconnect even if page/trial box switched away', async () => {
  // Disconnect while trial box is closed/detached -> must NOT call attachments.remove.
  {
    let dropTrial;
    const { app, store } = makeDelegateHarness({
      includeH2: false,
      onH1: (req) => {
        if (req.method === 'sessions.create') {
          dropTrial();
          throw new Error('host_restarted');
        }
        return undefined;
      },
    });
    const box = store.makeAttachmentDraft('h1', [], () => {});
    box.addRecord({ id: 'att-keep', name: 'spec.md', size: 10, type: 'text/markdown' });
    const trial = { id: 1, text: 'Hello', box };
    dropTrial = () => { trial.box = undefined; };

    await assert.rejects(
      () => store.createSession('h1', 'claude', '/work/app', {}, 'Hello', undefined, undefined, undefined, undefined, '', trial, undefined, 'req-keep'),
      /host_restarted/,
    );
    assert.deepEqual(app.removed, [], 'unanswered disconnect must not discard attachment on host');
  }

  // Explicit host refusal while trial box is detached -> cleans up unused attachment on host.
  {
    let dropTrial;
    const { app, store } = makeDelegateHarness({
      includeH2: false,
      onH1: (req) => {
        if (req.method === 'sessions.create') {
          dropTrial();
          throw new HostCallError('invalid_params', 'Rejected');
        }
        return undefined;
      },
    });
    const box = store.makeAttachmentDraft('h1', [], () => {});
    box.addRecord({ id: 'att-drop', name: 'spec.md', size: 10, type: 'text/markdown' });
    const trial = { id: 2, text: 'Hello', box };
    dropTrial = () => { trial.box = undefined; };

    await assert.rejects(
      () => store.createSession('h1', 'claude', '/work/app', {}, 'Hello', undefined, undefined, undefined, undefined, '', trial, undefined, 'req-drop'),
      /Rejected/,
    );
    assert.deepEqual(app.removed, [{ hostId: 'h1', id: 'att-drop' }]);
  }
});

test('returning to the same child route keeps text, live uploads and failed sends until success', async () => {
  const { NewSubSessionPage } = loadNewSubSessionPage();
  let rejectSend;
  let attempts = 0;
  const { store, app } = makeDelegateHarness({ includeH2: false, onH1(req) {
    if (req.method === 'sessions.create' && ++attempts === 1) {
      return new Promise((_, reject) => { rejectSend = reject; });
    }
  } });
  store.refreshHostAgents = store.refreshHostModelProviders = async () => {};
  store.refreshAgentOptions = async () => true;
  let form;
  let visit = 0;
  const mount = () => open(NewSubSessionPage, {
    store, parentId: 'h1/s1', palette: PALETTE, strings: { language: 'en', nsStartFailed: 'Start failed' },
    formForRoute: initial => form ??= initial, onVisit: () => ++visit,
  });
  const first = mount();
  first.editPrompt ? first.editPrompt('  unsent text  ') : (first.prompt = '  unsent text  ');
  if (first.chooseAgent) first.chooseAgent('claude');
  else first.selectedAgent = 'claude';
  await first.pick('model', 'm1');
  first.draft.addRecord({ id: 'before', name: 'one.txt', type: 'text/plain' });
  first.aboutToDisappear();
  first.draft.addRecord({ id: 'after', name: 'two.txt', type: 'text/plain' });
  const next = mount();
  assert.equal(next.prompt, '  unsent text  ');
  assert.equal(next.selectedAgent, 'claude');
  assert.equal(next.picks.get('model'), 'm1');
  assert.deepEqual(next.items.map(item => item.key), ['before', 'after']);
  assert.deepEqual(app.removed, []);
  const sending = next.send();
  next.aboutToDisappear();
  const returning = mount();
  assert.equal(returning.starting, true);
  await returning.send();
  assert.equal(attempts, 1);
  rejectSend(new Error('host_restarted'));
  await sending;
  assert.equal(returning.starting, false);
  assert.equal(returning.prompt, '  unsent text  ');
  assert.match(returning.failure, /may have arrived|didn’t answer/i);
  assert.equal(returning.items.length, 2);
  await returning.send();
  const creates = app.calls.filter(call => call.method === 'sessions.create');
  assert.equal(creates.length, 2);
  assert.equal(creates[1].params.requestId, creates[0].params.requestId);
  assert.equal(returning.prompt, '');
  assert.equal(returning.items.length, 0);
  returning.aboutToDisappear();
  const last = mount();
  assert.equal(last.prompt, '');
  last.editPrompt ? last.editPrompt('keep across route close') : (last.prompt = 'keep across route close');
  if (last.chooseAgent) last.chooseAgent('codex');
  else last.selectedAgent = 'codex';
  await last.pick('model', 'm2');
  last.draft.addRecord({ id: 'kept', name: 'three.txt', type: 'text/plain' });
  last.aboutToDisappear();
  form.discard();
  assert.deepEqual(app.removed, []);
  form = undefined;
  const reopened = mount();
  assert.equal(reopened.prompt, 'keep across route close');
  assert.equal(reopened.selectedAgent, 'codex');
  assert.equal(reopened.picks.get('model'), 'm2');
  assert.deepEqual(reopened.items.map(item => item.key), ['kept']);
});

test('#2452: NewSubSessionPage carries requestId via sendOnce, rotates on refusal/edit, and preserves attachments on disconnect', async () => {
  const { NewSubSessionPage } = loadNewSubSessionPage();

  const makeSubPage = (onH1) => {
    const { app, store } = makeDelegateHarness({ includeH2: false, onH1 });
    store.refreshHostAgents = store.refreshHostModelProviders = async () => {};
    store.refreshAgentOptions = async () => true;
    const created = [];
    const page = open(NewSubSessionPage, {
      store,
      parentId: 'h1/s1',
      palette: PALETTE,
      strings: { language: 'en', nsStartFailed: 'Failed to start session' },
      onCreated: (id) => created.push(id),
    });
    page.editPrompt ? page.editPrompt('Investigate sub-task') : (page.prompt = 'Investigate sub-task');
    return { app, store, page, created };
  };

  // A covered form must still report success to the route that owns it.
  {
    const { page, created } = makeSubPage(req => {
      if (req.method === 'sessions.create') {
        page.aboutToDisappear();
        page.visit = 2;
      }
    });
    page.visit = 1;
    page.onCreated = (id, visit) => created.push([id, visit]);
    await page.send();
    assert.deepEqual(created, [['h1/created-h1', 1]]);
  }

  // 1. Disconnect -> reuses requestId, shows maybeArrived, and keeps attachment even if page closes.
  {
    let attempts = 0;
    const { app, page, created } = makeSubPage((req) => {
      if (req.method === 'sessions.create') {
        attempts++;
        if (attempts === 1) throw new Error('host_restarted');
      }
      return undefined;
    });
    page.draft.addRecord({ id: 'sub-att-1', name: 'log.txt', size: 8, type: 'text/plain' });

    await page.send();
    assert.match(page.failure, /may have arrived|didn’t answer/i);
    assert.deepEqual(app.removed, []);

    await page.send();
    const creates = app.calls.filter((c) => c.method === 'sessions.create');
    assert.equal(creates.length, 2);
    assert.equal(creates[0].params.parentId, 's1');
    assert.ok(typeof creates[0].params.requestId === 'string' && creates[0].params.requestId.length > 0);
    assert.equal(creates[1].params.requestId, creates[0].params.requestId);
    assert.deepEqual(created, ['h1/created-h1']);
  }

  // 2. Explicit refusal -> rotates requestId; leaving after disconnect does not discard host attachment.
  {
    let attempts = 0;
    const { app, page } = makeSubPage((req) => {
      if (req.method === 'sessions.create') {
        attempts++;
        if (attempts === 1) throw new HostCallError('invalid_params', 'Refused');
        if (attempts === 2) {
          page.visible = false;
          throw new Error('host_restarted');
        }
      }
      return undefined;
    });
    page.draft.addRecord({ id: 'sub-att-2', name: 'log.txt', size: 8, type: 'text/plain' });

    await page.send();
    await page.send();
    const creates = app.calls.filter((c) => c.method === 'sessions.create');
    assert.equal(creates.length, 2);
    assert.ok(creates[0].params.requestId && creates[1].params.requestId);
    assert.notEqual(creates[1].params.requestId, creates[0].params.requestId);
    assert.deepEqual(app.removed, [], 'leaving NewSubSessionPage during unanswered disconnect must not discard host attachments');
  }

  // 3. Edit one character after disconnect -> rotates requestId.
  {
    let attempts = 0;
    const { app, page } = makeSubPage((req) => {
      if (req.method === 'sessions.create') {
        attempts++;
        if (attempts === 1) throw new Error('timeout');
      }
      return undefined;
    });

    await page.send();
    page.prompt = 'Investigate sub-task!';
    await page.send();

    const creates = app.calls.filter((c) => c.method === 'sessions.create');
    assert.equal(creates.length, 2);
    assert.ok(creates[0].params.requestId && creates[1].params.requestId);
    assert.notEqual(creates[1].params.requestId, creates[0].params.requestId);
  }
});

test('NewSubSessionPage persists text, agent, options, provider and attachments across a fresh AppStore', async () => {
  const { NewSubSessionPage } = loadNewSubSessionPage();
  const disk = new Map();
  const makeStore = () => {
    const app = openApp(disk, { sessionStrings: load('theme/SessionStrings.ets').sessionStrings });
    const { store } = app;
    app.removed = [];
    attachHost(app, 'h1', 'Origin Mac');
    store.sessions = [{ id: 'h1/s1', hostId: 'h1', title: 'Origin', projectPath: '/work/app', projectName: 'app', createdAt: 1, updatedAt: 1, status: 'idle', agentId: 'claude', agentName: 'Claude' }];
    store.hostAgentsByHost = { h1: [{ id: 'claude', name: 'Claude' }, { id: 'codex', name: 'Codex' }] };
    store.refreshHostAgents = store.refreshHostModelProviders = async () => {};
    store.refreshAgentOptions = async () => true;
    return { app, store };
  };

  const firstRun = makeStore();
  const page1 = open(NewSubSessionPage, {
    store: firstRun.store, parentId: 'h1/s1', palette: PALETTE,
    strings: { language: 'en', nsStartFailed: 'Start failed' },
  });
  page1.editPrompt ? page1.editPrompt('Persist me') : (page1.prompt = 'Persist me');
  if (page1.chooseAgent) page1.chooseAgent('codex');
  else page1.selectedAgent = 'codex';
  await page1.pick('model', 'gpt-5');
  page1.handlePickProvider(null);
  page1.draft.addRecord({ id: 'att-1', name: 'notes.txt', size: 12, type: 'text/plain' });
  page1.aboutToDisappear();
  await flush();

  const secondRun = makeStore();
  const page2 = open(NewSubSessionPage, {
    store: secondRun.store, parentId: 'h1/s1', palette: PALETTE,
    strings: { language: 'en', nsStartFailed: 'Start failed' },
  });
  await flush();
  assert.equal(page2.prompt, 'Persist me');
  assert.equal(page2.selectedAgent, 'codex');
  assert.equal(page2.picks.get('model'), 'gpt-5');
  assert.equal(page2.draftProviderSet, true);
  assert.equal(page2.draftProvider, null);
  assert.deepEqual(page2.items.map(item => item.key), ['att-1']);
});

test('NewSubSessionPage drafts stay isolated across parent sessions and signed-in accounts', async () => {
  const { NewSubSessionPage } = loadNewSubSessionPage();
  const { store } = makeDelegateHarness({ includeH2: false });
  store.sessions.push({
    id: 'h1/s2', hostId: 'h1', title: 'Second', projectPath: '/work/app', projectName: 'app',
    createdAt: 2, updatedAt: 2, status: 'idle', agentId: 'claude', agentName: 'Claude',
  });
  store.refreshHostAgents = store.refreshHostModelProviders = async () => {};
  store.refreshAgentOptions = async () => true;

  store.signedInAccount = 'alice';
  const mount = (parentId) => open(NewSubSessionPage, {
    store, parentId, palette: PALETTE, strings: { language: 'en', nsStartFailed: 'Start failed' },
  });
  const p1 = mount('h1/s1');
  p1.editPrompt ? p1.editPrompt('Alice on s1') : (p1.prompt = 'Alice on s1');
  if (p1.chooseAgent) p1.chooseAgent('codex');
  else p1.selectedAgent = 'codex';
  p1.draft.addRecord({ id: 'att-s1', name: 'a.txt', type: 'text/plain' });
  p1.aboutToDisappear();

  const p2 = mount('h1/s2');
  assert.equal(p2.prompt, '');
  assert.equal(p2.selectedAgent, '');
  assert.equal(p2.items.length, 0);
  p2.aboutToDisappear();

  store.signedInAccount = 'bob';
  const bobPage = mount('h1/s1');
  assert.equal(bobPage.prompt, '');
  assert.equal(bobPage.selectedAgent, '');
  assert.equal(bobPage.items.length, 0);
  bobPage.aboutToDisappear();

  store.signedInAccount = 'alice';
  const aliceAgain = mount('h1/s1');
  assert.equal(aliceAgain.prompt, 'Alice on s1');
  assert.equal(aliceAgain.selectedAgent, 'codex');
  assert.deepEqual(aliceAgain.items.map(item => item.key), ['att-s1']);
  aliceAgain.aboutToDisappear();
});

test('deleting a parent session clears its sub-session draft when present and avoids extra writes when absent', async () => {
  const { NewSubSessionPage } = loadNewSubSessionPage();
  const disk = new Map();
  let writes = [];
  const makeStore = () => {
    const app = openApp(disk, {
      sessionStrings: load('theme/SessionStrings.ets').sessionStrings,
      writeDraft(id, draft) {
        writes.push(id);
        const stored = draft;
        if (stored.text.length === 0 && stored.attachments === undefined) disk.delete(id);
        else disk.set(id, structuredClone(stored));
      },
    });
    const { store } = app;
    app.removed = [];
    attachHost(app, 'h1', 'Origin Mac');
    store.sessions = [
      { id: 'h1/s1', hostId: 'h1', title: 'One', projectPath: '/work/app', projectName: 'app', createdAt: 1, updatedAt: 1, status: 'idle', agentId: 'claude', agentName: 'Claude' },
      { id: 'h1/s2', hostId: 'h1', title: 'Two', projectPath: '/work/app', projectName: 'app', createdAt: 2, updatedAt: 2, status: 'idle', agentId: 'claude', agentName: 'Claude' },
      { id: 'h1/s3', hostId: 'h1', title: 'Three', projectPath: '/work/app', projectName: 'app', createdAt: 3, updatedAt: 3, status: 'idle', agentId: 'claude', agentName: 'Claude' },
    ];
    store.hostAgentsByHost = { h1: [{ id: 'claude', name: 'Claude' }] };
    store.refreshHostAgents = store.refreshHostModelProviders = async () => {};
    store.refreshAgentOptions = async () => true;
    return { app, store };
  };

  // Persist drafts for s1 (will be opened before delete) and s2 (never opened in the second store)
  const run1 = makeStore();
  run1.store.signedInAccount = 'alice';
  for (const [parentId, text] of [['h1/s1', 'Draft for s1'], ['h1/s2', 'Draft for s2']]) {
    const p = open(NewSubSessionPage, {
      store: run1.store, parentId, palette: PALETTE,
      strings: { language: 'en', nsStartFailed: 'Start failed' },
    });
    p.editPrompt ? p.editPrompt(text) : (p.prompt = text);
    p.aboutToDisappear();
  }
  await flush();

  assert.ok([...disk.keys()].some(k => k.includes('/sub-session/s1/')));
  assert.ok([...disk.keys()].some(k => k.includes('/sub-session/s2/')));

  // Case 1: opened in this run -> cleared on deleteSession
  assert.equal(await run1.store.deleteSession('h1/s1'), true);
  await flush();
  const reopen1 = open(NewSubSessionPage, {
    store: run1.store, parentId: 'h1/s1', palette: PALETTE,
    strings: { language: 'en', nsStartFailed: 'Start failed' },
  });
  assert.equal(reopen1.prompt, '');
  reopen1.aboutToDisappear();

  // Case 2: never opened in this run -> cleared on removedSessionIds
  const run2 = makeStore();
  run2.store.signedInAccount = 'alice';
  writes = [];
  run2.store.receiveUpdate('h1', { removedSessionIds: ['s2'] });
  await flush();
  const reopen2 = open(NewSubSessionPage, {
    store: run2.store, parentId: 'h1/s2', palette: PALETTE,
    strings: { language: 'en', nsStartFailed: 'Start failed' },
  });
  assert.equal(reopen2.prompt, '');
  reopen2.aboutToDisappear();

  // Case 3: parent with no sub-session draft written -> deleting does NOT write for its sub-session key
  const diskWrites = [];
  const origWrite = run2.store.draftStorage.write.bind(run2.store.draftStorage);
  run2.store.draftStorage.write = async (id, encoded, interrupted) => {
    diskWrites.push(id);
    return origWrite(id, encoded, interrupted);
  };
  run2.store.receiveUpdate('h1', { removedSessionId: 's3' });
  await flush();
  assert.equal(diskWrites.some(id => id.includes('/sub-session/s3/')), false);
});

test('editing NewSubSessionPage during send preserves new text, options and new attachments while dropping only sent attachments', async () => {
  const { NewSubSessionPage } = loadNewSubSessionPage();
  let finishCreate;
  const { store, app } = makeDelegateHarness({ includeH2: false, onH1(req) {
    if (req.method === 'sessions.create') {
      return new Promise(resolve => { finishCreate = () => resolve({ summary: { id: 'created-h1', hostId: 'h1' } }); });
    }
  } });
  store.refreshHostAgents = store.refreshHostModelProviders = async () => {};
  store.refreshAgentOptions = async () => true;

  const page = open(NewSubSessionPage, {
    store, parentId: 'h1/s1', palette: PALETTE,
    strings: { language: 'en', nsStartFailed: 'Start failed' },
  });
  page.editPrompt ? page.editPrompt('First message') : (page.prompt = 'First message');
  if (page.chooseAgent) page.chooseAgent('claude');
  else page.selectedAgent = 'claude';
  page.draft.addRecord({ id: 'att-sent', name: 'sent.txt', type: 'text/plain' });

  const sending = page.send();
  // Simulate user editing the draft and adding a new attachment before the reply arrives
  page.editPrompt ? page.editPrompt('Edited while sending') : (page.prompt = 'Edited while sending');
  if (page.chooseAgent) page.chooseAgent('codex');
  else page.selectedAgent = 'codex';
  page.draft.addRecord({ id: 'att-new', name: 'new.txt', type: 'text/plain' });

  finishCreate();
  await sending;

  assert.equal(page.prompt, 'Edited while sending');
  assert.equal(page.selectedAgent, 'codex');
  assert.deepEqual(page.items.map(item => item.key), ['att-new']);
  assert.deepEqual(app.removed, []);

  // Reopening sees the preserved edit and new attachment, without the already-sent attachment
  page.aboutToDisappear();
  const reopened = open(NewSubSessionPage, {
    store, parentId: 'h1/s1', palette: PALETTE,
    strings: { language: 'en', nsStartFailed: 'Start failed' },
  });
  assert.equal(reopened.prompt, 'Edited while sending');
  assert.equal(reopened.selectedAgent, 'codex');
  assert.deepEqual(reopened.items.map(item => item.key), ['att-new']);
});

test('interrupted voice dictation on NewSubSessionPage stays in the sub-session draft after leaving', async () => {
  const { NewSubSessionPage } = loadNewSubSessionPage();
  const { store } = makeDelegateHarness({ includeH2: false });
  store.refreshHostAgents = store.refreshHostModelProviders = async () => {};
  store.refreshAgentOptions = async () => true;
  const page = open(NewSubSessionPage, {
    store, parentId: 'h1/s1', palette: PALETTE,
    strings: { language: 'en', nsStartFailed: 'Start failed' },
  });
  page.editPrompt('Hello');
  const voice = { id: page.draftId, target: 'h1', text: 'Hello', caret: 5 };
  page.aboutToDisappear();
  page.keepInterruptedVoice(voice, 'Hello world');
  const reopened = open(NewSubSessionPage, {
    store, parentId: 'h1/s1', palette: PALETTE,
    strings: { language: 'en', nsStartFailed: 'Start failed' },
  });
  assert.equal(reopened.prompt, 'Hello world');
  reopened.aboutToDisappear();
});

test('leaving and reopening NewSubSessionPage during send clears the reopened page on success, keeps edits, and keeps draft on failure', async () => {
  const { NewSubSessionPage } = loadNewSubSessionPage();
  const openFresh = (store) => open(NewSubSessionPage, {
    store, parentId: 'h1/s1', palette: PALETTE,
    strings: { language: 'en', nsStartFailed: 'Start failed' },
  });

  // 1. Close page1 during send, open page2 without editing -> page1 succeeds -> page2 is completely cleared.
  {
    let finishCreate;
    const { store } = makeDelegateHarness({ includeH2: false, onH1(req) {
      if (req.method === 'sessions.create') {
        return new Promise(resolve => { finishCreate = () => resolve({ summary: { id: 'created-1', hostId: 'h1' } }); });
      }
    } });
    store.refreshHostAgents = store.refreshHostModelProviders = async () => {};
    store.refreshAgentOptions = async () => true;

    const page1 = openFresh(store);
    page1.editPrompt('First message');
    page1.chooseAgent('codex');
    await page1.pick('model', 'gpt-5');
    page1.handlePickProvider(null);
    page1.draft.addRecord({ id: 'att-1', name: 'a.txt', type: 'text/plain' });

    const sending = page1.send();
    page1.aboutToDisappear();

    const page2 = openFresh(store);
    assert.equal(page2.prompt, 'First message');
    assert.equal(page2.selectedAgent, 'codex');
    assert.equal(page2.picks.get('model'), 'gpt-5');
    assert.equal(page2.draftProviderSet, true);
    assert.deepEqual(page2.items.map(item => item.key), ['att-1']);

    finishCreate();
    await sending;

    assert.equal(page2.prompt, '');
    assert.equal(page2.selectedAgent, '');
    assert.equal(page2.picks.size, 0);
    assert.equal(page2.draftProviderSet, false);
    assert.equal(page2.draftProvider, null);
    assert.deepEqual(page2.items, []);
    page2.aboutToDisappear();
  }

  // 2. Edit on page2 during send -> page1 succeeds -> page2 keeps edits and new attachment.
  {
    let finishCreate;
    const { store } = makeDelegateHarness({ includeH2: false, onH1(req) {
      if (req.method === 'sessions.create') {
        return new Promise(resolve => { finishCreate = () => resolve({ summary: { id: 'created-2', hostId: 'h1' } }); });
      }
    } });
    store.refreshHostAgents = store.refreshHostModelProviders = async () => {};
    store.refreshAgentOptions = async () => true;

    const page1 = openFresh(store);
    page1.editPrompt('First message');
    page1.chooseAgent('codex');
    page1.draft.addRecord({ id: 'att-sent', name: 'sent.txt', type: 'text/plain' });

    const sending = page1.send();
    page1.aboutToDisappear();

    const page2 = openFresh(store);
    page2.editPrompt('Edited on second page');
    page2.chooseAgent('claude');
    page2.draft.addRecord({ id: 'att-new', name: 'new.txt', type: 'text/plain' });

    finishCreate();
    await sending;

    assert.equal(page2.prompt, 'Edited on second page');
    assert.equal(page2.selectedAgent, 'claude');
    assert.deepEqual(page2.items.map(item => item.key), ['att-new']);
    page2.aboutToDisappear();
  }

  // 3. First send fails after leaving and reopening -> page2 keeps text, agent, options and attachments.
  {
    let failCreate;
    const { store } = makeDelegateHarness({ includeH2: false, onH1(req) {
      if (req.method === 'sessions.create') {
        return new Promise((_resolve, reject) => { failCreate = () => reject(new Error('timeout')); });
      }
    } });
    store.refreshHostAgents = store.refreshHostModelProviders = async () => {};
    store.refreshAgentOptions = async () => true;

    const page1 = openFresh(store);
    page1.editPrompt('First message');
    page1.chooseAgent('codex');
    await page1.pick('model', 'gpt-5');
    page1.draft.addRecord({ id: 'att-keep', name: 'keep.txt', type: 'text/plain' });

    const sending = page1.send();
    page1.aboutToDisappear();

    const page2 = openFresh(store);
    failCreate();
    await sending;

    assert.equal(page2.prompt, 'First message');
    assert.equal(page2.selectedAgent, 'codex');
    assert.equal(page2.picks.get('model'), 'gpt-5');
    assert.deepEqual(page2.items.map(item => item.key), ['att-keep']);
    page2.aboutToDisappear();
  }
});
