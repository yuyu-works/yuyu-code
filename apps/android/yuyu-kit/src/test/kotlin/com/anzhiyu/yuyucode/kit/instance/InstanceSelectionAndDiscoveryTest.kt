package com.anzhiyu.yuyucode.kit.instance

import com.anzhiyu.yuyucode.kit.account.AccountHttpResponse
import com.anzhiyu.yuyucode.kit.account.FakeCompanyServer
import com.anzhiyu.yuyucode.kit.yuyu.YuyuBrand
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertThrows
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir
import java.io.File
import java.nio.file.Files
import java.nio.file.attribute.PosixFilePermissions
import java.util.Base64

class InstanceSelectionAndDiscoveryTest {

    @Test
    fun `normalizes valid company HTTPS origins and strips default port and trailing slash`() {
        assertEquals(
            CompanyOriginResult.Valid("https://yuyu.company.example", "yuyu.company.example", 443),
            InstanceOrigin.normalizeCompanyInput("  HTTPS://YuYu.Company.Example:443/  "),
        )
        assertEquals(
            CompanyOriginResult.Valid("https://yuyu.company.example:8443", "yuyu.company.example", 8443),
            InstanceOrigin.normalizeCompanyInput("https://yuyu.company.example:8443/"),
        )
        val ipv6 = InstanceOrigin.normalizeCompanyInput("https://[::1]:8443")
        assertTrue(ipv6 is CompanyOriginResult.Valid, "Expected valid IPv6 origin, got $ipv6")
        assertEquals(8443, (ipv6 as CompanyOriginResult.Valid).port)
    }

    @Test
    fun `rejects non-HTTPS, credentials, paths, queries, and official domains`() {
        assertEquals(
            CompanyOriginResult.Invalid(OriginProblem.EMPTY),
            InstanceOrigin.normalizeCompanyInput("   "),
        )
        assertEquals(
            CompanyOriginResult.Invalid(OriginProblem.HTTPS_REQUIRED),
            InstanceOrigin.normalizeCompanyInput("http://yuyu.company.example"),
        )
        assertEquals(
            CompanyOriginResult.Invalid(OriginProblem.CREDENTIALS_FORBIDDEN),
            InstanceOrigin.normalizeCompanyInput("https://user:pass@yuyu.company.example"),
        )
        assertEquals(
            CompanyOriginResult.Invalid(OriginProblem.PATH_OR_QUERY_FORBIDDEN),
            InstanceOrigin.normalizeCompanyInput("https://yuyu.company.example/api/v1/instance"),
        )
        assertEquals(
            CompanyOriginResult.Invalid(OriginProblem.PATH_OR_QUERY_FORBIDDEN),
            InstanceOrigin.normalizeCompanyInput("https://yuyu.company.example?x=1"),
        )
        assertEquals(
            CompanyOriginResult.Invalid(OriginProblem.OFFICIAL_DOMAIN),
            InstanceOrigin.normalizeCompanyInput("https://code.anzhiyu.com"),
        )
        assertEquals(
            CompanyOriginResult.Invalid(OriginProblem.OFFICIAL_DOMAIN),
            InstanceOrigin.normalizeCompanyInput("https://yuyu-code-relay.anzhiyu.com"),
        )
    }

    @Test
    fun `compares client versions numerically across 3 parts`() {
        val v099 = ClientVersion.parse("0.9.9")!!
        val v0100 = ClientVersion.parse("0.10.0")!!
        val v100 = ClientVersion.parse("1.0.0")!!
        assertTrue(v099 < v0100)
        assertTrue(v0100 < v100)
        assertEquals(0, ClientVersion.parse("1.2.3")!!.compareTo(ClientVersion.parse("1.2.3")!!))
        assertNull(ClientVersion.parse("01.2.3"))
        assertNull(ClientVersion.parse("1.2"))
        assertNull(ClientVersion.parse("1.2.3-beta"))
    }

