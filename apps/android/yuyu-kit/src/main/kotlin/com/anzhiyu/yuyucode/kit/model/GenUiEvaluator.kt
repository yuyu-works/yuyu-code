package com.anzhiyu.yuyucode.kit.model

import java.text.DecimalFormat
import java.text.DecimalFormatSymbols
import java.util.Locale
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.pow
import kotlin.math.round
import kotlin.math.roundToLong
import kotlin.math.truncate

// ============================================================================
// Pure zero-eval recursive-descent AST expression evaluator for GenUI
// Matches src/shared/genui.ts (evalGenUiExpr, interpolateGenUiText, evalGenUiCondition)
// ============================================================================

private const val MAX_EXPR_CHARS = 256
private const val MAX_EXPR_NODES = 128

private enum class ExprTokenKind {
    NUM,
    STR,
    ID,
    OP,
    LPAREN,
    RPAREN,
    COMMA,
    QMARK,
    COLON,
    DOT,
    EOF,
}

private data class ExprToken(
    val kind: ExprTokenKind,
    val value: String,
)

private fun tokenizeExpr(source: String): List<ExprToken>? {
    if (source.length > MAX_EXPR_CHARS) return null
    val tokens = ArrayList<ExprToken>()
    var i = 0
    val n = source.length
    while (i < n) {
        val ch = source[i]
        if (ch == ' ' || ch == '\t' || ch == '\n' || ch == '\r') {
            i++
            continue
        }
        if (ch in '0'..'9' || (ch == '.' && i + 1 < n && source[i + 1] in '0'..'9')) {
            val start = i
            var sawDot = false
            while (i < n) {
                val c = source[i]
                if (c in '0'..'9') {
                    i++
                } else if (c == '.' && !sawDot) {
                    sawDot = true
                    i++
                } else {
                    break
                }
            }
            tokens.add(ExprToken(ExprTokenKind.NUM, source.substring(start, i)))
            continue
        }
        if (ch == '\'' || ch == '"') {
            val quote = ch
            i++
            val sb = StringBuilder()
            var closed = false
            while (i < n) {
                val c = source[i]
                if (c == '\\' && i + 1 < n) {
                    sb.append(source[i + 1])
                    i += 2
                    continue
                }
                if (c == quote) {
                    closed = true
                    i++
                    break
                }
                sb.append(c)
                i++
            }
            if (!closed) return null
            tokens.add(ExprToken(ExprTokenKind.STR, sb.toString()))
            continue
        }
        if (ch in 'a'..'z' || ch in 'A'..'Z' || ch == '_') {
            val start = i
            i++
            while (i < n) {
                val c = source[i]
                if (c in 'a'..'z' || c in 'A'..'Z' || c in '0'..'9' || c == '_') {
                    i++
                } else {
                    break
                }
            }
            tokens.add(ExprToken(ExprTokenKind.ID, source.substring(start, i)))
            continue
        }
        if (i + 1 < n) {
            val two = source.substring(i, i + 2)
            if (two == "==" || two == "!=" || two == "<=" || two == ">=" || two == "&&" || two == "||") {
                tokens.add(ExprToken(ExprTokenKind.OP, two))
                i += 2
                continue
            }
        }
        when (ch) {
            '+', '-', '*', '/', '%', '<', '>', '!' -> {
                tokens.add(ExprToken(ExprTokenKind.OP, ch.toString()))
                i++
            }
            '(' -> {
                tokens.add(ExprToken(ExprTokenKind.LPAREN, "("))
                i++
            }
            ')' -> {
                tokens.add(ExprToken(ExprTokenKind.RPAREN, ")"))
                i++
            }
            ',' -> {
                tokens.add(ExprToken(ExprTokenKind.COMMA, ","))
                i++
            }
            '?' -> {
                tokens.add(ExprToken(ExprTokenKind.QMARK, "?"))
                i++
            }
            ':' -> {
                tokens.add(ExprToken(ExprTokenKind.COLON, ":"))
                i++
            }
            '.' -> {
                tokens.add(ExprToken(ExprTokenKind.DOT, "."))
                i++
            }
            else -> return null
        }
    }
    tokens.add(ExprToken(ExprTokenKind.EOF, ""))
    return tokens
}

