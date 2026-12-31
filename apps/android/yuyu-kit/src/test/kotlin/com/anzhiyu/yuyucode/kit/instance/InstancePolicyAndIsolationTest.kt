package com.anzhiyu.yuyucode.kit.instance

import com.anzhiyu.yuyucode.kit.account.AccountAvatarFetchResult
import com.anzhiyu.yuyucode.kit.account.AccountAvatarFetcher
import com.anzhiyu.yuyucode.kit.account.AccountAvatarStore
import com.anzhiyu.yuyucode.kit.account.AccountClientInfo
import com.anzhiyu.yuyucode.kit.account.AccountHttpFetcher
import com.anzhiyu.yuyucode.kit.account.AccountHttpRequest
import com.anzhiyu.yuyucode.kit.account.AccountHttpResponse
import com.anzhiyu.yuyucode.kit.account.AccountService
import com.anzhiyu.yuyucode.kit.account.AccountStatus
import com.anzhiyu.yuyucode.kit.account.AccountStore
import com.anzhiyu.yuyucode.kit.account.RelayToken
import com.anzhiyu.yuyucode.kit.account.SignInFailure
import com.anzhiyu.yuyucode.kit.account.SignedOutReason
import com.anzhiyu.yuyucode.kit.account.YuyuAccount
import com.anzhiyu.yuyucode.kit.model.SiteIconFetchResult
import com.anzhiyu.yuyucode.kit.model.SiteIconStore
import com.anzhiyu.yuyucode.kit.remote.MemorySecretStore
import com.anzhiyu.yuyucode.kit.remote.RelayRegionService
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertThrows
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir
import java.io.File
import java.net.URI
import java.net.URLEncoder
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicLong

class InstancePolicyAndIsolationTest {

    private val officialDomains = setOf(
        "code.anzhiyu.com",
        "yuyu-code-relay.anzhiyu.com",
        "yuyu-code-push.anzhiyu.com",
        "yuyu-code-download.anzhiyu.com",
        "yuyu-code-app.anzhiyu.com",
        "yuyu-code-connectors.anzhiyu.com",
        "github.com",
        "www.google.com",
        "google.com",
    )

    private val testClientInfo = AccountClientInfo(
        name = "Pixel Test",
        os = "Android 15",
        arch = "arm64-v8a",
        version = "0.10.0",
    )

    @Test
    fun `policy evaluator enforces narrow-only private defaults, version floor, expiry, rollback, unknown features, and managed lock`() {
        val origin = "https://yuyu.corp.example"
        val now = 1_750_000_000_000L

        // Even if server policy tries to re-enable official features on a private instance, narrow-only keeps them OFF!
        val permissivePolicyDoc = InstancePolicyDocument(
            version = 5L,
            expiresAtMs = now + 3_600_000L,
            allowOfficialRelay = true,
            allowPublicMarketplace = true,
            allowUpdateChecks = true,
            allowExternalSiteIcons = true,
            allowExternalAvatars = true,
            allowPushGateway = true,
            allowShortPairingCodes = true,
            allowProblemReports = true,
            allowedModelHosts = listOf("llm.corp.example"),
            allowedCodeHosts = listOf("git.corp.example"),
        )
        val privateInstance = companyInstance(
            origin = origin,
            instanceId = "corp-0001",
            minimumClientVersion = "0.10.0",
            policy = permissivePolicyDoc,
        )

        val effective = InstancePolicyEvaluator.evaluate(
            instance = privateInstance,
            clientVersion = "0.10.0",
            nowMs = now,
        )
        assertTrue(effective.canOperate)
        assertTrue(effective.isPrivateInstance)
        assertFalse(effective.allowOfficialRelay)
        assertFalse(effective.allowPublicMarketplace)
        assertFalse(effective.allowUpdateChecks)
        assertFalse(effective.allowExternalSiteIcons)
        assertFalse(effective.allowExternalAvatars)
        assertFalse(effective.allowOfficialWebLinks)
        assertFalse(effective.allowPushGateway)
        assertFalse(effective.allowShortPairingCodes)
        assertFalse(effective.allowProblemReportUpload)
        assertEquals(listOf("llm.corp.example"), effective.allowedModelHosts)
        assertEquals(listOf("git.corp.example"), effective.allowedCodeHosts)

        // Client older than minimumClientVersion -> blocked with ClientUpgradeRequired.
        val tooOld = InstancePolicyEvaluator.evaluate(
            instance = privateInstance,
            clientVersion = "0.9.9",
            nowMs = now,
        )
        assertFalse(tooOld.canOperate)
        assertEquals("0.10.0", tooOld.upgradeRequired?.minimumVersion)

        // Expired policy -> PolicyExpired block.
        val expired = InstancePolicyEvaluator.evaluate(
            instance = privateInstance.copy(
                discovery = privateInstance.discovery!!.copy(
                    policy = permissivePolicyDoc.copy(expiresAtMs = now - 1L),
                ),
            ),
            clientVersion = "0.10.0",
            nowMs = now,
        )
        assertFalse(expired.canOperate)
        assertTrue(expired.blocks.any { it is InstancePolicyBlock.PolicyExpired })

        // Rollback policy version -> PolicyVersionRollback block.
        val rollback = InstancePolicyEvaluator.evaluate(
            instance = privateInstance.copy(
                lastPolicyVersion = 6L,
                discovery = privateInstance.discovery!!.copy(
                    policy = permissivePolicyDoc.copy(version = 5L),
                ),
            ),
            clientVersion = "0.10.0",
            nowMs = now,
        )
        assertFalse(rollback.canOperate)
        assertTrue(rollback.blocks.any { it is InstancePolicyBlock.PolicyVersionRollback })

        // Unknown required feature -> fail closed.
        val unknownFeature = InstancePolicyEvaluator.evaluate(
            instance = privateInstance.copy(
                discovery = privateInstance.discovery!!.copy(
                    policy = permissivePolicyDoc.copy(requiredFeatures = listOf("future-zero-trust-v9")),
                ),
            ),
            clientVersion = "0.10.0",
            nowMs = now,
        )
        assertFalse(unknownFeature.canOperate)
        assertTrue(unknownFeature.blocks.any { it is InstancePolicyBlock.UnsupportedPolicyFeature })

        // Managed device lock beats official hosted instance.
        val lockedOfficial = InstancePolicyEvaluator.evaluate(
            instance = ServerInstance.official(),
            clientVersion = "0.10.0",
            nowMs = now,
            managed = ManagedInstancePolicy(lockedInstanceOrigin = origin),
        )
        assertFalse(lockedOfficial.canOperate)
        assertFalse(lockedOfficial.allowPersonalOfficialInstance)
        assertTrue(lockedOfficial.blocks.any { it is InstancePolicyBlock.ManagedLockViolation })

        // Managed lockedCertificateSha256 constrains already-saved company instance at startup!
        val savedWithCertA = privateInstance.copy(
            certificateTrust = CertificateTrustRecord(
                trustKind = CertificateTrustKind.SYSTEM_CA,
                host = "yuyu.corp.example",
                fingerprintSha256 = "a".repeat(64),
                spkiPinSha256 = "spki-a",
                subject = "CN=yuyu.corp.example",
                issuer = "CN=Corp CA",
                notBeforeMs = now - 10_000L,
                notAfterMs = now + 10_000L,
                confirmedAtMs = now,
            ),
        )
        val managedCertMismatch = InstancePolicyEvaluator.evaluate(
            instance = savedWithCertA,
            clientVersion = "0.10.0",
            nowMs = now,
            managed = ManagedInstancePolicy(
                lockedInstanceOrigin = origin,
                lockedCertificateSha256 = "b".repeat(64),
            ),
        )
        assertFalse(managedCertMismatch.canOperate)
        assertTrue(managedCertMismatch.blocks.any { it is InstancePolicyBlock.ManagedCertificateMismatch })

        // The same lock arrives through the device's management settings.
        val settings = ManagedInstancePolicy.load {
            mapOf(
                "schemaVersion" to 1,
                "policyVersion" to 1,
                "lockedInstanceOrigin" to "https://yuyu.corp.example/",
                "lockedCertificateSha256" to "B".repeat(64),
                "allowPublicUpdates" to false,
            )
        }
        assertEquals(origin, settings?.lockedInstanceOrigin)
        assertEquals("b".repeat(64), settings?.lockedCertificateSha256)
        assertEquals(false, settings?.limits?.allowUpdateChecks)
    }

