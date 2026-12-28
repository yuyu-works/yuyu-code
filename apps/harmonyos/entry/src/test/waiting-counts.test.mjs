import assert from 'node:assert/strict';
import test from 'node:test';

import { load, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { directSubagentsOf, isSessionAtWork, sessionNeedsAnswer } from '../../../yuyu_kit/src/main/ets/index.ts';
import * as waitingText from '../main/ets/yuyu/YuyuWaitingText.ts';
import { openApp } from './app-store.mjs';

const strings = load('theme/Strings.ets');
const parts = {
  ...waitingText, ...strings, ...load('theme/ProjectStrings.ets'), ...load('theme/SessionStrings.ets'),
  hostNeedsKettuUpdate: () => false, hostSignalOf: () => 'connected',
};
const { YuyuNeedPage } = load('yuyu/parity/YuyuNeedPage.ets', parts);
const { YuyuComputersPage } = load('yuyu/parity/YuyuComputersPage.ets', parts);
const { ComputerScopeCapsule } = load('components/ComputerPicker.ets', parts);
const { SubSessionsPage } = load('components/SubagentViews.ets', parts);
const { SessionWorkbenchGrid } = load('components/SessionWorkbenchSheet.ets', {
  ...waitingText, ...load('theme/WorkbenchSwarmStrings.ets'), directSubagentsOf, isSessionAtWork, sessionNeedsAnswer,
});
const { HomeSessionsTab } = load('pages/HomeSessionsTab.ets', {
  ...parts, PersistentStorage: { persistProp() {} },
});
const { ComputerRowItem } = load('pages/HostsView.ets', {
  ...parts, scaledFont: n => n, platformDisplayName: () => '',
});

for (const count of [1, 2, 8]) {
  const english = count === 1 ? '1 needs you' : count + ' need you';

  test(`the home greeting and computer row count ${count} waiting items`, () => {
    for (const language of ['en', 'zh-CN']) {
      const greeting = HomeSessionsTab.struct.prototype.greetingStatusLine.call({
        lang: () => language, scopedHosts: () => [{ id: 'home' }],
        store: { selectedHostId: null, isHostConnected: () => true, globalNeedItems: () => Array(count) },
        currentSnapshot: () => ({ allFlatEditableItems: [] }),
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

    const boardRunning = () => grid.tiles().find(tile => tile.kind === 'board').agentRunning;
    assert.equal(boardRunning(), false);
    store.threads[sessionId] = { sessionId, background: [{ id: 'task', kind: 'shell', status: 'running' }] };
    assert.equal(boardRunning(), true);
    store.readySession = null;
    assert.equal(boardRunning(), false);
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
          strings: copy, waitingChildren: () => waiting, runningChildren: () => [],
        }),
      ];
    };
    assert.deepEqual(captions('en'), Array(4).fill(english));
    assert.deepEqual(captions('zh-CN'), [' 个等你', ' 个等你处理', ' 项待处理', ' 个待处理'].map(suffix => count + suffix));
  });
}
