import { yuyuUiCopy } from '../main/ets/yuyu/YuyuUiCopy.ts';
import { botActionFailedLead } from '../main/ets/state/BotActionFeedback.ts';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { all, controls, load, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import * as accessText from '../main/ets/yuyu/YuyuNewBotText.ts';
import { DEMO_MAC_HOST_ID, DemoHostResponder } from '../main/ets/state/DemoHostResponder.ts';
import { parseBotView } from '../main/ets/state/BotProtocol.ts';
import { LiveSessions } from '../main/ets/state/LiveSessions.ts';
import { isSessionPending, pendingAskReadKey } from '../main/ets/state/RequestStore.ts';
import {
  cancelModeSwitchText,
  modePendingBannerText,
  modePendingShortHintText,
} from '../main/ets/yuyu/YuyuSessionText.ts';
import { openApp } from './app-store.mjs';

const { cancelPendingConfigValue, modeMenuPickAction } = kit;

test('demo permission modes follow the language of the composer and menu', () => {
  const host = new DemoHostResponder(DEMO_MAC_HOST_ID);
  const wire = new LiveSessions(DEMO_MAC_HOST_ID, 'Mac');
  const reply = wire.receive(host.handle(JSON.stringify(wire.listAgentOptions())));
  const agent = reply.agentStartOptions.find(row => row.agentId === 'claude-code');
  const option = agent.config.find(item => item.category === 'mode');
  const active = kit.activeChoice(option);
  const { ModeMenuCard } = load('components/ModeMenuCard.ets', { ...kit, scaledFont: n => n });
  const menu = Object.assign(new ModeMenuCard.struct(), { option, lang: 'zh-CN', palette: {} });
  assert.equal(kit.wordedText(active.nameMessage, active.name, menu.lang), '接受编辑');
  assert.match(textOn(menu), /编辑前询问.*接受编辑.*仅计划/);
  menu.lang = 'en';
  assert.match(textOn(menu), /Ask before edits.*Accept edits.*Plan only/);
});

function wireModeOption(value = 'default', pending = undefined) {
  const option = {
    id: 'mode',
    name: 'Permission mode',
    category: 'mode',
    type: 'select',
    value,
    choices: [
      {
        value: 'default',
        name: 'Ask',
        nameTemplate: { key: 'mode.ask', params: {} },
      },
      { value: 'auto', name: 'Auto' },
      { value: 'dangerously-skip-permissions', name: 'Full access' },
    ],
  };
  if (pending !== undefined) option.pending = pending;
  return option;
}

function kimiModes() {
  const option = wireModeOption();
  option.choices[2] = { value: 'yolo', name: 'YOLO' };
  return option;
}

test('Kimi keeps host names and marks both auto and yolo as Full access', () => {
  const { ModeMenuCard, modeIconOf } = load('components/ModeMenuCard.ets', { ...kit, scaledFont: n => n });
  const menu = Object.assign(new ModeMenuCard.struct(), { option: kimiModes(), botAgentId: 'kimi~work', palette: {} });
  assert.deepEqual(menu.full().map(choice => choice.value), ['auto', 'yolo']);
  menu.option.choices[1].name = 'Native Auto';
  assert.match(textOn(menu), /Native Auto.*YOLO/);
  assert.equal(modeIconOf('auto', 'Auto', 'kimi'), 'alert');
  assert.equal(modeIconOf('yolo', 'YOLO', 'kimi~work'), 'alert');
  assert.equal(kit.shortPermissionModeLabel('auto', 'Auto', 'en', 'Native Auto', 'kimi'), 'Native Auto');
  assert.equal(kit.shortPermissionModeLabel('yolo', 'YOLO', 'zh-CN', 'YOLO', 'kimi~work'), '完全权限');
  menu.botAgentId = 'zcode';
  assert.deepEqual(menu.full().map(choice => choice.value), ['yolo']);
});

test('Kimi Bot ceilings and work badges use the agent that owns the mode', () => {
  const mode = kimiModes();
  for (const value of ['auto', 'yolo']) {
    mode.value = value;
    assert.equal(kit.isBotPermissionModeAllowed('kimi~work', value, 'commands'), false);
    assert.equal(kit.isBotPermissionModeAllowed('kimi~work', value, 'full'), true);
    assert.equal(kit.isBotPermissionModeAllowed('zcode', value, 'commands'), value === 'auto');
    assert.equal(kit.resolveBotWorkExecutionLevel('kimi', undefined, [mode]), 'full');
    assert.equal(kit.resolveBotWorkExecutionLevel('kimi~work', { level: 'full' }, [mode]), 'full');
    assert.equal(kit.resolveBotWorkExecutionLevel('kimi', { level: 'write' }, [mode]), 'write');
  }
});

test('Kimi keeps the host default for every Bot ceiling', () => {
  const { choices } = kimiModes();
  for (const level of ['read', 'write', 'commands', 'full']) {
    assert.equal(kit.BotPermissionMode.defaultMode(choices, level, 'kimi~work'), undefined);
  }
  assert.equal(kit.BotPermissionMode.defaultMode(choices, 'commands', 'claude-code'), 'default');
  assert.equal(kit.BotPermissionMode.defaultMode(choices, 'commands', 'antigravity'), 'auto');
});

test('a capped Kimi Bot draft keeps auto until the user picks another mode', async () => {
  const page = modePage('BotChatPage', gate(), {
    store: { prepareDraftSend: () => true, draftIsUnsure: () => false },
    liveBot: () => ({ agentId: 'kimi~work' }), canSendFirst: () => true, chatCeiling: () => 'commands',
    firstDraftId: 'draft', firstDraftCurrent: () => true, pickedMode: 'auto', shownChat: 'h1/bot/main',
    rawSessionId: () => '', effectiveChatId: () => 'main', modeFooterNote: () => 'Capped',
  });
  await page.sendFirstMessage('test');
  assert.equal(page.sendError, 'Capped');
  assert.equal(page.pickedMode, 'auto');
});

test('changes to Kimi auto and yolo prompt for Full access and keep their wire values', async () => {
  const lock = gate();
  const { store, calls } = openApp(new Map(), { securityLock: lock });
  const id = 'h1/s';
  store.sessions = [{ id, hostId: 'h1', agentId: 'kimi~work', status: 'ready' }];
  store.activeSessionId = id;
  store.readySession = id;
  store.installThread(id, {
    sessionId: id, entries: [], queuedMessages: [], status: 'ready', config: [kimiModes()],
  });
  await store.setConfig(id, 'mode', 'auto');
  assert.equal(lock.prompts, 1);
  assert.equal(calls.length, 0);
  await store.setConfig(id, 'mode', 'yolo');
  assert.equal(lock.prompts, 2);
  assert.equal(calls.length, 0);
  lock.verified = true;
  await store.setConfig(id, 'mode', 'yolo');
  await store.setConfig(id, 'mode', 'auto');
  assert.equal(lock.prompts, 4);
  assert.deepEqual(calls.map(call => call.params.value), ['yolo', 'auto']);
  assert.equal(kit.picksFullAccess(kimiModes(), 'auto', 'auto', 'kimi'), false);
});

function openSessionWithConfig(live, config) {
  const reqs = live.openSession('s-agy');
  live.receive({ type: 'response', id: reqs[0].id, result: null });
  return live.receive({
    type: 'response',
    id: reqs[1].id,
    result: {
      session: {
        id: 's-agy',
        agentId: 'antigravity',
        projectPath: '/work/demo',
        title: 'AGY Session',
        status: 'running',
        config,
        updatedAt: 1000,
      },
      entries: [],
      seq: 1,
    },
  });
}

test('LiveSessions parses all pending wait states, unknown waits, missing pending, and patch updates', () => {
  for (const wait of ['turn', 'background', 'restarting']) {
    const live = new LiveSessions('h1', 'Mac');
    const opened = openSessionWithConfig(live, [
      wireModeOption('default', { value: 'dangerously-skip-permissions', wait }),
    ]);
    assert.deepEqual(opened.thread.config[0].pending, {
      value: 'dangerously-skip-permissions',
      wait,
    });
  }

  const legacyLive = new LiveSessions('h1', 'Mac');
  const legacyOpened = openSessionWithConfig(legacyLive, [wireModeOption('default')]);
  assert.equal(legacyOpened.thread.config[0].pending, undefined);

  const fallbackLive = new LiveSessions('h1', 'Mac');
  const fallbackOpened = openSessionWithConfig(fallbackLive, [
    wireModeOption('default', { value: 'dangerously-skip-permissions', wait: 'future-wait' }),
    { ...wireModeOption('default', { value: '' }), id: 'mode-bad' },
    { ...wireModeOption('default', null), id: 'mode-null' },
  ]);
  assert.deepEqual(fallbackOpened.thread.config[0].pending, {
    value: 'dangerously-skip-permissions',
    wait: 'turn',
  });
  assert.equal(fallbackOpened.thread.config[1].pending, undefined);
  assert.equal(fallbackOpened.thread.config[2].pending, undefined);

  // Patch progresses background -> restarting -> settled (pending cleared).
  const patchLive = new LiveSessions('h1', 'Mac');
  openSessionWithConfig(patchLive, [
    wireModeOption('default', { value: 'dangerously-skip-permissions', wait: 'background' }),
  ]);
  const restartingUpdate = patchLive.receive({
    type: 'event',
    event: {
      type: 'session.patches',
      batch: {
        sessionId: 's-agy',
        from: 2,
        seq: 2,
        patches: [
          {
            op: 'session.update',
            changes: {
              config: [
                wireModeOption('default', { value: 'dangerously-skip-permissions', wait: 'restarting' }),
              ],
            },
          },
        ],
      },
    },
  });
  assert.deepEqual(restartingUpdate.thread.config[0].pending, {
    value: 'dangerously-skip-permissions',
    wait: 'restarting',
  });

  const settledUpdate = patchLive.receive({
    type: 'event',
    event: {
      type: 'session.patches',
      batch: {
        sessionId: 's-agy',
        from: 3,
        seq: 3,
        patches: [
          {
            op: 'session.update',
            changes: {
              config: [wireModeOption('dangerously-skip-permissions')],
            },
          },
        ],
      },
    },
  });
  assert.equal(settledUpdate.thread.config[0].value, 'dangerously-skip-permissions');
  assert.equal(settledUpdate.thread.config[0].pending, undefined);
});

test('AppStore cancel sends current active mode, deduplicates pending pick, and clears override when pending arrives', async () => {
  const app = openApp();
  const { store } = app;
  const fullId = 'h1/s-agy';
  store.sessions = [{
    id: fullId,
    hostId: 'h1',
    hostName: 'Mac',
    title: 'AGY Session',
    project: 'demo',
    projectPath: '/work/demo',
    agentId: 'antigravity',
    agentName: 'Antigravity',
    status: 'running',
    updatedAt: 1000,
  }];
  store.activeSessionId = fullId;
  store.readySession = fullId;
  store.installThread(fullId, {
    sessionId: fullId,
    entries: [],
    queuedMessages: [],
    status: 'running',
    config: [
      {
        id: 'mode',
        category: 'mode',
        name: 'Permission mode',
        type: 'select',
        value: 'default',
        choices: [
          { value: 'default', name: 'Ask' },
          { value: 'dangerously-skip-permissions', name: 'Full access' },
        ],
      },
    ],
  });

  // Choosing Full access sends the requested value, then host reports pending and clears optimistic override.
  await store.setConfig(fullId, 'mode', 'dangerously-skip-permissions');
  assert.equal(app.calls.length, 1);
  assert.equal(app.calls[0].method, 'sessions.setConfigOption');
  assert.deepEqual(app.calls[0].params, {
    sessionId: 's-agy',
    optionId: 'mode',
    value: 'dangerously-skip-permissions',
  });
  assert.equal(store.activeThread.config[0].value, 'dangerously-skip-permissions');

  store.installThread(fullId, {
    ...store.getThread(fullId),
    config: [
      {
        id: 'mode',
        category: 'mode',
        name: 'Permission mode',
        type: 'select',
        value: 'default',
        choices: [
          { value: 'default', name: 'Ask' },
          { value: 'dangerously-skip-permissions', name: 'Full access' },
        ],
        pending: { value: 'dangerously-skip-permissions', wait: 'background' },
      },
    ],
  });
  assert.equal(store.activeThread.config[0].value, 'default');
  assert.deepEqual(store.activeThread.config[0].pending, {
    value: 'dangerously-skip-permissions',
    wait: 'background',
  });

  // Picking the same already-pending mode does not send another RPC.
  await store.setConfig(fullId, 'mode', 'dangerously-skip-permissions');
  assert.equal(app.calls.length, 1);

  // Cancelling sends the current active value ('default') through sessions.setConfigOption
  // and immediately clears the displayed pending marker while waiting for host confirmation.
  const cancelValue = cancelPendingConfigValue(store.activeThread.config[0]);
  assert.equal(cancelValue, 'default');
  await store.cancelPendingConfig(fullId, 'mode');
  assert.equal(app.calls.length, 2);
  assert.equal(app.calls[1].method, 'sessions.setConfigOption');
  assert.deepEqual(app.calls[1].params, {
    sessionId: 's-agy',
    optionId: 'mode',
    value: 'default',
  });
  assert.equal(store.activeThread.config[0].value, 'default');
  assert.equal(store.activeThread.config[0].pending, undefined);

  // Reverse direction: currently in Full access, pending switch back to Ask -> cancel sends Full access.
  store.installThread(fullId, {
    ...store.getThread(fullId),
    config: [
      {
        id: 'mode',
        category: 'mode',
        name: 'Permission mode',
        type: 'select',
        value: 'dangerously-skip-permissions',
        choices: [
          { value: 'default', name: 'Ask' },
          { value: 'dangerously-skip-permissions', name: 'Full access' },
        ],
        pending: { value: 'default', wait: 'turn' },
      },
    ],
  });
  const cancelFromFull = cancelPendingConfigValue(store.activeThread.config[0]);
  assert.equal(cancelFromFull, 'dangerously-skip-permissions');
  await store.cancelPendingConfig(fullId, 'mode');
  assert.equal(app.calls.length, 3);
  assert.deepEqual(app.calls[2].params, {
    sessionId: 's-agy',
    optionId: 'mode',
    value: 'dangerously-skip-permissions',
  });

  // Host clears pending after cancel settles.
  store.installThread(fullId, {
    ...store.getThread(fullId),
    config: [
      {
        id: 'mode',
        category: 'mode',
        name: 'Permission mode',
        type: 'select',
        value: 'dangerously-skip-permissions',
        choices: [
          { value: 'default', name: 'Ask' },
          { value: 'dangerously-skip-permissions', name: 'Full access' },
        ],
      },
    ],
  });
  assert.equal(store.activeThread.config[0].value, 'dangerously-skip-permissions');
  assert.equal(store.activeThread.config[0].pending, undefined);
});

test('HarmonyOS pending mode copy matches desktop EN and zh-CN composer locales', () => {
  const en = JSON.parse(
    readFileSync(new URL('../../../../../src/shared/locales/en/composer.json', import.meta.url), 'utf8'),
  ).controls;
  const zh = JSON.parse(
    readFileSync(new URL('../../../../../src/shared/locales/zh-CN/composer.json', import.meta.url), 'utf8'),
  ).controls;

  assert.equal(
    modePendingBannerText('en', 'turn', 'Full access'),
    en.modePendingTurn.replace('{{mode}}', 'Full access'),
  );
  assert.equal(
    modePendingBannerText('en', 'background', 'Full access'),
    en.modePendingBackground.replace('{{mode}}', 'Full access'),
  );
  assert.equal(
    modePendingBannerText('en', 'restarting', 'Full access'),
    en.modeSwitching.replace('{{mode}}', 'Full access'),
  );
  assert.equal(modePendingShortHintText('en', 'turn'), en.modePendingTurnShort);
  assert.equal(modePendingShortHintText('en', 'background'), en.modePendingBackgroundShort);
  assert.equal(modePendingShortHintText('en', 'restarting'), en.modeSwitchingShort);
  assert.equal(cancelModeSwitchText('en'), en.cancelModeSwitch);

  assert.equal(
    modePendingBannerText('zh-Hans', 'turn', '完全访问'),
    zh.modePendingTurn.replace('{{mode}}', '完全访问'),
  );
  assert.equal(
    modePendingBannerText('zh-Hans', 'background', '完全访问'),
    zh.modePendingBackground.replace('{{mode}}', '完全访问'),
  );
  assert.equal(
    modePendingBannerText('zh-Hans', 'restarting', '完全访问'),
    zh.modeSwitching.replace('{{mode}}', '完全访问'),
  );
  assert.equal(modePendingShortHintText('zh-Hans', 'turn'), zh.modePendingTurnShort);
  assert.equal(modePendingShortHintText('zh-Hans', 'background'), zh.modePendingBackgroundShort);
  assert.equal(modePendingShortHintText('zh-Hans', 'restarting'), zh.modeSwitchingShort);
  assert.equal(cancelModeSwitchText('zh-Hans'), zh.cancelModeSwitch);
});

test('AppStore cancels to host active mode even after another optimistic pick and clears stale pending in view', async () => {
  const app = openApp();
  const { store } = app;
  const fullId = 'h1/s-agy';
  store.sessions = [{
    id: fullId,
    hostId: 'h1',
    hostName: 'Mac',
    title: 'AGY Session',
    project: 'demo',
    projectPath: '/work/demo',
    agentId: 'antigravity',
    agentName: 'Antigravity',
    status: 'running',
    updatedAt: 1000,
  }];
  store.activeSessionId = fullId;
  store.readySession = fullId;
  store.installThread(fullId, {
    sessionId: fullId,
    entries: [],
    queuedMessages: [],
    status: 'running',
    config: [
      {
        id: 'mode',
        category: 'mode',
        name: 'Permission mode',
        type: 'select',
        value: 'default',
        choices: [
          { value: 'default', name: 'Ask' },
          { value: 'auto', name: 'Auto' },
          { value: 'dangerously-skip-permissions', name: 'Full access' },
        ],
        pending: { value: 'dangerously-skip-permissions', wait: 'background' },
      },
    ],
  });

  // Picking another mode ('auto') before the host answers hides stale pending in activeThread
  // so the banner, menu clock, and chip stay consistent.
  await store.setConfig(fullId, 'mode', 'auto');
  assert.equal(app.calls.length, 1);
  assert.equal(store.activeThread.config[0].value, 'auto');
  assert.equal(store.activeThread.config[0].pending, undefined);

  // Cancelling while the optimistic 'auto' override is still held still sends the host's active mode ('default').
  await store.cancelPendingConfig(fullId, 'mode');
  assert.equal(app.calls.length, 2);
  assert.deepEqual(app.calls[1].params, {
    sessionId: 's-agy',
    optionId: 'mode',
    value: 'default',
  });
});

test('AppStore setConfig while running allows idleOnly only for cancelling a non-restarting pending switch', async () => {
  const app = openApp();
  const { store } = app;
  const fullId = 'h1/s-idle';
  store.sessions = [{
    id: fullId,
    hostId: 'h1',
    hostName: 'Mac',
    title: 'IdleOnly Session',
    project: 'demo',
    projectPath: '/work/demo',
    agentId: 'cline',
    agentName: 'Cline',
    status: 'running',
    updatedAt: 1000,
  }];
  store.activeSessionId = fullId;
  store.readySession = fullId;
  store.installThread(fullId, {
    sessionId: fullId,
    entries: [],
    queuedMessages: [],
    status: 'running',
    config: [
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
          { value: 'dangerously-skip-permissions', name: 'Full access' },
        ],
        pending: { value: 'dangerously-skip-permissions', wait: 'turn' },
      },
    ],
  });

  // Selecting a third mode ('auto') on an idleOnly option while a turn runs must stay blocked.
  await store.setConfig(fullId, 'mode', 'auto');
  assert.equal(app.calls.length, 0);
  assert.equal(store.activeThread.config[0].value, 'default');

  // Re-sending the current active mode ('default') to cancel the pending switch is allowed.
  await store.cancelPendingConfig(fullId, 'mode');
  assert.equal(app.calls.length, 1);
  assert.deepEqual(app.calls[0].params, {
    sessionId: 's-idle',
    optionId: 'mode',
    value: 'default',
  });

  // While restarting, cancelling an idleOnly option is not sent either.
  store.installThread(fullId, {
    ...store.getThread(fullId),
    config: [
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
          { value: 'dangerously-skip-permissions', name: 'Full access' },
        ],
        pending: { value: 'dangerously-skip-permissions', wait: 'restarting' },
      },
    ],
  });
  await store.cancelPendingConfig(fullId, 'mode');
  await store.setConfig(fullId, 'mode', 'default');
  assert.equal(app.calls.length, 1);
});

