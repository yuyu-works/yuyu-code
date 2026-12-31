package com.anzhiyu.yuyucode.android.ui.common

/**
 * Conservative fallback for bare block-level TeX paragraphs emitted without `$$` or `\[...\]`
 * delimiters. 1:1 port of desktop `src/shared/markdown-bare-tex.ts` and `markdown-code-fence.ts`.
 */
internal object BareTexFencer {
    private const val MAX_CANDIDATE_CHARS = 8_000

    private val TOP_LEVEL_FENCE = Regex("""^ {0,3}(`{3,}|~{3,})([^\r\n]*)\r?\n?$""")
    private val TRAILING_SPACES = Regex("""^[ \t]*$""")

    private val DOLLAR_BLOCK_OPEN = Regex("""^ {0,3}\$\$""")
    private val DOLLAR_BLOCK_CLOSE = Regex("""\$\$[ \t]*$""")
    private val LIST_ITEM_LINE = Regex("""^ {0,3}(?:[-*+]|\d{1,9}[.)])(?:[ \t]|$)""")
    private val BLOCKQUOTE_LINE = Regex("""^ {0,3}>""")
    private val ATX_HEADING_LINE = Regex("""^ {0,3}#{1,6}(?:[ \t]|$)""")
    private val SETEXT_UNDERLINE = Regex("""^ {0,3}(?:=+|-+)[ \t]*$""")
    private val THEMATIC_BREAK_LINE = Regex("""^ {0,3}(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$""")
    private val LINK_REF_DEF_LINE = Regex("""^ {0,3}\[[^\]]+\]:""")
    private val TABLE_SEPARATOR_LINE = Regex("""^ {0,3}\|?[ \t]*:?-{1,}:?[ \t]*(?:\|[ \t]*:?-{1,}:?[ \t]*)+\|?[ \t]*$""")
    private val HTML_COMMENT_OPEN = Regex("""^ {0,3}<!--""")
    private val HTML_RAW_BLOCK_OPEN = Regex("""^ {0,3}<(pre|script|style)(?=[\s>]|$)""", RegexOption.IGNORE_CASE)
    private val HTML_START_LINE = Regex("""^ {0,3}(?:<!--|<!\[CDATA\[|<\?|</?[A-Za-z][A-Za-z0-9-]*(?:[\s/>]|$))""")

    private val UNESCAPED_DOLLAR_RE = Regex("""(?:^|[^\\])(?:\\\\)*\$""")
    private val UNESCAPED_BRACKET_MATH_RE = Regex("""(?:^|[^\\])(?:\\\\)*\\[\[\]()]""")

    private val URL_SCHEME_RE = Regex("""\b(?:https?|file|ftp|mailto)://""", RegexOption.IGNORE_CASE)
    private val WINDOWS_DRIVE_PATH_RE = Regex(
        """(?:^|[\s"'(\[{,;:=])(?:[A-Z]:\\|[a-z]:\\(?!(?:mathbb|mathcal|mathfrak|mathscr|mathbf|mathrm)\{))""",
    )
    private val UNC_PATH_RE = Regex("""(?:^|[\s"'(\[{,;:=])\\\\[A-Za-z0-9._-]+\\[A-Za-z0-9._$-]""")
    private val MARKDOWN_LINK_RE = Regex("""\[[^\]\n]+\]\([^)\n]+\)""")
    private val MARKDOWN_STRONG_RE = Regex("""\*\*|__""")
    private val CODE_OPERATOR_RE = Regex("""===|!==|=>|::|->""")
    private val JSON_PAIR_RE = Regex(""""[^"\n]+"\s*:""")
    private val HTML_TAG_RE = Regex(
        """<!--|</[A-Za-z][A-Za-z0-9-]*\s*>|<(?:div|span|p|pre|code|table|tr|td|th|thead|tbody|ul|ol|li|br|hr|img|a|svg|script|style|details|summary|section|article|header|footer|h[1-6])\b[^>]*>""",
        RegexOption.IGNORE_CASE,
    )

    private val PROSE_LABEL_PREFIX_RE = Regex("""(?:^|\n)[ \t]*[A-Z][a-z]{2,}[ \t]*:""")
    private val SENTENCE_PERIOD_WORD_RE = Regex("""\b[A-Za-z]{3,}\.(?:\s|$)""")
    private val TRAILING_QUESTION_RE = Regex("""\?[ \t]*$""")
    private val CONSECUTIVE_BARE_WORDS_RE = Regex("""\b[A-Za-z]{3,}[ \t]+[A-Za-z]{3,}\b""")
    private val SNAKE_CASE_IDENT_RE = Regex("""[A-Za-z]{2,}_[A-Za-z]{2,}""")
    private val CAMEL_CASE_IDENT_RE = Regex("""[a-z]{2,}[A-Z][a-z]""")
    private val COMMAND_RE = Regex("""\\([A-Za-z]+)""")
    private val ENV_TOKEN_RE = Regex("""\\(begin|end)\s*\{([A-Za-z*]+)\}""")
    private val SIMPLE_SUBSCRIPT_RE = Regex("""^[A-Za-z0-9,+-]+$""")

    private val RELATION_RE = Regex(
        """(?:^|[^\\])(?:\\\\)*(?:[=<>]|\\(?:leq|le|geq|ge|neq|ne|approx|equiv|cong|sim|simeq|propto|ll|gg|subset|supset|subseteq|supseteq|subsetneq|supsetneq|in|notin|ni|perp|parallel|vdash|models|asymp|doteq|triangleq|coloneqq|eqqcolon|to|gets|rightarrow|leftarrow|leftrightarrow|Rightarrow|Leftarrow|Leftrightarrow|longrightarrow|longleftarrow|longleftrightarrow|Longrightarrow|Longleftarrow|Longleftrightarrow|mapsto|longmapsto|implies|impliedby|iff)\b)""",
    )
    private val SUB_SUP_RE = Regex(
        """(?:_(?:\{[^{}\n]+\}|[A-Za-z0-9*'](?![A-Za-z])|\\[A-Za-z]+)|\^(?:\{[^{}\n]+\}|[A-Za-z0-9*']|\\[A-Za-z]+))""",
    )
    private val BRACED_MATH_ARG_RE = Regex(
        """\\(?:frac|dfrac|tfrac|cfrac|sqrt|binom|dbinom|tbinom|mathbb|mathcal|mathfrak|mathscr|mathbf|boldsymbol|bm|mathrm|mathit|mathsf|mathtt|operatorname\*?|hat|widehat|tilde|widetilde|bar|overline|underline|vec|overrightarrow|overleftarrow|dot|ddot|dddot|overbrace|underbrace|overset|underset|stackrel|boxed|cancel|bcancel|xcancel|substack)\s*(?:\[[^\]\n]*\]\s*)?\{""",
    )
    private val ARITH_OR_ALIGN_RE = Regex(
        """[+\-*/,&]|\\\\|\\(?:cdot|times|div|pm|mp|circ|oplus|otimes|cup|cap|wedge|vee|mid|qquad|quad)\b""",
    )
    private val CLOSE_PRE_RE = Regex("""</pre\s*>""", RegexOption.IGNORE_CASE)
    private val CLOSE_SCRIPT_RE = Regex("""</script\s*>""", RegexOption.IGNORE_CASE)
    private val CLOSE_STYLE_RE = Regex("""</style\s*>""", RegexOption.IGNORE_CASE)

    private val MATH_ENVIRONMENTS = setOf(
        "aligned", "alignedat", "align", "align*", "alignat", "alignat*",
        "gathered", "gather", "gather*", "equation", "equation*", "split",
        "cases", "dcases", "rcases", "drcases",
        "matrix", "pmatrix", "bmatrix", "Bmatrix", "vmatrix", "Vmatrix", "smallmatrix",
        "array", "subarray", "CD",
    )

    private val NON_AMPERSAND_ENVIRONMENTS = setOf(
        "equation", "equation*", "subarray",
    )