private fun toExprNum(value: GenUiValue): Double = when (value) {
    is GenUiValue.Num -> if (value.value.isFinite()) value.value else 0.0
    is GenUiValue.Bool -> if (value.value) 1.0 else 0.0
    is GenUiValue.Str -> value.value.trim().takeIf { it.isNotEmpty() }?.toDoubleOrNull()?.takeIf { it.isFinite() } ?: 0.0
    else -> 0.0
}

/** Formats a finite number matching JavaScript `String(n)` conventions (no trailing `.0`). */
fun formatGenUiNumber(value: Double): String {
    if (!value.isFinite()) return "0"
    val normalized = if (value == 0.0) 0.0 else value
    if (floor(normalized) == normalized && abs(normalized) < 1e15) {
        return normalized.toLong().toString()
    }
    // Strip trailing zeros for clean decimal formatting without scientific notation for normal numbers.
    val raw = normalized.toString()
    return if (raw.endsWith(".0")) raw.dropLast(2) else raw
}

/** Formats a number using en-US grouping separators and optional fixed fractional precision. */
fun formatGenUiLocalizedNumber(value: Double, digits: Int? = null): String {
    val safe = if (value.isFinite()) (if (value == 0.0) 0.0 else value) else 0.0
    val symbols = DecimalFormatSymbols(Locale.US)
    val df = DecimalFormat("#,##0", symbols).apply {
        isGroupingUsed = true
        if (digits != null) {
            val d = digits.coerceIn(0, 6)
            minimumFractionDigits = d
            maximumFractionDigits = d
        } else {
            minimumFractionDigits = 0
            maximumFractionDigits = 3
        }
    }
    return df.format(safe)
}

/** Formats a metric display value with optional decimal precision. */
fun formatGenUiMetricValue(value: GenUiValue?, precision: Int? = null): String {
    if (value == null || value is GenUiValue.Null) return "—"
    if (value is GenUiValue.Num && value.value.isFinite()) {
        val safe = if (value.value == 0.0) 0.0 else value.value
        val minFrac = precision ?: 0
        val maxFrac = precision ?: if (floor(safe) == safe) 0 else 2
        val symbols = DecimalFormatSymbols(Locale.US)
        val df = DecimalFormat("#,##0", symbols).apply {
            isGroupingUsed = true
            minimumFractionDigits = minFrac
            maximumFractionDigits = maxFrac
        }
        return df.format(safe)
    }
    return value.displayString()
}

/** Strict equality matching JS `===` across [GenUiValue] variants. */
fun genUiValuesEqual(a: GenUiValue, b: GenUiValue): Boolean = when {
    a is GenUiValue.Null && b is GenUiValue.Null -> true
    a is GenUiValue.Bool && b is GenUiValue.Bool -> a.value == b.value
    a is GenUiValue.Str && b is GenUiValue.Str -> a.value == b.value
    a is GenUiValue.Num && b is GenUiValue.Num -> a.value == b.value
    a is GenUiValue.StrList && b is GenUiValue.StrList -> a.values == b.values
    else -> false
}

