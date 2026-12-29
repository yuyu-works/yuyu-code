import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import {
  activeSshVaultCredentials,
  activeSshVaultServers,
  agentTakesModel,
  boundProvidersFor,
  canTrustSshProbes,
  classifyProviderSwitch,
  decodeProviderModelChoice,
  defaultProviderViewFor,
  encodeProviderModelChoice,
  evaluateRemoteDisconnectGuard,
  filterLiveLoadReadings,
  filterOfficialModelChoices,
  formatProviderBalance,
  formatProviderCompactPrice,
  formatProviderContextTokens,
  formatProviderMoney,
  hasUsableBoundProvider,
  hostLoadWindowMs,
  isProviderOnFor,
  isOfficialDisabledFor,
  KETTU_THEME_BUILTIN_ID,
  parseThemeColorRgba,
  providerEnabledModelCount,
  resolveEffectiveSessionProvider,
  resolveProviderRoute,
  resolveThemeColorToken,
  resolveThemeVariantHexMap,
  rgbaToArkHex,
  rgbaWithAlphaToArkHex,
  routeUpstreamProtocol,
  shouldBlockNewSessionSignIn,
  shouldUseGroupedModelMenu,
  sshServerEndpoint, sshPortFrom, sshVaultServerName,
  supportsModelProviders,
  trustableSshHostKeyEntries,
  SYNC_CORE_DOMAIN_KEYS, SYNC_OPTIONAL_DOMAIN_KEYS,
  syncActiveHandoff,
  syncFullCommandLine,
  syncPendingApprovals,
  syncPendingAttentionCount,
} from '../main/ets/index.ts';

import {
  encodeHostSettingsPatch,
  parseHostSettings,
} from '../../../entry/src/main/ets/state/HostAdminProtocol.ts';
import {
  applyModelProviderSync,
  changedProviderModels,
  createModelProvider,
  getAgentProvidersConfig,
  importDiscoveredProvider,
  listAllAgentProviders,
  listModelProviders,
  parseAgentProvidersConfig,
  parseAgentProvidersMap,
  parseDiscoveredConfigProviders,
  parseHostModelProviders,
  parseProviderPresets,
  parseProviderSyncModelsResult,
  parseProviderTestResult,
  setAgentDefaultProvider,
  setAgentOfficialDisabled,
  setProviderForAgents,
  setSessionProvider,
  syncModelProviderModels,
  testModelProvider,
  updateModelProvider,
} from '../../../entry/src/main/ets/state/ProvidersProtocol.ts';
import { LiveSessions } from '../../../entry/src/main/ets/state/LiveSessions.ts';
import {
  fetchSshVault,
  encodeSshServerUpsertInput, encodeSshCredentialUpsertInput, exportSshAuditJsonl,
  listSshForwards, listSshLeases, revokeAllSshLeases, querySshAudit,
  parseSshAuditRecords,
  parseSshLeases,
  parseSshPortForwards,
  parseSshProbeResults,
  parseSshVaultSnapshot,
  probeSshServers,
  trustSshHostKeys,
  upsertSshCredential,
  upsertSshServer,
} from '../../../entry/src/main/ets/state/SshVaultProtocol.ts';
import {
  sshProbeErrorBadgeText,
  sshProbeFailedDetailText,
  sshProbeGitOnlyBadgeText,
  sshProbeGitOnlyDetailText,
  sshProbeStatusIcon,
  sshProbeUnreachableBadgeText,
} from '../../../entry/src/main/ets/yuyu/YuyuSshText.ts';
import {
  addCustomThemeJson,
  fetchHostThemes,
  parseThemeInstallResponse,
} from '../../../entry/src/main/ets/state/ThemesProtocol.ts';
import {
  isSyncRpcRestrictedError,
  parseHostConfigSyncState, requestCloudSyncHandoff,
} from '../../../entry/src/main/ets/state/RemoteFilesSyncProtocol.ts';

test('Model Providers parsers, formatters, and RPC wrappers', async () => {
  const providers = parseHostModelProviders({
    providers: [
      {
        id: 'prov-1',
        name: 'Anthropic Direct',
        presetId: 'anthropic',
        kind: 'preset',
        isLocal: false,
        key: { set: true, last4: '789a' },
        endpoints: {
          anthropic: 'https://api.anthropic.com',
          responses: 'https://api.example.com/v1/responses',
        },
        balance: { total: 24.5, limit: 100, currency: 'USD', fetchedAt: 1700000000000, error: null },
        models: [
          {
            id: 'claude-sonnet-4-6',
            name: 'Claude Sonnet 4.6',
            enabled: true,
            contextWindow: 200000,
            price: { currency: 'USD', input: 3, output: 15 },
            source: 'preset',
          },
          {
            id: 'claude-haiku-4-5',
            enabled: false,
            contextWindow: 1000000,
            price: null,
            source: 'custom',
          },
        ],
      },
    ],
  });

  assert.equal(providers.length, 1);
  assert.equal(providers[0].hasKey, true);
  assert.equal(providers[0].keyHint, '••••789a');
  assert.equal(providers[0].balance?.updatedAt, 1700000000000);
  assert.equal(providers[0].endpoints.anthropic, 'https://api.anthropic.com');
  assert.equal(providers[0].endpoints.openaiResponses, 'https://api.example.com/v1/responses');
  assert.equal(providerEnabledModelCount(providers[0]), 1);
  assert.equal(formatProviderContextTokens(200000), '200K');
  assert.equal(formatProviderContextTokens(1000000), '1M');
  assert.equal(formatProviderMoney(24.5, 'USD'), '$24.50');
  assert.equal(formatProviderMoney(8.5, 'CNY'), '¥8.50');
  assert.equal(formatProviderCompactPrice(providers[0].models[0].pricing), '$3.00 / $15.00');
  assert.equal(formatProviderBalance(providers[0].balance), '$24.50');

  const presets = parseProviderPresets({
    presets: [
      { id: 'openrouter', name: 'OpenRouter', category: 'aggregator', baseUrl: 'https://openrouter.ai/api/v1' },
    ],
  });
  assert.equal(presets[0].endpoints.openaiChat, 'https://openrouter.ai/api/v1');

  const found = {
    id: 'disc-1', agentId: 'codex', harnessId: 'codex', sourceFile: '~/.codex/config.toml', sourceFileName: 'config.toml',
    protocol: 'responses', baseUrl: 'https://relay.example.com/v1', hostLabel: 'relay.example.com', keyFound: true,
    keyLast4: 'wxyz', model: null, matchedPresetId: null, matchedPresetName: null, matchedProviderId: null, matchedProviderName: null,
  };
  const discovered = parseDiscoveredConfigProviders([
    found,
    { ...found, agentId: 'opencode', matchedPresetName: 'DeepSeek', matchedProviderId: 'prov-1' },
  ]);
  assert.deepEqual(discovered.map((d) => [d.agentId, d.name, d.source, d.hasKey, d.keyHint, d.alreadyImported]), [
    ['codex', 'relay.example.com', '~/.codex/config.toml', true, '••••wxyz', false],
    ['opencode', 'DeepSeek', '~/.codex/config.toml', true, '••••wxyz', true],
  ]);

  const testRes = parseProviderTestResult({ outcome: 'auth_error', latencyMs: 128, message: 'The key was refused.', httpStatus: 401 });
  assert.deepEqual(testRes, { ok: false, latencyMs: 128, error: 'The key was refused.', statusCode: 401 });

  const syncRes = parseProviderSyncModelsResult({
    providerId: 'prov-1',
    upstreamCount: 5,
    added: [{ id: 'gpt-5.2' }],
    missing: ['gpt-4-legacy'],
    unchanged: ['a', 'b', 'c', 'd'],
  });
  assert.equal(syncRes.added.length, 1);
  assert.deepEqual(syncRes.missing, ['gpt-4-legacy']);
  assert.equal(syncRes.unchangedCount, 4);

  const calls = [];
  const rpc = async (method, params) => {
    calls.push({ method, params });
    if (method === 'providers.list') return { providers: [{ id: 'p1', name: 'P1', models: [] }] };
    if (method === 'providers.create') return { provider: { id: 'p2', name: 'Custom', models: [] } };
    if (method === 'providers.test') return { outcome: 'ok', latencyMs: 85, message: null, httpStatus: 200 };
    if (method === 'providers.applyModelSync') return { provider: { id: 'p1', name: 'P1', models: [{ id: 'm1', enabled: true }] } };
    return null;
  };

  const listed = await listModelProviders(rpc);
  assert.equal(listed.length, 1);
  const created = await createModelProvider(rpc, {
    name: 'Custom',
    endpoints: { openaiResponses: 'https://api.custom.dev/v1/responses' },
    models: [{ id: 'm1', enabled: true }],
  });
  assert.equal(created?.id, 'p2');
  assert.deepEqual(calls.at(-1).params.endpoints, { responses: 'https://api.custom.dev/v1/responses' });
  const tested = await testModelProvider(rpc, 'p1', 'm1');
  assert.deepEqual(calls.at(-1).params, { providerId: 'p1', modelId: 'm1' });
  assert.equal(tested.ok, true);
  await applyModelProviderSync(rpc, 'p1', [{ id: 'm1', enabled: true }], ['old-m']);
  assert.equal(calls.map((c) => c.method).join(','),
    'providers.list,providers.create,providers.test,providers.applyModelSync');
});