test('HarmonyOS mode menu dismisses pending choice without sending and ComposerBar cancels via store', () => {
  const option = {
    id: 'mode',
    category: 'mode',
    name: 'Permission mode',
    type: 'select',
    value: 'default',
    choices: [
      { value: 'default', name: 'Ask' },
      { value: 'dangerously-skip-permissions', name: 'Full access' },
    ],
    pending: { value: 'dangerously-skip-permissions', wait: 'background' },
  };
  let picked = [];
  let closed = 0;
  const onMenuPick = (value) => {
    if (modeMenuPickAction(option, value) === 'pick') picked.push(value);
    closed += 1;
  };

  // Tapping the pending row closes the menu without sending anything.
  onMenuPick('dangerously-skip-permissions');
  assert.deepEqual(picked, []);
  assert.equal(closed, 1);

  // Tapping the active row picks it (cancels pending) and closes the menu.
  onMenuPick('default');
  assert.deepEqual(picked, ['default']);
  assert.equal(closed, 2);

  // Verify the HarmonyOS UI wiring uses modeMenuPickAction and AppStore.cancelPendingConfig.
  const menuLayerSrc = readFileSync(
    new URL('../main/ets/components/NewSessionComposer.ets', import.meta.url),
    'utf8',
  );
  assert.match(menuLayerSrc, /modeMenuPickAction\(option,\s*value\)\s*===\s*'pick'/);

  const sessionPageSrc = readFileSync(
    new URL('../main/ets/pages/SessionDetailPage.ets', import.meta.url),
    'utf8',
  );
  assert.match(sessionPageSrc, /cancelPendingConfig\(this\.sessionId,\s*optionId\)/);
});

test('verify before sending Full access and discard a result for a different session', async () => {
  const prompts = [];
  const app = openApp(new Map(), {
    securityLock: {
      mayChooseFullAccess: () => new Promise((resolve) => prompts.push(resolve)),
      confirmRoutineFullAccess: async () => false,
    },
  });
  const { store } = app;
  const id = 'h1/s';
  store.sessions = [{ id, hostId: 'h1', agentId: 'codex', status: 'ready' }];
  store.activeSessionId = id;
  store.readySession = id;
  store.installThread(id, {
    sessionId: id, entries: [], queuedMessages: [], status: 'ready', config: [wireModeOption()],
  });
  const pick = () => store.setConfig(id, 'mode', 'dangerously-skip-permissions');
  const denied = pick();
  assert.equal(app.calls.length, 0);
  assert.equal(prompts.length, 1);
  prompts.shift()(false);
  await denied;
  assert.equal(app.calls.length, 0);
  const stale = pick();
  store.activeSessionId = 'h1/other';
  prompts.shift()(true);
  await stale;
  assert.equal(app.calls.length, 0);
  store.activeSessionId = id;
  const allowed = pick();
  prompts.shift()(true);
  await allowed;
  assert.equal(app.calls.length, 1);
  assert.equal(app.calls[0].method, 'sessions.setConfigOption');
  await store.setConfig(id, 'mode', 'auto');
  assert.equal(prompts.length, 0);
  assert.equal(app.calls.length, 2);
});

test('sensitive approvals verify every Allow, leave Deny alone and stop on cancellation', async () => {
  let verifies = 0;
  let ok = false;
  const app = openApp(new Map(), {
    swarmFullSnapshotOf: () => undefined,
    swarmBadgeSummaryOf: () => undefined,
    swarmMemberInfoOf: () => undefined,
    notificationController: { snapshot: () => ({ prefs: { requireAuthBeforeAllow: true } }) },
    securityLock: { verifySensitiveAction: async () => { verifies++; return ok ? 'success' : 'canceled'; } },
  });
  const { store } = app;
  const id = 'h1/s';
  const permission = { requestId: 'p', options: [
    { optionId: 'one', kind: 'allow_once' }, { optionId: 'two', kind: 'reject_once' },
  ] };
  store.installThread(id, { sessionId: id, status: 'ready', entries: [{ id: 'e', kind: 'permission', permission }] });
  const result = await store.resolvePermissionOutcome(id, 'p', 'one');
  assert.equal(result.status, 'failed');
  assert.equal(app.calls.length, 0);
  store.botWorkRestrictedSessions[id] = true;
  const cancelled = await store.resolvePermission(id, 'p', 'one');
  assert.ok(cancelled.failure?.length > 0);
  assert.notEqual(cancelled.gone, true);
  delete store.botWorkRestrictedSessions[id];
  assert.equal(verifies, 2);
  assert.equal(app.calls.length, 0);
  await store.resolvePermission(id, 'p', 'two');
  assert.equal(verifies, 2);
  ok = true;
  await store.resolvePermission(id, 'p', 'one');
  assert.equal(verifies, 3);
  assert.deepEqual(app.calls.map((call) => call.params.optionId), ['two', 'one']);
  store.botPendingAsks['h1/home'] = {
    requestId: 'work', hostId: 'h1', fullSessionId: 'h1/home',
    botWorkRequest: { workSessionId: 'task' }, permission: { ...permission, requestId: 'work' },
  };
  await store.resolvePermission('h1/task', 'work', 'two');
  assert.equal(verifies, 3);
  assert.equal(app.calls.at(-1).params.optionId, 'two');
});

const full = 'dangerously-skip-permissions';
const folder = { kind: 'folder', hostId: 'h1', path: '/data', level: 'full' };

function gate() {
  const lock = {
    enabled: true, verified: false, prompts: 0,
    async mayChooseFullAccess() {
      if (!this.enabled) return true;
      this.prompts++;
      return this.verified;
    },
    confirmRoutineFullAccess: async () => false,
  };
  return lock;
}

function queuedSettings() {
  const queues = new Map();
  return {
    botWriteGuard: () => () => true,
    async runQueuedBotAction(queue, _key, _lead, _language, send) {
      const previous = queues.get(queue);
      const next = previous ? previous.then(send) : send();
      queues.set(queue, next);
      try {
        await next;
        return true;
      } finally {
        if (queues.get(queue) === next) queues.delete(queue);
      }
    },
  };
}

function modePage(name, lock, props = {}, parts = {}) {
  const deps = {
    ...kit, botActionFailedLead, yuyuUiCopy, ...accessText, securityLock: lock, scaledFont: (size) => size,
    sessionStrings: () => ({}), botV2Strings: () => ({}), grantLevelShort: (level) => level,
    ...parts,
  };
  const Page = load('pages/' + name + '.ets', deps)[name];
  return Object.assign(new Page.struct(), {
    strings: { language: 'en' }, palette: {}, hostId: 'h1', visible: true, botId: 'bot',
    lang: () => 'en', ...props,
  });
}

for (const name of ['NewSessionPage', 'NewSubSessionPage', 'BotChatPage']) {
  test(name + ' only stores an explicit Full access pick after verification', async () => {
    const lock = gate();
    const sent = [];
    const mode = wireModeOption();
    const config = () => [mode];
    const store = {
      setPreparedConfig: async (...args) => {
        sent.push(args);
        return true;
      },
      hostOnline: () => true,
      providersForHost: () => [],
      chosenModelWords: () => [],
      hostAgentsByHost: {}, allAgentsByHost: {}, agentOptionsByHost: {}, botById: () => ({ id: 'bot', agentId: 'codex' }),
      draftImageUnsupported: {}, projectFor: () => undefined,
      hostAccountGuard: (_host, _agent, current) => current,
      needsSessionAccountPick: () => false, hostConnectionGeneration: () => 1, sessionLoginId: (_, id) => 'login-' + id,
      hostRichAgent: (_host, id) => ({ id, account: { id: 'login-' + id } }),
    };
    let pick;
    const page = modePage(name, lock, {
      store, parentId: 'h1/s', preparedId: 'draft', isOutsideGroupCapped: () => false,
      agentId: name === 'NewSubSessionPage' ? () => 'codex' : 'codex',
      hostId: name === 'NewSubSessionPage' ? () => 'h1' : 'h1',
      effectiveConfig: config, currentPreparedConfig: config, config, modeConfig: () => mode,
      isModeChoiceLocked: () => false, keepFirstOptions: () => sent.push(page.pickedMode),
      effectiveAgentId: () => 'codex', children: () => [], parent: () => undefined, host: () => undefined,
      canAttach: () => false, canStart: () => false, effectiveProvider: () => null, activeProviderName: () => '',
      activeProviderModelName: () => '', isOfficialDisabled: () => false, boundProviders: () => [],
    }, { ComposerMenuLayer: (props) => { pick = props.onPick; } });
    if (name === 'NewSubSessionPage') {
      controls(page);
    } else if (name === 'BotChatPage') {
      pick = (_, value) => page.firstModeMenuItems().find((item) => item.key === 'mode-' + value).action();
    } else {
      pick = (id, value) => page.pick(id, value);
    }
    const selected = () => name === 'BotChatPage' ? page.pickedMode : page.picks.get('mode') ?? '';
    const choose = async (value) => { pick('mode', value); await setImmediate(); };
    await choose(full);
    assert.equal(selected(), '');
    assert.deepEqual(sent, []);
    assert.equal(lock.prompts, 1);
    mode.value = full;
    await choose(full);
    await choose('auto');
    assert.equal(lock.prompts, 1);
    assert.equal(selected(), 'auto');
    mode.value = 'auto';
    lock.enabled = false;
    await choose(full);
    assert.equal(selected(), full);
    assert.equal(lock.prompts, 1);
  });
}

for (const kind of ['resource level', 'default chat level', 'added resource']) {
  test('Bot settings verify a new Full access ' + kind + ' before updating', async () => {
    const lock = gate();
    const sent = [];
    const bot = { id: 'bot', name: 'Helper', chatLevel: 'read', grants: [{ ...folder, level: 'read' }] };
    const page = modePage('BotSettingsPage', lock, {
      store: {
        isHostConnected: () => true, botById: () => bot, agentNameForHost: () => '',
        hostById: () => ({ name: 'Mac' }), hostConnectionGeneration: () => 1,
        ...queuedSettings(),
        updateBot: async (...args) => sent.push(args),
      },
      SectionHeading() {}, AgentMenu() {}, modelChoices: () => [], effortChoices: () => [],
      getUIContext: () => ({ showAlertDialog: (dialog) => dialog.secondaryButton.action() }),
    });
    page.build = page.ModelSection;
    async function pick() {
      if (kind === 'resource level') page.updateGrantLevelById(kit.botGrantId(bot.grants[0]), 'full');
      if (kind === 'added resource') page.addGrants([{ ...folder, path: '/other' }]);
      if (kind === 'default chat level') page.confirmFullChatLevel();
      await setImmediate();
    }
    await pick();
    assert.equal(sent.length, 0);
    assert.equal(lock.prompts, 1);
    lock.enabled = false;
    await pick();
    assert.equal(sent.length, 1);
    assert.equal(lock.prompts, 1);
  });
}

for (const kind of ['target', 'create', 'update']) {
  test('Bot approval verifies Full access for ' + kind + ' and keeps a canceled request pending', async () => {
    const lock = gate();
    const { store, calls } = openApp(new Map(), { securityLock: lock });
    const id = 'h1/s';
    const entry = kind === 'target'
      ? { id: 'e', kind: 'bot_target_access', botTargetAccess: { id: 'e', level: 'full' } }
      : { id: 'e', kind: 'bot_change', botChange: { id: 'e', action: kind, bot: { grants: [folder] } } };
    store.installThread(id, { sessionId: id, status: 'ready', entries: [entry] });
    const approve = (level) => kind === 'target'
      ? store.answerBotTargetAccess(id, 'e', 'allow_once', 'all_projects', [], level)
      : store.answerBotChange(id, 'e', 'confirm');
    await assert.rejects(approve('full'));
    assert.equal(calls.length, 0);
    assert.equal(lock.prompts, 1);
    if (kind === 'target') {
      await approve('read');
      await assert.rejects(approve(undefined));
      assert.equal(lock.prompts, 2);
    } else {
      await store.answerBotChange(id, 'e', 'decline');
      assert.equal(lock.prompts, 1);
    }
    assert.equal(calls.length, 1);
    lock.enabled = false;
    await approve('full');
    assert.equal(calls.length, 2);
  });
}

test('a quick Bot approval rechecks the card after verification and never clears a failed answer', async () => {
  const lock = gate();
  const { store, calls } = openApp(new Map(), { securityLock: lock });
  const ask = {
    kind: 'bot_change', fullSessionId: 'h1/s', requestId: 'e',
    botChange: { id: 'e', action: 'create', bot: { grants: [folder] } },
  };
  store.botPendingAsks['h1/s'] = ask;
  await assert.rejects(store.answerPendingBotAsk(ask, true));
  assert.equal(calls.length, 0);
  assert.equal(store.botPendingAsks['h1/s'], ask);
  lock.verified = true;
  await assert.rejects(store.answerPendingBotAsk(ask, true, undefined, () => {
    assert.equal(lock.prompts, 2);
    throw new Error('Card changed');
  }), /Card changed/);
  assert.equal(calls.length, 0);
  await store.answerPendingBotAsk(ask, true);
  assert.equal(calls.length, 1);
  assert.equal(store.botPendingAsks['h1/s'], undefined);
  ask.botChange.action = 'delete';
  store.botPendingAsks['h1/s'] = ask;
  await store.answerPendingBotAsk(ask, true);
  assert.equal(lock.prompts, 3);
  assert.equal(calls.length, 2);
});

// Use real wire updates: text patches remap config, and snapshots also remap permission entries.
function verifyingSession() {
  let finish;
  const wait = new Promise((resolve) => { finish = resolve; });
  const { store, calls } = openApp(new Map(), {
    notificationController: { snapshot: () => ({ prefs: { requireAuthBeforeAllow: true } }) },
    securityLock: { mayChooseFullAccess: () => wait, verifySensitiveAction: () => wait },
  });
  const id = 'h1/s';
  const client = store.clients.get('h1');
  const live = client.wire;
  const session = { id: 's', title: 'Chat', agentId: 'codex', status: 'running', config: [wireModeOption()] };
  const request = {
    id: 'tool', kind: 'tool', toolKind: 'execute', title: 'Run', rawInput: '{"command":"pwd"}',
    permission: { requestId: 'p', options: [{ id: 'yes', name: 'Allow', kind: 'allow_once' }] },
  };
  const entries = [{ id: 'out', kind: 'agent', markdown: 'a' }, request];
  const snapshot = (seq) => {
    const response = live.receive({
      type: 'response', id: live.snapshotSession('s').id,
      result: JSON.parse(JSON.stringify({ session, entries, seq })),
    });
    store.installThread(id, response.thread);
  };
  const append = () => {
    const update = live.receive({
      type: 'event', event: { type: 'session.patches', batch: {
        sessionId: 's', from: 2, seq: 2, patches: [{ op: 'entry.appendText', id: 'out', text: 'b' }],
      } },
    });
    assert.equal(update.thread.entries[0].text, 'ab');
    store.installThread(id, update.thread);
  };
  store.sessions = [{ ...session, id, hostId: 'h1' }];
  store.activeSessionId = id;
  store.readySession = id;
  snapshot(1);
  const change = () => store.setConfig(id, 'mode', full);
  const allow = () => store.resolvePermission(id, 'p', 'yes');
  const reconnect = () => store.clients.set('h1', { ...client });
  const thread = () => store.getThread(id);
  return { store, calls, finish, change, allow, append, reconnect, snapshot, thread, session, request };
}

test('Full access verification survives appended text but rejects changed or withdrawn modes', async () => {
  const live = verifyingSession();
  const old = live.thread().config[0];
  const changing = live.change();
  live.append();
  assert.notEqual(live.thread().config[0], old);
  live.finish(true);
  await changing;
  assert.deepEqual(live.calls.map((c) => c.method), ['sessions.setConfigOption']);
  for (const modify of [
    (opt) => { opt.value = 'auto'; },
    (opt) => { opt.pending = { value: 'auto', wait: 'turn' }; },
    (opt) => { opt.choices.pop(); },
    (opt) => { opt.category = 'other'; },
    (opt, app) => { app.session.config = []; },
    (opt, app) => app.reconnect(),
    (opt, app) => { app.store.readySession = null; },
  ]) {
    const app = verifyingSession();
    const attempt = app.change();
    modify(app.session.config[0], app);
    app.snapshot(2);
    app.finish(true);
    await attempt;
    assert.deepEqual(app.calls, []);
  }
});

test('Allow verification survives an identical snapshot even when another chat is in view', async () => {
  const app = verifyingSession();
  const before = app.thread().entries[1].permission;
  assert.equal(before.requestId, 'p');
  const allowing = app.allow();
  app.store.activeSessionId = 'h1/other';
  app.snapshot(2);
  assert.notEqual(app.thread().entries[1].permission, before);
  app.finish('success');
  await allowing;
  assert.deepEqual(app.calls.map((c) => [c.method, c.params.sessionId]), [['permissions.respond', 's']]);
});

test('Allow verification stops if the request, option, answer or connection changes', async () => {
  for (const modify of [
    (r) => { r.title = 'Other'; },
    (r) => { r.rawInput = '{"command":"ls"}'; },
    (r) => { r.permission.options[0].kind = 'allow_always'; },
    (r) => { r.permission.options[0].id = 'different'; },
    (r) => { r.permission.options = []; },
    (r) => { r.permissionResult = { optionId: 'yes' }; },
    (r) => { delete r.permission; },
    (r, app) => app.reconnect(),
  ]) {
    const app = verifyingSession();
    const allowing = app.allow();
    modify(app.request, app);
    app.snapshot(2);
    app.finish('success');
    assert.ok((await allowing).failure.length > 0);
    assert.deepEqual(app.calls, []);
  }
});

function sessionApproval(confirmAllow, confirmFullAccess, description) {
  const prompts = [];
  const auth = { outcome: 'success' };
  const app = openApp(new Map(), {
    botV2Strings: () => ({ botWorkRestrictedBanner: 'Answer in the Bot chat' }),
    isSessionPending, pendingAskReadKey,
    swarmFullSnapshotOf: () => undefined,
    swarmBadgeSummaryOf: () => undefined,
    swarmMemberInfoOf: () => undefined,
    notificationController: { snapshot: () => ({ prefs: { requireAuthBeforeAllow: confirmAllow } }) },
    securityLock: {
      snapshot: () => ({ confirmFullAccess }),
      verifySensitiveAction: async (title) => { prompts.push(title); return auth.outcome; },
    },
  });
  const id = 'h1/s';
  const permission = { requestId: 'p', options: [
    { optionId: 'once', kind: 'allow_once' },
    { optionId: kit.KETTU_ALLOW_SESSION_OPTION_ID, kind: 'allow_always', description },
    { optionId: 'deny', kind: 'reject_once' },
  ] };
  app.store.installThread(id, { sessionId: id, status: 'ready', entries: [{ id: 'e', kind: 'permission', permission }] });
  const answer = (optionId) => app.store.resolvePermission(id, 'p', optionId);
  return { ...app, id, prompts, auth, permission, answer };
}

for (const confirmAllow of [false, true]) {
  for (const confirmFull of [false, true]) {
    test('session approval verifies once when required, Allow=' + confirmAllow + ', Full access=' + confirmFull, async () => {
      for (const description of ['Use Full access', 'Remember for this session']) {
        const app = sessionApproval(confirmAllow, confirmFull, description);
        await app.answer(kit.KETTU_ALLOW_SESSION_OPTION_ID);
        assert.equal(app.prompts.length, Number(confirmAllow || confirmFull));
        app.prompts.length = 0;
        await app.answer('once');
        assert.equal(app.prompts.length, Number(confirmAllow));
        await app.answer('deny');
        assert.equal(app.prompts.length, Number(confirmAllow));
        assert.deepEqual(app.calls.map((call) => call.params.optionId), [kit.KETTU_ALLOW_SESSION_OPTION_ID, 'once', 'deny']);
      }
    });
  }
}

