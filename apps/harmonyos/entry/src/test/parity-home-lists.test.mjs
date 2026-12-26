import assert from 'node:assert/strict';
import test from 'node:test';

import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { all, controls, load, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import * as words from '../main/ets/yuyu/parity/YuyuHomeListText.ts';

const scope = {
  ...kit, ...words, scaledFont: (size, index) => index === 6 ? size * 1.32 : size,
  agentMarkMedia: () => null, popMenuOptions: () => ({}),
  ...load('theme/Metrics.ets', { LengthMetrics: { vp: n => n } }),
};
scope.PopEntry = load('components/PopMenu.ets', scope).PopEntry;
const { LIGHT_PALETTE, DARK_PALETTE } = load('theme/Palette.ets', scope);
const { YuyuHomeCountRows } = load('yuyu/parity/YuyuHomeCountRows.ets', scope);

test('Appearance has independent choices and reads back changes to both counts', () => {
  const seen = [];
  const rows = open(YuyuHomeCountRows, {
    palette: LIGHT_PALETTE, onMaxChange: n => seen.push(['max', n]), onShortChange: n => seen.push(['short', n]),
  });
  assert.match(textOn(rows), /Sessions on Home Show at most 5.*Show when shortened 1/);
  assert.equal(all(rows, 'Row').filter(row => row.bindMenu).length, 2);
  const max = rows.options(false);
  const short = rows.options(true);
  assert.deepEqual(max.map(item => item.name), ['1', '2', '3', '5', '8', '10']);
  assert.deepEqual(short.map(item => item.name), ['1', '2', '3']);
  assert.deepEqual([...max, ...short].filter(item => item.on).map(item => item.name), ['5', '1']);
  max[4].action();
  short[1].action();
  assert.deepEqual(seen, [['max', 8], ['short', 2]]);
  Object.assign(rows, { max: 8, short: 2, language: 'zh-CN', textSizeIndex: 6, isDark: true, palette: DARK_PALETTE });
  assert.match(textOn(rows), /首页的会话 展开时最多显示 8 个.*收短后显示 2 个/);
  assert.equal(rows.options(true)[1].on, true);
});
