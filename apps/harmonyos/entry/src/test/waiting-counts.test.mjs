import assert from 'node:assert/strict';
import test from 'node:test';

import { load } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { isSessionAtWork, sessionNeedsAnswer } from '../../../yuyu_kit/src/main/ets/index.ts';

const strings = load('theme/Strings.ets');
const parts = {
  ...strings, ...load('theme/ProjectStrings.ets'), ...load('theme/SessionStrings.ets'),
  hostNeedsKettuUpdate: () => false, hostSignalOf: () => 'connected',
};
const { YuyuNeedPage } = load('yuyu/parity/YuyuNeedPage.ets', parts);
const { YuyuComputersPage } = load('yuyu/parity/YuyuComputersPage.ets', parts);
const { ComputerScopeCapsule } = load('components/ComputerPicker.ets', parts);
const { SubSessionsPage } = load('components/SubagentViews.ets', parts);
const { SessionWorkbenchGrid } = load('components/SessionWorkbenchSheet.ets', {
  ...load('theme/WorkbenchSwarmStrings.ets'), isSessionAtWork, sessionNeedsAnswer,
});

for (const count of [1, 2]) {
  test(`the workbench subtitle counts ${count} waiting sub-sessions and omits idle ones`, () => {
    const grid = Object.assign(new SessionWorkbenchGrid.struct(), {
      store: { hasSwarmFor: () => false, activeThread: {} }, palette: {}, sessionId: 'parent',
      changesSubtitle: () => '', projectArtifactCount: () => 0, browserTabs: () => [],
      subSessions: () => [{ phase: 'idle' }, ...Array(count).fill({ phase: 'needs_you' })],
    });
    const subtitle = language => {
      grid.strings = strings.stringsFor(language);
      return grid.tiles().find(tile => tile.kind === 'subSessions').subtitle;
    };
    assert.equal(subtitle('en'), count === 1 ? '1 needs you' : '2 need you');
    assert.equal(subtitle('zh-CN'), count + ' 项待处理');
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
    assert.deepEqual(captions('en'), Array(4).fill(count === 1 ? '1 needs you' : '2 need you'));
    assert.deepEqual(captions('zh-CN'), [' 个等你', ' 个等你处理', ' 项待处理', ' 个待处理'].map(suffix => count + suffix));
  });
}