// The computer turns a request away that names a field any other way, so these spell them out.
test('Model providers are read and written with the names the computer uses', async () => {
  const wireModel = {
    id: 'claude-sonnet-4-6', name: 'Claude Sonnet 4.6', enabled: true, contextWindow: 200000,
    price: { input: 3, output: 15, currency: 'USD' }, source: 'synced', edits: { price: true }, protocols: ['anthropic'],
  };
  const wireProvider = {
    id: 'relay', name: 'Relay', kind: 'custom', presetId: null, disabled: false,
    key: { set: true, last4: '94A2' },
    endpoints: { anthropic: 'https://r.example', chat: 'https://r.example/v1', gemini: 'https://r.example/v1beta' },
    balance: { total: 18.5, currency: 'USD', fetchedAt: 1700000000000, error: null },
    models: [wireModel],
  };
  const calls = [];
  const rpc = async (method, params) => {
    calls.push({ method, params });
    if (method === 'providers.list') return [wireProvider];
    if (method === 'providers.syncModels') {
      return { providerId: 'relay', upstreamCount: 3, added: [{ id: 'new', contextWindow: null }], missing: ['gone'], unchanged: ['a', 'b'] };
    }
    if (method === 'providers.test') return { outcome: 'auth_error', latencyMs: 90, message: 'Bad key', models: [] };
    if (method === 'providers.import') return { provider: wireProvider };
    return wireProvider;
  };

  const [relay] = await listModelProviders(rpc);
  assert.equal(relay.hasKey, true);
  assert.equal(relay.keyHint, '••••94A2');

  // A key held by the computer after an address change stays marked unconfirmed even when `set` is false.
  const [held] = parseHostModelProviders([{
    id: 'held', name: 'Held', endpoints: { chat: 'https://new.example/v1' }, models: [],
    key: { set: false, last4: null, held: true, unconfirmed: true },
  }]);
  assert.equal(held.hasKey, true);
  assert.equal(held.keyUnconfirmed, true);
  assert.equal(held.keyHeld, true);
  assert.equal(relay.endpoints.gemini, 'https://r.example/v1beta');
  assert.equal(formatProviderBalance(relay.balance), '$18.50');
  assert.equal(formatProviderCompactPrice(relay.models[0].pricing), '$3.00 / $15.00');

  // Changing one address keeps the others, the Gemini one too.
  await updateModelProvider(rpc, 'relay', { endpoints: { ...relay.endpoints, openaiChat: 'https://new.example/v1' } });
  assert.deepEqual(calls.at(-1), {
    method: 'providers.update',
    params: {
      providerId: 'relay',
      patch: { endpoints: { anthropic: 'https://r.example', chat: 'https://new.example/v1', gemini: 'https://r.example/v1beta' } },
    },
  });

  await updateModelProvider(rpc, 'relay', { enabled: false });
  assert.deepEqual(calls.at(-1).params, { providerId: 'relay', patch: { disabled: true } });

  // A model's switch keeps what the phone does not show, such as its price edits.
  await updateModelProvider(rpc, 'relay', {
    models: changedProviderModels(relay.models, 'claude-sonnet-4-6', { enabled: false }),
  });
  assert.deepEqual(calls.at(-1).params.patch.models, [{ ...wireModel, enabled: false, userModified: true }]);

  const tested = await testModelProvider(rpc, 'relay');
  assert.deepEqual(calls.at(-1).params, { providerId: 'relay' });
  assert.equal(tested.ok, false);
  assert.equal(tested.error, 'Bad key');

  const sync = await syncModelProviderModels(rpc, 'relay');
  assert.deepEqual(sync.removed, ['gone']);
  assert.equal(sync.unchangedCount, 2);
  await applyModelProviderSync(rpc, 'relay', sync.added, sync.removed);
  assert.deepEqual(calls.at(-1).params, {
    providerId: 'relay',
    add: [{ id: 'new', contextWindow: null, enabled: true, source: 'synced' }],
    remove: ['gone'],
  });

  const [preset] = parseProviderPresets({
    sequence: 1,
    presets: [{
      id: 'moon', name: 'Moon', icon: 'moon', category: 'official', authKind: 'bearer', currency: 'CNY',
      endpoints: { chat: 'https://moon.example/v1' }, balance: { reader: 'moonshot' },
      models: [
        { id: 'm-1', contextWindow: 128000, price: null, recommended: true },
        { id: 'm-2', contextWindow: null, price: null },
      ],
    }],
  });
  await createModelProvider(rpc, {
    name: 'Moon', preset, endpoints: preset.endpoints, models: preset.defaultModels, apiKey: 'k',
  });
  assert.deepEqual(calls.at(-1), {
    method: 'providers.create',
    params: {
      name: 'Moon', presetId: 'moon', icon: 'moon', authKind: 'bearer', currency: 'CNY',
      endpoints: { chat: 'https://moon.example/v1' }, balanceSpec: { reader: 'moonshot' }, apiKey: 'k',
      models: [
        { id: 'm-1', contextWindow: 128000, price: null, recommended: true, enabled: true, source: 'preset' },
        { id: 'm-2', contextWindow: null, price: null, enabled: false, source: 'preset' },
      ],
    },
  });

  const [found] = parseDiscoveredConfigProviders([{
    id: 'env', agentId: 'claude-code', sourceFile: '/home/me/.claude/settings.json', hostLabel: 'r.example',
    baseUrl: 'https://r.example', keyFound: true, keyLast4: '94A2', model: 'claude-sonnet-4-6',
  }]);
  assert.equal((await importDiscoveredProvider(rpc, found))?.id, 'relay');
  assert.deepEqual(calls.at(-1), {
    method: 'providers.import',
    params: { agentId: 'claude-code', discoveredId: 'env', name: 'r.example', bindAgent: true },
  });
});

test('A provider turned on for agents keeps their other providers and names the agents that refuse', async () => {
  const stored = {
    'claude-code': {
      bindings: [{ providerId: 'direct', mainModel: 'opus', fastModel: 'haiku', contextWindow: 200000 }],
    },
    codex: { bindings: [{ providerId: 'relay', mainModel: 'gpt', convert: false }, { providerId: 'direct' }] },
  };
  const writes = [];
  const rpc = async (method, params) => {
    if (method === 'agentProviders.listAll') return stored;
    writes.push({ method, params });
    if (params.agentId === 'cursor') throw new Error('Not allowed');
    return { bindings: params.selections ?? [] };
  };

  const on = await setProviderForAgents(rpc, 'relay', true, ['claude-code', 'codex', 'opencode', 'cursor']);
  const sent = (id) => writes.find((w) => w.params.agentId === id).params.selections;
  assert.deepEqual(sent('claude-code'), [
    { providerId: 'direct', mainModel: 'opus', fastModel: 'haiku', contextWindow: 200000 },
    { providerId: 'relay' },
  ]);
  // One that is off only because its conversion was turned off comes back in its place.
  assert.deepEqual(sent('codex'), [
    { providerId: 'relay', mainModel: 'gpt', convert: true },
    { providerId: 'direct' },
  ]);
  assert.deepEqual(sent('opencode'), [{ providerId: 'relay' }]);
  assert.deepEqual(on.failures, { cursor: 'Not allowed' });
  assert.deepEqual(Object.keys(on.configs).sort(), ['claude-code', 'codex', 'opencode']);

  writes.length = 0;
  await setProviderForAgents(rpc, 'relay', false, ['codex']);
  assert.deepEqual(writes, [{
    method: 'agentProviders.disconnect', params: { agentId: 'codex', providerId: 'relay' },
  }]);
});

test('Nothing is written when the agents\' providers cannot be read', async () => {
  for (const answer of [() => { throw new Error('Offline'); }, () => null]) {
    const writes = [];
    const rpc = async (method) => {
      if (method === 'agentProviders.listAll') return answer();
      writes.push(method);
      return { bindings: [] };
    };
    await assert.rejects(setProviderForAgents(rpc, 'relay', true, ['claude-code']));
    assert.deepEqual(writes, []);
  }
});

