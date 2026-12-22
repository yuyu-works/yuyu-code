package com.anzhiyu.yuyucode.kit.instance

import com.anzhiyu.yuyucode.kit.remote.RelayPin
import kotlinx.coroutines.runBlocking
import okhttp3.Request
import org.bouncycastle.asn1.ASN1EncodableVector
import org.bouncycastle.asn1.ASN1Integer
import org.bouncycastle.asn1.DERBitString
import org.bouncycastle.asn1.DEROctetString
import org.bouncycastle.asn1.DERSequence
import org.bouncycastle.asn1.pkcs.PKCSObjectIdentifiers
import org.bouncycastle.asn1.x500.X500Name
import org.bouncycastle.asn1.x509.AlgorithmIdentifier
import org.bouncycastle.asn1.x509.Extension
import org.bouncycastle.asn1.x509.ExtensionsGenerator
import org.bouncycastle.asn1.x509.GeneralName
import org.bouncycastle.asn1.x509.GeneralNames
import org.bouncycastle.asn1.x509.SubjectPublicKeyInfo
import org.bouncycastle.asn1.x509.Time
import org.bouncycastle.asn1.x509.V3TBSCertificateGenerator
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertThrows
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.io.ByteArrayInputStream
import java.math.BigInteger
import java.net.InetAddress
import java.security.KeyPair
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.Signature
import java.security.cert.CertificateFactory
import java.security.cert.X509Certificate
import java.util.Date
import java.util.concurrent.atomic.AtomicReference
import javax.net.ssl.KeyManagerFactory
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLServerSocket
import kotlin.concurrent.thread

class InstanceCertificateTest {

    @Test
    fun `formats SHA-256 fingerprints into 4-char groups across 2 lines and compares constant-time`() {
        val raw = "4f8a91c27e30b518c2a019f4e01b3d7a8b124d6e9f2c7103e56a41b8902d7c41"
        val lines = FingerprintFormat.formatLines(raw)
        assertEquals(2, lines.size)
        assertEquals("4f8a 91c2 7e30 b518 c2a0 19f4 e01b 3d7a", lines[0])
        assertEquals("8b12 4d6e 9f2c 7103 e56a 41b8 902d 7c41", lines[1])

        // Accepts spaces, colons, dashes, uppercase, and sha256: prefix.
        assertEquals(
            FingerprintMatchResult.MATCH,
            FingerprintFormat.compareUserInput("SHA256:${raw.uppercase().chunked(2).joinToString(":")}", raw),
        )
        assertEquals(
            FingerprintMatchResult.MATCH,
            FingerprintFormat.compareUserInput("${lines[0]}\n${lines[1]}", raw),
        )
        assertEquals(
            FingerprintMatchResult.MISMATCH,
            FingerprintFormat.compareUserInput("0" + raw.drop(1), raw),
        )
        assertEquals(
            FingerprintMatchResult.INVALID_FORMAT,
            FingerprintFormat.compareUserInput("4f8a 91c2", raw),
        )
        assertEquals(
            FingerprintMatchResult.EMPTY,
            FingerprintFormat.compareUserInput("   ", raw),
        )
    }

