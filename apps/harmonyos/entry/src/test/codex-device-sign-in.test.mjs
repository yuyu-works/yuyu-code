import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import {
  classifyCodexSignInError,
  CODEX_DEVICE_METHOD_ID,
  CODEX_DEVICE_PAGE,
  CODEX_SIGN_IN_ID_MAX_LEN,
  CodexDeviceSignInController,
  CodexSignInTransportError,
  createCodexSignInId,
  matchCodexDeviceSignInCode,
  offersCodexDeviceSignIn,
  supportsCodexDeviceSignIn,
} from '../../../yuyu_kit/src/main/ets/index.ts';
import { parseRichAgentList, parseRichAgentStatus } from '../main/ets/state/HostAgentsProtocol.ts';
import { HostCallError, HostSessions } from '../main/ets/state/HostSessions.ts';
import { LiveSessions } from '../main/ets/state/LiveSessions.ts';
import * as drafts from '../main/ets/state/ComposerDrafts.ts';
import { normalizeLoadedDraft } from '../main/ets/state/DraftTypes.ts';
import * as sends from '../main/ets/state/PendingSend.ts';
import { SessionSendCoordinator } from '../main/ets/state/SessionSendCoordinator.ts';
import { codexSignInSubtitle, codexSignInText } from '../main/ets/yuyu/YuyuCodexSignInText.ts';