    private val ENV_WITH_EXTRA_ARG = setOf(
        "array", "alignedat", "alignat", "alignat*", "subarray",
    )

    private val DISALLOWED_LATEX_COMMANDS = setOf(
        "documentclass", "usepackage", "newcommand", "renewcommand", "providecommand",
        "DeclareMathOperator", "def", "gdef", "edef", "xdef", "let", "futurelet",
        "section", "subsection", "subsubsection", "chapter", "paragraph", "subparagraph",
        "title", "author", "date", "maketitle", "tableofcontents", "footnote",
        "cite", "citep", "citet", "ref", "eqref", "pageref", "label",
        "include", "input", "bibliography", "bibliographystyle", "item", "caption",
        "centering", "emph", "par", "noindent", "newpage", "clearpage", "vspace",
        "href", "url", "includegraphics", "htmlClass", "htmlId", "htmlStyle", "htmlData",
    )

    private val TEXT_ARG_COMMANDS = setOf(
        "text", "textrm", "textbf", "textit", "textsf", "texttt", "textnormal",
        "mbox", "hbox", "operatorname",
        "mathrm", "mathbf", "mathsf", "mathtt", "mathit", "mathcal", "mathbb", "mathfrak", "mathscr",
        "tag", "color", "textcolor",
    )

    private val PLAIN_TEXT_ARG_COMMANDS = setOf(
        "text", "textrm", "textbf", "textit", "textsf", "texttt", "textnormal",
        "hbox", "tag", "llap", "rlap",
    )

    private val STRUCTURAL_MATH_COMMANDS = setOf(
        "frac", "dfrac", "tfrac", "cfrac", "sqrt", "binom", "dbinom", "tbinom", "choose",
        "sum", "prod", "coprod", "int", "iint", "iiint", "oint", "oiint",
        "bigcup", "bigcap", "bigsqcup", "bigvee", "bigwedge", "bigoplus", "bigotimes", "bigodot", "biguplus",
        "lim", "limsup", "liminf", "overbrace", "underbrace", "overset", "underset", "stackrel",
        "boxed", "substack",
    )

    private val MATH_COMMANDS = STRUCTURAL_MATH_COMMANDS + setOf(
        "sup", "inf", "argmax", "argmin", "max", "min", "det", "dim", "ker", "gcd", "Pr",
        "left", "right", "bigl", "bigr", "Bigl", "Bigr", "biggl", "biggr", "Biggl", "Biggr",
        "langle", "rangle", "lfloor", "rfloor", "lceil", "rceil", "lvert", "rvert", "lVert", "rVert", "vert", "Vert", "mid",
        "hat", "widehat", "tilde", "widetilde", "bar", "overline", "underline",
        "vec", "overrightarrow", "overleftarrow", "dot", "ddot", "dddot",
        "acute", "grave", "breve", "check", "cancel", "bcancel", "xcancel", "not",
        "phantom", "vphantom", "hphantom",
        "mathbb", "mathcal", "mathfrak", "mathscr", "mathbf", "boldsymbol", "bm",
        "mathrm", "mathit", "mathsf", "mathtt", "operatorname",
        "displaystyle", "textstyle", "scriptstyle", "limits", "nolimits",
        "qquad", "quad", "enspace", "thickspace", "medspace", "thinspace", "negthinspace", "hspace",
        "notag", "nonumber", "tag",
        "leq", "le", "geq", "ge", "neq", "ne", "approx", "equiv", "cong", "sim", "simeq", "propto", "ll", "gg",
        "subset", "supset", "subseteq", "supseteq", "subsetneq", "supsetneq", "in", "notin", "ni",
        "perp", "parallel", "vdash", "models", "asymp", "doteq", "triangleq", "coloneqq", "eqqcolon",
        "to", "gets", "rightarrow", "leftarrow", "leftrightarrow", "Rightarrow", "Leftarrow", "Leftrightarrow",
        "longrightarrow", "longleftarrow", "longleftrightarrow", "Longrightarrow", "Longleftarrow", "Longleftrightarrow",
        "mapsto", "longmapsto", "implies", "impliedby", "iff",
        "uparrow", "downarrow", "updownarrow", "nearrow", "searrow", "swarrow", "nwarrow",
        "cdot", "cdots", "ldots", "vdots", "ddots", "dots",
        "times", "div", "pm", "mp", "circ", "bullet", "star", "ast",
        "oplus", "ominus", "otimes", "oslash", "odot",
        "cup", "cap", "setminus", "smallsetminus", "vee", "wedge", "lor", "land", "lnot", "neg",
        "forall", "exists", "nexists", "emptyset", "varnothing", "infty", "partial", "nabla",
        "triangle", "angle", "measuredangle", "sphericalangle", "degree", "prime", "hbar", "ell", "wp",
        "Re", "Im", "aleph", "beth", "therefore", "because", "surd", "top", "bot",
        "flat", "natural", "sharp", "dagger", "ddagger", "wr", "diamond", "bigcirc", "triangleleft", "triangleright",
        "alpha", "beta", "gamma", "delta", "epsilon", "varepsilon", "zeta", "eta", "theta", "vartheta",
        "iota", "kappa", "varkappa", "lambda", "mu", "nu", "xi", "pi", "varpi", "rho", "varrho",
        "sigma", "varsigma", "tau", "upsilon", "phi", "varphi", "chi", "psi", "omega",
        "Gamma", "Delta", "Theta", "Lambda", "Xi", "Pi", "Sigma", "Upsilon", "Phi", "Psi", "Omega",
        "sin", "cos", "tan", "cot", "sec", "csc", "arcsin", "arccos", "arctan", "sinh", "cosh", "tanh", "coth",
        "log", "ln", "lg", "exp", "arg", "deg", "hom", "bmod", "pmod", "pod",
    )

    private val ALLOWED_BARE_MATH_WORDS = setOf(
        "sin", "cos", "tan", "cot", "sec", "csc", "sinh", "cosh", "tanh", "arcsin", "arccos", "arctan",
        "log", "ln", "lg", "exp", "lim", "limsup", "liminf", "min", "max", "argmin", "argmax",
        "sup", "inf", "det", "dim", "ker", "deg", "gcd", "lcm", "mod", "arg", "sgn", "tr", "diag", "rank", "span",
        "Re", "Im", "Pr", "Var", "Cov", "Corr",
        "dx", "dy", "dz", "dt", "du", "dv", "dr", "ds", "dw", "dV", "dS", "dA", "dL", "dp", "dq",
    )

    private val PROSE_STOPWORDS = setOf(
        "the", "this", "that", "these", "those", "is", "are", "was", "were", "been", "being",
        "have", "has", "had", "can", "could", "will", "would", "should", "shall", "may", "might", "must",
        "use", "using", "used", "write", "writing", "written", "note", "example",
        "here", "where", "when", "while", "which", "what", "who", "how", "why",
        "with", "without", "from", "into", "onto", "about", "after", "before", "between", "through", "during", "under", "over",
        "then", "than", "there", "their", "they", "them", "you", "your", "our",
        "not", "but", "and", "or", "in", "of", "to", "for",
        "because", "since", "therefore", "thus", "hence", "however",
        "represents", "renders", "means", "shows", "gives", "equals", "contains", "returns", "takes", "makes", "sets",
        "check", "please", "latex", "tex", "katex", "mathjax", "markdown", "tutorial", "tutorials",
        "formula", "formulas", "equation", "equations",
        "const", "var", "let", "function", "return", "import", "export", "class", "struct", "enum", "interface", "type",
        "public", "private", "static", "async", "await", "true", "false", "null", "undefined",
        "print", "printf", "echo", "grep", "sed", "awk", "curl", "sudo", "chmod", "mkdir",
    )

