import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';

import * as kit from '../main/ets/index.ts';
import {
  resolveDraftSessionConfig,
  sanitizeDraftPicks,
  startValues,
} from '../main/ets/index.ts';
import { AttachmentDraft } from '../../../entry/src/main/ets/state/AttachmentDraft.ts';
import * as drafts from '../../../entry/src/main/ets/state/ComposerDrafts.ts';
import { HostCallError, HostSessions } from '../../../entry/src/main/ets/state/HostSessions.ts';
import { normalizeLoadedDraft } from '../../../entry/src/main/ets/state/DraftTypes.ts';
import { SessionSendCoordinator } from '../../../entry/src/main/ets/state/SessionSendCoordinator.ts';
import { LiveSessions } from '../../../entry/src/main/ets/state/LiveSessions.ts';
import * as requestStore from '../../../entry/src/main/ets/state/RequestStore.ts';
import { withSessionChanges } from '../../../entry/src/main/ets/state/SessionUpdates.ts';
import { subSessionDraftId } from '../../../entry/src/main/ets/state/SubSessionDraft.ts';

function select(id, category, value, values) {
  return { id, category, name: id, type: 'select', value, choices: values.map(value => ({ value, name: value })) };
}

function makeCodexKnownOptions() {
  return {
    config: [
      select('model', 'model', 'gpt-5.3-codex', ['gpt-5.3-codex', 'gpt-5.4', 'gpt-4.1']),
      select('reasoning_effort', 'thought_level', 'medium', ['low', 'medium', 'high']),
      select('mode', 'mode', 'default', ['default', 'full-auto']),
    ],
    levels: { 'gpt-5.4': select('reasoning_effort', 'thought_level', 'high', ['medium', 'high', 'xhigh']) },
    noLevels: ['gpt-4.1'],
    remembered: { model: 'gpt-5.3-codex', reasoning_effort: 'high' },
    startMode: 'full-auto',
  };
}

function resolve(picks, prepared = []) {
  const known = makeCodexKnownOptions();
  return resolveDraftSessionConfig(prepared, known.config, picks, known.levels, known.noLevels,
    known.remembered, known.startMode);
}

test('resolveDraftSessionConfig exposes Codex models from agents.options before sessions.prepare finishes', () => {
  const resolved = resolve(new Map());
  const modelOpt = resolved.find((o) => o.category === 'model');
  const effortOpt = resolved.find((o) => o.category === 'thought_level');
  const modeOpt = resolved.find((o) => o.category === 'mode');
  assert.ok(modelOpt);
  assert.equal(modelOpt.value, 'gpt-5.3-codex');
  assert.deepEqual(
    modelOpt.choices.map((c) => c.value),
    ['gpt-5.3-codex', 'gpt-5.4', 'gpt-4.1'],
  );
  assert.equal(effortOpt?.value, 'high');
  assert.equal(modeOpt?.value, 'full-auto');

  // Picking a specific Codex model before first send updates options for sessions.create immediately.
  const picks = new Map([['model', 'gpt-5.4'], ['reasoning_effort', 'xhigh']]);
  const pickedResolved = resolve(picks);
  const wireStart = startValues(pickedResolved, picks);
  assert.equal(wireStart.model, 'gpt-5.4');
  assert.equal(wireStart.reasoning_effort, 'xhigh');
  assert.equal(wireStart.mode, 'full-auto');
});

test('resolveDraftSessionConfig backfills missing model choices when preparedConfig is only partial during startup', () => {
  const resolved = resolve(new Map([['model', 'gpt-5.4']]), [
    select('mode', 'mode', 'default', ['default', 'full-auto']),
    select('model', 'model', '', []),
  ]);
  const modelOpt = resolved.find((o) => o.category === 'model');
  const modeOpt = resolved.find((o) => o.category === 'mode');
  assert.ok(modelOpt);
  assert.equal(modelOpt.value, 'gpt-5.4');
  assert.equal(modelOpt.choices.length, 3);
  assert.equal(modeOpt?.value, 'default');
});