test('Managed SSH Vault parsers, endpoint formatting, and SHA256 mismatch confirmation guard', async () => {
  const snapshot = parseSshVaultSnapshot({
    enabled: true,
    mismatchServerIds: ['srv-prod'],
    servers: [
      {
        id: 'srv-prod',
        alias: 'prod-1',
        host: '10.0.1.5',
        port: 2222,
        username: 'deploy',
        tier: 'production',
        hostKey: { algorithm: 'ssh-ed25519', fingerprint: 'SHA256:AAAA', verifiedAt: 1700000000000 },
      },
      {
        id: 'srv-deleted',
        alias: 'old',
        host: '10.0.1.9',
        port: 22,
        username: 'root',
        tier: 'standard',
        deletedAt: 1700000001000,
      },
    ],
    credentials: [
      { id: 'c1', label: 'Prod Key', authType: 'key', hasSecret: true },
      { id: 'c2', label: 'Old Key', authType: 'password', hasSecret: true, deletedAt: 1700000002000 },
    ],
  });

  const activeSrvs = activeSshVaultServers(snapshot.servers);
  assert.equal(activeSrvs.length, 1);
  assert.equal(sshServerEndpoint(activeSrvs[0]), 'deploy@10.0.1.5:2222');
  assert.equal(activeSshVaultCredentials(snapshot.credentials).length, 1);

  const probes = parseSshProbeResults([
    {
      serverId: 'srv-new',
      alias: 'staging',
      endpoint: 'ubuntu@10.0.2.4',
      status: 'unverified',
      receivedAlgorithm: 'ssh-ed25519',
      receivedFingerprint: 'SHA256:NEWKEY',
    },
    {
      serverId: 'srv-prod',
      alias: 'prod-1',
      endpoint: 'deploy@10.0.1.5:2222',
      status: 'mismatch',
      expectedAlgorithm: 'ssh-ed25519',
      expectedFingerprint: 'SHA256:AAAA',
      receivedAlgorithm: 'ssh-ed25519',
      receivedFingerprint: 'SHA256:BBBB',
    },
  ]);

  // Must block trusting while any mismatch lacks explicit confirmation!
  assert.equal(canTrustSshProbes(probes, []), false);
  // Once explicitly confirmed, trusting is permitted.
  assert.equal(canTrustSshProbes(probes, ['srv-prod']), true);
  // Matched-only probe has nothing to trust.
  assert.equal(canTrustSshProbes([{ serverId: 's1', alias: 'a', endpoint: 'x', status: 'matched' }], []), false);

  // Git-only SSH hosts decode cleanly without becoming unreachable or verified/trustable.
  const gitOnlyProbes = parseSshProbeResults([
    {
      serverId: 'srv-git',
      alias: 'github',
      host: 'github.com',
      port: 22,
      username: 'git',
      status: 'git_only',
      latencyMs: 38,
    },
    {
      serverId: 'srv-git-fp',
      alias: 'gitlab',
      host: 'gitlab.example.org',
      port: 2222,
      username: 'git',
      status: 'git_only',
      algorithm: 'ssh-ed25519',
      fingerprint: 'SHA256:GITONLYKEY',
    },
    {
      serverId: 'srv-git-msg',
      alias: 'codeberg',
      host: 'codeberg.org',
      port: 22,
      username: 'git',
      status: 'git_only',
      error: 'Interactive shell disabled',
    },
  ]);
  assert.equal(gitOnlyProbes.length, 3);
  assert.equal(gitOnlyProbes[0].status, 'git_only');
  assert.equal(gitOnlyProbes[0].endpoint, 'git@github.com');
  assert.equal(gitOnlyProbes[0].latencyMs, 38);
  assert.equal(gitOnlyProbes[0].error, undefined);
  assert.equal(gitOnlyProbes[1].status, 'git_only');
  assert.equal(gitOnlyProbes[1].endpoint, 'git@gitlab.example.org:2222');
  assert.equal(gitOnlyProbes[2].status, 'git_only');
  assert.equal(gitOnlyProbes[2].error, 'Interactive shell disabled');
  // git_only must never be treated as verified or produce a host-key trust entry.
  assert.notEqual(gitOnlyProbes[0].status, 'matched');
  assert.equal(canTrustSshProbes(gitOnlyProbes, []), false);
  assert.equal(canTrustSshProbes(gitOnlyProbes, ['srv-git', 'srv-git-fp']), false);
  assert.deepEqual(trustableSshHostKeyEntries(gitOnlyProbes, ['srv-git-fp']), []);
  // Mixed probe batch: only the genuinely unverified server becomes trustable; git_only is excluded.
  const mixedBatch = [...gitOnlyProbes, probes[0]];
  assert.equal(canTrustSshProbes(mixedBatch, []), true);
  assert.deepEqual(trustableSshHostKeyEntries(mixedBatch, []), [
    {
      serverId: 'srv-new',
      algorithm: 'ssh-ed25519',
      fingerprint: 'SHA256:NEWKEY',
      replaceExisting: false,
    },
  ]);

  // Bilingual copy and icon helpers for git_only vs failure states.
  assert.equal(sshProbeGitOnlyBadgeText('en'), 'Git only');
  assert.equal(sshProbeGitOnlyBadgeText('zh-CN'), '仅用于 Git');
  assert.ok(sshProbeGitOnlyDetailText('en').includes('Git-only'));
  assert.ok(sshProbeGitOnlyDetailText('zh-CN').includes('Git'));
  assert.equal(sshProbeUnreachableBadgeText('en'), 'Unreachable');
  assert.equal(sshProbeUnreachableBadgeText('zh-CN'), '连不上');
  assert.equal(sshProbeErrorBadgeText('en'), 'Probe failed');
  assert.equal(sshProbeErrorBadgeText('zh-CN'), '探测失败');
  assert.ok(sshProbeFailedDetailText('en').length > 0);
  assert.ok(sshProbeFailedDetailText('zh-CN').length > 0);
  assert.equal(sshProbeStatusIcon('git_only'), 'branch');
  assert.equal(sshProbeStatusIcon('matched'), 'check-circle');
  assert.equal(sshProbeStatusIcon('mismatch'), 'alert');
  assert.equal(sshProbeStatusIcon('unverified'), 'shield');
  assert.equal(sshProbeStatusIcon('unreachable'), 'alert-circle');
  assert.equal(sshProbeStatusIcon('error'), 'alert-circle');

  // Legacy hosts (without git_only) and unknown future status values stay safe.
  const legacyAndUnknown = parseSshProbeResults({
    results: [
      { serverId: 's-ver', alias: 'web', status: 'verified', latencyMs: 12 },
      { serverId: 's-ok', alias: 'ok-host', status: 'ok' },
      { serverId: 's-unreach', alias: 'down', status: 'unreachable', error: 'Connection timed out.' },
      { serverId: 's-timeout', alias: 'slow', status: 'timeout' },
      { serverId: 's-future', alias: 'future', status: 'rate_limited' },
      { serverId: 's-bad-type', alias: 'bad', status: 42 },
      { serverId: 's-missing', alias: 'missing' },
    ],
  });
  assert.deepEqual(
    legacyAndUnknown.map((p) => [p.serverId, p.status]),
    [
      ['s-ver', 'matched'],
      ['s-ok', 'matched'],
      ['s-unreach', 'unreachable'],
      ['s-timeout', 'unreachable'],
      ['s-future', 'error'],
      ['s-bad-type', 'error'],
      ['s-missing', 'error'],
    ],
  );
  assert.equal(canTrustSshProbes(legacyAndUnknown, []), false);

  // Probing a git_only server via RPC leaves an unverified server's snapshot hostKey unchanged.
  const unverifiedSnapshot = parseSshVaultSnapshot({
    enabled: true,
    servers: [
      { id: 'srv-git', alias: 'github', host: 'github.com', port: 22, username: 'git', tier: 'standard' },
    ],
    credentials: [],
  });
  assert.equal(unverifiedSnapshot.servers[0].hostKey, undefined);
  const gitOnlyRpcRes = await probeSshServers(async (method) => {
    assert.equal(method, 'ssh.probeServers');
    return [
      { serverId: 'srv-git', alias: 'github', host: 'github.com', port: 22, username: 'git', status: 'git_only' },
    ];
  }, ['srv-git']);
  assert.equal(gitOnlyRpcRes[0].status, 'git_only');
  assert.equal(canTrustSshProbes(gitOnlyRpcRes, []), false);
  assert.equal(unverifiedSnapshot.servers[0].hostKey, undefined);

  const audits = parseSshAuditRecords({
    records: [{ id: 'a1', timestamp: 1700000005000, action: 'exec', serverAlias: 'prod-1', command: 'uptime', exitCode: 0 }],
  });
  assert.equal(audits[0].command, 'uptime');

  const forwards = parseSshPortForwards({
    forwards: [{ id: 'f1', serverId: 'srv-prod', serverAlias: 'prod-1', localPort: 5432, remotePort: 5432 }],
  });
  assert.equal(forwards[0].localHost, '127.0.0.1');

  const leases = parseSshLeases({
    leases: [{ id: 'l1', sessionId: 's1', agentName: 'Claude', serverIds: ['srv-prod'], serverAliases: ['prod-1'], tier: 'production', level: 'exec', expiresAt: null }],
  });
  assert.equal(leases[0].level, 'exec');

  const rpcCalls = [];
  const rpc = async (method, params) => {
    rpcCalls.push({ method, params });
    if (method === 'sshVault.upsertServer') return { ...params.input, id: 'srv-dev', groups: [], note: '' };
    if (method === 'ssh.probeServers') return { results: [] };
    return { enabled: true, servers: [], credentials: [] };
  };
  const saved = await upsertSshServer(rpc, { alias: 'dev', host: '10.0.0.1', port: 22, username: 'me', tier: 'standard' });
  assert.equal(saved.id, 'srv-dev');
  assert.equal(saved.host, '10.0.0.1');
  await probeSshServers(rpc, ['srv-prod']);
  await trustSshHostKeys(rpc, [{ serverId: 'srv-prod', algorithm: 'ssh-ed25519', fingerprint: 'SHA256:BBBB', replaceExisting: true }]);
  assert.deepEqual(rpcCalls.map((c) => c.method), ['sshVault.upsertServer', 'ssh.probeServers', 'sshVault.trustHostKeys']);
});

const sshLogin = { id: 'login', name: 'Build', authType: 'managed_password', updatedAt: 123 };

test('SSH credential saves return the single login from the computer', async () => {
  const saved = await upsertSshCredential(async () => sshLogin, { label: 'Build', authType: 'password' });
  assert.equal(saved.id, sshLogin.id);
  assert.equal(saved.label, sshLogin.name);
  assert.equal(saved.authType, 'password');
});

