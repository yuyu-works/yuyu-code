import assert from 'node:assert/strict';
import test from 'node:test';
import { ConversationRows } from '../main/ets/model/Conversation.ts';
import { botOpeningPrompt } from '../main/ets/model/BotPrompt.ts';
import { parseMarkdown, splitReply } from '../main/ets/model/Markdown.ts';
import { ReplyCard } from '../main/ets/model/ReplyCard.ts';
import { kettuEventOf, stepCheckDataOf } from '../main/ets/model/OpenRequests.ts';
import { stripBotContextPreamble } from '../main/ets/model/SessionSanitizer.ts';
import {
  FILE_ACCESS_TOOL, isKettuDividerEvent, isKettuInlineEvent, normalizeKettuToolName,
} from '../main/ets/model/ThreadRequestModels.ts';
import { allowsTurnClosingItems, collectTurnFileChanges } from '../main/ets/model/TurnSettlement.ts';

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

// ---- Verbatim copy of legacy ConversationRows (pre-turn-cache) used as oracle ----
function legacyGroupable(entry) {
  if (entry.kind === 'tool') {
    if (entry.workflowSuggestionId !== undefined) return false;
    if (stepCheckDataOf(entry) !== undefined) return false;
    return true;
  }
  if (entry.kind === 'thought') return true;
  if (entry.kind === 'memory') {
    const status = entry.memoryWrite?.status;
    return status === 'written' || status === 'undone';
  }
  return false;
}

function legacyIsNormalTurnEnd(stopReason) {
  return stopReason === undefined || stopReason === '' || stopReason === 'end_turn' || stopReason === 'completed';
}

function legacyStartsTurn(entry) {
  if (entry.kind === 'user') {
    const ev = kettuEventOf(entry);
    if (isKettuDividerEvent(ev) || isKettuInlineEvent(ev)) return false;
  }
  return (entry.kind === 'user' || entry.kind === 'session_message') && entry.steered !== true && entry.approval !== true;
}

function legacyWithoutHandOuts(entries) {
  const kept = [];
  let receipt = false;
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i];
    if (entry.kind === 'bot_handoff' || entry.kind === 'bot_receipt') {
      receipt = true;
    } else if (entry.kind === 'turn_end' || legacyStartsTurn(entry)) {
      receipt = false;
    } else if (entry.kind === 'tool' && entry.tool !== undefined) {
      const name = normalizeKettuToolName(entry.tool.name);
      const status = entry.tool.status;
      if ((name === 'handoff_to_bot' || name === 'start_session') &&
        (status === 'pending' || status === 'running' || (receipt && status === 'done'))) continue;
    }
    kept.push(entry);
  }
  return kept.length === entries.length ? entries : kept.reverse();
}

class LegacyConversationRows {
  constructor() {
    this.replies = new Map();
    this.previous = new Map();
    this.revision = 0;
  }

