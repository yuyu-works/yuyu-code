import assert from 'node:assert/strict';
import test from 'node:test';
import { LiveSessions } from '../main/ets/state/LiveSessions.ts';
import { HostSessions } from '../main/ets/state/HostSessions.ts';

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick(rng, list) {
  return list[Math.floor(rng() * list.length)];
}

/**
 * Exact copy of the previous publishThread implementation kept as an oracle.
 * It unconditionally remaps summary and rebuilds all six partitioned lists.
 */
class LegacyLiveSessions extends LiveSessions {
  publishThread(sessionId, raw, later) {
    const thread = this.mapThread(raw);
    const known = this.summaries.get(sessionId);
    const merged = { ...known, ...raw.session, ...later };
    if (later?.title === undefined && known?.title !== undefined) merged.title = known.title;
    const summary = this.mapSummary(merged);
    this.threads.set(sessionId, raw);
    this.summaries.set(sessionId, merged);
    const lists = this.partitionedLists();
    return {
      thread,
      summary,
      sessions: lists.topLevel,
      subSessions: lists.subSessions,
      archivedSessions: lists.archivedSessions,
      botSessions: lists.botSessions,
      taskSessions: lists.taskSessions,
      routineSessions: lists.routineSessions,
    };
  }
}

const LIST_KEYS = [
  'sessions',
  'subSessions',
  'archivedSessions',
  'botSessions',
  'taskSessions',
  'routineSessions',
];

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function makeWireSummary(id, overrides = {}) {
  return {
    id,
    agentId: 'claude-code',
    projectPath: '/workspace/proj',
    status: 'ready',
    phase: 'idle',
    title: `Session ${id}`,
    createdAt: 1700000000000,
    updatedAt: 1700000001000,
    origin: 'user',
    attention: 'none',
    permissionCount: 0,
    ...overrides,
  };
}

function mapToRecord(map) {
  const out = {};
  for (const key of Array.from(map.keys()).sort()) {
    out[key] = map.get(key);
  }
  return out;
}

