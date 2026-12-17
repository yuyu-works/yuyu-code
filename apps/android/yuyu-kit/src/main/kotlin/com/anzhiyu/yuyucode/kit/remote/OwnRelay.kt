package com.anzhiyu.yuyucode.kit.remote

import com.anzhiyu.yuyucode.kit.yuyu.YuyuBrand
import java.net.URLDecoder

/**
 * 自建中继（Own Relay）链接解析与地址校验工具（对照 iOS `Remote/OwnRelay.swift` 与主机端 `own-relay.ts`）。
 * 自建中继通过 `#key=<accessKey>&pin=<spkiPin>` 形式分享配置；客户端只做解析校验，并把 key 经加密通道转交主机。
 */
object OwnRelay {
    /** 自建中继分享链接解析结果。 */
    data class Link(
        val url: String,
        val key: String? = null,
        val pin: String? = null,
    )

    /** 地址不能作为自建中继的原因。 */
    enum class AddressProblem(val rawValue: String) {
        /** 不是合法的 http/https 源地址。 */
        ADDRESS("address"),

        /** 属于 Kettu 官方域名（应使用官方中继选项）。 */
        KETTU("kettu"),

        /** 非本机回环地址使用明文 http，会明文暴露 access key。 */
        HTTP("http"),
    }

    private val kettuDomains = YuyuBrand.SERVICE_DOMAINS + listOf("kettu.sh", "kettu.page")

    /** 校验是否为合法自建中继访问密钥（16~512 字节可见非空白 ASCII）。 */
    fun isAccessKey(value: String): Boolean {
        val bytes = value.toByteArray(Charsets.UTF_8)
        if (bytes.size !in 16..512) return false
        return bytes.all { (it.toInt() and 0xff) in 0x21..0x7e }
    }

    /**
     * 解析自建中继输出的分享链接（`https://<relay>#key=<key>&pin=<pin>`）或纯地址。
     * 不符合规范返回 null。
     */
    fun parse(text: String): Link? {
        val trimmed = text.trim()
        val hashIndex = trimmed.indexOf('#')
        val address = if (hashIndex >= 0) trimmed.substring(0, hashIndex) else trimmed
        val parsed = Relay.parseHttpOrigin(address) ?: return null
        if (parsed.query != null) return null
        if (parsed.path.isNotEmpty() && parsed.path != "/") return null
        val url = Relay.origin(address) ?: return null
        if (hashIndex < 0) return Link(url = url)

        val fragment = trimmed.substring(hashIndex + 1)
        var key: String? = null
        var pin: String? = null
        if (fragment.isNotEmpty()) {
            for (pair in fragment.split('&')) {
                if (pair.isEmpty()) continue
                val eq = pair.indexOf('=')
                val rawName = if (eq >= 0) pair.substring(0, eq) else pair
                val rawValue = if (eq >= 0) pair.substring(eq + 1) else ""
                val name = urlDecode(rawName) ?: return null
                val value = urlDecode(rawValue) ?: return null
                if (name == "key" && key == null) key = value
                if (name == "pin" && pin == null) pin = value
            }
        }
        if (key != null && !isAccessKey(key)) return null
        if (pin != null && !HostRelay.isPin(pin)) return null
        return Link(url = url, key = key, pin = pin)
    }

    /** 校验源地址作为自建中继是否存在问题，无问题返回 null。 */
    fun problem(url: String): AddressProblem? {
        val origin = Relay.origin(url)
        if (origin == null || origin != url) return AddressProblem.ADDRESS
        val host = Relay.parseHttpOrigin(origin)?.host ?: return AddressProblem.ADDRESS
        val name = host.removeSuffix(".")
        if (kettuDomains.any { name == it || name.endsWith(".$it") }) {
            return AddressProblem.KETTU
        }
        if (origin.startsWith("http:") && !isLoopback(host)) {
            return AddressProblem.HTTP
        }
        return null
    }

    /** 判断主机名是否为本机回环地址（仅本机回环允许明文 http）。 */
    fun isLoopback(host: String): Boolean {
        val name = host.trim('[', ']')
        if (name == "localhost" || name.endsWith(".localhost") || name == "::1") return true
        val parts = name.split('.')
        return parts.size == 4 && parts[0] == "127" && parts.all {
            val n = it.toIntOrNull()
            n != null && n in 0..255 && it == n.toString()
        }
    }

    /** 生成用于界面展示的自建中继简称（host 或 host:port）。 */
    fun name(origin: String): String {
        val parsed = Relay.parseHttpOrigin(origin) ?: return origin
        val host = parsed.host
        return parsed.nonDefaultPort?.let { "$host:$it" } ?: host
    }

    private fun urlDecode(value: String): String? = try {
        URLDecoder.decode(value, Charsets.UTF_8.name())
    } catch (_: Exception) {
        null
    }
}