test('the effort the computer answers with stands over the one its model was last seen at', () => {
  const known = {
    config: [
      select('model', 'model', 'opus', ['opus', 'sonnet', 'haiku']),
      select('effort', 'thought_level', 'high', ['low', 'high', 'max']),
    ],
    levels: {
      opus: select('effort', 'thought_level', 'max', ['low', 'high', 'max']),
      sonnet: select('effort', 'thought_level', 'medium', ['low', 'medium']),
    },
  };
  // Both once the session is prepared and before, from the agent's options.
  for (const prepared of [known.config, []]) {
    const show = (picks, noLevels = ['haiku']) =>
      resolveDraftSessionConfig(prepared, known.config, new Map(picks), known.levels, noLevels);
    const effort = (options) => options.find((o) => o.id === 'effort');

    assert.equal(effort(show([]))?.value, 'high');
    assert.equal(startValues(show([]), new Map()).effort, 'high');
    assert.equal(effort(show([['model', 'opus']]))?.value, 'high');
    assert.equal(effort(show([], ['opus']))?.value, 'high');
    assert.equal(effort(show([['effort', 'low']]))?.value, 'low');

    // Another model shows what it was last seen with until the computer answers for it.
    const sonnet = effort(show([['model', 'sonnet']]));
    assert.equal(sonnet?.value, 'medium');
    assert.deepEqual(sonnet?.choices.map((c) => c.value), ['low', 'medium']);
    assert.equal(effort(show([['model', 'haiku']])), undefined);
  }
});

test('a prepared session without its models yet shows the effort of the model picked', () => {
  const mode = select('mode', 'mode', 'default', ['default', 'full-auto']);
  const effort = (picks, prepared) => resolve(new Map(picks), prepared).filter((o) => o.category === 'thought_level')
    .map((o) => [o.value, o.choices.length]);
  const own = select('reasoning_effort', 'thought_level', 'low', ['low', 'medium', 'high']);

  assert.deepEqual(effort([], [mode]), [['high', 3]]);
  assert.deepEqual(effort([], [mode, own]), [['low', 3]]);
  assert.deepEqual(resolve(new Map([['model', 'gpt-5.4']]), [mode, own])
    .find((o) => o.category === 'thought_level')?.choices.map((c) => c.value), ['medium', 'high', 'xhigh']);
  assert.deepEqual(effort([['model', 'gpt-4.1']], [mode, own]), []);
});

test('sanitizeDraftPicks and resolveDraftSessionConfig drop incompatible effort and stale cross-harness picks', () => {
  // Switching from gpt-5.4 (with xhigh effort) to gpt-4.1 (in noLevels) must drop reasoning_effort.
  const picksToNoLevel = new Map([
    ['model', 'gpt-4.1'],
    ['reasoning_effort', 'xhigh'],
  ]);
  const resolvedNoLevel = resolve(picksToNoLevel);
  assert.equal(resolvedNoLevel.find((o) => o.category === 'thought_level'), undefined);
  assert.deepEqual(sanitizeDraftPicks(resolvedNoLevel, picksToNoLevel), { model: 'gpt-4.1' });
  const startNoLevel = startValues(resolvedNoLevel, picksToNoLevel);
  assert.equal(startNoLevel.model, 'gpt-4.1');
  assert.equal('reasoning_effort' in startNoLevel, false);

  // Stale pick from another harness (e.g. claude-opus-4-6) falls back cleanly to Codex's real model.
  const staleHarnessPicks = new Map([
    ['model', 'claude-opus-4-6'],
    ['claude_only_flag', true],
  ]);
  const resolvedAfterStale = resolve(staleHarnessPicks);
  assert.equal(resolvedAfterStale.find((o) => o.category === 'model')?.value, 'gpt-5.3-codex');
  assert.deepEqual(sanitizeDraftPicks(resolvedAfterStale, staleHarnessPicks), {});
  assert.equal(startValues(resolvedAfterStale, staleHarnessPicks).model, 'gpt-5.3-codex');
});

