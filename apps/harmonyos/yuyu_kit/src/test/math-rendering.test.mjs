import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ConversationRows,
  decodeRenderBridgeOutcome,
  parseMarkdown,
  prepareMathMarkup,
  splitReply,
} from '../main/ets/index.ts';
import {
  appendInlineMathWidthBucket,
  buildInlineMathKey,
  computeEffectiveFontVp,
  computeMathSnapshotSize,
  fitInlineMathSize,
  formulaExpectsVisibleInk,
  InlineMathCache,
  MAX_MATH_SNAPSHOT_PIXELS,
  maxInlineMathWidthVp,
  resolveMathContainerWidthVp,
  sentinelRgbForToken,
  verifyMathSnapshotBuffer,
} from '../../../entry/src/main/ets/state/InlineMathCache.ts';

test('decodeRenderBridgeOutcome guards against null Promise returns and parses valid/error payloads', () => {
  // Regression for Issue #152: ArkWeb runJavaScript returned "null" for unawaited JS Promises,
  // which previously parsed to `null` and crashed on `parsed.ok`.
  assert.deepEqual(decodeRenderBridgeOutcome('null'), {
    ok: false,
    message: 'Invalid renderer response',
    start: -1,
  });
  assert.deepEqual(decodeRenderBridgeOutcome(''), {
    ok: false,
    message: 'Invalid renderer response',
    start: -1,
  });
  assert.deepEqual(decodeRenderBridgeOutcome('"null"'), {
    ok: false,
    message: 'Invalid renderer response',
    start: -1,
  });
  assert.deepEqual(decodeRenderBridgeOutcome('123'), {
    ok: false,
    message: 'Invalid renderer response',
    start: -1,
  });
  assert.deepEqual(decodeRenderBridgeOutcome('[]'), {
    ok: false,
    message: 'Invalid renderer response',
    start: -1,
  });
  assert.deepEqual(decodeRenderBridgeOutcome('{malformed'), {
    ok: false,
    message: 'Invalid renderer response',
    start: -1,
  });

  const direct = decodeRenderBridgeOutcome('{"ok":true,"width":248,"height":176,"baseline":24}');
  assert.deepEqual(direct, {
    ok: true,
    width: 248,
    height: 176,
    baseline: 24,
  });

  const doubleEncoded = decodeRenderBridgeOutcome(
    JSON.stringify('{"ok":true,"width":92,"height":28,"baseline":19}'),
  );
  assert.deepEqual(doubleEncoded, {
    ok: true,
    width: 92,
    height: 28,
    baseline: 19,
  });

  const parseErr = decodeRenderBridgeOutcome(
    '{"ok":false,"message":"Undefined control sequence: \\\\foo","start":7}',
  );
  assert.deepEqual(parseErr, {
    ok: false,
    message: 'Undefined control sequence: \\foo',
    start: 7,
  });
});

test('parseMarkdown parses Issue #152 aligned pmatrix blocks, inline formulas, and table math cells', () => {
  const md = [
    '假设一个矩阵由4个列向量组成：',
    '',
    '$$A=(\\alpha_1,\\alpha_2,\\alpha_3,\\alpha_4)$$',
    '',
    '已知它的秩为2，其中 $\\alpha_1,\\alpha_2$ 线性无关，并且：',
    '',
    '$$',
    '\\begin{aligned}',
    'AA^+b',
    '&=',
    '\\begin{pmatrix}',
    '1&1&0\\\\',
    '0&0&1\\\\',
    '1&1&0',
    '\\end{pmatrix}',
    '\\begin{pmatrix}',
    '\\frac32\\\\',
    '\\frac32\\\\',
    '3',
    '\\end{pmatrix}\\\\',
    '&=',
    '\\begin{pmatrix}',
    '3\\\\3\\\\3',
    '\\end{pmatrix}\\\\',
    '&\\neq',
    '\\begin{pmatrix}',
    '2\\\\3\\\\4',
    '\\end{pmatrix}',
    '\\end{aligned}',
    '$$',
    '',
    '| 原矩阵的列 | 命令示例 | 范数 |',
    '| :--- | :--- | :--- |',
    '| $\\alpha_1$ | `echo a \\| cat` | $\\|Ax - b\\|_2$ |',
  ].join('\n');

  const blocks = parseMarkdown(md);
  const mathBlocks = blocks.filter((b) => b.kind === 'code' && b.language === 'math');
  assert.equal(mathBlocks.length, 2);
  assert.equal(mathBlocks[0].equationNumber, 1);
  assert.equal(mathBlocks[0].code, 'A=(\\alpha_1,\\alpha_2,\\alpha_3,\\alpha_4)');
  assert.equal(mathBlocks[1].equationNumber, 2);
  assert.match(mathBlocks[1].code ?? '', /\\begin\{aligned\}/);
  assert.match(mathBlocks[1].code ?? '', /\\begin\{pmatrix\}/);
  assert.match(mathBlocks[1].code ?? '', /\\frac32/);

  const inlinePara = blocks.find(
    (b) => b.kind === 'paragraph' && b.spans.some((s) => s.inlineMath === true),
  );
  assert.ok(inlinePara);
  const inlineSpan = inlinePara.spans.find((s) => s.inlineMath === true);
  assert.equal(inlineSpan?.text, '\\alpha_1,\\alpha_2');

  const table = blocks.find((b) => b.kind === 'table');
  assert.ok(table && table.rows);
  assert.equal(table.rows[1][0][0].inlineMath, true);
  assert.equal(table.rows[1][0][0].text, '\\alpha_1');
  // Ordinary GFM table inline code spans unescape `\|` to `|`, while inline math preserves LaTeX `\|`.
  assert.equal(table.rows[1][1][0].style, 'code');
  assert.equal(table.rows[1][1][0].inlineMath, undefined);
  assert.equal(table.rows[1][1][0].text, 'echo a | cat');
  assert.equal(table.rows[1][2][0].inlineMath, true);
  assert.equal(table.rows[1][2][0].text, '\\|Ax - b\\|_2');
});

