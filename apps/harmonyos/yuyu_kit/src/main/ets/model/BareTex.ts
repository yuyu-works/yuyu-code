// Conservative fallback for bare block-level TeX paragraphs emitted without `$$` or `\[...\]`
// delimiters. 1:1 port of desktop `src/shared/markdown-bare-tex.ts` and `markdown-code-fence.ts`.

const MAX_CANDIDATE_CHARS: number = 8000;

const TOP_LEVEL_FENCE: RegExp = /^ {0,3}(`{3,}|~{3,})([^\r\n]*)\r?\n?$/;
const TRAILING_SPACES: RegExp = /^[ \t]*$/;

const DOLLAR_BLOCK_OPEN: RegExp = /^ {0,3}\$\$/;
const DOLLAR_BLOCK_CLOSE: RegExp = /\$\$[ \t]*$/;
const LIST_ITEM_LINE: RegExp = /^ {0,3}(?:[-*+]|\d{1,9}[.)])(?:[ \t]|$)/;
const BLOCKQUOTE_LINE: RegExp = /^ {0,3}>/;
const ATX_HEADING_LINE: RegExp = /^ {0,3}#{1,6}(?:[ \t]|$)/;
const SETEXT_UNDERLINE: RegExp = /^ {0,3}(?:=+|-+)[ \t]*$/;
const THEMATIC_BREAK_LINE: RegExp = /^ {0,3}(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/;
const LINK_REF_DEF_LINE: RegExp = /^ {0,3}\[[^\]]+\]:/;
const TABLE_SEPARATOR_LINE: RegExp = /^ {0,3}\|?[ \t]*:?-{1,}:?[ \t]*(?:\|[ \t]*:?-{1,}:?[ \t]*)+\|?[ \t]*$/;
const HTML_COMMENT_OPEN: RegExp = /^ {0,3}<!--/;
const HTML_RAW_BLOCK_OPEN: RegExp = /^ {0,3}<(pre|script|style)(?=[\s>]|$)/i;
const HTML_START_LINE: RegExp = /^ {0,3}(?:<!--|<!\[CDATA\[|<\?|<\/?[A-Za-z][A-Za-z0-9-]*(?:[\s/>]|$))/;

const UNESCAPED_DOLLAR_RE: RegExp = /(?:^|[^\\])(?:\\\\)*\$/;
const UNESCAPED_BRACKET_MATH_RE: RegExp = /(?:^|[^\\])(?:\\\\)*\\[[\]()]/;

const URL_SCHEME_RE: RegExp = /\b(?:https?|file|ftp|mailto):\/\//i;
const WINDOWS_DRIVE_PATH_RE: RegExp =
  /(?:^|[\s"'([{,;:=])(?:[A-Z]:\\|[a-z]:\\(?!(?:mathbb|mathcal|mathfrak|mathscr|mathbf|mathrm)\{))/;
const UNC_PATH_RE: RegExp = /(?:^|[\s"'([{,;:=])\\\\[A-Za-z0-9._-]+\\[A-Za-z0-9._$-]/;
const MARKDOWN_LINK_RE: RegExp = /\[[^\]\n]+\]\([^)\n]+\)/;
const MARKDOWN_STRONG_RE: RegExp = /\*\*|__/;
const CODE_OPERATOR_RE: RegExp = /===|!==|=>|::|->/;
const JSON_PAIR_RE: RegExp = /"[^"\n]+"\s*:/;
const HTML_TAG_RE: RegExp =
  /<!--|<\/[A-Za-z][A-Za-z0-9-]*\s*>|<(?:div|span|p|pre|code|table|tr|td|th|thead|tbody|ul|ol|li|br|hr|img|a|svg|script|style|details|summary|section|article|header|footer|h[1-6])\b[^>]*>/i;

const PROSE_LABEL_PREFIX_RE: RegExp = /(?:^|\n)[ \t]*[A-Z][a-z]{2,}[ \t]*:/;
const SENTENCE_PERIOD_WORD_RE: RegExp = /\b[A-Za-z]{3,}\.(?:\s|$)/;
const TRAILING_QUESTION_RE: RegExp = /\?[ \t]*$/;
const CONSECUTIVE_BARE_WORDS_RE: RegExp = /\b[A-Za-z]{3,}[ \t]+[A-Za-z]{3,}\b/;
const SNAKE_CASE_IDENT_RE: RegExp = /[A-Za-z]{2,}_[A-Za-z]{2,}/;
const CAMEL_CASE_IDENT_RE: RegExp = /[a-z]{2,}[A-Z][a-z]/;
const COMMAND_RE: RegExp = /\\([A-Za-z]+)/g;
const ENV_TOKEN_RE: RegExp = /\\(begin|end)\s*\{([A-Za-z*]+)\}/g;

const RELATION_RE: RegExp =
  /(?:^|[^\\])(?:\\\\)*(?:[=<>]|\\(?:leq|le|geq|ge|neq|ne|approx|equiv|cong|sim|simeq|propto|ll|gg|subset|supset|subseteq|supseteq|subsetneq|supsetneq|in|notin|ni|perp|parallel|vdash|models|asymp|doteq|triangleq|coloneqq|eqqcolon|to|gets|rightarrow|leftarrow|leftrightarrow|Rightarrow|Leftarrow|Leftrightarrow|longrightarrow|longleftarrow|longleftrightarrow|Longrightarrow|Longleftarrow|Longleftrightarrow|mapsto|longmapsto|implies|impliedby|iff)\b)/;
const SUB_SUP_RE: RegExp =
  /(?:_(?:\{[^{}\n]+\}|[A-Za-z0-9*'](?![A-Za-z])|\\[A-Za-z]+)|\^(?:\{[^{}\n]+\}|[A-Za-z0-9*']|\\[A-Za-z]+))/;
const BRACED_MATH_ARG_RE: RegExp =
  /\\(?:frac|dfrac|tfrac|cfrac|sqrt|binom|dbinom|tbinom|mathbb|mathcal|mathfrak|mathscr|mathbf|boldsymbol|bm|mathrm|mathit|mathsf|mathtt|operatorname\*?|hat|widehat|tilde|widetilde|bar|overline|underline|vec|overrightarrow|overleftarrow|dot|ddot|dddot|overbrace|underbrace|overset|underset|stackrel|boxed|cancel|bcancel|xcancel|substack)\s*(?:\[[^\]\n]*\]\s*)?\{/;
const ARITH_OR_ALIGN_RE: RegExp =
  /[+\-*/,&]|\\\\|\\(?:cdot|times|div|pm|mp|circ|oplus|otimes|cup|cap|wedge|vee|mid|qquad|quad)\b/;

const MATH_ENVIRONMENTS: Set<string> = new Set<string>([
  'aligned', 'alignedat', 'align', 'align*', 'alignat', 'alignat*',
  'gathered', 'gather', 'gather*', 'equation', 'equation*', 'split',
  'cases', 'dcases', 'rcases', 'drcases',
  'matrix', 'pmatrix', 'bmatrix', 'Bmatrix', 'vmatrix', 'Vmatrix', 'smallmatrix',
  'array', 'subarray', 'CD',
]);

const NON_AMPERSAND_ENVIRONMENTS: Set<string> = new Set<string>([
  'equation', 'equation*', 'subarray',
]);

const ENV_WITH_EXTRA_ARG: Set<string> = new Set<string>([
  'array', 'alignedat', 'alignat', 'alignat*', 'subarray',
]);

const DISALLOWED_LATEX_COMMANDS: Set<string> = new Set<string>([
  'documentclass', 'usepackage', 'newcommand', 'renewcommand', 'providecommand',
  'DeclareMathOperator', 'def', 'gdef', 'edef', 'xdef', 'let', 'futurelet',
  'section', 'subsection', 'subsubsection', 'chapter', 'paragraph', 'subparagraph',
  'title', 'author', 'date', 'maketitle', 'tableofcontents', 'footnote',
  'cite', 'citep', 'citet', 'ref', 'eqref', 'pageref', 'label',
  'include', 'input', 'bibliography', 'bibliographystyle', 'item', 'caption',
  'centering', 'emph', 'par', 'noindent', 'newpage', 'clearpage', 'vspace',
  'href', 'url', 'includegraphics', 'htmlClass', 'htmlId', 'htmlStyle', 'htmlData',
]);

const TEXT_ARG_COMMANDS: Set<string> = new Set<string>([
  'text', 'textrm', 'textbf', 'textit', 'textsf', 'texttt', 'textnormal',
  'mbox', 'hbox', 'operatorname',
  'mathrm', 'mathbf', 'mathsf', 'mathtt', 'mathit', 'mathcal', 'mathbb', 'mathfrak', 'mathscr',
  'tag', 'color', 'textcolor',
]);

const PLAIN_TEXT_ARG_COMMANDS: Set<string> = new Set<string>([
  'text', 'textrm', 'textbf', 'textit', 'textsf', 'texttt', 'textnormal',
  'hbox', 'tag', 'llap', 'rlap',
]);

const STRUCTURAL_MATH_COMMANDS_LIST: string[] = [
  'frac', 'dfrac', 'tfrac', 'cfrac', 'sqrt', 'binom', 'dbinom', 'tbinom', 'choose',
  'sum', 'prod', 'coprod', 'int', 'iint', 'iiint', 'oint', 'oiint',
  'bigcup', 'bigcap', 'bigsqcup', 'bigvee', 'bigwedge', 'bigoplus', 'bigotimes', 'bigodot', 'biguplus',
  'lim', 'limsup', 'liminf', 'overbrace', 'underbrace', 'overset', 'underset', 'stackrel',
  'boxed', 'substack',
];

const STRUCTURAL_MATH_COMMANDS: Set<string> = new Set<string>(STRUCTURAL_MATH_COMMANDS_LIST);

const OTHER_MATH_COMMANDS_LIST: string[] = [
  'sup', 'inf', 'argmax', 'argmin', 'max', 'min', 'det', 'dim', 'ker', 'gcd', 'Pr',
  'left', 'right', 'bigl', 'bigr', 'Bigl', 'Bigr', 'biggl', 'biggr', 'Biggl', 'Biggr',
  'langle', 'rangle', 'lfloor', 'rfloor', 'lceil', 'rceil', 'lvert', 'rvert', 'lVert', 'rVert', 'vert', 'Vert', 'mid',
  'hat', 'widehat', 'tilde', 'widetilde', 'bar', 'overline', 'underline',
  'vec', 'overrightarrow', 'overleftarrow', 'dot', 'ddot', 'dddot',
  'acute', 'grave', 'breve', 'check', 'cancel', 'bcancel', 'xcancel', 'not',
  'phantom', 'vphantom', 'hphantom',
  'mathbb', 'mathcal', 'mathfrak', 'mathscr', 'mathbf', 'boldsymbol', 'bm',
  'mathrm', 'mathit', 'mathsf', 'mathtt', 'operatorname',
  'displaystyle', 'textstyle', 'scriptstyle', 'limits', 'nolimits',
  'qquad', 'quad', 'enspace', 'thickspace', 'medspace', 'thinspace', 'negthinspace', 'hspace',
  'notag', 'nonumber', 'tag',
  'leq', 'le', 'geq', 'ge', 'neq', 'ne', 'approx', 'equiv', 'cong', 'sim', 'simeq', 'propto', 'll', 'gg',
  'subset', 'supset', 'subseteq', 'supseteq', 'subsetneq', 'supsetneq', 'in', 'notin', 'ni',
  'perp', 'parallel', 'vdash', 'models', 'asymp', 'doteq', 'triangleq', 'coloneqq', 'eqqcolon',
  'to', 'gets', 'rightarrow', 'leftarrow', 'leftrightarrow', 'Rightarrow', 'Leftarrow', 'Leftrightarrow',
  'longrightarrow', 'longleftarrow', 'longleftrightarrow', 'Longrightarrow', 'Longleftarrow', 'Longleftrightarrow',
  'mapsto', 'longmapsto', 'implies', 'impliedby', 'iff',
  'uparrow', 'downarrow', 'updownarrow', 'nearrow', 'searrow', 'swarrow', 'nwarrow',
  'cdot', 'cdots', 'ldots', 'vdots', 'ddots', 'dots',
  'times', 'div', 'pm', 'mp', 'circ', 'bullet', 'star', 'ast',
  'oplus', 'ominus', 'otimes', 'oslash', 'odot',
  'cup', 'cap', 'setminus', 'smallsetminus', 'vee', 'wedge', 'lor', 'land', 'lnot', 'neg',
  'forall', 'exists', 'nexists', 'emptyset', 'varnothing', 'infty', 'partial', 'nabla',
  'triangle', 'angle', 'measuredangle', 'sphericalangle', 'degree', 'prime', 'hbar', 'ell', 'wp',
  'Re', 'Im', 'aleph', 'beth', 'therefore', 'because', 'surd', 'top', 'bot',
  'flat', 'natural', 'sharp', 'dagger', 'ddagger', 'wr', 'diamond', 'bigcirc', 'triangleleft', 'triangleright',
  'alpha', 'beta', 'gamma', 'delta', 'epsilon', 'varepsilon', 'zeta', 'eta', 'theta', 'vartheta',
  'iota', 'kappa', 'varkappa', 'lambda', 'mu', 'nu', 'xi', 'pi', 'varpi', 'rho', 'varrho',
  'sigma', 'varsigma', 'tau', 'upsilon', 'phi', 'varphi', 'chi', 'psi', 'omega',
  'Gamma', 'Delta', 'Theta', 'Lambda', 'Xi', 'Pi', 'Sigma', 'Upsilon', 'Phi', 'Psi', 'Omega',
  'sin', 'cos', 'tan', 'cot', 'sec', 'csc', 'arcsin', 'arccos', 'arctan', 'sinh', 'cosh', 'tanh', 'coth',
  'log', 'ln', 'lg', 'exp', 'arg', 'deg', 'hom', 'bmod', 'pmod', 'pod',
];

const MATH_COMMANDS: Set<string> = new Set<string>(
  STRUCTURAL_MATH_COMMANDS_LIST.concat(OTHER_MATH_COMMANDS_LIST),
);

const ALLOWED_BARE_MATH_WORDS: Set<string> = new Set<string>([
  'sin', 'cos', 'tan', 'cot', 'sec', 'csc', 'sinh', 'cosh', 'tanh', 'arcsin', 'arccos', 'arctan',
  'log', 'ln', 'lg', 'exp', 'lim', 'limsup', 'liminf', 'min', 'max', 'argmin', 'argmax',
  'sup', 'inf', 'det', 'dim', 'ker', 'deg', 'gcd', 'lcm', 'mod', 'arg', 'sgn', 'tr', 'diag', 'rank', 'span',
  'Re', 'Im', 'Pr', 'Var', 'Cov', 'Corr',
  'dx', 'dy', 'dz', 'dt', 'du', 'dv', 'dr', 'ds', 'dw', 'dV', 'dS', 'dA', 'dL', 'dp', 'dq',
]);

const PROSE_STOPWORDS: Set<string> = new Set<string>([
  'the', 'this', 'that', 'these', 'those', 'is', 'are', 'was', 'were', 'been', 'being',
  'have', 'has', 'had', 'can', 'could', 'will', 'would', 'should', 'shall', 'may', 'might', 'must',
  'use', 'using', 'used', 'write', 'writing', 'written', 'note', 'example',
  'here', 'where', 'when', 'while', 'which', 'what', 'who', 'how', 'why',
  'with', 'without', 'from', 'into', 'onto', 'about', 'after', 'before', 'between', 'through', 'during', 'under', 'over',
  'then', 'than', 'there', 'their', 'they', 'them', 'you', 'your', 'our',
  'not', 'but', 'and', 'or', 'in', 'of', 'to', 'for',
  'because', 'since', 'therefore', 'thus', 'hence', 'however',
  'represents', 'renders', 'means', 'shows', 'gives', 'equals', 'contains', 'returns', 'takes', 'makes', 'sets',
  'check', 'please', 'latex', 'tex', 'katex', 'mathjax', 'markdown', 'tutorial', 'tutorials',
  'formula', 'formulas', 'equation', 'equations',
  'const', 'var', 'let', 'function', 'return', 'import', 'export', 'class', 'struct', 'enum', 'interface', 'type',
  'public', 'private', 'static', 'async', 'await', 'true', 'false', 'null', 'undefined',
  'print', 'printf', 'echo', 'grep', 'sed', 'awk', 'curl', 'sudo', 'chmod', 'mkdir',
]);

const EXTRA_KATEX_COMMANDS_LIST: string[] = [
  'begin', 'end', 'middle', 'big', 'Big', 'bigg', 'Bigg', 'bigm', 'Bigm', 'biggm', 'Biggm',
  'rm', 'bf', 'it', 'sf', 'tt', 'cal', 'frak', 'Bbb', 'bold',
  'mathord', 'mathop', 'mathbin', 'mathrel', 'mathopen', 'mathclose', 'mathpunct', 'mathinner',
  'scriptscriptstyle', 'mod', 'dotsb', 'dotsc', 'dotsi', 'dotsm', 'dotso',
  'Uparrow', 'Downarrow', 'Updownarrow', 'backslash',
  'lgroup', 'rgroup', 'lmoustache', 'rmoustache', 'ulcorner', 'urcorner', 'llcorner', 'lrcorner',
  'imath', 'jmath', 'complement', 'square', 'blacksquare',
  'prec', 'succ', 'preceq', 'succeq', 'sqsubset', 'sqsupset', 'sqsubseteq', 'sqsupseteq',
  'nparallel', 'dashv', 'vDash', 'Vdash', 'nvdash', 'nvDash', 'bowtie', 'Join', 'smile', 'frown',
  'hookrightarrow', 'hookleftarrow', 'rightharpoonup', 'rightharpoondown', 'leftharpoonup', 'leftharpoondown',
  'rightleftharpoons', 'leftrightharpoons', 'xrightarrow', 'xleftarrow', 'xleftrightarrow',
  'genfrac', 'atop', 'over', 'above', 'brace', 'brack', 'oiiint', 'intop', 'smallint',
  'overleftrightarrow', 'underleftarrow', 'underrightarrow', 'underleftrightarrow', 'mathring',
  'hline', 'hdashline', 'cr', 'newline', 'kern', 'mkern', 'mskip', 'smash', 'mathclap',
  'tiny', 'scriptsize', 'footnotesize', 'small', 'normalsize', 'large', 'Large', 'LARGE', 'huge', 'Huge',
  'mathstrut', 'vcenter', 'raisebox', 'rule', 'colorbox', 'fcolorbox', 'negmedspace', 'negthickspace',
  'lbrace', 'rbrace', 'lbrack', 'rbrack',
  'colon', 'leqslant', 'geqslant', 'nless', 'lesssim', 'gtrsim', 'nsubseteq', 'nmid',
  'xhookrightarrow', 'xRightarrow', 'xmapsto', 'leadsto', 'twoheadrightarrow',
  'llap', 'rlap', 'mathllap', 'sout', 'overbracket', 'underbracket', 'widecheck',
  'boxplus', 'ltimes', 'rtimes', 'varpropto', 'diagup', 'blacktriangle', 'lozenge', 'hslash',
  'R', 'N', 'Z', 'varlimsup', 'bigtriangledown', 'amalg', 'intercal', 'backprime', 'thicksim', 'nRightarrow',
];

const KNOWN_KATEX_COMMANDS: Set<string> = new Set<string>(
  STRUCTURAL_MATH_COMMANDS_LIST
    .concat(OTHER_MATH_COMMANDS_LIST)
    .concat([
      'text', 'textrm', 'textbf', 'textit', 'textsf', 'texttt', 'textnormal',
      'hbox', 'color', 'textcolor',
    ])
    .concat(EXTRA_KATEX_COMMANDS_LIST),
);

const TWO_ARG_COMMANDS: Set<string> = new Set<string>([
  'frac', 'dfrac', 'tfrac', 'cfrac', 'binom', 'dbinom', 'tbinom', 'overset', 'underset', 'stackrel',
]);

const ONE_ARG_COMMANDS: Set<string> = new Set<string>([
  'sqrt', 'hat', 'widehat', 'tilde', 'widetilde', 'bar', 'overline', 'underline',
  'vec', 'overrightarrow', 'overleftarrow', 'dot', 'ddot', 'dddot',
  'overbrace', 'underbrace', 'overbracket', 'underbracket', 'widecheck', 'sout',
  'boxed', 'cancel', 'bcancel', 'xcancel', 'substack',
  'phantom', 'vphantom', 'hphantom', 'smash', 'mathclap', 'mathllap',
  'xrightarrow', 'xleftarrow', 'xleftrightarrow', 'xhookrightarrow', 'xRightarrow', 'xmapsto',
  'mathrm', 'mathbf', 'mathsf', 'mathtt', 'mathit', 'mathcal', 'mathbb', 'mathfrak', 'mathscr',
  'bold', 'Bbb', 'frak', 'boldsymbol', 'bm', 'operatorname',
]);

const BARE_SCRIPT_ONE_ARG_COMMANDS: Set<string> = new Set<string>([
  'mathrm', 'mathbf', 'mathsf', 'mathtt', 'mathit', 'mathcal', 'mathbb', 'mathfrak', 'mathscr',
  'bold', 'Bbb', 'frak', 'dddot',
]);

const BARE_SCRIPT_TWO_ARG_COMMANDS: Set<string> = new Set<string>([
  'frac', 'dfrac', 'tfrac', 'cfrac', 'binom', 'dbinom', 'tbinom',
]);

const BARE_SCRIPT_TEXT_COMMANDS: Set<string> = new Set<string>([
  'text', 'textrm', 'textbf', 'textit', 'textsf', 'texttt', 'textnormal',
]);

const NON_BARE_SCRIPT_COMMANDS: Set<string> = new Set<string>([
  'acute', 'grave', 'breve', 'check', 'mathring',
  'overleftrightarrow', 'underleftarrow', 'underrightarrow', 'underleftrightarrow',
  'mathord', 'mathop', 'mathbin', 'mathrel', 'mathopen', 'mathclose', 'mathpunct', 'mathinner',
  'varlimsup',
  'vcenter', 'colorbox', 'fcolorbox', 'raisebox', 'rule',
  'hspace', 'kern', 'mkern', 'mskip', 'genfrac',
  'rm', 'bf', 'it', 'sf', 'tt', 'cal',
  'displaystyle', 'textstyle', 'scriptstyle', 'scriptscriptstyle',
  'tiny', 'scriptsize', 'footnotesize', 'small', 'normalsize', 'large', 'Large', 'LARGE', 'huge', 'Huge',
  'big', 'Big', 'bigg', 'Bigg', 'bigl', 'bigr', 'Bigl', 'Bigr', 'biggl', 'biggr', 'Biggl', 'Biggr',
  'bigm', 'Bigm', 'biggm', 'Biggm', 'middle', 'hline', 'hdashline', 'cr', 'newline', 'notag', 'nonumber',
  'qquad', 'quad', 'enspace', 'thickspace', 'medspace', 'thinspace', 'negthinspace', 'negmedspace', 'negthickspace',
  'choose', 'atop', 'over', 'above', 'brace', 'brack',
]);

const OPT_BRACKET_ARG_COMMANDS: Set<string> = new Set<string>([
  'sqrt', 'smash', 'xrightarrow', 'xleftarrow', 'xleftrightarrow', 'xhookrightarrow', 'xRightarrow', 'xmapsto',
]);

const DELIMITER_COMMANDS: Set<string> = new Set<string>([
  'langle', 'rangle', 'lfloor', 'rfloor', 'lceil', 'rceil',
  'lbrace', 'rbrace', 'lbrack', 'rbrack',
  'lvert', 'rvert', 'lVert', 'rVert', 'vert', 'Vert',
  'uparrow', 'downarrow', 'updownarrow', 'Uparrow', 'Downarrow', 'Updownarrow',
  'backslash', 'lgroup', 'rgroup', 'lmoustache', 'rmoustache',
  'ulcorner', 'urcorner', 'llcorner', 'lrcorner',
]);

type HtmlBlockKind = 'comment' | 'pre' | 'script' | 'style';

function openingFence(line: string): string | null {
  const match = TOP_LEVEL_FENCE.exec(line);
  if (match === null) return null;
  const marker = match[1];
  const info = match[2];
  if (marker[0] === '`' && info.includes('`')) return null;
  return marker;
}

function closesFence(line: string, fence: string): boolean {
  const match = TOP_LEVEL_FENCE.exec(line);
  return (
    match !== null &&
    match[1][0] === fence[0] &&
    match[1].length >= fence.length &&
    TRAILING_SPACES.test(match[2])
  );
}

function indentOf(line: string): number {
  let width = 0;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === ' ') width += 1;
    else if (ch === '\t') width += 4 - (width % 4);
    else break;
  }
  return width;
}

function opensDollarBlock(body: string): boolean {
  const open = DOLLAR_BLOCK_OPEN.exec(body);
  if (open === null) return false;
  return !body.slice(open[0].length).includes('$$');
}

function closesDollarBlock(body: string): boolean {
  return DOLLAR_BLOCK_CLOSE.test(body);
}

function opensHtmlBlock(body: string): HtmlBlockKind | null {
  if (HTML_COMMENT_OPEN.test(body)) {
    return body.includes('-->') ? null : 'comment';
  }
  const match = HTML_RAW_BLOCK_OPEN.exec(body);
  if (match === null) return null;
  const tag = match[1].toLowerCase() as 'pre' | 'script' | 'style';
  return new RegExp(`</${tag}\\s*>`, 'i').test(body) ? null : tag;
}

function closesHtmlBlock(body: string, kind: HtmlBlockKind): boolean {
  if (kind === 'comment') return body.includes('-->');
  return new RegExp(`</${kind}\\s*>`, 'i').test(body);
}

function isAsciiLetter(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function hasCjkOrFullwidth(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const cp = text.codePointAt(i) ?? 0;
    if (cp > 0xffff) i++;
    if (
      (cp >= 0x4e00 && cp <= 0x9fff) ||
      (cp >= 0x3400 && cp <= 0x4dbf) ||
      (cp >= 0xf900 && cp <= 0xfaff) ||
      (cp >= 0x20000 && cp <= 0x2fa1f) ||
      (cp >= 0x30000 && cp <= 0x3347f) ||
      (cp >= 0x3040 && cp <= 0x309f) ||
      (cp >= 0x30a0 && cp <= 0x30ff) ||
      (cp >= 0x31f0 && cp <= 0x31ff) ||
      (cp >= 0xac00 && cp <= 0xd7af) ||
      (cp >= 0x1100 && cp <= 0x11ff) ||
      (cp >= 0x3130 && cp <= 0x318f) ||
      (cp >= 0x2018 && cp <= 0x201f) ||
      cp === 0x3001 ||
      cp === 0x3002 ||
      cp === 0x3005 ||
      cp === 0x3007 ||
      (cp >= 0x3008 && cp <= 0x3011) ||
      (cp >= 0x3014 && cp <= 0x301b) ||
      (cp >= 0xff01 && cp <= 0xff0f) ||
      (cp >= 0xff1a && cp <= 0xff20) ||
      (cp >= 0xff3b && cp <= 0xff40) ||
      (cp >= 0xff5b && cp <= 0xff9f)
    ) {
      return true;
    }
  }
  return false;
}

function codePointStep(text: string, index: number): number {
  if (index >= text.length) return 0;
  return (text.codePointAt(index) ?? 0) > 0xffff ? 2 : 1;
}

function skipPercentComment(text: string, start: number, end: number): number {
  let i = start + 1;
  while (i < end && text[i] !== '\n') i += 1;
  if (i < end && text[i] === '\n') i += 1;
  return i;
}

function skipWsAndComments(text: string, start: number): number {
  let i = start;
  while (i < text.length) {
    const ch = text[i];
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
      i += 1;
    } else if (ch === '%') {
      i = skipPercentComment(text, i, text.length);
    } else {
      break;
    }
  }
  return i;
}

function hasUnescapedHash(text: string, start: number, end: number): boolean {
  let i = start;
  while (i < end) {
    const ch = text[i];
    if (ch === '\\') {
      i += i + 1 < end ? 1 + codePointStep(text, i + 1) : 1;
      continue;
    }
    if (ch === '%') {
      i = skipPercentComment(text, i, end);
      continue;
    }
    if (ch === '#' || ch === '&') return true;
    i += codePointStep(text, i);
  }
  return false;
}

function hasDisallowedTextLapContent(text: string, start: number, end: number): boolean {
  let i = start;
  while (i < end) {
    const ch = text[i];
    if (ch === '\\') {
      if (i + 1 >= end) return true;
      const next = text[i + 1];
      if (next === '\\' || isAsciiLetter(text.charCodeAt(i + 1))) return true;
      i += 1 + codePointStep(text, i + 1);
      continue;
    }
    if (ch === '%') {
      i = skipPercentComment(text, i, end);
      continue;
    }
    if (ch === '#' || ch === '&' || ch === '$' || ch === '^' || ch === '_') return true;
    i += codePointStep(text, i);
  }
  return false;
}

function skipBalancedBraces(text: string, start: number): number {
  if (start >= text.length || text[start] !== '{') return -1;
  let depth = 0;
  let i = start;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '\\') {
      i += i + 1 < text.length ? 1 + codePointStep(text, i + 1) : 1;
      continue;
    }
    if (ch === '%') {
      i = skipPercentComment(text, i, text.length);
      continue;
    }
    if (ch === '{') {
      depth += 1;
      i += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return i + 1;
      i += 1;
    } else {
      i += codePointStep(text, i);
    }
  }
  return -1;
}

function skipOptionalBracketArg(text: string, start: number): number {
  const i = skipWsAndComments(text, start);
  if (i >= text.length || text[i] !== '[') return start;
  let braceDepth = 0;
  let j = i + 1;
  while (j < text.length) {
    const ch = text[j];
    if (ch === '\\') {
      j += j + 1 < text.length ? 1 + codePointStep(text, j + 1) : 1;
      continue;
    }
    if (ch === '%') {
      j = skipPercentComment(text, j, text.length);
      continue;
    }
    if (ch === '{') {
      braceDepth += 1;
      j += 1;
    } else if (ch === '}') {
      if (braceDepth > 0) braceDepth -= 1;
      j += 1;
    } else if (ch === ']' && braceDepth === 0) {
      return j + 1;
    } else {
      j += codePointStep(text, j);
    }
  }
  return -1;
}

function readTexArgEnd(text: string, start: number): number {
  const i = skipWsAndComments(text, start);
  if (i >= text.length) return -1;
  const ch = text[i];
  if (ch === '}' || ch === '&') return -1;
  if (ch === '{') return skipBalancedBraces(text, i);
  if (ch === '\\') {
    if (i + 1 >= text.length) return -1;
    const next = text[i + 1];
    if (next === '\\') return -1;
    if (isAsciiLetter(text.charCodeAt(i + 1))) {
      let j = i + 1;
      while (j < text.length && isAsciiLetter(text.charCodeAt(j))) j++;
      return j;
    }
    return i + 1 + codePointStep(text, i + 1);
  }
  return i + codePointStep(text, i);
}

function readDelimiterEnd(text: string, start: number): number {
  const i = skipWsAndComments(text, start);
  if (i >= text.length) return -1;
  const ch = text[i];
  if (ch === '(' || ch === ')' || ch === '[' || ch === ']' || ch === '.' || ch === '|' || ch === '/' || ch === '<' || ch === '>') {
    return i + 1;
  }
  if (ch === '\\') {
    if (i + 1 >= text.length) return -1;
    const next = text[i + 1];
    if (next === '{' || next === '}' || next === '|' || next === '\\') return i + 2;
    if (isAsciiLetter(text.charCodeAt(i + 1))) {
      let j = i + 1;
      while (j < text.length && isAsciiLetter(text.charCodeAt(j))) j++;
      const cmd = text.slice(i + 1, j);
      return DELIMITER_COMMANDS.has(cmd) ? j : -1;
    }
  }
  return -1;
}

function stripTexForProseCheck(tex: string): string {
  let out = '';
  let i = 0;
  while (i < tex.length) {
    const ch = tex[i];
    if (ch === '\\') {
      let j = i + 1;
      while (j < tex.length && isAsciiLetter(tex.charCodeAt(j))) j += 1;
      if (j === i + 1) {
        out += ' ';
        i += i + 1 < tex.length ? 1 + codePointStep(tex, i + 1) : 1;
        continue;
      }
      const cmd = tex.slice(i + 1, j);
      out += ' ';
      i = j;
      if ((cmd === 'operatorname' || cmd === 'tag') && i < tex.length && tex[i] === '*') i += 1;
      if (cmd === 'begin' || cmd === 'end') {
        while (i < tex.length && (tex[i] === ' ' || tex[i] === '\t')) i += 1;
        const closeEnv = skipBalancedBraces(tex, i);
        if (closeEnv !== -1) {
          const envName = tex.slice(i + 1, closeEnv - 1).trim();
          i = closeEnv;
          if (cmd === 'begin' && ENV_WITH_EXTRA_ARG.has(envName)) {
            while (i < tex.length && (tex[i] === ' ' || tex[i] === '\t')) i += 1;
            const closeExtra = skipBalancedBraces(tex, i);
            if (closeExtra !== -1) i = closeExtra;
          }
        }
        continue;
      }
      if (TEXT_ARG_COMMANDS.has(cmd)) {
        while (i < tex.length && (tex[i] === ' ' || tex[i] === '\t')) i += 1;
        const closeArg = skipBalancedBraces(tex, i);
        if (closeArg !== -1) i = closeArg;
      }
      continue;
    }
    if ((ch === '_' || ch === '^') && i + 1 < tex.length && tex[i + 1] === '{') {
      const closeGroup = skipBalancedBraces(tex, i + 1);
      if (closeGroup !== -1) {
        const inner = tex.slice(i + 2, closeGroup - 1);
        if (/^[A-Za-z0-9,+-]+$/.test(inner)) {
          out += ' ';
          i = closeGroup;
          continue;
        }
      }
    }
    const step = codePointStep(tex, i);
    out += tex.slice(i, i + step);
    i += step;
  }
  return out;
}

function inspectEnvironments(tex: string): 'none' | 'matched' | 'invalid' {
  const stack: string[] = [];
  let matched = 0;
  ENV_TOKEN_RE.lastIndex = 0;
  let match: RegExpExecArray | null = ENV_TOKEN_RE.exec(tex);
  while (match !== null) {
    const kind = match[1];
    const name = match[2];
    if (!MATH_ENVIRONMENTS.has(name)) return 'invalid';
    if (kind === 'begin') {
      stack.push(name);
    } else {
      if (stack.length === 0 || stack[stack.length - 1] !== name) return 'invalid';
      stack.pop();
      matched += 1;
    }
    match = ENV_TOKEN_RE.exec(tex);
  }
  if (stack.length > 0) return 'invalid';
  return matched > 0 ? 'matched' : 'none';
}

interface EnvFrame {
  allowsAmp: boolean;
  braceDepth: number;
  leftRightDepth: number;
  optArgDepth: number;
}

interface ScriptFrame {
  hasSup: boolean;
  hasSub: boolean;
  primeRun: boolean;
  pendingScriptArgs: number;
  inBareScriptCmd: boolean;
  isScriptGroup: boolean;
}

function resetScript(frame: ScriptFrame): void {
  frame.hasSup = false;
  frame.hasSub = false;
  frame.primeRun = false;
  frame.inBareScriptCmd = false;
}

function finishAtom(frame: ScriptFrame): void {
  if (frame.pendingScriptArgs > 0) {
    frame.pendingScriptArgs -= 1;
    if (frame.pendingScriptArgs === 0) frame.inBareScriptCmd = false;
  } else {
    resetScript(frame);
  }
}

function isAllowedBareScriptEscape(ch: string): boolean {
  return (
    ch === ' ' ||
    ch === '{' ||
    ch === '}' ||
    ch === '&' ||
    ch === '%' ||
    ch === '#' ||
    ch === '_' ||
    ch === '|' ||
    ch === '$'
  );
}

/**
 * Synchronous structural validator for bare display TeX when KaTeX is not loaded synchronously:
 * checks brace balance, `\left`/`\right` balance, environment matching, required argument counts
 * on structural commands, and rejects unknown LaTeX commands.
 */
export function validateBareDisplayTex(tex: string): boolean {
  const trimmed = tex.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_CANDIDATE_CHARS) return false;
  if (inspectEnvironments(trimmed) === 'invalid') return false;

  let braceDepth = 0;
  const leftRightBraceDepths: number[] = [];
  const optArgEnds: number[] = [];
  const envStack: EnvFrame[] = [];
  const scriptStack: ScriptFrame[] = [
    { hasSup: false, hasSub: false, primeRun: false, pendingScriptArgs: 0, inBareScriptCmd: false, isScriptGroup: false },
  ];
  let i = 0;
  while (i < trimmed.length) {
    const ch = trimmed[i];
    const frame = scriptStack[scriptStack.length - 1];
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
      frame.primeRun = false;
      i += 1;
      continue;
    }
    if (ch === '%') {
      i = skipPercentComment(trimmed, i, trimmed.length);
      continue;
    }
    if (ch === '{') {
      const isScriptGroup = frame.pendingScriptArgs > 0;
      finishAtom(frame);
      scriptStack.push({ hasSup: false, hasSub: false, primeRun: false, pendingScriptArgs: 0, inBareScriptCmd: false, isScriptGroup });
      braceDepth += 1;
      i += 1;
      continue;
    }
    if (ch === '}') {
      if (frame.pendingScriptArgs > 0) return false;
      if (leftRightBraceDepths.length > 0 && leftRightBraceDepths[leftRightBraceDepths.length - 1] === braceDepth) {
        return false;
      }
      braceDepth -= 1;
      if (braceDepth < 0) return false;
      const popped = scriptStack.pop();
      if (popped !== undefined && !popped.isScriptGroup && scriptStack.length > 0) {
        resetScript(scriptStack[scriptStack.length - 1]);
      }
      i += 1;
      continue;
    }
    if (ch === ']' && optArgEnds.length > 0 && optArgEnds[optArgEnds.length - 1] === i) {
      if (frame.pendingScriptArgs > 0) return false;
      optArgEnds.pop();
      finishAtom(frame);
      i += 1;
      continue;
    }
    if (ch === '#') return false;
    if (ch === '&') {
      if (frame.pendingScriptArgs > 0 || envStack.length === 0) return false;
      const envTop = envStack[envStack.length - 1];
      if (
        !envTop.allowsAmp ||
        envTop.braceDepth !== braceDepth ||
        envTop.leftRightDepth !== leftRightBraceDepths.length ||
        envTop.optArgDepth !== optArgEnds.length
      ) {
        return false;
      }
      resetScript(frame);
      i += 1;
      continue;
    }
    if (ch === '^' || ch === '_') {
      if (frame.pendingScriptArgs > 0) return false;
      if (ch === '^') {
        if (frame.hasSup && !frame.primeRun) return false;
        frame.hasSup = true;
      } else {
        if (frame.hasSub) return false;
        frame.hasSub = true;
      }
      frame.primeRun = false;
      frame.pendingScriptArgs = 1;
      i += 1;
      continue;
    }
    if (ch === '\'') {
      if (frame.pendingScriptArgs > 0 || (frame.hasSup && !frame.primeRun)) return false;
      frame.hasSup = true;
      frame.primeRun = true;
      i += 1;
      continue;
    }
    if (ch === '\\') {
      if (i + 1 >= trimmed.length) return false;
      if (!isAsciiLetter(trimmed.charCodeAt(i + 1))) {
        if (frame.pendingScriptArgs > 0 && !isAllowedBareScriptEscape(trimmed[i + 1])) return false;
        finishAtom(frame);
        i += 1 + codePointStep(trimmed, i + 1);
        continue;
      }
      let j = i + 1;
      while (j < trimmed.length && isAsciiLetter(trimmed.charCodeAt(j))) j += 1;
      const cmd = trimmed.slice(i + 1, j);
      if (DISALLOWED_LATEX_COMMANDS.has(cmd) || !KNOWN_KATEX_COMMANDS.has(cmd)) return false;
      const wasScriptArg = frame.pendingScriptArgs > 0;
      i = j;

      if (cmd === 'limits' || cmd === 'nolimits') {
        if (wasScriptArg) return false;
        frame.primeRun = false;
        continue;
      }
      if (cmd === 'left') {
        if (wasScriptArg) return false;
        const delimEnd = readDelimiterEnd(trimmed, i);
        if (delimEnd === -1) return false;
        leftRightBraceDepths.push(braceDepth);
        resetScript(frame);
        i = delimEnd;
        continue;
      }
      if (cmd === 'right') {
        if (wasScriptArg) return false;
        const delimEnd = readDelimiterEnd(trimmed, i);
        if (delimEnd === -1) return false;
        if (leftRightBraceDepths.length === 0 || leftRightBraceDepths[leftRightBraceDepths.length - 1] !== braceDepth) {
          return false;
        }
        leftRightBraceDepths.pop();
        resetScript(frame);
        i = delimEnd;
        continue;
      }
      if (cmd === 'begin' || cmd === 'end') {
        if (wasScriptArg) return false;
        i = skipWsAndComments(trimmed, i);
        const closeEnv = skipBalancedBraces(trimmed, i);
        if (closeEnv === -1) return false;
        const envName = trimmed.slice(i + 1, closeEnv - 1).trim();
        if (!MATH_ENVIRONMENTS.has(envName)) return false;
        i = closeEnv;
        if (cmd === 'begin') {
          if (ENV_WITH_EXTRA_ARG.has(envName)) {
            i = skipWsAndComments(trimmed, i);
            const closeExtra = skipBalancedBraces(trimmed, i);
            if (closeExtra === -1) return false;
            i = closeExtra;
          }
          envStack.push({
            allowsAmp: !NON_AMPERSAND_ENVIRONMENTS.has(envName),
            braceDepth,
            leftRightDepth: leftRightBraceDepths.length,
            optArgDepth: optArgEnds.length,
          });
        } else {
          const envTop = envStack.pop();
          if (
            envTop === undefined ||
            envTop.braceDepth !== braceDepth ||
            envTop.leftRightDepth !== leftRightBraceDepths.length ||
            envTop.optArgDepth !== optArgEnds.length
          ) {
            return false;
          }
        }
        resetScript(frame);
        continue;
      }
      if (PLAIN_TEXT_ARG_COMMANDS.has(cmd)) {
        if (wasScriptArg && (frame.inBareScriptCmd || !BARE_SCRIPT_TEXT_COMMANDS.has(cmd))) return false;
        if (cmd === 'tag' && i < trimmed.length && trimmed[i] === '*') i += 1;
        const scan = skipWsAndComments(trimmed, i);
        if (scan < trimmed.length && trimmed[scan] === '{') {
          const closeArg = skipBalancedBraces(trimmed, scan);
          if (closeArg === -1) return false;
          if (hasUnescapedHash(trimmed, scan + 1, closeArg - 1)) return false;
          if ((cmd === 'llap' || cmd === 'rlap') && hasDisallowedTextLapContent(trimmed, scan + 1, closeArg - 1)) {
            return false;
          }
          i = closeArg;
          finishAtom(frame);
          continue;
        }
        if (scan >= trimmed.length || trimmed[scan] === '#') return false;
        if (cmd === 'llap' || cmd === 'rlap') {
          const next = trimmed[scan];
          if (next === '\\' || next === '$' || next === '^' || next === '_' || next === '&' || next === '}') return false;
        }
        const argEnd = readTexArgEnd(trimmed, scan);
        if (argEnd === -1) return false;
        i = argEnd;
        finishAtom(frame);
        continue;
      }
      if (cmd === 'color') {
        if (wasScriptArg) return false;
        const scan = skipWsAndComments(trimmed, i);
        const colorEnd = skipBalancedBraces(trimmed, scan);
        if (colorEnd === -1) return false;
        i = colorEnd;
        resetScript(frame);
        continue;
      }
      if (cmd === 'textcolor') {
        if (wasScriptArg) return false;
        const scan = skipWsAndComments(trimmed, i);
        const colorEnd = skipBalancedBraces(trimmed, scan);
        if (colorEnd === -1) return false;
        const bodyStart = skipWsAndComments(trimmed, colorEnd);
        if (skipBalancedBraces(trimmed, bodyStart) === -1) return false;
        i = bodyStart;
        resetScript(frame);
        continue;
      }
      if (TWO_ARG_COMMANDS.has(cmd)) {
        if (wasScriptArg && (frame.inBareScriptCmd || !BARE_SCRIPT_TWO_ARG_COMMANDS.has(cmd))) return false;
        let scan = i;
        if (cmd === 'stackrel') {
          scan = skipOptionalBracketArg(trimmed, scan);
          if (scan === -1) return false;
        }
        const firstEnd = readTexArgEnd(trimmed, scan);
        if (firstEnd === -1) return false;
        const secondEnd = readTexArgEnd(trimmed, firstEnd);
        if (secondEnd === -1) return false;
        if (wasScriptArg) {
          frame.pendingScriptArgs += 1;
          frame.inBareScriptCmd = true;
        } else {
          resetScript(frame);
        }
        continue;
      }
      if (ONE_ARG_COMMANDS.has(cmd)) {
        if (wasScriptArg && (frame.inBareScriptCmd || !BARE_SCRIPT_ONE_ARG_COMMANDS.has(cmd))) return false;
        if (cmd === 'operatorname' && i < trimmed.length && trimmed[i] === '*') i += 1;
        let scan = i;
        if (OPT_BRACKET_ARG_COMMANDS.has(cmd)) {
          const optStart = skipWsAndComments(trimmed, scan);
          if (optStart < trimmed.length && trimmed[optStart] === '[') {
            scan = skipOptionalBracketArg(trimmed, optStart);
            if (scan === -1) return false;
            optArgEnds.push(scan - 1);
          }
        }
        const argEnd = readTexArgEnd(trimmed, scan);
        if (argEnd === -1) return false;
        if (wasScriptArg) {
          frame.inBareScriptCmd = true;
        } else {
          resetScript(frame);
        }
        continue;
      }
      if (wasScriptArg && NON_BARE_SCRIPT_COMMANDS.has(cmd)) return false;
      finishAtom(frame);
      continue;
    }
    finishAtom(frame);
    i += codePointStep(trimmed, i);
  }

  return (
    braceDepth === 0 &&
    leftRightBraceDepths.length === 0 &&
    optArgEnds.length === 0 &&
    envStack.length === 0 &&
    scriptStack[0].pendingScriptArgs === 0
  );
}

/**
 * Returns whether a standalone Markdown paragraph satisfies high-confidence multi-signal bare-TeX
 * criteria (before TeX validation).
 */
export function isBareMathParagraph(paragraph: string): boolean {
  const trimmed = paragraph.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_CANDIDATE_CHARS) return false;
  if (!trimmed.includes('\\')) return false;

  if (trimmed.includes('`')) return false;
  if (UNESCAPED_DOLLAR_RE.test(trimmed)) return false;
  if (UNESCAPED_BRACKET_MATH_RE.test(trimmed)) return false;
  if (URL_SCHEME_RE.test(trimmed)) return false;
  if (WINDOWS_DRIVE_PATH_RE.test(trimmed)) return false;
  if (UNC_PATH_RE.test(trimmed)) return false;
  if (MARKDOWN_LINK_RE.test(trimmed)) return false;
  if (MARKDOWN_STRONG_RE.test(trimmed)) return false;
  if (CODE_OPERATOR_RE.test(trimmed)) return false;
  if (JSON_PAIR_RE.test(trimmed)) return false;
  if (HTML_TAG_RE.test(trimmed)) return false;

  const envState = inspectEnvironments(trimmed);
  if (envState === 'invalid') return false;

  const rawLines = trimmed.split(/\r?\n/);
  const firstLine = rawLines[0];
  if (
    ATX_HEADING_LINE.test(firstLine) ||
    LIST_ITEM_LINE.test(firstLine) ||
    LINK_REF_DEF_LINE.test(firstLine) ||
    HTML_START_LINE.test(firstLine)
  ) {
    return false;
  }
  for (let i = 0; i < rawLines.length; i++) {
    const line = rawLines[i];
    if (BLOCKQUOTE_LINE.test(line)) return false;
    if (THEMATIC_BREAK_LINE.test(line)) return false;
    if (TABLE_SEPARATOR_LINE.test(line)) return false;
    if (i > 0 && SETEXT_UNDERLINE.test(line)) return false;
    if (i > 0 && envState === 'none' && LIST_ITEM_LINE.test(line)) return false;
  }

  let mathCmdCount = 0;
  let structuralCmdCount = 0;
  COMMAND_RE.lastIndex = 0;
  let cmdMatch: RegExpExecArray | null = COMMAND_RE.exec(trimmed);
  while (cmdMatch !== null) {
    const cmd = cmdMatch[1];
    if (DISALLOWED_LATEX_COMMANDS.has(cmd)) return false;
    if (MATH_COMMANDS.has(cmd)) {
      mathCmdCount += 1;
      if (STRUCTURAL_MATH_COMMANDS.has(cmd)) structuralCmdCount += 1;
    }
    cmdMatch = COMMAND_RE.exec(trimmed);
  }

  if (envState === 'none' && mathCmdCount === 0) return false;

  const stripped = stripTexForProseCheck(trimmed);
  if (hasCjkOrFullwidth(stripped)) return false;
  if (PROSE_LABEL_PREFIX_RE.test(stripped)) return false;
  if (SENTENCE_PERIOD_WORD_RE.test(stripped)) return false;
  if (TRAILING_QUESTION_RE.test(stripped)) return false;
  if (CONSECUTIVE_BARE_WORDS_RE.test(stripped)) return false;
  if (SNAKE_CASE_IDENT_RE.test(stripped)) return false;
  if (CAMEL_CASE_IDENT_RE.test(stripped)) return false;

  let longBareWords = 0;
  let idx = 0;
  while (idx < stripped.length) {
    if (!isAsciiLetter(stripped.charCodeAt(idx))) {
      idx += 1;
      continue;
    }
    const start = idx;
    while (idx < stripped.length && isAsciiLetter(stripped.charCodeAt(idx))) idx += 1;
    if (idx - start < 2) continue;
    const word = stripped.slice(start, idx);
    if (ALLOWED_BARE_MATH_WORDS.has(word)) continue;
    if (PROSE_STOPWORDS.has(word.toLowerCase())) return false;
    if (word.length >= 4) {
      longBareWords += 1;
      if (longBareWords >= 3) return false;
    }
  }

  const hasRelation = RELATION_RE.test(trimmed);
  const hasSubSup = SUB_SUP_RE.test(trimmed);
  const hasBracedMathArg = BRACED_MATH_ARG_RE.test(trimmed);
  const hasArithOrAlign = ARITH_OR_ALIGN_RE.test(trimmed);

  if (envState === 'matched') {
    return hasRelation || hasSubSup || hasArithOrAlign || mathCmdCount > 0;
  }

  if (mathCmdCount >= 2 && (hasRelation || hasSubSup || hasBracedMathArg)) return true;
  if (structuralCmdCount >= 1 && (hasBracedMathArg || hasSubSup) && (hasRelation || hasArithOrAlign)) {
    return true;
  }
  if (mathCmdCount >= 1 && hasRelation && hasSubSup) return true;
  return false;
}

