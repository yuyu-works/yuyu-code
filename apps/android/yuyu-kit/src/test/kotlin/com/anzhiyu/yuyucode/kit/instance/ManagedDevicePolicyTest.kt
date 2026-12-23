package com.anzhiyu.yuyucode.kit.instance

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir
import java.io.File

/**
 * The settings a company's device management sends follow the same rules on every client:
 * `parseManagedDevicePolicy` in the desktop's `src/shared/instances/protocol.ts` is the reference.
 */
class ManagedDevicePolicyTest {
    private val now = 1_750_000_000_000L
    private val origin = "https://yuyu.corp.example"
    private val id = "00000000-0000-4000-8000-000000000001"
    private val company = company(origin, id)

    @Test
    fun `a device without settings is not managed`() {
        assertNull(ManagedInstancePolicy.load { null })
        assertNull(ManagedInstancePolicy.load { emptyMap() })
        assertTrue(evaluate(ServerInstance.official(), null).canOperate)
    }

    @Test
    fun `settings that cannot be read lock both services`() {
        assertLocked("read error", ManagedInstancePolicy.load { throw IllegalStateException("system server is gone") })
    }

    @Test
    fun `settings that are incomplete, malformed or not understood lock both services`() {
        val valid = mapOf<String, Any?>("schemaVersion" to 1, "policyVersion" to 1)
        val broken = listOf(
            mapOf("lockedInstanceOrigin" to origin),
            mapOf("schemaVersion" to 1),
            mapOf("policyVersion" to 1),
            mapOf("restrictions_pending" to true),
            valid + ("schemaVersion" to 2),
            valid + ("schemaVersion" to "1"),
            valid + ("policyVersion" to 0),
            valid + ("policyVersion" to "1"),
            valid + ("policyVersion" to 1.5),
            valid + ("lockedInstanceOrigin" to "http://yuyu.corp.example"),
            valid + ("lockedInstanceOrigin" to "$origin/team"),
            valid + ("lockedInstanceOrigin" to 1),
            valid + ("lockedInstanceId" to "corp-1"),
            valid + ("lockedInstanceId" to true),
            valid + ("lockedCertificateSha256" to "ab12"),
            valid + ("disallowPersonalSpace" to "true"),
            valid + ("allowPublicEgress" to "false"),
            valid + ("allowPublicUpdates" to 0),
            valid + ("allowOfficialMarketplace" to "no"),
            valid + ("allowOfficialRelay" to "no"),
            valid + ("allowCloudSync" to "no"),
            valid + ("allowPublicSharing" to "no"),
            valid + ("allowExternalAvatars" to "no"),
            valid + ("allowSiteIcons" to "no"),
            valid + ("allowNativePluginDownloads" to "no"),
            valid + ("minimumClientVersion" to "1.0"),
            valid + ("minimumClientVersion" to 1),
            valid + ("expiresAt" to "soon"),
            valid + ("expiresAt" to 1_750_000_000),
            valid + ("requiredCapabilities" to 7),
            valid + ("requiredCapabilities" to "egress-internal, a-future-limit"),
            valid + ("requiredCapabilities" to arrayOf("a-future-limit")),
        )
        for (settings in broken) assertLocked(settings.toString(), ManagedInstancePolicy.load { settings })
    }

    @Test
    fun `an expired policy locks both services`() {
        val policy = load("expiresAt" to "2025-01-01T00:00:00Z")
        assertLocked("expired", policy)
        assertTrue(evaluate(company, load("expiresAt" to "2030-01-01T00:00:00Z")).canOperate)
    }

    @Test
    fun `a locked installation is the only one allowed`() {
        val policy = load("lockedInstanceId" to id)
        assertFalse(evaluate(ServerInstance.official(), policy).canOperate)
        assertFalse(evaluate(ServerInstance.official(), policy).allowPersonalOfficialInstance)
        assertFalse(evaluate(company(origin, "00000000-0000-4000-8000-000000000002"), policy).canOperate)
        assertTrue(evaluate(company, policy).canOperate)
    }

    @Test
    fun `the personal space can be turned off on its own`() {
        val policy = load("disallowPersonalSpace" to true)
        assertFalse(evaluate(ServerInstance.official(), policy).canOperate)
        assertTrue(evaluate(company, policy).canOperate)
    }