test('session approval waits for successful verification in overview and Bot conversations', async () => {
  for (const outcome of ['canceled', 'timeout']) {
    const app = sessionApproval(false, true);
    app.auth.outcome = outcome;
    const result = await app.store.resolvePermissionOutcome(app.id, 'p', kit.KETTU_ALLOW_SESSION_OPTION_ID);
    assert.equal(result.status, 'failed');
    assert.equal(result.verificationFailed, true);
    const ask = {
      kind: 'permission', requestId: 'p', fullSessionId: app.id, permission: app.permission,
      approveOptionId: kit.KETTU_ALLOW_SESSION_OPTION_ID,
    };
    app.store.botPendingAsks[app.id] = ask;
    await assert.rejects(app.store.answerPendingBotAsk(ask, true));
    assert.equal(app.store.botPendingAsks[app.id], ask);
    assert.equal(app.prompts.length, 2);
    assert.deepEqual(app.calls, []);
  }
});

function localWorkApproval(confirm = false) {
  const app = sessionApproval(confirm, false);
  const bot = { role: 'work', botId: 'agent', requestId: 'job' };
  app.store.sessions = [{ id: app.id, hostId: 'h1', origin: 'bot_work', bot }];
  const job = { hostId: 'h1', botId: bot.botId, id: bot.requestId, sessionId: 's', status: 'waiting_user' };
  return { ...app, bot, job };
}

test('same-host Bot work answers the current card once before the task list arrives', async () => {
  for (const confirm of [false, true]) {
    const app = localWorkApproval(confirm);
    assert.equal(app.store.hasCurrentBotList('h1'), false);
    const result = await app.answer('once');
    assert.deepEqual(result, {});
    assert.equal(app.prompts.length, Number(confirm));
    assert.deepEqual(app.calls.map(({ method, params }) => [method, params.sessionId, params.requestId, params.optionId]),
      [['permissions.respond', 's', 'p', 'once']]);
  }
});

function localOverviewApproval() {
  const { store, calls, id } = localWorkApproval(true);
  delete store.threads[id];
  const summary = store.sessions[0];
  Object.assign(summary, { pendingRequestCount: 1, phase: 'needs_you', updatedAt: 100 });
  const wire = store.clients.get('h1').wire;
  const read = wire.sessionRequests('s');
  const entry = { id: 'e', kind: 'tool', toolKind: 'execute', title: 'Run', rawInput: 'git status',
    permission: { requestId: 'p', options: [{ id: 'once', name: 'Allow once', kind: 'allow_once' }] } };
  const { sessionRequests } = wire.receive({ type: 'response', id: read.id, result: {
    entries: [entry], askedAt: { e: 100 }, suggestions: [],
  } });
  store.pendingAsksBySession[id] = {
    resolutionScope: store.overviewResolutionScope('h1'), requests: kit.waitingOpenRequests(sessionRequests.entries),
    readKey: pendingAskReadKey(summary, store.requestRounds.of(id)),
  };
  assert.equal(store.getThread(id).entries.length, 0);
  return { store, calls, id, summary };
}

test('same-host Bot work in Overview can answer a sessions.requests card before the task list without opening the thread', async () => {
  const { store, calls, id } = localOverviewApproval();
  assert.equal((await store.resolvePermissionOutcome(id, 'p', 'once')).status, 'answered');
  assert.deepEqual(calls.map(({ method, params }) => [method, params.sessionId, params.requestId]),
    [['permissions.respond', 's', 'p']]);
  assert.equal(store.isBotWorkDirectRestricted(id), false);
});

test('same-host Bot work cannot reuse an Overview card after the summary or pairing changes', async () => {
  for (const change of ['settled', 'unpaired', 'loading']) {
    const { store, calls, id, summary } = localOverviewApproval();
    if (change === 'settled') Object.assign(summary, { pendingRequestCount: 0, phase: 'idle', updatedAt: 200 });
    if (change === 'unpaired') store.pendingAsksBySession[id].resolutionScope = 'former-pairing';
    if (change === 'loading') store.pendingAsksBySession[id].loading = true;
    assert.equal((await store.resolvePermissionOutcome(id, 'p', 'once')).status, 'failed');
    assert.deepEqual(calls, []);
  }
});

test('same-host Bot work keeps the original session if its job arrives before the first write', async () => {
  const app = localWorkApproval(true);
  const answer = app.answer('once');
  app.store.botRequests = [{ ...app.job, escalatedSessionId: 'chat', escalatedEntryId: 'entry' }];
  assert.deepEqual(await answer, {});
  assert.deepEqual(app.calls.map(({ params }) => [params.sessionId, params.requestId]), [['s', 'p']]);
});

test('same-host Bot work needs one live card and cannot ignore conflicting or settled jobs', async () => {
  for (const change of [
    app => { app.permission.resolvedOptionId = 'deny'; },
    app => { app.permission.requestId = 'replacement'; },
    app => { app.permission.sessionId = 'another'; },
    app => { app.store.getThread(app.id).entries.push({ id: 'other', kind: 'permission', permission: app.permission }); },
    app => { app.store.botRequests = [app.job, { ...app.job }]; },
    app => { app.store.botRequests = [{ ...app.job, targetHostId: 'h2' }]; },
    app => { app.store.botRequests = [{ ...app.job, sessionId: 'other' }]; },
    app => { app.store.botRequests = [{ ...app.job, status: 'delivered' }]; },
    app => { app.store.markBotWorkDirectRestricted(app.id); },
    app => { app.store.hasCurrentBotList = () => true; },
  ]) {
    const app = localWorkApproval();
    change(app);
    assert.ok((await app.answer('once')).failure);
    assert.deepEqual(app.calls, []);
  }
});

test('same-host Bot work never replays an answer or guesses a fallback before the task list', async () => {
  const app = localWorkApproval();
  app.store.bots = [{ id: 'agent', hostId: 'h1', mainSessionId: 'chat' }];
  const sent = [];
  app.store.clients.get('h1').call = async (req, _upload, current, mode) => {
    sent.push([req.params.sessionId, req.params.requestId, mode, current()]);
    app.permission.resolvedOptionId = 'deny';
    sent.push(current());
    throw Object.assign(new Error('restricted'), { code: 'restricted' });
  };
  assert.ok((await app.answer('once')).failure);
  assert.deepEqual(sent, [['s', 'p', 'noReplay', true], false]);
  assert.equal(app.store.isBotWorkDirectRestricted(app.id), true);
});

test('same-host Bot work rechecks the card and the recipient while verifying without a task list', async () => {
  for (const change of [
    app => { app.permission.resolvedOptionId = 'once'; },
    app => { app.bot.requestId = 'replacement'; },
    app => { app.store.connections.get('h1').connectionGeneration = 2; },
    app => { app.store.botRequests = [{ ...app.job, targetHostId: 'h2' }]; },
  ]) {
    const app = localWorkApproval(true);
    const answer = app.answer('once');
    change(app);
    assert.ok((await answer).failure);
    assert.equal(app.prompts.length, 1);
    assert.deepEqual(app.calls, []);
  }
});

function escalatedApproval(confirm = true) {
  const app = sessionApproval(confirm, false);
  const { store } = app;
  const sent = [];
  const link = { connectionGeneration: 1 };
  store.hosts.push({ ...store.hosts[0], id: 'home' });
  store.connections.set('home', link);
  store.clients.set('home', {
    wire: store.clients.get('h1').wire,
    async call(req) { sent.push(req.params); return {}; },
  });
  store.sessions = [{ id: app.id, hostId: 'h1', origin: 'bot_work', bot: { role: 'work', botId: 'agent', requestId: 'job' } }];
  store.resolveBotHomeHost = () => 'home';
  const job = { hostId: 'home', botId: 'agent', id: 'job', targetHostId: 'h1', targetHostName: 'same',
    sessionId: 's', status: 'waiting_user', escalatedEntryId: 'entry', escalatedSessionId: 'review', updatedAt: 1 };
  store.botRequests = [job];
  const forwarded = { ...structuredClone(app.permission), sessionId: 'review', requestId: 'home-p' };
  const card = {
    id: 'entry', workHostId: 'h1', workSessionId: 's', permission: { ...forwarded, sessionId: 's' },
    step: { id: 'entry', kind: 'permission', permission: forwarded },
  };
  const entries = [{ id: 'entry', kind: 'bot_work_request', botWorkRequest: card }];
  store.installThread('home/review', { sessionId: 'home/review', status: 'ready', entries });
  assert.equal(store.botWorkApprovalRouteFor(app.id, 'permission').targetHostId, 'home');
  return { ...app, sent, link, job, card, entries };
}

test('same-host Bot work answers the current card while the job still appears queued or running', async () => {
  for (const status of ['running', 'queued']) {
    for (const verify of [false, true]) {
      const app = localWorkApproval(verify);
      const { store, id, job } = app;
      store.botRequests = [{ ...job, status }];
      assert.deepEqual(await app.answer('once'), {});
      assert.equal(store.isBotWorkDirectRestricted(id), false, status);

      const waiting = { ...job, escalatedSessionId: 'review', updatedAt: 2 };
      store.botRequests = [{ ...waiting, id: 'other', escalatedSessionId: 'unrelated', updatedAt: 3 }, waiting];
      const route = store.botWorkApprovalRouteFor(id, 'permission');
      assert.equal(route.kind, 'direct');
      assert.equal(route.targetSessionId, 's');
      assert.equal(route.fallbackSessionId, 'review');
      assert.equal(app.prompts.length, Number(verify));
      assert.deepEqual(app.calls.map(({ method, params }) => [method, params.sessionId, params.requestId]),
        [['permissions.respond', 's', 'p']]);
    }
  }
});

test('a running job must still match its open work card through verification', async () => {
  for (const change of [
    app => { app.permission.sessionId = 'another'; },
    app => { app.permission.resolvedOptionId = 'deny'; },
    app => { app.store.botRequests[0].id = 'other'; },
    app => { app.store.botRequests[0].targetHostId = 'other'; },
    app => { app.store.botRequests[0].status = 'delivered'; },
  ]) {
    const app = localWorkApproval(true);
    app.store.botRequests = [{ ...app.job, status: 'running' }];
    const answer = app.answer('once');
    change(app);
    assert.ok((await answer).failure);
    assert.equal(app.prompts.length, 1);
    assert.deepEqual(app.calls, []);
  }
});

test('Bot work without a job id uses only the unique waiting job on this computer, in either order', async () => {
  for (const reverse of [false, true]) {
    const app = escalatedApproval();
    const { store, job } = app;
    delete store.sessions[0].bot.requestId;
    const peer = { ...job, id: 'peer', targetHostId: 'h2', escalatedSessionId: 'other', updatedAt: 10 };
    const otherBot = { ...job, id: 'another', botId: 'another-bot', escalatedSessionId: 'other', updatedAt: 20 };
    store.botRequests = [peer, job, otherBot];
    if (reverse) store.botRequests.reverse();
    assert.equal(store.botWorkApprovalRouteFor(app.id, 'permission').targetSessionId, 'review');
    await app.answer('once');
    assert.deepEqual(app.sent.map((p) => [p.sessionId, p.requestId]), [['review', 'home-p']]);
    assert.deepEqual(app.calls, []);
  }
});

test('an escalated answer uses only the matching chat permission, with or without verification', async () => {
  for (const confirm of [true, false]) {
    const app = escalatedApproval(confirm);
    app.permission.elicitation = { kind: 'url', url: 'https://example.test/one' };
    app.card.step.permission.elicitation = { ...app.permission.elicitation };
    assert.deepEqual(await app.answer('once'), {});
    assert.deepEqual(app.sent.map(p => [p.sessionId, p.requestId, p.optionId]), [['review', 'home-p', 'once']]);
    assert.deepEqual(app.calls, []);
    assert.equal(app.prompts.length, Number(confirm));
  }
});

test('an uncertain escalation leaves the work request open and offers the Bot chat', async () => {
  for (const change of [
    app => { app.entries.length = 0; },
    app => { app.entries.push(structuredClone(app.entries[0])); },
    app => { app.job.escalatedEntryId = 'other'; },
    app => { delete app.job.escalatedEntryId; },
    app => { app.card.workHostId = 'another'; },
    app => { app.card.workSessionId = 'other'; },
    app => { app.card.permissionResult = { kind: 'withdrawn' }; },
    app => { app.card.step.permission.elicitation = { kind: 'url', url: 'https://example.test/two' }; },
    app => { app.card.step.permission.options[0].label = 'Something else'; },
    app => { app.card.step.permission.options[0].takesNote = true; },
  ]) {
    const app = escalatedApproval(false);
    change(app);
    const outcome = await app.store.resolvePermissionOutcome(app.id, 'p', 'once');
    assert.equal(outcome.status, 'failed');
    assert.equal(outcome.failureCode, 'restricted');
    assert.equal(app.store.isBotWorkDirectRestricted(app.id), true);
    assert.deepEqual([...app.calls, ...app.sent], []);
  }
});

test('a new escalation while verifying cannot take the original answer', async () => {
  const app = escalatedApproval();
  const answer = app.answer('once');
  app.card.permission.requestId = app.card.step.permission.requestId = 'new';
  assert.ok((await answer).failure);
  assert.deepEqual([...app.calls, ...app.sent], []);
});

test('the fallback button opens the escalation chat even when the work session omits its job id', () => {
  const { SessionDetailPage } = load('pages/SessionDetailPage.ets', kit);
  const page = Object.create(SessionDetailPage.struct.prototype);
  const app = escalatedApproval(false);
  const opened = [];
  delete app.store.sessions[0].bot.requestId;
  app.store.markBotWorkDirectRestricted(app.id);
  app.store.activeSummary = app.store.sessions[0];
  app.store.bots = [{ id: 'agent', hostId: 'home', mainSessionId: 'main', chats: [
    { id: 'main', kind: 'main', sessionId: 'main' }, { id: 'job-chat', kind: 'chat', sessionId: 'review' },
  ] }];
  Object.assign(page, { store: app.store, sessionId: app.id, onOpenBotChat: (...args) => opened.push(args) });
  page.openBotWorkFallbackChat();
  assert.deepEqual(opened, [['home', 'agent', 'job-chat']]);
});

test('the full request in an unread Bot chat names the recipient of a link, form or question', async () => {
  const decoded = (sessionId, row) => {
    const wire = new LiveSessions('h1', 'Mac');
    const [, open] = wire.openSession(sessionId);
    const session = { id: sessionId, agentId: 'codex', status: 'ready', updatedAt: 1 };
    return wire.receive({ type: 'response', id: open.id, result: { session, entries: [row], seq: 1 } }).thread;
  };
  for (const [extra, send] of [
    [{ elicitation: { kind: 'url', server: 'app', message: 'Continue', url: 'https://example.test/go' } },
      (app, check) => app.store.resolveLink(app.id, 'p', 'once', 'https://example.test/go', check)],
    [{ elicitation: { kind: 'form', server: 'app', message: 'Review', fields: [] } },
      (app, check) => app.store.submitElicitationForm(app.id, 'p', {}, check)],
    [{ questions: [{ question: 'Continue?', options: [{ label: 'Yes' }] }] },
      (app, check) => app.store.submitQuestion(app.id, 'p', [{ question: 0, choices: [0] }], check)],
  ]) {
    const app = escalatedApproval();
    const permission = { requestId: 'p', options: [{ id: 'once', name: 'Allow once', kind: 'allow_once' }], ...extra };
    const tool = { id: 'work-row', kind: 'tool', title: 'Review', toolKind: 'other', permission };
    const card = { ...tool, id: 'entry', kind: 'bot_work_request', toolTitle: tool.title, workHostId: 'h1',
      workSessionId: 's', permission: { ...permission, requestId: 'home-p' }, reason: 'Needs review' };
    app.store.installThread(app.id, decoded('s', tool));
    app.store.installThread('home/review', { sessionId: 'home/review', entries: [] });
    app.store.pendingAsksBySession['home/review'] = {
      requests: kit.waitingOpenRequests(decoded('review', card).entries),
    };
    const checked = [];
    await assert.rejects(send(app, () => { throw new kit.AnswerNotShown(''); }), kit.AnswerNotShown);
    assert.deepEqual(app.sent, []);
    assert.deepEqual(await send(app, id => checked.push(id)), {});
    assert.deepEqual(checked, ['p']);
    assert.deepEqual(app.sent.map(p => [p.sessionId, p.requestId]), [['review', 'home-p']]);
  }
});

test('an explicit job must still belong to this computer and session even with other candidates', async () => {
  for (const moved of [false, true]) {
    const app = escalatedApproval(false);
    app.store.botRequests.push({ ...app.job, id: 'other', escalatedSessionId: 'wrong', updatedAt: 10 });
    if (moved) app.job.targetHostId = 'h2';
    const result = await app.answer('once');
    assert.equal(Boolean(result.failure), moved);
    assert.deepEqual(app.sent.map((p) => p.sessionId), moved ? [] : ['review']);
    assert.deepEqual(app.calls, []);
  }
});

test('restricted cannot send to a replacement job after the direct attempt, even without verification', async () => {
  const app = escalatedApproval(false);
  delete app.store.sessions[0].bot.requestId;
  delete app.job.escalatedSessionId;
  app.store.bots = [{ id: 'agent', hostId: 'home', chats: [], mainSessionId: 'review' }];
  assert.equal(app.store.botWorkApprovalRouteFor(app.id, 'permission').fallbackSessionId, 'review');
  let tried = false;
  app.store.clients.get('h1').call = async (req) => {
    tried = req.params.sessionId === 's' && req.params.requestId === 'p';
    app.job.id = 'replacement';
    throw Object.assign(new Error('restricted'), { code: 'restricted' });
  };
  assert.ok((await app.answer('once')).failure);
  assert.equal(tried, true);
  assert.deepEqual(app.sent, []);
});

test('an ambiguous, mismatched or settled job never redirects a permission, question or form', async () => {
  for (const patch of [
    (s, j) => { delete s.sessions[0].bot.requestId; s.botRequests.push({ ...j, id: 'other' }); },
    (s, j) => { delete s.sessions[0].bot.requestId; j.targetHostId = 'h2'; },
    (s, j) => { j.targetHostId = 'h2'; },
    (s, j) => { j.targetHostId = null; },
    (s, j) => { j.sessionId = 'other'; },
    (s, j) => { j.botId = 'other'; },
    (s, j) => { j.id = 'new'; },
    (s, j) => { j.status = 'delivered'; },
    (s, j) => { j.archivedAt = 42; },
    (s, j) => { j.supersededBy = 'new'; },
    (s, j) => { j.status = 'approval_timeout'; delete j.escalatedEntryId; },
  ]) {
    const app = escalatedApproval(false);
    patch(app.store, app.job);
    app.store.bots = [{ id: 'agent', hostId: 'home', mainSessionId: 'wrong-chat' }];
    assert.ok((await app.answer('once')).failure);
    assert.equal(app.store.isBotWorkDirectRestricted(app.id), true);
    assert.ok((await app.store.submitQuestion(app.id, 'q', [])).failure);
    assert.ok((await app.store.submitElicitationForm(app.id, 'form', {})).failure);
    assert.deepEqual([...app.sent, ...app.calls], []);
  }
});

test('the chat withdrawing its forwarded card cannot settle the request in the work session', async () => {
  const app = escalatedApproval(false);
  app.store.clients.get('home').call = async () => {
    throw Object.assign(new Error('Request unavailable'), { code: 'not_found' });
  };
  const outcome = await app.store.resolvePermissionOutcome(app.id, 'p', 'once');
  assert.equal(outcome.status, 'failed');
  assert.equal(app.store.isBotWorkDirectRestricted(app.id), true);
});

test('a queued Bot answer cannot follow a replacement job into the same escalation chat', async () => {
  const app = escalatedApproval(false);
  delete app.store.sessions[0].bot.requestId;
  let checked = false;
  app.store.clients.get('home').call = async (_request, _upload, canSend) => {
    assert.equal(canSend(), true);
    app.job.id = 'replacement';
    assert.equal(canSend(), false);
    checked = true;
    throw new Error('Request cancelled');
  };
  assert.ok((await app.answer('once')).failure);
  assert.equal(checked, true);
});

test('verified Bot approvals stay with the receiving computer, session and connection', async () => {
  const stable = escalatedApproval();
  await stable.answer('once');
  assert.equal(stable.sent[0].sessionId, 'review');
  assert.equal(stable.prompts.length, 1);
  for (const change of [
    (app) => { app.link.connectionGeneration++; },
    (app) => { app.job.escalatedSessionId = 'another'; },
    (app) => { app.job.escalatedEntryId = 'changed'; },
    (app) => { app.job.targetHostId = 'h2'; },
    (app) => { app.job.status = 'delivered'; },
    (app) => { app.job.escalatedSessionId = ''; },
    (app) => { app.store.clients.delete('home'); },
  ]) {
    const app = escalatedApproval();
    const pending = app.answer('once');
    change(app);
    assert.ok((await pending).failure.length > 0);
    assert.deepEqual([...app.calls, ...app.sent], []);
  }
});