    @Test
    fun `certificate verifier requires out-of-band fingerprint for self-signed and changed certs and rejects invalid certs`() {
        val now = 1_750_000_000_000L
        val fpA = "a".repeat(64)
        val fpB = "b".repeat(64)
        val selfSigned = CertificateInfo(
            host = "yuyu.company.example",
            port = 443,
            fingerprintSha256 = fpA,
            spkiPinSha256 = "spki-a-pin",
            subject = "CN=yuyu.company.example",
            issuer = "CN=Company Internal Root CA, O=Company",
            sanDnsNames = listOf("yuyu.company.example"),
            notBeforeMs = now - 86_400_000L,
            notAfterMs = now + 86_400_000L * 365,
            systemTrusted = false,
            hostnameMatches = true,
        )

        // First self-signed connection: requires IT fingerprint match; cannot proceed silently.
        val firstEval = CertificateVerifier.evaluate(selfSigned, previousTrust = null, nowMs = now)
        assertTrue(firstEval.isTechnicallyValid)
        assertEquals(CertificateComparison.FirstTrust, firstEval.comparison)
        assertTrue(firstEval.requiresFingerprintConfirmation)
        assertFalse(firstEval.canProceedSilently)
        assertFalse(firstEval.canConfirmTrust(""))
        assertFalse(firstEval.canConfirmTrust(fpB))
        assertTrue(firstEval.canConfirmTrust(fpA))

        // After user trusts fpA, re-observing fpA allows silent proceed.
        val trustA = CertificateTrustRecord.fromObserved(selfSigned, "yuyu.company.example", confirmedAtMs = now)
        val sameEval = CertificateVerifier.evaluate(selfSigned, previousTrust = trustA, nowMs = now)
        assertEquals(CertificateComparison.MatchesPrevious, sameEval.comparison)
        assertTrue(sameEval.canProceedSilently)
        assertFalse(sameEval.requiresFingerprintConfirmation)

        // When server rotates/changes to fpB (even if system-trusted!), verifier flags Changed and blocks silent proceed.
        val rotated = selfSigned.copy(
            fingerprintSha256 = fpB,
            spkiPinSha256 = "spki-b-pin",
            systemTrusted = true,
        )
        val changedEval = CertificateVerifier.evaluate(rotated, previousTrust = trustA, nowMs = now)
        assertTrue(changedEval.isChangedFromPrevious)
        assertFalse(changedEval.canProceedSilently)
        assertTrue(changedEval.requiresFingerprintConfirmation)
        assertFalse(changedEval.canConfirmTrust(fpA))
        assertTrue(changedEval.canConfirmTrust(fpB))

        // Hostname mismatch and expired certs are ALWAYS rejected even if user types the matching fingerprint.
        val badHost = selfSigned.copy(hostnameMatches = false)
        val badHostEval = CertificateVerifier.evaluate(badHost, previousTrust = null, nowMs = now)
        assertFalse(badHostEval.isTechnicallyValid)
        assertTrue(CertificateProblem.HOSTNAME_MISMATCH in badHostEval.problems)
        assertFalse(badHostEval.canConfirmTrust(fpA))

        val expired = selfSigned.copy(notAfterMs = now - 1_000L)
        val expiredEval = CertificateVerifier.evaluate(expired, previousTrust = null, nowMs = now)
        assertFalse(expiredEval.isTechnicallyValid)
        assertTrue(CertificateProblem.EXPIRED in expiredEval.problems)
        assertFalse(expiredEval.canConfirmTrust(fpA))

        val future = selfSigned.copy(notBeforeMs = now + 60_000L)
        val futureEval = CertificateVerifier.evaluate(future, previousTrust = null, nowMs = now)
        assertFalse(futureEval.isTechnicallyValid)
        assertTrue(CertificateProblem.NOT_YET_VALID in futureEval.problems)
        assertFalse(futureEval.canConfirmTrust(fpA))
    }

