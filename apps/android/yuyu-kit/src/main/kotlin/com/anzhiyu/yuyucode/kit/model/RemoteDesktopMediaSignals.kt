package com.anzhiyu.yuyucode.kit.model

import java.net.InetAddress

private val foundation = Regex("(?:a=)?candidate:[a-z0-9+/]+", RegexOption.IGNORE_CASE)
private val mdns = Regex("[a-zA-Z0-9-]+[.]local", RegexOption.IGNORE_CASE)
private val numeric = Regex("[0-9]+")
private val ipv6 = Regex("[a-fA-F0-9:.]+")
private val spaces = Regex(" +")
private val mediaSection = Regex("m=video ([0-9]+) UDP/TLS/RTP/SAVPF 96")
private val timing = Regex("t=[0-9]+ [0-9]+")
private val invalidEnd = Regex("\\r(?!\\n)")
private val candidateTypes = setOf("host","srflx","prflx","relay")

private fun numericAddress(value: String): Boolean {
    if (':' in value && ipv6.matches(value)) return runCatching { InetAddress.getByName(value) }.isSuccess
    val parts = value.split('.')
    return parts.size == 4 && parts.all {
        it.length in 1..3 && (it.length == 1 || it[0] != '0') && numeric.matches(it) && it.toInt() <= 255
    }
}

internal fun mediaCandidate(candidate: String, mid: String?): Boolean {
    if (mid != "v" || candidate.length > 512 || candidate.any { it !in ' '..'~' }) return false
    val f = candidate.split(spaces)
    return f.size >= 8 && f.size % 2 == 0 && foundation.matches(f[0]) && f[1] == "1" &&
        (f[2].equals("tcp", true) || f[2].equals("udp", true)) &&
        numeric.matches(f[3]) && f[3].toUIntOrNull() != null &&
        (numericAddress(f[4]) || mdns.matches(f[4])) && numeric.matches(f[5]) &&
        (f[5].toIntOrNull() ?: 0) in 1..65535 && f[6] == "typ" && f[7] in candidateTypes
}

// Both inline and trickled candidates consume the same per-peer allowance.
internal fun mediaSdp(sdp: String): Int? {
    if (sdp.encodeToByteArray().size > 16384 || invalidEnd.containsMatchIn(sdp) || '\u0000' in sdp) return null
    val lines = sdp.lines()
    if (lines.size < 4 || lines[0] != "v=0" || !lines[1].startsWith("o=") ||
        !lines[2].startsWith("s=") || lines.none(timing::matches)) return null
    var media = false
    var mid = false
    var codec = false
    var count = 0
    for (line in lines) {
        if (line.isEmpty()) continue
        if (line.length < 2 || line[0] !in 'a'..'z' || line[1] != '=') return null
        when {
            line.startsWith("m=") -> {
                val port = mediaSection.matchEntire(line)?.groupValues?.get(1)?.toIntOrNull() ?: return null
                if (media || port !in 1..65535) return null
                media = true
            }
            line.startsWith("a=mid:") -> {
                if (mid || !media || line != "a=mid:v") return null
                mid = true
            }
            line.startsWith("a=rtpmap:") -> {
                if (codec || !media || !line.equals("a=rtpmap:96 H264/90000", true)) return null
                codec = true
            }
            line.startsWith("a=candidate:") -> {
                if (!mediaCandidate(line.substring(2),"v") || ++count > 32) return null
            }
        }
    }
    return count.takeIf { media && mid && codec }
}
