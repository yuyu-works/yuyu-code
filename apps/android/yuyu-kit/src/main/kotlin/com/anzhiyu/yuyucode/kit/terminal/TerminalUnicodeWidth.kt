package com.anzhiyu.yuyucode.kit.terminal

import java.nio.ByteBuffer
import java.nio.CharBuffer
import java.nio.charset.CharsetDecoder
import java.nio.charset.CodingErrorAction
import java.nio.charset.StandardCharsets

// ============================================================================
// 终端 Unicode 字符宽度计算与跨分片 UTF-8 流式解码器
// ============================================================================

/**
 * 现代 Unicode（v15+）终端单元格宽度判定工具。
 *
 * 与桌面端 xterm Unicode provider 保持一致：
 * - ASCII、框线字符（Box Drawing）、块元素（Block Elements）、盲文（Braille）与常规符号占 1 列；
 * - CJK 统一表意文字、假名、韩文音节、全角标点与默认 Emoji_Presentation 字符占 2 列；
 * - 组合附加符、变体选择符、零宽连接符（ZWJ）、肤色修饰符与格式控制符占 0 列（附着到前一基字符）。
 */
object TerminalUnicodeWidth {
    private data class CodeRange(val start: Int, val end: Int)

    /** BMP 平面零宽字符区间（有序，供二分查找）。 */
    private val ZERO_WIDTH_BMP = arrayOf(
        CodeRange(0x00AD, 0x00AD), // 软连字符
        CodeRange(0x0300, 0x036F),
        CodeRange(0x0483, 0x0489),
        CodeRange(0x0591, 0x05BD),
        CodeRange(0x05BF, 0x05BF),
        CodeRange(0x05C1, 0x05C2),
        CodeRange(0x05C4, 0x05C5),
        CodeRange(0x05C7, 0x05C7),
        CodeRange(0x0610, 0x061A),
        CodeRange(0x064B, 0x065F),
        CodeRange(0x0670, 0x0670),
        CodeRange(0x06D6, 0x06DC),
        CodeRange(0x06DF, 0x06E4),
        CodeRange(0x06E7, 0x06E8),
        CodeRange(0x06EA, 0x06ED),
        CodeRange(0x0711, 0x0711),
        CodeRange(0x0730, 0x074A),
        CodeRange(0x07A6, 0x07B0),
        CodeRange(0x07EB, 0x07F3),
        CodeRange(0x0816, 0x0819),
        CodeRange(0x081B, 0x0823),
        CodeRange(0x0825, 0x0827),
        CodeRange(0x0829, 0x082D),
        CodeRange(0x0859, 0x085B),
        CodeRange(0x0900, 0x0902),
        CodeRange(0x093A, 0x093A),
        CodeRange(0x093C, 0x093C),
        CodeRange(0x0941, 0x0948),
        CodeRange(0x094D, 0x094D),
        CodeRange(0x0951, 0x0957),
        CodeRange(0x0962, 0x0963),
        CodeRange(0x0981, 0x0981),
        CodeRange(0x09BC, 0x09BC),
        CodeRange(0x09C1, 0x09C4),
        CodeRange(0x09CD, 0x09CD),
        CodeRange(0x09E2, 0x09E3),
        CodeRange(0x0E31, 0x0E31),
        CodeRange(0x0E34, 0x0E3A),
        CodeRange(0x0E47, 0x0E4E),
        CodeRange(0x1160, 0x11FF),
        CodeRange(0x1AB0, 0x1AFF),
        CodeRange(0x1DC0, 0x1DFF),
        CodeRange(0x200B, 0x200F),
        CodeRange(0x202A, 0x202E),
        CodeRange(0x2060, 0x206F),
        CodeRange(0x20D0, 0x20FF),
        CodeRange(0xD7B0, 0xD7FF),
        CodeRange(0xFE00, 0xFE0F),
        CodeRange(0xFE20, 0xFE2F),
        CodeRange(0xFEFF, 0xFEFF),
    )