test('publishThread fast path matches legacy publishThread across 500 seeded random sequences', () => {
  const rng = mulberry32(0x5eed0001);
  let fastPathHits = 0;
  let slowPathHits = 0;
  const opsSeen = new Set();

  for (let trial = 0; trial < 500; trial++) {
    const fresh = new LiveSessions('h1', 'Mac');
    const legacy = new LegacyLiveSessions('h1', 'Mac');
    const stateFresh = {
      summary: undefined,
      sessions: undefined,
      subSessions: undefined,
      archivedSessions: undefined,
      botSessions: undefined,
      taskSessions: undefined,
      routineSessions: undefined,
    };
    const stateLegacy = { ...stateFresh };

    const applyBoth = (msg, isPublishThreadStep = false) => {
      const uFresh = fresh.receive(clone(msg));
      const uLegacy = legacy.receive(clone(msg));
      assert.deepStrictEqual(uFresh.thread, uLegacy.thread, `trial ${trial}: thread mismatch`);
      assert.deepStrictEqual(uFresh.hydratedEntry, uLegacy.hydratedEntry, `trial ${trial}: hydratedEntry mismatch`);
      assert.deepStrictEqual(uFresh.hostNow, uLegacy.hostNow, `trial ${trial}: hostNow mismatch`);

      for (const k of LIST_KEYS) {
        if (uFresh[k] !== undefined) stateFresh[k] = uFresh[k];
        if (uLegacy[k] !== undefined) stateLegacy[k] = uLegacy[k];
      }
      if (uFresh.summary !== undefined) stateFresh.summary = uFresh.summary;
      if (uLegacy.summary !== undefined) stateLegacy.summary = uLegacy.summary;

      if (isPublishThreadStep) {
        if (uFresh.sessions === undefined) {
          fastPathHits++;
          assert.equal(uFresh.summary, undefined, `trial ${trial}: fast path must omit summary`);
          for (const k of LIST_KEYS) {
            assert.equal(uFresh[k], undefined, `trial ${trial}: fast path must omit ${k}`);
          }
          // Existing list state in fresh must match legacy's freshly rebuilt lists field-by-field.
          for (const k of LIST_KEYS) {
            assert.deepStrictEqual(stateFresh[k], uLegacy[k], `trial ${trial}: fast path stale ${k}`);
          }
          // Fresh's stored summary for this session must match legacy's summary field-by-field.
          const sid = uLegacy.thread.sessionId;
          assert.deepStrictEqual(
            fresh.allSummaries().get(sid),
            uLegacy.summary,
            `trial ${trial}: fast path summary differs from legacy`,
          );
        } else {
          slowPathHits++;
          assert.deepStrictEqual(uFresh.summary, uLegacy.summary, `trial ${trial}: slow path summary mismatch`);
          for (const k of LIST_KEYS) {
            assert.deepStrictEqual(uFresh[k], uLegacy[k], `trial ${trial}: slow path ${k} mismatch`);
          }
        }
      } else {
        assert.deepStrictEqual(uFresh.summary, uLegacy.summary, `trial ${trial}: non-thread summary mismatch`);
        for (const k of LIST_KEYS) {
          assert.deepStrictEqual(uFresh[k], uLegacy[k], `trial ${trial}: non-thread ${k} mismatch`);
        }
      }

      assert.deepStrictEqual(
        mapToRecord(fresh.allSummaries()),
        mapToRecord(legacy.allSummaries()),
        `trial ${trial}: allSummaries mismatch`,
      );
      for (const sid of ['s1', 's2', 'sub1', 'arch1', 'bot1', 'task1', 'rt1']) {
        assert.equal(
          fresh.setupFailureRevision(sid),
          legacy.setupFailureRevision(sid),
          `trial ${trial}: setupFailureRevision(${sid}) mismatch`,
        );
      }
      return { uFresh, uLegacy };
    };

    // Seed initial list with diverse session kinds (or occasionally open before list)
    const targetInInitialList = rng() < 0.85;
    const baseSummary = makeWireSummary('s1', {
      title: rng() < 0.5 ? 'Initial Title' : undefined,
      status: pick(rng, ['ready', 'running']),
      worktree: rng() < 0.2 ? { state: 'setup-failed', path: '/tmp/wt' } : undefined,
    });
    const listItems = [
      makeWireSummary('s2', { updatedAt: 1700000000500 }),
      makeWireSummary('sub1', { origin: 'subagent', parentId: 's2' }),
      makeWireSummary('arch1', { archivedAt: 1700000000100 }),
      makeWireSummary('bot1', { origin: 'bot_main' }),
      makeWireSummary('task1', { origin: 'task' }),
      makeWireSummary('rt1', { origin: 'routine' }),
    ];
    if (targetInInitialList) listItems.unshift(baseSummary);

    const listReqF = fresh.listSessions();
    const listReqL = legacy.listSessions();
    assert.equal(listReqF.id, listReqL.id);
    applyBoth({ type: 'response', id: listReqF.id, ok: true, result: listItems });

    // Open session s1, occasionally receiving an in-flight summary event (later) before open completes
    const [, openReqF] = fresh.openSession('s1');
    const [, openReqL] = legacy.openSession('s1');
    assert.equal(openReqF.id, openReqL.id);

    if (rng() < 0.25) {
      opsSeen.add('in-flight-summary');
      const inFlight = makeWireSummary('s1', {
        title: rng() < 0.6 ? `Renamed InFlight ${trial}` : baseSummary.title,
        updatedAt: 1700000005000,
        status: 'running',
        worktree: rng() < 0.3 ? { state: 'setup-failed', path: '/tmp/wt' } : undefined,
      });
      applyBoth({ type: 'event', event: { type: 'session.summary', summary: inFlight } });
    }

    let seq = 10;
    let entrySeq = 0;
    const textIds = [];
    const toolIds = [];
    const allIds = [];
    let older = rng() < 0.4 ? 5 : undefined;

    const initialEntries = [
      { id: `e-${++entrySeq}`, kind: 'user', createdAt: 1700000001000, text: 'Hello' },
      { id: `e-${++entrySeq}`, kind: 'agent', createdAt: 1700000001100, markdown: 'Start ', streaming: true },
      {
        id: `e-${++entrySeq}`, kind: 'tool', createdAt: 1700000001200,
        title: 'run_command', toolKind: 'execute', status: 'in_progress',
        content: [{ type: 'markdown', markdown: '```\nline1\n```', trailingNewline: true }],
      },
    ];
    allIds.push('e-1', 'e-2', 'e-3');
    textIds.push('e-2');
    toolIds.push('e-3');

    const openSessionPayload = makeWireSummary('s1', {
      title: rng() < 0.5 ? 'Open Title' : baseSummary.title,
      status: baseSummary.status,
      updatedAt: baseSummary.updatedAt,
      worktree: baseSummary.worktree,
    });
    applyBoth({
      type: 'response',
      id: openReqF.id,
      ok: true,
      result: {
        session: openSessionPayload,
        entries: initialEntries,
        seq,
        older,
        hostNow: 1700000010000,
      },
    }, true);

    const steps = 10 + Math.floor(rng() * 8);
    for (let step = 0; step < steps; step++) {
      const roll = rng();
      if (roll < 0.24 && textIds.length > 0) {
        // entry.appendText (most common streaming case)
        opsSeen.add('appendText');
        const targetId = rng() < 0.8 ? textIds[textIds.length - 1] : pick(rng, textIds);
        seq++;
        applyBoth({
          type: 'event',
          event: {
            type: 'session.patches',
            batch: {
              sessionId: 's1', from: seq, seq,
              patches: [{ op: 'entry.appendText', id: targetId, text: `delta-${step} ` }],
            },
          },
        }, true);
      } else if (roll < 0.36 && toolIds.length > 0) {
        // entry.appendOutput
        opsSeen.add('appendOutput');
        const targetId = rng() < 0.8 ? toolIds[toolIds.length - 1] : pick(rng, toolIds);
        seq++;
        applyBoth({
          type: 'event',
          event: {
            type: 'session.patches',
            batch: {
              sessionId: 's1', from: seq, seq,
              patches: [{ op: 'entry.appendOutput', id: targetId, text: `out-${step}\n` }],
            },
          },
        }, true);
      } else if (roll < 0.48) {
        // entry.add
        opsSeen.add('add');
        const id = `e-${++entrySeq}`;
        const kind = pick(rng, ['agent', 'thought', 'tool', 'user']);
        let entry;
        if (kind === 'tool') {
          entry = { id, kind: 'tool', createdAt: 1700000002000 + step, title: 'bash', toolKind: 'execute', status: 'in_progress', content: [] };
          toolIds.push(id);
        } else if (kind === 'user') {
          entry = { id, kind: 'user', createdAt: 1700000002000 + step, text: `prompt ${step}` };
        } else {
          entry = { id, kind, createdAt: 1700000002000 + step, markdown: `text ${step} `, streaming: kind === 'agent' };
          textIds.push(id);
        }
        allIds.push(id);
        seq++;
        applyBoth({
          type: 'event',
          event: {
            type: 'session.patches',
            batch: { sessionId: 's1', from: seq, seq, patches: [{ op: 'entry.add', entry }] },
          },
        }, true);
      } else if (roll < 0.58 && allIds.length > 0) {
        // entry.update
        opsSeen.add('update');
        const targetId = pick(rng, allIds);
        const changes = toolIds.includes(targetId)
          ? { status: pick(rng, ['in_progress', 'completed', 'failed']), title: `tool-${step}` }
          : { streaming: rng() < 0.5 };
        seq++;
        applyBoth({
          type: 'event',
          event: {
            type: 'session.patches',
            batch: { sessionId: 's1', from: seq, seq, patches: [{ op: 'entry.update', id: targetId, changes }] },
          },
        }, true);
      } else if (roll < 0.65 && allIds.length > 1) {
        // thread.truncate
        opsSeen.add('truncate');
        const cutIdx = 1 + Math.floor(rng() * (allIds.length - 1));
        const cutId = allIds[cutIdx];
        allIds.splice(cutIdx);
        for (let i = textIds.length - 1; i >= 0; i--) if (!allIds.includes(textIds[i])) textIds.splice(i, 1);
        for (let i = toolIds.length - 1; i >= 0; i--) if (!allIds.includes(toolIds[i])) toolIds.splice(i, 1);
        seq++;
        applyBoth({
          type: 'event',
          event: {
            type: 'session.patches',
            batch: { sessionId: 's1', from: seq, seq, patches: [{ op: 'thread.truncate', id: cutId }] },
          },
        }, true);
      } else if (roll < 0.70) {
        // thread.reset
        opsSeen.add('reset');
        allIds.length = 0;
        textIds.length = 0;
        toolIds.length = 0;
        older = undefined;
        const freshId = `e-${++entrySeq}`;
        allIds.push(freshId);
        textIds.push(freshId);
        seq++;
        applyBoth({
          type: 'event',
          event: {
            type: 'session.patches',
            batch: {
              sessionId: 's1', from: seq, seq,
              patches: [
                { op: 'thread.reset' },
                { op: 'entry.add', entry: { id: freshId, kind: 'agent', createdAt: 1700000003000 + step, markdown: 'reset ', streaming: true } },
              ],
            },
          },
        }, true);
      } else if (roll < 0.80) {
        // session.update inside patch (change status, updatedAt, usage, worktree, title, or same value)
        opsSeen.add('session.update');
        const variant = pick(rng, ['status', 'updatedAt', 'usage', 'worktree', 'title', 'mixed']);
        let changes;
        if (variant === 'status') changes = { status: pick(rng, ['ready', 'running', 'awaiting_permission', 'failed']) };
        else if (variant === 'updatedAt') changes = { updatedAt: 1700000010000 + step * 100 };
        else if (variant === 'usage') changes = { usage: { used: 1000 + step * 50, size: 100000 } };
        else if (variant === 'worktree') changes = { worktree: rng() < 0.5 ? { state: 'ready', path: '/tmp/wt' } : { state: 'setup-failed', path: '/tmp/wt' } };
        else if (variant === 'title') changes = { title: `Patch Title ${step}` };
        else changes = { status: 'running', attention: 'unread', updatedAt: 1700000020000 + step };
        const patches = [{ op: 'session.update', changes }];
        if (textIds.length > 0 && rng() < 0.5) {
          patches.push({ op: 'entry.appendText', id: textIds[textIds.length - 1], text: 'mix ' });
        }
        seq++;
        applyBoth({
          type: 'event',
          event: { type: 'session.patches', batch: { sessionId: 's1', from: seq, seq, patches } },
        }, true);
      } else if (roll < 0.90) {
        // session.summary event from list side (newer summary, rename, setup-failed)
        opsSeen.add('list-summary-or-rename');
        const isRename = rng() < 0.5;
        const summary = makeWireSummary('s1', {
          title: isRename ? `User Renamed ${trial}-${step}` : `List Summary ${step}`,
          status: pick(rng, ['ready', 'running']),
          updatedAt: 1700000030000 + step * 100,
          attention: pick(rng, ['none', 'unread', 'permission']),
          worktree: rng() < 0.25 ? { state: 'setup-failed', path: '/tmp/wt' } : { state: 'ready', path: '/tmp/wt' },
        });
        applyBoth({ type: 'event', event: { type: 'session.summary', summary } });
      } else if (roll < 0.95 && older !== undefined) {
        // sessions.page
        opsSeen.add('page');
        const pageReqF = fresh.page('s1', older);
        const pageReqL = legacy.page('s1', older);
        assert.equal(pageReqF.id, pageReqL.id);
        const nextOlder = older > 2 ? older - 2 : null;
        const oldId = `old-${++entrySeq}`;
        allIds.unshift(oldId);
        older = nextOlder ?? undefined;
        applyBoth({
          type: 'response',
          id: pageReqF.id,
          ok: true,
          result: {
            entries: [{ id: oldId, kind: 'user', createdAt: 1699999990000 + step, text: 'older msg' }],
            older: nextOlder,
          },
        }, true);
      } else if (toolIds.length > 0) {
        // sessions.entry hydrate
        opsSeen.add('entry-hydrate');
        const targetId = pick(rng, toolIds);
        const reqF = fresh.getSessionEntry('s1', targetId);
        const reqL = legacy.getSessionEntry('s1', targetId);
        assert.equal(reqF.id, reqL.id);
        applyBoth({
          type: 'response',
          id: reqF.id,
          ok: true,
          result: {
            id: targetId,
            kind: 'tool',
            createdAt: 1700000001200,
            title: 'run_command',
            toolKind: 'execute',
            status: 'completed',
            content: [{ type: 'markdown', markdown: `hydrated ${step}` }],
          },
        }, true);
      }
    }
  }

  assert.ok(fastPathHits > 1500, `expected many fast path hits, got ${fastPathHits}`);
  assert.ok(slowPathHits > 500, `expected many slow path hits, got ${slowPathHits}`);
  for (const op of ['add', 'appendText', 'appendOutput', 'update', 'truncate', 'reset', 'session.update', 'list-summary-or-rename', 'in-flight-summary', 'page', 'entry-hydrate']) {
    assert.ok(opsSeen.has(op), `missing operation coverage: ${op}`);
  }
});

