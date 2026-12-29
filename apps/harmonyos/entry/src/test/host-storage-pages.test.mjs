import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { openApp } from './app-store.mjs';
import { controls, load, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { formatDiskBytes } from '../../../yuyu_kit/src/main/ets/index.ts';
import { HostStorageState, canClean } from '../main/ets/state/HostStorageState.ts';
import { HostImportState } from '../main/ets/state/HostImportState.ts';
import { storageDestination } from '../main/ets/state/HostStorageProtocol.ts';

function parts() {
  return { HostStorageState, HostImportState, canClean, formatDiskBytes, storageDestination, scaledFont: n => n,
    ...load('theme/HostAdminStrings.ets'), ...load('yuyu/HostStorageStrings.ets') };
}

function button(page, name) {
  const control = controls(page).find(c => c.label.includes(name));
  assert.ok(control, 'missing control ' + name);
  return control;
}

const computer = requestHost => ({
  hostId: 'a', palette: {}, strings: { language: 'en' },
  store: Object.assign(openApp().store, { requestHost, textSizeIndex: 2, hostOnline: () => true, hostConnectionGeneration: () => 1,
    hostDetails: () => ({ storage: true, sessionImportV2: true }),
    onHostConnectionChange: () => () => {}, refreshHostProjects: async () => {} }),
});

test('computer management follows both capabilities and the current language', () => {
  const { HostViewPage } = load('pages/HostViewPage.ets', parts());
  const page = Object.create(HostViewPage.struct.prototype);
  const opened = [];
  const details = {};
  Object.assign(page, computer(), { build: page.StorageEntry, onNavigate: dest => opened.push(dest) });
  page.store.hostDetailsByHost = { a: details };
  assert.equal(controls(page).length, 0);
  details.sessionImportV2 = true;
  button(page, 'External sessions').press();
  details.storage = true;
  button(page, 'Storage').press();
  page.strings = { language: 'zh-CN' };
  assert.match(textOn(page), /存储/);
  assert.deepEqual(opened, ['importSessions', 'storage']);
});

test('cleanup names each action, preserves history and redraws the returned scan and errors', async () => {
  const { HostStoragePage } = load('pages/HostStoragePage.ets', parts());
  const categories = ['threads', 'searchIndex', 'caches', 'future'].map(id =>
    ({ id, bytes: 12, fileCount: 1, protected: false, cleanable: true, rebuilds: id === 'searchIndex' }));
  const scan = { scannedAt: 5, totalBytes: 48, cleanableBytes: 24, categories };
  const writes = [];
  let dialog;
  const props = computer(async (id, method, params) => {
    if (method === 'storage.scan') return scan;
    writes.push(params.categories);
    return { freedBytes: 8, items: [{ id: 'caches', ok: false, error: 'locked' }, { id: 'searchIndex', ok: true }],
      scan: { ...scan, totalBytes: 40, categories: categories.map(c => c.id === 'searchIndex' ? { ...c, bytes: 4 } : c) } };
  });
  const page = open(HostStoragePage, { ...props, getUIContext: () => ({ showAlertDialog(d) { dialog = d; } }) });
  await setImmediate();
  assert.ok(button(page, 'External sessions'));
  assert.ok(!controls(page).some(c => /future|threads\.db/.test(c.label)));
  button(page, 'search.db').press();
  button(page, 'HTTP').press();
  button(page, 'Clean selected').press();
  assert.deepEqual(writes, []);
  assert.match(dialog.message, /Rebuild.*search\.db/);
  assert.match(dialog.message, /Cookies/);
  assert.match(dialog.message, /Read-only/);
  dialog.secondaryButton.action();
  await setImmediate();
  assert.deepEqual(writes, [['searchIndex', 'caches']]);
  assert.match(textOn(page), /locked/);
  assert.ok(textOn(page).includes(formatDiskBytes(40)), 'stale storage total');
  page.strings = { language: 'zh-CN' };
  assert.match(textOn(page), /会话历史数据库/);
  page.aboutToDisappear();
});

test('the import list shows all eight reasons and retries only failed rows', async () => {
  const { HostImportSessionsPage } = load('pages/HostImportSessionsPage.ets', parts());
  const codes = ['cwd_missing', 'held_outside', 'unregistered_config_dir', 'not_found', 'busy',
    'agent_unavailable', 'invalid_params', 'internal'];
  const sessions = Array.from({ length: 10 }, (_, i) => ({ dedupeKey: 'codex\0config\0' + i,
    harnessId: 'codex', acpSessionId: String(i), title: 'Title ' + i, tooLarge: i === 9 }));
  const sends = [];
  const page = open(HostImportSessionsPage, computer(async (id, method, params) => {
    if (!params.items) return { sessions };
    sends.push(params.items.length);
    return { results: params.items.map(({ clientKey }, i) => i === 8 || sends.length > 1
      ? { clientKey, ok: true } : { clientKey, ok: false, error: { code: codes[i] } }) };
  }));
  await setImmediate();
  assert.match(textOn(page), /too large/i);
  button(page, 'Select all').press();
  button(page, 'Import 9').press();
  await setImmediate();
  for (const language of ['en', 'zh-CN']) {
    page.strings = { language };
    const reasons = codes.map(code => parts().importFailure(code, language));
    assert.equal(new Set(reasons).size, 8, 'failure codes share a generic message');
    for (const reason of reasons) assert.ok(textOn(page).includes(reason), 'missing failure reason ' + reason);
  }
  button(page, '仅重试失败').press();
  await setImmediate();
  assert.deepEqual(sends, [9, 8]);
  assert.match(textOn(page), /已导入 8 \/ 共 8/);
  page.aboutToDisappear();
});

test('a reconnect redraws uncertain copies and requires a manual choice', async () => {
  const { HostImportSessionsPage } = load('pages/HostImportSessionsPage.ets', parts());
  const reply = Promise.withResolvers();
  const held = { dedupeKey: 'fork', title: 'Other tool', acpSessionId: 'id', harnessId: 'codex', held: true };
  const props = computer(async (id, method) => method === 'sessions.importBatch' ? reply.promise : { sessions: [held] });
  let online = true;
  let changed;
  props.store.onHostConnectionChange = listener => { changed = listener; return () => {}; };
  props.store.hostOnline = () => online;
  const page = open(HostImportSessionsPage, props);
  await setImmediate();
  button(page, 'Select all').press();
  button(page, 'Import 1').press();
  online = false;
  changed('a');
  assert.match(textOn(page), /Offline/);
  online = true;
  changed('a');
  reply.reject(new Error('Request cancelled'));
  await setImmediate();
  assert.match(textOn(page), /A copy may already exist/);
  assert.equal(controls(page).some(c => c.label.includes('Select all')), false);
  button(page, 'Other tool').press();
  assert.ok(button(page, 'Import 1'));
  page.aboutToDisappear();
});

for (const leavePending of [false, true]) {
  test('reopening skips a fork left ' + (leavePending ? 'mid-send' : 'after a disconnect'), async () => {
    const { HostImportSessionsPage } = load('pages/HostImportSessionsPage.ets', parts());
    const reply = Promise.withResolvers();
    const sessions = ['copy', 'ordinary'].map(key => ({
      dedupeKey: key, title: key, harnessId: 'codex', acpSessionId: key, held: key === 'copy',
    }));
    const writes = [];
    const props = computer(async (id, method, params) => {
      if (!params.items) return { sessions };
      writes.push(params.items);
      if (writes.length === 1) return reply.promise;
      return { results: params.items.map(({ clientKey }) => writes.length === 2
        ? { clientKey, ok: false, error: { code: 'busy' } } : { clientKey, ok: true }) };
    });
    const first = open(HostImportSessionsPage, props);
    await setImmediate();
    button(first, 'Select all').press();
    button(first, 'Import 2').press();
    if (!leavePending) {
      reply.reject(new Error('Request cancelled'));
      await setImmediate();
    }
    first.aboutToDisappear();
    const other = open(HostImportSessionsPage, { ...props, hostId: 'b' });
    await setImmediate();
    button(other, 'Select all').press();
    assert.ok(button(other, 'Import 2'), 'a different computer inherited the warning');
    other.aboutToDisappear();
    const page = open(HostImportSessionsPage, props);
    await setImmediate();
    const warning = textOn(page);
    button(page, 'Select all').press();
    button(page, 'Import ').press();
    await setImmediate();
    assert.equal(writes.flat().filter(item => item.fork).length, 1, 'reopening sent another fork');
    assert.match(warning, /A copy may already exist/);
    button(page, 'Retry failed only').press();
    await setImmediate();
    assert.deepEqual(writes.slice(1).map(batch => batch.map(item => item.acpSessionId)), [['ordinary'], ['ordinary']]);
    button(page, 'copy').press();
    button(page, 'Import 1').press();
    await setImmediate();
    assert.equal(writes.at(-1)[0].fork, true);
    assert.deepEqual(page.model.rows, [], 'manual success did not finish this visit');
    page.aboutToDisappear();
    const next = open(HostImportSessionsPage, props);
    await setImmediate();
    assert.match(textOn(next), /A copy may already exist/, 'manual success erased the unanswered first attempt');
    if (leavePending) {
      reply.resolve({ results: writes[0].map(({ clientKey }) => ({ clientKey, ok: true })) });
      await setImmediate();
      assert.doesNotMatch(textOn(next), /A copy may already exist/, 'confirmed fork still marked');
      assert.deepEqual(next.model.rows.map(row => row.dedupeKey), ['ordinary']);
    }
    next.aboutToDisappear();
  });
}

test('a late receipt clears only its own pending copy after leaving', async () => {
  const { HostImportSessionsPage } = load('pages/HostImportSessionsPage.ets', parts());
  const replies = [Promise.withResolvers(), Promise.withResolvers()];
  const sessions = ['one', 'two'].map(key => ({
    dedupeKey: key, title: key, harnessId: 'codex', acpSessionId: key, held: true,
  }));
  const writes = [];
  const props = computer(async (id, method, params) => {
    if (!params.items) return { sessions };
    writes.push(params.items);
    return replies[writes.length - 1].promise;
  });
  const first = open(HostImportSessionsPage, props);
  await setImmediate();
  button(first, 'Select all').press();
  button(first, 'Import 2').press();
  first.aboutToDisappear();
  const second = open(HostImportSessionsPage, props);
  await setImmediate();
  assert.equal(second.model.uncertain.size, 2, 'leaving forgot in-flight copies');
  second.model.toggle('two');
  button(second, 'Import 1').press();
  second.aboutToDisappear();
  const third = open(HostImportSessionsPage, props);
  await setImmediate();
  const revision = third.revision;
  replies[0].resolve({ results: writes[0].map(({ clientKey }) => ({ clientKey, ok: true })) });
  await setImmediate();
  assert.ok(third.revision > revision, 'the open page did not redraw');
  assert.deepEqual([...third.model.uncertain.keys()], ['two'], 'late success cleared the newer attempt');
  replies[1].resolve({ results: [{ clientKey: writes[1][0].clientKey, ok: false, error: { code: 'busy' } }] });
  await setImmediate();
  assert.doesNotMatch(textOn(third), /A copy may already exist/, 'late rejection kept a warning');
  assert.deepEqual(third.model.rows, [], 'the older success did not complete both copies');
  assert.equal(third.model.errors.size, 0, 'a late rejection undid an earlier success');
  third.aboutToDisappear();
});

test('the incomplete list warning clears in both languages after a full read', async () => {
  const { HostImportSessionsPage } = load('pages/HostImportSessionsPage.ets', parts());
  const sessions = ['codex', 'claude-code', 'gemini'].map(harnessId => ({
    harnessId, dedupeKey: harnessId, acpSessionId: harnessId, title: 'From ' + harnessId,
  }));
  const pages = [
    { sessions, warnings: [] },
    { sessions: [sessions[2]], unreadable: [{ harnessId: 'codex', count: 2 }], nextCursor: 'more' },
    { sessions: [], warnings: [{ harnessId: 'claude-code', agentId: null, message: 'unavailable' }] },
    { sessions: [sessions[2]], warnings: [] },
  ];
  const page = open(HostImportSessionsPage, computer(async () => pages.shift()));
  await setImmediate();
  button(page, 'Select all').press();
  button(page, 'Refresh').press();
  await setImmediate();
  assert.match(textOn(page), /list may be incomplete/i, 'partial discovery had no warning');
  assert.ok(button(page, 'Import 3'));
  for (const row of sessions) assert.ok(textOn(page).includes(row.title));
  page.strings = { language: 'zh-CN' };
  assert.match(textOn(page), /有些会话这次没读出来，列表可能不全/);
  button(page, '刷新').press();
  await setImmediate();
  assert.doesNotMatch(textOn(page), /列表可能不全|From codex|From claude-code/);
  page.strings = { language: 'en' };
  assert.doesNotMatch(textOn(page), /list may be incomplete/i);
  assert.ok(button(page, 'Import 1'));
  page.aboutToDisappear();
});

test('an unreadable first listing does not claim there are no sessions', async () => {
  const { HostImportSessionsPage } = load('pages/HostImportSessionsPage.ets', parts());
  const page = open(HostImportSessionsPage, computer(async () => ({
    sessions: [], warnings: [], unreadable: [{ harnessId: 'codex', count: 1 }],
  })));
  await setImmediate();
  assert.doesNotMatch(textOn(page), /No external sessions/, 'incomplete list shown as empty');
  assert.match(textOn(page), /list may be incomplete/i);
  page.aboutToDisappear();
});

test('a failed reconnect scan still shows the uncertain cleanup result', async () => {
  const { HostStoragePage } = load('pages/HostStoragePage.ets', parts());
  const reply = Promise.withResolvers();
  const category = { id: 'caches', bytes: 10, fileCount: 1, cleanable: true, protected: false };
  let online = true;
  let changed;
  let dialog;
  let scans = 0;
  const props = computer(async (id, method) => {
    if (method === 'storage.clean') return reply.promise;
    if (++scans > 1) throw new Error('scan failed');
    return { scannedAt: 5, totalBytes: 10, cleanableBytes: 10, categories: [category] };
  });
  props.store.hostOnline = () => online;
  props.store.onHostConnectionChange = listener => { changed = listener; return () => {}; };
  const page = open(HostStoragePage, { ...props, getUIContext: () => ({ showAlertDialog(d) { dialog = d; } }) });
  await setImmediate();
  button(page, 'HTTP').press();
  button(page, 'Clean selected').press();
  dialog.secondaryButton.action();
  online = false;
  changed('a');
  reply.reject(new Error('Request cancelled'));
  online = true;
  changed('a');
  await setImmediate();
  assert.match(textOn(page), /Couldn’t scan storage/);
  assert.match(textOn(page), /Cleanup couldn’t be confirmed/, 'failed scan hid the uncertain cleanup result');
  page.strings = { language: 'zh-CN' };
  assert.match(textOn(page), /扫描存储空间失败/);
  assert.match(textOn(page), /未收到完整的清理结果/);
  page.aboutToDisappear();
});

function copyImport() {
  const { HostImportSessionsPage } = load('pages/HostImportSessionsPage.ets', parts());
  const sessions = ['held', 'ordinary'].map(key => ({
    dedupeKey: key, title: key, harnessId: 'codex', acpSessionId: key, held: key === 'held',
  }));
  const writes = [];
  const replies = [];
  const props = computer(async (id, method, params) => {
    if (!params.items) return { sessions };
    writes.push(params.items);
    const reply = Promise.withResolvers();
    replies.push(reply);
    return reply.promise;
  });
  return {
    async enter() {
      const page = open(HostImportSessionsPage, props);
      await setImmediate();
      return page;
    },
    async answer(index, code) {
      replies[index].resolve({ results: writes[index].map(({ clientKey }) => code
        ? { clientKey, ok: false, error: { code } } : { clientKey, ok: true }) });
      await setImmediate();
    },
    forks: () => writes.flat().filter(item => item.fork === true).length,
    writes,
  };
}

for (const active of [true, false]) {
  test('late fork success ' + (active ? 'after reopening' : 'between visits') + ' prevents another copy', async () => {
    const host = copyImport();
    const first = await host.enter();
    button(first, 'held').press();
    button(first, 'Import 1').press();
    first.aboutToDisappear();
    if (!active) await host.answer(0);
    const page = await host.enter();
    if (active) await host.answer(0);
    const visible = page.model.rows.map(row => row.dedupeKey);
    button(page, 'Refresh').press();
    await setImmediate();
    button(page, 'Select all').press();
    button(page, 'Import ').press();
    assert.equal(host.forks(), 1, 'late success allowed another fork');
    assert.deepEqual(visible, ['ordinary']);
    assert.deepEqual(host.writes[1].map(item => item.acpSessionId), ['ordinary']);
    await host.answer(1);
    page.aboutToDisappear();
    const next = await host.enter();
    assert.ok(button(next, 'held'), 'late success suppressed a later visit');
    next.aboutToDisappear();
  });
}

test('retrying failures skips a copy whose first attempt still has no receipt', async () => {
  const host = copyImport();
  const first = await host.enter();
  button(first, 'held').press();
  button(first, 'Import 1').press();
  first.aboutToDisappear();
  const page = await host.enter();
  button(page, 'held').press();
  button(page, 'Import 1').press();
  await host.answer(1, 'agent_unavailable');
  button(page, 'Retry failed only').press();
  assert.equal(host.forks(), 2, 'retry sent a third fork while the first was unresolved');
  assert.match(textOn(page), /A copy may already exist/);
  button(page, 'Select all').press();
  assert.deepEqual([...page.model.selected], ['ordinary']);
  button(page, 'held').press();
  await host.answer(0);
  assert.deepEqual(page.model.rows.map(row => row.dedupeKey), ['ordinary']);
  assert.deepEqual([...page.model.selected], ['ordinary']);
  assert.equal(page.model.errors.size, 0, 'late success left a retryable failure');
  page.aboutToDisappear();
});

for (const earlier of [0, 1]) {
  test('two unresolved copies can settle independently, first reply from attempt ' + (earlier + 1), async () => {
    const host = copyImport();
    for (let i = 0; i < 2; i++) {
      const page = await host.enter();
      button(page, 'held').press();
      button(page, 'Import 1').press();
      page.aboutToDisappear();
    }
    const current = await host.enter();
    await host.answer(earlier, 'busy');
    button(current, 'Select all').press();
    button(current, 'Import ').press();
    assert.equal(host.forks(), 2, 'one refusal made another attempt selectable');
    await host.answer(2);
    const revision = current.revision;
    await host.answer(1 - earlier, 'agent_unavailable');
    assert.equal(current.model.uncertain.size, 0, 'both attempts have now reported');
    assert.ok(current.revision > revision, 'the last refusal did not refresh the warning');
    assert.equal(current.model.errors.size, 0, 'late refusals became current failures');
    assert.ok(!controls(current).some(c => c.label.includes('Retry failed only')));
    button(current, earlier === 0 ? 'Select all' : 'held').press();
    button(current, 'Import 1').press();
    assert.equal(host.forks(), 3, 'a settled copy could not be selected again');
    await host.answer(3);
    assert.equal(current.model.rows.length, 0);
    current.aboutToDisappear();
  });
}

test('a late refusal cannot retry an already successful copy on a new visit', async () => {
  const host = copyImport();
  const first = await host.enter();
  button(first, 'held').press();
  button(first, 'Import 1').press();
  first.aboutToDisappear();
  const second = await host.enter();
  button(second, 'held').press();
  button(second, 'Import 1').press();
  await host.answer(1);
  second.aboutToDisappear();
  const page = await host.enter();
  button(page, 'ordinary').press();
  button(page, 'Import 1').press();
  await host.answer(2, 'busy');
  await host.answer(0, 'agent_unavailable');
  button(page, 'Retry failed only').press();
  assert.equal(host.forks(), 2, 'late refusal caused a third fork');
  assert.deepEqual(host.writes[3].map(item => item.acpSessionId), ['ordinary']);
  await host.answer(3);
  page.aboutToDisappear();
});

test('a late refusal preserves both current picks until import', async () => {
  const host = copyImport();
  const first = await host.enter();
  button(first, 'held').press();
  button(first, 'Import 1').press();
  first.aboutToDisappear();
  const page = await host.enter();
  button(page, 'held').press();
  button(page, 'ordinary').press();
  await host.answer(0, 'agent_unavailable');
  button(page, 'Import ').press();
  assert.deepEqual(host.writes[1].map(item => item.acpSessionId), ['held', 'ordinary'],
    'late refusal dropped the selected copy');
  assert.equal(host.forks(), 2);
  await host.answer(1);
  page.aboutToDisappear();
});

test('storage keeps the archive entry out of the original layout and forwards an explicit empty path', () => {
  const calls = [];
  for (const enabled of [false, true]) {
    const scope = { ...parts(), ...load('theme/ProjectStrings.ets'), IOS_PARITY_UI: enabled };
    Object.assign(scope, load('yuyu/parity/YuyuArchiveBar.ets', scope));
    const { HostStoragePage } = load('pages/HostStoragePage.ets', scope);
    const page = open(HostStoragePage, { ...computer(async () => null), onOpenArchived: (...args) => calls.push(args) });
    if (enabled) {
      for (const path of [null, '/app', '']) {
        page.projectPath = path;
        button(page, 'Archived sessions').press();
      }
    } else assert.doesNotMatch(textOn(page), /Archived sessions/);
    page.aboutToDisappear();
  }
  assert.deepEqual(calls, [['a', null], ['a', '/app'], ['a', '']]);
});