    /** BMP 平面双宽字符区间：韩文、CJK 表意文字、全角形态及默认 Emoji_Presentation（有序）。 */
    private val WIDE_BMP = arrayOf(
        CodeRange(0x1100, 0x115F),
        CodeRange(0x231A, 0x231B),
        CodeRange(0x2329, 0x232A),
        CodeRange(0x23E9, 0x23EC),
        CodeRange(0x23F0, 0x23F0),
        CodeRange(0x23F3, 0x23F3),
        CodeRange(0x25FD, 0x25FE),
        CodeRange(0x2614, 0x2615),
        CodeRange(0x2648, 0x2653),
        CodeRange(0x267F, 0x267F),
        CodeRange(0x2693, 0x2693),
        CodeRange(0x26A1, 0x26A1),
        CodeRange(0x26AA, 0x26AB),
        CodeRange(0x26BD, 0x26BE),
        CodeRange(0x26C4, 0x26C5),
        CodeRange(0x26CE, 0x26CE),
        CodeRange(0x26D4, 0x26D4),
        CodeRange(0x26EA, 0x26EA),
        CodeRange(0x26F2, 0x26F3),
        CodeRange(0x26F5, 0x26F5),
        CodeRange(0x26FA, 0x26FA),
        CodeRange(0x26FD, 0x26FD),
        CodeRange(0x2705, 0x2705),
        CodeRange(0x270A, 0x270B),
        CodeRange(0x2728, 0x2728),
        CodeRange(0x274C, 0x274C),
        CodeRange(0x274E, 0x274E),
        CodeRange(0x2753, 0x2755),
        CodeRange(0x2757, 0x2757),
        CodeRange(0x2795, 0x2797),
        CodeRange(0x27B0, 0x27B0),
        CodeRange(0x27BF, 0x27BF),
        CodeRange(0x2B1B, 0x2B1C),
        CodeRange(0x2B50, 0x2B50),
        CodeRange(0x2B55, 0x2B55),
        CodeRange(0x2E80, 0x303E),
        CodeRange(0x3041, 0x33FF),
        CodeRange(0x3400, 0x4DBF),
        CodeRange(0x4E00, 0xA4CF),
        CodeRange(0xA960, 0xA97C),
        CodeRange(0xAC00, 0xD7A3),
        CodeRange(0xF900, 0xFAFF),
        CodeRange(0xFE10, 0xFE19),
        CodeRange(0xFE30, 0xFE6B),
        CodeRange(0xFF01, 0xFF60),
        CodeRange(0xFFE0, 0xFFE6),
    )

    /** 辅助平面零宽字符区间（有序）。 */
    private val ZERO_WIDTH_HIGH = arrayOf(
        CodeRange(0x101FD, 0x101FD),
        CodeRange(0x1D167, 0x1D169),
        CodeRange(0x1D173, 0x1D182),
        CodeRange(0x1D185, 0x1D18B),
        CodeRange(0x1D1AA, 0x1D1AD),
        CodeRange(0x1F3FB, 0x1F3FF), // Emoji 肤色修饰符
        CodeRange(0xE0001, 0xE007F), // 标签字符（用于旗帜细分序列）
        CodeRange(0xE0100, 0xE01EF), // 补充变体选择符
    )

    /** 辅助平面双宽字符区间：Emoji 与 CJK 扩展平面（有序）。 */
    private val WIDE_HIGH = arrayOf(
        CodeRange(0x16FE0, 0x16FE4),
        CodeRange(0x17000, 0x187F7),
        CodeRange(0x18800, 0x18CD5),
        CodeRange(0x18D00, 0x18D08),
        CodeRange(0x1AFF0, 0x1B2FB),
        CodeRange(0x1F004, 0x1F004),
        CodeRange(0x1F0CF, 0x1F0CF),
        CodeRange(0x1F18E, 0x1F18E),
        CodeRange(0x1F191, 0x1F19A),
        CodeRange(0x1F1E6, 0x1F1FF), // 区域指示符（国旗）
        CodeRange(0x1F200, 0x1F251),
        CodeRange(0x1F300, 0x1F64F),
        CodeRange(0x1F680, 0x1F6FF),
        CodeRange(0x1F7E0, 0x1F7EB),
        CodeRange(0x1F7F0, 0x1F7F0),
        CodeRange(0x1F900, 0x1F9FF),
        CodeRange(0x1FA70, 0x1FAFF),
        CodeRange(0x20000, 0x2FFFD),
        CodeRange(0x30000, 0x3FFFD),
    )

    /** 返回单个 Unicode 码点在终端网格中的逻辑列宽（0、1 或 2）。 */
    fun codePointWidth(codePoint: Int): Int {
        // 高频 ASCII 可打印字符快路径
        if (codePoint in 0x20..0x7E) return 1
        // C0 / DEL / C1 控制符不占列宽
        if (codePoint < 0x20 || (codePoint in 0x7F..0x9F)) return 0
        // 框线、块元素与盲文图案在终端中严格占 1 列
        if (codePoint in 0x2500..0x259F || codePoint in 0x2800..0x28FF) return 1

        if (codePoint <= 0xFFFF) {
            if (inRanges(codePoint, ZERO_WIDTH_BMP)) return 0
            if (inRanges(codePoint, WIDE_BMP)) return 2
        } else {
            if (inRanges(codePoint, ZERO_WIDTH_HIGH)) return 0
            if (inRanges(codePoint, WIDE_HIGH)) return 2
        }

        // 兜底检查 Unicode 通用类别：非间距标记、包围标记与格式控制符均归为零宽
        return when (Character.getType(codePoint).toByte()) {
            Character.NON_SPACING_MARK,
            Character.ENCLOSING_MARK,
            Character.FORMAT,
            -> 0
            else -> 1
        }
    }

