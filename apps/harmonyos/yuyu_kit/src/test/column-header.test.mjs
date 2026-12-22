// The third column's header lines up with the title bar beside it while docked, and stays a card's when it floats.

import test from 'node:test';
import assert from 'node:assert/strict';
import { all, load, open } from './ets-page.mjs';

const { PAGE_TITLE_BAR_HEIGHT } = load('components/PageTitleBar.ets', { hdsMaterial: { MaterialType: {}, MaterialLevel: {} } });
const palette = { app: 'app', card: 'card', line: 'line', lineSubtle: 'lineSubtle' };
const parts = {
  PAGE_TITLE_BAR_HEIGHT, scaledFont: (size) => size, workbenchSwarmCopy: () => ({}),
  systemTabletStrings: () => ({}), workbenchPanelTitle: () => 'Files',
};
const header = (page) => all(page, 'Row')[0];

test('a docked column takes the height, ground and line of the title bar', () => {
  const { TabletWorkbenchColumn } = load('components/AdaptiveShellLayout.ets', parts);
  const column = (floating) => open(TabletWorkbenchColumn, { palette, floating, contextKind: 'overview', title: 'Details' });
  assert.deepEqual([header(column(false)).height, header(column(false)).backgroundColor], [[PAGE_TITLE_BAR_HEIGHT], ['app']]);
  assert.deepEqual(all(column(false), 'Divider')[0].color, ['lineSubtle']);
  assert.deepEqual([header(column(true)).height, header(column(true)).backgroundColor], [[52], ['card']]);
  assert.deepEqual(all(column(true), 'Divider')[0].color, ['line']);
});

test('the session column keeps that height with a tool open and without', () => {
  const { SessionWorkbenchPane } = load('components/SessionWorkbenchPane.ets', parts);
  for (const initialTarget of [null, { kind: 'files' }]) {
    const pane = open(SessionWorkbenchPane, { palette, strings: { language: 'en' }, initialTarget, onCollapsePane() {} });
    assert.deepEqual(header(pane).height, [PAGE_TITLE_BAR_HEIGHT]);
  }
});
