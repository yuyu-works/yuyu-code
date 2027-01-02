import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { baseBotChatScreenOrder, botWorkGroupKey, computeHeadingDragCompensation, computeHeadingDropRestoreScroll, nudgeTargetIndex, reorderHome, resolveLiveDropNeighbors, stripHostPrefix } from '../../../yuyu_kit/src/main/ets/model/HomeReorder.ts';

const cases = JSON.parse(readFileSync(new URL('./home-reorder-cases.json', import.meta.url), 'utf8'));
assert.equal(cases.length, 14);

for (const { name, input, want } of cases) {
  test(name, () => {
    assert.deepEqual(reorderHome(input), want);
  });
}

test('botWorkGroupKey and stripHostPrefix match desktop ids', () => {
  assert.equal(botWorkGroupKey('B1', '/p'), 'bot-work:B1:/p');
  assert.equal(stripHostPrefix('h1', 'h1/sess-1'), 'sess-1');
  assert.equal(stripHostPrefix('h1', 'sess-1'), 'sess-1');
});


test('resolveLiveDropNeighbors walks upward when the row above the drop slot was archived mid-drag', () => {
  // Dragged D below B in [A, B, D, C], then B vanished mid-drag -> prev walks up to A
  assert.deepEqual(
    resolveLiveDropNeighbors(['A', 'B', 'D', 'C'], ['A', 'C', 'D'], 'D'),
    { prev: 'A', next: 'C' },
  );
  // Both A and B vanished above D -> falls back to prev: null, next: C
  assert.deepEqual(
    resolveLiveDropNeighbors(['A', 'B', 'D', 'C'], ['C', 'D'], 'D'),
    { prev: null, next: 'C' },
  );
  // Dragged item itself archived mid-drag -> null
  assert.equal(resolveLiveDropNeighbors(['A', 'D', 'C'], ['A', 'C'], 'D'), null);
});

test('nudgeTargetIndex moves across whole session+workflow blocks and disables dead directions', () => {
  const peers = ['s1', 'w1a', 'w1b', 's2', 'w2a'];
  const follows = { w1a: 's1', w1b: 's1', w2a: 's2' };
  assert.equal(nudgeTargetIndex(peers, follows, 's1', -1), -1);
  const s1Down = nudgeTargetIndex(peers, follows, 's1', 1);
  assert.equal(s1Down, 3);
  assert.equal(nudgeTargetIndex(peers, follows, 's2', -1), 0);
  // s2 is already the last block (w2a follows it), so Move down must be disabled
  assert.equal(nudgeTargetIndex(peers, follows, 's2', 1), -1);
  // Following workflow can detach upward before s1
  assert.equal(nudgeTargetIndex(peers, follows, 'w1a', -1), 0);
});

test('computeHeadingDragCompensation keeps dragged heading stationary and guards short lists', () => {
  assert.deepEqual(computeHeadingDragCompensation(400, 220), {
    scrollY: 180, shortfall: 0, guardBeforeSwap: false,
  });
  assert.deepEqual(computeHeadingDragCompensation(80, 220), {
    scrollY: 0, shortfall: 140, guardBeforeSwap: true,
  });
  assert.deepEqual(computeHeadingDragCompensation(500, 50, 300), {
    scrollY: 300, shortfall: 150, guardBeforeSwap: true,
  });
});

test('baseBotChatScreenOrder preserves drag-start screen order and appends new chats', () => {
  const before = [{ id: 'main' }, { id: 'wait' }, { id: 'run' }, { id: 'idle1' }, { id: 'idle2' }];
  const live = [{ id: 'main' }, { id: 'idle1' }, { id: 'wait' }, { id: 'idle2' }, { id: 'fresh' }];
  assert.deepEqual(
    baseBotChatScreenOrder(before, live).map(x => x.id),
    ['main', 'wait', 'idle1', 'idle2', 'fresh'],
  );
});


test('computeHeadingDropRestoreScroll keeps the dropped heading on screen after collapsed groups re-expand', () => {
  // Dropped at collapsedAbove=88 with scrollY=40 (screenY=48); after re-expand expandedAbove=828 -> scrollY=780
  assert.equal(computeHeadingDropRestoreScroll(40, 88, 828), 780);
  // Clamps to 0 when expandedAbove < screenY
  assert.equal(computeHeadingDropRestoreScroll(0, 88, 44), 0);
});

test('nudgeTargetIndex handles 2+ workflows under one session so every workflow moves strictly in the requested direction', () => {
  const peers = ['s0', 'a', 'w1', 'w2', 'w3', 'b'];
  const follows = { w1: 'a', w2: 'a', w3: 'a' };
  for (const wf of ['w1', 'w2', 'w3']) {
    const from = peers.indexOf(wf);
    const upIdx = nudgeTargetIndex(peers, follows, wf, -1);
    const downIdx = nudgeTargetIndex(peers, follows, wf, 1);
    assert.ok(upIdx >= 0, wf + ' must have a valid Move up target');
    assert.ok(downIdx >= 0, wf + ' must have a valid Move down target');
    const simulate = (to) => {
      const after = peers.filter(id => id !== wf);
      after.splice(to, 0, wf);
      return reorderHome({
        shown: peers, follows, moved: wf,
        prev: to > 0 ? after[to - 1] : null,
        next: to + 1 < after.length ? after[to + 1] : null,
      });
    };
    const upOrder = simulate(upIdx);
    const downOrder = simulate(downIdx);
    assert.ok(upOrder && upOrder.indexOf(wf) < from, wf + ' Move up must move strictly upward');
    assert.ok(downOrder && downOrder.indexOf(wf) > from, wf + ' Move down must move strictly downward');
  }
});