function createWireHarness() {
  const sent = [];
  const listeners = new Set();
  const hostSessions = new HostSessions(
    'host-1',
    'Studio Mac',
    async (raw) => {
      sent.push(JSON.parse(raw));
    },
    (update) => {
      if (update.agentSignInLink !== undefined) {
        for (const listener of listeners) listener(update.agentSignInLink);
      }
    },
  );
  const transport = {
    async authenticate(agentId, methodId, signInId) {
      try {
        await hostSessions.call(hostSessions.wire.authenticateAgent(agentId, methodId, signInId));
      } catch (err) {
        if (err instanceof HostCallError) {
          throw new CodexSignInTransportError(err.code, err.message);
        }
        throw err;
      }
    },
    async cancelSignIn(agentId, signInId) {
      await hostSessions.call(hostSessions.wire.cancelAgentSignIn(agentId, signInId));
    },
    subscribeSignInLink(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return { sent, listeners, hostSessions, transport };
}

test('Codex device sign-in requires a delegated agent method and hides entry on legacy hosts', () => {
  const agents = parseRichAgentList([
    // Legacy host without authMethods
    { id: 'codex', name: 'Legacy', state: 'ready', signIn: 'required' },
    // Legacy host advertising terminal-only device auth
    {
      id: 'codex',
      name: 'Terminal',
      state: 'ready',
      signIn: 'required',
      authMethods: [
        { id: 'chat-gpt-device-code', type: 'terminal', command: 'codex login --device-auth' },
      ],
    },
    // Agent method without delegated: true
    {
      id: 'codex',
      name: 'NonDelegated',
      state: 'ready',
      signIn: 'required',
      authMethods: [{ id: 'chat-gpt-device-code', type: 'agent' }],
    },
    // Supported default Codex needing sign-in
    {
      id: 'codex',
      name: 'Current',
      harnessId: 'codex',
      state: 'ready',
      signIn: 'required',
      authMethods: [
        { id: 'api-key', type: 'terminal' },
        { id: 'chat-gpt-device-code', type: 'agent', delegated: true },
      ],
    },
    // Supported custom Codex profile with expired credentials
    {
      id: 'codex~work',
      name: 'Work Codex',
      harnessId: 'codex',
      state: 'ready',
      signIn: 'signed-in',
      credentialExpired: true,
      authMethods: [{ id: 'chat-gpt-device-code', type: 'agent', delegated: true }],
    },
    // Non-Codex harness advertising same method id must not match
    {
      id: 'codex',
      name: 'OtherHarness',
      harnessId: 'other',
      state: 'ready',
      signIn: 'required',
      authMethods: [{ id: 'chat-gpt-device-code', type: 'agent', delegated: true }],
    },
    // Disabled Codex agent
    {
      id: 'codex',
      name: 'Disabled',
      harnessId: 'codex',
      state: 'ready',
      disabled: true,
      signIn: 'required',
      authMethods: [{ id: 'chat-gpt-device-code', type: 'agent', delegated: true }],
    },
    // Already signed in and healthy
    {
      id: 'codex',
      name: 'SignedIn',
      harnessId: 'codex',
      state: 'ready',
      signIn: 'signed-in',
      account: { kind: 'account', label: 'ChatGPT', email: 'dev@example.com' },
      authMethods: [{ id: 'chat-gpt-device-code', type: 'agent', delegated: true }],
    },
    // Uninstalled Codex
    {
      id: 'codex',
      name: 'Missing',
      harnessId: 'codex',
      state: 'not-installed',
      signIn: 'required',
      authMethods: [{ id: 'chat-gpt-device-code', type: 'agent', delegated: true }],
    },
    // Official login disabled on host
    {
      id: 'codex',
      name: 'OfficialOff',
      harnessId: 'codex',
      state: 'ready',
      signIn: 'required',
      officialDisabled: true,
      authMethods: [{ id: 'chat-gpt-device-code', type: 'agent', delegated: true }],
    },
  ]);

  assert.deepEqual(
    agents.map((a) => supportsCodexDeviceSignIn(a)),
    [false, false, false, true, true, false, false, true, true, true],
  );
  assert.deepEqual(
    agents.map((a) => offersCodexDeviceSignIn(a)),
    [false, false, false, true, true, false, false, false, false, false],
  );
  assert.equal(offersCodexDeviceSignIn(agents[3], true), false);
});

test('LiveSessions parses agent.status authMethods and encodes authenticate/cancelSignIn requests', () => {
  const wire = new LiveSessions('host-1', 'Mac');
  const statusUpdate = wire.receive({
    type: 'event',
    event: {
      type: 'agent.status',
      status: {
        id: 'codex~work',
        name: 'Codex Work',
        harnessId: 'codex',
        state: 'ready',
        signIn: 'expired',
        canLogout: false,
        authMethods: [{ id: 'chat-gpt-device-code', type: 'agent', delegated: true }],
      },
    },
  });
  assert.ok(statusUpdate?.richAgentChanged);
  assert.equal(statusUpdate.richAgentChanged.harnessId, 'codex');
  assert.equal(statusUpdate.richAgentChanged.signIn, 'expired');
  assert.equal(supportsCodexDeviceSignIn(statusUpdate.richAgentChanged), true);
  assert.equal(offersCodexDeviceSignIn(statusUpdate.richAgentChanged), true);

  const id = createCodexSignInId();
  assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.ok(id.length <= CODEX_SIGN_IN_ID_MAX_LEN);
  assert.notEqual(id, createCodexSignInId());

  const authReq = wire.authenticateAgent('codex~work', CODEX_DEVICE_METHOD_ID, id);
  assert.equal(authReq.method, 'agents.authenticate');
  assert.deepEqual(authReq.params, {
    agentId: 'codex~work',
    methodId: 'chat-gpt-device-code',
    signInId: id,
  });

  const cancelReq = wire.cancelAgentSignIn('codex~work', id);
  assert.equal(cancelReq.method, 'agents.cancelSignIn');
  assert.deepEqual(cancelReq.params, {
    agentId: 'codex~work',
    signInId: id,
  });
});

test('agents.signInLink validation accepts only the requested attempt, exact official URL, and valid device code', () => {
  const wire = new LiveSessions('host-1', 'Mac');
  const base = {
    type: 'agents.signInLink',
    agentId: 'codex~work',
    signInId: 'attempt-1',
    url: CODEX_DEVICE_PAGE,
    deviceCode: 'TEST-1234',
  };

  const valid4 = wire.receive({ type: 'event', event: base });
  assert.equal(matchCodexDeviceSignInCode(valid4?.agentSignInLink, 'codex~work', 'attempt-1'), 'TEST-1234');

  const valid5 = wire.receive({ type: 'event', event: { ...base, deviceCode: 'ABCD-12345' } });
  assert.equal(matchCodexDeviceSignInCode(valid5?.agentSignInLink, 'codex~work', 'attempt-1'), 'ABCD-12345');

  const rejectedCases = [
    { agentId: 'codex' },
    { signInId: 'stale-attempt' },
    { signInId: undefined },
    { url: `${CODEX_DEVICE_PAGE}?next=elsewhere` },
    { url: `${CODEX_DEVICE_PAGE}#frag` },
    { url: 'https://example.org/codex/device' },
    { url: 'http://auth.openai.com/codex/device' },
    { deviceCode: 'test-1234' },
    { deviceCode: 'TEST-1234\n' },
    { deviceCode: 'TEST-123456' },
    { deviceCode: 'TEST-123' },
    { deviceCode: 'TEST_1234' },
    { deviceCode: undefined },
  ];
  for (const patch of rejectedCases) {
    const upd = wire.receive({ type: 'event', event: { ...base, ...patch } });
    assert.equal(
      matchCodexDeviceSignInCode(upd?.agentSignInLink, 'codex~work', 'attempt-1'),
      null,
      `Expected rejection for patch ${JSON.stringify(patch)}`,
    );
  }
});

test('CodexDeviceSignInController drives full starting -> waiting -> succeeded lifecycle over HostSessions and wipes code', async () => {
  const { sent, listeners, hostSessions, transport } = createWireHarness();
  const phases = [];
  const snapshots = [];
  const controller = new CodexDeviceSignInController(
    'codex~work',
    transport,
    (snap) => {
      phases.push(snap.phase);
      snapshots.push(snap);
    },
    () => 'attempt-live-1',
  );

  const run = controller.start(true, true);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].method, 'agents.authenticate');
  assert.deepEqual(sent[0].params, {
    agentId: 'codex~work',
    methodId: 'chat-gpt-device-code',
    signInId: 'attempt-live-1',
  });
  assert.equal(controller.snapshot().phase, 'starting');
  assert.equal(controller.snapshot().code, null);
  assert.equal(listeners.size, 1);

  // Spoofed/stale events must not transition state
  hostSessions.receive({
    type: 'event',
    event: {
      type: 'agents.signInLink',
      agentId: 'codex',
      signInId: 'attempt-live-1',
      url: CODEX_DEVICE_PAGE,
      deviceCode: 'WRONG-0001',
    },
  });
  hostSessions.receive({
    type: 'event',
    event: {
      type: 'agents.signInLink',
      agentId: 'codex~work',
      signInId: 'other-attempt',
      url: CODEX_DEVICE_PAGE,
      deviceCode: 'WRONG-0002',
    },
  });
  hostSessions.receive({
    type: 'event',
    event: {
      type: 'agents.signInLink',
      agentId: 'codex~work',
      signInId: 'attempt-live-1',
      url: `${CODEX_DEVICE_PAGE}?redirect=https://evil.example`,
      deviceCode: 'ABCD-1234',
    },
  });
  assert.equal(controller.snapshot().phase, 'starting');
  assert.equal(controller.snapshot().code, null);

  // Matching official link + valid code transitions to waiting
  hostSessions.receive({
    type: 'event',
    event: {
      type: 'agents.signInLink',
      agentId: 'codex~work',
      signInId: 'attempt-live-1',
      url: CODEX_DEVICE_PAGE,
      deviceCode: 'ABCD-12345',
    },
  });
  assert.equal(controller.snapshot().phase, 'waiting');
  assert.equal(controller.snapshot().code, 'ABCD-12345');
  assert.equal(controller.snapshot().page, CODEX_DEVICE_PAGE);

  // Second event on same attempt must not overwrite the displayed code
  hostSessions.receive({
    type: 'event',
    event: {
      type: 'agents.signInLink',
      agentId: 'codex~work',
      signInId: 'attempt-live-1',
      url: CODEX_DEVICE_PAGE,
      deviceCode: 'ZZZZ-99999',
    },
  });
  assert.equal(controller.snapshot().code, 'ABCD-12345');

  // Final RPC resolution confirms sign-in and immediately wipes the device code
  hostSessions.receive({ type: 'response', id: sent[0].id, result: null });
  const ok = await run;
  assert.equal(ok, true);
  assert.deepEqual(phases, ['starting', 'waiting', 'succeeded']);
  assert.equal(controller.snapshot().code, null);
  assert.equal(controller.snapshot().attemptId, null);
  assert.equal(listeners.size, 0);
  assert.equal(snapshots[snapshots.length - 1].code, null);
});

