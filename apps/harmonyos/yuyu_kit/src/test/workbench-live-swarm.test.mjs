import * as kit from '../main/ets/index.ts';
import * as browser from '../../../entry/src/main/ets/state/MobileDeviceProtocol.ts';
import { browserTabsText } from '../../../entry/src/main/ets/yuyu/YuyuBrowserText.ts';
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  FILE_WRITE_TEXT_BYTES,
  FILE_WRITE_HTML_BYTES,
  fileWriteLimitFor,
  utf8ByteLength,
  findEditorMatches,
  replaceEditorMatch,
  replaceAllEditorMatches,
  adjustEditorIndent,
  computeEditorLineChanges,
  BROWSER_CONTROL_FEATURE, browserTabMentionToken, formatBrowserTabAddress,
  parseSessionBrowserTabs,
  computeBrowserViewportFit,
  parseSessionComputerUseState,
  resolveTerminalTabState,
  formatDurationMinuteSecond,
  buildDeviceSetupSteps,
  isDeviceHostReady,
} from '../main/ets/index.ts';

import {
  buildFilesWriteParams,
  parseFileWrittenResult,
  isFileConflictError,
  isTrashUnavailableError,
} from '../../../entry/src/main/ets/state/GitFilesProtocol.ts';

import {
  buildTerminalsRevokeAccessParams,
} from '../../../entry/src/main/ets/state/TerminalProtocol.ts';

import {
  buildBrowserSessionParams,
  buildBrowserTabActionParams,
  buildBrowserHandBackParams,
  buildBrowserNavigateParams,
  buildBrowserResizeParams,
  buildControlAnswerAskParams,
  buildComputerSessionParams,
  buildComputerTypeParams,
  buildComputerUseTogglePatch,
  parseBrowserTabsRpcResult,
  parseBrowserTabsWireEvent,
  findComputerHolder,
} from '../../../entry/src/main/ets/state/MobileDeviceProtocol.ts';

import {
  parseInstalledPluginsWithViews,
  listPluginPanelEntries,
  parsePluginPanelId,
  formatPluginPanelId,
  buildPluginViewDataParams,
  buildPluginViewActionParams,
  parsePluginViewResult,
  parsePluginViewActionResult,
  pluginViewIconKey,
  getOpenedPluginPanelIds,
  markPluginPanelOpened,
  removeOpenedPluginPanel,
} from '../../../entry/src/main/ets/state/PluginPanelProtocol.ts';

import {
  parseSwarmSnapshot,
  parseSwarmFromSessionSnapshot,
  extractSwarmFromHostEvent,
  deriveSwarmBadgeSummary,
  deriveSwarmSidebarMembers,
  countSwarmActivity,
  swarmSwitchModelPrompt,
  swarmRemoveMemberPrompt,
  buildSwarmDirectMessageParams,
} from '../../../entry/src/main/ets/state/SwarmProtocol.ts';

import { load, open, textOn } from './ets-page.mjs';
import { LiveSessions } from '../../../entry/src/main/ets/state/LiveSessions.ts';

// MARK: - D3 File Editor & files.write Protocol

test('files.write limits, wire payload, result parsing, and conflict/trash error detection', () => {
  assert.equal(fileWriteLimitFor('src/index.ts'), FILE_WRITE_TEXT_BYTES);
  assert.equal(fileWriteLimitFor('docs/preview.HTML'), FILE_WRITE_HTML_BYTES);
  assert.equal(utf8ByteLength('hello'), 5);
  assert.equal(utf8ByteLength('你好'), 6);

  const p1 = buildFilesWriteParams('/repo', 'README.md', 'hi', 'v1');
  assert.deepEqual(p1, { projectPath: '/repo', path: 'README.md', text: 'hi', version: 'v1' });

  const pForce = buildFilesWriteParams('/repo', 'README.md', 'hi', null);
  assert.equal(pForce.version, null);

  const written = parseFileWrittenResult({ version: 'sha256:abc', size: 42 });
  assert.deepEqual(written, { version: 'sha256:abc', size: 42 });
  assert.equal(parseFileWrittenResult({}), null);

  assert.equal(isFileConflictError({ code: 'conflict', message: 'changed' }), true);
  assert.equal(isFileConflictError({ code: 'invalid' }), false);
  assert.equal(isTrashUnavailableError({ code: 'unavailable' }), true);
  assert.equal(isTrashUnavailableError(null), false);
});

