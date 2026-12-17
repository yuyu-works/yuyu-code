package com.anzhiyu.yuyucode.kit.model

import kotlinx.serialization.KSerializer
import kotlinx.serialization.Serializable
import kotlinx.serialization.descriptors.PrimitiveKind
import kotlinx.serialization.descriptors.PrimitiveSerialDescriptor
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder
import com.anzhiyu.yuyucode.kit.remote.DevicePlatform
import java.util.Locale

/** A system permission computer use needs on macOS, as `computer.status` reports it. */
@Serializable(with = ComputerPermissionSerializer::class)
enum class ComputerPermission(val rawValue: String) {
    GRANTED("granted"),
    DENIED("denied"),
    NOT_DETERMINED("not-determined"),
    UNKNOWN("unknown");

    companion object {
        fun fromRaw(raw: String?): ComputerPermission = when (raw) {
            "granted" -> GRANTED
            "denied" -> DENIED
            "not-determined" -> NOT_DETERMINED
            else -> UNKNOWN
        }
    }
}

private object ComputerPermissionSerializer : KSerializer<ComputerPermission> {
    override val descriptor = PrimitiveSerialDescriptor("ComputerPermission", PrimitiveKind.STRING)
    override fun serialize(encoder: Encoder, value: ComputerPermission) = encoder.encodeString(value.rawValue)
    override fun deserialize(decoder: Decoder): ComputerPermission = ComputerPermission.fromRaw(decoder.decodeString())
}

/** A Linux host's graphical desktop session type, as `computer.status` reports it. */
@Serializable(with = ComputerSessionTypeSerializer::class)
sealed class ComputerSessionType {
    data object X11 : ComputerSessionType()
    data object Wayland : ComputerSessionType()
    data class Other(val value: String) : ComputerSessionType()

    val rawValue: String
        get() = when (this) {
            X11 -> "x11"
            Wayland -> "wayland"
            is Other -> value
        }

    companion object {
        fun fromRaw(raw: String): ComputerSessionType = when (raw) {
            "x11" -> X11
            "wayland" -> Wayland
            else -> Other(raw)
        }
    }
}

private object ComputerSessionTypeSerializer : KSerializer<ComputerSessionType> {
    override val descriptor = PrimitiveSerialDescriptor("ComputerSessionType", PrimitiveKind.STRING)
    override fun serialize(encoder: Encoder, value: ComputerSessionType) = encoder.encodeString(value.rawValue)
    override fun deserialize(decoder: Decoder): ComputerSessionType = ComputerSessionType.fromRaw(decoder.decodeString())
}

/** Read-only computer use runtime status of a host, returned by `computer.status`. */
@Serializable
data class ComputerUseStatus(
    /** Whether the host build carries the Cua Driver. */
    val driver: Boolean,
    /** macOS Accessibility permission state; null on non-macOS hosts. */
    val accessibility: ComputerPermission? = null,
    /** macOS Screen Recording permission state; null on non-macOS hosts. */
    val screenRecording: ComputerPermission? = null,
    /** Linux graphical session type (`x11` or `wayland`); null on non-Linux or headless hosts. */
    val sessionType: ComputerSessionType? = null,
    /** Linux desktop environment name; null when none was detected. */
    val desktop: String? = null,
)

/** Whether a host can report its computer use state to paired devices. */
enum class ComputerUseSupport {
    /** `host.info` has not arrived yet. */
    LOADING,

    /** Host declared `host.info.computerUse == true` (desktop app). */
    SUPPORTED,

    /** Host declared `host.info.computerUse == false` (headless host such as the daemon). */
    UNSUPPORTED,

    /** Host omitted `host.info.computerUse` (older Kettu version before remote computer use state). */
    OLDER;

    companion object {
        fun from(details: HostDetails?): ComputerUseSupport = when (details?.computerUse) {
            null -> if (details == null) LOADING else OLDER
            true -> SUPPORTED
            false -> UNSUPPORTED
        }
    }
}

/** Validation and platform formatting for the global stop-computer-use shortcut accelerator. */
object ComputerUseShortcut {
    private val modifiers: Set<String> = setOf("Control", "Alt", "Shift", "Command", "Super")
    private val namedKeys: Set<String> = setOf(
        "Space", "Tab", "Up", "Down", "Left", "Right",
        "Home", "End", "PageUp", "PageDown", "Insert", "Delete",
    )
    private val punctuationKeys: Set<Char> = ".,;'/\\[]`=-".toSet()
    private val macKeyLabels: Map<String, String> = mapOf(
        "Control" to "⌃",
        "Alt" to "⌥",
        "Shift" to "⇧",
        "Command" to "⌘",
    )
    private val otherKeyLabels: Map<String, String> = mapOf(
        "Control" to "Ctrl",
        "Command" to "Super",
    )