test('CodexDeviceSignInController cancels active attempt with scoped signInId and ignores late errors', async () => {
  const { sent, listeners, hostSessions, transport } = createWireHarness();
  const phases = [];
  const controller = new CodexDeviceSignInController(
    'codex',
    transport,
    (snap) => phases.push(snap.phase),
    () => 'attempt-cancel-1',
  );

  const run = controller.start(true, true);
  hostSessions.receive({
    type: 'event',
    event: {
      type: 'agents.signInLink',
      agentId: 'codex',
      signInId: 'attempt-cancel-1',
      url: CODEX_DEVICE_PAGE,
      deviceCode: 'WXYZ-9876',
    },
  });
  assert.equal(controller.snapshot().code, 'WXYZ-9876');

  controller.cancel();
  assert.equal(controller.snapshot().phase, 'cancelled');
  assert.equal(controller.snapshot().code, null);
  assert.equal(controller.snapshot().attemptId, null);
  assert.equal(listeners.size, 0);

  assert.equal(sent.length, 2);
  assert.equal(sent[1].method, 'agents.cancelSignIn');
  assert.deepEqual(sent[1].params, { agentId: 'codex', signInId: 'attempt-cancel-1' });

  // Host replies to cancelSignIn and rejects the aborted authenticate RPC
  hostSessions.receive({ type: 'response', id: sent[1].id, result: null });
  hostSessions.receive({
    type: 'error',
    id: sent[0].id,
    error: { code: 'agent_error', message: 'Codex sign-in was cancelled' },
  });
  const ok = await run;
  assert.equal(ok, false);
  assert.deepEqual(phases, ['starting', 'waiting', 'cancelled']);
});