    @Test
    fun `private company instance sends zero requests to official or public domains across all subsystems`(
        @TempDir tempDir: File,
    ) = runBlocking {
        val companyOrigin = "https://yuyu.company.example"
        val instanceId = "inst-private-001"
        val instance = companyInstance(origin = companyOrigin, instanceId = instanceId, minimumClientVersion = "0.1.0")
        val now = 1_750_000_000_000L
        val policy = InstancePolicyEvaluator.evaluate(instance, clientVersion = "0.10.0", nowMs = now)

        val recordedUrls = CopyOnWriteArrayList<String>()
        val revokedTokens = CopyOnWriteArrayList<String>()
        val clock = AtomicLong(now)

        val rawFetcher = AccountHttpFetcher { req ->
            recordedUrls.add(req.url)
            val uri = URI(req.url)
            when (uri.path) {
                "/api/oauth/token" -> AccountHttpResponse(
                    statusCode = 200,
                    body = """{"access_token":"sh-access-123","expires_in":900}""".toByteArray(),
                )
                "/api/v1/me" -> AccountHttpResponse(
                    statusCode = 200,
                    body = """{"instanceId":"$instanceId","account":{"id":"emp-42","instanceAdmin":true}}""".toByteArray(),
                )
                "/api/oauth/revoke" -> {
                    val form = req.body?.toString(Charsets.UTF_8).orEmpty()
                    revokedTokens.add(form)
                    AccountHttpResponse(statusCode = 200, body = ByteArray(0))
                }
                else -> AccountHttpResponse(statusCode = 404, body = ByteArray(0))
            }
        }
        val guardedAccountFetcher = InstanceEgressGuard.wrapFetcher(
            delegate = rawFetcher,
            category = EgressCategory.ACCOUNT,
            instanceProvider = { instance },
            policyProvider = { policy },
        )

        // 1. Self-hosted OIDC sign-in, refreshless 15-min token, /api/v1/me, expiry, and revoke.
        val service = AccountService(
            baseUrl = companyOrigin,
            fetcher = guardedAccountFetcher,
            nowMs = { clock.get() },
            instanceMode = InstanceMode.SELF_HOSTED,
            expectedInstanceId = instanceId,
            endpoints = instance.discovery!!.endpoints,
            oidcStartPath = instance.discovery!!.oidcProvider!!.start,
        )
        val secrets = MemorySecretStore()
        val account = YuyuAccount(
            service = service,
            store = AccountStore(secrets),
            client = testClientInfo,
            instanceKey = instance.key,
            canSignIn = { policy.canOperate },
            nowMs = { clock.get() },
        )

        var capturedAuthUrl: String? = null
        val signInStatus = account.signIn { authUrl ->
            capturedAuthUrl = authUrl
            val query = YuyuAccount.parseQueryParams(authUrl)
            "${AccountService.DEFAULT_REDIRECT_URI}?code=oidc-code-1&state=${query["state"]}${from(companyOrigin)}"
        }
        assertNotEquals(null, capturedAuthUrl)
        assertTrue(capturedAuthUrl!!.startsWith("$companyOrigin/api/auth/oidc/start?"))
        assertTrue(capturedAuthUrl!!.contains("code_challenge_method=S256"))
        assertTrue(signInStatus is AccountStatus.SignedIn, "Expected SignedIn, got $signInStatus")
        val signedIn = (signInStatus as AccountStatus.SignedIn).account
        assertEquals("emp-42", signedIn.profile.id)
        assertEquals(instanceId, signedIn.instanceId)
        assertTrue(signedIn.instanceAdmin)
        assertNotEquals(null, signedIn.accessExpiresAtMs)

        // Advance clock past 15 minutes -> refreshless token expires immediately without calling refresh!
        val requestsBeforeExpiry = recordedUrls.size
        clock.addAndGet(901_000L)
        assertNull(account.accessToken())
        val afterExpiry = account.status.value as AccountStatus.SignedOut
        assertEquals(SignedOutReason.EXPIRED, afterExpiry.reason)
        assertEquals(requestsBeforeExpiry, recordedUrls.size, "Expired self-hosted token must never call refresh")

        // Sign in again and sign out -> must revoke access token on company server.
        assertTrue(
            account.signIn { authUrl ->
                val state = YuyuAccount.parseQueryParams(authUrl)["state"]
                "${AccountService.DEFAULT_REDIRECT_URI}?code=oidc-code-2&state=$state${from(companyOrigin)}"
            } is AccountStatus.SignedIn,
        )
        account.signOut()
        assertTrue(revokedTokens.any { it.contains("token=sh-access-123") })

        // 2. Avatar store refuses official / third-party URLs with zero network calls.
        val avatarStore = AccountAvatarStore(
            folder = File(tempDir, "avatars"),
            fetch = AccountAvatarFetcher { url, _, _ ->
                recordedUrls.add(url)
                AccountAvatarFetchResult.Updated(byteArrayOf(1, 2, 3))
            },
            urlAllowed = { url ->
                InstanceEgressGuard.check(url, EgressCategory.AVATAR, instance, policy) is EgressDecision.Allowed
            },
        )
        assertNull(avatarStore.load("https://code.anzhiyu.com/api/v1/avatars/a.webp"))
        assertNull(avatarStore.load("https://cdn.public.example/avatar.png"))

        // 3. SiteIconStore refuses Google favicon fetch when allowExternalSiteIcons == false.
        val iconStore = SiteIconStore(
            folder = File(tempDir, "favicons"),
            fetch = { url ->
                recordedUrls.add(url)
                SiteIconFetchResult.Icon(byteArrayOf(1, 2, 3))
            },
            allowed = { policy.allowExternalSiteIcons },
        )
        assertNull(iconStore.load("https://docs.internal.example"))

        // 4. RelayRegionService refuses activation and returns zero official STUN servers.
        val regions = RelayRegionService(
            main = "https://yuyu-code-relay.anzhiyu.com",
            file = File(tempDir, "relays.json"),
            accessToken = { null },
            exchangeRelayToken = { RelayToken(token = "unused", expiresAtMs = clock.get() + 60_000L) },
            fetcher = AccountHttpFetcher { req ->
                recordedUrls.add(req.url)
                AccountHttpResponse(200, "{}".toByteArray())
            },
            allowActivation = { policy.allowOfficialRelay },
        )
        regions.setActive(true)
        assertTrue(regions.stunServers().isEmpty())
        assertTrue(regions.snapshot().regions.isEmpty())

        // 5. Egress guard blocks every official/public category before transport.
        val blockedTargets = listOf(
            EgressCategory.UPDATE to "https://yuyu-code-download.anzhiyu.com/android/latest.json",
            EgressCategory.RELAY to "https://yuyu-code-relay.anzhiyu.com/v1/relays",
            EgressCategory.PUSH to "https://yuyu-code-push.anzhiyu.com/register",
            EgressCategory.MARKETPLACE to "https://code.anzhiyu.com/api/v1/marketplace",
            EgressCategory.EXTERNAL_LINK to "https://code.anzhiyu.com/account",
            EgressCategory.EXTERNAL_LINK to "https://github.com/yuyu-works/yuyu-code",
            EgressCategory.SHORT_PAIRING to "https://code.anzhiyu.com/api/v1/pairing-codes/redeem",
            EgressCategory.REPORT to "https://code.anzhiyu.com/api/v1/reports",
            EgressCategory.SITE_ICON to "https://www.google.com/s2/favicons?domain=example.com",
        )
        for ((category, url) in blockedTargets) {
            val decision = InstanceEgressGuard.check(url, category, instance, policy)
            assertTrue(decision is EgressDecision.Blocked, "Expected $category -> $url to be blocked, got $decision")
            val wrapped = InstanceEgressGuard.wrapFetcher(
                delegate = rawFetcher,
                category = category,
                instanceProvider = { instance },
                policyProvider = { policy },
            )
            assertThrows(InstanceEgressBlockedException::class.java) {
                runBlocking { wrapped.fetch(AccountHttpRequest(url = url)) }
            }
        }

        // FINAL PROOF: Every single recorded outbound request went ONLY to companyOrigin and ZERO to any official/public domain!
        assertTrue(recordedUrls.isNotEmpty(), "Expected company OIDC requests to be recorded")
        for (url in recordedUrls) {
            val host = URI(url).host.lowercase()
            assertEquals("yuyu.company.example", host, "Unexpected outbound request to $url")
            assertFalse(host in officialDomains, "Private instance leaked request to official/public domain: $url")
        }
    }