    private val KNOWN_KATEX_COMMANDS = (MATH_COMMANDS + TEXT_ARG_COMMANDS - "mbox") + setOf(
        "begin", "end", "middle", "big", "Big", "bigg", "Bigg", "bigm", "Bigm", "biggm", "Biggm",
        "rm", "bf", "it", "sf", "tt", "cal", "frak", "Bbb", "bold",
        "mathord", "mathop", "mathbin", "mathrel", "mathopen", "mathclose", "mathpunct", "mathinner",
        "scriptscriptstyle", "mod", "dotsb", "dotsc", "dotsi", "dotsm", "dotso",
        "Uparrow", "Downarrow", "Updownarrow", "backslash",
        "lgroup", "rgroup", "lmoustache", "rmoustache", "ulcorner", "urcorner", "llcorner", "lrcorner",
        "imath", "jmath", "complement", "square", "blacksquare",
        "prec", "succ", "preceq", "succeq", "sqsubset", "sqsupset", "sqsubseteq", "sqsupseteq",
        "nparallel", "dashv", "vDash", "Vdash", "nvdash", "nvDash", "bowtie", "Join", "smile", "frown",
        "hookrightarrow", "hookleftarrow", "rightharpoonup", "rightharpoondown", "leftharpoonup", "leftharpoondown",
        "rightleftharpoons", "leftrightharpoons", "xrightarrow", "xleftarrow", "xleftrightarrow",
        "genfrac", "atop", "over", "above", "brace", "brack", "oiiint", "intop", "smallint",
        "overleftrightarrow", "underleftarrow", "underrightarrow", "underleftrightarrow", "mathring",
        "hline", "hdashline", "cr", "newline", "kern", "mkern", "mskip", "smash", "mathclap",
        "tiny", "scriptsize", "footnotesize", "small", "normalsize", "large", "Large", "LARGE", "huge", "Huge",
        "mathstrut", "vcenter", "raisebox", "rule", "colorbox", "fcolorbox", "negmedspace", "negthickspace",
        "lbrace", "rbrace", "lbrack", "rbrack",
        "colon", "leqslant", "geqslant", "nless", "lesssim", "gtrsim", "nsubseteq", "nmid",
        "xhookrightarrow", "xRightarrow", "xmapsto", "leadsto", "twoheadrightarrow",
        "llap", "rlap", "mathllap", "sout", "overbracket", "underbracket", "widecheck",
        "boxplus", "ltimes", "rtimes", "varpropto", "diagup", "blacktriangle", "lozenge", "hslash",
        "R", "N", "Z", "varlimsup", "bigtriangledown", "amalg", "intercal", "backprime", "thicksim", "nRightarrow",
    )

    private val TWO_ARG_COMMANDS = setOf(
        "frac", "dfrac", "tfrac", "cfrac", "binom", "dbinom", "tbinom", "overset", "underset", "stackrel",
    )

    private val ONE_ARG_COMMANDS = setOf(
        "sqrt", "hat", "widehat", "tilde", "widetilde", "bar", "overline", "underline",
        "vec", "overrightarrow", "overleftarrow", "dot", "ddot", "dddot",
        "overbrace", "underbrace", "overbracket", "underbracket", "widecheck", "sout",
        "boxed", "cancel", "bcancel", "xcancel", "substack",
        "phantom", "vphantom", "hphantom", "smash", "mathclap", "mathllap",
        "xrightarrow", "xleftarrow", "xleftrightarrow", "xhookrightarrow", "xRightarrow", "xmapsto",
        "mathrm", "mathbf", "mathsf", "mathtt", "mathit", "mathcal", "mathbb", "mathfrak", "mathscr",
        "bold", "Bbb", "frak", "boldsymbol", "bm", "operatorname",
    )

    private val BARE_SCRIPT_ONE_ARG_COMMANDS = setOf(
        "mathrm", "mathbf", "mathsf", "mathtt", "mathit", "mathcal", "mathbb", "mathfrak", "mathscr",
        "bold", "Bbb", "frak", "dddot",
    )

    private val BARE_SCRIPT_TWO_ARG_COMMANDS = setOf(
        "frac", "dfrac", "tfrac", "cfrac", "binom", "dbinom", "tbinom",
    )

    private val BARE_SCRIPT_TEXT_COMMANDS = setOf(
        "text", "textrm", "textbf", "textit", "textsf", "texttt", "textnormal",
    )

    private val NON_BARE_SCRIPT_COMMANDS = setOf(
        "acute", "grave", "breve", "check", "mathring",
        "overleftrightarrow", "underleftarrow", "underrightarrow", "underleftrightarrow",
        "mathord", "mathop", "mathbin", "mathrel", "mathopen", "mathclose", "mathpunct", "mathinner",
        "varlimsup",
        "vcenter", "colorbox", "fcolorbox", "raisebox", "rule",
        "hspace", "kern", "mkern", "mskip", "genfrac",
        "rm", "bf", "it", "sf", "tt", "cal",
        "displaystyle", "textstyle", "scriptstyle", "scriptscriptstyle",
        "tiny", "scriptsize", "footnotesize", "small", "normalsize", "large", "Large", "LARGE", "huge", "Huge",
        "big", "Big", "bigg", "Bigg", "bigl", "bigr", "Bigl", "Bigr", "biggl", "biggr", "Biggl", "Biggr",
        "bigm", "Bigm", "biggm", "Biggm", "middle", "hline", "hdashline", "cr", "newline", "notag", "nonumber",
        "qquad", "quad", "enspace", "thickspace", "medspace", "thinspace", "negthinspace", "negmedspace", "negthickspace",
        "choose", "atop", "over", "above", "brace", "brack",
    )

    private val OPT_BRACKET_ARG_COMMANDS = setOf(
        "sqrt", "smash", "xrightarrow", "xleftarrow", "xleftrightarrow", "xhookrightarrow", "xRightarrow", "xmapsto",
    )

    private val DELIMITER_COMMANDS = setOf(
        "langle", "rangle", "lfloor", "rfloor", "lceil", "rceil",
        "lbrace", "rbrace", "lbrack", "rbrack",
        "lvert", "rvert", "lVert", "rVert", "vert", "Vert",
        "uparrow", "downarrow", "updownarrow", "Uparrow", "Downarrow", "Updownarrow",
        "backslash", "lgroup", "rgroup", "lmoustache", "rmoustache",
        "ulcorner", "urcorner", "llcorner", "lrcorner",
    )

    internal val DEFAULT_VALIDATOR: (String) -> Boolean = ::validateDisplayTex

    internal enum class HtmlBlockKind { COMMENT, PRE, SCRIPT, STYLE }

    private enum class EnvState { NONE, MATCHED, INVALID }

    internal data class BareMathState(
        val input: String,
        val live: Boolean,
        val output: String,
        val active: Boolean,
        val needsValidator: Boolean,
        val validate: ((String) -> Boolean)?,
        val settledInput: String,
        val settledOutput: String,
        val fence: String?,
        val inDollarBlock: Boolean,
        val htmlBlock: HtmlBlockKind?,
        val inList: Boolean,
        val blankBefore: Boolean,
    )

    private data class ScanResult(
        val tailOut: String,
        val needsValidator: Boolean,
        val settledEnd: Int,
        val settledTailOut: String,
        val settledFence: String?,
        val settledInDollarBlock: Boolean,
        val settledHtmlBlock: HtmlBlockKind?,
        val settledInList: Boolean,
        val settledBlankBefore: Boolean,
    )

    private fun openingFence(line: String): String? {
        val match = TOP_LEVEL_FENCE.matchEntire(line) ?: return null
        val marker = match.groupValues[1]
        val info = match.groupValues[2]
        if (marker[0] == '`' && '`' in info) return null
        return marker
    }

    private fun closesFence(line: String, fence: String): Boolean {
        val match = TOP_LEVEL_FENCE.matchEntire(line) ?: return false
        val marker = match.groupValues[1]
        val info = match.groupValues[2]
        return marker[0] == fence[0] && marker.length >= fence.length && TRAILING_SPACES.matches(info)
    }

    private fun indentOf(line: String): Int {
        var width = 0
        for (ch in line) {
            when (ch) {
                ' ' -> width += 1
                '\t' -> width += 4 - (width % 4)
                else -> break
            }
        }
        return width
    }

