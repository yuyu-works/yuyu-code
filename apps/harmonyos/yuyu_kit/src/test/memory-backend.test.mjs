import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildBeforeYouInstallFacts,
  buildDefaultMemoryProviderUpdate,
  buildLayerMemoryOverrideUpdate,
  buildResetMemoryLayerToBuiltinUpdate,
  BUILTIN_MEMORY_BACKEND_ID,
  canDeleteMemoryEntry,
  canMoveMemoryEntryToGlobal,
  canUpdateMemoryEntry,
  canWriteMemoryLayer,
  countMemoryLayerOverrides,
  formatMemoryLayerList,
  hasAnySemanticSearchLayer,
  isMemoryLayerDegraded,
  isMemoryLayerExternal,
  isValidExternalMemoryUrl,
  isValidMemoryBackendId,
  memoryBackendDisplayName,
  memoryBackendPluginId,
  memoryBackendsForLayer,
  parseInspectedPluginPlan,
  parseMemoryRefusal,
  parsePluginMemoryBackendId,
  pickMemoryBackendText,
  resolveMemoryLayerStatus,
  resolveMemoryProvidersConfig,
} from '../main/ets/index.ts';

const MEM0_ID = 'plugin:p0123456789ab:mem0';
const NOTION_ID = 'plugin:pabcdef012345:notion-kb';

const SAMPLE_BACKENDS = [
  {
    id: MEM0_ID,
    pluginId: 'p0123456789ab',
    backendId: 'mem0',
    name: 'Mem0 Cloud',
    description: 'Semantic cloud memory',
    layers: ['global', 'project', 'bot'],
    capabilities: {
      semanticSearch: true,
      write: true,
      update: true,
      delete: true,
      sessionContext: true,
    },
    state: 'ready',
    statusText: 'Connected',
  },
  {
    id: NOTION_ID,
    pluginId: 'pabcdef012345',
    backendId: 'notion-kb',
    name: 'Notion KB',
    layers: ['global'],
    capabilities: {
      semanticSearch: false,
      write: false,
      update: false,
      delete: false,
      sessionContext: true,
    },
    state: 'needs_setup',
  },
];

test('memory backend ID validation and parsing follow host contract', () => {
  assert.equal(isValidMemoryBackendId(BUILTIN_MEMORY_BACKEND_ID), true);
  assert.equal(isValidMemoryBackendId(MEM0_ID), true);
  assert.deepEqual(parsePluginMemoryBackendId(MEM0_ID), {
    pluginId: 'p0123456789ab',
    backendId: 'mem0',
  });
  assert.equal(parsePluginMemoryBackendId('builtin'), null);
  assert.equal(isValidMemoryBackendId('plugin:badid:mem0'), false);
  assert.equal(isValidMemoryBackendId('plugin:p0123456789ab:Bad_Id'), false);
  assert.equal(isValidMemoryBackendId('plugin:p0123456789ab:'), false);
  assert.equal(parseMemoryRefusal('memory_read_only'), 'memory_read_only');
});