    @Test
    fun `rejects self-hosted me response when instanceId does not match expected instance`() = runBlocking {
        val companyOrigin = "https://yuyu.company.example"
        val service = AccountService(
            baseUrl = companyOrigin,
            fetcher = AccountHttpFetcher { req ->
                when (URI(req.url).path) {
                    "/api/oauth/token" -> AccountHttpResponse(
                        statusCode = 200,
                        body = """{"access_token":"tok-1","expires_in":900}""".toByteArray(),
                    )
                    "/api/v1/me" -> AccountHttpResponse(
                        statusCode = 200,
                        body = """{"instanceId":"wrong-instance-id","account":{"id":"u1"}}""".toByteArray(),
                    )
                    else -> AccountHttpResponse(404, ByteArray(0))
                }
            },
            instanceMode = InstanceMode.SELF_HOSTED,
            expectedInstanceId = "expected-instance-id",
            oidcStartPath = "/api/auth/oidc/start",
        )
        val account = YuyuAccount(
            service = service,
            store = AccountStore(MemorySecretStore()),
            client = testClientInfo,
            instanceKey = "inst_0123456789abcdef",
        )
        val status = account.signIn { url ->
            val state = YuyuAccount.parseQueryParams(url)["state"]
            "${AccountService.DEFAULT_REDIRECT_URI}?code=c1&state=$state${from(companyOrigin)}"
        }
        assertTrue(status is AccountStatus.SignedOut)
        assertEquals(SignInFailure.SERVICE, (status as AccountStatus.SignedOut).failure)
    }

