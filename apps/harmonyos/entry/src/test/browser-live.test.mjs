import assert from 'node:assert/strict';
import test from 'node:test';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { all, controls, load, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import * as browser from '../main/ets/state/MobileDeviceProtocol.ts';
import { needsUnlockedApp } from '../main/ets/state/AppLockActions.ts';
import { LiveSessions } from '../main/ets/state/LiveSessions.ts';
import { withRefs } from '../main/ets/state/ComposerDrafts.ts';
import { devicePreviewText } from '../main/ets/yuyu/YuyuDeviceText.ts';
import { terminalPageText } from '../main/ets/yuyu/YuyuProjectToolsText.ts';
import { browserTabsText } from '../main/ets/yuyu/YuyuBrowserText.ts';
import { openApp } from './app-store.mjs';

const docs = { id: 'tab:one', title: 'Docs', url: 'https://example.org/docs', by: 'user', active: true, allowed: false };
const notes = { ...docs, id: 'tab:two', title: 'Notes', url: 'https://example.org/notes', by: 'agent', active: false };
const settle = () => new Promise(setImmediate);

async function picker(t, features = ['browser-select-tab'], firstRead) {
  const env = { scope: 'first', pairing: 1, read: firstRead, tabs: [docs, notes] };
  const securityLock = { lockCount: 0, isLocked: false, snapshot: () => ({ loaded: true, locked: securityLock.isLocked }) };
  const accountSession = { sessionGeneration: 1, state: { status: 'signedIn', reading: { account: { id: 'one' } } } };
  const { store } = openApp(new Map(), {
    securityLock, accountSession, currentHostStorageScope: () => env.scope,
    LiveHost: { pairingKey: id => JSON.stringify([env.scope, id, env.pairing]) },
  });
  store.activeSessionId = 'h1/s';
  store.signedInAccount = 'one';
  store.savedHosts.set('h1', { account: 'one' });
  store.browserTabsBySession = { 'h1/s': [docs, notes] };
  const link = store.connections.get('h1');
  Object.assign(link, { connectionGeneration: 1, welcomeFeatures: features });
  const client = store.clients.get('h1');
  const calls = [];
  const toasts = [];
  store.showToast = text => toasts.push(text);
  client.call = async (request, _upload, current, mode) => {
    const { method, params, id } = request;
    calls.push({ method, params, current, mode });
    const result = method === 'browser.tabs' ? await (env.read ?? { tabs: env.tabs }) : await env.reply;
    return client.wire.receive({ type: 'response', id, result });
  };
  const parts = { ...kit, ...browser, scaledFont: n => n, browserTabsText, securityLock, ...load('theme/TerminalDevicesStrings.ets') };
  const { BrowserLivePage } = load('pages/BrowserLivePage.ets', {
    ...parts, ...load('components/LiveSurfaceParts.ets', parts), CancelButtonStyle: { INPUT: 'input' },
  });
  const page = open(BrowserLivePage, { store, hostId: 'h1', sessionId: 'h1/s', palette: {}, embedded: true });
  t.after(() => page.aboutToDisappear());
  await settle();
  textOn(page);
  const strip = title => controls(page).find(control => control.label === 'globe ' + title)?.press;
  const sheet = title => {
    controls(page).find(control => control.label === String(page.tabs.length)).press();
    return controls(page).find(control => control.label.startsWith(title + ' '))?.press;
  };
  return { page, store, calls, link, env, securityLock, accountSession, toasts, strip, sheet,
    picks: () => calls.filter(call => call.method === 'browser.selectTab') };
}

test('only a tap on the strip or All tabs asks the bound desktop to select the listed tab', async t => {
  const { page, calls, picks, strip, sheet } = await picker(t);
  assert.deepEqual(calls.map(call => call.method), ['browser.tabs']);
  assert.equal(all(page, 'TextInput').length, 0);
  strip('Notes')();
  assert.equal(page.selectedTabId, notes.id);
  assert.equal(picks().length, 1);
  assert.equal(picks()[0].current(), true);
  sheet('Docs')();
  assert.equal(page.allTabsOpen, false);
  assert.equal(page.addressDraft, docs.url);
  await settle();
  assert.deepEqual(picks().map(call => call.params), [
    { sessionId: 's', tabId: notes.id }, { sessionId: 's', tabId: docs.id },
  ]);
  assert.equal(picks()[0].current(), false);
  assert.equal(picks()[1].current(), true);
  assert.ok(picks().every(call => call.mode === 'noReplay'));
  assert.equal(calls.length, 3);
});

test('tab selection needs an unlocked app and an explicit feature of its own', async t => {
  for (const features of [[], ['browser-control'], ['browser-select-tabs']]) {
    const { page, picks, strip, sheet } = await picker(t, features);
    strip('Notes')();
    assert.equal(page.addressDraft, notes.url);
    sheet('Docs')();
    assert.equal(page.selectedTabId, docs.id);
    assert.deepEqual(picks(), []);
  }
  assert.equal(needsUnlockedApp('browser.selectTab'), true);
  assert.equal(needsUnlockedApp('browser.tabs'), false);
});

test('a cached list cannot send a pick while reading, after failure or on a different server', async t => {
  const read = Promise.withResolvers();
  const { page, store, env, strip, picks } = await picker(t, undefined, read.promise);
  strip('Notes')?.();
  read.reject(new Error('offline'));
  await settle();
  strip('Notes')?.();
  assert.deepEqual(picks(), []);
  env.read = undefined;
  await page.reloadTabs();
  const previous = strip('Notes');
  env.scope = 'second';
  store.notifyHostConnectionChanged('');
  await settle();
  previous();
  strip('Notes')();
  assert.equal(page.selectedTabId, notes.id);
  assert.deepEqual(picks(), []);
});

test('a failed first tab read offers a retry until the computer confirms an empty list', async t => {
  const first = Promise.withResolvers();
  const { page, env, calls } = await picker(t, ['browser-select-tab', 'browser-control'], first.promise);
  assert.equal(all(page, 'TurnDots').length, 1);
  first.reject(new Error('timeout'));
  await settle();
  assert.match(textOn(page), /Could not refresh the tab list/);
  assert.doesNotMatch(textOn(page), /No page open|Docs|Notes/);
  const retry = controls(page).find(c => c.label === 'Retry').press;
  const next = Promise.withResolvers();
  env.read = next.promise;
  retry();
  retry();
  assert.equal(all(page, 'TurnDots').length, 1);
  assert.doesNotMatch(textOn(page), /No page open|Retry/);
  next.reject(new Error('timeout'));
  await settle();
  page.language = 'zh-CN';
  assert.match(textOn(page), /标签页列表更新失败/);
  assert.doesNotMatch(textOn(page), /尚未打开网页/);
  env.read = { tabs: [] };
  controls(page).find(c => c.label === '重试').press();
  await settle();
  assert.match(textOn(page), /尚未打开网页/);
  assert.doesNotMatch(textOn(page), /标签页列表更新失败|重试/);
  assert.equal(all(page, 'TurnDots').length, 0);
  assert.deepEqual(calls.map(c => c.method), ['browser.tabs', 'browser.tabs', 'browser.tabs']);
});

test('a failed tab read on return can retry without replaying a pick across a disconnect', async t => {
  const { page, store, link, env, calls, strip, sheet, picks } = await picker(t);
  link.setForeground = () => {};
  Object.assign(store, { refreshDevices: async () => {}, readChangingLists() {}, connectDeferredPairs() {} });
  strip('Notes')();
  await settle();
  const stale = strip('Docs');
  store.setForeground(false);
  textOn(page);
  env.read = Promise.reject(new Error('timeout'));
  store.setForeground(true);
  await settle();
  assert.match(textOn(page), /Could not refresh the tab list/);
  assert.doesNotMatch(textOn(page), /No page open|Docs|Notes/);
  const before = calls.length;
  assert.equal(sheet('Notes'), undefined);
  const retries = controls(page).filter(c => c.label === 'Retry');
  assert.equal(retries.length, 2);
  const late = Promise.withResolvers();
  env.read = late.promise;
  retries[1].press();
  assert.equal(all(page, 'TurnDots').length, 2);
  store.hosts[0].signal = 'offline';
  store.notifyHostConnectionChanged('h1');
  retries[0].press();
  assert.match(textOn(page), /isn't connected/);
  assert.doesNotMatch(textOn(page), /No page open|Retry|Could not refresh/);
  assert.equal(all(page, 'TurnDots').length, 0);
  link.connectionGeneration++;
  store.hosts[0].signal = 'connected';
  env.read = Promise.reject(new Error('timeout'));
  store.notifyHostConnectionChanged('h1');
  await settle();
  late.resolve({ tabs: [notes] });
  await settle();
  assert.doesNotMatch(textOn(page), /No page open|Notes/);
  env.read = { tabs: [docs, notes] };
  controls(page).find(c => c.label === 'Retry').press();
  await settle();
  stale();
  assert.equal(page.selectedTabId, docs.id);
  assert.deepEqual(calls.slice(before).map(c => c.method).filter(m => m.startsWith('browser.')), [
    'browser.tabs', 'browser.tabs', 'browser.tabs',
  ]);
  assert.equal(picks().length, 1);
  strip('Notes')();
  assert.equal(picks().length, 2);
});

test('an older computer without cached tabs needs a readable list before showing the empty state', async t => {
  const { page, store, env, calls } = await picker(t, [], []);
  assert.match(textOn(page), /No page open/);
  store.browserTabsBySession = {};
  env.read = Promise.reject(new Error('timeout'));
  textOn(page);
  await settle();
  for (const reply of [{}, { tabs: [{}] }, []]) {
    assert.doesNotMatch(textOn(page), /No page open/);
    env.read = reply;
    controls(page).find(c => c.label === 'Retry').press();
    await settle();
  }
  assert.match(textOn(page), /No page open/);
  assert.doesNotMatch(textOn(page), /Retry/);
  assert.ok(calls.every(c => c.method === 'browser.tabs'));
});

test('retrying a failed tab refresh only reads the list and restores both pickers', async t => {
  for (const inSheet of [false, true]) {
    const features = inSheet ? ['browser-select-tab'] : ['browser-select-tab', 'browser-control'];
    const { page, env, calls, picks, strip, sheet } = await picker(t, features);
    strip('Notes')();
    await settle();
    const stale = inSheet ? sheet('Docs') : strip('Docs');
    env.read = Promise.reject(new Error('offline'));
    await page.reloadTabs();
    stale();
    assert.equal(page.selectedTabId, notes.id);
    assert.equal(picks()[0].current(), false);
    assert.equal(picks().length, 1);
    assert.equal(strip('Docs'), undefined);
    if (inSheet) assert.equal(sheet('Docs'), undefined);
    assert.match(textOn(page), /Could not refresh the tab list/);
    page.language = 'zh-CN';
    assert.match(textOn(page), /标签页列表更新失败/);
    const retries = controls(page).filter(c => c.label === '重试');
    assert.equal(retries.length, inSheet ? 2 : 1);
    const before = calls.length;
    const read = Promise.withResolvers();
    env.read = read.promise;
    retries.at(-1).press();
    retries.at(-1).press();
    stale();
    assert.equal(page.selectedTabId, notes.id);
    assert.equal(strip('Docs'), undefined);
    assert.equal(all(page, 'TurnDots').length, retries.length);
    const notices = all(page, 'Stack').filter(node => node.accessibilityText?.[0] === '正在更新标签页列表…');
    assert.equal(notices.length, retries.length);
    assert.ok(notices.every(node => node.margin[0].bottom === 8));
    read.resolve({ tabs: [docs, notes] });
    await settle();
    stale();
    assert.deepEqual(calls.slice(before).map(c => [c.method, c.params]), [['browser.tabs', { sessionId: 's' }]]);
    assert.equal(page.selectedTabId, notes.id);
    assert.equal(page.allTabsOpen, inSheet);
    assert.equal(all(page, 'TurnDots').length, 0);
    assert.doesNotMatch(textOn(page), /标签页列表更新失败|重试/);
    sheet('Docs')();
    strip('Notes')();
    assert.deepEqual(picks().map(c => c.params.tabId), [notes.id, docs.id, notes.id]);
  }
});

test('an older computer still allows local picks when a tab refresh fails', async t => {
  const { page, env, picks, strip, sheet } = await picker(t, []);
  env.read = Promise.reject(new Error('offline'));
  await page.reloadTabs();
  assert.doesNotMatch(textOn(page), /Could not refresh the tab list|Retry/);
  strip('Notes')();
  assert.equal(page.selectedTabId, notes.id);
  sheet('Docs')();
  assert.equal(page.selectedTabId, docs.id);
  assert.deepEqual(picks(), []);
});

test('a pick stays with its pairing, foreground connection, allowed account and unlocked app until sent', async t => {
  for (const change of [
    f => { f.env.pairing++; },
    f => { f.link.connectionGeneration++; },
    f => { f.link.welcomeFeatures = ['browser-control']; },
    f => { f.store.hosts = []; },
    f => { f.store.hosts[0].signal = 'offline'; },
    f => { f.store.activeSessionId = 'h1/other'; },
    f => { f.page.hostId = 'elsewhere'; },
    f => { f.store.foreground = false; },
    f => { f.securityLock.isLocked = true; },
    f => { f.securityLock.lockCount++; },
    f => { f.securityLock.snapshot = () => ({ loaded: false }); },
    f => { f.securityLock.snapshot = () => ({ loaded: true, authenticating: true }); },
    f => { f.accountSession.sessionGeneration++; },
    f => { f.accountSession.state.reading.account.id = 'two'; },
    f => { f.store.savedHosts.get('h1').account = 'two'; },
    f => { f.store.clients.delete('h1'); },
    f => { f.page.aboutToDisappear(); },
  ]) {
    const f = await picker(t);
    const again = f.sheet('Docs');
    f.strip('Notes')();
    const [sent] = f.picks();
    assert.equal(sent.current(), true);
    change(f);
    assert.equal(sent.current(), false, String(change));
    again();
    assert.equal(f.picks().length, 1, String(change));
    assert.equal(f.page.selectedTabId, notes.id, String(change));
    f.page.aboutToDisappear();
  }
});

test('returning to the first computer needs a new list even with identical session and tab IDs', async t => {
  const { page, store, env, calls, strip, sheet, picks } = await picker(t);
  const oldPill = strip('Notes');
  const oldRow = sheet('Notes');
  const first = Promise.withResolvers();
  env.read = first.promise;
  const early = page.reloadTabs();
  const second = Promise.withResolvers();
  const other = [];
  store.hosts.push({ id: 'h2', name: 'Other', signal: 'connected', connection: 'direct' });
  store.connections.set('h2', { connectionGeneration: 1, welcomeFeatures: ['browser-select-tab'] });
  store.clients.set('h2', {
    wire: new LiveSessions('h2', 'Other'),
    call: async request => {
      other.push([request.method, request.params]);
      return { result: await second.promise };
    },
  });
  page.hostId = 'h2';
  textOn(page);
  assert.deepEqual(other, []);
  store.activeSessionId = page.sessionId = 'h2/s';
  textOn(page);
  assert.deepEqual(other, [['browser.tabs', { sessionId: 's' }]]);
  const last = Promise.withResolvers();
  env.read = last.promise;
  store.activeSessionId = page.sessionId = 'h1/s';
  textOn(page);
  assert.equal(calls.length, 2);
  page.hostId = 'h1';
  textOn(page);
  assert.equal(calls.length, 3);
  assert.equal(calls.at(-1).params.sessionId, 's');
  oldPill();
  oldRow();
  first.resolve({ tabs: [notes] });
  await early;
  assert.equal(strip('Notes'), undefined);
  last.resolve({ tabs: [docs, notes] });
  await settle();
  oldPill();
  oldRow();
  assert.equal(page.selectedTabId, docs.id);
  assert.deepEqual(picks(), []);
  sheet('Notes')();
  second.resolve({ tabs: [docs] });
  await settle();
  assert.equal(page.selectedTabId, notes.id);
  assert.equal(picks().length, 1);
  assert.equal(other.length, 1);
});

test('a desktop update retires earlier rows and reads without replaying a selection', async t => {
  const { page, store, env, link, strip, picks, calls } = await picker(t);
  const stale = strip('Notes');
  const client = store.clients.get('h1');
  const event = { type: 'browser.tabs', sessionId: 's', tabs: [docs] };
  const first = Promise.withResolvers();
  env.read = first.promise;
  const early = page.reloadTabs();
  store.receiveUpdate('h1', client.wire.receive({ type: 'event', event }));
  stale();
  const fresh = Promise.withResolvers();
  env.read = fresh.promise;
  textOn(page);
  stale();
  assert.equal(page.selectedTabId, docs.id);
  fresh.resolve({ tabs: [docs, { ...notes, url: 'https://example.org/new' }] });
  await settle();
  first.resolve({ tabs: [docs] });
  await early;
  stale();
  assert.deepEqual(picks(), []);
  strip('Notes')();
  assert.equal(page.addressDraft, 'https://example.org/new');
  const [pick] = picks();
  const old = strip('Docs');
  link.connectionGeneration++;
  store.notifyHostConnectionChanged('h1');
  await settle();
  old();
  assert.equal(pick.current(), false);
  assert.equal(calls.at(-1).method, 'browser.tabs');
  assert.equal(picks().length, 1);
  strip('Docs')();
  assert.equal(picks().length, 2);
});

test('late selections and failures never claim the desktop changed tabs or undo a newer pick', async t => {
  const { page, env, strip, picks, toasts } = await picker(t);
  const first = Promise.withResolvers();
  env.reply = first.promise;
  strip('Notes')();
  env.reply = undefined;
  strip('Docs')();
  await settle();
  first.reject(new Error('expired'));
  await settle();
  assert.deepEqual(toasts, []);
  assert.equal(page.selectedTabId, docs.id);
  env.reply = Promise.reject(new Error('timeout'));
  strip('Notes')();
  await settle();
  assert.equal(page.selectedTabId, notes.id);
  assert.equal(page.tabs.find(tab => tab.active).id, docs.id);
  assert.deepEqual(toasts, [browserTabsText('en').selectionUnconfirmed]);
  assert.equal(picks().length, 3);
});

test('session tools read the desktop tabs response and the demo list for the requested session', async () => {
  const { store } = openApp();
  const client = store.clients.get('h1');
  for (const result of [{ tabs: [docs] }, [docs], { tabs: [] }]) {
    client.call = async request => {
      assert.equal(request.method, 'browser.tabs');
      assert.deepEqual(request.params, { sessionId: 's' });
      return client.wire.receive({ type: 'response', id: request.id, result });
    };
    const expected = result.tabs ?? result;
    assert.deepEqual(await store.refreshBrowserTabs('h1/s'), expected);
    assert.deepEqual(store.browserTabsForSession('h1/s'), expected);
    assert.deepEqual(store.browserTabsForSession('h2/s'), []);
  }
});

test('an earlier tab read cannot undo a close event, a new read or a reconnect', async () => {
  for (const change of ['close', 'refresh', 'reconnect']) {
    const { store } = openApp();
    const client = store.clients.get('h1');
    const gate = Promise.withResolvers();
    client.call = () => gate.promise;
    const reading = store.refreshBrowserTabs('h1/s');
    if (change === 'close') {
      const event = { type: 'browser.tabs', sessionId: 's', tabs: [] };
      store.receiveUpdate('h1', client.wire.receive({ type: 'event', event }));
    } else if (change === 'refresh') {
      client.call = async () => ({ browserTabs: [] });
      await store.refreshBrowserTabs('h1/s');
    } else {
      store.connections.get('h1').connectionGeneration = 2;
    }
    gate.resolve({ browserTabs: [docs] });
    assert.deepEqual(await reading, [], change);
    assert.deepEqual(store.browserTabsForSession('h1/s'), [], change);
  }
});

async function surfaces(t, props = {}, terminals = []) {
  const calls = [];
  const store = {
    activeSessionId: 'mac/s', activeDraft: { refs: [{ kind: 'terminal', id: 'tty' }] },
    tabs: [docs, { id: 'tab:two', title: 'Notes', by: 'agent', active: false, allowed: true }],
    browserTabsForSession: id => id === 'mac/s' ? store.tabs : [],
    refreshBrowserTabs: async id => { calls.push(['read', id]); return store.browserTabsForSession(id); },
    setDraftRefs: (id, refs) => { assert.equal(id, 'mac/s'); store.activeDraft.refs = refs; },
    hostById: () => ({ name: 'Studio', terminalAllowed: true }), hostOnline: () => true,
    hostPairingKey: id => 'pair-' + id, findSession: () => undefined,
    listTerminalsFull: async () => terminals, listMobileDevicesFull: async () => [], fetchDevicesEnvironment: async () => null,
    onHostEvent: () => () => {}, onHostConnectionChange: fn => { store.connection = fn; return () => { store.connection = null; }; },
    retainDeviceListWatch() {}, releaseDeviceListWatch() {}, showToast() {}, textSizeIndex: 2,
  };
  const parts = {
    ...kit, ...browser, ...load('theme/TerminalDevicesStrings.ets'), ...load('theme/Typography.ets'),
    ...load('components/LiveSurfaceParts.ets', kit), terminalPageText, devicePreviewText, withRefs,
    APPEARANCE_KEY_TERMINAL_SIZE: 'size', APPEARANCE_KEY_TERMINAL_LEFT: 'left',
    loadStoredNumberPref: (_, n) => n, writeAppearancePref() {},
    emptySecuritySnapshot: () => ({ loaded: true }),
    securityLock: { lockCount: 0, snapshot: () => ({ loaded: true }), lockIfDue() {} },
    askLinkConfirmation: url => { calls.push(['confirm', url]); return true; },
    pasteboard: { createData: (_, text) => text, getSystemPasteboard: () => ({ setData: async text => calls.push(['copy', text]) }) },
  };
  const { YuyuBrowserTabs } = load('yuyu/YuyuBrowserTabs.ets', { ...parts, browserTabsText });
  const { SurfacesPage } = load('pages/SurfacesPage.ets', { ...parts, YuyuBrowserTabs });
  const page = open(SurfacesPage, {
    store, hostId: 'mac', sessionId: 'mac/s', embedded: true, palette: {},
    onReferenceInConversation: text => calls.push(['reference', text]), ...props,
  });
  t.after(() => page.aboutToDisappear());
  await new Promise(setImmediate);
  return { page, store, calls, SurfacesPage, action: label => controls(page).find(c => c.label.includes(label))?.press };
}

test('opening a browser tab from the session sheet uncovers the link confirmation', async t => {
  const { store, calls, SurfacesPage } = await surfaces(t);
  const { SessionPanelSheet } = load('components/SessionPanelSheets.ets', {
    SurfacesPage, sessionStrings: () => ({ panelSurfaces: 'Tools' }), scaledFont: size => size,
  });
  const sheet = Object.assign(new SessionPanelSheet.struct(), {
    store, panel: 'surfaces', sessionId: 'mac/s', projectPathOverride: '/project',
    palette: {}, strings: { language: 'en' }, onClose: () => calls.push(['close']),
  });
  textOn(sheet);
  await new Promise(setImmediate);
  const menu = controls(sheet);
  menu.find(c => c.label === 'Copy link').press();
  assert.equal(calls.some(([kind]) => kind === 'close'), false);
  menu.find(c => c.label === 'Open in browser').press();
  assert.deepEqual(calls.slice(-2), [['confirm', docs.url], ['close']]);
});

test('session tools show the current web tabs inline and follow changes without opening another view', async t => {
  const { page, store, action, calls } = await surfaces(t);
  assert.match(textOn(page), /Browser tabs/);
  assert.match(textOn(page), /Docs Active.*example.org\/docs.*Opened by you.*Notes/);
  action('Docs')();
  assert.deepEqual(store.activeDraft.refs, [
    { kind: 'terminal', id: 'tty' },
    { kind: 'page', id: docs.id, name: 'Docs', token: '@page:one' },
  ]);
  action('Open in browser')();
  action('Copy link')();
  assert.deepEqual(calls.filter(([kind]) => kind !== 'read'), [
    ['reference', '@page:one '], ['confirm', docs.url], ['copy', docs.url],
  ]);
  const stale = action('Copy link');
  store.tabs = [{ ...docs, active: false, url: 'https://example.org/next' }, { ...store.tabs[1], active: true }];
  assert.match(textOn(page), /Docs example.org\/next.*Notes Active/);
  stale();
  assert.equal(calls.filter(([kind]) => kind === 'copy').length, 1);
  store.tabs = [];
  assert.doesNotMatch(textOn(page), /Browser tabs|Docs|Notes/);
});

test('the browser list expands beside a device picker and only refreshes its own session', async t => {
  const { page, store, action, calls } = await surfaces(t, { initialFocus: 'device', language: 'zh-CN' });
  assert.match(textOn(page), /浏览器标签页.*Docs/);
  assert.doesNotMatch(textOn(page), /Notes/);
  action('浏览器标签页')();
  assert.match(textOn(page), /Docs 当前页.*Notes/);
  assert.equal(page.selectedKind, 'picker');
  store.connection('elsewhere');
  store.connection('mac');
  assert.deepEqual(calls, [['read', 'mac/s'], ['read', 'mac/s']]);
  const oldReference = action('Docs');
  page.aboutToDisappear();
  oldReference();
  assert.equal(store.connection, null);
  assert.equal(store.activeDraft.refs.length, 1);
});

test('showing tabs keeps the selected terminal mounted and a new pairing invalidates its old menu', async t => {
  const { page, store, action, calls } = await surfaces(t, { initialFocus: 'terminal' },
    [{ id: 'terminal', title: 'Shell', sessionId: 's', projectPath: '/project' }]);
  assert.equal(all(page, 'TerminalPage').length, 1);
  action('Browser tabs')();
  assert.match(textOn(page), /Notes/);
  assert.equal(all(page, 'TerminalPage').length, 1);
  assert.equal(page.selectedId, 'terminal');
  const openOld = action('Open in browser');
  store.hostPairingKey = () => 'other-pairing';
  openOld();
  assert.ok(calls.every(([kind]) => kind === 'read'));
  page.foreground = false;
  assert.doesNotMatch(textOn(page), /Browser tabs|Docs|Notes/);
});

test('a different computer never loads this session and stale menus cannot reference another draft', async t => {
  const other = await surfaces(t, { hostId: 'elsewhere' });
  assert.doesNotMatch(textOn(other.page), /Browser tabs|Docs/);
  assert.deepEqual(other.calls, []);
  const { action, calls, store } = await surfaces(t);
  const reference = action('Reference in conversation');
  store.activeSessionId = 'mac/other';
  reference();
  assert.equal(store.activeDraft.refs.length, 1);
  assert.ok(calls.every(([kind]) => kind === 'read'));
  store.tabs = [{ ...docs, url: 'file:///invalid' }];
  assert.equal(action('Open in browser'), undefined);
  assert.equal(action('Copy link'), undefined);
});

function preview() {
  const parts = { ...kit, ...browser, ...load('theme/TerminalDevicesStrings.ets') };
  const { BrowserLivePage } = load('pages/BrowserLivePage.ets', {
    ...parts, ...load('components/LiveSurfaceParts.ets', parts), scaledFont: n => n, CancelButtonStyle: { INPUT: 'input' },
  });
  const tab = { id: 't', by: 'user', title: 'Example', url: 'https://example.org/path', allowed: true };
  const calls = [];
  const page = Object.assign(new BrowserLivePage.struct(), {
    hostId: 'mac', sessionId: 'mac/s', palette: {}, tabRefresh: 'ready', visible: true, generation: 1,
    tabs: [tab], selectedTabId: 't', addressDraft: tab.url,
    store: {
      hostOnline: () => true, hostById: () => undefined, findSession: () => undefined,
      hostWelcomeFeatures: () => [kit.BROWSER_CONTROL_FEATURE], hostConnectionGeneration: () => 1,
      browserTabsForSession: () => page.tabs,
    },
    runBrowserRpc: async (...args) => { calls.push(args); },
  });
  return { page, tab, calls };
}

test('clearing the address edits only the draft while the user can control the tab', () => {
  const { page, tab, calls } = preview();
  const [input] = all(page, 'TextInput');
  assert.equal(input.cancelButton[0].style, 'input');
  input.onChange[0]('');
  assert.equal(page.addressDraft, '');
  assert.equal(tab.url, 'https://example.org/path');
  assert.deepEqual(calls, []);
  page.tabs = [{ ...tab, control: 'agent' }];
  assert.equal(all(page, 'TextInput')[0].enabled[0], false);
  page.store.hostWelcomeFeatures = () => [];
  assert.equal(all(page, 'TextInput').length, 0);
});

test('all tabs keep their site alongside current access or release status', () => {
  const { page, tab } = preview();
  page.build = () => page.AllTabsSheet();
  assert.match(textOn(page), /example\.org\/path Agent can use it/);
  page.tabs = [{ ...tab, allowed: false }];
  assert.doesNotMatch(textOn(page), /can use it/);
  page.tabs = [{ ...tab, released: true }];
  assert.match(textOn(page), /example\.org\/path Released to save memory/);
  page.tabs = [{ ...tab, control: 'agent', url: 'https://next.example/' }];
  assert.match(textOn(page), /next\.example Agent is using it/);
  page.tabs = [{ ...tab, control: 'asks' }];
  assert.match(textOn(page), /example\.org\/path Agent is waiting for you/);
});

test('only a current user grant can be revoked, including when the agent is idle', () => {
  const { page, tab, calls } = preview();
  const revoke = t => page.tabMenu(t).find(item => item.value === 'Stop Agent using it');
  assert.equal(revoke({ ...tab, by: 'agent', control: 'agent' }), undefined);
  assert.equal(revoke({ ...tab, allowed: false }), undefined);
  const menu = revoke(tab);
  menu.action();
  assert.deepEqual(calls, [['browser.revokeAccess', { sessionId: 's', tabId: 't' }]]);
  page.tabs = [{ ...tab, allowed: false }];
  menu.action();
  page.tabs = [tab];
  page.store.hostWelcomeFeatures = () => [];
  assert.equal(revoke(tab), undefined);
  menu.action();
  page.store.hostWelcomeFeatures = () => [kit.BROWSER_CONTROL_FEATURE];
  page.sessionId = 'mac/other';
  menu.action();
  assert.equal(calls.length, 1);
});

test('browser controls from a previous server cannot revoke access on the new one', () => {
  const { page, tab, calls } = preview();
  page.openedScope = page.store.hostViewScope = 'original server';
  const revoke = page.tabMenu(tab).find(item => item.value === 'Stop Agent using it');
  page.store.hostViewScope = 'another server';
  revoke.action();
  assert.deepEqual(calls, []);
  assert.equal(page.canControl(), false);
});