test('isValidExternalMemoryUrl allows HTTPS credential-free URLs and rejects unsafe schemes or userinfo', () => {
  assert.equal(isValidExternalMemoryUrl('https://app.mem0.ai/memories/123?tab=detail#top'), true);
  assert.equal(isValidExternalMemoryUrl('HTTPS://mem.example.com:8443/entry/abc'), true);
  assert.equal(isValidExternalMemoryUrl('https://[::1]:8443/items/1'), true);

  // Reject non-HTTPS schemes
  assert.equal(isValidExternalMemoryUrl('http://app.mem0.ai/memories/123'), false);
  assert.equal(isValidExternalMemoryUrl('javascript:alert(1)'), false);
  assert.equal(isValidExternalMemoryUrl('file:///etc/passwd'), false);
  assert.equal(isValidExternalMemoryUrl('data:text/html,<h1>x</h1>'), false);

  // Reject embedded credentials / userinfo and authority confusion
  assert.equal(isValidExternalMemoryUrl('https://user@app.mem0.ai/m/1'), false);
  assert.equal(isValidExternalMemoryUrl('https://user:pass@app.mem0.ai/m/1'), false);
  assert.equal(isValidExternalMemoryUrl('https://:pass@app.mem0.ai/m/1'), false);
  assert.equal(isValidExternalMemoryUrl('https://evil.com\\@good.com/m/1'), false);

  // Reject empty, whitespace, control characters, invalid ports, and overly long URLs
  assert.equal(isValidExternalMemoryUrl(''), false);
  assert.equal(isValidExternalMemoryUrl(undefined), false);
  assert.equal(isValidExternalMemoryUrl(null), false);
  assert.equal(isValidExternalMemoryUrl('https://'), false);
  assert.equal(isValidExternalMemoryUrl('https://app.mem0.ai/has space'), false);
  assert.equal(isValidExternalMemoryUrl('https://app.mem0.ai/bad\nline'), false);
  assert.equal(isValidExternalMemoryUrl('https://app.mem0.ai:70000/x'), false);
  assert.equal(isValidExternalMemoryUrl(`https://app.mem0.ai/${'a'.repeat(2050)}`), false);
});

test('memory provider routing helpers support default selection, partial-layer auto-routing, overrides, and single-layer reset', () => {
  // Older host overview without providers or layers defaults cleanly to ready built-in
  const olderOverview = { enabled: true, global: [], projects: [], importable: 0 };
  assert.deepEqual(resolveMemoryProvidersConfig(olderOverview), { defaultBackend: 'builtin' });
  const globalDefault = resolveMemoryLayerStatus(olderOverview, 'global');
  assert.equal(globalDefault.backendId, 'builtin');
  assert.equal(globalDefault.state, 'ready');
  assert.equal(isMemoryLayerExternal(globalDefault), false);
  assert.equal(isMemoryLayerDegraded(globalDefault), false);
  assert.equal(canWriteMemoryLayer(globalDefault), true);

  // Selecting full-layer plugin updates defaultBackend
  const fullUpdate = buildDefaultMemoryProviderUpdate({ defaultBackend: 'builtin' }, MEM0_ID, SAMPLE_BACKENDS);
  assert.deepEqual(fullUpdate.next, { defaultBackend: MEM0_ID });
  assert.equal(fullUpdate.routedPartial, null);

  // Selecting single-layer plugin routes only supported layers via layerOverrides
  const partialUpdate = buildDefaultMemoryProviderUpdate({ defaultBackend: 'builtin' }, NOTION_ID, SAMPLE_BACKENDS);
  assert.deepEqual(partialUpdate.next, {
    defaultBackend: 'builtin',
    layerOverrides: { global: NOTION_ID },
  });
  assert.equal(partialUpdate.routedPartial?.backend.id, NOTION_ID);
  assert.deepEqual(partialUpdate.routedPartial?.layers, ['global']);
  assert.equal(countMemoryLayerOverrides(partialUpdate.next), 1);

  // Per-layer override set & clear
  const withBotOverride = buildLayerMemoryOverrideUpdate(fullUpdate.next, 'bot', 'builtin');
  assert.deepEqual(withBotOverride, { defaultBackend: MEM0_ID, layerOverrides: { bot: 'builtin' } });
  const clearedBotOverride = buildLayerMemoryOverrideUpdate(withBotOverride, 'bot', null);
  assert.deepEqual(clearedBotOverride, { defaultBackend: MEM0_ID });

  // Single-layer reset preserves other external layers, and collapses when all layers become built-in
  const resetProject = buildResetMemoryLayerToBuiltinUpdate(
    { defaultBackend: MEM0_ID },
    'project',
    SAMPLE_BACKENDS,
  );
  assert.deepEqual(resetProject, { defaultBackend: MEM0_ID, layerOverrides: { project: 'builtin' } });

  const resetGlobalFromPartial = buildResetMemoryLayerToBuiltinUpdate(
    { defaultBackend: 'builtin', layerOverrides: { global: NOTION_ID } },
    'global',
    SAMPLE_BACKENDS,
  );
  assert.deepEqual(resetGlobalFromPartial, { defaultBackend: 'builtin' });

  // Resetting remaining external layers collapses back to clean builtin config
  const collapsed = buildResetMemoryLayerToBuiltinUpdate(
    { defaultBackend: MEM0_ID, layerOverrides: { project: 'builtin', bot: 'builtin' } },
    'global',
    SAMPLE_BACKENDS,
  );
  assert.deepEqual(collapsed, { defaultBackend: 'builtin' });

  // Filtering and display helpers
  assert.deepEqual(memoryBackendsForLayer(SAMPLE_BACKENDS, 'global').map((b) => b.id), [MEM0_ID, NOTION_ID]);
  assert.deepEqual(memoryBackendsForLayer(SAMPLE_BACKENDS, 'bot').map((b) => b.id), [MEM0_ID]);
  assert.equal(memoryBackendDisplayName('builtin', SAMPLE_BACKENDS, 'Built-in'), 'Built-in');
  assert.equal(memoryBackendDisplayName(MEM0_ID, SAMPLE_BACKENDS, 'Built-in'), 'Mem0 Cloud');
  assert.equal(memoryBackendDisplayName('plugin:p111111111111:zep', SAMPLE_BACKENDS, 'Built-in'), 'zep');
  assert.equal(memoryBackendPluginId(MEM0_ID, SAMPLE_BACKENDS), 'p0123456789ab');
  assert.equal(memoryBackendPluginId('plugin:p111111111111:zep', SAMPLE_BACKENDS), 'p111111111111');
  assert.equal(memoryBackendPluginId('builtin', SAMPLE_BACKENDS), null);
});

