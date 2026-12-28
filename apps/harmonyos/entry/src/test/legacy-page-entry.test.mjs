import assert from 'node:assert/strict';
import test from 'node:test';
import { load, open } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { REVIEW_FILTER_MIN_ITEMS, resolveDefaultOverviewTab } from '../../../yuyu_kit/src/main/ets/index.ts';
import { openApp } from './app-store.mjs';
import { SettingsScroll } from '../main/ets/state/SettingsScroll.ts';
import { sessionCardText } from '../main/ets/yuyu/YuyuSessionCardText.ts';

function app() {
  const securityLock = { isLocked: false, lockCount: 0 };
  const accountSession = { sessionGeneration: 1, state: { status: 'signedIn' } };
  let server = 'first';
  const { store } = openApp(new Map(), { securityLock, accountSession, currentHostStorageScope: () => server });
  return { store, securityLock, accountSession, changeServer() { server = 'second'; } };
}

function overview(props = {}, waiting = 0) {
  const { store, securityLock } = app();
  const { OverviewPage } = load('pages/OverviewPage.ets', {
    REVIEW_FILTER_MIN_ITEMS, resolveDefaultOverviewTab, teamOverviewRows: () => [],
    buildUnifiedReviewItems: () => Array.from({ length: waiting }, (_, i) => ({ key: String(i) })),
    reviewItemRevision: row => row.key, filterReviewItems: rows => rows,
    buildPanoramaLiveJobs: () => [], runningPanoramaLiveJobs: jobs => jobs,
  });
  store.requestsCameUp = store.ensureOverviewUsageLimits = store.refreshAgentInbox = () => {};
  const visit = () => open(OverviewPage, { store, strings: { language: 'en' }, ...props });
  return { visit, store, securityLock };
}

test('overview tools choose the requested tab once and leave ordinary landing unchanged', () => {
  for (const tab of ['review', 'panorama', 'done']) {
    const waiting = tab === 'review' ? 0 : 1;
    const route = { initialTab: tab, onInitialConsumed() { route.initialTab = ''; } };
    const { visit } = overview(route, waiting);
    const page = visit();
    assert.equal(page.activeTab, tab);
    assert.equal(page.initialTab, '');
    page.switchTab('done');
    page.refreshReview();
    assert.equal(page.activeTab, 'done');
    page.aboutToDisappear();
    assert.equal(visit().activeTab, resolveDefaultOverviewTab(waiting));
  }
});

test('overview sources reveal the existing filters for a short queue and runs go to live work', () => {
  const { visit, store } = overview({ initialPanel: 'sources' }, 1);
  const page = visit();
  assert.equal(page.activeTab, 'review');
  assert.equal(page.initialPanel, '');
  assert.equal(page.hasFilterBar(), true);
  store.selectedHostId = 'h1';
  page.refreshReview();
  assert.equal(page.hasFilterBar(), false);
  assert.equal(overview({}, 1).visit().hasFilterBar(), false);
  const runs = overview({ initialPanel: 'runs' }, 1).visit();
  assert.equal(runs.activeTab, 'panorama');
  assert.equal(runs.initialPanel, '');
});

test('a locked visit discards the initial overview tool', () => {
  const { visit, securityLock } = overview({ initialTab: 'done' }, 1);
  securityLock.isLocked = true;
  const page = visit();
  assert.equal(page.initialTab, '');
  securityLock.isLocked = false;
  page.aboutToAppear();
  assert.equal(page.activeTab, 'review');
});