private fun invokeSafeFunction(name: String, args: List<GenUiValue>): GenUiValue? = when (name) {
    "round" -> {
        val n = toExprNum(args.getOrElse(0) { GenUiValue.Null })
        val digitsArg = args.getOrNull(1)
        if (digitsArg == null || digitsArg is GenUiValue.Null) {
            GenUiValue.Num(jsRound(n))
        } else {
            val d = truncate(toExprNum(digitsArg)).toInt().coerceIn(0, 6)
            val factor = 10.0.pow(d)
            GenUiValue.Num(jsRound(n * factor) / factor)
        }
    }
    "floor" -> GenUiValue.Num(floor(toExprNum(args.getOrElse(0) { GenUiValue.Null })))
    "ceil" -> GenUiValue.Num(ceil(toExprNum(args.getOrElse(0) { GenUiValue.Null })))
    "abs" -> GenUiValue.Num(abs(toExprNum(args.getOrElse(0) { GenUiValue.Null })))
    "min" -> {
        if (args.isEmpty()) GenUiValue.Num(0.0)
        else GenUiValue.Num(args.minOf { toExprNum(it) })
    }
    "max" -> {
        if (args.isEmpty()) GenUiValue.Num(0.0)
        else GenUiValue.Num(args.maxOf { toExprNum(it) })
    }
    "clamp" -> {
        val x = toExprNum(args.getOrElse(0) { GenUiValue.Null })
        val lo = toExprNum(args.getOrElse(1) { GenUiValue.Null })
        val hi = toExprNum(args.getOrElse(2) { GenUiValue.Null })
        GenUiValue.Num(minOf(hi, maxOf(lo, x)))
    }
    "count", "len" -> {
        val target = args.getOrElse(0) { GenUiValue.Null }
        val size = when (target) {
            is GenUiValue.StrList -> target.values.size
            is GenUiValue.Str -> target.value.length
            else -> 0
        }
        GenUiValue.Num(size.toDouble())
    }
    "includes" -> {
        val target = args.getOrElse(0) { GenUiValue.Null }
        val item = args.getOrElse(1) { GenUiValue.Null }
        val hit = when (target) {
            is GenUiValue.StrList -> item is GenUiValue.Str && target.values.contains(item.value)
            is GenUiValue.Str -> target.value.contains(item.displayString())
            else -> false
        }
        GenUiValue.Bool(hit)
    }
    "if" -> {
        val cond = args.getOrElse(0) { GenUiValue.Null }
        if (cond.isTruthy()) args.getOrElse(1) { GenUiValue.Null }
        else args.getOrElse(2) { GenUiValue.Null }
    }
    "sum" -> {
        var acc = 0.0
        for (item in args) {
            acc += when (item) {
                is GenUiValue.StrList -> item.values.sumOf { it.trim().toDoubleOrNull()?.takeIf(Double::isFinite) ?: 0.0 }
                else -> toExprNum(item)
            }
        }
        GenUiValue.Num(acc)
    }
    "formatNum" -> {
        val n = toExprNum(args.getOrElse(0) { GenUiValue.Null })
        val digitsArg = args.getOrNull(1)
        val d = if (digitsArg == null || digitsArg is GenUiValue.Null) {
            null
        } else {
            truncate(toExprNum(digitsArg)).toInt().coerceIn(0, 6)
        }
        GenUiValue.Str(formatGenUiLocalizedNumber(n, d))
    }
    else -> null
}

/** JavaScript `Math.round` semantics (half towards +infinity). */
private fun jsRound(x: Double): Double = if (!x.isFinite()) 0.0 else floor(x + 0.5)

/**
 * Evaluates a safe declarative GenUI expression against [state] using a pure recursive-descent
 * parser. Returns `null` when the expression is invalid, accesses forbidden keys, calls an
 * unknown function, or evaluates to `null`.
 */