test('editor whole words respect Unicode, punctuation, and replacement ranges', () => {
  const options = { matchCase: false, wholeWord: true, useRegex: false };
  const text = '中文，中文词 𠮷中文 中文_ 中文';
  assert.equal(replaceAllEditorMatches(text, '中文', 'X', options), 'X，中文词 𠮷中文 中文_ X');
  assert.deepEqual(findEditorMatches('𠮷 𠮷野', '𠮷', options), [{ start: 0, length: 2 }]);
  assert.deepEqual(findEditorMatches('cafe\u0301', 'cafe', options), []);
  assert.deepEqual(findEditorMatches('cafe\u0301', 'cafe\u0301', options), [{ start: 0, length: 5 }]);
  assert.deepEqual(findEditorMatches('foo(bar)', '(bar)', options), [{ start: 3, length: 5 }]);
  const regex = { ...options, useRegex: true };
  assert.deepEqual(findEditorMatches('CAFÉ caféine', 'caf|café', regex), [{ start: 0, length: 4 }]);
  assert.deepEqual(findEditorMatches('𠮷 café', '(?=.)|$', regex), []);
});

test('editor find, replace, indent/outdent, and git diff gutter line changes', () => {
  const sample = 'Foo foo foobar\nFOO bar';
  const insensitive = findEditorMatches(sample, 'foo', { matchCase: false, wholeWord: false, useRegex: false });
  assert.equal(insensitive.length, 4);

  const whole = findEditorMatches(sample, 'foo', { matchCase: false, wholeWord: true, useRegex: false });
  assert.equal(whole.length, 3);

  const sensitive = findEditorMatches(sample, 'foo', { matchCase: true, wholeWord: true, useRegex: false });
  assert.equal(sensitive.length, 1);
  assert.equal(sensitive[0].start, 4);
  assert.equal(sensitive[0].length, 3);

  const rx = findEditorMatches(sample, 'foo[a-z]*', { matchCase: false, wholeWord: false, useRegex: true });
  assert.equal(rx.length, 4);

  // Invalid regex never throws
  assert.deepEqual(findEditorMatches(sample, '[unterminated', { matchCase: false, wholeWord: false, useRegex: true }), []);

  const replacedOne = replaceEditorMatch(sample, sensitive[0], 'baz');
  assert.equal(replacedOne, 'Foo baz foobar\nFOO bar');

  const replacedAll = replaceAllEditorMatches(sample, 'foo', 'qux', { matchCase: false, wholeWord: true, useRegex: false });
  assert.equal(replacedAll, 'qux qux foobar\nqux bar');

  const indented = adjustEditorIndent('a\nb\nc', 0, 3, false);
  assert.equal(indented.text, '  a\n  b\nc');
  const outdented = adjustEditorIndent(indented.text, indented.start, indented.end, true);
  assert.equal(outdented.text, 'a\nb\nc');

  const diff = computeEditorLineChanges('one\ntwo\nthree\nfour', 'one\ntwo-edited\nfour\nfive', false);
  assert.ok(diff.changedLines.includes(2));
  assert.ok(diff.changedLines.includes(4));
  assert.ok(diff.removedBeforeLines.length >= 1);
});

// MARK: - D4 Live Surfaces (Browser, Computer, Terminal, Device Setup)