  splitTurns(entries) {
    if (entries.length === 0) return [];
    const turns = [];
    let current = [];
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      if (i > 0 && legacyStartsTurn(entry) && current.length > 0) {
        turns.push(current);
        current = [];
      }
      current.push(entry);
    }
    if (current.length > 0) turns.push(current);
    return turns;
  }

  buildTurnRows(turnEntries, runState, replies, firstEntryId, context) {
    const allowsClosing = allowsTurnClosingItems(turnEntries, runState);
    const rows = [];
    let work;
    let accumulatedMs = 0;
    let lastReplyEntryId;
    const replyPartsForCopy = [];

    const flushWork = () => { work = undefined; };
    const removeEarlierClosingRows = () => {
      for (let i = rows.length - 1; i >= 0; i--) {
        const kind = rows[i].entries[0]?.kind;
        if (kind === 'changes') {
          rows.splice(i, 1);
        } else if (kind === 'turn_end' && legacyIsNormalTurnEnd(rows[i].entries[0]?.stopReason)) {
          accumulatedMs += rows[i].turnDurationMs ?? rows[i].entries[0]?.durationMs ?? 0;
          rows.splice(i, 1);
        }
      }
    };

    for (const entry of turnEntries) {
      if (entry.kind === 'plan') continue;
      if (entry.kind === 'user' && entry.approval === true) continue;
      if (legacyGroupable(entry)) {
        if (work === undefined) {
          work = { id: `work:${entry.id}`, work: true, entries: [] };
          rows.push(work);
        }
        work.entries.push(entry);
        continue;
      }
      flushWork();
      if (entry.kind === 'notice' && entry.backgroundEnded === true) continue;
      if (entry.kind === 'diff') continue;
      if (entry.kind === 'turn_end') {
        if (allowsClosing) {
          removeEarlierClosingRows();
          const files = collectTurnFileChanges(turnEntries);
          if (files.length > 0) {
            const changesEntry = {
              id: `changes:${entry.id}`,
              kind: 'changes',
              createdAt: entry.createdAt,
              fileChanges: files,
            };
            rows.push({ id: changesEntry.id, work: false, entries: [changesEntry], fileChanges: files });
          }
          const totalDuration = accumulatedMs + (entry.durationMs ?? 0);
          const replyMd = replyPartsForCopy.join('\n\n').trim();
          rows.push({
            id: entry.renderId ?? entry.id,
            work: false,
            entries: [entry],
            turnDurationMs: totalDuration,
            replyEntryId: lastReplyEntryId ?? entry.id,
            replyMarkdown: replyMd.length > 0 ? replyMd : undefined,
          });
          accumulatedMs = 0;
        } else if (!legacyIsNormalTurnEnd(entry.stopReason)) {
          const replyMd = replyPartsForCopy.join('\n\n').trim();
          rows.push({
            id: entry.renderId ?? entry.id,
            work: false,
            entries: [entry],
            turnDurationMs: entry.durationMs ?? 0,
            replyEntryId: lastReplyEntryId ?? entry.id,
            replyMarkdown: replyMd.length > 0 ? replyMd : undefined,
          });
        }
        continue;
      }
      if (entry.kind === 'notice' && entry.dismissed === true) continue;
      if (entry.kind === 'git') {
        const ev = entry.gitEntry?.event ?? '';
        if (ev !== 'branch' && ev !== 'commit' && ev !== 'push' && ev !== 'pull_request') continue;
      }
      if (entry.kind === 'file_access' && entry.fileAccess !== undefined) {
        if (entry.fileAccess.source === 'fallback' &&
          (entry.fileAccess.dismissed === true || entry.fileAccess.outcome !== undefined)) continue;
        if (entry.fileAccess.source === 'tool' && entry.fileAccess.outcome !== undefined) {
          const hasTool = turnEntries.some((te) =>
            te.kind === 'tool' && te.tool !== undefined &&
            (te.tool.name === FILE_ACCESS_TOOL || te.tool.name.endsWith(`_${FILE_ACCESS_TOOL}`) ||
              te.tool.name.endsWith(`:${FILE_ACCESS_TOOL}`)));
          if (hasTool) continue;
        }
      }
      const id = entry.renderId ?? entry.id;
      if (entry.kind === 'assistant' && entry.text) {
        lastReplyEntryId = entry.id;
        const plainReply = ReplyCard.plain(entry.text).trim();
        if (plainReply.length > 0) replyPartsForCopy.push(plainReply);
        const cached = this.replies.get(id);
        let reply;
        if (cached?.text === entry.text && cached.streaming === false && entry.streaming !== true) {
          reply = cached;
        } else {
          const chunks = splitReply(entry.text);
          const parts = [];
          let formulaCount = 0;
          for (let index = 0; index < chunks.length; index++) {
            const chunk = chunks[index];
            const isLastStreaming = entry.streaming === true && index === chunks.length - 1;
            const prevPart = cached?.parts[index];
            const markdown = (!isLastStreaming && prevPart?.text === chunk && prevPart.streaming === false)
              ? prevPart.markdown
              : parseMarkdown(chunk, { streaming: isLastStreaming, formulasBefore: formulaCount });
            for (let b = 0; b < markdown.length; b++) {
              if (markdown[b].equationNumber !== undefined) {
                formulaCount = Math.max(formulaCount, markdown[b].equationNumber ?? 0);
              }
            }
            parts.push({ text: chunk, streaming: isLastStreaming, markdown });
          }
          reply = { text: entry.text, streaming: entry.streaming === true, parts };
        }
        replies.set(id, reply);
        for (let index = 0; index < reply.parts.length; index++) {
          const rowId = index === 0 ? id : `${id}#${index + 1}`;
          const old = this.previous.get(rowId);
          const markdown = reply.parts[index].markdown;
          rows.push(old?.entries[0] === entry && old.markdown === markdown ? old :
            { id: rowId, work: false, entries: [entry], markdown });
        }
      } else {
        if (entry.kind === 'compaction' && rows[rows.length - 1]?.entries[0].kind === 'compaction') rows.pop();
        let markdown;
        let botPromptTitle;
        let botPromptText;
        if (entry.kind === 'user' || entry.kind === 'session_message') {
          const opening = botOpeningPrompt(entry, firstEntryId, context?.origin, context?.bot);
          if (opening !== null) {
            botPromptTitle = opening.title ?? undefined;
            botPromptText = opening.text;
          }
          const prior = this.previous.get(id);
          const sameOpening = prior !== undefined &&
            prior.entries[0] === entry &&
            prior.botPromptTitle === botPromptTitle &&
            prior.botPromptText === botPromptText;
          markdown = sameOpening
            ? prior.markdown
            : parseMarkdown(opening !== null ? opening.text : stripBotContextPreamble(entry.text ?? ''), {
              allowReplyCards: entry.kind === 'user' ? 'gallery' : true,
            });
        }
        rows.push({ id, work: false, entries: [entry], markdown, botPromptTitle, botPromptText });
      }
    }
    return rows;
  }

  build(entries, lastTurnRunState = 'idle', context) {
    const rows = [];
    const replies = new Map();
    const firstEntryId = context !== undefined && context.hasOlder !== true && entries.length > 0
      ? entries[0].id
      : undefined;
    const turns = this.splitTurns(context?.assistantChat === true ? legacyWithoutHandOuts(entries) : entries);
    for (let t = 0; t < turns.length; t++) {
      const state = t === turns.length - 1 ? lastTurnRunState : 'idle';
      const turnRows = this.buildTurnRows(turns[t], state, replies, firstEntryId, context);
      for (let r = 0; r < turnRows.length; r++) rows.push(turnRows[r]);
    }
    const previous = new Map();
    for (const row of rows) {
      const old = this.previous.get(row.id);
      previous.set(row.id, row);
      if (row === old) continue;
      if (old === undefined) {
        row.revision = ++this.revision;
        continue;
      }
      const sameChanges = (row.fileChanges === undefined && old.fileChanges === undefined) ||
        (row.fileChanges !== undefined && old.fileChanges !== undefined &&
          row.fileChanges.length === old.fileChanges.length &&
          row.fileChanges.every((fc, idx) =>
            fc.path === old.fileChanges[idx].path &&
            fc.added === old.fileChanges[idx].added &&
            fc.removed === old.fileChanges[idx].removed &&
            fc.edits.length === old.fileChanges[idx].edits.length));
      if (sameChanges && row.turnDurationMs === old.turnDurationMs &&
        row.replyEntryId === old.replyEntryId &&
        row.replyMarkdown === old.replyMarkdown &&
        row.botPromptTitle === old.botPromptTitle &&
        row.botPromptText === old.botPromptText &&
        row.entries.length === old.entries.length &&
        row.entries.every((entry, index) => entry === old.entries[index])) {
        row.revision = old.revision;
        continue;
      }
      const imageSources = row.entries[0].images ?? [];
      const oldImages = old?.entries[0].images ?? [];
      const attachments = row.entries[0].attachments ?? [];
      const oldAttachments = old?.entries[0].attachments ?? [];
      const sameReply = row.markdown !== undefined && row.markdown === old.markdown &&
        row.botPromptTitle === old.botPromptTitle && row.botPromptText === old.botPromptText &&
        row.entries[0].kind === old.entries[0].kind && row.entries[0].steered === old.entries[0].steered &&
        attachments.length === oldAttachments.length && attachments.every((attachment, index) =>
          attachment.id === oldAttachments[index].id && attachment.name === oldAttachments[index].name) &&
        imageSources.length === oldImages.length && imageSources.every((image, index) => image === oldImages[index]);
      row.revision = sameReply ? old.revision : ++this.revision;
    }
    this.previous = previous;
    this.replies = replies;
    return rows;
  }
}

