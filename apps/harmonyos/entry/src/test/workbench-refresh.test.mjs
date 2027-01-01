// The workbench counts the changed files again when the computer says the folder's git state
// changed. That event only reaches the store, so the workbench follows the status kept there.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { controls, load, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';

const source = readFileSync(new URL('../main/ets/components/SessionWorkbenchSheet.ets', import.meta.url), 'utf8');

/** The grid's methods from `followOnline` up to `copy`, on a plain object. */
function grid(store) {
  const body = source.slice(source.indexOf('  followOnline(): void {'), source.indexOf('  private copy(): WorkbenchSwarmCopy {'));
  const Grid = new Function(`${stripTypeScriptTypes(`class Grid {\n${body}\n}`)}\nreturn Grid;`)();
  return Object.assign(new Grid(), {
    store, changesRead: 0, changesOf: '', online: true, changedFiles: undefined, statusSeen: undefined,
    resolvedHostId: () => 'h1', resolvedFolder: () => '/demo',
  });
}

test('the count is read again when the git status in the store changed, and only then', async () => {
  let files = ['a'];
  let reads = 0;
  const store = {
    gitStatusByKey: { 'h1\n/demo': { files: 1 } },
    hostOnline: () => true,
    gitChangesDetailed: async () => { reads++; return files; },
  };
  const page = grid(store);
  await page.readChanges();
  assert.equal(page.changedFiles, 1);

  page.followOnline();
  store.gitStatusByKey = { ...store.gitStatusByKey, 'h2\n/demo': { files: 9 } };
  page.followOnline();
  assert.equal(reads, 1);

  files = ['a', 'b'];
  store.gitStatusByKey = { ...store.gitStatusByKey, 'h1\n/demo': { files: 2 } };
  page.followOnline();
  await new Promise((resolve) => setTimeout(resolve));
  assert.equal(page.changedFiles, 2);
  page.followOnline();
  assert.equal(reads, 2);
});

test('the Sub-sessions tile fills in how many need you', () => {
  assert.match(source, /fmtWb\(needsYou === 1 \? c\.subNeedsYouOne : c\.subNeedsYouOther, \[\['count', `\$\{needsYou\}`\]\]\)/);
  assert.doesNotMatch(source, /[?:] c\.subNeedsYou\b/);
});

for (const active of [true, false]) {
  test(`the computer tile follows idle and held states on the ${active ? 'active' : 'cached'} thread`, () => {
    const { panelThread } = load('components/SessionPanelSheets.ets');
    const { SessionWorkbenchGrid } = load('components/SessionWorkbenchSheet.ets', {
      panelThread, ...load('theme/WorkbenchSwarmStrings.ets'),
    });
    const thread = { sessionId: 'h/s', computer: null };
    const agent = { app: 'Notes', heldByYou: false, elsewhere: false };
    const mine = { app: 'Mail', heldByYou: true, elsewhere: false };
    const store = {
      activeThread: active ? thread : { sessionId: 'h/other', computer: agent },
      threads: { 'h/s': thread }, boardWork: () => ({ live: false, agents: [] }), hasSwarmFor: () => false, directSubagentsOf: () => [],
      browserTabsForSession: () => [], subSessionsOf: () => [],
    };
    const page = Object.assign(new SessionWorkbenchGrid.struct(), {
      store, sessionId: thread.sessionId, strings: { language: 'en' }, palette: {},
      changesSubtitle: () => '', projectArtifactCount: () => 0,
    });
    const state = () => {
      const tile = page.tiles().find(item => item.kind === 'computer');
      return [tile.subtitle, tile.agentRunning];
    };
    assert.deepEqual(state(), ['Not in use', false]);
    thread.computer = agent;
    assert.deepEqual(state(), ['Notes', true]);
    thread.computer = mine;
    assert.deepEqual(state(), ['Mail', false]);
    page.computerState = agent;
    thread.computer = null;
    assert.deepEqual(state(), active ? ['Not in use', false] : ['Notes', true]);
  });
}

test('both changes panels suggest git init only with Git installed and no repository', () => {
  const words = load('theme/GitFilesStrings.ets');
  for (const enabled of [true, false]) {
    const { ChangesPage } = load('components/ChangesPage.ets', { ...words, IOS_PARITY_UI: enabled, SheetSize: {} });
    const page = Object.assign(new ChangesPage.struct(), { store: {}, palette: {}, loading: false, status: { repo: null } });
    for (const language of ['zh-CN', 'en']) {
      const copy = words.gitFilesCopy(language);
      page.language = language;
      page.tools = { gitFound: false };
      assert.ok(textOn(page).includes(copy.gitMissing));
      assert.ok(!textOn(page).includes('git init'));
      page.tools = null;
      assert.ok(!textOn(page).includes('git init'));
      page.tools = { gitFound: true };
      assert.ok(textOn(page).includes(copy.notGitRepo));
      assert.ok(textOn(page).includes(copy.notGitRepoHint));
    }
  }
});

