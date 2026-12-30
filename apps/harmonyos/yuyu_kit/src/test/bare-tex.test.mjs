import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as kit from '../main/ets/index.ts';

test('prepareMathMarkup converts standalone bare TeX paragraphs including \\frac{a}{b} = c', () => {
  const simple = '\\frac{a}{b} = c';
  const preparedSimple = kit.prepareMathMarkup(simple, false);
  assert.match(preparedSimple, /^```math\n\\frac\{a\}\{b\} = c\n```$/);

  const issueSample = 'Here is the result:\n\na = \\frac{b}{c},\\qquad d = \\sqrt{e}\n\nNext paragraph.';
  const preparedSample = kit.prepareMathMarkup(issueSample, false);
  assert.equal(
    preparedSample,
    'Here is the result:\n\n```math\na = \\frac{b}{c},\\qquad d = \\sqrt{e}\n```\n\nNext paragraph.',
  );

  // End-to-end through parseMarkdown produces a formula block.
  const blocks = kit.parseMarkdown(issueSample, { streaming: false });
  assert.ok(
    blocks.some((b) => b.kind === 'formula' || (b.kind === 'code' && b.language === 'math')),
    'expected parseMarkdown to emit a formula block for standalone bare TeX',
  );
});

test('bare TeX block formula detection (all desktop positive cases)', () => {
  assert.equal(typeof kit.fenceBareMath, 'function', 'fenceBareMath must be exported from @yuyu/kit');
  assert.equal(typeof kit.validateBareDisplayTex, 'function', 'validateBareDisplayTex must be exported from @yuyu/kit');

  const input = 'Here is the result:\n\na = \\frac{b}{c},\\qquad d = \\sqrt{e}\n\nNext paragraph.';
  assert.equal(
    kit.fenceBareMath(input, false, kit.validateBareDisplayTex),
    'Here is the result:\n\n$$\na = \\frac{b}{c},\\qquad d = \\sqrt{e}\n$$\n\nNext paragraph.',
  );

  const formula = 'a = \\frac{b}{c},\\qquad d = \\sqrt{e}';
  assert.equal(kit.fenceBareMath(formula, false, kit.validateBareDisplayTex), `$$\n${formula}\n$$`);

  const envCases = [
    ['\\begin{aligned}', '  a &= \\frac{b}{c} \\\\[4pt]', '  d &= \\sqrt{e}', '\\end{aligned}'].join('\n'),
    ['\\begin{equation}', 'E = mc^2', '\\end{equation}'].join('\n'),
    ['\\begin{pmatrix}', '1 & 0 \\\\', '0 & 1', '\\end{pmatrix}'].join('\n'),
    ['f(x) = \\begin{cases}', 'x^2, & \\text{if } x \\ge 0 \\\\', '-x, & \\text{otherwise}', '\\end{cases}'].join('\n'),
    ['\\begin{align*}', 'x_1 &= \\alpha + \\beta \\\\', 'x_2 &= \\gamma - \\delta', '\\end{align*}'].join('\n'),
  ];
  for (const block of envCases) {
    assert.equal(kit.fenceBareMath(block, false, kit.validateBareDisplayTex), `$$\n${block}\n$$`);
  }

  const calculusFormulas = [
    '\\int_{0}^{\\infty} e^{-x^2}\\,dx = \\frac{\\sqrt{\\pi}}{2}',
    '\\sum_{n=1}^{\\infty} \\frac{1}{n^2} = \\frac{\\pi^2}{6}',
    '\\lim_{x \\to 0} \\frac{\\sin x}{x} = 1',
    '\\prod_{k=1}^{n} (1 + x_k) \\ge 1 + \\sum_{k=1}^{n} x_k',
  ];
  for (const f of calculusFormulas) {
    assert.equal(kit.fenceBareMath(f, false, kit.validateBareDisplayTex), `$$\n${f}\n$$`);
  }

  const richFormulas = [
    '\\nabla \\cdot \\mathbf{E} = \\frac{\\rho}{\\varepsilon_0}',
    '\\alpha + \\beta \\leq \\gamma \\cdot \\delta',
    '\\theta^* = \\arg\\min_{\\theta \\in \\mathbb{R}^d} \\mathcal{L}(\\theta)',
    'P(A \\mid B) = \\frac{P(B \\mid A) P(A)}{P(B)}',
    '\\frac{\\partial u}{\\partial t} = \\alpha \\nabla^2 u',
    'e^{i\\pi} + 1 = 0',
    'V_{out} = \\frac{R_2}{R_1 + R_2} V_{in}',
    '\\text{MSE} = \\frac{1}{n} \\sum_{i=1}^{n} (y_i - \\hat{y}_i)^2',
    '\\text{\u51c6\u786e\u7387} = \\frac{\\text{TP} + \\text{TN}}{\\text{TP} + \\text{TN} + \\text{FP} + \\text{FN}}',
    'f:\\mathbb{R}\\to\\mathbb{R}, \\quad f(x) = \\sqrt{x^2 + 1}',
    '\\frac{a}{b} = c',
  ];
  for (const f of richFormulas) {
    assert.equal(kit.fenceBareMath(f, false, kit.validateBareDisplayTex), `$$\n${f}\n$$`, `failed on: ${f}`);
  }

  const crlfInput = 'Intro\r\n\r\n  a = \\frac{b}{c},\\qquad d = \\sqrt{e}\r\n\r\nOutro';
  assert.equal(
    kit.fenceBareMath(crlfInput, false, kit.validateBareDisplayTex),
    'Intro\r\n\r\n$$\n  a = \\frac{b}{c},\\qquad d = \\sqrt{e}\n$$\r\n\r\nOutro',
  );
});