test('CodexDeviceSignInController handles legacy host unsupported errors, failure retries, and disconnects', async () => {
  // 1. Legacy host error codes -> unsupported
  for (const code of ['unknown_method', 'forbidden', 'invalid_params']) {
    const { sent, hostSessions, transport } = createWireHarness();
    const controller = new CodexDeviceSignInController('codex', transport, () => {}, () => `legacy-${code}`);
    const run = controller.start(true, true);
    hostSessions.receive({
      type: 'error',
      id: sent[0].id,
      error: { code, message: 'Not supported on this host' },
    });
    assert.equal(await run, false);
    assert.equal(controller.snapshot().phase, 'unsupported');
    assert.equal(controller.snapshot().errorCode, code);
    assert.equal(controller.snapshot().code, null);
  }

  // 2. Starting when capability flag says unsupported sends no RPC
  {
    const { sent, transport } = createWireHarness();
    const controller = new CodexDeviceSignInController('codex', transport, () => {});
    assert.equal(await controller.start(true, false), false);
    assert.equal(sent.length, 0);
    assert.equal(controller.snapshot().phase, 'unsupported');
  }

  // 3. Failure followed by retry uses a fresh signInId and rejects stale events
  {
    const { sent, hostSessions, transport } = createWireHarness();
    let seq = 0;
    const controller = new CodexDeviceSignInController('codex', transport, () => {}, () => `attempt-${++seq}`);

    const first = controller.start(true, true);
    hostSessions.receive({
      type: 'error',
      id: sent[0].id,
      error: { code: 'agent_error', message: 'Codex sign-in failed' },
    });
    assert.equal(await first, false);
    assert.equal(controller.snapshot().phase, 'failed');
    assert.equal(controller.snapshot().errorCode, 'agent_error');

    const second = controller.start(true, true);
    assert.equal(sent[1].params.signInId, 'attempt-2');
    // Stale event from attempt-1 must be ignored
    hostSessions.receive({
      type: 'event',
      event: {
        type: 'agents.signInLink',
        agentId: 'codex',
        signInId: 'attempt-1',
        url: CODEX_DEVICE_PAGE,
        deviceCode: 'OLD1-1111',
      },
    });
    assert.equal(controller.snapshot().code, null);

    hostSessions.receive({
      type: 'event',
      event: {
        type: 'agents.signInLink',
        agentId: 'codex',
        signInId: 'attempt-2',
        url: CODEX_DEVICE_PAGE,
        deviceCode: 'NEW2-2222',
      },
    });
    assert.equal(controller.snapshot().code, 'NEW2-2222');
    hostSessions.receive({ type: 'response', id: sent[1].id, result: null });
    assert.equal(await second, true);
    assert.equal(controller.snapshot().phase, 'succeeded');
    assert.equal(controller.snapshot().code, null);
  }

  // 4. Disconnect mid-flow (and non-resumed cancelCalls) transitions to offline and wipes code
  {
    const { sent, hostSessions, transport } = createWireHarness();
    const controller = new CodexDeviceSignInController('codex', transport, () => {}, () => 'attempt-drop');
    const run = controller.start(true, true);
    hostSessions.receive({
      type: 'event',
      event: {
        type: 'agents.signInLink',
        agentId: 'codex',
        signInId: 'attempt-drop',
        url: CODEX_DEVICE_PAGE,
        deviceCode: 'DROP-5555',
      },
    });
    assert.equal(controller.snapshot().code, 'DROP-5555');
    hostSessions.cancelCalls('agents.authenticate');
    assert.equal(await run, false);
    assert.equal(controller.snapshot().phase, 'offline');
    assert.equal(controller.snapshot().code, null);
    assert.equal(sent.length, 1);
  }

  // 5. Direct connection close (HostSessions.close -> host_restarted) also transitions to offline and wipes code
  {
    const { sent, hostSessions, transport } = createWireHarness();
    const controller = new CodexDeviceSignInController('codex', transport, () => {}, () => 'attempt-close');
    const run = controller.start(true, true);
    hostSessions.receive({
      type: 'event',
      event: {
        type: 'agents.signInLink',
        agentId: 'codex',
        signInId: 'attempt-close',
        url: CODEX_DEVICE_PAGE,
        deviceCode: 'CLOS-6666',
      },
    });
    assert.equal(controller.snapshot().code, 'CLOS-6666');
    hostSessions.close();
    assert.equal(await run, false);
    assert.equal(controller.snapshot().phase, 'offline');
    assert.equal(controller.snapshot().errorCode, 'host_restarted');
    assert.equal(controller.snapshot().code, null);
    assert.equal(sent.length, 1);
  }

  assert.deepEqual(classifyCodexSignInError('unknown_method'), { kind: 'unsupported', code: 'unknown_method' });
  assert.deepEqual(classifyCodexSignInError('forbidden'), { kind: 'unsupported', code: 'forbidden' });
  assert.deepEqual(classifyCodexSignInError('transport'), { kind: 'offline', code: 'transport' });
  assert.deepEqual(classifyCodexSignInError('host_restarted'), { kind: 'offline', code: 'host_restarted' });
  assert.deepEqual(classifyCodexSignInError('', 'offline'), { kind: 'offline', code: 'offline' });
  assert.deepEqual(classifyCodexSignInError('', 'host_restarted'), { kind: 'offline', code: 'host_restarted' });
  assert.deepEqual(classifyCodexSignInError('', 'transport'), { kind: 'offline', code: 'transport' });
  assert.deepEqual(classifyCodexSignInError('agent_error', 'failed'), { kind: 'failed', code: 'agent_error' });
});