    @Test
    fun `parses Cloud #117 OIDC callback errors, Cloud #118 display names, and #603 policy fields`() = runBlocking {
        val companyOrigin = "https://yuyu.company.example"
        val instanceId = "inst-cloud-117-118"
        var meName = "Lin Xiao"
        val service = AccountService(
            baseUrl = companyOrigin,
            fetcher = AccountHttpFetcher { req ->
                when (URI(req.url).path) {
                    "/api/oauth/token" -> AccountHttpResponse(
                        statusCode = 200,
                        body = """{"access_token":"tok-118","expires_in":900}""".toByteArray(),
                    )
                    "/api/v1/me" -> AccountHttpResponse(
                        statusCode = 200,
                        body = """{"instanceId":"$instanceId","account":{"id":"emp-1","name":"$meName","instanceAdmin":false}}""".toByteArray(),
                    )
                    else -> AccountHttpResponse(200, ByteArray(0))
                }
            },
            instanceMode = InstanceMode.SELF_HOSTED,
            expectedInstanceId = instanceId,
            oidcStartPath = "/api/auth/oidc/start",
        )
        val account = YuyuAccount(
            service = service,
            store = AccountStore(MemorySecretStore()),
            client = testClientInfo,
            instanceKey = "inst_1171180000000000",
        )

        // Cloud #117: group_not_allowed -> NOT_ALLOWED, account_disabled -> DISABLED, access_denied -> PlainSignedOut.
        val notAllowed = account.signIn { url ->
            val state = YuyuAccount.parseQueryParams(url)["state"]
            "${AccountService.DEFAULT_REDIRECT_URI}?state=$state&error=group_not_allowed${from(companyOrigin)}"
        }
        assertEquals(SignInFailure.NOT_ALLOWED, (notAllowed as AccountStatus.SignedOut).failure)

        val disabled = account.signIn { url ->
            val state = YuyuAccount.parseQueryParams(url)["state"]
            "${AccountService.DEFAULT_REDIRECT_URI}?state=$state&error=account_disabled${from(companyOrigin)}"
        }
        assertEquals(SignInFailure.DISABLED, (disabled as AccountStatus.SignedOut).failure)

        val providerFailed = account.signIn { url ->
            val state = YuyuAccount.parseQueryParams(url)["state"]
            "${AccountService.DEFAULT_REDIRECT_URI}?state=$state&error=provider_failed${from(companyOrigin)}"
        }
        assertEquals(SignInFailure.PROVIDER_FAILED, (providerFailed as AccountStatus.SignedOut).failure)

        val cancelled = account.signIn { url ->
            val state = YuyuAccount.parseQueryParams(url)["state"]
            "${AccountService.DEFAULT_REDIRECT_URI}?state=$state&error=access_denied${from(companyOrigin)}"
        }
        assertEquals(AccountStatus.PlainSignedOut, cancelled)

        // Cloud #118: non-email display name preserved; email-shaped value rejected to null.
        val signedIn = account.signIn { url ->
            val state = YuyuAccount.parseQueryParams(url)["state"]
            "${AccountService.DEFAULT_REDIRECT_URI}?state=$state&code=ok-1${from(companyOrigin)}"
        } as AccountStatus.SignedIn
        assertEquals("Lin Xiao", signedIn.account.profile.name)

        meName = "lin@company.example"
        val afterCheck = account.check() as AccountStatus.SignedIn
        assertNull(afterCheck.account.profile.name, "Email-shaped display name must never be shown")

        // #603 JSON policy schema compatibility.
        val policyJson = Json.parseToJsonElement(
            """
            {
              "policyVersion": 4,
              "disallowPersonalSpace": true,
              "allowPublicEgress": false,
              "allowPublicUpdates": false,
              "allowOfficialMarketplace": false,
              "allowSiteIcons": false,
              "minimumClientVersion": "0.12.0",
              "allowedModelEndpoints": ["llm.internal.example"],
              "allowedGitHosts": ["git.internal.example"],
              "requiredCapabilities": ["egress-internal", "cert-pinning", "min-client-version"]
            }
            """.trimIndent(),
        )
        val parsed = InstancePolicyDocument.fromJson(policyJson)
        assertNotEquals(null, parsed)
        assertEquals(4L, parsed!!.version)
        assertEquals(true, parsed.disallowPersonalSpace)
        assertEquals("0.12.0", parsed.minimumClientVersion)
        assertEquals(listOf("llm.internal.example"), parsed.allowedModelHosts)
        assertEquals(listOf("git.internal.example"), parsed.allowedCodeHosts)
        val evaluated = InstancePolicyEvaluator.evaluate(
            instance = companyInstance(companyOrigin, instanceId, "0.1.0", policy = parsed),
            clientVersion = "0.11.0",
            nowMs = 1_750_000_000_000L,
        )
        assertEquals("0.12.0", evaluated.upgradeRequired?.minimumVersion)
    }