test('bare TeX negative cases (all desktop negative cases must stay untouched)', () => {
  assert.equal(typeof kit.fenceBareMath, 'function');
  const delimited = [
    '$a = \\frac{b}{c}$',
    '$$a = \\frac{b}{c}$$',
    '$$\na = \\frac{b}{c},\\qquad d = \\sqrt{e}\n$$',
    '$$\na = \\frac{b}{c}\n\nd = \\sqrt{e}\n$$',
    '\\(a = \\frac{b}{c}\\)',
    '\\[a = \\frac{b}{c}\\]',
    '$a = \\frac{b}{c}$ and d = \\sqrt{e}',
  ];
  for (const input of delimited) {
    assert.equal(kit.fenceBareMath(input, false, kit.validateBareDisplayTex), input);
  }

  const codeInputs = [
    '```tex\na = \\frac{b}{c},\\qquad d = \\sqrt{e}\n```',
    '```\na = \\frac{b}{c},\\qquad d = \\sqrt{e}\n```',
    '~~~latex\n\\begin{aligned}\na &= \\frac{b}{c}\n\\end{aligned}\n~~~',
    '    a = \\frac{b}{c},\\qquad d = \\sqrt{e}',
    '\ta = \\frac{b}{c},\\qquad d = \\sqrt{e}',
    '`a = \\frac{b}{c},\\qquad d = \\sqrt{e}`',
    'Use `\\frac{a}{b}` or \\frac in LaTeX tutorials',
  ];
  for (const input of codeInputs) {
    assert.equal(kit.fenceBareMath(input, false, kit.validateBareDisplayTex), input);
  }

  const windowsPaths = [
    'C:\\Users\\name\\frac_test',
    'C:\\Users\\alice\\Documents\\sum_2026 = 10',
    'D:\\dev\\alpha\\beta = \\gamma',
    '\\\\server\\share\\file',
    '\\\\fileserver\\math\\frac_1 = 2',
    'c:\\temp\\frac = \\sqrt{2}',
  ];
  for (const input of windowsPaths) {
    assert.equal(kit.fenceBareMath(input, false, kit.validateBareDisplayTex), input);
    assert.equal(kit.prepareMathMarkup(input, false), input);
  }

  const proseInputs = [
    'Use \\frac{a}{b} or \\frac in LaTeX tutorials',
    'Use \\frac{a}{b} or \\sqrt{x} in LaTeX tutorials.',
    'In LaTeX, \\frac{a}{b} = c renders a fraction.',
    'For example, \\sum_{i=1}^n x_i = 0 represents the sum.',
    'Note: \\frac{1}{2} + \\frac{1}{2} = 1 is a simple identity.',
    'a = \\frac{b}{c} where c \\neq 0',
    '\u516c\u5f0f a = \\frac{b}{c} \u8868\u793a\u6bd4\u503c\u3002',
    'a = \\frac{b}{c}\uff0c\u5176\u4e2d c \\neq 0',
    'Here \\alpha = 0.05 and \\beta = 0.2.',
    'What is \\frac{1}{2} + \\frac{1}{3}?',
  ];
  for (const input of proseInputs) {
    assert.equal(kit.fenceBareMath(input, false, kit.validateBareDisplayTex), input, `prose falsely matched: ${input}`);
  }

  const preambleInputs = [
    '\\documentclass{article}\n\\usepackage{amsmath}\n\\begin{document}\na = \\frac{b}{c}\n\\end{document}',
    '\\begin{itemize}\n\\item a = \\frac{b}{c}\n\\end{itemize}',
    '\\newcommand{\\R}{\\mathbb{R}}',
    '\\href{https://example.com}{\\frac{a}{b}} = 1',
    '\\includegraphics{plot.png}',
    '\\htmlClass{x}{\\frac{a}{b}} = 1',
  ];
  for (const input of preambleInputs) {
    assert.equal(kit.fenceBareMath(input, false, kit.validateBareDisplayTex), input);
  }

  const invalidInputs = [
    'a = \\frac{b}{c',
    'a = \\frac{b}',
    '\\begin{aligned}\na &= \\frac{b}{c}',
    '\\begin{aligned}\na &= \\frac{b}{c}\n\\end{equation}',
    'a = \\frac{b}{c} + \\notarealcommand{d}',
    '\\left( a + \\frac{b}{c}',
    '\\frac{1}{2} + \\frac{1}{3} = \\frac{5}{6',
  ];
  for (const input of invalidInputs) {
    assert.equal(kit.fenceBareMath(input, false, kit.validateBareDisplayTex), input, `invalid falsely matched: ${input}`);
  }

  const miscInputs = [
    'a \\ b',
    'a \\ b = c',
    '\\alpha',
    'x = \\alpha',
    'a = b + c',
    'foo_bar = \\alpha',
    'totalCount = \\alpha + \\beta',
    'const x = \\frac{1}{2}',
    '{"formula": "a = \\\\frac{b}{c}"}',
    'https://example.com/?a=\\frac{b}{c}',
    '# a = \\frac{b}{c},\\qquad d = \\sqrt{e}',
    '> a = \\frac{b}{c},\\qquad d = \\sqrt{e}',
    '- a = \\frac{b}{c},\\qquad d = \\sqrt{e}',
    '1. a = \\frac{b}{c},\\qquad d = \\sqrt{e}',
    '- item 1\n\n  a = \\frac{b}{c},\\qquad d = \\sqrt{e}',
    '| Formula | Value |\n| --- | --- |\n| \\frac{a}{b} = c | 1 |',
    '<div>a = \\frac{b}{c},\\qquad d = \\sqrt{e}</div>',
    '<!--\n\na = \\frac{b}{c},\\qquad d = \\sqrt{e}\n\n-->',
    '<pre>\n\na = \\frac{b}{c},\\qquad d = \\sqrt{e}\n\n</pre>',
    'Intro line without blank line\na = \\frac{b}{c},\\qquad d = \\sqrt{e}',
    'a = \\frac{b}{c},\\qquad d = \\sqrt{e}\n```js\nconst x = 1\n```',
    'a = \\frac{b}{c}\n---',
  ];
  for (const input of miscInputs) {
    assert.equal(kit.fenceBareMath(input, false, kit.validateBareDisplayTex), input, `misc falsely matched: ${input}`);
  }

  assert.equal(kit.isBareMathParagraph('\\text{Hello} = \\text{World}'), false);
  assert.equal(kit.isBareMathParagraph('\\text{Hello world}'), false);
});