test('HarmonyOS Codex device sign-in copy stays bilingual and brand-clean', () => {
  const en = codexSignInText('en');
  const zh = codexSignInText('zh-CN');
  assert.notEqual(en.buttonLabel, zh.buttonLabel);
  assert.equal(codexSignInSubtitle('en', 'Codex', 'Mac'), 'Codex on Mac');
  assert.equal(codexSignInSubtitle('zh-CN', 'Codex', 'Mac'), 'Mac 上的 Codex');
  for (const copy of [en, zh]) {
    for (const value of Object.values(copy)) {
      assert.equal(typeof value, 'string');
      assert.ok(value.length > 0);
      assert.doesNotMatch(value, /\bkettu\b/i);
    }
  }
  const parsed = parseRichAgentStatus({
    id: 'codex',
    name: 'Codex',
    state: 'ready',
    signIn: 'required',
    authMethods: [{ id: 'chat-gpt-device-code', type: 'agent', delegated: true }],
  });
  assert.ok(parsed);
  assert.equal(offersCodexDeviceSignIn(parsed), true);
});

function createAppStoreSignInHarness() {
  const source = stripTypeScriptTypes(
    readFileSync(new URL('../main/ets/state/AppStore.ets', import.meta.url), 'utf8').replace(/^@Observed\r?\n/gm, ''),
  )
    .replace(/^import[\s\S]*?;\r?\n/gm, '')
    .replace(/^export /gm, '');

  class StubLiveHost {
    constructor(options, callbacks) {
      this.options = options;
      this.callbacks = callbacks;
    }
    setForeground() {}
    setDesktopLocked() {}
    networkChanged() {}
    disconnect() {}
  }

  const deps = {
    ...kit,
    ...drafts,
    ...sends,
    PreferencesDraftStorage: class { read() { return ''; } async write() {} },
    currentHostStorageScope: () => 'official',
    HostCallError,
    HostSessions,
    normalizeLoadedDraft,
    SessionSendCoordinator,
    LiveHost: StubLiveHost,
    accountSession: { state: { status: 'signedOut', reading: null }, relayToken: async () => null },
    relayRegions: {
      relayOn: false,
      failed() {},
      officialPinOf: () => null,
      mainCredential: async () => null,
      token: async () => null,
      resolveTargets: () => [],
      dialed() {},
      regionPenalty: () => 0,
      resolveEndpoints: () => [],
      noteDrain() {},
    },
    getAppVersionName: () => '0.2.5',
    deviceInfo: { marketName: 'Mate 70', osFullName: 'HarmonyOS' },
    i18n: { System: { getSystemLanguage: () => 'en' } },
  };
  const Store = new Function(...Object.keys(deps), source + '\nreturn AppStore;')(...Object.values(deps));
  const store = new Store();
  const hostId = 'h1';
  const host = {
    id: hostId,
    hostKey: hostId,
    name: 'Studio Mac',
    platform: 'darwin',
    version: '0.2.5',
    route: 'direct',
    addresses: [],
  };
  const sent = [];
  const client = new HostSessions(
    hostId,
    host.name,
    async (raw) => { sent.push(JSON.parse(raw)); },
    (update) => store.receiveUpdate(hostId, update),
  );
  const link = store.newLink(hostId);
  store.savedHosts.set(hostId, host);
  store.connections.set(hostId, link);
  store.clients.set(hostId, client);
  store.showHost(host, 'connected');
  store.scheduleNotificationSync = () => {};
  for (const method of [
    'refreshCommands', 'refreshAgentOptions', 'refreshHostAgents', 'refreshHostProjects', 'refreshHostModelProviders', 'syncRelayPrefer',
    'loadHostList', 'refreshTasks', 'refreshRoutines', 'refreshWorkflows', 'refreshBots',
    'refreshSshServers', 'refreshAgentInbox', 'refreshPendingDiscovery', 'refreshHostSettings',
    'refreshHostRemoteStatus', 'refreshStarState', 'reconcileHostUpdateOnConnect', 'refreshDevices',
  ]) {
    store[method] = async () => {};
  }
  return { store, hostId, host, link, client, sent };
}