    @Test
    fun `per-instance storage layout, keystore aliases, accounts, and OAuth callbacks are strictly isolated`(
        @TempDir tempDir: File,
    ) = runBlocking {
        val filesDir = File(tempDir, "files").apply { mkdirs() }
        val cacheDir = File(tempDir, "cache").apply { mkdirs() }
        val noBackupDir = File(tempDir, "no_backup").apply { mkdirs() }

        val official = ServerInstance.official()
        val companyA = companyInstance("https://yuyu.alpha.example", "alpha-0001", "0.1.0")
        val companyB = companyInstance("https://yuyu.beta.example", "beta-0001", "0.1.0")

        val layoutOfficial = InstanceStorageLayout.forInstance(filesDir, cacheDir, noBackupDir, official.key)
        val layoutA = InstanceStorageLayout.forInstance(filesDir, cacheDir, noBackupDir, companyA.key)
        val layoutB = InstanceStorageLayout.forInstance(filesDir, cacheDir, noBackupDir, companyB.key)

        // Keystore aliases, secure vault names, prefs, and all cache/data dirs must be distinct.
        assertEquals(3, setOf(layoutOfficial.keystoreAlias, layoutA.keystoreAlias, layoutB.keystoreAlias).size)
        assertEquals(3, setOf(layoutOfficial.secureVaultName, layoutA.secureVaultName, layoutB.secureVaultName).size)
        assertEquals(3, setOf(layoutOfficial.prefsName, layoutA.prefsName, layoutB.prefsName).size)
        // The keys to a team are apart from the sign-in as well, which is cleared more often.
        val vaults = listOf(layoutOfficial, layoutA, layoutB)
        assertEquals(6, vaults.flatMap { listOf(it.keystoreAlias, it.teamKeystoreAlias) }.toSet().size)
        assertEquals(6, vaults.flatMap { listOf(it.secureVaultName, it.teamVaultName) }.toSet().size)
        assertEquals(3, vaults.map { it.teamsDir }.toSet().size)
        assertEquals(3, setOf(layoutOfficial.knownHostsFile.absolutePath, layoutA.knownHostsFile.absolutePath, layoutB.knownHostsFile.absolutePath).size)
        assertEquals(3, setOf(layoutOfficial.avatarsDir.absolutePath, layoutA.avatarsDir.absolutePath, layoutB.avatarsDir.absolutePath).size)
        assertEquals(3, setOf(layoutOfficial.draftsDir.absolutePath, layoutA.draftsDir.absolutePath, layoutB.draftsDir.absolutePath).size)
        assertEquals(
            3,
            setOf(
                layoutOfficial.newSessionDraftsDir.absolutePath,
                layoutA.newSessionDraftsDir.absolutePath,
                layoutB.newSessionDraftsDir.absolutePath,
            ).size,
        )

        // Accounts backed by per-instance stores cannot see each other's credentials or OAuth callbacks.
        val secretsA = MemorySecretStore()
        val secretsB = MemorySecretStore()
        val serviceA = fakeSelfHostedService(companyA)
        val serviceB = fakeSelfHostedService(companyB)
        val accountA = YuyuAccount(
            service = serviceA,
            store = AccountStore(secretsA),
            client = testClientInfo,
            instanceKey = companyA.key,
        )
        val accountB = YuyuAccount(
            service = serviceB,
            store = AccountStore(secretsB),
            client = testClientInfo,
            instanceKey = companyB.key,
        )

        var callbackFromA: String? = null
        val signedInA = accountA.signIn { url ->
            val state = YuyuAccount.parseQueryParams(url)["state"]
            val cb = "${AccountService.DEFAULT_REDIRECT_URI}?code=code-alpha&state=$state${from(companyA.origin)}"
            callbackFromA = cb
            cb
        }
        assertTrue(signedInA is AccountStatus.SignedIn)
        assertTrue(accountB.status.value is AccountStatus.SignedOut)
        assertNull(accountB.accessToken())
        // Replaying company A's callback into company B must not sign in company B.
        assertNull(accountB.completeSignIn(callbackFromA!!))
        assertTrue(accountB.status.value is AccountStatus.SignedOut)

        // Switching away from company A MUST revoke server session and transition status to EXPIRED (never fake SignedIn).
        val revokedOnSwitch = CopyOnWriteArrayList<String>()
        val revokingServiceA = AccountService(
            baseUrl = companyA.origin,
            fetcher = AccountHttpFetcher { req ->
                when (URI(req.url).path) {
                    "/api/oauth/token" -> AccountHttpResponse(200, """{"access_token":"tok-switch-revoke","expires_in":900}""".toByteArray())
                    "/api/v1/me" -> AccountHttpResponse(200, """{"instanceId":"${companyA.instanceId}","account":{"id":"u-a"}}""".toByteArray())
                    "/api/oauth/revoke" -> {
                        revokedOnSwitch.add(req.body?.toString(Charsets.UTF_8).orEmpty())
                        AccountHttpResponse(200, ByteArray(0))
                    }
                    else -> AccountHttpResponse(200, ByteArray(0))
                }
            },
            instanceMode = InstanceMode.SELF_HOSTED,
            expectedInstanceId = companyA.instanceId,
            oidcStartPath = "/api/auth/oidc/start",
        )
        val switchSecretsA = MemorySecretStore()
        val switchAccountA = YuyuAccount(
            service = revokingServiceA,
            store = AccountStore(switchSecretsA),
            client = testClientInfo,
            instanceKey = companyA.key,
        )
        assertTrue(
            switchAccountA.signIn { url ->
                val state = YuyuAccount.parseQueryParams(url)["state"]
                "${AccountService.DEFAULT_REDIRECT_URI}?code=c-sw&state=$state${from(companyA.origin)}"
            } is AccountStatus.SignedIn,
        )
        switchAccountA.clearInMemoryForSwitch()
        val afterSwitchStatus = switchAccountA.status.value as AccountStatus.SignedOut
        assertEquals(SignedOutReason.EXPIRED, afterSwitchStatus.reason)
        assertNull(switchAccountA.accessToken())
        assertTrue(revokedOnSwitch.any { it.contains("token=tok-switch-revoke") })
        // Reloading from isolated secret store after switch away must NOT show a stale SignedIn state!
        val reloadedAccountA = YuyuAccount(
            service = revokingServiceA,
            store = AccountStore(switchSecretsA),
            client = testClientInfo,
            instanceKey = companyA.key,
        )
        assertTrue(reloadedAccountA.status.value is AccountStatus.SignedOut)

        // Writing data in all three layouts and deleting company B leaves official and company A intact.
        layoutOfficial.knownHostsFile.apply { parentFile?.mkdirs(); writeText("official-hosts") }
        layoutA.knownHostsFile.apply { parentFile?.mkdirs(); writeText("alpha-hosts") }
        layoutB.knownHostsFile.apply { parentFile?.mkdirs(); writeText("beta-hosts") }

        layoutB.deleteCompanyData()
        assertFalse(layoutB.knownHostsFile.exists())
        assertTrue(layoutOfficial.knownHostsFile.exists())
        assertTrue(layoutA.knownHostsFile.exists())
        assertEquals("alpha-hosts", layoutA.knownHostsFile.readText())
    }