test('prepareMathMarkup and splitReply support compact multiline $$\\begin{aligned}...\\end{aligned}$$ blocks', () => {
  const compact = [
    '$$\\begin{aligned}',
    '\\alpha_3 &= 2\\alpha_1 + 3\\alpha_2 \\\\',
    '\\alpha_4 &= 4\\alpha_1 + 5\\alpha_2',
    '\\end{aligned}$$',
  ].join('\n');
  const blocks = parseMarkdown(compact);
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0].kind, 'code');
  assert.equal(blocks[0].language, 'math');
  assert.equal(blocks[0].equationNumber, 1);
  assert.match(blocks[0].code ?? '', /^\\begin\{aligned\}/);
  assert.match(blocks[0].code ?? '', /\\end\{aligned\}$/);

  // Long replies (>= 2048 chars) must not split across a blank line inside a multiline $$...$$ block,
  // even when the chunk offset crosses the 1024-char cut threshold right at that internal blank line.
  const prefix = 'Intro paragraph. '.repeat(36); // ~612 chars (< 1024, so no split before the formula)
  const preBlankEquations = Array.from({ length: 16 }, (_, idx) => `x_{${idx}} &= \\alpha_{${idx}} + \\beta_{${idx}} + \\gamma_{${idx}} \\\\`).join('\n');
  const mathWithBlankLine = [
    '$$\\begin{aligned}',
    '~~~ x_0 &= 1 \\\\',
    preBlankEquations, // pushes chunk length > 1150 chars right before the internal blank line
    '',
    'y_1 &= c + d',
    '\\end{aligned}$$',
  ].join('\n');
  const midProse = 'Middle explanation paragraph after formula. '.repeat(10);
  const suffix = 'Trailing explanation section. '.repeat(45);
  const full = `${prefix}\n\n${mathWithBlankLine}\n\n${midProse}\n\n${suffix}`;
  assert.ok(full.length >= 2048);
  const chunks = splitReply(full);
  assert.ok(chunks.length >= 2);
  assert.ok(chunks[0].startsWith('Intro paragraph.'));
  assert.ok(chunks[0].includes('$$\\begin{aligned}'));
  assert.ok(chunks[0].includes('\\end{aligned}$$'));
  // Link reference definitions after tilde-spaced display math (or after an unmatched `$$`) must still keep long replies unsplit.
  const withRefDef = `${full}\n\nSee [matrix-note] for proof.\n\n[matrix-note]: https://example.com/matrix`;
  assert.equal(splitReply(withRefDef).length, 1);
  const unmatchedDollarBeforeRef = `[link][ref] ${'a'.repeat(2100)}\n\n$$\n\n[ref]: https://example.com`;
  assert.equal(splitReply(unmatchedDollarBeforeRef).length, 1);
  // Multiple inline `$$a$$ and $$b$$` on a single line remain inline math, not a single display fence.
  const dualInline = prepareMathMarkup('Values $$a_1$$ and $$b_2$$ hold.');
  assert.equal(dualInline.includes('```math'), false);
  const dualBlocks = parseMarkdown('Values $$a_1$$ and $$b_2$$ hold.');
  const mathSpans = dualBlocks[0].spans.filter((s) => s.inlineMath === true);
  assert.deepEqual(mathSpans.map((s) => s.text), ['a_1', 'b_2']);

  // Trailing `$$` closers on formula lines (`$$\nx + y$$` and `$$x +\ny $$`) stay display math blocks.
  for (const compactForm of ['$$\nx + y$$', '$$x +\ny $$']) {
    const formBlocks = parseMarkdown(compactForm);
    assert.equal(formBlocks.length, 1);
    assert.equal(formBlocks[0].kind, 'code');
    assert.equal(formBlocks[0].language, 'math');
  }

  // TeX spacing lines starting with `~~~` (both spaced `~~~ x + y` and unspaced `~~~x + y`) inside closed
  // `$$` blocks must stay math even when followed by closed bare `~~~` / `~~~python` blocks OR an unclosed
  // streaming ```sh / `~~~ sh` fence.
  for (const texLine of ['~~~ x + y', '~~~x + y']) {
    for (const laterFence of ['~~~', '~~~python', '~~~ python']) {
      const tildeSpacingDoc = [
        '$$',
        texLine,
        '$$',
        '',
        laterFence,
        'plain code',
        '~~~',
        '',
        'After',
      ].join('\n');
      const tildeBlocks = parseMarkdown(tildeSpacingDoc);
      assert.equal(tildeBlocks.length, 3);
      assert.equal(tildeBlocks[0].kind, 'code');
      assert.equal(tildeBlocks[0].language, 'math');
      assert.equal(tildeBlocks[0].code, texLine);
      assert.equal(tildeBlocks[1].kind, 'code');
      assert.equal(tildeBlocks[1].code, 'plain code');
      assert.equal(tildeBlocks[2].kind, 'paragraph');
      assert.equal(tildeBlocks[2].spans[0]?.text, 'After');
    }
  }

  for (const texBody of ['~~~ x + y', '~~~x + y', '~~~x+y', '~~~\\alpha', '~~~x', '\n~~~x + y', '~~~x\ny']) {
    const closeDelim = texBody.endsWith('\ny') ? '$$' : '\n$$';
    for (const streamingFence of ['~~~', '```sh', '~~~sh', '~~~ sh']) {
      for (const isStreaming of [true, false]) {
        const unfinishedAfterTildeMath = parseMarkdown(
          `$$\n${texBody}${closeDelim}\n\n${streamingFence}\necho hello`,
          { streaming: isStreaming },
        );
        assert.equal(unfinishedAfterTildeMath.length, 2);
        assert.equal(unfinishedAfterTildeMath[0].kind, 'code');
        assert.equal(unfinishedAfterTildeMath[0].language, 'math');
        assert.equal(unfinishedAfterTildeMath[0].code, texBody);
        assert.equal(unfinishedAfterTildeMath[1].kind, 'code');
        assert.equal(unfinishedAfterTildeMath[1].code, 'echo hello');
      }
    }
  }

  // Long replies with an unfinished bare `~~~` fence at the tail must also keep earlier tilde-spaced math chunks stable.
  const streamingTailBareFence = `${full}\n\n~~~\necho hello`;
  const streamingChunks = splitReply(streamingTailBareFence);
  assert.ok(streamingChunks.length >= 2);
  assert.ok(streamingChunks[0].includes('$$\\begin{aligned}'));
  assert.ok(streamingChunks[0].includes('\\end{aligned}$$'));

  // Quoted fenced code (`> ```sh\n> $$\n> ``` `), unclosed quoted `> $$`, list-scoped `  $$` (both with and
  // without a blank line before a dedented `~~~sh`), and 4-space indented `    $$` must never poison
  // `splitReply` into ignoring a subsequent top-level `~~~sh` fence when an internal blank line inside
  // `~~~sh` crosses the 1,024-character cut threshold.
  for (const nonTopLevelMathPrefix of [
    '> ```sh\n> $$\n> ```\n',
    '> ~~~sh\n> $$\n> ~~~\n',
    '> $$\n',
    '> - Item:\n>   $$\n',
    '- Item:\n  $$\n',
    '- Item:\n  $$',
    '    $$\n',
  ]) {
    const shellBodyLines = [
      'echo $$',
      ...Array.from({ length: 32 }, (_, idx) => `echo "pre-cut step ${idx}: running pipeline command"`),
      '', // internal blank line past the 1,024-char cut threshold inside `~~~sh`
      ...Array.from({ length: 12 }, (_, idx) => `echo "post-cut step ${idx}: must stay inside sh block"`),
    ].join('\n');
    const longScopedReply = [
      nonTopLevelMathPrefix,
      '~~~sh',
      shellBodyLines,
      '~~~',
      '',
      'Final summary paragraph after shell block. '.repeat(24),
    ].join('\n');
    assert.ok(longScopedReply.length >= 2048);
    assert.ok(splitReply(longScopedReply).length >= 2);
    const rows = new ConversationRows().build([
      { id: 'scoped-reply', kind: 'assistant', text: longScopedReply },
    ]);
    const combinedBlocks = rows.flatMap((r) => r.markdown ?? []);
    const wholeBlocks = parseMarkdown(longScopedReply);
    assert.equal(
      combinedBlocks.filter((b) => b.kind === 'code').length,
      wholeBlocks.filter((b) => b.kind === 'code').length,
    );
    const shBlock = combinedBlocks.find((b) => b.kind === 'code' && b.language === 'sh');
    assert.ok(shBlock);
    assert.equal(shBlock.unclosed, undefined);
    assert.ok((shBlock.code ?? '').includes('post-cut step 11: must stay inside sh block'));
    const lastBlock = combinedBlocks[combinedBlocks.length - 1];
    assert.equal(lastBlock.kind, 'paragraph');
    assert.match(lastBlock.spans[0]?.text ?? '', /^Final summary paragraph/);
  }

  // Multi-space list marker `-   Item` uses the renderer's 2-space contentIndent, preserving 2-space tilde math.
  const multiSpaceListMath = parseMarkdown('-   Item\n  $$\n  ~~~ x + y\n  $$\n\nAfter');
  assert.equal(multiSpaceListMath.length, 3);
  assert.equal(multiSpaceListMath[1].kind, 'code');
  assert.equal(multiSpaceListMath[1].language, 'math');
  assert.equal(multiSpaceListMath[1].code?.trim(), '~~~ x + y');

  // List-looking TeX operator lines (`  - x + y`, `  + x`) inside list-contained `$$` and `\[` formulas stay math.
  for (const [openDelim, closeDelim] of [['$$', '$$'], ['\\[', '\\]']]) {
    const listOperatorMath = parseMarkdown(`- Item\n  ${openDelim}\n  - x + y\n  + z\n  ${closeDelim}`);
    assert.equal(listOperatorMath.length, 2);
    assert.equal(listOperatorMath[1].kind, 'code');
    assert.equal(listOperatorMath[1].language, 'math');
    assert.match(listOperatorMath[1].code ?? '', /- x \+ y/);
  }

  // A dedented top-level formula immediately after a list item clears inherited list scope across internal blank lines.
  for (const [openDelim, closeDelim] of [['$$', '$$'], ['\\[', '\\]']]) {
    const dedentedAfterList = parseMarkdown(`- Item\n${openDelim}\nx + y\n\nz + w\n${closeDelim}`);
    assert.equal(dedentedAfterList.length, 2);
    assert.equal(dedentedAfterList[1].kind, 'code');
    assert.equal(dedentedAfterList[1].language, 'math');
    assert.match(dedentedAfterList[1].code ?? '', /x \+ y\n\nz \+ w/);
  }

  // Deeply nested lists (4 levels: indents 0, 2, 4, 6 -> content indent 8) still render indented formulas after blank lines.
  const deepNestedListMath = parseMarkdown([
    '- L1',
    '  - L2',
    '    - L3',
    '      - L4',
    '',
    '        $$x + y$$',
    '',
    '        $$',
    '        a + b',
    '        $$',
    '',
    '    $$c + d$$',
  ].join('\n'));
  const deepMathBlocks = deepNestedListMath.filter((b) => b.kind === 'code' && b.language === 'math');
  assert.equal(deepMathBlocks.length, 3);
  assert.equal(deepMathBlocks[0].code, 'x + y');
  assert.equal(deepMathBlocks[1].code?.trim(), 'a + b');
  assert.equal(deepMathBlocks[2].code, 'c + d');

  // Dedenting from a nested child back to the parent list (`10. Parent\n    - Child\n\n    $$x + y$$`) restores parent math scope.
  const parentRestoredMath = parseMarkdown('10. Parent\n    - Child\n\n    $$x + y$$');
  assert.equal(parentRestoredMath.some((b) => b.kind === 'code' && b.language === 'math' && b.code === 'x + y'), true);

  // Indented thematic breaks inside a list (`10. Parent\n    - - -`) must not be treated as nested list markers
  // that raise the indented-code threshold above `4 + 4 = 8`.
  const thematicInListIndentedCode = parseMarkdown('10. Parent\n    - - -\n\n        $$x + y$$');
  assert.equal(thematicInListIndentedCode.some((b) => b.kind === 'code' && b.language === 'math'), false);
  assert.equal(thematicInListIndentedCode.some((b) => b.spans.some((s) => s.inlineMath === true)), false);
  for (const listRuleDoc of ['10. Parent\n    ---', '10. Parent\n\n    continued\n    ---']) {
    const ruleBlocks = parseMarkdown(listRuleDoc);
    assert.equal(ruleBlocks[ruleBlocks.length - 1]?.kind, 'rule');
  }

  // Bracket display formulas preserve wrapped comparison lines (`\[\nx\n> 0\n\]`) rather than aborting as blockquotes.
  const bracketComparisonBlocks = parseMarkdown('\\[\nx\n> 0\n\\]');
  assert.equal(bracketComparisonBlocks.length, 1);
  assert.equal(bracketComparisonBlocks[0].kind, 'code');
  assert.equal(bracketComparisonBlocks[0].language, 'math');
  assert.equal(bracketComparisonBlocks[0].code, 'x\n> 0');

  // Raw `<svg>` containing a standalone `$$` line must not swallow a following link reference definition before a formula.
  const svgWithDollarBeforeRef = [
    `See [diagram-ref] for details. ${'Explanation text. '.repeat(120)}`,
    '',
    '<svg width="40" height="20">',
    '<text x="0" y="15">',
    '$$',
    '</text>',
    '</svg>',
    '',
    '[diagram-ref]: https://example.com/diagram',
    '',
    '$$',
    'x + y',
    '$$',
  ].join('\n');
  assert.ok(svgWithDollarBeforeRef.length >= 2048);
  assert.equal(splitReply(svgWithDollarBeforeRef).length, 1);
  const svgRefRows = new ConversationRows().build([
    { id: 'svg-ref', kind: 'assistant', text: svgWithDollarBeforeRef },
  ]);
  const firstParaSpans = svgRefRows[0].markdown?.[0]?.spans ?? [];
  assert.equal(firstParaSpans.some((s) => s.style === 'link' && s.url === 'https://example.com/diagram'), true);

  // `<svg></svg>` inside a tilde run within a display formula is skipped by `prepareInlineSvgMarkup`, so
  // `splitReply` must honor the same fence state and keep the display formula intact across blank lines.
  for (const [openDelim, closeDelim] of [['$$', '$$'], ['\\[', '\\]']]) {
    const formulaWithTildeSvg = `${openDelim}\n${'x'.repeat(2100)}\n\ny\n~~~\n<svg></svg>\n~~~\n${closeDelim}`;
    assert.equal(splitReply(formulaWithTildeSvg).length, 1);
    const wholeMath = parseMarkdown(formulaWithTildeSvg);
    assert.equal(wholeMath.length, 1);
    assert.equal(wholeMath[0].kind, 'code');
    assert.equal(wholeMath[0].language, 'math');
  }

  // Backtick fenced code blocks (` ``` `, ` ```sh `, ` ``` sh `) are never valid TeX and must stop an unmatched `$$`
  // rather than swallowing `echo $$` or standalone `$$`; top-level tilde fences also protect `echo $$` and `$$`.
  for (const openFence of ['```', '```sh', '``` sh']) {
    for (const innerLine of ['echo $$', '$$']) {
      const unmatchedBeforeShellDoc = [
        '$$',
        '',
        openFence,
        innerLine,
        '```',
        '',
        'After',
      ].join('\n');
      for (const isStreaming of [false, true]) {
        const unmatchedBlocks = parseMarkdown(unmatchedBeforeShellDoc, { streaming: isStreaming });
        assert.equal(unmatchedBlocks.length, 3);
        assert.equal(unmatchedBlocks[0].kind, 'paragraph');
        assert.equal(unmatchedBlocks[0].spans[0]?.text, '$$');
        assert.equal(unmatchedBlocks[1].kind, 'code');
        assert.equal(unmatchedBlocks[1].code, innerLine);
        assert.equal(unmatchedBlocks[2].kind, 'paragraph');
        assert.equal(unmatchedBlocks[2].spans[0]?.text, 'After');
      }
    }
  }
  const topLevelTildeBlocks = parseMarkdown('~~~sh\necho $$\n$$\n~~~\n\nAfter');
  assert.equal(topLevelTildeBlocks.length, 2);
  assert.equal(topLevelTildeBlocks[0].kind, 'code');
  assert.equal(topLevelTildeBlocks[0].language, 'sh');
  assert.equal(topLevelTildeBlocks[0].code, 'echo $$\n$$');
  assert.equal(topLevelTildeBlocks[1].kind, 'paragraph');
  assert.equal(topLevelTildeBlocks[1].spans[0]?.text, 'After');
});