test('AppStore onState offline/unreachable cancels pending agents.authenticate while reconnecting preserves it', async () => {
  const pendingAuthCalls = (client) =>
    Array.from(client.calls.values()).filter((call) => call.method === 'agents.authenticate').length;
  const settleSessionShows = async (client, sent) => {
    for (const req of sent) {
      if (req.method === 'sessions.show' && client.calls.has(req.id)) {
        client.receive({ type: 'response', id: req.id, result: null });
      }
    }
    await new Promise((resolve) => setImmediate(resolve));
  };

  // 1. Both offline and unreachable clear HostSessions.calls immediately and leave nothing dangling across resumed reconnects.
  for (const signal of ['offline', 'unreachable']) {
    const { store, hostId, host, link, client, sent } = createAppStoreSignInHarness();
    const controller = new CodexDeviceSignInController(
      'codex',
      {
        authenticate: (agentId, methodId, signInId) => store.authenticateHostAgent(hostId, agentId, methodId, signInId),
        cancelSignIn: (agentId, signInId) => store.cancelHostAgentSignIn(hostId, agentId, signInId),
        subscribeSignInLink: (listener) => store.subscribeAgentSignInLink(hostId, listener),
      },
      () => {},
      () => `attempt-${signal}`,
    );

    const run = controller.start(true, true);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].method, 'agents.authenticate');
    assert.equal(client.calls.size, 1);

    link.callbacks.onState(signal);
    controller.handleConnectionChange(false);

    assert.equal(client.calls.size, 0, `${signal} must clear pending agents.authenticate from HostSessions.calls`);
    assert.equal(await run, false);
    assert.equal(controller.snapshot().phase, 'offline');
    assert.equal(sent.length, 1, `${signal} must not send agents.cancelSignIn while offline`);

    // A later resumed reconnect must not find any lingering agents.authenticate call.
    link.callbacks.onConnected(host, true, 'dev-1');
    assert.equal(pendingAuthCalls(client), 0);
    await settleSessionShows(client, sent);
    assert.equal(client.calls.size, 0);
  }

  // 2. Brief reconnecting keeps the pending agents.authenticate call alive so resumed reconnect can complete sign-in.
  {
    const { store, hostId, host, link, client, sent } = createAppStoreSignInHarness();
    const pending = store.authenticateHostAgent(hostId, 'codex', CODEX_DEVICE_METHOD_ID, 'attempt-resume');
    assert.equal(client.calls.size, 1);
    link.callbacks.onState('reconnecting');
    assert.equal(client.calls.size, 1, 'reconnecting should keep pending authenticate call for session resume');
    link.callbacks.onConnected(host, true, 'dev-1');
    client.receive({ type: 'response', id: sent[0].id, result: null });
    await pending;
    assert.equal(pendingAuthCalls(client), 0);
    await settleSessionShows(client, sent);
    assert.equal(client.calls.size, 0);
  }
});