function stripRevision(row) {
  const { revision: _rev, ...rest } = row;
  return rest;
}

function makeTurnEntries(rng, nextId, includeDiffs) {
  const out = [];
  const uId = `u-${nextId()}`;
  const isRoutinePrompt = rng() < 0.2;
  const userText = isRoutinePrompt
    ? '<kettu-bot-routine bot="Helper" handle="@helper" routine="Morning Check">\nNote: This run was triggered automatically by a scheduled Routine.\n</kettu-bot-routine>\nCheck builds now'
    : `Prompt ${uId}`;
  out.push({ id: uId, kind: 'user', createdAt: 1000, text: userText });

  const bodyCount = 1 + Math.floor(rng() * 5);
  for (let i = 0; i < bodyCount; i++) {
    const kind = pick(rng, includeDiffs
      ? ['thought', 'tool', 'assistant', 'diff', 'notice', 'compaction', 'git', 'permission']
      : ['thought', 'tool', 'assistant', 'notice', 'compaction', 'git', 'permission']);
    const id = `e-${nextId()}`;
    if (kind === 'thought') {
      out.push({ id, kind: 'thought', createdAt: 1010 + i, text: `Thinking ${id}` });
    } else if (kind === 'tool') {
      const name = pick(rng, ['read_file', 'edit_file', 'handoff_to_bot', 'start_session']);
      out.push({
        id, kind: 'tool', createdAt: 1010 + i,
        tool: { id, name, category: 'execute', status: pick(rng, ['done', 'running', 'pending']) },
      });
    } else if (kind === 'assistant') {
      const long = rng() < 0.2;
      const text = long
        ? `${'Long paragraph text. '.repeat(70)}\n\nSecond part ${id}`
        : `Reply **${id}** with \`code\``;
      out.push({ id, kind: 'assistant', createdAt: 1010 + i, text, streaming: rng() < 0.3 });
    } else if (kind === 'diff') {
      out.push({
        id, kind: 'diff', createdAt: 1010 + i,
        diffFiles: [{
          path: `src/file-${i}.ts`,
          added: 1, removed: 1,
          lines: [
            { kind: 'context', text: 'const a = 1;' },
            { kind: 'remove', text: 'const b = 2;' },
            { kind: 'add', text: 'const b = 3;' },
          ],
        }],
      });
    } else if (kind === 'notice') {
      out.push({
        id, kind: 'notice', createdAt: 1010 + i,
        text: `Notice ${id}`,
        dismissed: rng() < 0.25,
        backgroundEnded: rng() < 0.25,
      });
    } else if (kind === 'compaction') {
      out.push({ id, kind: 'compaction', createdAt: 1010 + i, text: `Compacted ${id}` });
    } else if (kind === 'git') {
      out.push({ id, kind: 'git', createdAt: 1010 + i, gitEntry: { event: pick(rng, ['commit', 'branch', 'other']) } });
    } else {
      out.push({ id, kind: 'permission', createdAt: 1010 + i, permission: { options: [] } });
    }
  }
  if (rng() < 0.7) {
    out.push({
      id: `te-${nextId()}`,
      kind: 'turn_end',
      createdAt: 2000,
      durationMs: 1200,
      stopReason: pick(rng, ['end_turn', 'completed', 'cancelled']),
    });
  }
  return out;
}

