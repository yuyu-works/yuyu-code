import assert from 'node:assert/strict';
import test from 'node:test';

import { all, load, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { homeNested } from '../main/ets/yuyu/parity/YuyuHomeModel.ts';
import { homeWords } from '../main/ets/yuyu/parity/YuyuHomeText.ts';

const parts = {
  homeWords, scaledFont: n => n, ListScroller: class {},
  ...load('theme/BotV2Strings.ets'), ...load('theme/HomeNewSessionStrings.ets'),
};
const { YuyuHomePage } = load('yuyu/parity/YuyuHomePage.ets', parts);
const { YuyuSessionList } = load('yuyu/parity/YuyuProjectListPage.ets', parts);

const steps = [
  { id: 'a', name: 'Plan', state: 'done', rounds: 1, sessionId: 'plan' },
  { id: 'b', name: 'Build', state: 'running', rounds: 1, sessionId: 'build' },
  { id: 'c', name: 'Test', state: 'waiting', rounds: 0 },
  { id: 'd', name: 'Publish', state: 'not_reached', rounds: 0 },
  { id: 'e', name: 'Review', state: 'needs_you', rounds: 1 },
];
const children = homeNested({ node: { hostId: 'host', task: { steps }, children: [] } });

for (const [name, Page, separator] of [['Home', YuyuHomePage, ' · '], ['Project', YuyuSessionList, ' ']]) {
  for (const [language, statuses] of [
    ['en', ['Done', 'Running', 'Queued', 'Not reached', 'Needs approval']],
    ['zh-CN', ['完成', '正在运行', '排队中', '还没到', '等你批准']],
  ]) {
    test(`${name} labels queued workflow steps without a session in ${language}`, () => {
      const page = Object.assign(new Page.struct(), { language, palette: {} });
      page.build = () => page.Children({ row: { children }, children });
      const rows = all(page, 'Row').filter(row => row.accessibilityText);
      assert.deepEqual(rows.map(row => row.accessibilityText[0]),
        steps.map((step, index) => step.name + separator + statuses[index]));
      assert.equal(rows[2].enabled[0], false);
      assert.ok(textOn(page).includes('Test ' + statuses[2]));
    });
  }
}
