import test from 'node:test';
import assert from 'node:assert/strict';
import { LiveSessions } from '../main/ets/state/LiveSessions.ts';
import { DemoHostResponder, DEMO_MAC_HOST_ID } from '../main/ets/state/DemoHostResponder.ts';
import {
  encodeMemoryProvidersConfig,
  encodeMemoryQueryParams,
  parseMemoryBackendStatusResponse,
  parseMemoryEntry,
  parseMemoryListResult,
  parseMemoryOverview,
} from '../main/ets/state/MemoryProtocol.ts';
import { parseInstalledPlugin } from '../main/ets/state/HostAdminProtocol.ts';
import {
  botMemoryScope,
  globalMemoryScope,
  projectMemoryScope,
  resolveMemoryLayerStatus,
} from '../../../yuyu_kit/src/main/ets/index.ts';

const MEM0_ID = 'plugin:p0123456789ab:mem0';
const NOTION_ID = 'plugin:pabcdef012345:notion-kb';

test('MemoryProtocol decodes older-host and newer-host MemoryOverview payloads with URL sanitization', () => {
  // Older host without providers, availableBackends, layers, countUnknown, readOnly, or externalUrl
  const legacy = parseMemoryOverview({
    enabled: true,
    global: [
      { id: 'pref-1', title: 'Tabs', description: 'Use 2 spaces', body: 'Always 2 spaces', createdAt: 100, updatedAt: 100 },
    ],
    projects: [{ path: '/repo/app', name: 'app', count: 3 }],
    importable: 2,
  });
  assert.equal(legacy.enabled, true);
  assert.equal(legacy.providers, undefined);
  assert.equal(legacy.availableBackends, undefined);
  assert.equal(legacy.layers, undefined);
  assert.equal(legacy.projects[0].countUnknown, undefined);
  assert.equal(resolveMemoryLayerStatus(legacy, 'global').backendId, 'builtin');
  assert.equal(resolveMemoryLayerStatus(legacy, 'global').state, 'ready');

  // Newer host with providers, availableBackends, layers, countUnknown, readOnly, and externalUrl validation
  const full = parseMemoryOverview({
    enabled: true,
    global: [
      {
        id: 'ext:1',
        title: 'Cloud pref',
        description: 'Managed externally',
        body: 'Body text',
        createdAt: 200,
        updatedAt: 300,
        readOnly: true,
        externalUrl: 'https://app.mem0.ai/memories/ext-1',
      },
      {
        id: 'ext:2',
        title: 'Unsafe link stripped',
        description: '',
        body: 'Body',
        createdAt: 200,
        updatedAt: 200,
        externalUrl: 'http://user:pass@insecure.example.com/item',
      },
    ],
    projects: [{ path: '/repo/app', name: 'app', count: 0, countUnknown: true }],
    importable: 0,
    providers: {
      defaultBackend: MEM0_ID,
      layerOverrides: { bot: NOTION_ID },
    },
    availableBackends: [
      {
        id: MEM0_ID,
        pluginId: 'p0123456789ab',
        backendId: 'mem0',
        name: 'Mem0 Cloud',
        description: 'Semantic search memory',
        layers: ['global', 'project', 'bot'],
        capabilities: {
          semanticSearch: true,
          write: true,
          update: true,
          delete: true,
          sessionContext: true,
        },
        state: 'ready',
        statusText: 'Synced',
      },
      {
        id: NOTION_ID,
        pluginId: 'pabcdef012345',
        backendId: 'notion-kb',
        name: 'Notion KB',
        layers: ['bot'],
        capabilities: {
          semanticSearch: false,
          write: false,
          update: false,
          delete: false,
          sessionContext: true,
        },
        state: 'needs_setup',
      },
    ],
    layers: {
      global: {
        backendId: MEM0_ID,
        overridden: false,
        state: 'ready',
        capabilities: { semanticSearch: true, write: true, update: true, delete: true, sessionContext: true },
        statusText: 'Synced',
      },
      project: {
        backendId: MEM0_ID,
        overridden: false,
        state: 'ready',
        capabilities: { semanticSearch: true, write: true, update: true, delete: true, sessionContext: true },
      },
      bot: {
        backendId: NOTION_ID,
        overridden: true,
        state: 'needs_setup',
        capabilities: null,
        error: 'API key required',
      },
    },
  });

  assert.equal(full.global.length, 2);
  assert.equal(full.global[0].readOnly, true);
  assert.equal(full.global[0].externalUrl, 'https://app.mem0.ai/memories/ext-1');
  assert.equal(full.global[1].externalUrl, undefined);
  assert.equal(full.projects[0].countUnknown, true);
  assert.equal(full.providers?.defaultBackend, MEM0_ID);
  assert.equal(full.providers?.layerOverrides?.bot, NOTION_ID);
  assert.equal(full.availableBackends?.length, 2);
  assert.equal(full.layers?.global?.capabilities?.semanticSearch, true);
  assert.equal(full.layers?.bot?.state, 'needs_setup');
  assert.equal(full.layers?.bot?.error, 'API key required');
});

