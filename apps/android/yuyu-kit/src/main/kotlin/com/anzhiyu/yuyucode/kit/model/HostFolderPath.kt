package com.anzhiyu.yuyucode.kit.model

import com.anzhiyu.yuyucode.kit.remote.DevicePlatform
import java.util.Locale

/** Operating system family of a remote host, used for path syntax and volume shortcuts. */
enum class HostFolderPlatform {
    MACOS,
    WINDOWS,
    LINUX;

    /** Default path separator for this platform. */
    val separator: Char
        get() = if (this == WINDOWS) '\\' else '/'

    companion object {
        private val WINDOWS_DRIVE_PREFIX = Regex("""^[A-Za-z]:""")

        /** Infers the host platform from `HostInfo.system` and an optional observed host path. */
        fun detect(system: String?, samplePath: String? = null): HostFolderPlatform {
            if (system != null) {
                DevicePlatform.hostOS(system)?.let { hostOS ->
                    return when (hostOS) {
                        DevicePlatform.HostOS.MACOS -> MACOS
                        DevicePlatform.HostOS.WINDOWS -> WINDOWS
                        DevicePlatform.HostOS.LINUX -> LINUX
                    }
                }
                val lower = system.lowercase(Locale.ROOT)
                if ("windows" in lower || "win32" in lower) return WINDOWS
                if ("mac" in lower || "darwin" in lower) return MACOS
                if ("linux" in lower) return LINUX
            }
            if (samplePath != null) {
                if ('\\' in samplePath || WINDOWS_DRIVE_PREFIX.containsMatchIn(samplePath)) {
                    return WINDOWS
                }
            }
            return LINUX
        }
    }
}

/** One ready drive root returned by `paths.drives` (for example `C:\`, `D:\`). */
data class HostDrive(
    val root: String,
) {
    /** Display label such as `C:\`. */
    val label: String get() = root
}

/** One breadcrumb segment in the remote host folder path trail. */
data class HostFolderCrumb(
    val name: String,
    val path: String,
    /** True for the virtual Windows "This PC" entry above all drive letters. */
    val isDrivesPlace: Boolean = false,
) {
    val id: String get() = path
}

/** Quick-access location shown at the top of the remote folder browser. */
data class HostFolderShortcut(
    val path: String,
    val kind: Kind,
) {
    sealed class Kind {
        data object Home : Kind()
        data object Volumes : Kind()
        data object Root : Kind()
        data object Drives : Kind()
        data class Drive(val label: String) : Kind()
    }

    val id: String get() = path
}

/**
 * Cross-platform path helpers for browsing folders, mounted volumes, and Windows drive roots on a
 * remote Kettu host.
 */
object HostFolderPath {
    fun isValidNewFolderName(name: String): Boolean =
        name.any { it != '.' && !it.isWhitespace() } &&
            '/' !in name && '\\' !in name && '\u0000' !in name

    enum class WindowsNameProblem { CHARACTERS, ENDING, RESERVED }

    private val WINDOWS_RESERVED_NAME = Regex(
        """^(?:con|prn|aux|nul|conin\$|conout\$|clock\$|com[1-9\u00b9\u00b2\u00b3]|lpt[1-9\u00b9\u00b2\u00b3]) *(?:\.|$)""",
        RegexOption.IGNORE_CASE,
    )

    /** Why Windows takes no folder called [name], by the desktop's own rules. Null on every other system. */
    fun windowsNameProblem(name: String, platform: HostFolderPlatform): WindowsNameProblem? = when {
        platform != HostFolderPlatform.WINDOWS -> null
        name.any { it in "<>:\"/\\|?*" } -> WindowsNameProblem.CHARACTERS
        name.endsWith('.') || name.endsWith(' ') -> WindowsNameProblem.ENDING
        WINDOWS_RESERVED_NAME.containsMatchIn(name) -> WindowsNameProblem.RESERVED
        else -> null
    }

    /** Virtual location above a Windows host's drive roots, matching desktop's `DRIVES`. */
    const val DRIVES_SENTINEL: String = "drives:"