test('an older host can forward the approval only to the original fallback connection', async () => {
  for (const reconnect of [false, true]) {
    const app = escalatedApproval();
    delete app.job.escalatedSessionId;
    app.store.bots = [{ id: 'agent', hostId: 'home', chats: [], mainSessionId: 'review' }];
    app.store.clients.get('h1').call = async () => {
      if (reconnect) app.link.connectionGeneration++;
      throw Object.assign(new Error('restricted'), { code: 'restricted' });
    };
    const outcome = await app.store.resolvePermissionOutcome(app.id, 'p', 'once');
    assert.equal(outcome.status, reconnect ? 'failed' : 'answered');
    assert.equal(app.sent.length, reconnect ? 0 : 1);
    if (!reconnect) assert.equal(app.sent[0].requestId, 'home-p');
    assert.equal(app.prompts.length, 1);
  }
});

test('a queued Bot approval rechecks the receiving connection before the first write', async () => {
  const app = escalatedApproval();
  let checked = false;
  app.store.clients.get('home').call = async (_request, _upload, canSend) => {
    assert.equal(canSend(), true);
    app.link.connectionGeneration++;
    assert.equal(canSend(), false);
    checked = true;
    throw new Error('Request cancelled');
  };
  assert.ok((await app.answer('once')).failure.length > 0);
  assert.equal(checked, true);
});

test('a verified session approval still requires the original pending option', async () => {
  for (const change of [
    (permission) => { permission.options.splice(1, 1); },
    (permission) => { permission.resolvedOptionId = 'deny'; },
  ]) {
    const app = sessionApproval(false, true);
    const answer = app.answer(kit.KETTU_ALLOW_SESSION_OPTION_ID);
    change(app.permission);
    assert.ok((await answer).failure.length > 0);
    assert.deepEqual(app.calls, []);
  }
});

test('Full access follows the mode shown while a previous change is awaiting confirmation', async () => {
  const lock = gate();
  const { store, calls } = openApp(new Map(), { securityLock: lock });
  const id = 'h1/s';
  store.sessions = [{ id, hostId: 'h1', agentId: 'codex', status: 'ready' }];
  store.activeSessionId = id;
  store.readySession = id;
  store.installThread(id, { sessionId: id, entries: [], queuedMessages: [], status: 'ready', config: [wireModeOption(full)] });
  const client = store.clients.get('h1');
  const call = client.call.bind(client);
  let finish;
  const pending = new Promise((resolve) => { finish = resolve; });
  client.call = async (request) => {
    const response = call(request);
    if (request.params.value === 'default') await pending;
    return response;
  };
  const lowering = store.setConfig(id, 'mode', 'default');
  try {
    assert.equal(store.activeThread.config[0].value, 'default');
    await store.setConfig(id, 'mode', full);
    assert.deepEqual(calls.map((c) => c.params.value), ['default']);
    assert.equal(store.activeThread.config[0].value, 'default');
    assert.equal(lock.prompts, 1);
  } finally {
    finish();
    await lowering;
  }
});

test('a newer local mode choice takes precedence over a pending verification', async () => {
  const app = verifyingSession();
  const changing = app.change();
  await app.store.setConfig('h1/s', 'mode', 'auto');
  app.finish(true);
  await changing;
  assert.deepEqual(app.calls.map((c) => c.params.value), ['auto']);
  assert.equal(app.store.activeThread.config[0].value, 'auto');
});

test('selecting the unchanged Full access mode needs no extra prompt', async () => {
  const app = verifyingSession();
  app.session.config[0].value = full;
  app.snapshot(2);
  app.finish(false);
  await app.change();
  assert.equal(app.calls.length, 1);
  assert.equal(app.store.activeThread.config[0].value, full);
});

for (const kind of ['mode', 'permission', 'bot_change', 'bot_target_access']) {
  test('verification belongs to the current host connection for ' + kind, async () => {
    const app = verifyingSession();
    const id = 'h1/s';
    const connection = app.store.connections.get('h1');
    connection.connectionGeneration = 1;
    const entry = { id: 'e', kind };
    let answer;
    if (kind === 'mode') {
      answer = app.change();
    } else if (kind === 'permission') {
      answer = app.allow();
    } else {
      if (kind === 'bot_change') {
        entry.botChange = { id: 'e', action: 'update', bot: { grants: [folder] } };
      } else {
        entry.botTargetAccess = { id: 'e', level: 'full' };
      }
      app.store.installThread(id, { sessionId: id, status: 'ready', entries: [entry] });
      answer = kind === 'bot_change' ? app.store.answerBotChange(id, 'e', 'confirm')
        : app.store.answerBotTargetAccess(id, 'e', 'allow_once', 'all_projects', [], 'full');
    }
    connection.connectionGeneration++;
    app.finish(kind === 'permission' ? 'success' : true);
    if (kind === 'mode') await answer;
    else if (kind === 'permission') assert.ok((await answer).failure.length > 0);
    else await assert.rejects(answer);
    assert.deepEqual(app.calls, []);
  });
}

async function appWithTrackedRequests() {
  const securityLock = { isLocked: false };
  const { store, calls } = openApp(new Map(), {
    securityLock, shownHostName: (host) => host.name,
    swarmFullSnapshotOf: () => undefined,
    swarmBadgeSummaryOf: () => undefined,
    swarmMemberInfoOf: () => undefined,
  });
  store.savedHosts.set('h1', store.hosts[0]);
  store.connections.clear();
  store.newLink = () => ({
    carriesBytes: true, setDesktopLocked() {}, async connect() {},
    async send(raw) { calls.push(JSON.parse(raw).method); throw new Error('offline'); },
  });
  await store.reconnect('h1');
  const client = store.clients.get('h1');
  return { store, client, calls, securityLock };
}

for (const [index, act] of [
  (store) => store.resolvePermission('h1/s', 'p', 'one'),
  (store) => store.deleteRoutine('h1', 'r'),
  (store) => store.approveWorkflow('h1', 'flow', 'v1'),
].entries()) {
  test(`The lock screen covers every page (${index + 20})`, async () => {
    const app = await appWithTrackedRequests();
    await act(app.store).catch(() => {});
    assert.equal(app.calls.length, 1);
    app.calls.length = 0;
    app.store.setDesktopLocked(true);
    await act(app.store).catch(() => {});
    assert.deepEqual(app.calls, []);
  });
}

test('The lock screen covers every page (23)', () => {
  const dialogs = [];
  let sent = 0;
  const securityLock = { lockCount: 0, snapshot: () => ({ locked: false }) };
  const { confirmBotDiscard } = load('yuyu/YuyuBotDiscard.ets', {
    securityLock, botV2Strings: () => ({}), yuyuUiCopy: () => ({}),
  });
  confirmBotDiscard({ showAlertDialog(options) { dialogs.push(options); } }, {}, 'en', () => { sent++; });
  securityLock.lockCount++;
  dialogs[0].secondaryButton.action();
  assert.equal(sent, 0);
  assert.equal(dialogs.length, 2);
  dialogs[0].secondaryButton.action();
  assert.equal(dialogs.length, 2);
  dialogs[1].secondaryButton.action();
  assert.equal(sent, 1);
});

test('The lock screen covers every page (27)', async () => {
  const { store, client, calls } = await appWithTrackedRequests();
  const prepared = client.wire.respond('s', 'p', 'one');
  store.setDesktopLocked(true);
  await assert.rejects(client.call(prepared));
  await assert.rejects(client.call(client.wire.listRoutines()));
  assert.deepEqual(calls, ['routines.list']);
  store.setDesktopLocked(false);
  await assert.rejects(client.call(client.wire.respond('s', 'p', 'one')));
  assert.deepEqual(calls, ['routines.list', 'permissions.respond']);
});

test('The lock screen covers every page (34)', async () => {
  const { store, client, calls } = await appWithTrackedRequests();
  store.setDesktopLocked(true);
  for (const method of ['host.submitReport', 'diagnostics.clearVerbose', 'bots.channelOwnerUnbind',
    'artifacts.consent', 'remote.answerDiscovery', 'bots.channelGroupRemove', 'files.delete']) {
    await assert.rejects(client.call(client.wire.request(method, null)));
  }
  assert.deepEqual(calls, []);
});

test('The lock screen covers every page (36)', async () => {
  const { client, securityLock, calls } = await appWithTrackedRequests();
  const prepared = client.wire.respond('s', 'p', 'one');
  securityLock.isLocked = true;
  await assert.rejects(client.call(prepared));
  assert.deepEqual(calls, []);
});

test('a verified permission answer cannot resume even on the same client', async () => {
  const app = sessionApproval(true, false);
  const link = app.store.connections.get('h1');
  let guard;
  app.store.clients.get('h1').call = async (_request, _upload, canSend, mode) => {
    assert.equal(mode, 'noReplay');
    guard = canSend;
    return {};
  };
  await app.answer('once');
  assert.equal(guard(false), true);
  link.connectionGeneration = 2;
  assert.equal(guard(false), false);
  assert.equal(guard(true), false);
  app.store.accountConnectionEpoch++;
  assert.equal(guard(true), false);
  app.store.accountConnectionEpoch--;
  app.permission.resolvedOptionId = 'deny';
  assert.equal(guard(true), false);
  assert.equal(app.prompts.length, 1);
});

test('only the recipient of an unread Bot answer may reconnect, including on fallback', async () => {
  for (const fallback of [false, true]) {
    const app = escalatedApproval();
    const { store, job } = app;
    if (fallback) {
      delete job.escalatedSessionId;
      store.bots = [{ id: 'agent', hostId: 'home', chats: [], mainSessionId: 'review' }];
      store.clients.get('h1').call = async (_request, _upload, canSend) => {
        assert.equal(canSend(false), true);
        throw Object.assign(new Error('restricted'), { code: 'restricted' });
      };
    }
    let guard;
    store.clients.get('home').call = async (request, _upload, canSend, mode) => {
      assert.equal(mode, 'resumeBotAnswer');
      assert.equal(request.params.sessionId, 'review');
      guard = canSend;
      return {};
    };
    assert.deepEqual(await app.answer('once'), {});
    assert.equal(guard(false), true);
    app.link.connectionGeneration++;
    assert.equal(guard(false), false);
    assert.equal(guard(true), true);
    const workLink = store.connections.get('h1');
    workLink.connectionGeneration = 1;
    assert.equal(guard(true), false);
    workLink.connectionGeneration--;
    assert.equal(guard(true), true);
    job.escalatedEntryId = 'replacement';
    assert.equal(guard(true), false);
    assert.equal(app.prompts.length, 1);
  }
});

test('Bot settings require explicit consent and verification for new or upgraded SSH execution only', async () => {
  for (const adding of [true, false]) {
    const lock = gate();
    const sent = [];
    const dialogs = [];
    const grant = { kind: 'ssh', serverId: 'srv', level: 'read' };
    const server = { id: 'srv', name: 'Runner', alias: 'box', username: 'bot', host: 'runner.test', port: 2200 };
    const bot = { id: 'bot', name: 'Helper', grants: adding ? [] : [grant] };
    const page = modePage('BotSettingsPage', lock, {
      store: {
        isHostConnected: () => true, botById: () => bot, hostById: () => ({ name: 'Home Mac' }),
        sshServersForHost: () => [server], getSshVault: async () => ({ enabled: true, servers: [server] }),
        ...queuedSettings(), hostConnectionGeneration: () => 1,
        updateBot: async (...args) => sent.push(args),
      },
      getUIContext: () => ({ showAlertDialog: (dialog) => dialogs.push(dialog) }),
    });
    const pick = () => adding ? page.addGrants([{ ...grant, level: 'exec' }]) :
      page.updateGrantSshLevelById(kit.botGrantId(grant), 'exec');
    pick();
    assert.equal(dialogs.length, 1);
    assert.equal(lock.prompts, 0);
    assert.match(dialogs[0].message, /Helper.*Home Mac.*Runner.*bot@runner.test:2200/s);
    dialogs.shift().cancel();
    await setImmediate();
    assert.equal(sent.length, 0);
    pick();
    dialogs.shift().secondaryButton.action();
    await setImmediate();
    assert.equal(lock.prompts, 1);
    assert.equal(sent.length, 0);
    lock.verified = true;
    pick();
    server.host = 'moved.test';
    dialogs.shift().secondaryButton.action();
    await setImmediate();
    assert.equal(sent.length, 0);
    pick();
    dialogs.shift().secondaryButton.action();
    await setImmediate();
    assert.equal(sent.length, 1);
    const current = sent[0][3];
    assert.equal(current(), true);
    server.port = 22;
    assert.equal(current(), false);
    bot.grants = sent[0][2].grants;
    assert.equal(bot.grants[0].level, 'exec');
    await page.queueBotPatch('chatLevel:read', latest => ({ grants: latest.grants, chatLevel: 'read' }));
    assert.equal(sent.length, 2);
    assert.equal(dialogs.length, 0);
    assert.equal(lock.prompts, 2);
  }
});

test('queued Full access stays bound to the owner and the Bot through the first write', async () => {
  const lock = { ...gate(), lockCount: 0, verified: true };
  const account = { id: 'me' };
  const accountSession = { sessionGeneration: 1, state: { status: 'signedIn', reading: { account } } };
  const pairing = { key: 'first' };
  const { store } = openApp(new Map(), {
    accountSession, securityLock: lock, LiveHost: { pairingKey: () => pairing.key },
  });
  const bot = { id: 'bot', name: 'Helper', chatLevel: 'read', grants: [{ ...folder, level: 'read' }] };
  store.botById = () => bot;
  store.runQueuedBotAction = queuedSettings().runQueuedBotAction;
  let current;
  store.updateBot = async (host, id, changes, guard) => {
    assert.deepEqual([host, id, changes], ['h1', 'bot', { chatLevel: 'full' }]);
    current = guard;
  };
  const page = modePage('BotSettingsPage', lock, {
    store, getUIContext: () => ({ showAlertDialog: dialog => dialog.secondaryButton.action() }),
  });
  page.confirmFullChatLevel();
  await setImmediate();
  assert.equal(lock.prompts, 1);
  assert.equal(current(), true);
  for (const [object, key, value] of [
    [account, 'id', 'other'], [accountSession, 'sessionGeneration', 2], [pairing, 'key', 'second'],
    [store.connections.get('h1'), 'connectionGeneration', 2], [lock, 'lockCount', 1],
    [bot, 'name', 'Renamed'], [store.hosts[0], 'name', 'New home'],
    [bot, 'chatLevel', 'edits'], [bot.grants[0], 'level', 'full'],
  ]) {
    const original = object[key];
    object[key] = value;
    assert.equal(current(), false, key);
    object[key] = original;
    assert.equal(current(), true, key);
  }
});

test('leaving SSH confirmation releases the next edit even without a native dismissal event', async () => {
  for (const change of ['closed', 'botId', 'hostId']) {
    const lock = gate();
    lock.verified = true;
    const grant = { kind: 'ssh', serverId: 'srv', level: 'read' };
    const server = { id: 'srv', name: 'Runner', username: 'bot', host: 'runner.test', port: 22 };
    const bot = { id: 'bot', name: 'Helper', grants: [grant] };
    let dialog;
    const sent = [];
    const store = {
      ...queuedSettings(), isHostConnected: () => true, botById: () => bot,
      hostById: () => ({ name: 'Home' }), hostConnectionGeneration: () => 1,
      sshServersForHost: () => [server], getSshVault: async () => ({ servers: [server] }),
      updateBot: async (...args) => sent.push(args),
    };
    const page = modePage('BotSettingsPage', lock, {
      store, build() {}, getUIContext: () => ({ showAlertDialog: value => { dialog = value; } }),
    });
    controls(page);
    page.updateGrantSshLevelById(kit.botGrantId(grant), 'exec');
    assert.ok(dialog);
    const other = modePage('BotSettingsPage', lock, { store });
    other.removeGrantById(kit.botGrantId(grant));
    assert.deepEqual(sent, []);
    bot.grants = [grant, folder];
    if (change === 'closed') page.aboutToDisappear();
    else {
      page[change] = 'other';
      controls(page);
    }
    await setImmediate();
    assert.equal(sent.length, 1, change);
    assert.deepEqual(sent[0].slice(0, 3), ['h1', 'bot', { grants: [folder], baseGrants: [grant, folder] }]);
    dialog.secondaryButton.action();
    await setImmediate();
    assert.equal(lock.prompts, 0);
    assert.equal(sent.length, 1);
  }
});

test('queued removals and downgrades cannot restore a different revoked grant', async () => {
  for (const remove of [false, true]) {
    const lock = gate();
    const grants = ['one', 'two'].map(serverId => ({ kind: 'ssh', serverId, level: 'exec' }));
    const bot = { id: 'bot', name: 'Helper', grants };
    let current;
    const page = modePage('BotSettingsPage', lock, {
      store: {
        isHostConnected: () => true, botById: () => bot, hostById: () => ({ name: 'Home' }),
        ...queuedSettings(), hostConnectionGeneration: () => 1,
        updateBot: async (_host, _id, _change, guard) => { current = guard; },
      },
    });
    const id = kit.botGrantId(grants[1]);
    if (remove) page.removeGrantById(id);
    else page.updateGrantSshLevelById(id, 'read');
    await setImmediate();
    assert.equal(lock.prompts, 0);
    assert.equal(current(), true);
    bot.grants = [{ ...grants[0], level: 'read' }, grants[1]];
    assert.equal(current(), false);
  }
});

test('confirming a Bot proposal directly verifies Allow for write and SSH execution', async () => {
  for (const grant of [ { ...folder, level: 'write' }, { kind: 'ssh', serverId: 'ops', level: 'exec' } ]) {
    const lock = gate();
    lock.enabled = false;
    lock.verifySensitiveAction = async () => { lock.prompts++; return lock.verified ? 'success' : 'canceled'; };
    const { store, calls } = openApp(new Map(), {
      securityLock: lock,
      notificationController: { snapshot: () => ({ prefs: { requireAuthBeforeAllow: true } }) },
    });
    const entry = { id: 'e', kind: 'bot_change', botChange: { id: 'e', action: 'create', bot: { grants: [grant] } } };
    store.installThread('h1/s', { sessionId: 'h1/s', status: 'ready', entries: [entry] });
    await assert.rejects(store.answerBotChange('h1/s', 'e', 'confirm'));
    assert.equal(lock.prompts, 1);
    assert.equal(calls.length, 0);
    lock.verified = true;
    await store.answerBotChange('h1/s', 'e', 'confirm');
    assert.equal(lock.prompts, 2);
    assert.equal(calls.length, 1);
  }
});

test('neither a saved grant button nor a quick answer can confirm sidebar removal', async () => {
  const { store, calls } = openApp();
  const id = 'h1/s';
  const botTargetAccess = { id: 'e', unregisterProjectOnly: true, requestedProjectPath: '/work/a' };
  const entry = { id: 'e', kind: 'bot_target_access', botTargetAccess };
  store.installThread(id, { sessionId: id, status: 'ready', entries: [entry] });
  const ask = { kind: entry.kind, requestId: 'e', fullSessionId: id, botTargetAccess };
  await assert.rejects(store.answerBotTargetAccess(id, 'e', 'allow_once'));
  await assert.rejects(store.answerBotTargetAccess(id, 'e', 'allow_permanent'));
  await assert.rejects(store.answerPendingBotAsk(ask, true));
  assert.equal(calls.length, 0);
  await store.answerPendingBotAsk(ask, false);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].params.decision, 'decline');
});

