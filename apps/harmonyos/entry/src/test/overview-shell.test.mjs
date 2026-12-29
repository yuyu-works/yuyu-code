import test from 'node:test';
import assert from 'node:assert/strict';
import { load, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { BackSteps } from '../main/ets/state/BackSteps.ts';
import { ShellNav } from '../main/ets/yuyu/parity/YuyuShellNav.ts';

function fixture(route) {
  const backSteps = new BackSteps();
  let inbox, work;
  const bindings = {
    backSteps, ShellNav,
    ...load('theme/Metrics.ets', { LengthMetrics: { vp: n => n } }),
    YuyuNeedRoute(args) { inbox = args; },
    YuyuOverviewView(args) { work = args; },
  };
  const { YuyuOverviewShell } = load('yuyu/parity/YuyuOverviewShell.ets', bindings);
  const page = open(YuyuOverviewShell, { store: {}, palette: {}, route, root: true,
    strings: { language: 'en', navOverview: 'Overview', ovModeInbox: 'Inbox' } });
  return { page, backSteps, read() { textOn(page); return page.inbox ? inbox : work; } };
}

test('an external visit selects a specific item, back clears just the detail and hidden pages release Back', () => {
  const f = fixture({ kind: 'overview' });
  f.read().onOpenInbox('host', 'msg');
  assert.equal(f.read().targetId, 'msg:host/msg');
  assert.equal(f.read().targetHostId, 'host');
  f.page.pageVisible = false;
  f.read();
  assert.equal(f.backSteps.back(), false);
  f.page.pageVisible = true;
  f.read();
  assert.equal(f.backSteps.back(), true);
  assert.equal(f.read().targetId, '');
  assert.equal(f.page.inbox, true);
  f.page.route = { kind: 'overview', hostId: 'computer', targetId: 'task:one', visit: 1 };
  assert.equal(f.read().targetId, 'task:one');
  assert.equal(f.read().targetHostId, 'computer');
  f.read().onOpenRequest('other', 'pending');
  assert.equal(f.read().targetId, 'pending');
  assert.equal(f.read().targetHostId, 'other');
  f.read().onSelectTarget('', '');
  assert.equal(f.backSteps.back(), false);
});
