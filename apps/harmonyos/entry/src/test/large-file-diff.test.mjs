import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as kit from '@yuyu/kit';
import { load, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { blankComments, closing } from '../../../yuyu_kit/src/test/host-contract.mjs';
import { LiveSessions } from '../main/ets/state/LiveSessions.ts';
import { gitFileDiffNoticeText, yuyuUiCopy } from '../main/ets/yuyu/YuyuUiCopy.ts';

function decodeFileDiff(payload) {
  const wire = new LiveSessions();
  const req = wire.fileDiff('/repo', payload.path ?? 'big.json');
  const update = wire.receive({ type: 'response', id: req.id, result: payload });
  assert.ok(update && update.gitFileDiff, 'expected gitFileDiff update');
  return update.gitFileDiff;
}

test('git.fileDiff decodes patch and tooLargeReason and keeps legacy payloads compatible', () => {
  const patch = [
    'diff --git a/big.json b/big.json',
    'index 1111111..2222222 100644',
    '--- a/big.json',
    '+++ b/big.json',
    '@@ -10,3 +10,3 @@',
    '   "a": 1,',
    '-  "b": 2,',
    '+  "b": 3,',
    '   "c": 4',
    '@@ -50000 +50000,2 @@',
    '-  "tail": false',
    '\\ No newline at end of file',
    '+  "tail": true,',
    '+  "done": 1',
    '\\ No newline at end of file',
  ].join('\n');

  const withPatch = decodeFileDiff({
    path: 'big.json',
    oldText: null,
    newText: null,
    binary: false,
    tooLarge: true,
    patch,
  });
  assert.equal(withPatch.tooLarge, true);
  assert.equal(withPatch.patch, patch);
  assert.equal(withPatch.tooLargeReason, undefined);

  const diffTooLarge = decodeFileDiff({
    path: 'huge.json',
    oldText: null,
    newText: null,
    binary: false,
    tooLarge: true,
    tooLargeReason: 'diff-too-large',
  });
  assert.equal(diffTooLarge.tooLargeReason, 'diff-too-large');
  assert.equal(diffTooLarge.patch, undefined);

  const longLines = decodeFileDiff({
    path: 'bundle.min.js',
    oldText: null,
    newText: null,
    binary: false,
    tooLarge: true,
    tooLargeReason: 'long-lines',
  });
  assert.equal(longLines.tooLargeReason, 'long-lines');

  const legacy = decodeFileDiff({
    path: 'legacy.json',
    oldText: null,
    newText: null,
    binary: false,
    tooLarge: true,
  });
  assert.equal(legacy.tooLarge, true);
  assert.equal(legacy.patch, undefined);
  assert.equal(legacy.tooLargeReason, undefined);
});

test('resolveGitFileDiffView renders unified patch hunks with exact line numbers and no-newline markers', () => {
  assert.equal(typeof kit.resolveGitFileDiffView, 'function', 'resolveGitFileDiffView must be exported from @yuyu/kit');
  const patch = [
    'diff --git a/big.json b/big.json',
    '--- a/big.json',
    '+++ b/big.json',
    '@@ -10,3 +10,3 @@ section',
    ' ctx1',
    '-old1',
    '+new1',
    ' ctx2',
    '@@ -50000 +50000,2 @@',
    '-lastOld',
    '\\ No newline at end of file',
    '+lastNew',
    '+extraNew',
    '\\ No newline at end of file',
  ].join('\r\n');

  const view = kit.resolveGitFileDiffView({
    path: 'big.json',
    binary: false,
    tooLarge: true,
    patch,
  });
  assert.equal(view.kind, 'patch');
  assert.equal(view.diff.path, 'big.json');
  assert.equal(view.diff.added, 3);
  assert.equal(view.diff.removed, 2);

  const lines = view.diff.lines;
  assert.equal(lines[0].kind, 'hunk');
  assert.equal(lines[0].text, '@@ -10,3 +10,3 @@ section');
  assert.deepEqual(lines[1], { kind: 'context', oldLine: 10, newLine: 10, text: 'ctx1' });
  assert.deepEqual(lines[2], { kind: 'remove', oldLine: 11, text: 'old1' });
  assert.deepEqual(lines[3], { kind: 'add', newLine: 11, text: 'new1' });
  assert.deepEqual(lines[4], { kind: 'context', oldLine: 12, newLine: 12, text: 'ctx2' });

  assert.equal(lines[5].kind, 'hunk');
  assert.deepEqual(lines[6], { kind: 'remove', oldLine: 50000, text: 'lastOld', noNewline: true });
  assert.deepEqual(lines[7], { kind: 'add', newLine: 50000, text: 'lastNew' });
  assert.deepEqual(lines[8], { kind: 'add', newLine: 50001, text: 'extraNew', noNewline: true });
  assert.equal(lines.length, 9);
});

test('resolveGitFileDiffView distinguishes tooLargeReason values and legacy fallback copy', () => {
  assert.equal(typeof kit.resolveGitFileDiffView, 'function');
  const diffTooLargeView = kit.resolveGitFileDiffView({
    path: 'a.json',
    binary: false,
    tooLarge: true,
    tooLargeReason: 'diff-too-large',
  });
  assert.deepEqual(diffTooLargeView, { kind: 'too-large', reason: 'diff-too-large', legacy: false });

  const longLinesView = kit.resolveGitFileDiffView({
    path: 'min.js',
    binary: false,
    tooLarge: true,
    tooLargeReason: 'long-lines',
  });
  assert.deepEqual(longLinesView, { kind: 'too-large', reason: 'long-lines', legacy: false });

  const legacyView = kit.resolveGitFileDiffView({
    path: 'old-host.json',
    binary: false,
    tooLarge: true,
  });
  assert.deepEqual(legacyView, { kind: 'too-large', reason: 'file-too-large', legacy: true });

  // Invalid patch falls back to too-large reason rather than showing an empty diff.
  const brokenPatchView = kit.resolveGitFileDiffView({
    path: 'broken.json',
    binary: false,
    tooLarge: true,
    patch: 'diff --git a/broken.json b/broken.json\n',
    tooLargeReason: 'diff-too-large',
  });
  assert.deepEqual(brokenPatchView, { kind: 'too-large', reason: 'diff-too-large', legacy: false });

  // Bilingual copy distinguishes each reason and preserves legacy wording.
  const en = yuyuUiCopy('en');
  const zh = yuyuUiCopy('zh-CN');
  assert.match(en.diffTooLargeDiffNotice, /256 KB/);
  assert.match(zh.diffTooLargeDiffNotice, /256 KB/);
  assert.match(en.diffTooLargeLongLinesNotice, /4,000/);
  assert.match(zh.diffTooLargeLongLinesNotice, /4,000/);
  assert.equal(en.diffTooLargeLegacyNotice, 'Diff is too large to display.');
  assert.equal(zh.diffTooLargeLegacyNotice, '差异过大，无法完整显示。');
});

test('sliceDiffLineBatch paginates long patches without rendering every row at once', () => {
  assert.equal(typeof kit.sliceDiffLineBatch, 'function');
  const patchLines = ['diff --git a/big.txt b/big.txt', '--- a/big.txt', '+++ b/big.txt', '@@ -1,550 +1,550 @@'];
  for (let i = 1; i <= 550; i++) {
    patchLines.push(`+line ${i}`);
  }
  const view = kit.resolveGitFileDiffView({
    path: 'big.txt',
    binary: false,
    tooLarge: true,
    patch: patchLines.join('\n'),
  });
  assert.equal(view.kind, 'patch');
  // 1 hunk header + 550 added lines = 551 lines.
  assert.equal(view.diff.lines.length, 551);

  const first = kit.sliceDiffLineBatch(view.diff.lines, kit.DIFF_BATCH_LINES);
  assert.equal(first.visible.length, kit.DIFF_BATCH_LINES);
  assert.equal(first.remaining, 551 - kit.DIFF_BATCH_LINES);
  assert.equal(first.total, 551);

  const second = kit.sliceDiffLineBatch(view.diff.lines, kit.DIFF_BATCH_LINES * 2);
  assert.equal(second.visible.length, kit.DIFF_BATCH_LINES * 2);
  assert.equal(second.remaining, 551 - kit.DIFF_BATCH_LINES * 2);

  const all = kit.sliceDiffLineBatch(view.diff.lines, kit.DIFF_BATCH_LINES * 3);
  assert.equal(all.visible.length, 551);
  assert.equal(all.remaining, 0);
});

test('gitFileDiffNoticeText returns localized reason copy in EN and ZH', () => {
  const diffTooLarge = kit.resolveGitFileDiffView({
    path: 'a.json',
    binary: false,
    tooLarge: true,
    tooLargeReason: 'diff-too-large',
  });
  const longLines = kit.resolveGitFileDiffView({
    path: 'min.js',
    binary: false,
    tooLarge: true,
    tooLargeReason: 'long-lines',
  });
  const fileTooLarge = kit.resolveGitFileDiffView({
    path: 'big.json',
    binary: false,
    tooLarge: true,
    tooLargeReason: 'file-too-large',
  });
  const legacy = kit.resolveGitFileDiffView({
    path: 'old.json',
    binary: false,
    tooLarge: true,
  });

  assert.equal(gitFileDiffNoticeText(diffTooLarge, 'en'), 'The diff exceeds the 256 KB preview limit.');
  assert.equal(gitFileDiffNoticeText(diffTooLarge, 'zh-CN'), '本次改动超过 256 KB 预览上限。');
  assert.equal(
    gitFileDiffNoticeText(longLines, 'en'),
    'This change includes lines over 4,000 characters, such as a minified file.',
  );
  assert.equal(
    gitFileDiffNoticeText(longLines, 'zh-CN'),
    '此更改包含超过 4,000 字符的超长单行（如压缩文件）。',
  );
  assert.equal(
    gitFileDiffNoticeText(fileTooLarge, 'en'),
    'One side of this change is over 1 MB and no patch preview is available.',
  );
  assert.equal(
    gitFileDiffNoticeText(fileTooLarge, 'zh-CN'),
    '此更改有一侧超过 1 MB，且无法生成局部差异预览。',
  );
  assert.equal(gitFileDiffNoticeText(legacy, 'en'), 'Diff is too large to display.');
  assert.equal(gitFileDiffNoticeText(legacy, 'zh-CN'), '差异过大，无法完整显示。');
});

test('diffContentSignature detects same-path same-length diffs with different content and computes gutter width', () => {
  assert.equal(typeof kit.diffContentSignature, 'function', 'diffContentSignature must be exported from @yuyu/kit');
  assert.equal(typeof kit.diffLineNumColumnWidth, 'function', 'diffLineNumColumnWidth must be exported from @yuyu/kit');

  const base = {
    path: 'big.json',
    added: 1,
    removed: 1,
    lines: [
      { kind: 'hunk', text: '@@ -10,2 +10,2 @@' },
      { kind: 'remove', oldLine: 10, text: '"a": 1' },
      { kind: 'add', newLine: 10, text: '"a": 2' },
    ],
  };
  const identical = {
    path: 'big.json',
    added: 1,
    removed: 1,
    lines: [
      { kind: 'hunk', text: '@@ -10,2 +10,2 @@' },
      { kind: 'remove', oldLine: 10, text: '"a": 1' },
      { kind: 'add', newLine: 10, text: '"a": 2' },
    ],
  };
  const changedText = {
    path: 'big.json',
    added: 1,
    removed: 1,
    lines: [
      { kind: 'hunk', text: '@@ -10,2 +10,2 @@' },
      { kind: 'remove', oldLine: 10, text: '"a": 1' },
      { kind: 'add', newLine: 10, text: '"a": 3' },
    ],
  };
  const changedLineNum = {
    path: 'big.json',
    added: 1,
    removed: 1,
    lines: [
      { kind: 'hunk', text: '@@ -10,2 +10,2 @@' },
      { kind: 'remove', oldLine: 11, text: '"a": 1' },
      { kind: 'add', newLine: 11, text: '"a": 2' },
    ],
  };
  const changedNoNewline = {
    path: 'big.json',
    added: 1,
    removed: 1,
    lines: [
      { kind: 'hunk', text: '@@ -10,2 +10,2 @@' },
      { kind: 'remove', oldLine: 10, text: '"a": 1' },
      { kind: 'add', newLine: 10, text: '"a": 2', noNewline: true },
    ],
  };

  assert.equal(kit.diffContentSignature(base), kit.diffContentSignature(identical));
  assert.notEqual(kit.diffContentSignature(base), kit.diffContentSignature(changedText));
  assert.notEqual(kit.diffContentSignature(base), kit.diffContentSignature(changedLineNum));
  assert.notEqual(kit.diffContentSignature(base), kit.diffContentSignature(changedNoNewline));

  assert.equal(kit.diffLineNumColumnWidth([{ kind: 'hunk', text: '@@ -1 +1 @@' }]), 0);
  assert.equal(kit.diffLineNumColumnWidth([{ kind: 'add', newLine: 5, text: 'x' }]), 20);
  assert.equal(kit.diffLineNumColumnWidth([{ kind: 'add', newLine: 50000, text: 'x' }]), 41);
});

test('DiffBlock and diff pages cache gutter width, current batch, and resolved GitFileDiffView outside build()', () => {
  const diffBlockSrc = readFileSync(
    fileURLToPath(new URL('../main/ets/components/DiffBlock.ets', import.meta.url)),
    'utf8',
  );
  const buildIdx = diffBlockSrc.indexOf('build()');
  assert.ok(buildIdx > 0, 'DiffBlock.ets must define build()');
  const diffBlockBuild = diffBlockSrc.slice(buildIdx);
  assert.doesNotMatch(diffBlockBuild, /\blineNumColumnWidth\s*\(/, 'DiffBlock.build() must read cached gutter width');
  assert.doesNotMatch(diffBlockBuild, /\bdiffMaxLineNumber\s*\(/, 'DiffBlock.build() must not scan diffMaxLineNumber');
  assert.doesNotMatch(diffBlockBuild, /\bcurrentBatch\s*\(/, 'DiffBlock.build() must read cached batch');
  assert.doesNotMatch(diffBlockBuild, /\bsliceDiffLineBatch\s*\(/, 'DiffBlock.build() must not slice batches per render');
  assert.match(diffBlockSrc, /\bdiffContentSignature\s*\(/, 'DiffBlock must detect content changes beyond path and line count');

  const pages = [
    '../main/ets/components/ChangesPage.ets',
    '../main/ets/components/SessionPanelSheets.ets',
    '../main/ets/pages/FileEditorPage.ets',
  ];
  for (const rel of pages) {
    const pageSrc = readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
    const calls = [...pageSrc.matchAll(/\bresolveGitFileDiffView\s*\(/g)];
    assert.equal(
      calls.length,
      1,
      `${rel} should call resolveGitFileDiffView exactly once in its diff setter, found ${calls.length}`,
    );
    const source = blankComments(pageSrc);
    const builds = [...source.matchAll(/^ {2}build\(\)\s*\{/gm)];
    assert.ok(builds.length > 0, `${rel} must define build()`);
    for (const build of builds) {
      const start = build.index + build[0].length - 1;
      assert.doesNotMatch(
        source.slice(start, closing(source, start)),
        /\bresolveGitFileDiffView\s*\(/,
        `${rel} must not call resolveGitFileDiffView inside build()`,
      );
    }
    assert.doesNotMatch(
      pageSrc,
      /private\s+(?:selectedDiffView|resolvedDiffView)\s*\(\s*\)\s*:\s*GitFileDiffView\s*\|\s*null\s*\{[\s\S]*?resolveGitFileDiffView\s*\(/,
      `${rel} must cache resolved GitFileDiffView in @State instead of recomputing in a getter`,
    );
  }
});

test('every DiffBlock call site passes language explicitly so Show more stays localized', () => {
  const etsRoot = fileURLToPath(new URL('../main/ets', import.meta.url));
  const files = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry);
      if (statSync(full).isDirectory()) walk(full);
      else if (entry.endsWith('.ets')) files.push(full);
    }
  };
  walk(etsRoot);

  let totalCalls = 0;
  for (const file of files) {
    const content = readFileSync(file, 'utf8');
    let idx = 0;
    while (true) {
      const hit = content.indexOf('DiffBlock({', idx);
      if (hit === -1) break;
      totalCalls++;
      const close = content.indexOf('});', hit);
      assert.ok(close > hit, `unterminated DiffBlock call in ${relative(etsRoot, file)}`);
      const snippet = content.slice(hit, close + 3);
      assert.match(snippet, /\blanguage\s*:/, `DiffBlock call missing language prop in ${relative(etsRoot, file)}: ${snippet}`);
      idx = close + 3;
    }
  }
  assert.ok(totalCalls >= 10, `expected at least 10 DiffBlock call sites, found ${totalCalls}`);
});

test('a full file keeps long unchanged runs between edits, even after inserted lines shift the second edit', () => {
  const middle = Array.from({ length: 5000 }, (_, i) => 'middle' + i);
  const head = Array(24).fill('head');
  const tail = Array(9).fill('tail');
  const view = kit.resolveGitFileDiffView({
    path: 'a', binary: false, tooLarge: false,
    oldText: [...head, 'before', ...middle, 'last', ...tail].join('\r\n'),
    newText: [...head, 'after', 'extra', ...middle, 'final', ...tail].join('\n'),
  }, true);
  assert.equal(view.kind, 'full');
  assert.equal(view.diff.removed, 2);
  assert.equal(view.diff.added, 3);
  assert.equal(view.diff.lines.length, 5038);
  assert.deepEqual(view.diff.lines[27], { kind: 'context', oldLine: 26, newLine: 27, text: 'middle0' });
  assert.deepEqual(view.diff.lines.at(-1), { kind: 'context', oldLine: 5035, newLine: 5036, text: 'tail' });
});

test('large replacements do not swallow unchanged blocks in the middle', () => {
  const block = Array.from({ length: 1500 }, (_, i) => 'keep' + i);
  const old = [...Array(140).fill('old'), ...block, 'last'];
  const next = [...Array(190).fill('changed'), ...block, 'end'];
  const diff = kit.buildFullDiffFile('file', old.join('\n'), next.join('\n'), true);
  assert.deepEqual([diff.removed, diff.added], [141, 191]);
  assert.deepEqual(diff.lines.filter(l => l.kind !== 'add').map(l => l.text), old);
  assert.deepEqual(diff.lines.filter(l => l.kind !== 'remove').map(l => l.text), next);
});

test('dense changes can match the same unchanged passage more than once', () => {
  const repeated = Array(120).fill('shared');
  const old = [...Array(80).fill('a'), ...repeated, ...Array(80).fill('b'), ...repeated, 'c'];
  const next = [...Array(90).fill('x'), ...repeated, ...Array(90).fill('y'), ...repeated, 'z'];
  const diff = kit.buildFullDiffFile('file', old.join('\n'), next.join('\n'), true);
  assert.deepEqual([diff.removed, diff.added], [161, 181]);
  assert.deepEqual(diff.lines.filter(l => l.kind !== 'add').map(l => l.text), old);
  assert.deepEqual(diff.lines.filter(l => l.kind !== 'remove').map(l => l.text), next);
});

test('DiffBlock uses singular copy when exactly 1 diff line remains', () => {
  const { DiffBlock } = load('components/DiffBlock.ets', {
    ...kit,
    yuyuUiCopy,
    scaledFont: size => size,
    MONO_FONT_FAMILY: 'mono',
  });
  const makeDiff = (count) => ({
    path: 'src/app.ts',
    added: count,
    removed: 0,
    lines: Array.from({ length: count }, (_, i) => ({ kind: 'add', newLine: i + 1, text: 'line ' + i })),
  });
  const enOne = textOn(open(DiffBlock, { diff: makeDiff(kit.DIFF_BATCH_LINES + 1), palette: {}, language: 'en' }));
  assert.ok(enOne.includes('Show more (1 line left)'), enOne);
  assert.ok(!enOne.includes('1 lines left'), enOne);

  const enTwo = textOn(open(DiffBlock, { diff: makeDiff(kit.DIFF_BATCH_LINES + 2), palette: {}, language: 'en' }));
  assert.ok(enTwo.includes('Show more (2 lines left)'), enTwo);

  const zhOne = textOn(open(DiffBlock, { diff: makeDiff(kit.DIFF_BATCH_LINES + 1), palette: {}, language: 'zh-CN' }));
  assert.ok(zhOne.includes('显示更多（剩余 1 行）'), zhOne);

  const zhTwo = textOn(open(DiffBlock, { diff: makeDiff(kit.DIFF_BATCH_LINES + 2), palette: {}, language: 'zh-CN' }));
  assert.ok(zhTwo.includes('显示更多（剩余 2 行）'), zhTwo);
});
