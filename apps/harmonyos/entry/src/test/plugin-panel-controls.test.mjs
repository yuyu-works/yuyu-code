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

test('long-pressing a panel row keeps disabled actions inert and asks before destructive ones', () => {
  const page = panel({ kind: 'list', scope: [], actions: [], rows: [{
    id: '123', title: 'Note', badges: [], actions: [
      { id: 'locked', label: 'Locked', disabled: true },
      { id: 'remove', label: 'Remove', destructive: true },
    ],
  }] });
  assert.ok(controls(page).some(c => c.label === 'Remove'));
  const actions = offered(page);
  actions.find(c => c.label === 'Locked').press();
  assert.equal(page.acting, false);
  actions.find(c => c.label === 'Remove').press();
  assert.equal(page.confirmOpen, true);
  assert.equal(page.pendingConfirm.rowId, '123');
  assert.equal(page.pendingConfirm.action.id, 'remove');
});

test('a row with no actions has neither a button menu nor a long-press menu', () => {
  const page = panel({ kind: 'list', scope: [], actions: [], rows: [
    { id: 'empty', title: 'Note', badges: [], actions: [] },
  ] });
  assert.ok(!all(page, 'Text').some(node => node.bindMenu));
  assert.ok(![...all(page, 'Row'), ...all(page, 'Stack')].some(node => node.bindContextMenu));
});

test('pull to refresh stops on lists and details even during an action or confirmation', async () => {
  for (const kind of ['list', 'detail']) {
    const page = panel({ kind, scope: [], actions: [], rows: [], fields: [], badges: [] });
    let loads = 0;
    page.loadAll = () => loads++;
    const pull = all(page, 'Refresh')[0].onRefreshing[0];
    for (const blocked of ['acting', 'confirmOpen', 'loading']) {
      page[blocked] = true;
      page.refreshing = true;
      pull();
      assert.equal(page.refreshing, false);
      assert.equal(page[blocked], true);
      page[blocked] = false;
    }
    assert.equal(loads, 0);
    page.refreshing = true;
    pull();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(loads, 1);
    assert.equal(page.refreshing, false);
  }
});
