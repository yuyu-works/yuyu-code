import test from 'node:test';
import assert from 'node:assert/strict';
import {
  allowsTurnClosingItems, collectTurnFileChanges, computeCompactLineDiff,
  ConversationRows, resolveTurnRunState,
} from '../main/ets/index.ts';

test('TurnSettlement defers ChangesCard and turn_end footer while running or continuing after intermediate turn_end', () => {
  const diffTool = {
    id: 'tool1',
    kind: 'tool',
    createdAt: 2,
    tool: {
      id: 'tool1', name: 'edit', summary: 'edit app.ts', status: 'done', category: 'edit',
      diffs: [{
        path: 'src/app.ts', added: 2, removed: 1,
        lines: [
          { kind: 'context', text: 'const a = 1;' },
          { kind: 'remove', text: 'const b = 2;' },
          { kind: 'add', text: 'const b = 3;' },
          { kind: 'add', text: 'const c = 4;' },
        ],
      }],
    },
  };
  const entries = [
    { id: 'u1', kind: 'user', text: 'Fix bug', createdAt: 1 },
    diffTool,
    { id: 'a1', kind: 'assistant', text: 'Done.', createdAt: 3 },
    { id: 'te1', kind: 'turn_end', stopReason: 'end_turn', durationMs: 2500, createdAt: 4 },
  ];

  assert.equal(resolveTurnRunState('running', false), 'running');
  assert.equal(resolveTurnRunState('running', true), 'waitingBackground');
  assert.equal(resolveTurnRunState('ready', false), 'idle');

  // Actively running: defer both ChangesCard and turn_end footer.
  assert.equal(allowsTurnClosingItems(entries, 'running'), false);
  const rows = new ConversationRows();
  const runningRows = rows.build(entries, 'running');
  assert.equal(runningRows.some((r) => r.entries[0].kind === 'changes'), false);
  assert.equal(runningRows.some((r) => r.entries[0].kind === 'turn_end'), false);

  // Settled (idle): emit aggregated ChangesCard right before turn_end footer.
  assert.equal(allowsTurnClosingItems(entries, 'idle'), true);
  const idleRows = rows.build(entries, 'idle');
  const changesRow = idleRows.find((r) => r.entries[0].kind === 'changes');
  assert.ok(changesRow !== undefined);
  assert.equal(changesRow.fileChanges.length, 1);
  assert.equal(changesRow.fileChanges[0].path, 'src/app.ts');
  assert.equal(changesRow.fileChanges[0].added, 2);
  assert.equal(changesRow.fileChanges[0].removed, 1);
  assert.equal(idleRows[idleRows.length - 1].entries[0].kind, 'turn_end');

  // waitingBackground with new work after turn_end still defers closing items.
  const continued = entries.concat([{ id: 'a2', kind: 'assistant', text: 'Background finished.', createdAt: 5 }]);
  assert.equal(allowsTurnClosingItems(continued, 'waitingBackground'), false);
});

test('collectTurnFileChanges aggregates diff entries and computeCompactLineDiff produces context hunks', () => {
  const files = collectTurnFileChanges([
    {
      id: 'd1', kind: 'diff', createdAt: 1,
      diffFiles: [{
        path: 'README.md', added: 1, removed: 0,
        lines: [{ kind: 'context', text: '# Title' }, { kind: 'add', text: 'New line' }],
      }],
    },
  ]);
  assert.equal(files.length, 1);
  assert.equal(files[0].path, 'README.md');
  const diff = computeCompactLineDiff('line1\nline2\nline3\nline4', 'line1\nline2-mod\nline3\nline4', 1);
  assert.equal(diff.insertions, 1);
  assert.equal(diff.deletions, 1);
  assert.equal(diff.hunks.length, 1);
  assert.deepEqual(diff.hunks[0].lines.map((l) => [l.kind, l.text]), [
    ['context', 'line1'],
    ['remove', 'line2'],
    ['add', 'line2-mod'],
    ['context', 'line3'],
  ]);
});
