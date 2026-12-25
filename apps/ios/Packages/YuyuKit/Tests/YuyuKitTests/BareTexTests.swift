import Foundation
import Testing

@testable import YuyuKit

@Suite("BareTex")
struct BareTexTests {
  @Test func wrapsCanonicalAndDesktopPositiveCases() {
    let simple = #"\frac{a}{b} = c"#
    #expect(MathMarkup.prepare(simple) == "```math\n\(simple)\n```")

    let issueInput = "Here is the result:\n\na = \\frac{b}{c},\\qquad d = \\sqrt{e}\n\nNext paragraph."
    #expect(
      BareTex.fence(issueInput, live: false, validate: BareTex.validateDisplayTex)
        == "Here is the result:\n\n$$\na = \\frac{b}{c},\\qquad d = \\sqrt{e}\n$$\n\nNext paragraph."
    )
    #expect(
      MathMarkup.prepare(issueInput)
        == "Here is the result:\n\n```math\na = \\frac{b}{c},\\qquad d = \\sqrt{e}\n```\n\nNext paragraph."
    )

    let formula = #"a = \frac{b}{c},\qquad d = \sqrt{e}"#
    #expect(BareTex.fence(formula, live: false, validate: BareTex.validateDisplayTex) == "$$\n\(formula)\n$$")

    let envCases = [
      ["\\begin{aligned}", "  a &= \\frac{b}{c} \\\\[4pt]", "  d &= \\sqrt{e}", "\\end{aligned}"].joined(separator: "\n"),
      ["\\begin{equation}", "E = mc^2", "\\end{equation}"].joined(separator: "\n"),
      ["\\begin{pmatrix}", "1 & 0 \\\\", "0 & 1", "\\end{pmatrix}"].joined(separator: "\n"),
      ["f(x) = \\begin{cases}", "x^2, & \\text{if } x \\ge 0 \\\\", "-x, & \\text{otherwise}", "\\end{cases}"].joined(
        separator: "\n"),
      ["\\begin{align*}", "x_1 &= \\alpha + \\beta \\\\", "x_2 &= \\gamma - \\delta", "\\end{align*}"].joined(
        separator: "\n"),
    ]
    for block in envCases {
      #expect(BareTex.fence(block, live: false, validate: BareTex.validateDisplayTex) == "$$\n\(block)\n$$")
    }

    let calculus = [
      #"\int_{0}^{\infty} e^{-x^2}\,dx = \frac{\sqrt{\pi}}{2}"#,
      #"\sum_{n=1}^{\infty} \frac{1}{n^2} = \frac{\pi^2}{6}"#,
      #"\lim_{x \to 0} \frac{\sin x}{x} = 1"#,
      #"\prod_{k=1}^{n} (1 + x_k) \ge 1 + \sum_{k=1}^{n} x_k"#,
    ]
    for item in calculus {
      #expect(BareTex.fence(item, live: false, validate: BareTex.validateDisplayTex) == "$$\n\(item)\n$$")
    }

    let rich = [
      #"\nabla \cdot \mathbf{E} = \frac{\rho}{\varepsilon_0}"#,
      #"\alpha + \beta \leq \gamma \cdot \delta"#,
      #"\theta^* = \arg\min_{\theta \in \mathbb{R}^d} \mathcal{L}(\theta)"#,
      #"P(A \mid B) = \frac{P(B \mid A) P(A)}{P(B)}"#,
      #"\frac{\partial u}{\partial t} = \alpha \nabla^2 u"#,
      #"e^{i\pi} + 1 = 0"#,
      #"V_{out} = \frac{R_2}{R_1 + R_2} V_{in}"#,
      #"\text{MSE} = \frac{1}{n} \sum_{i=1}^{n} (y_i - \hat{y}_i)^2"#,
      "\\text{\u{51C6}\u{786E}\u{7387}} = \\frac{\\text{TP} + \\text{TN}}{\\text{TP} + \\text{TN} + \\text{FP} + \\text{FN}}",
      #"f:\mathbb{R}\to\mathbb{R}, \quad f(x) = \sqrt{x^2 + 1}"#,
    ]
    for item in rich {
      #expect(BareTex.fence(item, live: false, validate: BareTex.validateDisplayTex) == "$$\n\(item)\n$$")
    }

    let crlfInput = "Intro\r\n\r\n  a = \\frac{b}{c},\\qquad d = \\sqrt{e}\r\n\r\nOutro"
    #expect(
      BareTex.fence(crlfInput, live: false, validate: BareTex.validateDisplayTex)
        == "Intro\r\n\r\n$$\n  a = \\frac{b}{c},\\qquad d = \\sqrt{e}\n$$\r\n\r\nOutro"
    )
  }

  @Test func leavesAllDesktopNegativeCasesUntouched() {
    let delimited = [
      #"$a = \frac{b}{c}$"#,
      #"$$a = \frac{b}{c}$$"#,
      "$$\na = \\frac{b}{c},\\qquad d = \\sqrt{e}\n$$",
      "$$\na = \\frac{b}{c}\n\nd = \\sqrt{e}\n$$",
      #"\(a = \frac{b}{c}\)"#,
      #"\[a = \frac{b}{c}\]"#,
      #"$a = \frac{b}{c}$ and d = \sqrt{e}"#,
    ]
    for input in delimited {
      #expect(BareTex.fence(input, live: false, validate: BareTex.validateDisplayTex) == input)
    }

    let code = [
      "```tex\na = \\frac{b}{c},\\qquad d = \\sqrt{e}\n```",
      "```\na = \\frac{b}{c},\\qquad d = \\sqrt{e}\n```",
      "~~~latex\n\\begin{aligned}\na &= \\frac{b}{c}\n\\end{aligned}\n~~~",
      "    a = \\frac{b}{c},\\qquad d = \\sqrt{e}",
      "\ta = \\frac{b}{c},\\qquad d = \\sqrt{e}",
      #"`a = \frac{b}{c},\qquad d = \sqrt{e}`"#,
      #"Use `\frac{a}{b}` or \frac in LaTeX tutorials"#,
    ]
    for input in code {
      #expect(BareTex.fence(input, live: false, validate: BareTex.validateDisplayTex) == input)
    }

    let windowsPaths = [
      #"C:\Users\name\frac_test"#,
      #"C:\Users\alice\Documents\sum_2026 = 10"#,
      #"D:\dev\alpha\beta = \gamma"#,
      #"\\server\share\file"#,
      #"\\fileserver\math\frac_1 = 2"#,
      #"c:\temp\frac = \sqrt{2}"#,
    ]
    for input in windowsPaths {
      #expect(BareTex.fence(input, live: false, validate: BareTex.validateDisplayTex) == input)
      #expect(MathMarkup.prepare(input) == input)
    }

    let prose = [
      #"Use \frac{a}{b} or \frac in LaTeX tutorials"#,
      #"Use \frac{a}{b} or \sqrt{x} in LaTeX tutorials."#,
      #"In LaTeX, \frac{a}{b} = c renders a fraction."#,
      #"For example, \sum_{i=1}^n x_i = 0 represents the sum."#,
      #"Note: \frac{1}{2} + \frac{1}{2} = 1 is a simple identity."#,
      #"a = \frac{b}{c} where c \neq 0"#,
      "\u{516C}\u{5F0F} a = \\frac{b}{c} \u{8868}\u{793A}\u{6BD4}\u{503C}\u{3002}",
      "a = \\frac{b}{c}\u{FF0C}\u{5176}\u{4E2D} c \\neq 0",
      #"Here \alpha = 0.05 and \beta = 0.2."#,
      #"What is \frac{1}{2} + \frac{1}{3}?"#,
    ]
    for input in prose {
      #expect(BareTex.fence(input, live: false, validate: BareTex.validateDisplayTex) == input)
    }

    let preambles = [
      "\\documentclass{article}\n\\usepackage{amsmath}\n\\begin{document}\na = \\frac{b}{c}\n\\end{document}",
      "\\begin{itemize}\n\\item a = \\frac{b}{c}\n\\end{itemize}",
      #"\newcommand{\R}{\mathbb{R}}"#,
      #"\href{https://example.com}{\frac{a}{b}} = 1"#,
      #"\includegraphics{plot.png}"#,
      #"\htmlClass{x}{\frac{a}{b}} = 1"#,
    ]
    for input in preambles {
      #expect(BareTex.fence(input, live: false, validate: BareTex.validateDisplayTex) == input)
    }

    let invalid = [
      #"a = \frac{b}{c"#,
      #"a = \frac{b}"#,
      "\\begin{aligned}\na &= \\frac{b}{c}",
      "\\begin{aligned}\na &= \\frac{b}{c}\n\\end{equation}",
      #"a = \frac{b}{c} + \notarealcommand{d}"#,
      #"\left( a + \frac{b}{c}"#,
      #"\frac{1}{2} + \frac{1}{3} = \frac{5}{6"#,
    ]
    for input in invalid {
      #expect(BareTex.fence(input, live: false, validate: BareTex.validateDisplayTex) == input)
    }

    let misc = [
      #"a \ b"#,
      #"a \ b = c"#,
      #"\alpha"#,
      #"x = \alpha"#,
      "a = b + c",
      #"foo_bar = \alpha"#,
      #"totalCount = \alpha + \beta"#,
      #"const x = \frac{1}{2}"#,
      #"{"formula": "a = \\frac{b}{c}"}"#,
      #"https://example.com/?a=\frac{b}{c}"#,
      #"# a = \frac{b}{c},\qquad d = \sqrt{e}"#,
      #"> a = \frac{b}{c},\qquad d = \sqrt{e}"#,
      #"- a = \frac{b}{c},\qquad d = \sqrt{e}"#,
      #"1. a = \frac{b}{c},\qquad d = \sqrt{e}"#,
      "- item 1\n\n  a = \\frac{b}{c},\\qquad d = \\sqrt{e}",
      "| Formula | Value |\n| --- | --- |\n| \\frac{a}{b} = c | 1 |",
      #"<div>a = \frac{b}{c},\qquad d = \sqrt{e}</div>"#,
      "<!--\n\na = \\frac{b}{c},\\qquad d = \\sqrt{e}\n\n-->",
      "<pre>\n\na = \\frac{b}{c},\\qquad d = \\sqrt{e}\n\n</pre>",
      "Intro line without blank line\na = \\frac{b}{c},\\qquad d = \\sqrt{e}",
      "a = \\frac{b}{c},\\qquad d = \\sqrt{e}\n```js\nconst x = 1\n```",
      "a = \\frac{b}{c}\n---",
    ]
    for input in misc {
      #expect(BareTex.fence(input, live: false, validate: BareTex.validateDisplayTex) == input)
    }

    #expect(BareTex.isBareMathParagraph(#"\text{Hello} = \text{World}"#) == false)
    #expect(BareTex.isBareMathParagraph(#"\text{Hello world}"#) == false)
  }

  @Test func handlesStreamingFailClosedMidTextRewriteAndThrowingValidator() {
    let md = "Intro\n\na = \\frac{b}{c},\\qquad d = \\sqrt{e}\n\nOutro"
    let withoutValidator = BareTex.fenceIncremental(md, live: false)
    #expect(withoutValidator.output == md)
    #expect(withoutValidator.needsValidator == true)

    let withValidator = BareTex.fenceIncremental(
      md,
      live: false,
      previous: withoutValidator,
      trustedAppend: true,
      validate: BareTex.validateDisplayTex
    )
    #expect(withValidator.needsValidator == false)
    #expect(withValidator.output == "Intro\n\n$$\na = \\frac{b}{c},\\qquad d = \\sqrt{e}\n$$\n\nOutro")

    let p1 = "Intro\n\na = \\frac{b}{c"
    let s1 = BareTex.fenceIncremental(p1, live: true, validate: BareTex.validateDisplayTex)
    #expect(s1.output == p1)
    #expect(MathMarkup.prepare(p1, streaming: true) == p1)

    let p2 = "Intro\n\na = \\frac{b}{c},\\qquad d = \\sqrt{e}"
    let s2 = BareTex.fenceIncremental(p2, live: true, previous: s1, trustedAppend: true, validate: BareTex.validateDisplayTex)
    #expect(s2.output == p2)
    #expect(MathMarkup.prepare(p2, streaming: true) == p2)

    let p2Spaces = p2 + "\n   "
    let s2Spaces = BareTex.fenceIncremental(
      p2Spaces, live: true, previous: s2, trustedAppend: true, validate: BareTex.validateDisplayTex)
    #expect(s2Spaces.output == p2Spaces)
    #expect(MathMarkup.prepare(p2Spaces, streaming: true) == p2Spaces)

    let p3 = p2 + "\n\nNext "
    let s3 = BareTex.fenceIncremental(
      p3, live: true, previous: s2, trustedAppend: true, validate: BareTex.validateDisplayTex)
    #expect(s3.output == "Intro\n\n$$\na = \\frac{b}{c},\\qquad d = \\sqrt{e}\n$$\n\nNext ")
    #expect(s3.settledOutput.contains("$$\na = \\frac{b}{c},\\qquad d = \\sqrt{e}\n$$"))
    #expect(
      MathMarkup.prepare(p3, streaming: true)
        == "Intro\n\n```math\na = \\frac{b}{c},\\qquad d = \\sqrt{e}\n```\n\nNext "
    )

    let finalOnly = BareTex.fenceIncremental(
      p2, live: false, previous: s2, trustedAppend: true, validate: BareTex.validateDisplayTex)
    #expect(finalOnly.output == "Intro\n\n$$\na = \\frac{b}{c},\\qquad d = \\sqrt{e}\n$$")

    let base = "Paragraph 1\n\na = \\frac{b}{c},\\qquad d = \\sqrt{e}\n\nParagraph 2\n"
    let m0 = BareTex.fenceIncremental(base, live: true, validate: BareTex.validateDisplayTex)
    #expect(m0.output.contains("$$\na = \\frac{b}{c},\\qquad d = \\sqrt{e}\n$$"))
    let rewritten = base.replacingOccurrences(of: "Paragraph 1", with: "UPDATED_1") + "more\n"
    let m1 = BareTex.fenceIncremental(
      rewritten, live: true, previous: m0, trustedAppend: false, validate: BareTex.validateDisplayTex)
    #expect(m1.output.contains("UPDATED_1"))
    #expect(!m1.output.contains("Paragraph 1"))
    #expect(m1.output.contains("$$\na = \\frac{b}{c},\\qquad d = \\sqrt{e}\n$$"))

    let mixed = [
      "<svg width=\"10\" height=\"10\"></svg>",
      "",
      "\\[",
      "x^2 + y^2 = z^2",
      "\\]",
      "",
      "a = \\frac{b}{c},\\qquad d = \\sqrt{e}",
      "",
      "C:\\Users\\name\\frac_test",
    ].joined(separator: "\n")
    let preparedMixed = MathMarkup.prepare(InlineSvgMarkup.prepare(mixed, streaming: false), streaming: false)
    #expect(preparedMixed.contains("```svg\n<svg width=\"10\" height=\"10\"></svg>\n```"))
    #expect(preparedMixed.contains("```math\nx^2 + y^2 = z^2\n```"))
    #expect(preparedMixed.contains("```math\na = \\frac{b}{c},\\qquad d = \\sqrt{e}\n```"))
    #expect(preparedMixed.contains("\nC:\\Users\\name\\frac_test"))
    #expect(!preparedMixed.contains("```math\nC:\\Users\\name\\frac_test"))

    struct Boom: Error {}
    let input = #"a = \frac{b}{c},\qquad d = \sqrt{e}"#
    #expect(BareTex.fence(input, live: false, validate: { _ in throw Boom() }) == input)
  }

  @Test func scansLargeBackslashDocumentLinearlyAndMatchesPerParagraphOutput() {
    var segments: [String] = []
    segments.reserveCapacity(501)
    for k in 0..<501 {
      if k % 50 == 1 {
        segments.append(
          [
            "\\begin{aligned}",
            "  a_{\(k)} &= \\frac{b}{c} \\\\",
            "  d_{\(k)} &= \\sqrt{e}",
            "\\end{aligned}",
          ].joined(separator: "\n")
        )
      } else {
        segments.append(
          [
            "Row \(k)-1: C:\\workspace\\logs\\segment_\(k) \\alpha \u{65E5}\u{5FD7}\u{8BB0}\u{5F55}",
            "Row \(k)-2: D:\\builds\\output\\batch_\(k) \\beta \u{65E5}\u{5FD7}\u{8BB0}\u{5F55}",
            "Row \(k)-3: Use \\frac{a}{b} in prose note \(k) with path C:\\tmp\\v\(k)",
            "Row \(k)-4: \\\\server\\share\\file_\(k).txt keeps backslash prose intact",
          ].joined(separator: "\n")
        )
      }
    }
    let doc = segments.joined(separator: "\n\n")
    let lineCount = doc.split(separator: "\n", omittingEmptySubsequences: false).count
    #expect(doc.count >= 100_000)
    #expect(lineCount >= 2_500)

    let expected = segments
      .map { BareTex.fence($0, live: false, validate: BareTex.validateDisplayTex) }
      .joined(separator: "\n\n")

    let start = Date()
    let full = BareTex.fence(doc, live: false, validate: BareTex.validateDisplayTex)
    let liveState = BareTex.fenceIncremental(
      doc + "\n\nTrailing",
      live: true,
      validate: BareTex.validateDisplayTex
    )
    let elapsed = Date().timeIntervalSince(start)

    #expect(full == expected)
    #expect(liveState.output == expected + "\n\nTrailing")
    #expect(liveState.settledOutput == expected + "\n\n")
    #expect(elapsed < 5.0)
  }

  @Test func validatorInspectsMathFontArgsTextcolorAndUnescapedHash() {
    let rejected = [
      #"\mathbf{\notareal{x}} = \frac{a}{b}"#,
      #"\mathrm{\frac{a}} = b"#,
      #"\mathbf{\left( a} = \frac{b}{c}"#,
      #"\textcolor{red} = \frac{a}{b}"#,
      #"####### \frac{a}{b} = c"#,
      #"\textcolor{red}{\notareal{x}} = \frac{a}{b}"#,
      #"\textcolor{red}{\frac{a}} = b"#,
      #"\mathbf{\left( a} \right) = \frac{b}{c}"#,
      #"\text{price #1} + \frac{a}{b} = c"#,
    ]
    for input in rejected {
      #expect(BareTex.fence(input, live: false, validate: BareTex.validateDisplayTex) == input)
    }

    let accepted = [
      #"\mathbf{x} + \mathrm{d}x = \frac{a}{b}"#,
      #"\textcolor{red}{\frac{a}{b}} = c"#,
      #"\textcolor{#ff0000}{\frac{a}{b}} = c"#,
      ##"\text{price \#1} + \frac{a}{b} = c"##,
      #"\operatorname*{arg\,min}_{x} \frac{a}{b} = c"#,
    ]
    for input in accepted {
      #expect(BareTex.fence(input, live: false, validate: BareTex.validateDisplayTex) == "$$\n\(input)\n$$")
    }
  }
}