    @Test
    fun `real TLS loopback probe, pinned discovery, cert-change rejection, and redirect rejection`() = runBlocking {
        val certA = generateSelfSignedCert(ipSan = "127.0.0.1", commonName = "127.0.0.1")
        val certB = generateSelfSignedCert(ipSan = "127.0.0.1", commonName = "127.0.0.1")

        // 1. Start loopback HTTPS server with certA returning valid discovery JSON.
        val serverA = startLoopbackHttpsServer(certA) { path, port ->
            val origin = "https://127.0.0.1:$port"
            when (path) {
                "/api/v1/instance" -> 200 to """
                    {
                      "schemaVersion": 1,
                      "instanceId": "loopback-uuid-1001",
                      "mode": "self-hosted",
                      "name": "Loopback Corp",
                      "identityProviders": [{"type":"oidc","issuer":"https://sso.loopback.example","start":"/api/auth/oidc/start"}],
                      "endpoints": {"account":"$origin","token":"/api/oauth/token","revoke":"/api/oauth/revoke","me":"/api/v1/me"},
                      "minimumClientVersion": "0.1.0",
                      "modules": ["account"],
                      "egress": "internal",
                      "recovery": "members-only"
                    }
                """.trimIndent()
                else -> 404 to "{}"
            }
        }
        try {
            val originA = "https://127.0.0.1:${serverA.port}"
            val probe = InstanceCertificateProbe.probe(originA)
            assertTrue(probe is CertificateProbeResult.Observed, "Probe failed: $probe")
            val observedA = (probe as CertificateProbeResult.Observed).certificate
            assertEquals(FingerprintFormat.sha256Hex(certA.cert.encoded), observedA.fingerprintSha256)
            assertTrue(observedA.hostnameMatches)
            assertFalse(observedA.systemTrusted)

            val trustA = CertificateTrustRecord.fromObserved(observedA, "127.0.0.1:${serverA.port}", System.currentTimeMillis())

            // Pinned discovery succeeds with matching trustA.
            val clientA = InstanceTlsClientFactory.createClient(origin = originA, trust = trustA)
            val discResult = InstanceDiscoveryClient.fetch(originA, InstanceTlsClientFactory.fetcherFor(clientA))
            assertTrue(discResult is InstanceDiscoveryResult.Success, "Expected discovery success, got $discResult")
            assertEquals("Loopback Corp", (discResult as InstanceDiscoveryResult.Success).discovery.name)

            // Now connect with a trust record pinned to certB -> MUST fail with CertificateChanged!
            val wrongTrust = trustA.copy(
                fingerprintSha256 = FingerprintFormat.sha256Hex(certB.cert.encoded),
                spkiPinSha256 = RelayPin.pin(certB.cert),
            )
            val driftObserved = AtomicReference<CertificateInfo?>(null)
            val pinnedClient = InstanceTlsClientFactory.createClient(
                origin = originA,
                trust = wrongTrust,
                onCertificateChanged = { _, observed -> driftObserved.set(observed) },
            )
            val thrown = assertThrows(Throwable::class.java) {
                pinnedClient.newCall(Request.Builder().url("$originA/api/v1/instance").build()).execute().close()
            }
            assertNotNull(driftObserved.get(), "Expected certificate change callback to fire; thrown=$thrown")
            assertEquals(observedA.fingerprintSha256, driftObserved.get()!!.fingerprintSha256)

            val driftDisc = InstanceDiscoveryClient.fetch(originA, InstanceTlsClientFactory.fetcherFor(pinnedClient))
            assertTrue(driftDisc is InstanceDiscoveryResult.CertificateChanged, "Expected CertificateChanged, got $driftDisc")

            // Managed lockedCertificateSha256 MUST reject certA at runtime even when saved trustA matches certA!
            val managedMismatchClient = InstanceTlsClientFactory.createClient(
                origin = originA,
                trust = trustA,
                requiredCertificateSha256 = FingerprintFormat.sha256Hex(certB.cert.encoded),
            )
            val managedDisc = InstanceDiscoveryClient.fetch(originA, InstanceTlsClientFactory.fetcherFor(managedMismatchClient))
            assertTrue(
                managedDisc is InstanceDiscoveryResult.CertificateChanged,
                "Managed lockedCertificateSha256 must enforce pin on every request even if saved trust matches; got $managedDisc",
            )
        } finally {
            serverA.close()
        }

        // 2. Redirect during discovery must be rejected.
        val redirectServer = startLoopbackHttpsServer(certA) { _, _ ->
            302 to "https://evil.example/api/v1/instance"
        }
        try {
            val originR = "https://127.0.0.1:${redirectServer.port}"
            val observed = (InstanceCertificateProbe.probe(originR) as CertificateProbeResult.Observed).certificate
            val trustR = CertificateTrustRecord.fromObserved(observed, "127.0.0.1:${redirectServer.port}", System.currentTimeMillis())
            val clientR = InstanceTlsClientFactory.createClient(origin = originR, trust = trustR)
            val res = InstanceDiscoveryClient.fetch(originR, InstanceTlsClientFactory.fetcherFor(clientR))
            assertEquals(InstanceDiscoveryResult.RedirectRejected, res)
        } finally {
            redirectServer.close()
        }
    }

