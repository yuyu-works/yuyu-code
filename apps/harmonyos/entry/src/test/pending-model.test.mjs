import test from 'node:test';
import assert from 'node:assert/strict';
import * as kit from '@yuyu/kit';
import { all, controls, load, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import * as modelMenuText from '../main/ets/yuyu/YuyuModelMenuText.ts';
import { usageLimitsHolding } from '../main/ets/state/UsageLimitsModel.ts';
const { sessionStrings } = load('theme/SessionStrings.ets', {});
import { openApp } from './app-store.mjs';

function loadModelMenuCard() {
  const { YuyuSegmented } = load('components/ComposerParts.ets', {
    ...kit,
    scaledFont: size => size,
  });
  const parts = {
    ...kit,
    ...modelMenuText,
    LengthMetrics: { vp: v => v },
    scaledFont: size => size,
    agentMarkMedia: () => null,
    YuyuSegmented,
  };
  return load('components/ModelMenuCard.ets', parts).ModelMenuCard;
}

function loadModeMenuCard() {
  const { MenuRule } = load('components/ComposerParts.ets', {
    ...kit,
    scaledFont: size => size,
  });
  return load('components/ModeMenuCard.ets', {
    ...kit,
    scaledFont: size => size,
    MenuRule,
    modePendingShortHintText: (_lang, wait) => wait,
  }).ModeMenuCard;
}

function makeMenuStrings(lang = 'zh-CN') {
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
    betweenTurns: sessionStrings(lang).betweenTurns,
    clear: zh ? '清除' : 'Clear',
  };
}

function makeModelOption(value, pending, extras = {}) {
  return {
    id: 'model',
    category: 'model',
    name: 'Model',
    type: 'select',
    value,
    choices: [
      { value: 'claude-sonnet-4-6', name: 'Sonnet 4.6' },
      { value: 'claude-opus-4-6', name: 'Opus 4.6' },
      { value: 'claude-haiku-4-5', name: 'Haiku 4.5' },
    ],
    ...(pending === undefined ? {} : { pending }),
    ...extras,
  };
}

function makeEffortOption(value, extras = {}) {
  return {
    id: 'thought_level',
    category: 'thought_level',
    name: 'Reasoning',
    type: 'select',
    value,
    choices: [
      { value: 'low', name: 'Low' },
      { value: 'medium', name: 'Medium' },
      { value: 'high', name: 'High' },
    ],
    ...extras,
  };
}