    @Test
    fun `malformed policy, pre-registration managed lock, and corrupt registry fail closed without public egress`(
        @TempDir tempDir: File,
    ) = runBlocking {
        val now = 1_750_000_000_000L

        // 1. Malformed policy documents fail closed (version 0, invalid relay origin, malformed expiresAt).
        val json = kotlinx.serialization.json.Json { ignoreUnknownKeys = true }
        assertNull(InstancePolicyDocument.fromJson(json.parseToJsonElement("""{"policyVersion":0}""")))
        assertNull(InstancePolicyDocument.fromJson(json.parseToJsonElement("""{"policyVersion":1,"expiresAt":"not-a-date"}""")))
        assertNull(
            InstancePolicyDocument.fromJson(
                json.parseToJsonElement("""{"policyVersion":1,"allowedRelayOrigins":["not-a-valid-origin"]}"""),
            ),
        )

        // 2. Managed device locked to a company origin BEFORE that company server is registered:
        //    official active instance MUST fail closed with zero public egress permitted.
        val managedBeforeReg = ManagedInstancePolicy(lockedInstanceOrigin = "https://yuyu.locked.example")
        val preRegPolicy = InstancePolicyEvaluator.evaluate(
            instance = ServerInstance.official(),
            clientVersion = "0.10.0",
            nowMs = now,
            managed = managedBeforeReg,
        )
        assertFalse(preRegPolicy.canOperate)
        assertFalse(preRegPolicy.allowOfficialDomains)
        assertFalse(preRegPolicy.allowUpdateChecks)
        assertFalse(preRegPolicy.allowOfficialRelay)
        assertFalse(preRegPolicy.allowOfficialWebLinks)
        assertFalse(preRegPolicy.allowPersonalOfficialInstance)
        assertTrue(
            InstanceEgressGuard.check(
                url = "https://code.anzhiyu.com/api/v1/me",
                category = EgressCategory.ACCOUNT,
                instance = ServerInstance.official(),
                policy = preRegPolicy,
            ) is EgressDecision.Blocked,
        )

        // 3. Corrupt registry file on cold start MUST enter fail-closed recoveryBlocked state
        //    rather than silently falling back to official with public egress enabled.
        val corruptFile = File(tempDir, "corrupt_instances.json").apply {
            writeText("{not valid json")
        }
        val corruptStore = InstanceRegistryStore(file = corruptFile)
        assertTrue(corruptStore.currentState.recoveryBlocked)
        assertTrue(corruptStore.activeInstance.isRecoveryBlocked)
        val corruptPolicy = InstancePolicyEvaluator.evaluate(
            instance = corruptStore.activeInstance,
            clientVersion = "0.10.0",
            nowMs = now,
        )
        assertFalse(corruptPolicy.canOperate)
        assertFalse(corruptPolicy.allowOfficialDomains)
        assertFalse(corruptPolicy.allowUpdateChecks)
        assertFalse(corruptPolicy.allowOfficialRelay)
        assertFalse(corruptPolicy.allowOfficialWebLinks)
        assertTrue(corruptPolicy.blocks.any { it is InstancePolicyBlock.RegistryRecoveryFailed })

        // Explicit user switch to official clears recoveryBlocked and restores normal official access.
        assertNotEquals(null, corruptStore.select(ServerInstance.OFFICIAL_KEY))
        assertFalse(corruptStore.currentState.recoveryBlocked)
        assertTrue(corruptStore.activeInstance.isOfficial)

        // 4. Corrupt active company entry on disk also enters fail-closed recoveryBlocked.
        val missingActiveFile = File(tempDir, "missing_active.json").apply {
            writeText("""{"activeKey":"inst_deadbeef00112233","instances":[]}""")
        }
        val missingActiveStore = InstanceRegistryStore(file = missingActiveFile)
        assertTrue(missingActiveStore.currentState.recoveryBlocked)
        assertTrue(missingActiveStore.activeInstance.isRecoveryBlocked)

        // 5. Consistent MAX_INSTANCES (32, including official) enforced on write and reload.
        val capFile = File(tempDir, "cap_instances.json")
        val capStore = InstanceRegistryStore(file = capFile)
        for (i in 1 until InstanceRegistryStore.MAX_INSTANCES) {
            val inst = companyInstance("https://c$i.corp.example", "inst-cap-$i", "0.1.0")
            capStore.upsert(inst, select = (i == InstanceRegistryStore.MAX_INSTANCES - 1))
        }
        assertEquals(InstanceRegistryStore.MAX_INSTANCES, capStore.currentState.instances.size)
        val activeBeforeCap = capStore.activeInstance.key
        assertTrue(
            runCatching {
                capStore.upsert(companyInstance("https://overflow.corp.example", "inst-cap-overflow", "0.1.0"))
            }.isFailure,
        )
        val reloadedCap = InstanceRegistryStore(file = capFile)
        assertEquals(activeBeforeCap, reloadedCap.activeInstance.key)
        assertFalse(reloadedCap.activeInstance.isOfficial)

        // 6. Leaving/removing company A with an immutable per-scope policy revokes token ONLY on A
        //    even after registry has already switched to official or removed A.
        val revokeFile = File(tempDir, "revoke_instances.json")
        val revokeStore = InstanceRegistryStore(file = revokeFile)
        val companyA = companyInstance("https://alpha.corp.example", "inst-revoke-a", "0.1.0")
        revokeStore.upsert(companyA, select = true)
        val revokedUrls = CopyOnWriteArrayList<String>()
        val scopeAPolicy = InstancePolicyEvaluator.evaluate(companyA, "0.10.0", now)
        val immutableFetcherA = InstanceEgressGuard.wrapFetcher(
            delegate = AccountHttpFetcher { req ->
                val uri = URI(req.url)
                when (uri.path) {
                    "/api/oauth/token" -> AccountHttpResponse(200, """{"access_token":"tok-a-99","expires_in":900}""".toByteArray())
                    "/api/v1/me" -> AccountHttpResponse(200, """{"instanceId":"inst-revoke-a","account":{"id":"u1"}}""".toByteArray())
                    "/api/oauth/revoke" -> {
                        revokedUrls.add(req.url)
                        AccountHttpResponse(200, ByteArray(0))
                    }
                    else -> AccountHttpResponse(404, ByteArray(0))
                }
            },
            category = EgressCategory.ACCOUNT,
            instanceProvider = { companyA },
            policyProvider = { scopeAPolicy },
        )
        val acctA = YuyuAccount(
            service = AccountService(
                baseUrl = companyA.origin,
                fetcher = immutableFetcherA,
                nowMs = { now },
                instanceMode = InstanceMode.SELF_HOSTED,
                expectedInstanceId = companyA.instanceId,
                endpoints = companyA.discovery!!.endpoints,
                oidcStartPath = companyA.discovery!!.oidcProvider!!.start,
            ),
            store = AccountStore(MemorySecretStore()),
            client = testClientInfo,
            instanceKey = companyA.key,
            nowMs = { now },
        )
        assertTrue(
            acctA.signIn { authUrl ->
                val st = YuyuAccount.parseQueryParams(authUrl)["state"]
                "${AccountService.DEFAULT_REDIRECT_URI}?code=ok&state=$st${from(companyA.origin)}"
            } is AccountStatus.SignedIn,
        )
        // Simulate registry already removing company A before outgoing scope finishes revoke.
        revokeStore.remove(companyA.key)
        assertTrue(revokeStore.activeInstance.isOfficial)
        acctA.clearInMemoryForSwitch()
        assertEquals(listOf("https://alpha.corp.example/api/oauth/revoke"), revokedUrls)
        assertEquals(SignedOutReason.EXPIRED, (acctA.status.value as AccountStatus.SignedOut).reason)
    }

    @Test
    fun `only an explicit choice ends the recovery state`(@TempDir tempDir: File) {
        val file = File(tempDir, "server_instances.json")
        val alpha = companyInstance("https://alpha.corp.example", "inst-recovery-a", "0.1.0")
        val beta = companyInstance("https://beta.corp.example", "inst-recovery-b", "0.1.0")
        InstanceRegistryStore(file).apply {
            upsert(alpha)
            upsert(beta)
        }
        // The record of the server that was in use is gone, the others are still readable.
        file.writeText(file.readText().replace("\"activeKey\":\"official\"", "\"activeKey\":\"inst_deadbeef00112233\""))
        val damaged = InstanceRegistryStore(file)
        assertTrue(damaged.activeInstance.isRecoveryBlocked)

        assertEquals(alpha.key, damaged.remove(alpha.key)?.key)
        assertTrue(damaged.activeInstance.isRecoveryBlocked, "removing another server ended the recovery state")
        assertTrue(InstanceRegistryStore(file).activeInstance.isRecoveryBlocked, "a restart ended the recovery state")

        assertThrows(IllegalStateException::class.java) { damaged.upsert(alpha) }
        assertTrue(alpha.key in InstanceRegistryStore(file).currentState.removedKeys)
        damaged.forgetRemoved(alpha.key)
        damaged.upsert(alpha)
        assertTrue(InstanceRegistryStore(file).activeInstance.isRecoveryBlocked)

        assertEquals(beta.key, damaged.select(beta.key)?.key)
        assertEquals(beta.key, InstanceRegistryStore(file).activeInstance.key)
    }

