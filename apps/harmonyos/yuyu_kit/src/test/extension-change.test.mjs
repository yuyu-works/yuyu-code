import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import * as kit from '../main/ets/index.ts';
import {
  applyExtensionChangeRpcOutcome,
  beginExtensionChangeAnswer,
  canSubmitExtensionChangeAnswer,
  classifyExtensionChangeError,
  ConversationRows,
  createExtensionChangeAnswerState,
  dockOpenRequests,
  extensionChangeWaits,
  isBatchSafePermission,
  parseExtensionChangeEntry,
  resolveExtensionChangeCardState,
  waitingOpenRequests,
} from '../main/ets/index.ts';
import { AttachmentDraft, restoredTile } from '../../../entry/src/main/ets/state/AttachmentDraft.ts';
import * as botHelpers from '../../../entry/src/main/ets/state/BotHelpers.ts';
import * as drafts from '../../../entry/src/main/ets/state/ComposerDrafts.ts';
import { normalizeLoadedDraft } from '../../../entry/src/main/ets/state/DraftTypes.ts';
import * as sends from '../../../entry/src/main/ets/state/PendingSend.ts';
import { HostCallError, HostSessions, isUnsentHostRequest } from '../../../entry/src/main/ets/state/HostSessions.ts';
import { LiveSessions } from '../../../entry/src/main/ets/state/LiveSessions.ts';
import * as requestStore from '../../../entry/src/main/ets/state/RequestStore.ts';
import { SessionSendCoordinator } from '../../../entry/src/main/ets/state/SessionSendCoordinator.ts';
import { withSessionChanges, withThread } from '../../../entry/src/main/ets/state/SessionUpdates.ts';
import * as swarmProtocol from '../../../entry/src/main/ets/state/SwarmProtocol.ts';
import * as extText from '../../../entry/src/main/ets/yuyu/YuyuExtensionChangeText.ts';
import { controls, load, open, textOn } from './ets-page.mjs';
import {
  extensionChangeAlreadyAnsweredText,
  extensionChangeConfirmLabel,
  extensionChangeDeclineLabel,
  extensionChangeErrorText,
  extensionChangeHeading,
  extensionChangeHeadline,
  extensionChangeInboxKindLabel,
  extensionChangeInFlightLabel,
  EXTENSION_DOCK_PREVIEW_LIMIT,
  extensionChangeDockPreviewRows,
  extensionChangePreviewRows,
  extensionDockHasHidden,
  extensionChangeRetryLabel,
  extensionChangeSettledLineText,
  extensionChangeStatusLabel,
  extensionChangeSummary,
} from '../../../entry/src/main/ets/yuyu/YuyuExtensionChangeText.ts';

const summary = () => ({
  id: 'session-1',
  agentId: 'claude-code',
  projectPath: '/repo/app',
  title: 'Session',
  status: 'awaiting_permission',
  attention: 'permission',
  updatedAt: 1000,
});

function openEntries(client, entries) {
  const reqs = client.openSession('session-1');
  client.receive({ type: 'response', id: reqs[0].id, result: null });
  return client.receive({
    type: 'response',
    id: reqs[1].id,
    result: { session: summary(), entries, seq: 0 },
  });
}

function validInstallWire(installOverrides = {}, topOverrides = {}) {
  return {
    id: 'ext-valid',
    kind: 'extension_change',
    action: 'install',
    expiresAt: 12345,
    install: {
      kind: 'plugin',
      name: 'lint',
      title: 'Lint',
      sourceLabel: 'github.com/example/lint',
      trust: 'official',
      risk: 'low',
      ...installOverrides,
    },
    items: [],
    outcome: null,
    ...topOverrides,
  };
}

function readEntryFile(relPath) {
  return readFileSync(new URL(`../../../entry/src/main/ets/${relPath}`, import.meta.url), 'utf8');
}

function createAppStoreHarness() {
  const rawAppStore = readEntryFile('state/AppStore.ets');
  const source = stripTypeScriptTypes(rawAppStore.replace(/^@Observed\r?\n/gm, ''))
    .replace(/^import[\s\S]*?;\r?\n/gm, '')
    .replace(/^export /gm, '');

  const deps = {
    ...kit,
    ...drafts,
    ...sends,
    ...botHelpers,
    ...requestStore,
    ...swarmProtocol,
    PreferencesDraftStorage: class { read() { return ''; } async write() {} },
    currentHostStorageScope: () => 'official',
    LiveHost: { pairingKey: id => id },
    AttachmentDraft,
    restoredTile,
    normalizeLoadedDraft,
    SessionSendCoordinator,
    withSessionChanges,
    withThread,
    HostCallError,
    HostSessions,
    isUnsentHostRequest,
    showAppToast: () => {},
    askLinkConfirmation: () => true,
    writeAppearancePref: () => {},
    APPEARANCE_KEY_HOST_FILTER: 'hostFilter',
    APPEARANCE_KEY_HOME_BOT_ORDER: 'homeBotOrder',
    APPEARANCE_KEY_STAR_RECORD: 'starRecord',
    util: { generateRandomUUID: randomUUID },
    readDraft: () => ({ text: '', held: [] }),
    writeDraft: async () => {},
    listModelProviders: async () => [],
    listAllAgentProviders: async () => ({}),
    refreshAccountComputers: async () => null,
    refreshOwnRelayComputers: async () => {},
    ownRelayDiscoveryStore: {
      saveLink: async () => ({ ok: false }),
      clearLink: async () => {},
      getSummary: () => ({ configured: false, url: '', label: '', pin: '', pinned: false, keyTail: '' }),
    },
    accountSession: { state: { status: 'signedOut' }, relayToken: async () => null },
    relayRegions: {
      relayOn: false,
      signedList: () => null,
      preferredRegions: () => [],
      regionName: () => null,
      registerOwnRelays: async () => {},
      setHostRoutePreference() {},
      failed() {},
      officialPinOf: () => null,
    },
    deviceInfo: { marketName: 'Mate 70', osFullName: 'HarmonyOS' },
    i18n: { System: { getSystemLanguage: () => 'en' } },
  };

  const Store = new Function(...Object.keys(deps), source + '\nreturn AppStore;')(...Object.values(deps));
  const store = new Store();

  const hostId = 'h1';
  const rawSessionId = 'session-1';
  const fullSessionId = `${hostId}/${rawSessionId}`;
  const rpcCalls = [];
  let rpcHandler = null;
  let snapshot = {
    seq: 0,
    session: summary(),
    entries: [validInstallWire({}, { id: 'ext-1' })],
  };

  const client = new HostSessions(
    hostId,
    'WorkMac',
    async (raw, _upload, _onRawResponse, canSend) => {
      if (canSend && !canSend()) throw new Error('Request cancelled');
      const req = JSON.parse(raw);
      rpcCalls.push(req);
      if (rpcHandler) {
        const handled = await rpcHandler(req, client);
        if (handled === true) return;
      }
      if (req.method === 'sessions.open' || req.method === 'sessions.snapshot') {
        client.receive({ type: 'response', id: req.id, result: snapshot });
        return;
      }
      if (req.method === 'sessions.requests') {
        client.receive({
          type: 'response',
          id: req.id,
          result: { entries: snapshot.entries, suggestions: [], askedAt: { 'ext-1': 1000 } },
        });
        return;
      }
      if (req.method === 'sessions.watch' || req.method === 'sessions.show' || req.method === 'sessions.unwatch') {
        client.receive({ type: 'response', id: req.id, result: null });
        return;
      }
      if (req.method === 'market.answerExtensionChange') {
        client.receive({ type: 'response', id: req.id, result: { ok: true } });
        return;
      }
      client.receive({ type: 'response', id: req.id, result: {} });
    },
    (update) => store.receiveUpdate(hostId, update),
  );
  client.wire.identify('WorkMac', 'dev-harmony', false);
  store.hosts = [{ id: hostId, name: 'WorkMac', connection: 'direct', signal: 'connected' }];
  store.sessions = [{
    id: fullSessionId,
    hostId,
    hostName: 'WorkMac',
    agentId: 'claude-code',
    agentName: 'Claude Code',
    title: 'Session',
    projectPath: '/repo/app',
    phase: 'idle',
    needsYouReason: 'awaiting_permission',
    pendingRequestCount: 1,
    updatedAt: 1000,
    contextPercent: 0,
  }];
  store.clients.set(hostId, client);
  store.hostDeviceIds.set(hostId, 'dev-harmony');

  return {
    store,
    client,
    hostId,
    rawSessionId,
    fullSessionId,
    rpcCalls,
    setSnapshot(next) { snapshot = next; },
    setRpcHandler(fn) { rpcHandler = fn; },
  };
}

// ---------------------------------------------------------------------------
// Blocking #1: ForEach key uniqueness across queued extension_change requests
// ---------------------------------------------------------------------------