test('extended browser tab decoding, viewport fit, and browser/control/computer RPC builders', () => {
  const tabs = parseSessionBrowserTabs([
    {
      id: 't1',
      url: 'https://example.com/login',
      title: 'Sign in',
      active: true,
      by: 'agent',
      released: false,
      control: 'asks',
      asks: { entryId: 'ask-9', title: 'Sign in here' },
      viewport: { width: 390, height: 844 },
      canGoBack: true,
      canGoForward: false,
      loading: true,
    },
    {
      id: 't2',
      url: 'https://kettu.ai',
      title: 'Kettu',
      active: false,
      by: 'user',
      released: true,
    },
  ]);
  assert.equal(tabs.length, 2);
  assert.equal(tabs[0].control, 'asks');
  assert.equal(tabs[0].asks?.entryId, 'ask-9');
  assert.equal(tabs[0].asks?.title, 'Sign in here');
  assert.equal(tabs[0].viewport?.width, 390);
  assert.equal(tabs[0].canGoBack, true);
  assert.equal(tabs[1].released, true);

  const fit = computeBrowserViewportFit(768, 1024, 300, 400);
  assert.ok(fit.scale < 1);
  assert.ok(fit.width <= 300 && fit.height <= 400);
  assert.equal(fit.percent, 39);

  assert.deepEqual(buildBrowserSessionParams('s1'), { sessionId: 's1' });
  assert.deepEqual(buildBrowserTabActionParams('s1', 't1'), { sessionId: 's1', tabId: 't1' });
  assert.deepEqual(buildBrowserHandBackParams('s1', 1200.6), { sessionId: 's1', durationMs: 1201 });
  assert.deepEqual(buildBrowserNavigateParams('s1', 't1', 'https://kettu.ai'), {
    sessionId: 's1',
    tabId: 't1',
    url: 'https://kettu.ai',
  });
  assert.deepEqual(buildBrowserResizeParams('s1', 't1', 'phone'), { sessionId: 's1', tabId: 't1', size: 'phone' });
  assert.deepEqual(buildControlAnswerAskParams('s1', 'ask-9', true), {
    sessionId: 's1',
    entryId: 'ask-9',
    outcome: 'done',
  });
  assert.deepEqual(buildControlAnswerAskParams('s1', 'ask-9', false), {
    sessionId: 's1',
    entryId: 'ask-9',
    outcome: 'skipped',
  });

  const wireEv = parseBrowserTabsWireEvent('browser.tabs', { sessionId: 's1', tabs: [{ id: 't1', url: 'https://a.com', title: 'A', active: true }] });
  assert.equal(wireEv?.sessionId, 's1');
  assert.equal(wireEv?.tabs.length, 1);
  assert.equal(parseBrowserTabsRpcResult({ tabs: [{ id: 't1', url: 'https://a.com', title: 'A', active: true }] }).length, 1);

  const comp = parseSessionComputerUseState({ app: 'Safari', window: { id: 4, title: 'Docs' }, control: 'agent', action: 'read' });
  assert.equal(comp?.app, 'Safari');
  assert.equal(comp?.windowTitle, 'Docs');
  assert.equal(comp?.heldByYou, false);
  assert.equal(comp?.action, 'read');
  assert.deepEqual(buildComputerSessionParams('s1'), { sessionId: 's1' });
  assert.deepEqual(buildComputerTypeParams('s1', 'hello'), { sessionId: 's1', text: 'hello' });
  assert.deepEqual(buildComputerUseTogglePatch(true), { patch: { computerUse: { enabled: true } } });
});