test('streaming safety, fail-closed validation, mid-text rewrite, and throwing validator', () => {
  assert.equal(typeof kit.fenceBareMathIncremental, 'function');

  // Fail-closed when no validator is supplied yet
  const md = 'Intro\n\na = \\frac{b}{c},\\qquad d = \\sqrt{e}\n\nOutro';
  const withoutValidator = kit.fenceBareMathIncremental(md, false);
  assert.equal(withoutValidator.output, md);
  assert.equal(withoutValidator.needsValidator, true);

  const withValidator = kit.fenceBareMathIncremental(
    md,
    false,
    withoutValidator,
    true,
    kit.validateBareDisplayTex,
  );
  assert.equal(withValidator.needsValidator, false);
  assert.equal(
    withValidator.output,
    'Intro\n\n$$\na = \\frac{b}{c},\\qquad d = \\sqrt{e}\n$$\n\nOutro',
  );

  // Never wraps an unclosed trailing paragraph while streaming until a blank line or completion
  const p1 = 'Intro\n\na = \\frac{b}{c';
  const s1 = kit.fenceBareMathIncremental(p1, true, undefined, false, kit.validateBareDisplayTex);
  assert.equal(s1.output, p1);
  assert.equal(kit.prepareMathMarkup(p1, true), p1);

  const p2 = 'Intro\n\na = \\frac{b}{c},\\qquad d = \\sqrt{e}';
  const s2 = kit.fenceBareMathIncremental(p2, true, s1, true, kit.validateBareDisplayTex);
  assert.equal(s2.output, p2);
  assert.equal(kit.prepareMathMarkup(p2, true), p2);

  const p2Spaces = p2 + '\n   ';
  const s2Spaces = kit.fenceBareMathIncremental(p2Spaces, true, s2, true, kit.validateBareDisplayTex);
  assert.equal(s2Spaces.output, p2Spaces);
  assert.equal(kit.prepareMathMarkup(p2Spaces, true), p2Spaces);

  const p3 = p2 + '\n\nNext ';
  const s3 = kit.fenceBareMathIncremental(p3, true, s2, true, kit.validateBareDisplayTex);
  assert.equal(s3.output, 'Intro\n\n$$\na = \\frac{b}{c},\\qquad d = \\sqrt{e}\n$$\n\nNext ');
  assert.ok(s3.settledOutput.includes('$$\na = \\frac{b}{c},\\qquad d = \\sqrt{e}\n$$'));
  assert.equal(
    kit.prepareMathMarkup(p3, true),
    'Intro\n\n```math\na = \\frac{b}{c},\\qquad d = \\sqrt{e}\n```\n\nNext ',
  );

  const finalOnly = kit.fenceBareMathIncremental(p2, false, s2, true, kit.validateBareDisplayTex);
  assert.equal(finalOnly.output, 'Intro\n\n$$\na = \\frac{b}{c},\\qquad d = \\sqrt{e}\n$$');

  // Untrusted mid-text rewrite does not serve stale settled prefixes
  const base = 'Paragraph 1\n\na = \\frac{b}{c},\\qquad d = \\sqrt{e}\n\nParagraph 2\n';
  const m0 = kit.fenceBareMathIncremental(base, true, undefined, false, kit.validateBareDisplayTex);
  assert.ok(m0.output.includes('$$\na = \\frac{b}{c},\\qquad d = \\sqrt{e}\n$$'));
  const rewritten = base.replace('Paragraph 1', 'UPDATED_1') + 'more\n';
  const m1 = kit.fenceBareMathIncremental(rewritten, true, m0, false, kit.validateBareDisplayTex);
  assert.ok(m1.output.includes('UPDATED_1'));
  assert.ok(!m1.output.includes('Paragraph 1'));
  assert.ok(m1.output.includes('$$\na = \\frac{b}{c},\\qquad d = \\sqrt{e}\n$$'));

  // Integrates cleanly with inline SVG and \[...\] blocks
  const mixed = [
    '<svg width="10" height="10"></svg>',
    '',
    '\\[',
    'x^2 + y^2 = z^2',
    '\\]',
    '',
    'a = \\frac{b}{c},\\qquad d = \\sqrt{e}',
    '',
    'C:\\Users\\name\\frac_test',
  ].join('\n');
  const preparedMixed = kit.prepareMathMarkup(kit.prepareInlineSvgMarkup(mixed, false), false);
  assert.ok(preparedMixed.includes('```svg\n<svg width="10" height="10"></svg>\n```'));
  assert.ok(preparedMixed.includes('```math\nx^2 + y^2 = z^2\n```'));
  assert.ok(preparedMixed.includes('```math\na = \\frac{b}{c},\\qquad d = \\sqrt{e}\n```'));
  assert.ok(preparedMixed.includes('\nC:\\Users\\name\\frac_test'));
  assert.ok(!preparedMixed.includes('```math\nC:\\Users\\name\\frac_test'));

  // Fails closed if validator throws
  const throwingValidator = () => {
    throw new Error('boom');
  };
  assert.equal(kit.fenceBareMath('a = \\frac{b}{c},\\qquad d = \\sqrt{e}', false, throwingValidator), 'a = \\frac{b}{c},\\qquad d = \\sqrt{e}');
});