test('a live model list supersedes cached options without guessing a new default', () => {
  const known = makeCodexKnownOptions();
  const live = { ...known.config[0], value: '', choices: [{ value: 'project-only', name: 'Project model' }] };
  const picks = new Map([['model', 'gpt-5.4']]);
  const resolved = resolveDraftSessionConfig([live], known.config, picks);
  assert.deepEqual(resolved, [live]);
  assert.deepEqual(sanitizeDraftPicks(resolved, picks), {});
  assert.deepEqual(resolveDraftSessionConfig([], [], picks), []);
});

test('LiveSessions streams prepared session config updates via session.summary and carries model pick into sessions.create', () => {
  const wire = new LiveSessions('host-1', 'MatePad Host');

  // 1. sessions.prepare returns starting session before Codex finishes model/list.
  const prepReq = wire.prepareSession('codex', '/workspace/app', {});
  assert.equal(prepReq.method, 'sessions.prepare');
  const initialPrep = wire.receive({
    type: 'response',
    id: prepReq.id,
    result: {
      id: 'prep-codex-1',
      agentId: 'codex',
      status: 'starting',
      prepared: { config: [] },
    },
  });
  assert.equal(initialPrep?.preparedSessionId, 'prep-codex-1');
  assert.deepEqual(initialPrep?.preparedConfig, []);

  // 2. Host broadcasts session.summary when Codex finishes initializing its model list.
  const livePrepUpdate = wire.receive({
    type: 'event',
    event: {
      type: 'session.summary',
      rev: 12,
      summary: {
        id: 'prep-codex-1',
        agentId: 'codex',
        projectPath: '/workspace/app',
        status: 'ready',
        updatedAt: 1700000000000,
        prepared: {
          config: [select('model', 'model', 'gpt-5.3-codex', ['gpt-5.3-codex', 'gpt-5.4'])],
        },
      },
    },
  });
  assert.equal(livePrepUpdate?.preparedSessionId, 'prep-codex-1');
  assert.equal(livePrepUpdate?.preparedConfig?.length, 1);
  assert.deepEqual(
    livePrepUpdate?.preparedConfig?.[0].choices.map((c) => c.value),
    ['gpt-5.3-codex', 'gpt-5.4'],
  );
  // Prepared sessions must never leak into visible session lists.
  assert.deepEqual(livePrepUpdate?.sessions, []);
  assert.equal(livePrepUpdate?.summary, undefined);

  // 3. User picks gpt-5.4 before sending first message -> sessions.create carries options + prompt + preparedId.
  const picks = new Map([['model', 'gpt-5.4']]);
  const resolved = resolveDraftSessionConfig(livePrepUpdate.preparedConfig, [], picks);
  const createOptions = startValues(resolved, picks);
  const createReq = wire.createSession('codex', '/workspace/app', createOptions, 'Hello Codex', 'prep-codex-1');
  assert.equal(createReq.method, 'sessions.create');
  assert.deepEqual(createReq.params, {
    agentId: 'codex',
    projectPath: '/workspace/app',
    options: { model: 'gpt-5.4' },
    prompt: [{ type: 'text', text: 'Hello Codex' }],
    preparedId: 'prep-codex-1',
  });
});