test('browser answers stay with the request shown on the same connection', async () => {
  let operator;
  const { BrowserLivePage } = load('pages/BrowserLivePage.ets', {
    ...kit, ...browser, browserTabsText, BROWSER_CONTROL_FEATURE, browserTabMentionToken, formatBrowserTabAddress,
    ...load('theme/TerminalDevicesStrings.ets'), ...load('components/LiveSurfaceParts.ets'),
    SurfaceOperatorCard: (props) => { operator = props; },
    scaledFont: (n) => n, setInterval: () => 1, clearInterval() {},
  });
  const tab = { id: 't', active: true, by: 'agent', url: 'https://example.com', control: 'asks',
    asks: { entryId: 'ask-1', title: 'Sign in', reason: 'Read status' } };
  let tabs = [tab];
  let generation = 1;
  const sent = [];
  const store = {
    workflowOwner: () => 'owner', onHostConnectionChange: () => () => {},
    inForeground: true, activeSessionId: 'mac/s1', overviewResolutionScope: () => 'paired', hostConnectionGeneration: () => generation, hostOnline: () => true,
    hostWelcomeFeatures: () => [BROWSER_CONTROL_FEATURE], hostById: () => undefined, findSession: () => undefined,
    get browserTabsBySession() { return { 'mac/s1': tabs }; },
    browserTabsForSession: (id) => { assert.equal(id, 'mac/s1'); return tabs; },
    refreshBrowserTabs: async () => {},
    requestHost: async (host, method, params) => {
      if (method === 'browser.tabs') return { tabs };
      if (method !== 'browser.screenshot') sent.push([host, method, params]);
      return null;
    },
  };
  const page = open(BrowserLivePage, { store, hostId: 'mac', sessionId: 'mac/s1', palette: {} });
  await new Promise(setImmediate);
  textOn(page);
  const shown = operator;
  tabs = [{ ...tab, asks: { ...tab.asks, reason: 'Publish' } }];
  shown.onDone();
  await new Promise(setImmediate);
  assert.deepEqual(sent, [], 'a host event can arrive before the page redraws');
  tabs = [{ ...tab, asks: { ...tab.asks, entryId: 'ask-2' } }];
  page.followTabs();
  await new Promise(setImmediate);
  shown.onSkip();
  await new Promise(setImmediate);
  assert.deepEqual(sent, [], 'a stale button must not answer the next request');
  textOn(page);
  operator.onDone();
  await new Promise(setImmediate);
  assert.deepEqual(sent, [['mac', 'control.answerAsk', { sessionId: 's1', entryId: 'ask-2', outcome: 'done' }]]);
  tabs = [{ ...tab, asks: { ...tab.asks, entryId: 'ask-3' } }];
  page.followTabs();
  await new Promise(setImmediate);
  textOn(page);
  operator.onSkip();
  await new Promise(setImmediate);
  assert.deepEqual(sent[1], ['mac', 'control.answerAsk', { sessionId: 's1', entryId: 'ask-3', outcome: 'skipped' }]);
  generation++;
  operator.onSkip();
  await new Promise(setImmediate);
  assert.equal(sent.length, 2);
  page.aboutToDisappear();
});

test('the pages a computer answers with are listed', () => {
  const tab = { id: 'session:t1', url: 'https://kettu.ai/docs', title: null, active: true, by: 'agent', allowed: true };
  const client = new LiveSessions();
  const asked = client.browserTabs('s1');
  assert.deepEqual(asked.params, { sessionId: 's1' });
  const { browserTabs } = client.receive({ type: 'response', id: asked.id, result: { tabs: [tab] } });
  assert.deepEqual(browserTabs, [{ ...tab, title: undefined }]);
  assert.deepEqual(parseSessionBrowserTabs([{ url: 'https://kettu.ai' }]), []);
});

test('an open session follows who holds the computer', () => {
  const client = new LiveSessions();
  const [subscribed, opened] = client.openSession('s1');
  client.receive({ type: 'response', id: subscribed.id, result: null });
  const session = { id: 's1', agentId: 'codex', title: 'Export', status: 'running', queue: [], config: [], computer: null };
  const update = client.receive({
    type: 'response', id: opened.id, result: { session, entries: [], seq: 1 },
  });
  assert.equal(update.error, undefined);
  assert.equal(update.thread.computer, null);

  const patch = (seq, computer) => client.receive({
    type: 'event',
    event: { type: 'session.patches', batch: { sessionId: 's1', seq, patches: [{ op: 'session.update', changes: { computer } }] } },
  }).thread.computer;
  const held = { app: 'Notes', action: 'read', control: 'agent', window: { id: 4, title: 'Plan' } };
  assert.deepEqual(patch(2, held), { app: 'Notes', action: 'read', heldByYou: false, windowTitle: 'Plan', elsewhere: false });
  assert.equal(patch(3, { ...held, control: 'you' }).heldByYou, true);
  assert.equal(patch(4, null), null);
});