    /**
     * Default stop shortcut for the given host OS: `Control+Alt+Command+.` on macOS and
     * `Control+Alt+Shift+.` elsewhere.
     */
    fun defaultAccelerator(os: DevicePlatform.HostOS?): String =
        if (os == DevicePlatform.HostOS.MACOS) "Control+Alt+Command+." else "Control+Alt+Shift+."

    /**
     * Whether [value] is a valid global stop shortcut accepted by the host; empty means the
     * platform default.
     */
    fun isValid(value: String): Boolean {
        if (value.isEmpty()) return true
        if (value.length > 64) return false
        val parts = value.split('+')
        if (parts.size < 3) return false
        val key = parts.last()
        val mods = parts.dropLast(1)
        val uniqueModifiers = mods.toSet()
        if (uniqueModifiers.size != mods.size) return false
        if (!uniqueModifiers.all { it in modifiers }) return false
        return isValidKey(key)
    }

    /**
     * Individual keycap labels for [shortcut] on the target host OS (falling back to the platform
     * default when empty or invalid).
     */
    fun keys(shortcut: String, os: DevicePlatform.HostOS?): List<String> {
        val effective = if (shortcut.isNotEmpty() && isValid(shortcut)) shortcut else defaultAccelerator(os)
        val labels = if (os == DevicePlatform.HostOS.MACOS) macKeyLabels else otherKeyLabels
        return effective.split('+').map { token -> labels[token] ?: token }
    }

    /** Single-string shortcut display text (`⌃⌥⌘.` on macOS, `Ctrl+Alt+Shift+.` elsewhere). */
    fun displayText(shortcut: String, os: DevicePlatform.HostOS?): String =
        keys(shortcut, os).joinToString(if (os == DevicePlatform.HostOS.MACOS) "" else "+")

    private fun isValidKey(key: String): Boolean {
        if (key in namedKeys) return true
        if (key.length == 1) {
            val ch = key[0]
            if (ch in 'A'..'Z' || ch in '0'..'9' || ch in punctuationKeys) return true
        }
        if (key.startsWith("F")) {
            val num = key.drop(1).toIntOrNull()
            if (num != null && num in 1..24 && key == "F$num") return true
        }
        return false
    }
}

/** Platform-specific permission or desktop capability details to show for a supported host. */
sealed class ComputerUsePlatformDisplay {
    sealed class LinuxDesktop {
        data class X11(val desktop: String?) : LinuxDesktop()
        data class WaylandGNOME(val desktop: String?) : LinuxDesktop()
        data class WaylandKDE(val desktop: String?) : LinuxDesktop()
        data class WaylandOther(val desktop: String?) : LinuxDesktop()
        data object None : LinuxDesktop()
    }

    data class MacOSPermissions(
        val accessibility: ComputerPermission,
        val screenRecording: ComputerPermission,
    ) : ComputerUsePlatformDisplay()

    data object Windows : ComputerUsePlatformDisplay()
    data class Linux(val desktop: LinuxDesktop) : ComputerUsePlatformDisplay()
    data object None : ComputerUsePlatformDisplay()

    companion object {
        /**
         * Resolves which platform permission section to display from the host's known OS and
         * `computer.status` snapshot.
         */
        fun resolve(
            hostOS: DevicePlatform.HostOS?,
            status: ComputerUseStatus?,
        ): ComputerUsePlatformDisplay {
            if (status != null && status.accessibility != null && status.screenRecording != null) {
                return MacOSPermissions(
                    accessibility = status.accessibility,
                    screenRecording = status.screenRecording,
                )
            }
            if (hostOS == DevicePlatform.HostOS.WINDOWS) {
                return Windows
            }
            if (status != null &&
                (hostOS == DevicePlatform.HostOS.LINUX || status.sessionType != null || status.desktop != null)
            ) {
                val desktop = status.desktop?.takeIf { it.isNotEmpty() }
                return when (status.sessionType) {
                    ComputerSessionType.X11 -> Linux(LinuxDesktop.X11(desktop))
                    ComputerSessionType.Wayland -> {
                        val lower = (desktop ?: "").lowercase(Locale.ROOT)
                        when {
                            "kde" in lower -> Linux(LinuxDesktop.WaylandKDE(desktop))
                            "gnome" in lower -> Linux(LinuxDesktop.WaylandGNOME(desktop))
                            else -> Linux(LinuxDesktop.WaylandOther(desktop))
                        }
                    }
                    is ComputerSessionType.Other, null -> Linux(LinuxDesktop.None)
                }
            }
            return None
        }
    }
}
