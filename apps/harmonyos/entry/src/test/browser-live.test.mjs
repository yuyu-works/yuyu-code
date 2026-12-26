import assert from 'node:assert/strict';
import test from 'node:test';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { all, load, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import * as browser from '../main/ets/state/MobileDeviceProtocol.ts';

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