    @Test
    fun `parses valid Cloud C1 self-hosted discovery document`() {
        val origin = "https://yuyu.shanque.example"
        val body = """
            {
              "schemaVersion": 1,
              "instanceId": "4c8e2b91-5a3f-4d1c-9e6a-0f1234567890",
              "mode": "self-hosted",
              "name": "Shanque Engineering",
              "identityProviders": [
                {
                  "type": "oidc",
                  "issuer": "https://sso.shanque.example/realms/eng",
                  "start": "/api/auth/oidc/start"
                }
              ],
              "endpoints": {
                "account": "https://yuyu.shanque.example",
                "token": "/api/oauth/token",
                "revoke": "/api/oauth/revoke",
                "me": "/api/v1/me"
              },
              "minimumClientVersion": "0.10.0",
              "modules": ["account"],
              "egress": "internal",
              "recovery": "company-optional"
            }
        """.trimIndent()

        val result = InstanceDiscovery.parse(Json.parseToJsonElement(body), expectedOrigin = origin)
        assertTrue(result is DiscoveryParseResult.Success, "Expected valid discovery, got $result")
        val doc = (result as DiscoveryParseResult.Success).discovery
        assertEquals("4c8e2b91-5a3f-4d1c-9e6a-0f1234567890", doc.instanceId)
        assertEquals(InstanceMode.SELF_HOSTED, doc.mode)
        assertEquals("Shanque Engineering", doc.name)
        assertEquals(InstanceEgress.INTERNAL, doc.egress)
        assertEquals(InstanceRecoveryPolicy.COMPANY_OPTIONAL, doc.recovery)
        assertEquals("0.10.0", doc.minimumClientVersion)
        assertEquals("sso.shanque.example", doc.oidcIssuerHost)
        assertEquals("/api/auth/oidc/start", doc.oidcProvider?.start)
    }

    @Test
    fun `a server renews sign-ins only where it says so`() {
        val origin = "https://yuyu.company.example"
        fun renews(session: String?, mode: String = "self-hosted"): Boolean {
            val isHosted = mode == "hosted"
            val body = """
                {
                  "schemaVersion": 1,
                  "instanceId": "4c8e2b91-5a3f-4d1c-9e6a-0f1234567890",
                  "mode": "$mode",
                  "name": "Co",
                  "identityProviders": [${if (isHosted) "" else """{"type":"oidc","issuer":"https://sso.co","start":"/api/auth/oidc/start"}"""}],
                  "endpoints": {"account":"$origin","token":"/api/oauth/token","revoke":"/api/oauth/revoke","me":"/api/v1/me"},
                  "minimumClientVersion": "0.1.0",
                  "modules": ["account"],
                  "egress": "${if (isHosted) "hosted" else "internal"}",
                  "recovery": "members-only"
                  ${session?.let { ""","session": $it""" }.orEmpty()}
                }
            """.trimIndent()
            val result = InstanceDiscovery.parse(Json.parseToJsonElement(body), origin)
            return (result as DiscoveryParseResult.Success).discovery.renewsSignIns
        }
        val session = """{"renewal":"idp","accessTtlSeconds":900,"idleTtlSeconds":86400,"maxAgeSeconds":604800}"""
        assertTrue(renews(session))
        assertFalse(renews(session, mode = "hosted"))
        for (other in listOf(null, "null", "{}", "\"idp\"", """{"renewal":null}""", """{"renewal":"none"}""", """{"renewal":1}""")) {
            assertFalse(renews(other), "$other")
        }
    }

    @Test
    fun `rejects discovery documents with bad schema, origin mismatch, hosted company recovery, or missing OIDC`() {
        val origin = "https://yuyu.company.example"

        val badSchema = """
            {
              "schemaVersion": 2,
              "instanceId": "inst-id-0001",
              "mode": "self-hosted",
              "name": "Co",
              "identityProviders": [{"type":"oidc","issuer":"https://sso.co","start":"/api/auth/oidc/start"}],
              "endpoints": {"account":"$origin","token":"/api/oauth/token","revoke":"/api/oauth/revoke","me":"/api/v1/me"},
              "minimumClientVersion": "0.1.0",
              "modules": ["account"],
              "egress": "internal",
              "recovery": "members-only"
            }
        """.trimIndent()
        assertEquals(
            DiscoveryParseResult.Failure(DiscoveryError.UNSUPPORTED_SCHEMA),
            InstanceDiscovery.parse(Json.parseToJsonElement(badSchema), origin),
        )

        val originMismatch = badSchema
            .replace("\"schemaVersion\": 2", "\"schemaVersion\": 1")
            .replace("\"account\":\"$origin\"", "\"account\":\"https://evil.example\"")
        assertEquals(
            DiscoveryParseResult.Failure(DiscoveryError.ORIGIN_MISMATCH),
            InstanceDiscovery.parse(Json.parseToJsonElement(originMismatch), origin),
        )

        val crossOriginStart = badSchema
            .replace("\"schemaVersion\": 2", "\"schemaVersion\": 1")
            .replace("/api/auth/oidc/start", "https://evil.example/start")
        assertEquals(
            DiscoveryParseResult.Failure(DiscoveryError.ORIGIN_MISMATCH),
            InstanceDiscovery.parse(Json.parseToJsonElement(crossOriginStart), origin),
        )

        val missingOidc = badSchema
            .replace("\"schemaVersion\": 2", "\"schemaVersion\": 1")
            .replace("""[{"type":"oidc","issuer":"https://sso.co","start":"/api/auth/oidc/start"}]""", "[]")
        assertEquals(
            DiscoveryParseResult.Failure(DiscoveryError.MISSING_OIDC_PROVIDER),
            InstanceDiscovery.parse(Json.parseToJsonElement(missingOidc), origin),
        )

        val hostedCompanyRecovery = """
            {
              "schemaVersion": 1,
              "instanceId": "hosted-0001",
              "mode": "hosted",
              "name": "Hosted",
              "identityProviders": [],
              "endpoints": {"account":"$origin","token":"/api/oauth/token","revoke":"/api/oauth/revoke","me":"/api/v1/me"},
              "minimumClientVersion": "0.1.0",
              "modules": ["account"],
              "egress": "hosted",
              "recovery": "company-optional"
            }
        """.trimIndent()
        assertEquals(
            DiscoveryParseResult.Failure(DiscoveryError.UNSUPPORTED_RECOVERY),
            InstanceDiscovery.parse(Json.parseToJsonElement(hostedCompanyRecovery), origin),
        )
    }

