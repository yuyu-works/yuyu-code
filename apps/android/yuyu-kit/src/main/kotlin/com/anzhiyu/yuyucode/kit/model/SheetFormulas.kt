package com.anzhiyu.yuyucode.kit.model

import java.math.MathContext

/** What a cell shows when its formula has no result to show. */
internal const val NO_FORMULA_RESULT = "—"

/**
 * Works out the formulas of one sheet that came without a result: `+ - * /`, parentheses, cells and ranges of
 * the same sheet, and SUM, AVERAGE, MIN, MAX and COUNT. Anything else, a division by zero, a circle of
 * references, or a formula that uses such a cell has no result.
 *
 * Cells are worked out one after another rather than inside each other, so a long chain cannot overflow the
 * stack, and [MAX_READS] bounds the work a sheet can ask for.
 */
internal class SheetFormulas(cells: Map<String, SheetCell>) {
    private val cells: Map<SheetAddress, SheetCell> =
        cells.entries.mapNotNull { (ref, cell) -> Workbook.parseCellAddress(ref)?.let { it to cell } }.toMap()

    /** The outcome of each formula reached so far, null where it has no result. */
    private val results = HashMap<SheetAddress, SheetCellValue?>()
    private val tokensOf = HashMap<SheetAddress, List<Token>?>()
    private var readsLeft = MAX_READS

    /** Fills in [SheetCell.computed] for every formula without a result of its own. */
    fun fill(source: Map<String, SheetCell>): Map<String, SheetCell> {
        if (source.values.none { it.needsResult }) return source
        return source.mapValues { (ref, cell) ->
            val address = Workbook.parseCellAddress(ref)
            if (!cell.needsResult || address == null) cell else cell.copy(computed = resultOf(address))
        }
    }

    private val SheetCell.needsResult: Boolean
        get() = formula != null && value == SheetCellValue.Empty

    private class Pending(val address: SheetAddress, val needs: Iterator<SheetAddress>)

    private fun resultOf(start: SheetAddress): SheetCellValue? {
        if (start in results) return results[start]
        val open = ArrayDeque<Pending>()
        val opened = HashSet<SheetAddress>()
        fun begin(address: SheetAddress) {
            opened += address
            open.addLast(Pending(address, formulasUsedBy(address).iterator()))
        }
        begin(start)
        while (open.isNotEmpty()) {
            val current = open.last()
            var next: SheetAddress? = null
            while (next == null && current.needs.hasNext()) {
                // One that is open already closes a circle: it has no result yet, so neither has this one.
                next = current.needs.next().takeIf { it !in results && it !in opened }
            }
            if (next != null) {
                begin(next)
            } else {
                open.removeLast()
                results[current.address] = evaluate(current.address)
            }
        }
        return results[start]
    }

    private fun tokens(address: SheetAddress): List<Token>? =
        tokensOf.getOrPut(address) { tokenize(cells[address]?.formula.orEmpty()) }

    private fun formulasUsedBy(address: SheetAddress): Sequence<SheetAddress> {
        val tokens = tokens(address) ?: return emptySequence()
        return tokens.asSequence().filterIsInstance<Token.Cells>()
            .flatMap { addressesIn(it.range).orEmpty() }
            .filter { cells[it]?.needsResult == true }
    }

    /** The cells of [range] that hold something, or null once the sheet has asked for too much work. */
    private fun addressesIn(range: SheetRange): Sequence<SheetAddress>? {
        val area = range.rowSpan.toLong() * range.colSpan
        val reads = minOf(area, cells.size.toLong())
        if (reads > readsLeft) {
            readsLeft = 0
            return null
        }
        readsLeft -= reads.toInt()
        if (area > cells.size) return cells.keys.asSequence().filter { it in range }
        return (range.startRow..range.endRow).asSequence().flatMap { row ->
            (range.startCol..range.endCol).asSequence().map { SheetAddress(row, it) }
        }.filter { it in cells }
    }

    private fun evaluate(address: SheetAddress): SheetCellValue? {
        val tokens = tokens(address) ?: return null
        return try {
            Parser(tokens).whole()
        } catch (_: NoResult) {
            null
        }
    }

    /** What the cell at [address] holds. One without a result leaves whatever reads it without one too. */
    private fun read(address: SheetAddress): SheetCellValue {
        val cell = cells[address] ?: return SheetCellValue.Empty
        val value = if (cell.needsResult) results[address] ?: throw NoResult() else cell.value
        if (value is SheetCellValue.Text && ERROR_VALUE.matches(value.value.trim())) throw NoResult()
        return value
    }

