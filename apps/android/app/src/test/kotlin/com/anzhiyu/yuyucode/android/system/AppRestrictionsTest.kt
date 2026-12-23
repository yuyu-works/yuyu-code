package com.anzhiyu.yuyucode.android.system

import com.anzhiyu.yuyucode.kit.instance.InstancePolicyEvaluator
import com.anzhiyu.yuyucode.kit.instance.ManagedInstancePolicy
import com.anzhiyu.yuyucode.kit.instance.ServerInstance
import java.io.File
import javax.xml.parsers.DocumentBuilderFactory
import javax.xml.xpath.XPathFactory
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

/** What a management console can set is what `res/xml/app_restrictions.xml` lists, so that must be what the app reads. */
class AppRestrictionsTest {
    private val main = File("src/main")
    private val parser = DocumentBuilderFactory.newInstance().newDocumentBuilder()
    private val settings = parser.parse(File(main, "res/xml/app_restrictions.xml"))
        .getElementsByTagName("restriction")
        .let { nodes -> List(nodes.length) { nodes.item(it).attributes } }

    private fun evaluate(managed: ManagedInstancePolicy?) =
        InstancePolicyEvaluator.evaluate(ServerInstance.official(), "0.10.0", 1_750_000_000_000L, managed)

    @Test
    fun `the manifest offers the settings to management consoles`() {
        val manifest = parser.parse(File(main, "AndroidManifest.xml"))
        val entry = "/manifest/application/meta-data[@*[name()='android:name']='android.content.APP_RESTRICTIONS']"
        val resource = XPathFactory.newInstance().newXPath().evaluate("string($entry/@*[name()='android:resource'])", manifest)
        assertEquals("@xml/app_restrictions", resource)
    }

    @Test
    fun `a console that sends every setting as it stands limits nothing`() {
        val defaults = settings.associate { setting ->
            val value = setting.getNamedItem("android:defaultValue")?.nodeValue
            setting.getNamedItem("android:key").nodeValue to when (setting.getNamedItem("android:restrictionType").nodeValue) {
                "bool" -> value.toBoolean()
                "integer" -> value?.toInt() ?: 0
                else -> value.orEmpty()
            }
        }
        assertEquals(evaluate(null), evaluate(ManagedInstancePolicy.load { defaults }))
    }

    @Test
    fun `the app reads every setting a console offers`() {
        val valid = mapOf<String, Any?>("schemaVersion" to 1, "policyVersion" to 1)
        assertEquals(false, ManagedInstancePolicy.load { valid }?.isUnreadable)
        for (setting in settings) {
            val key = setting.getNamedItem("android:key").nodeValue
            // Only a setting that is read can turn out to be of a kind it never has.
            assertTrue(ManagedInstancePolicy.load { valid + (key to Any()) }?.isUnreadable == true, key)
        }
    }
}