test('computer control and window are parsed from the live session', () => {
  const comp = parseSessionComputerUseState({ app: 'Safari', window: { id: 4, title: 'Docs' }, control: 'agent', action: 'read' });
  assert.equal(comp?.app, 'Safari');
  assert.equal(comp?.windowTitle, 'Docs');
  assert.equal(comp?.heldByYou, false);
  assert.equal(comp?.action, 'read');
});

test('handing back and stopping go to the session that holds the computer', async () => {
  const views = {
    s1: { session: { id: 's1', computer: null } },
    s3: { session: { id: 's3', computer: { app: 'Notes', control: 'you' } } },
  };
  const read = async (id) => {
    if (views[id] === undefined) throw new Error('not found');
    return views[id];
  };
  const holder = await findComputerHolder(['s1', 's2', 's3'], read);
  assert.equal(holder.sessionId, 's3');
  assert.equal(holder.state.heldByYou, true);
  assert.equal(await findComputerHolder(['s1', 's2'], read), undefined);

  const client = new LiveSessions();
  for (const [asked, method] of [[client.computerHandBack('s3'), 'computer.handBack'], [client.computerStop('s3'), 'computer.stop']]) {
    assert.equal(asked.method, method);
    assert.deepEqual(asked.params, { sessionId: 's3' });
  }
  assert.throws(() => client.computerStop(''));
  assert.deepEqual(buildComputerSessionParams('s1'), { sessionId: 's1' });
  assert.deepEqual(buildComputerUseTogglePatch(true), { patch: { computerUse: { enabled: true } } });
});

test('terminal tab state, revoke access params, duration formatter, and physical device setup checklists', () => {
  assert.equal(resolveTerminalTabState({ id: '1', projectPath: '/', shell: 'zsh', title: 'zsh', busy: true, createdAt: 0, control: { kind: 'agent' } }, false), 'agent');
  assert.equal(resolveTerminalTabState({ id: '1', projectPath: '/', shell: 'zsh', title: 'zsh', busy: false, createdAt: 0, control: { kind: 'you' } }, false), 'you');
  assert.equal(resolveTerminalTabState({ id: '1', projectPath: '/', shell: 'zsh', title: 'zsh', busy: false, createdAt: 0 }, false), 'plain');
  assert.equal(resolveTerminalTabState({ id: '1', projectPath: '/', shell: 'zsh', title: 'zsh', busy: false, createdAt: 0 }, true), 'on');
  assert.equal(formatDurationMinuteSecond(0), '0:00');
  assert.equal(formatDurationMinuteSecond(65), '1:05');
  assert.deepEqual(buildTerminalsRevokeAccessParams('s1', 'term-1'), { sessionId: 's1', terminalId: 'term-1' });

  const iosSteps = buildDeviceSetupSteps('ios', ['runner-unsigned', 'ui-automation-off']);
  assert.equal(iosSteps.length, 7);
  assert.equal(iosSteps.filter((s) => s.done).length, 5);
  assert.equal(iosSteps[6].hasAppleStepsLink, true);

  const androidSteps = buildDeviceSetupSteps('android', ['usb-debugging-unauthorized']);
  assert.equal(androidSteps.length, 2);
  assert.equal(androidSteps[0].done, true);
  assert.equal(androidSteps[1].done, false);

  assert.equal(isDeviceHostReady('ios', { platform: 'darwin', ios: true, iosStream: true, android: false, problems: [] }, []), true);
  assert.equal(isDeviceHostReady('ios', { platform: 'darwin', ios: false, iosStream: false, android: false, problems: ['xcode-missing'] }, ['xcode-missing']), false);
});

// MARK: - Native Plugin Panels Protocol

