import test from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import {
  applyOptimisticQueueMove,
  beginQueueDrag,
  buildMoveQueuedParams,
  buildMoveQueuedRequest,
  canReorderQueuedMessages,
  chainOptimisticQueueOrder,
  clampQueueDragTargetIndex,
  commitQueueDrag,
  createOptimisticQueueOrder,
  currentCryptoPrimitives,
  encodeBase64Url,
  EncryptedChannel,
  HostLink,
  isHorizontalLeftSwipe,
  isQueueRowDraggable,
  MOVE_QUEUED_METHOD,
  NoiseHandshake,
  parseMoveQueuedResult,
  partitionQueueForSending,
  planQueueActionMove,
  planQueueDragMove,
  QUEUE_REORDER_FEATURE,
  queueRowReorderOptions,
  reconcileOptimisticQueueOrder,
  reconcileQueueDrag,
  resolveDisplayedQueue,
  settleOptimisticQueueOrder,
  shouldCancelLeftSwipe,
  supportsQueueReorder,
  updateQueueDragTarget,
} from '../main/ets/index.ts';

const WITH_FEATURE = [QUEUE_REORDER_FEATURE];
const nodeCompression = {
  deflate: async (bytes) => new Uint8Array(zlib.deflateRawSync(bytes)),
  inflate: async (bytes) => new Uint8Array(zlib.inflateRawSync(bytes)),
};

async function connectWithFeatures(t, welcomeFeatures) {
  const crypto = currentCryptoPrimitives();
  const hostKey = await crypto.generateX25519KeyPair();
  const deviceKey = await crypto.generateX25519KeyPair();
  const hostId = encodeBase64Url(hostKey.publicKey);
  const connected = [];
  let hostChannel;
  let frameHandler;

  const dialer = {
    async dialDirect() {
      const handshake = await NoiseHandshake.create({ role: 'responder', pattern: 'IK', staticKey: hostKey });
      return {
        onFrame(h) { frameHandler = h; },
        onClose() {},
        close() {},
        async send(frame) {
          if (!handshake.finished) {
            await handshake.readMessage(frame);
            const reply = await handshake.writeMessage();
            hostChannel = new EncryptedChannel(await handshake.split(), {
              write(bytes) { frameHandler(bytes); },
              message(msg) {
                if (msg.kind === 'json' && msg.value.type === 'hello') {
                  void hostChannel.send({
                    kind: 'json',
                    value: {
                      type: 'welcome',
                      protocol: 4,
                      features: welcomeFeatures,
                      resume: 'tok-qr',
                      host: { name: 'Studio Mac', platform: 'darwin', version: '0.2.5' },
                      device: { id: 'dev-1' },
                      addresses: [{ host: '127.0.0.1', port: 9001 }],
                    },
                  });
                }
              },
              end() {},
            }, { compression: nodeCompression });
            frameHandler(reply);
          } else {
            await hostChannel.receive(frame);
          }
        },
      };
    },
    async dialRelay() { throw new Error('unused'); },
  };

  const link = new HostLink(dialer, {
    appVersion: '0.2.5',
    osVersion: 'HarmonyOS 6',
    device: { name: 'Mate', model: 'Harmony' },
  }, {
    onState() {},
    onConnected(host, resumed) { connected.push({ host, resumed }); },
    onReceive() {},
  }, nodeCompression);

  t.after(() => link.close());
  link.start({
    id: hostId,
    hostKey: hostId,
    name: 'Studio Mac',
    platform: 'darwin',
    version: '0.2.5',
    route: 'direct',
    addresses: [{ host: '127.0.0.1', port: 9001 }],
  }, deviceKey);

  for (let i = 0; i < 200 && connected.length === 0; i++) {
    await new Promise(r => setTimeout(r, 5));
  }
  assert.equal(connected.length, 1);
  return link;
}