test('memory capabilities, readOnly guards, semantic detection, and localization helpers work accurately', () => {
  const readyWriteStatus = {
    backendId: MEM0_ID,
    overridden: false,
    state: 'ready',
    capabilities: { semanticSearch: true, write: true, update: true, delete: false, sessionContext: true },
  };
  const readOnlyStatus = {
    backendId: NOTION_ID,
    overridden: true,
    state: 'ready',
    capabilities: { semanticSearch: false, write: false, update: false, delete: false, sessionContext: true },
  };
  const degradedStatus = {
    backendId: NOTION_ID,
    overridden: true,
    state: 'needs_setup',
    capabilities: null,
  };

  const normalEntry = {
    id: 'e1', title: 'Pref', description: '', body: 'Body', createdAt: 1, updatedAt: 1, source: {},
  };
  const readOnlyEntry = {
    id: 'e2', title: 'Locked', description: '', body: 'Body', createdAt: 1, updatedAt: 1, source: {}, readOnly: true,
  };

  assert.equal(canWriteMemoryLayer(readyWriteStatus), true);
  assert.equal(canUpdateMemoryEntry(readyWriteStatus, normalEntry), true);
  assert.equal(canUpdateMemoryEntry(readyWriteStatus, readOnlyEntry), false);
  assert.equal(canDeleteMemoryEntry(readyWriteStatus, normalEntry), false);
  assert.equal(canMoveMemoryEntryToGlobal(readyWriteStatus, readOnlyStatus, normalEntry), false);
  assert.equal(canWriteMemoryLayer(readOnlyStatus), false);
  assert.equal(isMemoryLayerDegraded(degradedStatus), true);
  assert.equal(canWriteMemoryLayer(degradedStatus), false);

  const builtinReady = resolveMemoryLayerStatus(null, 'global');
  const projectReady = resolveMemoryLayerStatus(null, 'project');
  assert.equal(canMoveMemoryEntryToGlobal(projectReady, builtinReady, normalEntry), true);
  assert.equal(canMoveMemoryEntryToGlobal(projectReady, readOnlyStatus, normalEntry), false);
  assert.equal(canMoveMemoryEntryToGlobal(projectReady, builtinReady, readOnlyEntry), false);

  const semanticOverview = {
    enabled: true,
    global: [],
    projects: [],
    importable: 0,
    layers: { global: readyWriteStatus, project: projectReady, bot: degradedStatus },
  };
  assert.equal(hasAnySemanticSearchLayer(semanticOverview), true);
  assert.equal(hasAnySemanticSearchLayer(semanticOverview, 'global'), true);
  assert.equal(hasAnySemanticSearchLayer(semanticOverview, 'project'), false);
  assert.equal(hasAnySemanticSearchLayer(semanticOverview, 'bot'), false);

  assert.equal(pickMemoryBackendText({ en: 'Mem0', 'zh-CN': 'Mem0 云记忆' }, 'mem0', 'zh-CN'), 'Mem0 云记忆');
  assert.equal(pickMemoryBackendText({ en: 'Mem0' }, 'mem0', 'zh-CN'), 'Mem0');
  assert.equal(formatMemoryLayerList(['global', 'project'], 'Global', 'Project', 'Bot', 'en'), 'Global and Project');
  assert.equal(formatMemoryLayerList(['global', 'project', 'bot'], 'Global', 'Project', 'Bot', 'en'), 'Global, Project, and Bot');
  assert.equal(formatMemoryLayerList(['global', 'project', 'bot'], '全局', '项目', 'Bot', 'zh-CN'), '全局、项目、Bot');
});

