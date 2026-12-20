import test from 'node:test';
import assert from 'node:assert/strict';
import {
  canEditSession, computeEditFromFacts, editableEntryIds, isOwnPrompt,
  needsRewindConfirmation, prependRewoundMessage, usedAtEnd,
} from '../main/ets/index.ts';

test('editableEntryIds excludes entries at or before takeover, steered, optimistic, and non-rewind sessions', () => {
  const entries = [
    { id: 'u1', kind: 'user', text: 'First', createdAt: 1 },
    { id: 'tk1', kind: 'takeover', createdAt: 2, takeover: { id: 'tk1', agentId: 'codex', turns: 1 } },
    { id: 'u2', kind: 'user', text: 'After switch', createdAt: 3 },
    { id: 'u3', kind: 'user', text: 'Steered', steered: true, createdAt: 4 },
    { id: 'local:1', kind: 'user', text: 'Optimistic', createdAt: 5 },
    { id: 'u4', kind: 'user', text: 'Approval', approval: true, createdAt: 6 },
  ];
  const thread = { sessionId: 's1', entries, queuedMessages: [], status: 'ready' };
  const caps = { rewind: true, rewindFiles: true };

  assert.equal(isOwnPrompt(entries[2]), true);
  assert.equal(isOwnPrompt(entries[3]), false);
  assert.equal(isOwnPrompt(entries[4]), false);
  assert.equal(canEditSession(thread, caps, false), true);
  assert.equal(canEditSession({ ...thread, noRewind: true }, caps, false), false);
  assert.equal(canEditSession(thread, caps, true), false);
  assert.equal(canEditSession(thread, { rewind: false }, false), false);

  const ids = editableEntryIds(entries, thread, caps, false);
  assert.deepEqual(Array.from(ids), ['u2']);
});

test('computeEditFromFacts counts turns, distinct changed files, commands, running tasks, and prior kept tokens', () => {
  const entries = [
    { id: 'u1', kind: 'user', text: 'Setup', createdAt: 1 },
    { id: 'te1', kind: 'turn_end', durationMs: 1200, turnUsed: 14500, createdAt: 2 },
    { id: 'u2', kind: 'user', text: 'Edit files', createdAt: 3 },
    {
      id: 't1', kind: 'tool', createdAt: 4,
      tool: {
        id: 't1', name: 'edit', summary: 'edit', status: 'done', category: 'edit',
        locations: ['src/a.ts'], diffs: [{ path: 'src/a.ts', added: 2, removed: 1, lines: [] }],
      },
    },
    {
      id: 't2', kind: 'tool', createdAt: 5,
      tool: { id: 't2', name: 'bash', summary: 'test', status: 'done', category: 'execute' },
    },
    { id: 'u3', kind: 'user', text: 'Follow up', createdAt: 6 },
  ];
  const thread = {
    sessionId: 's1', entries, queuedMessages: [], status: 'running',
    background: [{ id: 'bg1', kind: 'bash', title: 'dev', status: 'running', startedAt: 10 }],
  };
  const facts = computeEditFromFacts(entries, thread, { rewind: true, rewindFiles: true }, 'u2');
  assert.deepEqual(facts, {
    entryId: 'u2',
    turns: 2,
    files: 1,
    filesBack: true,
    commands: true,
    running: true,
    tasks: 1,
    keptTokens: 14500,
  });
  assert.equal(needsRewindConfirmation(facts), true);
  assert.equal(usedAtEnd(entries, 2), 14500);

  const quietFacts = computeEditFromFacts(
    [{ id: 'u1', kind: 'user', text: 'Hi', createdAt: 1 }],
    { sessionId: 's1', entries: [], queuedMessages: [], status: 'ready' },
    { rewind: true },
    'u1',
  );
  assert.equal(needsRewindConfirmation(quietFacts), false);
  assert.equal(prependRewoundMessage('Old', ''), 'Old');
  assert.equal(prependRewoundMessage('Old', 'Draft'), 'Old\n\nDraft');
});
