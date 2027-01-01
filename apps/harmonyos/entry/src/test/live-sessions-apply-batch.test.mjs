import assert from 'node:assert/strict';
import test from 'node:test';
import { LiveSessions } from '../main/ets/state/LiveSessions.ts';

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

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

// Verbatim oracle of the previous forward findIndex applyBatch logic.
function legacyAppendOutput(entry, delta) {
  if (entry.kind !== 'tool') throw new Error('Output patch requires a tool entry');
  const content = Array.isArray(entry.content) ? entry.content.slice() : [];
  let previous = '';
  const last = content.length > 0 && typeof content[content.length - 1] === 'object' ? content[content.length - 1] : undefined;
  if (last && last.type === 'markdown' && typeof last.markdown === 'string') {
    previous = last.markdown;
    const fence = previous.match(/^(`{3,})\n([\s\S]*)\n\1$/);
    if (fence !== null) previous = fence[2];
    if (last.trailingNewline === true) previous += '\n';
    content.pop();
  }
  let output = previous + delta;
  if (output.length > 65536) output = '…\n' + output.slice(-65536);
  let maxTicks = 2;
  for (const line of output.split('\n')) {
    const prefix = /^`+/.exec(line);
    if (prefix !== null) maxTicks = Math.max(maxTicks, prefix[0].length);
  }
  const ticks = '`'.repeat(maxTicks + 1);
  const markdown = ticks + '\n' + output.replace(/\n$/, '') + '\n' + ticks;
  content.push({ type: 'markdown', markdown, trailingNewline: output.endsWith('\n') });
  return { ...entry, content };
}

function legacyApplyBatch(current, batch) {
  const seq = batch.seq;
  if (seq <= current.seq) return current;
  const first = batch.from ?? seq;
  if (first !== current.seq + 1 || first > seq) throw new Error('Session patch sequence gap');
  let session = current.session;
  let entries = current.entries.slice();
  let older = current.older;
  let plan = current.plan;
  for (const patch of batch.patches ?? []) {
    if (patch.op === 'session.update') {
      session = { ...session, ...patch.changes };
    } else if (patch.op === 'thread.reset') {
      entries = [];
      older = undefined;
      plan = undefined;
    } else if (patch.op === 'entry.add') {
      const entry = patch.entry;
      const id = entry.id;
      const index = entries.findIndex((candidate) => candidate.id === id);
      if (index < 0) entries.push(entry);
      else entries[index] = entry;
    } else {
      const id = patch.id;
      const index = entries.findIndex((entry) => entry.id === id);
      if (patch.op === 'thread.truncate') {
        if (index < 0) throw new Error('Truncation entry is outside the loaded thread');
        entries = entries.slice(0, index);
      } else if (patch.op === 'entry.appendText' || patch.op === 'entry.appendOutput' || patch.op === 'entry.update') {
        if (index < 0) {
          if (older !== undefined) continue;
          throw new Error('Patch references an unknown entry');
        }
        const entry = entries[index];
        if (patch.op === 'entry.update') {
          entries[index] = { ...entry, ...patch.changes };
        } else {
          if (typeof patch.text !== 'string') throw new Error('Missing patch text');
          if (patch.op === 'entry.appendOutput') entries[index] = legacyAppendOutput(entry, patch.text);
          else if (entry.kind === 'compaction') entries[index] = { ...entry, summary: (entry.summary ?? '') + patch.text };
          else if (entry.kind === 'agent' || entry.kind === 'thought') entries[index] = { ...entry, markdown: (entry.markdown ?? '') + patch.text };
          else throw new Error('Text patch requires a text entry');
        }
      } else throw new Error('Unsupported session patch');
    }
  }
  if (session.id !== current.session.id) throw new Error('Session identity changed in a patch');
  return { session, entries, seq, older, plan };
}

test('reverse-scan applyBatch matches legacy forward findIndex across 500 seeded random sequences', () => {
  const rng = mulberry32(0x5eed0002);

  for (let trial = 0; trial < 500; trial++) {
    const live = new LiveSessions('h1', 'Mac');
    const oracleLive = new LiveSessions('h1', 'Mac');
    const baseSession = {
      id: 's1', agentId: 'claude-code', projectPath: '/workspace/p',
      status: 'running', phase: 'running', title: 'S1',
      createdAt: 1700000000000, updatedAt: 1700000001000, origin: 'user',
    };
    const initialEntries = [
      { id: 'e-1', kind: 'user', createdAt: 1700000001000, text: 'hello' },
      { id: 'e-2', kind: 'agent', createdAt: 1700000001100, markdown: 'reply ', streaming: true },
      { id: 'e-3', kind: 'thought', createdAt: 1700000001200, markdown: 'think ' },
      { id: 'e-4', kind: 'tool', createdAt: 1700000001300, title: 'bash', toolKind: 'execute', status: 'in_progress', content: [] },
      { id: 'e-5', kind: 'compaction', createdAt: 1700000001400, summary: 'sum ' },
    ];
    const older = rng() < 0.35 ? 3 : undefined;
    const [, openReq] = live.openSession('s1');
    live.receive({
      type: 'response', id: openReq.id, ok: true,
      result: { session: clone(baseSession), entries: clone(initialEntries), seq: 1, older },
    });
    const [, oracleOpenReq] = oracleLive.openSession('s1');
    oracleLive.receive({
      type: 'response', id: oracleOpenReq.id, ok: true,
      result: { session: clone(baseSession), entries: clone(initialEntries), seq: 1, older },
    });

    let oracleWire = { session: clone(baseSession), entries: clone(initialEntries), seq: 1, older, plan: undefined };
    let seq = 1;
    let nextId = 6;
    const steps = 12 + Math.floor(rng() * 8);

    for (let step = 0; step < steps; step++) {
      const patches = [];
      const count = 1 + Math.floor(rng() * 3);
      for (let p = 0; p < count; p++) {
        const ids = oracleWire.entries.map((e) => e.id);
        const textEntries = oracleWire.entries.filter((e) => e.kind === 'agent' || e.kind === 'thought' || e.kind === 'compaction');
        const toolEntries = oracleWire.entries.filter((e) => e.kind === 'tool');
        const roll = rng();

        if (roll < 0.28 && textEntries.length > 0) {
          // Bias toward tail, also hit first and middle entries
          const target = rng() < 0.65 ? textEntries[textEntries.length - 1] : pick(rng, textEntries);
          patches.push({ op: 'entry.appendText', id: target.id, text: `t${step}_${p} ` });
        } else if (roll < 0.44 && toolEntries.length > 0) {
          const target = rng() < 0.65 ? toolEntries[toolEntries.length - 1] : pick(rng, toolEntries);
          patches.push({ op: 'entry.appendOutput', id: target.id, text: `line ${step}_${p}\n` });
        } else if (roll < 0.62) {
          const reuse = ids.length > 0 && rng() < 0.25;
          const id = reuse ? pick(rng, ids) : `e-${nextId++}`;
          const kind = pick(rng, ['agent', 'thought', 'tool', 'user', 'compaction']);
          const entry = kind === 'tool'
            ? { id, kind: 'tool', createdAt: 1700000002000 + step, title: 'cmd', toolKind: 'execute', status: 'in_progress', content: [] }
            : kind === 'user'
              ? { id, kind: 'user', createdAt: 1700000002000 + step, text: `u${step}` }
              : kind === 'compaction'
                ? { id, kind: 'compaction', createdAt: 1700000002000 + step, summary: `s${step}` }
                : { id, kind, createdAt: 1700000002000 + step, markdown: `m${step} `, streaming: kind === 'agent' };
          patches.push({ op: 'entry.add', entry });
        } else if (roll < 0.76 && ids.length > 0) {
          const target = pick(rng, oracleWire.entries);
          patches.push({
            op: 'entry.update',
            id: target.id,
            changes: target.kind === 'tool' ? { status: 'completed', title: `done-${step}` } : { streaming: false },
          });
        } else if (roll < 0.84 && ids.length > 1) {
          const cutIdx = Math.floor(rng() * ids.length);
          patches.push({ op: 'thread.truncate', id: ids[cutIdx] });
        } else if (roll < 0.90 && oracleWire.older !== undefined) {
          // Unknown entry ignored when older !== undefined
          patches.push({ op: 'entry.appendText', id: 'missing-in-older-page', text: 'skip' });
        } else if (roll < 0.95) {
          patches.push({ op: 'session.update', changes: { updatedAt: 1700000010000 + step } });
        } else {
          patches.push({ op: 'thread.reset' });
        }
        // Apply immediately to oracleWire copy so subsequent patches in the same batch see valid ids
        oracleWire = legacyApplyBatch(oracleWire, { sessionId: 's1', from: seq + 1, seq: seq + 1, patches: [clone(patches[patches.length - 1])] });
        seq++;
      }

      // Send as a single batch covering the accumulated seqs
      const batch = {
        sessionId: 's1',
        from: seq - count + 1,
        seq,
        patches,
      };
      const upd = live.receive({ type: 'event', event: { type: 'session.patches', batch: clone(batch) } });
      const oracleThread = oracleLive.mapThread(oracleWire);
      assert.deepStrictEqual(upd.thread, oracleThread, `trial ${trial} step ${step}: thread mismatch`);
    }
  }
});
