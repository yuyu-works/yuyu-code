package com.anzhiyu.yuyucode.android.system

import com.anzhiyu.yuyucode.kit.instance.InstanceStorageLayout
import com.anzhiyu.yuyucode.kit.instance.ServerInstance
import java.io.File
import javax.xml.parsers.DocumentBuilderFactory
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.w3c.dom.Element

class CredentialBackupTest {
    private val main = File("src/main")
    private val parser = DocumentBuilderFactory.newInstance().newDocumentBuilder()
    private val app = parser.parse(File(main, "AndroidManifest.xml")).getElementsByTagName("application").item(0)

    /** One set of the app's backup rules, read as Android reads them. */
    private inner class Rules(attribute: String, section: String) {
        private val rules: Element

        init {
            val reference = app.attributes.getNamedItem("android:$attribute")?.nodeValue.orEmpty()
            assertTrue(reference.startsWith("@xml/"), "Missing $attribute")
            val document = parser.parse(File(main, "res/${reference.removePrefix("@")}.xml"))
            rules = document.getElementsByTagName(section).item(0) as Element
        }

        /** Without an include everything goes along, and with one only what is included. An exclude wins. */
        fun takes(domain: String, file: String): Boolean {
            val takesAll = rules.getElementsByTagName("include").length == 0
            return (takesAll || paths("include", domain).any { it.covers(file) }) &&
                paths("exclude", domain).none { it.covers(file) }
        }

        private fun paths(tag: String, domain: String): List<String> {
            val nodes = rules.getElementsByTagName(tag)
            return (0 until nodes.length).map { nodes.item(it) as Element }
                .filter { it.getAttribute("domain") == domain }
                .map { it.getAttribute("path") }
        }

        private fun String.covers(file: String) = this == "." || file == this || file.startsWith("$this/")
    }

    private val transfer = Rules("dataExtractionRules", "device-transfer")
    private val sets = listOf(
        transfer,
        Rules("dataExtractionRules", "cloud-backup"),
        Rules("fullBackupContent", "full-backup-content"),
    )

    /** The official service's and a company server's, in the folders Android gives the app. */
    private val layouts = listOf(
        ServerInstance.OFFICIAL_KEY,
        ServerInstance.deriveCompanyKey("https://yuyu.corp.example", "inst-1"),
    ).map { key -> InstanceStorageLayout.forInstance(File("files"), File("cache"), File("no_backup"), key) }

    @Test
    fun keepsEveryVaultOnThisPhone() {
        val vaults = layouts.flatMap { listOf(it.secureVaultName, it.teamVaultName) }
        assertEquals(AndroidSecureStore.VAULT_NAME, vaults.first())
        assertEquals(4, vaults.toSet().size)
        assertEquals(emptyList<String>(), vaults.filter { vault -> sets.any { it.takes("sharedpref", "$vault.xml") } })
        assertEquals("false", app.attributes.getNamedItem("android:allowBackup").nodeValue)
    }

    @Test
    fun keepsWhatWasReadOfTeamsOnThisPhone() {
        val files = layouts.map { File(it.teamsDir, "account/team/state").path }
        assertEquals("no_backup/teams/account/team/state", files.first())
        assertEquals(emptyList<String>(), files.filter { file -> sets.any { it.takes("root", file) } })
    }

    @Test
    fun takesEverySettingsFileToANewPhone() {
        val opened = Regex("""getSharedPreferences\(\s*([^,]+?)\s*,""")
        val official = layouts.first()
        val company = layouts.last()
        val sources = File(main, "kotlin").walkTopDown().filter { it.extension == "kt" }.map { it.readText() }
        val settings = sources.flatMapTo(sortedSetOf<String>()) { source ->
            opened.findAll(source).map { match ->
                val name = match.groupValues[1]
                when {
                    name == "vaultName" -> AndroidSecureStore.VAULT_NAME
                    name == "AppLockController.PREFS_NAME" -> AppLockController.PREFS_NAME
                    name.endsWith(".layout.prefsName") -> official.prefsName
                    name.startsWith('"') && name.endsWith('"') -> name.removeSurrounding("\"")
                    else -> Regex("""\bval ${Regex.escape(name)}\s*=\s*"([\w-]+)"""")
                        .find(source)?.groupValues?.get(1) ?: error("Unresolved preferences name: $name")
                }
            }
        }
        // Vaults are checked separately. The installation's internal intent key also stays here.
        assertTrue(settings.remove(AndroidSecureStore.VAULT_NAME))
        val intentKeyStore = "kettu_internal_intent_auth"
        assertTrue(settings.remove(intentKeyStore))
        assertTrue(sets.none { it.takes("sharedpref", "$intentKeyStore.xml") })
        // Refusal fingerprints belong only to the device that holds the encrypted grants.
        val relayInvalidations = "yuyu_relay_invalidations_v1"
        assertTrue(settings.remove(relayInvalidations))
        assertTrue(sets.none { it.takes("sharedpref", "$relayInvalidations.xml") })

        // Company names depend on the instance. Android accepts no wildcard, and including the
        // whole sharedpref directory would transfer private vaults too.
        assertTrue(!transfer.takes("sharedpref", "${company.prefsName}.xml"))
        assertTrue(official.prefsName in settings, "Found only $settings")
        assertTrue(YuyuNotificationManager.PREFS_NAME in settings)
        assertTrue(AppLockController.PREFS_NAME in settings)
        assertEquals(emptyList<String>(), settings.filterNot { transfer.takes("sharedpref", "$it.xml") })
        assertTrue(transfer.takes("file", "known_hosts.json"))
    }
}
