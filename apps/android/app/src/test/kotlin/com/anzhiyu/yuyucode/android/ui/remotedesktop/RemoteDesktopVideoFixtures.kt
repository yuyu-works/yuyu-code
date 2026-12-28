package com.anzhiyu.yuyucode.android.ui.remotedesktop

internal fun buildValidAvcC(): ByteArray {
    val sps = byteArrayOf(0x67, 0x42, 0x00, 0x1E)
    val pps = byteArrayOf(0x68, 0xCE.toByte(), 0x38, 0x80.toByte())
    val out = ArrayList<Byte>()
    out.add(1) // configurationVersion
    out.add(sps[1])
    out.add(sps[2])
    out.add(sps[3])
    out.add(0xFF.toByte()) // nalLengthSize = 4
    out.add(0xE1.toByte()) // 1 SPS
    out.add(0)
    out.add(sps.size.toByte())
    sps.forEach { out.add(it) }
    out.add(1) // 1 PPS
    out.add(0)
    out.add(pps.size.toByte())
    pps.forEach { out.add(it) }
    return out.toByteArray()
}

/** Builds a valid 4-byte length-prefixed AVCC access unit whose Annex-B size equals [totalBytes]. */
internal fun buildAvccAccessUnit(totalBytes: Int, nalHeader: Byte = 0x65): ByteArray {
    require(totalBytes >= 5)
    val nalLen = totalBytes - 4
    val out = ByteArray(totalBytes)
    out[0] = ((nalLen ushr 24) and 0xFF).toByte()
    out[1] = ((nalLen ushr 16) and 0xFF).toByte()
    out[2] = ((nalLen ushr 8) and 0xFF).toByte()
    out[3] = (nalLen and 0xFF).toByte()
    out[4] = nalHeader
    return out
}
