import Foundation

/// Conservative fallback for bare block-level TeX paragraphs emitted without `$$` or `\[...\]`
/// delimiters. 1:1 port of desktop `src/shared/markdown-bare-tex.ts` and `markdown-code-fence.ts`.
public enum BareTex {
  private static let maxCandidateChars = 8_000

  private static let topLevelFence = try! NSRegularExpression(pattern: #"^ {0,3}(`{3,}|~{3,})([^\r\n]*)\r?\n?$"#)
  private static let trailingSpaces = try! NSRegularExpression(pattern: #"^[ \t]*$"#)

  private static let dollarBlockOpen = try! NSRegularExpression(pattern: #"^ {0,3}\$\$"#)
  private static let dollarBlockClose = try! NSRegularExpression(pattern: #"\$\$[ \t]*$"#)
  private static let listItemLine = try! NSRegularExpression(pattern: #"^ {0,3}(?:[-*+]|\d{1,9}[.)])(?:[ \t]|$)"#)
  private static let blockquoteLine = try! NSRegularExpression(pattern: #"^ {0,3}>"#)
  private static let atxHeadingLine = try! NSRegularExpression(pattern: #"^ {0,3}#{1,6}(?:[ \t]|$)"#)
  private static let setextUnderline = try! NSRegularExpression(pattern: #"^ {0,3}(?:=+|-+)[ \t]*$"#)
  private static let thematicBreakLine = try! NSRegularExpression(
    pattern: #"^ {0,3}(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$"#)
  private static let linkRefDefLine = try! NSRegularExpression(pattern: #"^ {0,3}\[[^\]]+\]:"#)
  private static let tableSeparatorLine = try! NSRegularExpression(
    pattern: #"^ {0,3}\|?[ \t]*:?-{1,}:?[ \t]*(?:\|[ \t]*:?-{1,}:?[ \t]*)+\|?[ \t]*$"#)
  private static let htmlCommentOpen = try! NSRegularExpression(pattern: #"^ {0,3}<!--"#)
  private static let htmlRawBlockOpen = try! NSRegularExpression(
    pattern: #"^ {0,3}<(pre|script|style)(?=[\s>]|$)"#, options: [.caseInsensitive])
  private static let htmlStartLine = try! NSRegularExpression(
    pattern: #"^ {0,3}(?:<!--|<!\[CDATA\[|<\?|</?[A-Za-z][A-Za-z0-9-]*(?:[\s/>]|$))"#)

  private static let unescapedDollar = try! NSRegularExpression(pattern: #"(?:^|[^\\])(?:\\\\)*\$"#)
  private static let unescapedBracketMath = try! NSRegularExpression(pattern: #"(?:^|[^\\])(?:\\\\)*\\[\[\]()]"#)

  private static let urlScheme = try! NSRegularExpression(
    pattern: #"\b(?:https?|file|ftp|mailto)://"#, options: [.caseInsensitive])
  private static let windowsDrivePath = try! NSRegularExpression(
    pattern: #"(?:^|[\s"'(\[{,;:=])(?:[A-Z]:\\|[a-z]:\\(?!(?:mathbb|mathcal|mathfrak|mathscr|mathbf|mathrm)\{))"#)
  private static let uncPath = try! NSRegularExpression(
    pattern: #"(?:^|[\s"'(\[{,;:=])\\\\[A-Za-z0-9._-]+\\[A-Za-z0-9._$-]"#)
  private static let markdownLink = try! NSRegularExpression(pattern: #"\[[^\]\n]+\]\([^)\n]+\)"#)
  private static let markdownStrong = try! NSRegularExpression(pattern: #"\*\*|__"#)
  private static let codeOperator = try! NSRegularExpression(pattern: #"===|!==|=>|::|->"#)
  private static let jsonPair = try! NSRegularExpression(pattern: #""[^"\n]+"\s*:"#)
  private static let htmlTag = try! NSRegularExpression(
    pattern: #"<!--|</[A-Za-z][A-Za-z0-9-]*\s*>|<(?:div|span|p|pre|code|table|tr|td|th|thead|tbody|ul|ol|li|br|hr|img|a|svg|script|style|details|summary|section|article|header|footer|h[1-6])\b[^>]*>"#,
    options: [.caseInsensitive])

  private static let proseLabelPrefix = try! NSRegularExpression(pattern: #"(?:^|\n)[ \t]*[A-Z][a-z]{2,}[ \t]*:"#)
  private static let sentencePeriodWord = try! NSRegularExpression(pattern: #"\b[A-Za-z]{3,}\.(?:\s|$)"#)
  private static let trailingQuestion = try! NSRegularExpression(pattern: #"\?[ \t]*$"#)
  private static let consecutiveBareWords = try! NSRegularExpression(pattern: #"\b[A-Za-z]{3,}[ \t]+[A-Za-z]{3,}\b"#)
  private static let snakeCaseIdent = try! NSRegularExpression(pattern: #"[A-Za-z]{2,}_[A-Za-z]{2,}"#)
  private static let camelCaseIdent = try! NSRegularExpression(pattern: #"[a-z]{2,}[A-Z][a-z]"#)
  private static let commandRegex = try! NSRegularExpression(pattern: #"\\([A-Za-z]+)"#)
  private static let envTokenRegex = try! NSRegularExpression(pattern: #"\\(begin|end)\s*\{([A-Za-z*]+)\}"#)
  private static let simpleSubscript = try! NSRegularExpression(pattern: #"^[A-Za-z0-9,+-]+$"#)

  private static let relationRegex = try! NSRegularExpression(
    pattern: #"(?:^|[^\\])(?:\\\\)*(?:[=<>]|\\(?:leq|le|geq|ge|neq|ne|approx|equiv|cong|sim|simeq|propto|ll|gg|subset|supset|subseteq|supseteq|subsetneq|supsetneq|in|notin|ni|perp|parallel|vdash|models|asymp|doteq|triangleq|coloneqq|eqqcolon|to|gets|rightarrow|leftarrow|leftrightarrow|Rightarrow|Leftarrow|Leftrightarrow|longrightarrow|longleftarrow|longleftrightarrow|Longrightarrow|Longleftarrow|Longleftrightarrow|mapsto|longmapsto|implies|impliedby|iff)\b)"#)
  private static let subSupRegex = try! NSRegularExpression(
    pattern: #"(?:_(?:\{[^{}\n]+\}|[A-Za-z0-9*'](?![A-Za-z])|\\[A-Za-z]+)|\^(?:\{[^{}\n]+\}|[A-Za-z0-9*']|\\[A-Za-z]+))"#)
  private static let bracedMathArgRegex = try! NSRegularExpression(
    pattern: #"\\(?:frac|dfrac|tfrac|cfrac|sqrt|binom|dbinom|tbinom|mathbb|mathcal|mathfrak|mathscr|mathbf|boldsymbol|bm|mathrm|mathit|mathsf|mathtt|operatorname\*?|hat|widehat|tilde|widetilde|bar|overline|underline|vec|overrightarrow|overleftarrow|dot|ddot|dddot|overbrace|underbrace|overset|underset|stackrel|boxed|cancel|bcancel|xcancel|substack)\s*(?:\[[^\]\n]*\]\s*)?\{"#)
  private static let arithOrAlignRegex = try! NSRegularExpression(
    pattern: #"[+\-*/,&]|\\\\|\\(?:cdot|times|div|pm|mp|circ|oplus|otimes|cup|cap|wedge|vee|mid|qquad|quad)\b"#)
  private static let closePreRegex = try! NSRegularExpression(pattern: #"</pre\s*>"#, options: [.caseInsensitive])
  private static let closeScriptRegex = try! NSRegularExpression(pattern: #"</script\s*>"#, options: [.caseInsensitive])
  private static let closeStyleRegex = try! NSRegularExpression(pattern: #"</style\s*>"#, options: [.caseInsensitive])

  private static let mathEnvironments: Set<String> = [
    "aligned", "alignedat", "align", "align*", "alignat", "alignat*",
    "gathered", "gather", "gather*", "equation", "equation*", "split",
    "cases", "dcases", "rcases", "drcases",
    "matrix", "pmatrix", "bmatrix", "Bmatrix", "vmatrix", "Vmatrix", "smallmatrix",
    "array", "subarray", "CD",
  ]

  private static let nonAmpersandEnvironments: Set<String> = [
    "equation", "equation*", "subarray",
  ]

  private static let envWithExtraArg: Set<String> = [
    "array", "alignedat", "alignat", "alignat*", "subarray",
  ]

  private static let disallowedLatexCommands: Set<String> = [
    "documentclass", "usepackage", "newcommand", "renewcommand", "providecommand",
    "DeclareMathOperator", "def", "gdef", "edef", "xdef", "let", "futurelet",
    "section", "subsection", "subsubsection", "chapter", "paragraph", "subparagraph",
    "title", "author", "date", "maketitle", "tableofcontents", "footnote",
    "cite", "citep", "citet", "ref", "eqref", "pageref", "label",
    "include", "input", "bibliography", "bibliographystyle", "item", "caption",
    "centering", "emph", "par", "noindent", "newpage", "clearpage", "vspace",
    "href", "url", "includegraphics", "htmlClass", "htmlId", "htmlStyle", "htmlData",
  ]

  private static let textArgCommands: Set<String> = [
    "text", "textrm", "textbf", "textit", "textsf", "texttt", "textnormal",
    "mbox", "hbox", "operatorname",
    "mathrm", "mathbf", "mathsf", "mathtt", "mathit", "mathcal", "mathbb", "mathfrak", "mathscr",
    "tag", "color", "textcolor",
  ]

  private static let plainTextArgCommands: Set<String> = [
    "text", "textrm", "textbf", "textit", "textsf", "texttt", "textnormal",
    "hbox", "tag", "llap", "rlap",
  ]

  private static let structuralMathCommands: Set<String> = [
    "frac", "dfrac", "tfrac", "cfrac", "sqrt", "binom", "dbinom", "tbinom", "choose",
    "sum", "prod", "coprod", "int", "iint", "iiint", "oint", "oiint",
    "bigcup", "bigcap", "bigsqcup", "bigvee", "bigwedge", "bigoplus", "bigotimes", "bigodot", "biguplus",
    "lim", "limsup", "liminf", "overbrace", "underbrace", "overset", "underset", "stackrel",
    "boxed", "substack",
  ]

  private static let mathCommands: Set<String> = structuralMathCommands.union([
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
  ])

  private static let allowedBareMathWords: Set<String> = [
    "sin", "cos", "tan", "cot", "sec", "csc", "sinh", "cosh", "tanh", "arcsin", "arccos", "arctan",
    "log", "ln", "lg", "exp", "lim", "limsup", "liminf", "min", "max", "argmin", "argmax",
    "sup", "inf", "det", "dim", "ker", "deg", "gcd", "lcm", "mod", "arg", "sgn", "tr", "diag", "rank", "span",
    "Re", "Im", "Pr", "Var", "Cov", "Corr",
    "dx", "dy", "dz", "dt", "du", "dv", "dr", "ds", "dw", "dV", "dS", "dA", "dL", "dp", "dq",
  ]

  private static let proseStopwords: Set<String> = [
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
  ]

  private static let knownKatexCommands: Set<String> =
    mathCommands
    .union(textArgCommands)
    .subtracting(["mbox"])
    .union([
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
    ])

  private static let twoArgCommands: Set<String> = [
    "frac", "dfrac", "tfrac", "cfrac", "binom", "dbinom", "tbinom", "overset", "underset", "stackrel",
  ]

  private static let oneArgCommands: Set<String> = [
    "sqrt", "hat", "widehat", "tilde", "widetilde", "bar", "overline", "underline",
    "vec", "overrightarrow", "overleftarrow", "dot", "ddot", "dddot",
    "overbrace", "underbrace", "overbracket", "underbracket", "widecheck", "sout",
    "boxed", "cancel", "bcancel", "xcancel", "substack",
    "phantom", "vphantom", "hphantom", "smash", "mathclap", "mathllap",
    "xrightarrow", "xleftarrow", "xleftrightarrow", "xhookrightarrow", "xRightarrow", "xmapsto",
    "mathrm", "mathbf", "mathsf", "mathtt", "mathit", "mathcal", "mathbb", "mathfrak", "mathscr",
    "bold", "Bbb", "frak", "boldsymbol", "bm", "operatorname",
  ]

  private static let bareScriptOneArgCommands: Set<String> = [
    "mathrm", "mathbf", "mathsf", "mathtt", "mathit", "mathcal", "mathbb", "mathfrak", "mathscr",
    "bold", "Bbb", "frak", "dddot",
  ]

  private static let bareScriptTwoArgCommands: Set<String> = [
    "frac", "dfrac", "tfrac", "cfrac", "binom", "dbinom", "tbinom",
  ]

  private static let bareScriptTextCommands: Set<String> = [
    "text", "textrm", "textbf", "textit", "textsf", "texttt", "textnormal",
  ]

  private static let nonBareScriptCommands: Set<String> = [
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
  ]

  private static let optBracketArgCommands: Set<String> = [
    "sqrt", "smash", "xrightarrow", "xleftarrow", "xleftrightarrow", "xhookrightarrow", "xRightarrow", "xmapsto",
  ]

  private static let delimiterCommands: Set<String> = [
    "langle", "rangle", "lfloor", "rfloor", "lceil", "rceil",
    "lbrace", "rbrace", "lbrack", "rbrack",
    "lvert", "rvert", "lVert", "rVert", "vert", "Vert",
    "uparrow", "downarrow", "updownarrow", "Uparrow", "Downarrow", "Updownarrow",
    "backslash", "lgroup", "rgroup", "lmoustache", "rmoustache",
    "ulcorner", "urcorner", "llcorner", "lrcorner",
  ]

  fileprivate enum HtmlBlockKind: Equatable, Sendable {
    case comment, pre, script, style
  }

  private enum EnvironmentState {
    case none, matched, invalid
  }

  /// Incremental scan state for bare TeX block formulas up to the last settled paragraph boundary.
  public struct IncrementalState: Sendable {
    public let input: String
    public let live: Bool
    public let output: String
    public let active: Bool
    public let needsValidator: Bool
    public let validatorKey: String?
    public let settledInput: String
    public let settledOutput: String
    fileprivate let fence: String?
    fileprivate let inDollarBlock: Bool
    fileprivate let htmlBlock: HtmlBlockKind?
    fileprivate let inList: Bool
    fileprivate let blankBefore: Bool
  }

  private static func matches(_ regex: NSRegularExpression, in text: String) -> Bool {
    let range = NSRange(location: 0, length: text.utf16.count)
    return regex.firstMatch(in: text, options: [], range: range) != nil
  }

  private static func openingFence(_ line: String) -> String? {
    let range = NSRange(location: 0, length: line.utf16.count)
    guard let match = topLevelFence.firstMatch(in: line, options: [], range: range),
      let markerRange = Range(match.range(at: 1), in: line),
      let infoRange = Range(match.range(at: 2), in: line)
    else { return nil }
    let marker = String(line[markerRange])
    let info = line[infoRange]
    if marker.first == "`" && info.contains("`") { return nil }
    return marker
  }

  private static func closesFence(_ line: String, fence: String) -> Bool {
    let range = NSRange(location: 0, length: line.utf16.count)
    guard let match = topLevelFence.firstMatch(in: line, options: [], range: range),
      let markerRange = Range(match.range(at: 1), in: line),
      let infoRange = Range(match.range(at: 2), in: line)
    else { return false }
    let marker = line[markerRange]
    let info = String(line[infoRange])
    return marker.first == fence.first && marker.count >= fence.count && matches(trailingSpaces, in: info)
  }

  private static func indentOf(_ line: String) -> Int {
    var width = 0
    for scalar in line.unicodeScalars {
      if scalar == " " {
        width += 1
      } else if scalar == "\t" {
        width += 4 - (width % 4)
      } else {
        break
      }
    }
    return width
  }

  private static func opensDollarBlock(_ body: String) -> Bool {
    let range = NSRange(location: 0, length: body.utf16.count)
    guard let open = dollarBlockOpen.firstMatch(in: body, options: [], range: range),
      let openRange = Range(open.range, in: body)
    else { return false }
    return !body[openRange.upperBound...].contains("$$")
  }

  private static func closesDollarBlock(_ body: String) -> Bool {
    matches(dollarBlockClose, in: body)
  }

  private static func opensHtmlBlock(_ body: String) -> HtmlBlockKind? {
    if matches(htmlCommentOpen, in: body) {
      return body.contains("-->") ? nil : .comment
    }
    let range = NSRange(location: 0, length: body.utf16.count)
    guard let match = htmlRawBlockOpen.firstMatch(in: body, options: [], range: range),
      let tagRange = Range(match.range(at: 1), in: body)
    else { return nil }
    switch body[tagRange].lowercased() {
    case "pre": return matches(closePreRegex, in: body) ? nil : .pre
    case "script": return matches(closeScriptRegex, in: body) ? nil : .script
    case "style": return matches(closeStyleRegex, in: body) ? nil : .style
    default: return nil
    }
  }

  private static func closesHtmlBlock(_ body: String, kind: HtmlBlockKind) -> Bool {
    switch kind {
    case .comment: return body.contains("-->")
    case .pre: return matches(closePreRegex, in: body)
    case .script: return matches(closeScriptRegex, in: body)
    case .style: return matches(closeStyleRegex, in: body)
    }
  }

  private static func isAsciiLetter(_ scalar: Unicode.Scalar) -> Bool {
    let v = scalar.value
    return (v >= 65 && v <= 90) || (v >= 97 && v <= 122)
  }

  private static func hasCjkOrFullwidth(_ text: String) -> Bool {
    for scalar in text.unicodeScalars {
      let cp = scalar.value
      if (cp >= 0x4E00 && cp <= 0x9FFF)
        || (cp >= 0x3400 && cp <= 0x4DBF)
        || (cp >= 0xF900 && cp <= 0xFAFF)
        || (cp >= 0x20000 && cp <= 0x2FA1F)
        || (cp >= 0x30000 && cp <= 0x3347F)
        || (cp >= 0x3040 && cp <= 0x309F)
        || (cp >= 0x30A0 && cp <= 0x30FF)
        || (cp >= 0x31F0 && cp <= 0x31FF)
        || (cp >= 0xAC00 && cp <= 0xD7AF)
        || (cp >= 0x1100 && cp <= 0x11FF)
        || (cp >= 0x3130 && cp <= 0x318F)
        || (cp >= 0x2018 && cp <= 0x201F)
        || cp == 0x3001
        || cp == 0x3002
        || cp == 0x3005
        || cp == 0x3007
        || (cp >= 0x3008 && cp <= 0x3011)
        || (cp >= 0x3014 && cp <= 0x301B)
        || (cp >= 0xFF01 && cp <= 0xFF0F)
        || (cp >= 0xFF1A && cp <= 0xFF20)
        || (cp >= 0xFF3B && cp <= 0xFF40)
        || (cp >= 0xFF5B && cp <= 0xFF9F)
      {
        return true
      }
    }
    return false
  }

  private static func skipPercentComment(_ scalars: [Unicode.Scalar], start: Int, end: Int) -> Int {
    var i = start + 1
    while i < end && scalars[i] != "\n" { i += 1 }
    if i < end && scalars[i] == "\n" { i += 1 }
    return i
  }

  private static func skipWsAndComments(_ scalars: [Unicode.Scalar], start: Int) -> Int {
    var i = start
    while i < scalars.count {
      let ch = scalars[i]
      if ch == " " || ch == "\t" || ch == "\n" || ch == "\r" {
        i += 1
      } else if ch == "%" {
        i = skipPercentComment(scalars, start: i, end: scalars.count)
      } else {
        break
      }
    }
    return i
  }

  private static func hasUnescapedHash(_ scalars: [Unicode.Scalar], start: Int, end: Int) -> Bool {
    var i = start
    while i < end {
      let ch = scalars[i]
      if ch == "\\" {
        i += 2
        continue
      }
      if ch == "%" {
        i = skipPercentComment(scalars, start: i, end: end)
        continue
      }
      if ch == "#" || ch == "&" { return true }
      i += 1
    }
    return false
  }

  private static func hasDisallowedTextLapContent(_ scalars: [Unicode.Scalar], start: Int, end: Int) -> Bool {
    var i = start
    while i < end {
      let ch = scalars[i]
      if ch == "\\" {
        guard i + 1 < end else { return true }
        let next = scalars[i + 1]
        if next == "\\" || isAsciiLetter(next) { return true }
        i += 2
        continue
      }
      if ch == "%" {
        i = skipPercentComment(scalars, start: i, end: end)
        continue
      }
      if ch == "#" || ch == "&" || ch == "$" || ch == "^" || ch == "_" { return true }
      i += 1
    }
    return false
  }

  private static func skipBalancedBraces(_ scalars: [Unicode.Scalar], start: Int) -> Int {
    guard start < scalars.count, scalars[start] == "{" else { return -1 }
    var depth = 0
    var i = start
    while i < scalars.count {
      let ch = scalars[i]
      if ch == "\\" {
        i += 2
        continue
      }
      if ch == "%" {
        i = skipPercentComment(scalars, start: i, end: scalars.count)
        continue
      }
      if ch == "{" {
        depth += 1
      } else if ch == "}" {
        depth -= 1
        if depth == 0 { return i + 1 }
      }
      i += 1
    }
    return -1
  }

  private static func skipOptionalBracketArg(_ scalars: [Unicode.Scalar], start: Int) -> Int {
    let i = skipWsAndComments(scalars, start: start)
    guard i < scalars.count, scalars[i] == "[" else { return start }
    var braceDepth = 0
    var j = i + 1
    while j < scalars.count {
      let ch = scalars[j]
      if ch == "\\" {
        j += 2
        continue
      }
      if ch == "%" {
        j = skipPercentComment(scalars, start: j, end: scalars.count)
        continue
      }
      if ch == "{" {
        braceDepth += 1
      } else if ch == "}" {
        if braceDepth > 0 { braceDepth -= 1 }
      } else if ch == "]" && braceDepth == 0 {
        return j + 1
      }
      j += 1
    }
    return -1
  }

  private static func readTexArgEnd(_ scalars: [Unicode.Scalar], start: Int) -> Int {
    let i = skipWsAndComments(scalars, start: start)
    guard i < scalars.count else { return -1 }
    let ch = scalars[i]
    if ch == "}" || ch == "&" { return -1 }
    if ch == "{" { return skipBalancedBraces(scalars, start: i) }
    if ch == "\\" {
      guard i + 1 < scalars.count else { return -1 }
      let next = scalars[i + 1]
      if next == "\\" { return -1 }
      if isAsciiLetter(next) {
        var j = i + 1
        while j < scalars.count && isAsciiLetter(scalars[j]) { j += 1 }
        return j
      }
      return i + 2
    }
    return i + 1
  }

  private static func readDelimiterEnd(_ scalars: [Unicode.Scalar], start: Int) -> Int {
    let i = skipWsAndComments(scalars, start: start)
    guard i < scalars.count else { return -1 }
    let ch = scalars[i]
    if ch == "(" || ch == ")" || ch == "[" || ch == "]" || ch == "." || ch == "|" || ch == "/" || ch == "<" || ch == ">" {
      return i + 1
    }
    if ch == "\\" {
      guard i + 1 < scalars.count else { return -1 }
      let next = scalars[i + 1]
      if next == "{" || next == "}" || next == "|" || next == "\\" { return i + 2 }
      if isAsciiLetter(next) {
        var j = i + 1
        while j < scalars.count && isAsciiLetter(scalars[j]) { j += 1 }
        let cmd = String(String.UnicodeScalarView(scalars[(i + 1)..<j]))
        return delimiterCommands.contains(cmd) ? j : -1
      }
    }
    return -1
  }

  private static func stripTexForProseCheck(_ tex: String) -> String {
    let scalars = Array(tex.unicodeScalars)
    var out = String.UnicodeScalarView()
    out.reserveCapacity(scalars.count)
    var i = 0
    while i < scalars.count {
      let ch = scalars[i]
      if ch == "\\" {
        var j = i + 1
        while j < scalars.count && isAsciiLetter(scalars[j]) { j += 1 }
        if j == i + 1 {
          out.append(" ")
          i += min(2, scalars.count - i)
          continue
        }
        let cmd = String(String.UnicodeScalarView(scalars[(i + 1)..<j]))
        out.append(" ")
        i = j
        if (cmd == "operatorname" || cmd == "tag") && i < scalars.count && scalars[i] == "*" {
          i += 1
        }
        if cmd == "begin" || cmd == "end" {
          while i < scalars.count && (scalars[i] == " " || scalars[i] == "\t") { i += 1 }
          let closeEnv = skipBalancedBraces(scalars, start: i)
          if closeEnv != -1 {
            let envName = String(String.UnicodeScalarView(scalars[(i + 1)..<(closeEnv - 1)]))
              .trimmingCharacters(in: .whitespacesAndNewlines)
            i = closeEnv
            if cmd == "begin" && envWithExtraArg.contains(envName) {
              while i < scalars.count && (scalars[i] == " " || scalars[i] == "\t") { i += 1 }
              let closeExtra = skipBalancedBraces(scalars, start: i)
              if closeExtra != -1 { i = closeExtra }
            }
          }
          continue
        }
        if textArgCommands.contains(cmd) {
          while i < scalars.count && (scalars[i] == " " || scalars[i] == "\t") { i += 1 }
          let closeArg = skipBalancedBraces(scalars, start: i)
          if closeArg != -1 { i = closeArg }
        }
        continue
      }
      if (ch == "_" || ch == "^") && i + 1 < scalars.count && scalars[i + 1] == "{" {
        let closeGroup = skipBalancedBraces(scalars, start: i + 1)
        if closeGroup != -1 {
          let inner = String(String.UnicodeScalarView(scalars[(i + 2)..<(closeGroup - 1)]))
          if matches(simpleSubscript, in: inner) {
            out.append(" ")
            i = closeGroup
            continue
          }
        }
      }
      out.append(ch)
      i += 1
    }
    return String(out)
  }

  private static func inspectEnvironments(_ tex: String) -> EnvironmentState {
    var stack: [String] = []
    var matched = 0
    let range = NSRange(location: 0, length: tex.utf16.count)
    for match in envTokenRegex.matches(in: tex, options: [], range: range) {
      guard let kindRange = Range(match.range(at: 1), in: tex),
        let nameRange = Range(match.range(at: 2), in: tex)
      else { continue }
      let kind = tex[kindRange]
      let name = String(tex[nameRange])
      if !mathEnvironments.contains(name) { return .invalid }
      if kind == "begin" {
        stack.append(name)
      } else {
        guard stack.last == name else { return .invalid }
        stack.removeLast()
        matched += 1
      }
    }
    if !stack.isEmpty { return .invalid }
    return matched > 0 ? .matched : .none
  }

  private struct EnvFrame {
    let allowsAmp: Bool
    let braceDepth: Int
    let leftRightDepth: Int
    let optArgDepth: Int
  }

  private struct ScriptFrame {
    var hasSup: Bool = false
    var hasSub: Bool = false
    var primeRun: Bool = false
    var pendingScriptArgs: Int = 0
    var inBareScriptCmd: Bool = false
    let isScriptGroup: Bool
  }

  private static func resetScript(_ frame: inout ScriptFrame) {
    frame.hasSup = false
    frame.hasSub = false
    frame.primeRun = false
    frame.inBareScriptCmd = false
  }

  private static func finishAtom(_ frame: inout ScriptFrame) {
    if frame.pendingScriptArgs > 0 {
      frame.pendingScriptArgs -= 1
      if frame.pendingScriptArgs == 0 { frame.inBareScriptCmd = false }
    } else {
      resetScript(&frame)
    }
  }

  private static func isAllowedBareScriptEscape(_ ch: Unicode.Scalar) -> Bool {
    ch == " " || ch == "{" || ch == "}" || ch == "&" || ch == "%" || ch == "#" || ch == "_" || ch == "|" || ch == "$"
  }

  /// Synchronous structural validator for bare display TeX when KaTeX is not run inline:
  /// checks brace balance, `\left`/`\right` balance, environment matching, required argument
  /// counts on structural commands, and rejects unknown LaTeX commands.
  public static func validateDisplayTex(_ tex: String) -> Bool {
    let trimmed = tex.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty, trimmed.utf16.count <= maxCandidateChars else { return false }
    if inspectEnvironments(trimmed) == .invalid { return false }

    let scalars = Array(trimmed.unicodeScalars)
    var braceDepth = 0
    var leftRightBraceDepths: [Int] = []
    var optArgEnds: [Int] = []
    var envStack: [EnvFrame] = []
    var scriptStack: [ScriptFrame] = [ScriptFrame(isScriptGroup: false)]
    var i = 0
    while i < scalars.count {
      let ch = scalars[i]
      let topIdx = scriptStack.count - 1
      if ch == " " || ch == "\t" || ch == "\n" || ch == "\r" {
        scriptStack[topIdx].primeRun = false
        i += 1
        continue
      }
      if ch == "%" {
        i = skipPercentComment(scalars, start: i, end: scalars.count)
        continue
      }
      if ch == "{" {
        let isScriptGroup = scriptStack[topIdx].pendingScriptArgs > 0
        finishAtom(&scriptStack[topIdx])
        scriptStack.append(ScriptFrame(isScriptGroup: isScriptGroup))
        braceDepth += 1
        i += 1
        continue
      }
      if ch == "}" {
        if scriptStack[topIdx].pendingScriptArgs > 0 { return false }
        if leftRightBraceDepths.last == braceDepth { return false }
        braceDepth -= 1
        if braceDepth < 0 { return false }
        let popped = scriptStack.removeLast()
        if !popped.isScriptGroup && !scriptStack.isEmpty {
          resetScript(&scriptStack[scriptStack.count - 1])
        }
        i += 1
        continue
      }
      if ch == "]" && optArgEnds.last == i {
        if scriptStack[topIdx].pendingScriptArgs > 0 { return false }
        optArgEnds.removeLast()
        finishAtom(&scriptStack[topIdx])
        i += 1
        continue
      }
      if ch == "#" { return false }
      if ch == "&" {
        if scriptStack[topIdx].pendingScriptArgs > 0 { return false }
        guard let envTop = envStack.last,
          envTop.allowsAmp,
          envTop.braceDepth == braceDepth,
          envTop.leftRightDepth == leftRightBraceDepths.count,
          envTop.optArgDepth == optArgEnds.count
        else { return false }
        resetScript(&scriptStack[topIdx])
        i += 1
        continue
      }
      if ch == "^" || ch == "_" {
        if scriptStack[topIdx].pendingScriptArgs > 0 { return false }
        if ch == "^" {
          if scriptStack[topIdx].hasSup && !scriptStack[topIdx].primeRun { return false }
          scriptStack[topIdx].hasSup = true
        } else {
          if scriptStack[topIdx].hasSub { return false }
          scriptStack[topIdx].hasSub = true
        }
        scriptStack[topIdx].primeRun = false
        scriptStack[topIdx].pendingScriptArgs = 1
        i += 1
        continue
      }
      if ch == "'" {
        if scriptStack[topIdx].pendingScriptArgs > 0
          || (scriptStack[topIdx].hasSup && !scriptStack[topIdx].primeRun)
        {
          return false
        }
        scriptStack[topIdx].hasSup = true
        scriptStack[topIdx].primeRun = true
        i += 1
        continue
      }
      if ch == "\\" {
        guard i + 1 < scalars.count else { return false }
        if !isAsciiLetter(scalars[i + 1]) {
          if scriptStack[topIdx].pendingScriptArgs > 0 && !isAllowedBareScriptEscape(scalars[i + 1]) { return false }
          finishAtom(&scriptStack[topIdx])
          i += 2
          continue
        }
        var j = i + 1
        while j < scalars.count && isAsciiLetter(scalars[j]) { j += 1 }
        let cmd = String(String.UnicodeScalarView(scalars[(i + 1)..<j]))
        if disallowedLatexCommands.contains(cmd) || !knownKatexCommands.contains(cmd) { return false }
        let wasScriptArg = scriptStack[topIdx].pendingScriptArgs > 0
        i = j

        if cmd == "limits" || cmd == "nolimits" {
          if wasScriptArg { return false }
          scriptStack[topIdx].primeRun = false
          continue
        }
        if cmd == "left" {
          if wasScriptArg { return false }
          let delimEnd = readDelimiterEnd(scalars, start: i)
          if delimEnd == -1 { return false }
          leftRightBraceDepths.append(braceDepth)
          resetScript(&scriptStack[topIdx])
          i = delimEnd
          continue
        }
        if cmd == "right" {
          if wasScriptArg { return false }
          let delimEnd = readDelimiterEnd(scalars, start: i)
          if delimEnd == -1 { return false }
          guard leftRightBraceDepths.last == braceDepth else { return false }
          leftRightBraceDepths.removeLast()
          resetScript(&scriptStack[topIdx])
          i = delimEnd
          continue
        }
        if cmd == "begin" || cmd == "end" {
          if wasScriptArg { return false }
          i = skipWsAndComments(scalars, start: i)
          let closeEnv = skipBalancedBraces(scalars, start: i)
          if closeEnv == -1 { return false }
          let envName = String(String.UnicodeScalarView(scalars[(i + 1)..<(closeEnv - 1)]))
            .trimmingCharacters(in: .whitespacesAndNewlines)
          if !mathEnvironments.contains(envName) { return false }
          i = closeEnv
          if cmd == "begin" {
            if envWithExtraArg.contains(envName) {
              i = skipWsAndComments(scalars, start: i)
              let closeExtra = skipBalancedBraces(scalars, start: i)
              if closeExtra == -1 { return false }
              i = closeExtra
            }
            envStack.append(
              EnvFrame(
                allowsAmp: !nonAmpersandEnvironments.contains(envName),
                braceDepth: braceDepth,
                leftRightDepth: leftRightBraceDepths.count,
                optArgDepth: optArgEnds.count
              ))
          } else {
            guard let envTop = envStack.popLast(),
              envTop.braceDepth == braceDepth,
              envTop.leftRightDepth == leftRightBraceDepths.count,
              envTop.optArgDepth == optArgEnds.count
            else { return false }
          }
          resetScript(&scriptStack[topIdx])
          continue
        }
        if plainTextArgCommands.contains(cmd) {
          if wasScriptArg && (scriptStack[topIdx].inBareScriptCmd || !bareScriptTextCommands.contains(cmd)) {
            return false
          }
          if cmd == "tag" && i < scalars.count && scalars[i] == "*" { i += 1 }
          let scan = skipWsAndComments(scalars, start: i)
          if scan < scalars.count && scalars[scan] == "{" {
            let closeArg = skipBalancedBraces(scalars, start: scan)
            if closeArg == -1 { return false }
            if hasUnescapedHash(scalars, start: scan + 1, end: closeArg - 1) { return false }
            if (cmd == "llap" || cmd == "rlap")
              && hasDisallowedTextLapContent(scalars, start: scan + 1, end: closeArg - 1)
            {
              return false
            }
            i = closeArg
            finishAtom(&scriptStack[topIdx])
            continue
          }
          if scan >= scalars.count || scalars[scan] == "#" { return false }
          if cmd == "llap" || cmd == "rlap" {
            let next = scalars[scan]
            if next == "\\" || next == "$" || next == "^" || next == "_" || next == "&" || next == "}" {
              return false
            }
          }
          let argEnd = readTexArgEnd(scalars, start: scan)
          if argEnd == -1 { return false }
          i = argEnd
          finishAtom(&scriptStack[topIdx])
          continue
        }
        if cmd == "color" {
          if wasScriptArg { return false }
          let scan = skipWsAndComments(scalars, start: i)
          let colorEnd = skipBalancedBraces(scalars, start: scan)
          if colorEnd == -1 { return false }
          i = colorEnd
          resetScript(&scriptStack[topIdx])
          continue
        }
        if cmd == "textcolor" {
          if wasScriptArg { return false }
          let scan = skipWsAndComments(scalars, start: i)
          let colorEnd = skipBalancedBraces(scalars, start: scan)
          if colorEnd == -1 { return false }
          let bodyStart = skipWsAndComments(scalars, start: colorEnd)
          if skipBalancedBraces(scalars, start: bodyStart) == -1 { return false }
          i = bodyStart
          resetScript(&scriptStack[topIdx])
          continue
        }
        if twoArgCommands.contains(cmd) {
          if wasScriptArg && (scriptStack[topIdx].inBareScriptCmd || !bareScriptTwoArgCommands.contains(cmd)) {
            return false
          }
          var scan = i
          if cmd == "stackrel" {
            scan = skipOptionalBracketArg(scalars, start: scan)
            if scan == -1 { return false }
          }
          let firstEnd = readTexArgEnd(scalars, start: scan)
          if firstEnd == -1 { return false }
          if readTexArgEnd(scalars, start: firstEnd) == -1 { return false }
          if wasScriptArg {
            scriptStack[topIdx].pendingScriptArgs += 1
            scriptStack[topIdx].inBareScriptCmd = true
          } else {
            resetScript(&scriptStack[topIdx])
          }
          continue
        }
        if oneArgCommands.contains(cmd) {
          if wasScriptArg && (scriptStack[topIdx].inBareScriptCmd || !bareScriptOneArgCommands.contains(cmd)) {
            return false
          }
          if cmd == "operatorname" && i < scalars.count && scalars[i] == "*" { i += 1 }
          var scan = i
          if optBracketArgCommands.contains(cmd) {
            let optStart = skipWsAndComments(scalars, start: scan)
            if optStart < scalars.count && scalars[optStart] == "[" {
              scan = skipOptionalBracketArg(scalars, start: optStart)
              if scan == -1 { return false }
              optArgEnds.append(scan - 1)
            }
          }
          if readTexArgEnd(scalars, start: scan) == -1 { return false }
          if wasScriptArg {
            scriptStack[topIdx].inBareScriptCmd = true
          } else {
            resetScript(&scriptStack[topIdx])
          }
          continue
        }
        if wasScriptArg && nonBareScriptCommands.contains(cmd) { return false }
        finishAtom(&scriptStack[topIdx])
        continue
      }
      finishAtom(&scriptStack[topIdx])
      i += 1
    }

    return braceDepth == 0
      && leftRightBraceDepths.isEmpty
      && optArgEnds.isEmpty
      && envStack.isEmpty
      && scriptStack[0].pendingScriptArgs == 0
  }

  /// Returns whether a standalone Markdown paragraph satisfies high-confidence multi-signal
  /// bare-TeX criteria (before display TeX validation).
  public static func isBareMathParagraph(_ paragraph: String) -> Bool {
    let trimmed = paragraph.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty, trimmed.utf16.count <= maxCandidateChars else { return false }
    guard trimmed.contains("\\") else { return false }

    if trimmed.contains("`") { return false }
    if matches(unescapedDollar, in: trimmed) { return false }
    if matches(unescapedBracketMath, in: trimmed) { return false }
    if matches(urlScheme, in: trimmed) { return false }
    if matches(windowsDrivePath, in: trimmed) { return false }
    if matches(uncPath, in: trimmed) { return false }
    if matches(markdownLink, in: trimmed) { return false }
    if matches(markdownStrong, in: trimmed) { return false }
    if matches(codeOperator, in: trimmed) { return false }
    if matches(jsonPair, in: trimmed) { return false }
    if matches(htmlTag, in: trimmed) { return false }

    let envState = inspectEnvironments(trimmed)
    if envState == .invalid { return false }

    let rawLines = TextLines.split(trimmed)
    guard let firstLine = rawLines.first else { return false }
    if matches(atxHeadingLine, in: firstLine)
      || matches(listItemLine, in: firstLine)
      || matches(linkRefDefLine, in: firstLine)
      || matches(htmlStartLine, in: firstLine)
    {
      return false
    }
    for (idx, line) in rawLines.enumerated() {
      if matches(blockquoteLine, in: line) { return false }
      if matches(thematicBreakLine, in: line) { return false }
      if matches(tableSeparatorLine, in: line) { return false }
      if idx > 0 && matches(setextUnderline, in: line) { return false }
      if idx > 0 && envState == .none && matches(listItemLine, in: line) { return false }
    }

    var mathCmdCount = 0
    var structuralCmdCount = 0
    let trimmedRange = NSRange(location: 0, length: trimmed.utf16.count)
    for match in commandRegex.matches(in: trimmed, options: [], range: trimmedRange) {
      guard let cmdRange = Range(match.range(at: 1), in: trimmed) else { continue }
      let cmd = String(trimmed[cmdRange])
      if disallowedLatexCommands.contains(cmd) { return false }
      if mathCommands.contains(cmd) {
        mathCmdCount += 1
        if structuralMathCommands.contains(cmd) { structuralCmdCount += 1 }
      }
    }

    if envState == .none && mathCmdCount == 0 { return false }

    let stripped = stripTexForProseCheck(trimmed)
    if hasCjkOrFullwidth(stripped) { return false }
    if matches(proseLabelPrefix, in: stripped) { return false }
    if matches(sentencePeriodWord, in: stripped) { return false }
    if matches(trailingQuestion, in: stripped) { return false }
    if matches(consecutiveBareWords, in: stripped) { return false }
    if matches(snakeCaseIdent, in: stripped) { return false }
    if matches(camelCaseIdent, in: stripped) { return false }

    let strippedScalars = Array(stripped.unicodeScalars)
    var longBareWords = 0
    var idx = 0
    while idx < strippedScalars.count {
      if !isAsciiLetter(strippedScalars[idx]) {
        idx += 1
        continue
      }
      let start = idx
      while idx < strippedScalars.count && isAsciiLetter(strippedScalars[idx]) { idx += 1 }
      if idx - start < 2 { continue }
      let word = String(String.UnicodeScalarView(strippedScalars[start..<idx]))
      if allowedBareMathWords.contains(word) { continue }
      if proseStopwords.contains(word.lowercased()) { return false }
      if word.count >= 4 {
        longBareWords += 1
        if longBareWords >= 3 { return false }
      }
    }

    let hasRelation = matches(relationRegex, in: trimmed)
    let hasSubSup = matches(subSupRegex, in: trimmed)
    let hasBracedMathArg = matches(bracedMathArgRegex, in: trimmed)
    let hasArithOrAlign = matches(arithOrAlignRegex, in: trimmed)

    if envState == .matched {
      return hasRelation || hasSubSup || hasArithOrAlign || mathCmdCount > 0
    }

    if mathCmdCount >= 2 && (hasRelation || hasSubSup || hasBracedMathArg) { return true }
    if structuralCmdCount >= 1 && (hasBracedMathArg || hasSubSup) && (hasRelation || hasArithOrAlign) {
      return true
    }
    if mathCmdCount >= 1 && hasRelation && hasSubSup { return true }
    return false
  }

  private struct ScanResult {
    let tailOut: String
    let needsValidator: Bool
    let settledEnd: Int
    let settledTailOut: String
    let settledFence: String?
    let settledInDollarBlock: Bool
    let settledHtmlBlock: HtmlBlockKind?
    let settledInList: Bool
    let settledBlankBefore: Bool
  }

  private static func splitLinesPreservingNewlines(_ text: String) -> [String] {
    guard !text.isEmpty else { return [] }
    let scalars = text.unicodeScalars
    var lines: [String] = []
    var start = scalars.startIndex
    var idx = start
    while idx < scalars.endIndex {
      let next = scalars.index(after: idx)
      if scalars[idx] == "\n" {
        lines.append(String(text[start..<next]))
        start = next
      }
      idx = next
    }
    if start < scalars.endIndex {
      lines.append(String(text[start..<scalars.endIndex]))
    }
    return lines
  }

  private static func endsWithNewline(_ line: String) -> Bool {
    line.unicodeScalars.last == "\n"
  }

  private static func stripLineEnding(_ line: String) -> String {
    var view = line.unicodeScalars[...]
    if view.last == "\n" {
      view = view.dropLast()
      if view.last == "\r" { view = view.dropLast() }
    }
    return String(view)
  }

  private static func wrapDisplayMath(_ paragraphText: String) -> String {
    let scalars = paragraphText.unicodeScalars
    let trailing: String
    let body: String
    if scalars.last == "\n" {
      let beforeLF = scalars.dropLast()
      if beforeLF.last == "\r" {
        trailing = "\r\n"
        body = String(beforeLF.dropLast())
      } else {
        trailing = "\n"
        body = String(beforeLF)
      }
    } else {
      trailing = ""
      body = paragraphText
    }
    return "$$\n\(body)\n$$\(trailing)"
  }

  private static func scanBareMath(
    tail: String,
    live: Bool,
    initialFence: String?,
    initialInDollarBlock: Bool,
    initialHtmlBlock: HtmlBlockKind?,
    initialInList: Bool,
    initialBlankBefore: Bool,
    validate: ((String) throws -> Bool)?
  ) -> ScanResult {
    let lines = splitLinesPreservingNewlines(tail)
    var tailOut = ""
    tailOut.reserveCapacity(tail.utf8.count)
    var needsValidator = false
    var fence = initialFence
    var inDollarBlock = initialInDollarBlock
    var htmlBlock = initialHtmlBlock
    var inList = initialInList
    var blankBefore = initialBlankBefore
    var consumedUtf8 = 0
    var canSettle = true
    var settledEnd = 0
    var settledTailOutUtf8 = 0
    var settledFence = initialFence
    var settledInDollarBlock = initialInDollarBlock
    var settledHtmlBlock = initialHtmlBlock
    var settledInList = initialInList
    var settledBlankBefore = initialBlankBefore

    func settle() {
      settledEnd = consumedUtf8
      settledTailOutUtf8 = tailOut.utf8.count
      settledFence = fence
      settledInDollarBlock = inDollarBlock
      settledHtmlBlock = htmlBlock
      settledInList = inList
      settledBlankBefore = blankBefore
    }

    var i = 0
    while i < lines.count {
      let line = lines[i]
      let body = stripLineEnding(line)

      if let activeFence = fence {
        tailOut += line
        consumedUtf8 += line.utf8.count
        if closesFence(body, fence: activeFence) {
          fence = nil
          blankBefore = false
        }
        if canSettle && endsWithNewline(line) { settle() }
        i += 1
        continue
      }

      if inDollarBlock {
        tailOut += line
        consumedUtf8 += line.utf8.count
        if closesDollarBlock(body) {
          inDollarBlock = false
          blankBefore = false
        }
        if canSettle && endsWithNewline(line) { settle() }
        i += 1
        continue
      }

      if let activeHtml = htmlBlock {
        tailOut += line
        consumedUtf8 += line.utf8.count
        if closesHtmlBlock(body, kind: activeHtml) {
          htmlBlock = nil
          blankBefore = false
        }
        if canSettle && endsWithNewline(line) { settle() }
        i += 1
        continue
      }

      if body.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
        tailOut += line
        consumedUtf8 += line.utf8.count
        if endsWithNewline(line) {
          blankBefore = true
          if canSettle { settle() }
        } else {
          canSettle = false
        }
        i += 1
        continue
      }

      if let fenceOpen = openingFence(body) {
        fence = fenceOpen
        if indentOf(body) == 0 && blankBefore { inList = false }
        blankBefore = false
        tailOut += line
        consumedUtf8 += line.utf8.count
        if canSettle && endsWithNewline(line) { settle() }
        i += 1
        continue
      }

      if opensDollarBlock(body) {
        inDollarBlock = true
        if indentOf(body) == 0 && blankBefore { inList = false }
        blankBefore = false
        tailOut += line
        consumedUtf8 += line.utf8.count
        if canSettle && endsWithNewline(line) { settle() }
        i += 1
        continue
      }

      if let htmlOpen = opensHtmlBlock(body) {
        htmlBlock = htmlOpen
        if indentOf(body) == 0 && blankBefore { inList = false }
        blankBefore = false
        tailOut += line
        consumedUtf8 += line.utf8.count
        if canSettle && endsWithNewline(line) { settle() }
        i += 1
        continue
      }

      let wasBlankBefore = blankBefore
      let firstIndent = indentOf(body)
      if matches(listItemLine, in: body) {
        inList = true
      } else if firstIndent == 0 && wasBlankBefore {
        inList = false
      }

      if !wasBlankBefore {
        blankBefore = false
        tailOut += line
        consumedUtf8 += line.utf8.count
        if canSettle && endsWithNewline(line) { settle() }
        i += 1
        continue
      }

      var end = i
      while end + 1 < lines.count {
        let nextBody = stripLineEnding(lines[end + 1])
        if nextBody.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
          || openingFence(nextBody) != nil
          || opensDollarBlock(nextBody)
          || opensHtmlBlock(nextBody) != nil
        {
          break
        }
        end += 1
      }

      var rawParagraph = ""
      for j in i...end { rawParagraph += lines[j] }

      let nextLine: String? = end + 1 < lines.count ? lines[end + 1] : nil
      let nextIsCompleteBlank =
        nextLine.map {
          stripLineEnding($0).trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && endsWithNewline($0)
        } ?? false
      let atEofOrTrailingWhitespace =
        nextLine == nil
        || (end + 1 == lines.count - 1
          && stripLineEnding(nextLine!).trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)

      let indentedCode = firstIndent >= 4 || (inList && firstIndent >= 2)
      let closedForConversion = nextIsCompleteBlank || (!live && atEofOrTrailingWhitespace)

      var converted = false
      if !indentedCode && closedForConversion && isBareMathParagraph(rawParagraph) {
        let candidateTex = rawParagraph.trimmingCharacters(in: .whitespacesAndNewlines)
        if let validate {
          let valid: Bool
          do {
            valid = try validate(candidateTex)
          } catch {
            valid = false
          }
          if valid {
            tailOut += wrapDisplayMath(rawParagraph)
            converted = true
          }
        } else {
          needsValidator = true
          canSettle = false
        }
      }

      if !converted {
        tailOut += rawParagraph
      }

      consumedUtf8 += rawParagraph.utf8.count
      i = end + 1
      blankBefore = false

      if canSettle && nextIsCompleteBlank {
        settle()
      } else if !nextIsCompleteBlank {
        canSettle = false
      }
    }

    let settledTailOut: String
    if live && settledEnd > 0 {
      let endIdx = tailOut.utf8.index(tailOut.utf8.startIndex, offsetBy: settledTailOutUtf8)
      settledTailOut = String(tailOut[..<endIdx])
    } else {
      settledTailOut = ""
    }

    return ScanResult(
      tailOut: tailOut,
      needsValidator: needsValidator,
      settledEnd: settledEnd,
      settledTailOut: settledTailOut,
      settledFence: settledFence,
      settledInDollarBlock: settledInDollarBlock,
      settledHtmlBlock: settledHtmlBlock,
      settledInList: settledInList,
      settledBlankBefore: settledBlankBefore
    )
  }

  /// Incremental version of `fence`: reuses settled prefixes while `markdown` only grows.
  public static func fenceIncremental(
    _ markdown: String,
    live: Bool,
    previous: IncrementalState? = nil,
    trustedAppend: Bool = false,
    validatorKey: String? = nil,
    validate: ((String) throws -> Bool)? = nil
  ) -> IncrementalState {
    let effectiveKey: String? = validate == nil ? nil : (validatorKey ?? "default")

    if let previous,
      previous.input == markdown,
      previous.live == live,
      previous.validatorKey == effectiveKey
    {
      return previous
    }

    if let previous,
      !previous.active,
      previous.validatorKey == effectiveKey,
      markdown.utf8.count >= previous.input.utf8.count,
      trustedAppend || markdown.hasPrefix(previous.input)
    {
      let startIdx = markdown.utf8.index(markdown.utf8.startIndex, offsetBy: previous.input.utf8.count)
      if !markdown.utf8[startIdx...].contains(0x5C) {
        return IncrementalState(
          input: markdown,
          live: live,
          output: markdown,
          active: false,
          needsValidator: false,
          validatorKey: effectiveKey,
          settledInput: "",
          settledOutput: "",
          fence: nil,
          inDollarBlock: false,
          htmlBlock: nil,
          inList: false,
          blankBefore: true
        )
      }
    }

    if let previous,
      previous.active,
      previous.validatorKey == effectiveKey,
      !previous.settledInput.isEmpty,
      markdown.utf8.count >= previous.settledInput.utf8.count,
      trustedAppend || markdown.hasPrefix(previous.settledInput)
    {
      let baseOffset = previous.settledInput.utf8.count
      let tailStart = markdown.utf8.index(markdown.utf8.startIndex, offsetBy: baseOffset)
      let tail = String(markdown[tailStart...])
      let scanned = scanBareMath(
        tail: tail,
        live: live,
        initialFence: previous.fence,
        initialInDollarBlock: previous.inDollarBlock,
        initialHtmlBlock: previous.htmlBlock,
        initialInList: previous.inList,
        initialBlankBefore: previous.blankBefore,
        validate: validate
      )
      let output = previous.settledOutput + scanned.tailOut
      if !live {
        return IncrementalState(
          input: markdown,
          live: live,
          output: output,
          active: true,
          needsValidator: scanned.needsValidator,
          validatorKey: effectiveKey,
          settledInput: "",
          settledOutput: "",
          fence: nil,
          inDollarBlock: false,
          htmlBlock: nil,
          inList: false,
          blankBefore: true
        )
      }
      let settledInput: String
      let settledOutput: String
      if scanned.settledEnd > 0 {
        let settledLimit = markdown.utf8.index(markdown.utf8.startIndex, offsetBy: baseOffset + scanned.settledEnd)
        settledInput = String(markdown[..<settledLimit])
        settledOutput = previous.settledOutput + scanned.settledTailOut
      } else {
        settledInput = previous.settledInput
        settledOutput = previous.settledOutput
      }
      return IncrementalState(
        input: markdown,
        live: live,
        output: output,
        active: true,
        needsValidator: scanned.needsValidator,
        validatorKey: effectiveKey,
        settledInput: settledInput,
        settledOutput: settledOutput,
        fence: scanned.settledEnd > 0 ? scanned.settledFence : previous.fence,
        inDollarBlock: scanned.settledEnd > 0 ? scanned.settledInDollarBlock : previous.inDollarBlock,
        htmlBlock: scanned.settledEnd > 0 ? scanned.settledHtmlBlock : previous.htmlBlock,
        inList: scanned.settledEnd > 0 ? scanned.settledInList : previous.inList,
        blankBefore: scanned.settledEnd > 0 ? scanned.settledBlankBefore : previous.blankBefore
      )
    }

    if !markdown.utf8.contains(0x5C) {
      return IncrementalState(
        input: markdown,
        live: live,
        output: markdown,
        active: false,
        needsValidator: false,
        validatorKey: effectiveKey,
        settledInput: "",
        settledOutput: "",
        fence: nil,
        inDollarBlock: false,
        htmlBlock: nil,
        inList: false,
        blankBefore: true
      )
    }

    let scanned = scanBareMath(
      tail: markdown,
      live: live,
      initialFence: nil,
      initialInDollarBlock: false,
      initialHtmlBlock: nil,
      initialInList: false,
      initialBlankBefore: true,
      validate: validate
    )
    let settledInput: String
    if live && scanned.settledEnd > 0 {
      let settledLimit = markdown.utf8.index(markdown.utf8.startIndex, offsetBy: scanned.settledEnd)
      settledInput = String(markdown[..<settledLimit])
    } else {
      settledInput = ""
    }
    return IncrementalState(
      input: markdown,
      live: live,
      output: scanned.tailOut,
      active: true,
      needsValidator: scanned.needsValidator,
      validatorKey: effectiveKey,
      settledInput: settledInput,
      settledOutput: live && scanned.settledEnd > 0 ? scanned.settledTailOut : "",
      fence: live && scanned.settledEnd > 0 ? scanned.settledFence : nil,
      inDollarBlock: live && scanned.settledEnd > 0 ? scanned.settledInDollarBlock : false,
      htmlBlock: live && scanned.settledEnd > 0 ? scanned.settledHtmlBlock : nil,
      inList: live && scanned.settledEnd > 0 ? scanned.settledInList : false,
      blankBefore: live && scanned.settledEnd > 0 ? scanned.settledBlankBefore : true
    )
  }

  /// Wraps standalone bare TeX block paragraphs as `$$...$$` when they pass high-confidence
  /// heuristics and `validate`.
  public static func fence(
    _ markdown: String,
    live: Bool,
    validate: ((String) throws -> Bool)? = nil
  ) -> String {
    fenceIncremental(markdown, live: live, previous: nil, trustedAppend: false, validate: validate).output
  }
}