test('validator inspects math font args, requires two args on \\textcolor, and rejects unescaped #', () => {
  const rejected = [
    '\\mathbf{\\notareal{x}} = \\frac{a}{b}',
    '\\mathrm{\\frac{a}} = b',
    '\\mathbf{\\left( a} = \\frac{b}{c}',
    '\\textcolor{red} = \\frac{a}{b}',
    '####### \\frac{a}{b} = c',
    '\\textcolor{red}{\\notareal{x}} = \\frac{a}{b}',
    '\\textcolor{red}{\\frac{a}} = b',
    '\\mathbf{\\left( a} \\right) = \\frac{b}{c}',
    '\\text{price #1} + \\frac{a}{b} = c',
  ];
  for (const input of rejected) {
    assert.equal(
      kit.fenceBareMath(input, false, kit.validateBareDisplayTex),
      input,
      `invalid TeX must stay plain text: ${input}`,
    );
  }

  const accepted = [
    '\\mathbf{x} + \\mathrm{d}x = \\frac{a}{b}',
    '\\textcolor{red}{\\frac{a}{b}} = c',
    '\\textcolor{#ff0000}{\\frac{a}{b}} = c',
    '\\text{price \\#1} + \\frac{a}{b} = c',
    '\\operatorname*{arg\\,min}_{x} \\frac{a}{b} = c',
  ];
  for (const input of accepted) {
    assert.equal(
      kit.fenceBareMath(input, false, kit.validateBareDisplayTex),
      `$$\n${input}\n$$`,
      `valid TeX must still be wrapped: ${input}`,
    );
  }
});

