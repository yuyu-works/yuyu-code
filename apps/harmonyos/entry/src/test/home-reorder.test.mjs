import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { baseBotChatScreenOrder, botWorkGroupKey, computeCustomDragStep, computeDragAutoScrollDelta, nudgeTargetIndex, reorderHome, resolveLiveDropNeighbors, shouldStopDragAutoScroll, stripHostPrefix } from '../../../yuyu_kit/src/main/ets/model/HomeReorder.ts';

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

test('computeCustomDragStep swaps when leading edge crosses neighbor midpoint and jumps multiple slots', () => {
  // 4 rows of height 74 starting at window y=100, scrollY=0: slots [100..174], [174..248], [248..322], [322..396]
  const heights = [74, 74, 74, 74];
  // Grab row 0 at offset 30 (finger=130): slight wiggle +10 -> bottom 184 <= 211 (no swap, translateY=+10)
  const wiggle = computeCustomDragStep(heights, 0, 100, 0, 140, 30, 0, 3);
  assert.equal(wiggle.index, 0);
  assert.equal(wiggle.translateY, 10);
  // Drag down half a row (+37 exact midpoint -> stays at 0; +38 past midpoint -> swaps immediately to 1!)
  const atMid = computeCustomDragStep(heights, 0, 100, 0, 167, 30, 0, 3);
  assert.equal(atMid.index, 0);
  const pastHalf = computeCustomDragStep(heights, 0, 100, 0, 168, 30, 0, 3);
  assert.equal(pastHalf.index, 1);
  assert.equal(pastHalf.translateY, 138 - 174);
  // Dragging back to +37 returns cleanly to 0
  const backUp = computeCustomDragStep(pastHalf.heights, pastHalf.index, 100, 0, 167, 30, 0, 3);
  assert.equal(backUp.index, 0);
  // Fast drag straight to finger=300 -> draggedTop=270 (past 137 & 211, <= 285) -> jumps 2 slots to index 2!
  const jump2 = computeCustomDragStep(heights, 0, 100, 0, 300, 30, 0, 3);
  assert.equal(jump2.index, 2);
  assert.equal(jump2.translateY, 270 - 248);
  // Dragging past maxIndex clamps to index 2 when maxIndex=2
  const clamped = computeCustomDragStep(heights, 0, 100, 0, 500, 30, 0, 2);
  assert.equal(clamped.index, 2);
  // After scrolling down by 50vp, slot 2 window top shifts to 198 -> translateY updates cleanly with zero drift
  const scrolled = computeCustomDragStep(heights, 2, 100, 50, 240, 30, 0, 3);
  assert.equal(scrolled.index, 2);
  assert.equal(scrolled.translateY, (240 - 30) - (100 + 148 - 50));
});