    private fun opensDollarBlock(body: String): Boolean {
        val open = DOLLAR_BLOCK_OPEN.find(body) ?: return false
        return !body.substring(open.range.last + 1).contains("$$")
    }

    private fun closesDollarBlock(body: String): Boolean = DOLLAR_BLOCK_CLOSE.containsMatchIn(body)

    private fun opensHtmlBlock(body: String): HtmlBlockKind? {
        if (HTML_COMMENT_OPEN.containsMatchIn(body)) {
            return if (body.contains("-->")) null else HtmlBlockKind.COMMENT
        }
        val match = HTML_RAW_BLOCK_OPEN.find(body) ?: return null
        return when (match.groupValues[1].lowercase()) {
            "pre" -> if (CLOSE_PRE_RE.containsMatchIn(body)) null else HtmlBlockKind.PRE
            "script" -> if (CLOSE_SCRIPT_RE.containsMatchIn(body)) null else HtmlBlockKind.SCRIPT
            "style" -> if (CLOSE_STYLE_RE.containsMatchIn(body)) null else HtmlBlockKind.STYLE
            else -> null
        }
    }

    private fun closesHtmlBlock(body: String, kind: HtmlBlockKind): Boolean = when (kind) {
        HtmlBlockKind.COMMENT -> body.contains("-->")
        HtmlBlockKind.PRE -> CLOSE_PRE_RE.containsMatchIn(body)
        HtmlBlockKind.SCRIPT -> CLOSE_SCRIPT_RE.containsMatchIn(body)
        HtmlBlockKind.STYLE -> CLOSE_STYLE_RE.containsMatchIn(body)
    }

    private fun isAsciiLetter(ch: Char): Boolean = (ch in 'A'..'Z') || (ch in 'a'..'z')

    private fun hasCjkOrFullwidth(text: String): Boolean {
        var i = 0
        while (i < text.length) {
            val cp = text.codePointAt(i)
            i += Character.charCount(cp)
            if (
                cp in 0x4E00..0x9FFF ||
                cp in 0x3400..0x4DBF ||
                cp in 0xF900..0xFAFF ||
                cp in 0x20000..0x2FA1F ||
                cp in 0x30000..0x3347F ||
                cp in 0x3040..0x309F ||
                cp in 0x30A0..0x30FF ||
                cp in 0x31F0..0x31FF ||
                cp in 0xAC00..0xD7AF ||
                cp in 0x1100..0x11FF ||
                cp in 0x3130..0x318F ||
                cp in 0x2018..0x201F ||
                cp == 0x3001 ||
                cp == 0x3002 ||
                cp == 0x3005 ||
                cp == 0x3007 ||
                cp in 0x3008..0x3011 ||
                cp in 0x3014..0x301B ||
                cp in 0xFF01..0xFF0F ||
                cp in 0xFF1A..0xFF20 ||
                cp in 0xFF3B..0xFF40 ||
                cp in 0xFF5B..0xFF9F
            ) {
                return true
            }
        }
        return false
    }

    private fun codePointStep(text: String, index: Int): Int =
        if (index >= text.length) 0 else Character.charCount(text.codePointAt(index))

    private fun skipPercentComment(text: String, start: Int, end: Int): Int {
        var i = start + 1
        while (i < end && text[i] != '\n') i += 1
        if (i < end && text[i] == '\n') i += 1
        return i
    }

    private fun skipWsAndComments(text: String, start: Int): Int {
        var i = start
        while (i < text.length) {
            val ch = text[i]
            if (ch == ' ' || ch == '\t' || ch == '\n' || ch == '\r') {
                i += 1
            } else if (ch == '%') {
                i = skipPercentComment(text, i, text.length)
            } else {
                break
            }
        }
        return i
    }

    private fun hasUnescapedHash(text: String, start: Int, end: Int): Boolean {
        var i = start
        while (i < end) {
            val ch = text[i]
            if (ch == '\\') {
                i += if (i + 1 < end) 1 + codePointStep(text, i + 1) else 1
                continue
            }
            if (ch == '%') {
                i = skipPercentComment(text, i, end)
                continue
            }
            if (ch == '#' || ch == '&') return true
            i += codePointStep(text, i)
        }
        return false
    }

    private fun hasDisallowedTextLapContent(text: String, start: Int, end: Int): Boolean {
        var i = start
        while (i < end) {
            val ch = text[i]
            if (ch == '\\') {
                if (i + 1 >= end) return true
                val next = text[i + 1]
                if (next == '\\' || isAsciiLetter(next)) return true
                i += 1 + codePointStep(text, i + 1)
                continue
            }
            if (ch == '%') {
                i = skipPercentComment(text, i, end)
                continue
            }
            if (ch == '#' || ch == '&' || ch == '$' || ch == '^' || ch == '_') return true
            i += codePointStep(text, i)
        }
        return false
    }

    private fun skipBalancedBraces(text: String, start: Int): Int {
        if (start >= text.length || text[start] != '{') return -1
        var depth = 0
        var i = start
        while (i < text.length) {
            val ch = text[i]
            if (ch == '\\') {
                i += if (i + 1 < text.length) 1 + codePointStep(text, i + 1) else 1
                continue
            }
            if (ch == '%') {
                i = skipPercentComment(text, i, text.length)
                continue
            }
            if (ch == '{') {
                depth += 1
                i += 1
            } else if (ch == '}') {
                depth -= 1
                if (depth == 0) return i + 1
                i += 1
            } else {
                i += codePointStep(text, i)
            }
        }
        return -1
    }

    private fun skipOptionalBracketArg(text: String, start: Int): Int {
        val i = skipWsAndComments(text, start)
        if (i >= text.length || text[i] != '[') return start
        var braceDepth = 0
        var j = i + 1
        while (j < text.length) {
            val ch = text[j]
            if (ch == '\\') {
                j += if (j + 1 < text.length) 1 + codePointStep(text, j + 1) else 1
                continue
            }
            if (ch == '%') {
                j = skipPercentComment(text, j, text.length)
                continue
            }
            if (ch == '{') {
                braceDepth += 1
                j += 1
            } else if (ch == '}') {
                if (braceDepth > 0) braceDepth -= 1
                j += 1
            } else if (ch == ']' && braceDepth == 0) {
                return j + 1
            } else {
                j += codePointStep(text, j)
            }
        }
        return -1
    }

    private fun readTexArgEnd(text: String, start: Int): Int {
        val i = skipWsAndComments(text, start)
        if (i >= text.length) return -1
        val ch = text[i]
        if (ch == '}' || ch == '&') return -1
        if (ch == '{') return skipBalancedBraces(text, i)
        if (ch == '\\') {
            if (i + 1 >= text.length) return -1
            val next = text[i + 1]
            if (next == '\\') return -1
            if (isAsciiLetter(next)) {
                var j = i + 1
                while (j < text.length && isAsciiLetter(text[j])) j++
                return j
            }
            return i + 1 + codePointStep(text, i + 1)
        }
        return i + codePointStep(text, i)
    }

    private fun readDelimiterEnd(text: String, start: Int): Int {
        val i = skipWsAndComments(text, start)
        if (i >= text.length) return -1
        val ch = text[i]
        if (ch == '(' || ch == ')' || ch == '[' || ch == ']' || ch == '.' || ch == '|' || ch == '/' || ch == '<' || ch == '>') {
            return i + 1
        }
        if (ch == '\\') {
            if (i + 1 >= text.length) return -1
            val next = text[i + 1]
            if (next == '{' || next == '}' || next == '|' || next == '\\') return i + 2
            if (isAsciiLetter(next)) {
                var j = i + 1
                while (j < text.length && isAsciiLetter(text[j])) j++
                val cmd = text.substring(i + 1, j)
                return if (cmd in DELIMITER_COMMANDS) j else -1
            }
        }
        return -1
    }