test('AppStore tracks prepared session config updates and cleans up on discard/remove/create', async (t) => {
  const rawAppStore = readFileSync(
    new URL('../../../entry/src/main/ets/state/AppStore.ets', import.meta.url),
    'utf8',
  );
  const source = stripTypeScriptTypes(rawAppStore.replace(/^@Observed\r?\n/gm, ''))
    .replace(/^import[\s\S]*?;\r?\n/gm, '')
    .replace(/^export /gm, '');

  const deps = {
    ...kit, ...requestStore, AttachmentDraft, withSessionChanges, HostCallError, HostSessions,
    ...drafts, PreferencesDraftStorage: class { read() { return ''; } async write() {} },
    normalizeLoadedDraft, SessionSendCoordinator, subSessionDraftId,
    currentHostStorageScope: () => 'official', LiveHost: { pairingKey: id => id },
    accountSession: { state: { status: 'signedOut' } }, relayRegions: { setHostRoutePreference() {} },
    deviceInfo: { marketName: 'MatePad Pro', osFullName: 'HarmonyOS' },
    i18n: { System: { getSystemLanguage: () => 'zh-Hans-CN' } },
  };
  const Store = new Function(...Object.keys(deps), source + '\nreturn AppStore;')(...Object.values(deps));
  const store = new Store();
  t.after(() => store.closeConnections());

  const hostId = 'host-pad';
  const rpcCalls = [];

  store.hosts = [{ id: hostId, name: 'Dev Workstation', connection: 'direct', signal: 'connected' }];
  const client = new HostSessions(
    hostId,
    'Dev Workstation',
    async (raw) => {
      const req = JSON.parse(raw);
      rpcCalls.push({ method: req.method, params: req.params });
      let result = {};
      if (req.method === 'sessions.prepare') {
        result = { id: 'prep-1', agentId: 'codex', status: 'starting', prepared: { config: [] } };
      } else if (req.method === 'sessions.create') {
        result = { id: 'sess-created-1', agentId: req.params.agentId, projectPath: req.params.projectPath,
          model: req.params.options.model, status: 'running', updatedAt: Date.now() };
      }
      client.receive({ type: 'response', id: req.id, result });
    },
    (update) => {
      store.receiveUpdate(hostId, update);
    },
  );
  store.clients.set(hostId, client);

  // 1. Prepare returns empty config while Codex is starting.
  const prep = await store.prepareSession(hostId, 'codex', '/workspace/demo', {});
  assert.equal(prep?.id, 'prep-1');
  assert.ok(store.preparedConfigsByKey[hostId + '/prep-1']);
  assert.deepEqual(store.preparedConfigsByKey[hostId + '/prep-1'], []);

  // 2. Live session.summary populates Codex models.
  client.receive({
    type: 'event',
    event: {
      type: 'session.summary',
      rev: 1,
      summary: {
        id: 'prep-1',
        agentId: 'codex',
        status: 'ready',
        updatedAt: Date.now(),
        prepared: {
          config: [select('model', 'model', 'gpt-5.3-codex', ['gpt-5.3-codex', 'gpt-5.4'])],
        },
      },
    },
  });

  assert.equal(store.preparedConfigsByKey[hostId + '/prep-1'][0]?.choices.length, 2);

  // 3. Creating the session sends the chosen model and consumes prepared state.
  const picks = new Map([['model', 'gpt-5.4']]);
  const current = resolveDraftSessionConfig(store.preparedConfigsByKey[hostId + '/prep-1'], [], picks);
  const createdId = await store.createSession(
    hostId,
    'codex',
    '/workspace/demo',
    startValues(current, picks),
    'Implement feature',
    'prep-1',
  );
  assert.equal(createdId, `${hostId}/sess-created-1`);
  assert.equal(store.preparedConfigsByKey[hostId + '/prep-1'], undefined);
  const createCall = rpcCalls.find((c) => c.method === 'sessions.create');
  assert.deepEqual(createCall?.params, {
    agentId: 'codex',
    projectPath: '/workspace/demo',
    options: { model: 'gpt-5.4' },
    prompt: [{ type: 'text', text: 'Implement feature' }],
    preparedId: 'prep-1',
  });

  // 4. Server-side session.removed for a prepared session invalidates its config.
  await store.prepareSession(hostId, 'codex', '/workspace/demo', {});
  assert.ok(store.preparedConfigsByKey[hostId + '/prep-1']);
  client.receive({
    type: 'event',
    event: {
      type: 'session.removed',
      rev: 2,
      sessionId: 'prep-1',
    },
  });
  assert.equal(store.preparedConfigsByKey[hostId + '/prep-1'], undefined);

  await store.prepareSession(hostId, 'codex', '/workspace/demo', {});
  await store.discardSession(hostId, 'prep-1');
  assert.equal(store.preparedConfigsByKey[hostId + '/prep-1'], undefined);
});
