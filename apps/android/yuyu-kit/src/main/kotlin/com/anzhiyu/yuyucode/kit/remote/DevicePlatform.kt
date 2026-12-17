package com.anzhiyu.yuyucode.kit.remote

import java.util.Locale

/**
 * Canonical formatting and parsing for device and host `platform` values (`"<OS> <version>"`
 * when a version is known, else `"<OS>"`).
 */
object DevicePlatform {
    /** Maximum UTF-16 length allowed by the remote protocol for client/device platform strings. */
    const val MAX_LENGTH: Int = 64

    /** System logo family derived from a host or device platform string. */
    enum class Family(val rawValue: String) {
        APPLE("apple"),
        WINDOWS("windows"),
        LINUX("linux"),
        ANDROID("android"),
    }

    /** Desktop host OS category for host icon and platform-specific UI decisions. */
    enum class HostOS(val rawValue: String, val displayName: String) {
        MACOS("macOS", "macOS"),
        LINUX("linux", "Linux"),
        WINDOWS("windows", "Windows"),
    }

    private val osNames: Map<String, String> = mapOf(
        "ios" to "iOS",
        "ipados" to "iPadOS",
        "android" to "Android",
        "harmonyos" to "HarmonyOS",
        "darwin" to "macOS",
        "macos" to "macOS",
        "win32" to "Windows",
        "windows" to "Windows",
        "linux" to "Linux",
        "chromeos" to "ChromeOS",
        "cros" to "ChromeOS",
        "web" to "Web",
    )

    private val legacyExactNames: Map<String, String> = mapOf(
        "iphone" to "iOS",
        "ipad" to "iPadOS",
        "mac" to "macOS",
    )

    private val linuxDistros: Set<String> = setOf(
        "alpine",
        "almalinux",
        "arch",
        "bazzite",
        "cachyos",
        "centos",
        "debian",
        "deepin",
        "elementary",
        "endeavouros",
        "fedora",
        "garuda",
        "gentoo",
        "kali",
        "kubuntu",
        "lubuntu",
        "mageia",
        "manjaro",
        "mint",
        "nixos",
        "nobara",
        "opensuse",
        "pop!_os",
        "raspbian",
        "rhel",
        "rocky",
        "slackware",
        "solus",
        "steamos",
        "suse",
        "ubuntu",
        "void",
        "xubuntu",
        "zorin",
    )

    /**
     * Human-readable OS name for a host or device platform value, keeping any OS version.
     */
    fun name(platform: String): String {
        val trimmed = platform.trim()
        if (trimmed.isEmpty()) return ""

        val (head, rest) = splitFirstWord(trimmed)
        val lowerHead = head.lowercase(Locale.ROOT)

        if (lowerHead == "iphone" && rest.isNotEmpty()) {
            val (second, tail) = splitFirstWord(rest)
            if (second.lowercase(Locale.ROOT) == "os") {
                return if (tail.isEmpty()) "iOS" else "iOS $tail"
            }
        }

        osNames[lowerHead]?.let { named ->
            return if (rest.isEmpty()) named else "$named $rest"
        }
        if (rest.isEmpty()) {
            legacyExactNames[lowerHead]?.let { return it }
        }
        return trimmed
    }

    /** The logo family a host or device platform names, or null when none applies. */
    fun family(platform: String): Family? {
        val canonical = name(platform)
        if (canonical.isEmpty()) return null

        val lower = canonical.lowercase(Locale.ROOT)
        val head = splitFirstWord(lower).first
        if (head == "ios" || head == "ipados" || head == "macos" || lower.startsWith("mac os")) {
            return Family.APPLE
        }
        if (head == "windows") return Family.WINDOWS
        if (head == "android") return Family.ANDROID
        if (head == "linux" ||
            containsAsciiWord("linux", lower) ||
            lower.startsWith("red hat") ||
            head in linuxDistros
        ) {
            return Family.LINUX
        }
        return null
    }

    /**
     * Desktop host OS category for a platform string, excluding mobile operating systems
     * (`iOS`, `iPadOS`, `Android`).
     */
    fun hostOS(platform: String?): HostOS? {
        if (platform.isNullOrBlank()) return null
        return when (family(platform)) {
            Family.APPLE -> {
                val head = splitFirstWord(name(platform).lowercase(Locale.ROOT)).first
                if (head == "ios" || head == "ipados") null else HostOS.MACOS
            }
            Family.LINUX -> HostOS.LINUX
            Family.WINDOWS -> HostOS.WINDOWS
            Family.ANDROID, null -> null
        }
    }

    private fun splitFirstWord(text: String): Pair<String, String> {
        val idx = text.indexOfFirst { it.isWhitespace() }
        if (idx < 0) return text to ""
        return text.substring(0, idx) to text.substring(idx).trim()
    }

    private fun containsAsciiWord(word: String, text: String): Boolean {
        fun isWordChar(c: Char): Boolean =
            (c in '0'..'9') || (c in 'A'..'Z') || (c in 'a'..'z') || c == '_'

        if (word.isEmpty() || text.length < word.length) return false
        var start = text.indexOf(word)
        while (start >= 0) {
            val beforeOk = start == 0 || !isWordChar(text[start - 1])
            val afterIndex = start + word.length
            val afterOk = afterIndex == text.length || !isWordChar(text[afterIndex])
            if (beforeOk && afterOk) return true
            start = text.indexOf(word, start + 1)
        }
        return false
    }
}