    private fun stripTexForProseCheck(tex: String): String {
        val out = StringBuilder(tex.length)
        var i = 0
        while (i < tex.length) {
            val ch = tex[i]
            if (ch == '\\') {
                var j = i + 1
                while (j < tex.length && isAsciiLetter(tex[j])) j++
                if (j == i + 1) {
                    out.append(' ')
                    i += if (i + 1 < tex.length) 1 + codePointStep(tex, i + 1) else 1
                    continue
                }
                val cmd = tex.substring(i + 1, j)
                out.append(' ')
                i = j
                if ((cmd == "operatorname" || cmd == "tag") && i < tex.length && tex[i] == '*') i++
                if (cmd == "begin" || cmd == "end") {
                    while (i < tex.length && (tex[i] == ' ' || tex[i] == '\t')) i++
                    val closeEnv = skipBalancedBraces(tex, i)
                    if (closeEnv != -1) {
                        val envName = tex.substring(i + 1, closeEnv - 1).trim()
                        i = closeEnv
                        if (cmd == "begin" && envName in ENV_WITH_EXTRA_ARG) {
                            while (i < tex.length && (tex[i] == ' ' || tex[i] == '\t')) i++
                            val closeExtra = skipBalancedBraces(tex, i)
                            if (closeExtra != -1) i = closeExtra
                        }
                    }
                    continue
                }
                if (cmd in TEXT_ARG_COMMANDS) {
                    while (i < tex.length && (tex[i] == ' ' || tex[i] == '\t')) i++
                    val closeArg = skipBalancedBraces(tex, i)
                    if (closeArg != -1) i = closeArg
                }
                continue
            }
            if ((ch == '_' || ch == '^') && i + 1 < tex.length && tex[i + 1] == '{') {
                val closeGroup = skipBalancedBraces(tex, i + 1)
                if (closeGroup != -1) {
                    val inner = tex.substring(i + 2, closeGroup - 1)
                    if (SIMPLE_SUBSCRIPT_RE.matches(inner)) {
                        out.append(' ')
                        i = closeGroup
                        continue
                    }
                }
            }
            val step = codePointStep(tex, i)
            out.append(tex, i, i + step)
            i += step
        }
        return out.toString()
    }

    private fun inspectEnvironments(tex: String): EnvState {
        val stack = ArrayList<String>()
        var matched = 0
        for (match in ENV_TOKEN_RE.findAll(tex)) {
            val kind = match.groupValues[1]
            val name = match.groupValues[2]
            if (name !in MATH_ENVIRONMENTS) return EnvState.INVALID
            if (kind == "begin") {
                stack.add(name)
            } else {
                if (stack.isEmpty() || stack[stack.lastIndex] != name) return EnvState.INVALID
                stack.removeAt(stack.lastIndex)
                matched += 1
            }
        }
        if (stack.isNotEmpty()) return EnvState.INVALID
        return if (matched > 0) EnvState.MATCHED else EnvState.NONE
    }

    private class EnvFrame(
        val allowsAmp: Boolean,
        val braceDepth: Int,
        val leftRightDepth: Int,
        val optArgDepth: Int,
    )

    private class ScriptFrame(
        var hasSup: Boolean = false,
        var hasSub: Boolean = false,
        var primeRun: Boolean = false,
        var pendingScriptArgs: Int = 0,
        var inBareScriptCmd: Boolean = false,
        val isScriptGroup: Boolean = false,
    )

    private fun resetScript(frame: ScriptFrame) {
        frame.hasSup = false
        frame.hasSub = false
        frame.primeRun = false
        frame.inBareScriptCmd = false
    }

    private fun finishAtom(frame: ScriptFrame) {
        if (frame.pendingScriptArgs > 0) {
            frame.pendingScriptArgs -= 1
            if (frame.pendingScriptArgs == 0) frame.inBareScriptCmd = false
        } else {
            resetScript(frame)
        }
    }

    private fun isAllowedBareScriptEscape(ch: Char): Boolean =
        ch == ' ' || ch == '{' || ch == '}' || ch == '&' || ch == '%' || ch == '#' || ch == '_' || ch == '|' || ch == '$'