export interface BareMathState {
  input: string;
  live: boolean;
  output: string;
  active: boolean;
  needsValidator: boolean;
  validate: ((tex: string) => boolean) | undefined;
  settledInput: string;
  settledOutput: string;
  fence: string | null;
  inDollarBlock: boolean;
  htmlBlock: HtmlBlockKind | null;
  inList: boolean;
  blankBefore: boolean;
}

interface ScanBareMathResult {
  tailOut: string;
  needsValidator: boolean;
  settledEnd: number;
  settledTailOut: string;
  settledFence: string | null;
  settledInDollarBlock: boolean;
  settledHtmlBlock: HtmlBlockKind | null;
  settledInList: boolean;
  settledBlankBefore: boolean;
}

function splitLinesPreservingNewlines(text: string): string[] {
  const lines: string[] = [];
  let start = 0;
  while (start < text.length) {
    const nl = text.indexOf('\n', start);
    if (nl === -1) {
      lines.push(text.slice(start));
      break;
    }
    lines.push(text.slice(start, nl + 1));
    start = nl + 1;
  }
  return lines;
}

function stripLineEnding(line: string): string {
  if (line.endsWith('\r\n')) return line.slice(0, line.length - 2);
  if (line.endsWith('\n')) return line.slice(0, line.length - 1);
  return line;
}