    @Test
    fun `hearing from a server neither selects it nor ends the recovery state`(@TempDir tempDir: File) {
        val file = File(tempDir, "server_instances.json")
        val alpha = companyInstance("https://alpha.corp.example", "inst-answer-a", "0.1.0", InstancePolicyDocument(version = 5))
        val answer = checkNotNull(alpha.discovery).copy(name = "Renamed", policy = InstancePolicyDocument(version = 3))
        val registry = InstanceRegistryStore(file).apply { upsert(alpha) }

        assertEquals("Renamed", registry.recordAnswer(alpha.key, answer, nowMs = 2_000L)?.name)
        assertTrue(registry.activeInstance.isOfficial)
        assertEquals(5L, registry.findByKey(alpha.key)?.lastPolicyVersion, "an older policy took over")
        assertThrows(InstanceIdentityMismatchException::class.java) {
            registry.recordAnswer(alpha.key, answer.copy(instanceId = "inst-answer-b"), nowMs = 3_000L)
        }
        assertEquals("inst-answer-a", registry.findByKey(alpha.key)?.instanceId)

        file.writeText(file.readText().replace("\"activeKey\":\"official\"", "\"activeKey\":\"inst_deadbeef00112233\""))
        val damaged = InstanceRegistryStore(file)
        assertEquals(4_000L, damaged.recordAnswer(alpha.key, answer, nowMs = 4_000L)?.lastVerifiedAtMs)
        assertTrue(damaged.activeInstance.isRecoveryBlocked)
        assertTrue(InstanceRegistryStore(file).activeInstance.isRecoveryBlocked, "a restart ended the recovery state")
    }

    @Test
    fun companyRelayWithoutPolicyIsBlocked() = checkCompanyRelayDenied(null)

    @Test
    fun companyRelayWithoutServerListCannotUseTheDeviceList() =
        checkCompanyRelayDenied(InstancePolicyDocument.fromJson(Json.parseToJsonElement("""{"policyVersion":1}"""))!!)

    @Test
    fun companyRelayWithAnEmptyListIsBlocked() =
        checkCompanyRelayDenied(InstancePolicyDocument(allowedRelayOrigins = emptyList()))

    private fun checkCompanyRelayDenied(document: InstancePolicyDocument?) {
        val origin = "https://relay.corp.example"
        val company = companyInstance("https://company.example", "inst-company", "0.1.0", document)
        for (managed in listOf(null, ManagedInstancePolicy(InstancePolicyDocument(allowedRelayOrigins = listOf(origin))))) {
            val policy = InstancePolicyEvaluator.evaluate(company, "0.10.0", 1_750_000_000_000L, managed)
            for (signedIn in listOf(false, true)) {
                assertEquals(
                    EgressDecision.Blocked(EgressBlockReason.RELAY_NOT_ALLOWED),
                    InstanceEgressGuard.check("$origin/v1/hosts", EgressCategory.RELAY, company, policy, signedIn),
                )
            }
            assertEquals(emptySet<String>(), policy.allowedRelayOrigins)
            assertTrue(policy.canOperate)
        }
    }

    @Test
    fun companyRelayFromAnOldPairingCannotReconnectWithoutAList(@TempDir folder: File) {
        val records = File(folder, "server_instances.json")
        val company = companyInstance("https://company.example", "inst-company", "0.1.0")
        InstanceRegistryStore(records).upsert(company)
        val restored = checkNotNull(InstanceRegistryStore(records).findByKey(company.key))
        val policy = InstancePolicyEvaluator.evaluate(restored, "0.10.0", 1_750_000_000_000L)
        var opened = false
        val reconnect = InstanceEgressGuard.guardRelaySockets({ restored }, { policy }, { false }) { _, _ ->
            opened = true
            error("contacted the old relay")
        }
        val failure = assertThrows(InstanceEgressBlockedException::class.java) {
            reconnect("wss://relay.corp.example/v1/join", null)
        }
        assertEquals(EgressBlockReason.RELAY_NOT_ALLOWED, failure.reason)
        assertFalse(opened)
    }

    @Test
    fun companyRelayRequiresServerListAtDiscoveryAndReconnect() {
        val origin = "https://relay.corp.example:8443"
        val other = "https://other.corp.example"
        val discovery = "$origin/v1/hosts"
        val join = "wss://relay.corp.example:8443/v1/join"
        val company = companyInstance("https://company.example", "company", "0.1.0")
        fun policy(list: List<String>?, managed: List<String>? = null) = InstancePolicyEvaluator.evaluate(
            companyInstance("https://company.example", "company", "0.1.0", InstancePolicyDocument(allowedRelayOrigins = list)),
            "0.10.0", 1_750_000_000_000L, ManagedInstancePolicy(InstancePolicyDocument(allowedRelayOrigins = managed)),
        )
        var current = policy(listOf(origin, other), listOf(origin))
        var opens = 0
        var signedIn = true
        val dial = InstanceEgressGuard.guardRelaySockets({ company }, { current }, { signedIn }) { _, _ ->
            opens++
            error("fake socket")
        }
        fun allows(url: String) = InstanceEgressGuard.check(url, EgressCategory.RELAY, company, current) is EgressDecision.Allowed
        assertTrue(allows(discovery))
        assertFalse(allows(other))
        assertThrows(IllegalStateException::class.java) { dial(join, null) }
        assertEquals(1, opens)
        for (origins in listOf(null, emptyList(), listOf(other))) {
            current = policy(origins)
            assertEquals(origins.orEmpty().toSet(), current.allowedRelayOrigins)
            assertFalse(allows(discovery))
            assertThrows(InstanceEgressBlockedException::class.java) { dial(join, null) }
        }
        current = policy(null, listOf(origin))
        assertFalse(allows(discovery))
        assertThrows(InstanceEgressBlockedException::class.java) { dial(join, null) }
        assertEquals(1, opens)
        // Local pairing also requires the server's permission, even with a device list.
        signedIn = false
        assertThrows(InstanceEgressBlockedException::class.java) { dial(join, null) }
        assertEquals(1, opens)
        current = policy(listOf(origin))
        assertThrows(IllegalStateException::class.java) { dial(join, null) }
        assertEquals(2, opens)
        current = policy(emptyList())
        assertThrows(InstanceEgressBlockedException::class.java) { dial(join, null) }
        assertEquals(2, opens)
        val personal = ServerInstance.official()
        val personalPolicy = InstancePolicyEvaluator.evaluate(personal, "0.10.0", 1_750_000_000_000L)
        assertTrue(InstanceEgressGuard.check(discovery, EgressCategory.RELAY, personal, personalPolicy) is EgressDecision.Allowed)
    }