test('full pending model switch lifecycle: composer & menu follow pending, info & limits stay on running model, cancel and rejection work', async () => {
  const app = openApp();
  const { store } = app;
  const fullId = 'h1/s-model';
  store.sessions = [{
    id: fullId,
    hostId: 'h1',
    hostName: 'Mac',
    title: 'Model Switch',
    project: 'demo',
    projectPath: '/work/demo',
    agentId: 'claude-code',
    agentName: 'Claude Code',
    model: 'claude-sonnet-4-6',
    status: 'running',
    updatedAt: 1000,
  }];
  store.activeSessionId = fullId;
  store.readySession = fullId;
  store.activeSummary = store.sessions[0];
  store.installThread(fullId, {
    sessionId: fullId,
    entries: [],
    queuedMessages: [],
    status: 'running',
    config: [
      makeModelOption('claude-sonnet-4-6'),
      makeEffortOption('medium'),
    ],
  });

  const ModelMenuCard = loadModelMenuCard();
  class StubTracker {
    constructor() {}
    dispose() {}
  }
  const { ComposerBar } = load('components/ComposerBar.ets', {
    ...kit,
    scaledFont: size => size,
    PendingActionTracker: StubTracker,
    providersThemesStrings: () => ({ providersNoModelSourcesBadge: 'No sources' }),
    sessionStrings,
  });
  const { SessionDetailPage } = load('pages/SessionDetailPage.ets', {
    ...kit,
    scaledFont: size => size,
    ownAnswers: () => false,
    AnswerPause: StubTracker,
    PendingActionTracker: StubTracker,
    sessionStrings,
  });

  const page = Object.assign(new SessionDetailPage.struct(), {
    store,
    sessionId: fullId,
    resolvedHostId: () => 'h1',
    resolvedAgentId: () => 'claude-code',
    activeSessionProvider: () => null,
  });

  // 1. User picks Opus while turn is running -> RPC sent, host reports pending Opus + new effort High.
  await store.setConfig(fullId, 'model', 'claude-opus-4-6');
  assert.equal(app.calls.length, 1);
  assert.deepEqual(app.calls[0].params, {
    sessionId: 's-model',
    optionId: 'model',
    value: 'claude-opus-4-6',
  });

  store.installThread(fullId, {
    ...store.getThread(fullId),
    config: [
      makeModelOption('claude-sonnet-4-6', { value: 'claude-opus-4-6', wait: 'turn' }),
      makeEffortOption('high'),
    ],
  });

  // Composer model name (both via SessionDetailPage.chosenModelWords(true) and ComposerBar fallback) shows Opus + High.
  assert.equal(page.chosenModelWords(true)?.name, 'Opus 4.6');
  // Header menu & ContextSheet (chosenModelWords() without pending) still show running Sonnet.
  assert.equal(page.chosenModelWords()?.name, 'Sonnet 4.6');
  // Raw session config on store still keeps running value for limits / context / export.
  assert.equal(store.activeThread.config[0].value, 'claude-sonnet-4-6');
  const planLimits = [
    { window: 'sonnet', label: 'Sonnet', usedPercent: 100, state: 'reached', models: ['claude-sonnet-4-6'] },
    { window: 'opus', label: 'Opus', usedPercent: 10, state: 'ok', models: ['claude-opus-4-6'] },
  ];
  // Plan limits holding the session's running model still pick Sonnet, not pending Opus.
  assert.deepEqual(
    usageLimitsHolding(planLimits, store.activeThread.config[0]).map(l => l.window),
    ['sonnet'],
  );

  const bar = Object.assign(new ComposerBar.struct(), {
    session: store.activeSummary,
    thread: store.activeThread,
    modelWords: null,
    activeProvider: null,
    officialDisabled: false,
    hasUsableProvider: false,
    providers: [],
    strings: { language: 'en' },
  });
  assert.equal(bar.modelChipWords().name, 'Opus 4.6');
  assert.equal(bar.effortName(), 'High');

  // Model menu receives pending-wrapped config: Opus is checked, tapping Opus sends nothing, tapping Sonnet cancels.
  const menuPicks = [];
  let menuClosed = 0;
  const menu = Object.assign(new ModelMenuCard.struct(), {
    options: kit.showingPendingModel(store.activeThread.config),
    agents: [{ id: 'claude-code', name: 'Claude Code', harnessId: 'claude-code' }],
    agentId: 'claude-code',
    running: true,
    liveModelValue: 'claude-sonnet-4-6',
    palette: { ink: '#000', ink2: '#333', ink3: '#666', faint: '#999', control: '#06e', selected: '#eef', raised: '#fff', subtle: '#f5f5f5', lineSubtle: '#eee', warning: '#c60', danger: '#c00', iconInk: '#333', switchOn: '#06e', violet: '#70f', hover: '#f0f0f0', line: '#ddd' },
    strings: makeMenuStrings('zh-CN'),
    onPick: (id, value) => {
      menuPicks.push([id, value]);
      void store.setConfig(fullId, id, value);
    },
    onClose: () => {
      menuClosed += 1;
    },
  });
  menu.aboutToAppear();
  assert.equal(menu.selectedId(), 'claude-opus-4-6');

  // Tapping the pending choice (Opus) sends nothing and closes the menu.
  const opusEntry = menu.allEntries().find(e => e.id === 'claude-opus-4-6');
  menu.pickEntry(opusEntry);
  assert.equal(menuPicks.length, 0);
  assert.equal(menuClosed, 1);
  assert.equal(app.calls.length, 1);

  // Tapping back to the running model (Sonnet) sends Sonnet to cancel pending and updates UI immediately.
  const sonnetEntry = menu.allEntries().find(e => e.id === 'claude-sonnet-4-6');
  menu.pickEntry(sonnetEntry);
  assert.deepEqual(menuPicks, [['model', 'claude-sonnet-4-6']]);
  assert.equal(app.calls.length, 2);
  assert.deepEqual(app.calls[1].params, {
    sessionId: 's-model',
    optionId: 'model',
    value: 'claude-sonnet-4-6',
  });
  assert.equal(page.chosenModelWords(true)?.name, 'Sonnet 4.6');

  // Host confirms cancel (pending cleared), then user picks Opus again and turn settles -> stays Opus without flashing.
  store.installThread(fullId, {
    ...store.getThread(fullId),
    config: [
      makeModelOption('claude-sonnet-4-6'),
      makeEffortOption('medium'),
    ],
  });
  await store.setConfig(fullId, 'model', 'claude-opus-4-6');
  store.installThread(fullId, {
    ...store.getThread(fullId),
    config: [
      makeModelOption('claude-sonnet-4-6', { value: 'claude-opus-4-6', wait: 'turn' }),
      makeEffortOption('high'),
    ],
  });
  assert.equal(page.chosenModelWords(true)?.name, 'Opus 4.6');
  store.installThread(fullId, {
    ...store.getThread(fullId),
    status: 'idle',
    config: [
      makeModelOption('claude-opus-4-6'),
      makeEffortOption('high'),
    ],
  });
  assert.equal(page.chosenModelWords(true)?.name, 'Opus 4.6');
  assert.equal(page.chosenModelWords()?.name, 'Opus 4.6');

  // 3. Host rejects a switch -> reverts to running model and records failure reason.
  const failApp = openApp();
  failApp.store.sessions = [{ ...store.sessions[0] }];
  failApp.store.activeSessionId = fullId;
  failApp.store.readySession = fullId;
  failApp.store.activeSummary = failApp.store.sessions[0];
  failApp.store.installThread(fullId, {
    sessionId: fullId,
    entries: [],
    queuedMessages: [],
    status: 'running',
    config: [makeModelOption('claude-sonnet-4-6')],
  });
  const failClient = failApp.store.clients.get('h1');
  const origCall = failClient.call.bind(failClient);
  failClient.call = async (req) => {
    if (req.method === 'sessions.setConfigOption') {
      throw new Error('Model switch denied by host');
    }
    return origCall(req);
  };
  await failApp.store.setConfig(fullId, 'model', 'claude-opus-4-6');
  assert.equal(failApp.store.activeThread.config[0].value, 'claude-sonnet-4-6');
  assert.equal(failApp.store.activeThread.config[0].pending, undefined);
  assert.ok(failApp.store.sessionIssue.length > 0);
});