function wrapDisplayMath(paragraphText: string): string {
  const trailing = paragraphText.endsWith('\r\n')
    ? '\r\n'
    : paragraphText.endsWith('\n')
      ? '\n'
      : '';
  const body = trailing.length > 0 ? paragraphText.slice(0, paragraphText.length - trailing.length) : paragraphText;
  return `$$\n${body}\n$$${trailing}`;
}

function scanBareMath(
  tail: string,
  live: boolean,
  initialFence: string | null,
  initialInDollarBlock: boolean,
  initialHtmlBlock: HtmlBlockKind | null,
  initialInList: boolean,
  initialBlankBefore: boolean,
  validate?: (tex: string) => boolean,
): ScanBareMathResult {
  const lines = splitLinesPreservingNewlines(tail);
  let tailOut = '';
  let needsValidator = false;
  let fence: string | null = initialFence;
  let inDollarBlock: boolean = initialInDollarBlock;
  let htmlBlock: HtmlBlockKind | null = initialHtmlBlock;
  let inList: boolean = initialInList;
  let blankBefore: boolean = initialBlankBefore;
  let consumed = 0;
  let canSettle = true;
  let settledEnd = 0;
  let settledTailOut = '';
  let settledFence: string | null = initialFence;
  let settledInDollarBlock: boolean = initialInDollarBlock;
  let settledHtmlBlock: HtmlBlockKind | null = initialHtmlBlock;
  let settledInList: boolean = initialInList;
  let settledBlankBefore: boolean = initialBlankBefore;

  const settle = (): void => {
    settledEnd = consumed;
    settledTailOut = tailOut;
    settledFence = fence;
    settledInDollarBlock = inDollarBlock;
    settledHtmlBlock = htmlBlock;
    settledInList = inList;
    settledBlankBefore = blankBefore;
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const body = stripLineEnding(line);

    if (fence !== null) {
      tailOut += line;
      consumed += line.length;
      if (closesFence(body, fence)) {
        fence = null;
        blankBefore = false;
      }
      if (canSettle && line.endsWith('\n')) settle();
      continue;
    }

    if (inDollarBlock) {
      tailOut += line;
      consumed += line.length;
      if (closesDollarBlock(body)) {
        inDollarBlock = false;
        blankBefore = false;
      }
      if (canSettle && line.endsWith('\n')) settle();
      continue;
    }

    if (htmlBlock !== null) {
      tailOut += line;
      consumed += line.length;
      if (closesHtmlBlock(body, htmlBlock)) {
        htmlBlock = null;
        blankBefore = false;
      }
      if (canSettle && line.endsWith('\n')) settle();
      continue;
    }

    if (body.trim().length === 0) {
      tailOut += line;
      consumed += line.length;
      if (line.endsWith('\n')) {
        blankBefore = true;
        if (canSettle) settle();
      } else {
        canSettle = false;
      }
      continue;
    }

    const fenceOpen = openingFence(body);
    if (fenceOpen !== null) {
      fence = fenceOpen;
      if (indentOf(body) === 0 && blankBefore) inList = false;
      blankBefore = false;
      tailOut += line;
      consumed += line.length;
      if (canSettle && line.endsWith('\n')) settle();
      continue;
    }

    if (opensDollarBlock(body)) {
      inDollarBlock = true;
      if (indentOf(body) === 0 && blankBefore) inList = false;
      blankBefore = false;
      tailOut += line;
      consumed += line.length;
      if (canSettle && line.endsWith('\n')) settle();
      continue;
    }

    const htmlOpen = opensHtmlBlock(body);
    if (htmlOpen !== null) {
      htmlBlock = htmlOpen;
      if (indentOf(body) === 0 && blankBefore) inList = false;
      blankBefore = false;
      tailOut += line;
      consumed += line.length;
      if (canSettle && line.endsWith('\n')) settle();
      continue;
    }

    const wasBlankBefore = blankBefore;
    const firstIndent = indentOf(body);
    if (LIST_ITEM_LINE.test(body)) inList = true;
    else if (firstIndent === 0 && wasBlankBefore) inList = false;

    if (!wasBlankBefore) {
      blankBefore = false;
      tailOut += line;
      consumed += line.length;
      if (canSettle && line.endsWith('\n')) settle();
      continue;
    }

    let end = i;
    while (end + 1 < lines.length) {
      const nextBody = stripLineEnding(lines[end + 1]);
      if (
        nextBody.trim().length === 0 ||
        openingFence(nextBody) !== null ||
        opensDollarBlock(nextBody) ||
        opensHtmlBlock(nextBody) !== null
      ) {
        break;
      }
      end += 1;
    }

    let rawParagraph = '';
    for (let j = i; j <= end; j++) rawParagraph += lines[j];

    const nextLine = end + 1 < lines.length ? lines[end + 1] : null;
    const nextIsCompleteBlank =
      nextLine !== null && stripLineEnding(nextLine).trim().length === 0 && nextLine.endsWith('\n');
    const atEofOrTrailingWhitespace =
      nextLine === null ||
      (end + 1 === lines.length - 1 && stripLineEnding(nextLine).trim().length === 0);

    const indentedCode = firstIndent >= 4 || (inList && firstIndent >= 2);
    const closedForConversion = nextIsCompleteBlank || (!live && atEofOrTrailingWhitespace);

    let converted = false;
    if (!indentedCode && closedForConversion && isBareMathParagraph(rawParagraph)) {
      const candidateTex = rawParagraph.trim();
      if (validate !== undefined) {
        let valid: boolean;
        try {
          valid = validate(candidateTex);
        } catch {
          valid = false;
        }
        if (valid) {
          tailOut += wrapDisplayMath(rawParagraph);
          converted = true;
        }
      } else {
        needsValidator = true;
        canSettle = false;
      }
    }

    if (!converted) {
      tailOut += rawParagraph;
    }

    consumed += rawParagraph.length;
    i = end;
    blankBefore = false;

    if (canSettle && nextIsCompleteBlank) {
      settle();
    } else if (!nextIsCompleteBlank) {
      canSettle = false;
    }
  }

  const result: ScanBareMathResult = {
    tailOut,
    needsValidator,
    settledEnd,
    settledTailOut,
    settledFence,
    settledInDollarBlock,
    settledHtmlBlock,
    settledInList,
    settledBlankBefore,
  };
  return result;
}