test('rejects double scripts, bare ampersands outside alignment, and extra CJK/kana ranges while keeping valid formulas', () => {
  const rejected = [
    // Double superscripts
    'x^a^b = \\frac{1}{2}',
    'x^{a}^{b} = \\frac{1}{2}',
    'x^a_b^c = \\frac{1}{2}',
    'x ^ a ^ b = \\frac{1}{2}',
    'a^{\\frac{1}{2}}^2 = 1',
    'a^\\alpha^2 = \\frac{1}{2}',
    'a^\\mathrm{T}^2 = \\frac{1}{2}',
    'a^\\frac{1}{2}^2 = b',
    '\\frac{1}{2}^a^b = c',
    '\\left( x \\right)^2^3 = \\frac{1}{2}',
    'a = \\frac{x^2^3}{y}',
    'x^{a^b^c} = \\frac{1}{2}',
    "x^2' = \\frac{1}{2}",
    "x'^a^b = \\frac{1}{2}",
    'x^^2 = \\frac{1}{2}',
    'a = \\frac{x^}{y}',
    '\\frac{1}{2} + x^',
    // Double subscripts
    'x_a_b = \\frac{1}{2}',
    'x_{a}_{b} = \\frac{1}{2}',
    'x_a^b_c = \\frac{1}{2}',
    '\\sum_{i=1}_{j=1} x_i = \\frac{1}{2}',
    '\\sum_{i=1}\\limits_{j=1} x_i = \\frac{1}{2}',
    'a = \\frac{x_1_2}{y}',
    'x_{a_b_c} = \\frac{1}{2}',
    "x_1'_2 = \\frac{1}{2}",
    '\\frac{1}{2} + x_',
    // Unescaped ampersands outside alignment or matrix cells
    '\\frac{1}{2} & \\frac{3}{4}',
    '\\frac{1}{2} \\\\& \\frac{3}{4}',
    '{\\frac{1}{2} & \\frac{3}{4}}',
    '\\text{A & B} = \\frac{1}{2}',
    '\\begin{aligned} a &= \\frac{1}{2} \\end{aligned} & b',
    '\\begin{aligned} {a & b} &= \\frac{1}{2} \\end{aligned}',
    '\\begin{aligned} \\frac{a & b}{c} &= 1 \\end{aligned}',
    '\\begin{aligned} \\left( a & b \\right) &= 1 \\end{aligned}',
    '\\begin{aligned} \\text{a & b} &= \\frac{1}{2} \\end{aligned}',
    '\\begin{equation} a & b = \\frac{1}{2} \\end{equation}',
    '\\begin{equation*} a & b = \\frac{1}{2} \\end{equation*}',
    '\\begin{equation} a & \\begin{pmatrix} 1 & 0 \\\\ 0 & 1 \\end{pmatrix} \\end{equation}',
    '\\sum_{\\begin{subarray}{c} i & j \\\\ k & l \\end{subarray}} x_i = \\frac{1}{2}',
    // Bare CJK iteration mark, ideographic zero, halfwidth katakana, and CJK Ext G/H
    'x = \\frac{1}{2} \u3005',
    'x = \\frac{1}{2} \u3007',
    'x = \\frac{1}{2} \uFF71',
    'x = \\frac{1}{2} \uFF66',
    'x = \\frac{1}{2} \uFF9D',
    'x = \\frac{1}{2} \u{30000}',
    'x = \\frac{1}{2} \u{31350}',
  ];
  for (const input of rejected) {
    assert.equal(
      kit.fenceBareMath(input, false, kit.validateBareDisplayTex),
      input,
      `invalid or prose bare TeX must stay plain text: ${input}`,
    );
  }

  const accepted = [
    // Valid script, prime, escaped ampersand, environment, and \text{} counterparts
    'x^a_b = \\frac{1}{2}',
    'x_a^b = \\frac{1}{2}',
    'x^{a^b} = \\frac{1}{2}',
    'x_{a_b} = \\frac{1}{2}',
    '{x^a}^b = \\frac{1}{2}',
    '{x_a}_b = \\frac{1}{2}',
    'x^a{}^b = \\frac{1}{2}',
    '{}_1^2 X_3^4 = \\frac{1}{2}',
    "x'^2 = \\frac{1}{2}",
    "x''^2 = \\frac{1}{2}",
    "x_1'^2 = \\frac{1}{2}",
    'A^\\mathrm{T} = \\frac{1}{2}',
    'a^\\mathbf{x} = \\frac{1}{2}',
    'a^\\text{max} = \\frac{1}{2}',
    'a^\\frac{1}{2} = b',
    '\\int\\limits_{0}^{1} f(x)\\,dx = \\frac{1}{2}',
    '\\sum\\nolimits_{i=1}^{n} x_i = \\frac{1}{2}',
    'a\\_b\\_c = \\frac{1}{2}',
    '\\frac{1}{2} \\& \\frac{3}{4}',
    '\\text{A \\& B} = \\frac{1}{2}',
    '\\begin{equation} a = \\begin{pmatrix} 1 & 0 \\\\ 0 & 1 \\end{pmatrix} \\end{equation}',
    '\\begin{aligned} \\text{a \\& b} &= \\frac{1}{2} \\end{aligned}',
    '\\sum_{\\begin{subarray}{c} i=1 \\\\ j=2 \\end{subarray}} x_i = \\frac{1}{2}',
    '\\text{\u4eba\u3005} = \\frac{1}{2}',
    '\\text{\u4e8c\u3007\u4e8c\u516d} = \\frac{1}{2}',
    '\\text{\uFF83\uFF7D\uFF84} = \\frac{1}{2}',
    '\\text{\u{30000}} = \\frac{1}{2}',
    // Common valid formulas regression set
    'x = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}',
    '(x + y)^n = \\sum_{k=0}^{n} \\binom{n}{k} x^{n-k} y^k',
    'f(x) = \\frac{1}{\\sigma\\sqrt{2\\pi}} e^{-\\frac{1}{2}\\left(\\frac{x-\\mu}{\\sigma}\\right)^2}',
    '\\hat{f}(\\xi) = \\int_{-\\infty}^{\\infty} f(x) e^{-2\\pi i x \\xi}\\,dx',
    'f(x) = \\sum_{n=0}^{\\infty} \\frac{f^{(n)}(a)}{n!}(x - a)^n',
    '\\left|\\sum_{i=1}^{n} a_i b_i\\right|^2 \\le \\left(\\sum_{i=1}^{n} a_i^2\\right)\\left(\\sum_{i=1}^{n} b_i^2\\right)',
    '\\det\\begin{pmatrix} a & b \\\\ c & d \\end{pmatrix} = ad - bc',
    '\\mathbf{A}\\mathbf{x} = \\begin{bmatrix} a_{11} & a_{12} \\\\ a_{21} & a_{22} \\end{bmatrix} \\begin{bmatrix} x_1 \\\\ x_2 \\end{bmatrix}',
    '\\frac{dy}{dx} = \\frac{dy}{du} \\cdot \\frac{du}{dx}',
    '\\frac{\\partial L}{\\partial q_i} - \\frac{d}{dt}\\left(\\frac{\\partial L}{\\partial \\dot{q}_i}\\right) = 0',
    '\\operatorname{softmax}(z_i) = \\frac{e^{z_i}}{\\sum_{j=1}^{K} e^{z_j}}',
    'H(p, q) = -\\sum_{x \\in \\mathcal{X}} p(x) \\log q(x)',
    '\\overbrace{x + x + \\cdots + x}^{n \\text{ times}} = n \\cdot x',
    '\\sum_{\\substack{1 \\le i \\le n \\\\ i \\neq j}} a_{ij} = S_j',
    'X_n \\overset{p}{\\longrightarrow} X \\quad \\text{and} \\quad \\lim_{n \\to \\infty} P(|X_n - X| > \\varepsilon) = 0',
    '\\boxed{a^2 + b^2 = c^2}, \\qquad \\sqrt{a^2 + b^2} = c',
    "f'(x) = \\lim_{h \\to 0} \\frac{f(x+h) - f(x)}{h}",
    '(\\mathbf{A}^\\top \\mathbf{A})^{-1} \\mathbf{A}^\\top \\mathbf{y} = \\hat{\\boldsymbol{\\beta}}',
    '\\begin{aligned}\n  \\nabla \\times \\mathbf{E} &= -\\frac{\\partial \\mathbf{B}}{\\partial t} \\\\\n  \\nabla \\times \\mathbf{B} &= \\mu_0 \\mathbf{J} + \\mu_0 \\varepsilon_0 \\frac{\\partial \\mathbf{E}}{\\partial t}\n\\end{aligned}',
    'P(A \\& B) = P(A) \\cdot P(B \\mid A) = \\frac{N_{AB}}{N}',
  ];
  for (const input of accepted) {
    assert.equal(
      kit.fenceBareMath(input, false, kit.validateBareDisplayTex),
      `$$\n${input}\n$$`,
      `valid bare TeX must remain wrapped: ${input}`,
    );
  }
});

