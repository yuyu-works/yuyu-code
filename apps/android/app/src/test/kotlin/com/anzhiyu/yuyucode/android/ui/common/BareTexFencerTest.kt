package com.anzhiyu.yuyucode.android.ui.common

import java.io.File
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class BareTexFencerTest {
    @Test
    fun `wraps canonical and all desktop positive bare TeX cases`() {
        val simple = """\frac{a}{b} = c"""
        assertEquals(listOf(MdBlock.MathBlock(simple)), parseMarkdownBlocks(simple))

        val issueInput = "Here is the result:\n\na = \\frac{b}{c},\\qquad d = \\sqrt{e}\n\nNext paragraph."
        assertEquals(
            "Here is the result:\n\n$$\na = \\frac{b}{c},\\qquad d = \\sqrt{e}\n$$\n\nNext paragraph.",
            BareTexFencer.fenceBareMath(issueInput, live = false, validate = BareTexFencer.DEFAULT_VALIDATOR),
        )
        assertEquals(
            listOf(
                MdBlock.Paragraph("Here is the result:"),
                MdBlock.MathBlock("""a = \frac{b}{c},\qquad d = \sqrt{e}"""),
                MdBlock.Paragraph("Next paragraph."),
            ),
            parseMarkdownBlocks(issueInput),
        )

        val formula = """a = \frac{b}{c},\qquad d = \sqrt{e}"""
        assertEquals(
            "$$\n$formula\n$$",
            BareTexFencer.fenceBareMath(formula, live = false, validate = BareTexFencer.DEFAULT_VALIDATOR),
        )

        val envCases = listOf(
            listOf("\\begin{aligned}", "  a &= \\frac{b}{c} \\\\[4pt]", "  d &= \\sqrt{e}", "\\end{aligned}").joinToString("\n"),
            listOf("\\begin{equation}", "E = mc^2", "\\end{equation}").joinToString("\n"),
            listOf("\\begin{pmatrix}", "1 & 0 \\\\", "0 & 1", "\\end{pmatrix}").joinToString("\n"),
            listOf("f(x) = \\begin{cases}", "x^2, & \\text{if } x \\ge 0 \\\\", "-x, & \\text{otherwise}", "\\end{cases}").joinToString("\n"),
            listOf("\\begin{align*}", "x_1 &= \\alpha + \\beta \\\\", "x_2 &= \\gamma - \\delta", "\\end{align*}").joinToString("\n"),
        )
        for (block in envCases) {
            assertEquals(
                "$$\n$block\n$$",
                BareTexFencer.fenceBareMath(block, live = false, validate = BareTexFencer.DEFAULT_VALIDATOR),
            )
            assertEquals(listOf(MdBlock.MathBlock(block)), parseMarkdownBlocks(block))
        }

        val calculusFormulas = listOf(
            """\int_{0}^{\infty} e^{-x^2}\,dx = \frac{\sqrt{\pi}}{2}""",
            """\sum_{n=1}^{\infty} \frac{1}{n^2} = \frac{\pi^2}{6}""",
            """\lim_{x \to 0} \frac{\sin x}{x} = 1""",
            """\prod_{k=1}^{n} (1 + x_k) \ge 1 + \sum_{k=1}^{n} x_k""",
        )
        for (f in calculusFormulas) {
            assertEquals(
                "$$\n$f\n$$",
                BareTexFencer.fenceBareMath(f, live = false, validate = BareTexFencer.DEFAULT_VALIDATOR),
            )
        }

        val richFormulas = listOf(
            """\nabla \cdot \mathbf{E} = \frac{\rho}{\varepsilon_0}""",
            """\alpha + \beta \leq \gamma \cdot \delta""",
            """\theta^* = \arg\min_{\theta \in \mathbb{R}^d} \mathcal{L}(\theta)""",
            """P(A \mid B) = \frac{P(B \mid A) P(A)}{P(B)}""",
            """\frac{\partial u}{\partial t} = \alpha \nabla^2 u""",
            """e^{i\pi} + 1 = 0""",
            """V_{out} = \frac{R_2}{R_1 + R_2} V_{in}""",
            """\text{MSE} = \frac{1}{n} \sum_{i=1}^{n} (y_i - \hat{y}_i)^2""",
            "\\text{\u51c6\u786e\u7387} = \\frac{\\text{TP} + \\text{TN}}{\\text{TP} + \\text{TN} + \\text{FP} + \\text{FN}}",
            """f:\mathbb{R}\to\mathbb{R}, \quad f(x) = \sqrt{x^2 + 1}""",
        )
        for (f in richFormulas) {
            assertEquals(
                "$$\n$f\n$$",
                BareTexFencer.fenceBareMath(f, live = false, validate = BareTexFencer.DEFAULT_VALIDATOR),
            )
        }

        val crlfInput = "Intro\r\n\r\n  a = \\frac{b}{c},\\qquad d = \\sqrt{e}\r\n\r\nOutro"
        assertEquals(
            "Intro\r\n\r\n$$\n  a = \\frac{b}{c},\\qquad d = \\sqrt{e}\n$$\r\n\r\nOutro",
            BareTexFencer.fenceBareMath(crlfInput, live = false, validate = BareTexFencer.DEFAULT_VALIDATOR),
        )
    }

    @Test
    fun `leaves all desktop negative cases untouched`() {
        val delimited = listOf(
            """${'$'}a = \frac{b}{c}${'$'}""",
            """${'$'}${'$'}a = \frac{b}{c}${'$'}${'$'}""",
            "$$\na = \\frac{b}{c},\\qquad d = \\sqrt{e}\n$$",
            "$$\na = \\frac{b}{c}\n\nd = \\sqrt{e}\n$$",
            """\(a = \frac{b}{c}\)""",
            """\[a = \frac{b}{c}\]""",
            """${'$'}a = \frac{b}{c}${'$'} and d = \sqrt{e}""",
        )
        for (input in delimited) {
            assertEquals(input, BareTexFencer.fenceBareMath(input, live = false, validate = BareTexFencer.DEFAULT_VALIDATOR))
        }

        val codeInputs = listOf(
            "```tex\na = \\frac{b}{c},\\qquad d = \\sqrt{e}\n```",
            "```\na = \\frac{b}{c},\\qquad d = \\sqrt{e}\n```",
            "~~~latex\n\\begin{aligned}\na &= \\frac{b}{c}\n\\end{aligned}\n~~~",
            "    a = \\frac{b}{c},\\qquad d = \\sqrt{e}",
            "\ta = \\frac{b}{c},\\qquad d = \\sqrt{e}",
            """`a = \frac{b}{c},\qquad d = \sqrt{e}`""",
            """Use `\frac{a}{b}` or \frac in LaTeX tutorials""",
        )
        for (input in codeInputs) {
            assertEquals(input, BareTexFencer.fenceBareMath(input, live = false, validate = BareTexFencer.DEFAULT_VALIDATOR))
        }

        val windowsPaths = listOf(
            """C:\Users\name\frac_test""",
            """C:\Users\alice\Documents\sum_2026 = 10""",
            """D:\dev\alpha\beta = \gamma""",
            """\\server\share\file""",
            """\\fileserver\math\frac_1 = 2""",
            """c:\temp\frac = \sqrt{2}""",
        )
        for (input in windowsPaths) {
            assertEquals(input, BareTexFencer.fenceBareMath(input, live = false, validate = BareTexFencer.DEFAULT_VALIDATOR))
            assertEquals(listOf(MdBlock.Paragraph(input)), parseMarkdownBlocks(input))
        }

        val proseInputs = listOf(
            """Use \frac{a}{b} or \frac in LaTeX tutorials""",
            """Use \frac{a}{b} or \sqrt{x} in LaTeX tutorials.""",
            """In LaTeX, \frac{a}{b} = c renders a fraction.""",
            """For example, \sum_{i=1}^n x_i = 0 represents the sum.""",
            """Note: \frac{1}{2} + \frac{1}{2} = 1 is a simple identity.""",
            """a = \frac{b}{c} where c \neq 0""",
            "\u516c\u5f0f a = \\frac{b}{c} \u8868\u793a\u6bd4\u503c\u3002",
            "a = \\frac{b}{c}\uff0c\u5176\u4e2d c \\neq 0",
            """Here \alpha = 0.05 and \beta = 0.2.""",
            """What is \frac{1}{2} + \frac{1}{3}?""",
        )
        for (input in proseInputs) {
            assertEquals(input, BareTexFencer.fenceBareMath(input, live = false, validate = BareTexFencer.DEFAULT_VALIDATOR))
        }

        val preambleInputs = listOf(
            "\\documentclass{article}\n\\usepackage{amsmath}\n\\begin{document}\na = \\frac{b}{c}\n\\end{document}",
            "\\begin{itemize}\n\\item a = \\frac{b}{c}\n\\end{itemize}",
            """\newcommand{\R}{\mathbb{R}}""",
            """\href{https://example.com}{\frac{a}{b}} = 1""",
            """\includegraphics{plot.png}""",
            """\htmlClass{x}{\frac{a}{b}} = 1""",
        )
        for (input in preambleInputs) {
            assertEquals(input, BareTexFencer.fenceBareMath(input, live = false, validate = BareTexFencer.DEFAULT_VALIDATOR))
        }

        val invalidInputs = listOf(
            """a = \frac{b}{c""",
            """a = \frac{b}""",
            "\\begin{aligned}\na &= \\frac{b}{c}",
            "\\begin{aligned}\na &= \\frac{b}{c}\n\\end{equation}",
            """a = \frac{b}{c} + \notarealcommand{d}""",
            """\left( a + \frac{b}{c}""",
            """\frac{1}{2} + \frac{1}{3} = \frac{5}{6""",
        )
        for (input in invalidInputs) {
            assertEquals(input, BareTexFencer.fenceBareMath(input, live = false, validate = BareTexFencer.DEFAULT_VALIDATOR))
        }

        val miscInputs = listOf(
            """a \ b""",
            """a \ b = c""",
            """\alpha""",
            """x = \alpha""",
            "a = b + c",
            """foo_bar = \alpha""",
            """totalCount = \alpha + \beta""",
            """const x = \frac{1}{2}""",
            """{"formula": "a = \\frac{b}{c}"}""",
            """https://example.com/?a=\frac{b}{c}""",
            """# a = \frac{b}{c},\qquad d = \sqrt{e}""",
            """> a = \frac{b}{c},\qquad d = \sqrt{e}""",
            """- a = \frac{b}{c},\qquad d = \sqrt{e}""",
            """1. a = \frac{b}{c},\qquad d = \sqrt{e}""",
            "- item 1\n\n  a = \\frac{b}{c},\\qquad d = \\sqrt{e}",
            "| Formula | Value |\n| --- | --- |\n| \\frac{a}{b} = c | 1 |",
            """<div>a = \frac{b}{c},\qquad d = \sqrt{e}</div>""",
            "<!--\n\na = \\frac{b}{c},\\qquad d = \\sqrt{e}\n\n-->",
            "<pre>\n\na = \\frac{b}{c},\\qquad d = \\sqrt{e}\n\n</pre>",
            "Intro line without blank line\na = \\frac{b}{c},\\qquad d = \\sqrt{e}",
            "a = \\frac{b}{c},\\qquad d = \\sqrt{e}\n```js\nconst x = 1\n```",
            "a = \\frac{b}{c}\n---",
        )
        for (input in miscInputs) {
            assertEquals(input, BareTexFencer.fenceBareMath(input, live = false, validate = BareTexFencer.DEFAULT_VALIDATOR))
        }

        assertFalse(BareTexFencer.isBareMathParagraph("""\text{Hello} = \text{World}"""))
        assertFalse(BareTexFencer.isBareMathParagraph("""\text{Hello world}"""))
    }

    @Test
    fun `handles streaming stability fail-closed validation mid-text rewrite and throwing validator`() {
        val md = "Intro\n\na = \\frac{b}{c},\\qquad d = \\sqrt{e}\n\nOutro"
        val withoutValidator = BareTexFencer.fenceBareMathIncremental(md, live = false)
        assertEquals(md, withoutValidator.output)
        assertTrue(withoutValidator.needsValidator)

        val withValidator = BareTexFencer.fenceBareMathIncremental(
            md,
            live = false,
            previous = withoutValidator,
            trustedAppend = true,
            validate = BareTexFencer.DEFAULT_VALIDATOR,
        )
        assertFalse(withValidator.needsValidator)
        assertEquals("Intro\n\n$$\na = \\frac{b}{c},\\qquad d = \\sqrt{e}\n$$\n\nOutro", withValidator.output)

        val parser = IncrementalMarkdownParser()

        val p1 = "Intro\n\na = \\frac{b}{c"
        val s1 = BareTexFencer.fenceBareMathIncremental(p1, live = true, validate = BareTexFencer.DEFAULT_VALIDATOR)
        assertEquals(p1, s1.output)
        assertEquals(
            listOf(MdBlock.Paragraph("Intro"), MdBlock.Paragraph("""a = \frac{b}{c""")),
            parser.parse(p1, streaming = true),
        )

        val p2 = "Intro\n\na = \\frac{b}{c},\\qquad d = \\sqrt{e}"
        val s2 = BareTexFencer.fenceBareMathIncremental(
            p2, live = true, previous = s1, trustedAppend = true, validate = BareTexFencer.DEFAULT_VALIDATOR,
        )
        assertEquals(p2, s2.output)
        assertEquals(
            listOf(MdBlock.Paragraph("Intro"), MdBlock.Paragraph("""a = \frac{b}{c},\qquad d = \sqrt{e}""")),
            parser.parse(p2, streaming = true),
        )

        val p2Spaces = "$p2\n   "
        val s2Spaces = BareTexFencer.fenceBareMathIncremental(
            p2Spaces, live = true, previous = s2, trustedAppend = true, validate = BareTexFencer.DEFAULT_VALIDATOR,
        )
        assertEquals(p2Spaces, s2Spaces.output)
        assertEquals(
            listOf(MdBlock.Paragraph("Intro"), MdBlock.Paragraph("""a = \frac{b}{c},\qquad d = \sqrt{e}""")),
            parser.parse(p2Spaces, streaming = true),
        )

        val p3 = "$p2\n\nNext "
        val s3 = BareTexFencer.fenceBareMathIncremental(
            p3, live = true, previous = s2, trustedAppend = true, validate = BareTexFencer.DEFAULT_VALIDATOR,
        )
        assertEquals("Intro\n\n$$\na = \\frac{b}{c},\\qquad d = \\sqrt{e}\n$$\n\nNext ", s3.output)
        assertTrue(s3.settledOutput.contains("$$\na = \\frac{b}{c},\\qquad d = \\sqrt{e}\n$$"))
        assertEquals(
            listOf(
                MdBlock.Paragraph("Intro"),
                MdBlock.MathBlock("""a = \frac{b}{c},\qquad d = \sqrt{e}"""),
                MdBlock.Paragraph("Next "),
            ),
            parser.parse(p3, streaming = true),
        )

        val finalOnly = BareTexFencer.fenceBareMathIncremental(
            p2, live = false, previous = s2, trustedAppend = true, validate = BareTexFencer.DEFAULT_VALIDATOR,
        )
        assertEquals("Intro\n\n$$\na = \\frac{b}{c},\\qquad d = \\sqrt{e}\n$$", finalOnly.output)
        assertEquals(
            listOf(MdBlock.Paragraph("Intro"), MdBlock.MathBlock("""a = \frac{b}{c},\qquad d = \sqrt{e}""")),
            parseMarkdownBlocks(p2, streaming = false),
        )

        val base = "Paragraph 1\n\na = \\frac{b}{c},\\qquad d = \\sqrt{e}\n\nParagraph 2\n"
        val m0 = BareTexFencer.fenceBareMathIncremental(base, live = true, validate = BareTexFencer.DEFAULT_VALIDATOR)
        assertTrue(m0.output.contains("$$\na = \\frac{b}{c},\\qquad d = \\sqrt{e}\n$$"))
        val rewritten = base.replace("Paragraph 1", "UPDATED_1") + "more\n"
        val m1 = BareTexFencer.fenceBareMathIncremental(
            rewritten, live = true, previous = m0, trustedAppend = false, validate = BareTexFencer.DEFAULT_VALIDATOR,
        )
        assertTrue(m1.output.contains("UPDATED_1"))
        assertFalse(m1.output.contains("Paragraph 1"))
        assertTrue(m1.output.contains("$$\na = \\frac{b}{c},\\qquad d = \\sqrt{e}\n$$"))

        val mixed = listOf(
            """<svg width="10" height="10"></svg>""",
            "",
            """\[""",
            "x^2 + y^2 = z^2",
            """\]""",
            "",
            """a = \frac{b}{c},\qquad d = \sqrt{e}""",
            "",
            """C:\Users\name\frac_test""",
        ).joinToString("\n")
        val blocks = parseMarkdownBlocks(mixed, streaming = false)
        assertTrue(blocks.any { it is MdBlock.CodeBlock && it.language == "svg" })
        assertTrue(blocks.contains(MdBlock.MathBlock("x^2 + y^2 = z^2")))
        assertTrue(blocks.contains(MdBlock.MathBlock("""a = \frac{b}{c},\qquad d = \sqrt{e}""")))
        assertTrue(blocks.contains(MdBlock.Paragraph("""C:\Users\name\frac_test""")))

        val throwingValidator: (String) -> Boolean = { throw IllegalStateException("boom") }
        val input = """a = \frac{b}{c},\qquad d = \sqrt{e}"""
        assertEquals(input, BareTexFencer.fenceBareMath(input, live = false, validate = throwingValidator))
    }

    @Test
    fun `scans large backslash document linearly and matches per-paragraph output`() {
        val segments = ArrayList<String>(501)
        for (k in 0 until 501) {
            if (k % 50 == 1) {
                segments.add(
                    listOf(
                        "\\begin{aligned}",
                        "  a_{$k} &= \\frac{b}{c} \\\\",
                        "  d_{$k} &= \\sqrt{e}",
                        "\\end{aligned}",
                    ).joinToString("\n"),
                )
            } else {
                segments.add(
                    listOf(
                        "Row $k-1: C:\\workspace\\logs\\segment_$k \\alpha \u65e5\u5fd7\u8bb0\u5f55",
                        "Row $k-2: D:\\builds\\output\\batch_$k \\beta \u65e5\u5fd7\u8bb0\u5f55",
                        "Row $k-3: Use \\frac{a}{b} in prose note $k with path C:\\tmp\\v$k",
                        "Row $k-4: \\\\server\\share\\file_$k.txt keeps backslash prose intact",
                    ).joinToString("\n"),
                )
            }
        }
        val doc = segments.joinToString("\n\n")
        val lineCount = doc.count { it == '\n' } + 1
        assertTrue(doc.length >= 100_000, "expected >= 100k chars, got ${doc.length}")
        assertTrue(lineCount >= 2_500, "expected >= 2500 lines, got $lineCount")

        val expected = segments.joinToString("\n\n") { segment ->
            BareTexFencer.fenceBareMath(segment, live = false, validate = BareTexFencer.DEFAULT_VALIDATOR)
        }

        val startNanos = System.nanoTime()
        val full = BareTexFencer.fenceBareMath(doc, live = false, validate = BareTexFencer.DEFAULT_VALIDATOR)
        val liveState = BareTexFencer.fenceBareMathIncremental(
            "$doc\n\nTrailing",
            live = true,
            validate = BareTexFencer.DEFAULT_VALIDATOR,
        )
        val elapsedMs = (System.nanoTime() - startNanos) / 1_000_000L

        assertEquals(expected, full)
        assertEquals("$expected\n\nTrailing", liveState.output)
        assertEquals("$expected\n\n", liveState.settledOutput)
        assertTrue(elapsedMs < 5_000L, "expected linear scan under 5000ms, took ${elapsedMs}ms")
    }

    @Test
    fun `validator inspects math font args requires two args on textcolor and rejects unescaped hash`() {
        val rejected = listOf(
            """\mathbf{\notareal{x}} = \frac{a}{b}""",
            """\mathrm{\frac{a}} = b""",
            """\mathbf{\left( a} = \frac{b}{c}""",
            """\textcolor{red} = \frac{a}{b}""",
            """####### \frac{a}{b} = c""",
            """\textcolor{red}{\notareal{x}} = \frac{a}{b}""",
            """\textcolor{red}{\frac{a}} = b""",
            """\mathbf{\left( a} \right) = \frac{b}{c}""",
            """\text{price #1} + \frac{a}{b} = c""",
        )
        for (input in rejected) {
            assertEquals(
                input,
                BareTexFencer.fenceBareMath(input, live = false, validate = BareTexFencer.DEFAULT_VALIDATOR),
                "invalid TeX must stay plain text: $input",
            )
        }

        val accepted = listOf(
            """\mathbf{x} + \mathrm{d}x = \frac{a}{b}""",
            """\textcolor{red}{\frac{a}{b}} = c""",
            """\textcolor{#ff0000}{\frac{a}{b}} = c""",
            """\text{price \#1} + \frac{a}{b} = c""",
            """\operatorname*{arg\,min}_{x} \frac{a}{b} = c""",
        )
        for (input in accepted) {
            assertEquals(
                "$$\n$input\n$$",
                BareTexFencer.fenceBareMath(input, live = false, validate = BareTexFencer.DEFAULT_VALIDATOR),
                "valid TeX must still be wrapped: $input",
            )
        }
    }

    @Test
    fun `rejects double scripts bare ampersands outside alignment and extra CJK ranges while keeping valid formulas`() {
        val rejected = listOf(
            // Double superscripts
            """x^a^b = \frac{1}{2}""",
            """x^{a}^{b} = \frac{1}{2}""",
            """x^a_b^c = \frac{1}{2}""",
            """x ^ a ^ b = \frac{1}{2}""",
            """a^{\frac{1}{2}}^2 = 1""",
            """a^\alpha^2 = \frac{1}{2}""",
            """a^\mathrm{T}^2 = \frac{1}{2}""",
            """a^\frac{1}{2}^2 = b""",
            """\frac{1}{2}^a^b = c""",
            """\left( x \right)^2^3 = \frac{1}{2}""",
            """a = \frac{x^2^3}{y}""",
            """x^{a^b^c} = \frac{1}{2}""",
            """x^2' = \frac{1}{2}""",
            """x'^a^b = \frac{1}{2}""",
            """x^^2 = \frac{1}{2}""",
            """a = \frac{x^}{y}""",
            """\frac{1}{2} + x^""",
            // Double subscripts
            """x_a_b = \frac{1}{2}""",
            """x_{a}_{b} = \frac{1}{2}""",
            """x_a^b_c = \frac{1}{2}""",
            """\sum_{i=1}_{j=1} x_i = \frac{1}{2}""",
            """\sum_{i=1}\limits_{j=1} x_i = \frac{1}{2}""",
            """a = \frac{x_1_2}{y}""",
            """x_{a_b_c} = \frac{1}{2}""",
            """x_1'_2 = \frac{1}{2}""",
            """\frac{1}{2} + x_""",
            // Unescaped ampersands outside alignment or matrix cells
            """\frac{1}{2} & \frac{3}{4}""",
            """\frac{1}{2} \\& \frac{3}{4}""",
            """{\frac{1}{2} & \frac{3}{4}}""",
            """\text{A & B} = \frac{1}{2}""",
            """\begin{aligned} a &= \frac{1}{2} \end{aligned} & b""",
            """\begin{aligned} {a & b} &= \frac{1}{2} \end{aligned}""",
            """\begin{aligned} \frac{a & b}{c} &= 1 \end{aligned}""",
            """\begin{aligned} \left( a & b \right) &= 1 \end{aligned}""",
            """\begin{aligned} \text{a & b} &= \frac{1}{2} \end{aligned}""",
            """\begin{equation} a & b = \frac{1}{2} \end{equation}""",
            """\begin{equation*} a & b = \frac{1}{2} \end{equation*}""",
            """\begin{equation} a & \begin{pmatrix} 1 & 0 \\ 0 & 1 \end{pmatrix} \end{equation}""",
            """\sum_{\begin{subarray}{c} i & j \\ k & l \end{subarray}} x_i = \frac{1}{2}""",
            // Bare CJK iteration mark, ideographic zero, halfwidth katakana, and CJK Ext G/H
            "x = \\frac{1}{2} \u3005",
            "x = \\frac{1}{2} \u3007",
            "x = \\frac{1}{2} \uFF71",
            "x = \\frac{1}{2} \uFF66",
            "x = \\frac{1}{2} \uFF9D",
            "x = \\frac{1}{2} \uD880\uDC00",
            "x = \\frac{1}{2} \uD884\uDF50",
        )
        for (input in rejected) {
            assertEquals(
                input,
                BareTexFencer.fenceBareMath(input, live = false, validate = BareTexFencer.DEFAULT_VALIDATOR),
                "invalid or prose bare TeX must stay plain text: $input",
            )
        }

        val accepted = listOf(
            // Valid script, prime, escaped ampersand, environment, and \text{} counterparts
            """x^a_b = \frac{1}{2}""",
            """x_a^b = \frac{1}{2}""",
            """x^{a^b} = \frac{1}{2}""",
            """x_{a_b} = \frac{1}{2}""",
            """{x^a}^b = \frac{1}{2}""",
            """{x_a}_b = \frac{1}{2}""",
            """x^a{}^b = \frac{1}{2}""",
            """{}_1^2 X_3^4 = \frac{1}{2}""",
            """x'^2 = \frac{1}{2}""",
            """x''^2 = \frac{1}{2}""",
            """x_1'^2 = \frac{1}{2}""",
            """A^\mathrm{T} = \frac{1}{2}""",
            """a^\mathbf{x} = \frac{1}{2}""",
            """a^\text{max} = \frac{1}{2}""",
            """a^\frac{1}{2} = b""",
            """\int\limits_{0}^{1} f(x)\,dx = \frac{1}{2}""",
            """\sum\nolimits_{i=1}^{n} x_i = \frac{1}{2}""",
            """a\_b\_c = \frac{1}{2}""",
            """\frac{1}{2} \& \frac{3}{4}""",
            """\text{A \& B} = \frac{1}{2}""",
            """\begin{equation} a = \begin{pmatrix} 1 & 0 \\ 0 & 1 \end{pmatrix} \end{equation}""",
            """\begin{aligned} \text{a \& b} &= \frac{1}{2} \end{aligned}""",
            """\sum_{\begin{subarray}{c} i=1 \\ j=2 \end{subarray}} x_i = \frac{1}{2}""",
            "\\text{\u4eba\u3005} = \\frac{1}{2}",
            "\\text{\u4e8c\u3007\u4e8c\u516d} = \\frac{1}{2}",
            "\\text{\uFF83\uFF7D\uFF84} = \\frac{1}{2}",
            "\\text{\uD880\uDC00} = \\frac{1}{2}",
            // Common valid formulas regression set
            """x = \frac{-b \pm \sqrt{b^2 - 4ac}}{2a}""",
            """(x + y)^n = \sum_{k=0}^{n} \binom{n}{k} x^{n-k} y^k""",
            """f(x) = \frac{1}{\sigma\sqrt{2\pi}} e^{-\frac{1}{2}\left(\frac{x-\mu}{\sigma}\right)^2}""",
            """\hat{f}(\xi) = \int_{-\infty}^{\infty} f(x) e^{-2\pi i x \xi}\,dx""",
            """f(x) = \sum_{n=0}^{\infty} \frac{f^{(n)}(a)}{n!}(x - a)^n""",
            """\left|\sum_{i=1}^{n} a_i b_i\right|^2 \le \left(\sum_{i=1}^{n} a_i^2\right)\left(\sum_{i=1}^{n} b_i^2\right)""",
            """\det\begin{pmatrix} a & b \\ c & d \end{pmatrix} = ad - bc""",
            """\mathbf{A}\mathbf{x} = \begin{bmatrix} a_{11} & a_{12} \\ a_{21} & a_{22} \end{bmatrix} \begin{bmatrix} x_1 \\ x_2 \end{bmatrix}""",
            """\frac{dy}{dx} = \frac{dy}{du} \cdot \frac{du}{dx}""",
            """\frac{\partial L}{\partial q_i} - \frac{d}{dt}\left(\frac{\partial L}{\partial \dot{q}_i}\right) = 0""",
            """\operatorname{softmax}(z_i) = \frac{e^{z_i}}{\sum_{j=1}^{K} e^{z_j}}""",
            """H(p, q) = -\sum_{x \in \mathcal{X}} p(x) \log q(x)""",
            """\overbrace{x + x + \cdots + x}^{n \text{ times}} = n \cdot x""",
            """\sum_{\substack{1 \le i \le n \\ i \neq j}} a_{ij} = S_j""",
            """X_n \overset{p}{\longrightarrow} X \quad \text{and} \quad \lim_{n \to \infty} P(|X_n - X| > \varepsilon) = 0""",
            """\boxed{a^2 + b^2 = c^2}, \qquad \sqrt{a^2 + b^2} = c""",
            """f'(x) = \lim_{h \to 0} \frac{f(x+h) - f(x)}{h}""",
            """(\mathbf{A}^\top \mathbf{A})^{-1} \mathbf{A}^\top \mathbf{y} = \hat{\boldsymbol{\beta}}""",
            listOf(
                "\\begin{aligned}",
                "  \\nabla \\times \\mathbf{E} &= -\\frac{\\partial \\mathbf{B}}{\\partial t} \\\\",
                "  \\nabla \\times \\mathbf{B} &= \\mu_0 \\mathbf{J} + \\mu_0 \\varepsilon_0 \\frac{\\partial \\mathbf{E}}{\\partial t}",
                "\\end{aligned}",
            ).joinToString("\n"),
            """P(A \& B) = P(A) \cdot P(B \mid A) = \frac{N_{AB}}{N}""",
        )
        for (input in accepted) {
            assertEquals(
                "$$\n$input\n$$",
                BareTexFencer.fenceBareMath(input, live = false, validate = BareTexFencer.DEFAULT_VALIDATOR),
                "valid bare TeX must remain wrapped: $input",
            )
        }
    }

    @Test
    fun `rejects disallowed bare script commands while preserving allowed ones`() {
        val rejected = listOf(
            """A^\sqrt[\notareal]{2} = \frac{1}{2}""",
            """A^\sqrt[{]{2} = \frac{1}{2}""",
            """A^\stackrel[\notareal]{a}{b} = \frac{1}{2}""",
            """A^\sqrt{2} = \frac{1}{2}""",
            """A^\sqrt[3]{2} = \frac{1}{2}""",
            """A^\hat{x} = \frac{1}{2}""",
            """A^\bar{x} = \frac{1}{2}""",
            """A^\vec{v} = \frac{1}{2}""",
            """A^\overline{x} = \frac{1}{2}""",
            """A^\operatorname{sin} = \frac{1}{2}""",
            """A^\operatorname*{min} = \frac{1}{2}""",
            """A^\underbrace{x}_n = \frac{1}{2}""",
            """A^\overset{a}{b} = \frac{1}{2}""",
            """A^\stackrel{a}{b} = \frac{1}{2}""",
            """A^\textcolor{red}{2} = \frac{1}{2}""",
            """A^\color{red}{2} = \frac{1}{2}""",
            """X^\xrightarrow{b} = \frac{1}{2}""",
            """a^\bold{T}^2 = \frac{1}{2}""",
            """a^\Bbb{R}^2 = \frac{1}{2}""",
            """x^\, = \frac{1}{2}""",
            """x^\! = \frac{1}{2}""",
            """x^\frac 1 \frac 2 3 = 1""",
            """a^\mathord{x} = \frac{1}{2}""",
            """a^\rm T = \frac{1}{2}""",
            """a^\cal{F} = \frac{1}{2}""",
        )
        for (input in rejected) {
            assertEquals(
                input,
                BareTexFencer.fenceBareMath(input, live = false, validate = BareTexFencer.DEFAULT_VALIDATOR),
                "disallowed bare script must stay plain text: $input",
            )
        }
        val accepted = listOf(
            """A^\dagger = \frac{1}{2}""",
            """A^\alpha = \frac{1}{2}""",
            """A^\prime = \frac{1}{2}""",
            """A^\infty = \frac{1}{2}""",
            """A^\circ = \frac{1}{2}""",
            """A^\ast = \frac{1}{2}""",
            """A^\top = \frac{1}{2}""",
            """a^\bold{T} = \frac{1}{2}""",
            """a^\Bbb{R} = \frac{1}{2}""",
            """a^\binom{n}{k} = \frac{1}{2}""",
            """a^\cfrac{1}{2} = \frac{1}{2}""",
            """a^\dfrac{1}{2} = \frac{1}{2}""",
            """a^\tfrac{1}{2} = \frac{1}{2}""",
            """a^\dbinom{n}{k} = \frac{1}{2}""",
            """a^\tbinom{n}{k} = \frac{1}{2}""",
            """x^\{ = \frac{1}{2}""",
            """x^\% = \frac{1}{2}""",
        )
        for (input in accepted) {
            assertEquals(
                "$$\n$input\n$$",
                BareTexFencer.fenceBareMath(input, live = false, validate = BareTexFencer.DEFAULT_VALIDATOR),
                "allowed bare script must stay wrapped: $input",
            )
        }
    }

    @Test
    fun `skips TeX percent comments without treating escaped percent as a comment`() {
        val accepted = listOf(
            """a = \frac{1}{2} % A & B""",
            "\\begin{equation}\na = \\frac{1}{2} % 1 & 2\n\\end{equation}",
            """a = \frac{1}{2} % x^a^b""",
            """a = \frac{1}{2} % x_1_2""",
            """a = \frac{1}{2} % x^""",
            """a = \frac{1}{2} % x^2'""",
            "\\text{ok % a & b\n} = \\frac{1}{2}",
            "a = \\frac{1}{2} % 1 & 2\n\\quad + \\frac{1}{3}",
            """a = \frac{1}{2} % {""",
            """a = 50\% + \frac{1}{2}""",
            """a = \frac{1}{2} \\% x^a^b""",
            "\\sqrt[3 % ]\n]{x} = \\frac{1}{2}",
        )
        for (input in accepted) {
            assertEquals(
                "$$\n$input\n$$",
                BareTexFencer.fenceBareMath(input, live = false, validate = BareTexFencer.DEFAULT_VALIDATOR),
                "commented TeX must stay wrapped: $input",
            )
        }
        val rejected = listOf(
            """\text{ok % a & b} = \frac{1}{2}""",
            """\text{ok \% a & b} = \frac{1}{2}""",
            """a = 50\% + x^a^b + \frac{1}{2}""",
            """\sqrt[3 % ]]{x} = \frac{1}{2}""",
        )
        for (input in rejected) {
            assertEquals(
                input,
                BareTexFencer.fenceBareMath(input, live = false, validate = BareTexFencer.DEFAULT_VALIDATOR),
                "broken commented TeX must stay plain text: $input",
            )
        }
    }

    @Test
    fun `tracks prime runs to reject double superscripts while keeping valid prime forms`() {
        val accepted = listOf(
            """x'^2 = \frac{1}{2}""",
            """x''^2 = \frac{1}{2}""",
            """x_1'^2 = \frac{1}{2}""",
            """x'^2_1 = \frac{1}{2}""",
            """x'_1 = \frac{1}{2}""",
            """x_1' = \frac{1}{2}""",
            """x' _1 = \frac{1}{2}""",
            """x_1 ' = \frac{1}{2}""",
            """{x^a}'^b = \frac{1}{2}""",
            """y^{'} = \frac{1}{2}""",
        )
        for (input in accepted) {
            assertEquals(
                "$$\n$input\n$$",
                BareTexFencer.fenceBareMath(input, live = false, validate = BareTexFencer.DEFAULT_VALIDATOR),
                "valid prime TeX must stay wrapped: $input",
            )
        }
        val rejected = listOf(
            """x'_1^2 = \frac{1}{2}""",
            """x'_1' = \frac{1}{2}""",
            """x''_1' = \frac{1}{2}""",
            """x' ^2 = \frac{1}{2}""",
            """x_1' ^2 = \frac{1}{2}""",
            """x' ' = \frac{1}{2}""",
            "x' % c\n^2 = \\frac{1}{2}",
        )
        for (input in rejected) {
            assertEquals(
                input,
                BareTexFencer.fenceBareMath(input, live = false, validate = BareTexFencer.DEFAULT_VALIDATOR),
                "double superscript with prime must stay plain text: $input",
            )
        }
    }

    @Test
    fun `steps by Unicode code points for non-BMP math symbols`() {
        val rejected = listOf(
            "a^\uD835\uDC65^2 = \\frac{1}{2}",
            "a_\uD835\uDC65_2 = \\frac{1}{2}",
            "a^\\frac \uD835\uDD38 \uD835\uDD39^2 = \\frac{1}{2}",
            "\\frac{1}{2} = \\frac \uD835\uDD38",
            "a^\\mathrm{\uD835\uDC65}^2 = \\frac{1}{2}",
        )
        for (input in rejected) {
            assertEquals(
                input,
                BareTexFencer.fenceBareMath(input, live = false, validate = BareTexFencer.DEFAULT_VALIDATOR),
                "invalid non-BMP bare TeX must stay plain text: $input",
            )
        }
        val accepted = listOf(
            "a^\uD835\uDC65 = \\frac{1}{2}",
            "a^\\frac \uD835\uDD38 \uD835\uDD39 = \\frac{1}{2}",
            "\\frac \uD835\uDD38 \uD835\uDD39 = \\frac{1}{2}",
            "a^\\mathrm{\uD835\uDC65} = \\frac{1}{2}",
        )
        for (input in accepted) {
            assertEquals(
                "$$\n$input\n$$",
                BareTexFencer.fenceBareMath(input, live = false, validate = BareTexFencer.DEFAULT_VALIDATOR),
                "valid non-BMP bare TeX must stay wrapped: $input",
            )
        }
    }

    @Test
    fun `checks newline text args and rejects ampersands inside optional bracket args`() {
        val rejected = listOf(
            "\\text\n{A & B} = \\frac{1}{2}",
            "\\text\n{A # B} = \\frac{1}{2}",
            "\\text % comment\n{A & B} = \\frac{1}{2}",
            """\begin{aligned} \sqrt[a & b]{c} &= 1 \end{aligned}""",
            """\begin{aligned} A \xrightarrow[a & b]{c} B &= 1 \end{aligned}""",
            """\begin{aligned} \smash[a & b]{c} &= 1 \end{aligned}""",
            """A \xrightarrow[\left[a, b\right]]{f} B = \frac{1}{2}""",
        )
        for (input in rejected) {
            assertEquals(
                input,
                BareTexFencer.fenceBareMath(input, live = false, validate = BareTexFencer.DEFAULT_VALIDATOR),
                "invalid text/opt-arg TeX must stay plain text: $input",
            )
        }
        val accepted = listOf(
            "\\text\n{A \\& B} = \\frac{1}{2}",
            "\\text % comment\n{A \\& B} = \\frac{1}{2}",
            """\begin{aligned} [a & b] &= 1 \end{aligned}""",
            """\begin{aligned} \sqrt[3]{x} &= 1 \end{aligned}""",
            """\begin{aligned} \sqrt[a + [b]]{c} &= 1 \end{aligned}""",
            """\begin{aligned} \sqrt[{a + [b]}]{c} &= 1 \end{aligned}""",
            """\begin{aligned} \sqrt[\begin{pmatrix} 1 & 0 \\ 0 & 1 \end{pmatrix}]{x} &= 1 \end{aligned}""",
            """A \xrightarrow[x \in [0, 1)]{\text{unif}} B = \frac{1}{2}""",
            """A \xrightarrow[t \in [0, \infty)]{f} B = \frac{1}{2}""",
            """A \xleftarrow[t \in [0, T)]{g} B = \frac{1}{2}""",
            """A \xleftrightarrow[x \in [a, b)]{h} B = \frac{1}{2}""",
            "\\begin{aligned}\n  f_n &\\xrightarrow[x \\in [0, 1)]{\\text{unif}} f \\\\\n  g_n &\\xrightarrow[t \\in [0, \\infty)]{L^2} g\n\\end{aligned}",
            """A \xhookrightarrow[x \in [0, 1)]{i} B = \frac{1}{2}""",
            """A \xRightarrow[x \in [0, 1)]{g} B = \frac{1}{2}""",
            """A \xmapsto[x \in [0, 1)]{T} B = \frac{1}{2}""",
            """\sqrt[x \in [0, 1)]{2} = \frac{1}{2}""",
        )
        for (input in accepted) {
            assertEquals(
                "$$\n$input\n$$",
                BareTexFencer.fenceBareMath(input, live = false, validate = BareTexFencer.DEFAULT_VALIDATOR),
                "valid text/opt-arg TeX must stay wrapped: $input",
            )
        }
    }

    @Test
    fun `syncs supported KaTeX commands and delimiters while rejecting sideset and mbox`() {
        val accepted = listOf(
            """\left\lbrace x \right\rbrace = \frac{1}{2}""",
            """\left\lbrack x \right\rbrack = \frac{1}{2}""",
            """f \colon X \to Y, \quad f(x) = \frac{1}{x}""",
            """a \leqslant \frac{b}{c} \geqslant d = 1""",
            """x \lesssim \frac{1}{2}, \quad y \gtrsim \frac{1}{2}""",
            """p \nmid n, \quad A \nsubseteq B, \quad x = \frac{1}{2}""",
            """A \leadsto B \twoheadrightarrow C = \frac{1}{2}""",
            """A \xhookrightarrow{f} B \xRightarrow{g} C \xmapsto{h} D = \frac{1}{2}""",
            """x \in \R, \quad n \in \N, \quad k \in \Z, \quad y = \frac{1}{x}""",
            """\varlimsup_{n \to \infty} a_n = \frac{1}{2}""",
            """\overbracket{a + b}^{n} + \underbracket{c + d}_{m} = \frac{1}{2}""",
            """\widecheck{f}(x) + \sout{y} + \llap{a} + \rlap{b} = \frac{1}{2}""",
            """A^\intercal B + x^{\backprime} = \frac{1}{2}""",
            """X \thicksim \mathcal{N}(0, 1), \quad P \nRightarrow Q, \quad y = \frac{1}{2}""",
            """G \ltimes H \rtimes K = \frac{1}{2}""",
            """A \boxplus B \amalg C \bigtriangledown D = \frac{1}{2}""",
            """E = \hslash \omega, \quad y \varpropto \frac{1}{x}""",
            """a \nless b, \quad A \diagup B, \quad x \blacktriangle y, \quad \lozenge p = \frac{1}{2}""",
        )
        for (input in accepted) {
            assertEquals(
                "$$\n$input\n$$",
                BareTexFencer.fenceBareMath(input, live = false, validate = BareTexFencer.DEFAULT_VALIDATOR),
                "supported KaTeX command must stay wrapped: $input",
            )
        }
        val rejected = listOf(
            """\sideset{_a^b}{_c^d}\sum_{i=1}^n x_i = \frac{1}{2}""",
            """\mbox{if } x > 0, \quad y = \frac{1}{x}""",
            """\begin{aligned} A \xmapsto[a & b]{c} B &= 1 \end{aligned}""",
        )
        for (input in rejected) {
            assertEquals(
                input,
                BareTexFencer.fenceBareMath(input, live = false, validate = BareTexFencer.DEFAULT_VALIDATOR),
                "unsupported KaTeX command must stay plain text: $input",
            )
        }
    }

    @Test
    fun `shared bare-tex edge cases match across platforms`() {
        val root = generateSequence(File("").absoluteFile) { it.parentFile }
            .first { File(it, "src/shared/yuyu/bare-tex-edges.json").isFile }
        val fixture = Json.parseToJsonElement(
            File(root, "src/shared/yuyu/bare-tex-edges.json").readText(),
        ).jsonObject
        val accepted = fixture.getValue("accepted").jsonArray.map { it.jsonPrimitive.content }
        val rejected = fixture.getValue("rejected").jsonArray.map { it.jsonPrimitive.content }
        for (input in accepted) {
            assertEquals(
                "$$\n$input\n$$",
                BareTexFencer.fenceBareMath(input, live = false, validate = BareTexFencer.DEFAULT_VALIDATOR),
                "shared accepted edge must stay wrapped: $input",
            )
        }
        for (input in rejected) {
            assertEquals(
                input,
                BareTexFencer.fenceBareMath(input, live = false, validate = BareTexFencer.DEFAULT_VALIDATOR),
                "shared rejected edge must stay plain text: $input",
            )
        }
    }
}
