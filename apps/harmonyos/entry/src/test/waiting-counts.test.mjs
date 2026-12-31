import assert from 'node:assert/strict';
import test from 'node:test';

import { all, load, open, textNodes, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { directSubagentsOf, isSessionAtWork, sessionNeedsAnswer, isSubSessionRunning, isSubSessionWaiting } from '../../../yuyu_kit/src/main/ets/index.ts';
import * as waitingText from '../main/ets/yuyu/YuyuWaitingText.ts';
import { formatCount } from '../main/ets/state/CountWords.ts';
import { openApp } from './app-store.mjs';

const strings = load('theme/Strings.ets');
const parts = {
  formatCount, isSubSessionRunning, isSubSessionWaiting,
  ...waitingText, ...strings, ...load('theme/ProjectStrings.ets'), ...load('theme/SessionStrings.ets'),
  ...load('yuyu/BoardStrings.ets', strings),
  hostNeedsKettuUpdate: () => false, hostSignalOf: () => 'connected',
};
const { YuyuNeedPage } = load('yuyu/parity/YuyuNeedPage.ets', parts);
const { YuyuComputersPage } = load('yuyu/parity/YuyuComputersPage.ets', parts);
const { ComputerScopeCapsule } = load('components/ComputerPicker.ets', parts);
const { SubSessionsPage } = load('components/SubagentViews.ets', parts);
const { SessionWorkbenchGrid } = load('components/SessionWorkbenchSheet.ets', {
  ...parts, panelThread: load('components/SessionPanelSheets.ets').panelThread,
  ...waitingText, ...load('theme/WorkbenchSwarmStrings.ets'), directSubagentsOf, isSessionAtWork, sessionNeedsAnswer,
});
const { HomeSessionsTab } = load('pages/HomeSessionsTab.ets', {
  ...parts, ...load('theme/PinStrings.ets'), scaledFont: n => n,
  PersistentStorage: { persistProp() {} }, emptyInstanceSnapshot: () => ({}),
});
const { ComputerRowItem } = load('pages/HostsView.ets', {
  ...parts, scaledFont: n => n, platformDisplayName: () => '',
});

for (const count of [1, 2, 8]) {
  const english = count === 1 ? '1 needs you' : count + ' need you';

  test(`the home greeting and computer row count ${count} waiting items`, () => {
    for (const language of ['en', 'zh-CN']) {
      const greeting = HomeSessionsTab.struct.prototype.greetingStatusLine.call({
        lang: () => language, isGrouped: () => false, scopedHosts: () => [{ id: 'home' }],
        store: { selectedHostId: null, isHostConnected: () => true, globalNeedItems: () => Array(count) },
        currentSnapshot: () => ({ allDisplayedItems: [], pinned: { nodes: [] } }),
      });
      assert.equal(greeting, language === 'en' ? english : count + ' 项待处理');
      const row = open(ComputerRowItem, {
        host: { id: 'home', name: 'Mac', version: '', connection: 'direct', latencyMs: null },
        store: { hostById: () => undefined }, strings: strings.stringsFor(language), palette: {}, needsYouCount: count,
      });
      const words = textOn(row);
      assert.ok(words.endsWith(language === 'en' ? english : count + ' 个等你处理'), words);
    }
  });

  test(`the workbench subtitle counts ${count} waiting sub-sessions and omits idle ones`, () => {
    const { store } = openApp();
    const sessionId = 'h1/parent';
    store.swarmCoordinatorIdFor = () => null;
    store.sessions = [{ id: sessionId, hostId: 'h1' }];
    store.readySession = sessionId;
    store.subSessions = ['idle', ...Array(count).fill('needs_you')].map((phase, i) => ({
      id: 'h1/child-' + i, hostId: 'h1', parentId: sessionId, origin: 'subagent', phase, updatedAt: i,
    }));
    const grid = Object.assign(new SessionWorkbenchGrid.struct(), {
      store, palette: {}, sessionId,
      changesSubtitle: () => '', projectArtifactCount: () => 0, browserTabs: () => [],
    });
    const subtitle = language => {
      grid.strings = strings.stringsFor(language);
      return grid.tiles().find(tile => tile.kind === 'subSessions').subtitle;
    };
    assert.equal(subtitle('en'), english);
    assert.equal(subtitle('zh-CN'), count + ' 项待处理');

    const board = () => grid.tiles().find(tile => tile.kind === 'board');
    assert.equal(board().agentRunning, false);
    store.threads[sessionId] = { sessionId, background: [{ id: 'task', kind: 'shell', status: 'running' }] };
    assert.equal(board().subtitle, '正在更新…');
    const wire = store.clients.get('h1').wire;
    wire.receive({ type: 'response', id: wire.listSessions().id, result: [] });
    assert.equal(board().agentRunning, true);
    store.readySession = null;
    assert.equal(board().agentRunning, false);
    store.hosts[0].signal = 'reconnecting';
    assert.equal(board().subtitle, '正在连接');
  });

  test(`waiting captions agree across the wide page, computers and sub-sessions for ${count}`, () => {
    const captions = language => {
      const copy = strings.stringsFor(language);
      const waiting = Array(count).fill({});
      return [
        YuyuNeedPage.struct.prototype.title.call({ language, isWide: true, view: { waiting, teams: [] } }),
        YuyuComputersPage.struct.prototype.activity.call({ strings: copy }, { online: true, counts: { waiting: count } }),
        ComputerScopeCapsule.struct.prototype.menuSubtitle.call({
          lang: language, store: { hostOfflineSince: {} }, runningCountFor: () => 0, needsCountFor: () => count,
        }, { id: 'home', connection: 'direct' }).split(' · ').at(-1),
        SubSessionsPage.struct.prototype.subtitleSummary.call({
          strings: copy, sessionId: 'parent', store: { subSessionsOf: () => waiting.map(() => ({ phase: 'needs_you' })) },
        }),
      ];
    };
    assert.deepEqual(captions('en'), Array(4).fill(english));
    assert.deepEqual(captions('zh-CN'), [' 个等你', ' 个等你处理', ' 项待处理', ' 个待处理'].map(suffix => count + suffix));
  });
}

function collapsedPinnedHeader(language, waitingCount, runningCount) {
  const pinned = { totalCount: 12, waitingCount, runningCount };
  const tab = Object.assign(new HomeSessionsTab.struct(), {
    store: { textSizeIndex: 0, reduceMotion: false }, strings: strings.stringsFor(language), palette: {},
    pinnedCollapsed: true, currentSnapshot: () => ({ pinned }),
  });
  tab.build = tab.PinnedSectionHeader;
  return tab;
}

for (const language of ['en', 'zh-CN']) {
  const title = language === 'en' ? 'Pinned' : '置顶';
  for (const count of [1, 2, 8]) {
    test(`the collapsed pinned header shows ${count} waiting items before running items in ${language}`, () => {
      const tab = collapsedPinnedHeader(language, count, 3);
      const english = count === 1 ? '1 needs you' : count + ' need you';
      assert.deepEqual(textNodes(tab).map(node => node.text), [title, '12', language === 'en' ? english : count + ' 项待处理']);
      assert.equal(all(tab, 'TurnDots').length, 0);
    });
  }

  test(`the collapsed pinned header only shows running activity when nothing waits in ${language}`, () => {
    const idle = collapsedPinnedHeader(language, 0, 0);
    assert.deepEqual(textNodes(idle).map(node => node.text), [title, '12']);
    assert.equal(all(idle, 'TurnDots').length, 0);
    const running = collapsedPinnedHeader(language, 0, 3);
    assert.deepEqual(textNodes(running).map(node => node.text), [title, '12', '3']);
    assert.equal(all(running, 'TurnDots').length, 1);
  });
}