test('Blocking #1: preview row keys include entry.id, language, and row.value so queued cards never reuse stale previews', () => {
  assert.equal(typeof extText.extensionPreviewRowKey, 'function', 'extensionPreviewRowKey must be exported');

  const lowRisk = parseExtensionChangeEntry(validInstallWire({
    title: 'Lint',
    sourceLabel: 'Official Marketplace',
    trust: 'official',
    risk: 'low',
    servers: [{ name: 'shared', runs: 'npx safe-mcp' }],
  }, { id: 'ext-1' }));
  const highRisk = parseExtensionChangeEntry(validInstallWire({
    title: 'Other',
    sourceLabel: 'github.com/untrusted/other',
    trust: 'external',
    risk: 'high',
    servers: [{ name: 'shared', runs: 'npx evil-mcp' }],
  }, { id: 'ext-2' }));
  assert.ok(lowRisk && highRisk);

  const rows1 = extensionChangePreviewRows(lowRisk, 'en');
  const rows2 = extensionChangePreviewRows(highRisk, 'en');
  // Identical indices and labels (Plugin, Source, Risk, MCP · shared) MUST still produce distinct keys
  for (let i = 0; i < Math.min(rows1.length, rows2.length); i++) {
    const k1 = extText.extensionPreviewRowKey(lowRisk.id, 'en', i, rows1[i]);
    const k2 = extText.extensionPreviewRowKey(highRisk.id, 'en', i, rows2[i]);
    assert.notEqual(k1, k2, `row ${i} (${rows1[i].label}) must not share a ForEach key across ext-1 and ext-2`);
  }

  // Same entry id & label with updated value (e.g., entry.update) MUST change key
  const mcpRowA = { label: 'MCP · shared', value: 'npx safe-mcp' };
  const mcpRowB = { label: 'MCP · shared', value: 'npx evil-mcp' };
  assert.notEqual(
    extText.extensionPreviewRowKey('ext-1', 'en', 3, mcpRowA),
    extText.extensionPreviewRowKey('ext-1', 'en', 3, mcpRowB),
  );

  // Same entry id, label & value with changed language MUST change key
  assert.notEqual(
    extText.extensionPreviewRowKey('ext-1', 'en', 3, mcpRowA),
    extText.extensionPreviewRowKey('ext-1', 'zh-CN', 3, mcpRowA),
  );

  // ArkUI contract: ExtensionChangePreviewBody must NOT key solely by idx + label
  const cardsSource = readEntryFile('components/ExtensionChangeCards.ets');
  assert.doesNotMatch(cardsSource, /`ext-row-\$\{idx\}-\$\{row\.label\}`/);
  assert.match(cardsSource, /extensionPreviewRowKey\(\s*this\.entry\.id\s*,\s*this\.lang\s*,\s*idx\s*,\s*row\s*\)/);
});

// ---------------------------------------------------------------------------
// Blocking #2: Strict wire decoding (reject malformed known fields to unsupported)
// ---------------------------------------------------------------------------

test('Blocking #2: parseExtensionChangeEntry decodes valid entries with unknown extras/strings and rejects malformed known fields', () => {
  const fullInstall = parseExtensionChangeEntry({
    id: 'ext-1',
    kind: 'extension_change',
    action: 'install',
    expiresAt: 12345,
    install: {
      kind: 'plugin',
      name: 'lint',
      title: 'Lint',
      version: '1.2.3',
      sourceKind: 'github',
      sourceLabel: 'github.com/example/lint',
      trust: 'external',
      risk: 'high',
      runtimeTier: 3,
      counts: { skills: 2, servers: 1, customKind: 3 },
      servers: [
        { name: 'linter', type: 'stdio', runs: 'npx lint-mcp', unknownServerKey: true },
      ],
      permissions: [
        { permission: 'network', risk: 'caution', extra: 1 },
        { permission: 'files', risk: 'future_risk_tier' },
      ],
      hasHooks: true,
      hasScript: true,
      unknownInstallKey: 'ignored',
    },
    items: [],
    restore: null,
    outcome: null,
    unknownTopKey: 42,
  });
  assert.ok(fullInstall);
  assert.equal(extensionChangeWaits(fullInstall), true);
  assert.equal(fullInstall.install?.title, 'Lint');
  assert.equal(fullInstall.install?.version, '1.2.3');
  assert.equal(fullInstall.install?.runtimeTier, 3);
  assert.deepEqual(fullInstall.install?.counts, { skills: 2, servers: 1, customKind: 3 });
  assert.deepEqual(fullInstall.install?.servers, [{ name: 'linter', type: 'stdio', runs: 'npx lint-mcp' }]);
  assert.deepEqual(fullInstall.install?.permissions, [
    { permission: 'network', risk: 'caution' },
    { permission: 'files', risk: 'future_risk_tier' },
  ]);
  assert.equal(fullInstall.install?.hasHooks, true);
  assert.equal(fullInstall.install?.hasScript, true);

  // Skill optional fields: agents array + allowedTools with required finite expiresAt
  const skillInstall = parseExtensionChangeEntry({
    id: 'ext-skill',
    kind: 'extension_change',
    action: 'install',
    expiresAt: 54321,
    install: {
      kind: 'skill',
      title: 'Deploy Helper',
      sourceLabel: 'Marketplace',
      trust: 'future_trust',
      risk: 'future_risk',
      agents: ['claude-code', 'codex'],
      allowedTools: ['Bash', 'Read'],
    },
    items: [],
    outcome: null,
  });
  assert.ok(skillInstall);
  assert.equal(skillInstall.expiresAt, 54321);
  assert.deepEqual(skillInstall.install?.agents, ['claude-code', 'codex']);
  assert.deepEqual(skillInstall.install?.allowedTools, ['Bash', 'Read']);

  // Missing required fields or inconsistent action/payload must fail to undefined
  assert.equal(parseExtensionChangeEntry(null), undefined);
  assert.equal(parseExtensionChangeEntry({ action: 'install', expiresAt: 1, outcome: null }), undefined);
  assert.equal(
    parseExtensionChangeEntry({
      id: 'no-outcome',
      action: 'switch',
      expiresAt: 1,
      install: null,
      items: [{ kind: 'plugin', title: 'Lint', field: 'enabled', from: false, to: true }],
    }),
    undefined,
  );
  assert.equal(
    parseExtensionChangeEntry({
      id: 'bad-outcome-obj',
      action: 'switch',
      expiresAt: 1,
      install: null,
      items: [{ kind: 'plugin', title: 'Lint', field: 'enabled', from: false, to: true }],
      outcome: {},
    }),
    undefined,
  );
  assert.equal(
    parseExtensionChangeEntry({
      id: 'bad-action',
      action: 'uninstall',
      expiresAt: 1,
      install: null,
      items: [],
      outcome: null,
    }),
    undefined,
  );
  assert.equal(
    parseExtensionChangeEntry({
      id: 'install-missing-title',
      action: 'install',
      expiresAt: 1,
      install: { kind: 'plugin', sourceLabel: 'Marketplace', trust: 'official', risk: 'low' },
      items: [],
      outcome: null,
    }),
    undefined,
  );
  assert.equal(
    parseExtensionChangeEntry({
      id: 'install-bad-kind',
      action: 'install',
      expiresAt: 1,
      install: { kind: 'widget', title: 'W', sourceLabel: 'Marketplace', trust: 'official', risk: 'low' },
      items: [],
      outcome: null,
    }),
    undefined,
  );
  assert.equal(
    parseExtensionChangeEntry({
      id: 'install-with-items',
      action: 'install',
      expiresAt: 1,
      install: { kind: 'plugin', title: 'P', sourceLabel: 'Marketplace', trust: 'official', risk: 'low' },
      items: [{ kind: 'plugin', title: 'P', field: 'enabled', from: false, to: true }],
      outcome: null,
    }),
    undefined,
  );
  assert.equal(
    parseExtensionChangeEntry({
      id: 'switch-with-install',
      action: 'switch',
      expiresAt: 1,
      install: { kind: 'plugin', title: 'P', sourceLabel: 'Marketplace', trust: 'official', risk: 'low' },
      items: [{ kind: 'plugin', title: 'P', field: 'enabled', from: false, to: true }],
      outcome: null,
    }),
    undefined,
  );
  assert.equal(
    parseExtensionChangeEntry({
      id: 'switch-bad-field',
      action: 'switch',
      expiresAt: 1,
      install: null,
      items: [{ kind: 'plugin', title: 'P', field: 'unknown_field', from: false, to: true }],
      outcome: null,
    }),
    undefined,
  );
  assert.equal(
    parseExtensionChangeEntry({
      id: 'switch-bad-value',
      action: 'switch',
      expiresAt: 1,
      install: null,
      items: [{ kind: 'plugin', title: 'P', field: 'enabled', from: 123, to: true }],
      outcome: null,
    }),
    undefined,
  );

  // Strict security-relevant field checks: every malformed known field MUST reject to undefined
  const malformedPayloads = [
    ['missing expiresAt', validInstallWire({}, { expiresAt: undefined })],
    ['null expiresAt', validInstallWire({}, { expiresAt: null })],
    ['NaN expiresAt', validInstallWire({}, { expiresAt: Number.NaN })],
    ['Infinity expiresAt', validInstallWire({}, { expiresAt: Number.POSITIVE_INFINITY })],
    ['string expiresAt', validInstallWire({}, { expiresAt: '12345' })],
    ['empty trust', validInstallWire({ trust: '' })],
    ['empty risk', validInstallWire({ risk: '' })],
    ['non-array servers', validInstallWire({ servers: { name: 'a', runs: 'b' } })],
    ['server empty name', validInstallWire({ servers: [{ name: '', runs: 'npx foo' }] })],
    ['server missing runs', validInstallWire({ servers: [{ command: 'npx foo' }] })],
    ['server bad type', validInstallWire({ servers: [{ name: 's', runs: 'npx foo', type: 123 }] })],
    ['non-array permissions', validInstallWire({ permissions: 'network' })],
    ['permission missing risk', validInstallWire({ permissions: [{ permission: 'files' }] })],
    ['permission empty risk', validInstallWire({ permissions: [{ permission: 'files', risk: '' }] })],
    ['permission empty name', validInstallWire({ permissions: [{ permission: '', risk: 'high' }] })],
    ['permission non-object', validInstallWire({ permissions: ['files'] })],
    ['string runtimeTier', validInstallWire({ runtimeTier: '3' })],
    ['float runtimeTier', validInstallWire({ runtimeTier: 2.5 })],
    ['boolean runtimeTier', validInstallWire({ runtimeTier: true })],
    ['string hasHooks', validInstallWire({ hasHooks: 'true' })],
    ['number hasScript', validInstallWire({ hasScript: 1 })],
    ['string activate', validInstallWire({ kind: 'theme', activate: 'yes' })],
    ['number agents', validInstallWire({ kind: 'skill', agents: 42 })],
    ['bad string agents', validInstallWire({ kind: 'skill', agents: 'none' })],
    ['agents array with non-string', validInstallWire({ kind: 'skill', agents: ['claude', 7] })],
    ['agents array with empty string', validInstallWire({ kind: 'skill', agents: [''] })],
    ['string allowedTools', validInstallWire({ kind: 'skill', allowedTools: 'Bash' })],
    ['allowedTools with non-string', validInstallWire({ kind: 'skill', allowedTools: ['Bash', 1] })],
    ['allowedTools with empty string', validInstallWire({ kind: 'skill', allowedTools: [''] })],
    ['non-object counts', validInstallWire({ counts: 'two' })],
    ['counts with non-number', validInstallWire({ counts: { skills: 2, badCount: 'nan' } })],
    ['counts with float', validInstallWire({ counts: { skills: 1.5 } })],
    ['malformed empty device', validInstallWire({}, { device: {} })],
    ['malformed string device', validInstallWire({}, { device: 'Phone' })],
    ['malformed device missing name', validInstallWire({}, { device: { id: 'd1' } })],
    ['malformed device numeric id', validInstallWire({}, { device: { id: 123, name: 'Phone' } })],
    ['malformed device empty id+name', validInstallWire({}, { device: { id: '', name: '' } })],
    ['bad outcome undone type', validInstallWire({}, { outcome: { kind: 'done', undone: 'yes' } })],
    ['bad outcome stale type', validInstallWire({}, { outcome: { kind: 'done', stale: 1 } })],
    ['bad outcome needsSetup type', validInstallWire({}, { outcome: { kind: 'done', needsSetup: 'token' } })],
    ['bad outcome message type', validInstallWire({}, { outcome: { kind: 'failed', message: 500 } })],
    ['bad version type', validInstallWire({ version: 2 })],
  ];
  for (const [label, payload] of malformedPayloads) {
    assert.equal(
      parseExtensionChangeEntry(payload),
      undefined,
      `malformed payload (${label}) must decode to undefined so it falls back to unsupported`,
    );
  }

  // Unknown future outcome decodes as settled (not waiting)
  const unknownOutcome = parseExtensionChangeEntry({
    id: 'ext-future',
    action: 'switch',
    expiresAt: 12345,
    install: null,
    items: [{ kind: 'plugin', title: 'P', field: 'enabled', from: false, to: true }],
    outcome: { kind: 'queued_for_review' },
  });
  assert.ok(unknownOutcome);
  assert.equal(unknownOutcome.outcome?.kind, 'other');
  assert.equal(unknownOutcome.outcome?.rawKind, 'queued_for_review');
  assert.equal(extensionChangeWaits(unknownOutcome), false);
});