function randomContext(rng) {
  if (rng() < 0.2) return undefined;
  const hasBot = rng() < 0.6;
  return {
    origin: pick(rng, ['user', 'routine', 'bot_work', 'bot_main', undefined]),
    bot: hasBot ? {
      botId: pick(rng, ['b1', 'b2']),
      botName: pick(rng, ['Bot A', 'Bot B', undefined]),
      botHandle: pick(rng, ['botA', 'botB', undefined]),
      sourceKind: pick(rng, ['routine', 'webhook', undefined]),
    } : undefined,
    hasOlder: rng() < 0.3,
    assistantChat: rng() < 0.3,
  };
}

function runRandomTrials({ seed, trials, includeDiffs }) {
  const rng = mulberry32(seed);
  let reusedRowChecks = 0;

  for (let trial = 0; trial < trials; trial++) {
    let seq = 0;
    const nextId = () => ++seq;
    const fresh = new ConversationRows();
    const legacy = new LegacyConversationRows();

    let entries = [];
    const initialTurns = 2 + Math.floor(rng() * 4);
    for (let t = 0; t < initialTurns; t++) {
      entries = entries.concat(makeTurnEntries(rng, nextId, includeDiffs));
    }

    let prevFresh = new Map();
    let prevLegacy = new Map();
    let context = randomContext(rng);
    let runState = pick(rng, ['idle', 'running', 'waitingBackground']);

    const steps = 10 + Math.floor(rng() * 6);
    for (let step = 0; step < steps; step++) {
      if (step > 0) {
        const roll = rng();
        if (roll < 0.32 && entries.length > 0) {
          // Stream text delta on tail assistant entry (or add one)
          const last = entries[entries.length - 1];
          if (last.kind === 'assistant') {
            entries = entries.slice(0, -1).concat([{ ...last, text: (last.text ?? '') + ` +d${step}`, streaming: rng() < 0.7 }]);
          } else {
            entries = entries.concat([{ id: `a-${nextId()}`, kind: 'assistant', createdAt: 3000 + step, text: `stream ${step}`, streaming: true }]);
          }
        } else if (roll < 0.48) {
          // Append a new turn
          entries = entries.concat(makeTurnEntries(rng, nextId, includeDiffs));
        } else if (roll < 0.60 && entries.length > 1) {
          // Replace one entry in place (middle or tail turn)
          const idx = Math.floor(rng() * entries.length);
          const target = entries[idx];
          const copy = entries.slice();
          if (target.kind === 'assistant') {
            copy[idx] = { ...target, text: `${target.text ?? ''} edited-${step}`, streaming: false };
          } else if (target.kind === 'user') {
            copy[idx] = { ...target, images: rng() < 0.5 ? [`img-${step}`] : target.images };
          } else if (target.kind === 'tool') {
            copy[idx] = { ...target, tool: { ...target.tool, status: 'done' } };
          } else {
            copy[idx] = { ...target };
          }
          entries = copy;
        } else if (roll < 0.70) {
          // Change runState
          runState = pick(rng, ['idle', 'running', 'waitingBackground']);
        } else if (roll < 0.80) {
          // Change context (origin, bot fields, hasOlder, assistantChat)
          context = randomContext(rng);
        } else if (roll < 0.88) {
          // Prepend an older turn (history page loaded)
          const older = makeTurnEntries(rng, nextId, includeDiffs);
          entries = older.concat(entries);
          if (context !== undefined) context = { ...context, hasOlder: false };
        } else if (roll < 0.94 && entries.length > 2) {
          // Truncate tail
          const keep = 1 + Math.floor(rng() * (entries.length - 1));
          entries = entries.slice(0, keep);
        } else {
          // Reset / clear
          entries = rng() < 0.4 ? [] : makeTurnEntries(rng, nextId, includeDiffs);
        }
      }

      const freshRows = fresh.build(entries, runState, context);
      const legacyRows = legacy.build(entries, runState, context);

      assert.equal(freshRows.length, legacyRows.length, `trial ${trial} step ${step}: row count mismatch`);
      for (let i = 0; i < freshRows.length; i++) {
        const fRow = freshRows[i];
        const lRow = legacyRows[i];
        assert.equal(fRow.id, lRow.id, `trial ${trial} step ${step} row ${i}: id mismatch`);
        assert.deepStrictEqual(
          stripRevision(fRow),
          stripRevision(lRow),
          `trial ${trial} step ${step} row ${i} (${fRow.id}): content mismatch`,
        );

        const prevF = prevFresh.get(fRow.id);
        const prevL = prevLegacy.get(lRow.id);
        if (prevF === undefined || prevL === undefined) {
          assert.equal(prevF === undefined, prevL === undefined);
          assert.ok(typeof fRow.revision === 'number' && fRow.revision > 0);
        } else {
          const fChanged = fRow.revision !== prevF.revision;
          const lChanged = lRow.revision !== prevL.revision;
          if (fRow.entries[0]?.kind === 'changes' && fRow === prevF) {
            // Reused untouched turn keeps its existing synthetic changes row object & stable revision
            // (legacy code recreated a synthetic changesEntry each build and bumped revision spuriously).
            assert.equal(fChanged, false);
            reusedRowChecks++;
          } else {
            assert.equal(
              fChanged,
              lChanged,
              `trial ${trial} step ${step} row ${i} (${fRow.id}, kind=${fRow.entries[0]?.kind}): revision-changed mismatch (fresh=${fChanged}, legacy=${lChanged})`,
            );
            if (fRow === prevF) reusedRowChecks++;
          }
        }
      }

      prevFresh = new Map(freshRows.map((r) => [r.id, r]));
      prevLegacy = new Map(legacyRows.map((r) => [r.id, r]));
    }
  }

  assert.ok(reusedRowChecks > 1000, `expected cached turns to be reused, got ${reusedRowChecks}`);
}