test('AppStore cancelHostAgentSignIn clears pending agents.authenticate while reconnecting, on cancel failure, and without aborting retries', async () => {
  // 1. Cancel / dismiss while reconnecting (host not online): clears local pending authenticate without sending cancelSignIn.
  {
    const { store, hostId, link, client, sent } = createAppStoreSignInHarness();
    const authPromise = store.authenticateHostAgent(hostId, 'codex', CODEX_DEVICE_METHOD_ID, 'attempt-reconn');
    assert.equal(client.calls.size, 1);
    link.callbacks.onState('reconnecting');
    assert.equal(store.hostOnline(hostId), false);

    await store.cancelHostAgentSignIn(hostId, 'codex', 'attempt-reconn');
    assert.equal(client.calls.size, 0, 'cancel while reconnecting must clear pending agents.authenticate');
    assert.equal(sent.length, 1);
    await assert.rejects(authPromise, /offline/);
  }

  // 2. Online cancel when older host rejects agents.cancelSignIn: pending agents.authenticate is still cleared.
  {
    const { store, hostId, client, sent } = createAppStoreSignInHarness();
    const authPromise = store.authenticateHostAgent(hostId, 'codex', CODEX_DEVICE_METHOD_ID, 'attempt-legacy-cancel');
    assert.equal(client.calls.size, 1);

    const cancelPromise = store.cancelHostAgentSignIn(hostId, 'codex', 'attempt-legacy-cancel');
    // Local authenticate call is already cleared synchronously while cancelSignIn is in flight.
    await assert.rejects(authPromise, /offline/);
    assert.equal(sent.length, 2);
    assert.equal(sent[1].method, 'agents.cancelSignIn');

    client.receive({
      type: 'error',
      id: sent[1].id,
      error: { code: 'unknown_method', message: 'Unknown method: agents.cancelSignIn' },
    });
    await assert.rejects(cancelPromise, HostCallError);
    assert.equal(client.calls.size, 0);
  }

  // 3. Immediate retry while an earlier agents.cancelSignIn is still in flight keeps the new authenticate call intact.
  {
    const { store, hostId, client, sent } = createAppStoreSignInHarness();
    const first = store.authenticateHostAgent(hostId, 'codex', CODEX_DEVICE_METHOD_ID, 'attempt-1');
    const cancelFirst = store.cancelHostAgentSignIn(hostId, 'codex', 'attempt-1');
    await assert.rejects(first, /offline/);

    const retry = store.authenticateHostAgent(hostId, 'codex', CODEX_DEVICE_METHOD_ID, 'attempt-2');
    assert.equal(sent.length, 3);
    assert.equal(sent[2].method, 'agents.authenticate');
    assert.equal(sent[2].params.signInId, 'attempt-2');

    // Earlier cancelSignIn completes after retry started; retry must stay pending until its own response arrives.
    client.receive({ type: 'response', id: sent[1].id, result: null });
    await cancelFirst;
    assert.equal(client.calls.size, 1);

    client.receive({ type: 'response', id: sent[2].id, result: null });
    await retry;
    assert.equal(client.calls.size, 0);
  }
});


