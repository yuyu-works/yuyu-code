package com.anzhiyu.yuyucode.kit.voice

import com.anzhiyu.yuyucode.kit.account.AccountClientInfo
import com.anzhiyu.yuyucode.kit.account.AccountHttpFetcher
import com.anzhiyu.yuyucode.kit.account.AccountHttpResponse
import com.anzhiyu.yuyucode.kit.account.AccountProfile
import com.anzhiyu.yuyucode.kit.account.AccountService
import com.anzhiyu.yuyucode.kit.account.AccountStatus
import com.anzhiyu.yuyucode.kit.account.AccountStore
import com.anzhiyu.yuyucode.kit.account.AccountTest.FakeAccountServer
import com.anzhiyu.yuyucode.kit.account.SignedInAccount
import com.anzhiyu.yuyucode.kit.account.YuyuAccount
import com.anzhiyu.yuyucode.kit.instance.InstanceMode
import com.anzhiyu.yuyucode.kit.remote.MemorySecretStore
import com.anzhiyu.yuyucode.kit.remote.SecretStore
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.nio.ByteBuffer
import java.util.zip.GZIPInputStream
import java.util.zip.GZIPOutputStream
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.async
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import okio.ByteString.Companion.toByteString
import org.junit.jupiter.api.Assertions.assertArrayEquals
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertThrows
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class VolcengineAsrProtocolTest {
    private val credentials = VolcengineCredentials(apiKey = "fake-key")

    @Test
    fun credentialsUseOnlyActiveSecretsAndNeverAppearInErrors() {
        val vault = MemorySecretStore()
        val store = VoiceInputSecretStore(vault)
        assertNull(store.load())
        store.save(credentials.copy(apiKey = "  fake-key  ", resourceId = " ", accessToken = "obsolete"))
        assertEquals(credentials, store.load())
        assertFalse(credentials.toString().contains("fake-key"))
        assertThrows(IllegalArgumentException::class.java) {
            store.save(credentials.copy(apiKey = "key\r\nX-Test: value"))
        }
        assertEquals(credentials, store.load())
        val legacy = credentials.copy(authMode = VolcengineAuthMode.APP_AND_TOKEN, appId = "app", accessToken = "token")
        store.save(legacy)
        assertEquals(legacy.copy(apiKey = ""), store.load())
        store.clear()
        assertNull(store.load())
    }

    @Test
    fun unreadableRecordsAndFailedWritesAreNotTreatedAsMissingOrSaved() {
        val store = VoiceInputSecretStore(object : SecretStore by MemorySecretStore() {
            override fun read(account: String) = "invalid fake-key".encodeToByteArray()
            override fun write(secret: ByteArray, account: String): Unit = throw IOException()
            override fun delete(account: String): Unit = throw IOException()
        })
        val error = assertThrows(IOException::class.java) { store.load() }
        assertFalse(error.stackTraceToString().contains("fake-key"))
        assertThrows(IOException::class.java) { store.save(credentials) }
        assertThrows(IOException::class.java) { store.clear() }
    }

    @Test
    fun upgradeUsesOnlyTheSelectedCredentialOnTheFixedHttpsEndpoint() {
        val request = VolcengineAsrProtocol.upgrade(credentials)
        assertEquals("https://openspeech.bytedance.com/api/v3/sauc/bigmodel_async", request.url.toString())
        assertEquals("fake-key", request.header("X-Api-Key"))
        assertEquals("-1", request.header("X-Api-Sequence"))
        assertEquals("volc.seedasr.sauc.duration", request.header("X-Api-Resource-Id"))
        assertNull(request.header("X-Api-Access-Key"))
        val legacy = VolcengineAsrProtocol.upgrade(
            credentials.copy(authMode = VolcengineAuthMode.APP_AND_TOKEN, appId = "123", accessToken = "fake-token"),
        )
        assertNull(legacy.header("X-Api-Key"))
        assertEquals("123", legacy.header("X-Api-App-Key"))
        assertEquals("fake-token", legacy.header("X-Api-Access-Key"))
        assertTrue(legacy.header("X-Api-Connect-Id") != request.header("X-Api-Connect-Id"))
    }

    @Test
    fun reassemblePartialReadsAndFlushRemainderBeforeReturningTheRefinement() = runTest {
        val server = FakeServer()
        val client = VolcengineAsrClient(credentials, VolcenginePolishOptions(), server)
        val partials = mutableListOf<String>()
        client.start(onPartial = { partials.add(it) })
        val pcm = ByteArray(12_904) { it.toByte() }
        client.append(pcm.copyOf(3000))
        client.append(pcm.copyOfRange(3000, pcm.size))
        assertEquals(listOf("hello", "hello world"), partials)
        assertEquals("Hello, world!", client.finish())
        assertEquals("Hello, world!", client.finish())
        assertEquals(listOf(1, 2, 3, -4), server.frames.map { it.sequence })
        assertEquals(listOf(6400, 6400, 104), server.frames.drop(1).map { it.payload.size })
        val merged = server.frames.drop(1).fold(byteArrayOf()) { bytes, frame -> bytes + frame.payload }
        assertArrayEquals(pcm, merged)
        val config = Json.parseToJsonElement(server.frames.first().payload.decodeToString()).jsonObject
        assertFalse(config.getValue("audio").jsonObject.containsKey("language"))
        val request = config.getValue("request").jsonObject
        for (key in listOf("enable_punc", "enable_itn", "enable_ddc", "enable_nonstream")) {
            assertEquals("true", request[key].toString())
        }
        assertTrue(server.closed)
    }

    @Test
    fun companySpeechStaysOfflineUntilSignOut() = runBlocking {
        val store = AccountStore(MemorySecretStore())
        store.write(AccountStore.Stored(
            account = SignedInAccount(AccountProfile("employee", ""), "self-hosted", instanceId = "company"),
            accessToken = "fake-only",
            accessExpiresAtMs = System.currentTimeMillis() + 600_000L,
        ))
        val account = YuyuAccount(
            service = AccountService(
                baseUrl = "https://company.example",
                instanceMode = InstanceMode.SELF_HOSTED,
                expectedInstanceId = "company",
                fetcher = AccountHttpFetcher { AccountHttpResponse(200, ByteArray(0)) },
            ),
            store = store,
            client = AccountClientInfo("Pixel", "Android", "arm64", "0.1.0"),
            instanceKey = "company",
        )
        assertTrue(account.status.value is AccountStatus.SignedIn)
        val server = FakeServer()
        fun client() = VolcengineAsrClient(credentials, VolcenginePolishOptions(), server)
        val owner = account.voiceSessions.value
        assertFalse(owner.allowsCloudVoice)
        val blocked = runCatching { client().start(onPartial = {}, account = owner) }
        val checked = runCatching { client().test(owner) }
        assertTrue(checked.exceptionOrNull() is CancellationException)
        assertTrue(owner.isCurrent)
        assertEquals(0, server.connections)
        assertTrue(blocked.exceptionOrNull() is CancellationException)
        assertTrue(server.frames.isEmpty())
        account.signOut()
        assertTrue(account.status.value is AccountStatus.SignedOut)
        val local = client()
        local.start(onPartial = {}, account = account.voiceSessions.value)
        assertEquals(1, server.connections)
        local.cancel()
    }

    @Test
    fun onlyCloudSpeechStopsWhenTheCompanyChangesItsPolicy() = runBlocking {
        var allowed = true
        val owner = YuyuAccount.Session(0) { allowed }
        val server = FakeServer()
        val client = VolcengineAsrClient(credentials, VolcenginePolishOptions(), server)
        client.start(onPartial = {}, account = owner)
        allowed = false
        owner.recheckCloudVoicePolicy()
        assertTrue(server.cancelled)
        assertFalse(owner.allowsCloudVoice)
        assertTrue(owner.isCurrent)
        allowed = true
        assertTrue(owner.allowsCloudVoice)
    }

    @Test
    fun aPersonalTokenRenewalKeepsRecordingThroughTheNextAudioFrame() = runTest {
        val auth = FakeAccountServer()
        val account = YuyuAccount(
            service = auth.service(),
            store = AccountStore(MemorySecretStore()),
            client = AccountClientInfo("Pixel", "Android", "arm64", "0.1.0"),
            dispatcher = StandardTestDispatcher(testScheduler),
        )
        assertTrue(account.signIn { auth.approve(it) } is AccountStatus.SignedIn)
        val original = checkNotNull(account.accessToken())
        val owner = account.voiceSessions.value
        val server = FakeServer()
        val client = VolcengineAsrClient(credentials, VolcenginePolishOptions(), server)
        val partials = mutableListOf<String>()
        client.start(onPartial = { partials.add(it) }, account = owner)
        client.append(ByteArray(6_400))
        assertEquals(listOf("hello"), partials)
        assertTrue(checkNotNull(account.accessToken(refused = original)) != original)
        assertEquals(1, auth.refreshes)
        assertTrue(account.check() is AccountStatus.SignedIn)
        assertFalse(server.cancelled)
        assertTrue(owner.isCurrent && account.voiceSessions.value === owner)
        client.append(ByteArray(6_400))
        assertEquals(listOf("hello", "hello world"), partials)
        assertEquals("Hello, world!", client.finish())
    }

    @Test
    fun aPersonalTokenRenewalKeepsTheCredentialEditorAndItsPendingEdit() = runTest {
        val auth = FakeAccountServer()
        val vault = MemorySecretStore()
        val secrets = VoiceInputSecretStore(vault)
        val account = YuyuAccount(
            service = auth.service(),
            store = AccountStore(vault, secrets),
            client = AccountClientInfo("Pixel", "Android", "arm64", "0.1.0"),
            dispatcher = StandardTestDispatcher(testScheduler),
        )
        assertTrue(account.signIn { auth.approve(it) } is AccountStatus.SignedIn)
        secrets.save(credentials)
        val original = checkNotNull(account.accessToken())
        // VoiceSettingsScreen keys the editor by this flow and commits with the captured session.
        val keys = mutableListOf<YuyuAccount.Session>()
        backgroundScope.launch(start = CoroutineStart.UNDISPATCHED) {
            account.voiceSessions.collect { keys.add(it) }
        }
        val editing = keys.single()
        val pending = checkNotNull(secrets.load()).copy(apiKey = "edited-test-value")
        assertTrue(checkNotNull(account.accessToken(refused = original)) != original)
        assertEquals(1, auth.refreshes)
        auth.profileName = "Updated name"
        assertTrue(account.check() is AccountStatus.SignedIn)
        assertTrue(keys.single() === editing && account.voiceSessions.value === editing)
        assertEquals(credentials, secrets.load())
        assertEquals(true, account.commitVoiceIfCurrent(editing) {
            secrets.save(pending)
            true
        })
        assertEquals(pending, secrets.load())
    }

    @Test
    fun aProfileChangeStopsSpeechAndTestingEvenWhenTheFirstAccountReturns() = runTest {
        val auth = FakeAccountServer()
        val account = YuyuAccount(
            service = auth.service(),
            store = AccountStore(MemorySecretStore()),
            client = AccountClientInfo("Pixel", "Android", "arm64", "0.1.0"),
            dispatcher = StandardTestDispatcher(testScheduler),
        )
        assertTrue(account.signIn { auth.approve(it) } is AccountStatus.SignedIn)
        val login = account.sessions.value
        val first = account.voiceSessions.value
        val original = account.profileIdentities.value
        for (next in listOf("account-b", "account-a")) {
            val identity = account.profileIdentities.value
            val owner = account.voiceSessions.value
            var stopped = false
            owner.onEnd { stopped = true }
            val stream = FakeServer()
            val check = FakeServer()
            val client = VolcengineAsrClient(credentials, VolcenginePolishOptions(), stream)
            client.start(onPartial = {}, account = owner)
            val test = async(start = CoroutineStart.UNDISPATCHED) {
                VolcengineAsrClient(credentials, VolcenginePolishOptions(), check).test(owner)
            }
            account.check()
            assertFalse(stream.cancelled || check.cancelled)
            assertTrue(identity === account.profileIdentities.value)
            assertFalse(stopped)
            auth.accountId = next
            account.check()
            assertEquals(next, account.status.value.accountOrNull?.profile?.id)
            assertTrue(stream.cancelled && check.cancelled)
            assertTrue(stopped)
            assertTrue(runCatching { test.await() }.exceptionOrNull() is CancellationException)
            assertFalse(owner.allowsCloudVoice)
            assertNull(account.commitVoiceIfCurrent(owner) { true })
            assertTrue(account.sessions.value === login && login.isCurrent)
        }
        assertTrue(original !== account.profileIdentities.value)
        assertFalse(first.allowsCloudVoice)
        assertTrue(account.voiceSessions.value.allowsCloudVoice)
        assertEquals(true, account.commitVoiceIfCurrent(account.voiceSessions.value) { true })
    }

    @Test
    fun switchingServersStopsSpeechAndTestWithoutSigningOut() = runBlocking {
        val auth = FakeAccountServer()
        val account = YuyuAccount(
            service = auth.service(),
            store = AccountStore(MemorySecretStore()),
            client = AccountClientInfo("Pixel", "Android", "arm64", "0.1.0"),
        )
        assertTrue(account.signIn { auth.approve(it) } is AccountStatus.SignedIn)
        val owner = account.voiceSessions.value
        val stream = FakeServer()
        val check = FakeServer()
        val client = VolcengineAsrClient(credentials, VolcenginePolishOptions(), stream)
        client.start(onPartial = {}, account = owner)
        client.append(ByteArray(6400))
        val testing = async(start = CoroutineStart.UNDISPATCHED) {
            VolcengineAsrClient(credentials, VolcenginePolishOptions(), check).test(owner)
        }
        assertEquals(listOf(1, 2), check.frames.map { it.sequence })
        account.endVoice()
        assertTrue(stream.cancelled)
        assertTrue(check.cancelled)
        assertFalse(owner.isCurrent)
        assertTrue(account.sessions.value.isCurrent)
        assertFalse(owner.allowsCloudVoice)
        assertTrue(account.status.value is AccountStatus.SignedIn)
        client.append(ByteArray(6400))
        assertTrue(runCatching { client.finish() }.exceptionOrNull() is CancellationException)
        assertTrue(runCatching { testing.await() }.exceptionOrNull() is CancellationException)
        assertEquals(listOf(1, 2), stream.frames.map { it.sequence })
        assertEquals(listOf(1, 2), check.frames.map { it.sequence })
    }

    @Test
    fun signOutStopsVoiceStream() = checkVoiceExit(revoked = false)

    @Test
    fun revocationStopsVoiceStream() = checkVoiceExit(revoked = true)

    private fun checkVoiceExit(revoked: Boolean) = runBlocking {
        val auth = FakeAccountServer()
        val account = YuyuAccount(
            service = auth.service(),
            store = AccountStore(MemorySecretStore()),
            client = AccountClientInfo("Pixel", "Android", "arm64", "0.1.0"),
        )
        assertTrue(account.signIn { auth.approve(it) } is AccountStatus.SignedIn)
        val server = FakeServer()
        val client = VolcengineAsrClient(credentials, VolcenginePolishOptions(), server)
        val partials = mutableListOf<String>()
        client.start(onPartial = { partials.add(it) }, account = account.voiceSessions.value)
        client.append(ByteArray(6400))
        assertEquals(listOf(1, 2), server.frames.map { it.sequence })
        if (revoked) {
            auth.accessTokens.clear()
            auth.revokedFamilies[1] = "signed_out"
            account.check()
        } else {
            account.signOut()
        }
        assertTrue(account.status.value is AccountStatus.SignedOut)
        client.append(ByteArray(6504))
        val final = runCatching { client.finish() }
        assertEquals(listOf(1, 2), server.frames.map { it.sequence }, "Final text = " + final.getOrNull())
        assertTrue(final.exceptionOrNull() is CancellationException)
        assertTrue(server.cancelled)
        assertEquals(listOf("hello"), partials)
    }

    @Test
    fun testClipUsesThreeNonSilentPacketsAndAnEmptyEndPacket() = runTest {
        val server = FakeServer()
        VolcengineAsrClient(credentials, VolcenginePolishOptions(), server).test()
        assertEquals(listOf(1, 2, 3, 4, -5), server.frames.map { it.sequence })
        assertEquals(0, server.frames.last().payload.size)
        assertTrue(server.frames[1].payload.any { it != 0.toByte() })
    }

    @Test
    fun binaryErrorBeforeCloseSurvivesFinalizationWithoutEchoingAnySecret() = runTest {
        val server = FakeServer()
        val client = VolcengineAsrClient(credentials, VolcenginePolishOptions(), server)
        val errors = mutableListOf<VolcengineErrorKind>()
        client.start({}, { errors.add(it) })
        val message = "quota exceeded for fake-key".encodeToByteArray()
        val error = ByteBuffer.allocate(12 + message.size)
            .putInt(0x11f01000).putInt(45000001).putInt(message.size).put(message)
        server.listener.onMessage(server, error.array().toByteString())
        server.listener.onFailure(server, IOException("fake-key"), null)
        val failure = runCatching { client.finish() }.exceptionOrNull() as VolcengineAsrException
        assertEquals(VolcengineErrorKind.QUOTA, failure.kind)
        assertEquals(listOf(VolcengineErrorKind.QUOTA), errors)
        assertFalse(failure.stackTraceToString().contains("fake-key"))
        assertTrue(server.cancelled)
    }

    @Test
    fun interruptionCanReadTheLatestWordsBeforeTheUiHandlesItsCallbacks() = runTest {
        val server = FakeServer()
        val client = VolcengineAsrClient(credentials, VolcenginePolishOptions(), server)
        val queued = mutableListOf<() -> Unit>()
        var displayed = ""
        client.start(onPartial = { words -> queued.add { displayed = words } })
        client.append(ByteArray(12_800))
        queued.first().invoke()
        assertEquals("hello", displayed)
        server.listener.onFailure(server, IOException("offline"), null)
        assertEquals("hello world", client.latestTranscript)
        assertTrue(runCatching { client.finish() }.isFailure)
        assertEquals("hello world", client.latestTranscript)
    }

    @Test
    fun blankFinalDoesNotEraseSpeechOrTurnItIntoASendableResult() = runTest {
        val server = FakeServer(finalReply = """{"result":{"text":"  "}}""")
        val client = VolcengineAsrClient(credentials, VolcenginePolishOptions(), server)
        client.start(onPartial = {})
        client.append(ByteArray(6400))
        assertTrue(client.finish().isBlank())
        assertEquals("hello", client.latestTranscript)
    }

    @Test
    fun aTimeoutNeverTurnsPartialTextIntoASuccessfulFinalResult() = runTest {
        val server = FakeServer(omitFinal = true)
        val client = VolcengineAsrClient(credentials, VolcenginePolishOptions(), server)
        client.start(onPartial = {})
        client.append(ByteArray(6400))
        val failure = runCatching { client.finish() }.exceptionOrNull() as VolcengineAsrException
        assertEquals(VolcengineErrorKind.NETWORK, failure.kind)
        assertEquals("hello", client.latestTranscript)
        assertTrue(server.cancelled)
    }

    @Test
    fun aRejectedTestClipDoesNotReportSuccessfulVerification() = runTest {
        val server = FakeServer(finalReply = """{"code":45000002,"message":"empty audio"}""")
        val client = VolcengineAsrClient(credentials, VolcenginePolishOptions(), server)
        val failure = runCatching { client.test() }.exceptionOrNull() as VolcengineAsrException
        assertEquals(VolcengineErrorKind.AUDIO, failure.kind)
    }

    @Test
    fun aFailureInAFullReplyCannotSendThePreviousPartial() = runTest {
        val server = FakeServer(finalReply = """{"status_code":45000081,"message":"fake-key"}""")
        val client = VolcengineAsrClient(credentials, VolcenginePolishOptions(), server)
        client.start(onPartial = {})
        client.append(ByteArray(6400))
        val failure = runCatching { client.finish() }.exceptionOrNull() as VolcengineAsrException
        assertEquals(VolcengineErrorKind.NETWORK, failure.kind)
        assertFalse(failure.stackTraceToString().contains("fake-key"))
    }

    @Test
    fun finalResultCanBeAnArrayAndSupersedesThePartial() = runTest {
        val server = FakeServer(finalReply = """{"result":[{"text":"Final text"}]}""")
        val client = VolcengineAsrClient(credentials, VolcenginePolishOptions(), server)
        client.start(onPartial = {})
        client.append(ByteArray(6400))
        assertEquals("Final text", client.finish())
        assertEquals("Final text", client.latestTranscript)
    }

    @Test
    fun classifyBusyAsServerOverloadAndAuthAsCredentials() {
        assertEquals(VolcengineErrorKind.SERVER, VolcengineAsrProtocol.failure(code = 55000031).kind)
        assertEquals(VolcengineErrorKind.NETWORK, VolcengineAsrProtocol.failure(code = 45000081).kind)
        assertEquals(VolcengineErrorKind.QUOTA, VolcengineAsrProtocol.failure(http = 429).kind)
        assertEquals(VolcengineErrorKind.CREDENTIALS, VolcengineAsrProtocol.failure(http = 401).kind)
    }

    private data class Frame(val sequence: Int, val payload: ByteArray)

    private class FakeServer(
        private val omitFinal: Boolean = false,
        private val finalReply: String = """{"result":{"text":"Hello, world!"}}""",
    ) : WebSocket.Factory, WebSocket {
        val frames = mutableListOf<Frame>()
        lateinit var listener: WebSocketListener
        private lateinit var upgrade: Request
        var cancelled = false
        var closed = false
        var connections = 0

        override fun newWebSocket(request: Request, listener: WebSocketListener): WebSocket {
            connections++
            upgrade = request
            this.listener = listener
            val response = Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(101).message("").build()
            listener.onOpen(this, response)
            return this
        }

        override fun request() = upgrade
        override fun queueSize() = 0L
        override fun send(text: String): Boolean = error("Expected binary frames")
        override fun cancel() { cancelled = true }
        override fun close(code: Int, reason: String?): Boolean {
            closed = true
            return true
        }

        override fun send(bytes: ByteString): Boolean {
            val input = ByteBuffer.wrap(bytes.toByteArray())
            val header = input.int
            val sequence = input.int
            val expected = when {
                sequence == 1 -> 0x11111100
                sequence < 0 -> 0x11230100
                else -> 0x11210100
            }
            assertEquals(expected, header)
            assertEquals(input.int, input.remaining())
            val compressed = ByteArray(input.remaining()).also { input.get(it) }
            val raw = GZIPInputStream(compressed.inputStream()).use { it.readBytes() }
            frames.add(Frame(sequence, raw))
            if (sequence == 1 || sequence < 0 && omitFinal) return true
            val replyJson = when {
                sequence < 0 -> finalReply
                sequence == 2 -> """{"result":{"text":"hello"}}"""
                else -> """{"result":{"text":"hello world"}}"""
            }
            val body = ByteArrayOutputStream()
            GZIPOutputStream(body).use { it.write(replyJson.encodeToByteArray()) }
            val reply = ByteBuffer.allocate(12 + body.size())
                .putInt(if (sequence < 0) 0x11931100 else 0x11911100)
                .putInt(sequence).putInt(body.size()).put(body.toByteArray())
            listener.onMessage(this, reply.array().toByteString())
            return true
        }
    }
}
