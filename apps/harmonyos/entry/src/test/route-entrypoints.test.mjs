import assert from 'node:assert/strict';
import test from 'node:test';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { load } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { PendingActionTracker } from '../main/ets/yuyu/YuyuPendingActions.ts';
import { botPauseActionKey } from '../main/ets/state/BotActionFeedback.ts';

function artifacts(props = {}) {
  const parts = { PersistentStorage: { persistProp() {} }, artifactCopy: () => ({}) };
  const { ArtifactsTabView } = load('pages/ArtifactsTabView.ets', parts);
  const items = ['A', 'B', 'B'].map((hostId, i) => ({ hostId, project: 'p' + i, id: 'a' + i, updatedAt: i }));
  const store = { artifacts: items, deletedArtifacts: items, hosts: [], selectedHostId: 'A' };
  const page = Object.assign(new ArtifactsTabView.struct(), { store, strings: { language: 'en' }, ...props });
  page.aboutToAppear();
  return page;
}

test('grouped is a visit-local override in both directions, including an explicit false', () => {
  for (const grouped of [true, false]) {
    const page = artifacts({ grouped, savedGrouped: !grouped });
    page.store.selectedHostId = null;
    assert.equal(page.groupedItems().length, grouped ? 3 : 1);
    for (const next of [!grouped, grouped]) {
      page.sortMenuItems().find(i => i.key === (next ? 'layout-project' : 'layout-flat')).action();
      assert.equal(page.groupedItems().length, next ? 3 : 1);
      assert.equal(page.savedGrouped, !grouped);
    }
  }
  const original = artifacts();
  original.sortMenuItems().find(i => i.key === 'layout-project').action();
  assert.equal(original.savedGrouped, true);
});

test('scopeHostId overrides Home for this list and its trash without moving Home', () => {
  const page = artifacts({ scopeHostId: 'B' });
  assert.deepEqual(page.scope().map(i => i.hostId), ['B', 'B']);
  assert.equal(page.deletedCount(), 2);
  assert.equal(page.store.selectedHostId, 'A');
  const { RecentlyDeletedArtifactsPage } = load('pages/RecentlyDeletedArtifactsPage.ets');
  const trash = Object.assign(new RecentlyDeletedArtifactsPage.struct(), { store: page.store, scopeHostId: 'B' });
  assert.deepEqual(trash.items().map(i => i.hostId), ['B', 'B']);
  assert.equal(artifacts({ scopeHostId: 'gone' }).scope().length, 0);
  assert.deepEqual(artifacts().scope().map(i => i.hostId), ['A']);
});

test('Library project and all-computers filters also apply to the trash', () => {
  const { RecentlyDeletedArtifactsPage } = load('pages/RecentlyDeletedArtifactsPage.ets');
  for (const [props, expected] of [
    [{ scopeHostId: 'B', scopeProject: 'p1' }, ['a1']],
    [{ scopeHostId: 'B', scopeProject: 'p0' }, []],
    [{ scopeHostId: null }, ['a0', 'a1', 'a2']],
  ]) {
    const page = artifacts(props);
    const trash = Object.assign(new RecentlyDeletedArtifactsPage.struct(), { store: page.store, ...props });
    assert.deepEqual(page.scope().map(i => i.id), expected);
    assert.deepEqual(trash.items().map(i => i.id), expected);
    assert.equal(page.deletedCount(), expected.length);
    assert.equal(page.store.selectedHostId, 'A');
  }
});

function botRoute(initialAction, paused = false) {
  const alerts = [];
  const writes = [];
  const notices = [];
  const lock = { locked: false, lockCount: 0, snapshot() { return this; } };
  const bot = { id: 'bot', hostId: 'A', name: 'Writer', paused, pausedCalls: [{}], updatedAt: 1 };
  const parts = {
    ...kit, PendingActionTracker, botPauseActionKey, securityLock: lock, accountSession: { sessionGeneration: 1 },
    backSteps: { notifyCover() {} },
  };
  for (const path of ['state/AppAlert', 'theme/BotStrings', 'theme/BotV2Strings', 'pages/BotPage']) {
    Object.assign(parts, load(path + '.ets', parts));
  }
  const page = Object.assign(new parts.BotPage.struct(), {
    initialAction, hostId: 'A', botId: 'bot', strings: { language: 'en', cancel: 'Cancel' }, palette: {},
    getUIContext: () => ({ showAlertDialog: alert => alerts.push(alert) }),
    registerAndRefresh() {},
    store: {
      generation: 1, hostConnectionGeneration() { return this.generation; }, workflowOwner: () => 'one',
      botById: (host, id) => host === bot.hostId && id === bot.id ? bot : undefined,
      isHostConnected: () => true, isBotActionBusy: () => false, botDisappear() {},
      toggleBotPausedAction: async (...args) => writes.push(args), showToast: msg => notices.push(msg),
    },
  });
  return { page, writes, alerts, bot, lock, notices };
}