test('AppStore onDisconnect mid-flow classifies HostSessions.close host_restarted as offline and wipes code', async () => {
  const { store, hostId, link, client, sent } = createAppStoreSignInHarness();
  const controller = new CodexDeviceSignInController(
    'codex',
    {
      authenticate: (agentId, methodId, signInId) => store.authenticateHostAgent(hostId, agentId, methodId, signInId),
      cancelSignIn: (agentId, signInId) => store.cancelHostAgentSignIn(hostId, agentId, signInId),
      subscribeSignInLink: (listener) => store.subscribeAgentSignInLink(hostId, listener),
    },
    () => {},
    () => 'attempt-ondisconnect',
  );

  const run = controller.start(true, true);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].method, 'agents.authenticate');

  client.receive({
    type: 'event',
    event: {
      type: 'agents.signInLink',
      agentId: 'codex',
      signInId: 'attempt-ondisconnect',
      url: CODEX_DEVICE_PAGE,
      deviceCode: 'DISC-7777',
    },
  });
  assert.equal(controller.snapshot().phase, 'waiting');
  assert.equal(controller.snapshot().code, 'DISC-7777');

  // Direct onDisconnect -> closeClient -> HostSessions.close() rejects with host_restarted.
  link.callbacks.onDisconnect();
  assert.equal(await run, false);
  assert.equal(controller.snapshot().phase, 'offline');
  assert.equal(controller.snapshot().errorCode, 'host_restarted');
  assert.equal(controller.snapshot().code, null);
  assert.equal(sent.length, 1);
});
