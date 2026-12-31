package com.anzhiyu.yuyucode.kit.instance

import com.anzhiyu.yuyucode.kit.account.AccountHttpFetcher
import com.anzhiyu.yuyucode.kit.account.AccountHttpRequest
import com.anzhiyu.yuyucode.kit.account.AccountHttpResponse
import com.anzhiyu.yuyucode.kit.remote.RelayPin
import com.anzhiyu.yuyucode.kit.remote.executeCancellable
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import okhttp3.MediaType.Companion.toMediaTypeOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.internal.tls.OkHostnameVerifier
import java.io.IOException
import java.net.InetSocketAddress
import java.net.Socket
import java.security.KeyStore
import java.security.SecureRandom
import java.security.cert.CertificateException
import java.security.cert.X509Certificate
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicLong
import javax.net.ssl.HostnameVerifier
import javax.net.ssl.SNIHostName
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLEngine
import javax.net.ssl.SSLParameters
import javax.net.ssl.SSLSocket
import javax.net.ssl.TrustManager
import javax.net.ssl.TrustManagerFactory
import javax.net.ssl.X509ExtendedTrustManager
import javax.net.ssl.X509TrustManager

/** Raised when a pinned or previously confirmed server presents a different leaf certificate. */
class InstanceCertificateChangedException(
    val host: String,
    val previous: CertificateTrustRecord,
    val current: CertificateInfo,
) : CertificateException("Server certificate for $host changed from previously confirmed fingerprint")

/** Result of probing a server's TLS certificate without sending any HTTP request or credentials. */
sealed class CertificateProbeResult {
    data class Observed(val certificate: CertificateInfo) : CertificateProbeResult()
    data class Failed(val message: String, val cause: Throwable? = null) : CertificateProbeResult()
}

/** Result of fetching and validating `GET /api/v1/instance`. */
sealed class InstanceDiscoveryResult {
    data class Success(
        val discovery: InstanceDiscovery,
        internal val requestNumber: Long = InstanceDiscoveryClient.nextRequestNumber(),
    ) : InstanceDiscoveryResult()
    data object RedirectRejected : InstanceDiscoveryResult()
    data class HttpError(val statusCode: Int) : InstanceDiscoveryResult()
    data class InvalidDocument(val error: DiscoveryError) : InstanceDiscoveryResult()
    data class CertificateChanged(val previous: CertificateTrustRecord, val current: CertificateInfo) : InstanceDiscoveryResult()
    data class NetworkError(val message: String, val cause: Throwable? = null) : InstanceDiscoveryResult()
}

/**
 * Probes a server's TLS certificate chain by completing only a TLS handshake (with SNI) and
 * immediately closing the socket — zero HTTP bytes or credentials are transmitted.
 */
object InstanceCertificateProbe {
    private const val DEFAULT_TIMEOUT_MS: Int = 10_000

    suspend fun probe(
        origin: String,
        timeoutMs: Int = DEFAULT_TIMEOUT_MS,
    ): CertificateProbeResult = withContext(Dispatchers.IO) {
        val hostPort = InstanceOrigin.hostAndPort(origin)
            ?: return@withContext CertificateProbeResult.Failed("Invalid server origin")
        val (host, port) = hostPort
        if (!origin.startsWith("https://")) {
            return@withContext CertificateProbeResult.Failed("HTTPS is required to inspect server certificates")
        }

        val systemTm = defaultSystemTrustManager()
        var capturedChain: Array<X509Certificate>? = null
        var systemTrusted = false

        val capturingTm = object : X509ExtendedTrustManager() {
            private fun capture(chain: Array<out X509Certificate>?, authType: String?) {
                if (chain.isNullOrEmpty()) throw CertificateException("Server returned no certificate chain")
                val typed = Array(chain.size) { chain[it] }
                capturedChain = typed
                systemTrusted = if (systemTm != null) {
                    runCatching { systemTm.checkServerTrusted(typed, authType ?: "RSA") }.isSuccess
                } else {
                    false
                }
            }

            override fun checkClientTrusted(chain: Array<out X509Certificate>?, authType: String?) {
                throw CertificateException("Client certificate validation is not supported")
            }

            override fun checkClientTrusted(chain: Array<out X509Certificate>?, authType: String?, socket: Socket?) {
                throw CertificateException("Client certificate validation is not supported")
            }

            override fun checkClientTrusted(chain: Array<out X509Certificate>?, authType: String?, engine: SSLEngine?) {
                throw CertificateException("Client certificate validation is not supported")
            }

            override fun checkServerTrusted(chain: Array<out X509Certificate>?, authType: String?) =
                capture(chain, authType)

            override fun checkServerTrusted(chain: Array<out X509Certificate>?, authType: String?, socket: Socket?) =
                capture(chain, authType)

            override fun checkServerTrusted(chain: Array<out X509Certificate>?, authType: String?, engine: SSLEngine?) =
                capture(chain, authType)

            override fun getAcceptedIssuers(): Array<X509Certificate> = emptyArray()
        }

        val sslContext = SSLContext.getInstance("TLS")
        sslContext.init(null, arrayOf<TrustManager>(capturingTm), SecureRandom())

        var rawSocket: Socket? = null
        var sslSocket: SSLSocket? = null
        try {
            rawSocket = Socket()
            rawSocket.connect(InetSocketAddress(host, port), timeoutMs)
            rawSocket.soTimeout = timeoutMs
            sslSocket = sslContext.socketFactory.createSocket(rawSocket, host, port, true) as SSLSocket
            if (isDnsHostname(host)) {
                val params = sslSocket.sslParameters ?: SSLParameters()
                params.serverNames = listOf(SNIHostName(host))
                sslSocket.sslParameters = params
            }
            sslSocket.startHandshake()
            val leaf = capturedChain?.firstOrNull()
                ?: (sslSocket.session.peerCertificates.firstOrNull() as? X509Certificate)
                ?: return@withContext CertificateProbeResult.Failed("Server presented no X.509 certificate")
            CertificateProbeResult.Observed(
                extractCertificateInfo(
                    leaf = leaf,
                    host = host,
                    port = port,
                    systemTrusted = systemTrusted,
                ),
            )
        } catch (ce: CancellationException) {
            throw ce
        } catch (e: Throwable) {
            CertificateProbeResult.Failed(e.message ?: e.javaClass.simpleName, e)
        } finally {
            runCatching { sslSocket?.close() }
            runCatching { rawSocket?.close() }
        }
    }