test('sessions.moveQueued wire codec encodes params (including null) and parses moved result', () => {
  assert.equal(QUEUE_REORDER_FEATURE, 'queue-reorder');
  assert.equal(MOVE_QUEUED_METHOD, 'sessions.moveQueued');

  const moveBefore = buildMoveQueuedRequest('s1', 'item-3', 'item-1');
  assert.deepEqual(moveBefore, {
    method: 'sessions.moveQueued',
    params: { sessionId: 's1', itemId: 'item-3', beforeItemId: 'item-1' },
  });

  const moveEnd = buildMoveQueuedRequest('s1', 'item-1', null);
  assert.deepEqual(moveEnd, {
    method: 'sessions.moveQueued',
    params: { sessionId: 's1', itemId: 'item-1', beforeItemId: null },
  });
  assert.equal(
    JSON.stringify(moveEnd),
    '{"method":"sessions.moveQueued","params":{"sessionId":"s1","itemId":"item-1","beforeItemId":null}}',
  );

  assert.throws(() => buildMoveQueuedParams('', 'item-1', null));
  assert.throws(() => buildMoveQueuedParams('s1', '', null));
  assert.throws(() => buildMoveQueuedParams('s1', 'item-1', ''));

  assert.deepEqual(parseMoveQueuedResult({ moved: true }), { moved: true });
  assert.deepEqual(parseMoveQueuedResult({ moved: false }), { moved: false });
  assert.deepEqual(parseMoveQueuedResult({ moved: 'true' }), { moved: false });
  assert.deepEqual(parseMoveQueuedResult(null), { moved: false });
  assert.deepEqual(parseMoveQueuedResult(undefined), { moved: false });
  assert.deepEqual(parseMoveQueuedResult([]), { moved: false });
});

test('queue reorder plans compute beforeItemId for moving earlier, later, and to end', () => {
  const ids = ['a', 'b', 'c', 'd'];

  // Move earlier (forward toward head)
  assert.deepEqual(planQueueDragMove(ids, 2, 0, WITH_FEATURE), {
    itemId: 'c', beforeItemId: 'a', fromIndex: 2, toIndex: 0,
  });
  assert.deepEqual(planQueueDragMove(ids, 3, 1, WITH_FEATURE), {
    itemId: 'd', beforeItemId: 'b', fromIndex: 3, toIndex: 1,
  });

  // Move later (backward toward tail, before another item)
  assert.deepEqual(planQueueDragMove(ids, 0, 2, WITH_FEATURE), {
    itemId: 'a', beforeItemId: 'd', fromIndex: 0, toIndex: 2,
  });
  assert.deepEqual(planQueueDragMove(ids, 1, 2, WITH_FEATURE), {
    itemId: 'b', beforeItemId: 'd', fromIndex: 1, toIndex: 2,
  });

  // Move to the very end -> beforeItemId is null
  assert.deepEqual(planQueueDragMove(ids, 0, 3, WITH_FEATURE), {
    itemId: 'a', beforeItemId: null, fromIndex: 0, toIndex: 3,
  });
  assert.deepEqual(planQueueDragMove(ids, 2, 3, WITH_FEATURE), {
    itemId: 'c', beforeItemId: null, fromIndex: 2, toIndex: 3,
  });

  // Same slot or invalid index is a no-op
  assert.equal(planQueueDragMove(ids, 1, 1, WITH_FEATURE), null);
  assert.equal(planQueueDragMove(ids, -1, 1, WITH_FEATURE), null);
  assert.equal(planQueueDragMove(ids, 4, 1, WITH_FEATURE), null);

  // Menu actions: up, down, front
  assert.deepEqual(planQueueActionMove(ids, 'c', 'up', WITH_FEATURE), {
    itemId: 'c', beforeItemId: 'b', fromIndex: 2, toIndex: 1,
  });
  assert.deepEqual(planQueueActionMove(ids, 'b', 'down', WITH_FEATURE), {
    itemId: 'b', beforeItemId: 'd', fromIndex: 1, toIndex: 2,
  });
  assert.deepEqual(planQueueActionMove(ids, 'c', 'down', WITH_FEATURE), {
    itemId: 'c', beforeItemId: null, fromIndex: 2, toIndex: 3,
  });
  assert.deepEqual(planQueueActionMove(ids, 'd', 'front', WITH_FEATURE), {
    itemId: 'd', beforeItemId: 'a', fromIndex: 3, toIndex: 0,
  });

  // Boundary no-ops
  assert.equal(planQueueActionMove(ids, 'a', 'up', WITH_FEATURE), null);
  assert.equal(planQueueActionMove(ids, 'a', 'front', WITH_FEATURE), null);
  assert.equal(planQueueActionMove(ids, 'd', 'down', WITH_FEATURE), null);
  assert.equal(planQueueActionMove(ids, 'missing', 'up', WITH_FEATURE), null);

  // Item currently being sent cannot be moved
  assert.equal(planQueueDragMove(ids, 1, 0, WITH_FEATURE, 'b'), null);
  assert.equal(planQueueActionMove(ids, 'b', 'up', WITH_FEATURE, 'b'), null);
});