    private data class CertBundle(val keyPair: KeyPair, val cert: X509Certificate)

    private class LoopbackHttpsServer(
        private val socket: SSLServerSocket,
        private val worker: Thread,
    ) {
        val port: Int get() = socket.localPort
        fun close() {
            runCatching { socket.close() }
            worker.join(1_500L)
        }
    }

    private fun startLoopbackHttpsServer(
        bundle: CertBundle,
        handler: (path: String, port: Int) -> Pair<Int, String>,
    ): LoopbackHttpsServer {
        val ks = KeyStore.getInstance(KeyStore.getDefaultType()).apply {
            load(null, null)
            setKeyEntry("server", bundle.keyPair.private, charArrayOf(), arrayOf(bundle.cert))
        }
        val kmf = KeyManagerFactory.getInstance(KeyManagerFactory.getDefaultAlgorithm()).apply {
            init(ks, charArrayOf())
        }
        val sslContext = SSLContext.getInstance("TLS").apply {
            init(kmf.keyManagers, null, null)
        }
        val serverSocket = sslContext.serverSocketFactory
            .createServerSocket(0, 16, InetAddress.getByName("127.0.0.1")) as SSLServerSocket
        val port = serverSocket.localPort
        val worker = thread(isDaemon = true, name = "test-loopback-https-$port") {
            while (!serverSocket.isClosed) {
                val client = runCatching { serverSocket.accept() }.getOrNull() ?: break
                runCatching {
                    client.use { sock ->
                        sock.soTimeout = 3_000
                        val reader = sock.inputStream.bufferedReader(Charsets.UTF_8)
                        val reqLine = reader.readLine() ?: return@use
                        val path = reqLine.split(" ").getOrNull(1) ?: "/"
                        while (true) {
                            val line = reader.readLine() ?: break
                            if (line.isEmpty()) break
                        }
                        val (status, payload) = handler(path, port)
                        val out = sock.outputStream
                        if (status in 300..399) {
                            val header = "HTTP/1.1 $status Found\r\nLocation: $payload\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                            out.write(header.toByteArray(Charsets.UTF_8))
                        } else {
                            val bodyBytes = payload.toByteArray(Charsets.UTF_8)
                            val header = "HTTP/1.1 $status OK\r\nContent-Type: application/json\r\nContent-Length: ${bodyBytes.size}\r\nConnection: close\r\n\r\n"
                            out.write(header.toByteArray(Charsets.UTF_8))
                            out.write(bodyBytes)
                        }
                        out.flush()
                    }
                }
            }
        }
        return LoopbackHttpsServer(serverSocket, worker)
    }

