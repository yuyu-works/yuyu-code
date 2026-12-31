import assert from 'node:assert/strict';
import test from 'node:test';
import { all, load, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import * as cards from '../main/ets/yuyu/parity/YuyuRoutineCards.ts';

test('one detail destination opens the routine card page in both release and debug', () => {
  for (const [debug, route] of [[false, ''], [false, 'routines'], [true, ''], [true, 'routines']]) {
    const actions = [];
    const { Index } = load('pages/Index.ets', {
      ...cards, IOS_PARITY_UI: false, BuildProfile: { DEBUG: debug },
      AppStorage: { get: key => key === 'kettu_demo_launch' ? (route ? JSON.stringify({ enabled: true, route }) : '') : '' },
      RoutinePage: props => actions.push(['old', props]),
      YuyuRoutineCardPage: props => actions.push(['new', props]),
    });
    const page = Object.assign(Object.create(Index.struct.prototype), {
      navStack: [], strings: () => ({ language: 'en' }), palette: () => ({}), isDark: () => false,
      popRoute: () => actions.push('back'), openSessionInStack: id => actions.push(id),
      openNewRoutine: (_, rt) => actions.push(rt.id),
      openBot: (host, id) => actions.push([host, id]), openArtifactViewer: art => actions.push(art.title),
      openNewSession: (host, projectPath) => actions.push(['repair', host, projectPath]),
    });
    page.ActiveNavRoute({ kind: 'routine_detail', hostId: 'host', routineId: 'daily' });
    const [[kind, shown]] = actions;
    assert.deepEqual([kind, shown.hostId, shown.routineId], ['new', 'host', 'daily']);
    shown.onOpenBot('host', 'bot');
    shown.onOpenArtifact({ title: 'Daily report' });
    assert.deepEqual(actions.splice(1), [['host', 'bot'], 'Daily report']);
    shown.onOpenSession('host/session');
    shown.onDuplicate({ id: 'daily' });
    shown.onBack();
    shown.onRepair('host', '/work/app');
    assert.deepEqual(actions.slice(1), ['host/session', 'daily', 'back', ['repair', 'host', '/work/app']]);
  }
});

test('legacy main tabs and split slot open YuyuRoutinesRoute in release and debug', () => {
  for (const debug of [false, true]) {
    const mounted = [];
    const topBars = [];
    const { Index } = load('pages/Index.ets', {
      ...cards, IOS_PARITY_UI: false, BuildProfile: { DEBUG: debug },
      AppStorage: { get: () => '' }, TAB_TOP_BAR_HEIGHT: 54, DOCK_HEIGHT: 60, BOTTOM_DOCK_HEIGHT: 56, GLASS_MATERIAL: {},

      YuyuRoutinesRoute: props => mounted.push(['new', props.root, props.scopeHostId, props]),
      RoutinesTabView: () => mounted.push(['old']),
      TabTopBar: props => topBars.push(props.currentTab),
      RequestBar: () => {}, HomeSessionsTab: () => {}, ArtifactsTabView: () => {}, UsageTabView: () => {},
    });
    const page = Object.assign(Object.create(Index.struct.prototype), {
      navStack: [], currentTab: 2, bottomInset: 16, tabScrolled: false, security: { locked: false }, syncActiveMainTab: () => {},
      store: { textSizeIndex: 2, reduceMotion: false, selectedHostId: null, hosts: [], overviewReadyCount: () => 0 },
      strings: () => ({ language: 'en' }), palette: () => ({ app: '#fff', subtle: '#eee', line: '#ddd', ink: '#000' }),
      isDark: () => false, useShellTabs: () => false, isSplitLayout: () => false, topRoute: () => undefined,
      dockSpace: () => 80, dockTabs: () => [{}, {}, {}, {}], DockItem: () => {}, ComposeButton: () => {},
      hdsTabBarBottomMargin: () => 12, requestBarBottomMargin: () => 80, usageRefreshing: () => false,
      accountId: () => '', accountInitial: () => 'A', accountAvatarUrl: () => '', overviewCount: () => 0,
      switchToTab: () => {}, openNewRoutine: () => {}, openRoutine: () => {}, openSessionInStack: () => {},
      openNewSession: (host, projectPath) => mounted.push(['repair', host, projectPath]),
    });
    page.build = () => page.SplitDetailSlot();
    textOn(page);
    assert.deepEqual(mounted.map(([kind, root, host]) => [kind, root, host]), [['new', true, '']]);
    mounted[0][3].onRepair('h1', '/work/app');
    assert.deepEqual(mounted[1], ['repair', 'h1', '/work/app']);
    mounted.length = 0;
    page.build = () => page.OldMainTabs();
    textOn(page);
    assert.deepEqual(mounted.map(([kind, root, host]) => [kind, root, host]), [['new', true, '']]);
    mounted[0][3].onRepair('h1', null);
    assert.deepEqual(mounted[1], ['repair', 'h1', null]);
    assert.deepEqual(topBars, []);
    page.currentTab = 0;
    textOn(page);
    assert.deepEqual(topBars, [0]);
  }
});

test('demo launch routes for routine-cards switch to the routines tab', () => {
  const { Index } = load('pages/Index.ets', {
    ...cards, IOS_PARITY_UI: true, backSteps: { tab: 0, notifyCover() {}, reset() {} }, SettingsScroll: class {},
  });
  const switched = [];
  const page = Object.assign(Object.create(Index.struct.prototype), {
    navStack: [], hostViewScroll: new Map(), store: { closeSession() {} },
    switchToTab: tab => switched.push(tab),
  });
  page.navigateToDemoRoute('routines');
  page.navigateToDemoRoute('routine-cards');
  page.navigateToDemoRoute('routine-cards-asks');
  assert.deepEqual(switched, [2, 2, 2]);
});