    @Test
    fun `registry persists servers, switches cleanly, rejects silent instanceId mutation, and enforces managed lock`(
        @TempDir tempDir: File,
    ) {
        val file = File(tempDir, "instances.json")
        val store = InstanceRegistryStore(file)

        assertEquals(ServerInstance.OFFICIAL_KEY, store.activeInstance.key)
        assertEquals(1, store.state.value.instances.size)

        val origin = "https://yuyu.acme.example"
        val trust = sampleTrust("yuyu.acme.example", "a".repeat(64))
        val disc1 = sampleDiscovery(origin, "inst-uuid-1001", "Acme Corp")
        val candidate1 = ServerInstance(
            key = ServerInstance.deriveCompanyKey(origin, disc1.instanceId),
            instanceId = disc1.instanceId,
            origin = origin,
            mode = disc1.mode,
            name = disc1.name,
            discovery = disc1,
            certificateTrust = trust,
            addedAtMs = 1_750_000_000_000L,
            lastVerifiedAtMs = 1_750_000_000_000L,
        )

        val added = store.upsert(candidate1, select = true)
        assertEquals(added.key, store.activeInstance.key)
        assertEquals(2, store.state.value.instances.size)

        // Reload from disk and confirm persistence.
        val reloaded = InstanceRegistryStore(file)
        assertEquals(added.key, reloaded.activeInstance.key)
        assertEquals("Acme Corp", reloaded.activeInstance.name)

        // Switching to official works when unlocked.
        assertNotNull(reloaded.select(ServerInstance.OFFICIAL_KEY))
        assertTrue(reloaded.activeInstance.isOfficial)

        // Silent instanceId substitution on same origin must fail loudly.
        val spoofedDisc = sampleDiscovery(origin, "inst-uuid-9999", "Acme Corp")
        val spoofedInstance = candidate1.copy(
            key = ServerInstance.deriveCompanyKey(origin, spoofedDisc.instanceId),
            instanceId = spoofedDisc.instanceId,
            discovery = spoofedDisc,
        )
        assertThrows(InstanceIdentityMismatchException::class.java) {
            reloaded.upsert(spoofedInstance, select = true)
        }

        // Managed lock forbidding official instance blocks switching back to official.
        val lockedStore = InstanceRegistryStore(
            file = file,
            managedPolicy = { ManagedInstancePolicy(lockedInstanceOrigin = origin) },
        )
        assertEquals(added.key, lockedStore.activeInstance.key)
        assertNull(lockedStore.select(ServerInstance.OFFICIAL_KEY))
        assertEquals(added.key, lockedStore.activeInstance.key)

        // Removing company server on unlocked store falls back to official.
        assertNotNull(reloaded.remove(added.key))
        assertTrue(reloaded.activeInstance.isOfficial)
        assertEquals(1, reloaded.state.value.instances.size)
    }