test('a request total with no detail is distinct from a session with no model requests', () => {
  for (const enabled of [true, false]) {
    const { SessionPanelSheet } = load('components/SessionPanelSheets.ets', {
      IOS_PARITY_UI: enabled, scaledFont: n => n, UsageFormat: { usd: String },
    });
    const sheet = Object.assign(new SessionPanelSheet.struct(), { palette: {}, store: { textSizeIndex: 2 } });
    sheet.build = sheet.RequestsBody;
    for (const [language, missing, empty] of [
      ['zh-CN', '电脑没有给出逐条明细', '暂无模型请求记录'],
      ['en', 'No per-request details from this computer', 'No model requests recorded'],
    ]) {
      sheet.strings = { language };
      for (const page of [{ turns: [] }, { turns: [{ requests: [], prompt: '', id: 'turn' }] }]) {
        sheet.reqPage = page;
        sheet.reqOverview = { requests: 14, costUsd: 0.42 };
        const summary = textOn(sheet);
        assert.match(summary, /14 .*0\.42/);
        const oldEmpty = !enabled && page.turns.length === 0;
        assert.equal(summary.includes(missing), enabled, summary);
        assert.equal(summary.includes(empty), oldEmpty);
        sheet.reqOverview = { costUsd: 0.42 };
        assert.equal(textOn(sheet).includes(missing), enabled);
        sheet.reqOverview = { requests: 0, costUsd: 0 };
        assert.equal(textOn(sheet).includes(empty), enabled || oldEmpty);
      }
    }
  }
});

test('a failed request read offers a retry and keeps the available totals', async () => {
  const { SessionPanelSheet } = load('components/SessionPanelSheets.ets', {
    IOS_PARITY_UI: true, scaledFont: n => n,
  });
  let reads = 0;
  const sheet = Object.assign(new SessionPanelSheet.struct(), {
    panel: 'requests', embedded: true, palette: {}, strings: { language: 'en', retry: 'Retry' },
    hostIdOverride: 'h', projectPathOverride: '/work', sessionId: 'h/s',
    store: {
      fetchModelRequestsOverview: async () => ({ requests: 14 }),
      fetchModelRequests: async () => ++reads === 1 ? null : { turns: [] },
    },
  });
  await sheet.loadPanel();
  assert.match(textOn(sheet), /14 .*Could not load/);
  assert.doesNotMatch(textOn(sheet), /No model requests recorded/);
  controls(sheet).find(button => button.label === 'Retry').press();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(reads, 2);
  assert.match(textOn(sheet), /No per-request details from this computer/);
  assert.doesNotMatch(textOn(sheet), /Retry/);
});

for (const stays of [true, false]) {
  test(`the board ${stays ? 'rereads the same command' : 'drops a missing command'} after reconnect`, async () => {
    const { SessionPanelSheet } = load('components/SessionPanelSheets.ets', {
      scaledFont: n => n, rawSessionIdOf: () => 's', boardStatusLabel: () => 'Connecting',
    });
    const task = { id: 'cmd', command: 'build', title: 'Build', status: 'running' };
    const reads = [];
    const late = Promise.withResolvers();
    const store = {
      live: true, tasks: [task], artifacts: [],
      boardWork() {
        return { live: this.live, tasks: this.tasks, agents: [], runningTasks: [], runningAgents: [] };
      },
      async readTaskOutput(session, id) {
        reads.push([session, id]);
        if (reads.length === 2) return late.promise;
        return { output: reads.length === 1 ? 'old output' : 'new output' };
      },
    };
    const sheet = Object.assign(new SessionPanelSheet.struct(), {
      store, panel: 'board', sessionId: 'h/s', palette: {}, strings: { language: 'en' }, onScreen: true,
    });
    sheet.build = sheet.BoardBody;
    await sheet.openTaskOutput(task);
    assert.match(textOn(sheet), /old output/);
    const pending = sheet.openTaskOutput(task);
    store.live = false;
    assert.match(textOn(sheet), /Connecting.*old output/);
    assert.equal(sheet.taskOutputBusy, false);
    assert.equal(sheet.hasSubView(), true);
    store.tasks = stays ? [{ ...task, title: 'Build again' }] : [];
    store.live = true;
    textOn(sheet);
    await new Promise(resolve => setImmediate(resolve));
    late.resolve({ output: 'late output' });
    await pending;
    const body = textOn(sheet);
    assert.doesNotMatch(body, /old output|late output/);
    assert.match(body, stays ? /new output/ : /No sub-agents/);
    assert.equal(sheet.taskOutputTitle, stays ? 'Build again' : '');
    assert.equal(sheet.hasSubView(), stays);
    assert.deepEqual(reads, Array(stays ? 3 : 2).fill(['h/s', 'cmd']));
  });
}

test('offline task output keeps its contents until Back', () => {
  const { SessionPanelSheet } = load('components/SessionPanelSheets.ets', {
    scaledFont: n => n, MONO_FONT_FAMILY: 'mono', boardStatusLabel: () => 'Disconnected',
  });
  const sheet = Object.assign(new SessionPanelSheet.struct(), {
    palette: {}, strings: { language: 'en' }, store: { boardWork: () => ({ live: false }) },
    taskOutputTitle: 'Build', taskOutputText: 'last line', sessionArtifacts: () => [],
  });
  sheet.build = sheet.BoardBody;
  assert.match(textOn(sheet), /last line/);
  assert.match(textOn(sheet), /Disconnected/);
  sheet.closeSubView();
  assert.equal(sheet.hasSubView(), false);
});