test('single-item queues and hosts without queue-reorder capability disable all reorder plans and menu items', () => {
  assert.equal(supportsQueueReorder(['bytes', 'queue-reorder']), true);
  assert.equal(supportsQueueReorder(['bytes']), false);
  assert.equal(supportsQueueReorder([]), false);
  assert.equal(supportsQueueReorder(null), false);
  assert.equal(supportsQueueReorder(undefined), false);

  // Single item: hidden even when host supports queue-reorder
  assert.equal(canReorderQueuedMessages(0, WITH_FEATURE), false);
  assert.equal(canReorderQueuedMessages(1, WITH_FEATURE), false);
  assert.equal(canReorderQueuedMessages(2, WITH_FEATURE), true);
  assert.equal(planQueueDragMove(['only'], 0, 0, WITH_FEATURE), null);
  assert.equal(planQueueActionMove(['only'], 'only', 'up', WITH_FEATURE), null);
  assert.equal(planQueueActionMove(['only'], 'only', 'down', WITH_FEATURE), null);
  assert.equal(planQueueActionMove(['only'], 'only', 'front', WITH_FEATURE), null);
  assert.deepEqual(queueRowReorderOptions(['only'], 'only', WITH_FEATURE), {
    show: false, canMoveUp: false, canMoveDown: false, canMoveToFront: false,
  });

  // Capability missing (old host): hidden even with multiple items
  const ids = ['a', 'b', 'c'];
  assert.equal(canReorderQueuedMessages(ids.length, ['bytes', 'load']), false);
  assert.equal(planQueueDragMove(ids, 2, 0, ['bytes', 'load']), null);
  assert.equal(planQueueDragMove(ids, 0, 2, []), null);
  assert.equal(planQueueActionMove(ids, 'b', 'up', ['bytes']), null);
  assert.equal(planQueueActionMove(ids, 'b', 'down', null), null);
  assert.equal(planQueueActionMove(ids, 'b', 'front', undefined), null);
  assert.deepEqual(queueRowReorderOptions(ids, 'b', ['bytes']), {
    show: false, canMoveUp: false, canMoveDown: false, canMoveToFront: false,
  });

  // With capability and 3 items: row menu options reflect position and busy state
  assert.deepEqual(queueRowReorderOptions(ids, 'a', WITH_FEATURE), {
    show: true, canMoveUp: false, canMoveDown: true, canMoveToFront: false,
  });
  assert.deepEqual(queueRowReorderOptions(ids, 'b', WITH_FEATURE), {
    show: true, canMoveUp: true, canMoveDown: true, canMoveToFront: true,
  });
  assert.deepEqual(queueRowReorderOptions(ids, 'c', WITH_FEATURE), {
    show: true, canMoveUp: true, canMoveDown: false, canMoveToFront: true,
  });
  assert.deepEqual(queueRowReorderOptions(ids, 'b', WITH_FEATURE, 'b'), {
    show: true, canMoveUp: false, canMoveDown: false, canMoveToFront: false,
  });
});