test('InlineMathCache state machine protects retained on-screen formulas and evicts unretained LRU entries', () => {
  const disposed = [];
  const cache = new InlineMathCache(16, (img) => disposed.push(img));

  assert.equal(cache.request(' \\alpha_1 ', '#1F1F1F', 16, false), true);
  // Duplicate request before drain does not double-enqueue.
  assert.equal(cache.request('\\alpha_1', '#1F1F1F', 16.05, false), false);

  const req = cache.nextPending();
  assert.ok(req);
  assert.equal(req.tex, '\\alpha_1');
  assert.equal(cache.hasPending(), false);

  cache.retain([req.key]);
  const rev1 = cache.resolveReady(req.key, 'pm-alpha', 34, 20);
  assert.equal(rev1, 1);
  assert.equal(cache.peek(req.key)?.status, 'ready');
  assert.equal(cache.peek(req.key)?.image, 'pm-alpha');

  // Fill beyond maxKept (16); retained entry `req.key` must survive while older unretained entries evict.
  for (let i = 0; i < 20; i++) {
    cache.request(`x_${i}`, '#1F1F1F', 16, false);
    const next = cache.nextPending();
    assert.ok(next);
    cache.resolveReady(next.key, `pm-${i}`, 20, 16);
  }
  assert.equal(cache.peek(req.key)?.image, 'pm-alpha');
  assert.equal(disposed.includes('pm-alpha'), false);
  assert.ok(disposed.length >= 5);

  cache.release([req.key]);

  // Transient snapshot failures (`isParseError: false`) re-queue on subsequent request,
  // whereas KaTeX syntax errors (`isParseError: true`) stay cached without re-queueing.
  assert.equal(cache.request('y_1', '#1F1F1F', 16, false), true);
  const transientReq = cache.nextPending();
  assert.ok(transientReq);
  cache.resolveFailed(transientReq.key, -1, false);
  assert.equal(cache.request('y_1', '#1F1F1F', 16, false), true);
  assert.ok(cache.nextPending());

  assert.equal(cache.request('\\badcmd', '#1F1F1F', 16, false), true);
  const syntaxReq = cache.nextPending();
  assert.ok(syntaxReq);
  cache.resolveFailed(syntaxReq.key, 0, true);
  assert.equal(cache.request('\\badcmd', '#1F1F1F', 16, false), false);

  // Teardown recovery: a claimed in-flight request requeues if still retained, or clears if unretained.
  assert.equal(cache.request('z_{retained}', '#1F1F1F', 16, false), true);
  const inFlightRetained = cache.nextPending();
  assert.ok(inFlightRetained);
  cache.retain([inFlightRetained.key]);
  assert.equal(cache.requeueInFlight(inFlightRetained), true);
  assert.equal(cache.hasPending(), true);
  const reclaimed = cache.nextPending();
  assert.equal(reclaimed?.key, inFlightRetained.key);
  cache.resolveReady(inFlightRetained.key, 'pm-z', 22, 16);
  cache.release([inFlightRetained.key]);

  assert.equal(cache.request('z_{dropped}', '#1F1F1F', 16, false), true);
  const inFlightDropped = cache.nextPending();
  assert.ok(inFlightDropped);
  assert.equal(cache.requeueInFlight(inFlightDropped), false);
  assert.equal(cache.peek(inFlightDropped.key), undefined);
  // Subsequent request for the dropped key can enqueue fresh instead of being stranded in `pending`.
  assert.equal(cache.request('z_{dropped}', '#1F1F1F', 16, false), true);
  assert.ok(cache.nextPending());

  // Retained transient failure heals to ready via bounded `requeueForRetry` and `retryRetainedTransientFailures`
  // without requiring `request()` (i.e. without changing MarkdownText props).
  assert.equal(cache.request('w_1', '#1F1F1F', 16, false), true);
  const retainedTransient = cache.nextPending();
  assert.ok(retainedTransient);
  cache.retain([retainedTransient.key]);
  cache.resolveFailed(retainedTransient.key, -1, false);
  assert.equal(cache.peek(retainedTransient.key)?.status, 'failed');

  assert.equal(cache.requeueForRetry(retainedTransient), true);
  assert.equal(cache.peek(retainedTransient.key)?.status, 'pending');
  const retry1 = cache.nextPending();
  assert.ok(retry1);
  assert.equal(retry1.attempts, 1);
  cache.resolveFailed(retry1.key, -1, false);

  // Foreground recovery resets attempts and transitions failed -> pending -> ready.
  assert.equal(cache.retryRetainedTransientFailures(), true);
  const fgRetry = cache.nextPending();
  assert.ok(fgRetry);
  assert.equal(fgRetry.attempts, 0);
  cache.resolveReady(fgRetry.key, 'pm-w1', 28, 18);
  assert.equal(cache.peek(fgRetry.key)?.status, 'ready');
  assert.equal(cache.peek(fgRetry.key)?.image, 'pm-w1');
  cache.release([fgRetry.key]);
});

