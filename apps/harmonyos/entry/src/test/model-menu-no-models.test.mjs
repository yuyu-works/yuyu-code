import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import * as kit from '@yuyu/kit';
import { load, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import * as modelMenuText from '../main/ets/yuyu/YuyuModelMenuText.ts';
import { openApp } from './app-store.mjs';

function loadModelMenuCard() {
  const parts = {
    ...kit,
    ...modelMenuText,
    LengthMetrics: { vp: v => v },
    scaledFont: size => size,
    agentMarkMedia: () => null,
    YuyuSegmented: (props) => ({ kind: 'YuyuSegmented', props }),
  };
  return load('components/ModelMenuCard.ets', parts).ModelMenuCard;
}

function makeStrings(lang = 'zh-CN') {
  const zh = lang.startsWith('zh');
  return {
    model: zh ? '模型' : 'Model',
    speed: zh ? '速度' : 'Speed',
    quality: zh ? '质量' : 'Quality',
    cost: zh ? '成本' : 'Cost',
    moreModels: zh ? '更多模型' : 'More models',
    searchModels: zh ? '搜索模型' : 'Search models',
    noModelsMatch: zh ? '没有匹配的模型' : 'No models match',
    switchAgent: zh ? '切换智能体' : 'Switch agent',
    agentsOn: zh ? '{host} 上的智能体' : 'Agents on {host}',
    varies: zh ? '不定' : 'Varies',
    footFrom: zh ? '来自 {agent}' : 'From {agent}',
    officialGroup: zh ? '官方' : 'Official',
    noModelSourcesTitle: zh ? '没有开启任何模型来源' : 'No model sources enabled',
    noModelSourcesDesc: zh ? '请在电脑端开启。' : 'Enable one on your computer.',
    providerNotRunning: zh ? '未运行' : 'Not running',
    providerAuthError: zh ? '认证失败' : 'Auth error',
    switchNextTurn: zh ? '下轮生效' : 'Next turn',
    switchHandoff: zh ? '转交会话' : 'Handoff',
    noModelsAgentManaged: modelMenuText.modelMenuNoModelsText(lang, 'agent_managed'),
    noModelsUpdateHost: modelMenuText.modelMenuNoModelsText(lang, 'update_host'),
    loadingModels: zh ? '正在加载…' : 'Loading…',
    offlineNotice: modelMenuText.modelMenuOfflineText(lang),
    signedOutModels: modelMenuText.modelMenuSignedOutText(lang),
  };
}

const effortOnlyOptions = [
  {
    id: 'thought_level',
    name: '思考强度',
    category: 'thought_level',
    value: 'medium',
    choices: [
      { value: 'low', name: '低' },
      { value: 'medium', name: '中' },
      { value: 'high', name: '高' },
    ],
  },
];

const withModelOptions = [
  {
    id: 'model',
    name: 'Model',
    category: 'model',
    value: 'gpt-5',
    choices: [{ value: 'gpt-5', name: 'GPT-5' }],
  },
  ...effortOnlyOptions,
];

test('resolveModelPickerNoModelsNotice handles OpenClaw version gate, harnesses, and guard states', () => {
  // OpenClaw with effort and no models on >= 0.2.19 -> agent_managed
  assert.equal(
    kit.resolveModelPickerNoModelsNotice({ hasModels: false, agentId: 'openclaw', hostVersion: '0.2.19' }),
    'agent_managed',
  );
  assert.equal(
    kit.resolveModelPickerNoModelsNotice({ hasModels: false, agentId: 'openclaw~work', hostVersion: '0.2.20' }),
    'agent_managed',
  );

  // OpenClaw (direct, profile, or explicit harnessId) on < 0.2.19 -> update_host
  assert.equal(
    kit.resolveModelPickerNoModelsNotice({ hasModels: false, agentId: 'openclaw', hostVersion: '0.2.18' }),
    'update_host',
  );
  assert.equal(
    kit.resolveModelPickerNoModelsNotice({ hasModels: false, agentId: 'openclaw~work', hostVersion: '0.2.17' }),
    'update_host',
  );
  assert.equal(
    kit.resolveModelPickerNoModelsNotice({
      hasModels: false,
      agentId: 'custom-id',
      harnessId: 'openclaw',
      hostVersion: 'v0.2.14',
    }),
    'update_host',
  );

  // Unknown, empty, malformed, or 0.0.0 dev host version is NOT treated as old
  for (const version of [undefined, '', '   ', '0.0.0', 'v0.0.0', '0.0.0-dev', 'dev']) {
    assert.equal(
      kit.resolveModelPickerNoModelsNotice({ hasModels: false, agentId: 'openclaw', hostVersion: version }),
      'agent_managed',
      `expected agent_managed for version=${String(version)}`,
    );
  }

  // Non-OpenClaw agent on older host uses ordinary copy, never update_host
  assert.equal(
    kit.resolveModelPickerNoModelsNotice({ hasModels: false, agentId: 'codex', hostVersion: '0.2.18' }),
    'agent_managed',
  );
  assert.equal(
    kit.resolveModelPickerNoModelsNotice({ hasModels: false, agentId: 'claude-code~work', hostVersion: '0.2.14' }),
    'agent_managed',
  );

  // Guard states suppress both notices
  assert.equal(
    kit.resolveModelPickerNoModelsNotice({ hasModels: true, agentId: 'openclaw', hostVersion: '0.2.18' }),
    'none',
  );
  assert.equal(
    kit.resolveModelPickerNoModelsNotice({ hasModels: false, loading: true, agentId: 'openclaw', hostVersion: '0.2.18' }),
    'none',
  );
  assert.equal(
    kit.resolveModelPickerNoModelsNotice({ hasModels: false, online: false, agentId: 'openclaw', hostVersion: '0.2.18' }),
    'none',
  );
  assert.equal(
    kit.resolveModelPickerNoModelsNotice({ hasModels: false, signedOut: true, agentId: 'openclaw', hostVersion: '0.2.18' }),
    'none',
  );
  assert.equal(
    kit.resolveModelPickerNoModelsNotice({ hasModels: false, officialDisabled: true, agentId: 'openclaw', hostVersion: '0.2.18' }),
    'none',
  );
});

test('ModelMenuCard shows ordinary notice with effort when no models are listed', () => {
  const Card = loadModelMenuCard();
  const view = open(Card, {
    options: effortOnlyOptions,
    agents: [
      { id: 'openclaw', name: 'OpenClaw' },
      { id: 'codex', name: 'Codex' },
    ],
    agentId: 'openclaw',
    hostName: 'Mac',
    hostVersion: '0.2.19',
    online: true,
    loading: false,
    palette: {},
    strings: makeStrings('zh-CN'),
  });
  const text = textOn(view);
  assert.match(text, /没有可选的模型，用的是它自己设好的那个。/);
  assert.match(text, /思考强度/);
  assert.match(text, /切换智能体/);
  assert.doesNotMatch(text, /把这台电脑上的鱼鱼 Code 更新一下/);
});

test('ModelMenuCard shows update-host notice for OpenClaw profile on older host while keeping effort', () => {
  const Card = loadModelMenuCard();
  const view = open(Card, {
    options: effortOnlyOptions,
    agents: [{ id: 'openclaw~work', name: 'OpenClaw Work' }],
    agentId: 'openclaw~work',
    hostName: 'Mac',
    hostVersion: '0.2.18',
    online: true,
    loading: false,
    palette: {},
    strings: makeStrings('en'),
  });
  const text = textOn(view);
  assert.match(text, /Update Yuyu Code on this computer to pick a model here\./);
  assert.match(text, /思考强度/);
  assert.doesNotMatch(text, /No models to pick here/);
});

test('ModelMenuCard suppresses no-models notices when loading, offline, signed out, officialDisabled, or models exist', () => {
  const Card = loadModelMenuCard();
  const baseProps = {
    options: effortOnlyOptions,
    agents: [{ id: 'openclaw', name: 'OpenClaw' }],
    agentId: 'openclaw',
    hostName: 'Mac',
    hostVersion: '0.2.18',
    palette: {},
    strings: makeStrings('zh-CN'),
  };

  for (const [label, extra] of [
    ['loading', { loading: true, online: true }],
    ['offline', { loading: false, online: false }],
    ['signedOut', { loading: false, online: true, signedOut: true }],
    ['officialDisabled', {
      loading: false, online: true, agentId: 'codex',
      agents: [{ id: 'codex', name: 'Codex' }], officialDisabled: true, onPickProvider: () => {},
    }],
    ['hasModels', { loading: false, online: true, options: withModelOptions }],
  ]) {
    const view = open(Card, { ...baseProps, ...extra });
    const text = textOn(view);
    assert.doesNotMatch(text, /没有可选的模型，用的是它自己设好的那个。/, label);
    assert.doesNotMatch(text, /把这台电脑上的鱼鱼 Code 更新一下/, label);
  }
});


function pageWithMethods(pageName, names) {
  const source = readFileSync(new URL(`../main/ets/pages/${pageName}.ets`, import.meta.url), 'utf8');
  const methods = names.map(name => {
    const start = source.search(new RegExp(`^  (?:private )?(?:async )?${name}\\(`, 'm'));
    assert.ok(start >= 0, `missing ${name} in ${pageName}.ets`);
    const lineEnd = source.indexOf('\n', start);
    const firstLine = lineEnd < 0 ? source.slice(start) : source.slice(start, lineEnd);
    if (firstLine.trimEnd().endsWith('}')) return firstLine;
    return source.slice(start, source.indexOf('\n  }', start) + 4);
  });
  return new Function(stripTypeScriptTypes('class Page {\n' + methods.join('\n') + '\n}') + '\nreturn new Page();')();
}

test('SessionDetailPage shows loading while opening on an online host and offline when disconnected', () => {
  const { store } = openApp();
  const sessionId = 'h1/s1';
  store.sessions = [{ id: sessionId, hostId: 'h1', agentId: 'openclaw', status: 'ready' }];
  store.activeSessionId = sessionId;
  store.activeSummary = store.sessions[0];
  store.activeHost = store.hosts[0];
  // openSession() fills activeThread synchronously before loadSession() resolves readySession.
  store.activeThread = { sessionId, entries: [], queuedMessages: [] };
  store.readySession = null;
  store.threadError = null;

  const page = Object.assign(
    pageWithMethods('SessionDetailPage', ['resolvedHostId', 'sessionModelOnline', 'sessionModelLoading']),
    { store, sessionId },
  );
  const Card = loadModelMenuCard();
  const renderCard = () => textOn(open(Card, {
    options: [],
    agents: [{ id: 'openclaw', name: 'OpenClaw' }],
    agentId: 'openclaw',
    hostName: 'Mac',
    hostVersion: '0.2.19',
    online: page.sessionModelOnline(),
    loading: page.sessionModelLoading(),
    palette: {},
    strings: makeStrings('zh-CN'),
  }));

  // Still opening on connected host: loading, NOT offline, NOT no-models notice.
  assert.equal(page.sessionModelOnline(), true);
  assert.equal(page.sessionModelLoading(), true);
  const openingText = renderCard();
  assert.match(openingText, /正在加载…/);
  assert.doesNotMatch(openingText, /电脑已离线/);
  assert.doesNotMatch(openingText, /没有可选的模型/);

  // Load failed while host stays online: must stop spinning.
  store.threadError = sessionId;
  assert.equal(page.sessionModelLoading(), false);

  // Snapshot arrives and session is ready: settles to no-models notice.
  store.threadError = null;
  store.readySession = sessionId;
  store.activeThread = { sessionId, entries: [], queuedMessages: [], status: 'ready' };
  assert.equal(page.sessionModelLoading(), false);
  const readyText = renderCard();
  assert.match(readyText, /没有可选的模型，用的是它自己设好的那个。/);
  assert.doesNotMatch(readyText, /正在加载…/);

  // Host disconnects or reconnects: offline notice, NOT loading.
  for (const signal of ['offline', 'reconnecting']) {
    store.hosts = [{ id: 'h1', name: 'Mac', connection: 'offline', signal }];
    store.activeHost = store.hosts[0];
    store.readySession = null;
    assert.equal(page.sessionModelOnline(), false);
    const offlineText = renderCard();
    assert.match(offlineText, /电脑已离线/);
    assert.doesNotMatch(offlineText, /正在加载…/);
  }
});

test('NewSubSessionPage shows loading until agent options settle and terminates on failure, empty result, or disconnect', async () => {
  const { store } = openApp();
  let rejectRefresh;
  const pending = () => new Promise((_resolve, reject) => { rejectRefresh = reject; });
  store.clients.get('h1').call = () => pending();

  const page = Object.assign(
    pageWithMethods('NewSubSessionPage', [
      'hostId', 'loadAgentOptions', 'subSessionModelOnline', 'subSessionModelLoading',
    ]),
    { store, parentId: 'h1/parent', optionsLoading: false, optionsLoadSeq: 0 },
  );
  const Card = loadModelMenuCard();
  const renderCard = () => textOn(open(Card, {
    options: [],
    agents: [{ id: 'openclaw', name: 'OpenClaw' }],
    agentId: 'openclaw',
    hostName: 'Mac',
    hostVersion: '0.2.19',
    online: page.subSessionModelOnline(),
    loading: page.subSessionModelLoading(),
    palette: {},
    strings: makeStrings('zh-CN'),
  }));

  // 1) In flight before agentOptionsByHost arrives -> loading.
  const firstRun = page.loadAgentOptions('h1');
  assert.equal(page.subSessionModelOnline(), true);
  assert.equal(page.subSessionModelLoading(), true);
  assert.match(renderCard(), /正在加载…/);

  // 2) List read fails -> agentOptionsByHost stays undefined, loading MUST stop.
  rejectRefresh(new Error('boom'));
  await firstRun;
  assert.equal(store.agentOptionsByHost.h1, undefined);
  assert.equal(page.subSessionModelLoading(), false);

  // 3) List read succeeds with empty list (agent never ran) -> stops loading and shows notice.
  store.clients.get('h1').call = async () => ({ agentStartOptions: [] });
  await page.loadAgentOptions('h1');
  assert.deepEqual(store.agentOptionsByHost.h1, []);
  assert.equal(page.subSessionModelLoading(), false);
  assert.match(renderCard(), /没有可选的模型，用的是它自己设好的那个。/);

  // 4) Host disconnects -> shows offline notice, never spins.
  store.hosts = [{ id: 'h1', name: 'Mac', connection: 'offline', signal: 'offline' }];
  assert.equal(page.subSessionModelOnline(), false);
  const offlineText = renderCard();
  assert.match(offlineText, /电脑已离线/);
  assert.doesNotMatch(offlineText, /正在加载…/);
});