    /** Generates a self-signed X.509 v3 certificate with IP SAN using bcprov ASN.1 primitives. */
    private fun generateSelfSignedCert(ipSan: String, commonName: String): CertBundle {
        val kpg = KeyPairGenerator.getInstance("RSA").apply { initialize(2048) }
        val kp = kpg.generateKeyPair()
        val now = System.currentTimeMillis()
        val subject = X500Name("CN=$commonName, O=Yuyu Test Corp")
        val sigAlg = AlgorithmIdentifier(PKCSObjectIdentifiers.sha256WithRSAEncryption)

        val extGen = ExtensionsGenerator()
        val ipBytes = InetAddress.getByName(ipSan).address
        val san = GeneralNames(GeneralName(GeneralName.iPAddress, DEROctetString(ipBytes)))
        extGen.addExtension(Extension.subjectAlternativeName, false, san)

        val tbsGen = V3TBSCertificateGenerator().apply {
            setSerialNumber(ASN1Integer(BigInteger.valueOf(now + System.nanoTime())))
            setSignature(sigAlg)
            setIssuer(subject)
            setSubject(subject)
            setStartDate(Time(Date(now - 3_600_000L)))
            setEndDate(Time(Date(now + 86_400_000L * 30)))
            setSubjectPublicKeyInfo(SubjectPublicKeyInfo.getInstance(kp.public.encoded))
            setExtensions(extGen.generate())
        }
        val tbs = tbsGen.generateTBSCertificate()
        val signer = Signature.getInstance("SHA256withRSA").apply {
            initSign(kp.private)
            update(tbs.encoded)
        }
        val sigBytes = signer.sign()
        val fullCert = ASN1EncodableVector().apply {
            add(tbs)
            add(sigAlg)
            add(DERBitString(sigBytes))
        }
        val der = DERSequence(fullCert).encoded
        val x509 = CertificateFactory.getInstance("X.509")
            .generateCertificate(ByteArrayInputStream(der)) as X509Certificate
        return CertBundle(kp, x509)
    }

    @Test
    fun `fingerprint normalizer extracts OpenSSL and IT setup text formats cleanly`() {
        val hex = "b1d40e976c2f83a51c7a08f25db3e6c14a9072ee3f18c5d7b06a29e481fd570c"
        val colonUpper = hex.uppercase().chunked(2).joinToString(":")

        assertEquals(hex, FingerprintFormat.normalizeInput("SHA256 Fingerprint=$colonUpper"))
        assertEquals(hex, FingerprintFormat.normalizeInput("SHA-256 Fingerprint: $colonUpper"))
        assertEquals(
            hex,
            FingerprintFormat.normalizeInput("""{"origin":"https://yuyu.corp.example","sha256":"$colonUpper"}"""),
        )
        assertEquals(
            hex,
            FingerprintFormat.normalizeInput("server=https://yuyu.corp.example\nfingerprint=$hex"),
        )
        assertEquals(
            "b1d4 0e97 6c2f 83a5 1c7a 08f2 5db3 e6c1 4a90 72ee 3f18 c5d7 b06a 29e4 81fd 570c",
            FingerprintFormat.formatGrouped("SHA256 Fingerprint=$colonUpper"),
        )
        assertEquals(FingerprintMatchResult.INVALID_FORMAT, FingerprintFormat.compareUserInput("not a fingerprint", hex))
        assertEquals(FingerprintMatchResult.MATCH, FingerprintFormat.compareUserInput("SHA256 Fingerprint=$colonUpper", hex))
    }

    @Test
    fun `what the certificate page copies is never taken for the fingerprint from IT`() {
        val now = 1_750_000_000_000L
        val observed = CertificateInfo(
            host = "yuyu.corp.example",
            port = 443,
            fingerprintSha256 = "b1d40e976c2f83a51c7a08f25db3e6c14a9072ee3f18c5d7b06a29e481fd570c",
            spkiPinSha256 = "spki",
            subject = "CN=yuyu.corp.example",
            issuer = "CN=yuyu.corp.example",
            notBeforeMs = now - 1,
            notAfterMs = now + 1,
            systemTrusted = false,
            hostnameMatches = true,
        )
        val evaluation = CertificateVerifier.evaluate(observed, previousTrust = null, nowMs = now)

        assertFalse(evaluation.canConfirmTrust(observed.copyText()))
        assertFalse(evaluation.canConfirmTrust("Is this right?\n${observed.copyText()}\nThanks"))
        assertTrue(evaluation.canConfirmTrust(observed.fingerprintSha256))
    }
}