    /** 是否为零宽连接符（ZWJ，U+200D）。 */
    fun isZwj(codePoint: Int): Boolean = codePoint == 0x200D

    /** 是否为 Emoji 变体选择符（VS16，U+FE0F）。 */
    fun isVariationSelector16(codePoint: Int): Boolean = codePoint == 0xFE0F

    /** 是否为区域指示符（用于国旗双码点合字）。 */
    fun isRegionalIndicator(codePoint: Int): Boolean = codePoint in 0x1F1E6..0x1F1FF

    /** 判断某单宽符号在紧跟 VS16（U+FE0F）后是否应转为 2 列宽的 Emoji 呈现。 */
    fun canWidenWithVs16(codePoint: Int): Boolean =
        codePoint in 0x2300..0x23FF ||
            codePoint in 0x2600..0x27BF ||
            codePoint in 0x2B00..0x2BFF ||
            codePoint == 0x00A9 ||
            codePoint == 0x00AE ||
            codePoint == 0x203C ||
            codePoint == 0x2049 ||
            codePoint == 0x2122 ||
            codePoint == 0x2139 ||
            codePoint in 0x2194..0x2199 ||
            codePoint in 0x21A9..0x21AA

    private fun inRanges(codePoint: Int, ranges: Array<CodeRange>): Boolean {
        if (ranges.isEmpty() || codePoint < ranges[0].start || codePoint > ranges[ranges.lastIndex].end) {
            return false
        }
        var lo = 0
        var hi = ranges.lastIndex
        while (lo <= hi) {
            val mid = (lo + hi) ushr 1
            val r = ranges[mid]
            when {
                codePoint > r.end -> lo = mid + 1
                codePoint < r.start -> hi = mid - 1
                else -> return true
            }
        }
        return false
    }
}

/**
 * 跨分片安全的 UTF-8 流式字节解码器。
 *
 * 当底层 PTY 输出按固定字节缓冲切分多字节 UTF-8 字符（如 3 字节中文/框线或 4 字节 Emoji）时，
 * 保留尾部尚未完整的字节序列，等待下一个分片到来后再拼接解码，避免按块 `String(bytes)` 产生乱码或缺字。
 */
class Utf8StreamDecoder {
    private val decoder: CharsetDecoder = StandardCharsets.UTF_8.newDecoder()
        .onMalformedInput(CodingErrorAction.REPLACE)
        .onUnmappableCharacter(CodingErrorAction.REPLACE)

    /** 上一次分片末尾尚未凑齐完整 UTF-8 字符的残余字节（最多 3 字节）。 */
    private var pending = ByteArray(0)

    /** 解码一个 UTF-8 字节分片，不完整的尾部多字节序列会暂存到下一次调用。 */
    fun decode(bytes: ByteArray, offset: Int = 0, length: Int = bytes.size - offset): String {
        if (length <= 0) return ""
        val combined = if (pending.isEmpty()) {
            ByteBuffer.wrap(bytes, offset, length)
        } else {
            val merged = ByteArray(pending.size + length)
            System.arraycopy(pending, 0, merged, 0, pending.size)
            System.arraycopy(bytes, offset, merged, pending.size, length)
            pending = ByteArray(0)
            ByteBuffer.wrap(merged)
        }

        val out = CharBuffer.allocate(combined.remaining() + 2)
        val result = StringBuilder(combined.remaining())
        while (combined.hasRemaining()) {
            out.clear()
            val cr = decoder.decode(combined, out, false)
            out.flip()
            if (out.hasRemaining()) result.append(out)
            if (cr.isUnderflow) {
                break
            }
            if (cr.isOverflow) {
                continue
            }
            // REPLACE 模式下不会返回 malformed/unmappable，但仍防御性跳出避免死循环
            break
        }

        if (combined.hasRemaining()) {
            val rem = ByteArray(combined.remaining())
            combined.get(rem)
            pending = rem
        }
        return result.toString()
    }

    /** 在流彻底结束时冲刷残余不完整字节（若存在则输出替换字符）并重置状态。 */
    fun finish(): String {
        if (pending.isEmpty()) {
            decoder.reset()
            return ""
        }
        val buf = ByteBuffer.wrap(pending)
        pending = ByteArray(0)
        val out = CharBuffer.allocate(8)
        val result = StringBuilder()
        decoder.decode(buf, out, true)
        decoder.flush(out)
        out.flip()
        if (out.hasRemaining()) result.append(out)
        decoder.reset()
        return result.toString()
    }

    /** 重置解码器状态，丢弃残余字节。 */
    fun reset() {
        pending = ByteArray(0)
        decoder.reset()
    }
}