test('ModelMenuCard disables idleOnly model, effort, select, and switch while running, shows betweenTurns, and lets pending cancel stay tappable', () => {
  const ModelMenuCard = loadModelMenuCard();
  const ModeMenuCard = loadModeMenuCard();
  const palette = {
    ink: '#000', ink2: '#333', ink3: '#666', faint: '#999', control: '#06e',
    selected: '#eef', raised: '#fff', subtle: '#f5f5f5', lineSubtle: '#eee',
    warning: '#c60', danger: '#c00', dangerStrong: '#c00', iconInk: '#333',
    switchOn: '#06e', violet: '#70f', hover: '#f0f0f0', line: '#ddd',
  };
  const idleOnlyOptions = [
    makeModelOption('claude-sonnet-4-6', undefined, { idleOnly: true }),
    makeEffortOption('medium', { idleOnly: true }),
    {
      id: 'service-tier',
      category: 'model_config',
      name: 'Speed',
      type: 'select',
      value: 'standard',
      idleOnly: true,
      choices: [
        { value: 'standard', name: 'Standard' },
        { value: 'fast', name: 'Fast' },
      ],
    },
    {
      id: 'fast-mode',
      category: 'other',
      name: 'Fast mode',
      type: 'boolean',
      value: false,
      idleOnly: true,
      choices: [],
    },
  ];

  const picked = [];
  const runningCard = Object.assign(new ModelMenuCard.struct(), {
    options: idleOnlyOptions,
    agents: [{ id: 'cline', name: 'Cline', harnessId: 'cline' }],
    agentId: 'cline',
    running: true,
    palette,
    strings: makeMenuStrings('zh-CN'),
    onPick: (id, value) => picked.push([id, value]),
    onClose: () => {},
  });
  runningCard.aboutToAppear();

  // All idleOnly rows are disabled (excluded from active controls, so screen readers read disabled) and betweenTurns is shown.
  const runningText = textOn(runningCard);
  assert.match(runningText, /在两轮之间才能改/);
  const runningControls = controls(runningCard);
  assert.equal(runningControls.some(c => c.label.includes('Opus 4.6')), false);
  assert.equal(runningControls.some(c => c.label.includes('High')), false);
  assert.equal(runningControls.some(c => c.label.includes('Fast')), false);
  assert.equal(runningControls.some(c => c.label.includes('Fast mode')), false);
  // Direct pickEntry on a disabled model row is ignored.
  runningCard.pickEntry(runningCard.allEntries().find(e => e.id === 'claude-opus-4-6'));
  assert.equal(picked.length, 0);
  // Disabled rows explicitly set enabled(false) for accessibility.
  const disabledRows = all(runningCard, 'Row').filter(s => s.enabled?.[0] === false);
  assert.ok(disabledRows.length >= 4);

  // Idle (and New Session where running defaults to false): everything is tappable and betweenTurns is hidden.
  let idleClosed = 0;
  const idleCard = Object.assign(new ModelMenuCard.struct(), {
    options: idleOnlyOptions,
    agents: [{ id: 'cline', name: 'Cline', harnessId: 'cline' }],
    agentId: 'cline',
    palette,
    strings: makeMenuStrings('zh-CN'),
    onPick: (id, value) => picked.push([id, value]),
    onClose: () => {
      idleClosed += 1;
    },
  });
  idleCard.aboutToAppear();
  assert.doesNotMatch(textOn(idleCard), /在两轮之间才能改/);
  const idleControls = controls(idleCard);
  assert.equal(idleControls.some(c => c.label.includes('Sonnet 4.6')), true);
  assert.equal(idleControls.some(c => c.label.includes('Opus 4.6')), true);
  assert.equal(idleControls.some(c => c.label.includes('High')), true);
  assert.equal(idleControls.some(c => c.label.includes('Fast mode')), true);
  // Without a pending switch, tapping the already-checked model still calls onPick and closes the card.
  idleControls.find(c => c.label.includes('Sonnet 4.6')).press();
  assert.deepEqual(picked, [['model', 'claude-sonnet-4-6']]);
  assert.equal(idleClosed, 1);
  idleControls.find(c => c.label.includes('Opus 4.6')).press();
  idleControls.find(c => c.label.includes('Fast mode')).press();
  assert.deepEqual(picked, [['model', 'claude-sonnet-4-6'], ['model', 'claude-opus-4-6'], ['fast-mode', true]]);
  assert.equal(idleClosed, 2);

  // Pending cancel stays tappable even when idleOnly + running (both ModelMenuCard and ModeMenuCard).
  const cancelPicks = [];
  const pendingIdleOnly = [
    makeModelOption('claude-sonnet-4-6', { value: 'claude-opus-4-6', wait: 'turn' }, { idleOnly: true }),
    makeEffortOption('medium', { idleOnly: true, pending: { value: 'high', wait: 'turn' } }),
  ];
  const cancelModelCard = Object.assign(new ModelMenuCard.struct(), {
    options: kit.showingPendingModel(pendingIdleOnly),
    liveModelValue: 'claude-sonnet-4-6',
    agents: [{ id: 'cline', name: 'Cline', harnessId: 'cline' }],
    agentId: 'cline',
    running: true,
    palette,
    strings: makeMenuStrings('en'),
    onPick: (id, value) => cancelPicks.push([id, value]),
    onClose: () => {},
  });
  cancelModelCard.aboutToAppear();
  assert.match(textOn(cancelModelCard), /Can change between turns/);
  const cancelControls = controls(cancelModelCard);
  // Running model (Sonnet) stays tappable to cancel pending Opus, while third model (Haiku) is locked.
  assert.equal(cancelControls.some(c => c.label.includes('Sonnet 4.6')), true);
  assert.equal(cancelControls.some(c => c.label.includes('Haiku 4.5')), false);
  // Effort active stop (Medium) stays tappable to cancel pending High, while Low is locked.
  assert.equal(cancelControls.some(c => c.label.includes('Medium')), true);
  assert.equal(cancelControls.some(c => c.label.includes('Low')), false);
  cancelControls.find(c => c.label.includes('Sonnet 4.6')).press();
  cancelControls.find(c => c.label.includes('Medium')).press();
  assert.deepEqual(cancelPicks, [['model', 'claude-sonnet-4-6'], ['thought_level', 'medium']]);

  // ModeMenuCard: idleOnly + running locks other modes and shows betweenTurns, but lets active value cancel pending.
  const modePicks = [];
  const lockedMode = Object.assign(new ModeMenuCard.struct(), {
    option: {
      id: 'mode',
      category: 'mode',
      name: 'Permission mode',
      type: 'select',
      value: 'default',
      idleOnly: true,
      pending: { value: 'auto', wait: 'background' },
      choices: [
        { value: 'default', name: 'Ask' },
        { value: 'auto', name: 'Auto' },
        { value: 'plan', name: 'Plan' },
      ],
    },
    locked: true,
    lockedNote: sessionStrings('en').betweenTurns,
    lang: 'en',
    palette,
    onPick: value => modePicks.push(value),
  });
  assert.match(textOn(lockedMode), /Can change between turns/);
  const modeControls = controls(lockedMode);
  assert.equal(modeControls.some(c => c.label.includes('Ask')), true);
  assert.equal(modeControls.some(c => c.label.includes('Plan')), false);
  modeControls.find(c => c.label.includes('Ask')).press();
  assert.deepEqual(modePicks, ['default']);
});

