import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { cancelPendingConfigValue } from '../../../yuyu_kit/src/main/ets/index.ts';
import { LiveSessions } from '../main/ets/state/LiveSessions.ts';
import {
  cancelModeSwitchText,
  modePendingBannerText,
  modePendingShortHintText,
} from '../main/ets/yuyu/YuyuSessionText.ts';
import { openApp } from './app-store.mjs';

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

  // Cancelling sends the current active value ('default') through sessions.setConfigOption.
  const cancelValue = cancelPendingConfigValue(store.activeThread.config[0]);
  assert.equal(cancelValue, 'default');
  await store.setConfig(fullId, 'mode', cancelValue);
  assert.equal(app.calls.length, 2);
  assert.equal(app.calls[1].method, 'sessions.setConfigOption');
  assert.deepEqual(app.calls[1].params, {
    sessionId: 's-agy',
    optionId: 'mode',
    value: 'default',
  });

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
  await store.setConfig(fullId, 'mode', cancelFromFull);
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