test('HostAdminProtocol parses PluginContents.memoryBackend and InstalledYuyuPlugin.activeMemoryLayers', () => {
  const plugin = parseInstalledPlugin({
    id: 'p0123456789ab',
    source: { kind: 'kettu', id: 'mem0' },
    enabled: true,
    installedAt: 1000,
    updatedAt: 2000,
    contents: {
      name: 'mem0',
      title: 'Mem0',
      description: 'Cloud memory',
      memoryBackend: {
        id: 'mem0',
        title: { en: 'Mem0 Cloud', 'zh-CN': 'Mem0 云端记忆' },
        description: { en: 'Semantic memory' },
        layers: ['global', 'project', 'bot'],
        capabilities: {
          semanticSearch: true,
          write: true,
          update: true,
          delete: true,
          sessionContext: true,
        },
      },
    },
    activeMemoryLayers: ['global', 'bot'],
  });
  assert.ok(plugin !== undefined);
  assert.equal(plugin.contents.memoryBackend?.id, 'mem0');
  assert.deepEqual(plugin.contents.memoryBackend?.layers, ['global', 'project', 'bot']);
  assert.deepEqual(plugin.activeMemoryLayers, ['global', 'bot']);

  // Older host plugin without memoryBackend or activeMemoryLayers
  const olderPlugin = parseInstalledPlugin({
    id: 'p111111111111',
    source: { kind: 'local', path: '/tmp/old' },
    enabled: true,
    contents: { name: 'old', title: 'Old' },
  });
  assert.ok(olderPlugin !== undefined);
  assert.equal(olderPlugin.contents.memoryBackend, undefined);
  assert.equal(olderPlugin.activeMemoryLayers, undefined);
});