test('ComposerMenuLayer forwards running and betweenTurns to ModelMenuCard and ModeMenuCard while keeping New Session unlocked', () => {
  const { YuyuSegmented, MenuRule } = load('components/ComposerParts.ets', {
    ...kit,
    scaledFont: size => size,
  });
  const ModelMenuCard = loadModelMenuCard();
  const ModeMenuCard = loadModeMenuCard();
  const { ComposerMenuLayer } = load('components/NewSessionComposer.ets', {
    ...kit,
    scaledFont: size => size,
    sessionStrings,
    providersThemesStrings: () => ({
      providersOfficialGroup: 'Official',
      providersNoModelSourcesTitle: 'No model sources',
      providersNoModelSourcesDesc: 'Enable one',
      providersStatusNotRunning: 'Not running',
      providersStatusAuthError: 'Auth error',
      providersSwitchNextTurn: 'Next turn',
      providersSwitchHandoff: 'Handoff',
    }),
    modelMenuNoModelsText: modelMenuText.modelMenuNoModelsText,
    modelMenuOfflineText: modelMenuText.modelMenuOfflineText,
    modelMenuSignedOutText: modelMenuText.modelMenuSignedOutText,
    modelRefreshFailedText: () => 'Refresh failed',
    ModelMenuCard,
    ModeMenuCard,
    YuyuSegmented,
    MenuRule,
    BackStep: () => null,
  });
  const palette = {
    ink: '#000', ink2: '#333', ink3: '#666', faint: '#999', control: '#06e',
    selected: '#eef', raised: '#fff', subtle: '#f5f5f5', lineSubtle: '#eee',
    warning: '#c60', danger: '#c00', dangerStrong: '#c00', iconInk: '#333',
    switchOn: '#06e', violet: '#70f', hover: '#f0f0f0', line: '#ddd',
  };
  const strings = {
    language: 'zh-CN',
    nsPermissionMode: '权限模式',
    nsModel: '模型',
    nsSpeed: '速度',
    nsQuality: '质量',
    nsCost: '成本',
    nsMoreModels: '更多模型',
    nsSearchModels: '搜索模型',
    nsNoModelsMatch: '无匹配',
    nsSwitchAgent: '切换智能体',
    nsAgentsOn: '{host}',
    nsVaries: '不定',
    nsFrom: '来自 {agent}',
    storageClear: '清除',
  };
  const config = [
    makeModelOption('claude-sonnet-4-6', undefined, { idleOnly: true }),
    {
      id: 'mode',
      category: 'mode',
      name: 'Permission mode',
      type: 'select',
      value: 'default',
      idleOnly: true,
      choices: [
        { value: 'default', name: 'Ask' },
        { value: 'auto', name: 'Auto' },
      ],
    },
  ];

  // Running session: both model menu and mode menu lock idleOnly options and display betweenTurns.
  const runningModelLayer = Object.assign(new ComposerMenuLayer.struct(), {
    card: 'model',
    geometry: { controlsY: 400, trayItemY: 420, composerY: 460 },
    palette,
    strings,
    agents: [{ id: 'cline', name: 'Cline', harnessId: 'cline' }],
    agentId: 'cline',
    config,
    running: true,
  });
  assert.match(textOn(runningModelLayer), /在两轮之间才能改/);

  const runningModeLayer = Object.assign(new ComposerMenuLayer.struct(), {
    card: 'mode',
    geometry: { controlsY: 400, trayItemY: 420, composerY: 460 },
    palette,
    strings,
    agents: [{ id: 'cline', name: 'Cline', harnessId: 'cline' }],
    agentId: 'cline',
    config,
    running: true,
  });
  assert.match(textOn(runningModeLayer), /在两轮之间才能改/);

  // New Session (running omitted -> defaults to false): neither card locks or shows betweenTurns.
  const newSessionLayer = Object.assign(new ComposerMenuLayer.struct(), {
    card: 'model',
    geometry: { controlsY: 400, trayItemY: 420, composerY: 460 },
    palette,
    strings,
    agents: [{ id: 'cline', name: 'Cline', harnessId: 'cline' }],
    agentId: 'cline',
    config,
  });
  assert.doesNotMatch(textOn(newSessionLayer), /在两轮之间才能改/);
});