test('ConversationRows turn caching matches legacy build across 500 seeded random sequences (all non-changes rows exact revision parity)', () => {
  runRandomTrials({ seed: 0x5eed0003, trials: 500, includeDiffs: false });
});

test('ConversationRows turn caching matches legacy content and stabilizes unchanged changes rows across 500 seeded sequences with diffs', () => {
  runRandomTrials({ seed: 0x5eed0033, trials: 500, includeDiffs: true });
});

test('ConversationRows carries cached ParsedReply across reused turns so a later edit in that turn reuses unchanged reply chunks', () => {
  const rows = new ConversationRows();
  const longText = 'First stable paragraph. '.repeat(120) + '\n\nTail paragraph.';
  const u1 = { id: 'u1', kind: 'user', createdAt: 1, text: 'Turn 1' };
  const a1 = { id: 'a1', kind: 'assistant', createdAt: 2, text: longText, streaming: false };
  const u2 = { id: 'u2', kind: 'user', createdAt: 3, text: 'Turn 2' };
  const a2 = { id: 'a2', kind: 'assistant', createdAt: 4, text: 'Streaming ', streaming: true };

  const r1 = rows.build([u1, a1, u2, a2], 'running');
  assert.deepEqual(r1.map((r) => r.id), ['u1', 'a1', 'a1#2', 'u2', 'a2']);
  // Second build: Turn 1 is completely untouched -> reused verbatim, replies cache carried over.
  const a2Next = { ...a2, text: 'Streaming more' };
  const r2 = rows.build([u1, a1, u2, a2Next], 'running');
  assert.equal(r2[0], r1[0]);
  assert.equal(r2[1], r1[1]);
  assert.equal(r2[2], r1[2]);

  // Third build: Turn 1 gets a new trailing entry, forcing Turn 1 rebuild.
  // Because a1's ParsedReply was carried across build #2, a1's markdown blocks must still be reused by reference!
  const t1Note = { id: 'n1', kind: 'notice', createdAt: 2.5, text: 'Notice' };
  const r3 = rows.build([u1, a1, t1Note, u2, a2Next], 'running');
  assert.equal(r3[1].markdown, r1[1].markdown);
  assert.equal(r3[2].markdown, r1[2].markdown);
  assert.equal(r3[1].revision, r1[1].revision);
  assert.equal(r3[2].revision, r1[2].revision);
});
