package com.anzhiyu.yuyucode.kit.model

import java.io.ByteArrayOutputStream

// ============================================================================
// 移动设备投屏 H.264 / HEVC 视频格式解析与 Annex-B 转换（对照 iOS MobileDeviceVideo.swift）
// ============================================================================

/** 主机端设备视频流支持的编解码器类型。 */
enum class MobileDeviceCodec(val mimeType: String) {
    H264("video/avc"),
    HEVC("video/hevc");

    companion object {
        /** 从 WebCodecs 编解码器字符串解析，例如 `avc1.640033` 或 `hvc1.1.6.L153.B0`。 */
        fun fromWebCodecs(codec: String?): MobileDeviceCodec? {
            if (codec.isNullOrBlank()) return null
            val prefix = codec.substringBefore('.').lowercase()
            return when (prefix) {
                "avc1", "avc3" -> H264
                "hvc1", "hev1" -> HEVC
                else -> null
            }
        }
    }
}

/**
 * 设备视频流的解码器配置（解析 ISO/IEC 14496-15 的 `avcC` / `hvcC` 记录），
 * 并提供 Android `MediaCodec` 所需的 Annex-B CSD（`csd-0` / `csd-1`）缓冲与 access unit 转换。
 */
data class MobileDeviceVideoFormat(
    val codec: MobileDeviceCodec,
    /** H.264 为 SPS + PPS；HEVC 为 VPS + SPS + PPS（均不含起始码）。 */
    val parameterSets: List<ByteArray>,
    /** H.264 专用：独立的 SPS 列表（供 `MediaFormat` `csd-0`）。 */
    val spsList: List<ByteArray>,
    /** H.264 专用：独立的 PPS 列表（供 `MediaFormat` `csd-1`）。 */
    val ppsList: List<ByteArray>,
    /** 每个 NAL 单元前的大端长度前缀字节数（1、2 或 4）。 */
    val lengthSize: Int,
) {
    /** 生成给 Android `MediaFormat` 配置的 `csd-0`（必选）与 `csd-1`（H.264 可选独立 PPS）。 */
    fun toCsdBuffers(): Pair<ByteArray, ByteArray?> = when (codec) {
        MobileDeviceCodec.H264 -> {
            val csd0 = wrapAnnexB(spsList)
            val csd1 = wrapAnnexB(ppsList)
            csd0 to csd1
        }
        MobileDeviceCodec.HEVC -> {
            // Android HEVC MediaCodec 规范要求将 VPS/SPS/PPS 按序带起始码放入 csd-0
            wrapAnnexB(parameterSets) to null
        }
    }

    /**
     * 将主机发来的 length-prefixed（AVCC/HVCC）单帧 access unit 校验并转换为
     * Android `MediaCodec` 可直接解码的 Annex-B（`00 00 00 01` 起始码）码流；
     * 若输入帧字节长度不匹配或为空则返回 null。
     */
    fun accessUnitToAnnexB(accessUnit: ByteArray): ByteArray? {
        if (accessUnit.isEmpty()) return null
        // 先严格校验所有 NAL 长度恰好铺满整帧，避免半包/损坏包送入硬件解码器
        var offset = 0
        var nalCount = 0
        while (offset < accessUnit.size) {
            if (offset + lengthSize > accessUnit.size) return null
            val nalLen = readBigEndianInt(accessUnit, offset, lengthSize)
            if (nalLen <= 0) return null
            offset += lengthSize + nalLen
            if (offset > accessUnit.size) return null
            nalCount++
        }
        if (nalCount == 0) return null

        val out = ByteArrayOutputStream(accessUnit.size + nalCount * 4)
        var cursor = 0
        while (cursor < accessUnit.size) {
            val nalLen = readBigEndianInt(accessUnit, cursor, lengthSize)
            cursor += lengthSize
            out.write(ANNEX_B_START_CODE)
            out.write(accessUnit, cursor, nalLen)
            cursor += nalLen
        }
        return out.toByteArray()
    }

    override fun equals(other: Any?): Boolean {
        if (this === other) return true
        if (other !is MobileDeviceVideoFormat) return false
        if (codec != other.codec || lengthSize != other.lengthSize) return false
        if (parameterSets.size != other.parameterSets.size) return false
        return parameterSets.indices.all { parameterSets[it].contentEquals(other.parameterSets[it]) }
    }

    override fun hashCode(): Int {
        var r = codec.hashCode()
        r = 31 * r + lengthSize
        for (set in parameterSets) {
            r = 31 * r + set.contentHashCode()
        }
        return r
    }

    companion object {
        private val ANNEX_B_START_CODE = byteArrayOf(0x00, 0x00, 0x00, 0x01)

        /** 快速判断数据头是否为 JPEG 或 PNG 静图帧，避免误当作视频压缩单元喂给解码器。 */
        fun isStillImageFrame(bytes: ByteArray): Boolean {
            if (bytes.size >= 3 &&
                (bytes[0].toInt() and 0xff) == 0xff &&
                (bytes[1].toInt() and 0xff) == 0xd8 &&
                (bytes[2].toInt() and 0xff) == 0xff
            ) {
                return true
            }
            if (bytes.size >= 8 &&
                (bytes[0].toInt() and 0xff) == 0x89 &&
                bytes[1] == 0x50.toByte() &&
                bytes[2] == 0x4e.toByte() &&
                bytes[3] == 0x47.toByte() &&
                bytes[4] == 0x0d.toByte() &&
                bytes[5] == 0x0a.toByte() &&
                bytes[6] == 0x1a.toByte() &&
                bytes[7] == 0x0a.toByte()
            ) {
                return true
            }
            return false
        }

        /** 解析主机下发的 `DESCRIPTION` 帧（`avcC` 或 `hvcC`）；格式非法返回 null。 */
        fun parse(record: ByteArray, codecHint: MobileDeviceCodec? = null): MobileDeviceVideoFormat? = when (codecHint) {
            MobileDeviceCodec.H264 -> parseAvcC(record)
            MobileDeviceCodec.HEVC -> parseHvcC(record)
            null -> parseAvcC(record) ?: parseHvcC(record)
        }

        private fun wrapAnnexB(units: List<ByteArray>): ByteArray {
            val out = ByteArrayOutputStream()
            for (u in units) {
                out.write(ANNEX_B_START_CODE)
                out.write(u)
            }
            return out.toByteArray()
        }

        private fun readBigEndianInt(bytes: ByteArray, offset: Int, length: Int): Int {
            var value = 0
            for (i in 0 until length) {
                value = (value shl 8) or (bytes[offset + i].toInt() and 0xff)
            }
            return value
        }

        /** 解析 ISO/IEC 14496-15 AVCDecoderConfigurationRecord。 */
        private fun parseAvcC(bytes: ByteArray): MobileDeviceVideoFormat? {
            if (bytes.size < 7 || (bytes[0].toInt() and 0xff) != 1) return null
            val lengthSize = (bytes[4].toInt() and 0x03) + 1
            if (lengthSize == 3) return null
            val reader = ByteReader(bytes, 5)
            val spsCount = (reader.readByte() ?: return null) and 0x1f
            val sps = reader.readUnits(spsCount) ?: return null
            val ppsCount = reader.readByte() ?: return null
            val pps = reader.readUnits(ppsCount) ?: return null
            if (sps.isEmpty() || pps.isEmpty()) return null
            if (!sps.all { (it[0].toInt() and 0x1f) == 7 }) return null
            if (!pps.all { (it[0].toInt() and 0x1f) == 8 }) return null
            return MobileDeviceVideoFormat(
                codec = MobileDeviceCodec.H264,
                parameterSets = sps + pps,
                spsList = sps,
                ppsList = pps,
                lengthSize = lengthSize,
            )
        }

        /** 解析 ISO/IEC 14496-15 HEVCDecoderConfigurationRecord（保留 VPS/SPS/PPS 集合）。 */
        private fun parseHvcC(bytes: ByteArray): MobileDeviceVideoFormat? {
            if (bytes.size < 23 || (bytes[0].toInt() and 0xff) != 1) return null
            val lengthSize = (bytes[21].toInt() and 0x03) + 1
            if (lengthSize == 3) return null
            val reader = ByteReader(bytes, 22)
            val numArrays = reader.readByte() ?: return null
            val sets = ArrayList<ByteArray>()
            val types = HashSet<Int>()
            for (i in 0 until numArrays) {
                val nalType = (reader.readByte() ?: return null) and 0x3f
                val count = reader.readUInt16() ?: return null
                val units = reader.readUnits(count) ?: return null
                if (!units.all { ((it[0].toInt() ushr 1) and 0x3f) == nalType }) return null
                if (nalType in 32..34) {
                    types.add(nalType)
                    sets.addAll(units)
                }
            }
            if (types != setOf(32, 33, 34)) return null
            return MobileDeviceVideoFormat(
                codec = MobileDeviceCodec.HEVC,
                parameterSets = sets,
                spsList = emptyList(),
                ppsList = emptyList(),
                lengthSize = lengthSize,
            )
        }

        private class ByteReader(private val bytes: ByteArray, private var offset: Int) {
            fun readByte(): Int? {
                if (offset >= bytes.size) return null
                return bytes[offset++].toInt() and 0xff
            }

            fun readUInt16(): Int? {
                val hi = readByte() ?: return null
                val lo = readByte() ?: return null
                return (hi shl 8) or lo
            }

            fun readUnits(count: Int): List<ByteArray>? {
                val out = ArrayList<ByteArray>(count)
                for (i in 0 until count) {
                    val len = readUInt16() ?: return null
                    if (len <= 0 || offset + len > bytes.size) return null
                    out.add(bytes.copyOfRange(offset, offset + len))
                    offset += len
                }
                return out
            }
        }
    }
}