test('planQueueDragMove + applyOptimisticQueueMove matches splice semantics for every (from, to) pair', () => {
  const items = [
    { id: 'a', text: 'first' },
    { id: 'b', text: 'second' },
    { id: 'c', text: 'third' },
    { id: 'd', text: 'fourth' },
  ];
  const ids = items.map(item => item.id);

  for (let from = 0; from < items.length; from++) {
    for (let to = 0; to < items.length; to++) {
      const plan = planQueueDragMove(ids, from, to, WITH_FEATURE);
      if (from === to) {
        assert.equal(plan, null);
        continue;
      }
      assert.ok(plan !== null);
      const next = applyOptimisticQueueMove(items, plan.itemId, plan.beforeItemId);
      assert.ok(next !== null);

      const expected = ids.slice();
      const [moved] = expected.splice(from, 1);
      expected.splice(to, 0, moved);
      assert.deepEqual(next.map(item => item.id), expected, `drag ${from} -> ${to}`);
    }
  }

  // Invalid or no-op optimistic moves return null
  assert.equal(applyOptimisticQueueMove(items, 'a', 'a'), null);
  assert.equal(applyOptimisticQueueMove(items, 'a', 'b'), null);
  assert.equal(applyOptimisticQueueMove(items, 'd', null), null);
  assert.equal(applyOptimisticQueueMove(items, 'missing', 'a'), null);
  assert.equal(applyOptimisticQueueMove(items, 'a', 'missing'), null);
  assert.equal(applyOptimisticQueueMove([{ id: 'only' }], 'only', null), null);
});

test('HostLink exposes queueReorderSupported strictly from welcome features', async (t) => {
  const supported = await connectWithFeatures(t, ['bytes', QUEUE_REORDER_FEATURE]);
  assert.equal(supported.queueReorderSupported, true);
  assert.ok(supported.welcomeFeatures.includes('queue-reorder'));

  const legacy = await connectWithFeatures(t, ['bytes', 'load']);
  assert.equal(legacy.queueReorderSupported, false);
  assert.ok(!legacy.welcomeFeatures.includes('queue-reorder'));
});

test('optimistic queue order clears on host change or session switch and never resurrects when prior order returns', () => {
  const items = [
    { id: 'q1', text: 'First' },
    { id: 'q2', text: 'Second' },
    { id: 'q3', text: 'Third' },
  ];
  let optimistic = createOptimisticQueueOrder('s1', 1, ['q1', 'q2', 'q3'], ['q3', 'q1', 'q2']);

  // While move is in flight, an unrelated streaming update with unchanged serverIds keeps optimistic order.
  optimistic = reconcileOptimisticQueueOrder(optimistic, 's1', ['q1', 'q2', 'q3']);
  assert.ok(optimistic !== null);
  assert.deepEqual(resolveDisplayedQueue(items, optimistic).map(i => i.id), ['q3', 'q1', 'q2']);

  // Host pushes the new authoritative order -> optimistic state is cleared immediately.
  optimistic = reconcileOptimisticQueueOrder(optimistic, 's1', ['q3', 'q1', 'q2']);
  assert.equal(optimistic, null);
  optimistic = settleOptimisticQueueOrder(optimistic, 1, true, ['q3', 'q1', 'q2']);
  assert.equal(optimistic, null);

  // Later another client moves q3 back so host returns to ['q1', 'q2', 'q3'] -> old optimistic order does NOT resurrect.
  assert.deepEqual(resolveDisplayedQueue(items, optimistic).map(i => i.id), ['q1', 'q2', 'q3']);

  // Even when moved:true arrives before the host push, the very next host snapshot clears it so it cannot resurrect.
  let early = createOptimisticQueueOrder('s1', 2, ['q1', 'q2', 'q3'], ['q3', 'q1', 'q2']);
  early = settleOptimisticQueueOrder(early, 2, true, ['q1', 'q2', 'q3']);
  assert.ok(early !== null && early.settled === true);
  early = reconcileOptimisticQueueOrder(early, 's1', ['q1', 'q2', 'q3']);
  assert.equal(early, null);

  // Switching session clears any pending optimistic order.
  const cross = createOptimisticQueueOrder('s1', 3, ['q1', 'q2', 'q3'], ['q2', 'q1', 'q3']);
  assert.equal(reconcileOptimisticQueueOrder(cross, 's2', ['q1', 'q2', 'q3']), null);

  // moved:false clears optimistic state immediately.
  const declined = createOptimisticQueueOrder('s1', 4, ['q1', 'q2', 'q3'], ['q2', 'q1', 'q3']);
  assert.equal(settleOptimisticQueueOrder(declined, 4, false, ['q1', 'q2', 'q3']), null);
});

