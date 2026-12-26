import test from 'node:test';
import assert from 'node:assert/strict';
import * as kit from '../main/ets/index.ts';

test('path filtering ranks file names and marks the tightest case-insensitive character run', () => {
  const rows = kit.buildFileTreeRows(['.hidden/fb.ts', 'fb/index', 'FooBar.ts', 'fFb.ts', 'bf.ts'],
    new Set(), false, new Map(), false, 'F b');
  assert.deepEqual(rows.map(r => r.path), ['fFb.ts', 'fb/index', 'FooBar.ts']);
  const marks = row => kit.fileMatchSpans(row.path, row.matchRanges).filter(s => s.matched).map(s => s.text);
  assert.deepEqual(rows.map(marks), [['Fb'], ['fb'], ['F', 'B']]);
  const unicode = kit.buildFileTreeRows(['İ🚀/文档.ts', '🛰/文档.ts'], new Set(), true,
    new Map(), false, '🚀文');
  assert.deepEqual(unicode.map(marks), [['🚀', '文']]);
});

test('a more relevant name beyond the first page can still rank first', () => {
  const paths = Array.from({ length: 1500 }, (_, i) => 'foo/long-' + i);
  paths.push('foo');
  const rows = kit.buildFileTreeRows(paths, new Set(), true, new Map(), false, 'foo');
  assert.equal(rows[0].path, 'foo');
  assert.ok(rows.length < paths.length);
});

test('the tree merges empty folders and lazy ignored descendants without duplicating tracked files', () => {
  const open = new Set(['out', 'out/lib', 'src', 'tmp']);
  const ignored = {
    files: ['tmp/a', 'src/debug', 'src/main', '.env'], folders: ['out'],
    reads: new Map([
      ['out', { files: ['out/a'], folders: ['out/lib'], truncated: true }],
      ['out/lib', { files: ['out/lib/b'], folders: [], truncated: false }],
    ]),
  };
  const rows = kit.buildFileTreeRows(['src/main'], open, false, new Map(), false, '', ['empty'], ignored);
  assert.deepEqual(rows.map(r => r.path), [
    'empty', 'out', 'out/lib', 'out/lib/b', 'out/a', 'src', 'src/debug', 'src/main', 'tmp', 'tmp/a',
  ]);
  assert.deepEqual(rows.filter(r => !r.ignored).map(r => r.path), ['empty', 'src', 'src/main']);
  assert.equal(rows.find(r => r.path === 'out/lib/b').depth, 2);
  assert.equal(kit.buildFileTreeRows([], open, true, new Map(), false, '.env', [], ignored)[0].ignored, true);
  assert.deepEqual(kit.buildFileTreeRows([], open, true, new Map(), true, '', [], ignored), []);
});

test('only ignored roots and the direct folders returned by an opened parent can be read', () => {
  const roots = new Set(['out']);
  const reads = new Map();
  assert.equal(kit.isLazyIgnoredFolder('out', roots, reads), true);
  assert.equal(kit.isLazyIgnoredFolder('outside', roots, reads), false);
  assert.equal(kit.isLazyIgnoredFolder('out/deleted', roots, reads), false);
  reads.set('out', { files: ['out/a'], folders: ['out/lib'] });
  assert.equal(kit.isLazyIgnoredFolder('out/lib', roots, reads), true);
  assert.equal(kit.isLazyIgnoredFolder('out/a', roots, reads), false);
  assert.equal(kit.isLazyIgnoredFolder('out/lib', new Set(), reads), false);
});
