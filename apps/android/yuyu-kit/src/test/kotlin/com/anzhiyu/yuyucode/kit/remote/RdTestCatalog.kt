package com.anzhiyu.yuyucode.kit.remote

import com.anzhiyu.yuyucode.kit.account.AccountHttpFetcher
import com.anzhiyu.yuyucode.kit.account.AccountHttpRequest
import com.anzhiyu.yuyucode.kit.account.AccountHttpResponse
import com.anzhiyu.yuyucode.kit.account.AccountService
import com.anzhiyu.yuyucode.kit.account.RelayToken
import com.anzhiyu.yuyucode.kit.core.jsonObj
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import java.io.File
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicInteger

/** Isolated account and main relay with independently signed test catalogs. */
internal class RdTestCatalog(
    var account: String,
    val nowMs: () -> Long = System::currentTimeMillis,
    file: File? = null,
    consent: RdNodeConsent? = null,
    dispatcher: CoroutineDispatcher = Dispatchers.IO,
    ordinaryExchange: (suspend () -> RelayToken)? = null,
) {
    private val seed = ByteArray(32) { it.toByte() }
    val main = "https://main.example"
    val id = "sample-1"
    val name = "Sample"
    val ordinary = "https://192.0.2.4:34443"
    val dedicated = "https://192.0.2.4:35443"
    val secondId = "sample-2"
    val secondOrdinary = "https://192.0.2.5:34443"
    val secondDedicated = "https://192.0.2.5:35443"
    var secondToken = ""
    var secondLoad: Int? = null
    var firstRouting = jsonObj()
    var secondRouting = jsonObj()
    var secondPenalty = 0
    var swapped = false
    var load: Int? = null
    var penalty = 0
    var ping: (String) -> Int? = { 5 }
    var generation = 7L
    var marked = true
    var pin = Base64Url.encode(ByteArray(32) { 3 })
    var serial = 17
    /** When the lists were signed. By default each read finds a list signed just now, which is a new one. */
    var issuedAt: () -> Long = nowMs
    var session = 1L
    var status = 200
    var tag = "\"view-1\""
    var tokenAccount: String? = null
    var family = "session-1"
    var alias = "a".repeat(32)
    var nodeFamily = "b".repeat(32)
    var nodeToken = ""
    var mainToken = ""
    var grantFirst = true
    var includeGrant = true
    var includeSponsors = true
    var wrongContext = false
    var official = JsonArray(emptyList())
    @Volatile
    var beforeReply: suspend () -> Unit = {}
    var onPing: suspend (AccountHttpRequest) -> Unit = {}
    var exchangeFailure: (() -> AccountHttpResponse)? = null
    val exchanges = AtomicInteger()
    val requests = CopyOnWriteArrayList<AccountHttpRequest>()
    val accountRequests = CopyOnWriteArrayList<AccountHttpRequest>()
    val accessFallbacks = AtomicInteger()

    private fun sign(message: String): String = Base64Url.encode(CryptoPrimitives.ed25519Sign(seed, message.toByteArray()))

    private fun signed(context: String, regions: JsonArray): SignedRegionList {
        val body = jsonObj("v" to 1, "issuedAt" to issuedAt(), "serial" to serial, "regions" to regions)
        val payload = Base64Url.encode(body.toString().toByteArray())
        return SignedRegionList("test", payload, sign(context + payload))
    }

    fun entry(): JsonObject {
        val entry = jsonObj(
            "id" to id, "name" to name, "url" to ordinary, "pin" to pin, "state" to "active",
            "group" to "community", "operator" to "sponsor",
            "penaltyMs" to penalty,
            "rd" to jsonObj("v" to 1, "generation" to generation, "port" to 35443, "maxStreams" to 3, "load" to load),
        )
        return if (marked) entry else JsonObject(entry - "rd")
    }

    fun secondEntry(load: Int): JsonObject = jsonObj(
        "id" to secondId, "name" to "Second", "url" to secondOrdinary, "pin" to pin, "state" to "active",
        "group" to "community", "operator" to "sponsor", "penaltyMs" to secondPenalty,
        "rd" to jsonObj("v" to 1, "generation" to generation, "port" to 35443, "maxStreams" to 4, "load" to load),
    )

    fun sponsors(): SignedRegionList = signed(
        if (wrongContext) RelayRegions.CONTEXT else RelayRegions.SPONSOR_CONTEXT,
        JsonArray(listOfNotNull(
            secondLoad?.let { JsonObject(secondEntry(it) + secondRouting) },
            JsonObject(entry() + firstRouting),
        )),
    )

    fun response(): JsonObject {
        val mainList = signed(RelayRegions.CONTEXT, official).toJson()
        if (!includeSponsors) return mainList
        return JsonObject(mainList + ("sponsors" to sponsors().toJson()))
    }

    fun makeToken(prefix: String, body: JsonObject): String {
        val payload = Base64Url.encode(body.toString().toByteArray())
        return "$prefix.$payload." + sign("$prefix.$payload")
    }

    private val accountService = AccountService(baseUrl = "https://account.example", fetcher = AccountHttpFetcher { request ->
        accountRequests += request
        exchangeFailure?.let { return@AccountHttpFetcher it() }
        val now = nowMs()
        val expiry = now + 3_600_000L
        val key = "t" + exchanges.incrementAndGet()
        mainToken = makeToken("kr1", jsonObj("a" to (tokenAccount ?: account), "f" to family, "i" to now, "e" to expiry))
        val claims = jsonObj(
            "k" to key, "n" to id, "rd" to generation, "a" to alias, "f" to nodeFamily, "i" to now, "e" to expiry,
        )
        nodeToken = makeToken("kr2", if (includeGrant) claims else JsonObject(claims - "rd"))
        val second = secondLoad?.let {
            secondToken = makeToken("kr2", JsonObject(claims + jsonObj("n" to secondId, "a" to "d".repeat(32))))
            jsonObj("token" to if (swapped) nodeToken else secondToken, "expiresAt" to expiry)
        }
        val first = jsonObj("token" to if (swapped) secondToken else nodeToken, "expiresAt" to expiry)
        val body = jsonObj(
            "token" to mainToken, "expiresAt" to expiry,
            "nodeTokens" to jsonObj(id to first.takeIf { grantFirst }, secondId to second),
        )
        AccountHttpResponse(200, body.toString().toByteArray())
    })

    val service = RelayRegionService(
        main = main, keys = mapOf("test" to Base64Url.encode(CryptoPrimitives.ed25519PublicKey(seed))), file = file,
        accessToken = {
            accessFallbacks.incrementAndGet()
            "fallback"
        },
        exchangeRelayToken = ordinaryExchange ?: { accountService.relayToken("account-access", rd = true) },
        exchangeRdToken = if (ordinaryExchange == null) null else {
            { accountService.relayToken("account-access", rd = true) }
        },
        dispatcher = dispatcher,
        rdConsent = consent, rdAccount = { account }, accountSession = { session }, nowMs = nowMs, pinger = { ping(it.origin) },
        fetcher = AccountHttpFetcher { request ->
            when (request.url) {
                main + Relay.INFO_PATH -> AccountHttpResponse(
                    200, """{"relay":"yuyu","features":["regions","relay-tokens"]}""".toByteArray(),
                )
                main + Relay.REGIONS_PATH -> {
                    requests += request
                    val answer = AccountHttpResponse(status, response().toString().toByteArray(), mapOf("ETag" to tag))
                    beforeReply()
                    answer
                }
                ordinary + Relay.PING_PATH -> {
                    onPing(request)
                    AccountHttpResponse(204, byteArrayOf())
                }
                else -> AccountHttpResponse(404, byteArrayOf())
            }
        },
    )
}