fun evalGenUiExpr(expr: String, state: GenUiState): GenUiValue? {
    val tokens = tokenizeExpr(expr.trim()) ?: return null
    var pos = 0
    var steps = 0
    var failed = false

    fun peek(): ExprToken = tokens.getOrElse(pos) { ExprToken(ExprTokenKind.EOF, "") }
    fun consume(): ExprToken = tokens.getOrElse(pos++) { ExprToken(ExprTokenKind.EOF, "") }
    fun fail(): GenUiValue {
        failed = true
        return GenUiValue.Null
    }

    fun step(): Boolean {
        if (failed) return false
        if (++steps > MAX_EXPR_NODES) {
            failed = true
            return false
        }
        return true
    }

    lateinit var parseTernary: () -> GenUiValue

    fun parsePrimary(): GenUiValue {
        if (!step()) return GenUiValue.Null
        val tok = peek()
        return when (tok.kind) {
            ExprTokenKind.NUM -> {
                consume()
                val n = tok.value.toDoubleOrNull()
                GenUiValue.Num(if (n != null && n.isFinite()) n else 0.0)
            }
            ExprTokenKind.STR -> {
                consume()
                GenUiValue.Str(tok.value)
            }
            ExprTokenKind.LPAREN -> {
                consume()
                val inner = parseTernary()
                if (failed || peek().kind != ExprTokenKind.RPAREN) return fail()
                consume()
                inner
            }
            ExprTokenKind.ID -> {
                consume()
                when (tok.value) {
                    "true" -> return GenUiValue.Bool(true)
                    "false" -> return GenUiValue.Bool(false)
                    "null" -> return GenUiValue.Null
                }
                if (peek().kind == ExprTokenKind.LPAREN) {
                    consume()
                    val args = ArrayList<GenUiValue>()
                    if (peek().kind != ExprTokenKind.RPAREN) {
                        while (true) {
                            args.add(parseTernary())
                            if (failed) return GenUiValue.Null
                            if (peek().kind == ExprTokenKind.COMMA) {
                                consume()
                                continue
                            }
                            break
                        }
                    }
                    if (peek().kind != ExprTokenKind.RPAREN) return fail()
                    consume()
                    return invokeSafeFunction(tok.value, args) ?: fail()
                }
                if (tok.value in GENUI_FORBIDDEN_KEYS) return fail()
                var key = tok.value
                var value: GenUiValue = state[key] ?: GenUiValue.Null
                while (peek().kind == ExprTokenKind.DOT) {
                    consume()
                    val prop = consume()
                    if (prop.kind != ExprTokenKind.ID || prop.value in GENUI_FORBIDDEN_KEYS) return fail()
                    if (prop.value == "length" && (value is GenUiValue.StrList || value is GenUiValue.Str)) {
                        val len = when (value) {
                            is GenUiValue.StrList -> value.values.size
                            is GenUiValue.Str -> value.value.length
                            else -> 0
                        }
                        value = GenUiValue.Num(len.toDouble())
                        continue
                    }
                    key = "$key.${prop.value}"
                    value = state[key] ?: GenUiValue.Null
                }
                value
            }
            else -> fail()
        }
    }

    fun parseUnary(): GenUiValue {
        if (!step()) return GenUiValue.Null
        val tok = peek()
        if (tok.kind == ExprTokenKind.OP && (tok.value == "-" || tok.value == "+" || tok.value == "!")) {
            val op = consume().value
            val value = parseUnary()
            if (failed) return GenUiValue.Null
            return when (op) {
                "!" -> GenUiValue.Bool(!value.isTruthy())
                "-" -> GenUiValue.Num(-toExprNum(value))
                else -> GenUiValue.Num(toExprNum(value))
            }
        }
        return parsePrimary()
    }

    fun parseMultiplicative(): GenUiValue {
        var left = parseUnary()
        while (!failed && peek().kind == ExprTokenKind.OP &&
            (peek().value == "*" || peek().value == "/" || peek().value == "%")
        ) {
            if (!step()) return GenUiValue.Null
            val op = consume().value
            val right = parseUnary()
            if (failed) return GenUiValue.Null
            val a = toExprNum(left)
            val b = toExprNum(right)
            left = when (op) {
                "*" -> GenUiValue.Num(a * b)
                "/" -> GenUiValue.Num(if (b == 0.0) 0.0 else a / b)
                else -> GenUiValue.Num(if (b == 0.0) 0.0 else a % b)
            }
        }
        return left
    }

    fun parseAdditive(): GenUiValue {
        var left = parseMultiplicative()
        while (!failed && peek().kind == ExprTokenKind.OP && (peek().value == "+" || peek().value == "-")) {
            if (!step()) return GenUiValue.Null
            val op = consume().value
            val right = parseMultiplicative()
            if (failed) return GenUiValue.Null
            left = if (op == "+" && (left is GenUiValue.Str || right is GenUiValue.Str)) {
                GenUiValue.Str(left.displayString() + right.displayString())
            } else if (op == "+") {
                GenUiValue.Num(toExprNum(left) + toExprNum(right))
            } else {
                GenUiValue.Num(toExprNum(left) - toExprNum(right))
            }
        }
        return left
    }

    fun parseComparison(): GenUiValue {
        var left = parseAdditive()
        while (!failed && peek().kind == ExprTokenKind.OP &&
            (peek().value == "<" || peek().value == "<=" || peek().value == ">" || peek().value == ">=")
        ) {
            if (!step()) return GenUiValue.Null
            val op = consume().value
            val right = parseAdditive()
            if (failed) return GenUiValue.Null
            val a = toExprNum(left)
            val b = toExprNum(right)
            left = GenUiValue.Bool(
                when (op) {
                    "<" -> a < b
                    "<=" -> a <= b
                    ">" -> a > b
                    else -> a >= b
                },
            )
        }
        return left
    }

    fun parseEquality(): GenUiValue {
        var left = parseComparison()
        while (!failed && peek().kind == ExprTokenKind.OP && (peek().value == "==" || peek().value == "!=")) {
            if (!step()) return GenUiValue.Null
            val op = consume().value
            val right = parseComparison()
            if (failed) return GenUiValue.Null
            val eq = genUiValuesEqual(left, right)
            left = GenUiValue.Bool(if (op == "==") eq else !eq)
        }
        return left
    }

    fun parseAnd(): GenUiValue {
        var left = parseEquality()
        while (!failed && peek().kind == ExprTokenKind.OP && peek().value == "&&") {
            if (!step()) return GenUiValue.Null
            consume()
            val right = parseEquality()
            left = if (left.isTruthy()) right else left
        }
        return left
    }

    fun parseOr(): GenUiValue {
        var left = parseAnd()
        while (!failed && peek().kind == ExprTokenKind.OP && peek().value == "||") {
            if (!step()) return GenUiValue.Null
            consume()
            val right = parseAnd()
            left = if (left.isTruthy()) left else right
        }
        return left
    }

    parseTernary = {
        if (!step()) {
            GenUiValue.Null
        } else {
            val cond = parseOr()
            if (failed) {
                GenUiValue.Null
            } else if (peek().kind == ExprTokenKind.QMARK) {
                consume()
                val whenTrue = parseTernary()
                if (failed || peek().kind != ExprTokenKind.COLON) {
                    fail()
                } else {
                    consume()
                    val whenFalse = parseTernary()
                    if (failed) GenUiValue.Null else if (cond.isTruthy()) whenTrue else whenFalse
                }
            } else {
                cond
            }
        }
    }

    val result = parseTernary()
    if (failed || peek().kind != ExprTokenKind.EOF) return null
    return when (result) {
        is GenUiValue.Null -> null
        is GenUiValue.Num -> GenUiValue.Num(if (result.value.isFinite()) result.value else 0.0)
        else -> result
    }
}

private val TEMPLATE_EXPR_REGEX = Regex("""\{\{([^}]{1,256})\}\}""")

/** Replaces `{{expr}}` placeholders inside [template] using [evalGenUiExpr]. */
fun interpolateGenUiText(template: String, state: GenUiState): String {
    if (!template.contains("{{")) return template
    return TEMPLATE_EXPR_REGEX.replace(template) { match ->
        val raw = match.groupValues[1]
        evalGenUiExpr(raw, state)?.displayString() ?: ""
    }
}

/** Evaluates a declarative visibility or disabled condition against [state]. */
fun evalGenUiCondition(cond: GenUiVisibleWhen?, state: GenUiState): Boolean {
    if (cond == null) return true
    if (cond.key in GENUI_FORBIDDEN_KEYS) return false
    val value = state[cond.key] ?: GenUiValue.Null
    if (cond.eq != null && !genUiValuesEqual(value, cond.eq)) return false
    if (cond.neq != null && genUiValuesEqual(value, cond.neq)) return false
    if (cond.truthy != null && value.isTruthy() != cond.truthy) return false
    if (cond.inValues != null && cond.inValues.none { genUiValuesEqual(value, it) }) return false
    return true
}