for (const [type, wire, fields] of [
  ['password', 'managed_password', ['password']],
  ['key', 'managed_key', ['privateKey', 'passphrase']],
  ['agent', 'ssh_agent', ['agentProvider']],
]) {
  test(`SSH ${type} sends only its own fields and renames without resending secrets`, async () => {
    const secret = 'synthetic-' + type;
    const passphrase = 'synthetic-phrase';
    const rpc = async (method, { input }) => {
      assert.equal(method, 'sshVault.upsertCredential');
      if (!input.name?.trim()) throw new Error('Missing credential name');
      assert.equal(input.authType, wire);
      const expected = input.id ? ['id', ...(type === 'agent' ? ['agentProvider'] : [])] : fields;
      assert.deepEqual(Object.keys(input).sort(), ['name', 'authType', ...expected].sort());
      if (!input.id && type === 'key') assert.ok(input.privateKey === secret && input.passphrase === passphrase);
      if (!input.id && type === 'password') assert.ok(input.password === secret);
      if (type === 'agent') assert.equal(input.agentProvider, 'system');
      return { ...sshLogin, name: input.name, authType: wire, agentProvider: input.agentProvider };
    };
    const saved = await upsertSshCredential(rpc, {
      label: 'Build', authType: type, secret, passphrase, agentProvider: 'system',
    });
    assert.equal(saved.authType, type);
    const renamed = await upsertSshCredential(rpc, {
      id: saved.id, label: 'Deploy', authType: type, secret: '', passphrase: '', agentProvider: saved.agentProvider,
    });
    assert.equal(renamed.label, 'Deploy');
    assert.equal(renamed.id, sshLogin.id);
  });
}

test('SSH keeps the selected agent socket and rejects unsupported options before sending', async () => {
  const credential = { label: 'Work', authType: 'agent', agentProvider: 'custom', customAgentSocket: '/example/socket' };
  const saved = await upsertSshCredential(async (_, { input }) => {
    assert.equal(input.agentProvider, 'custom');
    assert.equal(input.agentSocketPath, credential.customAgentSocket);
    return { ...input, id: 'c', updatedAt: 123 };
  }, credential);
  assert.equal(saved.customAgentSocket, credential.customAgentSocket);
  let calls = 0;
  const rpc = async () => { calls++; return sshLogin; };
  await assert.rejects(upsertSshCredential(rpc, { ...credential, agentProvider: 'bitwarden' }));
  await assert.rejects(upsertSshCredential(rpc, { ...credential, authType: 'key_file' }));
  assert.equal(calls, 0);
});

test('SSH validates the identity and kind of save replies before applying parser defaults', async () => {
  const server = { id: 'web', alias: 'web', host: 'web.example', port: 22, username: 'user',
    groups: [], tier: 'standard', note: '' };
  for (const result of [null, sshLogin, { id: server.id }, { ...server, id: ' ' },
    { ...server, id: 'another' }, { ...server, port: undefined }, { ...server, host: '' }]) {
    await assert.rejects(upsertSshServer(async () => result, server));
  }
  const input = { id: sshLogin.id, label: 'Build', authType: 'password' };
  for (const result of [null, server, { id: sshLogin.id }, { ...sshLogin, id: undefined },
    { ...sshLogin, id: 'other' }, { ...sshLogin, name: '' }, { ...sshLogin, authType: 'managed_key' },
    { ...sshLogin, updatedAt: undefined }]) {
    await assert.rejects(upsertSshCredential(async () => result, input));
  }
});

test('SSH accepts complete wrapped and empty lists and refuses incomplete or damaged rows', async () => {
  const credentials = ['managed_password', 'managed_key', 'ssh_agent', 'key_file'].map((authType, i) =>
    ({ ...sshLogin, id: String(i), authType }));
  const read = async (vault) => fetchSshVault(async () => ({ vault }));
  const snapshot = await read({ servers: [], credentials });
  assert.deepEqual(snapshot.credentials.map(c => c.authType), ['password', 'key', 'agent', 'key_file']);
  assert.deepEqual((await read({ servers: [], credentials: [] })).credentials, []);
  for (const result of [{ servers: [] }, { credentials: [] }, { servers: [], credentials: {} },
    { servers: [null], credentials: [] }, { servers: [], credentials: [{}] },
    { servers: [sshLogin], credentials: [] }, { servers: [], credentials: [{ ...sshLogin, authType: 'other' }] }]) {
    await assert.rejects(read(result));
  }
});

const SSH_SNAPSHOT = {
  enabled: true,
  plainTextSecrets: false,
  servers: [
    {
      id: 'srv-prod', alias: '10-0-1-5', name: 'Prod', host: '10.0.1.5', port: 2222, username: 'deploy',
      groups: ['Web'], tier: 'production', note: 'Main', signIn: 'credential', source: 'manual', credentialId: 'c1',
      hostKey: { algorithm: 'ssh-ed25519', fingerprint: 'SHA256:AAAA', verifiedAt: 1700000000000 },
      lastCheck: { status: 'host_key_changed', checkedAt: 1700000000001 }, updatedAt: 1,
    },
    {
      id: 'srv-config', alias: 'box', host: 'box.example.com', port: 22, username: 'me', groups: [], tier: 'standard',
      note: '', signIn: 'ssh_config', source: 'ssh_config', lastCheck: { status: 'ready', checkedAt: 1 }, updatedAt: 1,
    },
    {
      id: 'srv-deleted', alias: 'old', host: '10.0.1.9', port: 22, username: 'root', groups: [], tier: 'standard', note: '',
      lastCheck: { status: 'host_key_changed', checkedAt: 1 }, updatedAt: 1, deletedAt: 1700000001000,
    },
  ],
  credentials: [
    { id: 'c1', name: 'Prod key', authType: 'managed_key', keyAlgorithm: 'ssh-ed25519', hasPassphrase: true, updatedAt: 1 },
    { id: 'c2', name: 'Agent', authType: 'ssh_agent', agentProvider: 'custom', agentSocketPath: '~/agent.sock', agentPublicKey: 'ssh-ed25519 AAAA', updatedAt: 1 },
    { id: 'c3', name: 'File', authType: 'key_file', keyFilePath: '~/.ssh/id_ed25519', updatedAt: 1 },
    { id: 'c4', name: 'Old', authType: 'managed_password', updatedAt: 1, deletedAt: 2 },
  ],
};

test('SSH servers and credentials are read as the computer names them', () => {
  const snapshot = parseSshVaultSnapshot(SSH_SNAPSHOT);
  const servers = activeSshVaultServers(snapshot.servers);
  assert.deepEqual(servers.map(sshVaultServerName), ['Prod', 'box']);
  assert.equal(sshServerEndpoint(servers[0]), 'deploy@10.0.1.5:2222');
  assert.deepEqual(servers[0].groups, ['Web']);
  assert.equal(servers[0].note, 'Main');
  assert.deepEqual(servers.map((s) => s.signsInBySshConfig), [false, true]);
  const imported = parseSshVaultSnapshot({ ...SSH_SNAPSHOT,
    servers: [{ ...SSH_SNAPSHOT.servers[0], source: 'ssh_config', signIn: 'credential' }],
  }).servers[0];
  assert.equal(imported.fromSshConfig, true);
  assert.equal(imported.signsInBySshConfig, false);
  assert.equal(imported.credentialId, 'c1');
  assert.deepEqual(snapshot.mismatchServerIds, ['srv-prod']);
  const credentials = activeSshVaultCredentials(snapshot.credentials);
  assert.deepEqual(credentials.map((c) => [c.label, c.authType]), [
    ['Prod key', 'key'], ['Agent', 'agent'], ['File', 'key_file'],
  ]);
  assert.equal(credentials[1].customAgentSocket, '~/agent.sock');
  assert.equal(credentials[2].keyFilePath, '~/.ssh/id_ed25519');
  assert.throws(() => parseSshVaultSnapshot(null));
});

test('Saving an SSH server sends all the computer keeps of it', () => {
  const server = { name: ' Prod ', host: '10.0.0.1', port: 22, username: 'me', tier: 'standard', groups: ['Web'], note: 'Main', credentialId: 'c1', signsInBySshConfig: false };
  assert.deepEqual(encodeSshServerUpsertInput({ ...server, id: 's1' }), {
    id: 's1', name: 'Prod', host: '10.0.0.1', port: 22, username: 'me', tier: 'standard', groups: ['Web'], note: 'Main',
    signIn: 'credential', credentialId: 'c1',
  });
  // None chosen takes the old one away; the computer keeps one that is left out.
  assert.equal(encodeSshServerUpsertInput({ ...server, credentialId: '' }).credentialId, null);
  assert.equal(encodeSshServerUpsertInput({ ...server, name: ' ' }).name, null);
  const byConfig = encodeSshServerUpsertInput({ ...server, signsInBySshConfig: true });
  assert.equal(byConfig.signIn, 'ssh_config');
  assert.equal(byConfig.credentialId, null);
});

test('A typed SSH port is taken as it is or refused', () => {
  assert.deepEqual(['', ' 2222 ', '65535', '0', '65536', '22a', '2.5'].map(sshPortFrom), [22, 2222, 65535, undefined, undefined, undefined, undefined]);
});

test('key-file logins remain read-only, even with a host path supplied', () => {
  assert.throws(() => encodeSshCredentialUpsertInput({ label: 'File', authType: 'key_file', keyFilePath: '~/.ssh/id' }));
});