    /** Evaluates while it reads, so only parentheses and functions nest, and those are bounded. */
    private inner class Parser(private val tokens: List<Token>) {
        private var at = 0
        private var depth = 0

        fun whole(): SheetCellValue {
            val value = sum()
            if (at != tokens.size) throw NoResult()
            return when (value) {
                SheetCellValue.Empty -> SheetCellValue.Number(0.0)
                is SheetCellValue.Number -> SheetCellValue.Number(value.value.toFifteenDigits())
                else -> value
            }
        }

        private fun sum(): SheetCellValue {
            var left = product()
            while (true) {
                left = when {
                    take('+') -> number(number(left) + number(product()))
                    take('-') -> number(number(left) - number(product()))
                    else -> return left
                }
            }
        }

        private fun product(): SheetCellValue {
            var left = single()
            while (true) {
                left = when {
                    take('*') -> number(number(left) * number(single()))
                    take('/') -> {
                        val divisor = number(single())
                        if (divisor == 0.0) throw NoResult()
                        number(number(left) / divisor)
                    }
                    else -> return left
                }
            }
        }

        private fun single(): SheetCellValue {
            var signed = false
            var negative = false
            while (true) {
                if (take('-')) negative = !negative else if (!take('+')) break
                signed = true
            }
            val value = operand()
            return if (signed) number(if (negative) -number(value) else number(value)) else value
        }

        private fun operand(): SheetCellValue {
            if (++depth > MAX_NESTING) throw NoResult()
            val value = when (val token = tokens.getOrNull(at++)) {
                is Token.Number -> SheetCellValue.Number(token.value)
                is Token.Cells -> if (token.isOneCell) read(token.range.start) else throw NoResult()
                is Token.Name -> call(token.name)
                is Token.Mark -> if (token.char == '(') sum().also { expect(')') } else throw NoResult()
                null -> throw NoResult()
            }
            depth--
            return value
        }

        private fun call(name: String): SheetCellValue {
            expect('(')
            val numbers = mutableListOf<Double>()
            do {
                val cells = tokens.getOrNull(at) as? Token.Cells
                val ends = (tokens.getOrNull(at + 1) as? Token.Mark)?.char
                if (cells != null && (ends == ',' || ends == ')')) {
                    at++
                    // Of what cells hold, only numbers count: a heading or an empty cell is passed over.
                    for (address in addressesIn(cells.range) ?: throw NoResult()) {
                        (read(address) as? SheetCellValue.Number)?.let { numbers += it.value }
                    }
                } else {
                    (sum() as? SheetCellValue.Number)?.let { numbers += it.value }
                }
            } while (take(','))
            expect(')')
            return when (name) {
                "SUM" -> number(numbers.sum())
                "AVERAGE" -> if (numbers.isEmpty()) throw NoResult() else number(numbers.sum() / numbers.size)
                "MIN" -> number(numbers.minOrNull() ?: 0.0)
                "MAX" -> number(numbers.maxOrNull() ?: 0.0)
                "COUNT" -> number(numbers.size.toDouble())
                else -> throw NoResult()
            }
        }

        private fun take(char: Char): Boolean {
            val found = (tokens.getOrNull(at) as? Token.Mark)?.char == char
            if (found) at++
            return found
        }

        private fun expect(char: Char) {
            if (!take(char)) throw NoResult()
        }

        private fun number(value: SheetCellValue): Double = when (value) {
            is SheetCellValue.Number -> value.value
            is SheetCellValue.Bool -> if (value.value) 1.0 else 0.0
            is SheetCellValue.Text -> when (val text = value.value.trim()) {
                "" -> 0.0
                else -> text.takeIf { PLAIN_NUMBER.matches(it) }?.toDoubleOrNull() ?: throw NoResult()
            }
            SheetCellValue.Empty -> 0.0
        }

        private fun number(value: Double): SheetCellValue {
            if (!value.isFinite()) throw NoResult()
            // Adding zero turns -0.0 into 0.0.
            return SheetCellValue.Number(value + 0.0)
        }
    }

    private sealed class Token {
        data class Number(val value: Double) : Token()
        data class Cells(val range: SheetRange, val isOneCell: Boolean) : Token()
        data class Name(val name: String) : Token()
        data class Mark(val char: Char) : Token()
    }

    private class NoResult : RuntimeException(null, null, false, false)

    companion object {
        /** About a tenth of a second of reading cells on a phone. */
        private const val MAX_READS = 2_000_000
        private const val MAX_NESTING = 64

        private val PLAIN_NUMBER = Regex("[+-]?(\\d+\\.?\\d*|\\.\\d+)([eE][+-]?\\d+)?")
        private val ERROR_VALUE = Regex("#(DIV/0!|VALUE!|REF!|NAME\\?|NUM!|N/A|NULL!)")
        private val TOKEN = Regex(
            "\\s*(?:((?:\\d+\\.?\\d*|\\.\\d+)(?:[eE][+-]?\\d+)?)" +
                "|(\\$?[A-Za-z]{1,3}\\$?\\d+(?:\\s*:\\s*\\$?[A-Za-z]{1,3}\\$?\\d+)?)(?![A-Za-z0-9_.!(])" +
                "|([A-Za-z]+)(?=\\s*\\()" +
                "|([-+*/(),]))",
        )

        /** Null for a formula with anything in it that is not worked out here. */
        private fun tokenize(formula: String): List<Token>? {
            val text = formula.trim().removePrefix("=").trim()
            val out = mutableListOf<Token>()
            var at = 0
            while (at < text.length) {
                val match = TOKEN.find(text, at)?.takeIf { it.range.first == at } ?: return null
                val (number, cells, name, mark) = match.destructured
                out += when {
                    number.isNotEmpty() -> Token.Number(number.toDoubleOrNull()?.takeIf { it.isFinite() } ?: return null)
                    cells.isNotEmpty() -> {
                        val ref = cells.filterNot { it == '$' || it.isWhitespace() }
                        Token.Cells(Workbook.parseRange(ref) ?: return null, isOneCell = ':' !in ref)
                    }
                    name.isNotEmpty() -> Token.Name(name.uppercase())
                    else -> Token.Mark(mark.single())
                }
                at = match.range.last + 1
            }
            return out
        }
    }
}

private val SheetRange.start: SheetAddress get() = SheetAddress(startRow, startCol)

/** As many digits as a spreadsheet keeps, so 0.1 + 0.2 is 0.3. */
private fun Double.toFifteenDigits(): Double =
    if (this == 0.0) 0.0 else toBigDecimal().round(MathContext(15)).toDouble()

/** A worked out value as a sheet shows it: no exponent, unless the number is too small to read without one. */
internal fun SheetCellValue.formatComputed(): String {
    if (this !is SheetCellValue.Number || value == 0.0 || kotlin.math.abs(value) < 1e-9) return formatPlain()
    return value.toBigDecimal().stripTrailingZeros().toPlainString()
}