test('computeCustomDragStep back-and-forth landing always matches direct finger-position drop across 25,000 random sequences', () => {
  let seed = 0x20270102;
  const rand = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const randInt = (lo, hi) => lo + Math.floor(rand() * (hi - lo + 1));

  for (let trial = 0; trial < 25_000; trial++) {
    const n = randInt(2, 14);
    const heights = Array.from({ length: n }, () => Math.round((40 + rand() * 140) * 10) / 10);
    const minIndex = randInt(0, n - 2);
    const maxIndex = randInt(minIndex + 1, n - 1);
    const originIndex = randInt(minIndex, maxIndex);
    const laneOrigin = Math.round((-200 + rand() * 500) * 10) / 10;
    const grabOffset = Math.round((rand() * heights[originIndex]) * 10) / 10;
    const totalH = heights.reduce((a, b) => a + b, 0);

    let curHeights = heights.slice();
    let curIndex = originIndex;
    let lastFingerY = laneOrigin;
    let lastScrollY = 0;
    const steps = randInt(4, 14);
    for (let s = 0; s < steps; s++) {
      lastScrollY = Math.round((rand() * 300) * 10) / 10;
      lastFingerY = Math.round((laneOrigin - lastScrollY - 120 + rand() * (totalH + 240)) * 10) / 10;
      const res = computeCustomDragStep(
        curHeights, curIndex, laneOrigin, lastScrollY, lastFingerY, grabOffset, minIndex, maxIndex,
      );
      assert.ok(res.index >= minIndex && res.index <= maxIndex);
      curIndex = res.index;
      curHeights = res.heights;
    }

    // Direct one-step drop from originIndex at the final (lastFingerY, lastScrollY)
    const direct = computeCustomDragStep(
      heights, originIndex, laneOrigin, lastScrollY, lastFingerY, grabOffset, minIndex, maxIndex,
    );
    assert.equal(curIndex, direct.index, `trial ${trial}: path-dependent landing index ${curIndex} !== ${direct.index}`);
    assert.deepEqual(curHeights, direct.heights, `trial ${trial}: heights order diverged`);

    // Idempotency at final position
    const again = computeCustomDragStep(
      curHeights, curIndex, laneOrigin, lastScrollY, lastFingerY, grabOffset, minIndex, maxIndex,
    );
    assert.equal(again.index, curIndex, `trial ${trial}: oscillated on repeated evaluation`);

    // Exact follow geometry without cumulative drift
    let slotTop = laneOrigin - lastScrollY;
    for (let i = 0; i < curIndex; i++) slotTop += curHeights[i];
    assert.ok(Math.abs((slotTop + again.translateY) - (lastFingerY - grabOffset)) < 1e-9);
  }
});

test('computeDragAutoScrollDelta scrolls near top and bottom edges and stops inside the middle band', () => {
  assert.equal(computeDragAutoScrollDelta(350, 100, 700), 0);
  assert.ok(computeDragAutoScrollDelta(120, 100, 700) < 0);
  assert.ok(computeDragAutoScrollDelta(685, 100, 700) > 0);
  assert.equal(computeDragAutoScrollDelta(300, 100, 100), 0);
});

test('shouldStopDragAutoScroll stops at group first/last slot before scrolling the card off screen', () => {
  // Middle of group: keep scrolling in both directions
  assert.equal(shouldStopDragAutoScroll(8, 2, 0, 5, 400, 74, 100, 700), false);
  assert.equal(shouldStopDragAutoScroll(-8, 2, 0, 5, 400, 74, 100, 700), false);
  // At last slot (maxIndex=5) scrolling down: still below viewport -> keep scrolling to bring it into view
  assert.equal(shouldStopDragAutoScroll(8, 5, 0, 5, 680, 74, 100, 700), false);
  // At last slot fully in view or nearing top edge -> STOP so the card never scrolls off top!
  assert.equal(shouldStopDragAutoScroll(8, 5, 0, 5, 600, 74, 100, 700), true);
  assert.equal(shouldStopDragAutoScroll(8, 5, 0, 5, 120, 74, 100, 700), true);
  // At first slot (minIndex=0) scrolling up: still above viewport -> keep scrolling to bring it into view
  assert.equal(shouldStopDragAutoScroll(-8, 0, 0, 5, 40, 74, 100, 700), false);
  // At first slot fully in view or nearing bottom edge -> STOP so the card never scrolls off bottom!
  assert.equal(shouldStopDragAutoScroll(-8, 0, 0, 5, 110, 74, 100, 700), true);
  assert.equal(shouldStopDragAutoScroll(-8, 0, 0, 5, 640, 74, 100, 700), true);
});

test('baseBotChatScreenOrder preserves drag-start screen order and appends new chats', () => {
  const before = [{ id: 'main' }, { id: 'wait' }, { id: 'run' }, { id: 'idle1' }, { id: 'idle2' }];
  const live = [{ id: 'main' }, { id: 'idle1' }, { id: 'wait' }, { id: 'idle2' }, { id: 'fresh' }];
  assert.deepEqual(
    baseBotChatScreenOrder(before, live).map(x => x.id),
    ['main', 'wait', 'idle1', 'idle2', 'fresh'],
  );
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