    /** Only the service that came with the app is hosted. */
    @Test
    fun `a company server that calls itself hosted is not understood, and what is saved of it stays`(
        @TempDir tempDir: File,
    ) = runBlocking {
        val origin = FakeCompanyServer.ORIGIN
        suspend fun ask(body: String) = InstanceDiscoveryClient.fetch(origin) { AccountHttpResponse(200, body.toByteArray()) }

        val answer = FakeCompanyServer.discovery(renews = true).body
        val discovery = (ask(answer) as InstanceDiscoveryResult.Success).discovery
        val file = File(tempDir, "instances.json")
        val store = InstanceRegistryStore(file)
        val saved = store.upsert(
            ServerInstance(
                key = ServerInstance.deriveCompanyKey(origin, discovery.instanceId),
                instanceId = discovery.instanceId,
                origin = origin,
                mode = discovery.mode,
                name = discovery.name,
                discovery = discovery,
            ),
        )
        val written = file.readText()
        for (egress in listOf("internal", "hosted")) {
            val hosted = answer.replace(""""mode": "self-hosted"""", """"mode": "hosted"""")
                .replace(""""egress": "internal"""", """"egress": "$egress"""")
            assertEquals(InstanceDiscoveryResult.InvalidDocument(DiscoveryError.INVALID_RESPONSE), ask(hosted), egress)
            val read = InstanceDiscovery.parse(Json.parseToJsonElement(hosted), origin) as DiscoveryParseResult.Success
            assertEquals(InstanceMode.HOSTED, read.discovery.mode)
            assertNull(store.recordAnswer(saved.key, read.discovery, nowMs = 1L), egress)
            assertEquals(saved, store.findByKey(saved.key), egress)
            assertEquals(written, file.readText(), egress)
        }
    }

    @Test
    fun `a server's receipt keys are read, kept and checked`() {
        val origin = "https://yuyu.acme.example"
        // RFC 8032, section 7.1, tests 1 and 2.
        val now = "11qYAYKxCrfVS/7TyWQHOg7hcvPapiMlrwIaaPcHURo="
        val before = "PUAXw+hDiVqStwqnTRt+vJyYLM8uxJaMwM1V8Sr0Zgw="
        fun parsed(keys: String) = InstanceDiscovery.parse(
            Json.parseToJsonElement(
                """
                {
                  "schemaVersion": 1,
                  "instanceId": "5a3c0000-0000-4000-8000-000000000001",
                  "mode": "self-hosted",
                  "name": "Acme",
                  "identityProviders": [{"type": "oidc", "issuer": "https://sso.acme.example", "start": "/api/auth/oidc/start"}],
                  "endpoints": {
                    "account": "$origin",
                    "token": "/api/oauth/token",
                    "revoke": "/api/oauth/revoke",
                    "me": "/api/v1/me"
                  },
                  "minimumClientVersion": "0.1.0",
                  "modules": ["account"],
                  "egress": "internal",
                  "recovery": "members-only"$keys
                }
                """.trimIndent(),
            ),
            origin,
        )

        val found = (parsed(""", "receiptPk": "$now", "receiptVerifyKeys": ["$before"]""") as DiscoveryParseResult.Success).discovery
        assertEquals(listOf(now, before), found.receiptKeys.map { Base64.getEncoder().encodeToString(it) })
        assertTrue(InstanceDiscovery.isValidPersisted(found, origin))
        assertFalse(InstanceDiscovery.isValidPersisted(found.copy(receiptPk = "AAAA"), origin))

        // A server without teams has none.
        assertTrue((parsed("") as DiscoveryParseResult.Success).discovery.receiptKeys.isEmpty())

        val notKeys = listOf(
            """, "receiptPk": null""",
            """, "receiptPk": "AAAA"""",
            """, "receiptPk": "${"A".repeat(43)}="""",
            """, "receiptPk": "${now.dropLast(1)}"""",
            """, "receiptPk": "$now", "receiptVerifyKeys": "$before"""",
            """, "receiptPk": "$now", "receiptVerifyKeys": ["$before", 1]""",
            """, "receiptPk": "$now", "receiptVerifyKeys": [${List(65) { "\"$before\"" }.joinToString()}]""",
        )
        for (keys in notKeys) {
            assertEquals(DiscoveryParseResult.Failure(DiscoveryError.INVALID_RESPONSE), parsed(keys), keys)
        }
    }

    @Test
    fun `feature gate defaults off and external deep links strip embedded fingerprints`() {
        assertFalse(YuyuBrand.TEAM_INSTANCES, "TEAM_INSTANCES must remain off by default")
        assertEquals(
            "https://yuyu.corp.example",
            InstanceOrigin.stripDeepLinkToOriginOnly(
                "yuyu://server?origin=https%3A%2F%2Fyuyu.corp.example%2F&sha256=${"a".repeat(64)}",
            ),
        )
        assertNull(InstanceOrigin.stripDeepLinkToOriginOnly("yuyu://server?origin=http://insecure.example"))
        assertNull(InstanceOrigin.stripDeepLinkToOriginOnly("yuyu://server?origin=https://code.anzhiyu.com"))
    }

    @Test
    fun `registry drops tampered persisted entries on disk load and enforces owner-only permissions`(
        @TempDir tempDir: File,
    ) {
        val file = File(tempDir, "instances.json")
        val origin = "https://yuyu.acme.example"
        val id = "inst-tamper-0001"
        val key = ServerInstance.deriveCompanyKey(origin, id)

        // Tampered JSON: oidc.start points to an external phishing host!
        file.writeText(
            """
            {
              "activeKey": "$key",
              "instances": [
                {
                  "key": "$key",
                  "instanceId": "$id",
                  "origin": "$origin",
                  "mode": "SELF_HOSTED",
                  "name": "Acme",
                  "discovery": {
                    "schemaVersion": 1,
                    "instanceId": "$id",
                    "mode": "SELF_HOSTED",
                    "name": "Acme",
                    "identityProviders": [
                      {"type": "oidc", "issuer": "https://sso.acme.example", "start": "https://evil.example/phish"}
                    ],
                    "endpoints": {
                      "account": "$origin",
                      "token": "/api/oauth/token",
                      "revoke": "/api/oauth/revoke",
                      "me": "/api/v1/me"
                    },
                    "minimumClientVersion": "0.1.0",
                    "modules": ["account"],
                    "egress": "INTERNAL",
                    "recovery": "MEMBERS_ONLY"
                  }
                }
              ]
            }
            """.trimIndent(),
        )

        val loaded = InstanceRegistryStore(file)
        assertNull(loaded.findByKey(key), "Tampered persisted instance with external oidc.start must be dropped")
        assertTrue(loaded.currentState.recoveryBlocked, "Tampered active company server must fail closed instead of falling back to official")
        assertTrue(loaded.activeInstance.isRecoveryBlocked)

        // Verify valid persist writes 0600 file and private dirs are 0700 on POSIX.
        val valid = ServerInstance(
            key = key,
            instanceId = id,
            origin = origin,
            mode = InstanceMode.SELF_HOSTED,
            name = "Acme",
            discovery = sampleDiscovery(origin, id, "Acme"),
            certificateTrust = sampleTrust("yuyu.acme.example", "a".repeat(64)),
        )
        loaded.upsert(valid, select = true)
        val filePerms = PosixFilePermissions.toString(Files.getPosixFilePermissions(file.toPath()))
        assertEquals("rw-------", filePerms)

        val layout = InstanceStorageLayout.forInstance(
            File(tempDir, "f"),
            File(tempDir, "c"),
            File(tempDir, "nb"),
            key,
        )
        layout.ensurePrivateDirectories()
        val dirPerms = PosixFilePermissions.toString(Files.getPosixFilePermissions(layout.filesRoot.toPath()))
        assertEquals("rwx------", dirPerms)
    }

    private fun sampleDiscovery(origin: String, id: String, name: String): InstanceDiscovery =
        InstanceDiscovery(
            schemaVersion = 1,
            instanceId = id,
            mode = InstanceMode.SELF_HOSTED,
            name = name,
            identityProviders = listOf(
                InstanceIdentityProvider(
                    type = "oidc",
                    issuer = "https://sso.acme.example",
                    start = "/api/auth/oidc/start",
                ),
            ),
            endpoints = InstanceEndpoints(
                account = origin,
                token = "/api/oauth/token",
                revoke = "/api/oauth/revoke",
                me = "/api/v1/me",
            ),
            minimumClientVersion = "0.1.0",
            modules = listOf("account"),
            egress = InstanceEgress.INTERNAL,
            recovery = InstanceRecoveryPolicy.MEMBERS_ONLY,
        )

    private fun sampleTrust(host: String, fp: String): CertificateTrustRecord =
        CertificateTrustRecord(
            trustKind = CertificateTrustKind.PINNED_SELF_SIGNED,
            host = host,
            fingerprintSha256 = fp,
            spkiPinSha256 = "spki-pin-base64url-test",
            subject = "CN=$host",
            issuer = "CN=Acme Root CA",
            notBeforeMs = 1_700_000_000_000L,
            notAfterMs = 1_900_000_000_000L,
            confirmedAtMs = 1_750_000_000_000L,
        )
}