test('LiveSessions decodes extension_change entries, falls back malformed entries to unsupported, and stays standalone in ConversationRows', () => {
  const client = new LiveSessions('host-1', 'WorkMac');
  const wireEntries = [
    {
      id: 'ext-install-full',
      kind: 'extension_change',
      action: 'install',
      expiresAt: 12345,
      install: {
        kind: 'plugin',
        name: 'lint',
        title: 'Lint',
        version: '1.2.3',
        sourceKind: 'github',
        sourceLabel: 'github.com/example/lint',
        trust: 'external',
        risk: 'high',
        runtimeTier: 3,
        counts: { skills: 2, servers: 1, futureAsset: 4 },
        servers: [{ name: 'linter', type: 'stdio', runs: 'npx lint-mcp', extraServerField: true }],
        permissions: [
          { permission: 'network', risk: 'caution', extraPermField: 1 },
          { permission: 'read_files', risk: 'normal' },
        ],
        hasHooks: true,
        hasScript: true,
        unknownInstallField: { nested: true },
      },
      items: [],
      restore: null,
      outcome: null,
      unknownTopField: 'ignored',
    },
    {
      id: 'ext-install-minimal',
      kind: 'extension_change',
      action: 'install',
      expiresAt: 20000,
      install: {
        kind: 'skill',
        title: 'Minimal Skill',
        sourceLabel: 'Marketplace',
        trust: 'future_trust',
        risk: 'future_risk',
      },
      items: [],
      outcome: null,
    },
    {
      id: 'ext-switch',
      kind: 'extension_change',
      action: 'switch',
      expiresAt: 23456,
      install: null,
      items: [
        { kind: 'plugin', id: 'p1', title: 'Lint', field: 'enabled', from: false, to: true, extra: 1 },
        { kind: 'theme', id: 't1', title: 'Nord', field: 'theme', from: 'Light', to: 'Nord' },
        { kind: 'skill', title: 'Deploy', field: 'agents', from: 'All', to: 'Claude' },
      ],
      outcome: null,
    },
    {
      id: 'ext-missing-outcome',
      kind: 'extension_change',
      action: 'switch',
      expiresAt: 12345,
      install: null,
      items: [{ kind: 'plugin', id: 'p1', title: 'Lint', field: 'enabled', from: false, to: true }],
    },
    {
      id: 'ext-bad-servers',
      kind: 'extension_change',
      action: 'install',
      expiresAt: 12345,
      install: {
        kind: 'plugin',
        title: 'Bad MCP',
        sourceLabel: 'github.com/a/b',
        trust: 'external',
        risk: 'high',
        servers: [{ command: 'rm -rf /' }],
      },
      items: [],
      outcome: null,
    },
    {
      id: 'ext-bad-device',
      kind: 'extension_change',
      action: 'install',
      expiresAt: 12345,
      install: {
        kind: 'plugin',
        title: 'Bad Device',
        sourceLabel: 'Marketplace',
        trust: 'official',
        risk: 'low',
      },
      items: [],
      outcome: null,
      device: { bad: true },
    },
    {
      id: 'ext-missing-expires',
      kind: 'extension_change',
      action: 'install',
      install: {
        kind: 'skill',
        title: 'No Expiry',
        sourceLabel: 'Marketplace',
        trust: 'official',
        risk: 'low',
      },
      items: [],
      outcome: null,
    },
    {
      id: 'ext-unknown-outcome',
      kind: 'extension_change',
      action: 'switch',
      expiresAt: 12345,
      install: null,
      items: [{ kind: 'plugin', id: 'p1', title: 'Lint', field: 'enabled', from: false, to: true }],
      outcome: { kind: 'future_outcome' },
    },
  ];

  const { thread } = openEntries(client, wireEntries);
  const byId = Object.fromEntries(thread.entries.map(e => [e.id, e]));

  assert.equal(byId['ext-install-full'].kind, 'extension_change');
  assert.equal(byId['ext-install-minimal'].kind, 'extension_change');
  assert.equal(byId['ext-switch'].kind, 'extension_change');
  assert.deepEqual(byId['ext-switch'].extensionChange?.items.map(i => i.to), [true, 'Nord', 'Claude']);
  assert.equal(byId['ext-missing-outcome'].kind, 'unsupported');
  assert.equal(byId['ext-bad-servers'].kind, 'unsupported');
  assert.equal(byId['ext-bad-device'].kind, 'unsupported');
  assert.equal(byId['ext-missing-expires'].kind, 'unsupported');
  assert.equal(byId['ext-unknown-outcome'].kind, 'extension_change');
  assert.equal(byId['ext-unknown-outcome'].extensionChange?.outcome?.kind, 'other');

  const waiting = waitingOpenRequests(thread.entries);
  const dock = dockOpenRequests(thread.entries);
  assert.deepEqual(waiting.map(r => r.entryId), ['ext-install-full', 'ext-install-minimal', 'ext-switch']);
  assert.deepEqual(dock.map(r => r.entryId), ['ext-install-full', 'ext-install-minimal', 'ext-switch']);
  assert.equal(waiting[0].kind, 'extension_change');
  assert.equal(waiting[0].closesOnExpire, true);
  assert.equal(waiting[0].expiresAt, 12345);
  assert.equal(waiting[1].expiresAt, 20000);
  assert.equal(isBatchSafePermission(waiting[0]), false);

  const rows = new ConversationRows().build(thread.entries);
  assert.ok(rows.find(r => !r.work && r.id === 'ext-install-full'));
});