    /** Extracts normalized [CertificateInfo] from a leaf [X509Certificate]. */
    fun extractCertificateInfo(
        leaf: X509Certificate,
        host: String,
        port: Int,
        systemTrusted: Boolean,
    ): CertificateInfo {
        val hostnameMatches = runCatching { OkHostnameVerifier.verify(host, leaf) }.getOrDefault(false)
        val sans = extractSanNames(leaf)
        return CertificateInfo(
            host = host,
            port = port,
            fingerprintSha256 = FingerprintFormat.sha256Hex(leaf.encoded),
            spkiPinSha256 = RelayPin.pin(leaf),
            subject = leaf.subjectX500Principal.name,
            issuer = leaf.issuerX500Principal.name,
            sanDnsNames = sans,
            notBeforeMs = leaf.notBefore.time,
            notAfterMs = leaf.notAfter.time,
            systemTrusted = systemTrusted,
            hostnameMatches = hostnameMatches,
        )
    }

    internal fun defaultSystemTrustManager(): X509TrustManager? = runCatching {
        val factory = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm())
        factory.init(null as KeyStore?)
        factory.trustManagers.filterIsInstance<X509TrustManager>().firstOrNull()
    }.getOrNull()

    private fun extractSanNames(cert: X509Certificate): List<String> = runCatching {
        val entries = cert.subjectAlternativeNames ?: return@runCatching emptyList()
        entries.mapNotNull { item ->
            val type = item.getOrNull(0) as? Int ?: return@mapNotNull null
            if (type == 2 || type == 7) item.getOrNull(1)?.toString() else null
        }.distinct()
    }.getOrDefault(emptyList())

    private fun isDnsHostname(host: String): Boolean {
        if (':' in host) return false
        val parts = host.split('.')
        if (parts.size == 4 && parts.all { it.toIntOrNull() in 0..255 }) return false
        return host.isNotEmpty()
    }
}

/**
 * Builds per-instance OkHttp clients with strict redirect blocking, hostname verification,
 * validity window enforcement, and per-instance certificate pinning / drift detection.
 * Never mutates the JVM or process-wide default SSLContext.
 */
object InstanceTlsClientFactory {
    private const val TIMEOUT_SECONDS: Long = 15L

