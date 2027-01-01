import assert from 'node:assert/strict';
import test from 'node:test';

import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { all, controls, load, open, textNodes, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { BackSteps } from '../main/ets/state/BackSteps.ts';
import * as model from '../main/ets/yuyu/parity/YuyuLibraryModel.ts';
import * as stopText from '../main/ets/yuyu/YuyuTaskStopText.ts';
import { libraryWords } from '../main/ets/yuyu/parity/YuyuLibraryText.ts';

const host = id => ({ id, name: 'Computer ' + id, signal: 'connected' });
const read = hostId => ({ hostId, artifacts: 'ready', tasks: 'ready', market: 'ready',
  installed: { counts: { all: 0 }, items: [] }, updates: [], retryStep: true });
const art = (hostId, n, extra = {}) => ({
  hostId, hostName: 'Computer ' + hostId, id: 'doc' + n, title: 'Document ' + n, updatedAt: n, project: '/app', kind: 'document', ...extra,
});
const task = (hostId, n, extra = {}) => ({
  hostId, id: 't' + n, title: 'Task ' + n, projectPath: '/app', updatedAt: n, createdAt: 0,
  status: 'running', workflowName: 'Build', steps: [{ id: 'build', state: 'running', name: 'Write' }],
  at: 1, ...extra,
});
const input = () => ({
  hosts: [host('a'), host('b')], selectedHostId: 'a', reads: [read('a'), read('b')],
  projects: [{ hostId: 'a', path: '/app', name: 'Front' }, { hostId: 'b', path: '/app', name: 'Back' }],
  artifacts: [], tasks: [], views: [], taskSessions: [], allowMarket: true, language: 'en',
});
const view = (data, scope = {}, expanded = false) => model.libraryModel(data, scope, expanded);

test('only a successful read is empty, an unsupported method has no entry', () => {
  const data = input();
  data.hosts.pop();
  for (const state of ['loading', 'failed', 'ready', 'unsupported']) {
    data.reads[0] = { hostId: 'a', artifacts: state, tasks: state, market: state,
      installed: state === 'ready' ? read('a').installed : undefined };
    const expected = state === 'ready' ? 'empty' : state === 'unsupported' ? 'hidden' : state;
    const page = view(data);
    assert.equal(page.artifacts.state, expected);
    assert.equal(page.tasks.state, expected);
    assert.equal(page.market.state, expected);
  }
  data.reads = [];
  assert.equal(view(data).tasks.state, 'loading');
  data.hosts[0].signal = 'offline';
  assert.equal(view(data).artifacts.state, 'offline');
  data.artifacts.push(art('a', 1));
  assert.equal(view(data).artifacts.state, 'results');
  assert.equal(view(data).artifacts.notices[0].state, 'offline');
  data.hosts = [];
  data.unreadable = true;
  assert.equal(view(data).state, 'failed');
});

test('merges computers by date, keeps partial failures visible and scopes to the host plus project', () => {
  const data = input();
  data.reads[0].artifacts = 'failed';
  data.reads[0].tasks = 'failed';
  data.artifacts = Array.from({ length: 10 }, (_, i) => art('b', i));
  data.artifacts.push(art('a', 1), art('b', 11, { scratch: true }), art('b', 12, { deletedAt: 1 }));
  data.tasks = [task('a', 1), task('b', 1), task('b', 2, { archivedAt: 2 })];
  const all = view(data);
  assert.equal(all.artifacts.total, 12);
  assert.equal(all.artifacts.rows.length, 8);
  assert.equal(all.artifacts.rows[0].id, 'doc11');
  assert.deepEqual(all.tasks.rows.map(row => row.task.hostId), ['a', 'b']);
  assert.equal(all.tasks.notices[0].name, 'Computer a');
  const hostOnly = view(data, { hostId: 'b' });
  assert.equal(hostOnly.artifacts.total, 11);
  assert.equal(hostOnly.artifacts.notices.length, 0);
  const page = view(data, { hostId: 'b', project: '/app' });
  assert.equal(page.artifacts.total, 10);
  assert.equal(page.artifacts.rows[0].id, 'doc9');
  assert.equal(page.tasks.total, 1);
  assert.equal(page.market.state, 'hidden');
  assert.equal(data.selectedHostId, 'a');
});

test('task preview prioritizes needs, then running and stopped, with two recent finishes as fallback', () => {
  const data = input();
  data.tasks = [task('a', 1, { needsYou: true }), task('b', 2), task('b', 3), task('b', 4),
    task('a', 5, { needsYou: true }), task('b', 6, { error: true, steps: [{ id: 'x', name: 'Compile', state: 'error', rounds: 1 }] })];
  data.views = [{ summary: data.tasks[4], needs: [{ kind: 'stuck', stepId: 'build' }] }];
  const done = Array.from({ length: 12 }, (_, i) => task('a', i + 10, { status: 'done' }));
  data.tasks.push(...done);
  const page = view(data);
  assert.deepEqual(page.tasks.rows.map(row => row.task.id), ['t1', 't4', 't3', 't2']);
  assert.equal(page.live, 6);
  assert.deepEqual(page.groups.map(g => g.stand), ['needsYou', 'running', 'stopped', 'finished']);
  assert.equal(page.groups[2].rows[1].retryStep, 'build');
  assert.equal(page.groups[3].rows.length, 9);
  assert.equal(view(data, {}, true).groups[3].rows.length, 12);
  data.tasks = done;
  assert.deepEqual(view(data).tasks.rows.map(row => row.task.id), ['t21', 't20']);
});

test('market respects policy and excludes stale actions on failed or unsupported computers', () => {
  const data = input();
  for (const r of data.reads) {
    const items = Array.from({ length: 4 }, (_, i) => ({
      kind: 'skill', id: 'item' + i, name: 'Skill ' + i, isProblem: true, status: 'needs_setup',
    }));
    r.installed = { counts: { all: items.length }, items };
    r.updates = [items[0]];
  }
  data.reads[0].market = 'unsupported';
  assert.equal(view(data).market.total, 4);
  assert.equal(view(data).market.rows.length, 3);
  assert.deepEqual(view(data).updates.map(u => u.hostId), ['b']);
  data.reads[1].market = 'failed';
  assert.equal(view(data).market.state, 'failed');
  assert.equal(view(data).updates.length, 0);
  data.allowMarket = false;
  assert.equal(view(data).market.state, 'hidden');
});

const metrics = load('theme/Metrics.ets', { LengthMetrics: { vp: n => n } });
const theme = { ...metrics, ...load('theme/Typography.ets') };
const { LIGHT_PALETTE, DARK_PALETTE } = load('theme/Palette.ets', kit);
const { stringsFor } = load('theme/Strings.ets');
const tables = Object.assign({}, ...[
  'Artifact', 'BotV2', 'Project', 'Marketplace', 'HomeNewSession', 'ProvidersThemes', 'UsageFilter',
].map(name => load('theme/' + name + 'Strings.ets', kit)));

function mount(t, data, props = {}, cachedArtifactPreview = () => undefined) {
  const { PopEntry } = load('components/PopMenu.ets', { ...theme, backSteps: new BackSteps() });
  const { YuyuLibraryPage } = load('yuyu/parity/YuyuLibraryPage.ets', {
    ...kit, ...theme, ...tables, ...model, ...stopText, libraryWords, PopEntry, cachedArtifactPreview,
    ...load('theme/WorkflowStrings.ets', load('theme/RoutineStrings.ets')),
    ...load('components/GlassParts.ets', theme),
    emptyInstanceSnapshot: () => ({}), partsWords: () => ({ closeMenu: 'Close menu' }),
  });
  const store = {
    ...data, artifactLoading: [], artifactFailures: [], unreadableHostIds: [], textSizeIndex: 2,
    agentDisplayName: (hostId, id) => hostId + '/' + id,
    projectsForHost: id => data.projects.filter(p => p.hostId === id),
    hostOnline: id => data.hosts.some(h => h.id === id && h.signal === 'connected'),
    taskViewFor: (hostId, id) => data.views.find(v => v.summary.hostId === hostId && v.summary.id === id),
  };
  const page = open(YuyuLibraryPage, {
    store, reads: data.reads, strings: stringsFor('en'), palette: LIGHT_PALETTE,
    instance: { initialized: true, policy: { allowPublicMarketplace: true } }, ...props,
    getUIContext: () => ({
      px2vp: n => n / 2,
      getComponentUtils: () => ({
        getRectangleById: id => id === 'library-stage'
          ? { windowOffset: { x: 100, y: 200 }, size: { width: 720, height: 1280 } }
          : { windowOffset: { x: 550, y: 240 }, size: { width: 240, height: 88 } },
      }),
    }),
  });
  t.after(() => page.aboutToDisappear());
  return page;
}

function press(page, label, index = 0) {
  const button = controls(page).filter(c => c.label.includes(label))[index];
  assert.ok(button, label + ' in ' + textOn(page));
  button.press();
}

test('both routes build empty and full, in English and Chinese at large type', t => {
  for (const allTasks of [false, true]) {
    const data = input();
    const page = mount(t, data, { allTasks });
    assert.match(textOn(page), allTasks ? /No tasks yet/ : /Ask for one/);
    page.store.textSizeIndex = 6;
    page.isDark = true;
    page.palette = DARK_PALETTE;
    page.strings = stringsFor('zh-CN');
    assert.match(textOn(page), allTasks ? /暂无任务/ : /让智能体做一个/);
    page.store.tasks = [task('a', 1), task('b', 2, { needsYou: true })];
    page.store.artifacts = [art('a', 10)];
    const content = textOn(page);
    assert.match(content, /Task 2.*等你看一眼/);
    assert.match(content, allTasks ? /等你处理.*正在运行/ : /资料库.*Document 10.*工作流需求.*市场/);
    page.strings = stringsFor('en');
    assert.match(textOn(page), allTasks ? /Needs you.*Running/ : /Library.*Document 10.*Workflow tasks.*Marketplace/);
  }
});

test('the Library filter lists the first twelve projects of each computer in host order', t => {
  const data = input();
  data.projects = data.hosts.flatMap(host => Array.from({ length: 14 }, (_, n) =>
    ({ hostId: host.id, path: '/' + n, name: host.id + n })));
  const page = mount(t, data);
  const names = page.filters().filter(entry => entry.kind === 'row' && !entry.more).map(entry => entry.name);
  assert.deepEqual(page.filters().filter(entry => entry.more).map(item => item.more.map(row => row.name)),
    [['a12', 'a13'], ['b12', 'b13']]);
  assert.deepEqual(names.slice(3), ['a', 'b'].flatMap(id => Array.from({ length: 12 }, (_, n) => id + n)));
  page.filters().find(entry => entry.name === 'b11').action();
  assert.deepEqual(page.page.scope, { hostId: 'b', project: '/11' });
});

test('the timestamp wraps independently of a long computer name in the artifact preview', t => {
  const data = input();
  const hostName = 'HK Build Server';
  data.artifacts = [art('a', 1, { hostName })];
  const { formatRelativeTimestamp } = load('theme/WorkflowStrings.ets', load('theme/RoutineStrings.ets'));
  for (const language of ['zh-CN', 'en']) {
    const page = mount(t, data, { strings: stringsFor(language) });
    const labels = textNodes(page).map(node => node.text);
    const position = labels.indexOf(hostName);
    assert.ok(position >= 0);
    assert.equal(labels[position + 1], formatRelativeTimestamp(1, language, page.now));
  }
});

test('a scoped preview opens full lists, preserves the HarmonyOS actions and never selects a computer', t => {
  const data = input();
  data.artifacts = [art('a', 1), art('b', 2)];
  data.tasks = [task('a', 3), task('b', 4)];
  const log = [];
  const page = mount(t, data, {
    onOpenArtifact: a => log.push(a.hostId + '/' + a.id), onOpenArtifacts: to => log.push(to),
    onOpenTasks: () => log.push('tasks'), onOpenTask: (hostId, id) => log.push(hostId + '/' + id),
    onOpenMarket: (id, space) => log.push(id + '/' + space),
  });
  assert.match(textOn(page), /Document 2.*Document 1/);
  page.stageWidth = 360;
  page.showMenu();
  assert.equal(page.anchor.hostWidth, 360);
  page.menu = false;
  page.filters().find(item => item.name === 'Computer b' && item.kind === 'row').action();
  press(page, 'Browse');
  page.filters().find(item => item.name === 'Back').action();
  assert.doesNotMatch(textOn(page), /Document 1|Task 3|Marketplace/);
  press(page, 'Document 2');
  press(page, 'See all');
  press(page, 'By project');
  press(page, 'Recently deleted');
  press(page, 'Task 4');
  press(page, 'See all', 1);
  assert.deepEqual(log, ['b/discover', 'b/doc2', 'all', 'byProject', 'trash', 'b/t4', 'tasks']);
  assert.equal(page.store.selectedHostId, 'a');
  const total = mount(t, data, { allTasks: true });
  assert.match(textOn(total), /Task 4.*Task 3/);
  assert.equal(page.page.scope.project, '/app');
  data.projects[1].name = 'A very long project name for larger text';
  page.store.textSizeIndex = 6;
  page.refresh();
  assert.equal(page.longFilter(), true);
  assert.match(textOn(page), /A very long project name for larger text/);
});

test('failures, loading, unpaired and unsupported do not substitute for one another', t => {
  const data = input();
  const page = mount(t, data);
  textOn(page);
  page.store.artifactFailures = ['b'];
  page.reads = data.reads.map(r => ({ ...r, tasks: 'loading', market: 'unsupported' }));
  assert.match(textOn(page), /Computer b.*Could not read/);
  assert.doesNotMatch(textOn(page), /Ask for one|Start one|Marketplace/);
  page.store.artifactFailures = [];
  page.store.artifacts = [art('a', 2)];
  assert.match(textOn(page), /Document 2/);
  assert.doesNotMatch(textOn(page), /Could not read/);
  page.store.hosts = [];
  page.store.hostsUnread = true;
  assert.doesNotMatch(textOn(page), /Add computer/);
  page.store.hostsUnread = false;
  assert.match(textOn(page), /Add computer/);
});

test('the full task list names the computer on active rows only', t => {
  const data = input();
  data.tasks = [task('a', 1), task('b', 2, { status: 'done' })];
  const page = mount(t, data, { allTasks: true });
  assert.match(textOn(page), /Task 1 .*Computer a/);
  assert.doesNotMatch(textOn(page), /Task 2 .*Computer b/);
  assert.doesNotMatch(textOn(mount(t, data)), /Task 1 .*Computer a/);
});

test('both the library and all tasks distinguish holding a task from tapping it', t => {
  for (const allTasks of [false, true]) {
    const data = input();
    data.tasks = [task('b', 1)];
    const events = [];
    const page = mount(t, data, { allTasks,
      onOpenTask: (...args) => events.push(['open', ...args]),
      onTaskActions: (...args) => events.push(['actions', ...args]),
    });
    const taskRow = controls(page).find(row => row.label.includes('Task 1') && row.hold);
    taskRow.hold();
    assert.deepEqual(events, [['actions', 'b', 't1']]);
    taskRow.press();
    assert.deepEqual(events.at(-1), ['open', 'b', 't1']);
  }
});

test('finished disclosure, retry and task taps stay bound to the current host and step', t => {
  const data = input();
  const calls = [];
  const stopped = task('a', 1, { needsYou: true });
  data.tasks = [stopped, ...Array.from({ length: 11 }, (_, i) => task('b', 10 + i, { status: 'done' }))];
  data.views = [{ summary: stopped, needs: [{ kind: 'stuck', stepId: 'build' }] }];
  const page = mount(t, data, { allTasks: true,
    onRetryStep: (...args) => calls.push(args), onOpenTask: (...args) => calls.push(args),
  });
  assert.doesNotMatch(textOn(page), /Task 10/);
  press(page, 'See all');
  press(page, 'Task 10');
  press(page, 'Continue');
  page.reads = data.reads.map(r => ({ ...r, retryStep: false }));
  press(page, 'Continue');
  assert.deepEqual(calls, [['b', 't10'], ['a', 't1', 'build'], ['a', 't1']]);
  assert.ok(all(page, 'GlassButton').length >= 2);
});

test('a captured Continue action never retries an old step after a refresh', t => {
  const data = input();
  const calls = [];
  const stopped = task('b', 2, { needsYou: true });
  data.tasks = [stopped];
  data.views = [{ summary: stopped, needs: [{ kind: 'stuck', stepId: 'build', stuckReason: 'no_report' }] }];
  const page = mount(t, data, {
    onRetryStep: (...args) => calls.push(args), onOpenTask: (...args) => calls.push(args),
  });
  const action = controls(page).find(c => c.label === 'Continue');
  page.store.tasks = [{ ...stopped, updatedAt: 3, needsYou: false }];
  action.press();
  assert.deepEqual(calls, [['b', 't2']]);
  assert.doesNotMatch(textOn(page), /Continue|stopped without reporting/);
  page.store.tasks = [stopped];
  assert.match(textOn(page), /Write stopped without reporting/);
  page.strings = stringsFor('zh-CN');
  assert.match(textOn(page), /Write 没上报就停了/);
});

test('a blocked step only retries after the reset and only while online', t => {
  const data = input();
  const log = [];
  const stopped = task('b', 8);
  const blockedReason = { kind: 'limit', agentId: 'writer', resetsAt: Date.now() + 60000 };
  data.tasks = [stopped];
  data.views = [{ summary: stopped, needs: [{ kind: 'blocked', stepId: 'build', blockedReason }] }];
  const page = mount(t, data, {
    onRetryStep: (...args) => log.push(args), onOpenTask: (...args) => log.push(args),
  });
  assert.match(textOn(page), /b\/writer hit its limit in step 1/);
  const resume = controls(page).find(c => c.label === 'Continue');
  resume.press();
  blockedReason.resetsAt = Date.now() - 1;
  resume.press();
  data.hosts[1].signal = 'offline';
  resume.press();
  assert.deepEqual(log, [['b', 't8'], ['b', 't8', 'build'], ['b', 't8']]);
});

function installed(read, ...items) {
  read.installed = { counts: { all: items.length }, items };
}

const problem = name => ({ kind: 'plugin', id: name, name, isProblem: true, status: 'needs_setup' });

test('Installed groups all four problems by computer and routes identical items to their owner', t => {
  const data = input();
  installed(data.reads[0], problem('Shared'), problem('Second'), problem('Third'));
  installed(data.reads[1], problem('Shared'));
  const calls = [];
  const page = mount(t, data, {
    onOpenMarket: (host, space) => calls.push([host || data.selectedHostId, space]),
    onMarketItem: (host, item, answer) => calls.push([host, item.kind, item.id, answer]),
  });
  assert.match(textOn(page), /Marketplace\s+4.*Installed\s+4/);
  press(page, 'Installed');
  assert.deepEqual(calls, []);
  assert.match(textOn(page), /Computer a.*Shared.*Second.*Third.*Computer b.*Shared/);
  press(page, 'Shared');
  press(page, 'Shared', 1);
  press(page, 'Set up', 3);
  press(page, 'Computer b');
  assert.deepEqual(calls, [
    ['a', 'plugin', 'Shared', false], ['b', 'plugin', 'Shared', false],
    ['b', 'plugin', 'Shared', true], ['b', 'installed'],
  ]);
  press(page, 'Installed');
  assert.equal(controls(page).filter(c => c.label === 'Set up').length, 3);
  assert.equal(page.store.selectedHostId, 'a');
});

test('Installed also lists ordinary items and updates, and drops a disconnected computer', t => {
  const data = input();
  const skill = { kind: 'skill', id: 'notes', name: 'Notes', status: 'ready' };
  installed(data.reads[0], skill);
  installed(data.reads[1], skill, problem('Setup'));
  data.reads[1].updates = [skill];
  const calls = [];
  const page = mount(t, data, {
    onOpenMarket: (host, space) => calls.push([host, space]),
    onMarketItem: (host, item, answer) => calls.push([host, item.id, answer]),
  });
  press(page, 'Installed');
  const notes = controls(page).filter(c => c.label.includes('Notes'));
  assert.equal(notes.length, 2);
  assert.doesNotMatch(notes[0].label, /Update available/);
  assert.match(notes[1].label, /Update available/);
  notes[1].press();
  data.hosts[1].signal = 'offline';
  notes[1].press();
  page.refresh();
  assert.match(textOn(page), /Computer b.*Offline/i);
  assert.doesNotMatch(textOn(page), /Setup|1 update/);
  press(page, 'Installed');
  assert.deepEqual(calls, [['b', 'notes', false], ['a', 'installed']]);
  data.hosts[0].signal = 'offline';
  page.refresh();
  assert.doesNotMatch(textOn(page), /Installed|Notes|Setup/);
  assert.match(textOn(page), /Shown once a computer is back online/);
});

test('Installed refreshes a group of the same size and ignores rows from the old connection', t => {
  const data = input();
  installed(data.reads[0], problem('First'));
  installed(data.reads[1], problem('Second'));
  const calls = [];
  const page = mount(t, data, {
    onMarketItem: (host, item, answer) => calls.push([host, item.name, answer]),
  });
  press(page, 'Installed');
  const old = controls(page).filter(c => c.label === 'Set up')[1];
  page.reads = data.reads.map(r => r.hostId === 'b' ? { ...r, revision: 2,
    installed: { counts: { all: 1 }, items: [{ ...problem('Second'), name: 'Replacement' }] } } : r);
  assert.doesNotMatch(textOn(page), /Second/);
  old.press();
  press(page, 'Replacement');
  page.instance = { initialized: true, policy: { allowPublicMarketplace: false } };
  assert.doesNotMatch(textOn(page), /Installed|Replacement/);
  assert.deepEqual(calls, [['b', 'Replacement', false]]);
});

test('Installed opens the only or filtered computer directly, even with a different selected host', t => {
  const data = input();
  installed(data.reads[0], problem('First'));
  installed(data.reads[1], problem('Second'));
  const calls = [];
  const page = mount(t, data, { onOpenMarket: (host, space) => calls.push([host, space]) });
  page.filters().find(item => item.name === 'Computer b' && item.kind === 'row').action();
  press(page, 'Installed');
  assert.doesNotMatch(textOn(page), /First/);
  data.hosts.shift();
  const single = mount(t, data, { onOpenMarket: (host, space) => calls.push([host, space]) });
  press(single, 'Installed');
  assert.deepEqual(calls, [['b', 'installed'], ['b', 'installed']]);
});

test('market actions respect a policy change even after the row has been drawn', t => {
  const data = input();
  const item = { kind: 'skill', name: 'Notes', id: 'id', isProblem: true, status: 'needs_setup' };
  data.reads[0].installed = { counts: { all: 1 }, items: [item] };
  data.reads[0].updates = [item];
  const log = [];
  const page = mount(t, data, {
    onMarketItem: (hostId, entry, answer) => log.push([hostId, entry.id, answer]),
    onUpdate: rows => log.push(rows.map(r => r.hostId)), onOpenMarket: (hostId, space) => log.push([hostId, space]),
  });
  press(page, 'Set up');
  press(page, 'Installed');
  const update = controls(page).find(c => c.label === 'Update');
  update.press();
  page.instance = { initialized: true, policy: { allowPublicMarketplace: false } };
  update.press();
  assert.doesNotMatch(textOn(page), /Marketplace|Notes|Installed/);
  assert.deepEqual(log, [['a', 'id', true], ['a', 'installed'], ['a']]);
});

test('Library preview renderers leave dock shortcuts and help to the shell, and cards still open', t => {
  const KeyType = { Down: 0, Up: 1 };
  const KeyCode = { KEYCODE_1: 1, KEYCODE_2: 2, KEYCODE_3: 3, KEYCODE_4: 4, KEYCODE_SLASH: 5 };
  const { dispatchHardwareKeyShortcut } = load('components/AdaptiveShellLayout.ets', { ...kit, KeyType, KeyCode });
  const actions = [];
  const shell = { onSelectTab: index => actions.push(index), onToggleHelp: () => actions.push('help') };
  const key = keyCode => ({ type: KeyType.Down, keyCode, getModifierKeyState: names => names[0] === 'Ctrl' });
  dispatchHardwareKeyShortcut(key(KeyCode.KEYCODE_2), shell);
  const page = mount(t, { ...input(), artifacts: [art('a', 1), art('b', 2)] },
    { onOpenArtifact: row => actions.push(row.id) });
  const previews = all(page, 'Stack').filter(node => node.height?.[0] === 112);
  assert.equal(previews.length, 2);
  for (const preview of previews) {
    assert.equal(preview.focusable?.[0], false);
    // The preview must let key events reach the shell, including while a cached image is visible.
    for (const code of [KeyCode.KEYCODE_3, KeyCode.KEYCODE_4, KeyCode.KEYCODE_1, KeyCode.KEYCODE_SLASH]) {
      const event = key(code);
      assert.equal(preview.onKeyEventDispatch?.[0](event), false);
      assert.equal(dispatchHardwareKeyShortcut(event, shell), true);
    }
  }
  press(page, 'Document 2');
  assert.deepEqual(actions, [1, 2, 3, 0, 'help', 2, 3, 0, 'help', 'doc2']);
});

test('the Library never starts Web renderers for thumbnails, even when only one picture is cached', t => {
  const first = art('a', 1, { version: 3 });
  const second = art('b', 2, { version: 4, kind: 'slides' });
  const seen = [];
  const page = mount(t, { ...input(), artifacts: [first, second] }, {
    strings: stringsFor('zh-CN'), isDark: true, onOpenArtifact: row => seen.push(row),
  }, (row, dark) => row === first && dark ? { image: 1 } : undefined);
  assert.equal(all(page, 'ArtifactPreview').length, 0);
  assert.equal(all(page, 'Web').length, 0);
  assert.equal(all(page, 'Image').length, 1);
  assert.match(textOn(page), /幻灯片/);
  press(page, 'Document 1');
  press(page, 'Document 2');
  assert.deepEqual(seen, [first, second]);
});

test('completed task finds its pull request when the last step ran on another computer', () => {
  const data = input();
  data.tasks = [
    task('a', 1, {
      status: 'done',
      steps: [
        { id: 'prep', name: 'Prep', state: 'done', rounds: 1, startedAt: 101, sessionId: 's-local' },
        { id: 'ship', name: 'Ship', state: 'done', rounds: 1, startedAt: 105, sessionId: 'b/s-remote' },
      ],
    }),
    task('a', 2, {
      status: 'done',
      steps: [
        { id: 'only', name: 'Only', state: 'done', rounds: 1, startedAt: 101, sessionId: 's-own' },
      ],
    }),
  ];
  data.taskSessions = [
    { id: 'b/s-remote', hostId: 'b', pr: { number: 77, url: 'https://example.com/pr/77', title: 'Remote PR', state: 'open' } },
    { id: 'a/s-own', hostId: 'a', pr: { number: 12, url: 'https://example.com/pr/12', title: 'Local PR', state: 'open' } },
  ];
  const page = view(data);
  const finished = page.groups.find(g => g.stand === 'finished').rows;
  assert.equal(finished.find(r => r.task.id === 't1')?.pr?.number, 77);
  assert.equal(finished.find(r => r.task.id === 't2')?.pr?.number, 12);
});