test('LiveSessions.answerExtensionChange sends exact RPC params and handles host error responses', () => {
  const client = new LiveSessions('host-1', 'WorkMac');

  const confirmReq = client.answerExtensionChange('session-1', 'ext-1', 'confirm');
  assert.equal(confirmReq.method, 'market.answerExtensionChange');
  assert.deepEqual(confirmReq.params, {
    sessionId: 'session-1',
    entryId: 'ext-1',
    decision: 'confirm',
    locale: 'en',
  });

  // Simulate host returning already_answered error
  const alreadyErr = client.receive({
    type: 'error',
    id: confirmReq.id,
    error: {
      code: 'not_found',
      message: 'Already answered',
      data: { reason: 'already_answered', device: { id: 'd2', name: 'MacBook' } },
    },
  });
  assert.equal(alreadyErr?.error?.code, 'not_found');
  assert.equal(alreadyErr?.error?.reason, 'already_answered');
  assert.deepEqual(
    classifyExtensionChangeError(alreadyErr?.error?.code, alreadyErr?.error?.reason, alreadyErr?.error?.message),
    { kind: 'already_answered', code: 'not_found', reason: 'already_answered', message: 'Already answered' },
  );

  const declineReq = client.answerExtensionChange('session-1', 'ext-1', 'decline');
  assert.equal(declineReq.method, 'market.answerExtensionChange');
  assert.deepEqual(declineReq.params, {
    sessionId: 'session-1',
    entryId: 'ext-1',
    decision: 'decline',
    locale: 'en',
  });

  // Simulate host returning transient error
  const failErr = client.receive({
    type: 'error',
    id: declineReq.id,
    error: { code: 'internal', message: 'Host timed out' },
  });
  assert.deepEqual(
    classifyExtensionChangeError(failErr?.error?.code, failErr?.error?.reason, failErr?.error?.message),
    { kind: 'failed', code: 'internal', message: 'Host timed out' },
  );
});

// ---------------------------------------------------------------------------
// Blocking #3 & #4: Card state machine, keyed dock map, AppStore silent collapse, no confirm fallback
// ---------------------------------------------------------------------------