    fun createClient(
        origin: String,
        trust: CertificateTrustRecord,
        onCertificateChanged: ((CertificateTrustRecord, CertificateInfo) -> Unit)? = null,
        nowMs: () -> Long = System::currentTimeMillis,
        requiredCertificateSha256: String? = null,
    ): OkHttpClient {
        val hostPort = requireNotNull(InstanceOrigin.hostAndPort(origin)) { "Invalid origin: $origin" }
        val expectedHost = hostPort.first
        val expectedPort = hostPort.second
        val managedPin = requiredCertificateSha256?.let { raw ->
            requireNotNull(FingerprintFormat.normalizeInput(raw)) { "Invalid managed SHA-256 certificate pin" }
        }
        val systemTm = InstanceCertificateProbe.defaultSystemTrustManager()

        val trustManager = object : X509ExtendedTrustManager() {
            private fun verifyChain(chain: Array<out X509Certificate>?, authType: String?) {
                val leaf = chain?.firstOrNull()
                    ?: throw CertificateException("Server returned no certificate chain")
                val typed = Array(chain.size) { chain[it] }
                val now = nowMs()
                if (now < leaf.notBefore.time) {
                    throw CertificateException("Server certificate is not yet valid")
                }
                if (now > leaf.notAfter.time) {
                    throw CertificateException("Server certificate has expired")
                }
                val isSystemTrusted = if (systemTm != null) {
                    runCatching { systemTm.checkServerTrusted(typed, authType ?: "RSA") }.isSuccess
                } else {
                    false
                }
                val observed = InstanceCertificateProbe.extractCertificateInfo(
                    leaf = leaf,
                    host = expectedHost,
                    port = expectedPort,
                    systemTrusted = isSystemTrusted,
                )
                if (!observed.hostnameMatches) {
                    throw CertificateException("Server certificate hostname does not match $expectedHost")
                }
                if (managedPin != null && !FingerprintFormat.compareConstantTime(observed.fingerprintSha256, managedPin)) {
                    onCertificateChanged?.invoke(trust, observed)
                    throw InstanceCertificateChangedException(expectedHost, trust, observed)
                }
                if (trust.trustKind == CertificateTrustKind.SYSTEM_CA && !isSystemTrusted) {
                    onCertificateChanged?.invoke(trust, observed)
                    throw InstanceCertificateChangedException(expectedHost, trust, observed)
                }
                if (!trust.matchesObserved(observed)) {
                    onCertificateChanged?.invoke(trust, observed)
                    throw InstanceCertificateChangedException(expectedHost, trust, observed)
                }
            }

            override fun checkClientTrusted(chain: Array<out X509Certificate>?, authType: String?) {
                throw CertificateException("Client certificate validation is not supported")
            }

            override fun checkClientTrusted(chain: Array<out X509Certificate>?, authType: String?, socket: Socket?) {
                throw CertificateException("Client certificate validation is not supported")
            }

            override fun checkClientTrusted(chain: Array<out X509Certificate>?, authType: String?, engine: SSLEngine?) {
                throw CertificateException("Client certificate validation is not supported")
            }

            override fun checkServerTrusted(chain: Array<out X509Certificate>?, authType: String?) =
                verifyChain(chain, authType)

            override fun checkServerTrusted(chain: Array<out X509Certificate>?, authType: String?, socket: Socket?) =
                verifyChain(chain, authType)

            override fun checkServerTrusted(chain: Array<out X509Certificate>?, authType: String?, engine: SSLEngine?) =
                verifyChain(chain, authType)

            override fun getAcceptedIssuers(): Array<X509Certificate> =
                systemTm?.acceptedIssuers ?: emptyArray()
        }

        val sslContext = SSLContext.getInstance("TLS")
        sslContext.init(null, arrayOf<TrustManager>(trustManager), SecureRandom())

        val verifier = HostnameVerifier { hostname, session ->
            if (!hostname.equals(expectedHost, ignoreCase = true)) return@HostnameVerifier false
            val leaf = session.peerCertificates?.firstOrNull() as? X509Certificate ?: return@HostnameVerifier false
            val now = nowMs()
            if (now < leaf.notBefore.time || now > leaf.notAfter.time) return@HostnameVerifier false
            if (!OkHostnameVerifier.verify(expectedHost, leaf)) return@HostnameVerifier false
            val observed = InstanceCertificateProbe.extractCertificateInfo(
                leaf = leaf,
                host = expectedHost,
                port = expectedPort,
                systemTrusted = trust.trustKind == CertificateTrustKind.SYSTEM_CA,
            )
            if (managedPin != null && !FingerprintFormat.compareConstantTime(observed.fingerprintSha256, managedPin)) {
                return@HostnameVerifier false
            }
            trust.matchesObserved(observed)
        }

        return OkHttpClient.Builder()
            .followRedirects(false)
            .followSslRedirects(false)
            .connectTimeout(TIMEOUT_SECONDS, TimeUnit.SECONDS)
            .readTimeout(TIMEOUT_SECONDS, TimeUnit.SECONDS)
            .writeTimeout(TIMEOUT_SECONDS, TimeUnit.SECONDS)
            .sslSocketFactory(sslContext.socketFactory, trustManager)
            .hostnameVerifier(verifier)
            .build()
    }