test('parseMarkdown handles empty math blocks, streaming single-line display math, and multi-formula paragraphs', () => {
  // Empty fenced math blocks must not receive an equation number (they fall back to a code frame instead of blank space).
  for (const emptyFence of ['```math\n\n```', '```math\n   \n```']) {
    const blocks = parseMarkdown(emptyFence);
    assert.equal(blocks.length, 1);
    assert.equal(blocks[0].kind, 'code');
    assert.equal(blocks[0].language, 'math');
    assert.equal(blocks[0].equationNumber, undefined);
  }

  // Completed standalone single-line `$$...$$` followed by more lines stays a display math block while streaming,
  // whereas a trailing single-line `$$...$$` at the live streaming edge stays raw text until newline or stream end.
  const midStreamBlocks = parseMarkdown('$$E = mc^2$$\n\nFollowing prose', { streaming: true });
  assert.equal(midStreamBlocks.length, 2);
  assert.equal(midStreamBlocks[0].kind, 'code');
  assert.equal(midStreamBlocks[0].language, 'math');
  assert.equal(midStreamBlocks[0].code, 'E = mc^2');
  assert.equal(midStreamBlocks[0].equationNumber, 1);

  const edgeStreamBlocks = parseMarkdown('$$E = mc^2$$', { streaming: true });
  assert.equal(edgeStreamBlocks.length, 1);
  assert.equal(edgeStreamBlocks[0].kind, 'paragraph');
  assert.equal(edgeStreamBlocks[0].spans.some((s) => s.inlineMath === true), false);
  assert.equal(edgeStreamBlocks[0].spans.map((s) => s.text).join(''), '$$E = mc^2$$');

  // Empty double-dollar and unclosed display math stay raw source.
  const unrenderable = parseMarkdown('Empty $$ $$ and unclosed:\n\n$$\n\\frac{1}{2} + x');
  assert.equal(unrenderable.some((b) => b.kind === 'code' && b.language === 'math'), false);
  assert.equal(unrenderable.some((b) => b.spans.some((s) => s.inlineMath === true)), false);

  // Six+ distinct inline formulas mixed with Chinese plus a duplicate formula in one paragraph.
  const multi = parseMarkdown(
    '设 $f(x)=x^2+1$、$f\'(x)=2x$、$\\int_0^1 x\\,dx=\\frac{1}{2}$、$\\sum_{k=1}^n k$、$O(n\\log n)$、$S=\\{1,2,3\\}$、$\\vec{v}=(\\alpha,\\beta)$，再写一次 $f(x)=x^2+1$。',
  );
  const mathSpans = multi[0].spans.filter((s) => s.inlineMath === true);
  assert.equal(mathSpans.length, 8);
  assert.equal(mathSpans[0].text, 'f(x)=x^2+1');
  assert.equal(mathSpans[7].text, 'f(x)=x^2+1');
});