test('initialAction opens one existing panel and never reopens it on return or target change', () => {
  for (const [action, flag] of [['dispatch', 'quickDispatchOpen'], ['pausedCalls', 'pausedCallsOpen']]) {
    const { page } = botRoute(action, action === 'pausedCalls');
    page.aboutToAppear();
    assert.equal(page[flag], true);
    page.botId = 'different';
    page.onBotTargetChanged();
    assert.equal(page[flag], false);
    page.botId = 'bot';
    page.aboutToDisappear();
    page.aboutToAppear();
    assert.equal(page[flag], false);
  }
});

test('pause and resume require explicit confirmation on the same Bot, account and connection', () => {
  for (const action of ['pause', 'resume']) {
    for (const change of ['none', 'account', 'lock', 'state', 'connection', 'closed', 'bot']) {
      const { page, alerts, writes, bot, lock } = botRoute(action, action === 'resume');
      page.aboutToAppear();
      assert.equal(alerts.length, 1);
      assert.equal(writes.length, 0);
      if (change === 'account') page.store.workflowOwner = () => 'two';
      if (change === 'lock') lock.lockCount++;
      if (change === 'state') bot.paused = !bot.paused;
      if (change === 'connection') page.store.generation++;
      if (change === 'closed') page.aboutToDisappear();
      if (change === 'bot') page.botId = 'new';
      alerts[0].secondaryButton.action();
      alerts[0].secondaryButton.action();
      assert.deepEqual(writes, change === 'none' ? [['A', 'bot', action === 'pause', 'en']] : []);
      assert.equal(alerts.length, 1);
    }
  }
});

test('locked, missing, paused or default Bot entries cannot start dispatch', () => {
  for (const state of ['locked', 'missing', 'paused', 'default']) {
    const { page, lock, notices } = botRoute(state === 'default' ? '' : 'dispatch', state === 'paused');
    if (state === 'locked') lock.locked = true;
    if (state === 'missing') page.store.botById = () => undefined;
    page.aboutToAppear();
    assert.equal(page.quickDispatchOpen, false);
    if (state === 'missing') assert.equal(notices.length, 1);
  }
});

function settings(initialRow) {
  const timers = [];
  const jumps = [];
  const moves = [];
  const lock = { locked: false, lockCount: 0, snapshot() { return this; } };
  const { BotSettingsPage } = load('pages/BotSettingsPage.ets', {
    ...kit, securityLock: lock, accountSession: { sessionGeneration: 1 },
    setTimeout: fn => timers.push(fn), clearTimeout() {},
  });
  const noop = () => {};
  const page = Object.assign(new BotSettingsPage.struct(), {
    hostId: 'A', botId: 'bot', initialRow, initialTab: 'brain', strings: { language: 'en' },
    syncDraftsFromBot: noop, loadAuxiliaryStats: noop,
    currentPlaceAndSshGrants: () => [{ kind: 'project' }, { kind: 'ssh' }],
    listScroller: { scrollToIndex: i => jumps.push(i), scrollBy: (x, y) => moves.push(y) },
    getUIContext: () => ({
      px2vp: px => px / 2,
      getComponentUtils: () => ({
        getRectangleById: id => ({ size: { height: 60 }, windowOffset: { y: id.endsWith(':' + initialRow) ? 360 : 100 } }),
      }),
    }),
    store: {
      refreshAgentOptions: noop, refreshBotTargets: noop, refreshSshServers: noop, refreshRoutines: noop,
      workflowOwner: () => 'one', hostConnectionGeneration: () => 1, isHostConnected: () => true,
      botById: () => ({ id: 'bot', hostId: 'A', createdAt: 1 }), routines: [{ hostId: 'A', botId: 'bot' }],
    },
  });
  const flush = () => { while (timers.length) timers.shift()(); };
  return { page, jumps, moves, flush, lock };
}

test('initialRow locates the requested Bot settings row within its section only once', () => {
  const targets = {
    identity: 0, agent: 2, projects: 3, servers: 3, workspace: 3, channels: 4, webhooks: 4,
    routines: 4, others: 4, guardrails: 4, notifications: 5, limits: 6, home: 7, lifecycle: 8,
  };
  for (const [row, index] of Object.entries(targets)) {
    const { page, jumps, moves, flush } = settings(row);
    page.initialTab = 'system';
    page.aboutToAppear();
    flush();
    assert.deepEqual(jumps, [index], row);
    if (index === 3 || index === 4) assert.deepEqual(moves, [130], row);
    page.aboutToDisappear();
    page.aboutToAppear();
    flush();
    assert.deepEqual(jumps, [index], row);
  }
});

test('a pending row cannot follow a Bot, computer, account or lock change', () => {
  for (const change of ['bot', 'host', 'account', 'lock', 'closed', 'server']) {
    const { page, jumps, flush, lock } = settings('webhooks');
    page.aboutToAppear();
    if (change === 'bot') page.botId = 'next';
    if (change === 'host') page.hostId = 'B';
    if (change === 'account') page.store.workflowOwner = () => 'two';
    if (change === 'lock') lock.lockCount++;
    if (change === 'closed') page.aboutToDisappear();
    if (change === 'server') page.store.hostConnectionGeneration = () => 2;
    flush();
    assert.deepEqual(jumps, [], change);
  }
  const original = settings('');
  original.page.initialTab = 'system';
  original.page.aboutToAppear();
  original.flush();
  assert.deepEqual(original.jumps, [7]);
});