    private val WINDOWS_DRIVE_PREFIX = Regex("""^[A-Za-z]:""")
    private val WINDOWS_DRIVE_ROOT = Regex("""^[A-Za-z]:[\\/]?""")
    private val UNC_SHARE_ROOT = Regex("""^\\\\[^\\/]+[\\/][^\\/]+[\\/]?""")

    /** Returns whether [path] is the virtual Windows drives overview sentinel. */
    fun isDrivesSentinel(path: String): Boolean = path == DRIVES_SENTINEL

    /** Returns whether [folder] starts with a Windows drive designator such as `C:` or `D:\`. */
    fun isWindowsDrivePath(folder: String): Boolean = WINDOWS_DRIVE_PREFIX.containsMatchIn(folder)

    /** Returns the path separator for [path], falling back to [platform]'s default. */
    fun separator(path: String, platform: HostFolderPlatform? = null): Char {
        if ('\\' in path && '/' !in path) return '\\'
        if (isWindowsDrivePath(path)) return '\\'
        if ('/' in path) return '/'
        return platform?.separator ?: '/'
    }

    /** Home-directory query accepted by `paths.complete` (`~/` on POSIX, `~\` on Windows). */
    fun homeListing(platform: HostFolderPlatform): String =
        if (platform == HostFolderPlatform.WINDOWS) "~\\" else "~/"

    /** Formats [folder] with a trailing separator so `paths.complete` lists its children. */
    fun listing(folder: String, platform: HostFolderPlatform): String {
        val sep = separator(folder, platform)
        if (folder.endsWith(sep) || (platform == HostFolderPlatform.WINDOWS && folder.endsWith('/'))) {
            return folder
        }
        return folder + sep
    }

    /** Joins a child entry [name] onto [folder] using the folder's separator. */
    fun join(folder: String, name: String): String {
        val sep = separator(folder)
        return if (folder.endsWith(sep)) folder + name else folder + sep + name
    }

    /**
     * The root prefix of [folder]: `/`, a Windows drive root (`C:\`), or a UNC share root
     * (`\\server\share\`).
     */
    fun root(folder: String, platform: HostFolderPlatform): String {
        if (platform != HostFolderPlatform.WINDOWS && !isWindowsDrivePath(folder) && !folder.startsWith("\\\\")) {
            return "/"
        }
        WINDOWS_DRIVE_ROOT.find(folder)?.let { match ->
            return "${match.value.take(2)}\\"
        }
        UNC_SHARE_ROOT.find(folder)?.let { match ->
            val matched = match.value
            return if (matched.endsWith('\\') || matched.endsWith('/')) {
                matched.dropLast(1) + "\\"
            } else {
                "$matched\\"
            }
        }
        return "\\"
    }

    /**
     * Breadcrumb trail from the top root down to [folder]. When [supportsDrives] is true on a
     * Windows drive path, the virtual `drives:` place precedes the drive root.
     */
    fun crumbs(
        folder: String,
        platform: HostFolderPlatform,
        supportsDrives: Boolean = false,
    ): List<HostFolderCrumb> {
        val drivesCrumb = HostFolderCrumb(name = "", path = DRIVES_SENTINEL, isDrivesPlace = true)
        if (isDrivesSentinel(folder)) {
            return listOf(drivesCrumb)
        }
        if (folder.startsWith("~")) {
            return listOf(HostFolderCrumb(name = folder, path = folder))
        }

        val rootPath = root(folder, platform)
        val isWin = platform == HostFolderPlatform.WINDOWS || isWindowsDrivePath(folder) || folder.startsWith("\\\\")
        val remainder = folder.drop(minOf(rootPath.length, folder.length))
        val parts = (if (isWin) remainder.split('\\', '/') else remainder.split('/')).filter { it.isNotEmpty() }

        val list = ArrayList<HostFolderCrumb>(parts.size + 2)
        if (supportsDrives && isWin && isWindowsDrivePath(folder)) {
            list.add(drivesCrumb)
        }
        list.add(HostFolderCrumb(name = rootPath, path = rootPath))

        var current = rootPath
        for (part in parts) {
            current = join(current, part)
            list.add(HostFolderCrumb(name = part, path = current))
        }
        return list
    }