    @Test
    fun `turning public egress off closes every public service`() {
        val official = ServerInstance.official()
        val policy = evaluate(official, load("allowPublicEgress" to false))
        assertFalse(policy.allowOfficialDomains)
        assertFalse(policy.allowUpdateChecks)
        assertFalse(policy.allowOfficialRelay)
        assertFalse(policy.allowPublicStun)
        assertFalse(policy.allowPublicMarketplace)
        assertFalse(policy.allowPushGateway)
        assertFalse(policy.allowExternalSiteIcons)
        assertFalse(policy.allowExternalAvatars)
        assertFalse(policy.allowShortPairingCodes)
        assertFalse(policy.allowProblemReportUpload)
        assertFalse(policy.allowOfficialWebLinks)
        for (category in EgressCategory.entries) {
            assertTrue(
                InstanceEgressGuard.check("${official.origin}/x", category, official, policy) is EgressDecision.Blocked,
                "$category still reaches the public service",
            )
        }
    }

    @Test
    fun `single limits and the version floor apply to the official service too`() {
        val official = ServerInstance.official()
        assertFalse(evaluate(official, load("allowPublicUpdates" to false)).allowUpdateChecks)
        assertFalse(evaluate(official, load("allowOfficialMarketplace" to false)).allowPublicMarketplace)
        assertFalse(evaluate(official, load("allowOfficialRelay" to false)).allowOfficialRelay)
        assertFalse(evaluate(official, load("allowExternalAvatars" to false)).allowExternalAvatars)
        assertFalse(evaluate(official, load("allowSiteIcons" to false)).allowExternalSiteIcons)

        val floor = load("minimumClientVersion" to "0.11.0")
        for (instance in listOf(official, company)) {
            assertEquals("0.11.0", evaluate(instance, floor).upgradeRequired?.minimumVersion)
            assertTrue(evaluate(instance, floor, clientVersion = "0.11.0").canOperate)
        }
    }

    @Test
    fun `settings left empty in a management console count as not set`() {
        val policy = load(
            "lockedInstanceOrigin" to "",
            "lockedInstanceId" to " ",
            "lockedCertificateSha256" to "",
            "minimumClientVersion" to "",
            "expiresAt" to "",
            "requiredCapabilities" to "",
            "disallowPersonalSpace" to false,
            "allowPublicEgress" to true,
        )
        assertTrue(evaluate(ServerInstance.official(), policy).canOperate)
        assertTrue(evaluate(ServerInstance.official(), policy).allowPersonalOfficialInstance)
        assertTrue(evaluate(company, load("requiredCapabilities" to "egress-internal, cert-pinning")).canOperate)
    }

    @Test
    fun `unreadable settings never move the user to another server`(@TempDir dir: File) {
        val file = File(dir, "server_instances.json")
        InstanceRegistryStore(file).upsert(company, select = true)

        val locked = InstanceRegistryStore(file) { ManagedInstancePolicy.load { throw IllegalStateException() } }
        assertEquals(company.key, locked.activeInstance.key)
        assertNull(locked.select(ServerInstance.OFFICIAL_KEY))
        assertNull(locked.select(company.key))
        locked.updateCertificateTrust(company.key, checkNotNull(company.certificateTrust))
        assertEquals(company.key, InstanceRegistryStore(file).activeInstance.key)
    }

    private fun load(vararg settings: Pair<String, Any?>): ManagedInstancePolicy? =
        ManagedInstancePolicy.load { mapOf<String, Any?>("schemaVersion" to 1, "policyVersion" to 1) + settings }

    private fun evaluate(
        instance: ServerInstance,
        managed: ManagedInstancePolicy?,
        clientVersion: String = "0.10.0",
    ) = InstancePolicyEvaluator.evaluate(instance, clientVersion, now, managed)

    private fun assertLocked(label: String, managed: ManagedInstancePolicy?) {
        for (instance in listOf(ServerInstance.official(), company)) {
            val policy = evaluate(instance, managed)
            assertFalse(policy.canOperate, "${instance.name} stays usable with $label")
            assertFalse(policy.allowPersonalOfficialInstance, "the way back stays open with $label")
            for (category in EgressCategory.entries) {
                assertTrue(
                    InstanceEgressGuard.check("${instance.origin}/x", category, instance, policy) is EgressDecision.Blocked,
                    "$category to ${instance.name} stays open with $label",
                )
            }
        }
    }

    private fun company(origin: String, instanceId: String) = ServerInstance(
        key = ServerInstance.deriveCompanyKey(origin, instanceId),
        instanceId = instanceId,
        origin = origin,
        mode = InstanceMode.SELF_HOSTED,
        name = "Company",
        certificateTrust = CertificateTrustRecord(
            trustKind = CertificateTrustKind.SYSTEM_CA,
            host = "yuyu.corp.example",
            fingerprintSha256 = "a".repeat(64),
            spkiPinSha256 = "spki",
            subject = "CN=yuyu.corp.example",
            issuer = "CN=Corp CA",
            notBeforeMs = now - 1,
            notAfterMs = now + 1,
            confirmedAtMs = now,
        ),
    )
}