function computers() {
  const visit = app();
  const { store } = visit;
  const listeners = new Set();
  const messages = [], scrolled = [], actions = [];
  store.refreshDevices = store.loadHostAdminCore = async () => {};
  store.probeHostFiles = async () => true;
  store.isHostLoadSupported = () => false;
  store.showToast = message => messages.push(message);
  store.fleetCheckAll = store.fleetUpdateAll = store.restoreHosts = store.removeHost = () => actions.push('changed');
  const ui = {
    getUIObserver: () => ({
      on(event, handler) { assert.equal(event, 'didLayout'); listeners.add(handler); },
      off(event, handler) { assert.equal(event, 'didLayout'); assert.ok(listeners.delete(handler)); },
    }),
    getComponentUtils: () => ({
      getRectangleById(id) {
        const top = {
          'hosts-list': 80, 'hosts-damaged': 520, 'hosts-storage': 420, 'hosts-row:other': 1400,
          'host-detail:h1': 60, 'host-network:h1': 2060,
        }[id];
        return { windowOffset: { y: top }, size: { height: top === undefined ? 0 : 200 } };
      },
    }),
    px2vp: pixels => pixels / 2,
  };
  const parts = {
    sessionCardText, emptyRelaySnapshot: () => ({ rows: [] }),
    Scroller: class {
      currentOffset() { return { yOffset: 0 }; }
      scrollTo(options) { scrolled.push(options.yOffset); }
    },
  };
  const { HostsView, revealComputerSection } = load('pages/HostsView.ets', parts);
  const { HostViewPage } = load('pages/HostViewPage.ets', { ...parts, revealComputerSection, SettingsScroll });
  const props = { store, getUIContext: () => ui, strings: { language: 'en' } };
  const list = (initialPanel = '', onInitialConsumed) =>
    open(HostsView, { ...props, remoteAccessHostId: '', initialPanel, onInitialConsumed });
  const layout = () => [...listeners].forEach(callback => callback());
  const detail = (initialAction = '', onInitialConsumed) => open(HostViewPage, {
    ...props, hostId: 'h1', initialAction, onInitialConsumed, onNavigate: dest => actions.push(dest),
  });
  return { ...visit, list, detail, listeners, layout, scrolled, messages, actions };
}

test('computer panels reveal damaged pairings or the storage warning once without taking action', () => {
  for (const [problem, offset] of [[{ hostsUnread: true }, 208], [{ unreadableHostIds: ['h1'] }, 208],
    [{ hostStorageError: true }, 158]]) {
    const f = computers();
    Object.assign(f.store, problem);
    let consumed = 0;
    const page = f.list('damaged', () => consumed++);
    assert.equal(page.initialPanel, '');
    f.layout();
    page.aboutToDisappear();
    page.aboutToAppear();
    f.layout();
    assert.equal(consumed, 1);
    assert.deepEqual(f.scrolled, [offset]);
    assert.equal(f.listeners.size, 0);
    assert.deepEqual(f.actions, []);
    assert.deepEqual(f.messages, []);
  }
});

test('computer panels reveal the other account row and never substitute a different pairing', () => {
  for (const replaced of [false, true]) {
    const f = computers();
    const row = { id: 'other', connection: 'offline', pairedAt: 1, connectionReason: 'other_account' };
    f.store.hosts = [{ id: 'h1', connection: 'direct' }, row];
    const page = f.list('otherAccounts');
    if (replaced) f.store.hosts = [{ ...row, pairedAt: 2 }, { ...row, id: 'later' }];
    f.layout();
    f.layout();
    assert.deepEqual(f.scrolled, replaced ? [] : [648]);
    assert.deepEqual(f.messages, replaced ? [sessionCardText(false).unavailable] : []);
    assert.equal(page.detailOpen, false);
    assert.equal(page.confirmRemoveId, '');
    assert.deepEqual(f.actions, []);
    assert.equal(f.listeners.size, 0);
  }
});

test('computer panels open the fleet sheet without checking or installing updates', () => {
  const f = computers();
  f.store.hosts = [{ id: 'h1', connection: 'direct' }];
  f.store.hostUpdateSupportedByHost = { h1: true };
  const page = f.list('updates');
  assert.equal(page.fleetSheetOpen, true);
  assert.equal(page.initialPanel, '');
  page.aboutToDisappear();
  page.aboutToAppear();
  assert.equal(page.fleetSheetOpen, false);
  assert.deepEqual(f.actions, []);
  assert.equal(f.listeners.size, 0);
  assert.deepEqual(f.messages, []);
});

test('computer panels leave a normal visit alone and report a missing target', () => {
  const f = computers();
  f.store.hosts = [{ id: 'h1', connection: 'offline', connectionReason: 'other_account' }];
  f.store.hostUpdateSupportedByHost = { h1: true };
  const ordinary = f.list('', () => assert.fail('nothing to consume'));
  assert.equal(ordinary.fleetSheetOpen, false);
  assert.equal(f.listeners.size, 0);
  assert.deepEqual(f.messages, []);
  assert.equal(f.list('updates').fleetSheetOpen, false);
  f.store.hosts = [];
  f.list('otherAccounts');
  f.list('damaged');
  f.layout();
  assert.deepEqual(f.messages, Array(3).fill(sessionCardText(false).unavailable));
  assert.deepEqual(f.scrolled, []);
});

