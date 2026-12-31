package com.anzhiyu.yuyucode.android.ui.settings

import org.junit.jupiter.api.Assertions.assertArrayEquals
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertThrows
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir
import java.io.ByteArrayOutputStream
import java.io.File
import java.util.zip.ZipEntry
import java.util.zip.ZipInputStream
import java.util.zip.ZipOutputStream

class DiagnosticExportTest {
    private fun zip(vararg entries: Pair<String, String>): ByteArray {
        val bytes = ByteArrayOutputStream()
        ZipOutputStream(bytes).use { out ->
            for ((name, text) in entries) {
                out.putNextEntry(ZipEntry(name))
                out.write(text.toByteArray())
                out.closeEntry()
            }
        }
        return bytes.toByteArray()
    }

    private fun unpack(bytes: ByteArray) = ZipInputStream(bytes.inputStream()).use { input ->
        buildMap {
            while (true) {
                val entry = input.nextEntry ?: break
                put(entry.name, input.readBytes())
            }
        }
    }

    @Test
    fun `share contains only reviewed bytes with separate archives for computers`(@TempDir root: File) {
        val result = DiagnosticExport(root).use { review ->
            review.addPhone(zip("device.json" to "{}", "android.log" to "excluded", "screenshots/screenshot-1.jpg" to "image"))
            review.addComputer(1, zip("report.json" to "one", "logs/" to "", "logs/main.log" to "excluded"))
            review.addComputer(2, zip("report.json" to "two"))
            val selected = review.files.filterNot { it.name.endsWith(".log") }.toSet()
            val archive = review.export(selected)
            val entries = unpack(archive.readBytes())
            assertEquals(setOf("device.json", "screenshots/screenshot-1.jpg", "computers/computer-1.zip", "computers/computer-2.zip"), entries.keys)
            for (item in selected) {
                val files = if (item.computer == 0) entries else unpack(entries.getValue("computers/computer-${item.computer}.zip"))
                assertArrayEquals(item.file.readBytes(), files[item.name])
                assertFalse("logs/main.log" in files)
            }
            archive
        }
        assertEquals(listOf(result), root.listFiles()!!.toList())
    }

    @Test
    fun `a computer cannot inject a path or supply an unrequested binary`(@TempDir root: File) {
        for (name in listOf("../device.json", "logs/../secret.log", "/absolute.txt", "C:\\note.txt", "screenshot.png", "dumps/process.dmp")) {
            DiagnosticExport(root).use { review ->
                assertThrows(IllegalArgumentException::class.java) {
                    review.addComputer(1, zip("report.json" to "{}", name to "bad"))
                }
            }
        }
        assertEquals(0, root.listFiles()!!.size)
    }

    @Test
    fun `empty selections and oversized archives never create a shareable file`(@TempDir root: File) {
        DiagnosticExport(root, maxBytes = 8).use { review ->
            review.addPhone(zip("device.json" to "{}"))
            assertThrows(IllegalArgumentException::class.java) { review.export(emptySet()) }
            assertThrows(IllegalArgumentException::class.java) {
                review.addComputer(1, zip("report.json" to "x".repeat(1000)))
            }
        }
        assertEquals(0, root.listFiles()!!.size)
    }
}
