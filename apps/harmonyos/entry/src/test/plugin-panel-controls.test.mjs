import assert from 'node:assert/strict';
import test from 'node:test';
import { all, controls, load, offered } from '../../../yuyu_kit/src/test/ets-page.mjs';
import * as protocol from '../main/ets/state/PluginPanelProtocol.ts';
import { yuyuUiCopy } from '../main/ets/yuyu/YuyuUiCopy.ts';

const { PluginPanelPage } = load('pages/PluginPanelPage.ets', {
  ...load('theme/WorkbenchSwarmStrings.ets'), ...protocol, yuyuUiCopy,
});

function panel(content = null) {
  const page = Object.assign(new PluginPanelPage.struct(), {
    embedded: true, loading: false, language: 'en', palette: {}, store: { hostById: () => undefined },
    hostId: 'work', pluginId: 'board', pluginMeta: { id: 'board', title: 'Board', views: [] },
    content, initialTitle: 'Board',
  });
  if (content) page.target = page.viewKey();
  return page;
}

const tick = () => new Promise(resolve => setImmediate(resolve));
const list = title => ({ ok: true, view: { kind: 'list', rows: [{ id: 'item', title }] } });
const detail = issue => ({ ok: true, view: {
  kind: 'detail', title: 'Issue ' + issue, actions: [{ id: 'archive', label: 'Archive' }],
} });

async function browsing() {
  const page = panel();
  page.viewId = 'list';
  const writes = [];
  const notices = [];
  const source = {
    read: (host, args) => args.viewId === 'list' ? list(host) : detail(args.params.issue),
    action: () => ({ ok: true }),
    plugins: () => [],
  };
  page.store.showToast = text => notices.push(text);
  page.store.requestHost = async (host, method, args, start, current, mode) => {
    if (method === 'plugins.list') return source.plugins(host);
    if (method === 'plugins.viewData') return source.read(host, args);
    assert.equal(method, 'plugins.viewAction');
    writes.push({ host, args, current, mode });
    return source.action();
  };
  page.aboutToAppear();
  await tick();
  const visit = async issue => {
    page.pushSubView('detail', { issue }, 'Issue ' + issue);
    await tick();
  };
  const refresh = () => {
    const pull = all(page, 'Refresh')[0].onRefreshing[0];
    page.refreshing = true;
    pull();
  };
  const back = () => all(page, 'Row').find(row => row.width?.[0] === 34).onClick[0]();
  const archive = () => controls(page).find(item => item.label === 'Archive').press;
  return { page, writes, notices, source, visit, refresh, back, archive };
}

test('a late detail refresh cannot replace the list or send a detail action there', async () => {
  for (const failure of [false, true]) {
    const { page, writes, source, visit, refresh, back, archive } = await browsing();
    await visit('101');
    const oldAction = archive();
    const gate = Promise.withResolvers();
    source.read = (_, args) => args.viewId === 'detail' ? gate.promise : list('Board');
    refresh();
    await tick();
    back();
    await tick();
    assert.equal(page.content.kind, 'list');
    if (failure) gate.reject(new Error('old error'));
    else gate.resolve(detail('101'));
    await tick();
    assert.equal(page.loadError, null);
    assert.equal(page.content.kind, 'list');
    assert.equal(page.refreshing, false);
    oldAction();
    assert.deepEqual(writes, []);
  }
});

test('a previous detail cannot finish a newer load or act on a different row of the same view', async () => {
  const { page, source, visit, refresh, back, archive, writes } = await browsing();
  await visit('101');
  const oldAction = archive();
  const first = Promise.withResolvers();
  const second = Promise.withResolvers();
  source.read = (_, args) => args.viewId === 'list' ? list('Board')
    : args.params.issue === '101' ? first.promise : second.promise;
  refresh();
  await tick();
  back();
  await tick();
  await visit('102');
  first.resolve(detail('101'));
  await tick();
  assert.equal(page.loading, true);
  second.resolve(detail('102'));
  await tick();
  assert.equal(page.content.title, 'Issue 102');
  oldAction();
  assert.equal(writes.length, 0);
  archive()();
  await tick();
  assert.equal(writes.length, 1);
  assert.deepEqual(writes[0].args, { pluginId: 'board', viewId: 'detail', params: { issue: '102' }, action: 'archive' });
});

test('an earlier panel request cannot publish data after changing host, plugin or root view', async () => {
  for (const [field, value] of [['hostId', 'new'], ['pluginId', 'other'], ['viewId', 'inbox']]) {
    const { page, source, refresh, visit } = await browsing();
    await visit('101');
    const gate = Promise.withResolvers();
    source.read = (host, args) => args.viewId === 'detail' ? gate.promise : list(host + '/' + args.pluginId + '/' + args.viewId);
    refresh();
    await tick();
    page[field] = value;
    controls(page);
    await tick();
    gate.resolve(detail('101'));
    await tick();
    assert.equal(page.content.kind, 'list', field);
    assert.equal(page.content.rows[0].title, [page.hostId, page.pluginId, page.viewId].join('/'));
  }
});

test('leaving a plugin view cancels a queued action and ignores late navigation and notices', async () => {
  for (const leave of ['back', 'close']) {
    const { page, source, visit, back, archive, writes, notices } = await browsing();
    await visit('101');
    const gate = Promise.withResolvers();
    source.action = () => gate.promise;
    archive()();
    assert.equal(writes.length, 1);
    if (leave === 'back') back();
    else page.aboutToDisappear?.();
    gate.resolve({ ok: true, notice: 'old', open: { view: 'detail', params: { issue: '999' } } });
    await tick();
    assert.deepEqual(notices, []);
    assert.equal(writes[0].current(), false);
    assert.equal(writes[0].mode, 'noReplay');
    if (leave === 'back') assert.equal(page.content.kind, 'list');
  }
});

test('a previous confirmation cannot submit the action on a newly opened plugin detail', async () => {
  const { page, writes, source, visit, archive, back } = await browsing();
  source.read = (_, args) => {
    if (args.viewId === 'list') return list('Board');
    const result = detail(args.params.issue);
    result.view.actions[0].destructive = true;
    return result;
  };
  await visit('101');
  archive()();
  const confirm = () => controls(page).find(c => c.label === 'Confirm').press;
  const held = confirm();
  back();
  await tick();
  assert.equal(page.confirmOpen, false);
  await visit('102');
  archive()();
  held();
  assert.equal(writes.length, 0);
  assert.equal(page.confirmOpen, true);
  confirm()();
  await tick();
  assert.equal(writes.length, 1);
  assert.deepEqual(writes[0].args.params, { issue: '102' });
});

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