test('plugin panel discovery, pane filtering, needs-setup detection, Format-1 views, and opened-panel store', () => {
  const installed = parseInstalledPluginsWithViews([
    {
      id: 'linear',
      enabled: true,
      state: 'ready',
      contents: {
        title: 'Linear',
        icon: 'https://linear.app/favicon.ico',
        views: [
          { id: 'issues', kind: 'list', pane: true, titles: { en: 'Issues', 'zh-CN': '任务' } },
          { id: 'issue', kind: 'detail', pane: false, title: 'Issue' },
        ],
        settings: [{ key: 'apiKey', required: true, secret: true, title: 'API Key' }],
      },
      secretsSet: ['apiKey'],
    },
    {
      id: 'sentry',
      enabled: true,
      state: 'ready',
      contents: {
        title: 'Sentry',
        views: [{ id: 'alerts', kind: 'list', pane: true, title: 'Alerts' }],
        settings: [{ key: 'token', required: true, secret: true, title: 'Auth Token' }],
      },
      secretsSet: [],
    },
  ], 'zh-CN');

  assert.equal(installed.length, 2);
  assert.equal(installed[0].state, 'ready');
  assert.equal(installed[1].state, 'needs-setup');
  assert.deepEqual(installed[1].missingRequiredSettings, ['Auth Token']);

  const entries = listPluginPanelEntries(installed);
  assert.equal(entries.length, 2); // non-pane `issue` filtered out
  assert.equal(entries[0].id, formatPluginPanelId('linear', 'issues'));
  assert.deepEqual(parsePluginPanelId('linear/issues'), { pluginId: 'linear', viewId: 'issues', rawValue: 'linear/issues' });
  assert.equal(parsePluginPanelId('bad'), null);

  // Default opened excludes needs-setup panels
  const initialOpened = getOpenedPluginPanelIds('h-test-1', entries);
  assert.equal(initialOpened.has('linear/issues'), true);
  assert.equal(initialOpened.has('sentry/alerts'), false);
  markPluginPanelOpened('h-test-1', 'sentry/alerts', entries);
  assert.equal(getOpenedPluginPanelIds('h-test-1', entries).has('sentry/alerts'), true);
  removeOpenedPluginPanel('h-test-1', 'linear/issues', entries);
  assert.equal(getOpenedPluginPanelIds('h-test-1', entries).has('linear/issues'), false);

  assert.deepEqual(buildPluginViewDataParams('linear', 'issues', { team: 'ENG' }), {
    pluginId: 'linear',
    viewId: 'issues',
    params: { team: 'ENG' },
  });
  assert.deepEqual(
    buildPluginViewActionParams('linear', 'edit', 'save', undefined, 'row-1', {
      done: { kind: 'bool', boolValue: true },
      title: { kind: 'string', stringValue: 'Ship it' },
    }),
    {
      pluginId: 'linear',
      viewId: 'edit',
      action: 'save',
      row: 'row-1',
      values: { done: true, title: 'Ship it' },
    },
  );

  const listRes = parsePluginViewResult({
    ok: true,
    view: {
      kind: 'list',
      scope: ['Team ENG'],
      rows: [
        {
          id: 'ENG-1',
          title: 'Fix login',
          badges: [{ text: 'In Progress', tone: 'info' }],
          actions: [{ id: 'open', label: 'Open', open: { view: 'issue', params: { id: 'ENG-1' } } }],
        },
      ],
    },
  });
  assert.equal(listRes.ok, true);
  assert.equal(listRes.view?.kind, 'list');
  assert.equal(listRes.view?.rows[0].actions[0].open?.view, 'issue');

  const formRes = parsePluginViewResult({
    ok: true,
    view: {
      kind: 'form',
      fields: [{ type: 'switch', key: 'notify', label: 'Notify', value: true }],
      submit: { id: 'submit', label: 'Save' },
    },
  });
  assert.equal(formRes.view?.kind, 'form');
  assert.equal(formRes.view?.fields[0].boolValue, true);

  const unsup = parsePluginViewResult({ ok: true, view: { kind: 'kanban-v2' } });
  assert.equal(unsup.view?.kind, 'unsupported');

  const errRes = parsePluginViewResult({ ok: false, error: { code: 'timeout', detail: '10s' } });
  assert.equal(errRes.ok, false);
  assert.equal(errRes.error?.code, 'timeout');

  const actRes = parsePluginViewActionResult({ ok: true, notice: 'Updated', open: { view: 'issue', params: { id: '1' } } });
  assert.equal(actRes.ok, true);
  assert.equal(actRes.notice, 'Updated');
  assert.equal(actRes.open?.view, 'issue');
  assert.equal(pluginViewIconKey('pull-request'), 'pr');
  assert.equal(pluginViewIconKey('nonexistent-icon'), null);
});