    /**
     * Synchronous structural validator for bare display TeX when KaTeX is not run synchronously:
     * checks brace balance, `\left`/`\right` balance, environment matching, required argument counts
     * on structural commands, and rejects unknown LaTeX commands.
     */
    fun validateDisplayTex(tex: String): Boolean {
        val trimmed = tex.trim()
        if (trimmed.isEmpty() || trimmed.length > MAX_CANDIDATE_CHARS) return false
        if (inspectEnvironments(trimmed) == EnvState.INVALID) return false

        var braceDepth = 0
        val leftRightBraceDepths = ArrayList<Int>()
        val optArgEnds = ArrayList<Int>()
        val envStack = ArrayList<EnvFrame>()
        val scriptStack = ArrayList<ScriptFrame>()
        scriptStack.add(ScriptFrame())
        var i = 0
        while (i < trimmed.length) {
            val ch = trimmed[i]
            val frame = scriptStack[scriptStack.lastIndex]
            if (ch == ' ' || ch == '\t' || ch == '\n' || ch == '\r') {
                frame.primeRun = false
                i += 1
                continue
            }
            if (ch == '%') {
                i = skipPercentComment(trimmed, i, trimmed.length)
                continue
            }
            if (ch == '{') {
                val isScriptGroup = frame.pendingScriptArgs > 0
                finishAtom(frame)
                scriptStack.add(ScriptFrame(isScriptGroup = isScriptGroup))
                braceDepth += 1
                i += 1
                continue
            }
            if (ch == '}') {
                if (frame.pendingScriptArgs > 0) return false
                if (leftRightBraceDepths.isNotEmpty() && leftRightBraceDepths[leftRightBraceDepths.lastIndex] == braceDepth) {
                    return false
                }
                braceDepth -= 1
                if (braceDepth < 0) return false
                val popped = scriptStack.removeAt(scriptStack.lastIndex)
                if (!popped.isScriptGroup && scriptStack.isNotEmpty()) {
                    resetScript(scriptStack[scriptStack.lastIndex])
                }
                i += 1
                continue
            }
            if (ch == ']' && optArgEnds.isNotEmpty() && optArgEnds[optArgEnds.lastIndex] == i) {
                if (frame.pendingScriptArgs > 0) return false
                optArgEnds.removeAt(optArgEnds.lastIndex)
                finishAtom(frame)
                i += 1
                continue
            }
            if (ch == '#') return false
            if (ch == '&') {
                if (frame.pendingScriptArgs > 0 || envStack.isEmpty()) return false
                val envTop = envStack[envStack.lastIndex]
                if (
                    !envTop.allowsAmp ||
                    envTop.braceDepth != braceDepth ||
                    envTop.leftRightDepth != leftRightBraceDepths.size ||
                    envTop.optArgDepth != optArgEnds.size
                ) {
                    return false
                }
                resetScript(frame)
                i += 1
                continue
            }
            if (ch == '^' || ch == '_') {
                if (frame.pendingScriptArgs > 0) return false
                if (ch == '^') {
                    if (frame.hasSup && !frame.primeRun) return false
                    frame.hasSup = true
                } else {
                    if (frame.hasSub) return false
                    frame.hasSub = true
                }
                frame.primeRun = false
                frame.pendingScriptArgs = 1
                i += 1
                continue
            }
            if (ch == '\'') {
                if (frame.pendingScriptArgs > 0 || (frame.hasSup && !frame.primeRun)) return false
                frame.hasSup = true
                frame.primeRun = true
                i += 1
                continue
            }
            if (ch == '\\') {
                if (i + 1 >= trimmed.length) return false
                if (!isAsciiLetter(trimmed[i + 1])) {
                    if (frame.pendingScriptArgs > 0 && !isAllowedBareScriptEscape(trimmed[i + 1])) return false
                    finishAtom(frame)
                    i += 1 + codePointStep(trimmed, i + 1)
                    continue
                }
                var j = i + 1
                while (j < trimmed.length && isAsciiLetter(trimmed[j])) j++
                val cmd = trimmed.substring(i + 1, j)
                if (cmd in DISALLOWED_LATEX_COMMANDS || cmd !in KNOWN_KATEX_COMMANDS) return false
                val wasScriptArg = frame.pendingScriptArgs > 0
                i = j

                if (cmd == "limits" || cmd == "nolimits") {
                    if (wasScriptArg) return false
                    frame.primeRun = false
                    continue
                }
                if (cmd == "left") {
                    if (wasScriptArg) return false
                    val delimEnd = readDelimiterEnd(trimmed, i)
                    if (delimEnd == -1) return false
                    leftRightBraceDepths.add(braceDepth)
                    resetScript(frame)
                    i = delimEnd
                    continue
                }
                if (cmd == "right") {
                    if (wasScriptArg) return false
                    val delimEnd = readDelimiterEnd(trimmed, i)
                    if (delimEnd == -1) return false
                    if (leftRightBraceDepths.isEmpty() || leftRightBraceDepths[leftRightBraceDepths.lastIndex] != braceDepth) {
                        return false
                    }
                    leftRightBraceDepths.removeAt(leftRightBraceDepths.lastIndex)
                    resetScript(frame)
                    i = delimEnd
                    continue
                }
                if (cmd == "begin" || cmd == "end") {
                    if (wasScriptArg) return false
                    i = skipWsAndComments(trimmed, i)
                    val closeEnv = skipBalancedBraces(trimmed, i)
                    if (closeEnv == -1) return false
                    val envName = trimmed.substring(i + 1, closeEnv - 1).trim()
                    if (envName !in MATH_ENVIRONMENTS) return false
                    i = closeEnv
                    if (cmd == "begin") {
                        if (envName in ENV_WITH_EXTRA_ARG) {
                            i = skipWsAndComments(trimmed, i)
                            val closeExtra = skipBalancedBraces(trimmed, i)
                            if (closeExtra == -1) return false
                            i = closeExtra
                        }
                        envStack.add(
                            EnvFrame(
                                allowsAmp = envName !in NON_AMPERSAND_ENVIRONMENTS,
                                braceDepth = braceDepth,
                                leftRightDepth = leftRightBraceDepths.size,
                                optArgDepth = optArgEnds.size,
                            ),
                        )
                    } else {
                        if (envStack.isEmpty()) return false
                        val envTop = envStack.removeAt(envStack.lastIndex)
                        if (
                            envTop.braceDepth != braceDepth ||
                            envTop.leftRightDepth != leftRightBraceDepths.size ||
                            envTop.optArgDepth != optArgEnds.size
                        ) {
                            return false
                        }
                    }
                    resetScript(frame)
                    continue
                }
                if (cmd in PLAIN_TEXT_ARG_COMMANDS) {
                    if (wasScriptArg && (frame.inBareScriptCmd || cmd !in BARE_SCRIPT_TEXT_COMMANDS)) return false
                    if (cmd == "tag" && i < trimmed.length && trimmed[i] == '*') i++
                    val scan = skipWsAndComments(trimmed, i)
                    if (scan < trimmed.length && trimmed[scan] == '{') {
                        val closeArg = skipBalancedBraces(trimmed, scan)
                        if (closeArg == -1) return false
                        if (hasUnescapedHash(trimmed, scan + 1, closeArg - 1)) return false
                        if ((cmd == "llap" || cmd == "rlap") && hasDisallowedTextLapContent(trimmed, scan + 1, closeArg - 1)) {
                            return false
                        }
                        i = closeArg
                        finishAtom(frame)
                        continue
                    }
                    if (scan >= trimmed.length || trimmed[scan] == '#') return false
                    if (cmd == "llap" || cmd == "rlap") {
                        val next = trimmed[scan]
                        if (next == '\\' || next == '$' || next == '^' || next == '_' || next == '&' || next == '}') return false
                    }
                    val argEnd = readTexArgEnd(trimmed, scan)
                    if (argEnd == -1) return false
                    i = argEnd
                    finishAtom(frame)
                    continue
                }
                if (cmd == "color") {
                    if (wasScriptArg) return false
                    val scan = skipWsAndComments(trimmed, i)
                    val colorEnd = skipBalancedBraces(trimmed, scan)
                    if (colorEnd == -1) return false
                    i = colorEnd
                    resetScript(frame)
                    continue
                }
                if (cmd == "textcolor") {
                    if (wasScriptArg) return false
                    val scan = skipWsAndComments(trimmed, i)
                    val colorEnd = skipBalancedBraces(trimmed, scan)
                    if (colorEnd == -1) return false
                    val bodyStart = skipWsAndComments(trimmed, colorEnd)
                    if (skipBalancedBraces(trimmed, bodyStart) == -1) return false
                    i = bodyStart
                    resetScript(frame)
                    continue
                }
                if (cmd in TWO_ARG_COMMANDS) {
                    if (wasScriptArg && (frame.inBareScriptCmd || cmd !in BARE_SCRIPT_TWO_ARG_COMMANDS)) return false
                    var scan = i
                    if (cmd == "stackrel") {
                        scan = skipOptionalBracketArg(trimmed, scan)
                        if (scan == -1) return false
                    }
                    val firstEnd = readTexArgEnd(trimmed, scan)
                    if (firstEnd == -1) return false
                    if (readTexArgEnd(trimmed, firstEnd) == -1) return false
                    if (wasScriptArg) {
                        frame.pendingScriptArgs += 1
                        frame.inBareScriptCmd = true
                    } else {
                        resetScript(frame)
                    }
                    continue
                }
                if (cmd in ONE_ARG_COMMANDS) {
                    if (wasScriptArg && (frame.inBareScriptCmd || cmd !in BARE_SCRIPT_ONE_ARG_COMMANDS)) return false
                    if (cmd == "operatorname" && i < trimmed.length && trimmed[i] == '*') i++
                    var scan = i
                    if (cmd in OPT_BRACKET_ARG_COMMANDS) {
                        val optStart = skipWsAndComments(trimmed, scan)
                        if (optStart < trimmed.length && trimmed[optStart] == '[') {
                            scan = skipOptionalBracketArg(trimmed, optStart)
                            if (scan == -1) return false
                            optArgEnds.add(scan - 1)
                        }
                    }
                    if (readTexArgEnd(trimmed, scan) == -1) return false
                    if (wasScriptArg) {
                        frame.inBareScriptCmd = true
                    } else {
                        resetScript(frame)
                    }
                    continue
                }
                if (wasScriptArg && cmd in NON_BARE_SCRIPT_COMMANDS) return false
                finishAtom(frame)
                continue
            }
            finishAtom(frame)
            i += codePointStep(trimmed, i)
        }

        return braceDepth == 0 &&
            leftRightBraceDepths.isEmpty() &&
            optArgEnds.isEmpty() &&
            envStack.isEmpty() &&
            scriptStack[0].pendingScriptArgs == 0
    }