test('mid-drag reconciliation cancels when dragged item disappears and recomputes drop slot when siblings change', () => {
  // 1) Dragged item sent or unqueued mid-drag -> ends immediately and ignores stale drop commit.
  let drag1 = beginQueueDrag(['q1', 'q2', 'q3'], 0, WITH_FEATURE);
  assert.ok(drag1 !== null);
  drag1 = updateQueueDragTarget(drag1, ['q1', 'q2', 'q3'], 2, WITH_FEATURE);
  assert.equal(drag1.cancelled, false);
  assert.equal(drag1.beforeItemId, null);
  drag1 = reconcileQueueDrag(drag1, ['q2', 'q3'], WITH_FEATURE);
  assert.equal(drag1.cancelled, true);
  // Stale drop indices (0 -> 1) must NOT move q2 after q1 vanished.
  assert.equal(commitQueueDrag(drag1, ['q2', 'q3'], 0, 1, WITH_FEATURE), null);

  // 2) Dragged item starts sending (busyItemId) or queue drops to 1 item -> cancels immediately.
  const dragBusy = beginQueueDrag(['q1', 'q2', 'q3'], 1, WITH_FEATURE);
  assert.equal(reconcileQueueDrag(dragBusy, ['q1', 'q2', 'q3'], WITH_FEATURE, 'q2').cancelled, true);
  assert.equal(reconcileQueueDrag(dragBusy, ['q2'], WITH_FEATURE).cancelled, true);

  // 3) Sibling reordered mid-drag while pointer stays stationary:
  //    [q1, q2, q3, q4], drag q1 after q2 (initially beforeItemId: 'q3').
  //    Another client moves q3 to the end -> [q1, q2, q4, q3].
  //    Releasing must recompute beforeItemId: 'q4' (right after q2), NOT stale 'q3'.
  let dragSiblingMove = beginQueueDrag(['q1', 'q2', 'q3', 'q4'], 0, WITH_FEATURE);
  dragSiblingMove = updateQueueDragTarget(dragSiblingMove, ['q1', 'q2', 'q3', 'q4'], 1, WITH_FEATURE);
  assert.equal(dragSiblingMove.beforeItemId, 'q3');
  dragSiblingMove = reconcileQueueDrag(dragSiblingMove, ['q1', 'q2', 'q4', 'q3'], WITH_FEATURE);
  assert.equal(dragSiblingMove.cancelled, false);
  assert.equal(dragSiblingMove.beforeItemId, 'q4');
  assert.deepEqual(
    commitQueueDrag(dragSiblingMove, ['q1', 'q2', 'q4', 'q3'], 0, 1, WITH_FEATURE),
    { itemId: 'q1', beforeItemId: 'q4', fromIndex: 0, toIndex: 1 },
  );

  // 4) Head sibling sent mid-drag while dragging q4 before q2:
  //    [q1, q2, q3, q4] -> [q2, q3, q4]. Live fromIndex shifts 3 -> 2, targetIndex shifts 1 -> 0.
  let dragHeadPop = beginQueueDrag(['q1', 'q2', 'q3', 'q4'], 3, WITH_FEATURE);
  dragHeadPop = updateQueueDragTarget(dragHeadPop, ['q1', 'q2', 'q3', 'q4'], 1, WITH_FEATURE);
  assert.equal(dragHeadPop.beforeItemId, 'q2');
  dragHeadPop = reconcileQueueDrag(dragHeadPop, ['q2', 'q3', 'q4'], WITH_FEATURE);
  assert.equal(dragHeadPop.cancelled, false);
  assert.equal(dragHeadPop.currentIndex, 2);
  assert.equal(dragHeadPop.targetIndex, 0);
  assert.deepEqual(
    commitQueueDrag(dragHeadPop, ['q2', 'q3', 'q4'], 3, 1, WITH_FEATURE),
    { itemId: 'q4', beforeItemId: 'q2', fromIndex: 2, toIndex: 0 },
  );

  // 5) Sibling removed mid-drag turning target into a no-op:
  //    [q1, q2, q3], drag q1 after q2 (before q3), then q2 is removed -> [q1, q3], q1 is already before q3 -> null.
  let dragNoop = beginQueueDrag(['q1', 'q2', 'q3'], 0, WITH_FEATURE);
  dragNoop = updateQueueDragTarget(dragNoop, ['q1', 'q2', 'q3'], 1, WITH_FEATURE);
  dragNoop = reconcileQueueDrag(dragNoop, ['q1', 'q3'], WITH_FEATURE);
  assert.equal(dragNoop.cancelled, false);
  assert.equal(commitQueueDrag(dragNoop, ['q1', 'q3'], 0, 1, WITH_FEATURE), null);

  // 6) Final pre-submit re-validation catches an item vanishing right at release before reconcile ran.
  const dragLatePop = updateQueueDragTarget(
    beginQueueDrag(['q1', 'q2', 'q3'], 0, WITH_FEATURE),
    ['q1', 'q2', 'q3'],
    2,
    WITH_FEATURE,
  );
  assert.equal(commitQueueDrag(dragLatePop, ['q2', 'q3'], 0, 1, WITH_FEATURE), null);

  // 7) Rejected/null drag state must NEVER fall back to moving an unrelated sibling.
  assert.equal(commitQueueDrag(null, ['q2', 'q3'], 0, 1, WITH_FEATURE), null);

  // 8) Sibling pops right before drop without an intervening reconcileQueueDrag:
  //    [q1, q2, q3, q4], drag q4 (3) over index 1 (q2), then q1 pops -> [q2, q3, q4] with stale drop (3, 1).
  //    Must land q4 before q2 (not before q3).
  let dragPrePopBefore = beginQueueDrag(['q1', 'q2', 'q3', 'q4'], 3, WITH_FEATURE);
  dragPrePopBefore = updateQueueDragTarget(dragPrePopBefore, ['q1', 'q2', 'q3', 'q4'], 1, WITH_FEATURE);
  assert.deepEqual(
    commitQueueDrag(dragPrePopBefore, ['q2', 'q3', 'q4'], 3, 1, WITH_FEATURE),
    { itemId: 'q4', beforeItemId: 'q2', fromIndex: 2, toIndex: 0 },
  );

  // 9) Middle sibling vanishes right before drop while dragging q1 (0) over index 2 (q3, before q4):
  //    [q1, q2, q3, q4] -> [q1, q3, q4] with stale drop (0, 2). Must land q1 before q4 (not null).
  let dragPrePopAfter = beginQueueDrag(['q1', 'q2', 'q3', 'q4'], 0, WITH_FEATURE);
  dragPrePopAfter = updateQueueDragTarget(dragPrePopAfter, ['q1', 'q2', 'q3', 'q4'], 2, WITH_FEATURE);
  assert.deepEqual(
    commitQueueDrag(dragPrePopAfter, ['q1', 'q3', 'q4'], 0, 2, WITH_FEATURE),
    { itemId: 'q1', beforeItemId: 'q4', fromIndex: 0, toIndex: 1 },
  );

  // 10) Even without an intermediate onMoveThrough event, snapshotIds resolves the intended slot on late sibling pop.
  const dragNoMoveThrough = beginQueueDrag(['q1', 'q2', 'q3', 'q4'], 0, WITH_FEATURE);
  assert.deepEqual(
    commitQueueDrag(dragNoMoveThrough, ['q1', 'q3', 'q4'], 0, 2, WITH_FEATURE),
    { itemId: 'q1', beforeItemId: 'q4', fromIndex: 0, toIndex: 1 },
  );
});