test('parseInspectedPluginPlan and buildBeforeYouInstallFacts decode memoryBackend declarations', () => {
  const plan = parseInspectedPluginPlan({
    token: 'tok_1',
    contents: {
      name: 'mem0-plugin',
      title: 'Mem0',
      description: 'Cloud memory backend',
      memoryBackend: {
        id: 'mem0',
        title: { en: 'Mem0 Cloud', 'zh-CN': 'Mem0 云端记忆' },
        layers: ['global', 'project'],
        capabilities: {
          semanticSearch: true,
          write: true,
          update: true,
          delete: true,
          sessionContext: true,
        },
      },
      permissions: ['network:api.mem0.ai'],
    },
  });
  assert.ok(plan !== null);
  assert.equal(plan.memoryBackend?.id, 'mem0');
  assert.deepEqual(plan.memoryBackend?.layers, ['global', 'project']);
  assert.equal(plan.memoryBackend?.capabilities.semanticSearch, true);

  const factsEn = buildBeforeYouInstallFacts(
    {
      id: 'kettu-mem0',
      kind: 'plugin',
      source: 'community',
      name: 'Mem0',
      description: 'Cloud memory backend',
      publisher: 'kettu-labs',
      slug: 'mem0',
      official: true,
      trust: 'official',
      version: '1.0.0',
      installs: 100,
      updatedAt: '2026-12-15T00:00:00Z',
      visibility: 'public',
      iconDataUrl: null,
      locales: {},
      steps: [],
      waits: [],
      addsSummary: [],
      platformHint: null,
      actionVerb: 'install',
      installed: false,
      repositoryUrl: null,
      websiteUrl: null,
      license: null,
      allowedTools: [],
      runsHint: null,
    },
    null,
    plan,
    null,
    'Studio',
    'en',
  );
  const memFact = factsEn.find((f) => f.id === 'memory_backend');
  assert.ok(memFact !== undefined);
  assert.equal(memFact.title, 'Memory provider: Mem0 Cloud');
  assert.match(memFact.subtitle, /Global and Project/);

  // Older host inspect payload without memoryBackend stays backward-compatible
  const legacyPlan = parseInspectedPluginPlan({
    token: 'tok_legacy',
    contents: { name: 'legacy', title: 'Legacy' },
  });
  assert.ok(legacyPlan !== null);
  assert.equal(legacyPlan.memoryBackend, null);
});
