import assert from 'node:assert/strict';
import test from 'node:test';

import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { controls, load, mountedComponent, mountedComponents, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { DEMO_LINUX_HOST_ID, DEMO_MAC_HOST_ID } from '../main/ets/state/DemoHostResponder.ts';
import * as protocol from '../main/ets/state/RoutineProtocol.ts';
import * as need from '../main/ets/yuyu/parity/YuyuNeedModel.ts';
import * as needText from '../main/ets/yuyu/parity/YuyuNeedText.ts';
import * as cards from '../main/ets/yuyu/parity/YuyuRoutineCards.ts';
import * as model from '../main/ets/yuyu/parity/YuyuRoutineCardsModel.ts';
import * as routines from '../main/ets/yuyu/parity/YuyuRoutinesModel.ts';
import * as routinesText from '../main/ets/yuyu/parity/YuyuRoutinesText.ts';
import * as words from '../main/ets/yuyu/YuyuRoutineText.ts';
import { partsWords } from '../main/ets/yuyu/YuyuParityText.ts';
import * as results from '../../../yuyu_kit/src/main/ets/model/RoutineResults.ts';
import * as zone from '../../../yuyu_kit/src/main/ets/model/RoutineZone.ts';
import { openApp } from './app-store.mjs';

const tick = () => new Promise(resolve => setImmediate(resolve));

function loadParityScope() {
  const scope = {
    DEMO_MAC_HOST_ID,
    DEMO_LINUX_HOST_ID,
    ...kit,
    ...need,
    ...needText,
    ...zone,
    ...protocol,
    ...model,
    ...cards,
    ...routines,
    ...routinesText,
    ...results,
    ...words,
    partsWords,
    securityLock: { lockCount: 0 },
    backSteps: { close() {}, open() { return 1; } },
    emptyInstanceSnapshot: () => ({ activeInstance: {} }),
    BuildProfile: { DEBUG: true },
    AppStorage: { get: () => '' },
    youProfile: () => ({}),
    $r: name => name,
    ...load('theme/Metrics.ets', { LengthMetrics: { vp: n => n } }),
    i18n: { System: { is24HourClock: () => true }, getTimeZone: () => ({ getOffset: () => 0 }) },
    accountSession: { sessionGeneration: 1 },
    accountScopeKey: () => 'owner',
    scaledFont: n => n,
    systemScaleStepIndex: () => 2,
    MONO_FONT_FAMILY: 'mono',
  };
  scope.PopEntry = load('components/PopMenu.ets', scope).PopEntry;
  for (const rel of [
    'theme/AnswerColors',
    'theme/PullColors',
    'theme/Strings',
    'theme/RoutineStrings',
    'theme/Palette',
    'components/ComposerParts',
    'components/RoutineForm',
    'theme/OverviewStrings',
    'theme/ProjectStrings',
    'theme/RequestStrings',
    'theme/SessionStrings',
    'theme/BotStrings',
    'components/RequestCopy',
    'components/OverviewReviewTypes',
    'yuyu/parity/YuyuNeedActions',
    'yuyu/parity/YuyuRoutineActions',
    'yuyu/parity/YuyuRoutineCardParts',
    'yuyu/parity/YuyuRoutineTimeSheet',
    'yuyu/parity/YuyuRoutineLevelSheet',
    'yuyu/parity/YuyuRoutineSettings',
    'yuyu/parity/YuyuRoutineResults',
    'yuyu/parity/YuyuBotRoutinesPage',
    'yuyu/parity/YuyuRoutineCardsPage',
    'yuyu/parity/YuyuRoutineCardPage',
  ]) {
    Object.assign(scope, load(rel + '.ets', scope));
  }
  return scope;
}

function rawRoutine(extra = {}) {
  return {
    id: 'rt-1',
    name: 'Once task',
    prompt: 'Check',
    agentId: 'codex',
    options: [],
    trigger: { kind: 'schedule', schedule: { kind: 'once', at: '2026-12-27T09:00' } },
    scope: { level: 'read', web: false },
    timeLimitMinutes: 60,
    enabled: true,
    createdAt: 1,
    updatedAt: 2,
    checkedThrough: 2,
    state: 'on',
    unseen: { ended: 0, failed: 0 },
    sessions: 0,
    ...extra,
  };
}

test('parseRoutine and routineOwedWait handle all four wait reasons, malformed shapes, and disabled tasks', () => {
  for (const reason of ['plan_limit', 'overlap', 'bot_slots', 'bot_daily']) {
    const parsed = protocol.parseRoutine(rawRoutine({ waiting: { for: reason, at: 100 } }), 'h1');
    assert.equal(parsed.waiting, reason);
    assert.equal(kit.routineOwedWait(parsed), reason);
  }

  for (const bad of [
    undefined,
    null,
    'overlap',
    42,
    true,
    [],
    {},
    { for: 3, at: 1 },
    { for: 'something_new', at: 1 },
  ]) {
    const parsed = protocol.parseRoutine(rawRoutine({ state: 'paused', waiting: bad }), 'h1');
    assert.ok(parsed);
    assert.equal(parsed.waiting, undefined);
    assert.equal(kit.routineOwedWait(parsed), undefined);
    assert.equal(parsed.state, 'paused');
  }

  const disabled = protocol.parseRoutine(
    rawRoutine({ enabled: false, state: 'off', waiting: { for: 'overlap', at: 100 } }),
    'h1',
  );
  assert.equal(disabled.waiting, 'overlap');
  assert.equal(kit.routineOwedWait(disabled), undefined);
});

test('routine list puts running overlap first, idle owed in today with per-reason labels, and disabled in off', t => {
  const scope = loadParityScope();
  const base = rawRoutine({ hostId: 'h1' });
  const runningOverlap = {
    ...base,
    id: 'run-ov',
    name: 'A running',
    waiting: 'overlap',
    activeRun: {
      id: 'run-1', routineId: 'run-ov', trigger: 'schedule', count: 1,
      status: 'running', startedAt: 1000, workingMs: 0, changedFiles: [], seen: false,
    },
  };
  const idlePlan = { ...base, id: 'idle-pl', name: 'B limit', state: 'paused', waiting: 'plan_limit' };
  const idleOverlap = { ...base, id: 'idle-ov', name: 'C overlap', state: 'on', waiting: 'overlap' };
  const idleBotSlots = { ...base, id: 'idle-bs', name: 'D slots', state: 'on', waiting: 'bot_slots' };
  const idleBotDaily = { ...base, id: 'idle-bd', name: 'E daily', state: 'on', waiting: 'bot_daily' };
  const disabledOwed = { ...base, id: 'off-ov', name: 'F off', enabled: false, state: 'off', waiting: 'overlap' };

  const list = [idleBotDaily, disabledOwed, idleOverlap, idlePlan, idleBotSlots, runningOverlap];
  const view = {
    filters: [{ id: 'h1', online: true }],
    rows: list.map(routine => ({ key: '2:h1' + routine.id, host: { id: 'h1', online: true }, routine })),
  };
  const sources = view.rows.map(card => model.routineSource(card, [], [], false));
  const planned = model.routineCardList(view, sources, 2000);
  const today = planned.entries.filter(entry => entry.section === 'today');
  assert.deepEqual(today.map(entry => entry.row.id), ['run-ov', 'idle-pl', 'idle-ov', 'idle-bs', 'idle-bd']);
  assert.equal(today[0].row.line, 'doing');
  assert.equal(today[0].row.side, 'working');
  for (let i = 1; i < today.length; i++) {
    assert.equal(today[i].row.line, 'owed');
    assert.equal(today[i].row.side, 'once');
  }
  const off = planned.entries.filter(entry => entry.section === 'off');
  assert.deepEqual(off.map(entry => entry.row.id), ['off-ov']);

  for (const [language, want] of [
    ['en', ['Waiting for plan usage to reset', 'Waiting for last run', 'Waiting for its Bot', 'Waiting for the Bot’s daily limit to reset']],
    ['zh-CN', ['等待套餐额度', '等待上次运行结束', '等待 Bot 名额', '等待 Bot 每日额度重置']],
  ]) {
    const store = {
      hosts: [{ id: 'h1', name: 'Studio' }],
      unreadableHostIds: [],
      routines: [idlePlan, idleOverlap, idleBotSlots, idleBotDaily],
      routinesLoadedByHost: { h1: true },
      routinesErrorByHost: {},
      routineRunsFor: () => [],
      readingPendingAsks: () => false,
      pendingAsksBySession: {},
      overviewResolvedRecords: [],
      findRoutineSession() {},
      workflowSuggestionsFor: () => [],
      agentDisplayName: () => 'Codex',
      isHostConnected: () => true,
      globalNeedItems: () => [],
      botById: () => undefined,
      botAvatarUrl: () => '',
    };
    const page = open(scope.RoutineChecklist, { store, palette: scope.LIGHT_PALETTE, language });
    t.after(() => page.aboutToDisappear());
    const text = textOn(page);
    for (const label of want) assert.ok(text.includes(label), `${language} list missing ${label}`);
  }
});

test('detail next card and Bot routines page show waiting title, notice, and warning tint', async t => {
  const scope = loadParityScope();
  // The page shows the computer's own time zone, which is UTC here.
  const now = Date.UTC(2026, 11, 27, 8, 0);
  const reset = Date.UTC(2026, 11, 27, 10, 30);

  for (const [lang, cases] of [
    ['en', [
      {
        row: { state: 'paused', waiting: 'plan_limit', pause: { agentId: 'codex', window: 'five_hour', usedPercent: 92 } },
        title: 'Waiting for limit',
        sub: '92% used, runs once when it resets',
      },
      {
        row: { state: 'paused', waiting: 'plan_limit', pause: { agentId: 'codex', window: 'five_hour', resetsAt: reset } },
        title: 'Waiting for limit',
        sub: 'Runs once after 10:30.',
      },
      {
        row: { state: 'paused', waiting: 'plan_limit' },
        title: 'Waiting for limit',
        sub: 'Runs once when the plan has room again.',
      },
      {
        row: {
          state: 'on', waiting: 'overlap',
          activeRun: { id: 'a', routineId: 'rt-1', trigger: 'schedule', count: 1, status: 'running', startedAt: now - 1000, workingMs: 0, changedFiles: [], seen: false },
        },
        title: 'Waiting for last run',
        sub: 'Runs once when the run before it ends.',
      },
      {
        row: { state: 'on', waiting: 'bot_slots' },
        title: 'Waiting for its Bot',
        sub: 'Runs once when its Bot has a free slot.',
      },
      {
        row: { state: 'on', waiting: 'bot_daily' },
        title: 'Waiting for the Bot’s daily limit to reset',
        sub: "Runs once when its Bot's daily limit starts over.",
      },
    ]],
    ['zh-CN', [
      {
        row: { state: 'paused', waiting: 'plan_limit', pause: { agentId: 'codex', window: 'five_hour', usedPercent: 92 } },
        title: '等待套餐额度',
        sub: '额度用了 92%，恢复后补跑一次',
      },
      {
        row: { state: 'paused', waiting: 'plan_limit', pause: { agentId: 'codex', window: 'five_hour', resetsAt: reset } },
        title: '等待套餐额度',
        sub: '10:30 额度恢复后补跑一次。',
      },
      {
        row: { state: 'paused', waiting: 'plan_limit' },
        title: '等待套餐额度',
        sub: '额度恢复后补跑一次。',
      },
      {
        row: { state: 'on', waiting: 'overlap' },
        title: '等待上次运行结束',
        sub: '上次运行结束后补跑一次。',
      },
      {
        row: { state: 'on', waiting: 'bot_slots' },
        title: '等待 Bot 名额',
        sub: '它的 Bot 有空闲名额后补跑一次。',
      },
      {
        row: { state: 'on', waiting: 'bot_daily' },
        title: '等待 Bot 每日额度重置',
        sub: '它的 Bot 每日上限重新计算后补跑一次。',
      },
    ]],
  ]) {
    for (const c of cases) {
      const { store } = openApp(new Map());
      store.refreshPendingAsks = () => {};
      store.refreshArtifacts = async () => {};
      store.requestHost = async () => ({ runs: [] });
      const row = { ...rawRoutine({ hostId: 'h1', hostTimeZone: 'UTC', nextRunAt: undefined }), ...c.row };
      store.routines = [row];
      const page = open(scope.YuyuRoutineCardPage, {
        store,
        hostId: 'h1',
        routineId: row.id,
        palette: scope.LIGHT_PALETTE,
        lang,
        now,
        getUIContext: () => ({}),
      });
      t.after(() => { if (page.unsubEvents) page.aboutToDisappear(); });
      assert.equal(page.title(), c.title, `${lang}: ${c.title}`);
      assert.equal(page.subtitle(), c.sub, `${lang}: ${c.sub}`);
      assert.equal(page.next(), 0, `${lang}: owed should not show Next`);
    }
  }

  for (const [language, wantText] of [
    ['en', 'once · Waiting for its Bot'],
    ['zh-CN', '只一次 · 等待 Bot 名额'],
  ]) {
    const { store } = openApp(new Map());
    store.bots = [{ id: 'bot-1', hostId: 'h1', name: 'Helper', agentId: 'codex', avatar: { kind: 'builtin', preset: 'fox' }, updatedAt: 1 }];
    store.routinesLoadedByHost = { h1: true };
    store.routines = [rawRoutine({ hostId: 'h1', botId: 'bot-1', state: 'on', waiting: 'bot_slots' })];
    const page = open(scope.YuyuBotRoutinesPage, {
      store,
      hostId: 'h1',
      botId: 'bot-1',
      palette: scope.LIGHT_PALETTE,
      language,
      previewOnly: true,
    });
    t.after(() => page.aboutToDisappear());
    const text = textOn(page);
    assert.ok(text.includes(wantText), `${language} BotRoutinesPage missing ${wantText} in ${text}`);
    const line = mountedComponent(page, scope.RoutineCardLine);
    assert.equal(line.warning, true);
  }
});

test('AppStore.recordRoutineRunLocal preserves every optional field across run start and end', () => {
  const { store } = openApp(new Map());
  const full = {
    id: 'full-rt',
    hostId: 'h1',
    hostTimeZone: 'Asia/Shanghai',
    unknownScope: false,
    name: 'Full Routine',
    prompt: 'Do all checks',
    agentId: 'codex',
    projectPath: '/srv/app',
    readRoots: ['/srv/docs', '/srv/extra'],
    botId: 'bot-1',
    inheritBotAgent: false,
    botFullAccess: true,
    permissionMode: 'auto',
    allowSubsessions: true,
    reportPolicy: 'on_error',
    options: [{ id: 'model', value: 'gpt-6.3-mini' }, { id: 'web_search', value: true }],
    trigger: { kind: 'schedule', schedule: { kind: 'once', at: '2026-12-27T09:00', timeZone: 'Asia/Shanghai' } },
    scope: { level: 'commands', web: true },
    timeLimitMinutes: 45,
    keptRunSessions: 25,
    keepAllRunSessions: false,
    startedOutside: true,
    hold: { outside: true, level: 'write' },
    enabled: true,
    createdAt: 100,
    updatedAt: 200,
    checkedThrough: 300,
    state: 'paused',
    nextRunAt: 400,
    pause: { agentId: 'codex', window: 'five_hour', usedPercent: 91, resetsAt: 500 },
    pausePercent: 90,
    waiting: 'overlap',
    unseen: { failed: 1, ended: 2 },
    sessions: 7,
  };
  store.routines = [full];

  const started = {
    id: 'run-1',
    routineId: 'full-rt',
    trigger: 'schedule',
    count: 1,
    status: 'running',
    startedAt: 1000,
    workingMs: 0,
    changedFiles: [],
    seen: false,
  };
  store.recordRoutineRunLocal('h1', started);
  const afterStart = store.routineFor('h1', 'full-rt');
  assert.deepEqual(afterStart, { ...full, activeRun: started, lastRun: undefined });

  const ended = { ...started, status: 'succeeded', endedAt: 2000, workingMs: 1000 };
  store.recordRoutineRunLocal('h1', ended);
  const afterEnd = store.routineFor('h1', 'full-rt');
  assert.deepEqual(afterEnd, { ...full, activeRun: undefined, lastRun: ended });
});

test('routine settings show 2 rows when following Bot and 3 rows when customized, editing effective options', async t => {
  const scope = loadParityScope();
  const codexOpts = {
    agentId: 'codex',
    config: [
      {
        id: 'model',
        name: 'Model',
        category: 'model',
        type: 'select',
        value: 'gpt-6.3',
        choices: [
          { value: 'gpt-6.3', name: 'GPT-6.3' },
          { value: 'gpt-6.3-mini', name: 'GPT-6.3 Mini' },
        ],
      },
      {
        id: 'reasoning_effort',
        name: 'Effort',
        category: 'thought_level',
        type: 'select',
        value: 'medium',
        choices: [
          { value: 'low', name: 'Low' },
          { value: 'medium', name: 'Medium' },
          { value: 'high', name: 'High' },
        ],
      },
    ],
    levels: {
      'gpt-6.3-mini': {
        id: 'reasoning_effort',
        name: 'Effort',
        category: 'thought_level',
        type: 'select',
        value: 'low',
        choices: [
          { value: 'low', name: 'Low' },
          { value: 'medium', name: 'Medium' },
        ],
      },
    },
  };
  const bot = {
    id: 'bot-1',
    hostId: 'h1',
    name: 'Helper',
    agentId: 'codex',
    model: 'gpt-6.3',
    effort: 'high',
    avatar: { kind: 'builtin', preset: 'fox' },
    updatedAt: 1,
  };

  async function mountSettings(rowOverrides, { withBot = true } = {}) {
    const { store } = openApp(new Map());
    store.refreshPendingAsks = () => {};
    store.refreshArtifacts = async () => {};
    store.showToast = () => {};
    store.requestHost = async () => ({ runs: [] });
    store.bots = withBot ? [bot] : [];
    store.hostAgentsByHost = {
      h1: [
        { id: 'codex', name: 'Codex', available: true },
        { id: 'claude-code', name: 'Claude Code', available: true },
      ],
    };
    store.agentOptionsByHost = { h1: [codexOpts] };
    const writes = [];
    const openedBots = [];
    let row = {
      ...rawRoutine({ hostId: 'h1', botId: 'bot-1', agentId: 'codex', hostTimeZone: 'UTC' }),
      ...rowOverrides,
    };
    store.clients.get('h1').call = async ({ method, params }) => {
      if (method === 'routines.list') return { fullRoutines: [row] };
      assert.equal(method, 'routines.update');
      writes.push(params.changes);
      row = { ...row, ...params.changes, updatedAt: row.updatedAt + 1 };
      return { routineChanged: row };
    };
    store.routines = [row];
    const page = open(scope.YuyuRoutineCardPage, {
      store,
      hostId: 'h1',
      routineId: row.id,
      palette: scope.LIGHT_PALETTE,
      lang: 'en',
      onOpenBot: (hostId, botId) => openedBots.push([hostId, botId]),
      getUIContext: () => ({}),
    });
    t.after(() => { if (page.unsubEvents) page.aboutToDisappear(); });
    page.settings = true;
    textOn(page);
    return { page, store, writes, openedBots, settings: mountedComponent(page, scope.YuyuRoutineSettings) };
  }

  // 1. Following Bot: two rows (Bot + Model), clicking Model opens Bot page.
  {
    const { page, openedBots, writes, settings } = await mountSettings({ inheritBotAgent: true, options: [] });
    const rendered = textOn(settings);
    assert.ok(rendered.includes('Bot'));
    assert.ok(!rendered.includes('Agent'));
    assert.ok(rendered.includes('GPT-6.3 · High'));
    settings.edit('model');
    assert.deepEqual(openedBots, [['h1', 'bot-1']]);
    assert.equal(page.editor, '');
    assert.deepEqual(writes, []);
  }

  // 2. Bot not loaded yet: keep existing two rows, clicking Model opens Bot page.
  {
    const { page, openedBots, settings } = await mountSettings(
      { options: [{ id: 'model', value: 'gpt-6.3-mini' }] },
      { withBot: false },
    );
    const rendered = textOn(settings);
    assert.ok(rendered.includes('Bot'));
    assert.ok(!rendered.includes('Agent'));
    settings.edit('model');
    assert.deepEqual(openedBots, [['h1', 'bot-1']]);
    assert.equal(page.editor, '');
  }

  // 3. Customized effort on Bot's agent: three rows (Bot + Agent + Model), Agent uses own icon,
  //    Model shows Bot-filled model + own effort and edits the full options payload without inheritBotAgent.
  {
    const { page, openedBots, writes, settings } = await mountSettings({
      options: [
        { id: 'web_search', value: true },
        { id: 'reasoning_effort', value: 'low' },
      ],
    });
    const rendered = textOn(settings);
    assert.ok(rendered.includes('Bot'));
    assert.ok(rendered.includes('Agent'));
    assert.ok(rendered.includes('Codex'));
    assert.ok(rendered.includes('GPT-6.3 · Low'));

    const avatars = mountedComponents(settings, scope.RoutineCardAvatar);
    assert.equal(avatars.length, 2);
    assert.equal(avatars[0].botId, 'bot-1');
    assert.equal(avatars[1].botId, '');

    settings.edit('bot');
    assert.deepEqual(openedBots, [['h1', 'bot-1']]);

    settings.edit('model');
    assert.equal(page.editor, 'model');
    textOn(page);
    const where = mountedComponent(page, scope.RoutineWhereRows);
    assert.deepEqual(
      Object.fromEntries(where.options.map(o => [o.id, o.value])),
      { web_search: true, reasoning_effort: 'low', model: 'gpt-6.3' },
    );

    // Edit model via RoutineWhereRows -> sends only { options } keeping web_search and compatible effort.
    controls(where).find(c => c.label.includes('GPT-6.3 Mini')).press();
    await tick();
    assert.equal(writes.length, 1);
    assert.deepEqual(Object.keys(writes[0]), ['options']);
    assert.deepEqual(
      Object.fromEntries(writes[0].options.map(o => [o.id, o.value])),
      { web_search: true, reasoning_effort: 'low', model: 'gpt-6.3-mini' },
    );
    assert.equal(page.editor, '');

    // Edit agent -> sends { agentId, options } without inheritBotAgent.
    textOn(page);
    mountedComponent(page, scope.YuyuRoutineSettings).edit('agent');
    assert.equal(page.editor, 'agent');
    textOn(page);
    const whereAgent = mountedComponent(page, scope.RoutineWhereRows);
    controls(whereAgent).find(c => c.label === 'Claude Code').press();
    await tick();
    assert.equal(writes.length, 2);
    assert.deepEqual(writes[1], { agentId: 'claude-code', options: [] });
  }

  // 4. Own model matching Bot's model inherits Bot effort; switching to a model without that effort drops it.
  {
    const { page, writes, settings } = await mountSettings({
      options: [
        { id: 'web_search', value: true },
        { id: 'model', value: 'gpt-6.3' },
      ],
    });
    assert.ok(textOn(settings).includes('GPT-6.3 · High'));
    settings.edit('model');
    textOn(page);
    const where = mountedComponent(page, scope.RoutineWhereRows);
    assert.deepEqual(
      Object.fromEntries(where.options.map(o => [o.id, o.value])),
      { web_search: true, model: 'gpt-6.3', reasoning_effort: 'high' },
    );
    controls(where).find(c => c.label.includes('GPT-6.3 Mini')).press();
    await tick();
    assert.equal(writes.length, 1);
    assert.deepEqual(Object.keys(writes[0]), ['options']);
    assert.deepEqual(
      Object.fromEntries(writes[0].options.map(o => [o.id, o.value])),
      { web_search: true, model: 'gpt-6.3-mini' },
    );
  }
});