// MARK: - Swarm Full Protocol

test('swarm snapshot parsing, activity counts, sidebar members, host events, and DM helpers', () => {
  const rawSwarm = {
    swarmId: 'sw-1',
    title: 'Harmony Hi-Fi',
    status: 'active',
    members: [
      { name: 'coordinator', conversationId: 'c0', sessionId: 's0', role: 'coordinator', state: 'working', workspaceMode: 'inherit' },
      { name: 'ui', conversationId: 'c1', sessionId: 's1', role: 'worker', state: 'working', model: 'sonnet', workspaceMode: 'share' },
      { name: 'tests', conversationId: 'c2', sessionId: 's2', role: 'verifier', state: 'waiting', workspaceMode: 'branch' },
      { name: 'old', conversationId: 'c3', role: 'worker', state: 'killed', workspaceMode: 'inherit' },
    ],
    posts: [
      { seq: 1, agent: 'coordinator', text: 'Brief for @all: align UI', kind: 'brief', channel: 'main', mentions: ['all'] },
      { seq: 2, agent: 'ui', text: 'Check `FileEditorPage` @tests per #1', kind: 'normal', channel: 'main', mentions: ['tests'] },
      { seq: 3, agent: 'tests', text: 'Done @coordinator #2', kind: 'done', channel: 'qa', mentions: ['coordinator'] },
    ],
    channels: ['main', 'qa'],
    overview: {
      goal: 'Ship H3',
      doneCount: 2,
      totalCount: 4,
      streams: [{ id: 's1', title: 'Workbench', status: 'done', doneCount: 1, totalCount: 1 }],
    },
  };

  const snap = parseSwarmSnapshot(rawSwarm);
  assert.ok(snap !== null);
  assert.deepEqual(countSwarmActivity(snap, []), { workingCount: 2, needsYouCount: 0 });

  const badge = deriveSwarmBadgeSummary(snap);
  assert.equal(badge.activeCount, 2);
  assert.equal(badge.totalCount, 3); // killed excluded from live total
  assert.equal(badge.latestPost?.seq, 3);

  const sidebarRows = deriveSwarmSidebarMembers(true, snap, []);
  assert.deepEqual(
    sidebarRows.map((m) => `${m.name}:${m.colorKey}:${m.working}`),
    ['ui:purple:true', 'tests:green:false'],
  );

  // Worker snapshot resolves coordinatorSessionId
  const workerState = parseSwarmFromSessionSnapshot({
    session: {
      subagent: {
        swarmMember: { coordinatorSessionId: 's0', name: 'ui', role: 'worker', workspaceMode: 'share' },
      },
    },
  }, 's1');
  assert.equal(workerState.snapshot, null);
  assert.equal(workerState.coordinatorSessionId, 's0');

  // Host patch event extraction
  const event = (sessionId, changes) => ({
    type: 'session.patches', batch: { sessionId, seq: 2, patches: [{ op: 'session.update', changes }] },
  });
  assert.equal(extractSwarmFromHostEvent('session.patches', event('s0', { swarm: rawSwarm }), 's0')?.swarmId, 'sw-1');
  assert.equal(extractSwarmFromHostEvent('session.patches', event('s0', { title: 'New' }), 's0'), null);
  assert.equal(extractSwarmFromHostEvent('session.patches', event('other', { swarm: rawSwarm }), 's0'), null);

  assert.ok(swarmSwitchModelPrompt('ui').includes('@ui'));
  assert.ok(swarmRemoveMemberPrompt('ui').includes('@ui'));
  assert.deepEqual(buildSwarmDirectMessageParams('s1', '  hi there  ', 'r1'), {
    sessionId: 's1',
    content: [{ type: 'text', text: 'hi there' }],
    requestId: 'r1',
  });
});