test('Bot grant edits wait for the previous receipt before using the next grant list', async () => {
  const lock = gate();
  const first = { ...folder, path: '/first' };
  const second = { ...folder, path: '/second', level: 'read' };
  const bot = { id: 'bot', hostId: 'h1', name: 'Helper', grants: [first, second] };
  const pending = Promise.withResolvers();
  const writes = [];
  const page = modePage('BotSettingsPage', lock, {
    store: {
      isHostConnected: () => true, botById: () => bot, hostById: () => ({ name: 'Home' }),
      ...queuedSettings(), hostConnectionGeneration: () => 1,
      updateBot: async (_host, _id, change, current) => {
        assert.equal(current(), true);
        writes.push(change.grants);
        await pending.promise;
        bot.grants = change.grants;
      },
    },
  });
  page.removeGrantById(kit.botGrantId(first));
  page.removeGrantById(kit.botGrantId(second));
  page.updateGrantLevelById(kit.botGrantId(second), 'write');
  page.addGrants([{ ...second, path: '/third' }]);
  assert.deepEqual(writes, [[second]]);
  pending.resolve();
  await setImmediate();
  page.removeGrantById(kit.botGrantId(second));
  await setImmediate();
  assert.deepEqual(writes, [[second], []]);
  assert.equal(lock.prompts, 0);
});


test('#2334: BotSettingsPage.saveIdentity sends only fields modified by the user', async () => {
  const lock = gate();
  const sent = [];
  const toasts = [];
  const bot = { id: 'bot', name: 'Helper', handle: 'helper', description: 'Original' };
  const page = modePage('BotSettingsPage', lock, {
    store: {
      isHostConnected: () => true,
      botById: () => bot,
      showToast: (...args) => toasts.push(args),
      updateBot: async (...args) => sent.push(args),
    },
  }, {
    sanitizeBotHandleInput: kit.sanitizeBotHandleInput,
    friendlyErrorWords: (e) => String(e),
  });

  // Open identity editor, then another device updates handle and description before Save.
  page.syncIdentityDrafts(bot);
  page.identitySheetOpen = true;
  bot.handle = 'updated_elsewhere';
  bot.description = 'Updated elsewhere';

  // User only changed nameDraft: handle and description must be omitted.
  page.nameDraft = 'Helper Two';
  await page.saveIdentity();
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0][2], { name: 'Helper Two' });
  assert.equal(page.identitySheetOpen, false);

  // Opening again and clicking Save without changes makes no RPC and closes the sheet.
  bot.name = 'Helper Two';
  page.syncIdentityDrafts(bot);
  page.identitySheetOpen = true;
  await page.saveIdentity();
  assert.equal(sent.length, 1);
  assert.equal(page.identitySheetOpen, false);

  // Clearing handleDraft while changing name omits empty handle so host validation does not fail.
  page.syncIdentityDrafts(bot);
  page.identitySheetOpen = true;
  page.nameDraft = 'Helper Three';
  page.handleDraft = '';
  await page.saveIdentity();
  assert.equal(sent.length, 2);
  assert.deepEqual(sent[1][2], { name: 'Helper Three' });

  // Explicitly clearing a non-empty description sends only description: ''.
  bot.name = 'Helper Three';
  page.syncIdentityDrafts(bot);
  page.identitySheetOpen = true;
  page.descDraft = '   ';
  await page.saveIdentity();
  assert.equal(sent.length, 3);
  assert.deepEqual(sent[2][2], { description: '' });
});


test('#2391: BotChatPage effectiveModeValue follows startMode, Bot pins, ceilings, agent switches, and updates Full access confirmation', async () => {
  const claudeMode = {
    id: 'mode', name: 'Permission mode', category: 'mode', type: 'select', value: 'default',
    choices: [
      { value: 'default', name: 'Ask' },
      { value: 'acceptEdits', name: 'Accept edits' },
      { value: 'auto', name: 'Auto' },
      { value: 'bypassPermissions', name: 'Full access' },
    ],
  };
  const codexMode = {
    id: 'mode', name: 'Permission mode', category: 'mode', type: 'select', value: 'agent',
    choices: [
      { value: 'read-only', name: 'Read only' },
      { value: 'workspace-write', name: 'Workspace write' },
      { value: 'agent', name: 'Agent' },
      { value: 'agent-full-access', name: 'Full access' },
    ],
  };
  const kimiMode = {
    id: 'mode', name: 'Permission mode', category: 'mode', type: 'select', value: 'default',
    choices: [
      { value: 'default', name: 'Default' },
      { value: 'auto', name: 'Auto' },
      { value: 'yolo', name: 'YOLO' },
    ],
  };
  const mainChat = { id: 'main', kind: 'main', title: '', archived: false, createdAt: 1, updatedAt: 1 };
  const outsideGroup = {
    id: 'grp', kind: 'channel', title: 'Group', archived: false, createdAt: 1, updatedAt: 1,
    channel: { channelKey: 'plugin:tg:bot', chatId: 'oc_1' },
  };
  let bot = {
    id: 'bot', hostId: 'h1', name: 'Dev', handle: 'dev', agentId: 'claude-code',
    chatLevel: undefined,
    channels: { 'plugin:tg:bot': { enabled: true, maxLevel: 'write' } },
    chats: [mainChat, outsideGroup],
    defaultChatId: 'main',
  };
  const agentOptionsByHost = {
    h1: [
      { agentId: 'claude-code', config: [claudeMode], startMode: 'bypassPermissions' },
      { agentId: 'codex', config: [codexMode], startMode: 'read-only' },
      { agentId: 'kimi~work', config: [kimiMode] },
    ],
  };
  const lock = gate();
  const page = modePage('BotChatPage', lock, {
    store: { botById: () => bot, agentOptionsByHost, isHostConnected: () => true, hasCurrentBotList: () => true },
    currentChatId: 'main',
    keepFirstOptions: () => {},
    firstDraftId: 'draft-1',
  });

  // Unpinned personal chat inherits Claude startMode = bypassPermissions while pickedMode stays empty.
  assert.equal(page.effectiveModeValue(), 'bypassPermissions');
  assert.equal(page.pickedMode, '');
  assert.equal(page.firstModeMenuItems().find((item) => item.selected)?.key, 'mode-bypassPermissions');

  // Switching agent in composer follows Codex startMode = read-only.
  page.pickedAgentId = 'codex';
  assert.equal(page.effectiveModeValue(), 'read-only');
  assert.equal(page.firstModeMenuItems().find((item) => item.selected)?.key, 'mode-read-only');

  // Switching to Kimi preserves host-reported value.
  page.pickedAgentId = 'kimi~work';
  assert.equal(page.effectiveModeValue(), 'default');

  // Pinning Bot to read overrides Claude startMode = bypassPermissions AND host-reported bypassPermissions,
  // so picking Full access from the menu requires lock verification.
  page.pickedAgentId = '';
  claudeMode.value = 'bypassPermissions';
  bot = { ...bot, chatLevel: 'read' };
  assert.equal(page.effectiveModeValue(), 'default');
  assert.equal(page.firstModeMenuItems().find((item) => item.selected)?.key, 'mode-default');
  await page.pickFirstMode(claudeMode.choices[3]);
  assert.equal(lock.prompts, 1);
  assert.equal(page.pickedMode, '');

  // Outside group ignores startMode and caps at entry ceiling (claude-code gated write -> default).
  bot = { ...bot, chatLevel: undefined };
  page.currentChatId = 'grp';
  assert.equal(page.effectiveModeValue(), 'default');
});

async function followFixture(startMode = 'default') {
  const lock = { ...gate(), lockCount: 1, snapshot: () => ({ locked: lock.isLocked }) };
  const bot = { id: 'bot', hostId: 'h1', name: 'Helper', agentId: 'claude-code', chatLevel: 'read', grants: [], createdAt: 10 };
  const entry = { agentId: bot.agentId, config: [wireModeOption()], startMode };
  const dialogs = [];
  const sent = [];
  const { store } = openApp(new Map(), { securityLock: lock });
  const client = store.clients.get('h1');
  store.setHostRichAgents('h1', [{ id: entry.agentId, name: 'Claude Code', registered: true }]);
  store.connections.get('h1').connectionGeneration = 1;
  Object.assign(store, queuedSettings(), {
    online: true, connection: 1, textSizeIndex: 2,
    isHostConnected: () => store.online, hostById: () => ({ name: 'Home' }), botById: () => bot,
    hostConnectionGeneration: () => store.connection, agentNameForHost: () => 'Claude Code',
    updateBot: async (...args) => sent.push(args),
  });
  const login = store.agentLogins.get('h1').get(entry.agentId);
  client.call = async () => ({ agentStartOptions: [entry] });
  store.botListGeneration.set(client, store.hostWelcomeGeneration('h1'));
  await store.refreshAgentOptions('h1');
  let picker;
  const page = modePage('BotSettingsPage', lock, {
    store, SectionHeading() {}, AgentMenu() {}, ModelMenu() {}, EffortMenu() {},
    modelChoices: () => [], effortChoices: () => [],
    currentModelWords: () => ({ name: 'Agent default', origin: '' }),
    getUIContext: () => ({ showAlertDialog: dialog => dialogs.push(dialog) }),
  }, { BotGrantLevelPicker: props => { picker = props; }, ModelNameLine() {}, YuyuIcon() {} });
  page.build = page.ModelSection;
  const follow = () => controls(page).find(row => row.label === 'Follow agent default');
  const tap = async () => {
    const button = follow();
    assert.ok(button, textOn(page));
    button.press();
    await setImmediate();
  };
  return { page, lock, store, bot, entry, dialogs, sent, follow, tap, client, login, picker: () => picker };
}

test('Follow agent default clears only the pin and stays selected across agent changes', async () => {
  const { page, bot, sent, lock, tap, picker, follow } = await followFixture();
  await tap();
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].slice(0, 3), ['h1', 'bot', { chatLevel: null }]);
  assert.equal(sent[0][3](), true);
  assert.equal(lock.prompts, 0);
  delete bot.chatLevel;
  assert.equal(follow(), undefined);
  assert.equal(picker().selected, '');
  assert.ok(all(page, 'Row').some(c => c.accessibilitySelected?.[0]));
  bot.agentId = 'codex';
  assert.match(textOn(page), /Follow agent default/);
  assert.equal(follow(), undefined);
  assert.equal(picker().selected, '');
  assert.equal(sent.length, 1);
});

test('Follow agent default disables unavailable options without disabling fixed levels', async () => {
  const { store, entry, sent, picker, follow } = await followFixture();
  store.online = false;
  assert.equal(follow(), undefined);
  store.online = true;
  store.agentOptionsByHost.h1 = [];
  assert.equal(follow(), undefined);
  assert.equal(picker().disabled, false);
  picker().onSelect('commands');
  await setImmediate();
  assert.deepEqual(sent.pop()[2], { chatLevel: 'commands' });
  store.agentOptionsByHost.h1 = [entry];
  entry.config = [];
  entry.startMode = undefined;
  assert.equal(follow(), undefined);
  entry.config = [wireModeOption()];
  const press = follow().press;
  store.clients.get('h1').call = async () => { throw new Error('offline'); };
  assert.equal(await store.refreshAgentOptions('h1'), false);
  assert.equal(follow(), undefined);
  press();
  await setImmediate();
  assert.deepEqual(sent, []);
});

test('Follow agent default confirms and verifies Full access but still sends a clear', async () => {
  const { bot, entry, lock, dialogs, sent, tap } = await followFixture('dangerously-skip-permissions');
  await tap();
  assert.equal(lock.prompts, 0);
  assert.equal(sent.length, 0);
  dialogs.shift().primaryButton.action();
  await tap();
  dialogs.shift().secondaryButton.action();
  await setImmediate();
  assert.equal(lock.prompts, 1);
  assert.equal(sent.length, 0);
  lock.verified = true;
  await tap();
  dialogs.shift().secondaryButton.action();
  await setImmediate();
  assert.equal(lock.prompts, 2);
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0][2], { chatLevel: null });
  assert.equal(sent[0][3](), true);
  entry.startMode = 'default';
  assert.equal(sent[0][3](), false);
  bot.chatLevel = 'full';
  entry.startMode = 'dangerously-skip-permissions';
  await tap();
  assert.equal(dialogs.length, 0);
  assert.equal(lock.prompts, 2);
  assert.equal(sent.length, 2);
});

test('Follow agent default verifies an explicit Full access start even with incomplete cached choices', async () => {
  const f = await followFixture('bypassPermissions');
  f.entry.config[0].choices.pop();
  await f.tap();
  assert.equal(f.dialogs.length, 1);
  assert.deepEqual(f.sent, []);
  f.lock.verified = true;
  f.dialogs[0].secondaryButton.action();
  await setImmediate();
  assert.equal(f.lock.prompts, 1);
  assert.deepEqual(f.sent[0][2], { chatLevel: null });
  for (const [agent, mode] of [['codex~work', 'full_access'], ['kimi~work', 'auto'], ['codex', 'danger-full-access-ask']]) {
    assert.equal(kit.botChatDefault(agent, mode, [wireModeOption()]).full, true, mode);
  }
});

test('Follow agent default rejects merged events that disagree with the login list, including in the queue', async () => {
  for (const phase of ['refresh', 'queue']) {
    for (const missing of [true, false]) {
      const f = await followFixture();
      const change = async () => {
        const options = missing ? [] : [{ ...f.entry, startMode: 'dangerously-skip-permissions' }];
        f.client.call = async () => ({ agentStartOptions: options });
        const refreshing = f.store.refreshAgentOptions('h1');
        f.store.receiveUpdate('h1', { agentOptionChanged: f.entry });
        await refreshing;
      };
      const press = f.follow().press;
      if (phase === 'refresh') await change();
      else f.store.runQueuedBotAction = async (_, __, ___, ____, send) => { await change(); await send(); };
      press();
      await setImmediate();
      assert.deepEqual(f.sent, [], phase);
      assert.equal(f.lock.prompts, 0);
    }
  }
});

test('Follow agent default cannot overtake a later selection of the current fixed level', async () => {
  const f = await followFixture();
  const press = f.follow().press;
  const options = Promise.withResolvers();
  f.client.call = () => options.promise;
  const refreshing = f.store.refreshAgentOptions('h1');
  press();
  f.picker().onSelect('read');
  await setImmediate();
  options.resolve({ agentStartOptions: [f.entry] });
  await refreshing;
  await setImmediate();
  assert.deepEqual(f.sent.map(args => args[2]), [{ chatLevel: 'read' }]);
  assert.ok(f.follow());
});

test('Follow agent default cannot use removed options across a new login with the same ID', async () => {
  for (const mode of ['dangerously-skip-permissions', 'default']) {
    const f = await followFixture(mode);
    f.lock.verified = true;
    const press = f.follow().press;
    f.store.receiveUpdate('h1', { removedAgentId: f.entry.agentId });
    const afterRemoval = f.follow();
    assert.equal(f.picker().disabled, false);
    (afterRemoval?.press ?? press)();
    await setImmediate();
    f.store.receiveUpdate('h1', { richAgents: [{ ...f.login.agent, account: { id: 'B' } }] });
    await f.store.refreshAgentOptions('h1');
    f.dialogs[0]?.secondaryButton.action();
    await setImmediate();
    assert.equal(f.sent.length, 0);
    assert.equal(afterRemoval, undefined);
    assert.equal(f.dialogs.length, 0);
    assert.ok(f.follow());
  }
});

test('Follow agent default remains available on hosts without registration information', async () => {
  const f = followSettings('default');
  f.follow().press();
  await setImmediate();
  assert.deepEqual(f.sent, [{ chatLevel: null }]);
});

test('Follow agent default checks the same Bot, agent, default, lock and connection at every wait', async () => {
  for (const change of [
    f => { f.page.botId = 'other'; }, f => { f.bot.createdAt++; }, f => { f.bot.agentId = 'other'; },
    f => { f.bot.chatLevel = 'write'; }, f => { f.store.connection++; }, f => { f.lock.lockCount++; },
    f => { f.store.setHostRichAgents('h1', [{ id: f.entry.agentId, name: 'Other' }]); },
    f => {
      f.store.setHostRichAgents('h1', []);
      f.store.setHostRichAgents('h1', [f.login.agent]);
      f.store.agentLogins.get('h1').get(f.entry.agentId).listedOptions = f.entry;
    },
    f => { f.entry.startMode = 'auto'; }, f => { f.login.listedOptions = undefined; }, f => { f.store.online = false; },
  ]) {
    for (const phase of ['refresh', 'confirm', 'verify']) {
      const f = await followFixture('dangerously-skip-permissions');
      f.lock.verified = true;
      if (phase === 'refresh') {
        const press = f.follow().press;
        const refreshing = f.store.refreshAgentOptions('h1');
        change(f);
        press();
        await refreshing;
      } else await f.tap();
      if (phase === 'confirm') change(f);
      if (phase === 'verify') f.lock.mayChooseFullAccess = async () => { change(f); return true; };
      if (phase === 'refresh') assert.equal(f.dialogs.length, 0);
      else f.dialogs[0].secondaryButton.action();
      await setImmediate();
      assert.equal(f.sent.length, 0, phase + ' ' + change);
    }
  }
});

test('#2391: BotSettingsPage leaves all four chat-level buttons unselected and shows Follow agent default when chatLevel is unset', async () => {
  const lock = gate();
  const sent = [];
  let pickerProps = null;
  let bot = { id: 'bot', hostId: 'h1', name: 'Helper', agentId: 'claude-code', chatLevel: undefined, grants: [] };
  const page = modePage('BotSettingsPage', lock, {
    store: {
      isHostConnected: () => true, botById: () => bot, agentNameForHost: () => 'Claude Code',
      hostById: () => ({ name: 'Mac' }), hostConnectionGeneration: () => 1, textSizeIndex: 2,
      agentOptionsByHost: {}, hasCurrentBotDefaults: () => false,
      ...queuedSettings(),
      updateBot: async (...args) => sent.push(args),
    },
    SectionHeading() {}, AgentMenu() {}, ModelMenu() {}, EffortMenu() {},
    modelChoices: () => [], effortChoices: () => [],
    currentModelWords: () => ({ name: 'Agent default', origin: '' }),
    getUIContext: () => ({ showAlertDialog: (dialog) => dialog.secondaryButton.action() }),
  }, {
    BotGrantLevelPicker: (props) => { pickerProps = props; },
    ModelNameLine() {},
    YuyuIcon() {},
  });
  page.build = page.ModelSection;

  // Unset chatLevel -> none of the 4 levels selected, Follow agent default shown in EN & ZH.
  const enText = textOn(page);
  assert.equal(pickerProps.selected, '');
  assert.ok(enText.includes('Follow agent default'), `Expected Follow agent default in: ${enText}`);

  page.strings = { language: 'zh-CN' };
  page.lang = () => 'zh-CN';
  const zhText = textOn(page);
  assert.equal(pickerProps.selected, '');
  assert.ok(zhText.includes('跟随智能体默认'), `Expected 跟随智能体默认 in: ${zhText}`);

  // Tapping Full access when chatLevel is unset still prompts lock verification before updating.
  pickerProps.onSelect('full');
  await setImmediate();
  assert.equal(lock.prompts, 1);
  assert.equal(sent.length, 0);

  // Pinned chatLevel highlights that level and keeps Follow agent default available when options arrive.
  bot = { ...bot, chatLevel: 'write' };
  const pinnedText = textOn(page);
  assert.equal(pickerProps.selected, 'write');
  assert.ok(pinnedText.includes('跟随智能体默认'));
});