test('Host keys an SSH check found are trusted only when a changed one is confirmed', () => {
  const at = { host: '10.0.2.4', port: 22, username: 'me' };
  const probes = parseSshProbeResults([
    { ...at, serverId: 'srv-new', alias: 'staging', status: 'new_fingerprint', algorithm: 'ssh-ed25519', fingerprint: 'SHA256:NEWKEY', publicKeyBase64: 'AAAAC3', hostPattern: '10.0.2.4' },
    { ...at, serverId: 'srv-prod', alias: 'prod', status: 'mismatch', expectedAlgorithm: 'ssh-ed25519', expectedFingerprint: 'SHA256:AAAA', algorithm: 'ssh-rsa', fingerprint: 'SHA256:BBBB' },
  ]);
  assert.deepEqual(probes.map((p) => [p.status, p.receivedAlgorithm, p.receivedFingerprint, p.publicKeyBase64, p.hostPattern]), [
    ['unverified', 'ssh-ed25519', 'SHA256:NEWKEY', 'AAAAC3', '10.0.2.4'],
    ['mismatch', 'ssh-rsa', 'SHA256:BBBB', undefined, undefined],
  ]);
  // Must block trusting while any mismatch lacks explicit confirmation!
  assert.equal(canTrustSshProbes(probes, []), false);
  assert.equal(canTrustSshProbes(probes, ['srv-prod']), true);
  const others = parseSshProbeResults(['verified', 'auth_failed', 'git_only', 'unreachable', 'error']
    .map((status) => ({ ...at, serverId: status, alias: status, status, algorithm: 'ssh-ed25519', fingerprint: 'SHA256:AAAA' })));
  assert.deepEqual(others.map((p) => p.status), ['matched', 'auth_failed', 'git_only', 'unreachable', 'error']);
  assert.equal(canTrustSshProbes(others, []), false);
});

test('SSH requests carry what the computer takes', async () => {
  const calls = [];
  const answers = {
    'sshVault.upsertServer': SSH_SNAPSHOT.servers[0],
    'sshVault.trustHostKeys': SSH_SNAPSHOT,
    'ssh.probeServers': [],
    'ssh.listLeases': [{ id: 'l1', sessionId: 's1', agentName: 'Claude', serverIds: ['srv-prod'], serverAliases: ['prod-1'], tier: 'production', level: 'exec', createdAt: 1, expiresAt: null, approvedByDevice: 'Phone' }],
    'ssh.listForwards': [{ id: 'f1', sessionId: 's1', serverId: 'srv-prod', serverAlias: 'prod-1', localHost: '127.0.0.1', localPort: 5432, remoteHost: 'localhost', remotePort: 5432, createdAt: 1 }],
    'ssh.revokeLease': { revoked: 1 },
    'sshVault.queryAudit': [{ id: 'a1', timestamp: 5, hostName: 'Mac', sessionId: 's1', agentName: 'Claude', action: 'exec', servers: ['prod-1', 'prod-2'], command: 'uptime', summary: 'Ran uptime', exitCodes: { 'prod-1': 0 }, ok: false }],
    'sshVault.exportAudit': '{"id":"a1"}\n',
  };
  const rpc = async (method, params) => {
    calls.push([method, params]);
    return answers[method];
  };
  await upsertSshServer(rpc, { name: 'dev', host: '10.0.0.1', port: 22, username: 'me', tier: 'standard', credentialId: '', signsInBySshConfig: false, groups: [], note: '' });
  await probeSshServers(rpc, ['srv-prod']);
  await trustSshHostKeys(rpc, [{ serverId: 'srv-prod', algorithm: 'ssh-ed25519', fingerprint: 'SHA256:BBBB', publicKeyBase64: 'AAAAC3', hostPattern: '10.0.1.5', replaceExisting: true }]);
  assert.equal((await listSshLeases(rpc))[0].level, 'exec');
  assert.equal((await listSshForwards(rpc))[0].remoteHost, 'localhost');
  await revokeAllSshLeases(rpc);
  const [record] = await querySshAudit(rpc, { query: ' uptime ', action: 'exec', limit: 100 });
  assert.deepEqual([record.servers, record.command, record.summary, record.ok], [['prod-1', 'prod-2'], 'uptime', 'Ran uptime', false]);
  assert.equal(await exportSshAuditJsonl(rpc), '{"id":"a1"}\n');
  assert.deepEqual(calls.slice(1), [
    ['ssh.probeServers', { serverIds: ['srv-prod'] }],
    ['sshVault.trustHostKeys', { entries: [{ serverId: 'srv-prod', algorithm: 'ssh-ed25519', fingerprint: 'SHA256:BBBB', replace: true, publicKeyBase64: 'AAAAC3', hostPattern: '10.0.1.5' }] }],
    // The computer refuses these two without an object.
    ['ssh.listLeases', {}],
    ['ssh.listForwards', {}],
    ['ssh.revokeLease', { all: true }],
    ['sshVault.queryAudit', { query: { query: 'uptime', action: 'exec', limit: 100 } }],
    ['sshVault.exportAudit', null],
  ]);
});

test('Dynamic Themes CSS color parser (#hex, rgb, hsl, oklch, oklab), fallback inheritance, and RPC parsing', async () => {
  // Hex formats
  assert.equal(rgbaToArkHex(parseThemeColorRgba('#3c85e9')), '#3C85E9');
  assert.equal(rgbaToArkHex(parseThemeColorRgba('#fff')), '#FFFFFF');
  assert.equal(rgbaToArkHex(parseThemeColorRgba('#0008')), '#88000000');

  // rgb / rgba (comma and modern space/slash syntax)
  assert.equal(rgbaToArkHex(parseThemeColorRgba('rgb(60, 133, 233)')), '#3C85E9');
  assert.equal(rgbaToArkHex(parseThemeColorRgba('rgb(60 133 233 / 50%)')), '#803C85E9');
  assert.equal(rgbaWithAlphaToArkHex(parseThemeColorRgba('#3C85E9'), 0.25), '#403C85E9');

  // hsl / hsla
  const hslBlue = parseThemeColorRgba('hsl(240, 100%, 50%)');
  assert.ok(hslBlue);
  assert.equal(hslBlue.r, 0);
  assert.equal(hslBlue.g, 0);
  assert.equal(hslBlue.b, 255);

  // oklab & oklch
  const whiteOklab = parseThemeColorRgba('oklab(1 0 0)');
  assert.ok(whiteOklab);
  assert.equal(whiteOklab.r, 255);
  assert.equal(whiteOklab.g, 255);
  assert.equal(whiteOklab.b, 255);

  const vividOklch = parseThemeColorRgba('oklch(0.65 0.18 250)');
  assert.ok(vividOklch);
  assert.ok(vividOklch.b > vividOklch.r, 'Hue 250deg in oklch should be predominantly blue');

  // transparent & invalid
  assert.equal(parseThemeColorRgba('transparent')?.a, 0);
  assert.equal(parseThemeColorRgba('not-a-color'), undefined);

  // Fallback token inheritance: switch-on -> control-on -> attention
  const tokens = {
    'bg-surface': '#1B1D24',
    attention: '#F2581B',
  };
  assert.equal(rgbaToArkHex(resolveThemeColorToken(tokens, 'switch-on')), '#F2581B');
  assert.equal(rgbaToArkHex(resolveThemeColorToken(tokens, 'bg-raised')), '#1B1D24');
  const resolvedMap = resolveThemeVariantHexMap(tokens);
  assert.equal(resolvedMap['send'], '#F2581B');
  assert.equal(resolvedMap['primary-foreground'], '#1B1D24');

  // Protocol parsing including conflict token
  const conflict = parseThemeInstallResponse({
    ok: false,
    conflict: true,
    conflictToken: 'tok-99',
    existingName: 'Nordic Ink',
  });
  assert.equal(conflict.conflict, true);
  assert.equal(conflict.conflictToken, 'tok-99');
  assert.equal(conflict.existingName, 'Nordic Ink');

  const rpc = async (method) => {
    if (method === 'themes.get') {
      return {
        activeId: 'nord',
        themes: [
          { id: KETTU_THEME_BUILTIN_ID, name: 'Kettu', builtin: true, light: {}, dark: {} },
          { id: 'nord', name: 'Nord', author: 'Arctic', tokens: { light: { 'bg-app': '#ECEFF4' }, dark: { 'bg-app': '#2E3440' } } },
        ],
      };
    }
    if (method === 'themes.add') {
      return { ok: true, theme: { id: 'custom-1', name: 'Custom', light: { 'bg-app': '#FFFFFF' }, dark: { 'bg-app': '#111111' } } };
    }
    return null;
  };

  const hostThemes = await fetchHostThemes(rpc);
  assert.equal(hostThemes.themes.length, 2);
  assert.equal(hostThemes.themes[1].theme.dark['bg-app'], '#2E3440');
  const added = await addCustomThemeJson(rpc, 'custom.json', '{}');
  assert.equal(added.ok, true);
});

