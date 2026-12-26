import assert from 'node:assert/strict';
import test from 'node:test';
import { all, controls, load, offered } from '../../../yuyu_kit/src/test/ets-page.mjs';
import * as protocol from '../main/ets/state/PluginPanelProtocol.ts';
import { yuyuUiCopy } from '../main/ets/yuyu/YuyuUiCopy.ts';

const { PluginPanelPage } = load('pages/PluginPanelPage.ets', {
  ...load('theme/WorkbenchSwarmStrings.ets'), ...protocol, yuyuUiCopy,
});

function panel(content = null) {
  return Object.assign(new PluginPanelPage.struct(), {
    embedded: true, loading: false, language: 'en', palette: {}, store: { hostById: () => undefined },
    hostId: 'work', pluginId: 'board', pluginMeta: { id: 'board', title: 'Board', views: [] },
    content, initialTitle: 'Board',
  });
}

test('the embedded panel offers reload and settings even when no content came back', () => {
  const page = panel();
  const events = [];
  page.onOpenPluginSettings = id => events.push(id);
  page.loadAll = () => events.push('reload');
  const items = controls(page);
  items.find(c => c.label === 'Plugin settings').press();
  items.find(c => c.label === 'Reload').press();
  assert.deepEqual(events, ['board', 'reload']);
  page.acting = true;
  assert.ok(!controls(page).some(c => c.label === 'Plugin settings'));
});