test('chained optimistic queue orders advance through intermediate host pushes without snap-back and clear on failure', () => {
  const step1 = createOptimisticQueueOrder('s1', 1, ['q1', 'q2', 'q3'], ['q3', 'q1', 'q2']);
  const chained = chainOptimisticQueueOrder(step1, 's1', 2, ['q1', 'q2', 'q3'], ['q2', 'q3', 'q1']);
  assert.deepEqual(chained.intermediateIds, [['q3', 'q1', 'q2']]);

  // Move 1 push arrives while Move 2 is still pending -> advances baseIds and keeps [q2, q3, q1] displayed.
  const advanced = reconcileOptimisticQueueOrder(chained, 's1', ['q3', 'q1', 'q2']);
  assert.ok(advanced !== null);
  assert.deepEqual(advanced.baseIds, ['q3', 'q1', 'q2']);
  assert.deepEqual(advanced.intermediateIds, []);
  const afterMove1Items = [{ id: 'q3' }, { id: 'q1' }, { id: 'q2' }];
  assert.deepEqual(resolveDisplayedQueue(afterMove1Items, advanced).map(i => i.id), ['q2', 'q3', 'q1']);

  // Settling Move 1 (token 1) as moved:true keeps Move 2 (token 2) alive; settling token 1 as moved:false clears all.
  assert.ok(settleOptimisticQueueOrder(advanced, 1, true, ['q3', 'q1', 'q2']) !== null);
  assert.equal(settleOptimisticQueueOrder(chained, 1, false, ['q1', 'q2', 'q3']), null);

  // Unexpected host divergence clears the chain immediately.
  assert.equal(reconcileOptimisticQueueOrder(chained, 's1', ['q2', 'q3']), null);
});

