import assert from 'node:assert/strict';
import test from 'node:test';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { all, controls, load, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import * as browser from '../main/ets/state/MobileDeviceProtocol.ts';
import { withRefs } from '../main/ets/state/ComposerDrafts.ts';
import { devicePreviewText } from '../main/ets/yuyu/YuyuDeviceText.ts';
import { terminalPageText } from '../main/ets/yuyu/YuyuProjectToolsText.ts';
import { browserTabsText } from '../main/ets/yuyu/YuyuBrowserText.ts';
import { openApp } from './app-store.mjs';

const docs = { id: 'tab:one', title: 'Docs', url: 'https://example.org/docs', by: 'user', active: true, allowed: false };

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
    ...parts, ...load('components/LiveSurfaceParts.ets', parts), CancelButtonStyle: { INPUT: 'input' },
  });
  const tab = { id: 't', by: 'user', title: 'Example', url: 'https://example.org/path', allowed: true };
  const calls = [];
  const page = Object.assign(new BrowserLivePage.struct(), {
    hostId: 'mac', sessionId: 'mac/s', palette: {}, loading: false,
    tabs: [tab], selectedTabId: 't', addressDraft: tab.url,
    store: { hostById: () => undefined, findSession: () => undefined, hostWelcomeFeatures: () => [kit.BROWSER_CONTROL_FEATURE] },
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
