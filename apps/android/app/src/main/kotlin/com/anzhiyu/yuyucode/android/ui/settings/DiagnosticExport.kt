package com.anzhiyu.yuyucode.android.ui.settings

import java.io.Closeable
import java.io.File
import java.nio.file.Files
import java.util.zip.ZipEntry
import java.util.zip.ZipInputStream
import java.util.zip.ZipOutputStream

/** Private snapshots for preview. Never use a name supplied by a computer as a local path. */
internal class DiagnosticExport(
    private val cache: File,
    private val maxBytes: Long = 128L * 1024 * 1024,
) : Closeable {
    class Item(val computer: Int, val name: String, val file: File) {
        val size = file.length().toInt()
        val image = computer == 0 && name.startsWith("screenshots/")
    }

    private val folder = Files.createTempDirectory(cache.toPath(), "report-review-").toFile()
    private val staged = mutableListOf<Item>()
    private var remaining = maxBytes
    val files: List<Item> get() = staged

    fun addPhone(zip: ByteArray, maskedDescription: String = "") {
        if (maskedDescription.isNotBlank()) {
            val file = File(folder, "description")
            file.writeText(maskedDescription)
            remaining -= file.length()
            require(remaining >= 0)
            staged.add(Item(0, "description.txt", file))
        }
        unpack(0, zip)
    }

    fun addComputer(number: Int, zip: ByteArray) {
        require(number > 0 && zip.size <= 20 * 1024 * 1024)
        unpack(number, zip)
    }

    private fun unpack(computer: Int, zip: ByteArray) {
        val names = mutableSetOf<String>()
        val buffer = ByteArray(DEFAULT_BUFFER_SIZE)
        ZipInputStream(zip.inputStream()).use { input ->
            while (true) {
                val entry = input.nextEntry ?: break
                val name = entry.name
                require(name.length <= 300 && names.size < 2_000 && names.add(name))
                if (entry.isDirectory) {
                    require(name in setOf("logs/", "mcp/", "screenshots/") && input.read() == -1)
                    continue
                }
                require(if (computer == 0) phoneFile.matches(name) else computerFile.matches(name))
                val file = File(folder, staged.size.toString())
                file.outputStream().buffered().use { output ->
                    var size = 0L
                    while (true) {
                        val count = input.read(buffer)
                        if (count < 0) break
                        remaining -= count
                        size += count
                        require(remaining >= 0 && size <= 64L * 1024 * 1024)
                        output.write(buffer, 0, count)
                    }
                }
                staged.add(Item(computer, name, file))
            }
        }
        require((if (computer == 0) "device.json" else "report.json") in names)
    }

    /** Preserve one ZIP per computer, using only the entries the user kept. */
    fun export(selected: Set<Item>): File {
        require(selected.isNotEmpty() && staged.containsAll(selected))
        val target = File.createTempFile("yuyu-report-", ".zip", cache)
        try {
            ZipOutputStream(target.outputStream().buffered()).use { out ->
                for ((number, group) in staged.filter { it in selected }.groupBy { it.computer }) {
                    if (number == 0) {
                        for (item in group) out.add(item.name, item.file)
                    } else {
                        val nested = File(folder, "computer-$number.zip")
                        try {
                            ZipOutputStream(nested.outputStream().buffered()).use { part ->
                                for (item in group) part.add(item.name, item.file)
                            }
                            out.add("computers/${nested.name}", nested)
                        } finally {
                            nested.delete()
                        }
                    }
                }
            }
            return target
        } catch (error: Throwable) {
            target.delete()
            throw error
        }
    }

    private fun ZipOutputStream.add(name: String, file: File) {
        putNextEntry(ZipEntry(name))
        file.inputStream().use { it.copyTo(this) }
        closeEntry()
    }

    override fun close() {
        folder.deleteRecursively()
    }

    private companion object {
        val phoneFile = Regex("""(?:device\.json|android\.log|crash\.txt|screenshots/screenshot-[1-4]\.(?:jpg|png))""")
        // host.report with no extras may supply only its masked diagnostics and logs.
        val computerFile = Regex("""(?:(?:report|settings|agents|host-log|sessions)\.json|(?:logs|mcp)/[a-zA-Z0-9_.~-]+\.log)""")
    }
}