    @Test
    fun `a link leaves the app only where the server in use allows it`() {
        val official = ServerInstance.official()
        val company = companyInstance("https://yuyu.corp.example", "inst-links", "0.1.0")
        fun opens(url: String, instance: ServerInstance, managed: ManagedInstancePolicy? = null): Boolean {
            val policy = InstancePolicyEvaluator.evaluate(instance, "0.10.0", 1_750_000_000_000L, managed)
            return InstanceEgressGuard.canOpenLink(url, instance, policy)
        }
        // The system takes links that this app would never request itself.
        for (url in listOf("https://example.com/a|b", "http://example.com", "mailto:team@example.com")) {
            assertTrue(opens(url, official), url)
            assertFalse(opens(url, company), url)
        }
        assertTrue(opens("https://yuyu.corp.example/docs", company))
        assertFalse(opens("https://yuyu.corp.example.example.com/docs", company))
        assertFalse(opens("https://code.anzhiyu.com/docs/relay/", company))

        val unreadable = ManagedInstancePolicy(isUnreadable = true)
        assertFalse(opens("https://example.com", official, unreadable))
        assertFalse(opens("https://yuyu.corp.example/docs", company, unreadable))
    }

    @Test
    fun `a locked device still ends a company session and sends nothing else`() = runBlocking {
        val company = companyInstance("https://yuyu.corp.example", "inst-locked", "0.1.0")
        val sent = CopyOnWriteArrayList<String>()
        val fetcher = InstanceEgressGuard.wrapFetcher(
            delegate = AccountHttpFetcher { req ->
                sent.add(req.url)
                AccountHttpResponse(200, ByteArray(0))
            },
            category = EgressCategory.ACCOUNT,
            instanceProvider = { company },
            policyProvider = {
                InstancePolicyEvaluator.evaluate(
                    company,
                    "0.10.0",
                    1_750_000_000_000L,
                    ManagedInstancePolicy(isUnreadable = true),
                )
            },
        )
        val revoke = "https://yuyu.corp.example/api/oauth/revoke"
        fetcher.fetch(AccountHttpRequest(revoke, method = "POST"))
        for (url in listOf(
            "https://yuyu.corp.example/api/oauth/token",
            "https://yuyu.corp.example/api/v1/me",
            "$revoke/more",
            "https://other.example/api/oauth/revoke",
        )) {
            assertThrows(InstanceEgressBlockedException::class.java) {
                runBlocking { fetcher.fetch(AccountHttpRequest(url, method = "POST")) }
            }
        }
        assertEquals(listOf(revoke), sent)
    }

    @Test
    fun `a renewed certificate keeps the company sign-in`() = runBlocking {
        val company = companyInstance("https://yuyu.corp.example", "inst-renewed", "0.1.0")
        val secrets = MemorySecretStore()
        val sent = CopyOnWriteArrayList<String>()
        fun openAccount() = YuyuAccount(
            service = fakeSelfHostedService(company, onRequest = { sent.add(it) }),
            store = AccountStore(secrets),
            client = testClientInfo,
            instanceKey = company.key,
        )
        val account = openAccount()
        assertTrue(
            account.signIn { authUrl ->
                val state = YuyuAccount.parseQueryParams(authUrl)["state"]
                "${AccountService.DEFAULT_REDIRECT_URI}?code=ok&state=$state${from(company.origin)}"
            } is AccountStatus.SignedIn,
        )
        sent.clear()

        account.clearInMemoryForSwitch(keepSignIn = true)
        assertEquals(emptyList<String>(), sent.toList(), "the sign-in was given up")
        assertTrue(openAccount().status.value is AccountStatus.SignedIn)

        account.clearInMemoryForSwitch()
        assertEquals(listOf("https://yuyu.corp.example/api/oauth/revoke"), sent.toList())
        assertFalse(openAccount().status.value is AccountStatus.SignedIn)
    }

    @Test
    fun `a browser callback belongs only to the server whose sign-in it ends`() = runBlocking {
        val company = companyInstance("https://yuyu.corp.example", "inst-callback", "0.1.0")
        val secrets = MemorySecretStore()
        val account = YuyuAccount(
            service = fakeSelfHostedService(company),
            store = AccountStore(secrets),
            client = testClientInfo,
            instanceKey = company.key,
        )
        val page = CompletableDeferred<String>()
        val signIn = launch {
            account.signIn { authUrl ->
                page.complete(authUrl)
                awaitCancellation()
            }
        }
        val state = YuyuAccount.parseQueryParams(page.await())["state"]
        val callback = "${AccountService.DEFAULT_REDIRECT_URI}?code=ok"

        // The app may be gone by the time the browser comes back, so only the stores can tell.
        assertTrue(AccountStore(secrets).awaitsCallback("$callback&state=$state"))
        assertFalse(AccountStore(secrets).awaitsCallback("$callback&state=other"))
        assertFalse(AccountStore(secrets).awaitsCallback(callback))
        assertFalse(AccountStore(MemorySecretStore()).awaitsCallback("$callback&state=$state"))
        signIn.cancel()
    }

    /** What a callback says of the server it is from. */
    private fun from(origin: String): String = "&iss=" + URLEncoder.encode(origin, "UTF-8")

    private fun fakeSelfHostedService(instance: ServerInstance, onRequest: (url: String) -> Unit = {}): AccountService =
        AccountService(
            baseUrl = instance.origin,
            fetcher = AccountHttpFetcher { req ->
                onRequest(req.url)
                when (URI(req.url).path) {
                    "/api/oauth/token" -> AccountHttpResponse(
                        statusCode = 200,
                        body = """{"access_token":"tok-${instance.instanceId}","expires_in":900}""".toByteArray(),
                    )
                    "/api/v1/me" -> AccountHttpResponse(
                        statusCode = 200,
                        body = """{"instanceId":"${instance.instanceId}","account":{"id":"user-${instance.instanceId}"}}""".toByteArray(),
                    )
                    else -> AccountHttpResponse(200, ByteArray(0))
                }
            },
            instanceMode = InstanceMode.SELF_HOSTED,
            expectedInstanceId = instance.instanceId,
            oidcStartPath = "/api/auth/oidc/start",
        )

    private fun companyInstance(
        origin: String,
        instanceId: String,
        minimumClientVersion: String,
        policy: InstancePolicyDocument? = null,
    ): ServerInstance = ServerInstance(
        key = ServerInstance.deriveCompanyKey(origin, instanceId),
        instanceId = instanceId,
        origin = origin,
        mode = InstanceMode.SELF_HOSTED,
        name = "Company",
        discovery = InstanceDiscovery(
            schemaVersion = 1,
            instanceId = instanceId,
            mode = InstanceMode.SELF_HOSTED,
            name = "Company",
            identityProviders = listOf(
                InstanceIdentityProvider("oidc", "https://sso.company.example", "/api/auth/oidc/start"),
            ),
            endpoints = InstanceEndpoints(
                account = origin,
                token = "/api/oauth/token",
                revoke = "/api/oauth/revoke",
                me = "/api/v1/me",
            ),
            minimumClientVersion = minimumClientVersion,
            modules = listOf("account"),
            egress = InstanceEgress.INTERNAL,
            recovery = InstanceRecoveryPolicy.MEMBERS_ONLY,
            policy = policy,
        ),
    )
}