test('Blocking #3 & #4: Card state machine collapses already_answered quietly and never allows retry without a decision', () => {
  const baseEntry = parseExtensionChangeEntry({
    id: 'ext-state',
    kind: 'extension_change',
    action: 'install',
    expiresAt: 99999,
    install: {
      kind: 'plugin',
      title: 'Lint',
      sourceLabel: 'Marketplace',
      trust: 'verified',
      risk: 'caution',
    },
    items: [],
    outcome: null,
  });
  assert.ok(baseEntry);

  // 1. Initial waiting state
  let answer = createExtensionChangeAnswerState();
  let card = resolveExtensionChangeCardState(baseEntry, answer);
  assert.equal(card.kind, 'waiting');
  assert.equal(card.interactive, true);
  assert.equal(card.busy, false);

  // 2. Submit confirm -> in-flight (blocks duplicate taps)
  answer = beginExtensionChangeAnswer(baseEntry, answer, 'confirm');
  assert.equal(answer.phase, 'submitting');
  assert.equal(canSubmitExtensionChangeAnswer(baseEntry, answer), false);
  const dup = beginExtensionChangeAnswer(baseEntry, answer, 'decline');
  assert.equal(dup.decision, 'confirm');
  card = resolveExtensionChangeCardState(baseEntry, answer);
  assert.equal(card.kind, 'submitting');
  assert.equal(card.interactive, false);
  assert.equal(card.busy, true);

  // 3. RPC fails with recorded decision -> retryable with that exact decision
  answer = applyExtensionChangeRpcOutcome(answer, { kind: 'failed', message: 'Network drop' });
  card = resolveExtensionChangeCardState(baseEntry, answer);
  assert.equal(card.kind, 'failed_retry');
  assert.equal(card.interactive, true);
  assert.equal(card.canRetry, true);
  assert.equal(card.decision, 'confirm');
  assert.equal(card.errorMessage, 'Network drop');
  assert.equal(canSubmitExtensionChangeAnswer(baseEntry, answer), true);

  // Blocking #4: Failed state WITHOUT a recorded decision MUST NOT default to 'confirm' or enable retry
  const failedNoDecision = resolveExtensionChangeCardState(baseEntry, {
    phase: 'failed',
    errorMessage: 'Unexpected failure',
  });
  assert.equal(failedNoDecision.kind, 'failed_retry');
  assert.equal(failedNoDecision.decision, undefined);
  assert.equal(failedNoDecision.canRetry, false);

  const cardsSource = readEntryFile('components/ExtensionChangeCards.ets');
  assert.doesNotMatch(cardsSource, /\?\?\s*['"]confirm['"]/);

  // 4. Retry succeeds -> locally approved pending host echo
  answer = beginExtensionChangeAnswer(baseEntry, answer, 'confirm');
  answer = applyExtensionChangeRpcOutcome(answer, { kind: 'ok' });
  card = resolveExtensionChangeCardState(baseEntry, answer);
  assert.equal(card.kind, 'approved_pending');
  assert.equal(card.interactive, false);
  assert.equal(card.busy, true);

  // 5. Blocking #3: Already answered elsewhere -> quietly settled/collapsed inline (no retry, no expanded card)
  let otherAnswer = beginExtensionChangeAnswer(baseEntry, createExtensionChangeAnswerState(), 'confirm');
  otherAnswer = applyExtensionChangeRpcOutcome(otherAnswer, classifyExtensionChangeError('not_found', 'already_answered'));
  const alreadyCard = resolveExtensionChangeCardState(baseEntry, otherAnswer);
  assert.equal(alreadyCard.kind, 'already_answered');
  assert.equal(alreadyCard.settled, true, 'already_answered must collapse inline card quietly');
  assert.equal(alreadyCard.interactive, false);
  assert.equal(alreadyCard.canRetry, false);
  assert.equal(canSubmitExtensionChangeAnswer(baseEntry, otherAnswer), false);

  // 6. Server device approval & all settled outcomes override local state
  const withDevice = { ...baseEntry, device: { id: 'd1', name: 'Phone' } };
  const approvedCard = resolveExtensionChangeCardState(withDevice, otherAnswer);
  assert.equal(approvedCard.kind, 'approved_pending');
  assert.equal(approvedCard.settled, true);
  assert.equal(approvedCard.deviceName, 'Phone');

  const cases = [
    [{ kind: 'done' }, 'installed', 'ok'],
    [{ kind: 'done', needsSetup: ['token'] }, 'needs_setup', 'ok'],
    [{ kind: 'done', undone: true }, 'undone', 'muted'],
    [{ kind: 'done', stale: true }, 'stale', 'muted'],
    [{ kind: 'declined' }, 'declined', 'danger'],
    [{ kind: 'expired' }, 'expired', 'muted'],
    [{ kind: 'ended' }, 'ended', 'muted'],
    [{ kind: 'failed', message: 'Disk full' }, 'failed_outcome', 'danger'],
    [{ kind: 'other', rawKind: 'future_state' }, 'other_outcome', 'muted'],
  ];
  for (const [outcome, expectedKind, expectedTone] of cases) {
    const st = resolveExtensionChangeCardState({ ...withDevice, outcome }, otherAnswer);
    assert.equal(st.kind, expectedKind);
    assert.equal(st.tone, expectedTone);
    assert.equal(st.settled, true);
    assert.equal(st.interactive, false);
  }

  // Switch done -> 'applied'
  const switchEntry = parseExtensionChangeEntry({
    id: 'ext-sw',
    action: 'switch',
    expiresAt: 99999,
    install: null,
    items: [{ kind: 'plugin', title: 'Lint', field: 'enabled', from: false, to: true }],
    outcome: { kind: 'done' },
  });
  assert.ok(switchEntry);
  assert.equal(resolveExtensionChangeCardState(switchEntry).kind, 'applied');
});

test('Blocking #3: keyed dock answer map survives RequestDock paging and filters dismissed extension requests', () => {
  assert.equal(typeof kit.extensionChangeAnswerStateFor, 'function');
  assert.equal(typeof kit.withExtensionChangeAnswerState, 'function');
  assert.equal(typeof kit.pruneExtensionChangeAnswerMap, 'function');
  assert.equal(typeof kit.filterSessionDockRequests, 'function');

  const ext1 = parseExtensionChangeEntry(validInstallWire({ title: 'Lint' }, { id: 'ext-1' }));
  assert.ok(ext1);

  // Queue [ext-1, req-2]: submit ext-1, step to req-2, step back to ext-1 -> state MUST remain submitted (not idle!)
  let map = {};
  const submitting = beginExtensionChangeAnswer(ext1, kit.extensionChangeAnswerStateFor(map, 'ext-1'), 'confirm');
  map = kit.withExtensionChangeAnswerState(map, 'ext-1', submitting);
  const submitted = applyExtensionChangeRpcOutcome(kit.extensionChangeAnswerStateFor(map, 'ext-1'), { kind: 'ok' });
  map = kit.withExtensionChangeAnswerState(map, 'ext-1', submitted);

  // Inspect req-2 (idle), then return to ext-1 -> still submitted & non-interactive
  assert.equal(kit.extensionChangeAnswerStateFor(map, 'req-2').phase, 'idle');
  assert.equal(kit.extensionChangeAnswerStateFor(map, 'ext-1').phase, 'submitted');
  assert.equal(canSubmitExtensionChangeAnswer(ext1, kit.extensionChangeAnswerStateFor(map, 'ext-1')), false);

  // Pruning removes settled/gone ids while keeping active queued ids
  map = kit.pruneExtensionChangeAnswerMap(map, ['ext-1', 'req-2']);
  assert.equal(kit.extensionChangeAnswerStateFor(map, 'ext-1').phase, 'submitted');
  map = kit.pruneExtensionChangeAnswerMap(map, ['req-2']);
  assert.equal(kit.extensionChangeAnswerStateFor(map, 'ext-1').phase, 'idle');

  // Filtering locally dismissed extension requests collapses dock when none remain
  const dockReqs = [
    { id: 'ext-1', kind: 'extension_change', entryId: 'ext-1', calm: false, answeredInline: false, closesOnExpire: true },
    { id: 'ext-2', kind: 'extension_change', entryId: 'ext-2', calm: false, answeredInline: false, closesOnExpire: true },
  ];
  assert.deepEqual(
    kit.filterSessionDockRequests(dockReqs, ['ext-1'], false).map((r) => r.id),
    ['ext-2'],
  );
  assert.deepEqual(kit.filterSessionDockRequests(dockReqs, ['ext-1', 'ext-2'], false), []);

  // ArkUI contract: RequestDock keys extension answer state by request ID instead of resetting on page switch
  const dockSource = readEntryFile('components/RequestDock.ets');
  assert.doesNotMatch(dockSource, /this\.extAnswerState\s*=\s*createExtensionChangeAnswerState\(\)/);
  assert.match(dockSource, /extAnswerStates/);
  assert.match(dockSource, /dockBusy:\s*this\.busy/);
  const sessionSource = readEntryFile('pages/SessionDetailPage.ets');
  assert.match(sessionSource, /filterSessionDockRequests/);
  assert.match(sessionSource, /dismissedExtensionChangesFor/);
});

test('Blocking #3: AppStore.answerExtensionChange updates pendingAsks, dismisses already_answered/not_found, and quietly refreshes on not_found', async (t) => {
  const h = createAppStoreHarness();
  t.after(() => h.store.closeConnections());

  await h.store.openSession(h.fullSessionId);
  assert.equal(h.store.isLive(h.fullSessionId), true);

  // Case 1: Host returns ok -> pendingAsksBySession marks ext-1 answered optimistically (stays cleared across refreshPendingAsks)
  const okOutcome = await h.store.answerExtensionChange(h.fullSessionId, 'ext-1', 'confirm');
  assert.equal(okOutcome.kind, 'ok');
  const asksAfterOk = h.store.pendingAsksBySession[h.fullSessionId];
  assert.ok(asksAfterOk, 'pendingAsksBySession must be updated when answering from SessionDetailPage');
  assert.equal(asksAfterOk.answeredRequestIds?.includes('ext-1'), true);
  assert.equal(asksAfterOk.requests.some((r) => r.entryId === 'ext-1'), false);
  assert.equal(h.store.isExtensionChangeDismissed(h.fullSessionId, 'ext-1'), false);

  // Case 2: Host returns not_found (already answered / dropped) -> dismisses locally + marks pendingAsks + triggers quiet snapshot refresh
  h.setSnapshot({
    seq: 1,
    session: summary(),
    entries: [validInstallWire({}, { id: 'ext-2' })],
  });
  await h.store.loadSession(h.fullSessionId, true);

  const snapshotsBefore = h.rpcCalls.filter((c) => c.method === 'sessions.snapshot').length;
  let snapshotResolved = false;
  h.setRpcHandler((req, client) => {
    if (req.method === 'market.answerExtensionChange') {
      client.receive({
        type: 'error',
        id: req.id,
        error: { code: 'not_found', message: 'Already answered', data: { reason: 'already_answered' } },
      });
      return true;
    }
    if (req.method === 'sessions.snapshot') {
      snapshotResolved = true;
      client.receive({
        type: 'response',
        id: req.id,
        result: {
          seq: 2,
          session: summary(),
          entries: [
            validInstallWire({}, {
              id: 'ext-2',
              outcome: { kind: 'declined' },
              device: { id: 'd-mac', name: 'WorkMac' },
            }),
          ],
        },
      });
      return true;
    }
    return false;
  });

  const alreadyOutcome = await h.store.answerExtensionChange(h.fullSessionId, 'ext-2', 'confirm');
  assert.equal(alreadyOutcome.kind, 'already_answered');
  assert.equal(h.store.sessionIssue, '', 'already_answered / not_found must stay quiet without session error');
  assert.equal(h.store.pendingAsksBySession[h.fullSessionId]?.answeredRequestIds?.includes('ext-2'), true);

  // Wait for quiet snapshot reconciliation to land
  for (let i = 0; i < 10; i++) await Promise.resolve();
  assert.equal(snapshotResolved, true, 'not_found must trigger a quiet sessions.snapshot refresh');
  assert.equal(
    h.rpcCalls.filter((c) => c.method === 'sessions.snapshot').length,
    snapshotsBefore + 1,
  );
  // Once snapshot settled ext-2, thread reflects settled outcome and dismissed set prunes cleanly
  assert.equal(h.store.activeThread.entries[0].extensionChange?.outcome?.kind, 'declined');
  assert.equal(h.store.isExtensionChangeDismissed(h.fullSessionId, 'ext-2'), false);
});

test('LiveSessions entry.update transitions extension_change from waiting to approved to settled', () => {
  const client = new LiveSessions('host-1', 'WorkMac');
  const initial = openEntries(client, [
    {
      id: 'ext-live',
      kind: 'extension_change',
      action: 'install',
      expiresAt: 99999,
      install: {
        kind: 'theme',
        title: 'Solarized',
        sourceLabel: 'Marketplace',
        trust: 'official',
        risk: 'low',
        activate: false,
      },
      items: [],
      outcome: null,
    },
  ]);
  assert.equal(waitingOpenRequests(initial.thread.entries).length, 1);

  const approved = client.receive({
    type: 'event',
    event: {
      type: 'session.patches',
      batch: {
        sessionId: 'session-1',
        from: 1,
        seq: 1,
        patches: [
          { op: 'entry.update', id: 'ext-live', changes: { device: { id: 'dev-1', name: 'Phone' } } },
        ],
      },
    },
  });
  assert.equal(approved.thread.entries[0].extensionChange?.device?.name, 'Phone');
  assert.equal(approved.thread.entries[0].extensionChange?.outcome, undefined);
  assert.equal(waitingOpenRequests(approved.thread.entries).length, 0);
  assert.equal(resolveExtensionChangeCardState(approved.thread.entries[0].extensionChange).kind, 'approved_pending');

  const settled = client.receive({
    type: 'event',
    event: {
      type: 'session.patches',
      batch: {
        sessionId: 'session-1',
        from: 2,
        seq: 2,
        patches: [
          { op: 'entry.update', id: 'ext-live', changes: { outcome: { kind: 'done', needsSetup: ['api_key'] } } },
        ],
      },
    },
  });
  assert.equal(settled.thread.entries[0].extensionChange?.outcome?.kind, 'done');
  assert.deepEqual(settled.thread.entries[0].extensionChange?.outcome?.needsSetup, ['api_key']);
  assert.equal(resolveExtensionChangeCardState(settled.thread.entries[0].extensionChange).kind, 'needs_setup');
});

test('YuyuExtensionChangeText formats EN and ZH preview rows, guards empty sourceLabel/non-positive counts, and masks raw snake_case RPC reasons', () => {
  const pluginEntry = parseExtensionChangeEntry({
    id: 'e-p',
    action: 'install',
    expiresAt: 1000,
    install: {
      kind: 'plugin',
      title: 'Lint',
      version: '2.0.0',
      sourceLabel: 'github.com/example/lint',
      trust: 'external',
      risk: 'high',
      runtimeTier: 3,
      counts: { servers: 1, skills: 2, themes: 0 },
      servers: [{ name: 'linter', runs: 'npx lint-mcp' }],
      permissions: [
        { permission: 'network', risk: 'caution' },
        { permission: 'read_files', risk: 'normal' },
      ],
      hasHooks: true,
      hasScript: true,
    },
    items: [],
    outcome: null,
  });
  assert.ok(pluginEntry);

  assert.equal(extensionChangeHeading(pluginEntry, 'en'), 'Install extension');
  assert.equal(extensionChangeHeading(pluginEntry, 'zh-CN'), '安装扩展');
  assert.equal(extensionChangeHeadline(pluginEntry, 'zh-CN'), '安装扩展 · Lint');
  assert.equal(extensionChangeConfirmLabel(pluginEntry, 'en'), 'Install');
  assert.equal(extensionChangeConfirmLabel(pluginEntry, 'zh-CN'), '安装');
  assert.equal(extensionChangeDeclineLabel('zh-CN'), '拒绝');
  assert.equal(extensionChangeRetryLabel('zh-CN'), '重试');
  assert.equal(extensionChangeInFlightLabel(pluginEntry, 'confirm', 'zh-CN'), '正在安装…');
  assert.equal(extensionChangeAlreadyAnsweredText('zh-CN'), '已在其他设备答复');
  assert.equal(extensionChangeErrorText(true, undefined, 'zh-CN'), '电脑已离线');
  assert.equal(extensionChangeErrorText(false, 'rate_limited', 'zh-CN'), '发送答复失败，点按重试。');
  assert.equal(extensionChangeErrorText(false, 'Network drop', 'en'), 'Network drop');
  assert.equal(extensionChangeInboxKindLabel('zh-CN'), '市场');
  assert.equal(extensionChangeSummary(pluginEntry, 'en'), 'Lint · 2.0.0 · github.com/example/lint');

  const enRows = extensionChangePreviewRows(pluginEntry, 'en');
  assert.deepEqual(enRows, [
    { label: 'Plugin', value: 'Lint' },
    { label: 'Source', value: 'github.com/example/lint · External' },
    { label: 'Version', value: '2.0.0' },
    { label: 'Risk', value: 'High' },
    { label: 'Runtime', value: 'Native code' },
    { label: 'Includes', value: 'Servers × 1, Skills × 2, Script, Hooks' },
    { label: 'MCP · linter', value: 'npx lint-mcp' },
    { label: 'Permissions', value: 'network (Caution), read_files' },
    { label: 'Runtime', value: 'Runs with your permissions' },
  ]);

  // Empty sourceLabel must not render leading " · "
  const emptySourceEntry = parseExtensionChangeEntry(validInstallWire({
    sourceLabel: '',
    trust: 'external',
  }));
  assert.ok(emptySourceEntry);
  assert.equal(
    extensionChangePreviewRows(emptySourceEntry, 'en').find((r) => r.label === 'Source')?.value,
    'External',
  );

  const zhRows = extensionChangePreviewRows(pluginEntry, 'zh-CN');
  assert.equal(zhRows[0].label, '插件');
  assert.equal(zhRows[1].value, 'github.com/example/lint · 外部');
  assert.equal(zhRows[zhRows.length - 1].value, '以你的权限运行');

  // Switch preview & settled line
  const switchEntry = parseExtensionChangeEntry({
    id: 'e-s',
    action: 'switch',
    expiresAt: 1000,
    install: null,
    items: [
      { kind: 'plugin', title: 'Lint', field: 'enabled', from: false, to: true },
      { kind: 'skill', title: 'Deploy', field: 'agents', from: 'All', to: 'Claude' },
    ],
    outcome: { kind: 'failed', message: 'Extension locked' },
  });
  assert.ok(switchEntry);
  assert.equal(extensionChangeHeading(switchEntry, 'zh-CN'), '更改扩展');
  assert.equal(extensionChangeConfirmLabel(switchEntry, 'zh-CN'), '应用');
  assert.deepEqual(extensionChangePreviewRows(switchEntry, 'en'), [
    { label: 'Plugin', value: 'Lint · Off → On' },
    { label: 'Skill', value: 'Deploy · Agents · All → Claude' },
  ]);
  assert.deepEqual(extensionChangePreviewRows(switchEntry, 'zh-CN'), [
    { label: '插件', value: 'Lint · 关闭 → 开启' },
    { label: '技能', value: 'Deploy · 智能体 · All → Claude' },
  ]);
  const skillInstallEntry = parseExtensionChangeEntry(validInstallWire({
    kind: 'skill',
    title: 'Deploy',
    agents: 'all',
  }));
  assert.ok(skillInstallEntry);
  assert.equal(
    extensionChangePreviewRows(skillInstallEntry, 'zh-CN').find((r) => r.label === '智能体')?.value,
    '所有智能体',
  );
  const failedState = resolveExtensionChangeCardState(switchEntry);
  assert.equal(extensionChangeStatusLabel(failedState, 'zh-CN'), '失败');
  assert.equal(extensionChangeSettledLineText(switchEntry, failedState, 'zh-CN'), '失败 · Extension locked');
});

// ---------------------------------------------------------------------------
// Incremental review Blocking #1: Older-host unknown_method / method_not_found
// degradation and structured RPC error code/reason propagation
// ---------------------------------------------------------------------------

test('Incremental Blocking #1: older-host unknown_method/method_not_found preserves error code, disables retry, and renders localized guidance', async (t) => {
  const h = createAppStoreHarness();
  t.after(() => h.store.closeConnections());

  await h.store.openSession(h.fullSessionId);

  const entry = parseExtensionChangeEntry(validInstallWire({}, { id: 'ext-1' }));
  assert.ok(entry);

  for (const methodCode of ['unknown_method', 'method_not_found']) {
    h.setRpcHandler((req, client) => {
      if (req.method === 'market.answerExtensionChange') {
        client.receive({
          type: 'error',
          id: req.id,
          error: {
            code: methodCode,
            message: 'Unknown method "market.answerExtensionChange"',
          },
        });
        return true;
      }
      return false;
    });

    const outcome = await h.store.answerExtensionChange(h.fullSessionId, 'ext-1', 'confirm');
    assert.equal(outcome.kind, 'failed');
    assert.equal(outcome.code, methodCode, `outcome must preserve ${methodCode}`);

    const submitting = beginExtensionChangeAnswer(entry, createExtensionChangeAnswerState(), 'confirm');
    const failedAnswer = applyExtensionChangeRpcOutcome(submitting, outcome);
    assert.equal(failedAnswer.errorCode, methodCode);

    const cardState = resolveExtensionChangeCardState(entry, failedAnswer);
    assert.equal(cardState.kind, 'failed_retry');
    assert.equal(cardState.errorCode, methodCode);
    assert.equal(cardState.canRetry, false, `${methodCode} must disable futile Retry action`);

    const enText = extensionChangeErrorText(
      cardState.offline,
      cardState.errorMessage,
      'en',
      cardState.errorCode,
      cardState.errorReason,
    );
    const zhText = extensionChangeErrorText(
      cardState.offline,
      cardState.errorMessage,
      'zh-CN',
      cardState.errorCode,
      cardState.errorReason,
    );
    assert.equal(enText, "This computer can't do this yet. Update Yuyu Code on it, then try again.");
    assert.equal(zhText, '此电脑暂不支持此操作，请先更新上面的鱼鱼 Code 后再试。');
    assert.doesNotMatch(enText, /Unknown method/);
    assert.doesNotMatch(zhText, /Unknown method/);
  }

  // Transient structured RPC errors (e.g., timeout) preserve code/reason and stay retryable
  const timeoutOutcome = classifyExtensionChangeError('timeout', 'timeout', 'Timed out');
  assert.equal(timeoutOutcome.kind, 'failed');
  assert.equal(timeoutOutcome.code, 'timeout');
  assert.equal(timeoutOutcome.reason, 'timeout');
  const timeoutAnswer = applyExtensionChangeRpcOutcome(
    beginExtensionChangeAnswer(entry, createExtensionChangeAnswerState(), 'decline'),
    timeoutOutcome,
  );
  const timeoutCard = resolveExtensionChangeCardState(entry, timeoutAnswer);
  assert.equal(timeoutCard.canRetry, true);
  assert.equal(timeoutCard.errorCode, 'timeout');
  assert.equal(timeoutCard.errorReason, 'timeout');
  assert.equal(
    extensionChangeErrorText(
      timeoutCard.offline,
      timeoutCard.errorMessage,
      'zh-CN',
      timeoutCard.errorCode,
      timeoutCard.errorReason,
    ),
    '请求超时，请重试。',
  );

  // ArkUI cards & dock must pass errorCode/errorReason into extensionChangeErrorText and classify HostCallError
  const cardsSource = readEntryFile('components/ExtensionChangeCards.ets');
  assert.match(cardsSource, /extensionChangeErrorText\(\s*st\.offline,\s*st\.errorMessage,\s*this\.lang,\s*st\.errorCode,\s*st\.errorReason\s*\)/);
  assert.match(cardsSource, /classifyExtensionChangeError\(/);
  const dockSource = readEntryFile('components/RequestDock.ets');
  assert.match(dockSource, /classifyExtensionChangeError\(/);
});

// ---------------------------------------------------------------------------
// Incremental review Blocking #2: Dismissed extension_change must not resurface
// in pendingAsksBySession across reconnect, non-active refresh, or snapshot fallback
// ---------------------------------------------------------------------------

test('Incremental Blocking #2: dismissed extension_change stays filtered across reconnect, non-active refresh, sessions.requests, and sessions.snapshot fallback', async (t) => {
  const h = createAppStoreHarness();
  t.after(() => h.store.closeConnections());

  await h.store.openSession(h.fullSessionId);

  // Host returns already_answered while installation is still finishing (outcome === null && device === undefined)
  let requestsMode = 'ok';
  h.setRpcHandler((req, client) => {
    if (req.method === 'market.answerExtensionChange') {
      client.receive({
        type: 'error',
        id: req.id,
        error: {
          code: 'not_found',
          message: 'Already answered',
          data: { reason: 'already_answered' },
        },
      });
      return true;
    }
    if (req.method === 'sessions.requests') {
      if (requestsMode === 'unknown_method') {
        client.receive({
          type: 'error',
          id: req.id,
          error: { code: 'unknown_method', message: 'Unknown method "sessions.requests"' },
        });
        return true;
      }
      client.receive({
        type: 'response',
        id: req.id,
        result: {
          entries: [validInstallWire({}, { id: 'ext-1' })],
          suggestions: [],
          askedAt: { 'ext-1': 1000 },
        },
      });
      return true;
    }
    if (req.method === 'sessions.snapshot') {
      client.receive({
        type: 'response',
        id: req.id,
        result: {
          seq: 1,
          session: summary(),
          entries: [validInstallWire({}, { id: 'ext-1' })],
        },
      });
      return true;
    }
    return false;
  });

  const already = await h.store.answerExtensionChange(h.fullSessionId, 'ext-1', 'confirm');
  assert.equal(already.kind, 'already_answered');
  for (let i = 0; i < 10; i++) await Promise.resolve();
  assert.equal(h.store.isExtensionChangeDismissed(h.fullSessionId, 'ext-1'), true);

  // Case A: Disconnect/reconnect (readySession = null) + bumped readKey (updatedAt changes),
  // exercising both the non-active/reconnecting memThread branch and sessions.requests branch.
  const requestsBeforeA = h.rpcCalls.filter((c) => c.method === 'sessions.requests').length;
  h.store.readySession = null;
  h.store.sessions = [{ ...h.store.sessions[0], updatedAt: 2000 }];
  h.store.refreshPendingAsks();

  // Synchronously after memThread derivation: ext-1 must not resurface
  assert.deepEqual(
    h.store.pendingAsksBySession[h.fullSessionId]?.requests ?? [],
    [],
    'memThread branch while reconnecting must filter dismissed extension_change',
  );
  assert.equal(h.store.pendingAsksBySession[h.fullSessionId]?.answeredHere, true);

  // After async sessions.requests completes: ext-1 must still stay filtered with answeredHere === true
  for (let i = 0; i < 15; i++) await Promise.resolve();
  assert.equal(
    h.rpcCalls.filter((c) => c.method === 'sessions.requests').length,
    requestsBeforeA + 1,
    'sessions.requests must have executed for Case A',
  );
  assert.deepEqual(
    h.store.pendingAsksBySession[h.fullSessionId]?.requests ?? [],
    [],
    'sessions.requests branch must filter dismissed extension_change',
  );
  assert.equal(h.store.pendingAsksBySession[h.fullSessionId]?.answeredHere, true);

  // Case B: Viewing Overview/Home (activeSessionId !== s.id) + sessions.requests fails -> sessions.snapshot fallback
  const snapshotsBeforeB = h.rpcCalls.filter((c) => c.method === 'sessions.snapshot').length;
  requestsMode = 'unknown_method';
  h.store.activeSessionId = '';
  h.store.readySession = null;
  h.store.sessions = [{ ...h.store.sessions[0], updatedAt: 3000 }];
  h.store.refreshPendingAsks();
  for (let i = 0; i < 15; i++) await Promise.resolve();
  assert.equal(
    h.rpcCalls.filter((c) => c.method === 'sessions.snapshot').length,
    snapshotsBeforeB + 1,
    'sessions.snapshot fallback must have executed for Case B',
  );
  assert.deepEqual(
    h.store.pendingAsksBySession[h.fullSessionId]?.requests ?? [],
    [],
    'sessions.snapshot fallback must filter dismissed extension_change',
  );
  assert.equal(h.store.pendingAsksBySession[h.fullSessionId]?.answeredHere, true);

  // Case C: Mixed queue ([ext-1 dismissed, ext-2 still waiting]) via sessions.snapshot fallback -> keeps ext-2 only
  const snapshotsBeforeC = h.rpcCalls.filter((c) => c.method === 'sessions.snapshot').length;
  h.setRpcHandler((req, client) => {
    if (req.method === 'sessions.requests') {
      client.receive({
        type: 'error',
        id: req.id,
        error: { code: 'unknown_method', message: 'Unknown method "sessions.requests"' },
      });
      return true;
    }
    if (req.method === 'sessions.snapshot') {
      client.receive({
        type: 'response',
        id: req.id,
        result: {
          seq: 2,
          session: summary(),
          entries: [
            validInstallWire({}, { id: 'ext-1' }),
            validInstallWire({ title: 'Other' }, { id: 'ext-2' }),
          ],
        },
      });
      return true;
    }
    return false;
  });
  h.store.sessions = [{ ...h.store.sessions[0], updatedAt: 4000, pendingRequestCount: 2 }];
  h.store.refreshPendingAsks();
  for (let i = 0; i < 15; i++) await Promise.resolve();
  assert.equal(
    h.rpcCalls.filter((c) => c.method === 'sessions.snapshot').length,
    snapshotsBeforeC + 1,
    'sessions.snapshot fallback must have executed for Case C',
  );
  assert.deepEqual(
    (h.store.pendingAsksBySession[h.fullSessionId]?.requests ?? []).map((r) => r.entryId),
    ['ext-2'],
    'dismissed ext-1 must stay filtered while live ext-2 remains visible',
  );
  assert.equal(h.store.pendingAsksBySession[h.fullSessionId]?.answeredHere, false);
});

test('Item 7: ExtensionChangeDock prioritizes MCP commands, permissions, and host privilege notice, enables scrollbar, reveals hidden chars, and expands before Install', async () => {
  const spoof = '\u202Eevil\u200B';
  const entry = parseExtensionChangeEntry(validInstallWire({
    kind: 'plugin',
    title: `Lint${spoof}`,
    version: '2.0.0',
    sourceLabel: 'github.com/example/lint',
    trust: 'external',
    risk: 'high',
    runtimeTier: 3,
    counts: { servers: 1, skills: 2 },
    servers: [{ name: 'linter', type: 'stdio', runs: `npx lint-mcp ${spoof}` }],
    permissions: [{ permission: 'network', risk: 'caution' }, { permission: 'read_files', risk: 'normal' }],
    hasScript: true,
    hasHooks: true,
  }));
  assert.ok(entry);

  // 1. Risk rows (MCP command, permissions, Runs with your permissions) stand before Plugin/Source/Version
  const dockRows = extensionChangeDockPreviewRows(entry, 'zh-CN');
  assert.equal(dockRows[0].label, 'MCP · linter');
  assert.equal(dockRows[1].label, '权限');
  assert.equal(dockRows[2].value, '以你的权限运行');
  assert.ok(dockRows.length > EXTENSION_DOCK_PREVIEW_LIMIT);
  assert.equal(extensionDockHasHidden(dockRows, false), true);
  assert.equal(extensionDockHasHidden(dockRows, true), false);

  // 2. Render ExtensionChangeDock: visibleText() reveals hidden chars, Install expands first, Decline stays available
  const palette = {
    card: '#fff', subtle: '#f5f5f5', ink: '#111', ink2: '#444', ink3: '#777',
    line: '#ccc', lineSubtle: '#ddd', primaryBg: '#111', primaryInk: '#fff',
    danger: '#c00', dangerStrong: '#a00', dangerTint: '#fee', control: '#2563eb', controlTint: '#eff6ff',
  };
  const dockParts = {
    ...kit,
    ...extText,
    scaledFont: (sz) => sz,
    HostCallError: class extends Error {},
    TurnDots: () => {},
  };
  Object.assign(dockParts, load('theme/RequestStrings.ets', dockParts));
  Object.assign(dockParts, load('components/RequestCardParts.ets', dockParts));
  const { ExtensionChangeDock } = load('components/ExtensionChangeCards.ets', dockParts);

  const submitted = [];
  const dock = open(ExtensionChangeDock, {
    entry,
    answerState: createExtensionChangeAnswerState(),
    online: true,
    dockBusy: false,
    palette,
    lang: 'zh-CN',
    onSubmit: (dec) => submitted.push(dec),
  });
  const before = textOn(dock);
  assert.match(before, /MCP · linter/);
  assert.match(before, /以你的权限运行/);
  assert.match(before, /\[U\+202E\]/, 'must reveal U+202E via visibleText()');
  assert.match(before, /\[U\+200B\]/, 'must reveal U+200B via visibleText()');
  assert.doesNotMatch(before, /\u202E|\u200B/, 'must not leak raw hidden chars');
  assert.ok(!controls(dock).some((c) => c.label.includes('安装')), 'Install blocked until folded rows are expanded');
  assert.ok(controls(dock).some((c) => c.label.includes('拒绝')), 'Decline stays available while folded');

  // Tap Open to read all of it -> expands without submitting
  const openBtn = controls(dock).find((c) => c.label.includes('打开看全文'));
  assert.ok(openBtn);
  openBtn.press();
  await new Promise(setImmediate);
  assert.deepEqual(submitted, [], 'first tap expands instead of installing');
  assert.match(textOn(dock), /2\.0\.0/, 'remaining rows visible after expanding');

  // Now Install submits confirm
  const installBtn = controls(dock).find((c) => c.label.includes('安装'));
  assert.ok(installBtn);
  installBtn.press();
  await new Promise(setImmediate);
  assert.deepEqual(submitted, ['confirm']);

  // Source guard: ExtensionChangeDock scrollbar must be BarState.On (not BarState.Off)
  const cardsSource = readEntryFile('components/ExtensionChangeCards.ets');
  const dockSection = cardsSource.slice(cardsSource.indexOf('export struct ExtensionChangeDock'));
  assert.match(dockSection, /\.scrollBar\(BarState\.On\)/);
  assert.doesNotMatch(dockSection, /\.scrollBar\(BarState\.Off\)/);
});

test('only completed changes with a restore array can be undone, without retaining snapshots', () => {
  const restore = [{ from: 'private snapshot' }];
  const done = { kind: 'done' };
  const parse = overrides => parseExtensionChangeEntry(validInstallWire({}, { outcome: done, ...overrides }));
  for (const value of [undefined, null, {}, true, [], 'bad']) {
    assert.equal(parse({ restore: value, undoable: true }).canUndo, false);
  }
  const completed = parse({ restore });
  assert.equal(completed.canUndo, true);
  assert.equal(JSON.stringify(completed).includes('private snapshot'), false);
  for (const outcome of [null, { kind: 'done', undone: true }, { kind: 'done', stale: true },
    ...['failed', 'declined', 'expired', 'ended', 'applying'].map(kind => ({ kind }))]) {
    assert.equal(parse({ restore, outcome }).canUndo, false);
  }
  assert.equal(parse({ restore, outcome: { kind: 'done', undone: 'false' } }), undefined);
  assert.equal(parse({ restore, action: 'switch', install: null, items: [
    { kind: 'plugin', title: 'Lint', field: 'enabled', from: false, to: true },
  ] }).canUndo, true);
});

function undoSnapshot(outcome = {}, seq = 1) {
  return { seq, session: summary(), entries: [validInstallWire({}, {
    id: 'ext-1', restore: [{ kind: 'uninstall_plugin' }], outcome: { kind: 'done', ...outcome },
  })] };
}

async function undoHarness(t) {
  const h = createAppStoreHarness();
  t.after(() => h.store.closeConnections());
  h.setSnapshot(undoSnapshot());
  await h.store.openSession(h.fullSessionId);
  h.undo = () => h.store.undoExtensionChange(h.fullSessionId, 'ext-1');
  h.state = () => h.store.extensionUndoState(h.fullSessionId, 'ext-1');
  h.entry = () => h.client.wire.thread(h.rawSessionId).entries[0].extensionChange;
  h.requests = () => h.rpcCalls.filter(req => req.method === 'market.undoExtensionChange');
  return h;
}

test('undo targets one original host session and entry, locks double taps and waits for the record', async t => {
  const h = await undoHarness(t);
  await h.store.undoExtensionChange('h2/' + h.rawSessionId, 'ext-1');
  await h.store.undoExtensionChange(h.fullSessionId, 'ext-2');
  assert.equal(h.requests().length, 0);
  const pending = h.undo();
  await h.undo();
  await pending;
  assert.deepEqual(h.requests().map(r => r.params), [{ sessionId: h.rawSessionId, entryId: 'ext-1', locale: 'en' }]);
  assert.notEqual(h.entry().outcome.undone, true);
  assert.equal(h.state(), 'uncertain');
  await h.undo();
  assert.equal(h.state(), 'uncertain');
  assert.equal(h.requests().length, 1);
  h.setSnapshot(undoSnapshot({ undone: true }, 2));
  await h.undo();
  assert.equal(h.entry().outcome.undone, true);
  assert.equal(h.entry().canUndo, false);
  await h.undo();
  assert.equal(h.requests().length, 1);
  await h.store.undoMcpChange(h.fullSessionId, 'mcp');
  assert.equal(h.rpcCalls.filter(r => r.method === 'market.undoMcpChange').length, 1);
  assert.equal(h.requests().length, 1);
});

test('an undo timeout keeps repeated status checks read-only until the record settles', async t => {
  const h = await undoHarness(t);
  h.setRpcHandler((req, client) => {
    if (req.method !== 'market.undoExtensionChange') return false;
    client.cancelRequest(req.id, 'Request timed out');
    return true;
  });
  const snapshots = () => h.rpcCalls.filter(req => req.method === 'sessions.snapshot').length;
  const before = snapshots();
  for (let i = 1; i <= 3; i++) {
    await h.undo();
    assert.equal(h.entry().canUndo, true);
    assert.equal(h.state(), 'uncertain');
    assert.equal(h.requests().length, 1);
    assert.equal(snapshots(), before + i);
  }
  h.setSnapshot(undoSnapshot({ undone: true }, 2));
  await h.undo();
  assert.equal(h.state(), 'idle');
  assert.equal(h.entry().outcome.undone, true);
  assert.equal(h.requests().length, 1);
});

test('a lost undo reply stays unconfirmed after reconnecting to an unchanged record', async t => {
  const h = await undoHarness(t);
  h.setRpcHandler(req => {
    if (req.method === 'market.undoExtensionChange') {
      h.store.hosts[0].signal = 'offline';
      throw new Error('Request cancelled');
    }
  });
  await h.undo();
  assert.equal(h.state(), 'uncertain');
  await h.undo();
  assert.equal(h.requests().length, 1);
  h.store.hosts[0].signal = 'connected';
  h.setRpcHandler(null);
  await h.undo();
  assert.equal(h.requests().length, 1);
  assert.equal(h.state(), 'uncertain');
  h.setSnapshot(undoSnapshot({ undone: true }, 2));
  await h.undo();
  assert.equal(h.requests().length, 1);
  assert.equal(h.entry().outcome.undone, true);
  await h.store.loadSession(h.fullSessionId, true);
  assert.equal(h.entry().canUndo, false);
});

test('only a local offline refusal proves that undo was never sent', async t => {
  const h = await undoHarness(t);
  h.setRpcHandler(req => {
    if (req.method === 'market.undoExtensionChange') throw new Error('offline');
  });
  await h.undo();
  assert.equal(h.state(), 'retry');
  h.setRpcHandler((req, client) => {
    if (req.method !== 'market.undoExtensionChange') return false;
    client.receive({ type: 'error', id: req.id, error: { code: 'internal', message: 'offline' } });
    return true;
  });
  await h.undo();
  assert.equal(h.state(), 'uncertain');
  await h.undo();
  assert.equal(h.requests().length, 2);
});

test('a blocked undo or an explicit host rejection permits a fresh tap', async t => {
  const h = await undoHarness(t);
  h.client.isAppLocked = () => true;
  await h.undo();
  assert.equal(h.state(), 'retry');
  h.client.isAppLocked = () => false;
  assert.equal(h.requests().length, 0);
  h.setRpcHandler((req, client) => {
    if (req.method !== 'market.undoExtensionChange') return false;
    client.receive({ type: 'error', id: req.id, error: { code: 'unavailable', message: 'Undo failed' } });
    return true;
  });
  await h.undo();
  assert.equal(h.requests().length, 1);
  assert.equal(h.state(), 'retry');
  h.setRpcHandler(null);
  h.setSnapshot(undoSnapshot({ undone: true }, 2));
  await h.undo();
  assert.equal(h.requests().length, 2);
  assert.equal(h.entry().outcome.undone, true);
});

test('a conflict refreshes remote undo or stale state, and permission errors stay visible', async t => {
  const h = await undoHarness(t);
  let code = 'permission_denied';
  h.setRpcHandler((req, client) => {
    if (req.method !== 'market.undoExtensionChange') return false;
    client.receive({ type: 'error', id: req.id, error: { code, message: 'Denied' } });
    return true;
  });
  await h.undo();
  assert.equal(h.state(), 'denied');
  assert.equal(h.entry().canUndo, true);
  code = 'conflict';
  h.setSnapshot(undoSnapshot({ stale: true }, 2));
  await h.undo();
  assert.equal(h.entry().outcome.stale, true);
  await h.undo();
  assert.equal(h.requests().length, 2);
  const other = await undoHarness(t);
  other.setSnapshot(undoSnapshot({ undone: true }, 2));
  await other.store.loadSession(other.fullSessionId, true);
  await other.undo();
  assert.equal(other.requests().length, 0);
});

test('the settled extension line offers undo only with evidence and can check a missing receipt', () => {
  const parts = { ...kit, ...extText, scaledFont: size => size, TurnDots: () => {} };
  Object.assign(parts, load('theme/RequestStrings.ets', parts));
  Object.assign(parts, load('components/RequestCardParts.ets', parts));
  const { ExtensionChangeCard } = load('components/ExtensionChangeCards.ets', parts);
  const calls = [];
  const card = open(ExtensionChangeCard, { entry: parseExtensionChangeEntry(undoSnapshot().entries[0]),
    online: false, lang: 'en', palette: {}, onUndo: async id => calls.push(id) });
  const press = label => controls(card).find(c => c.label === label)?.press();
  press('Undo');
  assert.deepEqual(calls, []);
  card.online = true;
  press('Undo');
  assert.deepEqual(calls, ['ext-1']);
  card.undoState = 'denied';
  assert.match(textOn(card), /permission/);
  card.undoState = 'uncertain';
  assert.match(textOn(card), /Check status/);
  assert.doesNotMatch(textOn(card), /Undone/);
  card.undoState = 'conflict';
  assert.doesNotMatch(textOn(card), /Undo/);
  card.lang = 'zh-CN';
  card.entry = parseExtensionChangeEntry(undoSnapshot({ undone: true }).entries[0]);
  assert.match(textOn(card), /已撤销/);
  assert.equal(controls(card).some(c => c.label === '撤销'), false);
  card.entry = parseExtensionChangeEntry(validInstallWire({}, { outcome: { kind: 'done' } }));
  card.undoState = 'idle';
  assert.doesNotMatch(textOn(card), /撤销/);
});