test('BotChatPage clears picked options on target switch when the new Bot list has not arrived', async () => {
  const lock = gate();
  lock.verified = true;
  const bots = new Map([
    ['h1/bot-a', { id: 'bot-a', name: 'Bot A', agentId: 'claude-code', model: 'sonnet', effort: 'medium' }],
  ]);
  const optionsByDraft = new Map([
    ['h1/bot-chat/bot-c/main', { agentId: 'codex', model: 'o3', effort: 'low', mode: 'auto' }],
  ]);
  const textsByDraft = new Map();
  const sent = [];
  const mode = wireModeOption('default');
  const box = {
    items: [],
    room: 4,
    ready: true,
    records: () => [],
    take: () => [],
    releaseTiles: () => {},
    putBack: () => {},
    confirm: async () => {},
  };
  const store = {
    activeSessionId: '',
    activeThread: {},
    activeHost: {},
    agentOptionsByHost: {
      h1: [{ agentId: 'claude-code', config: [mode] }, { agentId: 'codex', config: [mode] }],
      h2: [{ agentId: 'codex', config: [mode] }],
    },
    botById: (hostId, botId) => bots.get(`${hostId}/${botId}`),
    firstSendGuard: () => () => true,
    firstDraftKey: (id) => id,
    draftOptions: (id) => optionsByDraft.get(id),
    setDraftOptions: (id, opts) => { if (opts === undefined) optionsByDraft.delete(id); else optionsByDraft.set(id, { ...opts }); },
    draftText: (id) => textsByDraft.get(id) ?? '',
    setDraft: (id, text) => { textsByDraft.set(id, text); },
    openDraftBox: () => box,
    closeDraftBox: () => {},
    draftIsUnsure: () => false,
    isHostConnected: () => true,
    checkPendingSend: () => {},
    botAppear: () => {},
    pendingBotShareSave: () => undefined,
    botFirstDraft: () => undefined,
    waitingBotWorkItems: () => [],
    refreshAgentOptions: async () => {},
    refreshPendingBotAsks: () => {},
    canUpload: () => false,
    prepareDraftSend: () => true,
    startSend: () => ({ send: { requestId: 'req-1' } }),
    consumeBotShare: () => {},
    sendBotMain: async (hostId, botId, text, _records, start) => {
      sent.push({ hostId, botId, text, start });
      return { sessionId: 's-1' };
    },
    sendBotChat: async (hostId, botId, _chatId, text, _records, start) => {
      sent.push({ hostId, botId, text, start });
      return { sessionId: 's-1' };
    },
    firstSendAnswered: () => {},
    openSession: async () => {},
    moveFirstDraft: async () => {},
    moveBotFirstDraft: async () => {},
  };

  const page = modePage('BotChatPage', lock, {
    store,
    hostId: 'h1',
    botId: 'bot-a',
    chatId: 'main',
  }, {
    firstMessageDraftId: (hostId, botId, chatId) => `${hostId}/bot-chat/${botId}/${chatId}`,
    PendingActionTracker: class {
      isGroupPending() { return false; }
      async run(_key, fn) { await fn(); return { status: 'completed' }; }
      dispose() {}
    },
  });

  // 1. Open Bot A and explicitly pick Full access + custom model/effort.
  page.aboutToAppear();
  page.pickedAgentId = 'claude-code';
  page.pickedModel = 'opus';
  page.pickedEffort = 'high';
  await page.pickFirstMode({ value: 'dangerously-skip-permissions', name: 'Full access' });
  assert.equal(page.pickedMode, 'dangerously-skip-permissions');

  // 2. Switch to Bot B on another host before Bot B's list arrives (no saved draft options).
  page.hostId = 'h2';
  page.botId = 'bot-b';
  page.onTargetChanged();
  assert.equal(page.pickedAgentId, '');
  assert.equal(page.pickedModel, '');
  assert.equal(page.pickedEffort, '');
  assert.equal(page.pickedMode, '');

  // 3. When Bot B's list arrives late without a manual pick, defaults stay unpicked and send omits overrides.
  bots.set('h2/bot-b', { id: 'bot-b', name: 'Bot B', agentId: 'codex', model: 'gpt-5', effort: 'high' });
  page.onStoreChanged();
  assert.equal(page.pickedAgentId, '');
  assert.equal(page.pickedModel, '');
  assert.equal(page.pickedEffort, '');
  assert.equal(page.pickedMode, '');
  assert.equal(page.effectiveAgentId(), 'codex');
  assert.equal(page.effectiveModel(), 'gpt-5');
  assert.equal(page.effectiveEffort(), 'high');
  await page.sendFirstMessage('hello bot b');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].botId, 'bot-b');
  assert.equal(sent[0].start.agentId, undefined);
  assert.equal(sent[0].start.model, undefined);
  assert.equal(sent[0].start.effort, undefined);
  assert.equal(sent[0].start.mode, undefined);

  // 4. Switch to Bot D before its list arrives, manually pick a mode, then Bot D's list arrives late:
  //    the manual pick must not be overwritten.
  page.hostId = 'h2';
  page.botId = 'bot-d';
  page.onTargetChanged();
  assert.equal(page.pickedMode, '');
  await page.pickFirstMode({ value: 'auto', name: 'Auto' });
  assert.equal(page.pickedMode, 'auto');
  bots.set('h2/bot-d', { id: 'bot-d', name: 'Bot D', agentId: 'codex', model: 'gpt-5', effort: 'medium' });
  page.onStoreChanged();
  assert.equal(page.pickedMode, 'auto');

  // 5. Switch to Bot C (which has its own saved draft options, even before its list arrives):
  //    its own draft options restore and survive the late list arrival.
  page.hostId = 'h1';
  page.botId = 'bot-c';
  page.onTargetChanged();
  assert.equal(page.pickedAgentId, 'codex');
  assert.equal(page.pickedModel, 'o3');
  assert.equal(page.pickedEffort, 'low');
  assert.equal(page.pickedMode, 'auto');
  bots.set('h1/bot-c', { id: 'bot-c', name: 'Bot C', agentId: 'claude-code', model: 'sonnet', effort: 'medium' });
  page.onStoreChanged();
  assert.equal(page.pickedAgentId, 'codex');
  assert.equal(page.pickedModel, 'o3');
  assert.equal(page.pickedEffort, 'low');
  assert.equal(page.pickedMode, 'auto');

  // 6. Switching only hostId (same botId/chatId) with BotChatPage's @Watch also clears prior picks.
  const botChatSrc = readFileSync(new URL('../main/ets/pages/BotChatPage.ets', import.meta.url), 'utf8');
  assert.match(botChatSrc, /@Prop\s+@Watch\('onTargetChanged'\)\s+hostId:\s*string;/);
  page.hostId = 'h2';
  page.onTargetChanged();
  assert.equal(page.pickedAgentId, '');
  assert.equal(page.pickedMode, '');
});


function makeBotChatTestPage(opts = {}) {
  const lock = opts.lock ?? gate();
  if (opts.lock === undefined) lock.enabled = false;
  const bots = opts.bots ?? new Map();
  const optionsByDraft = opts.optionsByDraft ?? new Map();
  const textsByDraft = opts.textsByDraft ?? new Map();
  const sent = [];
  const box = {
    items: [], room: 4, ready: true,
    records: () => [], take: () => [], releaseTiles: () => {}, putBack: () => {}, confirm: async () => {},
  };
  const store = {
    activeSessionId: '',
    activeThread: {},
    activeHost: {},
    agentOptionsByHost: opts.agentOptionsByHost ?? {},
    hostAgentsByHost: opts.hostAgentsByHost ?? {},
    botById: (hostId, botId) => bots.get(`${hostId}/${botId}`),
    firstSendGuard: () => () => true,
    firstDraftKey: (id) => id,
    draftOptions: (id) => optionsByDraft.get(id),
    setDraftOptions: (id, value) => {
      if (value === undefined) optionsByDraft.delete(id);
      else optionsByDraft.set(id, { ...value });
    },
    flushDraft: () => {},
    draftText: (id) => textsByDraft.get(id) ?? '',
    setDraft: (id, text) => { textsByDraft.set(id, text); },
    openDraftBox: () => box,
    closeDraftBox: () => {},
    draftIsUnsure: () => false,
    hasCurrentBotList: () => true,
    isHostConnected: () => true,
    checkPendingSend: () => {},
    botAppear: () => {},
    botDisappear: () => {},
    pendingBotShareSave: () => undefined,
    botFirstDraft: () => undefined,
    waitingBotWorkItems: () => [],
    refreshAgentOptions: async () => {},
    refreshPendingBotAsks: () => {},
    canUpload: () => false,
    prepareDraftSend: () => true,
    startSend: () => ({ send: { requestId: 'req-1' } }),
    consumeBotShare: () => {},
    sendBotMain: async (hostId, botId, text, _records, start) => {
      sent.push({ kind: 'main', hostId, botId, text, start });
      return { sessionId: 's-1' };
    },
    sendBotChat: async (hostId, botId, chatId, text, _records, start) => {
      sent.push({ kind: 'chat', hostId, botId, chatId, text, start });
      return { sessionId: 's-1' };
    },
    firstSendAnswered: () => {},
    openSession: async () => {},
    moveFirstDraft: async () => {},
    moveBotFirstDraft: async () => {},
    agentNameForHost: (_hostId, agentId) => agentId,
    modelWordsFor: (_hostId, _agentId, model) => kit.modelNameOnly(model),
    ...(opts.storeExtra ?? {}),
  };

  const { modeIconOf, isFullAccessMode } = load('components/ModeMenuCard.ets', {
    ...kit,
    scaledFont: (n) => n,
  });

  const lang = opts.lang ?? 'en';
  const page = modePage('BotChatPage', lock, {
    store,
    hostId: opts.hostId ?? 'h1',
    botId: opts.botId ?? 'bot-a',
    chatId: opts.chatId ?? 'main',
    strings: { language: lang },
    lang: () => page.strings.language,
  }, {
    firstMessageDraftId: (hostId, botId, chatId) => `${hostId}/bot-chat/${botId}/${chatId}`,
    botV2Strings: (l) => ({
      permissionMode: l === 'zh-CN' ? '权限模式' : 'Permission mode',
      botChatModeFooter: 'footer',
    }),
    modeIconOf,
    isFullAccessMode,
    PendingActionTracker: class {
      isGroupPending() { return false; }
      async run(_key, fn) { await fn(); return { status: 'completed' }; }
      dispose() {}
    },
  });
  return { page, bots, optionsByDraft, textsByDraft, sent, lock, modeIconOf, isFullAccessMode };
}

test('BotChatPage follows updated Bot defaults across two lists unless manually picked, and typing never freezes defaults', async () => {
  const claudeChoices = [
    { value: 'default', name: 'Ask' },
    { value: 'acceptEdits', name: 'Accept edits' },
    { value: 'auto', name: 'Auto' },
    { value: 'bypassPermissions', name: 'Full access' },
  ];
  const codexChoices = [
    { value: 'read-only', name: 'Read-only' },
    { value: 'workspace-write', name: 'Workspace write' },
    { value: 'agent', name: 'Agent' },
    { value: 'agent-full-access', name: 'Full access' },
  ];
  const effortCfg = {
    id: 'thought_level',
    name: 'Effort',
    category: 'thought_level',
    type: 'select',
    value: 'medium',
    choices: [
      { value: 'low', name: 'Low' },
      { value: 'medium', name: 'Medium' },
      { value: 'high', name: 'High' },
    ],
  };
  const agentOptionsByHost = {
    h1: [
      {
        agentId: 'claude-code',
        startMode: 'bypassPermissions',
        config: [
          { id: 'mode', name: 'Mode', category: 'mode', type: 'select', value: 'default', choices: claudeChoices },
          effortCfg,
        ],
      },
      {
        agentId: 'codex',
        startMode: 'workspace-write',
        config: [
          { id: 'mode', name: 'Mode', category: 'mode', type: 'select', value: 'workspace-write', choices: codexChoices },
          effortCfg,
        ],
      },
    ],
  };

  // Scenario A: Target opens before list arrives -> list #1 arrives with Agent A (claude-code, full access)
  // -> user types draft text (not a manual pick) -> list #2 updates same Bot to Agent B (codex, workspace-write).
  // Page follows B, draft options remain unset, and first send omits agentId/model/effort/mode so host uses B.
  const { page, bots, optionsByDraft, sent } = makeBotChatTestPage({ agentOptionsByHost });
  page.aboutToAppear();
  assert.equal(page.effectiveAgentId(), '');
  assert.equal(page.effectiveModeValue(), '');

  bots.set('h1/bot-a', { id: 'bot-a', name: 'Alpha', agentId: 'claude-code', model: 'opus', effort: 'high' });
  page.onStoreChanged();
  assert.equal(page.pickedAgentId, '');
  assert.equal(page.pickedModel, '');
  assert.equal(page.pickedEffort, '');
  assert.equal(page.pickedMode, '');
  assert.equal(page.effectiveAgentId(), 'claude-code');
  assert.equal(page.effectiveModel(), 'opus');
  assert.equal(page.effectiveEffort(), 'high');
  assert.equal(page.effectiveModeValue(), 'bypassPermissions');

  // Typing text alone must NOT freeze auto defaults into picked* or draft options.
  page.setFirstDraft('draft before agent swap');
  assert.equal(page.pickedAgentId, '');
  assert.equal(optionsByDraft.get('h1/bot-chat/bot-a/main'), undefined);

  // Second list arrives for the SAME target with Agent B (codex).
  bots.set('h1/bot-a', { id: 'bot-a', name: 'Alpha', agentId: 'codex', model: 'gpt-5', effort: 'low' });
  page.onStoreChanged();
  assert.equal(page.pickedAgentId, '');
  assert.equal(page.pickedModel, '');
  assert.equal(page.pickedEffort, '');
  assert.equal(page.effectiveAgentId(), 'codex');
  assert.equal(page.effectiveModel(), 'gpt-5');
  assert.equal(page.effectiveEffort(), 'low');
  assert.equal(page.effectiveModeValue(), 'workspace-write');
  assert.equal(page.firstEffortMenuItems().find((i) => i.key === 'eff-low')?.selected, true);

  await page.sendFirstMessage('draft before agent swap');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].start.agentId, undefined);
  assert.equal(sent[0].start.model, undefined);
  assert.equal(sent[0].start.effort, undefined);
  assert.equal(sent[0].start.mode, undefined);

  // Scenario B: User manually picks Agent A + model; second list updates Bot to Agent B -> manual pick A is preserved.
  const manual = makeBotChatTestPage({ agentOptionsByHost });
  manual.bots.set('h1/bot-a', { id: 'bot-a', name: 'Alpha', agentId: 'claude-code', model: 'opus', effort: 'high' });
  manual.page.aboutToAppear();
  manual.page.pickedAgentId = 'claude-code';
  manual.page.pickedModel = 'opus';
  manual.page.keepFirstOptions();
  assert.deepEqual(manual.optionsByDraft.get('h1/bot-chat/bot-a/main'), {
    agentId: 'claude-code',
    model: 'opus',
    effort: '',
    mode: '',
  });

  manual.bots.set('h1/bot-a', { id: 'bot-a', name: 'Alpha', agentId: 'codex', model: 'gpt-5', effort: 'low' });
  manual.page.onStoreChanged();
  assert.equal(manual.page.pickedAgentId, 'claude-code');
  assert.equal(manual.page.pickedModel, 'opus');
  assert.equal(manual.page.effectiveAgentId(), 'claude-code');
  assert.equal(manual.page.effectiveModel(), 'opus');

  await manual.page.sendFirstMessage('keep manual pick');
  assert.equal(manual.sent.length, 1);
  assert.equal(manual.sent[0].start.agentId, 'claude-code');
  assert.equal(manual.sent[0].start.model, 'opus');
  assert.equal(manual.sent[0].start.effort, undefined);
  assert.equal(manual.sent[0].start.mode, undefined);
});

test('resolveBotEmptyPermissionMode aligns with desktop rules across harnesses, inheritance, pins, ceilings, and fallbacks', () => {
  const resolveMode = ({ agentId, bot, chat, choices, explicitMode, agentStartMode, fallbackValue }) =>
    kit.resolveBotEmptyPermissionMode(agentId, bot, chat, choices, explicitMode, agentStartMode, fallbackValue ?? '');
  const mk = (values) => values.map((value) => ({ value, name: value }));
  const MAIN_CHAT = { id: 'main', kind: 'main', title: '', archived: false, createdAt: 1, updatedAt: 1 };
  const USER_CHAT = { id: 'u1', kind: 'user', title: '', archived: false, createdAt: 1, updatedAt: 1 };
  const CHANNEL_DM = {
    id: 'ch-dm',
    kind: 'channel',
    title: '',
    archived: false,
    createdAt: 1,
    updatedAt: 1,
    channel: { channelKey: 'tg', direct: true },
  };
  const CHANNEL_GROUP = {
    id: 'ch-grp',
    kind: 'channel',
    title: '',
    archived: false,
    createdAt: 1,
    updatedAt: 1,
    channel: { channelKey: 'tg', direct: false },
  };
  const CLAUDE_CHOICES = mk(['default', 'acceptEdits', 'plan', 'auto', 'bypassPermissions']);
  const CLAUDE_NO_FULL = mk(['default', 'acceptEdits', 'plan', 'auto']);
  const CODEX_CHOICES = mk(['read-only', 'workspace-write', 'agent', 'agent-full-access']);
  const CODEX_NO_FULL = mk(['read-only', 'workspace-write', 'agent']);
  const PI_CHOICES = mk(['default', 'accept-edits', 'auto', 'plan', 'full-access']);
  const AGY_CHOICES = mk(['default', 'accept-edits', 'auto', 'plan', 'dangerously-skip-permissions']);
  const GROK_CHOICES = mk(['default', 'auto', 'plan', 'bypassPermissions']);
  const DEEPSEEK_CHOICES = mk(['plan', 'read-only', 'workspace-write', 'danger-full-access']);
  const QODER_CHOICES = mk(['default', 'acceptEdits', 'auto', 'yolo']);
  const OPENCODE_CHOICES = mk(['plan', 'build']);
  const KIMI_CHOICES = mk(['default', 'yolo', 'auto']);

  // Kimi keeps host fallback until explicit pick.
  assert.equal(resolveMode({
    agentId: 'kimi', bot: { chatLevel: 'commands' }, chat: MAIN_CHAT, choices: KIMI_CHOICES, fallbackValue: 'default',
  }), 'default');
  assert.equal(resolveMode({
    agentId: 'kimi', bot: { chatLevel: 'full' }, chat: MAIN_CHAT, choices: KIMI_CHOICES, fallbackValue: 'default',
  }), 'default');
  assert.equal(resolveMode({
    agentId: 'kimi', bot: { chatLevel: 'commands' }, chat: MAIN_CHAT, choices: KIMI_CHOICES, explicitMode: 'auto', fallbackValue: 'default',
  }), 'auto');
  assert.equal(resolveMode({
    agentId: 'kimi', bot: { chatLevel: 'commands' }, chat: MAIN_CHAT, choices: KIMI_CHOICES, explicitMode: 'yolo', fallbackValue: 'default',
  }), 'yolo');

  // Claude Code: unset pins -> gated asking mode ('default'), not stale fallback.
  assert.equal(resolveMode({
    agentId: 'claude-code', bot: {}, chat: MAIN_CHAT, choices: CLAUDE_CHOICES, fallbackValue: 'acceptEdits',
  }), 'default');
  // Inherits agentStartMode when personal chat has no Bot/chat level pin.
  assert.equal(resolveMode({
    agentId: 'claude-code', bot: {}, chat: USER_CHAT, choices: CLAUDE_CHOICES, agentStartMode: 'bypassPermissions', fallbackValue: 'default',
  }), 'bypassPermissions');
  // Normalizes cross-agent full-access alias.
  assert.equal(resolveMode({
    agentId: 'claude-code', bot: {}, chat: MAIN_CHAT, choices: CLAUDE_CHOICES, agentStartMode: 'full-access', fallbackValue: 'default',
  }), 'bypassPermissions');
  // Clamps inherited full-access when host omits full-access choice.
  assert.equal(resolveMode({
    agentId: 'claude-code', bot: {}, chat: MAIN_CHAT, choices: CLAUDE_NO_FULL, agentStartMode: 'bypassPermissions', fallbackValue: 'default',
  }), 'auto');
  // Bot chatLevel pin and chat.level pin override agentStartMode.
  assert.equal(resolveMode({
    agentId: 'claude-code', bot: { chatLevel: 'commands' }, chat: MAIN_CHAT, choices: CLAUDE_CHOICES, agentStartMode: 'bypassPermissions', fallbackValue: 'bypassPermissions',
  }), 'default');
  assert.equal(resolveMode({
    agentId: 'claude-code', bot: {}, chat: { ...USER_CHAT, level: 'write' }, choices: CLAUDE_CHOICES, agentStartMode: 'bypassPermissions', fallbackValue: 'bypassPermissions',
  }), 'default');
  // Explicit bot.chatLevel: 'full' resolves to Full access even when agentStartMode and cfg.value are 'default'.
  assert.equal(resolveMode({
    agentId: 'claude-code', bot: { chatLevel: 'full' }, chat: MAIN_CHAT, choices: CLAUDE_CHOICES, agentStartMode: 'default', fallbackValue: 'default',
  }), 'bypassPermissions');
  // Explicit bot.chatLevel: 'full' clamps to 'auto' when host omits Full access.
  assert.equal(resolveMode({
    agentId: 'claude-code', bot: { chatLevel: 'full' }, chat: MAIN_CHAT, choices: CLAUDE_NO_FULL, fallbackValue: 'default',
  }), 'auto');
  // Explicit composer pick wins over both bot.chatLevel and agentStartMode.
  assert.equal(resolveMode({
    agentId: 'claude-code', bot: { chatLevel: 'read' }, chat: MAIN_CHAT, choices: CLAUDE_CHOICES, explicitMode: 'acceptEdits', agentStartMode: 'bypassPermissions', fallbackValue: 'default',
  }), 'acceptEdits');
  // Channel DM and outside group never inherit agentStartMode; outside group caps explicitMode to ceiling.
  assert.equal(resolveMode({
    agentId: 'claude-code', bot: {}, chat: CHANNEL_DM, choices: CLAUDE_CHOICES, agentStartMode: 'bypassPermissions', fallbackValue: 'bypassPermissions',
  }), 'default');
  assert.equal(resolveMode({
    agentId: 'claude-code', bot: {}, chat: CHANNEL_GROUP, choices: CLAUDE_CHOICES, explicitMode: 'bypassPermissions', agentStartMode: 'bypassPermissions', fallbackValue: 'bypassPermissions',
  }), 'default');
  assert.equal(resolveMode({
    agentId: 'claude-code',
    bot: { channels: { tg: { enabled: true, maxLevel: 'write' } } },
    chat: CHANNEL_GROUP,
    choices: CLAUDE_CHOICES,
    explicitMode: 'acceptEdits',
    fallbackValue: 'default',
  }), 'acceptEdits');

  // Codex & Pi gated harnesses.
  assert.equal(resolveMode({
    agentId: 'codex', bot: {}, chat: MAIN_CHAT, choices: CODEX_CHOICES, fallbackValue: 'agent',
  }), 'workspace-write');
  assert.equal(resolveMode({
    agentId: 'codex', bot: { chatLevel: 'read' }, chat: MAIN_CHAT, choices: CODEX_CHOICES, agentStartMode: 'agent-full-access', fallbackValue: 'agent-full-access',
  }), 'read-only');
  assert.equal(resolveMode({
    agentId: 'codex', bot: {}, chat: MAIN_CHAT, choices: CODEX_CHOICES, agentStartMode: 'agent-full-access', fallbackValue: 'workspace-write',
  }), 'agent-full-access');
  assert.equal(resolveMode({
    agentId: 'codex', bot: {}, chat: MAIN_CHAT, choices: CODEX_NO_FULL, agentStartMode: 'agent-full-access', fallbackValue: 'workspace-write',
  }), 'agent');
  // danger-full-access-ask must NOT be mistaken for Full access on Codex.
  assert.equal(resolveMode({
    agentId: 'codex',
    bot: { chatLevel: 'full' },
    chat: MAIN_CHAT,
    choices: mk(['read-only', 'workspace-write', 'danger-full-access-ask', 'agent-full-access']),
    fallbackValue: 'workspace-write',
  }), 'agent-full-access');
  assert.equal(resolveMode({
    agentId: 'pi', bot: {}, chat: MAIN_CHAT, choices: PI_CHOICES, fallbackValue: 'auto',
  }), 'default');
  assert.equal(resolveMode({
    agentId: 'pi', bot: {}, chat: MAIN_CHAT, choices: PI_CHOICES, agentStartMode: 'full-access', fallbackValue: 'default',
  }), 'full-access');

  // Non-gated ranked & unranked harnesses.
  assert.equal(resolveMode({
    agentId: 'antigravity', bot: {}, chat: MAIN_CHAT, choices: AGY_CHOICES, fallbackValue: 'default',
  }), 'auto');
  assert.equal(resolveMode({
    agentId: 'antigravity', bot: { chatLevel: 'write' }, chat: MAIN_CHAT, choices: AGY_CHOICES, agentStartMode: 'dangerously-skip-permissions', fallbackValue: 'dangerously-skip-permissions',
  }), 'accept-edits');
  assert.equal(resolveMode({
    agentId: 'antigravity', bot: {}, chat: MAIN_CHAT, choices: AGY_CHOICES, agentStartMode: 'full-access', fallbackValue: 'default',
  }), 'dangerously-skip-permissions');
  assert.equal(resolveMode({
    agentId: 'grok', bot: { chatLevel: 'write' }, chat: MAIN_CHAT, choices: GROK_CHOICES, agentStartMode: 'bypassPermissions', fallbackValue: 'bypassPermissions',
  }), 'default');
  assert.equal(resolveMode({
    agentId: 'deepseek', bot: { chatLevel: 'commands' }, chat: MAIN_CHAT, choices: DEEPSEEK_CHOICES, fallbackValue: 'read-only',
  }), 'workspace-write');
  assert.equal(resolveMode({
    agentId: 'qoder', bot: { chatLevel: 'full' }, chat: MAIN_CHAT, choices: QODER_CHOICES, fallbackValue: 'default',
  }), 'yolo');
  assert.equal(resolveMode({
    agentId: 'opencode', bot: { chatLevel: 'read' }, chat: MAIN_CHAT, choices: OPENCODE_CHOICES, fallbackValue: 'build',
  }), 'plan');
  assert.equal(resolveMode({
    agentId: 'opencode', bot: {}, chat: MAIN_CHAT, choices: OPENCODE_CHOICES, fallbackValue: 'plan',
  }), 'build');

  // Missing Bot record or unresolvable unranked full-access never misreports a stricter asking mode.
  assert.equal(resolveMode({
    agentId: 'claude-code', bot: undefined, chat: undefined, choices: CLAUDE_CHOICES, fallbackValue: 'default',
  }), '');
  assert.equal(resolveMode({
    agentId: 'custom-unranked',
    bot: { chatLevel: 'full' },
    chat: MAIN_CHAT,
    choices: mk(['default', 'custom-power']),
    fallbackValue: 'default',
  }), '');
});