test('Cloud Sync counts what waits for the user and shows the command an approval would run', () => {
  const approval = {
    id: 'g1', domain: 'mcp', itemId: 'server:github', summary: 'Local stdio MCP "github"', status: 'pending',
    command: 'npx', args: ['-y', '@modelcontextprotocol/server-github'], sourceDevice: 'MacBook Pro',
  };
  const handoff = { requestId: 'h1', direction: 'incoming', peerDeviceName: 'Studio Mac', sasCode: '482 910', status: 'pending' };
  const state = parseHostConfigSyncState({
    pendingApprovals: [approval, { ...approval, id: 'g2', status: 'approved' }],
    conflicts: [{ id: 'cf1', domain: 'settings', itemId: 'general', title: 'general' }],
    handoff,
  });
  assert.equal(syncPendingAttentionCount(state), 3);
  assert.equal(syncFullCommandLine(syncPendingApprovals(state)[0]), 'npx -y @modelcontextprotocol/server-github');
  assert.equal(syncActiveHandoff(state)?.sasCode, '482 910');
  const answered = parseHostConfigSyncState({ handoff: { ...handoff, status: 'completed' } });
  assert.equal(syncPendingAttentionCount(answered), 0);

  assert.equal(isSyncRpcRestrictedError('Method not supported: local only'), true);
  assert.equal(isSyncRpcRestrictedError('network timeout'), false);
});

const SYNC_STATE = {
  enabled: true, status: 'idle', plan: 'pro', cloudOff: false, keyInitialized: true, keyFingerprint: 'kt-9a8b7c6d',
  lastKeyVerifiedAt: null, lastSyncAt: 1700001000000, vaultGeneration: 14, objectCount: 88, syncedDomainCount: 12,
  usedBytes: 512000, quotaBytes: 52428800,
  coreDomains: {
    settings: true, themes: true, skills: true, mcp: true, workflows: true, 'commands-roles': true, plugins: false,
    memory: true, secrets: true, 'hosts-network': true, 'tasks-board': true, 'client-prefs': true,
  },
  optionalDomains: { botPersonas: true, routines: false, sshBookmarks: false, modelProviders: false },
  backendId: 'own', availableBackends: [{ id: 'own', name: 'Own relay', kind: 'own-relay' }],
  relayPushEnabled: false, autoTrustPairedKeyHandoff: true, requireExecutableGate: true,
  pendingApprovals: [
    { id: 'g1', kind: 'mcp_stdio', domain: 'mcp', itemId: 'docs', sourceDevice: 'Laptop', summary: 'docs', command: 'npx', args: ['-y', 'docs-server'], checksum: 'x', status: 'pending', createdAt: 1, updatedAt: 1 },
    { id: 'g2', kind: 'workflow', domain: 'workflows', itemId: 'w', sourceDevice: null, summary: 'w', checksum: 'x', status: 'approved', createdAt: 1, updatedAt: 1 },
  ],
  conflicts: [{ id: 'cf1', domain: 'memory', itemId: 'm', title: 'Build notes', canKeepBoth: true }],
  snapshots: [], maxSnapshots: 10, onlinePeers: [], error: null,
  handoff: { requestId: 'h1', direction: 'incoming', peerDeviceId: 'd2', peerDeviceName: 'Studio', viaLabel: '', sasCode: '482 910', createdAt: 1, expiresAt: 2, status: 'pending' },
};

test('Cloud sync is read as the computer sends it', () => {
  const state = parseHostConfigSyncState(SYNC_STATE);
  assert.equal(state.keyInitialized, true);
  assert.equal(state.availableBackends.find((b) => b.id === state.backendId)?.name, 'Own relay');
  // Every domain the computer has is listed, and says whether it is on.
  assert.deepEqual([...SYNC_CORE_DOMAIN_KEYS].sort(), Object.keys(SYNC_STATE.coreDomains).sort());
  assert.deepEqual([...SYNC_OPTIONAL_DOMAIN_KEYS].sort(), Object.keys(SYNC_STATE.optionalDomains).sort());
  assert.ok(state.coreDomains.get('memory'));
  assert.ok(state.optionalDomains.get('botPersonas'));
  assert.ok(!state.coreDomains.get('plugins'));
  assert.ok(!state.optionalDomains.get('routines'));
  assert.deepEqual(syncPendingApprovals(state).map(syncFullCommandLine), ['npx -y docs-server']);
  assert.equal(state.conflicts?.[0].title, 'Build notes');
  assert.equal(syncPendingAttentionCount(state), 3);
  assert.equal(isSyncRpcRestrictedError('Method not supported: local only'), true);
  assert.equal(isSyncRpcRestrictedError('network timeout'), false);
});

test('A sync key on its way is shown only while it waits', async () => {
  const handoff = (change) => parseHostConfigSyncState({ ...SYNC_STATE, handoff: change && { ...SYNC_STATE.handoff, ...change } });
  const incoming = syncActiveHandoff(handoff({}));
  assert.deepEqual([incoming?.incoming, incoming?.peerDeviceName, incoming?.sasCode], [true, 'Studio', '482 910']);
  assert.equal(syncActiveHandoff(handoff({ direction: 'outgoing' }))?.incoming, false);
  for (const status of ['approved', 'rejected', 'expired', 'completed', 'failed']) assert.equal(syncActiveHandoff(handoff({ status })), undefined, status);
  assert.equal(syncActiveHandoff(handoff(null)), undefined);

  const asked = await requestCloudSyncHandoff(async (method, params) => {
    assert.deepEqual([method, params], ['sync.handoff', {}]);
    return { ...SYNC_STATE, keyInitialized: false, handoff: { ...SYNC_STATE.handoff, direction: 'outgoing', status: 'failed', error: 'No answer' } };
  });
  assert.equal(asked.keyInitialized, false);
  assert.equal(asked.handoff?.error, 'No answer');
});

test('Owner-editable Remote Access D2 disconnect guard, HostSettings round-trip, and HostLoad 5m/15m/1h windows', () => {
  // Always confirm disable_remote, reset_remote, remove_this_device
  assert.equal(evaluateRemoteDisconnectGuard('disable_remote', {
    activeRoute: 'direct', relayEnabled: true, ownRelayEnabled: true, directEnabled: true,
  }).requiresConfirm, true);
  assert.equal(evaluateRemoteDisconnectGuard('reset_remote', {
    activeRoute: 'relay', relayEnabled: true, ownRelayEnabled: false, directEnabled: true,
  }).severe, true);

  // Disabling relay while connected over direct AND direct is enabled -> safe, no confirm
  assert.equal(evaluateRemoteDisconnectGuard('disable_official_relay', {
    activeRoute: 'direct', relayEnabled: true, ownRelayEnabled: false, directEnabled: true,
  }).requiresConfirm, false);

  // Disabling relay while connected over relay -> must confirm!
  const relayGuard = evaluateRemoteDisconnectGuard('disable_official_relay', {
    activeRoute: 'relay', relayEnabled: true, ownRelayEnabled: false, directEnabled: true,
  });
  assert.equal(relayGuard.requiresConfirm, true);
  assert.equal(relayGuard.willDisconnectNow, true);
  assert.equal(relayGuard.reasonKey, 'disable_active_relay');

  // Changing TCP port while on direct -> must confirm; while on relay -> safe
  assert.equal(evaluateRemoteDisconnectGuard('change_direct_port', {
    activeRoute: 'direct', relayEnabled: true, ownRelayEnabled: false, directEnabled: true,
  }).requiresConfirm, true);
  assert.equal(evaluateRemoteDisconnectGuard('change_direct_port', {
    activeRoute: 'relay', relayEnabled: true, ownRelayEnabled: false, directEnabled: true,
  }).requiresConfirm, false);

  // Owner-editable HostSettings parse & encode
  const parsedSettings = parseHostSettings({
    general: { defaultAgent: 'claude', sessionTitles: false },
    remote: {
      enabled: true, relay: true, direct: { enabled: true, web: false, port: 9443, addresses: [] },
      terminal: false, preventSleep: 'always', discoverable: false,
    },
  });
  assert.equal(parsedSettings?.general.sessionTitles, false);
  assert.equal(parsedSettings?.remote.terminal, false);
  assert.equal(parsedSettings?.remote.preventSleep, 'always');
  assert.equal(parsedSettings?.remote.directPort, 9443);

  const patch = encodeHostSettingsPatch({
    general: { sessionTitles: true, defaultAgent: 'codex' },
    remote: { terminal: true, directPort: 8888, discoverable: true },
  });
  assert.deepEqual(patch, {
    general: { defaultAgent: 'codex', sessionTitles: true },
    remote: { terminal: true, discoverable: true, direct: { port: 8888 } },
  });

  // HostLoad 5m / 15m / 1h rolling window filtering
  assert.equal(hostLoadWindowMs('5m'), 300000);
  assert.equal(hostLoadWindowMs('15m'), 900000);
  assert.equal(hostLoadWindowMs('1h'), 3600000);
  const now = 10_000_000;
  const samples = [
    { at: now - 40 * 60 * 1000, received: now, cpu: 10, memory: 40 },
    { at: now - 10 * 60 * 1000, received: now, cpu: 20, memory: 45 },
    { at: now - 2 * 60 * 1000, received: now, cpu: 30, memory: 50 },
    { at: now, received: now, cpu: 35, memory: 52 },
  ];
  assert.equal(filterLiveLoadReadings(samples, '5m', now).length, 2);
  assert.equal(filterLiveLoadReadings(samples, '15m', now).length, 3);
  assert.equal(filterLiveLoadReadings(samples, '1h', now).length, 4);
});