export function fenceBareMathIncremental(
  markdown: string,
  live: boolean,
  previous?: BareMathState,
  trustedAppend: boolean = false,
  validate?: (tex: string) => boolean,
): BareMathState {
  if (
    previous !== undefined &&
    previous.input === markdown &&
    previous.live === live &&
    previous.validate === validate
  ) {
    return previous;
  }

  if (
    previous !== undefined &&
    !previous.active &&
    previous.validate === validate &&
    markdown.length >= previous.input.length &&
    (trustedAppend || markdown.startsWith(previous.input))
  ) {
    if (markdown.indexOf('\\', previous.input.length) === -1) {
      const unchanged: BareMathState = {
        input: markdown,
        live,
        output: markdown,
        active: false,
        needsValidator: false,
        validate,
        settledInput: '',
        settledOutput: '',
        fence: null,
        inDollarBlock: false,
        htmlBlock: null,
        inList: false,
        blankBefore: true,
      };
      return unchanged;
    }
  }

  if (
    previous !== undefined &&
    previous.active &&
    previous.validate === validate &&
    previous.settledInput.length > 0 &&
    markdown.length >= previous.settledInput.length &&
    (trustedAppend || markdown.startsWith(previous.settledInput))
  ) {
    const baseOffset = previous.settledInput.length;
    const tail = markdown.slice(baseOffset);
    const scanned = scanBareMath(
      tail,
      live,
      previous.fence,
      previous.inDollarBlock,
      previous.htmlBlock,
      previous.inList,
      previous.blankBefore,
      validate,
    );
    const output = previous.settledOutput + scanned.tailOut;
    if (!live) {
      const finished: BareMathState = {
        input: markdown,
        live,
        output,
        active: true,
        needsValidator: scanned.needsValidator,
        validate,
        settledInput: '',
        settledOutput: '',
        fence: null,
        inDollarBlock: false,
        htmlBlock: null,
        inList: false,
        blankBefore: true,
      };
      return finished;
    }
    const settledInput =
      scanned.settledEnd > 0
        ? markdown.slice(0, baseOffset + scanned.settledEnd)
        : previous.settledInput;
    const settledOutput =
      scanned.settledEnd > 0
        ? previous.settledOutput + scanned.settledTailOut
        : previous.settledOutput;
    const nextLive: BareMathState = {
      input: markdown,
      live,
      output,
      active: true,
      needsValidator: scanned.needsValidator,
      validate,
      settledInput,
      settledOutput,
      fence: scanned.settledEnd > 0 ? scanned.settledFence : previous.fence,
      inDollarBlock: scanned.settledEnd > 0 ? scanned.settledInDollarBlock : previous.inDollarBlock,
      htmlBlock: scanned.settledEnd > 0 ? scanned.settledHtmlBlock : previous.htmlBlock,
      inList: scanned.settledEnd > 0 ? scanned.settledInList : previous.inList,
      blankBefore: scanned.settledEnd > 0 ? scanned.settledBlankBefore : previous.blankBefore,
    };
    return nextLive;
  }

  if (!markdown.includes('\\')) {
    const plain: BareMathState = {
      input: markdown,
      live,
      output: markdown,
      active: false,
      needsValidator: false,
      validate,
      settledInput: '',
      settledOutput: '',
      fence: null,
      inDollarBlock: false,
      htmlBlock: null,
      inList: false,
      blankBefore: true,
    };
    return plain;
  }

  const scanned = scanBareMath(markdown, live, null, false, null, false, true, validate);
  const fullState: BareMathState = {
    input: markdown,
    live,
    output: scanned.tailOut,
    active: true,
    needsValidator: scanned.needsValidator,
    validate,
    settledInput: live && scanned.settledEnd > 0 ? markdown.slice(0, scanned.settledEnd) : '',
    settledOutput: live && scanned.settledEnd > 0 ? scanned.settledTailOut : '',
    fence: live && scanned.settledEnd > 0 ? scanned.settledFence : null,
    inDollarBlock: live && scanned.settledEnd > 0 ? scanned.settledInDollarBlock : false,
    htmlBlock: live && scanned.settledEnd > 0 ? scanned.settledHtmlBlock : null,
    inList: live && scanned.settledEnd > 0 ? scanned.settledInList : false,
    blankBefore: live && scanned.settledEnd > 0 ? scanned.settledBlankBefore : true,
  };
  return fullState;
}

export function fenceBareMath(
  markdown: string,
  live: boolean,
  validate?: (tex: string) => boolean,
): string {
  return fenceBareMathIncremental(markdown, live, undefined, false, validate).output;
}
