package com.anzhiyu.yuyucode.android.system

import java.io.File
import javax.xml.parsers.DocumentBuilderFactory
import javax.xml.xpath.XPathFactory
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class CredentialBackupTest {
    private val main = File("src/main")
    private val parser = DocumentBuilderFactory.newInstance().newDocumentBuilder()
    private val app = parser.parse(File(main, "AndroidManifest.xml")).getElementsByTagName("application").item(0)
    private val vault = "${AndroidSecureStore.VAULT_NAME}.xml"

    private fun checkExclusion(attribute: String, section: String) {
        val reference = app.attributes.getNamedItem("android:$attribute")?.nodeValue.orEmpty()
        assertTrue(reference.startsWith("@xml/"), "Missing $attribute")
        val rules = parser.parse(File(main, "res/${reference.removePrefix("@")}.xml"))
        val exclusion = "/$section/exclude[@domain='sharedpref' and @path='$vault']"
        assertEquals("true", XPathFactory.newInstance().newXPath().evaluate("boolean($exclusion)", rules), section)
    }

    @Test
    fun excludesVaultFromCloudAndTransfer() {
        assertEquals("false", app.attributes.getNamedItem("android:allowBackup").nodeValue)
        checkExclusion("dataExtractionRules", "data-extraction-rules/cloud-backup")
        checkExclusion("dataExtractionRules", "data-extraction-rules/device-transfer")
    }

    @Test
    fun excludesVaultFromLegacyBackups() {
        checkExclusion("fullBackupContent", "full-backup-content")
    }
}