test('AgentProvidersConfig parsing, parseAgentProvidersMap, backwards-compatible bindings, and RPC wrappers', async () => {
  const wireMap = {
    'claude-code': {
      bindings: [
        { providerId: 'prov-anthropic', mainModel: 'claude-sonnet-4-6', convert: true },
        { providerId: 'prov-openrouter', mainModel: 'anthropic/claude-opus-4', convert: false },
      ],
      defaultSelection: { kind: 'provider', providerId: 'prov-anthropic', model: 'claude-sonnet-4-6' },
      officialDisabled: true,
    },
    codex: {
      bindings: [{ providerId: 'prov-openai', mainModel: 'gpt-5.3-codex' }],
      defaultSelection: { kind: 'official', model: 'gpt-5.3-codex' },
      officialDisabled: false,
    },
  };

  const parsedMap = parseAgentProvidersMap(wireMap);
  assert.equal(Object.keys(parsedMap).length, 2);
  assert.equal(parsedMap['claude-code'].officialDisabled, true);
  assert.equal(parsedMap['claude-code'].bindings.length, 2);
  assert.equal(parsedMap['claude-code'].bindings[1].convert, false);
  assert.deepEqual(parsedMap['claude-code'].defaultSelection, {
    kind: 'provider',
    providerId: 'prov-anthropic',
    model: 'claude-sonnet-4-6',
  });
  assert.equal(parsedMap.codex.officialDisabled, false);
  assert.deepEqual(parsedMap.codex.defaultSelection, {
    kind: 'official',
    model: 'gpt-5.3-codex',
  });

  // Legacy format still parses into AgentProvidersConfig cleanly.
  const legacyCfg = parseAgentProvidersConfig({
    providerIds: ['p1', 'p2'],
    defaultProviderId: 'p2',
  });
  assert.deepEqual(legacyCfg.bindings.map((b) => b.providerId), ['p1', 'p2']);
  assert.deepEqual(legacyCfg.defaultSelection, { kind: 'provider', providerId: 'p2' });

  // RPC wrappers send exact wire payloads for agentProviders.* and sessions.setProvider.
  const calls = [];
  const rpc = async (method, params) => {
    calls.push({ method, params });
    if (method === 'agentProviders.listAll') return wireMap;
    if (method === 'agentProviders.get') return wireMap['claude-code'];
    if (method === 'agentProviders.setDefault') {
      return { bindings: wireMap['claude-code'].bindings, defaultSelection: params.choice, officialDisabled: true };
    }
    if (method === 'agentProviders.setOfficialDisabled') {
      return { bindings: wireMap.codex.bindings, defaultSelection: null, officialDisabled: params.disabled };
    }
    if (method === 'sessions.setProvider') {
      return { applied: 'next-turn', provider: params.provider, pending: true };
    }
    return null;
  };

  const listedMap = await listAllAgentProviders(rpc);
  assert.equal(listedMap['claude-code'].officialDisabled, true);
  const got = await getAgentProvidersConfig(rpc, 'claude-code');
  assert.equal(got.bindings.length, 2);
  const updatedDef = await setAgentDefaultProvider(rpc, 'claude-code', {
    kind: 'provider',
    providerId: 'prov-anthropic',
    model: 'claude-opus-4-6',
  });
  assert.equal(updatedDef.defaultSelection?.model, 'claude-opus-4-6');
  const toggled = await setAgentOfficialDisabled(rpc, 'codex', true);
  assert.equal(toggled.officialDisabled, true);
  const switchRes = await setSessionProvider(
    rpc,
    'sess-1',
    { providerId: 'prov-anthropic', model: 'claude-sonnet-4-6', protocol: 'anthropic' },
    true,
  );
  assert.equal(switchRes.applied, 'next-turn');
  assert.equal(switchRes.pending, true);
  assert.equal(switchRes.provider?.providerId, 'prov-anthropic');
  assert.deepEqual(
    calls.map((c) => c.method),
    [
      'agentProviders.listAll',
      'agentProviders.get',
      'agentProviders.setDefault',
      'agentProviders.setOfficialDisabled',
      'sessions.setProvider',
    ],
  );
  assert.deepEqual(calls[3].params, { agentId: 'codex', disabled: true });
  assert.deepEqual(calls[4].params, {
    sessionId: 'sess-1',
    provider: { providerId: 'prov-anthropic', model: 'claude-sonnet-4-6', protocol: 'anthropic' },
    sameProtocol: true,
  });
});

test('Agent provider routing, defaultProviderViewFor fallback, and officialDisabled official-model hiding', () => {
  const providers = parseHostModelProviders([
    {
      id: 'prov-anthropic',
      name: 'Anthropic Direct',
      key: { set: true, last4: '789a' },
      endpoints: { anthropic: 'https://api.anthropic.com' },
      models: [
        { id: 'claude-sonnet-4-6', name: 'Claude Sonnet 4.6', enabled: true },
        { id: 'claude-opus-4-6', name: 'Claude Opus 4.6', enabled: false },
      ],
    },
    {
      id: 'prov-chat-only',
      name: 'Chat Gateway',
      key: { set: true, last4: '789a' },
      endpoints: { chat: 'https://gateway.example.com/v1' },
      models: [{ id: 'deepseek-r2', name: 'DeepSeek R2', enabled: true }],
    },
  ]);

  assert.equal(supportsModelProviders('claude-code'), true);
  assert.equal(supportsModelProviders('claude-code~work'), true);
  assert.equal(supportsModelProviders('codex'), true);
  assert.equal(supportsModelProviders('unknown-custom'), false);

  // Direct route vs convert route vs conversion-disabled route.
  const direct = resolveProviderRoute('claude-code', providers[0]);
  assert.equal(direct.kind, 'direct');
  assert.equal(routeUpstreamProtocol(direct), 'anthropic');

  const converted = resolveProviderRoute('claude-code', providers[1], { providerId: 'prov-chat-only', convert: true });
  assert.equal(converted.kind, 'convert');
  assert.equal(routeUpstreamProtocol(converted), 'chat');

  const blockedConvert = resolveProviderRoute('claude-code', providers[1], { providerId: 'prov-chat-only', convert: false });
  assert.equal(blockedConvert.kind, 'unavailable');
  assert.equal(blockedConvert.reason, 'conversion-disabled');

  // Choice encoding/decoding round-trip.
  const encoded = encodeProviderModelChoice('prov/special id', 'claude-sonnet-4-6');
  assert.deepEqual(decodeProviderModelChoice(encoded), {
    providerId: 'prov/special id',
    modelId: 'claude-sonnet-4-6',
  });
  assert.equal(decodeProviderModelChoice('claude-sonnet-4-6'), null);

  // boundProvidersFor skips removed providers and unroutable bindings.
  const cfgOfficialDisabled = {
    bindings: [
      { providerId: 'prov-removed', mainModel: 'claude-haiku-4-5' },
      { providerId: 'prov-chat-only', convert: false },
      { providerId: 'prov-anthropic' },
    ],
    defaultSelection: { kind: 'official' },
    officialDisabled: true,
  };
  const bound = boundProvidersFor('claude-code', cfgOfficialDisabled, providers);
  assert.equal(bound.length, 1);
  assert.equal(bound[0].provider.id, 'prov-anthropic');
  assert.equal(isOfficialDisabledFor('claude-code', cfgOfficialDisabled), true);
  assert.equal(hasUsableBoundProvider('claude-code', cfgOfficialDisabled, providers), true);

  // When officialDisabled is true and defaultSelection is 'official' (or empty), defaultProviderViewFor
  // must automatically fall back to the first usable bound provider and never return official (null).
  const autoFallback = defaultProviderViewFor('claude-code', cfgOfficialDisabled, providers);
  assert.deepEqual(autoFallback, {
    providerId: 'prov-anthropic',
    model: 'claude-sonnet-4-6',
    protocol: 'anthropic',
  });

  // When officialDisabled is false and defaultSelection is 'official', defaultProviderViewFor returns null.
  const officialDefault = defaultProviderViewFor(
    'claude-code',
    { bindings: [{ providerId: 'prov-anthropic' }], defaultSelection: { kind: 'official' }, officialDisabled: false },
    providers,
  );
  assert.equal(officialDefault, null);

  // When officialDisabled is true and no usable bound providers exist, returns null (empty sources state).
  const noUsable = defaultProviderViewFor(
    'claude-code',
    { bindings: [{ providerId: 'prov-removed' }], officialDisabled: true },
    providers,
  );
  assert.equal(noUsable, null);

  // Grouped model menu activates even with 0 bound providers when officialDisabled is true.
  assert.equal(shouldUseGroupedModelMenu('claude-code', 0, null, true), true);
  assert.equal(shouldUseGroupedModelMenu('claude-code', 0, null, false), false);
  assert.equal(shouldUseGroupedModelMenu('unknown-custom', 0, null, true), false);

  // Official model filtering when officialDisabled is true:
  const officialChoices = [
    { value: 'claude-sonnet-4-6', name: 'Claude Sonnet 4.6' },
    { value: 'claude-opus-4-6', name: 'Claude Opus 4.6' },
    { value: 'kettu_managed_1', name: 'Managed Duplicate' },
  ];
  // 1) officialDisabled == false -> all non-kettu_* official models kept.
  assert.deepEqual(
    filterOfficialModelChoices(officialChoices, false, null, false, 'claude-sonnet-4-6').map((c) => c.value),
    ['claude-sonnet-4-6', 'claude-opus-4-6'],
  );
  // 2) officialDisabled == true on a new session (hasTurns == false) -> completely hidden.
  assert.deepEqual(
    filterOfficialModelChoices(officialChoices, true, null, false, 'claude-sonnet-4-6'),
    [],
  );
  // 3) officialDisabled == true on a session using a bound provider -> completely hidden.
  assert.deepEqual(
    filterOfficialModelChoices(officialChoices, true, autoFallback, true, 'claude-sonnet-4-6'),
    [],
  );
  // 4) officialDisabled == true on a historical official session (activeProvider == null && hasTurns == true)
  //    -> keeps ONLY the currently active official model, hiding all others.
  assert.deepEqual(
    filterOfficialModelChoices(officialChoices, true, null, true, 'claude-opus-4-6').map((c) => c.value),
    ['claude-opus-4-6'],
  );

  // New Session sign-in blocking rule: never blocked by official sign-in when officialDisabled or bound provider exists.
  assert.equal(shouldBlockNewSessionSignIn(true, true, true), false);
  assert.equal(shouldBlockNewSessionSignIn(true, true, false), false);
  assert.equal(shouldBlockNewSessionSignIn(true, false, true), false);
  assert.equal(shouldBlockNewSessionSignIn(true, false, false), true);

  // Mid-session switch classification & effective provider precedence.
  assert.equal(classifyProviderSwitch('claude-code', false, autoFallback, null), 'in-place');
  assert.equal(classifyProviderSwitch('claude-code', true, autoFallback, null), 'handoff');
  assert.equal(classifyProviderSwitch('opencode', true, autoFallback, null), 'same-protocol');
  assert.deepEqual(
    resolveEffectiveSessionProvider(
      false,
      null,
      { provider: { providerId: 'prov-chat-only', model: 'deepseek-r2', protocol: 'chat' }, sameProtocol: true },
      autoFallback,
    ),
    { providerId: 'prov-chat-only', model: 'deepseek-r2', protocol: 'chat' },
  );
});