test('rejects disallowed bare script commands while preserving zero-arg and allowed bare script commands', () => {
  const rejected = [
    'A^\\sqrt[\\notareal]{2} = \\frac{1}{2}',
    'A^\\sqrt[{]{2} = \\frac{1}{2}',
    'A^\\stackrel[\\notareal]{a}{b} = \\frac{1}{2}',
    'A^\\sqrt{2} = \\frac{1}{2}',
    'A^\\sqrt[3]{2} = \\frac{1}{2}',
    'A^\\hat{x} = \\frac{1}{2}',
    'A^\\bar{x} = \\frac{1}{2}',
    'A^\\vec{v} = \\frac{1}{2}',
    'A^\\overline{x} = \\frac{1}{2}',
    'A^\\operatorname{sin} = \\frac{1}{2}',
    'A^\\operatorname*{min} = \\frac{1}{2}',
    'A^\\underbrace{x}_n = \\frac{1}{2}',
    'A^\\overset{a}{b} = \\frac{1}{2}',
    'A^\\stackrel{a}{b} = \\frac{1}{2}',
    'A^\\textcolor{red}{2} = \\frac{1}{2}',
    'A^\\color{red}{2} = \\frac{1}{2}',
    'X^\\xrightarrow{b} = \\frac{1}{2}',
    'a^\\bold{T}^2 = \\frac{1}{2}',
    'a^\\Bbb{R}^2 = \\frac{1}{2}',
    'x^\\, = \\frac{1}{2}',
    'x^\\! = \\frac{1}{2}',
    'x^\\frac 1 \\frac 2 3 = 1',
    'a^\\mathord{x} = \\frac{1}{2}',
    'a^\\rm T = \\frac{1}{2}',
    'a^\\cal{F} = \\frac{1}{2}',
  ];
  for (const input of rejected) {
    assert.equal(kit.fenceBareMath(input, false, kit.validateBareDisplayTex), input, `disallowed bare script must stay plain text: ${input}`);
  }
  const accepted = [
    'A^\\dagger = \\frac{1}{2}',
    'A^\\alpha = \\frac{1}{2}',
    'A^\\prime = \\frac{1}{2}',
    'A^\\infty = \\frac{1}{2}',
    'A^\\circ = \\frac{1}{2}',
    'A^\\ast = \\frac{1}{2}',
    'A^\\top = \\frac{1}{2}',
    'a^\\bold{T} = \\frac{1}{2}',
    'a^\\Bbb{R} = \\frac{1}{2}',
    'a^\\binom{n}{k} = \\frac{1}{2}',
    'a^\\cfrac{1}{2} = \\frac{1}{2}',
    'a^\\dfrac{1}{2} = \\frac{1}{2}',
    'a^\\tfrac{1}{2} = \\frac{1}{2}',
    'a^\\dbinom{n}{k} = \\frac{1}{2}',
    'a^\\tbinom{n}{k} = \\frac{1}{2}',
    'x^\\{ = \\frac{1}{2}',
    'x^\\% = \\frac{1}{2}',
  ];
  for (const input of accepted) {
    assert.equal(kit.fenceBareMath(input, false, kit.validateBareDisplayTex), `$$\n${input}\n$$`, `allowed bare script must stay wrapped: ${input}`);
  }
});

