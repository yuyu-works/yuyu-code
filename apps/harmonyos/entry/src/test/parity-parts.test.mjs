import assert from 'node:assert/strict';
import test from 'node:test';

import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { load } from '../../../yuyu_kit/src/test/ets-page.mjs';

test('the public kit defaults to the four-tab layout', () => {
  assert.equal(kit.IOS_PARITY_UI, true);
});

test('home icons fill gaps after all four existing icon tables', () => {
  const tables = {};
  for (const name of ['Yuyu', 'Session', 'Project', 'Desktop', 'Home']) {
    Object.assign(tables, load('theme/' + name + 'IconData.ets'));
  }
  const paths = [];
  const { YuyuIcon } = load('components/YuyuIcon.ets', {
    ...tables, RenderingContextSettings: class {}, CanvasRenderingContext2D: class {},
    Path2D: class { constructor(d) { paths.push(d); } },
  });
  const view = new YuyuIcon.struct();
  view.getUIContext = () => ({ vp2px: n => n });
  view.ctx = { resetTransform() {}, clearRect() {}, scale() {}, stroke() {}, fill() {} };
  view.ready = true;
  const original = new Map([...tables.DESKTOP_ICON_PATHS, ...tables.PROJECT_ICON_PATHS,
    ...tables.SESSION_ICON_PATHS, ...tables.YUYU_ICON_PATHS]);
  for (const name of original.keys()) tables.HOME_ICON_PATHS.set(name, [{ d: 'duplicate' }]);
  for (const [name, data] of new Map([...tables.HOME_ICON_PATHS, ...original])) {
    paths.length = 0;
    view.icon = name;
    view.redraw();
    assert.deepEqual(paths, data.map(item => item.d), name);
  }
});