test('InlineMathCache isolates display vs inline keys, scales effective vp font size, and verifies snapshot frames', () => {
  // Display and inline cache keys must never collide for the same TeX/color/size/theme.
  const inlineKey = buildInlineMathKey('E = mc^2', '#1F1F1F', 16, false, false);
  const displayKey = buildInlineMathKey('E = mc^2', '#1F1F1F', 16, false, true);
  assert.notEqual(inlineKey, displayKey);

  const cache = new InlineMathCache(32);
  assert.equal(cache.request('E = mc^2', '#1F1F1F', 16, false, true), true);
  const req = cache.nextPending();
  assert.ok(req);
  assert.equal(req.display, true);
  assert.equal(req.key, displayKey);
  cache.resolveFailed(req.key, 4, true, 'Undefined control sequence');
  assert.equal(cache.peek(displayKey)?.errorMessage, 'Undefined control sequence');
  assert.equal(cache.peek(inlineKey), undefined);

  // System font scaling multiplies fp size into effective vp size for both followed and pinned modes.
  assert.equal(computeEffectiveFontVp(16, 1.3), 20.8);
  assert.equal(computeEffectiveFontVp(16.2, 1.3), 21.1);
  assert.equal(computeEffectiveFontVp(16, 1.0), 16);

  // Visible-ink expectation check.
  assert.equal(formulaExpectsVisibleInk('(n-1)!/2'), true);
  assert.equal(formulaExpectsVisibleInk('   \\quad \\, ~  '), false);
  assert.equal(formulaExpectsVisibleInk(''), false);

  // Snapshot buffer verification rejects stale sentinel pixels and blank formula regions, and accepts valid BGRA/RGBA frames.
  const s1 = sentinelRgbForToken(1);
  const s2 = sentinelRgbForToken(2);
  assert.notDeepEqual(s1, s2);

  const w = 10;
  const cropH = 10;
  const h = 16;
  const buf = new Uint8Array(w * h * 4);
  const writeBgra = (x, y, r, g, b, a) => {
    const o = (y * w + x) * 4;
    buf[o] = b;
    buf[o + 1] = g;
    buf[o + 2] = r;
    buf[o + 3] = a;
  };
  // Wrong sentinel -> stale
  writeBgra(2, 13, s1.r, s1.g, s1.b, 255);
  writeBgra(5, 5, 31, 31, 31, 255);
  assert.equal(verifyMathSnapshotBuffer(buf, w, h, cropH, 'bgra', 2, 13, s2, true), 'stale');

  // Matching sentinel + transparent formula region -> blank
  buf.fill(0);
  writeBgra(2, 13, s2.r, s2.g, s2.b, 255);
  assert.equal(verifyMathSnapshotBuffer(buf, w, h, cropH, 'bgra', 2, 13, s2, true), 'blank');
  // Invisible TeX allows transparent formula region when sentinel matches
  assert.equal(verifyMathSnapshotBuffer(buf, w, h, cropH, 'bgra', 2, 13, s2, false), 'ok');

  // Matching sentinel + visible ink in BGRA -> ok
  writeBgra(5, 5, 31, 31, 31, 255);
  assert.equal(verifyMathSnapshotBuffer(buf, w, h, cropH, 'bgra', 2, 13, s2, true), 'ok');

  // Matching sentinel + visible ink in RGBA -> ok
  const rgbaBuf = new Uint8Array(w * h * 4);
  const so = (13 * w + 2) * 4;
  rgbaBuf[so] = s2.r;
  rgbaBuf[so + 1] = s2.g;
  rgbaBuf[so + 2] = s2.b;
  rgbaBuf[so + 3] = 255;
  const io = (5 * w + 5) * 4;
  rgbaBuf[io] = 230;
  rgbaBuf[io + 1] = 230;
  rgbaBuf[io + 2] = 230;
  rgbaBuf[io + 3] = 255;
  assert.equal(verifyMathSnapshotBuffer(rgbaBuf, w, h, cropH, 'rgba', 2, 13, s2, true), 'ok');
});