test('skips TeX percent comments without treating escaped percent as a comment', () => {
  const accepted = [
    'a = \\frac{1}{2} % A & B',
    '\\begin{equation}\na = \\frac{1}{2} % 1 & 2\n\\end{equation}',
    'a = \\frac{1}{2} % x^a^b',
    'a = \\frac{1}{2} % x_1_2',
    'a = \\frac{1}{2} % x^',
    "a = \\frac{1}{2} % x^2'",
    '\\text{ok % a & b\n} = \\frac{1}{2}',
    'a = \\frac{1}{2} % 1 & 2\n\\quad + \\frac{1}{3}',
    'a = \\frac{1}{2} % {',
    'a = 50\\% + \\frac{1}{2}',
    'a = \\frac{1}{2} \\\\% x^a^b',
    '\\sqrt[3 % ]\n]{x} = \\frac{1}{2}',
  ];
  for (const input of accepted) {
    assert.equal(kit.fenceBareMath(input, false, kit.validateBareDisplayTex), `$$\n${input}\n$$`, `commented TeX must stay wrapped: ${input}`);
  }
  const rejected = [
    '\\text{ok % a & b} = \\frac{1}{2}',
    '\\text{ok \\% a & b} = \\frac{1}{2}',
    'a = 50\\% + x^a^b + \\frac{1}{2}',
    '\\sqrt[3 % ]]{x} = \\frac{1}{2}',
  ];
  for (const input of rejected) {
    assert.equal(kit.fenceBareMath(input, false, kit.validateBareDisplayTex), input, `broken commented TeX must stay plain text: ${input}`);
  }
});

test('tracks prime runs to reject double superscripts while keeping valid prime forms', () => {
  const accepted = [
    "x'^2 = \\frac{1}{2}",
    "x''^2 = \\frac{1}{2}",
    "x_1'^2 = \\frac{1}{2}",
    "x'^2_1 = \\frac{1}{2}",
    "x'_1 = \\frac{1}{2}",
    "x_1' = \\frac{1}{2}",
    "x' _1 = \\frac{1}{2}",
    "x_1 ' = \\frac{1}{2}",
    "{x^a}'^b = \\frac{1}{2}",
    "y^{'} = \\frac{1}{2}",
  ];
  for (const input of accepted) {
    assert.equal(kit.fenceBareMath(input, false, kit.validateBareDisplayTex), `$$\n${input}\n$$`, `valid prime TeX must stay wrapped: ${input}`);
  }
  const rejected = [
    "x'_1^2 = \\frac{1}{2}",
    "x'_1' = \\frac{1}{2}",
    "x''_1' = \\frac{1}{2}",
    "x' ^2 = \\frac{1}{2}",
    "x_1' ^2 = \\frac{1}{2}",
    "x' ' = \\frac{1}{2}",
    "x' % c\n^2 = \\frac{1}{2}",
  ];
  for (const input of rejected) {
    assert.equal(kit.fenceBareMath(input, false, kit.validateBareDisplayTex), input, `double superscript with prime must stay plain text: ${input}`);
  }
});

test('steps by Unicode code points for non-BMP math symbols', () => {
  const rejected = [
    'a^\u{1D465}^2 = \\frac{1}{2}',
    'a_\u{1D465}_2 = \\frac{1}{2}',
    'a^\\frac \u{1D538} \u{1D539}^2 = \\frac{1}{2}',
    '\\frac{1}{2} = \\frac \u{1D538}',
    'a^\\mathrm{\u{1D465}}^2 = \\frac{1}{2}',
  ];
  for (const input of rejected) {
    assert.equal(kit.fenceBareMath(input, false, kit.validateBareDisplayTex), input, `invalid non-BMP bare TeX must stay plain text: ${input}`);
  }
  const accepted = [
    'a^\u{1D465} = \\frac{1}{2}',
    'a^\\frac \u{1D538} \u{1D539} = \\frac{1}{2}',
    '\\frac \u{1D538} \u{1D539} = \\frac{1}{2}',
    'a^\\mathrm{\u{1D465}} = \\frac{1}{2}',
  ];
  for (const input of accepted) {
    assert.equal(kit.fenceBareMath(input, false, kit.validateBareDisplayTex), `$$\n${input}\n$$`, `valid non-BMP bare TeX must stay wrapped: ${input}`);
  }
});