test('LiveSessions encodes and decodes memory.query, memory.get, memory.setProviders, and memory.backendStatus RPCs', () => {
  const wire = new LiveSessions('h1', 'Studio');

  // memory.query
  const qReq = wire.queryMemory(projectMemoryScope('/repo/harmonyos'), 'arkts', 30, 30);
  assert.equal(qReq.method, 'memory.query');
  assert.deepEqual(qReq.params, encodeMemoryQueryParams(projectMemoryScope('/repo/harmonyos'), 'arkts', 30, 30));
  const qRes = wire.receive({
    type: 'response',
    id: qReq.id,
    result: {
      items: [
        {
          id: 'mem/1',
          title: 'Strict ArkTS',
          description: 'No object spread',
          body: '',
          createdAt: 100,
          updatedAt: 200,
          readOnly: false,
          externalUrl: 'https://app.mem0.ai/m/1',
        },
      ],
      hasMore: true,
      total: 42,
      mode: 'semantic',
    },
  });
  assert.equal(qRes.memoryListResult?.items.length, 1);
  assert.equal(qRes.memoryListResult?.hasMore, true);
  assert.equal(qRes.memoryListResult?.total, 42);
  assert.equal(qRes.memoryListResult?.mode, 'semantic');
  assert.equal(qRes.memoryListResult?.items[0].externalUrl, 'https://app.mem0.ai/m/1');

  // memory.get (found & null)
  const gReq = wire.getMemory(botMemoryScope('bot-1'), 'mem/1');
  assert.equal(gReq.method, 'memory.get');
  assert.deepEqual(gReq.params, { scope: { layer: 'bot', botId: 'bot-1' }, id: 'mem/1' });
  const gRes = wire.receive({
    type: 'response',
    id: gReq.id,
    result: {
      id: 'mem/1',
      title: 'Strict ArkTS',
      description: 'No object spread',
      body: 'Full hydrated body',
      createdAt: 100,
      updatedAt: 200,
      readOnly: true,
    },
  });
  assert.equal(gRes.memoryGetResult?.body, 'Full hydrated body');
  assert.equal(gRes.memoryGetResult?.readOnly, true);

  const gNullReq = wire.getMemory(globalMemoryScope(), 'missing-id');
  const gNullRes = wire.receive({ type: 'response', id: gNullReq.id, result: null });
  assert.equal(gNullRes.memoryGetResult, null);

  // memory.setProviders
  const cfg = { defaultBackend: MEM0_ID, layerOverrides: { bot: 'builtin' } };
  const pReq = wire.setMemoryProviders(cfg);
  assert.equal(pReq.method, 'memory.setProviders');
  assert.deepEqual(pReq.params, encodeMemoryProvidersConfig(cfg));
  const pRes = wire.receive({
    type: 'response',
    id: pReq.id,
    result: { defaultBackend: MEM0_ID, layerOverrides: { bot: 'builtin' } },
  });
  assert.deepEqual(pRes.memoryProviders, cfg);

  // memory.backendStatus
  const sReq = wire.memoryBackendStatus(MEM0_ID);
  assert.equal(sReq.method, 'memory.backendStatus');
  assert.deepEqual(sReq.params, { backendId: MEM0_ID });
  const sRes = wire.receive({
    type: 'response',
    id: sReq.id,
    result: {
      backendId: MEM0_ID,
      state: 'ready',
      healthy: true,
      summary: 'Connected to Mem0',
      counts: { global: 5, project: 12, bot: 3 },
      quota: { used: 20, limit: 1000 },
      error: null,
    },
  });
  assert.equal(sRes.memoryBackendStatus?.healthy, true);
  assert.equal(sRes.memoryBackendStatus?.summary, 'Connected to Mem0');
  assert.deepEqual(sRes.memoryBackendStatus?.counts, { global: 5, project: 12, bot: 3 });
  assert.deepEqual(sRes.memoryBackendStatus?.quota, { used: 20, limit: 1000 });
  assert.equal(sRes.memoryBackendStatus?.error, null);

  // Standalone decoders handle malformed input defensively
  assert.equal(parseMemoryEntry({ id: '', title: 'bad' }), undefined);
  assert.deepEqual(parseMemoryListResult(null), { items: [], hasMore: false });
  assert.equal(parseMemoryBackendStatusResponse({}), undefined);
});

test('DemoHostResponder serves MemoryOverview, memory.query, memory.get, memory.setProviders, and memory.backendStatus', () => {
  const demo = new DemoHostResponder(DEMO_MAC_HOST_ID);

  const ovEnvelope = JSON.parse(demo.handle(JSON.stringify({ id: 1, method: 'memory.overview', params: {} })));
  const ov = parseMemoryOverview(ovEnvelope.result);
  assert.equal(ov.enabled, true);
  assert.equal(ov.providers?.defaultBackend, 'builtin');
  assert.equal(ov.layers?.global?.state, 'ready');
  assert.ok(ov.global.length >= 1);

  const qEnvelope = JSON.parse(demo.handle(JSON.stringify({
    id: 2,
    method: 'memory.query',
    params: { scope: { layer: 'project', project: '/Users/amigoer/DevProjects/kettu-harmonyos' }, query: 'HdsTabs', offset: 0, limit: 10 },
  })));
  const page = parseMemoryListResult(qEnvelope.result);
  assert.equal(page.items.length, 1);
  assert.equal(page.hasMore, false);

  const gEnvelope = JSON.parse(demo.handle(JSON.stringify({
    id: 3,
    method: 'memory.get',
    params: { scope: { layer: 'global' }, id: 'mem-3' },
  })));
  const fetched = parseMemoryEntry(gEnvelope.result);
  assert.equal(fetched?.id, 'mem-3');

  const spEnvelope = JSON.parse(demo.handle(JSON.stringify({
    id: 4,
    method: 'memory.setProviders',
    params: { defaultBackend: 'builtin', layerOverrides: { global: MEM0_ID } },
  })));
  assert.equal(spEnvelope.result.layerOverrides.global, MEM0_ID);

  const stEnvelope = JSON.parse(demo.handle(JSON.stringify({
    id: 5,
    method: 'memory.backendStatus',
    params: { backendId: 'builtin' },
  })));
  const st = parseMemoryBackendStatusResponse(stEnvelope.result);
  assert.equal(st?.healthy, true);
});