    /**
     * Returns whether a standalone Markdown paragraph satisfies high-confidence multi-signal
     * bare-TeX criteria (before TeX validation).
     */
    fun isBareMathParagraph(paragraph: String): Boolean {
        val trimmed = paragraph.trim()
        if (trimmed.isEmpty() || trimmed.length > MAX_CANDIDATE_CHARS) return false
        if ('\\' !in trimmed) return false

        if ('`' in trimmed) return false
        if (UNESCAPED_DOLLAR_RE.containsMatchIn(trimmed)) return false
        if (UNESCAPED_BRACKET_MATH_RE.containsMatchIn(trimmed)) return false
        if (URL_SCHEME_RE.containsMatchIn(trimmed)) return false
        if (WINDOWS_DRIVE_PATH_RE.containsMatchIn(trimmed)) return false
        if (UNC_PATH_RE.containsMatchIn(trimmed)) return false
        if (MARKDOWN_LINK_RE.containsMatchIn(trimmed)) return false
        if (MARKDOWN_STRONG_RE.containsMatchIn(trimmed)) return false
        if (CODE_OPERATOR_RE.containsMatchIn(trimmed)) return false
        if (JSON_PAIR_RE.containsMatchIn(trimmed)) return false
        if (HTML_TAG_RE.containsMatchIn(trimmed)) return false

        val envState = inspectEnvironments(trimmed)
        if (envState == EnvState.INVALID) return false

        val rawLines = trimmed.split('\n').map { if (it.endsWith('\r')) it.dropLast(1) else it }
        val firstLine = rawLines.firstOrNull() ?: return false
        if (
            ATX_HEADING_LINE.containsMatchIn(firstLine) ||
            LIST_ITEM_LINE.containsMatchIn(firstLine) ||
            LINK_REF_DEF_LINE.containsMatchIn(firstLine) ||
            HTML_START_LINE.containsMatchIn(firstLine)
        ) {
            return false
        }
        for (idx in rawLines.indices) {
            val line = rawLines[idx]
            if (BLOCKQUOTE_LINE.containsMatchIn(line)) return false
            if (THEMATIC_BREAK_LINE.matches(line)) return false
            if (TABLE_SEPARATOR_LINE.matches(line)) return false
            if (idx > 0 && SETEXT_UNDERLINE.matches(line)) return false
            if (idx > 0 && envState == EnvState.NONE && LIST_ITEM_LINE.containsMatchIn(line)) return false
        }

        var mathCmdCount = 0
        var structuralCmdCount = 0
        for (match in COMMAND_RE.findAll(trimmed)) {
            val cmd = match.groupValues[1]
            if (cmd in DISALLOWED_LATEX_COMMANDS) return false
            if (cmd in MATH_COMMANDS) {
                mathCmdCount += 1
                if (cmd in STRUCTURAL_MATH_COMMANDS) structuralCmdCount += 1
            }
        }

        if (envState == EnvState.NONE && mathCmdCount == 0) return false

        val stripped = stripTexForProseCheck(trimmed)
        if (hasCjkOrFullwidth(stripped)) return false
        if (PROSE_LABEL_PREFIX_RE.containsMatchIn(stripped)) return false
        if (SENTENCE_PERIOD_WORD_RE.containsMatchIn(stripped)) return false
        if (TRAILING_QUESTION_RE.containsMatchIn(stripped)) return false
        if (CONSECUTIVE_BARE_WORDS_RE.containsMatchIn(stripped)) return false
        if (SNAKE_CASE_IDENT_RE.containsMatchIn(stripped)) return false
        if (CAMEL_CASE_IDENT_RE.containsMatchIn(stripped)) return false

        var longBareWords = 0
        var idx = 0
        while (idx < stripped.length) {
            if (!isAsciiLetter(stripped[idx])) {
                idx += 1
                continue
            }
            val start = idx
            while (idx < stripped.length && isAsciiLetter(stripped[idx])) idx += 1
            if (idx - start < 2) continue
            val word = stripped.substring(start, idx)
            if (word in ALLOWED_BARE_MATH_WORDS) continue
            if (word.lowercase() in PROSE_STOPWORDS) return false
            if (word.length >= 4) {
                longBareWords += 1
                if (longBareWords >= 3) return false
            }
        }

        val hasRelation = RELATION_RE.containsMatchIn(trimmed)
        val hasSubSup = SUB_SUP_RE.containsMatchIn(trimmed)
        val hasBracedMathArg = BRACED_MATH_ARG_RE.containsMatchIn(trimmed)
        val hasArithOrAlign = ARITH_OR_ALIGN_RE.containsMatchIn(trimmed)

        if (envState == EnvState.MATCHED) {
            return hasRelation || hasSubSup || hasArithOrAlign || mathCmdCount > 0
        }

        if (mathCmdCount >= 2 && (hasRelation || hasSubSup || hasBracedMathArg)) return true
        if (structuralCmdCount >= 1 && (hasBracedMathArg || hasSubSup) && (hasRelation || hasArithOrAlign)) {
            return true
        }
        if (mathCmdCount >= 1 && hasRelation && hasSubSup) return true
        return false
    }

    private fun splitLinesPreservingNewlines(text: String): List<String> {
        val lines = ArrayList<String>()
        var start = 0
        while (start < text.length) {
            val nl = text.indexOf('\n', start)
            if (nl == -1) {
                lines.add(text.substring(start))
                break
            }
            lines.add(text.substring(start, nl + 1))
            start = nl + 1
        }
        return lines
    }

    private fun stripLineEnding(line: String): String = when {
        line.endsWith("\r\n") -> line.dropLast(2)
        line.endsWith("\n") -> line.dropLast(1)
        else -> line
    }

    private fun wrapDisplayMath(paragraphText: String): String {
        val trailing = when {
            paragraphText.endsWith("\r\n") -> "\r\n"
            paragraphText.endsWith("\n") -> "\n"
            else -> ""
        }
        val body = if (trailing.isNotEmpty()) paragraphText.dropLast(trailing.length) else paragraphText
        return "\$\$\n" + body + "\n\$\$" + trailing
    }