test('BotChatPage displays Full access consistently when Bot chatLevel is full without manual pick, and omits mode on send', async () => {
  const lock = gate();
  const choices = [
    { value: 'default', name: 'Ask', nameMessage: { key: 'mode.ask', params: {} } },
    { value: 'acceptEdits', name: 'Accept edits' },
    { value: 'auto', name: 'Auto' },
    { value: 'bypassPermissions', name: 'Full access' },
  ];
  const agentOptionsByHost = {
    h1: [{
      agentId: 'claude-code',
      config: [{ id: 'mode', name: 'Mode', category: 'mode', type: 'select', value: 'default', choices }],
    }],
  };
  const { page, bots, optionsByDraft, sent, modeIconOf, isFullAccessMode } = makeBotChatTestPage({
    lock,
    agentOptionsByHost,
  });
  bots.set('h1/bot-a', {
    id: 'bot-a',
    name: 'FullBot',
    agentId: 'claude-code',
    chatLevel: 'full',
  });
  page.aboutToAppear();

  // All 4 display places use the single resolved mode ('bypassPermissions'):
  // 1. Value & text label
  assert.equal(page.effectiveModeValue(), 'bypassPermissions');
  assert.equal(page.effectiveModeName(), 'Full access');
  assert.equal(page.effectiveModeLabel(), 'Full access');
  // 2. Icon & full-access red tint
  assert.equal(modeIconOf(page.effectiveModeValue(), page.effectiveModeName(), page.effectiveAgentId()), 'alert');
  assert.equal(isFullAccessMode(page.effectiveModeValue(), page.effectiveModeName(), page.effectiveAgentId()), true);
  // 3. Checked item in mode menu
  const items = page.firstModeMenuItems();
  assert.equal(items.find((i) => i.key === 'mode-bypassPermissions')?.selected, true);
  assert.equal(items.find((i) => i.key === 'mode-default')?.selected, false);
  // 4. Pre-pick comparison in pickFirstMode: already Full access, so re-tapping Full access does not prompt,
  //    but switching down to Ask and then back to Full access DOES prompt.
  assert.equal(page.pickedMode, '');
  assert.equal(optionsByDraft.get('h1/bot-chat/bot-a/main'), undefined);

  // Sending without manual pick must NOT write display mode to pickedMode, draft, or start params.
  page.setFirstDraft('run full bot');
  assert.equal(page.pickedMode, '');
  assert.equal(optionsByDraft.get('h1/bot-chat/bot-a/main'), undefined);
  await page.sendFirstMessage('run full bot');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].start.mode, undefined);
  assert.equal(sent[0].start.agentId, undefined);
  assert.equal(page.pickedMode, '');

  // Verify pre-pick comparison #4 directly on a fresh blank chat:
  // Re-tapping the already-checked inferred Full access is a no-op (no prompt, no manual pick,
  // no draft override, and first send still omits mode/agentId).
  const check = makeBotChatTestPage({ lock: gate(), agentOptionsByHost });
  check.bots.set('h1/bot-a', { id: 'bot-a', name: 'FullBot', agentId: 'claude-code', chatLevel: 'full' });
  check.page.aboutToAppear();
  await check.page.pickFirstMode(choices[3]);
  assert.equal(check.lock.prompts, 0);
  assert.equal(check.page.pickedMode, '');
  assert.equal(check.page.pickedAgentId, '');
  assert.equal(check.optionsByDraft.get('h1/bot-chat/bot-a/main'), undefined);
  await check.page.sendFirstMessage('inferred full no-op');
  assert.equal(check.sent.length, 1);
  assert.equal(check.sent[0].start.mode, undefined);
  assert.equal(check.sent[0].start.agentId, undefined);

  // Downgrading to Ask binds the pick to the current agent; upgrading back to Full access prompts.
  const downgrade = makeBotChatTestPage({ lock: gate(), agentOptionsByHost });
  downgrade.bots.set('h1/bot-a', { id: 'bot-a', name: 'FullBot', agentId: 'claude-code', chatLevel: 'full' });
  downgrade.page.aboutToAppear();
  await downgrade.page.pickFirstMode(choices[0]);
  assert.equal(downgrade.page.pickedAgentId, 'claude-code');
  assert.equal(downgrade.page.pickedMode, 'default');
  assert.equal(downgrade.page.effectiveModeValue(), 'default');
  await downgrade.page.pickFirstMode(choices[3]);
  assert.equal(downgrade.lock.prompts, 1);
  assert.equal(downgrade.page.pickedMode, 'default');
  assert.equal(downgrade.page.pickedAgentId, 'claude-code');
});

test('BotChatPage displays inherited agent startMode without writing it to start params, and respects pins and unresolved fallback', async () => {
  const choices = [
    { value: 'default', name: 'Ask' },
    { value: 'acceptEdits', name: 'Accept edits' },
    { value: 'auto', name: 'Auto' },
    { value: 'bypassPermissions', name: 'Full access' },
  ];
  const agentOptionsByHost = {
    h1: [{
      agentId: 'claude-code',
      startMode: 'bypassPermissions',
      config: [{ id: 'mode', name: 'Mode', category: 'mode', type: 'select', value: 'default', choices }],
    }],
  };

  // 1. Personal blank chat with no Bot/chat level pin inherits agent startMode ('bypassPermissions').
  const { page, bots, optionsByDraft, sent, lock, modeIconOf, isFullAccessMode } = makeBotChatTestPage({
    lock: gate(),
    agentOptionsByHost,
  });
  bots.set('h1/bot-a', {
    id: 'bot-a',
    name: 'InheritBot',
    agentId: 'claude-code',
    chats: [{ id: 'main', kind: 'main', title: '', archived: false, createdAt: 1, updatedAt: 1 }],
  });
  page.aboutToAppear();

  assert.equal(page.effectiveModeValue(), 'bypassPermissions');
  assert.equal(page.effectiveModeLabel(), 'Full access');
  assert.equal(modeIconOf(page.effectiveModeValue(), page.effectiveModeName(), page.effectiveAgentId()), 'alert');
  assert.equal(isFullAccessMode(page.effectiveModeValue(), page.effectiveModeName(), page.effectiveAgentId()), true);
  assert.equal(page.firstModeMenuItems().find((i) => i.key === 'mode-bypassPermissions')?.selected, true);
  assert.equal(page.firstModeMenuItems().find((i) => i.key === 'mode-default')?.selected, false);
  assert.equal(page.pickedMode, '');
  assert.equal(optionsByDraft.get('h1/bot-chat/bot-a/main'), undefined);

  await page.sendFirstMessage('use inherited startMode');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].start.mode, undefined);
  assert.equal(sent[0].start.agentId, undefined);

  // 2. Pinning bot.chatLevel to 'commands' overrides startMode back to gated Ask ('default') across all 4 places.
  bots.set('h1/bot-a', {
    id: 'bot-a',
    name: 'InheritBot',
    agentId: 'claude-code',
    chatLevel: 'commands',
    chats: [{ id: 'main', kind: 'main', title: '', archived: false, createdAt: 1, updatedAt: 1 }],
  });
  assert.equal(page.effectiveModeValue(), 'default');
  assert.equal(page.effectiveModeLabel(), 'Ask');
  assert.equal(modeIconOf(page.effectiveModeValue(), page.effectiveModeName(), page.effectiveAgentId()), 'shield');
  assert.equal(isFullAccessMode(page.effectiveModeValue(), page.effectiveModeName(), page.effectiveAgentId()), false);
  assert.equal(page.firstModeMenuItems().find((i) => i.key === 'mode-default')?.selected, true);
  assert.equal(page.firstModeMenuItems().find((i) => i.key === 'mode-bypassPermissions')?.selected, false);
  // Pre-pick comparison sees 'default', so picking Full access prompts verification.
  await page.pickFirstMode(choices[3]);
  assert.equal(lock.prompts, 1);
  assert.equal(page.pickedMode, '');

  // 2b. When host does not offer Full access in choices, inherited startMode clamps to 'auto'
  //     across all 4 places while start.mode stays undefined.
  const clamped = makeBotChatTestPage({
    lock: gate(),
    agentOptionsByHost: {
      h1: [{
        agentId: 'claude-code',
        startMode: 'bypassPermissions',
        config: [{ id: 'mode', name: 'Mode', category: 'mode', type: 'select', value: 'default', choices: choices.slice(0, 3) }],
      }],
    },
  });
  clamped.bots.set('h1/bot-a', {
    id: 'bot-a',
    name: 'ClampedBot',
    agentId: 'claude-code',
    chats: [{ id: 'main', kind: 'main', title: '', archived: false, createdAt: 1, updatedAt: 1 }],
  });
  clamped.page.aboutToAppear();
  assert.equal(clamped.page.effectiveModeValue(), 'auto');
  assert.equal(clamped.page.effectiveModeLabel(), 'Auto');
  assert.equal(clamped.modeIconOf(clamped.page.effectiveModeValue(), clamped.page.effectiveModeName(), clamped.page.effectiveAgentId()), 'shield-check');
  assert.equal(clamped.isFullAccessMode(clamped.page.effectiveModeValue(), clamped.page.effectiveModeName(), clamped.page.effectiveAgentId()), false);
  assert.equal(clamped.page.firstModeMenuItems().find((i) => i.key === 'mode-auto')?.selected, true);
  assert.equal(clamped.page.pickedMode, '');
  await clamped.page.sendFirstMessage('clamped startMode');
  assert.equal(clamped.sent.length, 1);
  assert.equal(clamped.sent[0].start.mode, undefined);

  // 3. When Bot is not loaded yet (unresolved), display uses neutral fallback copy (never falsely 'Ask')
  //    with no menu item checked.
  const unknown = makeBotChatTestPage({
    lock: gate(),
    agentOptionsByHost,
    lang: 'zh-CN',
  });
  unknown.page.effectiveAgentId = () => 'claude-code';
  unknown.page.aboutToAppear();
  assert.equal(unknown.page.effectiveModeValue(), '');
  assert.equal(unknown.page.effectiveModeLabel(), '权限模式');
  assert.equal(unknown.page.firstModeMenuItems().some((i) => i.selected), false);
  await unknown.page.pickFirstMode(choices[3]);
  assert.equal(unknown.lock.prompts, 1);
  assert.equal(unknown.page.pickedMode, '');
});