test('sending-item partition, row draggability, target clamping, and swipe-vs-drag guards behave consistently', () => {
  const items = [{ id: 'q1' }, { id: 'q2' }, { id: 'q3' }, { id: 'q4' }];
  const ids = items.map(i => i.id);

  // No sending item -> whole list in prefix, every row draggable.
  const none = partitionQueueForSending(items, '');
  assert.equal(none.sendingIndex, -1);
  assert.equal(none.sending, null);
  assert.deepEqual(none.prefix.map(i => i.id), ids);
  assert.deepEqual(none.suffix, []);
  for (const id of ids) {
    assert.equal(isQueueRowDraggable(ids, id, WITH_FEATURE, ''), true);
  }

  // Head item q1 sending -> q1 excluded; suffix [q2, q3, q4] remains draggable.
  const head = partitionQueueForSending(items, 'q1');
  assert.equal(head.sendingIndex, 0);
  assert.equal(head.sending?.id, 'q1');
  assert.deepEqual(head.prefix, []);
  assert.deepEqual(head.suffix.map(i => i.id), ['q2', 'q3', 'q4']);
  assert.equal(isQueueRowDraggable(ids, 'q1', WITH_FEATURE, 'q1'), false);
  assert.equal(isQueueRowDraggable(ids, 'q2', WITH_FEATURE, 'q1'), true);

  // Middle item q2 sending in 3-item queue [q1, q2, q3] -> neither singleton side nor q2 shows drag grip.
  const three = ['q1', 'q2', 'q3'];
  assert.equal(isQueueRowDraggable(three, 'q1', WITH_FEATURE, 'q2'), false);
  assert.equal(isQueueRowDraggable(three, 'q2', WITH_FEATURE, 'q2'), false);
  assert.equal(isQueueRowDraggable(three, 'q3', WITH_FEATURE, 'q2'), false);

  // Target index clamping for List item-drag callbacks.
  assert.equal(clampQueueDragTargetIndex(-2, 3), 0);
  assert.equal(clampQueueDragTargetIndex(1, 3), 1);
  assert.equal(clampQueueDragTargetIndex(5, 3), 2);
  assert.equal(clampQueueDragTargetIndex(0, 1), -1);

  // Swipe-vs-drag gesture arbitration.
  assert.equal(isHorizontalLeftSwipe(-48, 4), true);
  assert.equal(isHorizontalLeftSwipe(-44, 0), false);
  assert.equal(isHorizontalLeftSwipe(-60, 50), false);
  assert.equal(shouldCancelLeftSwipe(15, 0), true);
  assert.equal(shouldCancelLeftSwipe(-30, 30), true);
  assert.equal(shouldCancelLeftSwipe(-30, 6), false);
});