test('checks newline text arguments and rejects ampersands inside optional bracket arguments', () => {
  const rejected = [
    '\\text\n{A & B} = \\frac{1}{2}',
    '\\text\n{A # B} = \\frac{1}{2}',
    '\\text % comment\n{A & B} = \\frac{1}{2}',
    '\\begin{aligned} \\sqrt[a & b]{c} &= 1 \\end{aligned}',
    '\\begin{aligned} A \\xrightarrow[a & b]{c} B &= 1 \\end{aligned}',
    '\\begin{aligned} \\smash[a & b]{c} &= 1 \\end{aligned}',
    'A \\xrightarrow[\\left[a, b\\right]]{f} B = \\frac{1}{2}',
  ];
  for (const input of rejected) {
    assert.equal(kit.fenceBareMath(input, false, kit.validateBareDisplayTex), input, `invalid text/opt-arg TeX must stay plain text: ${input}`);
  }
  const accepted = [
    '\\text\n{A \\& B} = \\frac{1}{2}',
    '\\text % comment\n{A \\& B} = \\frac{1}{2}',
    '\\begin{aligned} [a & b] &= 1 \\end{aligned}',
    '\\begin{aligned} \\sqrt[3]{x} &= 1 \\end{aligned}',
    '\\begin{aligned} \\sqrt[a + [b]]{c} &= 1 \\end{aligned}',
    '\\begin{aligned} \\sqrt[{a + [b]}]{c} &= 1 \\end{aligned}',
    '\\begin{aligned} \\sqrt[\\begin{pmatrix} 1 & 0 \\\\ 0 & 1 \\end{pmatrix}]{x} &= 1 \\end{aligned}',
    'A \\xrightarrow[x \\in [0, 1)]{\\text{unif}} B = \\frac{1}{2}',
    'A \\xrightarrow[t \\in [0, \\infty)]{f} B = \\frac{1}{2}',
    'A \\xleftarrow[t \\in [0, T)]{g} B = \\frac{1}{2}',
    'A \\xleftrightarrow[x \\in [a, b)]{h} B = \\frac{1}{2}',
    '\\begin{aligned}\n  f_n &\\xrightarrow[x \\in [0, 1)]{\\text{unif}} f \\\\\n  g_n &\\xrightarrow[t \\in [0, \\infty)]{L^2} g\n\\end{aligned}',
    'A \\xhookrightarrow[x \\in [0, 1)]{i} B = \\frac{1}{2}',
    'A \\xRightarrow[x \\in [0, 1)]{g} B = \\frac{1}{2}',
    'A \\xmapsto[x \\in [0, 1)]{T} B = \\frac{1}{2}',
    '\\sqrt[x \\in [0, 1)]{2} = \\frac{1}{2}',
  ];
  for (const input of accepted) {
    assert.equal(kit.fenceBareMath(input, false, kit.validateBareDisplayTex), `$$\n${input}\n$$`, `valid text/opt-arg TeX must stay wrapped: ${input}`);
  }
});

test('syncs supported KaTeX commands and delimiters while rejecting unsupported sideset and mbox', () => {
  const accepted = [
    '\\left\\lbrace x \\right\\rbrace = \\frac{1}{2}',
    '\\left\\lbrack x \\right\\rbrack = \\frac{1}{2}',
    'f \\colon X \\to Y, \\quad f(x) = \\frac{1}{x}',
    'a \\leqslant \\frac{b}{c} \\geqslant d = 1',
    'x \\lesssim \\frac{1}{2}, \\quad y \\gtrsim \\frac{1}{2}',
    'p \\nmid n, \\quad A \\nsubseteq B, \\quad x = \\frac{1}{2}',
    'A \\leadsto B \\twoheadrightarrow C = \\frac{1}{2}',
    'A \\xhookrightarrow{f} B \\xRightarrow{g} C \\xmapsto{h} D = \\frac{1}{2}',
    'x \\in \\R, \\quad n \\in \\N, \\quad k \\in \\Z, \\quad y = \\frac{1}{x}',
    '\\varlimsup_{n \\to \\infty} a_n = \\frac{1}{2}',
    '\\overbracket{a + b}^{n} + \\underbracket{c + d}_{m} = \\frac{1}{2}',
    '\\widecheck{f}(x) + \\sout{y} + \\llap{a} + \\rlap{b} = \\frac{1}{2}',
    'A^\\intercal B + x^{\\backprime} = \\frac{1}{2}',
    'X \\thicksim \\mathcal{N}(0, 1), \\quad P \\nRightarrow Q, \\quad y = \\frac{1}{2}',
    'G \\ltimes H \\rtimes K = \\frac{1}{2}',
    'A \\boxplus B \\amalg C \\bigtriangledown D = \\frac{1}{2}',
    'E = \\hslash \\omega, \\quad y \\varpropto \\frac{1}{x}',
    'a \\nless b, \\quad A \\diagup B, \\quad x \\blacktriangle y, \\quad \\lozenge p = \\frac{1}{2}',
  ];
  for (const input of accepted) {
    assert.equal(kit.fenceBareMath(input, false, kit.validateBareDisplayTex), `$$\n${input}\n$$`, `supported KaTeX command must stay wrapped: ${input}`);
  }
  const rejected = [
    '\\sideset{_a^b}{_c^d}\\sum_{i=1}^n x_i = \\frac{1}{2}',
    '\\mbox{if } x > 0, \\quad y = \\frac{1}{x}',
    '\\begin{aligned} A \\xmapsto[a & b]{c} B &= 1 \\end{aligned}',
  ];
  for (const input of rejected) {
    assert.equal(kit.fenceBareMath(input, false, kit.validateBareDisplayTex), input, `unsupported KaTeX command must stay plain text: ${input}`);
  }
});

test('shared bare-tex edge cases match across platforms', () => {
  const fixture = JSON.parse(
    readFileSync(new URL('../../../../../src/shared/yuyu/bare-tex-edges.json', import.meta.url), 'utf8'),
  );
  for (const input of fixture.accepted) {
    assert.equal(
      kit.fenceBareMath(input, false, kit.validateBareDisplayTex),
      `$$\n${input}\n$$`,
      `shared accepted edge must stay wrapped: ${input}`,
    );
  }
  for (const input of fixture.rejected) {
    assert.equal(
      kit.fenceBareMath(input, false, kit.validateBareDisplayTex),
      input,
      `shared rejected edge must stay plain text: ${input}`,
    );
  }
});