    /** Wraps an [OkHttpClient] into an [AccountHttpFetcher] with redirects disabled. */
    fun fetcherFor(client: OkHttpClient): AccountHttpFetcher = AccountHttpFetcher { req ->
        val builder = Request.Builder().url(req.url)
        for ((k, v) in req.headers) {
            builder.header(k, v)
        }
        val body = req.body?.toRequestBody(req.contentType?.toMediaTypeOrNull())
        when (req.method.uppercase()) {
            "GET" -> builder.get()
            "DELETE" -> if (body != null) builder.delete(body) else builder.delete()
            "POST" -> builder.post(body ?: ByteArray(0).toRequestBody(null))
            else -> builder.method(req.method, body)
        }
        val effectiveClient = req.timeoutMs?.let { ms ->
            client.newBuilder()
                .connectTimeout(ms, TimeUnit.MILLISECONDS)
                .readTimeout(ms, TimeUnit.MILLISECONDS)
                .writeTimeout(ms, TimeUnit.MILLISECONDS)
                .callTimeout(ms, TimeUnit.MILLISECONDS)
                .build()
        } ?: client
        effectiveClient.executeCancellable(builder.build()) { resp ->
            val respHeaders = LinkedHashMap<String, String>()
            for (name in resp.headers.names()) {
                resp.headers[name]?.let { respHeaders[name] = it }
            }
            AccountHttpResponse(
                statusCode = resp.code,
                body = resp.body?.bytes() ?: ByteArray(0),
                headers = respHeaders,
            )
        }
    }
}

/**
 * Fetches and validates `GET /api/v1/instance` without credentials and without following redirects. Only the
 * service that came with the app is hosted, and an answer that says it of another server is not understood.
 */
object InstanceDiscoveryClient {
    const val DISCOVERY_PATH: String = "/api/v1/instance"
    private val strictJson = Json { ignoreUnknownKeys = true; isLenient = false }
    // Only overlapping requests in this process need ordering. Never send or persist this number.
    private val requests = AtomicLong()
    internal fun nextRequestNumber(): Long = requests.incrementAndGet()

    /** Asks a company server. */
    suspend fun fetch(origin: String, fetcher: AccountHttpFetcher): InstanceDiscoveryResult =
        fetch(origin, InstanceMode.SELF_HOSTED, fetcher)

    /** Asks the server at [origin], which has to say that it is [mode]. */
    suspend fun fetch(
        origin: String,
        mode: InstanceMode,
        fetcher: AccountHttpFetcher,
    ): InstanceDiscoveryResult {
        val canonicalOrigin = InstanceOrigin.canonicalize(origin, allowLoopbackHttp = true)
            ?: return InstanceDiscoveryResult.InvalidDocument(DiscoveryError.ORIGIN_MISMATCH)
        val requestNumber = nextRequestNumber()
        val response = try {
            fetcher.fetch(
                AccountHttpRequest(
                    url = canonicalOrigin + DISCOVERY_PATH,
                    method = "GET",
                    headers = mapOf("Accept" to "application/json"),
                ),
            )
        } catch (ce: CancellationException) {
            throw ce
        } catch (changed: InstanceCertificateChangedException) {
            return InstanceDiscoveryResult.CertificateChanged(changed.previous, changed.current)
        } catch (e: Throwable) {
            val causeChanged = findCertificateChangedCause(e)
            if (causeChanged != null) {
                return InstanceDiscoveryResult.CertificateChanged(causeChanged.previous, causeChanged.current)
            }
            return InstanceDiscoveryResult.NetworkError(e.message ?: e.javaClass.simpleName, e)
        }

        if (response.statusCode in 300..399) {
            return InstanceDiscoveryResult.RedirectRejected
        }
        if (response.statusCode != 200) {
            return InstanceDiscoveryResult.HttpError(response.statusCode)
        }
        val parsed = runCatching {
            strictJson.parseToJsonElement(response.body.toString(Charsets.UTF_8))
        }.getOrNull() ?: return InstanceDiscoveryResult.InvalidDocument(DiscoveryError.INVALID_RESPONSE)

        return when (val result = InstanceDiscovery.parse(parsed, expectedOrigin = canonicalOrigin)) {
            is DiscoveryParseResult.Success -> when (result.discovery.mode) {
                mode -> InstanceDiscoveryResult.Success(result.discovery, requestNumber)
                else -> InstanceDiscoveryResult.InvalidDocument(DiscoveryError.INVALID_RESPONSE)
            }
            is DiscoveryParseResult.Failure -> InstanceDiscoveryResult.InvalidDocument(result.error)
        }
    }

    internal fun findCertificateChangedCause(error: Throwable?): InstanceCertificateChangedException? {
        var cur = error
        var depth = 0
        while (cur != null && depth < 12) {
            if (cur is InstanceCertificateChangedException) return cur
            cur = cur.cause
            depth++
        }
        return null
    }
}