test('user-bubble math width does not shrink, inline width bucket invalidates only math paragraphs, and snapshot pixel budget falls back cleanly', () => {
  // 1. User bubble (`user: true`) uses outer available width or fixed 300vp fallback, never its own auto-measured content width.
  // Case A: short text + ~250vp inline formula where pre-render auto width measured 140vp.
  const userWithOuter = resolveMathContainerWidthVp(true, 140, 275);
  assert.equal(userWithOuter, 275);
  assert.deepEqual(fitInlineMathSize(250, 26, maxInlineMathWidthVp(userWithOuter, 4)), { width: 250, height: 26 });

  // Case B: user bubble without explicit outer available width falls back to fixed 300vp (ignores 140vp measured width).
  const userFallback = resolveMathContainerWidthVp(true, 140, 0);
  assert.equal(userFallback, 300);
  assert.deepEqual(fitInlineMathSize(250, 26, maxInlineMathWidthVp(userFallback, 4)), { width: 250, height: 26 });

  // Case C: user bubble containing only a 250vp formula stays 250vp across repeated rebuilds (no -4vp shrinking loop).
  let renderedW = 250;
  for (let i = 0; i < 10; i++) {
    const cap = maxInlineMathWidthVp(resolveMathContainerWidthVp(true, renderedW, 275), 4);
    renderedW = fitInlineMathSize(250, 26, cap).width;
  }
  assert.equal(renderedW, 250);

  // Assistant / full-width blocks (`user: false`) follow measured width when no explicit availableWidthVp is supplied.
  assert.equal(resolveMathContainerWidthVp(false, 680, 0), 680);
  assert.equal(resolveMathContainerWidthVp(false, 80, 0), 320);

  // 2. Inline math width bucket only attaches to paragraphs that actually contain inline math.
  assert.equal(appendInlineMathWidthBucket('', 320), '');
  assert.equal(appendInlineMathWidthBucket('', 680), '');
  const narrowTok = appendInlineMathWidthBucket('|0:k:ready:260x24:n', 320);
  const wideTok = appendInlineMathWidthBucket('|0:k:ready:260x24:n', 680);
  assert.notEqual(narrowTok, wideTok);
  // Same 8vp bucket stays stable.
  assert.equal(
    appendInlineMathWidthBucket('|0:k:ready:260x24:n', 320),
    appendInlineMathWidthBucket('|0:k:ready:260x24:n', 322),
  );

  // 5. Snapshot pixel budget caps total pixels (<= MAX_MATH_SNAPSHOT_PIXELS) and edge limits,
  // and oversized formulas settle into non-retrying source fallback.
  assert.deepEqual(computeMathSnapshotSize(1400, 100, 3.25), { pxW: 4550, pxTotalH: 325 });
  assert.equal(computeMathSnapshotSize(2500, 1100, 3.25), undefined);
  assert.equal(computeMathSnapshotSize(3000, 120, 3.25), undefined);
  assert.ok(4550 * 325 <= MAX_MATH_SNAPSHOT_PIXELS);

  const cache = new InlineMathCache(32);
  assert.equal(cache.request('\\text{huge}', '#1F1F1F', 16, false, true), true);
  const req = cache.nextPending();
  assert.ok(req);
  cache.retain([req.key]);
  cache.resolveSourceFallback(req.key);
  const fallbackEntry = cache.peek(req.key);
  assert.equal(fallbackEntry?.status, 'failed');
  assert.equal(fallbackEntry?.isParseError, false);
  assert.equal(fallbackEntry?.sourceFallback, true);
  // Source fallback is sticky: re-requesting or foreground retry must not re-queue it.
  assert.equal(cache.request('\\text{huge}', '#1F1F1F', 16, false, true), false);
  assert.equal(cache.retryRetainedTransientFailures(), false);
  cache.release([req.key]);
});