test('LiveSessions parses providers.changed, agentProviders.changed, session provider fields, and encodes provider RPCs', () => {
  const wire = new LiveSessions('host-1', 'Studio Mac');

  // Host change events.
  assert.deepEqual(wire.receive({ type: 'providers.changed' }), {
    providersChanged: true, hostEvent: { type: 'providers.changed', raw: { type: 'providers.changed' } },
  });
  assert.deepEqual(wire.receive({ type: 'agentProviders.changed', agentId: 'claude-code' }), {
    agentProvidersChanged: 'claude-code',
    hostEvent: { type: 'agentProviders.changed', raw: { type: 'agentProviders.changed', agentId: 'claude-code' } },
  });

  // Session summary and thread provider + pendingProvider parsing.
  const [, openReq] = wire.openSession('s1');
  const openUpdate = wire.receive({
    type: 'response',
    id: openReq.id,
    result: {
      seq: 1,
      session: {
        id: 's1',
        agentId: 'claude-code',
        projectPath: '/workspace/demo',
        status: 'ready',
        title: 'Provider Session',
        model: 'claude-sonnet-4-6',
        updatedAt: 1700000000000,
        provider: { providerId: 'prov-anthropic', model: 'claude-sonnet-4-6', protocol: 'anthropic' },
        pendingProvider: {
          provider: { providerId: 'prov-openrouter', model: 'deepseek/deepseek-r2', protocol: 'chat' },
          sameProtocol: true,
        },
        config: [],
        commands: [],
        queue: [],
      },
      entries: [],
    },
  });
  assert.deepEqual(openUpdate?.thread?.provider, {
    providerId: 'prov-anthropic',
    model: 'claude-sonnet-4-6',
    protocol: 'anthropic',
  });
  assert.deepEqual(openUpdate?.thread?.pendingProvider, {
    provider: { providerId: 'prov-openrouter', model: 'deepseek/deepseek-r2', protocol: 'chat' },
    sameProtocol: true,
  });
  assert.deepEqual(openUpdate?.summary?.provider, {
    providerId: 'prov-anthropic',
    model: 'claude-sonnet-4-6',
    protocol: 'anthropic',
  });

  // Patch clears pendingProvider and updates provider on thread & summary.
  const patchUpdate = wire.receive({
    type: 'session.patches',
    batch: {
      sessionId: 's1',
      from: 2,
      seq: 2,
      patches: [
        {
          op: 'session.update',
          changes: {
            provider: { providerId: 'prov-openrouter', model: 'deepseek/deepseek-r2', protocol: 'chat' },
            pendingProvider: null,
          },
        },
      ],
    },
  });
  assert.deepEqual(patchUpdate?.thread?.provider, {
    providerId: 'prov-openrouter',
    model: 'deepseek/deepseek-r2',
    protocol: 'chat',
  });
  assert.equal(patchUpdate?.thread?.pendingProvider, null);

  // Request encoding for sessions.create, sessions.prepare, and sessions.setProvider.
  const createReq = wire.createSession(
    'claude-code',
    '/workspace/demo',
    {},
    'hello',
    undefined,
    [],
    undefined,
    undefined,
    { providerId: 'prov-anthropic', model: 'claude-sonnet-4-6', protocol: 'anthropic' },
  );
  assert.deepEqual(createReq.params?.provider, {
    providerId: 'prov-anthropic',
    model: 'claude-sonnet-4-6',
    protocol: 'anthropic',
  });

  const prepareReq = wire.prepareSession('claude-code', '/workspace/demo', {}, null);
  assert.equal(prepareReq.params?.provider, null);

  const setProvReq = wire.setSessionProvider(
    's1',
    { providerId: 'prov-anthropic', model: 'claude-opus-4-6', protocol: 'anthropic' },
    false,
  );
  assert.equal(setProvReq.method, 'sessions.setProvider');
  assert.deepEqual(setProvReq.params, {
    sessionId: 's1',
    provider: { providerId: 'prov-anthropic', model: 'claude-opus-4-6', protocol: 'anthropic' },
    sameProtocol: false,
  });
  const setProvUpdate = wire.receive({
    type: 'response',
    id: setProvReq.id,
    result: {
      applied: 'in-place',
      provider: { providerId: 'prov-anthropic', model: 'claude-opus-4-6', protocol: 'anthropic' },
      pending: false,
    },
  });
  assert.equal(setProvUpdate?.providerSwitchResult?.applied, 'in-place');
  assert.equal(setProvUpdate?.providerSwitchResult?.provider?.model, 'claude-opus-4-6');
});

test('Model provider preset picker keeps category = local presets separate from official', async () => {
  const proto = await import('../../../entry/src/main/ets/state/ProvidersProtocol.ts');
  const presets = parseProviderPresets({
    presets: [
      {
        id: 'anthropic',
        name: 'Anthropic',
        category: 'official',
        catalogGroup: 'common',
        endpoints: { anthropic: 'https://api.anthropic.com' },
        models: [],
      },
      {
        id: 'openrouter',
        name: 'OpenRouter',
        category: 'aggregator',
        catalogGroup: 'common',
        endpoints: { chat: 'https://openrouter.ai/api/v1' },
        models: [],
      },
      {
        id: 'ollama',
        name: 'Ollama',
        category: 'local',
        catalogGroup: 'local',
        endpoints: {
          anthropic: 'http://127.0.0.1:11434',
          chat: 'http://127.0.0.1:11434/v1',
        },
        authKind: 'none',
        models: [],
      },
      {
        id: 'lmstudio',
        name: 'LM Studio',
        category: ' local ',
        catalogGroup: 'local',
        endpoints: { chat: 'http://127.0.0.1:1234/v1' },
        models: [],
      },
      {
        id: 'vllm',
        name: 'vLLM',
        catalogGroup: 'local',
        endpoints: { chat: 'http://127.0.0.1:8000/v1' },
        models: [],
      },
    ],
  });

  const byId = new Map(presets.map((p) => [p.id, p]));
  assert.equal(byId.get('anthropic')?.category, 'builtin');
  assert.equal(byId.get('openrouter')?.category, 'aggregator');
  assert.equal(byId.get('ollama')?.category, 'local');
  assert.equal(byId.get('ollama')?.endpoints.openaiChat, 'http://127.0.0.1:11434/v1');
  assert.equal(byId.get('lmstudio')?.category, 'local');
  assert.equal(byId.get('vllm')?.category, 'local');

  assert.deepEqual(proto.PRESET_PICKER_CATEGORIES, ['builtin', 'aggregator', 'local']);
  const officialIds = proto.filterPresetsByCategory(presets, 'builtin').map((p) => p.id);
  const aggregatorIds = proto.filterPresetsByCategory(presets, 'aggregator').map((p) => p.id);
  const localIds = proto.filterPresetsByCategory(presets, 'local').map((p) => p.id);

  assert.deepEqual(officialIds, ['anthropic']);
  assert.deepEqual(aggregatorIds, ['openrouter']);
  assert.deepEqual(localIds, ['ollama', 'lmstudio', 'vllm']);

  const hostProviders = parseHostModelProviders([
    {
      id: 'prov-ollama',
      name: 'Ollama',
      kind: 'preset',
      presetId: 'ollama',
      isLocal: true,
      endpoints: { chat: 'http://127.0.0.1:11434/v1' },
      models: [],
    },
  ]);
  assert.equal(hostProviders[0]?.category, 'local');

  const page = readFileSync(
    new URL('../../../entry/src/main/ets/pages/ModelProvidersPage.ets', import.meta.url),
    'utf8',
  );
  assert.match(page, /PRESET_PICKER_CATEGORIES/);
  assert.match(page, /filterPresetsByCategory\(/);
  assert.match(page, /providersCategoryLocal/);
});