test('computer panels discard pending layout on leave, lock, sign-in or server change', () => {
  for (const change of [
    (f, page) => page.aboutToDisappear(),
    f => f.securityLock.lockCount++,
    f => f.accountSession.sessionGeneration++,
    f => f.changeServer(),
    f => { f.store.selectedHostId = 'different'; },
  ]) {
    const f = computers();
    f.store.hostsUnread = true;
    const page = f.list('damaged');
    assert.equal(f.listeners.size, 1);
    change(f, page);
    f.layout();
    assert.equal(f.listeners.size, 0);
    assert.deepEqual(f.scrolled, []);
    assert.deepEqual(f.messages, []);
    f.securityLock.isLocked = true;
    f.store.hostUpdateSupportedByHost = { h1: true };
    const locked = f.list('updates');
    f.securityLock.isLocked = false;
    locked.aboutToAppear();
    assert.equal(locked.initialPanel, '');
    assert.equal(locked.fleetSheetOpen, false);
  }
});

test('computer details locate the connection section once without setting a route or removing a host', () => {
  const f = computers();
  f.store.hosts = [{ id: 'h1', connection: 'direct', pairedAt: 1 }];
  f.detail('', () => assert.fail('no initial action'));
  assert.equal(f.listeners.size, 0);
  let consumed = 0;
  const page = f.detail('network', () => consumed++);
  assert.equal(page.initialAction, '');
  f.layout();
  f.layout();
  page.aboutToDisappear();
  page.aboutToAppear();
  assert.equal(consumed, 1);
  assert.equal(f.listeners.size, 0);
  assert.deepEqual(f.scrolled, [988]);
  assert.equal(page.confirmRemoveHost, false);
  assert.deepEqual(f.actions, []);
  assert.deepEqual(f.messages, []);
});

test('computer details cancel a pending jump on a host change, departure, lock, account or server change', () => {
  for (const change of [
    (f, page) => { page.hostId = 'h2'; page.probeFiles(); },
    (f, page) => page.aboutToDisappear(),
    f => { f.securityLock.isLocked = true; },
    f => { f.accountSession.sessionGeneration++; },
    f => f.changeServer(),
  ]) {
    const f = computers();
    f.store.hosts = [{ id: 'h1', connection: 'direct' }, { id: 'h2', connection: 'direct' }];
    const page = f.detail('network');
    assert.equal(f.listeners.size, 1);
    change(f, page);
    f.layout();
    assert.equal(f.listeners.size, 0);
    assert.deepEqual(f.scrolled, []);
    assert.deepEqual(f.messages, []);
  }
});

test('computer details report a lost pairing without opening a different destination', () => {
  const f = computers();
  f.store.hosts = [];
  f.detail('network');
  f.store.hosts = [{ id: 'h1', connection: 'direct', pairedAt: 1 }];
  f.detail('network');
  f.store.hosts = [{ id: 'h1', connection: 'direct', pairedAt: 2 }];
  f.layout();
  f.detail('network');
  f.store.hosts = [];
  f.layout();
  assert.deepEqual(f.messages, Array(3).fill(sessionCardText(false).unavailable));
  assert.deepEqual(f.scrolled, []);
  assert.deepEqual(f.actions, []);
});

test('computer details never turn unsupported actions into a remote desktop, archive or terminal visit', () => {
  const f = computers();
  const unsupported = ['sessions', 'saved', 'commands', 'permissions', 'developerTools', 'screenSetup'];
  f.store.hosts = [{ id: 'h1', connection: 'direct' }];
  for (const action of unsupported) {
    const page = f.detail(action);
    assert.equal(page.initialAction, '');
    assert.equal(page.confirmRemoveHost, false);
    page.aboutToDisappear();
  }
  assert.deepEqual(f.messages, unsupported.map(() => sessionCardText(false).unavailable));
  assert.deepEqual(f.actions, []);
  assert.equal(f.listeners.size, 0);
});
