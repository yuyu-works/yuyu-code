import assert from 'node:assert/strict';
import test from 'node:test';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { all, load, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import * as browser from '../main/ets/state/MobileDeviceProtocol.ts';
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
