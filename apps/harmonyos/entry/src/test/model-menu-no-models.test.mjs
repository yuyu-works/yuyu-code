import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import * as kit from '@yuyu/kit';
import { load, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import * as modelMenuText from '../main/ets/yuyu/YuyuModelMenuText.ts';
import { modelRefreshFailedText } from '../main/ets/yuyu/YuyuSessionText.ts';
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
    clear: zh ? '清除' : 'Clear',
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

  // Load failure suppresses both notices across every agent and host version; loaded empty still shows them.
  for (const [agentId, hostVersion, expectedLoaded] of [
    ['claude-code', '0.2.19', 'agent_managed'],
    ['codex', '0.2.19', 'agent_managed'],
    ['openclaw', '0.2.19', 'agent_managed'],
    ['openclaw', '0.2.18', 'update_host'],
  ]) {
    assert.equal(
      kit.resolveModelPickerNoModelsNotice({ hasModels: false, loadFailed: true, agentId, hostVersion }),
      'none',
      `loadFailed=true agent=${agentId} version=${hostVersion}`,
    );
    assert.equal(
      kit.resolveModelPickerNoModelsNotice({ hasModels: false, loadFailed: false, agentId, hostVersion }),
      expectedLoaded,
      `loadFailed=false agent=${agentId} version=${hostVersion}`,
    );
  }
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

test('SessionDetailPage shows loading while opening, session error on failure, and offline when disconnected', () => {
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
    pageWithMethods('SessionDetailPage', [
      'resolvedHostId', 'sessionModelOnline', 'sessionModelLoading', 'sessionModelLoadError',
    ]),
    {
      store,
      sessionId,
      strings: { language: 'zh-CN', chatFailed: '打开会话失败，请重试。' },
    },
  );
  const Card = loadModelMenuCard();
  const renderCard = (agentId = 'openclaw', hostVersion = '0.2.19') => textOn(open(Card, {
    options: [],
    agents: [{ id: agentId, name: agentId }],
    agentId,
    hostName: 'Mac',
    hostVersion,
    online: page.sessionModelOnline(),
    loading: page.sessionModelLoading(),
    refreshError: page.sessionModelLoadError(),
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

  // Session open failed while host stays online: shows session error ONLY, never no-models/update/reopen copy.
  store.threadError = sessionId;
  assert.equal(page.sessionModelLoading(), false);
  for (const [agentId, hostVersion] of [['claude-code', '0.2.19'], ['openclaw', '0.2.18']]) {
    const failedText = renderCard(agentId, hostVersion);
    assert.match(failedText, /打开会话失败，请重试。/);
    assert.doesNotMatch(failedText, /没有可选的模型/);
    assert.doesNotMatch(failedText, /把这台电脑上的鱼鱼 Code 更新一下/);
    assert.doesNotMatch(failedText, /重新打开菜单可重试/);
  }

  // Resync failure uses the sync-failed message instead of reopen-to-retry.
  store.resyncSeq = 3;
  const syncFailedText = renderCard('codex', '0.2.19');
  assert.match(syncFailedText, /同步失败。当前会话内容可能不是最新的。/);
  assert.doesNotMatch(syncFailedText, /没有可选的模型/);
  assert.doesNotMatch(syncFailedText, /重新打开菜单可重试/);
  store.resyncSeq = null;

  // Snapshot arrives and session is ready: settles to no-models notice.
  store.threadError = null;
  store.readySession = sessionId;
  store.activeThread = { sessionId, entries: [], queuedMessages: [], status: 'ready' };
  assert.equal(page.sessionModelLoading(), false);
  assert.equal(page.sessionModelLoadError(), '');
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

test('NewSubSessionPage shows loading, refresh error on failure, and no-models notice only once loaded', async () => {
  const { store } = openApp();
  let rejectRefresh;
  const pending = () => new Promise((_resolve, reject) => { rejectRefresh = reject; });
  store.clients.get('h1').call = () => pending();

  const page = Object.assign(
    pageWithMethods('NewSubSessionPage', [
      'hostId', 'loadAgentOptions', 'subSessionModelOnline', 'subSessionModelLoading', 'subSessionModelRefreshFailed',
    ]),
    { store, parentId: 'h1/parent', optionsLoading: false, optionsFailed: false, optionsLoadSeq: 0 },
  );
  const Card = loadModelMenuCard();
  const renderCard = (agentId = 'openclaw', hostVersion = '0.2.19') => textOn(open(Card, {
    options: [],
    agents: [{ id: agentId, name: agentId }],
    agentId,
    hostName: 'Mac',
    hostVersion,
    online: page.subSessionModelOnline(),
    loading: page.subSessionModelLoading(),
    refreshError: page.subSessionModelRefreshFailed() ? modelRefreshFailedText('zh-CN') : '',
    palette: {},
    strings: makeStrings('zh-CN'),
  }));

  // 1) In flight before agentOptionsByHost arrives -> loading.
  const firstRun = page.loadAgentOptions('h1');
  assert.equal(page.subSessionModelOnline(), true);
  assert.equal(page.subSessionModelLoading(), true);
  assert.equal(page.subSessionModelRefreshFailed(), false);
  assert.match(renderCard('codex', '0.2.19'), /正在加载…/);

  // 2) List read fails -> stops spinning and renders ONLY refresh error, never no-models/update notice.
  rejectRefresh(new Error('boom'));
  await firstRun;
  assert.equal(store.agentOptionsByHost.h1, undefined);
  assert.equal(page.subSessionModelLoading(), false);
  assert.equal(page.subSessionModelRefreshFailed(), true);
  for (const [agentId, hostVersion] of [['claude-code', '0.2.19'], ['openclaw', '0.2.18']]) {
    const failedText = renderCard(agentId, hostVersion);
    assert.match(failedText, /刷新模型失败，重新打开菜单可重试。/);
    assert.doesNotMatch(failedText, /没有可选的模型/);
    assert.doesNotMatch(failedText, /把这台电脑上的鱼鱼 Code 更新一下/);
  }

  // 3) List read succeeds with empty list (agent never ran) -> clears error and shows no-models notice.
  store.clients.get('h1').call = async () => ({ agentStartOptions: [] });
  await page.loadAgentOptions('h1');
  assert.deepEqual(store.agentOptionsByHost.h1, []);
  assert.equal(page.subSessionModelLoading(), false);
  assert.equal(page.subSessionModelRefreshFailed(), false);
  const loadedText = renderCard('openclaw', '0.2.19');
  assert.match(loadedText, /没有可选的模型，用的是它自己设好的那个。/);
  assert.doesNotMatch(loadedText, /刷新模型失败/);

  // 4) Host disconnects -> shows offline notice, never spins.
  store.hosts = [{ id: 'h1', name: 'Mac', connection: 'offline', signal: 'offline' }];
  assert.equal(page.subSessionModelOnline(), false);
  assert.equal(page.subSessionModelRefreshFailed(), false);
  const offlineText = renderCard();
  assert.match(offlineText, /电脑已离线/);
  assert.doesNotMatch(offlineText, /正在加载…/);
});

test('NewSessionPage keeps loading until agentOptions arrive and shows refresh error on failure', async () => {
  const { store } = openApp();
  let rejectRefresh;
  const pending = () => new Promise((_resolve, reject) => { rejectRefresh = reject; });
  store.clients.get('h1').call = () => pending();

  const page = Object.assign(
    pageWithMethods('NewSessionPage', [
      'loadHostAgentOptions', 'newSessionModelLoading', 'newSessionModelRefreshFailed',
    ]),
    {
      store,
      hostId: 'h1',
      loading: false,
      failed: false,
      optionsReady: true,
      agentOptionsLoading: false,
      agentOptionsFailed: false,
      agentOptionsSeq: 0,
      host() { return store.hostOnline(this.hostId) ? store.hosts[0] : undefined; },
    },
  );
  const Card = loadModelMenuCard();
  const renderCard = (agentId = 'codex', hostVersion = '0.2.19') => textOn(open(Card, {
    options: [],
    agents: [{ id: agentId, name: agentId }],
    agentId,
    hostName: 'Mac',
    hostVersion,
    online: page.host() !== undefined,
    loading: page.newSessionModelLoading(),
    refreshError: page.newSessionModelRefreshFailed() ? modelRefreshFailedText('zh-CN') : '',
    palette: {},
    strings: makeStrings('zh-CN'),
  }));

  // Even after finishHostLoad() (loading=false, optionsReady=true), still loading while agentOptions is pending.
  const pendingLoad = page.loadHostAgentOptions('h1');
  assert.equal(page.newSessionModelLoading(), true);
  assert.match(renderCard('codex', '0.2.19'), /正在加载…/);

  // Refresh fails -> red refresh error only, no no-models notice.
  rejectRefresh(new Error('timeout'));
  await pendingLoad;
  assert.equal(page.newSessionModelLoading(), false);
  assert.equal(page.newSessionModelRefreshFailed(), true);
  const failedText = renderCard('openclaw', '0.2.18');
  assert.match(failedText, /刷新模型失败，重新打开菜单可重试。/);
  assert.doesNotMatch(failedText, /没有可选的模型/);
  assert.doesNotMatch(failedText, /把这台电脑上的鱼鱼 Code 更新一下/);

  // Reopen retry succeeds with empty options -> clears error and shows notice.
  store.clients.get('h1').call = async () => ({ agentStartOptions: [] });
  await page.loadHostAgentOptions('h1');
  assert.equal(page.newSessionModelRefreshFailed(), false);
  const loadedText = renderCard('openclaw', '0.2.19');
  assert.match(loadedText, /没有可选的模型，用的是它自己设好的那个。/);
  assert.doesNotMatch(loadedText, /刷新模型失败/);
});

test('ModelMenuCard hides refreshError behind blocking empty-list states, keeps it with models, and skips notice when agentId is empty', () => {
  const Card = loadModelMenuCard();
  const errText = modelRefreshFailedText('zh-CN');
  const baseProps = {
    options: [],
    agents: [{ id: 'openclaw', name: 'OpenClaw' }],
    agentId: 'openclaw',
    hostName: 'Mac',
    hostVersion: '0.2.18',
    refreshError: errText,
    palette: {},
    strings: makeStrings('zh-CN'),
  };

  // No models + refreshError: blocking status wins and hides the red error banner.
  for (const [label, extra, expectedStatus] of [
    ['offline', { online: false, loading: false, signedOut: false }, /电脑已离线/],
    ['signedOut', { online: true, loading: false, signedOut: true }, /登录后，它的模型会列在这里。/],
    ['loading', { online: true, loading: true, signedOut: false }, /正在加载…/],
    ['officialDisabled', {
      online: true, loading: false, signedOut: false,
      agentId: 'codex', agents: [{ id: 'codex', name: 'Codex' }],
      officialDisabled: true, onPickProvider: () => {},
    }, /没有开启任何模型来源/],
  ]) {
    const rendered = textOn(open(Card, { ...baseProps, ...extra }));
    assert.match(rendered, expectedStatus, `${label} should show status copy`);
    assert.doesNotMatch(rendered, /刷新模型失败/, `${label} must not show refreshError`);
  }

  // Models available + refreshError: keep showing both the error banner and the model list (online and offline).
  for (const online of [true, false]) {
    const rendered = textOn(open(Card, {
      ...baseProps,
      options: withModelOptions,
      online,
      loading: false,
      signedOut: false,
    }));
    assert.match(rendered, /刷新模型失败/, `online=${online} should keep refreshError`);
    assert.match(rendered, /GPT-5/, `online=${online} should keep model list`);
  }

  // Empty agentId (e.g. cleared after host reload failure): never show either no-models sentence.
  for (const hostVersion of ['0.2.19', '0.2.18']) {
    const rendered = textOn(open(Card, {
      ...baseProps,
      agentId: '',
      hostVersion,
      refreshError: '',
      online: true,
      loading: false,
      signedOut: false,
    }));
    assert.doesNotMatch(rendered, /没有可选的模型/, `version=${hostVersion}`);
    assert.doesNotMatch(rendered, /把这台电脑上的鱼鱼 Code 更新一下/, `version=${hostVersion}`);
  }
});
