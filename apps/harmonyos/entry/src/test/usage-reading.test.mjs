import assert from 'node:assert/strict';
import test from 'node:test';
import { mergeUsageStatuses, showUsageReading, usageLogMarks, usageLogStart } from '../main/ets/state/UsageFeed.ts';

const status = (bytes) => ({
  scanning: { bytes, doneBytes: 1, files: 9, doneFiles: 1 }, logs: [], recordSince: null,
});
const page = (first, scope = 'computer') => ({ summary: { first }, scope });
const shows = (bytes, figures, agent = '') => showUsageReading({ page: figures, status: status(bytes) }, agent);

test('a small read after restart stays hidden when usage exists', () => {
  assert.equal(shows(49_999_999, page(1)), false);
});

test('the threshold includes exactly 50 MB', () => {
  assert.equal(shows(50_000_000, page(1)), true);
});

test('the first read needs only one byte', () => {
  assert.equal(shows(1, page(null)), true);
  assert.equal(shows(0, page(null)), false);
});

test('pending and filtered figures do not imply a first read', () => {
  assert.equal(shows(1, null), false);
  assert.equal(shows(50_000_000, null), true);
  assert.equal(shows(1, page(null, 'kettu')), false);
  assert.equal(shows(1, page(null), 'codex'), false);
});

test('the largest active read wins regardless of host order', () => {
  const largest = status(310_000_000);
  const idle = { ...status(0), scanning: null };
  assert.deepEqual(mergeUsageStatuses([status(1), idle, largest, status(50_000_000)]).scanning, largest.scanning);
  assert.equal(mergeUsageStatuses([idle]).scanning, null);
});

test('the first read shows each harness once and uses the earliest date across accounts', () => {
  const logs = [
    { agentId: 'codex~work', first: 4 }, { agentId: 'claude-code', first: 3 },
    { agentId: 'codex~home', first: 1 }, { agentId: 'opencode', first: null },
  ];
  assert.deepEqual(usageLogMarks({ logs }), ['codex', 'claude-code']);
  assert.equal(usageLogStart({ logs }), 1);
  assert.deepEqual(usageLogMarks(null), []);
  assert.equal(usageLogStart(null), null);
});