    private fun scanBareMath(
        tail: String,
        live: Boolean,
        initialFence: String?,
        initialInDollarBlock: Boolean,
        initialHtmlBlock: HtmlBlockKind?,
        initialInList: Boolean,
        initialBlankBefore: Boolean,
        validate: ((String) -> Boolean)?,
    ): ScanResult {
        val lines = splitLinesPreservingNewlines(tail)
        val tailOut = StringBuilder(tail.length)
        var needsValidator = false
        var fence = initialFence
        var inDollarBlock = initialInDollarBlock
        var htmlBlock = initialHtmlBlock
        var inList = initialInList
        var blankBefore = initialBlankBefore
        var consumed = 0
        var canSettle = true
        var settledEnd = 0
        var settledTailOutLen = 0
        var settledFence = initialFence
        var settledInDollarBlock = initialInDollarBlock
        var settledHtmlBlock = initialHtmlBlock
        var settledInList = initialInList
        var settledBlankBefore = initialBlankBefore

        fun settle() {
            settledEnd = consumed
            settledTailOutLen = tailOut.length
            settledFence = fence
            settledInDollarBlock = inDollarBlock
            settledHtmlBlock = htmlBlock
            settledInList = inList
            settledBlankBefore = blankBefore
        }

        var i = 0
        while (i < lines.size) {
            val line = lines[i]
            val body = stripLineEnding(line)

            if (fence != null) {
                tailOut.append(line)
                consumed += line.length
                if (closesFence(body, fence)) {
                    fence = null
                    blankBefore = false
                }
                if (canSettle && line.endsWith('\n')) settle()
                i++
                continue
            }

            if (inDollarBlock) {
                tailOut.append(line)
                consumed += line.length
                if (closesDollarBlock(body)) {
                    inDollarBlock = false
                    blankBefore = false
                }
                if (canSettle && line.endsWith('\n')) settle()
                i++
                continue
            }

            if (htmlBlock != null) {
                tailOut.append(line)
                consumed += line.length
                if (closesHtmlBlock(body, htmlBlock)) {
                    htmlBlock = null
                    blankBefore = false
                }
                if (canSettle && line.endsWith('\n')) settle()
                i++
                continue
            }

            if (body.trim().isEmpty()) {
                tailOut.append(line)
                consumed += line.length
                if (line.endsWith('\n')) {
                    blankBefore = true
                    if (canSettle) settle()
                } else {
                    canSettle = false
                }
                i++
                continue
            }

            val fenceOpen = openingFence(body)
            if (fenceOpen != null) {
                fence = fenceOpen
                if (indentOf(body) == 0 && blankBefore) inList = false
                blankBefore = false
                tailOut.append(line)
                consumed += line.length
                if (canSettle && line.endsWith('\n')) settle()
                i++
                continue
            }

            if (opensDollarBlock(body)) {
                inDollarBlock = true
                if (indentOf(body) == 0 && blankBefore) inList = false
                blankBefore = false
                tailOut.append(line)
                consumed += line.length
                if (canSettle && line.endsWith('\n')) settle()
                i++
                continue
            }

            val htmlOpen = opensHtmlBlock(body)
            if (htmlOpen != null) {
                htmlBlock = htmlOpen
                if (indentOf(body) == 0 && blankBefore) inList = false
                blankBefore = false
                tailOut.append(line)
                consumed += line.length
                if (canSettle && line.endsWith('\n')) settle()
                i++
                continue
            }

            val wasBlankBefore = blankBefore
            val firstIndent = indentOf(body)
            if (LIST_ITEM_LINE.containsMatchIn(body)) inList = true
            else if (firstIndent == 0 && wasBlankBefore) inList = false

            if (!wasBlankBefore) {
                blankBefore = false
                tailOut.append(line)
                consumed += line.length
                if (canSettle && line.endsWith('\n')) settle()
                i++
                continue
            }

            var end = i
            while (end + 1 < lines.size) {
                val nextBody = stripLineEnding(lines[end + 1])
                if (
                    nextBody.trim().isEmpty() ||
                    openingFence(nextBody) != null ||
                    opensDollarBlock(nextBody) ||
                    opensHtmlBlock(nextBody) != null
                ) {
                    break
                }
                end += 1
            }

            val paragraphBuf = StringBuilder()
            for (j in i..end) paragraphBuf.append(lines[j])
            val rawParagraph = paragraphBuf.toString()

            val nextLine = if (end + 1 < lines.size) lines[end + 1] else null
            val nextIsCompleteBlank =
                nextLine != null && stripLineEnding(nextLine).trim().isEmpty() && nextLine.endsWith('\n')
            val atEofOrTrailingWhitespace =
                nextLine == null || (end + 1 == lines.size - 1 && stripLineEnding(nextLine).trim().isEmpty())

            val indentedCode = firstIndent >= 4 || (inList && firstIndent >= 2)
            val closedForConversion = nextIsCompleteBlank || (!live && atEofOrTrailingWhitespace)

            var converted = false
            if (!indentedCode && closedForConversion && isBareMathParagraph(rawParagraph)) {
                val candidateTex = rawParagraph.trim()
                if (validate != null) {
                    val valid = try {
                        validate(candidateTex)
                    } catch (_: Throwable) {
                        false
                    }
                    if (valid) {
                        tailOut.append(wrapDisplayMath(rawParagraph))
                        converted = true
                    }
                } else {
                    needsValidator = true
                    canSettle = false
                }
            }

            if (!converted) {
                tailOut.append(rawParagraph)
            }

            consumed += rawParagraph.length
            i = end + 1
            blankBefore = false

            if (canSettle && nextIsCompleteBlank) {
                settle()
            } else if (!nextIsCompleteBlank) {
                canSettle = false
            }
        }

        val settledTailOut = if (live && settledEnd > 0) tailOut.substring(0, settledTailOutLen) else ""
        return ScanResult(
            tailOut = tailOut.toString(),
            needsValidator = needsValidator,
            settledEnd = settledEnd,
            settledTailOut = settledTailOut,
            settledFence = settledFence,
            settledInDollarBlock = settledInDollarBlock,
            settledHtmlBlock = settledHtmlBlock,
            settledInList = settledInList,
            settledBlankBefore = settledBlankBefore,
        )
    }

    fun fenceBareMathIncremental(
        markdown: String,
        live: Boolean,
        previous: BareMathState? = null,
        trustedAppend: Boolean = false,
        validate: ((String) -> Boolean)? = null,
    ): BareMathState {
        if (
            previous != null &&
            previous.input == markdown &&
            previous.live == live &&
            previous.validate === validate
        ) {
            return previous
        }

        if (
            previous != null &&
            !previous.active &&
            previous.validate === validate &&
            markdown.length >= previous.input.length &&
            (trustedAppend || markdown.startsWith(previous.input))
        ) {
            if (markdown.indexOf('\\', previous.input.length) == -1) {
                return BareMathState(
                    input = markdown,
                    live = live,
                    output = markdown,
                    active = false,
                    needsValidator = false,
                    validate = validate,
                    settledInput = "",
                    settledOutput = "",
                    fence = null,
                    inDollarBlock = false,
                    htmlBlock = null,
                    inList = false,
                    blankBefore = true,
                )
            }
        }

        if (
            previous != null &&
            previous.active &&
            previous.validate === validate &&
            previous.settledInput.isNotEmpty() &&
            markdown.length >= previous.settledInput.length &&
            (trustedAppend || markdown.startsWith(previous.settledInput))
        ) {
            val baseOffset = previous.settledInput.length
            val tail = markdown.substring(baseOffset)
            val scanned = scanBareMath(
                tail = tail,
                live = live,
                initialFence = previous.fence,
                initialInDollarBlock = previous.inDollarBlock,
                initialHtmlBlock = previous.htmlBlock,
                initialInList = previous.inList,
                initialBlankBefore = previous.blankBefore,
                validate = validate,
            )
            val output = previous.settledOutput + scanned.tailOut
            if (!live) {
                return BareMathState(
                    input = markdown,
                    live = live,
                    output = output,
                    active = true,
                    needsValidator = scanned.needsValidator,
                    validate = validate,
                    settledInput = "",
                    settledOutput = "",
                    fence = null,
                    inDollarBlock = false,
                    htmlBlock = null,
                    inList = false,
                    blankBefore = true,
                )
            }
            val settledInput =
                if (scanned.settledEnd > 0) markdown.substring(0, baseOffset + scanned.settledEnd)
                else previous.settledInput
            val settledOutput =
                if (scanned.settledEnd > 0) previous.settledOutput + scanned.settledTailOut
                else previous.settledOutput
            return BareMathState(
                input = markdown,
                live = live,
                output = output,
                active = true,
                needsValidator = scanned.needsValidator,
                validate = validate,
                settledInput = settledInput,
                settledOutput = settledOutput,
                fence = if (scanned.settledEnd > 0) scanned.settledFence else previous.fence,
                inDollarBlock = if (scanned.settledEnd > 0) scanned.settledInDollarBlock else previous.inDollarBlock,
                htmlBlock = if (scanned.settledEnd > 0) scanned.settledHtmlBlock else previous.htmlBlock,
                inList = if (scanned.settledEnd > 0) scanned.settledInList else previous.inList,
                blankBefore = if (scanned.settledEnd > 0) scanned.settledBlankBefore else previous.blankBefore,
            )
        }

        if ('\\' !in markdown) {
            return BareMathState(
                input = markdown,
                live = live,
                output = markdown,
                active = false,
                needsValidator = false,
                validate = validate,
                settledInput = "",
                settledOutput = "",
                fence = null,
                inDollarBlock = false,
                htmlBlock = null,
                inList = false,
                blankBefore = true,
            )
        }

        val scanned = scanBareMath(
            tail = markdown,
            live = live,
            initialFence = null,
            initialInDollarBlock = false,
            initialHtmlBlock = null,
            initialInList = false,
            initialBlankBefore = true,
            validate = validate,
        )
        return BareMathState(
            input = markdown,
            live = live,
            output = scanned.tailOut,
            active = true,
            needsValidator = scanned.needsValidator,
            validate = validate,
            settledInput = if (live && scanned.settledEnd > 0) markdown.substring(0, scanned.settledEnd) else "",
            settledOutput = if (live && scanned.settledEnd > 0) scanned.settledTailOut else "",
            fence = if (live && scanned.settledEnd > 0) scanned.settledFence else null,
            inDollarBlock = if (live && scanned.settledEnd > 0) scanned.settledInDollarBlock else false,
            htmlBlock = if (live && scanned.settledEnd > 0) scanned.settledHtmlBlock else null,
            inList = if (live && scanned.settledEnd > 0) scanned.settledInList else false,
            blankBefore = if (live && scanned.settledEnd > 0) scanned.settledBlankBefore else true,
        )
    }

    fun fenceBareMath(
        markdown: String,
        live: Boolean,
        validate: ((String) -> Boolean)? = null,
    ): String = fenceBareMathIncremental(markdown, live, null, false, validate).output
}