test('BotChatPage binds manual mode and effort picks to the active agent across Bot default swaps and draft reopen', async () => {
  const claudeChoices = [
    { value: 'default', name: 'Ask' },
    { value: 'acceptEdits', name: 'Accept edits' },
    { value: 'auto', name: 'Auto' },
    { value: 'bypassPermissions', name: 'Full access' },
  ];
  const kimiChoices = [
    { value: 'default', name: 'Ask' },
    { value: 'auto', name: 'Auto' },
    { value: 'yolo', name: 'YOLO' },
  ];
  const codexChoices = [
    { value: 'read-only', name: 'Read-only' },
    { value: 'workspace-write', name: 'Workspace write' },
    { value: 'agent', name: 'Agent' },
    { value: 'agent-full-access', name: 'Full access' },
  ];
  const effortCfg = {
    id: 'thought_level',
    name: 'Effort',
    category: 'thought_level',
    type: 'select',
    value: 'medium',
    choices: [
      { value: 'low', name: 'Low' },
      { value: 'medium', name: 'Medium' },
      { value: 'high', name: 'High' },
    ],
  };
  const agentOptionsByHost = {
    h1: [
      {
        agentId: 'claude-code',
        config: [
          { id: 'mode', name: 'Mode', category: 'mode', type: 'select', value: 'default', choices: claudeChoices },
          effortCfg,
        ],
      },
      {
        agentId: 'kimi',
        config: [
          { id: 'mode', name: 'Mode', category: 'mode', type: 'select', value: 'default', choices: kimiChoices },
          effortCfg,
        ],
      },
      {
        agentId: 'codex',
        config: [
          { id: 'mode', name: 'Mode', category: 'mode', type: 'select', value: 'workspace-write', choices: codexChoices },
          effortCfg,
        ],
      },
    ],
  };

  // 1. Pick mode only on Claude Code ('auto', non-full), then computer swaps Bot default to Kimi
  //    (where 'auto' would be Full access): page and first send stay bound to Claude Code + 'auto'
  //    and do not borrow Kimi's model.
  {
    const { page, bots, optionsByDraft, sent, isFullAccessMode } = makeBotChatTestPage({ agentOptionsByHost });
    bots.set('h1/bot-a', { id: 'bot-a', name: 'SwapBot', agentId: 'claude-code', model: 'opus', effort: 'high' });
    page.aboutToAppear();

    await page.pickFirstMode(claudeChoices[2]); // 'auto'
    assert.equal(page.pickedAgentId, 'claude-code');
    assert.equal(page.pickedMode, 'auto');
    assert.deepEqual(optionsByDraft.get('h1/bot-chat/bot-a/main'), {
      agentId: 'claude-code',
      model: '',
      effort: '',
      mode: 'auto',
    });

    bots.set('h1/bot-a', { id: 'bot-a', name: 'SwapBot', agentId: 'kimi', model: 'k2', effort: 'low' });
    page.onStoreChanged();
    assert.equal(page.effectiveAgentId(), 'claude-code');
    assert.equal(page.effectiveModel(), '');
    assert.equal(page.effectiveModeValue(), 'auto');
    assert.equal(isFullAccessMode(page.effectiveModeValue(), page.effectiveModeName(), page.effectiveAgentId()), false);

    await page.sendFirstMessage('stay on claude');
    assert.equal(sent.length, 1);
    assert.deepEqual(sent[0].start, {
      agentId: 'claude-code',
      model: undefined,
      effort: undefined,
      mode: 'auto',
    });
  }

  // 2. Same sequence with draft text saved, page closed, Bot default swapped to Kimi, then reopened.
  {
    const bots = new Map([
      ['h1/bot-a', { id: 'bot-a', name: 'SwapBot', agentId: 'claude-code', model: 'opus', effort: 'high' }],
    ]);
    const optionsByDraft = new Map();
    const textsByDraft = new Map();

    const first = makeBotChatTestPage({ bots, optionsByDraft, textsByDraft, agentOptionsByHost });
    first.page.aboutToAppear();
    await first.page.pickFirstMode(claudeChoices[2]); // 'auto'
    first.page.setFirstDraft('keep draft with mode');
    first.page.aboutToDisappear();

    // Computer swaps Bot default to Kimi while page is closed.
    bots.set('h1/bot-a', { id: 'bot-a', name: 'SwapBot', agentId: 'kimi', model: 'k2', effort: 'low' });

    const reopened = makeBotChatTestPage({ bots, optionsByDraft, textsByDraft, agentOptionsByHost });
    reopened.page.aboutToAppear();
    assert.equal(reopened.page.firstDraft, 'keep draft with mode');
    assert.equal(reopened.page.pickedAgentId, 'claude-code');
    assert.equal(reopened.page.pickedMode, 'auto');
    assert.equal(reopened.page.effectiveAgentId(), 'claude-code');
    assert.equal(reopened.page.effectiveModel(), '');
    assert.equal(reopened.page.effectiveModeValue(), 'auto');
    assert.equal(
      reopened.isFullAccessMode(reopened.page.effectiveModeValue(), reopened.page.effectiveModeName(), reopened.page.effectiveAgentId()),
      false,
    );

    await reopened.page.sendFirstMessage(reopened.page.firstDraft);
    assert.equal(reopened.sent.length, 1);
    assert.deepEqual(reopened.sent[0].start, {
      agentId: 'claude-code',
      model: undefined,
      effort: undefined,
      mode: 'auto',
    });
  }

  // 3. Pick effort only binds the active agent too, while tapping the already-checked effort stays unpicked.
  {
    const { page, bots, optionsByDraft, sent } = makeBotChatTestPage({ agentOptionsByHost });
    bots.set('h1/bot-a', { id: 'bot-a', name: 'EffortBot', agentId: 'claude-code', model: 'opus', effort: 'high' });
    page.aboutToAppear();

    // Re-tapping already-selected default effort ('high') is a no-op.
    page.firstEffortMenuItems().find((i) => i.key === 'eff-high').action();
    assert.equal(page.pickedAgentId, '');
    assert.equal(page.pickedEffort, '');
    assert.equal(optionsByDraft.get('h1/bot-chat/bot-a/main'), undefined);

    // Picking a different effort ('low') binds to 'claude-code'.
    page.firstEffortMenuItems().find((i) => i.key === 'eff-low').action();
    assert.equal(page.pickedAgentId, 'claude-code');
    assert.equal(page.pickedEffort, 'low');

    bots.set('h1/bot-a', { id: 'bot-a', name: 'EffortBot', agentId: 'codex', model: 'gpt-5', effort: 'high' });
    page.onStoreChanged();
    assert.equal(page.effectiveAgentId(), 'claude-code');
    assert.equal(page.effectiveEffort(), 'low');

    await page.sendFirstMessage('effort bound to claude');
    assert.equal(sent.length, 1);
    assert.deepEqual(sent[0].start, {
      agentId: 'claude-code',
      model: undefined,
      effort: 'low',
      mode: undefined,
    });
  }

  // 4. Draft containing mode/effort without agentId discards mode & effort on restore while keeping text & tiles,
  //    and send-time guard also omits mode/effort when pickedAgentId is empty.
  {
    const tile = { key: 'att-1', name: 'notes.txt', record: { id: 'r1' } };
    const box = {
      items: [tile], room: 3, ready: true,
      records: () => box.items.map((t) => t.record),
      take: () => box.items.splice(0),
      releaseTiles: () => {},
      putBack: (taken) => { box.items.push(...taken); },
      confirm: async () => {},
    };
    const bots = new Map([
      ['h1/bot-a', { id: 'bot-a', name: 'OrphanBot', agentId: 'kimi', model: 'k2', effort: 'medium' }],
    ]);
    const optionsByDraft = new Map([
      ['h1/bot-chat/bot-a/main', { agentId: '', model: '', effort: 'high', mode: 'auto' }],
    ]);
    const textsByDraft = new Map([
      ['h1/bot-chat/bot-a/main', 'keep my draft text'],
    ]);
    const { page, sent } = makeBotChatTestPage({
      bots,
      optionsByDraft,
      textsByDraft,
      agentOptionsByHost,
      storeExtra: { openDraftBox: () => box },
    });
    page.aboutToAppear();

    assert.equal(page.firstDraft, 'keep my draft text');
    assert.deepEqual(page.firstTiles, [tile]);
    assert.equal(page.pickedAgentId, '');
    assert.equal(page.pickedMode, '');
    assert.equal(page.pickedEffort, '');
    assert.equal(page.effectiveModeValue(), 'default');

    // Even if in-memory pickedMode/pickedEffort were set without pickedAgentId, send omits both.
    page.pickedMode = 'auto';
    page.pickedEffort = 'high';
    assert.equal(page.effectiveModeValue(), 'default');
    await page.sendFirstMessage(page.firstDraft);
    assert.equal(sent.length, 1);
    assert.deepEqual(sent[0].start, {
      agentId: undefined,
      model: undefined,
      effort: undefined,
      mode: undefined,
    });
  }

  // 5. Nothing manually picked: Bot default swaps twice (claude-code -> codex -> kimi) with typing and
  //    re-tapping inferred mode -> first send omits all four override fields.
  {
    const { page, bots, optionsByDraft, sent } = makeBotChatTestPage({ agentOptionsByHost });
    bots.set('h1/bot-a', { id: 'bot-a', name: 'FollowBot', agentId: 'claude-code', model: 'opus', effort: 'high' });
    page.aboutToAppear();
    page.setFirstDraft('follow twice');
    await page.pickFirstMode(claudeChoices[0]); // inferred 'default' -> no-op
    assert.equal(page.pickedAgentId, '');
    assert.equal(page.pickedMode, '');

    bots.set('h1/bot-a', { id: 'bot-a', name: 'FollowBot', agentId: 'codex', model: 'gpt-5', effort: 'medium' });
    page.onStoreChanged();
    assert.equal(page.effectiveAgentId(), 'codex');

    bots.set('h1/bot-a', { id: 'bot-a', name: 'FollowBot', agentId: 'kimi', model: 'k2', effort: 'low' });
    page.onStoreChanged();
    assert.equal(page.effectiveAgentId(), 'kimi');
    assert.equal(page.effectiveModel(), 'k2');
    assert.equal(page.effectiveEffort(), 'low');
    assert.equal(page.pickedAgentId, '');
    assert.equal(page.pickedModel, '');
    assert.equal(page.pickedEffort, '');
    assert.equal(page.pickedMode, '');
    assert.equal(optionsByDraft.get('h1/bot-chat/bot-a/main'), undefined);

    await page.sendFirstMessage('follow twice');
    assert.equal(sent.length, 1);
    assert.deepEqual(sent[0].start, {
      agentId: undefined,
      model: undefined,
      effort: undefined,
      mode: undefined,
    });
  }
});

test('BotChatPage prefers hostById version over stale hostDetailsByHost for Droid pre-start mode', () => {
  const droidChoices = [
    { value: 'spec', name: 'Spec' },
    { value: 'normal', name: 'Normal' },
    { value: 'auto-low', name: 'Auto Low' },
    { value: 'auto-medium', name: 'Auto Medium' },
    { value: 'auto-high', name: 'Auto High' },
  ];
  const agentOptionsByHost = {
    h1: [{
      agentId: 'droid',
      config: [{ id: 'mode', name: 'Mode', category: 'mode', type: 'select', value: 'normal', choices: droidChoices }],
    }],
  };
  const bots = new Map([
    ['h1/bot-a', {
      id: 'bot-a',
      name: 'DroidBot',
      agentId: 'droid',
      chats: [{ id: 'main', kind: 'main', sessionId: null }],
    }],
  ]);

  const upgraded = makeBotChatTestPage({
    bots,
    agentOptionsByHost,
    storeExtra: {
      hostById: (id) => (id === 'h1' ? { id: 'h1', version: '0.2.19' } : undefined),
      hostDetailsByHost: { h1: { version: '0.2.18' } },
      hostAdminRevision: 1,
    },
  });
  assert.equal(upgraded.page.effectiveModeValue(), 'auto-high');

  const fallbackOnly = makeBotChatTestPage({
    bots,
    agentOptionsByHost,
    storeExtra: {
      hostById: (id) => (id === 'h1' ? { id: 'h1' } : undefined),
      hostDetailsByHost: { h1: { version: '0.2.18' } },
      hostAdminRevision: 1,
    },
  });
  assert.equal(fallbackOnly.page.effectiveModeValue(), 'normal');
});

function followSettings(startMode) {
  const lock = gate();
  const dialogs = [];
  const sent = [];
  const bot = { id: 'bot', hostId: 'h1', name: 'Helper', agentId: 'claude-code', chatLevel: 'read', grants: [] };
  const option = { agentId: bot.agentId, config: [wireModeOption()], startMode };
  let picker;
  const page = modePage('BotSettingsPage', lock, {
    store: {
      ...queuedSettings(), isHostConnected: () => true, botById: () => bot,
      hostById: () => ({ name: 'Mac' }), hostConnectionGeneration: () => 1, textSizeIndex: 2,
      agentNameForHost: () => 'Claude Code', agentOptionsByHost: { h1: [option] }, hasCurrentBotDefaults: () => true,
      hostRichAgent: () => undefined,
      updateBot: async (_host, _id, changes, canSend) => {
        if (!canSend()) return;
        sent.push(changes);
        bot.chatLevel = changes.chatLevel ?? undefined;
      },
    },
    SectionHeading() {}, AgentMenu() {}, ModelMenu() {}, EffortMenu() {},
    modelChoices: () => [], effortChoices: () => [],
    currentModelWords: () => ({ name: 'Agent default', origin: '' }),
    getUIContext: () => ({ showAlertDialog: dialog => dialogs.push(dialog) }),
  }, {
    BotGrantLevelPicker: props => { picker = props; }, ModelNameLine() {}, YuyuIcon() {},
  });
  page.build = page.ModelSection;
  const follow = () => controls(page).find(item => item.label.includes('Follow agent default'));
  return { lock, page, option, sent, dialogs, bot, follow, picker: () => picker };
}

test('Follow waits for both lists on this connection and verifies the latest agent event', async () => {
  const { page, option, bot, follow, picker, dialogs, sent, lock } = followSettings('default');
  const { store, answers } = openApp();
  const client = store.clients.get('h1');
  const connection = store.connections.get('h1');
  connection.connectionGeneration = 1;
  bot.avatar = { kind: 'preset', preset: 'fox', palette: 'fox' };
  bot.chats = [];
  answers['bots.list'] = { botList: { bots: [bot], requests: [], channels: [] } };
  const read = client.call.bind(client);
  let options = async () => ({ agentStartOptions: [option] });
  client.call = request => request.method === client.wire.listAgentOptions().method ? options() : read(request);
  const { updateBot, agentNameForHost, textSizeIndex } = page.store;
  Object.assign(store, queuedSettings(), { updateBot, agentNameForHost, textSizeIndex });
  page.store = store;
  await store.refreshBots('h1');
  const press = follow().press;
  connection.connectionGeneration++;
  const pending = Promise.withResolvers();
  options = () => pending.promise;
  const listing = store.refreshBots('h1');
  await setImmediate();
  assert.equal(store.hasCurrentBotList('h1'), true);
  assert.equal(follow(), undefined);
  press();
  pending.reject(new Error('offline'));
  await listing;
  assert.equal(follow(), undefined);
  press();
  await setImmediate();
  assert.deepEqual(sent, []);
  picker().onSelect('write');
  await setImmediate();
  assert.deepEqual(sent.pop(), { chatLevel: 'write' });
  options = async () => ({ agentStartOptions: [] });
  await store.refreshAgentOptions('h1');
  assert.equal(follow(), undefined);
  options = async () => ({ agentStartOptions: [option] });
  await store.refreshAgentOptions('h1');
  assert.ok(follow());
  options = async () => ({});
  await store.refreshAgentOptions('h1');
  assert.equal(follow(), undefined);
  connection.connectionGeneration++;
  options = async () => ({ agentStartOptions: [option] });
  await store.refreshAgentOptions('h1');
  assert.equal(follow(), undefined);
  await store.refreshBots('h1');
  answers['bots.list'] = {};
  await store.refreshBots('h1');
  assert.equal(follow(), undefined);
  answers['bots.list'] = { botList: { bots: [], requests: [], channels: [] } };
  await store.refreshBots('h1');
  assert.equal(page.chatDefault(), undefined);
  answers['bots.list'].botList.bots = [bot];
  const refresh = store.refreshBots('h1');
  store.receiveUpdate('h1', { agentOptionChanged: { ...option, startMode: full } });
  await refresh;
  follow().press();
  dialogs.pop().primaryButton.action();
  follow().press();
  dialogs.pop().secondaryButton.action();
  await setImmediate();
  assert.equal(lock.prompts, 1);
  assert.deepEqual(sent, []);
  lock.verified = true;
  follow().press();
  dialogs.pop().secondaryButton.action();
  await setImmediate();
  assert.deepEqual(sent, [{ chatLevel: null }]);
});

test('Bot settings clear just the pinned chat level and keep following after switching agents', async () => {
  const { lock, page, bot, option, follow, picker, sent, dialogs } = followSettings('default');
  const press = follow().press;
  page.store.isHostConnected = () => false;
  assert.equal(follow(), undefined);
  press();
  page.store.isHostConnected = () => true;
  page.store.agentOptionsByHost.h1 = [];
  assert.equal(follow(), undefined);
  press();
  assert.deepEqual(sent, []);
  picker().onSelect('write');
  await setImmediate();
  assert.deepEqual(sent.pop(), { chatLevel: 'write' });
  bot.chatLevel = 'read';
  page.store.agentOptionsByHost.h1 = [option];
  follow().press();
  await setImmediate();
  assert.equal(follow(), undefined);
  assert.equal(picker().selected, '');
  press();
  bot.agentId = 'codex';
  assert.equal(follow(), undefined);
  assert.equal(picker().selected, '');
  assert.equal(dialogs.length, 0);
  assert.equal(lock.prompts, 0);
  assert.deepEqual(sent, [{ chatLevel: null }]);
});

test('Following a Full access agent default requires confirmation and verification for the same target', async () => {
  const { lock, page, follow, picker, option, sent, dialogs } = followSettings(full);
  follow().press();
  assert.equal(lock.prompts, 0);
  dialogs.pop().primaryButton.action();
  assert.deepEqual(sent, []);
  follow().press();
  dialogs.pop().secondaryButton.action();
  await setImmediate();
  assert.equal(lock.prompts, 1);
  assert.deepEqual(sent, []);
  lock.verified = true;
  follow().press();
  option.startMode = 'default';
  dialogs.pop().secondaryButton.action();
  assert.equal(lock.prompts, 1);
  option.startMode = full;
  for (const change of [
    () => { page.botId = 'other'; },
    () => { option.startMode = 'default'; },
    () => { page.store.hostConnectionGeneration = () => 2; },
    () => { lock.lockCount = 1; },
  ]) {
    follow().press();
    dialogs.pop().secondaryButton.action();
    change();
    await setImmediate();
    assert.deepEqual(sent, []);
    page.botId = 'bot';
    option.startMode = full;
  }
  follow().press();
  dialogs.pop().secondaryButton.action();
  await setImmediate();
  assert.deepEqual(sent, [{ chatLevel: null }]);
  assert.equal(follow(), undefined);
  assert.equal(picker().selected, '');
});

test('Following a Codex Full access default verifies with partial, empty or complete choices', async () => {
  for (const values of [['read-only', 'workspace-write'], [], ['read-only', 'agent-full-access']]) {
    const { lock, bot, option, follow, sent, dialogs } = followSettings('agent-full-access');
    bot.agentId = option.agentId = 'codex';
    option.config = [{ ...wireModeOption('read-only'), choices: values.map(value => ({ value, name: value })) }];
    follow().press();
    assert.equal(dialogs.length, 1);
    dialogs.pop().primaryButton.action();
    assert.equal(lock.prompts, 0);
    follow().press();
    dialogs.pop().secondaryButton.action();
    await setImmediate();
    assert.equal(lock.prompts, 1);
    assert.deepEqual(sent, []);
    lock.verified = true;
    follow().press();
    dialogs.pop().secondaryButton.action();
    await setImmediate();
    assert.equal(lock.prompts, 2);
    assert.deepEqual(sent, [{ chatLevel: null }]);
  }
});

test('Following settings use the selected agent mode and its available choices', () => {
  const { page, bot, option, follow, dialogs } = followSettings(undefined);
  option.config = [];
  assert.equal(follow(), undefined);
  for (const [agentId, value] of [['kimi~work', 'auto'], ['codex', 'danger-full-access-ask']]) {
    bot.agentId = option.agentId = agentId;
    option.config = [{ ...wireModeOption(value), choices: [{ value, name: value }] }];
    follow().press();
    assert.equal(dialogs.length, 1);
    dialogs.pop().primaryButton.action();
  }
  assert.equal(page.currentChatLevel(), 'read');
});

test('An open Bot chat refreshes its first mode, menu and footer without writing channel settings', () => {
  const samples = JSON.parse(readFileSync(new URL(
    '../../../../ios/Packages/YuyuKit/Tests/YuyuKitTests/Resources/bot-chat-ceilings.json', import.meta.url,
  ), 'utf8'));
  const group = { id: 'g', kind: 'channel', channel: { channelKey: 'plugin:tg:bot', chatId: 'g' } };
  const config = [{ ...wireModeOption(), choices: ['default', 'bypassPermissions'].map(value => ({ value, name: value })) }];
  let bot;
  const writes = [];
  const page = modePage('BotChatPage', gate(), {
    currentChatId: 'g',
    store: {
      isHostConnected: () => true, hasCurrentBotList: () => true,
      botById: () => bot, agentOptionsByHost: { h1: [{ agentId: 'claude-code', config }] },
      updateBot: (...args) => writes.push(args), bindBotChannel: (...args) => writes.push(args),
    },
  }, { botV2Strings: () => ({ outsideGroupModeFooter: 'Limit: {level}' }), grantLevelTitle: level => level });
  for (const { bot: wire, readOnly, name } of samples) {
    bot = parseBotView({ ...wire, chats: [group] }, 'h1');
    const full = page.firstModeMenuItems().find(item => item.key === 'mode-bypassPermissions');
    assert.equal(full.enabled, !readOnly, name);
    assert.equal(full.selected, !readOnly, name);
    assert.equal(page.modeFooterNote(), readOnly ? 'Limit: read' : kit.botOutsideUncappedModeFooter('en'), name);
    if (readOnly) full.action();
  }
  assert.deepEqual(writes, []);
});

test('reconnecting group hides cached permissions and keeps the first draft until the list arrives', async () => {
  let ready = false;
  let connected = true;
  const choices = ['read-only', 'agent-full-access'].map(value => ({ value, name: value }));
  const { page, bots, sent } = makeBotChatTestPage({
    chatId: 'group', lang: 'zh-CN',
    agentOptionsByHost: { h1: [{ agentId: 'codex', config: [
      { id: 'mode', name: 'Mode', category: 'mode', type: 'select', value: 'read-only', choices },
    ] }] },
    storeExtra: { hasCurrentBotList: () => ready, isHostConnected: () => connected },
  });
  const chat = { id: 'group', kind: 'channel', channel: { channelKey: 'tg', chatId: 'room' } };
  const bot = { id: 'bot-a', name: 'Bot', agentId: 'codex', chats: [chat],
    channels: { tg: { enabled: true, maxLevel: 'full', access: { owner: 'ask' } } } };
  bots.set('h1/bot-a', bot);
  page.aboutToAppear();
  page.setFirstDraft('review');
  const file = { key: 'file' };
  page.firstTiles = [file];
  let taken = 0;
  page.firstBox.take = () => { taken++; return [file]; };
  connected = false;
  assert.equal(page.chatCeiling(), 'read');
  connected = true;
  await page.sendFirstMessage('review');
  assert.deepEqual(sent, []);
  assert.equal(page.firstDraft, 'review');
  assert.equal(taken, 0);
  assert.equal(page.canSendFirst(), false);
  assert.equal(page.chatCeiling(), '');
  assert.equal(page.effectiveModeLabel(), '同步中');
  const hub = modePage('BotPage', gate(), { store: page.store, botId: 'bot-a' }, {
    PendingActionTracker: class {}, ListScroller: class {},
  });
  assert.equal(hub.groupPermissionLabel(chat), 'Syncing');
  assert.deepEqual(page.firstModeMenuItems(), []);
  assert.equal(page.isModeChoiceLocked(choices[0]), true);
  page.build = page.StatusBanners;
  page.queuedShares = () => [];
  page.store.isHostSlow = () => false;
  page.store.homeListReads = { 'h1/bots': 'failed' };
  const retries = [];
  page.store.refreshBots = id => retries.push(id);
  controls(page).find(c => c.label === '没能同步群聊权限，点这里重试。').press();
  assert.deepEqual(retries, ['h1']);
  ready = true;
  assert.equal(controls(page).length, 0);
  bot.channels.tg.access.owner = 'act';
  assert.equal(hub.groupPermissionLabel(chat), 'full');
  assert.equal(page.chatCeiling(), 'full');
  assert.equal(page.canSendFirst(), true);
  await page.sendFirstMessage('review');
  assert.equal(sent.length, 1);
  assert.equal(taken, 1);
});