test('HostSessions frame coalescing keeps pending summary and lists when a thread-only delta follows in the same frame', async () => {
  const published = [];
  const host = new HostSessions('h1', 'Mac', async () => {}, (update) => published.push(update));

  const listReq = host.wire.listSessions();
  const listPromise = host.call(listReq);
  host.receive({ type: 'response', id: listReq.id, ok: true, result: [makeWireSummary('s1', { status: 'ready' })] });
  await listPromise;

  const [, openReq] = host.wire.openSession('s1');
  const openPromise = host.call(openReq);
  host.receive({
    type: 'response',
    id: openReq.id,
    ok: true,
    result: {
      session: makeWireSummary('s1', { status: 'ready' }),
      entries: [{ id: 'e1', kind: 'agent', createdAt: 1700000001000, markdown: 'hi ', streaming: true }],
      seq: 1,
    },
  });
  await openPromise;
  published.length = 0;

  // Within one 16ms frame: first patch changes session status (emits lists + summary),
  // second patch only appends text (emits { thread } only).
  host.receive({
    type: 'event',
    event: {
      type: 'session.patches',
      batch: {
        sessionId: 's1', from: 2, seq: 2,
        patches: [{ op: 'session.update', changes: { status: 'running', phase: 'running' } }],
      },
    },
  });
  host.receive({
    type: 'event',
    event: {
      type: 'session.patches',
      batch: {
        sessionId: 's1', from: 3, seq: 3,
        patches: [{ op: 'entry.appendText', id: 'e1', text: 'world' }],
      },
    },
  });

  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(published.length, 1);
  assert.equal(published[0].thread.entries[0].text, 'hi world');
  assert.equal(published[0].summary?.status, 'running');
  assert.equal(published[0].sessions?.[0]?.status, 'running');

  // Next frame with only appendText emits thread-only update with no lists or summary.
  published.length = 0;
  host.receive({
    type: 'event',
    event: {
      type: 'session.patches',
      batch: {
        sessionId: 's1', from: 4, seq: 4,
        patches: [{ op: 'entry.appendText', id: 'e1', text: '!' }],
      },
    },
  });
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(published.length, 1);
  assert.equal(published[0].thread.entries[0].text, 'hi world!');
  assert.equal(published[0].summary, undefined);
  assert.equal(published[0].sessions, undefined);
  host.close();
});