    /**
     * The folder immediately above [folder], `drives:` above a Windows drive root when
     * [supportsDrives] is true, or `null` at the top of the hierarchy.
     */
    fun parent(
        folder: String,
        platform: HostFolderPlatform,
        supportsDrives: Boolean = false,
    ): String? {
        val trail = crumbs(folder, platform, supportsDrives)
        return if (trail.size > 1) trail[trail.size - 2].path else null
    }

    /**
     * Quick-access locations for jumping directly to the home folder, external volumes, root,
     * or Windows drives without stepping through intermediate parent folders.
     */
    fun shortcuts(
        platform: HostFolderPlatform,
        homePath: String?,
        currentFolder: String,
        drives: List<String>?,
        supportsDrives: Boolean,
    ): List<HostFolderShortcut> {
        val homeTarget = homePath ?: homeListing(platform)
        val out = ArrayList<HostFolderShortcut>()
        out.add(HostFolderShortcut(path = homeTarget, kind = HostFolderShortcut.Kind.Home))

        when (platform) {
            HostFolderPlatform.MACOS -> {
                out.add(HostFolderShortcut(path = "/Volumes", kind = HostFolderShortcut.Kind.Volumes))
                out.add(HostFolderShortcut(path = "/", kind = HostFolderShortcut.Kind.Root))
            }
            HostFolderPlatform.LINUX -> {
                out.add(HostFolderShortcut(path = "/", kind = HostFolderShortcut.Kind.Root))
            }
            HostFolderPlatform.WINDOWS -> {
                if (supportsDrives) {
                    out.add(HostFolderShortcut(path = DRIVES_SENTINEL, kind = HostFolderShortcut.Kind.Drives))
                    drives.orEmpty().forEach { drive ->
                        out.add(HostFolderShortcut(path = drive, kind = HostFolderShortcut.Kind.Drive(drive)))
                    }
                } else {
                    val sample = if (isWindowsDrivePath(currentFolder)) currentFolder else (homePath ?: "")
                    if (isWindowsDrivePath(sample)) {
                        val driveRoot = root(sample, HostFolderPlatform.WINDOWS)
                        out.add(HostFolderShortcut(path = driveRoot, kind = HostFolderShortcut.Kind.Drive(driveRoot)))
                    }
                }
            }
        }
        return out
    }

    /** Returns whether [path] is inside a macOS mounted volume directory (`/Volumes` or `/Volumes/...`). */
    fun isMountedVolumePath(path: String, platform: HostFolderPlatform): Boolean {
        if (platform != HostFolderPlatform.MACOS) return false
        val trimmed = if (path.length > 1 && path.endsWith('/')) path.dropLast(1) else path
        return trimmed == "/Volumes" || trimmed.startsWith("/Volumes/")
    }

    /**
     * Returns `true` when `paths.complete` indicates a folder that does not exist or cannot be
     * read by the host (for example an unmounted or permission-blocked volume).
     */
    fun isUnreadable(completion: PathCompletion): Boolean =
        completion.exact == null && completion.entries.isEmpty()

    /** Normalizes trailing separators for equality comparison between displayed paths and shortcuts. */
    fun normalizedForComparison(path: String, platform: HostFolderPlatform): String {
        if (isDrivesSentinel(path)) return path
        if (path.startsWith("~")) return "~"
        val rootPath = root(path, platform)
        if (path == rootPath) {
            return if (platform == HostFolderPlatform.WINDOWS) rootPath.uppercase(Locale.ROOT) else rootPath
        }
        val sep = separator(path, platform)
        var trimmed = path
        while (trimmed.length > rootPath.length && trimmed.endsWith(sep)) {
            trimmed = trimmed.dropLast(1)
        }
        return if (platform == HostFolderPlatform.WINDOWS) trimmed.lowercase(Locale.ROOT) else trimmed
    }
}
